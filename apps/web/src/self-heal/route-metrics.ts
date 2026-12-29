/**
 * 第 5 层「指标自愈」的连接线路（近 1 小时）采集与分环境评估：
 *
 * 覆盖两类真实连接路径：
 * 1. RemoteConnectService 常驻通道（局域网直连 / P2P 直连 / 自建中继 / 公共中继）：
 *    - 中断次数：已建立通道的异常断开（排除人工关闭、设备撤销与 UTC 跨天 period_rollover）；
 *    - 网速：大响应（≥16 KB）实测传输速率（KB/s）；
 *    - 延迟：每 30 秒探测的往返延迟 RTT 中位数（ms）。
 * 2. Web / 自有域名 SSE（前端诊断 network_window，排除 localhost 本机回环）：
 *    - 中断次数：近 1 小时去重后的 sse_reconnects 之和（不含 sse_expected_reconnects：手机切后台冻结恢复、部署计划内交接的浏览器自动重连）；
 *    - 延迟参考：近 1 小时 API 首字节响应均值（headers_ms / api_finished）；按请求访问不测连续吞吐。
 *
 * 按不同网络环境分别设定异常阈值：局域网最严、P2P 与自建中继次之、跨境公共中继与 Web/自有域名 SSE 适当放宽。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MetricStatus } from "./metrics.js";

export type RouteMetricEnv = "lan" | "p2p" | "custom_relay" | "public_relay" | "web_domain";

export interface RouteEnvThreshold {
  label: string;
  /** 近 1 小时允许的最多中断次数（严格大于此值触发检测） */
  maxDisconnects: number;
  /** 近 1 小时有效传输平均网速下限（KB/s）；null 表示该环境不测吞吐 */
  minAvgKbps: number | null;
  /** 网速判定最少有效传输样本数 */
  minSpeedSamples: number;
  /** 近 1 小时延迟中位数 / 均值上限（ms） */
  maxP50RttMs: number;
  /** 延迟判定最少有效样本数 */
  minRttSamples: number;
}

export const ROUTE_METRIC_WINDOW_MS = 60 * 60_000;
const ROUTE_EVENT_RETENTION_MS = 24 * 60 * 60_000;
const PRUNE_INTERVAL_MS = 30 * 60_000;
const PRUNE_SIZE_BYTES = 512 * 1024;
const DAY_MS = 86_400_000;

/**
 * 按网络环境分档的异常阈值（近 1 小时滚动窗口）：
 * - 局域网直连：本地 Wi-Fi/有线，断连 ≥3 次、平均网速 <500 KB/s 或 RTT >100 ms 即异常；
 * - P2P 直连：跨网 NAT 直连，断连 ≥4 次、平均网速 <200 KB/s 或 RTT >250 ms 即异常；
 * - 自建中继：自有服务器单跳转发，断连 ≥4 次、平均网速 <150 KB/s 或 RTT >350 ms 即异常；
 * - 公共中继：跨境公有边缘节点，断连 ≥5 次、平均网速 <100 KB/s 或 RTT >500 ms 即异常；
 * - Web / 自有域名 SSE：多标签/移动浏览器切后台偶发重连，重连 ≥6 次或 API 首字节延迟 >1200 ms 即异常。
 */
export const ROUTE_ENV_THRESHOLDS: Readonly<Record<RouteMetricEnv, RouteEnvThreshold>> = {
  lan: {
    label: "局域网直连",
    maxDisconnects: 2,
    minAvgKbps: 500,
    minSpeedSamples: 3,
    maxP50RttMs: 100,
    minRttSamples: 5,
  },
  p2p: {
    label: "P2P 直连",
    maxDisconnects: 3,
    minAvgKbps: 200,
    minSpeedSamples: 3,
    maxP50RttMs: 250,
    minRttSamples: 5,
  },
  custom_relay: {
    label: "自建中继",
    maxDisconnects: 3,
    minAvgKbps: 150,
    minSpeedSamples: 3,
    maxP50RttMs: 350,
    minRttSamples: 5,
  },
  public_relay: {
    label: "公共中继",
    maxDisconnects: 4,
    minAvgKbps: 100,
    minSpeedSamples: 3,
    maxP50RttMs: 500,
    minRttSamples: 5,
  },
  web_domain: {
    label: "Web / 自有域名 SSE",
    maxDisconnects: 5,
    minAvgKbps: null,
    minSpeedSamples: 0,
    maxP50RttMs: 1200,
    minRttSamples: 10,
  },
} as const;

