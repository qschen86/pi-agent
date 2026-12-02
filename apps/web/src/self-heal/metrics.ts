/**
 * 第 5 层「指标自愈」的核心检测与即时触发引擎：
 *
 * 重点监控两类核心运行指标：
 * 1. CI 部署（过去 20 次有效部署 ok/failed，至少 5 次才判定）：
 *    - 部署成功率 < 80% → 生成指标异常证据包 & 自愈候选
 *    - 次均部署成功耗时（扣除等待会话空闲）> 10 分钟 → 生成指标异常证据包 & 自愈候选
 * 2. 会话缓存（过去 5 次有效热续聊首调，按 runtime 维度）：
 *    - 低于基线（Claude/Codex/Pi < 85%，Antigravity < 80%）累计 >= 2 次即触发检测（由 CacheMonitor + CacheAlertService 写入证据包并回调触发）
 *    - 同版本前缀指纹漂移保留单次立即触发
 *
 * 触发机制：
 * - 即时触发：缓存告警落盘时立即回调，或定时轮询（每 5 分钟）发现 CI 部署 20 次窗口越线时，立即异步发起一次「指标自愈」检测；
 * - 冷却防风暴：同一指标 key 30 分钟内不重复即时触发（落盘在 metric-alerts/state.json）；
 * - 夜间兜底：每晚 03:00 自愈夜检照常取走当前越线的指标候选，确保不会漏检。
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
  /** 同指标即时触发冷却时间（30 分钟），防止连续告警风暴 */
  triggerCooldownMs: 30 * 60_000,
} as const;

export type MetricStatus = "ok" | "alert" | "watch" | "insufficient" | "no-data";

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
}

export interface MetricSelfHealSnapshot {
  generatedAt: string;
  deploy: DeployMetricSnapshot;
  cache: CacheWindowSummary;
  thresholds: typeof METRIC_THRESHOLDS;
}

