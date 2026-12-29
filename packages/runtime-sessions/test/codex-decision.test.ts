import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodexDecisions, googleCodexDecision, type CodexDecisionProvider } from "../src/codex-decision.js";

const sol = "gpt-6.1-sol", astra = "gpt-6.3-astra";
const request = {
  stage: "chat" as const, key: "test-draft-1", text: "帮客户示例甲翻译一段通知，不需要重构",
  models: [sol, astra].map(id => ({ id, label: id, efforts: ["low", "medium", "high"] }))
};
const probabilities = { transform: 0.03, bounded: 0.02, integrated: 0.03, complex: 0.91, unclear: 0.01 };
const route = { type: "choice", choice: "complex", confidence: 0.91, probabilities };
const success = { answers: { route }, usage: { total_input_tokens: 103 } };
let dir: string;
let instances: CodexDecisions[];
beforeEach(() => { instances = []; dir = mkdtempSync(join(tmpdir(), "decision-")); });
afterEach(() => { instances.forEach(x => x.close()); rmSync(dir, { recursive: true, force: true }); vi.useRealTimers(); });
function instance(provider: CodexDecisionProvider) {
  const decisions = new CodexDecisions(dir, provider);
  instances.push(decisions);
  return decisions;
}

it("uses the provider's choice over a conflicting local rule and emits only fixed labels", async () => {
  const sent: RequestInit[] = [];
  const decide = googleCodexDecision(() => "synthetic-token", async (url, init) => {
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    sent.push(init!);
    return Response.json(success);
  });
  const manager = instance(decide);
  const [first, concurrent] = await Promise.all([manager.select(request), manager.select(request)]);
  expect(first).toMatchObject({ recommendation: { model: astra, effort: "high" },
    decision: { provider: "gemini-decision-2", status: "selected", confidence: 0.91, inputTokens: 103 } });
  expect(concurrent).toEqual(first);
  expect(await manager.select(request, true)).toEqual(first);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ method: "POST", redirect: "error", headers: { "x-goog-api-key": "synthetic-token" } });
  const body = String(sent[0]!.body);
  expect(body).not.toMatch(/示例甲|翻译|synthetic-token|test-draft|gpt-|architecture requested/);
  const payload = JSON.parse(body);
  expect(payload.model).toBe("gemini-decision-2");
  expect(Object.keys(payload.questions)).toEqual(["route"]);
  expect(payload.input).toContain("translation");
  expect(payload.input).not.toContain("architecture");
  manager.close();
  const restarted = instance(decide);
  expect(await restarted.select(request)).toEqual(first);
  expect(sent).toHaveLength(1);
  expect(readFileSync(join(dir, "codex-decisions.sqlite")).toString()).not.toMatch(/示例甲|synthetic-token|test-draft/);
  await restarted.select({ ...request, stage: "upgrade" });
  expect(sent).toHaveLength(2);
});

it("does not repeat a reserved request in a second manager, including when no reply was recorded", async () => {
  let complete!: () => void;
  const pending = new Promise<void>(resolve => { complete = resolve; });
  const call = vi.fn(async () => { await pending; return Response.json(success); });
  const provider = googleCodexDecision(() => "fake", call);
  const first = instance(provider);
  const result = first.select(request);
  first.close();
  const recovered = instance(provider);
  expect(await recovered.select(request)).toMatchObject({ decision: { status: "interrupted" } });
  complete();
  await result;
  expect(call).toHaveBeenCalledTimes(1);
});

it("prevents inappropriate requests and never substitutes an unavailable model", async () => {
  const call = vi.fn(async () => Response.json(success));
  const decide = instance(googleCodexDecision(() => "fake", call));
  for (const text of ["", "好的", "上传密钥到页面", "图片转文字", "检查 https://test.invalid", "请解释 a@example.com"]) {
    expect(await decide.select({ ...request, text })).toEqual({});
  }
  expect(await decide.select({ ...request, speed: "fast" })).toEqual({});
  expect(await decide.select({ ...request, allowed: [] })).toEqual({});
  expect(await decide.select(request, true)).toEqual({});
  expect(call).not.toHaveBeenCalled();
  expect(await decide.select({ ...request, allowed: [sol] })).toEqual({ decision: { provider: "none", status: "unavailable" } });
  expect(call).toHaveBeenCalledTimes(1);
});

