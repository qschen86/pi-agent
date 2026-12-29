import type { ChangeEntry, HandoffStatus, OwnershipArea, ProfessionalHarness, Topic } from '../public/pipeline/types.js';
import type { CheckLine, CheckResult, InjectLine, LedgerInput, LedgerLine, LookupLine, MarkLine, RepeatLine } from './ledger.js';

/**
 * 记忆 harness 的指标：全部由台账（ledger.ts）和现有的记忆条目算出来，纯函数、不写任何东西。
 * 口径写在各字段的注释里；比例的分母为 0 时给 null（页面显示「—」），不显示成 0% 或 100%。
 */

const DAY_MS = 86_400_000;
const ms = (iso: string): number => Date.parse(iso);
const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);

/* ------------------------------ 补救链 ------------------------------ */

/** 一条强约束在一次补救链里的经过：第一次检查 → 打回 → 再检查…… */
export interface Chain {
  key: string; sessionId: string; topicId: string; ruleId: string; by: 'code' | 'model';
  /** 链起点的轮次 */ since: number;
  steps: Array<{ at: string; turn: number; attempt: number; o: CheckResult['o']; action: CheckLine['action']; mode?: 'observe' | 'enforce'; note?: string; /** 历史回填的行 */ bf?: true }>;
  /** 第一次检查的结果（只看通过 / 不通过；不适用和未检查不算检查过） */
  first: 'pass' | 'fail' | null;
  /**
   * 链的结局（只有出现过不通过的链才有）：
   * corrected = 打回后通过；exhausted = 提醒次数用完仍不通过；
   * interrupted = 打回后没有再检查到（会话被人打断 / 归档 / 后续回合不再适用）；open = 刚打回，还在等下一轮；
   * observed = 观察期只记不拦，不计入改正率分母。
   * 只报问题的规则（FAIL_ONLY_RULES）另有两条：打回后再查没发现问题（记成不适用）算 corrected；
   * unrecorded = 回填出来的打回，之后有没有改正没有留痕，查不到，不计入改正率。
   */
  end?: 'corrected' | 'exhausted' | 'interrupted' | 'open' | 'unrecorded' | 'observed' | 'blocked';
  /** 人标过「判错了」的不通过次数 */
  falsePositives: number;
  lastAt: string;
}
/**
 * 只报问题的规则：发现问题才适用，所以永远记不出「通过」，没发现问题时记的是「不适用」。
 * 这类规则打回后的「不适用」就是改正了；回填只能从会话里的打回通知还原，还原不出这一笔。
 */
export const FAIL_ONLY_RULES: ReadonlySet<string> = new Set(['platform-screenshot-provenance']);
/** 打回后多久没有下文就算「被打断」 */
export const CHAIN_OPEN_MS = 6 * 3600_000;

const markKey = (s: string, turn: number, topicId: string): string => `${s}|${turn}|${topicId}`;
/** 误报标记：同一（会话, 轮次, 记忆）以最后一行为准。 */
export function falsePositiveSet(lines: readonly LedgerLine[]): Set<string> {
  const last = new Map<string, boolean>();
  for (const l of lines) if (l.t === 'mark') last.set(markKey(l.s, l.turn, l.topicId), (l as MarkLine).fp);
  return new Set([...last].filter(([, fp]) => fp).map(([k]) => k));
}

export function buildChains(lines: readonly LedgerLine[], nowMs: number): Chain[] {
  const fps = falsePositiveSet(lines);
  const chains = new Map<string, Chain>();
  for (const l of lines) {
    if (l.t !== 'check') continue;
    for (const r of l.results) {
      const key = `${l.s}|${r.topicId}|${l.since}`;
      const c = chains.get(key) ?? chains.set(key, { key, sessionId: l.s, topicId: r.topicId, ruleId: r.ruleId, by: r.by, since: l.since, steps: [], first: null, falsePositives: 0, lastAt: l.at }).get(key)!;
      c.steps.push({ at: l.at, turn: l.turn, attempt: l.attempt, o: r.o, action: l.action, ...(r.mode ? { mode: r.mode } : {}), ...(r.note ? { note: r.note } : {}), ...(l.bf ? { bf: true as const } : {}) });
      if (r.o === 'fail' && fps.has(markKey(l.s, l.turn, r.topicId))) c.falsePositives++;
      if (l.at > c.lastAt) c.lastAt = l.at;
    }
  }
  for (const c of chains.values()) {
    c.steps.sort((a, b) => a.at.localeCompare(b.at) || a.attempt - b.attempt);
    const judged = c.steps.filter(s => s.o === 'pass' || s.o === 'fail');
    c.first = judged[0] ? (judged[0].o as 'pass' | 'fail') : null;
    if (!judged.some(s => s.o === 'fail')) continue;
    const last = c.steps.at(-1)!, failOnly = FAIL_ONLY_RULES.has(c.ruleId);
    const observeOnly = judged.every(s => s.mode === 'observe' || s.action === 'observe');
    if (observeOnly) c.end = 'observed';
    else if (last.o === 'pass' || (failOnly && last.o === 'na')) c.end = 'corrected';
    else if (last.o === 'fail' && last.action === 'exhausted') c.end = 'exhausted';
    else if (last.o === 'fail' && last.action === 'block') c.end = 'blocked';
    else if (last.o === 'fail' && failOnly && last.bf) c.end = 'unrecorded';
    else if (last.o === 'fail') c.end = nowMs - ms(last.at) > CHAIN_OPEN_MS ? 'interrupted' : 'open';
    else c.end = 'interrupted';
  }
  return [...chains.values()];
}

