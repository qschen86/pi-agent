import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalPrivacyProxy, PrivacyGuardEngine } from "@pi-agent/privacy-guard";
import type { RuntimeDriver, StartTurnArgs, TurnHandle, TurnSink } from "../src/driver.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { piUsage } from "../src/pi-projection.js";
import type { RuntimeKind } from "../src/types.js";

class CapturingDriver implements RuntimeDriver {
  readonly seenArgs: StartTurnArgs[] = [];
  constructor(
    readonly kind: RuntimeKind,
    private readonly replyFn: (args: StartTurnArgs) => string | Promise<string>,
    private readonly usage?: Record<string, number>
  ) {}

  async probe() {
    return {
      state: "executable" as const,
      stateReason: "ok",
      configSummary: ["fake"],
      summary: "ready",
      transport: "fake",
      capabilities: {
        create: { status: "supported" as const, reason: "ok" },
        read: { status: "supported" as const, reason: "ok" },
        stream: { status: "supported" as const, reason: "ok" },
        resume: { status: "supported" as const, reason: "ok" },
        interrupt: { status: "supported" as const, reason: "ok" },
        approval: { status: "supported" as const, reason: "ok" },
        usage: { status: "supported" as const, reason: "ok" },
        rateLimits: { status: "unsupported" as const, reason: "n/a" },
        roleInstructions: { status: "supported" as const, reason: "ok" },
        imageInput: { status: "unsupported" as const, reason: "n/a" }
      },
      models: this.kind === "pi"
        ? [{ id: "fixture/test", label: "test", isDefault: true }, { id: "other/test", label: "other" }]
        : [{ id: "default", label: "default", isDefault: true }],
      permissions: { label: "default", detail: "default" },
      identity: { authMode: "subscription", summary: "fake", source: "fake", fingerprint: `fake-fp-${this.kind}` }
    };
  }

  async startTurn(args: StartTurnArgs, sink: TurnSink): Promise<TurnHandle> {
    this.seenArgs.push(args);
    const nativeId = args.nativeSessionId ?? `native-${this.kind}-${this.seenArgs.length}`;
    sink.nativeSession(nativeId, { effectiveModel: args.model ?? "default", modelSource: "fake" });
    sink.nativeTurn(`t-${this.seenArgs.length}`);
    const reply = await this.replyFn(args);
    sink.event({
      key: `msg-${this.seenArgs.length}`,
      kind: "message",
      role: "assistant",
      text: reply,
      source: "stream",
      parserVersion: "fake@1",
      availability: "recorded"
    });
    if (this.usage) {
      const [provider, model] = args.model!.split("/");
      sink.usage(piUsage({ role: "assistant", provider, model, usage: this.usage }, nativeId)!);
    }
    return {
      done: Promise.resolve({ status: "completed", terminalObserved: true }),
      interrupt: async () => {}
    };
  }

  async listHistory() { return { items: [], coverage: "complete" as const, notes: [] }; }
  async readHistory() { return { events: [], usage: [], status: "idle" as const, coverage: "complete" as const, notes: [] }; }
  async fingerprint() { return { value: "fp-1", active: false, terminalObserved: true, lastTurnStatus: "completed" }; }
  async findClientMessage() { return true; }
  async rateLimits() { return undefined; }
  async shutdown() {}
  stop() {}
}

const dirs: string[] = [];
const managers: RuntimeSessionManager[] = [];
const proxies: LocalPrivacyProxy[] = [];

