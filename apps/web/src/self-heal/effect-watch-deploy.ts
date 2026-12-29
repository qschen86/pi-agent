/**
 * 「测试和上线」板块可供效果观察的指标（effect-watch.ts）：
 * - 已有指标：部署成功率（和指标自愈 CI 部署成功率同一口径：只计 ok / failed）；
 * - 子指标（部署排队，2026-12-17 起）：登记到开始预发的最慢一成、叠加进同一批的比例、切换等空闲期间队列停住 ≥30 分钟的次数。
 *
 * 数据都是现成的，不新增埋点：部署历史 history.log（请求 id 前缀就是登记时刻 UTC）、守候日志 watcher.log
 * （本机时间，「开始预发 <候选>（请求 <提交>，叠加在已预发的 … / 基于线上…」「开始切换预发版本 …」，切换那次部署结束时守候进程才写下一行）、
 * 还在排队的请求 when-idle/requests/*.json。日志按文件大小 + 修改时间缓存，不每次重读。
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseDeployHistoryLine, type DeployHistoryEntry } from "../deploy-history.js";
import type { SubMetric } from "./effect-watch.js";

const MIN = 60_000;
/** 切换等空闲期间，有请求干等超过这么久算「队列停住」一次 */
export const STALL_MS = 30 * MIN;

export interface StageEvent { at: number; request: string; stacked: boolean }
export interface CutoverWindow { start: number; end: number }
export interface QueuedRequest { id: string; sha7: string; registeredAt: number; finishedAt?: number; state?: DeployHistoryEntry["state"] }
export interface DeployQueueData { stages: StageEvent[]; cutovers: CutoverWindow[]; requests: QueuedRequest[] }

const LINE = /^\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\] (.*)$/;
const STAGE = /^开始预发 [0-9a-f]{7}（请求 ([0-9a-f]{7})，(叠加在已预发的|基于线上)/;
const CUTOVER = /^开始切换预发版本 [0-9a-f]{7}/;

/** 守候日志的时间是本机时间（和写日志的守候进程同一台机器）。 */
const localMs = (m: RegExpExecArray) => new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!).getTime();

export function parseWatcherLog(text: string, fromMs = 0): Pick<DeployQueueData, "stages" | "cutovers"> {
  const stages: StageEvent[] = [], cutovers: CutoverWindow[] = [];
  let open: number | undefined;
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (!m) continue;
    const at = localMs(m);
    if (open !== undefined) { if (at >= fromMs || open >= fromMs) cutovers.push({ start: open, end: at }); open = undefined; }
    const msg = m[7]!;
    if (at < fromMs - 7 * 86_400_000) continue;
    const s = STAGE.exec(msg);
    if (s) { stages.push({ at, request: s[1]!, stacked: s[2] === "叠加在已预发的" }); continue; }
    if (CUTOVER.test(msg)) open = at;
  }
  return { stages, cutovers };
}

/** 请求 id = 登记时刻（UTC，去掉符号）+ 提交前 7 位，见 deploy-when-idle.mjs enqueue。 */
export function registeredAtOf(id: string): number | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{3})-([0-9a-f]{7})$/.exec(id);
  if (!m) return undefined;
  const ms = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!, +m[7]!);
  return Number.isFinite(ms) ? ms : undefined;
}

export function requestsFromHistory(lines: readonly string[]): QueuedRequest[] {
  const seen = new Map<string, QueuedRequest>();
  lines.forEach((line, i) => {
    const e = parseDeployHistoryLine(line, i);
    if (!e?.requestId || seen.has(e.requestId)) return;
    const reg = registeredAtOf(e.requestId);
    if (reg === undefined) return;
    seen.set(e.requestId, { id: e.requestId, sha7: e.requestId.slice(-7), registeredAt: reg, finishedAt: e.atMs || undefined, state: e.state });
  });
  return [...seen.values()];
}

const percentile = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
};

