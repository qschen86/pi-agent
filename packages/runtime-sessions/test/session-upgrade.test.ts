/**
 * v4.37 聊天优先：问答会话（mode=chat）只读、无 worktree；用户同意「开始改」后由 upgradeSession
 * 换成能改文件的会话（新会话 + worktree、沿用 runtime / 目录 / 标题，问答原文交过去），旧问答会话归档且不进列表。
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RuntimeSessionManager } from "../src/manager.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "rt-upgrade-")); ws = join(dir, "work"); mkdirSync(ws);
  sh(ws, "init", "-q", "-b", "main"); sh(ws, "config", "user.email", "t@example.test"); sh(ws, "config", "user.name", "t");
  writeFileSync(join(ws, "a.txt"), "base\n"); sh(ws, "add", "-A"); sh(ws, "commit", "-q", "-m", "base");
  driver = new FakeDriver("codex");
  mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true });
  mgr.updateSettings({ workspaceRoots: [ws] }, "local"); await mgr.probe("codex");
});
afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const binding = (id: string) => mgr.store.binding(id)!;
const key = () => `k-${randomUUID()}`;
async function chatSession(extra: Record<string, unknown> = {}) {
  const { session } = await mgr.create({ idempotencyKey: key(), runtimeKind: "codex", workspace: ws, title: "设置页怎么改", prompt: "设置页能不能加个深色开关？", confirmedProfileVersion: mgr.profile("codex")!.checkedAt, mode: "chat", ...extra }, "local");
  await until(() => driver.turns.length === 1);
  return session.platformSessionId;
}

describe("问答会话", () => {
  it("只读、不建 worktree（即使请求带了 worktree），每轮带上问答阶段说明", async () => {
    const id = await chatSession({ worktree: true, permissionMode: "workspace-write" });
    expect(binding(id)).toMatchObject({ mode: "chat", permissionMode: "read-only" });
    expect(binding(id).worktree).toBeUndefined();
    const t = driver.turns[0]!.args;
    expect(t.permissionMode).toBe("read-only");
    expect(t.worktree).toBeUndefined();
    expect(`${t.roleInstructions ?? ""}\n${t.prompt}`).toContain("这是问答阶段");
  });
  it("Codex 问答会话不能出稿：不带草稿区，说明里写明出稿也要先问「要我开始改吗？」", async () => {
    await chatSession();
    const t = driver.turns[0]!.args;
    expect(t.chatDraft).toBeUndefined();
    expect(`${t.roleInstructions ?? ""}\n${t.prompt}`).toContain("出设计稿 / 原型也要写文件");
  });
  it.each(["claude-code", "pi"] as const)("%s 问答会话可以出稿：仍是只读权限，带上仓库根目录的草稿区和出稿说明；升级后不再带", async (kind) => {
    const d = new FakeDriver(kind);
    const m = new RuntimeSessionManager({ dataDir: join(dir, `data-${kind}`), drivers: { [kind]: d }, skipRecovery: true, platformSkills: { root: join(dir, "skills") } } as never);
    try {
      m.updateSettings({ workspaceRoots: [ws] }, "local"); await m.probe(kind);
      const { session } = await m.create({ idempotencyKey: key(), runtimeKind: kind, workspace: ws, title: "出个稿", prompt: "给设置页出个示意图", confirmedProfileVersion: m.profile(kind)!.checkedAt, mode: "chat" }, "local");
      await until(() => d.turns.length === 1);
      const t = d.turns[0]!.args;
      expect(m.store.binding(session.platformSessionId)!.permissionMode).toBe(kind === "pi" ? "pi-read-only" : "plan");
      expect(t.permissionMode).toBe(kind === "pi" ? "pi-read-only" : "plan");
      expect(t.chatDraft).toEqual({ dir: join(ws, ".ui-refinement-runs"), readRoots: [join(dir, "skills", "ui-design-refinement")] });
      expect(`${t.roleInstructions ?? ""}\n${t.prompt}`).toContain("唯一能写的地方是仓库根目录下的 .ui-refinement-runs/");
      d.turns[0]!.finish({ status: "completed" });
      await until(() => m.store.binding(session.platformSessionId)!.status === "idle");
      m.updateSettings({ newSessionPreferences: { drafts: { [kind]: { permissionMode: kind === "pi" ? "pi-ask" : "default" } } } } as never, "local");
      const up = await m.upgradeSession(session.platformSessionId, { idempotencyKey: key(), prompt: "开始改" }, "local");
      await until(() => d.turns.length === 2);
      expect(d.turns[1]!.args.chatDraft).toBeUndefined();
      expect(m.store.binding(up.session.platformSessionId)!.mode).toBeUndefined();
    } finally { m.shutdown(); }
  });
  it("问答会话的权限固定在只读档：不能改成别的；旧数据里存了完全访问 / 待生效权限的，下一轮派发前收回只读", async () => {
    const id = await chatSession();
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => binding(id).status === "idle");
    // 实测（2026-12-16）：问答会话被在「本轮选项」里改成 Full access，草稿闸门和只读全部失效
    expect(() => mgr.updatePermissionMode(id, "full-access", binding(id).bindingRevision, "local")).toThrow(expect.objectContaining({ code: "RT_INPUT" }));
    expect(binding(id).permissionMode).toBe("read-only");
    expect(((await mgr.view(id)) as { permissionOptions: Array<{ id: string }> }).permissionOptions.map((p) => p.id)).toEqual(["read-only"]);
    mgr.store.updateBinding(id, (x) => { x.permissionMode = "full-access"; x.pendingPermissionMode = "ask"; x.pendingPermissionAfterTurn = 1; });
    await mgr.sendTurn(id, { idempotencyKey: key(), prompt: "接着聊", expectedRevision: binding(id).bindingRevision }, "local");
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.permissionMode).toBe("read-only");
    expect(binding(id)).toMatchObject({ permissionMode: "read-only" });
    expect(binding(id).pendingPermissionMode).toBeUndefined();
    expect(binding(id).turns.at(-1)?.status).not.toBe("failed");
  });
  it("群聊 / 对比等场景不能建问答会话", async () => {
    await expect(mgr.create({ idempotencyKey: key(), runtimeKind: "codex", workspace: ws, prompt: "x", confirmedProfileVersion: mgr.profile("codex")!.checkedAt, mode: "chat", role: { roleId: "r" } } as never, "local")).rejects.toMatchObject({ code: "RT_INPUT" });
  });
});

describe("upgradeSession：同意开始改后换成能改文件的会话", () => {
  it("新会话沿用 runtime、目录、标题，建 worktree、不再只读；问答原文交过去；旧会话归档且不进列表", async () => {
    mgr.updateSettings({ newSessionPreferences: { drafts: { codex: { permissionMode: "full-access" } } } } as never, "local");
    const id = await chatSession();
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => binding(id).status === "idle");

    const r = await mgr.upgradeSession(id, { idempotencyKey: key(), prompt: "开始改" }, "local");
    const nid = r.session.platformSessionId;
    expect(nid).not.toBe(id);
    expect(r.handedOffFrom).toBe(id);
    expect(binding(nid)).toMatchObject({ title: "设置页怎么改", runtimeKind: "codex", permissionMode: "full-access", handoff: { reason: "upgrade", from: { platformSessionId: id } } });
    expect(binding(nid).mode).toBeUndefined();
    expect(binding(nid).worktree?.path).toBeTruthy();
    expect(binding(nid).workspace.startsWith(`${binding(id).workspace}/.pi-worktrees/`)).toBe(true); // 同一目录下的独立 worktree

    await until(() => driver.turns.length === 2);
    const second = driver.turns[1]!.args;
    expect(second.prompt).toContain("设置页能不能加个深色开关？"); // 问答原文
    expect(second.prompt).toContain("开始改"); // 用户这次的话
    expect(second.prompt).not.toContain("【平台接续】");
    expect(`${second.roleInstructions ?? ""}\n${second.prompt}`).not.toContain("这是问答阶段");
    expect(second.permissionMode).toBe("full-access");

    expect(binding(id).archived).toBe(true);
    expect(binding(id).handoff?.to?.platformSessionId).toBe(nid);
    const ids = async (q: Record<string, string> = {}) => (await mgr.directory(q)).entries.map((e) => e.id);
    expect(await ids()).toContain(nid);
    expect(await ids()).not.toContain(id);
    expect(await ids({ archived: "only" })).not.toContain(id); // 归档列表里也不单独出现：在用户看来它就是 nid 的前半段
  });

  it("同一个请求键重放不会再建第二个会话", async () => {
    const id = await chatSession();
    driver.turns[0]!.finish({ status: "completed" }); await until(() => binding(id).status === "idle");
    const k = key();
    const a = await mgr.upgradeSession(id, { idempotencyKey: k, prompt: "开始改" }, "local");
    const b = await mgr.upgradeSession(id, { idempotencyKey: k, prompt: "开始改" }, "local");
    expect(b.replayed).toBe(true);
    expect(b.session.platformSessionId).toBe(a.session.platformSessionId);
  });

  it("只升不降：能改文件的会话不能再升级，什么都不会改", async () => {
    const { session } = await mgr.create({ idempotencyKey: key(), runtimeKind: "codex", workspace: ws, prompt: "x", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "local");
    await until(() => driver.turns.length === 1);
    driver.turns[0]!.finish({ status: "completed" }); await until(() => binding(session.platformSessionId).status === "idle");
    await expect(mgr.upgradeSession(session.platformSessionId, { idempotencyKey: key(), prompt: "开始改" }, "local")).rejects.toMatchObject({ status: 409, code: "RT_NOT_CHAT" });
    expect(mgr.store.allBindings()).toHaveLength(1);
  });
});

describe("会话列表的阶段标记", () => {
  it("阶段只有两种：问答会话标 chat，开始改之后和一开始就能改文件的会话都标 build", async () => {
    const id = await chatSession();
    driver.turns[0]!.finish({ status: "completed" }); await until(() => binding(id).status === "idle");
    const { session: direct } = await mgr.create({ idempotencyKey: key(), runtimeKind: "codex", workspace: ws, prompt: "直接改", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "local");
    await until(() => driver.turns.length === 2);
    driver.turns[1]!.finish({ status: "completed" }); await until(() => binding(direct.platformSessionId).status === "idle");
    const stageOf = async (sid: string) => (await mgr.directory()).entries.find((e) => e.id === sid)?.stage;
    expect(await stageOf(id)).toBe("chat");
    expect(await stageOf(direct.platformSessionId)).toBe("build");

    const nid = (await mgr.upgradeSession(id, { idempotencyKey: key(), prompt: "开始改" }, "local")).session.platformSessionId;
    expect(await stageOf(nid)).toBe("build");
    expect(await stageOf(direct.platformSessionId)).toBe("build");
  });
});

/** 第 1 轮结束、助手问「要我开始改吗？」，推荐里有「开始改」（推荐模型在测试里不跑，直接写进绑定） */
async function askedToStart(id: string) {
  driver.turns[0]!.sink.event({ key: "msg-ask", kind: "message", role: "assistant", text: "要我开始改吗？", source: "stream", parserVersion: "t", availability: "recorded" });
  driver.turns[0]!.finish({ status: "completed" });
  await until(() => binding(id).status === "idle");
  mgr.store.updateBinding(id, (x) => { x.quickReplies = { eventKey: "msg-ask", at: new Date().toISOString(), replies: [{ label: "开始改", text: "开始改吧，按你说的做", action: "upgrade" }, { label: "先不改", text: "先不改" }] }; }, undefined, { bump: false });
}

