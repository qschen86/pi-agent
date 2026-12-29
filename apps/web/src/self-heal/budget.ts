/**
 * 自愈的每日预算（北京时间 0 点重置，用户 2026-12-15 确认默认值）：
 * - 模型调用费：自愈夜检与指标检测（checks.costUsd）+ 错误统计 / 经验升级评估（error-stats runs.costUsd）
 *   + 夜检之外的 AI 评审与日报改写（ledger.extraUsd），再加上自愈会话的模型用量，合计不超过 usdPerDay；
 * - 修复会话：当天自愈开的会话（修复 / 预览 / 验收 / 撤回）+ 记忆对齐的修正 / 核查会话，不超过 sessionsPerDay；
 * - 订阅额度：Claude / Codex 等订阅 runtime 当前额度窗口用到 100 - quotaReservePct 就不再开新会话，给用户自己留着。
 * 花费都从已有记录现算，不另记一套流水（只有夜检之外的零散调用记在 ledger 里）。
 * 超出预算的事排到第二天，不交人；撤回这类安全动作不受会话数限制，但照常计数。
 */
import { beijingDateKey } from "../platform-time.js";

export interface BudgetSettings {
  /** 每天模型调用费上限（美元） */
  usdPerDay: number;
  /** 每天最多开几个自愈会话 */
  sessionsPerDay: number;
  /** 订阅额度给用户留多少（百分比）：窗口用量到 100 - 这个数就不再开新会话 */
  quotaReservePct: number;
}
export const PREVIEW_CALL_LIMIT = 120;
export const DEFAULT_BUDGET: BudgetSettings = { usdPerDay: 1, sessionsPerDay: 6, quotaReservePct: 40 };
export const BUDGET_LIMITS = { usdPerDay: [0.1, 20], sessionsPerDay: [0, 30], quotaReservePct: [0, 90] } as const;

/** 当天夜检之外的零散花费（AI 评审、日报改写）与「预算用完排到明天」的计数。 */
export interface BudgetLedgerDay { date: string; extraUsd: number; deferred?: number; exhaustedNoticeAt?: string }

export interface BudgetStatus {
  date: string;
  settings: BudgetSettings;
  usd: { spent: number; limit: number; left: number };
  sessions: { used: number; limit: number; left: number };
  /** 订阅额度用到多少就不开新会话 */
  quotaCeilingPct: number;
  /** 今天因预算用完排到明天的条数 */
  deferred: number;
  exhausted: boolean;
}

const round = (n: number) => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, n));

/** 设置里存的值可能缺字段或越界：补默认、夹到合法范围。 */
export function normalizeBudget(raw: Partial<BudgetSettings> | undefined): BudgetSettings {
  const pick = (k: keyof BudgetSettings) => {
    const v = Number(raw?.[k]);
    return Number.isFinite(v) ? clamp(v, BUDGET_LIMITS[k]) : DEFAULT_BUDGET[k];
  };
  return { usdPerDay: round(pick("usdPerDay")), sessionsPerDay: Math.round(pick("sessionsPerDay")), quotaReservePct: Math.round(pick("quotaReservePct")) };
}

/** 一次会话算不算「自愈开的会话」：修复会话，或者预览 / 验收 / 撤回这类挂在评估任务上的会话。 */
export const isSessionTask = (t: { type: string; href?: string; ref?: string }): boolean =>
  t.type === "session" || (t.type === "evaluation" && !!t.ref && !!t.href?.startsWith("#/rt/"));

export interface BudgetInput {
  now: Date;
  settings: Partial<BudgetSettings> | undefined;
  sessionUsd?: number;
  checks: ReadonlyArray<{ startedAt: string; costUsd: number }>;
  errorStatsRuns?: ReadonlyArray<{ date?: string; startedAt?: string; costUsd?: number }>;
  findings: ReadonlyArray<{ tasks: ReadonlyArray<{ type: string; at: string; href?: string; ref?: string }> }>;
  ledger?: ReadonlyArray<BudgetLedgerDay>;
  /** 自愈之外、共用这份预算开的会话（记忆对齐的修正 / 核查会话，docs/requirements/memory-alignment） */
  extraSessions?: ReadonlyArray<{ at: string }>;
}

/** 某一天（默认今天，北京时间）的预算用量。 */
export function budgetStatus(input: BudgetInput, date = beijingDateKey(input.now)): BudgetStatus {
  const settings = normalizeBudget(input.settings);
  const sameDay = (iso: string | undefined) => !!iso && beijingDateKey(new Date(iso)) === date;
  const checksUsd = input.checks.filter((c) => sameDay(c.startedAt)).reduce((n, c) => n + (c.costUsd || 0), 0);
  const statsUsd = (input.errorStatsRuns ?? []).filter((r) => (r.date ? r.date === date : sameDay(r.startedAt))).reduce((n, r) => n + (r.costUsd || 0), 0);
  const day = (input.ledger ?? []).find((d) => d.date === date);
  const spent = round(checksUsd + statsUsd + (day?.extraUsd ?? 0) + (input.sessionUsd ?? 0));
  const used = input.findings.reduce((n, f) => n + f.tasks.filter((t) => isSessionTask(t) && sameDay(t.at)).length, 0)
    + (input.extraSessions ?? []).filter((t) => sameDay(t.at)).length;
  const usd = { spent, limit: settings.usdPerDay, left: round(Math.max(0, settings.usdPerDay - spent)) };
  const sessions = { used, limit: settings.sessionsPerDay, left: Math.max(0, settings.sessionsPerDay - used) };
  return { date, settings, usd, sessions, quotaCeilingPct: 100 - settings.quotaReservePct, deferred: day?.deferred ?? 0, exhausted: usd.left <= 0 || sessions.left <= 0 };
}

/** 往当天的零散花费 / 排队计数里记一笔（只留最近 40 天）。 */
export function addToLedger(ledger: BudgetLedgerDay[] | undefined, date: string, patch: { usd?: number; deferred?: number }): BudgetLedgerDay[] {
  const list = [...(ledger ?? [])];
  let day = list.find((d) => d.date === date);
  if (!day) { day = { date, extraUsd: 0 }; list.push(day); }
  if (patch.usd) day.extraUsd = Math.round((day.extraUsd + patch.usd) * 1e8) / 1e8;
  if (patch.deferred) day.deferred = (day.deferred ?? 0) + patch.deferred;
  return list.sort((a, b) => a.date.localeCompare(b.date)).slice(-40);
}

/** 一句话给人看：「今日 $0.12 / $1 · 会话 2 / 6」。 */
export const budgetLine = (b: BudgetStatus): string =>
  `今日 $${b.usd.spent.toFixed(2)} / $${b.usd.limit} · 会话 ${b.sessions.used} / ${b.sessions.limit}`;

/** 订阅额度给用户留出的那部分：执行器据此跳过运行时，自愈据此把事排到明天（而不是记成失败）。 */
export const QUOTA_RESERVE_MARK = "给你留出的订阅额度";
