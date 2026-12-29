import { RUNTIME_DRIVER_SUITES } from "../../../scripts/test-plan.mjs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RuntimeSessionManager } from "../src/manager.js";
import { originOf } from "../src/message-origin.js";
import { readOnlyPermissionMode } from "../src/permissions.js";
import { ACTIVE_RUNTIMES, INTEGRATIONS, PLATFORM_CAPABILITIES } from "../src/platform-capabilities.js";
import { CAPABILITIES, RUNTIME_KINDS } from "../src/types.js";
import { ev, FakeDriver, tick, until } from "./fake-driver.js";

it("可执行名单、接入声明和原生探测项一一对应，历史驱动不参与", () => {
  expect(ACTIVE_RUNTIMES).toEqual(RUNTIME_KINDS);
  expect(Object.keys(RUNTIME_DRIVER_SUITES).sort()).toEqual([...RUNTIME_KINDS].sort());
  for (const kind of ACTIVE_RUNTIMES) expect(RUNTIME_DRIVER_SUITES[kind].length, kind).toBeGreaterThan(0);
  expect(Object.keys(INTEGRATIONS).sort()).toEqual([...RUNTIME_KINDS].sort());
  expect(new Set(PLATFORM_CAPABILITIES.map(c => c.id)).size).toBe(PLATFORM_CAPABILITIES.length);
  expect(PLATFORM_CAPABILITIES.filter(c => c.owner === "driver.probe").map(c => c.id)).toEqual(CAPABILITIES);
  expect(PLATFORM_CAPABILITIES.find(c => c.id === "modelSelection")?.runtimes).toEqual({
    codex: "宿主", pi: "不支持", antigravity: "不支持", qodercn: "不支持"
  });
  expect(PLATFORM_CAPABILITIES.find(c => c.id === "fast")?.runtimes).toMatchObject({
    codex: "探测", pi: "不支持", antigravity: "不支持", qodercn: "不支持"
  });
  for (const row of PLATFORM_CAPABILITIES) {
    expect(Object.keys(row.runtimes), row.id).toEqual(RUNTIME_KINDS);
    expect(Object.values(row.runtimes).every(Boolean), row.id).toBe(true);
    expect(row.owner && row.rule, row.id).toBeTruthy();
  }
  expect(PLATFORM_CAPABILITIES.map(c => c.id)).toEqual(expect.arrayContaining([
    "turns", "upgrade", "grant", "question", "autoDeploy", "terminal", "continuation", "autoSmoke"
  ]));
});