/* ------------------------------ 重提 ------------------------------ */

/** 用户那句话比会话拿到记忆晚这么久以上，才算「会话中途又说了一遍」（首条消息里顺带重申不算） */
export const REPEAT_MIN_GAP_MS = 5_000;

/**
 * 从记忆变更日志里找「有记忆仍被重提」：一条已有的公共记忆，在一个已经拿到公共记忆的会话中途又被用户说了一遍（证据 +1）。
 * 只认「又被提到一次」的并入；改说法（更新 / 取代）是用户换了要求，不算记忆没起作用。
 * known 里已有的变更不重复产出。
 */
export function detectRepeats(input: { changes: readonly ChangeEntry[]; topics: Readonly<Record<string, Topic>> | readonly Topic[]; lines: readonly LedgerLine[] }): Array<Extract<LedgerInput, { t: 'repeat' }>> {
  const topics = Array.isArray(input.topics) ? Object.fromEntries((input.topics as readonly Topic[]).map(t => [t.id, t])) : (input.topics as Readonly<Record<string, Topic>>);
  const known = new Set(input.lines.filter((l): l is RepeatLine => l.t === 'repeat').map(l => l.changeId));
  const firstInject = new Map<string, InjectLine>();
  for (const l of input.lines) if (l.t === 'inject' && l.kind === 'first' && !firstInject.has(l.s)) firstInject.set(l.s, l);
  const out: Array<Extract<LedgerInput, { t: 'repeat' }>> = [];
  for (const c of input.changes) {
    if (c.kind !== 'merged' || c.trigger === 'human' || !c.sessionId || known.has(c.id)) continue;
    if (c.note && !c.note.includes('证据 +1')) continue;            // 存量主题合并不是重提
    const inject = firstInject.get(c.sessionId), topic = topics[c.topicId];
    if (!inject || !topic) continue;
    if (!(ms(topic.signals.firstAt) < ms(inject.at))) continue;     // 会话开始时这条记忆还不存在
    const head = (c.quote ?? '').replace(/…$/, '');
    const said = topic.evidence.filter(e => e.sessionId === c.sessionId && (!head || e.quote.startsWith(head))).sort((a, b) => b.at.localeCompare(a.at))[0];
    const saidAt = said?.at ?? c.at;
    if (ms(saidAt) - ms(inject.at) < REPEAT_MIN_GAP_MS) continue;
    known.add(c.id);
    out.push({ t: 'repeat', at: c.at, s: c.sessionId, topicId: c.topicId, changeId: c.id, quote: c.quote ?? '', delivered: inject.ids.includes(c.topicId) ? 'resident' : 'on-demand', saidAt });
  }
  return out;
}

/* ------------------------------ 汇总 ------------------------------ */

export interface WindowMetrics {
  /** 这段时间里拿到公共记忆首轮注入的会话数 */
  injectedSessions: number;
  /** 其中，按需层的条目到过模型面前的会话数：模型自己查过索引，或平台做过场景补载 */
  deliveredSessions: number;
  deliveryRate: number | null;
  /** 强约束第一次检查：适用（通过 + 不通过）的次数 / 不通过的次数 */
  firstChecks: number; firstFails: number; failRate: number | null;
  /** 打回过并且已有结局的链 / 其中改正的（结局查不到的回填链不算） */
  closedChains: number; correctedChains: number; correctionRate: number | null;
  falsePositives: number; repeats: number; turns: number;
}