function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (managers.length) managers.pop()!.shutdown();
  while (proxies.length) await proxies.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function piFixture(reply: (args: StartTurnArgs) => string | Promise<string>, opts: { usage?: Record<string, number>; ownProxy?: boolean } = {}) {
  const workspace = tempDir("rt-priv-ws-");
  const piSourceAgentDir = tempDir("rt-priv-pi-");
  const entry = { apiKey: "synthetic-test-value", baseUrl: "https://mock.invalid" };
  writeFileSync(join(piSourceAgentDir, "models.json"), JSON.stringify({ providers: { fixture: entry, other: entry } }));
  const engine = new PrivacyGuardEngine({ config: { lexicon: [{ id: "test", value: "虚构名称" }] } });
  const proxy = new LocalPrivacyProxy({ engine, fetchImpl: async () => Response.json({ ok: true }) });
  if (!opts.ownProxy) {
    await proxy.start();
    proxies.push(proxy);
  }
  const pi = new CapturingDriver("pi", reply, opts.usage);
  const mgr = new RuntimeSessionManager({
    dataDir: tempDir("rt-priv-data-"), skipRecovery: true, drivers: { pi },
    privacy: { engine, piSourceAgentDir, ...(opts.ownProxy ? {} : { proxy }) }
  });
  managers.push(mgr);
  mgr.updateSettings({ workspaceRoots: [workspace] }, "test");
  const profile = await mgr.probe("pi");
  let seq = 0;
  const turn = async (model = "fixture/test") => {
    const { session } = await mgr.create({
      idempotencyKey: `k-priv-pi-${++seq}`, runtimeKind: "pi", workspace, model,
      prompt: "虚构名称", confirmedProfileVersion: profile.checkedAt
    }, "test");
    const end = () => mgr.store.events(session.platformSessionId).find(e => e.kind === "turn-status" && e.status === "completed");
    await waitUntil(() => !!end());
    return end()!;
  };
  return { mgr, pi, proxy, turn, engine, piSourceAgentDir };
}

async function postModel(args: StartTurnArgs, body = JSON.stringify({ messages: [{ role: "user", content: args.prompt }] })) {
  const res = await fetch(args.privacyProxy!.baseUrl + "/v1/chat/completions", {
    method: "POST", headers: { "content-type": "application/json" }, body
  });
  return res.text();
}

async function waitUntil(pred: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for condition");
}

