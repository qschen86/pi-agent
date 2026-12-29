/**
 * 第 5 层「指标自愈」的核心检测与即时触发引擎：
 *
 * 重点监控四类核心运行指标：
 * 1. CI 部署（过去 20 次有效部署 ok/failed，至少 5 次才判定）：
 *    - 部署成功率 < 80% → 生成指标异常证据包 & 自愈候选
 *    - 次均部署成功耗时（扣除等待会话空闲）> 10 分钟 → 生成指标异常证据包 & 自愈候选
 * 2. 会话缓存（过去 5 次有效热续聊首调，按 runtime 维度）：
 *    - 低于基线（Claude/Codex/Pi < 85%，Antigravity < 80%）累计 >= 2 次即触发检测（由 CacheMonitor + CacheAlertService 写入证据包并回调触发）
 *    - 前缀指纹漂移且旧上下文未复用量达到 3 万 tokens 时单次触发
 * 3. 连接线路（近 1 小时滚动窗口，覆盖局域网直连 / P2P 直连 / 自建中继 / 公共中继 + Web/自有域名 SSE）：
 *    - 按不同网络环境分别设定中断次数与网速 / 延迟基线，超标自动进入自愈检测与修复，部署前固定需人类确认。
 *
 * 4. 外部写入：按 runtime 统计近 1 小时独立冲突，达到 3 次即时触发；重复 409 不计数。
 *
 * 触发机制：
 * - 即时触发：缓存告警落盘时立即回调，或定时轮询（每 5 分钟）发现 CI 部署 20 次窗口 / 连接线路近 1 小时窗口越线时，立即异步发起一次「指标自愈」检测；
 * - 冷却防风暴：同一指标 key 30 分钟内不重复即时触发（落盘在 metric-alerts/state.json）；
 * - 夜间兜底：每晚 03:00 自愈夜检照常取走当前越线的指标候选，确保不会漏检。
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  CACHE_MONITOR_WINDOW_ANOMALY_THRESHOLD,
  CACHE_MONITOR_WINDOW_SIZE,
  summarizeCacheWindow,
  type CacheMonitorSample,
  type CacheWindowSummary
} from "@pi-agent/runtime-sessions";
import { whenIdleDirs } from "../../../../scripts/deploy-when-idle.mjs";
import { parseDeployHistoryLine, type DeployHistoryEntry } from "../deploy-history.js";
import { runTimes, type RunTimes } from "../deployment-progress.js";
import type { IntakeItem } from "./intake.js";
import type { EffectWatchService } from "./effect-watch.js";
import {
  evaluateRouteMetrics,
  ROUTE_ENV_THRESHOLDS,
  ROUTE_METRIC_WINDOW_MS,
  RouteMetricStore,
  type ActiveRouteHint,
  type RouteMetricEntrySnapshot,
  type RouteMetricEvent,
  type RouteMetricSnapshot,
  type WebDomainSseWindow,
} from "./route-metrics.js";

import { buildExternalWriteItem, evaluateExternalWrites, EXTERNAL_WRITE_THRESHOLDS, externalWriteMetricKey,
  type ExternalWriteSample, type ExternalWriteMetricSnapshot, type ExternalWriteRuntimeSnapshot } from "./external-write-metrics.js";

export {
  evaluateRouteMetrics,
  readWebDomainSseWindow,
  ROUTE_ENV_THRESHOLDS,
  ROUTE_METRIC_WINDOW_MS,
  RouteMetricStore,
  type ActiveRouteHint,
  type RouteEnvThreshold,
  type RouteMetricEntrySnapshot,
  type RouteMetricEnv,
  type RouteMetricEvent,
  type RouteMetricSnapshot,
  type TunnelRouteEnv,
  type WebDomainSseWindow,
} from "./route-metrics.js";

export const METRIC_THRESHOLDS = {
  deploy: {
    /** 检测周期：过去 20 次有效部署（仅计 ok / failed，排除 cancelled / expired / already-live） */
    windowSize: 20,
    /** 至少多少次有效部署才开始异常判定（避免冷启动样本太少误报） */
    minSamples: 5,
    /** 部署成功率异常水位：低于 80% 触发检测 */
    minSuccessRate: 0.80,
    /** 次均部署成功耗时异常水位：高于 10 分钟（扣掉等待会话时间）触发检测 */
    maxAvgOkDurationMs: 10 * 60_000,
  },
  cache: {
    /** 检测周期：过去 5 次有效热续聊首调 */
    windowSize: CACHE_MONITOR_WINDOW_SIZE,
    /** 过去 5 次中累计低于异常值达到 2 次即发起检测 */
    anomalyThreshold: CACHE_MONITOR_WINDOW_ANOMALY_THRESHOLD,
  },
  route: {
    /** 检测周期：最近 1 小时滚动窗口 */
    windowMs: ROUTE_METRIC_WINDOW_MS,
    /** 按网络环境分档的中断次数 / 网速 / 延迟基线 */
    byEnv: ROUTE_ENV_THRESHOLDS,
  },
  externalWrite: EXTERNAL_WRITE_THRESHOLDS,
  /** 同指标即时触发冷却时间（30 分钟），防止连续告警风暴 */
  triggerCooldownMs: 30 * 60_000,
} as const;

/** observing：修复刚上线，只看上线后的新样本，攒够 minSamples 前不判定（见 DeployObservation）。 */
export const DEPLOY_RATE_KEY = "metric:ci-deploy:success-rate";
export const DEPLOY_DURATION_KEY = "metric:ci-deploy:avg-duration";

export type MetricStatus = "ok" | "alert" | "watch" | "insufficient" | "no-data" | "observing";

export interface DeployWindowSample {
  at: string;
  sha: string;
  state: "ok" | "failed";
  outcome: string;
  runtimeKind: string;
  note: string;
  subject: string;
  durationMs?: number;
}

/** 窗口型指标的观察期：上次修复上线后，只统计上线之后的新部署，攒够 need 次才重新判定。 */
export interface DeployObservation {
  sinceAt: string;
  sampleCount: number;
  need: number;
}

