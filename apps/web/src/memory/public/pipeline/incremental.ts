import { createHash } from 'node:crypto';
import { DEEPSEEK_PRICES } from '../../../deepseek-usage.js';
import { GROUNDING_VERSION, INPUT_MAX, distillInput, includedMessages, isSubstantive, messageLine } from './distill.js';
import type { CapturedMessage, HeldDistill, PipelineState, RepetitionMessage, RunRecord, SessionDigest, SessionMark } from './types.js';

/**
 * 增量提炼（docs/requirements/v4.33-memory-incremental-cost）：花费只跟「用户新说了多少话」有关。
 *
 * - 处理单位是用户消息：每条消息一个指纹（messageId），送过模型的记进会话进度 done，以后不再送。
 *   采集口径、提示词、落地规则改了都不会让旧消息重跑；要重跑必须人手动发起（planRedistill → 预估 → 确认）。
 * - 每日运行有闸门：待提炼的会话太多 / 预计 token 太多，只处理最近活跃的一部分，其余挂起并通知人确认。
 * - 已有观察只增不改：新消息提炼出的观察追加，旧观察不因重新提炼被替换（删除只来自人工清理、退役、素材层过期）。
 */

const sha = (s: string, n = 16): string => createHash('sha256').update(s).digest('hex').slice(0, n);

/**
 * 消息指纹：优先用事件账本的 key（采集口径变了也不变）；没有 key 的旧数据用时间 + 原文。
 * 用户亲手「加入记忆」是新的明确指令，带上标记——点了之后这条要再提炼一次。
 */
export const messageId = (m: Pick<CapturedMessage, 'at' | 'text' | 'key' | 'manual'>): string =>
  sha(`${m.key ?? `${m.at}\u0000${m.text}`}${m.manual ? '\u0000manual' : ''}`, 10);

/** v4.33 之前的整段指纹（输入文本 + 提示词版本 + 落地规则版本 + 已知项目）。版本字符串冻结在旧值：只用于迁移判断和回滚兼容。 */
export const LEGACY_DISTILL_VERSION = 'memory-distill@7';
export const legacyDigestHash = (d: SessionDigest, projects: readonly string[]): string | null => {
  const input = distillInput(d);
  if (!input) return null;
  const revisions = d.messages.filter(m => m.memoryRevision).map(m => [m.at, m.context?.memory]);
  const revisionBasis = revisions.length ? JSON.stringify(revisions) : '';
  const manual = d.messages.filter(m => m.manual).map(m => m.at);
  return sha(input + LEGACY_DISTILL_VERSION + GROUNDING_VERSION + projects.join(',') + (d.project ?? '') + revisionBasis + (manual.length ? `|manual:${manual.join(',')}` : ''));
};

/**
 * 旧进度（只有整段指纹）迁移成按消息的进度，不调模型。
 * - 指纹还对得上：上次送过的就是现在这些消息 → 都算 done；其中超出 12000 字、从没送过的记进 backlog（不自动补）。
 * - 对不上（上次运行后有了新消息，或采集口径变了）：上次完整运行时间之前的消息算 done，之后的当新消息。
 */
export function adoptLegacyMark(s: SessionDigest, mark: SessionMark, projects: readonly string[], lastFullRunAt: string | null): SessionMark {
  const matches = mark.hash === legacyDigestHash(s, projects);
  const covered = matches ? s.messages : s.messages.filter(m => !!lastFullRunAt && m.at <= lastFullRunAt);
  const sent = new Set(includedMessages({ ...s, messages: covered }));
  const backlog = covered.filter(m => !sent.has(m) && !m.manual).map(messageId);
  return { ...mark, done: covered.map(messageId), ...(backlog.length ? { backlog } : {}) };
}

/** 还没送过模型的消息（按会话原顺序）。没有进度 = 新会话，全部都是新的。 */
export const pendingMessages = (s: SessionDigest, mark: SessionMark | undefined): CapturedMessage[] => {
  const done = new Set(mark?.done ?? []);
  return s.messages.filter(m => !done.has(messageId(m)));
};