export interface MetricAlertBundle {
  schema: 1;
  alertId: string;
  metricKey: string;
  kind: "ci-deploy-success-rate" | "ci-deploy-avg-duration";
  createdAt: string;
  updatedAt: string;
  deploy: DeployMetricSnapshot;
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

/** 读取 when-idle/runs 里的流程耗时存档（与 stats.ts 同口径）。 */
function readRunTimesMap(runsDir: string): Map<string, RunTimes> {
  const runs = new Map<string, RunTimes>();
  if (!existsSync(runsDir)) return runs;
  try {
    for (const name of readdirSync(runsDir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const run = JSON.parse(readFileSync(join(runsDir, name), "utf8"));
        const t = runTimes(run);
        if (t && typeof run.sha === "string") runs.set(run.sha.slice(0, 7).toLowerCase(), t);
      } catch { /* 单条坏文件不影响其余部署 */ }
    }
  } catch { /* runs 目录不可读时降级为无耗时样本 */ }
  return runs;
}

/** 评估过去 20 次有效 CI 部署的成功率与次均成功耗时。 */
export function evaluateDeployMetrics(
  deployRoot?: string,
  opts: { windowSize?: number; minSamples?: number; minSuccessRate?: number; maxAvgOkDurationMs?: number } = {}
): DeployMetricSnapshot {
  const windowSize = Math.max(1, opts.windowSize ?? METRIC_THRESHOLDS.deploy.windowSize);
  const minSamples = Math.max(1, opts.minSamples ?? METRIC_THRESHOLDS.deploy.minSamples);
  const minSuccessRate = opts.minSuccessRate ?? METRIC_THRESHOLDS.deploy.minSuccessRate;
  const maxAvgOkDurationMs = opts.maxAvgOkDurationMs ?? METRIC_THRESHOLDS.deploy.maxAvgOkDurationMs;

  const root = deployRoot ?? process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui");
  const dirs = whenIdleDirs(root);
  const historyFile = join(dirs.home, "history.log");

  const valid: DeployHistoryEntry[] = [];
  if (existsSync(historyFile)) {
    try {
      const lines = readFileSync(historyFile, "utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        const entry = parseDeployHistoryLine(lines[i]!, i);
        if (!entry || (entry.state !== "ok" && entry.state !== "failed")) continue;
        valid.push(entry);
      }
    } catch { /* 日志不可读时返回空样本 */ }
  }

  const windowEntries = valid.slice(-windowSize);
  const runs = windowEntries.length ? readRunTimesMap(join(dirs.home, "runs")) : new Map<string, RunTimes>();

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

  const successRateStatus: MetricStatus = sampleCount === 0
    ? "no-data"
    : sampleCount < minSamples
      ? "insufficient"
      : successRate! < minSuccessRate
        ? "alert"
        : "ok";
  const avgDurationStatus: MetricStatus = durationSampleCount === 0
    ? (sampleCount === 0 ? "no-data" : "insufficient")
    : sampleCount < minSamples
      ? "insufficient"
      : avgOkDurationMs! > maxAvgOkDurationMs
        ? "alert"
        : "ok";
  const status: MetricStatus = successRateStatus === "alert" || avgDurationStatus === "alert"
    ? "alert"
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
    recentSamples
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
  const title = `指标异常：CI 部署成功率 ${pct}（近 ${deploy.sampleCount} 次，基线 ≥${basePct}）`;
  return {
    board: "ci-deploy",
    source: "metric",
    key: "metric:ci-deploy:success-rate",
    title: title.slice(0, 60),
    impact: {
      occurrences: deploy.failedCount,
      ...(deploy.firstAt ? { firstSeen: deploy.firstAt } : {}),
      ...(deploy.lastAt ? { lastSeen: deploy.lastAt } : {})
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
  const title = `指标异常：CI 次均成功耗时 ${avgStr}（近 ${deploy.sampleCount} 次，基线 ≤${baseStr}）`;
  return {
    board: "ci-deploy",
    source: "metric",
    key: "metric:ci-deploy:avg-duration",
    title: title.slice(0, 60),
    impact: {
      occurrences: Math.max(1, deploy.slowOkCount),
      ...(deploy.firstAt ? { firstSeen: deploy.firstAt } : {}),
      ...(deploy.lastAt ? { lastSeen: deploy.lastAt } : {})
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

export interface MetricSelfHealServiceOptions {
  /** 诊断数据根目录（证据包落在 <dir>/metric-alerts/） */
  dir: string;
  /** 部署目录根（默认 PI_AGENT_GUI_ROOT 或 ~/.pi-agent-gui） */
  deployRoot?: string;
  /** 读取实时缓存样本的函数 */
  readCacheSamples?: () => CacheMonitorSample[];
  now?: () => Date;
  log?: (message: string) => void;
}

/**
 * 指标自愈服务：
 * - snapshot()：返回 CI 部署（近 20 次）+ 会话缓存（近 5 次）的实时指标水位快照（给设置 → 自愈页展示）；
 * - collect()：评估 CI 部署指标越线并落盘证据包，返回待投入自愈的 IntakeItem[]；
 * - canTrigger() / markTriggered()：30 分钟冷却门，避免同指标反复即时触发检测。
 */
export class MetricSelfHealService {
  private readonly alertsDir: string;
  private readonly indexPath: string;
  private readonly now: () => Date;
  private index: MetricAlertIndex;

  constructor(private readonly opts: MetricSelfHealServiceOptions) {
    this.alertsDir = join(opts.dir, "metric-alerts");
    mkdirSync(this.alertsDir, { recursive: true, mode: 0o700 });
    this.indexPath = join(this.alertsDir, "index.json");
    this.now = opts.now ?? (() => new Date());
    this.index = this.loadIndex();
  }

  snapshot(): MetricSelfHealSnapshot {
    const now = this.now();
    const deploy = evaluateDeployMetrics(this.opts.deployRoot);
    const samples = this.opts.readCacheSamples?.() ?? [];
    const cache = summarizeCacheWindow(samples, {
      windowSize: METRIC_THRESHOLDS.cache.windowSize,
      anomalyThreshold: METRIC_THRESHOLDS.cache.anomalyThreshold,
      now
    });
    return {
      generatedAt: now.toISOString(),
      deploy,
      cache,
      thresholds: METRIC_THRESHOLDS
    };
  }

  /**
   * 采集当前越线的 CI 部署指标候选；仅在 persist=true（真跑或即时触发）时落盘证据包，
   * pending() 只读预演时传 persist=false，不产生磁盘副作用。
   */
  collect(opts: { persist?: boolean } = {}): { items: IntakeItem[]; deploy: DeployMetricSnapshot } {
    const deploy = evaluateDeployMetrics(this.opts.deployRoot);
    const items: IntakeItem[] = [];
    if (deploy.successRateStatus === "alert") {
      const alertId = opts.persist ? this.upsertBundle("metric:ci-deploy:success-rate", "ci-deploy-success-rate", deploy) : this.index.byKey["metric:ci-deploy:success-rate"]?.alertId;
      items.push(buildSuccessRateItem(deploy, alertId));
    }
    if (deploy.avgDurationStatus === "alert") {
      const alertId = opts.persist ? this.upsertBundle("metric:ci-deploy:avg-duration", "ci-deploy-avg-duration", deploy) : this.index.byKey["metric:ci-deploy:avg-duration"]?.alertId;
      items.push(buildAvgDurationItem(deploy, alertId));
    }
    return { items, deploy };
  }

  readBundle(alertId: string): MetricAlertBundle | null {
    if (!ALERT_ID_RE.test(alertId)) return null;
    const p = join(this.alertsDir, `${alertId}.json`);
    if (!existsSync(p)) return null;
    try { return JSON.parse(readFileSync(p, "utf8")) as MetricAlertBundle; }
    catch { return null; }
  }

  /** 这个指标 key 是否已经过完即时触发冷却期（30 分钟）。 */
  canTrigger(metricKey: string, cooldownMs = METRIC_THRESHOLDS.triggerCooldownMs): boolean {
    this.index = this.loadIndex();
    const last = this.index.lastTriggeredAt[metricKey];
    if (!last) return true;
    const elapsed = this.now().getTime() - Date.parse(last);
    return !Number.isFinite(elapsed) || elapsed >= cooldownMs;
  }

  markTriggered(metricKey: string): void {
    this.index = this.loadIndex();
    this.index.lastTriggeredAt[metricKey] = this.now().toISOString();
    this.saveIndex();
  }

  private upsertBundle(metricKey: string, kind: MetricAlertBundle["kind"], deploy: DeployMetricSnapshot): string {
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
      deploy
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
