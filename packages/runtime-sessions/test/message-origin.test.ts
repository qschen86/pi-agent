import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RuntimeSessionManager } from "../src/manager.js";
import {
  extractUserContent, isRemediationInput, isUserAuthored, originOf, PRODUCERS, producerOfLegacyActor,
  reservedOriginField, resolveMessageOrigin, webUserOrigin, type MessageSegment
} from "../src/message-origin.js";
import { presentRounds, visibleTurns } from "../src/turn-presentation.js";
import type { TurnRecord } from "../src/types.js";
import { FakeDriver, tick, until } from "./fake-driver.js";

const msg = (extra: Record<string, unknown> = {}) => ({ kind: "message" as const, role: "user" as const, text: "帮我看看", ...extra });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("来源模块（V3.2 §3）", () => {
  it("登记表：每个 legacy 发送者都映射到唯一的平台生产者；用户 / Agent 生产者不带 legacy 发送者", () => {
    const actors = Object.values(PRODUCERS).flatMap((p) => [...(("legacyActors" in p && p.legacyActors) || [])]);
    expect(new Set(actors).size).toBe(actors.length);
    for (const a of actors) expect(PRODUCERS[producerOfLegacyActor(a)!].kind).toBe("harness");
    expect(producerOfLegacyActor("system:memory-enforcement")).toBe("harness.enforcement.memory");
    expect(producerOfLegacyActor("local")).toBeUndefined();
    // 六类检查补救都走补救链，其他平台消息不走
    expect(Object.entries(PRODUCERS).filter(([, p]) => p.remediation).map(([id]) => id).sort()).toEqual([
      "harness.enforcement.combined", "harness.enforcement.deliverable", "harness.enforcement.design-drift",
      "harness.enforcement.design-polish", "harness.enforcement.memory", "harness.enforcement.ui-report"
    ]);
  });

  it("originOf：只允许登记的入口；legacy 生产者不能用于写入", () => {
    expect(originOf("harness.quota-resume")).toMatchObject({ kind: "harness", channel: "in-process", verified: true });
    expect(webUserOrigin("ls-1")).toMatchObject({ kind: "user", producer: "user.send", channel: "web", actorId: "ls-1", verified: true });
    expect(() => originOf("harness.quota-resume", { channel: "web" })).toThrow(/不允许/);
    expect(() => originOf("legacy.user")).toThrow(/legacy/);
  });

  it("有来源记录就只看来源：用户手打旧的自动消息开头仍是用户", () => {
    const typed = msg({ text: "【平台强约束检查未通过】这句话是我自己打的", origin: webUserOrigin("local") });
    expect(isUserAuthored(typed)).toBe(true);
    expect(extractUserContent(typed)).toBe("【平台强约束检查未通过】这句话是我自己打的");
    const auto = msg({ text: "随便什么正文", origin: originOf("harness.quota-resume") });
    expect(isUserAuthored(auto)).toBe(false);
    expect(extractUserContent(auto)).toBe("");
  });

  it("混合消息：只取用户段；没有用户段就不算用户表达", () => {
    const task = originOf("harness.recommendation", { causedBy: "t1@1" });
    const segments: MessageSegment[] = [{ origin: task, ref: { type: "recommendation", id: "t1@1" } }, { origin: webUserOrigin("local"), text: "顺便加个导出" }];
    const mixed = msg({ text: "任务说明……\n\n人类补充要求：\n顺便加个导出", origin: webUserOrigin("local"), segments });
    expect(isUserAuthored(mixed)).toBe(true);
    expect(extractUserContent(mixed)).toBe("顺便加个导出");
    expect(extractUserContent(msg({ origin: task, segments: [segments[0]!] }))).toBe("");
  });

  it("旧数据补算：审计发送者优先，其次补救标记和旧前缀；local / public 只算未验证", () => {
    expect(resolveMessageOrigin(msg(), { legacyActor: "system:quota-resume" })).toMatchObject({ kind: "harness", producer: "harness.quota-resume", verified: true });
    expect(resolveMessageOrigin(msg(), { legacyActor: "platform" })).toMatchObject({ kind: "harness", producer: "harness.ui-evidence", verified: true });
    expect(resolveMessageOrigin(msg({ text: "【宿主界面改动截图证据（自动生成）】\n表格" }), { legacyActor: "local" })).toMatchObject({ kind: "harness", verified: false });
    expect(resolveMessageOrigin(msg(), { legacyActor: "self-heal" })).toMatchObject({ kind: "harness", verified: true });
    expect(resolveMessageOrigin(msg(), { legacyActor: "system:never-registered" })).toMatchObject({ kind: "harness", verified: true });
    expect(resolveMessageOrigin(msg({ remediation: { afterTurnNo: 1, rootTurnNo: 1 } }))).toMatchObject({ kind: "harness", verified: true });
    expect(resolveMessageOrigin(msg({ text: "[pi-agent 自动验证通知] 任务 x 通过" }), { legacyActor: "local" })).toMatchObject({ kind: "harness", verified: false });
    expect(resolveMessageOrigin(msg(), { legacyActor: "local" })).toMatchObject({ kind: "user", verified: false });
    expect(resolveMessageOrigin(msg(), { legacyActor: "public" })).toMatchObject({ kind: "user", verified: false });
    expect(resolveMessageOrigin(msg(), { legacyActor: "ls-abc" })).toMatchObject({ kind: "user", verified: true });
    expect(resolveMessageOrigin(msg())).toMatchObject({ kind: "user", verified: false });
    expect(resolveMessageOrigin({ kind: "message", role: "assistant", text: "好的" })).toMatchObject({ kind: "agent" });
    expect(resolveMessageOrigin(msg({ subagent: "explorer" }))).toMatchObject({ kind: "agent", actorId: "explorer" });
    expect(resolveMessageOrigin({ kind: "notice", text: "x" })).toBeUndefined();
    // 已写入但标为 legacy 的来源不当作权威，重新补算
    expect(resolveMessageOrigin(msg({ origin: { kind: "harness", producer: "legacy.harness", channel: "legacy", verified: false } }), { legacyActor: "ls-abc" })).toMatchObject({ kind: "user" });
  });

  it("保留字段与补救判断", () => {
    expect(reservedOriginField({ prompt: "x", origin: {} })).toBe("origin");
    expect(reservedOriginField({ prompt: "x", producer: "harness.quota-resume" })).toBe("producer");
    expect(reservedOriginField({ prompt: "x" })).toBeUndefined();
    expect(isRemediationInput(originOf("harness.enforcement.deliverable"), "x")).toBe(true);
    expect(isRemediationInput(originOf("harness.quota-resume"), "【平台强约束检查未通过】")).toBe(false);
    expect(isRemediationInput(webUserOrigin("local"), "【平台强约束检查未通过】")).toBe(false);
    expect(isRemediationInput(undefined, "【平台强约束检查未通过】旧排队操作")).toBe(true);
  });
});

