import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PrivacyGuardEngine } from "@pi-agent/privacy-guard";
import type { RuntimeDriver, StartTurnArgs, TurnHandle, TurnSink } from "../src/driver.js";
import { RuntimeSessionManager } from "../src/manager.js";
import type { RuntimeKind } from "../src/types.js";

class CapturingDriver implements RuntimeDriver {
  readonly seenArgs: StartTurnArgs[] = [];
  constructor(
    readonly kind: RuntimeKind,
    private readonly replyFn: (args: StartTurnArgs) => string,
    private readonly emitUsage = false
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
        roleInstructions: { status: "unsupported" as const, reason: "n/a" },
        imageInput: { status: "unsupported" as const, reason: "n/a" }
      },
      models: [{ id: this.kind === "pi" ? "deepseek/deepseek-flash" : "default", label: "default", isDefault: true }],
      permissions: { label: "default", detail: "default" },
      identity: { authMode: "subscription", summary: "fake", source: "fake", fingerprint: `fake-fp-${this.kind}` }
    };
  }

  async startTurn(args: StartTurnArgs, sink: TurnSink): Promise<TurnHandle> {
    this.seenArgs.push(args);
    const nativeId = args.nativeSessionId ?? `native-${this.kind}-${this.seenArgs.length}`;
    sink.nativeSession(nativeId, { effectiveModel: args.model ?? "default", modelSource: "fake" });
    sink.nativeTurn(`t-${this.seenArgs.length}`);
    const reply = this.replyFn(args);
    sink.event({
      key: `msg-${this.seenArgs.length}`,
      kind: "message",
      role: "assistant",
      text: reply,
      source: "stream",
      parserVersion: "fake@1",
      availability: "recorded"
    });
    if (this.emitUsage) {
      sink.usage({
        usageScope: "request",
        counterMode: "delta",
        model: args.model ?? "default",
        raw: { input_tokens: 120, output_tokens: 40 },
        input: 120,
        output: 40,
        total: 160,
        semantics: "fake test usage",
        sourceRef: `fake:${this.seenArgs.length}`,
        requestId: `req-${this.seenArgs.length}`,
        sampledAt: new Date().toISOString(),
        reliability: "complete"
      });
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

function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (managers.length) managers.pop()!.shutdown();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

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
  });

  it("wires local privacy proxy for Claude Code turns and omits privacyStats when no sensitive data matched", async () => {
    const dataDir = tempDir("rt-priv-claude-");
    const workspace = tempDir("rt-priv-cws-");
    const engine = new PrivacyGuardEngine({ config: { enabled: true, defaultProfile: "balanced" } });
    const claude = new CapturingDriver("claude-code", () => "你好，一切正常。");
    const mgr = new RuntimeSessionManager({
      dataDir,
      skipRecovery: true,
      drivers: { "claude-code": claude },
      privacy: { engine }
    });
    managers.push(mgr);
    mgr.updateSettings({ workspaceRoots: [workspace] }, "test");
    const profile = await mgr.probe("claude-code");

    const created = await mgr.create({
      idempotencyKey: "k-priv-claude-1",
      runtimeKind: "claude-code",
      workspace,
      prompt: "帮我看下今天天气",
      confirmedProfileVersion: profile.checkedAt
    }, "test");
    const pid = created.session.platformSessionId;

    await waitUntil(() => mgr.store.events(pid).some((e) => e.kind === "turn-status" && e.status === "completed"));

    // Claude Code 走本地 Proxy 全链路，且原 prompt 不改写
    expect(claude.seenArgs[0].privacyProxy?.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/r\/[a-f0-9]+$/);
    expect(claude.seenArgs[0].privacyProxy?.protocol).toBe("anthropic");
    expect(claude.seenArgs[0].prompt).toBe("帮我看下今天天气");

    // 本轮无敏感信息命中：不挂 privacyStats（前端收起态不显示隐私 icon），但记录 privacyGuard 供展开态核验
    const turnEnd = mgr.store.events(pid).find((e) => e.kind === "turn-status");
    expect(turnEnd?.privacyStats).toBeUndefined();
    expect(turnEnd?.privacyGuard).toEqual({ active: true, scope: "full-proxy", profile: "balanced", proxyRequests: 0 });
  });

  it("flags privacyStats.bypassed when a full-proxy turn emits model usage with zero proxy requests", async () => {
    const dataDir = tempDir("rt-priv-bypass-");
    const workspace = tempDir("rt-priv-bws-");
    const engine = new PrivacyGuardEngine({ config: { enabled: true, defaultProfile: "balanced" } });
    const claude = new CapturingDriver("claude-code", () => "已直连模型并返回结果。", true);
    const mgr = new RuntimeSessionManager({
      dataDir,
      skipRecovery: true,
      drivers: { "claude-code": claude },
      privacy: { engine }
    });
    managers.push(mgr);
    mgr.updateSettings({ workspaceRoots: [workspace] }, "test");
    const profile = await mgr.probe("claude-code");

    const created = await mgr.create({
      idempotencyKey: "k-priv-bypass-1",
      runtimeKind: "claude-code",
      workspace,
      prompt: "测试直连旁路告警",
      confirmedProfileVersion: profile.checkedAt
    }, "test");
    const pid = created.session.platformSessionId;

    await waitUntil(() => mgr.store.events(pid).some((e) => e.kind === "turn-status" && e.status === "completed"));

    const turnEnd = mgr.store.events(pid).find((e) => e.kind === "turn-status");
    expect(turnEnd?.privacyStats?.bypassed).toBe(true);
    expect(turnEnd?.privacyStats?.proxyRequests).toBe(0);
    expect(turnEnd?.privacyStats?.bypassReason).toContain("0 次模型请求");
  });
});