/** 请求第一次开始预发的时刻（登记之后、结束之前）。 */
function firstStage(q: QueuedRequest, stages: readonly StageEvent[]): number | undefined {
  for (const s of stages) if (s.request === q.sha7 && s.at >= q.registeredAt - 5_000 && (q.finishedAt === undefined || s.at <= q.finishedAt)) return s.at;
  return undefined;
}

/** 登记 → 开始预发，最慢一成（p90，分钟）：只算这一轮开始之后登记、已经结束（上线或失败）的请求。 */
export function queueToStageP90(d: DeployQueueData, fromMs: number, toMs: number): { value: number | null; samples: number; slowest: Array<{ id: string; minutes: number }> } {
  const waits: Array<{ id: string; minutes: number }> = [];
  for (const q of d.requests) {
    if (q.registeredAt < fromMs || q.finishedAt === undefined || q.finishedAt > toMs || (q.state !== "ok" && q.state !== "failed")) continue;
    const at = firstStage(q, d.stages);
    if (at !== undefined) waits.push({ id: q.id, minutes: Math.max(0, at - q.registeredAt) / MIN });
  }
  return { value: percentile(waits.map((w) => w.minutes), 0.9), samples: waits.length, slowest: waits.sort((a, b) => b.minutes - a.minutes).slice(0, 5) };
}

/** 叠加进同一批的比例（%）：这一轮里开始的预发，叠在已通过候选上的占多少。 */
export function stackedRatio(d: DeployQueueData, fromMs: number, toMs: number): { value: number | null; samples: number } {
  const xs = d.stages.filter((s) => s.at >= fromMs && s.at <= toMs);
  return { value: xs.length ? (xs.filter((s) => s.stacked).length / xs.length) * 100 : null, samples: xs.length };
}

/**
 * 切换等空闲期间队列停住的次数：一次切换（从开始到守候进程写下一行）里，有请求已经登记、还没开始预发也没结束，
 * 在这次切换期间干等了 ≥30 分钟，算一次。这一批自己的请求在切换前就预发过了，不算。
 */
export function idleWaitStalls(d: DeployQueueData, fromMs: number, toMs: number): { value: number; samples: number; stalls: Array<{ start: number; end: number; waiting: number }> } {
  const windows = d.cutovers.filter((w) => w.start >= fromMs && w.start <= toMs);
  const stalls: Array<{ start: number; end: number; waiting: number }> = [];
  for (const w of windows) {
    if (w.end - w.start < STALL_MS) continue;
    let waiting = 0;
    for (const q of d.requests) {
      const staged = firstStage(q, d.stages);
      // 结束了却查不到预发记录（直接已在线上、旧流程）：说不清它当时在不在等，不算
      if (staged === undefined && q.finishedAt !== undefined) continue;
      const left = Math.min(staged ?? Number.POSITIVE_INFINITY, q.finishedAt ?? Number.POSITIVE_INFINITY);
      const from = Math.max(w.start, q.registeredAt), to = Math.min(w.end, left);
      if (to - from >= STALL_MS) waiting++;
    }
    if (waiting) stalls.push({ ...w, waiting });
  }
  return { value: stalls.length, samples: windows.length, stalls };
}

/* ------------------------------ 读盘 ------------------------------ */

const fileCache = new Map<string, { mtimeMs: number; size: number; value: unknown }>();
/** kind 区分同一个文件的不同解析结果（history.log 既解析成请求，也解析成部署记录）。 */
function cached<T>(kind: string, file: string, parse: (text: string) => T, empty: T): T {
  let st: { mtimeMs: number; size: number };
  try { st = statSync(file); } catch { return empty; }
  const key = `${kind}\u0000${file}`;
  const hit = fileCache.get(key);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.value as T;
  let value = empty;
  try { value = parse(readFileSync(file, "utf8")); } catch { /* 读不了按没有数据 */ }
  fileCache.set(key, { mtimeMs: st.mtimeMs, size: st.size, value });
  return value;
}

