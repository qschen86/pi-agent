/**
 * 效果观察（docs/requirements/self-heal-effect-watch）：一次迭代上线后，盯它该改善的基础体验指标（自愈已有的指标，或它下面的子指标）。
 *
 * - 迭代的会话上线后登记一条观察：挂在哪些指标上、改前多少、目标多少、至少看几天 / 多少个样本、最多看几天；
 * - 每 5 分钟随指标自愈巡检按轮判定（只统计这一轮开始之后的新样本）：
 *   达到目标 → 关闭（met）；没达到 → 转成一条指标类自愈结论（key = metric:watch:<id>），按现有预算与自治通道自动修；
 *   修复上线后（自愈账里这条结论记成已修复）自动开下一轮观察；自动转了 MAX_AUTO_ESCALATIONS 次还没达到，第三次交人决定（askHuman）；
 *   到期样本还不够：如实关闭（closed），不硬判；
 * - 不单独发通知：进展、达标、没达标都写进每天 9 点的自愈日报（watchReportLines）。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { isBoardId, type BoardId } from "./boards.js";
import type { IntakeItem } from "./intake.js";
import type { Finding } from "./store.js";

/** 同一条观察最多自动转几次自愈任务；再没达到就交人决定（用户 2026-12-17 确认） */
export const MAX_AUTO_ESCALATIONS = 2;
const DAY_MS = 86_400_000;

export type WatchOp = "<=" | ">=";
export interface WatchTarget {
  /** 指标 id（见 SubMetric.id） */
  metric: string;
  op: WatchOp;
  value: number;
  /** 改前的情况（人话，给日报和修复会话看，比如「50～90 分钟」） */
  baseline?: string;
}
export type WatchStatus = "observing" | "met" | "missed" | "needs-human" | "closed";
export type RoundResult = "met" | "missed" | "insufficient";
export interface WatchRound {
  n: number;
  startAt: string;
  endAt?: string;
  result?: RoundResult;
  /** 旧版到期误判，仅保留原结论以便追溯。 */
  correctedFrom?: "met" | "missed";
  /** 判定时的样本数（按 gating 指标取最少的） */
  samples?: number;
  values?: Record<string, number | null>;
}
export interface EffectWatch {
  id: string;
  title: string;
  board: BoardId;
  /** 这次迭代改了什么（人话） */
  summary?: string;
  targets: WatchTarget[];
  minSamples: number;
  minDays: number;
  maxDays: number;
  change?: { sessionId?: string; commits?: string[] };
  createdAt: string;
  status: WatchStatus;
  statusAt: string;
  closedReason?: string;
  rounds: WatchRound[];
}

export interface SubMetricValue {
  value: number | null;
  samples: number;
  /** 给修复会话看的明细（几条最典型的样本） */
  detail?: string[];
}
/**
 * 一个可观察的指标：自愈已有的指标（kind = metric），或它下面的子指标（kind = sub-metric）。
 * gating = false：样本数不参与「够不够判」（比如「卡住了几次」，0 次本身就是结果）。
 */
export interface SubMetric {
  id: string;
  board: BoardId;
  kind: "metric" | "sub-metric";
  /** 挂在哪个自愈指标下（人话） */
  parent: string;
  label: string;
  unit: "分钟" | "%" | "次";
  gating?: boolean;
  compute(fromMs: number, toMs: number): SubMetricValue;
}

export const watchKey = (id: string) => `metric:watch:${id}`;
export const WATCH_KEY_RE = /^metric:watch:([a-z0-9-]{4,40})$/;

export const fmtValue = (v: number | null | undefined, unit: SubMetric["unit"]) =>
  v === null || v === undefined || !Number.isFinite(v) ? "暂无数据" : unit === "%" ? `${Math.round(v)}%` : unit === "分钟" ? `${Math.round(v * 10) / 10} 分钟` : `${Math.round(v)} 次`;