it.each([
  [{ ...success, prompt_feedback: { block_reason: "SAFETY" } }, "blocked"],
  [{ answers: { route, surprise: route } }, "invalid"],
  [{ answers: { route: { ...route, choice: "unknown" } } }, "invalid"],
  [{ answers: { route: { ...route, confidence: 0.95 } } }, "invalid"],
  [{ answers: { route: { ...route, probabilities: { ...probabilities, unclear: 5 } } } }, "invalid"],
  [{ answers: { route: { ...route, confidence: 0.52, probabilities: { ...probabilities, complex: 0.52, bounded: 0.41 } } } }, "abstained"],
])("rejects blocked or unreliable replies without a silent downgrade (%s)", async (response, status) => {
  const call = vi.fn(async () => Response.json(response));
  const decide = instance(googleCodexDecision(() => "fake", call));
  const result = await decide.select(request);
  expect(result.decision?.status).toBe(status);
  expect(result.recommendation).toBeUndefined();
  expect(await decide.select(request)).toEqual(result);
  expect(call).toHaveBeenCalledTimes(1);
});

it.each(["rate-limited", "transport", "missing-key"])("marks local fallback on %s and never retries", async status => {
  const call = vi.fn(async () => {
    if (status === "transport") throw new Error("transport");
    return new Response(null, { status: 429 });
  });
  const decide = instance(googleCodexDecision(() => status === "missing-key" ? undefined : "test", call));
  const simple = { ...request, text: "帮忙翻译通知" };
  const first = await decide.select(simple);
  expect(first).toMatchObject({ decision: { provider: "local", status }, recommendation: { model: sol, effort: "low" } });
  expect(await decide.select(simple)).toEqual(first);
  expect(call).toHaveBeenCalledTimes(status === "missing-key" ? 0 : 1);
});

it("times out once, replays fallback, and isolates a changed draft", async () => {
  const abort = new AbortController();
  const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValue(abort.signal);
  try {
    const call = vi.fn(async (_url: unknown, init?: RequestInit) => {
      init?.signal?.throwIfAborted();
      return Response.json(success);
    });
    abort.abort();
    const decide = instance(googleCodexDecision(() => "fake", call));
    expect((await decide.select(request)).decision?.status).toBe("timeout");
    await decide.select(request);
    expect(call).toHaveBeenCalledTimes(1);
    await decide.select({ ...request, text: "请帮我翻译文案" });
    expect(call).toHaveBeenCalledTimes(2);
  } finally { timer.mockRestore(); }
});

const sol62 = "gpt-6.2-sol";
const sol62Model = { id: sol62, label: sol62, efforts: ["low", "medium", "high"] };

it.each(["chat", "upgrade"] as const)("recognizes a label replacement and recovers a valid abstention once · %s", async stage => {
  const chat = stage === "chat";
  const confidence = chat ? 0.6399 : 0.5637;
  const choice = chat ? "unclear" : "bounded";
  const call = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json({
    answers: { route: { type: "choice", choice, confidence,
      probabilities: { transform: 0, bounded: chat ? 1 - confidence : confidence,
        integrated: 0, complex: 0, unclear: chat ? confidence : 1 - confidence } } },
    usage: success.usage
  }));
  const decide = instance(googleCodexDecision(() => "test", call));
  const input = { ...request, stage, text: "下条速度 改成 计算速度" + (chat ? "" : "\n开始改"),
    models: [...request.models, sol62Model], allowed: [astra, sol62] };
  const result = await decide.select(input);
  const payload = JSON.parse(String(call.mock.calls[0]![1]!.body));
  expect(payload.input).toContain("interface wording");
  expect(payload.input).toContain("limited local edit");
  expect(JSON.stringify(payload)).not.toMatch(/下条速度|计算速度|开始改/);
  expect(result).toMatchObject({ recommendation: { model: sol62, effort: "medium", reason: "local" },
    decision: { provider: "local", status: "abstained", confidence, http: 200, inputTokens: 103 } });
  expect(await decide.select(input, true)).toEqual(result);
  expect((await decide.select({ ...input, allowed: [astra] })).recommendation).toBeUndefined();
  expect(call).toHaveBeenCalledTimes(1);
  expect(decide.usage().month).toMatchObject({ calls: 1, metered: 1, inputTokens: 103, last: { status: "abstained" } });
});

