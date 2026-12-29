import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cacheAlertKey,
  cacheAlertReason,
  cacheExpectedMinHitRate,
  cacheReuseLoss,
  cacheWarmWindowMs,
  computePrefixFingerprint,
  diffPrefixFields,
  evaluateTurnCache,
  type CacheMonitorSample,
} from "../src/cache-monitor.js";
import { deployInstruction, platformPrompts, previewUrlInstruction } from "../src/platform-prompts-en.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const REPORT_REL_PATH = "docs/diagnostics/pi-cache-prefix-drift-6ffac1c9-d.md";
const REPORT_ABS_PATH = resolve(REPO_ROOT, REPORT_REL_PATH);
const TEST_REL_PATH = "packages/runtime-sessions/test/cache-prefix-drift-diagnostics.test.ts";

const EXPECTED_ALERT_IDS = [
  "ca-5b460c04-e63",
  "ca-2d2801ea-9ed",
  "ca-b61a4ad3-bd4",
  "ca-ed9bbb1a-1ca",
  "ca-fd16fb54-baf",
  "ca-6858e3f0-bfe",
  "ca-84e9f4e5-f5c",
  "ca-1e2f80cc-eeb",
  "ca-00b908eb-b44",
  "ca-271135a3-a2d",
  "ca-5026e176-596",
  "ca-525329ab-953",
  "ca-c3c1e8cc-413",
  "ca-aed7fabf-b2a",
] as const;

type PrefixField = "baseSystemPrompt" | "roleInstructions" | "mcpServers";

interface RequestPrefixSample {
  baseSystemPrompt: string;
  roleInstructions: string;
  mcpServers: string;
}

interface PrefixComparisonResult {
  identical: boolean;
  commonPrefixLength: number;
  totalPrevLength: number;
  totalCurLength: number;
  firstDiffField: PrefixField | null;
  firstDiffOffset: number | null;
  firstDiffFieldOffset: number | null;
  changedFields: PrefixField[];
}

function serializePrefix(sample: RequestPrefixSample): { full: string; spans: Array<{ field: PrefixField; start: number; end: number; text: string }> } {
  const ordered: Array<{ field: PrefixField; text: string }> = [
    { field: "baseSystemPrompt", text: sample.baseSystemPrompt },
    { field: "roleInstructions", text: sample.roleInstructions },
    { field: "mcpServers", text: sample.mcpServers },
  ];
  const sep = "\n\n";
  let cursor = 0;
  let full = "";
  const spans: Array<{ field: PrefixField; start: number; end: number; text: string }> = [];
  for (let i = 0; i < ordered.length; i++) {
    if (i > 0) {
      full += sep;
      cursor += sep.length;
    }
    const seg = ordered[i]!;
    const start = cursor;
    full += seg.text;
    cursor += seg.text.length;
    spans.push({ field: seg.field, start, end: cursor, text: seg.text });
  }
  return { full, spans };
}

function compareRequestPrefixes(prev: RequestPrefixSample, cur: RequestPrefixSample): PrefixComparisonResult {
  const a = serializePrefix(prev);
  const b = serializePrefix(cur);
  const minLen = Math.min(a.full.length, b.full.length);
  let commonPrefixLength = 0;
  while (commonPrefixLength < minLen && a.full[commonPrefixLength] === b.full[commonPrefixLength]) {
    commonPrefixLength++;
  }
  const identical = commonPrefixLength === a.full.length && a.full.length === b.full.length;
  const changedFields: PrefixField[] = [];
  for (let i = 0; i < a.spans.length; i++) {
    if (a.spans[i]!.text !== b.spans[i]!.text) changedFields.push(a.spans[i]!.field);
  }
  if (identical) {
    return {
      identical: true,
      commonPrefixLength,
      totalPrevLength: a.full.length,
      totalCurLength: b.full.length,
      firstDiffField: null,
      firstDiffOffset: null,
      firstDiffFieldOffset: null,
      changedFields,
    };
  }
  const firstDiffField = changedFields[0] ?? null;
  const span = a.spans.find((s) => s.field === firstDiffField);
  const firstDiffFieldOffset = span ? Math.max(0, commonPrefixLength - span.start) : null;
  return {
    identical: false,
    commonPrefixLength,
    totalPrevLength: a.full.length,
    totalCurLength: b.full.length,
    firstDiffField,
    firstDiffOffset: commonPrefixLength,
    firstDiffFieldOffset,
    changedFields,
  };
}