const opText = (op: WatchOp) => (op === "<=" ? "≤" : "≥");
export const meets = (t: WatchTarget, v: number | null) => v !== null && Number.isFinite(v) && (t.op === "<=" ? v <= t.value : v >= t.value);

/* ------------------------------ 登记校验 ------------------------------ */

export interface WatchSpec {
  id?: string;
  title: string;
  board?: string;
  summary?: string;
  targets: Array<{ metric: string; op: string; value: number; baseline?: string }>;
  minSamples?: number;
  minDays?: number;
  maxDays?: number;
  /** 这次迭代上线的时间（ISO）；不给就是登记时刻 */
  since?: string;
  change?: { sessionId?: string; commits?: string[] };
}

export class WatchInputError extends Error {}

export function normalizeSpec(spec: WatchSpec, metrics: ReadonlyMap<string, SubMetric>, now: Date): EffectWatch {
  const fail = (m: string): never => { throw new WatchInputError(m); };
  const title = typeof spec.title === "string" ? spec.title.trim().slice(0, 60) : "";
  if (!title) fail("要写观察的标题");
  const id = spec.id === undefined ? `w-${randomUUID().slice(0, 8)}` : String(spec.id);
  if (!/^[a-z0-9-]{4,40}$/.test(id)) fail("id 只能是 4～40 位小写字母、数字和连字符");
  if (!Array.isArray(spec.targets) || !spec.targets.length || spec.targets.length > 6) fail("要给 1～6 个目标");
  const targets = spec.targets.map((t): WatchTarget => {
    const m = metrics.get(String(t?.metric));
    if (!m) fail(`没有这个指标：${String(t?.metric)}（可选：${[...metrics.keys()].join("、")}）`);
    if (t.op !== "<=" && t.op !== ">=") fail(`${t.metric} 的比较方式只能是 <= 或 >=`);
    if (typeof t.value !== "number" || !Number.isFinite(t.value)) fail(`${t.metric} 的目标值要是数字`);
    return { metric: t.metric, op: t.op as WatchOp, value: t.value, ...(typeof t.baseline === "string" && t.baseline.trim() ? { baseline: t.baseline.trim().slice(0, 60) } : {}) };
  });
  const boards = new Set(targets.map((t) => metrics.get(t.metric)!.board));
  const board = spec.board === undefined ? [...boards][0]! : isBoardId(spec.board) ? spec.board : fail(`没有这个板块：${spec.board}`);
  const int = (v: unknown, def: number, lo: number, hi: number, name: string) => {
    if (v === undefined) return def;
    if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) fail(`${name} 要是 ${lo}～${hi} 的整数`);
    return v as number;
  };
  const minSamples = int(spec.minSamples, 20, 1, 1000, "minSamples");
  const minDays = int(spec.minDays, 3, 0, 30, "minDays");
  const maxDays = int(spec.maxDays, Math.max(7, minDays * 2), Math.max(1, minDays), 60, "maxDays");
  const sinceMs = spec.since === undefined ? now.getTime() : Date.parse(spec.since);
  if (!Number.isFinite(sinceMs) || sinceMs > now.getTime() + 60_000) fail("since 要是不晚于现在的时间");
  const commits = (spec.change?.commits ?? []).filter((c) => typeof c === "string" && /^[0-9a-f]{7,40}$/.test(c)).slice(0, 10);
  const sessionId = typeof spec.change?.sessionId === "string" && /^[\w-]{1,80}$/.test(spec.change.sessionId) ? spec.change.sessionId : undefined;
  const at = now.toISOString();
  return {
    id, title, board, ...(typeof spec.summary === "string" && spec.summary.trim() ? { summary: spec.summary.trim().slice(0, 300) } : {}),
    targets, minSamples, minDays, maxDays,
    ...(commits.length || sessionId ? { change: { ...(sessionId ? { sessionId } : {}), ...(commits.length ? { commits } : {}) } } : {}),
    createdAt: at, status: "observing", statusAt: at,
    rounds: [{ n: 1, startAt: new Date(sinceMs).toISOString() }]
  };
}

