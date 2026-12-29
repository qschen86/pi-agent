import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildTurnCacheStats,
  CacheMonitor,
  cacheExpectedMinHitRate,
  cacheWarmWindowMs,
  computePrefixFingerprint,
  diffPrefixFields,
  encodeAntigravityStepMetadataForTest,
  evaluateTurnCache,
  readAntigravityTurnBoundaries,
  readCodexTurnBoundaries,
  summarizeCacheHealth,
  summarizeCacheWindow,
  type CacheAlertEvent,
  type SessionBinding,
  type UsageRecord
} from "../src/index.js";
import { stableBrowserBridgePath, startPlatformBrowser } from "../src/platform-browser.js";
import { antigravityBrowserMcpArgs, antigravityCapabilityMcp } from "../src/mcp-access.js";
import { stableBridgePath } from "../src/stable-bridge-path.js";

const dirs: string[] = [];
const tmpDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe("cache-monitor 跨回合前缀稳定性契约", () => {
  it("同会话连续两轮 startPlatformBrowser 生成的 MCP 前缀指纹在各 runtime 下完全一致", async () => {
    const ws = tmpDir("cm-ws-");
    const b1 = await startPlatformBrowser({ sessionId: "rt-contract-1", turnId: "t1", workspace: ws, outputDir: join(ws, ".pb"), event: () => {} });
    const b2 = await startPlatformBrowser({ sessionId: "rt-contract-1", turnId: "t2", workspace: ws, outputDir: join(ws, ".pb"), event: () => {} });
    try {
      for (const runtimeKind of ["antigravity", "codex", "pi"] as const) {
        const fp1 = computePrefixFingerprint({ runtimeKind, roleInstructions: "固定系统提示", platformBrowser: b1.access, model: "m1", platformSha: "sha1", cliVersion: "1.0.0" });
        const fp2 = computePrefixFingerprint({ runtimeKind, roleInstructions: "固定系统提示", platformBrowser: b2.access, model: "m1", platformSha: "sha1", cliVersion: "1.0.0" });
        expect(fp2.combined, `${runtimeKind} 跨回合前缀指纹必须稳定`).toBe(fp1.combined);
        expect(diffPrefixFields(fp1, fp2)).toEqual([]);
      }
    } finally {
      await b1.dispose();
      await b2.dispose();
    }
  });

  it("蓝绿切槽（current 指向本槽）后桥接路径统一为 current 别名，前缀指纹不变", () => {
    const blue = stableBrowserBridgePath("/u/.pi-agent-gui/slots/blue/packages/pi-runtime/src/platform-browser-mcp.mjs", (p) => p === "/u/.pi-agent-gui/current" ? "/u/.pi-agent-gui/slots/blue" : undefined);
    const green = stableBrowserBridgePath("/u/.pi-agent-gui/slots/green/packages/pi-runtime/src/platform-browser-mcp.mjs", (p) => p === "/u/.pi-agent-gui/current" ? "/u/.pi-agent-gui/slots/green" : undefined);
    const fpBlue = computePrefixFingerprint({ runtimeKind: "antigravity", roleInstructions: "sys", platformBrowser: { bridgePath: blue, socketPath: "/tmp/a/b.sock", pointerPath: "/tmp/pb-123.sock", hookPath: "/tmp/a/h.mjs" }, platformSha: "same", cliVersion: "1.5.18" });
    const fpGreen = computePrefixFingerprint({ runtimeKind: "antigravity", roleInstructions: "sys", platformBrowser: { bridgePath: green, socketPath: "/tmp/b/b.sock", pointerPath: "/tmp/pb-123.sock", hookPath: "/tmp/b/h.mjs" }, platformSha: "same", cliVersion: "1.5.18" });
    expect(fpGreen.combined).toBe(fpBlue.combined);
  });
});