export type TunnelRouteEnv = Exclude<RouteMetricEnv, "web_domain">;

export interface RouteMetricEvent {
  at: string;
  kind: "disconnect" | "speed" | "rtt";
  env: TunnelRouteEnv;
  host?: string;
  deviceId?: string;
  reason?: string;
  kbps?: number;
  bytes?: number;
  ms?: number;
  rttMs?: number;
}

export interface ActiveRouteHint {
  env: TunnelRouteEnv;
  host?: string;
  deviceId?: string;
}

export interface RouteMetricEntrySnapshot {
  key: string;
  env: RouteMetricEnv;
  label: string;
  host?: string;
  disconnectCount: number;
  disconnectReasons: Record<string, number>;
  disconnectStatus: MetricStatus;
  speedSampleCount: number;
  avgKbps: number | null;
  minKbps: number | null;
  speedStatus: MetricStatus;
  rttSampleCount: number;
  p50RttMs: number | null;
  rttStatus: MetricStatus;
  status: MetricStatus;
  thresholds: RouteEnvThreshold;
  lastAt: string | null;
  /** Web/自有域名 SSE 的附加观测上下文（入口分布、活跃页数、SSE 报错数） */
  meta?: {
    sseErrors?: number;
    sseOpens?: number;
    pages?: number;
    entries?: Record<string, number>;
  };
}

export interface RouteMetricSnapshot {
  windowMs: number;
  fromAt: string;
  toAt: string;
  totalDisconnects: number;
  tunnelDisconnects: number;
  sseReconnects: number;
  speedSampleCount: number;
  avgKbps: number | null;
  rttSampleCount: number;
  p50RttMs: number | null;
  alertCount: number;
  disconnectStatus: MetricStatus;
  speedStatus: MetricStatus;
  status: MetricStatus;
  routes: RouteMetricEntrySnapshot[];
}

const ENV_ORDER: readonly RouteMetricEnv[] = ["lan", "p2p", "custom_relay", "public_relay", "web_domain"];

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function normalizeHost(host: string | undefined): string | undefined {
  const clean = typeof host === "string" ? host.trim().toLowerCase() : "";
  return clean || undefined;
}

export function routeKeyOf(env: RouteMetricEnv, host?: string): string {
  const h = normalizeHost(host);
  if ((env === "public_relay" || env === "custom_relay") && h) return `${env}:${h}`;
  return env;
}

export function routeLabelOf(env: RouteMetricEnv, host?: string): string {
  const base = ROUTE_ENV_THRESHOLDS[env].label;
  const h = normalizeHost(host);
  if ((env === "public_relay" || env === "custom_relay") && h) return `${base} · ${h}`;
  return base;
}

/**
 * 连接线路事件滚动存储（<diagnosticsDir>/metric-alerts/route-events.jsonl）：
 * - 追加写轻量、不阻塞热路径；
 * - 定期自动裁剪超过 24 小时的历史行，避免文件膨胀；
 * - 进程重启或蓝绿切换后近 1 小时数据不断档。
 */
export class RouteMetricStore {
  readonly file: string;
  private lastPruneAt = 0;

  constructor(dir: string, private readonly now: () => Date = () => new Date()) {
    this.file = join(dir, "metric-alerts", "route-events.jsonl");
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
  }