export function windowMetrics(lines: readonly LedgerLine[], chains: readonly Chain[], fromMs: number, toMs: number): WindowMetrics {
  const inWin = (iso: string): boolean => { const t = ms(iso); return t >= fromMs && t < toMs; };
  const injected = new Set<string>(), delivered = new Set<string>();
  let turns = 0, repeats = 0, falsePositives = 0;
  for (const l of lines) if (l.t === 'inject' && l.kind === 'first' && inWin(l.at)) injected.add(l.s);
  for (const l of lines) {
    if ((l.t === 'lookup' || (l.t === 'inject' && (l.kind === 'scene' || l.kind === 'supplement'))) && injected.has(l.s)) delivered.add(l.s);
    if (l.t === 'turn' && inWin(l.at)) turns++;
    if (l.t === 'repeat' && inWin(l.at)) repeats++;
  }
  let firstChecks = 0, firstFails = 0, closed = 0, corrected = 0;
  for (const c of chains) {
    const firstStep = c.steps.find(s => s.o === 'pass' || s.o === 'fail');
    if (firstStep && inWin(firstStep.at)) { firstChecks++; if (c.first === 'fail') firstFails++; }
    if (c.end && c.end !== 'open' && c.end !== 'unrecorded' && c.end !== 'observed' && c.end !== 'blocked' && inWin(c.lastAt)) { closed++; if (c.end === 'corrected') corrected++; }
    if (inWin(c.lastAt)) falsePositives += c.falsePositives;
  }
  return {
    injectedSessions: injected.size, deliveredSessions: delivered.size, deliveryRate: ratio(delivered.size, injected.size),
    firstChecks, firstFails, failRate: ratio(firstFails, firstChecks),
    closedChains: closed, correctedChains: corrected, correctionRate: ratio(corrected, closed),
    falsePositives, repeats, turns
  };
}

export interface RuleRow {
  topicId: string; ruleId: string; topic: string; title: string; by: 'code' | 'model';
  /** 检测节点：缺省或 turn-end = 回合结束；deploy-request = 部署登记 */
  node?: 'turn-end' | 'deploy-request';
  /** 这条规则现在还登记着（对应的记忆仍是强约束）；false = 历史上检查过，现在已不再检查 */
  active: boolean;
  /** observe = 观察期（只判定、只记账、不打回）；enforce = 正式打回 */
  mode: 'observe' | 'enforce';
  /** 当前 mode 开始的时间（ISO）；null = 旧数据未记录 */
  modeSince: string | null;
  /** 观察期内累计适用次数（从 modeSince 起算）；非观察期为 0 */
  observeChecks: number;
  /** 观察期已持续天数；非观察期为 0 */
  observeDays: number;
  /** 观察期已满（≥ 20 次适用或 ≥ 7 天），可提议转正 */
  observeReady: boolean;
  /** 所有检查（含补救轮）的通过 / 不通过次数，与旧的累计计数同口径 */
  pass: number; fail: number;
  firstChecks: number; firstFails: number; failRate: number | null;
  falsePositives: number;
  /** 最近 20 次不通过里被标「判错了」的次数（「误报偏高」与自动退回观察期按它判） */
  recentFalsePositives: number;
  corrected: number; exhausted: number; interrupted: number; correctionRate: number | null;
  /** 回填出来的打回里，后续没有留痕的次数（只报问题的规则才有；不计入改正率） */
  unrecorded: number;
  skipped: number; notApplicable: number; lastAt: string | null;
}
/** 最近 20 次不通过里有 3 次被标误报，就提示「误报偏高」并自动退回观察期 */
export const FP_RECENT = 20;
export const FP_THRESHOLD = 3;
/** 观察期转正门槛：满 20 次适用或满 7 天（先到为准） */
export const OBSERVE_MIN_CHECKS = 20;
export const OBSERVE_MIN_DAYS = 7;

export type RuleMeta = { topic: string; title: string; active: boolean; mode?: 'observe' | 'enforce'; modeSince?: string | null; node?: 'turn-end' | 'deploy-request' };