describe("cache-monitor 热窗、阈值与前缀漂移判定", () => {
  const baseFp = computePrefixFingerprint({ runtimeKind: "pi", roleInstructions: "固定系统指令", model: "deepseek/deepseek-flash", platformSha: "sha-a", cliVersion: "0.9.0" });
  const now = Date.parse("2026-11-26T20:00:00.000Z");
  const req = (input: number, cachedInput: number, atMs = now): UsageRecord => ({
    usageScope: "request", counterMode: "delta", model: "deepseek/deepseek-flash",
    raw: { input, cachedInput }, sourceRef: "test:pi",
    input, cachedInput, cacheCreation: 0, output: 100,
    semantics: "Pi", requestId: `r-${atMs}-${input}`, sampledAt: new Date(atMs).toISOString(), occurredAt: new Date(atMs).toISOString(), reliability: "complete"
  });

  it("按各 runtime 实测热窗与基线正确区分", () => {
    expect(cacheWarmWindowMs("pi")).toBe(5 * 60_000);
    expect(cacheWarmWindowMs("codex")).toBe(5 * 60_000);
    expect(cacheWarmWindowMs("antigravity")).toBe(5 * 60_000);
    expect(cacheExpectedMinHitRate("antigravity")).toBe(0.80);
    expect(cacheExpectedMinHitRate("pi")).toBe(0.85);
  });

  it("热窗内命中率掉底按近 5 次累计 2 次触发；单次掉底不误报，超出热窗或上下文压缩则跳过", () => {
    const dir = tmpDir("cm-state-");
    const alerts: CacheAlertEvent[] = [];
    const monitor = new CacheMonitor(dir, { onAlert: (e) => alerts.push(e) });

    // 超出 5 分钟热窗 → skipped，不告警
    const cold = monitor.observeTurn({
      platformSessionId: "rt-1", runtimeKind: "pi", model: "deepseek/deepseek-flash", prevModel: "deepseek/deepseek-flash",
      turnNo: 2, prevTurnEndedAtMs: now - 10 * 60_000, turnStartedAtMs: now, turnEndedAtMs: now + 5000,
      prevContextTokens: 80_000, prevPrefix: baseFp, prefix: baseFp,
      turnUsageRecords: [req(82_000, 0)]
    });
    expect(cold?.severity).toBe("skipped");
    expect(cold?.skipReason).toBe("idle-beyond-warm-window");
    expect(alerts).toHaveLength(0);

    // 发生上下文压缩（首调总输入远小于上轮上下文）→ skipped，不误报
    const compacted = monitor.observeTurn({
      platformSessionId: "rt-1", runtimeKind: "pi", model: "deepseek/deepseek-flash", prevModel: "deepseek/deepseek-flash",
      turnNo: 3, prevTurnEndedAtMs: now - 60_000, turnStartedAtMs: now, turnEndedAtMs: now + 5000,
      prevContextTokens: 100_000, prevPrefix: baseFp, prefix: baseFp,
      turnUsageRecords: [req(25_000, 0)]
    });
    expect(compacted?.severity).toBe("skipped");
    expect(compacted?.skipReason).toBe("context-compacted");
    expect(alerts).toHaveLength(0);

    // 第 1 次热窗内首调 0% 命中 → 记 severe，但近 5 次累计仅 1 次，暂不发起检测
    const severe1 = monitor.observeTurn({
      platformSessionId: "rt-1", runtimeKind: "pi", model: "deepseek/deepseek-flash", prevModel: "deepseek/deepseek-flash",
      turnNo: 4, prevTurnEndedAtMs: now - 60_000, turnStartedAtMs: now, turnEndedAtMs: now + 5000,
      prevContextTokens: 80_000, prevPrefix: baseFp, prefix: baseFp,
      turnUsageRecords: [req(81_000, 0)]
    });
    expect(severe1?.severity).toBe("severe");
    expect(alerts).toHaveLength(0);

    // 第 2 次低于基线（即使仍是严重掉底）→ 近 5 次累计达到 2 次，立即发起检测
    const severe2 = monitor.observeTurn({
      platformSessionId: "rt-1", runtimeKind: "pi", model: "deepseek/deepseek-flash", prevModel: "deepseek/deepseek-flash",
      turnNo: 5, prevTurnEndedAtMs: now - 60_000, turnStartedAtMs: now + 10_000, turnEndedAtMs: now + 15_000,
      prevContextTokens: 80_000, prevPrefix: baseFp, prefix: baseFp,
      turnUsageRecords: [req(81_000, 0, now + 10_000)]
    });
    expect(severe2?.severity).toBe("severe");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.reason).toBe("degraded-streak");
    expect(alerts[0]!.windowSize).toBe(5);
    expect(alerts[0]!.windowAnomalyCount).toBe(2);
  });

  it("区分同版本前缀漂移（直接告警并标出变化字段）与跨版本有意修改（不误报）", () => {
    const dir = tmpDir("cm-drift-");
    const alerts: CacheAlertEvent[] = [];
    const monitor = new CacheMonitor(dir, { onAlert: (e) => alerts.push(e) });

    // 跨版本变更（platformSha 变了，提示词也变了）→ 视为预期内重建，不误报
    const fpNewRelease = computePrefixFingerprint({ runtimeKind: "pi", roleInstructions: "新版系统指令", model: "deepseek/deepseek-flash", platformSha: "sha-b", cliVersion: "0.9.0" });
    const rebuild = monitor.observeTurn({
      platformSessionId: "rt-2", runtimeKind: "pi", model: "deepseek/deepseek-flash", prevModel: "deepseek/deepseek-flash",
      turnNo: 2, prevTurnEndedAtMs: now - 30_000, turnStartedAtMs: now, turnEndedAtMs: now + 4000,
      prevContextTokens: 70_000, prevPrefix: baseFp, prefix: fpNewRelease,
      turnUsageRecords: [req(72_000, 0)]
    });
    expect(rebuild?.expectedRebuild).toBe(true);
    expect(rebuild?.severity).toBe("skipped");
    expect(alerts).toHaveLength(0);

    // 同版本内前缀自己漂移（sha 没变，但 roleInstructions 变了）→ 立即告警且指出 roleInstructions
    const fpDrifted = computePrefixFingerprint({ runtimeKind: "pi", roleInstructions: "意外动态变化的指令", model: "deepseek/deepseek-flash", platformSha: "sha-b", cliVersion: "0.9.0" });
    const drift = monitor.observeTurn({
      platformSessionId: "rt-2", runtimeKind: "pi", model: "deepseek/deepseek-flash", prevModel: "deepseek/deepseek-flash",
      turnNo: 3, prevTurnEndedAtMs: now - 30_000, turnStartedAtMs: now, turnEndedAtMs: now + 4000,
      prevContextTokens: 72_000, prevPrefix: fpNewRelease, prefix: fpDrifted,
      turnUsageRecords: [req(40_000, 34_000)]
    });
    expect(drift?.sameVersionPrefixDrift).toBe(true);
    expect(drift?.prefixChangedFields[0]).toContain("roleInstructions");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.reason).toBe("prefix-drift");
  });

  it("过去 5 次滚动窗口内累计 2 次低于基线即触发检测（中间正常不清零；滑出 5 次窗口后不再累计）", () => {
    const dir = tmpDir("cm-window-");
    const alerts: CacheAlertEvent[] = [];
    const monitor = new CacheMonitor(dir, { onAlert: (e) => alerts.push(e) });
    const fp = computePrefixFingerprint({ runtimeKind: "antigravity", roleInstructions: "sys", model: "gemini-4-neon", platformSha: "sha-c", cliVersion: "2.0.0" });
    const feed = (turnNo: number, uncached: number, cached: number) => monitor.observeTurn({
      platformSessionId: "rt-c", runtimeKind: "antigravity", model: "gemini-4-neon", prevModel: "gemini-4-neon",
      turnNo, prevTurnEndedAtMs: now + turnNo * 60_000 - 20_000, turnStartedAtMs: now + turnNo * 60_000, turnEndedAtMs: now + turnNo * 60_000 + 3000,
      prevContextTokens: 100_000, prevPrefix: fp, prefix: fp,
      turnUsageRecords: [req(uncached, cached, now + turnNo * 60_000)]
    });

    // 第 1 次低于基线（65% < 85%）→ 窗口 [65%]（1/1 异常），不报警
    feed(2, 35_000, 65_000);
    expect(alerts).toHaveLength(0);

    // 第 2 次正常（98%）→ 窗口 [65%, 98%]（1/2 异常），不报警且不清零
    feed(3, 2_000, 98_000);
    expect(alerts).toHaveLength(0);

    // 第 3 次再次低于基线（70% < 85%）→ 窗口 [65%, 98%, 70%]（近 5 次内累计 2 次异常），立即触发！
    feed(4, 30_000, 70_000);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.reason).toBe("degraded-streak");
    expect(alerts[0]!.windowCount).toBe(3);
    expect(alerts[0]!.windowAnomalyCount).toBe(2);

    // 连续 4 次正常（98%）把前两次异常全部滑出 5 次窗口
    for (const turnNo of [5, 6, 7, 8]) feed(turnNo, 2_000, 98_000);
    expect(alerts).toHaveLength(1);

    // 此时窗口最后 5 次是 [70%, 98%, 98%, 98%, 98%] → 再来 1 次正常变成全正常 [98% x5]
    feed(9, 2_000, 98_000);
    // 再掉 1 次（70%）→ 窗口内仅 1/5 异常，不触发新告警
    feed(10, 30_000, 70_000);
    expect(alerts).toHaveLength(1);

    // summarizeCacheWindow 口径一致：近 5 次中 1 次异常 → status=watch
    const win = summarizeCacheWindow(monitor.readSamples());
    const antigravity = win.runtimes.find((r) => r.runtimeKind === "antigravity")!;
    expect(antigravity.sampleCount).toBe(5);
    expect(antigravity.anomalyCount).toBe(1);
    expect(antigravity.status).toBe("watch");
  });
});