/* ------------------------------ 判定 ------------------------------ */

export interface WatchProgress {
  round: number;
  startAt: string;
  days: number;
  samples: number;
  values: Record<string, number | null>;
}
export interface WatchEval { watch: EffectWatch; changed: boolean; progress?: WatchProgress }

/**
 * 判一条观察（纯函数，不落盘）：
 * - 观察中：满 minDays、所有目标可测、参与计数的指标都 ≥ minSamples 才下结论。到期仍不够就关闭；
 * - 没达到 / 交人：自愈账里这条结论在这一轮结束之后又修好上线了（fixedSince），开下一轮；
 * - 已达标 / 已关闭：除能核实的旧版误判外，不再变。
 */
export function evaluateWatch(w: EffectWatch, metrics: ReadonlyMap<string, SubMetric>, now: Date, fixedSince?: number): WatchEval {
  const nowMs = now.getTime();
  const last = w.rounds.at(-1)!;
  // 旧版即使只攒到一个样本也会在到期时下结论。只纠正最后一轮有明确计数的误判，保留原值和处理历史。
  if (w.status !== "closed" && w.status !== "observing" && (last.result === "met" || last.result === "missed")
    && last.samples !== undefined && Number.isSafeInteger(last.samples) && last.samples >= 0 && last.samples < w.minSamples
    && w.targets.some(t => metrics.has(t.metric) && metrics.get(t.metric)?.gating !== false)
    && Date.parse(last.endAt ?? "") >= Date.parse(last.startAt) + w.maxDays * DAY_MS) {
    const round: WatchRound = { ...last, result: "insufficient", correctedFrom: last.result };
    return { watch: { ...w, status: "closed", statusAt: now.toISOString(), rounds: [...w.rounds.slice(0, -1), round],
      closedReason: `已更正旧结论。到期样本只有 ${last.samples} 个，需要 ${w.minSamples} 个，不够判断` }, changed: true };
  }
  if (w.status === "met" || w.status === "closed") return { watch: w, changed: false };
  if (w.status === "missed" || w.status === "needs-human") {
    const ended = Date.parse(last.endAt ?? "");
    if (fixedSince === undefined || !Number.isFinite(fixedSince) || !Number.isFinite(ended) || fixedSince <= ended || fixedSince > nowMs) return { watch: w, changed: false };
    const at = now.toISOString();
    return { watch: { ...w, status: "observing", statusAt: at, rounds: [...w.rounds, { n: last.n + 1, startAt: new Date(fixedSince).toISOString() }] }, changed: true };
  }
  const startMs = Date.parse(last.startAt);
  // 延迟巡检不能借用截止日之后的部署补足这一轮样本。
  const until = Math.min(nowMs, startMs + w.maxDays * DAY_MS);
  const values: Record<string, number | null> = {};
  let samples: number | undefined;
  for (const t of w.targets) {
    const m = metrics.get(t.metric);
    const v = m ? safeCompute(m, startMs, until) : { value: null, samples: 0 };
    values[t.metric] = Number.isFinite(v.value) ? v.value : null;
    if (m?.gating !== false) {
      const n = Number.isSafeInteger(v.samples) && v.samples > 0 ? v.samples : 0;
      samples = Math.min(samples ?? n, n);
    }
  }
  const short = samples !== undefined && samples < w.minSamples;
  samples ??= 0;
  const days = Math.max(0, (until - startMs) / DAY_MS);
  const progress: WatchProgress = { round: last.n, startAt: last.startAt, days, samples, values };
  const enough = until >= startMs && days >= w.minDays && !short && !Object.values(values).includes(null);
  const due = days >= w.maxDays;
  if (!enough && !due) return { watch: w, changed: false, progress };
  const at = now.toISOString();
  const endAt = new Date(until).toISOString();
  if (!enough) {
    const round: WatchRound = { ...last, endAt, result: "insufficient", samples, values };
    const why = short ? `样本只有 ${samples} 个，需要 ${w.minSamples} 个` : "部分指标缺少有效数据";
    return { watch: { ...w, status: "closed", statusAt: at, closedReason: `到期（${w.maxDays} 天）${why}，不够判断`, rounds: [...w.rounds.slice(0, -1), round] }, changed: true, progress };
  }
  const ok = w.targets.every((t) => meets(t, values[t.metric] ?? null));
  const round: WatchRound = { ...last, endAt, result: ok ? "met" : "missed", samples, values };
  const rounds = [...w.rounds.slice(0, -1), round];
  const misses = rounds.filter((r) => r.result === "missed").length;
  const status: WatchStatus = ok ? "met" : misses > MAX_AUTO_ESCALATIONS ? "needs-human" : "missed";
  return { watch: { ...w, status, statusAt: at, rounds }, changed: true, progress };
}

