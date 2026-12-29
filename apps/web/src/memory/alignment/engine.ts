/**
 * 记忆对齐的判定与生命周期（纯函数，不读文件、不调模型）：
 * 1. derive：这一轮快照 + 规则命中 + 缓存的模型判定 → 当前存在的冲突（按稳定编号）；
 * 2. reconcile：和上一轮的状态对账 → 新发现 / 仍在 / 已解决 / 复发 / 修正没改成。
 */
import { sha } from './sources.js';
import { pairKey, missingKey, type AnyPair } from './judge.js';
import type { Candidates } from './match.js';
import type { RuleHit } from './rules.js';
import { MAX_FIX_ATTEMPTS, type AlignFinding, type AlignRuntime, type Basis, type FindingKind, type FindingStatus, type MissingVerdict, type PairVerdict, type PlatformStatement, type RuntimeStatement, type Truth } from './types.js';

export interface Derived {
  id: string; kind: FindingKind; status: FindingStatus; by: 'rule' | 'model'; ruleId?: string;
  items: RuntimeStatement[]; platform?: AlignFinding['platform']; truth?: Truth; basis?: Basis; reason: string; suggest?: AlignFinding['suggest'];
}

export const prId = (topicId: string, item: RuntimeStatement): string => sha(`pr\u0000${topicId}\u0000${item.runtime}\u0000${item.unit}`).slice(0, 16);
export const rrId = (a: RuntimeStatement, b: RuntimeStatement): string => sha(`rr\u0000${[`${a.runtime}:${a.unit}`, `${b.runtime}:${b.unit}`].sort().join('\u0000')}`).slice(0, 16);
export const ppId = (a: PlatformStatement, b: PlatformStatement): string => sha(`pp\u0000${[a.topicId, b.topicId].sort().join('\u0000')}`).slice(0, 16);
export const missingId = (item: RuntimeStatement): string => sha(`missing\u0000${item.hash}`).slice(0, 16);

const ms = (iso: string | null | undefined): number => { const n = Date.parse(iso ?? ''); return Number.isFinite(n) ? n : 0; };
const pRef = (p: PlatformStatement) => ({ topicId: p.topicId, topic: p.topic, statement: p.statement });

export interface DeriveInput {
  hits: readonly RuleHit[];
  cand: Candidates;
  pairs: Readonly<Record<string, PairVerdict>>;
  missing: Readonly<Record<string, MissingVerdict>>;
  /** 这一轮最多新冒出几条「平台漏了」（防一次刷屏） */
  missingCap?: number;
  known?: Readonly<Record<string, AlignFinding>>;
}

export interface DeriveOutput {
  current: Map<string, Derived>;
  /** 还没判过的配对涉及的单元（预算不够排到明天）：这些单元上的旧冲突这一轮不判解决 */
  pendingUnits: Set<string>;
  pendingTopics: Set<string>;
}

const unitKey = (s: RuntimeStatement): string => `${s.runtime}:${s.unit}`;

