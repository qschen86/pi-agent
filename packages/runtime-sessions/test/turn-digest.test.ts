import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelInvocationPort, ModelResponse, RoleModelConfig } from "@pi-agent/model-port";
import { RuntimeSessionManager } from "../src/manager.js";
import { digestReplyText, turnDigestPrompt, turnDigestSource, validateTurnDigest } from "../src/turn-digest.js";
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

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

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
    expect(Array.from(value.conclusion as string).length).toBeLessThanOrEqual(48);
    expect(value.conclusion).not.toContain("**");
    // 摘要要简略：做了什么最多 3 条，风险最多 2 条
    expect(value.points).toEqual(["7 个子页的开关改成同一种组件", "补了对比度", "a"]);
    expect(value.artifacts).toEqual([{ label: "改动说明", ref: "docs/switch.md" }, { label: "链接", ref: "https://console.example.com/#/x" }]);
    expect(value).not.toHaveProperty("decision");
    expect(value).not.toHaveProperty("extra");
    expect(value.risks).toEqual(["手机横屏没验"]);
    expect(validateTurnDigest("x")({ points: [] })).not.toEqual([]);
    expect(validateTurnDigest("x")({ conclusion: "ok", points: "x" })).not.toEqual([]);
  });

  it("keeps only user-facing artifacts (docs/sheets/slides, HTML, images, web links) and drops code/config/script files", () => {
    const allowed = [
      { label: "文档", ref: "docs/switch.md#L1-L20" },
      { label: "规范PDF", ref: "docs/spec.pdf" },
      { label: "预览页", ref: "designs/preview.html" },
      { label: "截图", ref: "docs/after.png" },
      { label: "表格", ref: "data/export.csv" },
      { label: "幻灯片", ref: "slides/deck.pptx" },
    ];
    const rejected = [
      { label: "源码TS", ref: "packages/runtime-sessions/src/turn-digest.ts" },
      { label: "前端JS", ref: "apps/web/public/runtime-transcript.js" },
      { label: "样式", ref: "apps/web/public/styles.css" },
      { label: "配置", ref: "package.json" },
      { label: "脚本", ref: "scripts/deploy-gui.sh" },
      { label: "日志", ref: "logs/run.log" },
      { label: "压缩包", ref: "dist/bundle.zip" },
      { label: "无后缀", ref: "Makefile" },
    ];
    const source = [...rejected, ...allowed, { label: "验收链接", ref: "https://console.example.com/#/x" }].map(a => a.ref).join(" ");
    // 代码文件排在前面也不应占满 6 个产出物名额
    const value: Record<string, unknown> = {
      conclusion: "已整理交付物",
      points: [],
      artifacts: [...rejected, ...allowed],
      risks: []
    };
    expect(validateTurnDigest(source)(value)).toEqual([]);
    expect(value.artifacts).toEqual(allowed);

    const linkAndDocs: Record<string, unknown> = {
      conclusion: "补验链接与文档",
      points: [],
      artifacts: [
        { label: "验收", ref: "https://console.example.com/#/x" },
        { label: "文本", ref: "notes/readme.txt" },
        { label: "Word", ref: "docs/plan.docx" },
        { label: "SVG图", ref: "docs/arch.svg" },
        { label: "Python", ref: "tools/gen.py" }
      ],
      risks: []
    };
    expect(validateTurnDigest("https://console.example.com/#/x notes/readme.txt docs/plan.docx docs/arch.svg tools/gen.py")(linkAndDocs)).toEqual([]);
    expect(linkAndDocs.artifacts).toEqual([
      { label: "验收", ref: "https://console.example.com/#/x" },
      { label: "文本", ref: "notes/readme.txt" },
      { label: "Word", ref: "docs/plan.docx" },
      { label: "SVG图", ref: "docs/arch.svg" }
    ]);
  });

  it("asks for a terse digest: short conclusion, at most 3 points / 2 risks, results only (no process or IDs)", () => {
    const p = turnDigestPrompt("<x/>");
    expect(p).toContain("conclusion：单行纯文本，30 字以内");
    expect(p).toContain("0～3 条，每条一个短句、30 字以内");
    expect(p).toContain("0～2 条，每条 30 字以内");
    expect(p).toMatch(/不写过程/);
    expect(p).toMatch(/提交号、ID、哈希、截图编号/);
    expect(p).toMatch(/不要放代码/);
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
  port = { complete: vi.fn(async (config: RoleModelConfig) => config.schemaVersion === "turn-assist@1"
    ? json({ quick: { replies: [{ label: "部署", text: "部署吧" }] }, digest: JSON.parse((await digest()).text) })
    : config.role === "turnDigest" ? digest() : config.role === "quickReply" ? json({ replies: [{ label: "部署", text: "部署吧" }] }) : titleReply) };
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
    const [config, call] = port.complete.mock.calls.find(([c]) => c.role === "quickReply")!;
    expect(config).toMatchObject({ schemaVersion: "turn-assist@1" });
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
    expect(digestCalls()).toHaveLength(0);
    expect(port.complete.mock.calls.filter(([c]) => c.role === "quickReply")).toHaveLength(1);
    expect(digest).toHaveBeenCalledTimes(1);
  });

  it("repairs only the missing digest and keeps the valid quick replies", async () => {
    digest.mockResolvedValueOnce(json({}));
    const { id, t } = await startTurn();
    t.sink.event(ev("codex:item:a1", "完成了，要部署吗？"));
    t.finish({ status: "completed" });
    await until(() => Object.values(mgr.store.binding(id)?.turnDigests ?? {}).some(d => d.state === "ready"));
    expect((await mgr.quickReplies(id)).state).toBe("ready");
    expect(digestCalls()).toHaveLength(1);
    expect(port.complete.mock.calls.filter(([c]) => c.role === "quickReply")).toHaveLength(1);
  });

  it("repairs only malformed quick replies without generating the digest again", async () => {
    const { id, t } = await startTurn();
    const original = port.complete.getMockImplementation()!;
    port.complete.mockImplementation(async (config: RoleModelConfig, call: unknown) => config.schemaVersion === "turn-assist@1"
      ? json({ digest: DIGEST, quick: {} }) : original(config, call));
    t.sink.event(ev("codex:item:a1", "已处理本轮独有内容"));
    t.finish({ status: "completed" });
    await until(() => Object.values(mgr.store.binding(id)?.turnDigests ?? {}).some(d => d.state === "ready"));
    expect((await mgr.quickReplies(id)).state).toBe("ready");
    const calls = port.complete.mock.calls.filter(([c]) => c.role === "quickReply");
    expect(calls.map(([c]) => c.schemaVersion)).toEqual(["turn-assist@1", "quick-reply@7"]);
    expect(calls[0]![1].prompt.split("已处理本轮独有内容")).toHaveLength(2);
    expect(digestCalls()).toHaveLength(0);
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

describe("平台处理认证和额度失败", () => {
  const assistCalls = () => port.complete.mock.calls.filter(([c]) => ["quickReply", "turnDigest", "phasePlan"].includes(c.role));
  it.each([
    ["authentication_failed", "Failed to authenticate: login expired"],
    ["account_on_hold", "Your account is on hold and can't use Claude Code."],
    ["rate_limit", "You've hit your session limit · resets 3am"],
    ["billing_error", "Insufficient credits"]
  ])("%s 纯错误自动收尾和反复补查都不调用模型", async (code, text) => {
    const { id, t } = await startTurn();
    t.sink.event(ev("error-message", text));
    t.finish({ status: "failed", code, reason: "process exited；" + text });
    await until(() => !!mgr.store.binding(id)?.turns.at(-1)?.endedAt);
    await tick(350);
    for (let i = 0; i < 2; i++) {
      const replies = await mgr.finalQuickReplies(id);
      expect(replies.replies.map(r => r.label)).toEqual(["billing_error", "rate_limit"].includes(code) ? ["恢复后继续", "重试本轮"] : ["重试本轮"]);
      expect(await mgr.ensureTurnDigest(id)).toBeUndefined();
    }
    expect(assistCalls()).toHaveLength(0);
  });

  it.each(["account_on_hold", "rate_limit"])("%s 中途失败保留成果，仅摘要有效内容", async code => {
    const { id, t } = await startTurn();
    t.sink.event(ev("a1", "认证失败：已修复登录页面的 401 错误和额度展示"));
    t.sink.event(ev("a2", "provider refusal"));
    t.finish({ status: "failed", code, reason: "exit；provider refusal" });
    await until(() => !!mgr.store.binding(id)?.turns.at(-1)?.endedAt);
    await mgr.finalQuickReplies(id);
    expect((await mgr.ensureTurnDigest(id))?.state).toBe("ready");
    expect(assistCalls().map(([c]) => c.role)).toEqual(["turnDigest"]);
    expect(assistCalls()[0]![1].prompt).toContain("已修复登录页面的 401 错误和额度展示");
    expect(assistCalls()[0]![1].prompt).not.toContain("provider refusal");
  });
});

it("正常讨论认证和额度仍能提供摘要与快捷回复", async () => {
  const { id, t } = await startTurn();
  t.sink.event(ev("normal", "认证失败：已修复 401 和额度展示，是否继续？"));
  t.finish({ status: "completed" });
  await until(() => mgr.store.binding(id)?.status === "idle");
  expect((await mgr.finalQuickReplies(id)).state).toBe("ready");
  expect((await mgr.ensureTurnDigest(id))?.state).toBe("ready");
  expect(port.complete.mock.calls.some(([c]) => c.schemaVersion === "turn-assist@1")).toBe(true);
});

it("历史额度报错无错误码，只有通用进程退出原因，不生成摘要", async () => {
  const { id, t } = await startTurn();
  t.sink.event(ev("old", "You've hit your session limit · resets 3am"));
  t.finish({ status: "interrupted", reason: "Claude Code process exited with code 1" });
  await until(() => !!mgr.store.binding(id)?.turns.at(-1)?.endedAt);
  await mgr.finalQuickReplies(id);
  expect(await mgr.ensureTurnDigest(id)).toBeUndefined();
  expect(digestCalls()).toHaveLength(0);
});
