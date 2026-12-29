import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RuntimeSessionManager, type CreateInput } from "../src/manager.js";
import { ev, FakeDriver, tick, until } from "./fake-driver.js";

let dir: string, workspace: string, mgr: RuntimeSessionManager, codex: FakeDriver;
beforeEach(async () => {
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), "rt-speed-"));
  workspace = join(dir, "work");
  mkdirSync(workspace);
  codex = new FakeDriver("codex");
  const profile = await codex.probe();
  profile.models[0]!.supportsFast = true;
  vi.spyOn(codex, "probe").mockResolvedValue(profile);
  mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex, pi: new FakeDriver("pi") }, skipRecovery: true });
  mgr.updateSettings({ workspaceRoots: [workspace] }, "local");
  await mgr.probe("codex");
});
afterEach(async () => {
  mgr.shutdown();
  await tick(35);
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const binding = (id: string) => mgr.store.binding(id)!;
const createInput = (runtimeKind: "codex" | "pi" = "codex"): CreateInput => ({
  idempotencyKey: randomUUID(), runtimeKind, workspace, prompt: "第一轮", confirmedProfileVersion: mgr.profile(runtimeKind)!.checkedAt
});
const turnInput = (id: string) => ({ idempotencyKey: randomUUID(), prompt: "继续", expectedRevision: binding(id).bindingRevision });
async function start(options: Partial<CreateInput> = {}) {
  const count = codex.turns.length;
  const { session } = await mgr.create({ ...createInput(), ...options }, "local");
  await until(() => codex.turns.length === count + 1);
  return session.platformSessionId;
}
async function finish(id: string) {
  codex.turns.at(-1)!.finish({ status: "completed" });
  await until(() => binding(id).status === "idle");
}

describe("Codex 会话速度", () => {
  it("加速和推理强度各自延续，切回标准后不再加速，另建会话仍默认标准", async () => {
    const id = await start({ speed: "fast", effort: "high" });
    expect(mgr.sessionView(id)).toMatchObject({ supportsFast: true, session: { requestedSpeed: "fast" } });
    expect(codex.turns[0]!.args).toMatchObject({ speed: "fast", effort: "high" });
    await finish(id);
    const other = await start();
    expect(codex.turns[1]!.args.speed ?? "standard").toBe("standard");
    await finish(other);
    await mgr.sendTurn(id, { ...turnInput(id), effort: "low" }, "local");
    await until(() => codex.turns.length === 3);
    expect(codex.turns[2]!.args).toMatchObject({ speed: "fast", effort: "low" });
    await finish(id);
    await mgr.sendTurn(id, { ...turnInput(id), speed: "standard" }, "local");
    await until(() => codex.turns.length === 4);
    expect(codex.turns[3]!.args).toMatchObject({ speed: "standard", effort: "low" });
    await finish(id);
    await mgr.sendTurn(id, turnInput(id), "local");
    await until(() => codex.turns.length === 5);
    expect(codex.turns[4]!.args.speed ?? "standard").toBe("standard");
    expect(binding(id).turns.map(t => t.speed ?? "standard")).toEqual(["fast", "fast", "standard", "standard"]);
  });

  it("其他运行时、未报告支持的模型不能开启加速，续聊和排队按实际模型复核", async () => {
    await mgr.probe("pi");
    await expect(mgr.create({ ...createInput("pi"), speed: "fast" }, "local")).rejects.toMatchObject({ code: "RT_INPUT" });
    await expect(mgr.create({ ...createInput(), model: "m-2", speed: "fast" }, "local")).rejects.toMatchObject({ code: "RT_INPUT" });
    codex.effectiveModelOverride = "m-2";
    const id = await start({ model: "m-1" });
    await finish(id);
    expect(mgr.sessionView(id).supportsFast).toBeFalsy();
    await expect(mgr.sendTurn(id, { ...turnInput(id), speed: "fast" }, "local")).rejects.toMatchObject({ code: "RT_INPUT" });
    expect(() => mgr.enqueueMessage(id, { messageId: randomUUID(), prompt: "继续", speed: "fast" }, "local")).toThrow(expect.objectContaining({ code: "RT_INPUT" }));
    expect(codex.startCalls).toBe(1);
  });

  it("重新探测不再支持加速时关闭入口，拒绝显式加速，普通续聊恢复标准", async () => {
    const id = await start({ speed: "fast" });
    await finish(id);
    vi.mocked(codex.probe).mockResolvedValue(await new FakeDriver("codex").probe());
    await mgr.probe("codex");
    expect(mgr.sessionView(id).supportsFast).toBeFalsy();
    await expect(mgr.sendTurn(id, { ...turnInput(id), speed: "fast" }, "local")).rejects.toMatchObject({ code: "RT_INPUT" });
    await mgr.sendTurn(id, turnInput(id), "local");
    await until(() => codex.turns.length === 2);
    expect(codex.turns[1]!.args.speed ?? "standard").toBe("standard");
    expect(binding(id).requestedSpeed ?? "standard").toBe("standard");
  });

  it("预约首条到点才按所选速度派发", async () => {
    const scheduledFor = new Date(Date.now() + 60_000).toISOString();
    const { session } = await mgr.create({ ...createInput(), scheduledFor, speed: "fast" }, "local");
    expect(binding(session.platformSessionId).outbox?.[0]).toMatchObject({ speed: "fast" });
    expect(codex.startCalls).toBe(0);
    await tick(60_000);
    await until(() => codex.turns.length === 1);
    expect(codex.turns[0]!.args.speed).toBe("fast");
  });

  it("排队时各条消息分别保存速度，不改变正在执行的轮次", async () => {
    const id = await start();
    mgr.enqueueMessage(id, { messageId: randomUUID(), prompt: "下一轮", speed: "fast" }, "local");
    mgr.enqueueMessage(id, { messageId: randomUUID(), prompt: "再下一轮" }, "local");
    expect(binding(id).requestedSpeed ?? "standard").toBe("standard");
    expect(binding(id).outbox?.map(m => m.speed)).toEqual(["fast", "standard"]);
    codex.turns[0]!.finish({ status: "completed" });
    await until(() => codex.turns.length === 2);
    expect(codex.turns[1]!.args.speed).toBe("fast");
    expect(binding(id).requestedSpeed).toBe("fast");
    codex.turns[1]!.finish({ status: "completed" });
    await until(() => codex.turns.length === 3);
    expect(codex.turns[2]!.args.speed).toBe("standard");
  });

  it("同一运行时新开接续和问答转修改均继承加速", async () => {
    const id = await start({ mode: "chat", speed: "fast" });
    await finish(id);
    const { session } = await mgr.handoffSession(id, { idempotencyKey: randomUUID(), prompt: "接着聊", reason: "manual" }, "local");
    await until(() => codex.turns.length === 2);
    expect(codex.turns[1]!.args.speed).toBe("fast");
    await finish(session.platformSessionId);
    const build = await mgr.upgradeSession(session.platformSessionId, { idempotencyKey: randomUUID(), prompt: "开始改" }, "local");
    await until(() => codex.turns.length === 3);
    expect(build.session.requestedSpeed).toBe("fast");
    expect(codex.turns[2]!.args.speed).toBe("fast");
  });

  it("排队同意开始改时可同时更改新会话的速度", async () => {
    const id = await start({ mode: "chat" });
    codex.turns[0]!.sink.event(ev("ask", "要我开始改吗？"));
    mgr.enqueueMessage(id, { messageId: randomUUID(), prompt: "开始改", speed: "fast" }, "local");
    codex.turns[0]!.finish({ status: "completed" });
    await until(() => codex.turns.length === 2);
    expect(binding(id).handoff?.to).toBeDefined();
    expect(codex.turns[1]!.args.speed).toBe("fast");
  });

  it("新建和续聊的重试不会重复派发，同一个幂等键改速度会冲突", async () => {
    const input = { ...createInput(), speed: "fast" as const };
    const id = await start(input);
    expect((await mgr.create(input, "local")).replayed).toBe(true);
    await expect(mgr.create({ ...input, speed: "standard" }, "local")).rejects.toMatchObject({ code: "RT_CONFLICT" });
    await finish(id);
    const turn = { ...turnInput(id), speed: "standard" as const };
    await mgr.sendTurn(id, turn, "local");
    expect((await mgr.sendTurn(id, turn, "local")).replayed).toBe(true);
    await expect(mgr.sendTurn(id, { ...turn, speed: "fast" }, "local")).rejects.toMatchObject({ code: "RT_CONFLICT" });
    await until(() => codex.turns.length === 2);
    expect(codex.turns[1]!.args.speed).toBe("standard");
  });
});