export interface DeployMetricSnapshot {
  windowSize: number;
  minSamples: number;
  minSuccessRate: number;
  maxAvgOkDurationMs: number;
  sampleCount: number;
  okCount: number;
  failedCount: number;
  successRate: number | null;
  durationSampleCount: number;
  avgOkDurationMs: number | null;
  p50OkDurationMs: number | null;
  slowOkCount: number;
  successRateStatus: MetricStatus;
  avgDurationStatus: MetricStatus;
  status: MetricStatus;
  firstAt: string | null;
  lastAt: string | null;
  recentSamples: DeployWindowSample[];
  /** evaluateDeployMetrics 传了 sinceMs 时给出：这份快照只含上线后的新部署，且样本还没攒够。 */
  observation?: DeployObservation;
  /** 合并快照（snapshot()）里按指标分别标注：哪一项还在观察期。 */
  observations?: { successRate?: DeployObservation; avgDuration?: DeployObservation };
}

export interface MetricSuppression {
  report?: import("./doctors.js").HealReportRef;
  code:
    | "ignored"
    | "fixing"
    | "evaluating"
    | "awaiting-human"
    | "awaiting-deploy"
    | "human-no-fix"
    | "no-fix-recent"
    | "low-benefit"
    | "failed-limit"
    | "cooldown"
    | "observing";
  label: string;
  detail: string;
  findingId?: string;
  until?: string;
}

export interface MetricSelfHealSnapshot {
  generatedAt: string;
  deploy: DeployMetricSnapshot;
  cache: CacheWindowSummary;
  route: RouteMetricSnapshot;
  externalWrite?: ExternalWriteMetricSnapshot;
  thresholds: typeof METRIC_THRESHOLDS;
  /** 当前超标但被去重/处理中/冷却/屏蔽规则暂缓触发的指标说明（key 为 metricKey 或 metric:cache:<runtimeKind>） */
  suppressions?: Record<string, MetricSuppression>;
}

export interface MetricAlertBundle {
  schema: 1;
  alertId: string;
  metricKey: string;
  kind: "ci-deploy-success-rate" | "ci-deploy-avg-duration" | "route-disconnect" | "route-speed" | "external-write-conflicts";
  createdAt: string;
  updatedAt: string;
  deploy?: DeployMetricSnapshot;
  route?: RouteMetricSnapshot;
  routeEntry?: RouteMetricEntrySnapshot;
  externalWrite?: ExternalWriteMetricSnapshot;
  externalWriteEntry?: ExternalWriteRuntimeSnapshot;
}

interface MetricAlertIndex {
  version: 1;
  byKey: Record<string, { alertId: string; updatedAt: string }>;
  lastTriggeredAt: Record<string, string>;
}

const ALERT_ID_RE = /^ma-[0-9a-f-]{8,40}$/;

function fmtPct(r: number | null): string {
  return r === null ? "—" : `${(r * 100).toFixed(1)}%`;
}