function safeCompute(m: SubMetric, fromMs: number, toMs: number): SubMetricValue {
  try { return m.compute(fromMs, toMs); } catch { return { value: null, samples: 0 }; }
}

/** 每个目标一行：「指标：改前 X，目标 ≤ Y，实际 Z（达到 / 没达到）」 */
export function targetLines(w: EffectWatch, metrics: ReadonlyMap<string, SubMetric>, values: Record<string, number | null> | undefined): string[] {
  return w.targets.map((t) => {
    const m = metrics.get(t.metric);
    const unit = m?.unit ?? "次";
    const v = values?.[t.metric] ?? null;
    const judged = w.status === "met" || w.status === "missed" || w.status === "needs-human";
    return `${m?.label ?? t.metric}：${t.baseline ? `改前 ${t.baseline}，` : ""}目标 ${opText(t.op)} ${fmtValue(t.value, unit)}，实际 ${fmtValue(v, unit)}${judged && values ? (meets(t, v) ? "（达到）" : "（没达到）") : ""}`;
  });
}

/** 没达到预期的观察 → 指标类自愈候选。第三次没达到（自动修过 2 次）带 askHuman，交人决定。 */
export function watchItem(w: EffectWatch, metrics: ReadonlyMap<string, SubMetric>, detail: (t: WatchTarget) => string[] = () => []): IntakeItem | undefined {
  if (w.status !== "missed" && w.status !== "needs-human") return undefined;
  const round = [...w.rounds].reverse().find((r) => r.result === "missed");
  if (!round) return undefined;
  const misses = w.rounds.filter((r) => r.result === "missed").length;
  const lines = targetLines(w, metrics, round.values);
  const failed = w.targets.filter((t) => !meets(t, round.values?.[t.metric] ?? null)).map((t) => metrics.get(t.metric)?.label ?? t.metric);
  const human = w.status === "needs-human";
  const reason = `「${w.title}」上线后第 ${round.n} 轮观察没达到预期：${failed.join("、")}没达标。`;
  return {
    board: w.board, source: "metric", key: watchKey(w.id),
    title: `效果没达到预期：${w.title}`.slice(0, 60),
    impact: { occurrences: Math.max(3, round.samples ?? 0), firstSeen: round.startAt, ...(round.endAt ? { lastSeen: round.endAt } : {}) },
    verdict: "do", confidence: "high", reason,
    presetLoss: { lossTier: 2, reason: "迭代上线后基础体验指标没改善，原来的问题还在反复耽误人" },
    plan: {
      title: `让「${w.title}」达到预期`,
      rootCause: `这次迭代${w.summary ? `（${w.summary}）` : ""}上线后，${failed.join("、")}没有达到目标，原来的改法没解决根因或有遗漏`,
      impact: lines.join("；"),
      proposal: [
        "按下面每个指标的实际值和样本明细，找出没达标的原因（先核对口径，再看是不是改法本身的问题）",
        "针对根因修改并补回归测试；改完上线后平台会自动再观察一轮",
      ],
      benefit: `让 ${failed.join("、")} 达到目标`, cost: "中",
      risk: "不能靠放宽目标、改指标口径或跳过门禁来「达标」",
      acceptance: w.targets.map((t) => `${metrics.get(t.metric)?.label ?? t.metric} ${opText(t.op)} ${fmtValue(t.value, metrics.get(t.metric)?.unit ?? "次")}`)
    },
    analysis: [
      `效果观察 ${w.id}：第 ${round.n} 轮（${round.startAt.slice(0, 16).replace("T", " ")} UTC 起，${round.samples ?? 0} 个样本），这是第 ${misses} 次没达到`,
      ...(w.summary ? [`这次迭代：${w.summary}`] : []),
      ...(w.change?.commits?.length ? [`相关提交：${w.change.commits.join("、")}`] : []),
      ...lines,
      ...w.targets.flatMap((t) => detail(t)),
      human ? `已经自动修了 ${MAX_AUTO_ESCALATIONS} 次仍没达到，按约定交你决定` : `平台会在修复上线后自动开第 ${round.n + 1} 轮观察`
    ],
    ...(human ? { askHuman: `效果观察自动修了 ${MAX_AUTO_ESCALATIONS} 次仍没达到预期，按约定交你决定：可以换个思路再修、调整目标，或者不修了` } : {})
  };
}