  record(event: RouteMetricEvent): void {
    const clean: RouteMetricEvent = {
      at: event.at || this.now().toISOString(),
      kind: event.kind,
      env: event.env,
      ...(normalizeHost(event.host) ? { host: normalizeHost(event.host) } : {}),
      ...(event.deviceId ? { deviceId: event.deviceId } : {}),
      ...(event.reason ? { reason: event.reason } : {}),
      ...(typeof event.kbps === "number" && Number.isFinite(event.kbps) && event.kbps >= 0 ? { kbps: Math.round(event.kbps) } : {}),
      ...(typeof event.bytes === "number" && Number.isFinite(event.bytes) && event.bytes >= 0 ? { bytes: Math.round(event.bytes) } : {}),
      ...(typeof event.ms === "number" && Number.isFinite(event.ms) && event.ms >= 0 ? { ms: Math.round(event.ms) } : {}),
      ...(typeof event.rttMs === "number" && Number.isFinite(event.rttMs) && event.rttMs >= 0 ? { rttMs: Math.round(event.rttMs) } : {}),
    };
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      appendFileSync(this.file, `${JSON.stringify(clean)}\n`, { mode: 0o600 });
      this.maybePrune();
    } catch {
      /* 采集落盘失败不影响主通道转发 */
    }
  }

  readSince(fromMs: number, toMs: number): RouteMetricEvent[] {
    if (!existsSync(this.file)) return [];
    let text = "";
    try { text = readFileSync(this.file, "utf8"); } catch { return []; }
    const out: RouteMetricEvent[] = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const e = JSON.parse(line) as Partial<RouteMetricEvent>;
        if (!e || typeof e.at !== "string") continue;
        if (e.kind !== "disconnect" && e.kind !== "speed" && e.kind !== "rtt") continue;
        if (e.env !== "lan" && e.env !== "p2p" && e.env !== "custom_relay" && e.env !== "public_relay") continue;
        const ts = Date.parse(e.at);
        if (!Number.isFinite(ts) || ts < fromMs || ts > toMs) continue;
        out.push(e as RouteMetricEvent);
      } catch {
        /* 半截行跳过 */
      }
    }
    return out;
  }

  private maybePrune(): void {
    const nowMs = this.now().getTime();
    let tooLarge = false;
    try { tooLarge = statSync(this.file).size > PRUNE_SIZE_BYTES; } catch { return; }
    if (!tooLarge && nowMs - this.lastPruneAt < PRUNE_INTERVAL_MS) return;
    this.lastPruneAt = nowMs;
    const cutoff = nowMs - ROUTE_EVENT_RETENTION_MS;
    try {
      const keep = readFileSync(this.file, "utf8")
        .split("\n")
        .filter((line) => {
          if (!line) return false;
          try {
            const parsed = JSON.parse(line) as { at?: string };
            const ts = typeof parsed.at === "string" ? Date.parse(parsed.at) : NaN;
            return Number.isFinite(ts) && ts >= cutoff;
          } catch {
            return false;
          }
        });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, keep.length ? `${keep.join("\n")}\n` : "", { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      /* 裁剪失败下次再试 */
    }
  }
}

/**
 * 单个上报窗口里「每个请求平均首字节耗时」的可信上限。超过它的窗口不是网络慢，而是请求在后台标签/
 * 休眠的移动浏览器里被冻结、恢复时才补记（实测一个请求记成 3,401,776 ms ≈ 57 分钟，把 2500 个正常请求
 * 的真实均值 ~140 ms 拉成 1509 ms 而误报）。该窗口的首字节耗时与请求数一并不计入均值；上限远大于
 * 前端任何读请求的超时，真实慢接口不会被它吞掉。
 */
export const WEB_HEADERS_MS_PER_REQUEST_CAP = 60_000;

/**
 * 上报窗口时长的可信上限。前端每 30 s 上报一个 network_window；窗口时长远超它（实测 90 分钟～2 小时）
 * 说明该页面在后台被冻结、恢复时才把整段冻结期补记成一个窗口，其中的请求首字节耗时（如 1 个请求
 * 40,293 ms、5 个请求合计 201,371 ms，每请求均值 ~40 s 低于上面的每请求上限）是冻结时长而不是网络慢。
 * 这类窗口同样不计入首字节均值；上限是正常 30 s 窗口的 4 倍，真实慢接口的窗口不会被它吞掉。
 */