export function ruleRows(chains: readonly Chain[], info: (topicId: string, ruleId: string) => RuleMeta, nowMs = Date.now(), extraActive: ReadonlyArray<{ topicId: string; ruleId: string; by: 'code' | 'model' }> = []): RuleRow[] {
  const rows = new Map<string, RuleRow & { fails: Array<{ at: string; fp: boolean }> }>();
  const ensure = (topicId: string, ruleId: string, by: 'code' | 'model') => {
    const key = `${topicId}|${ruleId}`;
    const hit = rows.get(key);
    if (hit) return hit;
    const meta = info(topicId, ruleId);
    const mode = meta.mode ?? 'enforce';
    const modeSince = meta.modeSince ?? null;
    const row = { topicId, ruleId, topic: meta.topic, title: meta.title, by, ...(meta.node ? { node: meta.node } : {}), active: meta.active, mode, modeSince, observeChecks: 0, observeDays: 0, observeReady: false, pass: 0, fail: 0, firstChecks: 0, firstFails: 0, failRate: null, falsePositives: 0, recentFalsePositives: 0, corrected: 0, exhausted: 0, interrupted: 0, correctionRate: null, unrecorded: 0, skipped: 0, notApplicable: 0, lastAt: null, fails: [] };
    rows.set(key, row);
    return row;
  };
  for (const a of extraActive) ensure(a.topicId, a.ruleId, a.by);
  for (const c of chains) {
    const r = ensure(c.topicId, c.ruleId, c.by);
    for (const s of c.steps) {
      if (s.o === 'pass') r.pass++; else if (s.o === 'fail') r.fail++; else if (s.o === 'skip') r.skipped++; else r.notApplicable++;
    }
    if (c.first) {
      r.firstChecks++;
      if (c.first === 'fail') r.firstFails++;
      const firstAt = c.steps.find(s => s.o === 'pass' || s.o === 'fail')?.at;
      if (r.mode === 'observe' && firstAt && (!r.modeSince || firstAt >= r.modeSince)) r.observeChecks++;
    }
    r.falsePositives += c.falsePositives;
    if (c.end === 'corrected') r.corrected++; else if (c.end === 'exhausted') r.exhausted++; else if (c.end === 'interrupted') r.interrupted++; else if (c.end === 'unrecorded') r.unrecorded++;
    if (c.steps.some(s => s.o === 'fail')) r.fails.push({ at: c.lastAt, fp: c.falsePositives > 0 });
    if (!r.lastAt || c.lastAt > r.lastAt) r.lastAt = c.lastAt;
  }
  return [...rows.values()].map(({ fails, ...r }) => {
    const observeDays = r.active && r.mode === 'observe' && r.modeSince ? Math.max(0, (nowMs - ms(r.modeSince)) / DAY_MS) : 0;
    const observeReady = r.active && r.mode === 'observe' && (r.observeChecks >= OBSERVE_MIN_CHECKS || observeDays >= OBSERVE_MIN_DAYS);
    const relevantFails = r.mode === 'enforce' && r.modeSince ? fails.filter(f => f.at >= r.modeSince!) : fails;
    return {
      ...r,
      observeDays: Math.floor(observeDays),
      observeReady,
      failRate: ratio(r.firstFails, r.firstChecks),
      correctionRate: ratio(r.corrected, r.corrected + r.exhausted + r.interrupted),
      recentFalsePositives: relevantFails.sort((a, b) => b.at.localeCompare(a.at)).slice(0, FP_RECENT).filter(f => f.fp).length
    };
  }).sort((a, b) => Number(b.active) - Number(a.active) || (b.firstChecks - a.firstChecks) || a.topic.localeCompare(b.topic));
}

export type TopicFlag = 'never-consumed' | 'repeated' | 'stale';
export interface TopicRow {
  id: string; topic: string; statement: string; tier: 'A' | 'B'; level: string;
  /** 被常驻注入 / 场景补载送到过多少个会话 */ injectedSessions: number;
  /** 被模型按编号查到过多少次 */ lookups: number;
  repeats: number;
  /** 近 28 天且晚于 repeatReviewedAt 的未核查重提数（首页「等你拍板」同口径） */
  recentRepeats: number;
  lastRepeatAt: string | null;
  /** 用户最后一次提到它的时间 */ lastSaidAt: string;
  /** 最近一次触碰时间（最后提到 / 重提 / 规则检查 / 人工复核保留取最大），用来算 90 天久未复核 */ lastTouchAt: string;
  /** 是否因按需期重提被自动升为常驻（可在记忆详情一键退回按需） */ autoPromoted: boolean;
  /** 最近一次人工复核保留的时间（ISO） */ reviewedAt: string | null;
  /** 最近一次人工核查重提告警的时间（ISO） */ repeatReviewedAt: string | null;
  /** 领域归属（第三步 3C）；还没判过为 null */ ownership: OwnershipArea | null;
  /** 移交状态（第三步 3C）；没有移交记录为 null */ handoff: HandoffStatus | null;
  /** 正文注入方式（第三步 3C） */ injectMode: 'full' | 'rule-only';
  flags: TopicFlag[];
}
/** 多久没被提到、没被消费、规则也没触发，就进「久未复核」 */
export const STALE_DAYS = 90;
/** 重提告警进入首页「等你拍板」的滚动窗口（天）：超过此窗口的历史重提仅留在台账，不再钉在首页。 */
export const REPEAT_ATTENTION_WINDOW_DAYS = 28;

const repeatEventTime = (l: RepeatLine): string => l.saidAt || l.at;

/**
 * 过滤出应进入首页「等你拍板」的有效重提：
 * 1. 只计近 REPEAT_ATTENTION_WINDOW_DAYS（28）天内的重提（按原话时间 saidAt 优先）；
 * 2. 剔除人工已核查（<= topic.repeatReviewedAt）的历史重提；
 * 3. 对强约束（hard）条目，剔除早于当前规则生效时间（modeSince / constraint.at）的旧重提，避免规则上线前的旧账被误报为漏检。
 */