interface CacheAttributionEvidence {
  comparison: PrefixComparisonResult;
  warm?: boolean;
  hitRate?: number;
  expectedMinHitRate: number;
  controlSampleCount: number;
  controlMinHitRate?: number;
}

interface CacheAttributionResult {
  status: "confirmed" | "unconfirmed";
  cause: PrefixField | "multiple" | "unattributed";
  reason: string;
}

function attributeCacheDrop(evidence: CacheAttributionEvidence): CacheAttributionResult {
  const { comparison, warm, hitRate, expectedMinHitRate, controlSampleCount, controlMinHitRate } = evidence;
  if (warm !== true || typeof hitRate !== "number" || !Number.isFinite(hitRate)) {
    return { status: "unconfirmed", cause: "unattributed", reason: "缺少有效热窗首调缓存证据，保持未证实结论" };
  }
  if (hitRate >= expectedMinHitRate) {
    return { status: "unconfirmed", cause: "unattributed", reason: "首调命中率未低于基线，保持未证实结论" };
  }
  if (controlSampleCount < 1 || typeof controlMinHitRate !== "number" || controlMinHitRate < expectedMinHitRate) {
    return { status: "unconfirmed", cause: "unattributed", reason: "缺少无漂移同条件对照组支持，无法排除外部缓存状态，保持未证实结论" };
  }
  if (comparison.identical || comparison.changedFields.length === 0) {
    return { status: "unconfirmed", cause: "unattributed", reason: "前后请求前缀一致，保持未证实结论" };
  }
  if (comparison.changedFields.length > 1) {
    return { status: "confirmed", cause: "multiple", reason: `多个前缀字段同时变化：${comparison.changedFields.join("+")}` };
  }
  const field = comparison.changedFields[0]!;
  return { status: "confirmed", cause: field, reason: `热窗首调命中率跌破基线且对照组达标，单变量差异指向 ${field}` };
}

interface ImpactRecord {
  prevContextTokens: number;
  firstCallTotalIn: number;
  firstCallCachedIn: number;
  providerBillingUsd?: number | null;
  totalFromProvider?: boolean;
  ttftMs?: number | null;
  endToEndDurationMs?: number | null;
}

function quantifyImpact(records: ImpactRecord[]) {
  const estimatedReuseLossTokens = records.reduce(
    (sum, r) => sum + Math.max(0, Math.min(r.prevContextTokens, r.firstCallTotalIn) - r.firstCallCachedIn),
    0,
  );
  const allHaveProviderBilling = records.length > 0 && records.every((r) => r.totalFromProvider === true && typeof r.providerBillingUsd === "number");
  const allHaveTtft = records.length > 0 && records.every((r) => typeof r.ttftMs === "number" && Number.isFinite(r.ttftMs));
  return {
    estimatedReuseLossTokens,
    actualCost: allHaveProviderBilling ? records.reduce((s, r) => s + (r.providerBillingUsd ?? 0), 0) : "不可量化",
    actualLatencyTtft: allHaveTtft ? records.reduce((s, r) => s + (r.ttftMs ?? 0), 0) / records.length : "不可量化",
  };
}

function isDiagnosticOnlyScope(changedPaths: string[]): { ok: boolean; disallowed: string[] } {
  const allowed = new Set([REPORT_REL_PATH, TEST_REL_PATH]);
  const disallowed = changedPaths.filter((p) => !allowed.has(p));
  return { ok: changedPaths.length > 0 && disallowed.length === 0, disallowed };
}