/* ------------------------------ 日报 ------------------------------ */

/** 复用自愈服务的排队和部署判断，观察本身只保存指标结果。 */
interface WatchTaskSource {
  findings: readonly Finding[];
  isQueued(f: Finding): boolean;
  awaitingDeploy(f: Finding): boolean;
  deployingOf(f: Finding): boolean;
}

const TASK_LABEL = {
  pending: "尚未立项", evaluating: "评估中", queued: "排队中", fixing: "自动修复中", deploying: "部署中",
  "awaiting-deploy": "待确认部署", "awaiting-human": "等你决定", "review-rejected": "评审未通过",
  "waiting-evidence": "等待更多证据", abandoned: "已放弃", failed: "修复失败", "no-fix": "不修复"
};

export interface WatchFollowUp {
  status: keyof typeof TASK_LABEL;
  label: string;
  findingId?: string;
  at: string;
}

function followUpStatus(f: Finding, source: WatchTaskSource): WatchFollowUp["status"] | undefined {
  if (f.result === "fixed") return; // 对应上线时间由 evaluateWatch 处理
  if (source.isQueued(f) || (f.result === "fixing" && f.budgetPause)) return "queued";
  if (source.awaitingDeploy(f)) return "awaiting-deploy";
  if (source.deployingOf(f)) return "deploying";
  if (f.result !== "no-fix") return f.result;
  // 老记录把多种处理结果都放在 no-fix 下，按平台记录的原因区分，原文不进日报。
  const reason = f.resultReason;
  if (reason.startsWith("你决定不修复")) return "no-fix";
  if (/评审.*(?:没认可|没有都认可|没通过|未通过|不认可|否决)|看过实际改动后没有都认可/.test(reason)) return "review-rejected";
  if (/^收益太小|证据不足|等待更多证据/.test(reason)) return "waiting-evidence";
  if (reason.startsWith("放下这次自动修复")) return "abandoned";
  return "no-fix";
}