function fmtMinutes(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} 秒`;
  return `${(ms / 60_000).toFixed(1).replace(/\.0$/, "")} 分钟`;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

const deployHistoryCache = new Map<string, { mtimeMs: number; size: number; valid: DeployHistoryEntry[] }>();
const runFileCache = new Map<string, { mtimeMs: number; size: number; sha: string | null; times: RunTimes | undefined }>();

function readValidDeployHistory(historyFile: string): DeployHistoryEntry[] {
  let st: { mtimeMs: number; size: number };
  try { st = statSync(historyFile); } catch { return []; }
  const cached = deployHistoryCache.get(historyFile);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.valid;
  const valid: DeployHistoryEntry[] = [];
  try {
    const lines = readFileSync(historyFile, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const entry = parseDeployHistoryLine(lines[i]!, i);
      if (!entry || (entry.state !== "ok" && entry.state !== "failed")) continue;
      valid.push(entry);
    }
  } catch { /* 日志不可读时返回空样本 */ }
  if (deployHistoryCache.size >= 8) {
    const oldest = deployHistoryCache.keys().next().value;
    if (oldest) deployHistoryCache.delete(oldest);
  }
  deployHistoryCache.set(historyFile, { mtimeMs: st.mtimeMs, size: st.size, valid });
  return valid;
}

function readOneRunFile(file: string): { sha: string | null; times: RunTimes | undefined } | null {
  let st: { mtimeMs: number; size: number };
  try { st = statSync(file); } catch { return null; }
  const cached = runFileCache.get(file);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return { sha: cached.sha, times: cached.times };
  try {
    const run = JSON.parse(readFileSync(file, "utf8"));
    const t = runTimes(run);
    const sha = typeof run.sha === "string" ? run.sha.slice(0, 7).toLowerCase() : null;
    if (runFileCache.size >= 512) {
      const oldest = runFileCache.keys().next().value;
      if (oldest) runFileCache.delete(oldest);
    }
    runFileCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, sha, times: t });
    return { sha, times: t };
  } catch { return null; }
}

/** 读取 when-idle/runs 里的流程耗时存档（与 stats.ts 同口径）：优先按窗口里出现的 sha 直接按文件名读，避免每次全扫几百个历史文件。 */
function readRunTimesMap(runsDir: string, wantedShas?: Set<string>): Map<string, RunTimes> {
  const runs = new Map<string, RunTimes>();
  if (!existsSync(runsDir)) return runs;
  try {
    if (wantedShas && wantedShas.size > 0) {
      let missing = false;
      for (const sha of wantedShas) {
        if (!/^[a-f0-9]{7}$/.test(sha)) { missing = true; continue; }
        const parsed = readOneRunFile(join(runsDir, `${sha}.json`));
        if (parsed?.times && parsed.sha) runs.set(parsed.sha, parsed.times);
        else missing = true;
      }
      if (!missing) return runs;
      // 仅对非 <7位hex>.json 的兼容文件名兜底扫描（常见路径下 runs/ 均按 <sha7>.json 命名，0 次额外读盘）
      for (const name of readdirSync(runsDir)) {
        if (!name.endsWith(".json") || /^[a-f0-9]{7}\.json$/i.test(name)) continue;
        const parsed = readOneRunFile(join(runsDir, name));
        if (parsed?.times && parsed.sha) runs.set(parsed.sha, parsed.times);
      }
      return runs;
    }
    for (const name of readdirSync(runsDir)) {
      if (!name.endsWith(".json")) continue;
      const parsed = readOneRunFile(join(runsDir, name));
      if (parsed?.times && parsed.sha) runs.set(parsed.sha, parsed.times);
    }
  } catch { /* runs 目录不可读时降级为无耗时样本 */ }
  return runs;
}

function evaluateDeployFromValid(
  valid: DeployHistoryEntry[],
  runsDir: string,
  opts: { windowSize?: number; minSamples?: number; minSuccessRate?: number; maxAvgOkDurationMs?: number; sinceMs?: number } = {}
): DeployMetricSnapshot {
  const windowSize = Math.max(1, opts.windowSize ?? METRIC_THRESHOLDS.deploy.windowSize);
  const minSamples = Math.max(1, opts.minSamples ?? METRIC_THRESHOLDS.deploy.minSamples);
  const minSuccessRate = opts.minSuccessRate ?? METRIC_THRESHOLDS.deploy.minSuccessRate;
  const maxAvgOkDurationMs = opts.maxAvgOkDurationMs ?? METRIC_THRESHOLDS.deploy.maxAvgOkDurationMs;

  // 观察期：只认修复上线之后的新部署；旧窗口里的失败 / 慢部署是修复前的，不能拿来再判一次
  const observed = opts.sinceMs !== undefined;
  const counted = observed ? valid.filter((e) => (e.atMs ?? 0) > opts.sinceMs!) : valid;
  const windowEntries = counted.slice(-windowSize);
  const wantedShas = new Set<string>();
  for (const e of windowEntries) {
    wantedShas.add((e.deployedSha || e.sha).slice(0, 7).toLowerCase());
    wantedShas.add(e.sha.slice(0, 7).toLowerCase());
  }
  const runs = windowEntries.length ? readRunTimesMap(runsDir, wantedShas) : new Map<string, RunTimes>();

  const recentSamples: DeployWindowSample[] = windowEntries.map((e) => {
    const shaKey = (e.deployedSha || e.sha).slice(0, 7).toLowerCase();
    const fallbackKey = e.sha.slice(0, 7).toLowerCase();
    const run = runs.get(shaKey) ?? runs.get(fallbackKey);
    const matched = run && e.atMs && Math.abs(run.endMs - e.atMs) < 10 * 60_000 ? run : undefined;
    const durationMs = matched ? Math.max(0, matched.endMs - matched.startMs - matched.waitingMs) : undefined;
    return {
      at: e.at,
      sha: e.sha.slice(0, 7),
      state: e.state as "ok" | "failed",
      outcome: e.outcome,
      runtimeKind: e.runtimeKind,
      note: e.note,
      subject: e.subject,
      ...(durationMs !== undefined ? { durationMs } : {})
    };
  });

  const sampleCount = recentSamples.length;
  const okSamples = recentSamples.filter((s) => s.state === "ok");
  const okCount = okSamples.length;
  const failedCount = sampleCount - okCount;
  const successRate = sampleCount > 0 ? okCount / sampleCount : null;

  const okDurations = okSamples.map((s) => s.durationMs).filter((d): d is number => typeof d === "number" && Number.isFinite(d));
  const durationSampleCount = okDurations.length;
  const avgOkDurationMs = durationSampleCount > 0
    ? Math.round(okDurations.reduce((a, b) => a + b, 0) / durationSampleCount)
    : null;
  const p50OkDurationMs = median(okDurations);
  const slowOkCount = okDurations.filter((d) => d > maxAvgOkDurationMs).length;

  const observing = observed && sampleCount < minSamples;
  const successRateStatus: MetricStatus = observing
    ? "observing"
    : sampleCount === 0
      ? "no-data"
      : sampleCount < minSamples
        ? "insufficient"
        : successRate! < minSuccessRate
          ? "alert"
          : "ok";
  const avgDurationStatus: MetricStatus = observing
    ? "observing"
    : durationSampleCount === 0
      ? (sampleCount === 0 ? "no-data" : "insufficient")
      : sampleCount < minSamples
        ? "insufficient"
        : avgOkDurationMs! > maxAvgOkDurationMs
          ? "alert"
          : "ok";
  const status: MetricStatus = successRateStatus === "alert" || avgDurationStatus === "alert"
    ? "alert"
    : observing
      ? "observing"
      : sampleCount === 0
        ? "no-data"
        : sampleCount < minSamples
          ? "insufficient"
          : "ok";

  return {
    windowSize,
    minSamples,
    minSuccessRate,
    maxAvgOkDurationMs,
    sampleCount,
    okCount,
    failedCount,
    successRate,
    durationSampleCount,
    avgOkDurationMs,
    p50OkDurationMs,
    slowOkCount,
    successRateStatus,
    avgDurationStatus,
    status,
    firstAt: recentSamples[0]?.at ?? null,
    lastAt: recentSamples[recentSamples.length - 1]?.at ?? null,
    recentSamples,
    ...(observing ? { observation: { sinceAt: new Date(opts.sinceMs!).toISOString(), sampleCount, need: minSamples } } : {})
  };
}

/** 评估过去 20 次有效 CI 部署的成功率与次均成功耗时。 */
export function evaluateDeployMetrics(
  deployRoot?: string,
  opts: { windowSize?: number; minSamples?: number; minSuccessRate?: number; maxAvgOkDurationMs?: number; sinceMs?: number } = {}
): DeployMetricSnapshot {
  const root = deployRoot ?? process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui");
  const dirs = whenIdleDirs(root);
  return evaluateDeployFromValid(readValidDeployHistory(join(dirs.home, "history.log")), join(dirs.home, "runs"), opts);
}

/**
 * 两项 CI 指标各有各的观察起点（各自的结论各自修复上线）：分别按上线后的新部署算，再拼成一份给水位卡片用。
 * 数值与状态取各自「上线后」窗口的（观察期结束后仍是，直到窗口被新部署填满）；recentSamples / 首末次仍是完整窗口，只作展示。
 */
export function mergeObservedDeploy(base: DeployMetricSnapshot, rate: DeployMetricSnapshot, dur: DeployMetricSnapshot): DeployMetricSnapshot {
  const observations = {
    ...(rate.observation ? { successRate: rate.observation } : {}),
    ...(dur.observation ? { avgDuration: dur.observation } : {})
  };
  // 没有观察起点的指标 evaluateDeploy 直接给的是 base 本身；有起点的（含观察期已结束的）都按上线后的样本展示，与产生候选的口径一致
  if (rate === base && dur === base) return base;
  const pair = [rate.successRateStatus, dur.avgDurationStatus];
  const status: MetricStatus = pair.includes("alert") ? "alert" : pair.includes("ok") ? "ok" : pair.includes("observing") ? "observing" : base.status;
  return {
    ...base,
    sampleCount: rate.sampleCount, okCount: rate.okCount, failedCount: rate.failedCount, successRate: rate.successRate,
    durationSampleCount: dur.durationSampleCount, avgOkDurationMs: dur.avgOkDurationMs, p50OkDurationMs: dur.p50OkDurationMs, slowOkCount: dur.slowOkCount,
    successRateStatus: rate.successRateStatus, avgDurationStatus: dur.avgDurationStatus, status,
    ...(Object.keys(observations).length ? { observations } : {})
  };
}

function buildSuccessRateItem(deploy: DeployMetricSnapshot, alertId?: string): IntakeItem {
  const pct = fmtPct(deploy.successRate);
  const basePct = `${Math.round(deploy.minSuccessRate * 100)}%`;
  const failedSamples = deploy.recentSamples.filter((s) => s.state === "failed");
  const byOutcome = new Map<string, number>();
  for (const s of failedSamples) byOutcome.set(s.outcome || "failed", (byOutcome.get(s.outcome || "failed") ?? 0) + 1);
  const outcomeText = [...byOutcome.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ×${n}`).join("、");
  const recentLines = failedSamples.slice(-6).map((s) =>
    `- ${s.at} · ${s.sha} · ${s.outcome}${s.runtimeKind && s.runtimeKind !== "unknown" ? `（${s.runtimeKind}）` : ""}${s.note ? ` — ${s.note.slice(0, 120)}` : ""}`
  );
  const firstFailedAt = failedSamples[0]?.at ?? deploy.firstAt;
  const lastFailedAt = failedSamples[failedSamples.length - 1]?.at ?? deploy.lastAt;
  const title = `指标异常：CI 部署成功率 ${pct}（近 ${deploy.sampleCount} 次，基线 ≥${basePct}）`;
  return {
    board: "ci-deploy",
    source: "metric",
    key: DEPLOY_RATE_KEY,
    title: title.slice(0, 60),
    impact: {
      occurrences: deploy.failedCount,
      ...(firstFailedAt ? { firstSeen: firstFailedAt } : {}),
      ...(lastFailedAt ? { lastSeen: lastFailedAt } : {})
    },
    verdict: "do",
    confidence: "high",
    reason: `过去 ${deploy.sampleCount} 次有效部署成功 ${deploy.okCount} 次、失败 ${deploy.failedCount} 次，成功率 ${pct} 低于异常水位 ${basePct}${outcomeText ? `（失败分布：${outcomeText}）` : ""}。`,
    plan: {
      title: `修复 CI 部署成功率跌破 ${basePct}`,
      rootCause: outcomeText ? `近期部署失败集中在：${outcomeText}，需结合对应 stage 日志定位高频门禁/集成阻断点` : "近期 CI 部署失败率偏高，需结合门禁与部署日志排查高频失败原因",
      impact: `近 ${deploy.sampleCount} 次有效部署失败 ${deploy.failedCount} 次（成功率 ${pct}），反复阻塞代码上线并消耗重试耗时`,
      proposal: [
        "读取指标证据包与最近失败部署对应的 when-idle/stage-*.log 及 .gate.json，归类高频失败原因",
        "针对排名前列的可复现门禁/集成失败项修复根因或加固前置校验",
        "补齐回归测试并通过门禁验证，跟踪后续部署成功率恢复到 80% 以上"
      ],
      benefit: `将近 ${deploy.windowSize} 次部署成功率恢复到 ${basePct} 以上，减少上线中断与人工返工`,
      cost: "中",
      risk: "涉及部署流程或门禁规则的改动需通过现有门禁与控制器单测",
      acceptance: [
        "定位最近 20 次部署中排名前列的失败原因并给出修复",
        `新提交通过门禁验证，后续 20 次部署成功率恢复至 ${basePct} 以上`
      ]
    },
    analysis: [
      `监控口径：过去 ${deploy.windowSize} 次有效部署（仅计 ok / failed），当前样本 ${deploy.sampleCount} 次：成功 ${deploy.okCount} 次、失败 ${deploy.failedCount} 次，成功率 ${pct}（水位 ≥${basePct}）`,
      ...(outcomeText ? [`失败退出码分布：${outcomeText}`] : []),
      "最近失败记录：",
      ...recentLines,
      ...(alertId ? [`证据文件：metric-alerts/${alertId}.json`] : [])
    ],
    ...(alertId ? { refs: [{ type: "notice" as const, label: `指标证据包 ${alertId}`, href: `/api/diagnostics/metric-alerts/${alertId}` }] } : {})
  };
}