export const WEB_WINDOW_MS_CAP = 120_000;

export interface WebDomainSseWindow {
  windowCount: number;
  sseReconnects: number;
  sseErrors: number;
  sseOpens: number;
  apiFinished: number;
  headersMsSum: number;
  /** 参与首字节均值的请求数（排除被冻结标签补记的离群窗口）；缺省视为 apiFinished */
  headersApiFinished?: number;
  /** 因首字节耗时离群而被排除出均值的窗口数 */
  headersOutlierWindows?: number;
  pages: number;
  entries: Record<string, number>;
  lastAt: string | null;
}

interface CachedSseRow {
  eventId: string | null;
  atStr: string;
  ts: number;
  entryTag: string;
  pageId: string | null;
  reconn: number;
  errs: number;
  opens: number;
  apiDone: number;
  hMs: number;
  /** 上报窗口时长（缺省 0 = 未知，不据此判离群） */
  winMs: number;
}
const sseDayCache = new Map<string, { mtimeMs: number; size: number; rows: CachedSseRow[] }>();

function readSseDayRows(file: string): CachedSseRow[] {
  let st: { mtimeMs: number; size: number };
  try { st = statSync(file); } catch { return []; }
  const cached = sseDayCache.get(file);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.rows;
  let text = "";
  try { text = readFileSync(file, "utf8"); } catch { return []; }
  const rows: CachedSseRow[] = [];
  for (const line of text.split("\n")) {
    // 99%+ 的诊断事件不是 network_window，先按子串预筛跳过，避免对整份 20MB 日志逐行 JSON.parse
    if (!line || !line.includes('"network_window"')) continue;
    let r: Record<string, unknown>;
    try { r = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (r["event_name"] !== "network_window") continue;
    if (r["environment"] === "test") continue;
    const atStr = typeof r["occurred_at"] === "string" ? r["occurred_at"] : (typeof r["at"] === "string" ? r["at"] : "");
    const ts = Date.parse(atStr);
    if (!Number.isFinite(ts)) continue;

    const ctx = (r["context"] && typeof r["context"] === "object" ? r["context"] : {}) as Record<string, unknown>;
    const entry = typeof ctx["entry"] === "string" ? ctx["entry"] : "unknown";
    const ingress = typeof r["ingress_entry"] === "string" ? r["ingress_entry"] : "unknown";
    // 本机 localhost 回环不算公网/自有域名连接线路
    if (entry === "local" || ingress === "local") continue;

    const extra = (r["extra"] && typeof r["extra"] === "object" ? r["extra"] : null) as Record<string, unknown> | null;
    if (!extra) continue;
    const num = (k: string) => {
      const v = extra[k];
      return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
    };

    const reconn = num("sse_reconnects");
    const errs = num("sse_errors");
    const opens = num("sse_opens");
    const apiDone = num("api_finished");
    const hMs = num("headers_ms");
    const winMs = num("window_ms");
    const sseLive = num("sse_open") + num("sse_connecting");
    // 只把实际有 SSE 或公网 API 活动的窗口计入样本
    if (reconn === 0 && errs === 0 && opens === 0 && sseLive === 0 && apiDone === 0) continue;

    rows.push({
      eventId: typeof r["event_id"] === "string" && r["event_id"] ? r["event_id"] : null,
      atStr,
      ts,
      entryTag: ingress !== "unknown" ? ingress : entry,
      pageId: typeof r["page_instance_id"] === "string" && r["page_instance_id"] ? r["page_instance_id"] : null,
      reconn,
      errs,
      opens,
      apiDone,
      hMs,
      winMs,
    });
  }
  if (sseDayCache.size >= 16) {
    const oldest = sseDayCache.keys().next().value;
    if (oldest) sseDayCache.delete(oldest);
  }
  sseDayCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, rows });
  return rows;
}