describe("排队发出的「开始改」（页面当时以为还在运行）", () => {
  it("排队里的同意在发出时照样升级：不当普通问答发给只读会话，旧会话归档、排队清空", async () => {
    const id = await chatSession();
    await askedToStart(id);
    mgr.enqueueMessage(id, { messageId: "m-agree-0001", prompt: "开始改吧" }, "local");
    await until(() => !!binding(id).handoff?.to);
    const nid = binding(id).handoff!.to!.platformSessionId;
    expect(binding(nid)).toMatchObject({ title: "设置页怎么改", handoff: { reason: "upgrade" } });
    expect(binding(nid).mode).toBeUndefined();
    expect(binding(id)).toMatchObject({ archived: true, mode: "chat" });
    expect(binding(id).outbox).toBeUndefined();
    expect(binding(id).turns).toHaveLength(1); // 没有在问答会话里多出一轮
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.prompt).toContain("开始改吧");
    expect(driver.turns[1]!.args.permissionMode).not.toBe("read-only");
  });

  it("夹带别的要求、或推荐里没有「开始改」时，照常作为问答发出", async () => {
    const id = await chatSession();
    await askedToStart(id);
    mgr.enqueueMessage(id, { messageId: "m-long-0001", prompt: "开始改吧：顺便把设置页的标题也换成深色" }, "local");
    await until(() => driver.turns.length === 2);
    expect(binding(id).archived).toBeFalsy();
    expect(binding(id).turns).toHaveLength(2);
    expect(driver.turns[1]!.args.permissionMode).toBe("read-only");
  });
});