export function effectiveRepeats(
  topic: Pick<Topic, 'constraint' | 'repeatReviewedAt'>,
  list: readonly RepeatLine[],
  nowMs: number,
  activeRule?: Pick<RuleRow, 'modeSince'> | null
): RepeatLine[] {
  const windowFromMs = nowMs - REPEAT_ATTENTION_WINDOW_DAYS * DAY_MS;
  const ackMs = topic.repeatReviewedAt ? ms(topic.repeatReviewedAt) : 0;
  const isHard = topic.constraint?.level === 'hard';
  const ruleSinceIso = isHard ? (activeRule?.modeSince ?? topic.constraint?.modeSince ?? topic.constraint?.at ?? null) : null;
  const ruleSinceMs = ruleSinceIso ? ms(ruleSinceIso) : 0;
  return list.filter(l => {
    const tMs = ms(repeatEventTime(l));
    if (tMs < windowFromMs) return false;
    if (ackMs > 0 && tMs <= ackMs) return false;
    if (ruleSinceMs > 0 && tMs < ruleSinceMs) return false;
    return true;
  });
}

export function topicRows(topics: readonly Topic[], lines: readonly LedgerLine[], resolve: (prefix: string) => string | undefined, nowMs: number): TopicRow[] {
  const injected = new Map<string, Set<string>>(), lookups = new Map<string, number>(), repeats = new Map<string, RepeatLine[]>(), checked = new Map<string, string>();
  for (const l of lines) {
    if (l.t === 'inject') for (const id of l.ids) (injected.get(id) ?? injected.set(id, new Set()).get(id)!).add(l.s);
    else if (l.t === 'lookup') for (const p of (l as LookupLine).ids ?? []) { const id = resolve(p); if (id) lookups.set(id, (lookups.get(id) ?? 0) + 1); }
    else if (l.t === 'repeat') (repeats.get(l.topicId) ?? repeats.set(l.topicId, []).get(l.topicId)!).push(l);
    else if (l.t === 'check') for (const r of l.results) if (r.o === 'pass' || r.o === 'fail') checked.set(r.topicId, l.at);
  }
  return topics.filter(t => t.tier !== 'material' && !t.pending).map(t => {
    const inj = injected.get(t.id)?.size ?? 0, look = lookups.get(t.id) ?? 0, repList = repeats.get(t.id) ?? [];
    const lastRep = repList.reduce((acc, l) => (l.at > acc ? l.at : acc), '');
    const recent = effectiveRepeats(t, repList, nowMs).length;
    const lastTouch = [t.signals.lastAt, lastRep, checked.get(t.id) ?? '', t.reviewedAt ?? ''].sort().at(-1)!;
    const flags: TopicFlag[] = [];
    if (inj + look === 0) flags.push('never-consumed');
    if (repList.length > 0) flags.push('repeated');
    if (nowMs - ms(lastTouch) > STALE_DAYS * DAY_MS && look === 0) flags.push('stale');
    return { id: t.id, topic: t.topic, statement: t.statement, tier: t.tier as 'A' | 'B', level: t.constraint?.level ?? 'soft', injectedSessions: inj, lookups: look, repeats: repList.length, recentRepeats: recent, lastRepeatAt: lastRep || null, lastSaidAt: t.signals.lastAt, lastTouchAt: lastTouch, autoPromoted: !!t.autoPromoted, reviewedAt: t.reviewedAt ?? null, repeatReviewedAt: t.repeatReviewedAt ?? null, ownership: t.ownership?.area ?? null, handoff: t.handoff?.status ?? null, injectMode: t.injectMode === 'rule-only' ? 'rule-only' as const : 'full' as const, flags };
  }).sort((a, b) => b.recentRepeats - a.recentRepeats || b.repeats - a.repeats || a.topic.localeCompare(b.topic));
}

/* ------------------------------ 等你拍板 ------------------------------ */

const HARNESS_NAME: Record<ProfessionalHarness, string> = { design: '设计 harness', dev: '研发 harness', security: '安全 harness' };

export type AttentionKind = 'conflict' | 'scope' | 'uncertain' | 'needs-rule' | 'repeat' | 'repeat-leak' | 'repeat-suggest-rule' | 'false-positive' | 'observe-ready' | 'soft-sampling' | 'stale' | 'handoff' | 'handoff-conflict' | 'handoff-approved'
  /** 记忆对齐（docs/requirements/memory-alignment）：首次扫描待确认 / 可能是你改口了 / 平台漏了 / runtime 之间说法不一 / 平台条目重复 / 修正没改成 */
  | 'align-plan' | 'align-newer' | 'align-missing' | 'align-runtime' | 'align-duplicate' | 'align-failed';
export interface AttentionItem {
  /** 稳定的键：每周复看用它判断「这一项以前提醒过没有」 */
  key: string; kind: AttentionKind; title: string; detail: string;
  topicId?: string; ruleId?: string; sessionId?: string; saidAt?: string; count?: number; at?: string;
  /** 记忆对齐的事项编号（页面据此原地裁决） */
  findingId?: string;
}