// 真实管理器、持久化与临时 Git 仓库。原生协议另在四个驱动的进程/RPC 夹具上验证。
describe.each(ACTIVE_RUNTIMES)("%s 平台契约", kind => {
  let root: string, workspace: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  beforeEach(async () => {
    vi.useFakeTimers();
    root = realpathSync(mkdtempSync(join(tmpdir(), "runtime-contract-")));
    workspace = join(root, "work");
    mkdirSync(workspace);
    driver = new FakeDriver(kind);
    driver.steerable = INTEGRATIONS[kind].steer;
    const probe = driver.probe.bind(driver);
    driver.probe = async () => {
      const profile = await probe();
      for (const name of INTEGRATIONS[kind].unavailable) profile.capabilities[name] = { status: "unsupported", reason: "fixture" };
      return profile;
    };
    mgr = new RuntimeSessionManager({ dataDir: join(root, "data"), drivers: { [kind]: driver }, skipRecovery: true, questionTtlMs: 1000 });
    mgr.updateSettings({ workspaceRoots: [workspace] }, "owner");
    await mgr.probe(kind);
  });
  afterEach(async () => {
    mgr.shutdown();
    await tick(50);
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  const binding = (id: string) => mgr.store.binding(id)!;
  async function create(mode?: "chat") {
    const index = driver.turns.length;
    const { session } = await mgr.create({
      idempotencyKey: randomUUID(), runtimeKind: kind, workspace, prompt: "分析需求", mode,
      confirmedProfileVersion: mgr.profile(kind)!.checkedAt
    }, "owner");
    await until(() => driver.turns.length > index);
    return { id: session.platformSessionId, turn: driver.turns[index] };
  }
  const request = (nativeRequestId: string) => ({
    nativeRequestId, kind: "permissions" as const, title: "扩大权限", action: "git commit", scope: "worktree",
    source: kind, params: { command: "git commit" }, requiresExplicitApproval: true
  });
  function decide(nativeId: string, approve: boolean, grant = false) {
    const pending = mgr.pendingApprovals().find(p => p.nativeRequestId === nativeId)!;
    expect(pending, nativeId).toBeDefined();
    mgr.decideApproval(pending.platformSessionId, pending.approvalId, {
      approve, paramsDigest: pending.paramsDigest, turnNo: pending.turnNo, ...(grant ? { scope: "session" as const } : {})
    }, "owner");
  }

  it("问答、开始改、自动补齐、用户续聊与手动部署在列表、详情、历史分页和目录中连续", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: workspace });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=test", "-c", "user.email=t@example.test", "commit", "--allow-empty", "-qm", "base");
    const chat = await create("chat");
    expect(chat.turn.args.permissionMode).toBe(readOnlyPermissionMode(kind));
    expect(!!chat.turn.args.chatDraft).toBe(INTEGRATIONS[kind].chatDraft);
    expect(mgr.supportsUpgradeCheck(kind)).toBe(INTEGRATIONS[kind].autoSmoke);
    expect(chat.turn.args.roleInstructions ?? chat.turn.args.prompt).toContain("这是问答阶段");
    const permission = chat.turn.sink.approval(request("chat"));
    decide("chat", true, true);
    expect((await permission).approve).toBe(true);
    expect(binding(chat.id).mode).toBe("chat");
    expect(binding(chat.id).worktree).toBeUndefined();
    const finish = async (id: string, index: number) => {
      await until(() => driver.turns.length > index);
      const t = driver.turns[index];
      t.sink.event(ev("reply-" + index, "本轮答复"));
      t.finish({ status: "completed" });
      await until(() => binding(id).status === "idle");
    };
    await finish(chat.id, 0);
    const { session } = await mgr.upgradeSession(chat.id, { idempotencyKey: randomUUID(), prompt: "开始改" }, "owner");
    const id = session.platformSessionId;
    expect(binding(id).approvalGrant).toBeUndefined();
    expect(binding(id).worktree?.path).toBeTruthy();
    await finish(id, 1);
    await mgr.sendTurn(id, { idempotencyKey: randomUUID(), prompt: "自动补齐", expectedRevision: binding(id).bindingRevision,
      origin: originOf("harness.deploy-gate-retry", { causedBy: id + "#1" }) }, "system");
    await finish(id, 2);
    await mgr.sendTurn(id, { idempotencyKey: randomUUID(), prompt: "继续", expectedRevision: binding(id).bindingRevision }, "owner");
    await finish(id, 3);
    expect(mgr.sessionView(id).session.turns.map(t => [t.displayTurnNo, t.executionTurnNos])).toEqual([[2, [1, 2]], [3, [3]]]);
    expect((await mgr.directory()).entries.find(e => e.id === id)?.latestTurn?.displayTurnNo).toBe(3);
    const auto = mgr.store.events(id).find(e => e.key === "reply-2")!;
    const page = await mgr.messages(id, { before: auto.seq + 1, limit: 1 });
    expect(page.events).toMatchObject([{ key: auto.key, turnNo: 2, displayTurnNo: 2 }]);
    mgr.noteDeployRequest(id, "owner", { request: { id: "manual", sha: "a".repeat(40) } });
    expect((await mgr.messageIndex(id)).items).toMatchObject([
      { summary: "开始改", displayTurnNo: 2 }, { summary: "继续", displayTurnNo: 3 },
      { summary: "用户触发部署 · aaaaaaa", displayTurnNo: 4 }
    ]);
  });

  it("单次不继承，整会话复用并审计，其他会话隔离，真人提问超时，撤销恢复审批", async () => {
    const a = await create(), b = await create();
    const sink = a.turn.sink;
    const once = sink.approval(request("once"));
    decide("once", true);
    expect((await once).approve).toBe(true);
    expect(binding(a.id).approvalGrant).toBeUndefined();
    const grant = sink.approval(request("grant")), pending = sink.approval(request("pending"));
    const other = b.turn.sink.approval(request("other"));
    decide("grant", true, true);
    expect((await Promise.all([grant, pending])).map(d => d.approve)).toEqual([true, true]);
    expect((await sink.approval(request("reuse"))).approve).toBe(true);
    expect(mgr.store.allApprovals().find(r => r.nativeRequestId === "reuse")?.decidedBy).toBe("session-grant");
    const answer = sink.approval({ ...request("question"), kind: "question",
      questions: [{ id: "q", question: "继续吗", options: [{ label: "继续" }], allowOther: false, multiSelect: false }] });
    await vi.advanceTimersByTimeAsync(1001);
    await expect(answer).resolves.toMatchObject({ approve: false, reason: expect.stringContaining("超时") });
    expect(mgr.pendingApprovals().map(p => p.nativeRequestId)).toEqual(["other"]);
    mgr.revokeApprovalGrant(a.id, "owner");
    const denied = sink.approval(request("revoked"));
    decide("revoked", false);
    decide("other", false);
    expect((await Promise.all([denied, other])).map(d => d.approve)).toEqual([false, false]);
  });

  it("主动停止使等待审批失效，迟到决定不能恢复授权", async () => {
    const { id, turn } = await create();
    const waiting = turn.sink.approval(request("stale"));
    const [p] = mgr.pendingApprovals();
    await mgr.interrupt(id, "owner");
    expect((await waiting).approve).toBe(false);
    await until(() => binding(id).status === "idle");
    expect(binding(id).turns[0].status).toBe("cancelled");
    expect(() => mgr.decideApproval(id, p.approvalId, {
      approve: true, scope: "session", paramsDigest: p.paramsDigest, turnNo: 1
    }, "owner")).toThrow();
    expect(binding(id).approvalGrant).toBeUndefined();
  });

  it.each(["interrupted", "failed", "unknown"] as const)("无正式回复且驱动报告 %s 时不记为成功或主动停止", async status => {
    const { id, turn } = await create();
    turn.sink.event(ev("progress", "正在查看"));
    turn.sink.event(ev("tool", "", { kind: "tool", tool: { name: "命令", status: "failed", output: "工具未执行" } }));
    turn.finish({ status, reason: "运行时未返回正式答复", terminalObserved: status !== "unknown" });
    await until(() => binding(id).turns[0].status === status);
    expect(binding(id).status).toBe(status === "failed" ? "idle" : status);
    expect((await turn.sink.approval(request("late"))).approve).toBe(false);
    expect(mgr.pendingApprovals()).toHaveLength(0);
  });
});