function buildAvgDurationItem(deploy: DeployMetricSnapshot, alertId?: string): IntakeItem {
  const avgStr = fmtMinutes(deploy.avgOkDurationMs);
  const p50Str = fmtMinutes(deploy.p50OkDurationMs);
  const baseStr = fmtMinutes(deploy.maxAvgOkDurationMs);
  const slowSamples = deploy.recentSamples
    .filter((s) => s.state === "ok" && typeof s.durationMs === "number")
    .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))
    .slice(0, 5);
  const slowLines = slowSamples.map((s) =>
    `- ${s.at} · ${s.sha} · 耗时 ${fmtMinutes(s.durationMs ?? null)}${s.subject ? ` — ${s.subject.slice(0, 80)}` : ""}`
  );
  const slowOkChrono = deploy.recentSamples
    .filter((s) => s.state === "ok" && typeof s.durationMs === "number" && s.durationMs > deploy.maxAvgOkDurationMs);
  const firstSlowAt = slowOkChrono[0]?.at ?? deploy.firstAt;
  const lastSlowAt = slowOkChrono[slowOkChrono.length - 1]?.at ?? deploy.lastAt;
  const title = `指标异常：CI 次均成功耗时 ${avgStr}（近 ${deploy.sampleCount} 次，基线 ≤${baseStr}）`;
  return {
    board: "ci-deploy",
    source: "metric",
    key: DEPLOY_DURATION_KEY,
    title: title.slice(0, 60),
    impact: {
      occurrences: Math.max(1, deploy.slowOkCount),
      ...(firstSlowAt ? { firstSeen: firstSlowAt } : {}),
      ...(lastSlowAt ? { lastSeen: lastSlowAt } : {})
    },
    verdict: "do",
    confidence: "high",
    reason: `过去 ${deploy.sampleCount} 次有效部署中有 ${deploy.durationSampleCount} 次成功部署带耗时存档，次均成功耗时 ${avgStr}（中位数 ${p50Str}），超过异常水位 ${baseStr}（其中 ${deploy.slowOkCount} 次超过 ${baseStr}）。`,
    plan: {
      title: `优化 CI 次均成功部署耗时（当前 ${avgStr}）`,
      rootCause: "近期成功部署的门禁/预发阶段有效耗时偏高（已扣除等待会话空闲时间），可能存在慢用例、高频触发全量回归或缓存未命中",
      impact: `次均成功部署耗时达 ${avgStr}（水位 ≤${baseStr}），拖慢迭代发布节奏与排队吞吐`,
      proposal: [
        "读取指标证据包与最慢几次部署的 stage 日志，拆分 typecheck / vitest / 浏览器测试 / 切换各段耗时",
        "定位拖慢均值的瓶颈（慢测试、误触完整回归规则、或门禁复用失效）并实施针对性优化",
        "验证门禁测试计划与单测全绿，推动次均成功部署耗时回落至 10 分钟以内"
      ],
      benefit: `将次均成功部署耗时压回 ${baseStr} 以内，缩短每次发布等待时间`,
      cost: "中",
      risk: "优化按需测试或门禁并发不能降低回归覆盖可靠性",
      acceptance: [
        "定位最近 20 次中拖慢成功部署耗时的主要阶段或用例",
        `优化后通过门禁验证，次均成功部署耗时回落至 ${baseStr} 以内`
      ]
    },
    analysis: [
      `监控口径：过去 ${deploy.windowSize} 次有效部署中成功且有流程存档的样本（${deploy.durationSampleCount} 次），扣除等待会话空闲后的次均耗时 ${avgStr}，中位数 ${p50Str}（水位 ≤${baseStr}）`,
      `超过 ${baseStr} 的成功部署：${deploy.slowOkCount} 次`,
      "最慢成功部署 Top 5：",
      ...slowLines,
      ...(alertId ? [`证据文件：metric-alerts/${alertId}.json`] : [])
    ],
    ...(alertId ? { refs: [{ type: "notice" as const, label: `指标证据包 ${alertId}`, href: `/api/diagnostics/metric-alerts/${alertId}` }] } : {})
  };
}