/** 软约束是不是主要问题：近 4 周软约束条目被重提 ≥ 3 次，或至少 2 次重提里软约束占一半以上。 */
export const SOFT_WINDOW_DAYS = 28;
export const SOFT_REPEAT_MIN = 3;
export function softConstraintSignal(lines: readonly LedgerLine[], topics: readonly Topic[], nowMs: number): { soft: number; total: number; hit: boolean } {
  const level = new Map(topics.map(t => [t.id, t.constraint?.level ?? 'soft']));
  let soft = 0, total = 0;
  for (const l of lines) {
    if (l.t !== 'repeat' || nowMs - ms(l.at) > SOFT_WINDOW_DAYS * DAY_MS) continue;
    total++;
    if ((level.get(l.topicId) ?? 'soft') === 'soft') soft++;
  }
  return { soft, total, hit: soft >= SOFT_REPEAT_MIN || (total >= 2 && soft * 2 >= total && soft > 0) };
}

export function attentionItems(input: { topics: readonly Topic[]; lines: readonly LedgerLine[]; rules: readonly RuleRow[]; pending: { conflicts: number; pendingScopes: number; newest: string }; nowMs: number; samplingEnabled?: boolean; topicRows?: readonly TopicRow[] }): AttentionItem[] {
  const out: AttentionItem[] = [];
  const { pending } = input;
  if (pending.conflicts > 0) out.push({ key: `conflict:${pending.conflicts}:${pending.newest}`, kind: 'conflict', title: `${pending.conflicts} 条记忆和已有的说法冲突`, detail: '选一边之前，新的说法不会被会话读到', count: pending.conflicts, at: pending.newest });
  if (pending.pendingScopes > 0) out.push({ key: `scope:${pending.pendingScopes}:${pending.newest}`, kind: 'scope', title: `${pending.pendingScopes} 条记忆等你定归属`, detail: '定了给谁用之后才会入库', count: pending.pendingScopes, at: pending.newest });
  const live = input.topics.filter(t => t.tier !== 'material' && !t.pending);
  // 已移交（指针态）的条目由专业 harness 持有：不再催「约束待定 / 待补规则」
  const owned = (t: Topic): boolean => t.handoff?.status === 'completed';
  for (const t of live) if (t.constraint?.level === 'uncertain' && !owned(t)) out.push({ key: `uncertain:${t.id}`, kind: 'uncertain', title: t.topic, detail: '强约束还是软约束，判定模型拿不准', topicId: t.id, at: t.constraint.at });
  for (const t of live) if (t.constraint?.level === 'needs-rule' && !owned(t)) out.push({ key: `needs-rule:${t.id}`, kind: 'needs-rule', title: t.topic, detail: t.constraint.reason?.trim() || '适合做强约束，但检查规则还没写出来', topicId: t.id, at: t.constraint.at });
  // 第三步 3C：移交提议（已被覆盖 → 可直接切指针；与规范矛盾 → 等你拍板；需补载体 → 批准后开研发会话）与已批准待落地
  for (const t of live) {
    const h = t.handoff;
    if (!h || (h.status !== 'proposed' && h.status !== 'approved')) continue;
    const target = `${HARNESS_NAME[h.targetHarness]} · ${h.carrier}`;
    if (h.status === 'approved') out.push({ key: `handoff-approved:${t.id}`, kind: 'handoff-approved', title: t.topic, detail: `已批准移交${target}；研发会话落地并上线前照常注入，上线后确认切为指针`, topicId: t.id, at: h.approvedAt ?? h.updatedAt });
    else if (h.coverage === 'conflict') out.push({ key: `handoff-conflict:${t.id}`, kind: 'handoff-conflict', title: t.topic, detail: `和${target}的说法相反，选以哪边为准`, topicId: t.id, at: h.updatedAt });
    else out.push({ key: `handoff:${t.id}`, kind: 'handoff', title: t.topic, detail: h.coverage === 'covered' ? `${target}已覆盖这条，可直接切为指针` : `建议移交${target}：${h.reason}`, topicId: t.id, at: h.updatedAt });
  }
  const byTopic = new Map<string, RepeatLine[]>();
  for (const l of input.lines) if (l.t === 'repeat') (byTopic.get(l.topicId) ?? byTopic.set(l.topicId, []).get(l.topicId)!).push(l);
  for (const [topicId, rawList] of byTopic) {
    const t = live.find(x => x.id === topicId);
    if (!t) continue;
    const level = t.constraint?.level ?? 'soft';
    const activeRule = level === 'hard' ? input.rules.find(r => r.topicId === topicId && r.active) : undefined;
    const list = effectiveRepeats(t, rawList, input.nowMs, activeRule);
    if (!list.length) continue;
    const latest = [...list].sort((a, b) => repeatEventTime(b).localeCompare(repeatEventTime(a)))[0]!;
    if (level === 'hard') {
      out.push({ key: `repeat-leak:${topicId}:${list.length}`, kind: 'repeat-leak', title: t.topic, detail: `近 ${REPEAT_ATTENTION_WINDOW_DAYS} 天规则生效后仍在会话中途被重提 ${list.length} 次，规则可能漏检`, topicId, ...(activeRule ? { ruleId: activeRule.ruleId } : {}), sessionId: latest.s, saidAt: latest.saidAt, count: list.length, at: latest.at });
    } else if (t.tier === 'A' && level === 'soft' && list.length >= 2) {
      out.push({ key: `repeat-suggest-rule:${topicId}:${list.length}`, kind: 'repeat-suggest-rule', title: t.topic, detail: `常驻软约束近 ${REPEAT_ATTENTION_WINDOW_DAYS} 天已被重提 ${list.length} 次，建议补规则转强约束`, topicId, sessionId: latest.s, saidAt: latest.saidAt, count: list.length, at: latest.at });
    } else {
      out.push({ key: `repeat:${topicId}:${list.length}`, kind: 'repeat', title: t.topic, detail: `近 ${REPEAT_ATTENTION_WINDOW_DAYS} 天已有这条记忆，仍被你在会话中途又说了 ${list.length} 次`, topicId, sessionId: latest.s, saidAt: latest.saidAt, count: list.length, at: latest.at });
    }
  }
  for (const r of input.rules) if (r.active && r.recentFalsePositives >= FP_THRESHOLD) out.push({ key: `false-positive:${r.topicId}:${r.ruleId}:${r.falsePositives}`, kind: 'false-positive', title: r.topic, detail: `最近 ${FP_RECENT} 次不通过里有 ${r.recentFalsePositives} 次被你标了「判错了」`, topicId: r.topicId, ruleId: r.ruleId, count: r.recentFalsePositives, ...(r.lastAt ? { at: r.lastAt } : {}) });
  for (const r of input.rules) if (r.observeReady) {
    const pct = r.failRate === null ? '暂无不通过率' : `不通过率 ${Math.round(r.failRate * 100)}%`;
    out.push({ key: `observe-ready:${r.topicId}:${r.ruleId}`, kind: 'observe-ready', title: r.topic, detail: `观察期已满（适用 ${r.observeChecks} 次、已观察 ${r.observeDays} 天，${pct}），可转正开始打回`, topicId: r.topicId, ruleId: r.ruleId, count: r.observeChecks, ...(r.lastAt ? { at: r.lastAt } : r.modeSince ? { at: r.modeSince } : {}) });
  }
  const soft = softConstraintSignal(input.lines, input.topics, input.nowMs);
  if (soft.hit && !input.samplingEnabled) out.push({ key: `soft-sampling:${soft.soft}`, kind: 'soft-sampling', title: '软约束被重提得比较多', detail: `近 ${SOFT_WINDOW_DAYS} 天 ${soft.total} 次重提里有 ${soft.soft} 次是软约束，建议开启软约束遵守度抽样`, count: soft.soft });
  const tRows = input.topicRows ?? topicRows(input.topics, input.lines, () => undefined, input.nowMs);
  for (const row of tRows) if (row.flags.includes('stale')) {
    const days = Math.max(STALE_DAYS, Math.floor((input.nowMs - ms(row.lastTouchAt)) / DAY_MS));
    out.push({ key: `stale:${row.id}`, kind: 'stale', title: row.topic, detail: `${days} 天无重提、无查阅、无触发（${row.tier === 'A' ? '常驻' : '按需'}层），可选择保留或降为素材`, topicId: row.id, count: days, at: row.lastTouchAt });
  }
  return out;
}