/** 读部署排队的现成数据（守候目录 = <PI_AGENT_GUI_ROOT>/when-idle）。只保留近 60 天的守候日志事件。 */
export function readDeployQueue(whenIdleHome: string, now = Date.now()): DeployQueueData {
  const log = cached("stages", join(whenIdleHome, "watcher.log"), (t) => parseWatcherLog(t, now - 60 * 86_400_000), { stages: [], cutovers: [] });
  const done = cached("requests", join(whenIdleHome, "history.log"), (t) => requestsFromHistory(t.split("\n")), [] as QueuedRequest[]);
  const doneIds = new Set(done.map((q) => q.id));
  const pending: QueuedRequest[] = [];
  const dir = join(whenIdleHome, "requests");
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      const id = f.replace(/\.json$/, "");
      const reg = registeredAtOf(id);
      if (!f.endsWith(".json") || reg === undefined || doneIds.has(id)) continue;
      pending.push({ id, sha7: id.slice(-7), registeredAt: reg });
    }
  }
  return { ...log, requests: [...done, ...pending] };
}

/** 部署成功率（%）：这一轮里结束的部署，只计 ok / failed（和指标自愈 CI 部署成功率同一口径）。 */
function successRate(whenIdleHome: string, fromMs: number, toMs: number) {
  const entries = cached("entries", join(whenIdleHome, "history.log"), (t) => t.split("\n").flatMap((l, i) => { const e = parseDeployHistoryLine(l, i); return e && (e.state === "ok" || e.state === "failed") ? [e] : []; }), [] as DeployHistoryEntry[]);
  const xs = entries.filter((e) => e.atMs >= fromMs && e.atMs <= toMs);
  return { value: xs.length ? (xs.filter((e) => e.state === "ok").length / xs.length) * 100 : null, samples: xs.length };
}

const fmtLocal = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

export function deployWatchMetrics(whenIdleHome: string, now: () => number = Date.now): SubMetric[] {
  const data = () => readDeployQueue(whenIdleHome, now());
  return [
    { id: "ci-deploy.success-rate", board: "ci-deploy", kind: "metric", parent: "CI 部署", label: "部署成功率", unit: "%",
      compute: (from, to) => successRate(whenIdleHome, from, to) },
    { id: "ci-deploy.queue-to-stage-p90", board: "ci-deploy", kind: "sub-metric", parent: "CI 部署", label: "登记到开始验证，最慢一成", unit: "分钟",
      compute: (from, to) => {
        const r = queueToStageP90(data(), from, to);
        return { value: r.value, samples: r.samples, detail: r.slowest.map((x) => `- 请求 ${x.id} 等了 ${Math.round(x.minutes)} 分钟才开始验证`) };
      } },
    { id: "ci-deploy.stacked-ratio", board: "ci-deploy", kind: "sub-metric", parent: "CI 部署", label: "叠加进同一批的比例", unit: "%",
      compute: (from, to) => stackedRatio(data(), from, to) },
    { id: "ci-deploy.idle-wait-stalls", board: "ci-deploy", kind: "sub-metric", parent: "CI 部署", label: "切换等空闲时队列停住 30 分钟以上", unit: "次", gating: false,
      compute: (from, to) => {
        const r = idleWaitStalls(data(), from, to);
        return { value: r.value, samples: r.samples, detail: r.stalls.slice(0, 5).map((s) => `- ${fmtLocal(s.start)} UTC 起的切换等了 ${Math.round((s.end - s.start) / MIN)} 分钟，期间 ${s.waiting} 个请求没开始验证`) };
      } }
  ];
}

/** 修复会话看的样本明细（只给没达标的指标） */
export function deployWatchDetail(metrics: readonly SubMetric[]) {
  const byId = new Map(metrics.map((m) => [m.id, m]));
  return (t: { metric: string }, w: { rounds: Array<{ startAt: string; endAt?: string }> }): string[] => {
    const m = byId.get(t.metric);
    const r = w.rounds.at(-1);
    if (!m || !r) return [];
    const from = Date.parse(r.startAt), to = r.endAt ? Date.parse(r.endAt) : Date.now();
    const d = m.compute(from, to).detail ?? [];
    return d.length ? [`${m.label}的样本：`, ...d] : [];
  };
}