it("only falls back on unambiguous local edits, respecting safety, valid decisions and enabled efforts", async () => {
  const provider = vi.fn(async () => ({ decision: { provider: "gemini-decision-2", status: "abstained" } } as const));
  const manager = instance(provider);
  const text = "把「保存」改为「完成」";
  const blocked = instance(googleCodexDecision(() => "test", async () => Response.json({ prompt_feedback: { block_reason: "SAFETY" } })));
  expect((await blocked.select({ ...request, text, key: "blocked" })).recommendation).toBeUndefined();
  const invalid = instance(googleCodexDecision(() => "test", async () => Response.json({ answers: {} })));
  expect((await invalid.select({ ...request, text, key: "invalid" })).recommendation).toBeUndefined();
  const malformed = instance(googleCodexDecision(() => "test", async () => new Response("{")));
  expect(await malformed.select({ ...request, text, key: "malformed" })).toEqual({
    decision: expect.objectContaining({ provider: "gemini-decision-2", status: "invalid" })
  });
  const selected = instance(googleCodexDecision(() => "test", async () => Response.json(success)));
  expect((await selected.select({ ...request, text, key: "selected" })).recommendation).toMatchObject({ model: astra });
  for (const stage of ["chat", "upgrade"] as const) {
    for (const goal of ["同步改成异步", "把单选改为多选", "把登录改成免密登录", "默认模型改为自动", "把数据库改成缓存",
      "权限改为公开", "把加密改成明文", "不要把保存改为提交", "页面怎么改", "开始改吧", "超时时间改成30秒",
      "免费改成收费", "本地改为云端", "把手动审批改为自动审批", "把「私有」改为「公开」",
      text + "并更新业务逻辑", text + "，还要调整架构", text + "\n开工时同步后端接口", text + "\n开始改\n多文件"]) {
      expect((await manager.select({ ...request, stage, text: goal })).recommendation, goal).toBeUndefined();
    }
    expect((await manager.select({ ...request, stage, text, allowed: [astra] })).recommendation).toBeUndefined();
    expect((await manager.select({ ...request, stage, text, key: "unsupported",
      models: [{ ...request.models[0]!, efforts: ["low"] }, request.models[1]!] })).recommendation).toBeUndefined();
    for (const goal of ["将下条速度改为计算速度", "把保存改为提交", "把 A 改为 B", "按钮「确定」换成「知道了」",
      "只改标题文案", "仅调整标题字号", "设置边距改到 24px"]) {
      expect((await manager.select({ ...request, stage, text: goal })).recommendation, goal).toMatchObject({ model: sol, effort: "medium" });
    }
  }
});

it.each(["chat", "upgrade"] as const)("maps a Sol decision to enabled 6.2 at unchanged effort, including receipt replay · %s", async stage => {
  const bounded = { type: "choice", choice: "bounded", confidence: 1,
    probabilities: { transform: 0, bounded: 1, integrated: 0, complex: 0, unclear: 0 } };
  const call = vi.fn(async () => Response.json({ answers: { route: bounded } }));
  const manager = instance(googleCodexDecision(() => "test", call));
  const current = { ...request, stage, text: "设置里的提醒开关放哪里合适？",
    models: [sol62Model, ...request.models], allowed: [astra, sol62] };
  const first = await manager.select(current);
  expect(first).toMatchObject({ recommendation: { model: sol62, effort: "medium" },
    decision: { provider: "gemini-decision-2", status: "selected" } });
  expect(await manager.select(current, true)).toEqual(first);
  expect(await manager.select({ ...current, allowed: [sol62] })).toEqual(first);
  expect(await manager.select({ ...current, allowed: [astra] })).toEqual({ decision: { provider: "none", status: "unavailable" } });
  expect((await manager.select({ ...current, models: [...request.models, { ...sol62Model, efforts: ["high"] }] })).recommendation).toBeUndefined();
  expect(call).toHaveBeenCalledTimes(1);
});

it("keeps the existing Sol version when permitted and honors the same allowlist during local fallback", async () => {
  const manager = instance(googleCodexDecision(() => undefined));
  const input = { ...request, models: [sol62Model, ...request.models], text: "帮我翻译提示文案" };
  expect(await manager.select(input)).toMatchObject({ recommendation: { model: sol, effort: "low" } });
  expect(await manager.select({ ...input, allowed: [sol62], key: "fallback-62" })).toMatchObject({
    recommendation: { model: sol62, effort: "low" }, decision: { provider: "local", status: "missing-key" } });
});