/**
 * 读取前端诊断事件流（<diagnosticsDir>/events/YYYY-MM-DD.jsonl）里近 1 小时的 Web / 自有域名 SSE 统计：
 * - 排除 environment="test" 与 localhost 本机回环（entry="local" 或 ingress_entry="local"）；
 * - 按 event_id 去重，汇总 sse_reconnects、sse_errors、sse_opens 与 API 首字节耗时。
 */
export function readWebDomainSseWindow(diagnosticsDir: string, now: Date, windowMs = ROUTE_METRIC_WINDOW_MS): WebDomainSseWindow {
  const toMs = now.getTime();
  const fromMs = toMs - windowMs;
  const daySet = new Set<string>([
    new Date(fromMs).toISOString().slice(0, 10),
    new Date(toMs).toISOString().slice(0, 10),
  ]);
  const seen = new Set<string>();
  const pageIds = new Set<string>();
  const entries: Record<string, number> = {};
  let windowCount = 0;
  let sseReconnects = 0;
  let sseErrors = 0;
  let sseOpens = 0;
  let apiFinished = 0;
  let headersMsSum = 0;
  let headersApiFinished = 0;
  let headersOutlierWindows = 0;
  let lastAt: string | null = null;

  for (const day of daySet) {
    const file = join(diagnosticsDir, "events", `${day}.jsonl`);
    for (const row of readSseDayRows(file)) {
      if (row.eventId) {
        if (seen.has(row.eventId)) continue;
        seen.add(row.eventId);
      }
      if (row.ts < fromMs || row.ts > toMs) continue;
      windowCount++;
      sseReconnects += row.reconn;
      sseErrors += row.errs;
      sseOpens += row.opens;
      apiFinished += row.apiDone;
      if (row.hMs > 0 && row.apiDone > 0 && (row.hMs / row.apiDone > WEB_HEADERS_MS_PER_REQUEST_CAP || row.winMs > WEB_WINDOW_MS_CAP)) {
        headersOutlierWindows++;
      } else {
        headersMsSum += row.hMs;
        headersApiFinished += row.apiDone;
      }
      if (row.pageId) pageIds.add(row.pageId);
      if (row.reconn > 0) entries[row.entryTag] = (entries[row.entryTag] ?? 0) + row.reconn;
      if (!lastAt || row.atStr > lastAt) lastAt = row.atStr;
    }
  }

  return {
    windowCount,
    sseReconnects,
    sseErrors,
    sseOpens,
    apiFinished,
    headersMsSum,
    headersApiFinished,
    headersOutlierWindows,
    pages: pageIds.size,
    entries,
    lastAt,
  };
}

export interface EvaluateRouteMetricsOptions {
  diagnosticsDir: string;
  events: RouteMetricEvent[];
  activeRoutes?: ActiveRouteHint[];
  webSse?: WebDomainSseWindow;
  now?: Date;
  windowMs?: number;
}