describe("cache-monitor 缓存告警降噪", () => {
  function setup() {
    const dir = tmpDir("cm-noise-");
    const alerts: CacheAlertEvent[] = [];
    const open = () => new CacheMonitor(dir, { onAlert: e => alerts.push(e) });
    let monitor = open();
    function feed(turnNo: number, cachedInput: number, opts: {
      drift?: "role" | "mcp" | "none"; version?: string; model?: string; prevContextTokens?: number;
    } = {}) {
      const { drift = "role", version = "a", model = "m1", prevContextTokens = 100_000 } = opts;
      const fp = { runtimeKind: "codex" as const, model, platformSha: "sha-" + version, cliVersion: "cli-" + version };
      const at = Date.parse("2026-12-25T12:00:00Z") + turnNo * 60_000;
      return monitor.observeTurn({
        platformSessionId: "rt-noise", runtimeKind: "codex", model, prevModel: model, turnNo,
        prevTurnEndedAtMs: at - 10_000, turnStartedAtMs: at, turnEndedAtMs: at + 5_000, prevContextTokens,
        prevPrefix: computePrefixFingerprint(fp),
        prefix: computePrefixFingerprint({ ...fp, ...(drift === "role" ? { roleInstructions: "x".repeat(turnNo) }
          : drift === "mcp" ? { capabilityGateway: { bridgePath: "bridge-" + version } } : {}) }),
        turnUsageRecords: [], codexBefore: { input: 0, cachedInput: 0 }, codexAfter: { input: 100_000, cachedInput }
      });
    }
    return { dir, alerts, feed, read: () => monitor.readSamples(), restart: () => { monitor = open(); } };
  }

  it("Codex 前缀漂移但命中率 99.3% 或刚好达标，保留样本和漂移字段，不触发自愈", () => {
    const h = setup();
    h.feed(2, 99_300);
    h.feed(3, 85_000);
    expect(h.read()).toMatchObject([
      { hitRate: 0.993, sameVersionPrefixDrift: true, prefixChangedFields: [expect.stringContaining("roleInstructions")] },
      { hitRate: 0.85, sameVersionPrefixDrift: true }
    ]);
    expect(h.alerts).toHaveLength(0);
  });

  it("轻度漂移一次只观察，五次内再次低于基线才告警，随后达标的漂移不重复触发", () => {
    const h = setup();
    h.feed(2, 84_000);
    h.feed(3, 99_000);
    expect(h.alerts).toHaveLength(0);
    h.feed(4, 83_000);
    h.feed(5, 99_000);
    expect(h.alerts).toMatchObject([{ reason: "prefix-drift", windowCount: 3, windowAnomalyCount: 2 }]);
  });

  it("单次漂移的损耗只算可复用的旧上下文，达到三万立即告警", () => {
    const small = setup();
    small.feed(2, 60_001, { prevContextTokens: 90_000 });
    expect(small.alerts).toHaveLength(0);
    const large = setup();
    large.feed(2, 60_000, { prevContextTokens: 90_000 });
    expect(large.alerts).toMatchObject([{ reason: "prefix-drift", windowAnomalyCount: 1 }]);
  });

  it("新输入很长导致首调比例偏低时，保留严重样本标记，不把新增输入当成缓存损耗", () => {
    const h = setup();
    const sample = h.feed(2, 25_000, { prevContextTokens: 30_000 });
    expect(sample?.severity).toBe("severe");
    expect(h.alerts).toHaveLength(0);
  });

  it("同一会话同一轮重放不重复累计异常", () => {
    const h = setup();
    h.feed(2, 80_000, { drift: "none" });
    h.feed(2, 80_000, { drift: "none" });
    expect(h.alerts).toHaveLength(0);
  });

  it("重启且平台和 CLI 升级后仍延续近五次窗口", () => {
    const h = setup();
    h.feed(2, 80_000, { drift: "none" });
    h.restart();
    h.feed(3, 80_000, { drift: "none", version: "b" });
    expect(h.alerts).toMatchObject([{ reason: "degraded-streak", windowCount: 2, windowAnomalyCount: 2 }]);
  });

  it("旧平台版本分桶的窗口可接续，只保留最近五次且不重发旧告警", () => {
    const h = setup();
    const samples = [2, 3, 4, 5, 6, 7].map(turn => h.feed(turn, turn === 7 ? 80_000 : 98_000, { drift: "none" }));
    writeFileSync(join(h.dir, "cache-monitor-state.json"), JSON.stringify({ version: 1,
      windows: { "codex|sha-b|cli-b": samples.slice(4), "codex|sha-a|cli-a": samples.slice(0, 4) } }));
    h.restart();
    expect(h.alerts).toHaveLength(0);
    h.feed(8, 80_000, { drift: "none", version: "c" });
    expect(h.alerts).toMatchObject([{ windowCount: 5, windowAnomalyCount: 2 }]);
    expect(h.alerts[0]!.recentSamples.map(s => s.turnNo)).toEqual([4, 5, 6, 7, 8]);
  });

  it("同类漂移跨平台和 CLI 版本共用去重键，保留版本证据，区分模型与 MCP 漂移", () => {
    const h = setup();
    h.feed(2, 45_000);
    h.feed(3, 45_000, { version: "b" });
    h.feed(4, 45_000, { model: "m2" });
    h.feed(5, 45_000, { drift: "mcp" });
    expect(h.alerts).toHaveLength(4);
    const [a, b, model, mcp] = h.alerts.map(e => e.dedupKey);
    expect(h.alerts[1]).toMatchObject({ platformSha: "sha-b", cliVersion: "cli-b" });
    expect(b).toBe(a);
    expect(new Set([a, model, mcp]).size).toBe(3);
  });
});