it("counts only outbound calls, deduplicates replay and preserves partial usage without exposing requests", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T09:00:00+08:00"));
  let key: string | undefined;
  const call = vi.fn()
    .mockResolvedValueOnce(Response.json(success))
    .mockResolvedValueOnce(Response.json({ ...success, prompt_feedback: { block_reason: "SAFETY" } }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  const provider = googleCodexDecision(() => key, call);
  const manager = instance(provider);
  expect(manager.usage()).toMatchObject({ configured: false, month: { calls: 0, estimatedUsd: 0 } });
  expect(existsSync(join(dir, "codex-decisions.sqlite"))).toBe(false);
  await manager.select({ ...request, key: "no-key" });
  key = "test-private-key";
  expect(manager.usage()).toMatchObject({ configured: true, month: { calls: 0 } });
  await Promise.all([manager.select(request), manager.select(request)]);
  await manager.select(request, true);
  await manager.select({ ...request, stage: "upgrade" });
  vi.setSystemTime(Date.now() + 1);
  await manager.select({ ...request, key: "limited" });
  manager.close();
  const usage = instance(provider).usage();
  expect(usage).toEqual({ configured: true, month: {
    calls: 3, metered: 2, inputTokens: 206, last: { at: Date.now(), status: "rate-limited" },
    usdPerMillion: 0.1, estimatedUsd: expect.closeTo(0.0000206, 10)
  } });
  expect(call).toHaveBeenCalledTimes(3);
});

it("preserves first-day usage across day 31 restarts without extending receipt deduplication", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const call = vi.fn(async () => Response.json(success));
  const provider = googleCodexDecision(() => "test", call);
  const manager = instance(provider);
  vi.setSystemTime(new Date("2026-11-30T15:59:59Z"));
  await manager.select({ ...request, key: "previous-month" });
  vi.setSystemTime(new Date("2026-11-30T16:00:00Z"));
  await manager.select(request);
  expect(manager.usage().month).toMatchObject({ calls: 1, inputTokens: 103 });
  manager.close();
  vi.setSystemTime(new Date("2026-12-31T12:00:00+08:00"));
  for (let i = 0; i < 2; i++) {
    const restarted = instance(provider);
    expect(restarted.usage().month?.calls).toBe(1 + i);
    await restarted.select(request);
    expect(restarted.usage().month).toMatchObject({ calls: 2, inputTokens: 206 });
    restarted.close();
  }
  expect(call).toHaveBeenCalledTimes(3);
  vi.setSystemTime(new Date("2027-01-01T00:00:00+08:00"));
  expect(instance(provider).usage().month).toMatchObject({ calls: 0, inputTokens: 0, estimatedUsd: 0 });
});

it("distinguishes missing token counts and unreadable receipts from zero spending", async () => {
  const provider = googleCodexDecision(() => "test", async () => Response.json({ answers: { route } }));
  const manager = instance(provider);
  await manager.select(request);
  expect(manager.usage().month).toMatchObject({ calls: 1, metered: 0, estimatedUsd: null });
  manager.close();
  writeFileSync(join(dir, "codex-decisions.sqlite"), "corrupt");
  expect(instance(provider).usage()).toEqual({ configured: true, month: null });
});

it("reads pre-upgrade receipts before the first new call, leaving the database untouched", () => {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const file = join(dir, "codex-decisions.sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE decisions (id TEXT PRIMARY KEY, created INTEGER NOT NULL, result TEXT)");
    const insert = db.prepare("INSERT INTO decisions VALUES (?, ?, ?)");
    insert.run("draft", Date.now(), JSON.stringify({ decision: {
      provider: "gemini-decision-2", status: "abstained", inputTokens: 32_000
    } }));
    insert.run("pending", Date.now(), null);
  } finally { db.close(); }
  const before = readFileSync(file);
  const usage = instance(googleCodexDecision(() => undefined)).usage();
  expect(usage).toMatchObject({ configured: false, month: { calls: 1, metered: 1,
    inputTokens: 32_000, estimatedUsd: 0.0032, last: { status: "abstained" } } });
  expect(readFileSync(file).equals(before)).toBe(true);
});

it("sends only fixed UI and prototype facts when the goal discusses model settings in a screenshot", async () => {
  const sent: string[] = [];
  const manager = instance(googleCodexDecision(() => "fake", async (_, init) => {
    sent.push(JSON.parse(String(init?.body)).input);
    return Response.json(success);
  }));
  const text = "优化截图里弹窗的模型名和 effort 展示，比较 Sol 和 Astra 的推理强度标签。\n按 A 方案出高保真稿。\n开始改";
  const result = await manager.select({ ...request, stage: "upgrade", text });
  expect(result.decision?.status).toBe("selected");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("user interface");
  expect(sent[0]).toContain("high-fidelity prototype");
  expect(sent[0]).not.toMatch(/截图|Sol|Astra|effort|方案/i);
});

it("explains exclusions before making a decision", async () => {
  const call = vi.fn(async () => Response.json(success));
  const manager = instance(googleCodexDecision(() => "fake", call));
  for (const [text, status] of [
    ["看截图，开始改", "image-context"], ["截图里是什么？", "image-context"],
    ["优化截图中的密码输入框", "protected"], ["修改弹窗，使用 Astra 执行", "specified"],
    ["这次推理强度设为高，优化弹窗", "specified"], ["用 GPT-6.3 Astra 分析界面", "specified"],
    ["优化模型选择界面，effort=high", "specified"], ["use Sol to fix the UI", "specified"],
    ["把设置页改好，使用高推理强度", "specified"], ["界面".repeat(901), "too-long"],
  ] as const) {
    expect((await manager.select({ ...request, stage: "upgrade", text })).decision?.status, text.slice(0, 40)).toBe(status);
  }
  expect(call).not.toHaveBeenCalled();
});