/** 评估近 1 小时连接线路中断次数与网速/延迟指标（按网络环境分档判定）。 */
export function evaluateRouteMetrics(opts: EvaluateRouteMetricsOptions): RouteMetricSnapshot {
  const now = opts.now ?? new Date();
  const windowMs = Math.max(60_000, opts.windowMs ?? ROUTE_METRIC_WINDOW_MS);
  const toMs = now.getTime();
  const fromMs = toMs - windowMs;

  interface Bucket {
    key: string;
    env: TunnelRouteEnv;
    host?: string;
    disconnects: number;
    reasons: Record<string, number>;
    speeds: number[];
    rtts: number[];
    lastAt: string | null;
    active: boolean;
  }

  const buckets = new Map<string, Bucket>();
  const ensureBucket = (env: TunnelRouteEnv, host?: string): Bucket => {
    const h = normalizeHost(host);
    const key = routeKeyOf(env, h);
    let b = buckets.get(key);
    if (!b) {
      b = { key, env, ...(h ? { host: h } : {}), disconnects: 0, reasons: {}, speeds: [], rtts: [], lastAt: null, active: false };
      buckets.set(key, b);
    }
    return b;
  };

  for (const hint of opts.activeRoutes ?? []) {
    const b = ensureBucket(hint.env, hint.host);
    b.active = true;
  }

  for (const e of opts.events) {
    const ts = Date.parse(e.at);
    if (!Number.isFinite(ts) || ts < fromMs || ts > toMs) continue;
    const b = ensureBucket(e.env, e.host);
    if (!b.lastAt || e.at > b.lastAt) b.lastAt = e.at;
    if (e.kind === "disconnect") {
      b.disconnects++;
      const reason = e.reason || "disconnect";
      b.reasons[reason] = (b.reasons[reason] ?? 0) + 1;
    } else if (e.kind === "speed" && typeof e.kbps === "number" && Number.isFinite(e.kbps) && e.kbps >= 0) {
      b.speeds.push(e.kbps);
    } else if (e.kind === "rtt" && typeof e.rttMs === "number" && Number.isFinite(e.rttMs) && e.rttMs >= 0) {
      b.rtts.push(e.rttMs);
    }
  }

  const routes: RouteMetricEntrySnapshot[] = [];

  for (const b of buckets.values()) {
    const th = ROUTE_ENV_THRESHOLDS[b.env];
    const hasActivity = b.active || b.disconnects > 0 || b.speeds.length > 0 || b.rtts.length > 0;
    const disconnectStatus: MetricStatus = !hasActivity
      ? "no-data"
      : b.disconnects > th.maxDisconnects
        ? "alert"
        : "ok";

    const avgKbps = b.speeds.length > 0
      ? Math.round(b.speeds.reduce((sum, v) => sum + v, 0) / b.speeds.length)
      : null;
    const minKbps = b.speeds.length > 0 ? Math.min(...b.speeds) : null;
    const speedStatus: MetricStatus = th.minAvgKbps === null
      ? "no-data"
      : b.speeds.length === 0
        ? "no-data"
        : b.speeds.length < th.minSpeedSamples
          ? "insufficient"
          : avgKbps! < th.minAvgKbps
            ? "alert"
            : "ok";

    const p50RttMs = median(b.rtts);
    const rttStatus: MetricStatus = b.rtts.length === 0
      ? "no-data"
      : b.rtts.length < th.minRttSamples
        ? "insufficient"
        : p50RttMs! > th.maxP50RttMs
          ? "alert"
          : "ok";

    const status: MetricStatus =
      disconnectStatus === "alert" || speedStatus === "alert" || rttStatus === "alert"
        ? "alert"
        : hasActivity
          ? "ok"
          : "no-data";

    routes.push({
      key: b.key,
      env: b.env,
      label: routeLabelOf(b.env, b.host),
      ...(b.host ? { host: b.host } : {}),
      disconnectCount: b.disconnects,
      disconnectReasons: b.reasons,
      disconnectStatus,
      speedSampleCount: b.speeds.length,
      avgKbps,
      minKbps,
      speedStatus,
      rttSampleCount: b.rtts.length,
      p50RttMs,
      rttStatus,
      status,
      thresholds: th,
      lastAt: b.lastAt,
    });
  }

  // Web / 自有域名 SSE 统计
  const web = opts.webSse ?? readWebDomainSseWindow(opts.diagnosticsDir, now, windowMs);
  if (web.windowCount > 0 || web.sseReconnects > 0) {
    const th = ROUTE_ENV_THRESHOLDS.web_domain;
    const disconnectStatus: MetricStatus = web.sseReconnects > th.maxDisconnects ? "alert" : "ok";
    const headerSamples = web.headersApiFinished ?? web.apiFinished;
    const avgHeadersMs = headerSamples > 0 && web.headersMsSum > 0
      ? Math.round(web.headersMsSum / headerSamples)
      : null;
    const rttStatus: MetricStatus = avgHeadersMs === null
      ? "no-data"
      : headerSamples < th.minRttSamples
        ? "insufficient"
        : avgHeadersMs > th.maxP50RttMs
          ? "alert"
          : "ok";
    const status: MetricStatus = disconnectStatus === "alert" || rttStatus === "alert" ? "alert" : "ok";
    const disconnectReasons: Record<string, number> = {};
    if (web.sseReconnects > 0) {
      if (Object.keys(web.entries).length > 0) {
        for (const [k, n] of Object.entries(web.entries)) disconnectReasons[`sse:${k}`] = n;
      } else {
        disconnectReasons["sse_reconnect"] = web.sseReconnects;
      }
    }
    routes.push({
      key: "web_domain",
      env: "web_domain",
      label: th.label,
      disconnectCount: web.sseReconnects,
      disconnectReasons,
      disconnectStatus,
      speedSampleCount: 0,
      avgKbps: null,
      minKbps: null,
      speedStatus: "no-data",
      rttSampleCount: headerSamples,
      p50RttMs: avgHeadersMs,
      rttStatus,
      status,
      thresholds: th,
      lastAt: web.lastAt,
      meta: {
        sseErrors: web.sseErrors,
        sseOpens: web.sseOpens,
        pages: web.pages,
        entries: web.entries,
      },
    });
  }

  routes.sort((a, b) => {
    const as = a.status === "alert" ? 0 : 1;
    const bs = b.status === "alert" ? 0 : 1;
    if (as !== bs) return as - bs;
    return ENV_ORDER.indexOf(a.env) - ENV_ORDER.indexOf(b.env) || a.key.localeCompare(b.key);
  });

  const tunnelDisconnects = routes.filter((r) => r.env !== "web_domain").reduce((s, r) => s + r.disconnectCount, 0);
  const sseReconnects = routes.filter((r) => r.env === "web_domain").reduce((s, r) => s + r.disconnectCount, 0);
  const totalDisconnects = tunnelDisconnects + sseReconnects;

  const allSpeeds = opts.events
    .filter((e) => {
      const ts = Date.parse(e.at);
      return e.kind === "speed" && Number.isFinite(ts) && ts >= fromMs && ts <= toMs && typeof e.kbps === "number" && Number.isFinite(e.kbps);
    })
    .map((e) => e.kbps!);
  const allTunnelRtts = opts.events
    .filter((e) => {
      const ts = Date.parse(e.at);
      return e.kind === "rtt" && Number.isFinite(ts) && ts >= fromMs && ts <= toMs && typeof e.rttMs === "number" && Number.isFinite(e.rttMs);
    })
    .map((e) => e.rttMs!);

  const avgKbps = allSpeeds.length > 0
    ? Math.round(allSpeeds.reduce((s, v) => s + v, 0) / allSpeeds.length)
    : null;
  const webRoute = routes.find((r) => r.env === "web_domain");
  const p50RttMs = allTunnelRtts.length > 0 ? median(allTunnelRtts) : (webRoute?.p50RttMs ?? null);
  const rttSampleCount = allTunnelRtts.length > 0 ? allTunnelRtts.length : (webRoute?.rttSampleCount ?? 0);

  const alertRoutes = routes.filter((r) => r.status === "alert");
  const disconnectStatus: MetricStatus = routes.length === 0
    ? "no-data"
    : routes.some((r) => r.disconnectStatus === "alert")
      ? "alert"
      : "ok";
  const speedStatus: MetricStatus = routes.some((r) => r.speedStatus === "alert" || r.rttStatus === "alert")
    ? "alert"
    : routes.some((r) => r.speedStatus === "ok" || r.rttStatus === "ok")
      ? "ok"
      : routes.some((r) => r.speedStatus === "insufficient" || r.rttStatus === "insufficient")
        ? "insufficient"
        : "no-data";
  const status: MetricStatus = alertRoutes.length > 0
    ? "alert"
    : routes.length > 0
      ? "ok"
      : "no-data";

  return {
    windowMs,
    fromAt: new Date(fromMs).toISOString(),
    toAt: now.toISOString(),
    totalDisconnects,
    tunnelDisconnects,
    sseReconnects,
    speedSampleCount: allSpeeds.length,
    avgKbps,
    rttSampleCount,
    p50RttMs,
    alertCount: alertRoutes.length,
    disconnectStatus,
    speedStatus,
    status,
    routes,
  };
}