/** 只认这一轮判定后的真实进度。关联到主结论，不能用上一轮的「已修复」把本轮说成正在修。 */
function watchFollowUp(w: EffectWatch, source?: WatchTaskSource): WatchFollowUp | undefined {
  if (w.status !== "missed" && w.status !== "needs-human") return;
  const key = watchKey(w.id);
  const endAt = Date.parse(w.rounds.at(-1)?.endAt ?? w.statusAt);
  let result: WatchFollowUp = { status: "pending", label: TASK_LABEL.pending, at: w.statusAt };
  if (!source) return result;
  for (const f of source.findings) {
    if (f.parentId || !((f.source === "metric" && f.key === key) || f.members?.includes(key))) continue;
    const at = f.history.at(-1)?.at ?? f.updatedAt;
    if (!(Date.parse(at) >= Math.max(endAt, Date.parse(result.at)))) continue;
    const status = followUpStatus(f, source);
    if (!status) continue;
    const manual = f.notifyOrigin === "human" || f.autonomy?.approvedBy === "human";
    result = { status, label: status === "fixing" && manual ? "修复中" : TASK_LABEL[status], findingId: f.id, at };
  }
  return result;
}

export interface WatchReportLine {
  id: string;
  title: string;
  status: WatchStatus;
  text: string;
  /** 这一份日报窗口里刚有结论 */
  fresh?: boolean;
  followUp?: WatchFollowUp;
  insufficient?: boolean;
}

/** 日报里的指标结论与后续处理分开表达。任务跨天有新进展，按状态历史时间标「新」。 */
export function watchReportLines(evals: readonly WatchEval[], metrics: ReadonlyMap<string, SubMetric>, fromMs: number, toMs: number, source?: WatchTaskSource): WatchReportLine[] {
  const out: WatchReportLine[] = [];
  for (const { watch: w, progress } of evals) {
    const followUp = watchFollowUp(w, source);
    const at = Date.parse(followUp?.at ?? w.statusAt);
    const fresh = at >= fromMs && at < toMs;
    const last = w.rounds.at(-1)!;
    const done = [...w.rounds].reverse().find((r) => r.result);
    const vals = (r?: WatchRound) => targetLines(w, metrics, r?.values).join("；");
    if (w.status === "observing") {
      const p = progress;
      const gated = w.targets.some(t => metrics.get(t.metric)?.gating !== false);
      const samples = p && gated ? `，样本 ${p.samples} / ${w.minSamples}` : "";
      const head = `${last.n > 1 ? "修复已上线，" : ""}第 ${last.n} 轮观察中${p ? `，已看 ${Math.floor(p.days * 10) / 10} 天 / 至少 ${w.minDays} 天${samples}` : ""}`;
      out.push({ id: w.id, title: w.title, status: w.status, text: `${head}，等待更多证据。${p ? `目前：${targetLines(w, metrics, p.values).join("；")}` : ""}` });
      continue;
    }
    if (followUp) {
      const prefix = w.status === "needs-human" ? `自动修了 ${MAX_AUTO_ESCALATIONS} 次仍没达到预期` : "没达到预期";
      out.push({ id: w.id, title: w.title, status: w.status, fresh, followUp, text: `${prefix}，${followUp.label}。${vals(done)}` });
      continue;
    }
    if (!fresh) continue;
    if (w.status === "met") out.push({ id: w.id, title: w.title, status: w.status, fresh, text: `已验证达标，观察已关闭。${vals(done)}` });
    else out.push({ id: w.id, title: w.title, status: w.status, fresh, ...(done?.result === "insufficient" ? { insufficient: true } : {}), text: `${w.closedReason ?? "观察已关闭"}。` });
  }
  const order: Record<WatchStatus, number> = { "needs-human": 0, missed: 1, met: 2, closed: 3, observing: 4 };
  return out.sort((a, b) => order[a.status] - order[b.status]);
}

/* ------------------------------ 存储与服务 ------------------------------ */

interface WatchFile { version: 1; watches: EffectWatch[] }

export class EffectWatchStore {
  private readonly file: string;
  private cache: { mtimeMs: number; size: number; data: WatchFile } | null = null;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, "effect-watches.json");
  }
  read(): EffectWatch[] {
    if (!existsSync(this.file)) return [];
    try {
      const st = statSync(this.file);
      if (this.cache && this.cache.mtimeMs === st.mtimeMs && this.cache.size === st.size) return this.cache.data.watches;
      const data = JSON.parse(readFileSync(this.file, "utf8")) as WatchFile;
      const watches = Array.isArray(data?.watches) ? data.watches : [];
      this.cache = { mtimeMs: st.mtimeMs, size: st.size, data: { version: 1, watches } };
      return watches;
    } catch { return []; }
  }
  write(watches: EffectWatch[]): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, watches }, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
    this.cache = null;
  }
}