/* ------------------------------ 一条规则的逐轮记录 ------------------------------ */

/** 规则详情的筛选：全部 / 不通过 / 打回后改正 / 提醒用完 */
export type RuleTurnResult = 'all' | 'fail' | 'corrected' | 'exhausted';
/** 一条规则在一轮里的检查结果（只列检查过的：通过 / 不通过；不适用和未检查不列）。 */
export interface RuleTurnRow {
  sessionId: string; turn: number; at: string; runtime: string;
  o: 'pass' | 'fail'; attempt: number; action: CheckLine['action']; mode?: 'observe' | 'enforce'; note?: string;
  /** 这一轮所在补救链的结局（只有不通过的行才有） */
  end?: NonNullable<Chain['end']>;
  /** 打回后在哪一轮改正的 */
  correctedTurn?: number;
  /** 人标过「判错了」 */
  falsePositive: boolean;
  backfilled: boolean;
}

export function ruleTurnRows(lines: readonly LedgerLine[], chains: readonly Chain[], filter: { topicId: string; ruleId: string; result?: RuleTurnResult }): RuleTurnRow[] {
  const fps = falsePositiveSet(lines);
  const byKey = new Map(chains.map(c => [c.key, c]));
  const out: RuleTurnRow[] = [];
  for (const l of lines) {
    if (l.t !== 'check') continue;
    for (const r of l.results) {
      if (r.topicId !== filter.topicId || r.ruleId !== filter.ruleId || (r.o !== 'pass' && r.o !== 'fail')) continue;
      const row: RuleTurnRow = { sessionId: l.s, turn: l.turn, at: l.at, runtime: l.rt, o: r.o, attempt: l.attempt, action: l.action, ...(r.mode ? { mode: r.mode } : {}), ...(r.note ? { note: r.note } : {}), falsePositive: r.o === 'fail' && fps.has(markKey(l.s, l.turn, r.topicId)), backfilled: !!l.bf };
      if (r.o === 'fail') {
        const chain = byKey.get(`${l.s}|${r.topicId}|${l.since}`);
        if (chain?.end) row.end = chain.end;
        const fixed = chain?.end === 'corrected' ? chain.steps.find(s => (s.o === 'pass' || (s.o === 'na' && FAIL_ONLY_RULES.has(chain.ruleId))) && s.at >= l.at) : undefined;
        if (fixed) row.correctedTurn = fixed.turn;
      }
      out.push(row);
    }
  }
  const want = filter.result ?? 'all';
  const rows = want === 'all' ? out : out.filter(r => r.o === 'fail' && (want === 'fail' || (want === 'corrected' ? r.end === 'corrected' : r.action === 'exhausted')));
  return rows.sort((a, b) => b.at.localeCompare(a.at) || a.sessionId.localeCompare(b.sessionId) || b.turn - a.turn);
}