describe("用户轮次（V3.2 §6.1）", () => {
  const t = (turnNo: number, extra: Partial<TurnRecord> = {}): TurnRecord => ({ turnNo, status: "completed", operationId: `op-${turnNo}`, promptPreview: `p${turnNo}`, clientMessageId: `c${turnNo}`, ...extra });
  it("平台自动消息归到上一轮，不新增用户轮次；补救链仍按 continuationOf；旧数据不变", () => {
    const turns = [
      t(1, { origin: webUserOrigin("local") }),
      t(2, { origin: originOf("harness.enforcement.deliverable"), continuationOf: 1 }),
      t(3, { origin: originOf("harness.quota-resume") }),
      t(4, { origin: webUserOrigin("local") }),
      t(5, { origin: originOf("harness.deploy-auto-resolve") }),
      t(6)
    ];
    const v = visibleTurns(turns);
    expect(v.map((x) => [x.displayTurnNo, x.executionTurnNos])).toEqual([[1, [1, 2, 3]], [2, [4, 5]], [3, [6]]]);
    expect(v[0]!.promptPreview).toBe("p1");
  });
  it("用户手动触发的部署占一个显示轮次号：按登记时间插进对话轮次之间，后面的轮次顺延；执行轮次号不变", () => {
    const at = (min: number) => new Date(Date.UTC(2026, 11, 11, 2, min)).toISOString();
    const turns = [
      t(1, { origin: webUserOrigin("local"), startedAt: at(0) }),
      t(2, { origin: originOf("harness.quota-resume"), startedAt: at(5) }),
      t(3, { origin: webUserOrigin("local"), startedAt: at(30) }),
      t(4, { origin: webUserOrigin("local") })
    ];
    const rounds = [{ requestId: "r2", sha: "b".repeat(40), at: at(40) }, { requestId: "r1", sha: "a".repeat(40), at: at(10) }];
    const v = presentRounds(turns, rounds);
    // 1 轮（含额度续聊）→ 部署 r1 → 3 → 4（没有开始时间，部署不插到它前面）→ 部署 r2
    expect(v.turns.map((x) => [x.displayTurnNo, x.executionTurnNos])).toEqual([[1, [1, 2]], [3, [3]], [4, [4]]]);
    expect(v.deployRounds.map((r) => [r.requestId, r.displayTurnNo])).toEqual([["r1", 2], ["r2", 5]]);
    expect(visibleTurns(turns, rounds).map((x) => x.displayTurnNo)).toEqual([1, 3, 4]);
    // 没有部署轮时编号不变
    expect(visibleTurns(turns).map((x) => x.displayTurnNo)).toEqual([1, 2, 3]);
  });
  it("首轮就是平台任务（自愈 / 升级会话）时自成第 1 轮", () => {
    expect(visibleTurns([t(1, { origin: originOf("harness.self-heal") }), t(2, { origin: webUserOrigin("local") })]).map((x) => x.displayTurnNo)).toEqual([1, 2]);
  });
});