function fmtRate(kbps: number | null): string {
  if (kbps === null || !Number.isFinite(kbps)) return "—";
  return kbps >= 1024 ? `${(kbps / 1024).toFixed(1)} MB/s` : `${Math.max(1, Math.round(kbps))} KB/s`;
}

function buildRouteDisconnectItem(route: RouteMetricSnapshot, entry: RouteMetricEntrySnapshot, alertId?: string): IntakeItem {
  const isWeb = entry.env === "web_domain";
  const reasonText = Object.entries(entry.disconnectReasons)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ×${n}`)
    .join("、");
  const baseLimit = entry.thresholds.maxDisconnects;
  const title = `指标异常：${entry.label}近 1 小时中断 ${entry.disconnectCount} 次（基线 ≤${baseLimit} 次）`;
  const proposal = isWeb
    ? [
      "读取指标证据包与同时段前端 network_window / 服务端 server-events 日志，核实 SSE 重连集中在哪个入口（主域/备用域/自建域）与页面",
      "检查服务端 SSE 心跳保活、超时清理与前端 session-sync 重连退避逻辑，定位异常断流根因并修复",
      "补齐 SSE 重连或保活相关回归测试并提交，等待人类确认后再部署"
    ]
    : entry.env === "lan" || entry.env === "p2p"
      ? [
        "读取指标证据包与远程连接日志，核实 WebRTC 直连断开原因（keepalive 超时 / ICE 抖动 / 加密帧异常）",
        "检查 remote-connect-service 与 webrtc-transport 的直连保活、重协商及无缝回退中继逻辑，修复可复现根因",
        "补齐直连断连恢复的回归测试并提交，等待人类确认后再部署"
      ]
      : [
        "读取指标证据包与 RelayWebSocketLink 状态记录，核实中继断开原因（心跳超时 / 限流 / 额度 / 跨天切换之外的异常关闭）",
        "检查 packages/remote-link/src/relay-client.ts 与 apps/web/src/remote-connect-service.ts 的心跳、重连退避与错误处理，修复根因",
        "补齐中继重连与容错回归测试并提交，等待人类确认后再部署"
      ];
  return {
    board: "remote-access",
    source: "metric",
    key: `metric:remote-route:disconnect:${entry.key}`,
    title: title.slice(0, 60),
    impact: {
      occurrences: entry.disconnectCount,
      firstSeen: route.fromAt,
      ...(entry.lastAt ? { lastSeen: entry.lastAt } : { lastSeen: route.toAt })
    },
    verdict: "do",
    confidence: "high",
    requireDeployConfirm: true,
    reason: `近 1 小时「${entry.label}」累计中断 ${entry.disconnectCount} 次，超过该网络环境基线（≤${baseLimit} 次）${reasonText ? `（原因分布：${reasonText}）` : ""}。`,
    plan: {
      title: `排查并修复「${entry.label}」频繁中断（近 1 小时 ${entry.disconnectCount} 次）`,
      rootCause: reasonText
        ? `近 1 小时内该线路中断集中在：${reasonText}，需结合对应通道心跳、重连或服务端代理日志定位根因`
        : `近 1 小时内「${entry.label}」频繁中断，可能存在心跳超时、连接泄漏、限流或网络抖动处理缺陷`,
      impact: `用户在「${entry.label}」上的实时连接反复中断重连，影响会话消息推送与交互连续性`,
      proposal,
      benefit: `将「${entry.label}」近 1 小时中断次数压回 ${baseLimit} 次以内，提升远程连接稳定性`,
      cost: "中",
      risk: "涉及远程连接/SSE 保活与重连逻辑，改动提交后必须经人类确认再部署",
      acceptance: [
        "定位近 1 小时线路高频中断的主要原因并给出代码修复（若纯外部网络故障则如实说明无需改代码）",
        "补齐回归测试且全绿，提交到修复分支等待人类确认部署"
      ]
    },
    analysis: [
      `监控口径：近 1 小时（${route.fromAt} ~ ${route.toAt}），网络环境「${entry.thresholds.label}」基线 ≤${baseLimit} 次`,
      `当前观测：${entry.label} 中断 ${entry.disconnectCount} 次${reasonText ? `（${reasonText}）` : ""}`,
      ...(isWeb && entry.meta ? [`Web SSE 附加统计：报错 ${entry.meta.sseErrors ?? 0} 次、建立 ${entry.meta.sseOpens ?? 0} 次、涉及 ${entry.meta.pages ?? 0} 个页面实例`] : []),
      ...(entry.avgKbps !== null ? [`同窗口实测网速：均值 ${fmtRate(entry.avgKbps)}（最低 ${fmtRate(entry.minKbps)}，${entry.speedSampleCount} 次传输）`] : []),
      ...(entry.p50RttMs !== null ? [`同窗口延迟：${isWeb ? "API 首字节均值" : "RTT 中位数"} ${entry.p50RttMs} ms（${entry.rttSampleCount} 个样本）`] : []),
      "部署策略：允许自动开修复会话，修完提交后必须等待人类确认再部署",
      ...(alertId ? [`证据文件：metric-alerts/${alertId}.json`] : [])
    ],
    ...(alertId ? { refs: [{ type: "notice" as const, label: `指标证据包 ${alertId}`, href: `/api/diagnostics/metric-alerts/${alertId}` }] } : {})
  };
}

function buildRouteSpeedItem(route: RouteMetricSnapshot, entry: RouteMetricEntrySnapshot, alertId?: string): IntakeItem {
  const isWeb = entry.env === "web_domain";
  const speedBad = entry.speedStatus === "alert";
  const rttBad = entry.rttStatus === "alert";
  const parts: string[] = [];
  if (speedBad && entry.avgKbps !== null && entry.thresholds.minAvgKbps !== null) {
    parts.push(`平均网速 ${fmtRate(entry.avgKbps)}（基线 ≥${fmtRate(entry.thresholds.minAvgKbps)}）`);
  }
  if (rttBad && entry.p50RttMs !== null) {
    parts.push(`${isWeb ? "API 首字节延迟" : "RTT 中位数"} ${entry.p50RttMs} ms（基线 ≤${entry.thresholds.maxP50RttMs} ms）`);
  }
  const summary = parts.join("，");
  const title = `指标异常：${entry.label}近 1 小时${speedBad ? `网速 ${fmtRate(entry.avgKbps)}` : `延迟 ${entry.p50RttMs} ms`}`;
  return {
    board: "remote-access",
    source: "metric",
    key: `metric:remote-route:speed:${entry.key}`,
    title: title.slice(0, 60),
    impact: {
      occurrences: Math.max(1, speedBad ? entry.speedSampleCount : entry.rttSampleCount),
      firstSeen: route.fromAt,
      ...(entry.lastAt ? { lastSeen: entry.lastAt } : { lastSeen: route.toAt })
    },
    verdict: "do",
    confidence: "high",
    requireDeployConfirm: true,
    reason: `近 1 小时「${entry.label}」质量跌破该网络环境基线：${summary}。`,
    plan: {
      title: `优化「${entry.label}」传输网速与延迟`,
      rootCause: isWeb
        ? `近 1 小时 Web / 自有域名 API 首字节均值达 ${entry.p50RttMs} ms（基线 ≤${entry.thresholds.maxP50RttMs} ms），可能存在慢接口阻塞、压缩缺失或服务端事件循环卡顿`
        : `近 1 小时「${entry.label}」${summary}，可能存在分片/流控窗口偏小、大响应未压缩、冗余轮询占带宽或未及时升级直连路径`,
      impact: `用户在「${entry.label}」上打开页面、拉取会话历史或加载大附件明显变慢`,
      proposal: isWeb
        ? [
          "读取指标证据包与同时段 server-events 慢请求/卡顿记录，定位拉高首字节耗时的具体路由",
          "对高频慢接口实施缓存、裁剪负载或异步化改造，减少响应排队耗时",
          "补齐回归测试并提交，等待人类确认后再部署"
        ]
        : [
          "读取指标证据包，检查 packages/remote-link/src/mac-adapter.ts、mux.ts 与 remote-connect-service.ts 的流控、压缩与直连升级逻辑",
          "定位导致吞吐偏低或延迟升高的代码瓶颈并实施针对性优化（若属纯外部链路带宽瓶颈则如实报告无需改动）",
          "补齐回归测试并提交，等待人类确认后再部署"
        ],
      benefit: `将「${entry.label}」恢复到该网络环境正常网速与延迟基线内，提升远程访问流畅度`,
      cost: "中",
      risk: "涉及远程通道流控或接口响应路径，改动提交后必须经人类确认再部署",
      acceptance: [
        "定位导致该线路近 1 小时网速偏慢或延迟偏高的主要瓶颈",
        "补齐回归测试且全绿，提交到修复分支等待人类确认部署"
      ]
    },
    analysis: [
      `监控口径：近 1 小时（${route.fromAt} ~ ${route.toAt}），网络环境「${entry.thresholds.label}」基线：${entry.thresholds.minAvgKbps !== null ? `网速 ≥${fmtRate(entry.thresholds.minAvgKbps)}（≥${entry.thresholds.minSpeedSamples} 次传输），` : ""}${isWeb ? "API 首字节均值" : "RTT 中位数"} ≤${entry.thresholds.maxP50RttMs} ms（≥${entry.thresholds.minRttSamples} 个样本）`,
      `当前观测：${summary}`,
      ...(entry.avgKbps !== null ? [`传输速率：均值 ${fmtRate(entry.avgKbps)}、最低 ${fmtRate(entry.minKbps)}（共 ${entry.speedSampleCount} 次 ≥16 KB 响应）`] : []),
      ...(entry.p50RttMs !== null ? [`延迟：${entry.p50RttMs} ms（共 ${entry.rttSampleCount} 个样本）`] : []),
      `同窗口中断次数：${entry.disconnectCount} 次（基线 ≤${entry.thresholds.maxDisconnects} 次）`,
      "部署策略：允许自动开修复会话，修完提交后必须等待人类确认再部署",
      ...(alertId ? [`证据文件：metric-alerts/${alertId}.json`] : [])
    ],
    ...(alertId ? { refs: [{ type: "notice" as const, label: `指标证据包 ${alertId}`, href: `/api/diagnostics/metric-alerts/${alertId}` }] } : {})
  };
}

export interface MetricSelfHealServiceOptions {
  /** 诊断数据根目录（证据包落在 <dir>/metric-alerts/） */
  dir: string;
  /** 部署目录根（默认 PI_AGENT_GUI_ROOT 或 ~/.pi-agent-gui） */
  deployRoot?: string;
  /** 这个 CI 指标上次修复上线的时间（ms）；有值就进入观察期，只统计这之后的新部署。 */
  observeSince?: (metricKey: string) => number | undefined;
  /** 读取实时缓存样本的函数 */
  readCacheSamples?: () => CacheMonitorSample[];
  readExternalWriteSamples?: (now: Date) => ExternalWriteSample[];
  /** 读取当前活跃连接的线路提示（让 0 中断的在线线路也显示正常水位） */
  readActiveRoutes?: () => ActiveRouteHint[];
  /** 测试注入：自定义读取近 1 小时 Web/自有域名 SSE 窗口 */
  readWebSse?: (now: Date, windowMs: number) => WebDomainSseWindow;
  /** 效果观察（effect-watch.ts）：没达到预期的观察随指标巡检转成自愈候选；修复上线时间同样问 observeSince */
  watches?: EffectWatchService;
  now?: () => Date;
  log?: (message: string) => void;
}

/**
 * 指标自愈服务：
 * - snapshot()：返回 CI 部署（近 20 次）+ 会话缓存（近 5 次）+ 连接线路与外部写入（近 1 小时）的实时指标水位快照；
 * - collect()：评估 CI 部署、连接线路与外部写入指标越线并落盘证据包，返回待投入自愈的 IntakeItem[]；
 * - recordRouteEvent()：持久化单条线路中断 / 测速 / 延迟事件；
 * - canTrigger() / markTriggered()：30 分钟冷却门，避免同指标反复即时触发检测。
 */
export class MetricSelfHealService {
  private readonly alertsDir: string;
  private readonly indexPath: string;
  private readonly routeStore: RouteMetricStore;
  private readonly now: () => Date;
  private index: MetricAlertIndex;

  constructor(private readonly opts: MetricSelfHealServiceOptions) {
    this.alertsDir = join(opts.dir, "metric-alerts");
    mkdirSync(this.alertsDir, { recursive: true, mode: 0o700 });
    this.indexPath = join(this.alertsDir, "index.json");
    this.now = opts.now ?? (() => new Date());
    this.routeStore = new RouteMetricStore(opts.dir, this.now);
    this.index = this.loadIndex();
  }

  /** 记录一条连接线路中断 / 测速 / 延迟事件（由 RemoteConnectService 实时回调）。 */
  recordRouteEvent(event: RouteMetricEvent): void {
    this.routeStore.record(event);
  }

  private evaluateRoute(now: Date): RouteMetricSnapshot {
    const windowMs = METRIC_THRESHOLDS.route.windowMs;
    const toMs = now.getTime();
    const fromMs = toMs - windowMs;
    const events = this.routeStore.readSince(fromMs, toMs);
    const activeRoutes = this.opts.readActiveRoutes?.() ?? [];
    const webSse = this.opts.readWebSse?.(now, windowMs);
    return evaluateRouteMetrics({
      diagnosticsDir: this.opts.dir,
      events,
      activeRoutes,
      ...(webSse ? { webSse } : {}),
      now,
      windowMs,
    });
  }

  /** CI 两项指标各自按观察期评估：共享一次 history.log 读取，不再重复读盘 3 遍。 */
  private evaluateDeploy(): { base: DeployMetricSnapshot; rate: DeployMetricSnapshot; dur: DeployMetricSnapshot } {
    const root = this.opts.deployRoot ?? process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui");
    const dirs = whenIdleDirs(root);
    const valid = readValidDeployHistory(join(dirs.home, "history.log"));
    const runsDir = join(dirs.home, "runs");
    const base = evaluateDeployFromValid(valid, runsDir);
    const since = (key: string) => {
      const ms = this.opts.observeSince?.(key);
      return ms !== undefined && Number.isFinite(ms) ? { sinceMs: ms } : undefined;
    };
    const rateSince = since(DEPLOY_RATE_KEY), durSince = since(DEPLOY_DURATION_KEY);
    return {
      base,
      rate: rateSince ? evaluateDeployFromValid(valid, runsDir, rateSince) : base,
      dur: durSince ? evaluateDeployFromValid(valid, runsDir, durSince) : base
    };
  }

  private buildItems(
    rate: DeployMetricSnapshot,
    dur: DeployMetricSnapshot,
    route: RouteMetricSnapshot,
    externalWrite: ExternalWriteMetricSnapshot,
    persist: boolean
  ): IntakeItem[] {
    const items: IntakeItem[] = [];
    if (rate.successRateStatus === "alert") {
      const alertId = persist
        ? this.upsertBundle(DEPLOY_RATE_KEY, "ci-deploy-success-rate", { deploy: rate })
        : this.index.byKey[DEPLOY_RATE_KEY]?.alertId;
      items.push(buildSuccessRateItem(rate, alertId));
    }
    if (dur.avgDurationStatus === "alert") {
      const alertId = persist
        ? this.upsertBundle(DEPLOY_DURATION_KEY, "ci-deploy-avg-duration", { deploy: dur })
        : this.index.byKey[DEPLOY_DURATION_KEY]?.alertId;
      items.push(buildAvgDurationItem(dur, alertId));
    }
    for (const entry of route.routes) {
      if (entry.disconnectStatus === "alert") {
        const key = `metric:remote-route:disconnect:${entry.key}`;
        const alertId = persist
          ? this.upsertBundle(key, "route-disconnect", { route, routeEntry: entry })
          : this.index.byKey[key]?.alertId;
        items.push(buildRouteDisconnectItem(route, entry, alertId));
      }
      if (entry.speedStatus === "alert" || entry.rttStatus === "alert") {
        const key = `metric:remote-route:speed:${entry.key}`;
        const alertId = persist
          ? this.upsertBundle(key, "route-speed", { route, routeEntry: entry })
          : this.index.byKey[key]?.alertId;
        items.push(buildRouteSpeedItem(route, entry, alertId));
      }
    }
    for (const entry of externalWrite.runtimes) {
      if (entry.status !== "alert") continue;
      const key = externalWriteMetricKey(entry.runtimeKind);
      const alertId = persist
        ? this.upsertBundle(key, "external-write-conflicts", { externalWrite, externalWriteEntry: entry })
        : this.index.byKey[key]?.alertId;
      items.push(buildExternalWriteItem(externalWrite, entry, alertId));
    }
    // 效果观察：persist（巡检 / 即时触发）时把这一轮的结论落盘；没达到预期的转成候选，走同一套冷却、复用与处置
    if (this.opts.watches) {
      try { items.push(...this.opts.watches.evaluate(this.now(), (key) => this.opts.observeSince?.(key), persist).items); }
      catch (e) { this.opts.log?.(`效果观察判定失败：${(e as Error).message}`); }
    }
    return items;
  }

  /** 一次评估同时产出页面快照与只读越线候选，避免 overview() 连调 snapshot() + collect() 重复算两遍。 */
  snapshotWithItems(): { snapshot: MetricSelfHealSnapshot; items: IntakeItem[] } {
    const now = this.now();
    const { base, rate, dur } = this.evaluateDeploy();
    const deploy = mergeObservedDeploy(base, rate, dur);
    const samples = this.opts.readCacheSamples?.() ?? [];
    const cache = summarizeCacheWindow(samples, {
      windowSize: METRIC_THRESHOLDS.cache.windowSize,
      anomalyThreshold: METRIC_THRESHOLDS.cache.anomalyThreshold,
      now
    });
    const route = this.evaluateRoute(now);
    const externalWrite = evaluateExternalWrites(this.opts.readExternalWriteSamples?.(now) ?? [], now);
    const snapshot: MetricSelfHealSnapshot = {
      generatedAt: now.toISOString(),
      deploy,
      cache,
      route,
      externalWrite,
      thresholds: METRIC_THRESHOLDS
    };
    const items = this.buildItems(rate, dur, route, externalWrite, false);
    return { snapshot, items };
  }

  snapshot(): MetricSelfHealSnapshot {
    return this.snapshotWithItems().snapshot;
  }

  /**
   * 采集当前越线的 CI 部署、连接线路与外部写入指标候选；仅在 persist=true（真跑或即时触发）时落盘证据包，
   * pending() 只读预演时传 persist=false，不产生磁盘副作用。
   */
  collect(opts: { persist?: boolean } = {}): { items: IntakeItem[]; deploy: DeployMetricSnapshot; route: RouteMetricSnapshot } {
    const now = this.now();
    const { base: deploy, rate, dur } = this.evaluateDeploy();
    const route = this.evaluateRoute(now);
    const externalWrite = evaluateExternalWrites(this.opts.readExternalWriteSamples?.(now) ?? [], now);
    const items = this.buildItems(rate, dur, route, externalWrite, !!opts.persist);
    return { items, deploy, route };
  }

  readBundle(alertId: string): MetricAlertBundle | null {
    if (!ALERT_ID_RE.test(alertId)) return null;
    const p = join(this.alertsDir, `${alertId}.json`);
    if (!existsSync(p)) return null;
    try { return JSON.parse(readFileSync(p, "utf8")) as MetricAlertBundle; }
    catch { return null; }
  }

  /** 这个指标 key 剩余的即时触发冷却毫秒数（0 表示已过冷却期）。 */
  cooldownRemainingMs(metricKey: string, cooldownMs = METRIC_THRESHOLDS.triggerCooldownMs): number {
    this.index = this.loadIndex();
    const last = this.index.lastTriggeredAt[metricKey];
    if (!last) return 0;
    const elapsed = this.now().getTime() - Date.parse(last);
    if (!Number.isFinite(elapsed) || elapsed >= cooldownMs) return 0;
    return Math.max(0, cooldownMs - elapsed);
  }

  /** 这个指标 key 是否已经过完即时触发冷却期（30 分钟）。 */
  canTrigger(metricKey: string, cooldownMs = METRIC_THRESHOLDS.triggerCooldownMs): boolean {
    return this.cooldownRemainingMs(metricKey, cooldownMs) === 0;
  }

  markTriggered(metricKey: string): void {
    this.index = this.loadIndex();
    this.index.lastTriggeredAt[metricKey] = this.now().toISOString();
    this.saveIndex();
  }

  private upsertBundle(
    metricKey: string,
    kind: MetricAlertBundle["kind"],
    payload: { deploy?: DeployMetricSnapshot; route?: RouteMetricSnapshot; routeEntry?: RouteMetricEntrySnapshot; externalWrite?: ExternalWriteMetricSnapshot; externalWriteEntry?: ExternalWriteRuntimeSnapshot }
  ): string {
    this.index = this.loadIndex();
    const nowIso = this.now().toISOString();
    const existing = this.index.byKey[metricKey];
    const alertId = existing?.alertId ?? `ma-${randomUUID().slice(0, 12)}`;
    const prev = existing ? this.readBundle(alertId) : null;
    const bundle: MetricAlertBundle = {
      schema: 1,
      alertId,
      metricKey,
      kind,
      createdAt: prev?.createdAt ?? nowIso,
      updatedAt: nowIso,
      ...(payload.deploy ? { deploy: payload.deploy } : {}),
      ...(payload.route ? { route: payload.route } : {}),
      ...(payload.routeEntry ? { routeEntry: payload.routeEntry } : {}),
      ...(payload.externalWrite ? { externalWrite: payload.externalWrite } : {}),
      ...(payload.externalWriteEntry ? { externalWriteEntry: payload.externalWriteEntry } : {}),
    };
    this.writeJson(join(this.alertsDir, `${alertId}.json`), bundle);
    this.index.byKey[metricKey] = { alertId, updatedAt: nowIso };
    this.saveIndex();
    return alertId;
  }

  private loadIndex(): MetricAlertIndex {
    if (!existsSync(this.indexPath)) return { version: 1, byKey: {}, lastTriggeredAt: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.indexPath, "utf8")) as Partial<MetricAlertIndex>;
      return {
        version: 1,
        byKey: parsed.byKey && typeof parsed.byKey === "object" ? parsed.byKey : {},
        lastTriggeredAt: parsed.lastTriggeredAt && typeof parsed.lastTriggeredAt === "object" ? parsed.lastTriggeredAt : {}
      };
    } catch {
      return { version: 1, byKey: {}, lastTriggeredAt: {} };
    }
  }

  private saveIndex(): void {
    this.writeJson(this.indexPath, this.index);
  }

  private writeJson(file: string, data: unknown): void {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  }
}