describe("Antigravity SQLite 首步解析与近 7 天健康度汇总", () => {
  it("离线解析 Antigravity conversations DB 首调命中率并在无 DB 时走兜底判据", () => {
    const agyDir = tmpDir("cm-agy-");
    mkdirSync(join(agyDir, "conversations"), { recursive: true });
    const nativeId = "11111111-2222-3333-4444-555555555555";
    const dbPath = join(agyDir, "conversations", `${nativeId}.db`);
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, metadata blob)");
    const t0 = Math.floor(Date.parse("2026-11-26T22:00:00Z") / 1000);
    const ins = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)");
    // Turn 1
    ins.run(0, 14, encodeAntigravityStepMetadataForTest({ tsSec: t0 }));
    ins.run(1, 15, encodeAntigravityStepMetadataForTest({ tsSec: t0 + 1, endSec: t0 + 20, uncachedIn: 72_000, cachedIn: 0 }));
    // Turn 2（80 秒后，热续聊首调命中 70,000 / 74,000 = 94.6%）
    ins.run(2, 14, encodeAntigravityStepMetadataForTest({ tsSec: t0 + 100 }));
    ins.run(3, 15, encodeAntigravityStepMetadataForTest({ tsSec: t0 + 101, endSec: t0 + 120, uncachedIn: 4_000, cachedIn: 70_000 }));
    db.close();

    const boundaries = readAntigravityTurnBoundaries(nativeId, agyDir);
    expect(boundaries).toHaveLength(2);
    expect(boundaries[1]!.firstCall).toMatchObject({ uncachedIn: 4_000, cachedIn: 70_000, totalIn: 74_000 });

    const fp = computePrefixFingerprint({ runtimeKind: "antigravity", roleInstructions: "sys", model: "gemini-4-neon", platformSha: "s1", cliVersion: "1.5.18" });
    const sample = evaluateTurnCache({
      platformSessionId: "rt-agy-1", nativeSessionId: nativeId, runtimeKind: "antigravity", model: "gemini-4-neon", prevModel: "gemini-4-neon",
      turnNo: 2, prevTurnEndedAtMs: (t0 + 20) * 1000, turnStartedAtMs: (t0 + 100) * 1000, turnEndedAtMs: (t0 + 120) * 1000,
      prevContextTokens: 72_000, prevPrefix: fp, prefix: fp, turnUsageRecords: [], antigravityDataDir: agyDir
    });
    expect(sample?.source).toBe("antigravity-db");
    expect(sample?.hitRate).toBeCloseTo(70_000 / 74_000, 4);
    expect(sample?.severity).toBe("ok");

    // 读不到 DB 且本轮整轮 uncached >= prevCtx * 0.85 → 兜底判为重度掉底
    const fallback = evaluateTurnCache({
      platformSessionId: "rt-agy-missing", nativeSessionId: "missing-id", runtimeKind: "antigravity", model: "gemini-4-neon", prevModel: "gemini-4-neon",
      turnNo: 2, prevTurnEndedAtMs: (t0 + 20) * 1000, turnStartedAtMs: (t0 + 100) * 1000, turnEndedAtMs: (t0 + 120) * 1000,
      prevContextTokens: 80_000, prevPrefix: fp, prefix: fp,
      turnUsageRecords: [{ usageScope: "turn", counterMode: "delta", raw: { inputTokens: 85_000, cachedReadTokens: 400_000 }, sourceRef: "test:agy", input: 85_000, cachedInput: 400_000, output: 1000, semantics: "Antigravity", sampledAt: new Date((t0 + 120) * 1000).toISOString(), reliability: "complete" }],
      antigravityDataDir: agyDir
    });
    expect(fallback?.source).toBe("antigravity-fallback");
    expect(fallback?.severity).toBe("severe");

    // 近 7 天汇总合并实时样本与历史 Antigravity DB 样本并去重
    const fakeBinding = {
      platformSessionId: "rt-agy-hist", runtimeKind: "antigravity", nativeSessionId: nativeId,
      lastActivityAt: { at: new Date((t0 + 120) * 1000).toISOString(), source: "platform" },
      turns: [
        { turnNo: 1, startedAt: new Date(t0 * 1000).toISOString(), endedAt: new Date((t0 + 20) * 1000).toISOString() },
        { turnNo: 2, startedAt: new Date((t0 + 100) * 1000).toISOString(), endedAt: new Date((t0 + 120) * 1000).toISOString() }
      ]
    } as unknown as SessionBinding;
    const summary = summarizeCacheHealth({
      samples: [],
      bindings: [fakeBinding],
      usage: {},
      days: 7,
      now: new Date((t0 + 3600) * 1000),
      antigravityDataDir: agyDir
    });
    const agyRow = summary.runtimes.find((r) => r.runtimeKind === "antigravity")!;
    expect(agyRow.sampleCount).toBe(1);
    expect(agyRow.weightedHitRate).toBeCloseTo(70_000 / 74_000, 4);
    expect(agyRow.status).toBe("healthy");
    const codexRow = summary.runtimes.find((r) => r.runtimeKind === "codex")!;
    expect(codexRow.status).toBe("no-data");

    // 同一轮在监控里已被判为 skipped（如发版重建）→ 历史补齐不得再把它加回来
    const skippedSample = {
      at: new Date((t0 + 100) * 1000).toISOString(), platformSessionId: "rt-agy-hist", runtimeKind: "antigravity", turnNo: 2,
      warm: true, severity: "skipped", firstCallTotalIn: 74_000, firstCallCachedIn: 0, wastedTokens: 0
    } as unknown as Parameters<typeof summarizeCacheHealth>[0]["samples"][number];
    const withSkipped = summarizeCacheHealth({
      samples: [skippedSample], bindings: [fakeBinding], usage: {}, days: 7, now: new Date((t0 + 3600) * 1000), antigravityDataDir: agyDir
    });
    expect(withSkipped.runtimes.find((r) => r.runtimeKind === "antigravity")!.sampleCount).toBe(0);
  });

  it("buildTurnCacheStats 生成每轮结束系统行的徽章与明细（首轮整轮、热续聊达标、异常掉底）", () => {
    const fp = computePrefixFingerprint({ runtimeKind: "pi", roleInstructions: "sys", model: "deepseek/deepseek-flash", platformSha: "s1", cliVersion: "0.9.0" });
    const t = Date.parse("2026-11-26T23:00:00Z");
    const rec = (input: number, cachedInput: number, id: string): UsageRecord => ({
      usageScope: "request", counterMode: "delta", model: "deepseek/deepseek-flash",
      raw: { input, cachedInput }, sourceRef: "test:pi", input, cachedInput, cacheCreation: 0, output: 100,
      semantics: "Pi", requestId: id, sampledAt: new Date(t).toISOString(), occurredAt: new Date(t).toISOString(), reliability: "complete"
    });
    // 第 1 轮：返回整轮命中率
    const firstTurn = buildTurnCacheStats({
      platformSessionId: "rt-s", runtimeKind: "pi", model: "deepseek/deepseek-flash", turnNo: 1,
      turnStartedAtMs: t, turnEndedAtMs: t + 5000, prefix: fp,
      turnUsageRecords: [rec(20_000, 0, "r1"), rec(2_000, 20_000, "r2")]
    });
    expect(firstTurn?.primaryKind).toBe("turn");
    expect(firstTurn?.tone).toBe("neutral");
    expect(firstTurn?.badgeLabel).toBe("缓存 47.6% · 首轮");
    expect(firstTurn?.detail).toContain("首轮冷启动");

    // 第 2 轮热续聊达标：主徽章为首调命中率，明细同时含首调与整轮
    const warmInput = {
      platformSessionId: "rt-s", runtimeKind: "pi" as const, model: "deepseek/deepseek-flash", prevModel: "deepseek/deepseek-flash",
      turnNo: 2, prevTurnEndedAtMs: t - 30_000, turnStartedAtMs: t, turnEndedAtMs: t + 5000,
      prevContextTokens: 80_000, prevPrefix: fp, prefix: fp,
      turnUsageRecords: [rec(2_000, 80_000, "r3"), rec(1_000, 82_000, "r4")]
    };
    const warmSample = evaluateTurnCache(warmInput);
    const warmStats = buildTurnCacheStats(warmInput, warmSample);
    expect(warmStats?.primaryKind).toBe("first-call");
    expect(warmStats?.tone).toBe("ok");
    expect(warmStats?.badgeLabel).toBe("缓存 97.6%");
    expect(warmStats?.detail).toContain("本轮首调：97.6%");
    expect(warmStats?.detail).toContain("本轮整轮：98.2%");
    expect(warmStats?.detail).toContain("前缀指纹：系统提示与 MCP 参数未变化");

    // 第 2 轮热续聊 0% 掉底 → 红色异常徽章
    const badInput = { ...warmInput, turnUsageRecords: [rec(82_000, 0, "r5")] };
    const badStats = buildTurnCacheStats(badInput, evaluateTurnCache(badInput));
    expect(badStats?.tone).toBe("bad");
    expect(badStats?.badgeLabel).toBe("缓存 0.0% · 异常");
    expect(badStats?.detail).toContain("严重掉底");
  });

  it("Codex 优先从原生 rollout JSONL 读取精确首调，不被多步工具整轮增量掩盖掉缓存；缺失 rollout 时回退 codex-turn-delta", () => {
    const codexHome = tmpDir("cm-codex-");
    const dayDir = join(codexHome, "sessions", "2026", "11", "27");
    mkdirSync(dayDir, { recursive: true });
    const nativeId = "01a21abf-efdc-78e1-a430-e30cea0556bc";
    const rollout = join(dayDir, `rollout-2026-11-27T00-00-00-${nativeId}.jsonl`);
    const t1 = Date.parse("2026-11-27T08:00:00Z");
    const t2 = Date.parse("2026-11-27T08:02:00Z");
    const tc = (ms: number, totalIn: number, lastIn: number, lastCached: number) => JSON.stringify({
      timestamp: new Date(ms).toISOString(),
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: totalIn, cached_input_tokens: 0 },
          last_token_usage: { input_tokens: lastIn, cached_input_tokens: lastCached }
        }
      }
    });
    const lines = [
      JSON.stringify({ timestamp: new Date(t1).toISOString(), type: "turn_context", payload: { turn_id: "t1" } }),
      tc(t1 + 5000, 304_491, 304_491, 13_696),
      JSON.stringify({ timestamp: new Date(t1 + 10_000).toISOString(), type: "event_msg", payload: { type: "task_complete" } }),
      // Turn 2：2 分钟后热续聊，首调实际打穿（13,696 / 313,548 = 4.4%），后续 3 步全部命中 99.8%，导致整轮平均 76%
      JSON.stringify({ timestamp: new Date(t2).toISOString(), type: "turn_context", payload: { turn_id: "t2" } }),
      tc(t2 + 3000, 618_039, 313_548, 13_696),
      // 模拟 Codex 重复推送同一 total_token_usage，应被去重
      tc(t2 + 3100, 618_039, 313_548, 13_696),
      tc(t2 + 8000, 933_838, 315_799, 313_600),
      tc(t2 + 12000, 1_249_747, 315_909, 315_648),
      tc(t2 + 15000, 1_565_835, 316_088, 315_776),
      JSON.stringify({ timestamp: new Date(t2 + 16000).toISOString(), type: "event_msg", payload: { type: "task_complete" } })
    ];
    writeFileSync(rollout, `${lines.join("\n")}\n`, "utf8");

    const boundaries = readCodexTurnBoundaries(nativeId, codexHome);
    expect(boundaries).toHaveLength(2);
    expect(boundaries[1]!.firstCall).toMatchObject({ totalIn: 313_548, cachedIn: 13_696, uncachedIn: 299_852 });

    const fp = computePrefixFingerprint({ runtimeKind: "codex", roleInstructions: "sys", model: "gpt-6.1-sol", platformSha: "s1", cliVersion: "0.171.0" });
    const input = {
      platformSessionId: "rt-codex-1", nativeSessionId: nativeId, runtimeKind: "codex" as const,
      model: "gpt-6.1-sol", prevModel: "gpt-6.1-sol", turnNo: 2,
      prevTurnEndedAtMs: t1 + 10_000, turnStartedAtMs: t2, turnEndedAtMs: t2 + 16_000,
      prevContextTokens: 304_491, prevPrefix: fp, prefix: fp, turnUsageRecords: [],
      codexBefore: { input: 304_491, cachedInput: 13_696 },
      codexAfter: { input: 1_565_835, cachedInput: 972_416 },
      codexHome
    };
    const sample = evaluateTurnCache(input);
    expect(sample?.source).toBe("codex-rollout");
    expect(sample?.hitRate).toBeCloseTo(13_696 / 313_548, 4);
    expect(sample?.severity).toBe("severe");

    const stats = buildTurnCacheStats(input, sample);
    expect(stats?.firstCall?.hitRate).toBeCloseTo(13_696 / 313_548, 4);
    expect(stats?.turnTotal?.hitRate).toBeCloseTo(958_720 / 1_261_344, 3);
    expect(stats?.detail).toContain("本轮首调：4.4%");
    expect(stats?.detail).toContain("本轮整轮：76.0%");

    // 缺失 rollout 时回退 codex-turn-delta
    const fallback = evaluateTurnCache({ ...input, nativeSessionId: "missing-codex-id" });
    expect(fallback?.source).toBe("codex-turn-delta");
    expect(fallback?.hitRate).toBeCloseTo(958_720 / 1_261_344, 3);

    // 近 7 天健康度汇总能从历史 Codex rollout 补齐首调样本
    const fakeBinding = {
      platformSessionId: "rt-codex-hist", runtimeKind: "codex", nativeSessionId: nativeId,
      lastActivityAt: { at: new Date(t2 + 16_000).toISOString(), source: "platform" },
      turns: [
        { turnNo: 1, startedAt: new Date(t1).toISOString(), endedAt: new Date(t1 + 10_000).toISOString() },
        { turnNo: 2, startedAt: new Date(t2).toISOString(), endedAt: new Date(t2 + 16_000).toISOString() }
      ]
    } as unknown as SessionBinding;
    const health = summarizeCacheHealth({ samples: [], bindings: [fakeBinding], usage: {}, days: 7, now: new Date(t2 + 60_000), codexHome });
    const codexRow = health.runtimes.find((r) => r.runtimeKind === "codex")!;
    expect(codexRow.sampleCount).toBe(1);
    expect(codexRow.weightedHitRate).toBeCloseTo(13_696 / 313_548, 4);
    expect(codexRow.anomalyCount).toBe(1);
  });
});

