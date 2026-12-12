import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelInvocationPort, ModelResponse, RoleModelConfig } from "@pi-agent/model-port";
import { RuntimeSessionManager } from "../src/manager.js";
import { TURN_DIGEST_CONFIG, digestReplyText, turnDigestSource, validateTurnDigest } from "../src/turn-digest.js";
import type { ProjectedEvent } from "../src/types.js";
import { FakeDriver, ev, until, tick } from "./fake-driver.js";

const usage = { input: 100, output: 20, reasoning: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 120 };
const json = (v: unknown): ModelResponse => ({ text: JSON.stringify(v), model: "deepseek-flash", durationMs: 1, usage });
const titleReply = json({ title: "摘要", description: "d" });
const DIGEST = {
  conclusion: "设置页开关已统一样式，等你确认是否部署",
  points: ["7 个子页的开关改成同一种组件", "补了深色模式对比度"],
  artifacts: [{ label: "改动说明", ref: "docs/switch.md" }, { label: "编的", ref: "docs/made-up.md" }],
  decision: "现在部署吗？",
  risks: ["手机横屏没验"]
};

describe("turn digest contract", () => {
  it("normalizes model output and keeps only artifacts quoted verbatim in the replies", () => {
    const value: Record<string, unknown> = {
      conclusion: "  **设置页开关已统一样式**，等你确认是否部署，这里再多写一些超过六十个字的冗余文字用来测试截断，这里再多写一些超过六十个字的冗余文字  ",
      points: ["- 7 个子页的开关改成同一种组件", "- 7 个子页的开关改成同一种组件", "补了对比度", "a", "b", "c"],
      artifacts: [{ label: "改动说明", ref: "`docs/switch.md`" }, { label: "编的", ref: "docs/made-up.md" }, { ref: "https://console.example.com/#/x" }],
      decision: "  ",
      risks: [1, "手机横屏没验"],
      extra: "drop me"
    };
    const source = "改好了，说明见 `docs/switch.md`，预览 https://console.example.com/#/x";
    expect(validateTurnDigest(source)(value)).toEqual([]);
    expect(Array.from(value.conclusion as string).length).toBeLessThanOrEqual(60);
    expect(value.conclusion).not.toContain("**");
    expect(value.points).toEqual(["7 个子页的开关改成同一种组件", "补了对比度", "a", "b"]);
    expect(value.artifacts).toEqual([{ label: "改动说明", ref: "docs/switch.md" }, { label: "链接", ref: "https://console.example.com/#/x" }]);
    expect(value).not.toHaveProperty("decision");
    expect(value).not.toHaveProperty("extra");
    expect(value.risks).toEqual(["手机横屏没验"]);
    expect(validateTurnDigest("x")({ points: [] })).not.toEqual([]);
    expect(validateTurnDigest("x")({ conclusion: "ok", points: "x" })).not.toEqual([]);
  });

  it("feeds only the human message and assistant replies of the turn, never thinking or tool calls", () => {
    const base = { seq: 0, recordedAt: "", source: "stream", parserVersion: "t", availability: "recorded" } as const;
    const events: ProjectedEvent[] = [
      { ...base, key: "u0", kind: "message", role: "user", text: "上一轮", turnNo: 0 },
      { ...base, key: "a0", kind: "message", role: "assistant", text: "上一轮回复", turnNo: 0 },
      { ...base, key: "u1", kind: "message", role: "user", text: "统一开关样式", turnNo: 1 },
      { ...base, key: "r1", kind: "reasoning", text: "我在想怎么改", turnNo: 1 },
      { ...base, key: "t1", kind: "tool", tool: { name: "bash", input: "rm -rf secret" }, turnNo: 1 },
      { ...base, key: "a1", kind: "message", role: "assistant", text: "先看了 7 个子页", turnNo: 1 },
      { ...base, key: "s1", kind: "message", role: "assistant", text: "子 Agent 的话", turnNo: 1, subagent: "x" },
      { ...base, key: "p1", kind: "message", role: "assistant", text: "流式片段", turnNo: 1, partial: true },
      { ...base, key: "a2", kind: "message", role: "assistant", text: "改好了，要部署吗？", turnNo: 2 }
    ];
    const src = turnDigestSource(events, [1, 2])!;
    expect(src).toEqual({ user: "统一开关样式", replies: ["先看了 7 个子页", "改好了，要部署吗？"], lastEventKey: "a2" });
    expect(turnDigestSource(events.filter(e => e.key !== "a1" && e.key !== "a2"), [1, 2])).toBeUndefined();
    const long = digestReplyText(["头".repeat(9000), "尾".repeat(9000)]);
    expect(long).toContain("中间省略");
    expect(long.endsWith("尾")).toBe(true);
  });
});