/** 按 INPUT_MAX 把新消息切批（每批都能整批送进模型，长会话不再丢尾巴）。 */
export function batchesOf(messages: readonly CapturedMessage[]): CapturedMessage[][] {
  const out: CapturedMessage[][] = []; let cur: CapturedMessage[] = [], size = 0;
  for (const m of messages) {
    const n = messageLine(m).length;
    if (cur.length && size + n > INPUT_MAX) { out.push(cur); cur = []; size = 0; }
    cur.push(m); size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

const EARLIER_MAX = 4_000;
/** 同会话更早的用户原话（在这批之前、不在这批里），从近往远取到 EARLIER_MAX 字：只供理解指代与核对重复。 */
export function earlierOf(s: SessionDigest, batch: readonly CapturedMessage[]): RepetitionMessage[] {
  const inBatch = new Set(batch), first = s.messages.indexOf(batch[0]!);
  const out: RepetitionMessage[] = []; let size = 0;
  for (let i = (first < 0 ? s.messages.length : first) - 1; i >= 0; i--) {
    const m = s.messages[i]!;
    if (inBatch.has(m)) continue;
    const text = m.text.slice(0, 800);
    if (size + text.length > EARLIER_MAX) break;
    out.unshift({ sessionId: s.sessionId, at: m.at, text, project: s.project }); size += text.length;
  }
  return out;
}

/* ------------------------------ 预估与闸门 ------------------------------ */

/** 每次提炼调用的固定开销（系统提示词 + 模块清单 + 上下文 / 重复检索的典型量），按 2026-12 线上账本校准：平均每次约 3.8k 输入 token。 */
const FIXED_TOKENS_PER_CALL = 2_800;
/** 中文为主的文本：每字约 0.7 token（偏保守）。 */
const TOKENS_PER_CHAR = 0.7;
/** 闸门：一次运行最多提炼的会话数、预计输入 token（约 0.45 美元 ≈ 3 元，峰时价）。超出的挂起等人确认。 */
export const FUSE_SESSIONS = 100;
export const FUSE_TOKENS = 1_500_000;

export interface DistillWork { session: SessionDigest; pending: CapturedMessage[]; batches: CapturedMessage[][]; tokens: number; latestAt: string }
export interface DistillEstimate { sessions: number; messages: number; calls: number; tokens: number; usd: number }

export const estimateTokens = (batches: readonly CapturedMessage[][]): number =>
  Math.round(batches.reduce((n, b) => n + FIXED_TOKENS_PER_CALL + b.reduce((x, m) => x + messageLine(m).length + Math.min(500, m.context?.assistant?.length ?? 0) + Math.min(200, m.context?.system?.length ?? 0), 0) * TOKENS_PER_CHAR, 0));
/** 预计费用（美元，按峰时价；谷时减半）：输入按未命中缓存算，输出按输入的 5% 估。 */
export const estimateUsd = (tokens: number): number => {
  const p = DEEPSEEK_PRICES['deepseek-flash']!;
  return Math.round((tokens * p.input + tokens * 0.05 * p.output) / 1e6 * 10_000) / 10_000;
};
export const summarize = (work: readonly DistillWork[]): DistillEstimate => {
  const tokens = work.reduce((n, w) => n + w.tokens, 0);
  return { sessions: work.length, messages: work.reduce((n, w) => n + w.pending.length, 0), calls: work.reduce((n, w) => n + w.batches.length, 0), tokens, usd: estimateUsd(tokens) };
};

/** 一个会话这次要做的事：没有值得送模型的新消息（全是「继续」）时 batches 为空，只推进进度。 */
export function workOf(s: SessionDigest, mark: SessionMark | undefined): DistillWork {
  const pending = pendingMessages(s, mark);
  const batches = isSubstantive(pending) ? batchesOf(pending) : [];
  return { session: s, pending, batches, tokens: estimateTokens(batches), latestAt: pending.reduce((a, m) => (m.at > a ? m.at : a), '') };
}

/**
 * 闸门：会话数或预计 token 超了，按最近活跃排序只留前面的（至少一个），其余挂起。
 * 只拦每日 / 手动的批量运行；即时通道（一个会话一句「记住」）和人确认过的重新提炼不拦。
 */
export function applyFuse(work: readonly DistillWork[], limits = { sessions: FUSE_SESSIONS, tokens: FUSE_TOKENS }): { run: DistillWork[]; held: DistillWork[] } {
  const total = summarize(work);
  if (total.sessions <= limits.sessions && total.tokens <= limits.tokens) return { run: [...work], held: [] };
  const ranked = [...work].sort((a, b) => b.latestAt.localeCompare(a.latestAt) || a.session.sessionId.localeCompare(b.session.sessionId));
  const run: DistillWork[] = [], held: DistillWork[] = []; let tokens = 0;
  for (const w of ranked) {
    if (run.length < limits.sessions && (run.length === 0 || tokens + w.tokens <= limits.tokens)) { run.push(w); tokens += w.tokens; }
    else held.push(w);
  }
  return { run, held };
}
export const heldOf = (held: readonly DistillWork[], now: Date): HeldDistill | undefined => {
  if (!held.length) return undefined;
  const e = summarize(held);
  return { at: now.toISOString(), sessionIds: held.map(w => w.session.sessionId), estimatedTokens: e.tokens, estimatedUsd: e.usd };
};

/* ------------------------------ 手动重新提炼 ------------------------------ */

/**
 * 人手动发起的重新提炼范围：
 * - sessions：这几个会话的全部消息重新送一遍（已有观察保留，只会补出新的）；
 * - since：某个时间之后的消息重新送（例如换了提示词，想让最近一段按新版本再来）；
 * - backlog：v4.33 前长会话从没送过模型的尾巴；
 * - held：每日运行被闸门挂起的会话。
 */
export type RedistillScope = { kind: 'sessions'; sessionIds: string[] } | { kind: 'since'; since: string } | { kind: 'backlog' } | { kind: 'held' };
export const scopeLabel = (s: RedistillScope): string => s.kind === 'sessions' ? `指定会话 ${s.sessionIds.length} 个` : s.kind === 'since' ? `${s.since} 之后的消息` : s.kind === 'backlog' ? '长会话未提炼部分' : '闸门挂起的会话';

export function parseScope(raw: unknown): RedistillScope | null {
  const r = raw as { kind?: unknown; sessionIds?: unknown; since?: unknown } | null;
  if (!r || typeof r !== 'object') return null;
  if (r.kind === 'sessions' && Array.isArray(r.sessionIds) && r.sessionIds.length && r.sessionIds.length <= 2000 && r.sessionIds.every(x => typeof x === 'string' && /^[\w.:-]{1,80}$/.test(x))) return { kind: 'sessions', sessionIds: [...new Set(r.sessionIds as string[])] };
  if (r.kind === 'since' && typeof r.since === 'string' && !Number.isNaN(Date.parse(r.since))) return { kind: 'since', since: new Date(r.since).toISOString() };
  if (r.kind === 'backlog' || r.kind === 'held') return { kind: r.kind };
  return null;
}

/**
 * 把范围落到会话进度上：从 done 里拿掉要重送的消息，返回涉及的会话。改的是传入的 state（调用方传副本做预估，持锁后对真状态再做一次）。
 */
export function applyRedistill(state: PipelineState, sessions: readonly SessionDigest[], scope: RedistillScope): string[] {
  const ids: string[] = [];
  const byId = new Map(sessions.map(s => [s.sessionId, s]));
  const reset = (s: SessionDigest, drop: (m: CapturedMessage) => boolean): void => {
    const mark = state.sessions[s.sessionId];
    if (!mark) { ids.push(s.sessionId); return; }                                   // 没有进度：本来就全是新的
    const remove = new Set(s.messages.filter(drop).map(messageId));
    if (!remove.size) return;
    mark.done = (mark.done ?? []).filter(id => !remove.has(id));
    if (mark.backlog) { mark.backlog = mark.backlog.filter(id => !remove.has(id)); if (!mark.backlog.length) delete mark.backlog; }
    ids.push(s.sessionId);
  };
  if (scope.kind === 'sessions') for (const id of scope.sessionIds) { const s = byId.get(id); if (s) reset(s, () => true); }
  if (scope.kind === 'since') for (const s of sessions) reset(s, m => m.at >= scope.since);
  if (scope.kind === 'backlog') for (const s of sessions) { const b = new Set(state.sessions[s.sessionId]?.backlog ?? []); if (b.size) reset(s, m => b.has(messageId(m))); }
  if (scope.kind === 'held') for (const id of state.held?.sessionIds ?? []) if (byId.has(id)) ids.push(id);
  return [...new Set(ids)];
}

/** 上一次完整（定时 / 手动、没出错）运行的时间：迁移时判断「上次之后的新消息」。 */
export const lastFullRunAt = (runs: readonly RunRecord[]): string | null =>
  [...runs].reverse().find(r => r.trigger !== 'instant' && !r.error)?.at ?? null;