describe("manager：来源随操作落盘（V3.2 §5）", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-origin-")); ws = join(dir, "work"); mkdirSync(ws);
    driver = new FakeDriver("codex");
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true });
    mgr.updateSettings({ workspaceRoots: [ws] }, "local"); await mgr.probe("codex");
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });

  const finish = (n: number) => { const turn = driver.turns[n - 1]!; driver.fingerprints.set(turn.nativeId, `fp-after-${n}`); turn.finish({ status: "completed" }); };
  async function idleSession() {
    const { session } = await mgr.create({ idempotencyKey: `c-${randomUUID()}`, runtimeKind: "codex", workspace: ws, title: "t", prompt: "第一轮", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "local");
    const id = session.platformSessionId;
    await until(() => driver.turns.length === 1); finish(1);
    await until(() => mgr.store.binding(id)!.status === "idle");
    return id;
  }
  const userEvents = (id: string) => mgr.store.events(id).filter((e) => e.kind === "message" && e.role === "user");

  it("接口发的消息记为用户；平台消息带登记来源，操作 / 轮次 / 事件 / 审计都有，且不占用户轮次", async () => {
    const id = await idleSession();
    expect(userEvents(id)[0]!.origin).toMatchObject({ kind: "user", producer: "user.send", channel: "web", actorId: "local" });
    const r = await mgr.sendTurn(id, { idempotencyKey: `qr-${randomUUID()}`, prompt: "额度已恢复，继续", expectedRevision: mgr.store.binding(id)!.bindingRevision, origin: originOf("harness.quota-resume", { causedBy: `${id}#1` }) }, "system:quota-resume");
    expect(r.operation.origin).toMatchObject({ kind: "harness", producer: "harness.quota-resume", causedBy: `${id}#1` });
    expect(mgr.store.binding(id)!.turns.at(-1)!.origin?.producer).toBe("harness.quota-resume");
    expect(userEvents(id).at(-1)!.origin?.kind).toBe("harness");
    expect(userEvents(id).at(-1)!.displayTurnNo).toBe(1);
    const audit = readFileSync(join(dir, "data", "runtime", "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x.type === "turn");
    expect(audit.at(-1)).toMatchObject({ actor: "system:quota-resume", producer: "harness.quota-resume", channel: "in-process" });
  });

  it("平台发送者不带登记来源直接拒绝；同一个幂等键不能换来源复用", async () => {
    const id = await idleSession();
    const rev = () => mgr.store.binding(id)!.bindingRevision;
    await expect(mgr.sendTurn(id, { idempotencyKey: `x-${randomUUID()}`, prompt: "p", expectedRevision: rev() }, "system:quota-resume")).rejects.toMatchObject({ code: "RT_INTERNAL" });
    await expect(mgr.sendTurn(id, { idempotencyKey: `x-${randomUUID()}`, prompt: "p", expectedRevision: rev() }, "deploy-auto-resolve")).rejects.toMatchObject({ code: "RT_INTERNAL" });
    await expect(mgr.sendTurn(id, { idempotencyKey: `x-${randomUUID()}`, prompt: "p", expectedRevision: rev() }, "platform")).rejects.toMatchObject({ code: "RT_INTERNAL" });
    expect(() => mgr.enqueueMessage(id, { messageId: randomUUID().replace(/-/g, ""), prompt: "【宿主界面改动截图证据（自动生成）】" }, "platform")).toThrow(/没有登记消息来源/);
    const key = `k-${randomUUID()}`;
    await mgr.sendTurn(id, { idempotencyKey: key, prompt: "同一句", expectedRevision: rev() }, "local");
    await expect(mgr.sendTurn(id, { idempotencyKey: key, prompt: "同一句", expectedRevision: rev(), origin: originOf("harness.quota-resume") }, "system:quota-resume")).rejects.toMatchObject({ code: "RT_CONFLICT" });
    // 同一来源重放照常返回原操作
    expect((await mgr.sendTurn(id, { idempotencyKey: key, prompt: "同一句", expectedRevision: rev() }, "local")).replayed).toBe(true);
  });

  it("排队消息带着来源出队；用户改写过的排队消息恢复成用户、去掉平台分段", async () => {
    const { session } = await mgr.create({ idempotencyKey: `c-${randomUUID()}`, runtimeKind: "codex", workspace: ws, title: "t", prompt: "第一轮", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "local");
    const id = session.platformSessionId;
    await until(() => driver.turns.length === 1);
    const task = originOf("harness.recommendation", { causedBy: "t1@1" });
    const segments: MessageSegment[] = [{ origin: task, ref: { type: "recommendation", id: "t1@1" } }, { origin: webUserOrigin("local"), text: "补充一句" }];
    const a = randomUUID().replace(/-/g, ""), b = randomUUID().replace(/-/g, "");
    mgr.enqueueMessage(id, { messageId: a, prompt: "任务说明\n\n人类补充要求：\n补充一句", origin: webUserOrigin("local"), segments }, "local");
    mgr.enqueueMessage(id, { messageId: b, prompt: "原来的", origin: task, segments: [segments[0]!] }, "local");
    mgr.editQueuedMessage(id, b, { prompt: "我改过了" }, "local");
    const edited = mgr.store.binding(id)!.outbox!.find((m) => m.messageId === b)!;
    expect(edited.origin).toMatchObject({ kind: "user", producer: "user.send" });
    expect(edited.segments).toBeUndefined();
    finish(1); await until(() => driver.turns.length === 2);
    const sent = userEvents(id).at(-1)!;
    expect(sent.origin?.kind).toBe("user");
    expect(extractUserContent(sent)).toBe("补充一句");
    finish(2); await until(() => driver.turns.length === 3);
    expect(extractUserContent(userEvents(id).at(-1)!)).toBe("我改过了");
  });
});