describe("RuntimeSessionManager privacy guard integration", () => {
  it("silently anonymizes outbound prompt, restores assistant message, and attaches privacyStats on turn-status", async () => {
    const dataDir = tempDir("rt-priv-data-");
    const workspace = tempDir("rt-priv-ws-");
    const engine = new PrivacyGuardEngine({
      config: {
        enabled: true,
        defaultProfile: "balanced",
        lexicon: [{ id: "fam1", value: "张小明", entityType: "PERSON", label: "家人" }]
      }
    });

    const codex = new CapturingDriver("codex", (args) => `已记录：${args.prompt}`);
    const mgr = new RuntimeSessionManager({
      dataDir,
      skipRecovery: true,
      drivers: { codex },
      privacy: { engine }
    });
    managers.push(mgr);
    mgr.updateSettings({ workspaceRoots: [workspace] }, "test");
    const profile = await mgr.probe("codex");

    const phone = ["139", "1234", "9876"].join("");
    const created = await mgr.create({
      idempotencyKey: "k-priv-1",
      runtimeKind: "codex",
      workspace,
      prompt: `通知张小明拨打 ${phone}`,
      confirmedProfileVersion: profile.checkedAt
    }, "test");
    const pid = created.session.platformSessionId;

    await waitUntil(() => mgr.store.events(pid).some((e) => e.kind === "turn-status" && e.status === "completed"));

    // 1. 发给外部 driver 的 prompt 已被脱敏
    expect(codex.seenArgs).toHaveLength(1);
    expect(codex.seenArgs[0].prompt).not.toContain("张小明");
    expect(codex.seenArgs[0].prompt).not.toContain(phone);
    expect(codex.seenArgs[0].prompt).toContain("⟪PII:PERSON:1⟫");
    expect(codex.seenArgs[0].prompt).toContain("⟪PII:PHONE:1⟫");

    // 2. 落库给用户看到的助手消息已无感还原
    const events = mgr.store.events(pid);
    const assistant = events.find((e) => e.kind === "message" && e.role === "assistant");
    expect(assistant?.text).toBe(`已记录：通知张小明拨打 ${phone}`);

    // 3. 轮次结束事件挂载了 privacyStats，供前端独立隐私 icon 展示，且不含明文
    const turnEnd = events.find((e) => e.kind === "turn-status");
    expect(turnEnd?.privacyStats).toBeDefined();
    expect(turnEnd?.privacyStats?.protectedCount).toBe(2);
    expect(turnEnd?.privacyStats?.restoredCount).toBe(2);
    expect(turnEnd?.privacyStats?.scope).toBe("app-io");
    expect(JSON.stringify(turnEnd?.privacyStats)).not.toContain(phone);
    expect(JSON.stringify(turnEnd?.privacyStats)).not.toContain("张小明");
    expect(mgr.privacyProxyHealth?.()?.state).toBe("unverified");
  });

  it("Pi 代理启动失败后未走代理不得报告正常，后续注册成功但无流量也不能解除", async () => {
    const { mgr, turn } = await piFixture(() => "回复", { ownProxy: true });
    const start = vi.spyOn(LocalPrivacyProxy.prototype, "start").mockRejectedValueOnce(new Error("unavailable"));
    const fallback = await turn();
    expect(fallback.privacyStats).toMatchObject({ scope: "app-io", bypassed: true, proxyRequests: 0 });
    await turn();
    expect(start).toHaveBeenCalledTimes(2);
    expect(mgr.privacyProxyHealth()).toMatchObject({ state: "degraded", reason: "proxy-unavailable", verifiedRequests: 0, degradedTurns: 1 });
  });

  it("Pi 代理注册失败立即报降级，保留输入脱敏，其他供应商成功不能清除异常", async () => {
    let duringDispatch: unknown;
    const { mgr, proxy, turn, pi } = await piFixture(async args => {
      duringDispatch = mgr.privacyProxyHealth?.();
      return args.privacyProxy ? postModel(args) : "回退";
    });
    vi.spyOn(proxy, "registerRoute").mockImplementationOnce(() => { throw new Error("private-error-detail"); });
    const fallback = await turn();
    expect(pi.seenArgs[0].privacyProxy).toBeUndefined();
    expect(pi.seenArgs[0].prompt).not.toContain("虚构名称");
    expect(fallback.privacyStats).toMatchObject({ scope: "app-io", protectedCount: 1, bypassed: true });
    expect(fallback.privacyGuard).toBeUndefined();
    expect(duringDispatch).toMatchObject({ state: "degraded", reason: "proxy-unavailable", degradedTurns: 1 });
    expect(JSON.stringify([mgr.privacyProxyHealth(), fallback.privacyStats])).not.toContain("private-error-detail");
    await turn("other/test");
    expect(mgr.privacyProxyHealth()).toMatchObject({ state: "degraded", verifiedRequests: 1, degradedTurns: 1 });
    const verified = await turn();
    expect(verified.privacyGuard).toMatchObject({ active: true, scope: "full-proxy", proxyRequests: 1 });
    expect(mgr.privacyProxyHealth()).toMatchObject({ state: "verified", verifiedRequests: 2, degradedTurns: 1 });
  });

  it("Pi 并发时较早的成功请求晚到，不能抹掉之后出现的代理故障", async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const { mgr, pi, turn, proxy } = await piFixture(async args => {
      if (!args.privacyProxy) return "回退";
      await blocked;
      return postModel(args);
    });
    const earlier = turn();
    try {
      await waitUntil(() => pi.seenArgs.length === 1);
      vi.spyOn(proxy, "registerRoute").mockImplementationOnce(() => { throw new Error("unavailable"); });
      const failed = await turn();
      expect(failed.privacyStats?.bypassed).toBe(true);
    } finally {
      release();
      await earlier;
    }
    expect(mgr.privacyProxyHealth()).toMatchObject({ state: "degraded", verifiedRequests: 1, degradedTurns: 1 });
  });

  it("Pi 已验证后发生降级，同供应商的新请求成功也要等降级回合结束才恢复正常", async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const { mgr, pi, turn, proxy } = await piFixture(async args => {
      if (args.privacyProxy) return postModel(args);
      await blocked;
      return "回退";
    });
    await turn();
    expect(mgr.privacyProxyHealth()).toMatchObject({ state: "verified", verifiedRequests: 1 });

    vi.spyOn(proxy, "registerRoute").mockImplementationOnce(() => { throw new Error("unavailable"); });
    const fallback = turn();
    try {
      await waitUntil(() => pi.seenArgs.length === 2);
      expect(pi.seenArgs[1].privacyProxy).toBeUndefined();
      const degraded = { state: "degraded", reason: "proxy-unavailable", degradedTurns: 1 };
      expect(mgr.privacyProxyHealth()).toMatchObject({ ...degraded, verifiedRequests: 1 });
      await turn();
      expect(mgr.privacyProxyHealth()).toMatchObject({ ...degraded, verifiedRequests: 2 });
    } finally {
      release();
      await fallback;
    }
    const recovered = mgr.privacyProxyHealth();
    expect(recovered).toMatchObject({ state: "verified", verifiedRequests: 2, degradedTurns: 1 });
    expect(recovered.reason).toBeUndefined();
  });

  it("Pi 找不到上游时报告回退，主动关闭不增加降级次数", async () => {
    const { mgr, turn, engine, piSourceAgentDir } = await piFixture(() => "回复");
    rmSync(join(piSourceAgentDir, "models.json"));
    const fallback = await turn();
    expect(fallback.privacyStats?.bypassed).toBe(true);
    expect(mgr.privacyProxyHealth()).toMatchObject({ state: "degraded", reason: "upstream-unavailable", degradedTurns: 1 });
    engine.updateConfig({ enabled: false });
    const off = await turn();
    expect(off.privacyStats).toBeUndefined();
    expect(mgr.privacyProxyHealth().degradedTurns).toBe(1);
  });

  it("Pi 注册路由后未发送正文，不能仅凭注册标记本轮已受保护", async () => {
    const { mgr, turn } = await piFixture(() => "回复");
    const end = await turn();
    expect(end.privacyGuard).toBeUndefined();
    expect(mgr.privacyProxyHealth()).toMatchObject({ state: "unverified", verifiedRequests: 0, degradedTurns: 0 });
  });

  it("Pi 代理拒绝请求后，全零用量记录不能把拒绝告警改成旁路告警", async () => {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
    const { mgr, turn } = await piFixture(args => postModel(args, "{"), { usage });
    const end = await turn();
    expect(mgr.privacyProxyHealth()).toMatchObject({ state: "degraded", reason: "request-rejected", verifiedRequests: 0 });
    expect(end.privacyStats?.bypassed).toBeUndefined();
    expect(end.privacyGuard).toBeUndefined();
  });

  it("Pi 代理拒绝过请求但本轮仍有真实用量，保留旁路告警", async () => {
    const { mgr, turn } = await piFixture(args => postModel(args, "{"), { usage: { totalTokens: 1 } });
    const end = await turn();
    expect(mgr.privacyProxyHealth()).toMatchObject({ state: "degraded", reason: "no-proxy-request", verifiedRequests: 0 });
    expect(end.privacyStats?.bypassed).toBe(true);
  });

  it.each<Record<string, number>>([
    { input: 120, output: 40, totalTokens: 160 },
    { input: 0, output: 0, cacheRead: 100 },
    { input: 0, output: 0, cacheWrite: 100 }
  ])("Pi 有用量却没有实际代理请求，告警旁路（%j）", async usage => {
    const { mgr, turn } = await piFixture(() => "回复", { usage });
    const end = await turn();
    expect(end.privacyStats).toMatchObject({ bypassed: true, proxyRequests: 0 });
    expect(mgr.privacyProxyHealth?.()).toMatchObject({ state: "degraded", reason: "no-proxy-request", verifiedRequests: 0 });
  });

  it("Pi 拒绝的请求不算成功，同轮有其他成功请求也保留降级告警", async () => {
    const { mgr, turn } = await piFixture(async args => {
      await postModel(args, "{");
      return postModel(args);
    }, { usage: { input: 120, output: 40, totalTokens: 160 } });
    const end = await turn();
    expect(end.privacyStats?.proxyRequests).toBe(1);
    expect(mgr.privacyProxyHealth()).toMatchObject({ state: "degraded", reason: "request-rejected", verifiedRequests: 1, degradedTurns: 1 });
  });
});
