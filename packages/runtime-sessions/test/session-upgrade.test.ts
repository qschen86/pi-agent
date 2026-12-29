/**
 * v4.37 聊天优先：问答会话（mode=chat）只读、无 worktree；用户同意「开始改」后由 upgradeSession
 * 换成能改文件的会话（新会话 + worktree、沿用 runtime / 目录 / 标题，问答原文交过去），旧问答会话归档且不进列表。
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recentPreviewRuns } from "../src/design-candidate.js";
import { previewProblem } from "../src/ui-report-check.js";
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

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("问答会话", () => {
  it.each(["ask", "auto-review"])("审批人沿用 %s，工作区仍只读", async (permissionMode) => {
    const id = await chatSession({ permissionMode });
    const reviewer = permissionMode === "auto-review" ? "auto_review" : "user";
    expect(binding(id)).toMatchObject({ permissionMode: "read-only", chatApprovalsReviewer: reviewer });
    expect(driver.turns[0]!.args).toMatchObject({ permissionMode: "read-only", chatApprovalsReviewer: reviewer });
  });
  it.each(["large-context", "quota-resume", "manual"] as const)("%s 接续保留问答阶段与原审批人", async (reason) => {
    const auto = reason !== "quota-resume";
    const id = await chatSession({ permissionMode: auto ? "auto-review" : "ask", capabilityGateway: false });
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => binding(id).status === "idle");
    mgr.updateSettings({ defaultSessionByRuntime: { codex: { model: "", effort: "", permissionMode: auto ? "ask" : "auto-review" } } }, "local");
    const { session } = await mgr.handoffSession(id, { idempotencyKey: key(), prompt: "继续", reason }, "local");
    await until(() => driver.turns.length === 2);
    const expected = { permissionMode: "read-only", chatApprovalsReviewer: auto ? "auto_review" : "user" };
    expect(binding(session.platformSessionId)).toMatchObject({ mode: "chat", ...expected });
    expect(mgr.sessionView(session.platformSessionId).session.turns[0]?.displayTurnNo).toBe(1);
    expect(session.approvalGrant).toBeUndefined();
    expect(session.capabilityGateway).toBeFalsy();
    expect(driver.turns[1]!.args).toMatchObject(expected);
    expect(driver.turns[1]!.args.chatDraft).toBeDefined();
  });
  it("沿用默认自动审批设置", async () => {
    mgr.updateSettings({ defaultSessionByRuntime: { codex: { model: "", effort: "", permissionMode: "auto-review" } } }, "local");
    const id = await chatSession();
    expect(binding(id).chatApprovalsReviewer).toBe("auto_review");
    expect(driver.turns[0]!.args.permissionMode).toBe("read-only");
  });
  it("只读、不建 worktree（即使请求带了 worktree），每轮带上问答阶段说明", async () => {
    const id = await chatSession({ worktree: true, permissionMode: "workspace-write" });
    expect(binding(id)).toMatchObject({ mode: "chat", permissionMode: "read-only" });
    expect(binding(id).worktree).toBeUndefined();
    const t = driver.turns[0]!.args;
    expect(t.permissionMode).toBe("read-only");
    expect(t.worktree).toBeUndefined();
    expect(`${t.roleInstructions ?? ""}\n${t.prompt}`).toContain("这是问答阶段");
  });
  it("Codex 问答会话可以出稿：仍是只读权限，带上草稿区，说明里多一段「两条脚本申请到沙箱外执行」", async () => {
    const id = await chatSession();
    const t = driver.turns[0]!.args;
    expect(binding(id).permissionMode).toBe("read-only");
    expect(t.permissionMode).toBe("read-only");
    expect(t.chatDraft).toEqual({ dir: join(ws, ".ui-refinement-runs"), readRoots: [] });
    expect(t.env?.UI_REFINE_RUNS_DIR).toBe(t.chatDraft!.dir);
    const text = `${t.roleInstructions ?? ""}\n${t.prompt}`;
    expect(text).toContain("唯一能写的地方是仓库根目录下的 .ui-refinement-runs/");
    expect(text).toContain("要申请到沙箱外执行");
    expect(text).not.toContain("出设计稿 / 原型也要写文件");
  });
  it("问答从另一仓库读源码，签名验收和候选发现仍读取本会话的稿件", async () => {
    await chatSession();
    const { env, workspace, chatDraft } = driver.turns[0]!.args;
    const source = join(ws, "source");
    mkdirSync(source);
    sh(source, "init", "-q");
    const runId = "ui-20261221-2100-lens";
    const proto = join(chatDraft!.dir, runId, "proto");
    mkdirSync(proto, { recursive: true });
    writeFileSync(join(proto, "a.html"), "<!doctype html><h1>首页</h1>");
    const manifest = join(proto, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ appId: "heji-web", title: "首页", requirement: "调整分组", sketchDirectionRequest: "只要一个方案",
      directions: [{ id: "A", name: "列表", screens: [{ id: "home", label: "首页", file: "a.html" }] }] }));
    const draft = join(import.meta.dirname, "../../../skills/platform/ui-design-refinement/scripts/draft.mjs");
    const output = execFileSync(process.execPath, [draft, "--cwd", source, "--manifest", manifest, "--run", runId, "--no-serve"],
      { cwd: workspace, env: { ...process.env, ...env }, encoding: "utf8" });
    const { previewAbsolute, previewPath } = JSON.parse(output);
    expect(previewAbsolute).toBe(join(workspace, previewPath));
    expect(previewProblem(previewAbsolute, "只要一个方案")).toBeUndefined();
    expect(recentPreviewRuns([workspace], 0)).toEqual([runId]);
    expect(recentPreviewRuns([source], 0)).toEqual([]);
  });
  it("Codex 的草稿区档案自检没过（driver 报不可用）：按纯只读问答处理，不带草稿区，说明里写明出稿也要先问", async () => {
    (driver as unknown as { chatDraftAvailable: () => boolean }).chatDraftAvailable = () => false;
    await chatSession();
    const t = driver.turns[0]!.args;
    expect(t.permissionMode).toBe("read-only");
    expect(t.chatDraft).toBeUndefined();
    expect(t.env?.UI_REFINE_RUNS_DIR).toBeUndefined();
    const text = `${t.roleInstructions ?? ""}\n${t.prompt}`;
    expect(text).toContain("出设计稿 / 原型也要写文件");
    expect(text).not.toContain("沙箱外");
  });
  it.each(["pi", "antigravity"] as const)("%s 问答会话可以出稿：仍是只读权限，带上仓库根目录的草稿区和出稿说明；升级后不再带", async (kind) => {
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
      expect(t.env?.UI_REFINE_RUNS_DIR).toBe(t.chatDraft!.dir);
      expect(`${t.roleInstructions ?? ""}\n${t.prompt}`).toContain("唯一能写的地方是仓库根目录下的 .ui-refinement-runs/");
      d.turns[0]!.finish({ status: "completed" });
      await until(() => m.store.binding(session.platformSessionId)!.status === "idle");
      m.updateSettings({ newSessionPreferences: { drafts: { [kind]: { permissionMode: kind === "pi" ? "pi-ask" : "default" } } } } as never, "local");
      const up = await m.upgradeSession(session.platformSessionId, { idempotencyKey: key(), prompt: "开始改" }, "local");
      await until(() => d.turns.length === 2);
      expect(d.turns[1]!.args.chatDraft).toBeUndefined();
      expect(m.store.binding(up.session.platformSessionId)!.mode).toBeUndefined();
      // 2026-12-17：「开始改」后默认 Full access，不看新建偏好里的审批档
      expect(m.store.binding(up.session.platformSessionId)!.permissionMode).toBe(kind === "pi" ? "pi-native" : "bypassPermissions");
      expect(d.turns[1]!.args.permissionMode).toBe(kind === "pi" ? "pi-native" : "bypassPermissions");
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
  it("元素改造的仓库失效时保留只读问答，不能回退到共享目录写入", async () => {
    const id = await chatSession({ elementRemodel: true });
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => binding(id).status === "idle");
    rmSync(join(ws, ".git"), { recursive: true });
    await expect(mgr.upgradeSession(id, { idempotencyKey: key(), prompt: "开始改" }, "local")).rejects.toMatchObject({ code: "RT_INPUT" });
    expect(binding(id).archived).not.toBe(true);
    expect(driver.turns).toHaveLength(1);
  });
  it("开始改之后默认 Full access：新建偏好里选的是要审批的档也不用，第一轮就不再弹审批", async () => {
    mgr.updateSettings({ newSessionPreferences: { drafts: { codex: { permissionMode: "ask" } } } } as never, "local");
    const id = await chatSession();
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => binding(id).status === "idle");
    const r = await mgr.upgradeSession(id, { idempotencyKey: key(), prompt: "开始改" }, "local");
    expect(binding(r.session.platformSessionId).permissionMode).toBe("full-access");
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.permissionMode).toBe("full-access");
  });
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
    expect(second.env?.UI_REFINE_RUNS_DIR).toBe(join(binding(nid).worktree!.path, ".ui-refinement-runs"));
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

  it("两轮问答再开始改：显示第 3、4 轮，执行号仍是 1、2，插话不另占一轮", async () => {
    driver.steerable = true;
    const chat = await chatSession();
    const finish = async (id: string, n: number) => {
      await until(() => driver.turns.length === n);
      driver.turns[n - 1]!.finish({ status: "completed" });
      await until(() => binding(id).status === "idle");
    };
    const send = (id: string, prompt: string) => mgr.sendTurn(id, { idempotencyKey: key(), prompt, expectedRevision: binding(id).bindingRevision }, "local");
    await finish(chat, 1);
    await send(chat, "再讲讲方案");
    await finish(chat, 2);
    const { session } = await mgr.upgradeSession(chat, { idempotencyKey: key(), prompt: "开始改" }, "local");
    const id = session.platformSessionId;
    await until(() => driver.turns.length === 3);
    const messageId = randomUUID();
    mgr.enqueueMessage(id, { messageId, prompt: "补一句" }, "local");
    await mgr.steerQueuedMessage(id, messageId, "local");
    const work = driver.turns[2]!;
    work.sink.steerDelivered!(work.steers[0]!.clientMessageId);
    await finish(id, 3);
    await send(id, "继续");
    await finish(id, 4);
    expect(mgr.sessionView(id).session.turns.map(t => [t.turnNo, t.displayTurnNo])).toEqual([[1, 3], [2, 4]]);
    expect((await mgr.directory()).entries.find(e => e.id === id)?.latestTurn).toMatchObject({ turnNo: 2, displayTurnNo: 4 });
    expect(mgr.store.events(id).filter(e => e.role === "user").map(e => e.displayTurnNo)).toEqual([3, 3, 4]);
    const first = mgr.store.events(id).find(e => e.role === "user")!;
    mgr.store.upsertEvent(id, { ...first, displayTurnNo: 1 });
    expect((await mgr.messages(id, {})).events.find(e => e.key === first.key)?.displayTurnNo).toBe(3);
    expect(mgr.store.events(id).find(e => e.key === first.key)?.displayTurnNo).toBe(1);
    mgr.noteDeployRequest(id, "local", { request: { id: "manual-1", sha: "a".repeat(40) } });
    expect(mgr.sessionView(id).session.deployRounds?.[0]?.displayTurnNo).toBe(5);
    expect((await mgr.messageIndex(id)).items).toMatchObject([
      { summary: "开始改", displayTurnNo: 3 }, { summary: "补一句", displayTurnNo: 3 }, { summary: "继续", displayTurnNo: 4 },
      { summary: "用户触发部署 · aaaaaaa", displayTurnNo: 5 }
    ]);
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

  it("同意里夹带方案选择和别的要求也升级，整句原样带进新会话（2026-12-16 放宽）", async () => {
    const id = await chatSession();
    await askedToStart(id);
    const said = "选运行中一直砸；开始改吧，改完截图对比给我";
    mgr.enqueueMessage(id, { messageId: "m-pick-0001", prompt: said }, "local");
    await until(() => !!binding(id).handoff?.to);
    expect(binding(id).turns).toHaveLength(1);
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.prompt).toContain(said);
    expect(driver.turns[1]!.args.permissionMode).not.toBe("read-only");
  });

  it("推荐还没生成、但助手末尾问了「要我开始改吗？」时，「继续按方案改吧」也升级", async () => {
    const id = await chatSession();
    await askedToStart(id);
    mgr.store.updateBinding(id, (x) => { delete x.quickReplies; }, undefined, { bump: false });
    mgr.enqueueMessage(id, { messageId: "m-cont-0001", prompt: "继续按刚才定好的方案改吧。" }, "local");
    await until(() => !!binding(id).handoff?.to);
    expect(binding(id).turns).toHaveLength(1);
  });

  it("「开始改之前先看看 X」、提问，或助手没问要不要开始改时，照常作为问答发出", async () => {
    const id = await chatSession();
    await askedToStart(id);
    mgr.enqueueMessage(id, { messageId: "m-hold-0001", prompt: "开始改之前先看看设置页现在的代码" }, "local");
    await until(() => driver.turns.length === 2);
    expect(binding(id).archived).toBeFalsy();
    expect(binding(id).turns).toHaveLength(2);
    expect(driver.turns[1]!.args.permissionMode).toBe("read-only");
    // 第 2 轮助手只汇报、没问要不要开始改，也没有「开始改」推荐：「改吧」照常是问答
    driver.turns[1]!.sink.event({ key: "msg-report", kind: "message", role: "assistant", text: "设置页的代码在 settings.js，开关在外观分组里。", source: "stream", parserVersion: "t", availability: "recorded" });
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => binding(id).status === "idle");
    mgr.store.updateBinding(id, (x) => { delete x.quickReplies; }, undefined, { bump: false });
    mgr.enqueueMessage(id, { messageId: "m-noask-0001", prompt: "继续按方案改吧" }, "local");
    await until(() => driver.turns.length === 3);
    expect(binding(id).archived).toBeFalsy();
    expect(driver.turns[2]!.args.permissionMode).toBe("read-only");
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
  it("问答阶段普通操作授权仍能审批，不升级为改代码会话", async () => {
    const id = await chatSession();
    const pending = driver.turns[0]!.sink.approval({
      ...exitPlan, nativeRequestId: "read-auth", title: "授权读取服务",
      params: { toolName: "ReadService", input: {} }
    });
    await until(() => mgr.pendingApprovals().some((a) => a.platformSessionId === id));
    const a = mgr.pendingApprovals().find((a) => a.platformSessionId === id)!;
    mgr.decideApproval(id, a.approvalId, { approve: true, paramsDigest: a.paramsDigest, turnNo: 1 }, "owner");
    await expect(pending).resolves.toMatchObject({ approve: true });
    expect(binding(id).mode).toBe("chat");
    expect(binding(id).worktree).toBeUndefined();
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