export interface EffectWatchView extends EffectWatch {
  progress?: WatchProgress;
  key: string;
  followUp?: WatchFollowUp;
}

export class EffectWatchService {
  private readonly metricMap: Map<string, SubMetric>;
  constructor(private readonly store: EffectWatchStore, metrics: readonly SubMetric[], private readonly detail?: (t: WatchTarget, w: EffectWatch) => string[]) {
    this.metricMap = new Map(metrics.map((m) => [m.id, m]));
  }
  get metrics(): ReadonlyMap<string, SubMetric> { return this.metricMap; }
  metricList() {
    return [...this.metricMap.values()].map((m) => ({ id: m.id, board: m.board, kind: m.kind, parent: m.parent, label: m.label, unit: m.unit, gating: m.gating !== false }));
  }
  add(spec: WatchSpec, now: Date): EffectWatch {
    const w = normalizeSpec(spec, this.metricMap, now);
    const all = this.store.read();
    if (all.some((x) => x.id === w.id)) throw new WatchInputError(`已经有 id 为 ${w.id} 的观察`);
    this.store.write([...all, w]);
    return w;
  }
  close(id: string, reason: string, now: Date): EffectWatch | undefined {
    const all = this.store.read();
    const w = all.find((x) => x.id === id);
    if (!w) return undefined;
    if (w.status === "met" || w.status === "closed") return w;
    const at = now.toISOString();
    const next: EffectWatch = { ...w, status: "closed", statusAt: at, closedReason: reason.trim().slice(0, 120) || "你手动关闭了这条观察" };
    this.store.write(all.map((x) => (x.id === id ? next : x)));
    return next;
  }
  /**
   * 判全部观察；persist 时把结论落盘（指标巡检每 5 分钟一次），页面 / 日报只读。
   * fixedSince(key)：自愈账里这条观察转出的结论最近一次修好上线的时间。返回各观察的当前视图和要投给自愈的候选。
   */
  evaluate(now: Date, fixedSince: (key: string) => number | undefined, persist: boolean): { evals: WatchEval[]; items: IntakeItem[] } {
    const all = this.store.read();
    const evals = all.map((w) => evaluateWatch(w, this.metricMap, now, fixedSince(watchKey(w.id))));
    if (persist && evals.some((e) => e.changed)) this.store.write(evals.map((e) => e.watch));
    const items = evals.flatMap((e) => {
      const it = watchItem(e.watch, this.metricMap, this.detail ? (t) => this.detail!(t, e.watch) : undefined);
      return it ? [it] : [];
    });
    return { evals, items };
  }
  views(now: Date, fixedSince: (key: string) => number | undefined, source?: WatchTaskSource): EffectWatchView[] {
    return this.evaluate(now, fixedSince, false).evals.map((e) => {
      const followUp = watchFollowUp(e.watch, source);
      return { ...e.watch, key: watchKey(e.watch.id), ...(e.progress ? { progress: e.progress } : {}), ...(followUp ? { followUp } : {}) };
    });
  }
  /** 日报用：顺手把刚下的结论落盘（否则下一次巡检落盘的时间会晚于这份日报，下一份日报又算一遍「刚有结论」）。 */
  reportLines(now: Date, fromMs: number, fixedSince: (key: string) => number | undefined, source?: WatchTaskSource): WatchReportLine[] {
    // 当前判定恰好落在 now，下一份从这份的 to 之后开始算新进展。
    return watchReportLines(this.evaluate(now, fixedSince, true).evals, this.metricMap, fromMs + 1, now.getTime() + 1, source);
  }
}