export function derive(input: DeriveInput): DeriveOutput {
  const current = new Map<string, Derived>();
  const pendingUnits = new Set<string>(), pendingTopics = new Set<string>();
  const add = (d: Derived): void => {
    const prev = current.get(d.id);
    if (!prev) { current.set(d.id, d); return; }
    // 同一单元里多句和同一条平台说法冲突：并成一条，规则命中优先
    for (const it of d.items) if (!prev.items.some(x => x.ref === it.ref)) prev.items.push(it);
    if (d.by === 'rule' && prev.by !== 'rule') Object.assign(prev, { by: 'rule', ruleId: d.ruleId, reason: d.reason, kind: 'conflict', status: 'open' });
  };

  // 规则命中：一定是冲突，以平台为准
  for (const h of input.hits) add({ id: prId(h.platform.topicId, h.item), kind: 'conflict', status: 'open', by: 'rule', ruleId: h.rule.ruleId, items: [h.item], platform: [pRef(h.platform)], truth: { source: 'platform', statement: h.platform.statement, topicId: h.platform.topicId }, basis: 'fact', reason: h.reason });

  for (const x of input.cand.pr) {
    const v = input.pairs[pairKey({ kind: 'pr', p: x })];
    if (!v) { pendingUnits.add(unitKey(x.item)); pendingTopics.add(x.platform.topicId); continue; }
    if (v.relation !== 'conflict') continue;
    const truth: Truth = { source: 'platform', statement: x.platform.statement, topicId: x.platform.topicId };
    // 可能是你改口了：偏好类、能追到出处会话、比平台原话更晚
    const newer = v.basis === 'preference' && !!x.item.sessionId && ms(x.item.at) > ms(x.platform.saidAt);
    add({ id: prId(x.platform.topicId, x.item), kind: newer ? 'user-newer' : 'conflict', status: newer ? 'decide' : 'open', by: 'model', items: [x.item], platform: [pRef(x.platform)], truth, basis: v.basis, reason: v.reason, ...(newer ? { suggest: 'runtime' as const } : {}) });
  }

  for (const x of input.cand.rr) {
    const v = input.pairs[pairKey({ kind: 'rr', p: x })];
    if (!v) { pendingUnits.add(unitKey(x.a)); pendingUnits.add(unitKey(x.b)); continue; }
    if (v.relation !== 'conflict') continue;
    const fact = v.basis === 'fact';
    add({ id: rrId(x.a, x.b), kind: 'runtime-conflict', status: fact ? 'verify' : 'decide', by: 'model', items: [x.a, x.b], basis: v.basis, reason: v.reason, ...(fact ? {} : { suggest: ms(x.b.at) > ms(x.a.at) ? 'b' as const : 'a' as const }) });
  }

  for (const x of input.cand.pp) {
    const v = input.pairs[pairKey({ kind: 'pp', p: x })];
    if (!v) { pendingTopics.add(x.a.topicId); pendingTopics.add(x.b.topicId); continue; }
    if (v.relation !== 'duplicate') continue;
    add({ id: ppId(x.a, x.b), kind: 'platform-duplicate', status: 'decide', by: 'model', items: [], platform: [pRef(x.a), pRef(x.b)], reason: v.reason || '两条平台记忆讲的是同一个要求' });
  }

  let fresh = 0;
  const cap = input.missingCap ?? 10;
  for (const c of input.cand.missing) {
    const v = input.missing[missingKey(c)];
    if (!v || !v.userPreference || v.covered) continue;
    const id = missingId(c.item);
    if (!input.known?.[id]) { if (fresh >= cap) continue; fresh++; }
    add({ id, kind: 'platform-missing', status: 'decide', by: 'model', items: [c.item], reason: v.reason || '这是你的要求，平台里还没有' });
  }
  return { current, pendingUnits, pendingTopics };
}

/** 要判定的配对（已缓存的不再送）。 */
export function unjudged(cand: Candidates, pairs: Readonly<Record<string, PairVerdict>>): AnyPair[] {
  const all: AnyPair[] = [...cand.pr.map(p => ({ kind: 'pr' as const, p })), ...cand.pp.map(p => ({ kind: 'pp' as const, p })), ...cand.rr.map(p => ({ kind: 'rr' as const, p }))];
  const seen = new Set<string>();
  return all.filter(x => { const k = pairKey(x); if (pairs[k] || seen.has(k)) return false; seen.add(k); return true; });
}

export interface ReconcileInput {
  stored: Readonly<Record<string, AlignFinding>>;
  current: Map<string, Derived>;
  /** 这一轮成功读到的 runtime（读不到的 runtime 上的旧冲突不判解决） */
  observed: ReadonlySet<AlignRuntime>;
  pendingUnits: ReadonlySet<string>;
  pendingTopics: ReadonlySet<string>;
  sessionActive: (sessionId: string) => boolean;
  now: Date;
}

export interface ReconcileOutput { findings: Record<string, AlignFinding>; found: number; resolved: number; recurred: number; failed: number }

const ACTIVE: readonly FindingStatus[] = ['open', 'fixing', 'decide', 'verify', 'verifying', 'failed'];