function buildRoleInstructions(opts: {
  includeDeploy?: boolean;
  previewUrl?: string;
  readOnlyLocal?: boolean;
  sessionId?: string;
}): string {
  const prompts = platformPrompts("zh-CN");
  const sid = opts.sessionId ?? "rt-0000000000000000";
  const parts: string[] = [
    "RECORD_ENTRY_PLACEHOLDER",
    ...(opts.includeDeploy ? [deployInstruction(sid, "zh-CN")] : []),
    prompts.browserAcceptance,
    prompts.platformUi,
    prompts.uiEvidence,
    prompts.linkRead,
    prompts.processCleanup,
    ...(opts.previewUrl ? [previewUrlInstruction(opts.previewUrl, "zh-CN")] : []),
    prompts.presentation,
    opts.readOnlyLocal
      ? "合己本地应用数据优先 capability_search → capability_describe → capability_invoke，先筛选聚合再取明细，避免浏览器逐页操作。当前仅允许本地查询。"
      : "合己本地应用数据优先 capability_search → capability_describe → capability_invoke，先筛选聚合再取明细，避免浏览器逐页操作。本地业务增删改查按应用、集合和操作授权，可选择仅本次或本会话允许；批量操作复用对应权限，不得绕过拒绝结果。",
  ];
  return parts.join("\n\n");
}