/* ------------------------------ 按轮合并 ------------------------------ */

/** 台账按（会话, 轮次）合出来的一行：逐轮查看用。 */
export interface TurnRecord {
  sessionId: string; turn: number; at: string; runtime: string;
  origin?: string; status?: string;
  injected: Array<{ kind: InjectLine['kind']; ids: string[]; onDemand?: number }>;
  lookups: Array<{ kinds: string[]; ids: string[] }>;
  checks: Array<{ attempt: number; action: CheckLine['action']; results: CheckResult[] }>;
  falsePositives: string[];
  backfilled: boolean;
}

export function turnRecords(lines: readonly LedgerLine[], filter: { sessionId?: string; topicId?: string; ruleId?: string } = {}): TurnRecord[] {
  const fps = falsePositiveSet(lines);
  const turns = new Map<string, TurnRecord>();
  const get = (s: string, turn: number, at: string, rt: string, bf: boolean | undefined): TurnRecord => {
    const key = `${s}|${turn}`;
    const r = turns.get(key) ?? turns.set(key, { sessionId: s, turn, at, runtime: rt, injected: [], lookups: [], checks: [], falsePositives: [], backfilled: false }).get(key)!;
    if (bf) r.backfilled = true;
    return r;
  };
  for (const l of lines) {
    if (filter.sessionId && l.s !== filter.sessionId) continue;
    if (l.t === 'inject') get(l.s, l.turn, l.at, l.rt, l.bf).injected.push({ kind: l.kind, ids: l.ids, ...(l.onDemand !== undefined ? { onDemand: l.onDemand } : {}) });
    else if (l.t === 'lookup' && l.turn !== undefined) get(l.s, l.turn, l.at, l.rt, l.bf).lookups.push({ kinds: l.kinds, ids: l.ids ?? [] });
    else if (l.t === 'check') get(l.s, l.turn, l.at, l.rt, l.bf).checks.push({ attempt: l.attempt, action: l.action, results: l.results });
    else if (l.t === 'turn') { const r = get(l.s, l.turn, l.at, l.rt, l.bf); r.origin = l.origin; r.status = l.status; }
  }
  let rows = [...turns.values()];
  for (const r of rows) r.falsePositives = r.checks.flatMap(c => c.results).filter(x => x.o === 'fail' && fps.has(markKey(r.sessionId, r.turn, x.topicId))).map(x => x.topicId);
  if (filter.topicId) rows = rows.filter(r => r.injected.some(i => i.ids.includes(filter.topicId!)) || r.checks.some(c => c.results.some(x => x.topicId === filter.topicId && x.o !== 'na')));
  if (filter.ruleId) rows = rows.filter(r => r.checks.some(c => c.results.some(x => x.ruleId === filter.ruleId && x.o !== 'na')));
  return rows.sort((a, b) => b.at.localeCompare(a.at) || a.sessionId.localeCompare(b.sessionId) || b.turn - a.turn);
}