export function reconcile(input: ReconcileInput): ReconcileOutput {
  const at = input.now.toISOString();
  const out: Record<string, AlignFinding> = {};
  let found = 0, resolved = 0, recurred = 0, failed = 0;
  for (const [id, d] of input.current) {
    const prev = input.stored[id];
    if (!prev) {
      out[id] = { ...d, firstSeenAt: at, lastSeenAt: at, attempts: [], recurrences: 0 };
      found++;
      continue;
    }
    const next: AlignFinding = { ...prev, lastSeenAt: at, reason: d.reason, by: d.by, ...(d.ruleId ? { ruleId: d.ruleId } : {}), ...(d.platform ? { platform: d.platform } : {}), ...(d.basis ? { basis: d.basis } : {}) };
    // 定过以哪边为准的（runtime 之间 / 核查过的）：只改输的那边
    next.items = prev.fixUnits?.length ? d.items.filter(i => prev.fixUnits!.includes(`${i.runtime}:${i.unit}`)) : d.items;
    if (!prev.truth || prev.truth.source === 'platform') { if (d.truth) next.truth = d.truth; }
    if (prev.status === 'dismissed') { out[id] = next; continue; }
    if (prev.status === 'resolved') {
      // 修好了又冒出来：复发，重新走修正（人定过的沿用当时的决定）
      next.recurrences = (prev.recurrences ?? 0) + 1;
      next.status = prev.fixUnits?.length || prev.decision === 'platform' ? 'open' : d.status;
      next.kind = prev.decision === 'platform' ? 'conflict' : prev.fixUnits?.length ? prev.kind : d.kind;
      delete next.resolvedAt;
      recurred++;
      out[id] = next;
      continue;
    }
    if (prev.status === 'fixing') {
      const last = [...prev.attempts].reverse().find(a => a.purpose === 'fix');
      if (last && input.sessionActive(last.sessionId)) { out[id] = next; continue; }
      const tries = prev.attempts.filter(a => a.purpose === 'fix').length;
      next.status = tries >= MAX_FIX_ATTEMPTS ? 'failed' : 'open';
      if (next.status === 'failed') failed++;
      out[id] = next;
      continue;
    }
    if (prev.status === 'verifying') { out[id] = next; continue; }
    if (prev.status === 'decide' && !prev.decision && (d.kind !== prev.kind || d.status !== prev.status)) { next.kind = d.kind; next.status = d.status; if (d.suggest) next.suggest = d.suggest; else delete next.suggest; }
    out[id] = next;
  }
  for (const [id, prev] of Object.entries(input.stored)) {
    if (out[id]) continue;
    if (!ACTIVE.includes(prev.status)) { out[id] = prev; continue; }
    // 读不到这个 runtime、或者相关配对还没判（预算排到明天）：不能当成已解决
    const unseen = prev.items.some(i => !input.observed.has(i.runtime) || input.pendingUnits.has(`${i.runtime}:${i.unit}`)) || (prev.platform ?? []).some(p => input.pendingTopics.has(p.topicId) && prev.kind === 'platform-duplicate');
    if (unseen) { out[id] = prev; continue; }
    out[id] = { ...prev, status: 'resolved', resolvedAt: at };
    resolved++;
  }
  return { findings: out, found, resolved, recurred, failed };
}

/** 等着开修正会话的冲突，按 runtime 分组（每组最多 cap 条，先修规则命中的、再按发现早晚）。 */
export function fixQueue(findings: Readonly<Record<string, AlignFinding>>, cap: number): Map<AlignRuntime, AlignFinding[]> {
  const out = new Map<AlignRuntime, AlignFinding[]>();
  const list = Object.values(findings).filter(f => f.status === 'open' && f.truth && f.items.length).sort((a, b) => (a.by === 'rule' ? 0 : 1) - (b.by === 'rule' ? 0 : 1) || a.firstSeenAt.localeCompare(b.firstSeenAt));
  for (const f of list) {
    const rt = f.items[0]!.runtime;
    const arr = out.get(rt) ?? out.set(rt, []).get(rt)!;
    if (arr.length < cap) arr.push(f);
  }
  return out;
}