let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
let digest: ReturnType<typeof vi.fn>;
let port: ModelInvocationPort & { complete: ReturnType<typeof vi.fn> };
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "rt-digest-")); ws = join(dir, "work"); mkdirSync(ws);
  driver = new FakeDriver("codex");
  digest = vi.fn(async () => json(DIGEST));
  port = { complete: vi.fn(async (config: RoleModelConfig) => config.role === "turnDigest" ? digest() : config.role === "quickReply" ? json({ replies: [{ label: "部署", text: "部署吧" }] }) : titleReply) };
  mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true, titlePort: port });
  mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
});
afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });
const digestCalls = () => port.complete.mock.calls.filter(([c]) => (c as RoleModelConfig).role === "turnDigest");

async function startTurn() {
  const { session } = await mgr.create({ idempotencyKey: `d-${randomUUID()}`, runtimeKind: "codex", workspace: ws, title: "t",
    prompt: "把设置页开关统一成一种样式", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "test");
  await until(() => driver.turns.length === 1);
  return { id: session.platformSessionId, t: driver.turns[0]! };
}

describe("manager turn digest", () => {
  it("summarizes every finished turn with DeepSeek Flash non-thinking and stores it on the session once", async () => {
    const { id, t } = await startTurn();
    t.sink.event(ev("codex:reason:1", "内部思考：先读文件", { kind: "reasoning" }));
    t.sink.event(ev("codex:item:a1", "好"));
    expect(await mgr.ensureTurnDigest(id)).toBeUndefined(); // 还在跑
    t.finish({ status: "completed" });
    await until(() => !!mgr.store.binding(id)?.turnDigests?.["0"] || !!mgr.store.binding(id)?.turnDigests?.["1"]);
    const [config, call] = digestCalls()[0]!;
    expect(config).toBe(TURN_DIGEST_CONFIG);
    expect(config).toMatchObject({ provider: "deepseek", model: "deepseek-flash", thinking: "off" });
    const prompt = (call as { prompt: string }).prompt;
    expect(prompt).toContain("把设置页开关统一成一种样式");
    expect(prompt).not.toContain("内部思考");
    const stored = Object.values(mgr.store.binding(id)!.turnDigests!)[0]!;
    expect(stored).toMatchObject({ state: "ready", lastEventKey: "codex:item:a1" });
    // 短回复也出摘要；编造的产出物不留
    expect(stored.digest!.artifacts).toEqual([]);
    expect(stored.digest!.conclusion).toBe(DIGEST.conclusion);
    await mgr.ensureTurnDigest(id);
    await mgr.finalQuickReplies(id);
    await tick(20);
    expect(digestCalls()).toHaveLength(1);
  });

  it("keeps a failed attempt out of the way and retries after the cool-down", async () => {
    digest.mockImplementation(async () => { throw new Error("down"); });
    const { id, t } = await startTurn();
    t.sink.event(ev("codex:item:a1", "改好了"));
    t.finish({ status: "completed" });
    await until(() => Object.values(mgr.store.binding(id)?.turnDigests ?? {}).some(d => d.state === "failed"));
    const calls = digestCalls().length;
    await mgr.ensureTurnDigest(id);
    expect(digestCalls()).toHaveLength(calls);
  });

  it("does not summarize a turn that has no assistant reply", async () => {
    const { id, t } = await startTurn();
    t.finish({ status: "interrupted", reason: "stopped" });
    await tick(400);
    expect(mgr.store.binding(id)!.turnDigests).toBeUndefined();
    expect(digestCalls()).toHaveLength(0);
  });
});