describe("问答会话里的「执行计划」请求", () => {
  const exitPlan = { nativeRequestId: "plan-1", kind: "tool" as const, title: "使用工具 ExitPlanMode", action: "ExitPlanMode\n{}", scope: "Claude Code 原生权限询问", source: "Claude Code · canUseTool", params: { toolName: "ExitPlanMode", input: {}, toolUseID: "tu-1" } };
  it("平台直接拒绝、不弹审批，也不吃「本会话全部批准」；拒绝说明让 AI 先问「要我开始改吗？」", async () => {
    const id = await chatSession();
    mgr.store.updateBinding(id, (x) => { x.approvalGrant = { approvalId: "ap-grant", grantedBy: "owner", grantedAt: new Date().toISOString() } as never; }, undefined, { bump: false });
    const decision = await driver.turns[0]!.sink.approval(exitPlan);
    expect(decision.approve).toBe(false);
    expect(decision.reason).toContain("要我开始改吗？");
    expect(mgr.pendingApprovals().filter((a) => a.platformSessionId === id)).toHaveLength(0);
  });
  it("能改文件的会话照旧弹给用户批准", async () => {
    const { session } = await mgr.create({ idempotencyKey: key(), runtimeKind: "codex", workspace: ws, prompt: "x", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "local");
    await until(() => driver.turns.length === 1);
    const pending = driver.turns[0]!.sink.approval(exitPlan);
    await until(() => mgr.pendingApprovals().some((a) => a.platformSessionId === session.platformSessionId));
    const a = mgr.pendingApprovals().find((p) => p.platformSessionId === session.platformSessionId)!;
    mgr.decideApproval(session.platformSessionId, a.approvalId, { approve: true, paramsDigest: a.paramsDigest, turnNo: 1 }, "owner");
    await expect(pending).resolves.toMatchObject({ approve: true });
  });
});