describe("Pi 同版本热续聊前缀漂移离线诊断（6ffac1c9-d）", () => {
  const baseSample: RequestPrefixSample = {
    baseSystemPrompt: "PI_BASE_SYSTEM_PROMPT_FIXED",
    roleInstructions: buildRoleInstructions({}),
    mcpServers: "platform_browser:/opt/bridge-browser.mjs|capability:/opt/bridge-cap.mjs",
  };

  it("验收1：相同请求样本的共同前缀覆盖完整请求，单独改变 roleInstructions 可准确定位差异字段与首个差异位置", () => {
    const same = compareRequestPrefixes(baseSample, { ...baseSample });
    expect(same.identical).toBe(true);
    expect(same.commonPrefixLength).toBe(same.totalPrevLength);
    expect(same.commonPrefixLength).toBe(same.totalCurLength);
    expect(same.firstDiffField).toBeNull();
    expect(same.firstDiffOffset).toBeNull();

    const fpBase = computePrefixFingerprint({
      runtimeKind: "pi",
      roleInstructions: baseSample.roleInstructions,
      platformBrowser: { bridgePath: "/opt/bridge-browser.mjs", socketPath: "/tmp/b1.sock", hookPath: "/opt/hook.mjs" },
      capabilityGateway: { bridgePath: "/opt/bridge-cap.mjs" },
      model: "deepseek/deepseek-flash",
      platformSha: "0a7fd4851c7c",
      cliVersion: "1.6.1",
    });
    expect(diffPrefixFields(fpBase, fpBase)).toEqual([]);

    // 场景 A：仅新增 previewUrlInstruction（+96 字符，位于 browserBlocks 之后）
    const withPreviewRole = buildRoleInstructions({ previewUrl: "http://127.0.0.1:41730" });
    expect(withPreviewRole.length - baseSample.roleInstructions.length).toBe(96);
    const diffPreview = compareRequestPrefixes(baseSample, { ...baseSample, roleInstructions: withPreviewRole });
    expect(diffPreview.identical).toBe(false);
    expect(diffPreview.firstDiffField).toBe("roleInstructions");
    expect(diffPreview.changedFields).toEqual(["roleInstructions"]);
    expect(diffPreview.firstDiffFieldOffset).toBe(
      baseSample.roleInstructions.indexOf(platformPrompts("zh-CN").presentation),
    );
    expect(diffPreview.commonPrefixLength).toBe(
      baseSample.baseSystemPrompt.length + 2 + diffPreview.firstDiffFieldOffset!,
    );

    // 场景 B：仅新增 deployInstruction（+232 字符，位于 browserBlocks 之前 → 更早截断共同前缀）
    const withDeployRole = buildRoleInstructions({ includeDeploy: true });
    expect(withDeployRole.length - baseSample.roleInstructions.length).toBe(232);
    const diffDeploy = compareRequestPrefixes(baseSample, { ...baseSample, roleInstructions: withDeployRole });
    expect(diffDeploy.firstDiffField).toBe("roleInstructions");
    expect(diffDeploy.changedFields).toEqual(["roleInstructions"]);
    expect(diffDeploy.firstDiffOffset!).toBeLessThan(diffPreview.firstDiffOffset!);

    // 场景 C：上轮带 deployInstruction，次轮移除 deployInstruction 并新增 5 位端口尾斜杠 previewUrlInstruction（净差 -135）
    const withPreviewSlashRole = buildRoleInstructions({ previewUrl: "http://127.0.0.1:41730/" });
    expect(withPreviewSlashRole.length - withDeployRole.length).toBe(-135);
    const diffDeployToPreview = compareRequestPrefixes(
      { ...baseSample, roleInstructions: withDeployRole },
      { ...baseSample, roleInstructions: withPreviewSlashRole },
    );
    expect(diffDeployToPreview.firstDiffField).toBe("roleInstructions");
    expect(diffDeployToPreview.firstDiffOffset).toBe(diffDeploy.firstDiffOffset);

    // 场景 D：仅切换末尾 localData 只读提示（净差 -43，截断点位于 roleInstructions 最末尾）
    const readOnlyRole = buildRoleInstructions({ readOnlyLocal: true });
    expect(readOnlyRole.length - baseSample.roleInstructions.length).toBe(-43);
    const diffLocalTail = compareRequestPrefixes(baseSample, { ...baseSample, roleInstructions: readOnlyRole });
    expect(diffLocalTail.firstDiffField).toBe("roleInstructions");
    expect(diffLocalTail.firstDiffOffset!).toBeGreaterThan(diffPreview.firstDiffOffset!);

    // 同步核对线上监控口径：同版本 roleInstructions 漂移触发 prefix-drift 且键归属 roleInstructions
    const fpPreview = computePrefixFingerprint({
      runtimeKind: "pi",
      roleInstructions: withPreviewRole,
      platformBrowser: { bridgePath: "/opt/bridge-browser.mjs", socketPath: "/tmp/b2.sock", hookPath: "/opt/hook.mjs" },
      capabilityGateway: { bridgePath: "/opt/bridge-cap.mjs" },
      model: "deepseek/deepseek-flash",
      platformSha: "0a7fd4851c7c",
      cliVersion: "1.6.1",
    });
    const fields = diffPrefixFields(fpBase, fpPreview);
    expect(fields).toEqual([`roleInstructions (${baseSample.roleInstructions.length}→${withPreviewRole.length} chars)`]);

    const t0 = Date.parse("2026-12-26T01:46:35.000Z");
    const sample = evaluateTurnCache({
      platformSessionId: "rt-sample-preview-drift",
      runtimeKind: "pi",
      model: "deepseek/deepseek-flash",
      prevModel: "deepseek/deepseek-flash",
      turnNo: 2,
      turnStartedAtMs: t0 + 27_301,
      turnEndedAtMs: t0 + 34_000,
      prevTurnEndedAtMs: t0,
      prevContextTokens: 42_273,
      prevPrefix: fpBase,
      prefix: fpPreview,
      turnUsageRecords: [{
        sampledAt: new Date(t0 + 30_000).toISOString(),
        occurredAt: new Date(t0 + 30_000).toISOString(),
        model: "deepseek/deepseek-flash",
        usageScope: "request",
        counterMode: "delta",
        raw: { input: 41_430, cacheRead: 1_408, output: 239 },
        input: 41_430,
        cachedInput: 1_408,
        output: 239,
        semantics: "pi-request-delta",
        sourceRef: "offline-fixture",
        reliability: "complete",
      }],
    }) as CacheMonitorSample;
    expect(sample.sameVersionPrefixDrift).toBe(true);
    expect(cacheReuseLoss(sample)).toBe(40_865);
    const reason = cacheAlertReason(sample, 1);
    expect(reason).toBe("prefix-drift");
    expect(cacheAlertKey(sample, reason!)).toBe("pi|prefix-drift|v2|deepseek%2Fdeepseek-flash|roleInstructions");
  });

  it("验收2：仅改变 MCP 参数时准确定位 mcpServers 且不会误归因为 roleInstructions 变化", () => {
    const mutatedMcp: RequestPrefixSample = {
      ...baseSample,
      mcpServers: "platform_browser:/opt/bridge-browser-v2.mjs|capability:/opt/bridge-cap.mjs",
    };
    const diff = compareRequestPrefixes(baseSample, mutatedMcp);
    expect(diff.identical).toBe(false);
    expect(diff.firstDiffField).toBe("mcpServers");
    expect(diff.changedFields).toEqual(["mcpServers"]);
    expect(diff.changedFields).not.toContain("roleInstructions");
    expect(diff.firstDiffFieldOffset).toBe("platform_browser:/opt/bridge-browser".length);

    const fpPrev = computePrefixFingerprint({
      runtimeKind: "pi",
      roleInstructions: baseSample.roleInstructions,
      platformBrowser: { bridgePath: "/opt/bridge-browser.mjs", socketPath: "/tmp/s1.sock", hookPath: "/opt/hook.mjs" },
      capabilityGateway: { bridgePath: "/opt/bridge-cap.mjs" },
      model: "deepseek/deepseek-flash",
      platformSha: "0a7fd4851c7c",
      cliVersion: "1.6.1",
    });
    const fpCur = computePrefixFingerprint({
      runtimeKind: "pi",
      roleInstructions: baseSample.roleInstructions,
      platformBrowser: { bridgePath: "/opt/bridge-browser-v2.mjs", socketPath: "/tmp/s2.sock", hookPath: "/opt/hook.mjs" },
      capabilityGateway: { bridgePath: "/opt/bridge-cap.mjs" },
      model: "deepseek/deepseek-flash",
      platformSha: "0a7fd4851c7c",
      cliVersion: "1.6.1",
    });
    const fpDiff = diffPrefixFields(fpPrev, fpCur);
    expect(fpDiff.some((f) => f.startsWith("mcpServers"))).toBe(true);
    expect(fpDiff.some((f) => f.startsWith("roleInstructions"))).toBe(false);

    const attribution = attributeCacheDrop({
      comparison: diff,
      warm: true,
      hitRate: 0.03,
      expectedMinHitRate: cacheExpectedMinHitRate("pi"),
      controlSampleCount: 10,
      controlMinHitRate: 0.92,
    });
    expect(attribution.status).toBe("confirmed");
    expect(attribution.cause).toBe("mcpServers");
  });

  it("验收3：缓存证据不足时输出未证实结论，计费与耗时缺失时输出不可量化，且脱敏报告不含原始提示词和敏感参数值", () => {
    const withDeploy = compareRequestPrefixes(baseSample, {
      ...baseSample,
      roleInstructions: buildRoleInstructions({ includeDeploy: true }),
    });

    // 缺少热窗证据或对照组时不得归因
    expect(attributeCacheDrop({
      comparison: withDeploy,
      warm: false,
      hitRate: 0.03,
      expectedMinHitRate: 0.85,
      controlSampleCount: 310,
      controlMinHitRate: 0.902,
    }).status).toBe("unconfirmed");

    expect(attributeCacheDrop({
      comparison: withDeploy,
      warm: true,
      hitRate: 0.03,
      expectedMinHitRate: 0.85,
      controlSampleCount: 0,
    }).status).toBe("unconfirmed");

    // 客户端估算成本（totalFromProvider: false）与仅端到端耗时（无 TTFT）均标记为不可量化
    const impact = quantifyImpact([
      {
        prevContextTokens: 42_273,
        firstCallTotalIn: 42_838,
        firstCallCachedIn: 1_408,
        providerBillingUsd: 0.0127,
        totalFromProvider: false,
        ttftMs: null,
        endToEndDurationMs: 1_481,
      },
    ]);
    expect(impact.estimatedReuseLossTokens).toBe(40_865);
    expect(impact.actualCost).toBe("不可量化");
    expect(impact.actualLatencyTtft).toBe("不可量化");

    // 脱敏诊断报告存在且无原始提示词与敏感参数泄漏
    const reportText = existsSync(REPORT_ABS_PATH) ? readFileSync(REPORT_ABS_PATH, "utf8") : "";
    expect(reportText.length).toBeGreaterThan(200);
    expect(reportText).toContain("不可量化");
    const forbiddenPatterns = [
      /【用户消息】/,
      /【平台运行规范】/,
      /平台记录入口：/,
      /本会话预览地址：/,
      /合己本地应用数据优先/,
      /\/Users\/[^\s]+/,
      /\/var\/folders\/[^\s]+/,
      /Bearer\s+[A-Za-z0-9._-]+/i,
      /\bsk-[A-Za-z0-9]{10,}/,
      /--context\s+"/,
      /\.sock\b/,
      /添加样例到演示应用/,
    ];
    for (const pattern of forbiddenPatterns) {
      expect(reportText).not.toMatch(pattern);
    }
  });

  it("验收4：诊断报告完整覆盖全部 14 次告警且已分析数量与证据不足数量之和为 14", () => {
    const reportText = existsSync(REPORT_ABS_PATH) ? readFileSync(REPORT_ABS_PATH, "utf8") : "";
    expect(reportText).toContain("告警覆盖汇总");

    const summaryMatch = /告警总数\s*`(\d+)`｜已分析数量\s*`(\d+)`｜证据不足数量\s*`(\d+)`/.exec(reportText);
    expect(summaryMatch).not.toBeNull();
    const total = Number(summaryMatch![1]);
    const analyzed = Number(summaryMatch![2]);
    const insufficient = Number(summaryMatch![3]);
    expect(total).toBe(14);
    expect(analyzed + insufficient).toBe(14);

    // 解析 14 行告警核对表
    const alertRows = reportText
      .split("\n")
      .filter((line) => /^\|\s*\d+\s*\|\s*`ca-[0-9a-f-]+`\s*\|/.test(line));
    expect(alertRows).toHaveLength(14);

    const foundIds = alertRows.map((row) => /`(ca-[0-9a-f-]+)`/.exec(row)![1]);
    expect(new Set(foundIds).size).toBe(14);
    expect([...foundIds].sort()).toEqual([...EXPECTED_ALERT_IDS].sort());

    let tableAnalyzed = 0;
    let tableInsufficient = 0;
    let totalReuseLoss = 0;
    for (const row of alertRows) {
      const cells = row.split("|").slice(1, -1).map((c) => c.trim());
      const reuseLoss = Number(cells[10]!.replace(/,/g, ""));
      const diffField = cells[11]!;
      const billing = cells[15]!;
      const status = cells[16]!;
      expect(Number.isFinite(reuseLoss) && reuseLoss > 0).toBe(true);
      totalReuseLoss += reuseLoss;
      expect(diffField).toContain("roleInstructions");
      expect(diffField).not.toContain("mcpServers");
      expect(billing).toBe("不可量化");
      if (status === "已分析") tableAnalyzed++;
      else if (status === "证据不足") tableInsufficient++;
    }
    expect(tableAnalyzed).toBe(analyzed);
    expect(tableInsufficient).toBe(insufficient);
    expect(tableAnalyzed + tableInsufficient).toBe(14);
    expect(totalReuseLoss).toBe(1_362_479);
  });

  it("验收5：现有 85.0% 基线与热窗配置保持不变，变更范围检查仅允许新增离线诊断测试与脱敏报告", () => {
    expect(cacheExpectedMinHitRate("pi")).toBe(0.85);
    expect(cacheWarmWindowMs("pi")).toBe(5 * 60_000);

    expect(isDiagnosticOnlyScope([REPORT_REL_PATH, TEST_REL_PATH])).toEqual({
      ok: true,
      disallowed: [],
    });
    expect(isDiagnosticOnlyScope([REPORT_REL_PATH, TEST_REL_PATH, "packages/runtime-sessions/src/manager.ts"]).ok).toBe(false);
    expect(isDiagnosticOnlyScope([REPORT_REL_PATH, TEST_REL_PATH, "packages/runtime-sessions/src/cache-monitor.ts"]).ok).toBe(false);
    expect(isDiagnosticOnlyScope([REPORT_REL_PATH, TEST_REL_PATH, "scripts/run-test-gate.mjs"]).ok).toBe(false);
  });
});