describe("Antigravity MCP 启动参数：蓝绿切槽一致性与监控口径", () => {
  const home = "/u/.pi-agent-gui";
  const slotPath = (slot: string, file: string) => `${home}/slots/${slot}/packages/pi-runtime/src/${file}`;
  const aliasTo = (slot: string) => (p: string) => (p === `${home}/current` ? `${home}/slots/${slot}` : undefined);
  /** 模拟某个槽在线时，宿主实际传给 agy 的全部 MCP argv（platform_browser + capability_gateway） */
  const agyMcpArgs = (slot: string, sessionId: string) => {
    const resolve = aliasTo(slot);
    const browser = { bridgePath: stableBridgePath(slotPath(slot, "platform-browser-mcp.mjs"), resolve), pointerPath: "/tmp/pb-fixed.sock", socketPath: `/tmp/${slot}/b.sock`, hookPath: "/tmp/h.mjs" };
    const capability = { bridgePath: stableBridgePath(slotPath(slot, "capability-mcp.mjs"), resolve), socketPath: `/tmp/${slot}/g.sock` };
    return {
      browser, capability,
      argv: { platform_browser: antigravityBrowserMcpArgs(browser), capability_gateway: antigravityCapabilityMcp(capability, sessionId).args }
    };
  };

  it("platform_browser 与 capability_gateway 的 argv 在蓝、绿槽下完全一致（切槽不改工具声明）", () => {
    const blue = agyMcpArgs("blue", "rt-slot-flip");
    const green = agyMcpArgs("green", "rt-slot-flip");
    expect(green.argv.platform_browser).toEqual(blue.argv.platform_browser);
    expect(green.argv.capability_gateway).toEqual(blue.argv.capability_gateway);
    for (const argv of [blue.argv.platform_browser, blue.argv.capability_gateway]) expect(argv[0]).toContain(`${home}/current/`);
  });

  it("前缀指纹取的就是实际下发的 argv：切槽指纹不变，argv 变了指纹必变", () => {
    const fp = (slot: string) => {
      const a = agyMcpArgs(slot, "rt-fp");
      return computePrefixFingerprint({ runtimeKind: "antigravity", roleInstructions: "sys", platformBrowser: a.browser, capabilityGateway: { bridgePath: a.capability.bridgePath, pointerPath: a.argv.capability_gateway[1]! }, platformSha: "same", cliVersion: "1.5.21" });
    };
    const blue = fp("blue");
    expect(fp("green").combined).toBe(blue.combined);
    const a = agyMcpArgs("blue", "rt-fp");
    expect(blue.mcpSummary).toBe(`${a.argv.platform_browser.join("|")}|capability:${a.argv.capability_gateway.join("|")}`);
    // 反例：能力网关桥接路径随槽变（原缺陷）→ 指纹必须变，监控才抓得到
    const leaky = computePrefixFingerprint({ runtimeKind: "antigravity", roleInstructions: "sys", platformBrowser: a.browser, capabilityGateway: { bridgePath: slotPath("green", "capability-mcp.mjs"), pointerPath: a.argv.capability_gateway[1]! }, platformSha: "same", cliVersion: "1.5.21" });
    expect(leaky.combined).not.toBe(blue.combined);
  });

  const now = Date.parse("2026-12-01T11:35:00.000Z");
  const baseInput = (prevPrefix: ReturnType<typeof computePrefixFingerprint>, prefix: ReturnType<typeof computePrefixFingerprint>) => ({
    platformSessionId: "rt-agy", runtimeKind: "antigravity" as const, model: "gemini-4-neon", prevModel: "gemini-4-neon",
    nativeSessionId: "", turnNo: 3, prevTurnEndedAtMs: now - 180_000, turnStartedAtMs: now, turnEndedAtMs: now + 5000,
    prevContextTokens: 145_000, prevPrefix, prefix,
    turnUsageRecords: [{ usageScope: "request", counterMode: "delta", input: 150_000, cachedInput: 0, raw: {}, sourceRef: "t", semantics: "x", reliability: "complete" } as UsageRecord]
  });
  const agyFp = (slotPath_: string, sha: string, role = "sys") => computePrefixFingerprint({ runtimeKind: "antigravity", roleInstructions: role, platformBrowser: { bridgePath: "/u/current/pb.mjs", pointerPath: "/tmp/pb-1.sock", socketPath: "/tmp/s", hookPath: "/tmp/h" }, capabilityGateway: { bridgePath: slotPath_, pointerPath: "/tmp/cg-1.sock" }, platformSha: sha, cliVersion: "1.5.21" });

  it("发版同时 MCP 参数变了：不再算「预期重建」，0% 直接按同版本漂移告警", () => {
    const alerts: CacheAlertEvent[] = [];
    const monitor = new CacheMonitor(tmpDir("cm-agy-mcp-"), { onAlert: (e) => alerts.push(e) });
    const sample = monitor.observeTurn(baseInput(agyFp(slotPath("blue", "capability-mcp.mjs"), "sha-old"), agyFp(slotPath("green", "capability-mcp.mjs"), "sha-new")));
    expect(sample?.expectedRebuild).toBe(false);
    expect(sample?.sameVersionPrefixDrift).toBe(true);
    expect(sample?.prefixChangedFields[0]).toContain("mcpServers");
    expect(sample?.severity).toBe("severe");
    expect(alerts.map((a) => a.reason)).toEqual(["prefix-drift"]);
  });

  it("发版只改系统提示（MCP 参数不变）仍算预期重建，不误报", () => {
    const alerts: CacheAlertEvent[] = [];
    const monitor = new CacheMonitor(tmpDir("cm-agy-role-"), { onAlert: (e) => alerts.push(e) });
    const cap = slotPath("blue", "capability-mcp.mjs");
    const sample = monitor.observeTurn(baseInput(agyFp(cap, "sha-old", "旧提示"), agyFp(cap, "sha-new", "新提示")));
    expect(sample?.expectedRebuild).toBe(true);
    expect(sample?.severity).toBe("skipped");
    expect(alerts).toHaveLength(0);
  });

  it("其它 runtime 的发版 MCP 路径变化仍按预期重建处理（只收紧 Antigravity）", () => {
    const mk = (p: string, sha: string) => computePrefixFingerprint({ runtimeKind: "pi", roleInstructions: "sys", capabilityGateway: { bridgePath: p }, platformSha: sha, cliVersion: "2.0.0" });
    const sample = evaluateTurnCache({ ...baseInput(mk("/s/blue/c.mjs", "a"), mk("/s/green/c.mjs", "b")), runtimeKind: "pi", model: "m", prevModel: "m" });
    expect(sample?.expectedRebuild).toBe(true);
  });
});
