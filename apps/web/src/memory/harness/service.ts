import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelInvocationPort } from '@pi-agent/model-port';
import { atomicWrite } from '../store.js';
import { beijingDateKey, beijingParts, beijingRunToday, nextBeijingRunAt } from '../../platform-time.js';
import { dailyBeijingSchedule, registerPlatformScheduledTask } from '../../platform-scheduled-tasks.js';
import type { ServiceNoticeInput } from '../../service-notifications.js';
import { enforcementRule, isModelRule, memoryCheckResults, runNodeRules, type ActiveRule } from '../../../../../packages/runtime-sessions/src/memory-enforcement.js';
import type { UserConfirmationFact } from '../../../../../packages/runtime-sessions/src/memory-probes.js';
import type { ChangeEntry, Topic, TopicHandoff, TopicOwnership } from '../public/pipeline/types.js';
import type { HandoffActionInput } from '../public/pipeline/handoff.js';
import type { OwnershipAuditResult } from '../public/pipeline/service.js';
import { activeRuleOf, isEnforced } from '../public/pipeline/injection.js';
import { MemoryLedger, type CheckAction, type CheckResult, type LedgerInput, type LedgerLine, type LedgerLookupKind, type LedgerOrigin } from './ledger.js';
import { attentionItems, buildChains, detectRepeats, FP_RECENT, FP_THRESHOLD, ruleRows, ruleTurnRows, softConstraintSignal, topicRows, turnRecords, windowMetrics, type AttentionItem, type RuleMeta, type RuleRow, type RuleTurnResult, type RuleTurnRow, type TopicRow, type TurnRecord, type WindowMetrics } from './metrics.js';
import { appendSamplingRecord, judgeSoftTurn, readSamplingRecords, SAMPLING_DAILY_LIMIT, selectSamplingCandidates, summarizeSampling, type SamplingSummary } from './sampling.js';

/**
 * 记忆 harness 的服务层（需求见 docs/requirements/memory-harness，第一步）：
 * 写台账（会话管理器的只读观察点）→ 算指标 → 给首页的「等你拍板 / 成效 / 规则与条目」→ 每周数据复看。
 * 只观察、不改变会话行为：注入什么、打不打回都不读这里的数据。
 */

export class MemoryHarnessError extends Error {
  constructor(readonly code: 'invalid-input' | 'not-found', message: string) { super(message); }
}

/** 平台自己加的截图来源检查不对应记忆条目，给它一个固定的名字。 */
export const PLATFORM_BROWSER_TOPIC = 'platform-browser';

export interface HarnessPending { conflicts: number; pendingScopes: number; newest: string }
export interface MemoryHarnessOptions {
  /** 记忆数据目录（memory-public）；台账在它下面的 ledger/ */
  root: string;
  topics: () => Topic[];
  /** 记忆变更日志与待决策条数；读不到返回 null（指标照出，重提与冲突这两项缺席并如实标出） */
  state: () => { changes: readonly ChangeEntry[]; pending: HarnessPending } | null;
  /** 旧的累计计数（enforcement.json），只用来对账 */
  legacyEnforcement?: () => Record<string, { pass: number; fail: number; lastAt: string }>;
  /** 按需索引里的编号前缀 → 记忆 id */
  resolveLookupId?: (prefix: string) => string | undefined;
  /** 这一轮是谁发起的 */
  originOf?: (sessionId: string, turnNo: number) => LedgerOrigin;
  /** 会话标题（规则详情的逐轮记录用它当行标题）；读不到就不给，页面显示会话编号 */
  sessionTitle?: (sessionId: string) => string | undefined;
  notify?: (notice: ServiceNoticeInput) => void;
  /** 软约束遵守度抽样是否已开（第二步 2B；默认关，开了就不再提议） */
  samplingEnabled?: () => boolean;
  /** 开关软约束遵守度抽样 */
  setSamplingEnabled?: (enabled: boolean) => boolean;
  /** 软约束抽样用的判定模型端口 */
  samplingPort?: ModelInvocationPort;
  /** 读取某一轮的用户原话与助手最终回复（软约束抽样只读用） */
  turnContent?: (sessionId: string, turnNo: number) => { userPrompt: string; assistantReply: string } | null;
  /** 切换强约束规则模式（观察期 observe ⇄ 正式生效 enforce）：供人工转正与误报超阈值自动退回 */
  setRuleMode?: (input: { topicId: string; mode: 'observe' | 'enforce'; by: 'human' | 'auto'; reason?: string }) => { topicId: string; topic: string; ruleId: string; mode: 'observe' | 'enforce'; modeSince: string };
  /** 按需层（B）条目被重提 → 自动升为常驻（第二步 2C） */
  promoteFromRepeat?: (input: { topicId: string; changeId: string; quote?: string; sessionId?: string }) => { promoted: boolean };
  /** 90 天久未复核条目处置：保留（重置 90 天）或降为素材（第二步 2C） */
  reviewTopic?: (input: { topicId: string; action: 'keep' | 'demote-material'; note?: string }) => { topicId: string; topic: string; action: 'keep' | 'demote-material'; tier: string; reviewedAt?: string };
  /** 把重提自动升常驻的条目一键退回按需（第二步 2C） */
  revertAutoPromotedTier?: (input: { topicId: string; note?: string }) => { topicId: string; topic: string; tier: 'B' };
  /** 人工核查重提告警并清出首页提醒（第三步 3A） */
  acknowledgeRepeats?: (input: { topicId: string; note?: string }) => { topicId: string; topic: string; repeatReviewedAt: string };
  /** 人工指定领域归属（第三步 3C） */
  setOwnership?: (input: { topicId: string; area: unknown }) => { topicId: string; topic: string; ownership: TopicOwnership; handoff: TopicHandoff | null };
  /** 正文注入方式 full / rule-only（第三步 3C） */
  setInjectMode?: (input: { topicId: string; mode: unknown }) => { topicId: string; topic: string; injectMode: 'full' | 'rule-only' };
  /** 移交通道的一步（第三步 3C） */
  handoffAction?: (input: { topicId: string } & HandoffActionInput) => { topicId: string; topic: string; action: string; handoff: TopicHandoff | null };
  /** 存量归属审计：预估与执行（第三步 3C） */
  ownershipAuditEstimate?: () => { items: number; calls: number; estTokens: number; running: boolean; last: OwnershipAuditResult | null };
  auditOwnership?: () => Promise<OwnershipAuditResult>;
  /** 部署登记节点取证上下文（第三步 3B）：从平台账本读取本会话 runtime、当前轮次与最近人类确认原话 */
  deployCheckContext?: (sessionId: string) => { runtime: string; turnNo: number; userConfirmation: UserConfirmationFact } | null;
  /** 部署登记节点在发起会话时间线留一句轻量提示（观察期只记不拦 / 转正后拦截留痕） */
  recordDeployCheckNotice?: (input: { sessionId: string; key: string; text: string }) => void;
  /** 记忆对齐的待你处理事项（docs/requirements/memory-alignment）；读不到当没有 */
  alignmentAttention?: () => AttentionItem[];
  now?: () => Date;
  log?: (message: string) => void;
}

export interface HarnessOverview {
  generatedAt: string;
  /** 台账最早一行的时间；null = 还没有任何记录 */
  since: string | null;
  /** 这个时间之前的记录是从会话事件回填的（不是当时写的）；null = 没有回填过 */
  backfilledUntil: string | null;
  attention: AttentionItem[];
  /** 读不到的数据如实列出，页面不能显示成「一切正常」 */
  unavailable: string[];
  metrics: { days: number; current: WindowMetrics; previous: WindowMetrics };
  runtimes: Array<{ runtime: string; injectedSessions: number; deliveredSessions: number; deliveryRate: number | null }>;
  rules: RuleRow[];
  topics: TopicRow[];
  review: { lastRunAt: string | null; nextRunAt: string; soft: { soft: number; total: number; hit: boolean } };
  sampling: SamplingSummary;
}

const DAY_MS = 86_400_000;
export const METRIC_DAYS = 7;
export const REVIEW_WEEKDAY = 1;       // 周一
export const REVIEW_HOUR = 9;
const OVERVIEW_TTL_MS = 30_000;
const SEEN_KEEP = 500;

interface ReviewState { lastRunAt: string | null; seen: Record<string, string> }

/** 下一次北京时间周一 09:00（正好到点算下一周，避免重复触发）。 */
export function nextReviewAt(now: Date): Date {
  for (let i = 0; i <= 7; i++) {
    const at = new Date(beijingRunToday(now, REVIEW_HOUR, 0).getTime() + i * DAY_MS);
    if (beijingParts(at)?.weekday === REVIEW_WEEKDAY && at.getTime() > now.getTime()) return at;
  }
  return new Date(now.getTime() + 7 * DAY_MS);
}

export class MemoryHarnessService {
  readonly ledger: MemoryLedger;
  private readonly now: () => Date;
  private cache: { at: number; value: HarnessOverview } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private samplingTimer: ReturnType<typeof setTimeout> | undefined;
  private samplingRunning = false;
  private stopped = false;

  constructor(private readonly opts: MemoryHarnessOptions) {
    this.now = opts.now ?? (() => new Date());
    this.ledger = new MemoryLedger(opts.root, this.now);
  }

  /* ------------------------------ 写台账（观察点，永不抛错） ------------------------------ */

  private write(line: LedgerInput): void { try { this.ledger.append(line); this.cache = undefined; } catch { /* 只丢统计 */ } }

  observeInjection(c: { sessionId: string; runtime: string; turnNo?: number; kind?: 'first' | 'scene' | 'supplement' | 'reinject'; topicIds?: readonly string[]; ruleIds?: readonly string[]; onDemand?: number }): void {
    this.write({ t: 'inject', s: c.sessionId, turn: c.turnNo ?? 1, rt: c.runtime, kind: c.kind ?? 'first', ids: [...(c.topicIds ?? [])], ...(c.onDemand !== undefined ? { onDemand: c.onDemand } : {}), ...(c.ruleIds?.length ? { rules: [...c.ruleIds] } : {}) });
  }
  observeLookup(c: { sessionId: string; runtime: string; turnNo?: number; kinds: readonly LedgerLookupKind[]; ids?: readonly string[]; query?: string }): void {
    this.write({ t: 'lookup', s: c.sessionId, rt: c.runtime, kinds: [...c.kinds], ...(c.turnNo !== undefined ? { turn: c.turnNo } : {}), ...(c.ids?.length ? { ids: [...c.ids] } : {}), ...(c.query ? { query: c.query } : {}) });
  }
  observeCheck(c: { sessionId: string; runtime: string; turnNo: number; since: number; attempt: number; action: CheckAction; results: readonly CheckResult[] }): void {
    this.write({ t: 'check', s: c.sessionId, turn: c.turnNo, rt: c.runtime, since: c.since, attempt: c.attempt, action: c.action, results: c.results.map(r => ({ ...r })) });
  }
  observeTurnEnded(c: { sessionId: string; runtime: string; turnNo: number; status: string }): void {
    let origin: LedgerOrigin = 'auto';
    try { origin = this.opts.originOf?.(c.sessionId, c.turnNo) ?? 'auto'; } catch { /* 来源读不到按自动算 */ }
    this.write({ t: 'turn', s: c.sessionId, turn: c.turnNo, rt: c.runtime, status: c.status, origin });
  }

  /* ------------------------------ 误报标记 ------------------------------ */

  /** 标「判错了」或撤销。只能标台账里确实判过不通过的那一轮那一条；不改变当轮结果。标误报后若近 20 次不通过里误报 ≥ 3 次，自动退回观察期并通知。 */
  mark(input: { sessionId?: unknown; turnNo?: unknown; topicId?: unknown; falsePositive?: unknown }): { sessionId: string; turnNo: number; topicId: string; falsePositive: boolean; demoted?: boolean } {
    const { sessionId, turnNo, topicId, falsePositive } = input;
    if (typeof sessionId !== 'string' || !sessionId || typeof topicId !== 'string' || !topicId || typeof turnNo !== 'number' || !Number.isInteger(turnNo) || turnNo < 1 || typeof falsePositive !== 'boolean') throw new MemoryHarnessError('invalid-input', '需要会话、轮次、记忆和是否判错');
    const failed = this.ledger.read().some(l => l.t === 'check' && l.s === sessionId && l.turn === turnNo && l.results.some(r => r.topicId === topicId && r.o === 'fail'));
    if (!failed) throw new MemoryHarnessError('not-found', '这一轮没有这条强约束的不通过记录');
    this.write({ t: 'mark', s: sessionId, turn: turnNo, topicId, fp: falsePositive });
    const demoted = falsePositive ? this.autoDemoteNoisyRules(topicId).length > 0 : false;
    return { sessionId, turnNo, topicId, falsePositive, ...(demoted ? { demoted: true } : {}) };
  }

  /** 人工切换强约束规则模式（观察期转正 / 退回观察期）。 */
  setRuleMode(input: { topicId?: unknown; mode?: unknown; note?: unknown }): { topicId: string; topic: string; ruleId: string; mode: 'observe' | 'enforce'; modeSince: string } {
    const { topicId, mode, note } = input;
    if (typeof topicId !== 'string' || !topicId || (mode !== 'observe' && mode !== 'enforce')) throw new MemoryHarnessError('invalid-input', '需要记忆编号和模式（observe / enforce）');
    if (!this.opts.setRuleMode) throw new MemoryHarnessError('not-found', '当前服务未启用规则模式切换');
    const reason = typeof note === 'string' && note.trim() ? note.trim().slice(0, 120) : undefined;
    try {
      const result = this.opts.setRuleMode({ topicId, mode, by: 'human', ...(reason ? { reason } : {}) });
      this.cache = undefined;
      return result;
    } catch (e) {
      const msg = (e as Error).message || '切换失败';
      throw new MemoryHarnessError(msg.includes('不是') || msg.includes('不在') ? 'not-found' : 'invalid-input', msg);
    }
  }

  /** 90 天久未复核条目的人工处置：保留（重置计时）或降为素材（第二步 2C）。 */
  reviewTopic(topicId: unknown, input: { action?: unknown; note?: unknown }): { topicId: string; topic: string; action: 'keep' | 'demote-material'; tier: string; reviewedAt?: string } {
    const action = input.action;
    if (typeof topicId !== 'string' || !topicId || (action !== 'keep' && action !== 'demote-material')) throw new MemoryHarnessError('invalid-input', '需要记忆编号和处置动作（keep / demote-material）');
    if (!this.opts.reviewTopic) throw new MemoryHarnessError('not-found', '当前服务未启用久未复核处置');
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 120) : undefined;
    try {
      const res = this.opts.reviewTopic({ topicId, action, ...(note ? { note } : {}) });
      this.cache = undefined;
      return res;
    } catch (e) {
      const msg = (e as Error).message || '复核处置失败';
      throw new MemoryHarnessError(msg.includes('不在') ? 'not-found' : 'invalid-input', msg);
    }
  }

  /** 把因重提自动升常驻的条目一键退回按需层（第二步 2C）。 */
  revertAutoPromotedTier(topicId: unknown, input: { note?: unknown } = {}): { topicId: string; topic: string; tier: 'B' } {
    if (typeof topicId !== 'string' || !topicId) throw new MemoryHarnessError('invalid-input', '需要记忆编号');
    if (!this.opts.revertAutoPromotedTier) throw new MemoryHarnessError('not-found', '当前服务未启用退回按需');
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 120) : undefined;
    try {
      const res = this.opts.revertAutoPromotedTier({ topicId, ...(note ? { note } : {}) });
      this.cache = undefined;
      return res;
    } catch (e) {
      const msg = (e as Error).message || '退回按需失败';
      throw new MemoryHarnessError(msg.includes('不在') ? 'not-found' : 'invalid-input', msg);
    }
  }

  /** 人工核查重提告警（第三步 3A）：写入 repeatReviewedAt，把已核查的历史重提清出首页「等你拍板」。 */
  acknowledgeRepeats(topicId: unknown, input: { note?: unknown } = {}): { topicId: string; topic: string; repeatReviewedAt: string } {
    if (typeof topicId !== 'string' || !topicId) throw new MemoryHarnessError('invalid-input', '需要记忆编号');
    if (!this.opts.acknowledgeRepeats) throw new MemoryHarnessError('not-found', '当前服务未启用重提核查');
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 120) : undefined;
    try {
      const res = this.opts.acknowledgeRepeats({ topicId, ...(note ? { note } : {}) });
      this.cache = undefined;
      return res;
    } catch (e) {
      const msg = (e as Error).message || '核查重提失败';
      throw new MemoryHarnessError(msg.includes('不在') ? 'not-found' : 'invalid-input', msg);
    }
  }

  /** 第三步 3C 的人工动作统一包一层：缺能力 → not-found；下游报「不在」→ not-found，其余 → invalid-input；成功后清首页缓存。 */
  private topicAction<R>(topicId: unknown, missing: string, fn: ((id: string) => R) | undefined): R {
    if (typeof topicId !== 'string' || !topicId) throw new MemoryHarnessError('invalid-input', '需要记忆编号');
    if (!fn) throw new MemoryHarnessError('not-found', missing);
    try {
      const res = fn(topicId);
      this.cache = undefined;
      return res;
    } catch (e) {
      const msg = (e as Error).message || '操作失败';
      throw new MemoryHarnessError(msg.includes('不在') ? 'not-found' : 'invalid-input', msg);
    }
  }

  /** 人工指定领域归属（第三步 3C）。 */
  setOwnership(topicId: unknown, input: { area?: unknown }): { topicId: string; topic: string; ownership: TopicOwnership; handoff: TopicHandoff | null } {
    const f = this.opts.setOwnership;
    return this.topicAction(topicId, '当前服务未启用归属调整', f ? id => f({ topicId: id, area: input.area }) : undefined);
  }

  /** 正文注入方式 full / rule-only（第三步 3C）。 */
  setInjectMode(topicId: unknown, input: { mode?: unknown }): { topicId: string; topic: string; injectMode: 'full' | 'rule-only' } {
    const f = this.opts.setInjectMode;
    return this.topicAction(topicId, '当前服务未启用注入方式调整', f ? id => f({ topicId: id, mode: input.mode }) : undefined);
  }

  /** 移交通道的一步（第三步 3C）：propose / approve / complete / reject / restore。 */
  handoffAction(topicId: unknown, input: HandoffActionInput): { topicId: string; topic: string; action: string; handoff: TopicHandoff | null } {
    const f = this.opts.handoffAction;
    const pick: HandoffActionInput = { action: input.action, targetHarness: input.targetHarness, carrier: input.carrier, reason: input.reason, pointer: input.pointer, sessionId: input.sessionId };
    return this.topicAction(topicId, '当前服务未启用移交通道', f ? id => f({ topicId: id, ...pick }) : undefined);
  }

  /** 存量归属审计预估（第三步 3C）。 */
  ownershipAuditEstimate(): { items: number; calls: number; estTokens: number; running: boolean; last: OwnershipAuditResult | null } {
    if (!this.opts.ownershipAuditEstimate) throw new MemoryHarnessError('not-found', '当前服务未启用归属审计');
    return this.opts.ownershipAuditEstimate();
  }

  /** 执行存量归属审计（第三步 3C）：模型调用在后台跑完再返回。 */
  async auditOwnership(): Promise<OwnershipAuditResult> {
    if (!this.opts.auditOwnership) throw new MemoryHarnessError('not-found', '当前服务未启用归属审计');
    try {
      const r = await this.opts.auditOwnership();
      this.cache = undefined;
      return r;
    } catch (e) {
      throw new MemoryHarnessError('invalid-input', (e as Error).message || '归属审计失败');
    }
  }

  /**
   * 部署登记节点核对（第三步 3B，node = 'deploy-request'）：
   * - Web 人工点部署、平台自动重试、回滚、无会话的非受管终端直接豁免放行（绝不误拦）；
   * - 受管会话通过 CLI（scripts/deploy-gui.sh --when-idle）登记部署前，检查所有 node === 'deploy-request' 规则；
   * - 观察期（observe）不通过只记台账并在发起会话写一句轻量提示、照常放行；
   * - 正式生效（enforce）不通过记台账 action='block'，返回 allow=false 与原因/改法，由 CLI 拒绝入队。
   */
  checkDeployRequest(input: { sessionId?: unknown; sha?: unknown; ref?: unknown; source?: unknown; action?: unknown }): {
    allow: boolean;
    action: CheckAction | 'skipped';
    mode?: 'observe' | 'enforce';
    skippedReason?: string;
    problems: string[];
    fixes: string[];
    rules: Array<{ topicId: string; ruleId: string; title: string; mode: 'observe' | 'enforce'; pass: boolean; problem?: string }>;
  } {
    const source = input.source === 'cli' || input.source === 'web-manual' || input.source === 'auto-retry' ? input.source : 'other';
    const action = typeof input.action === 'string' ? input.action : undefined;
    const sessionId = typeof input.sessionId === 'string' && input.sessionId.trim() ? input.sessionId.trim() : null;
    const sha = typeof input.sha === 'string' ? input.sha.trim().slice(0, 40) : '';
    const ref = typeof input.ref === 'string' ? input.ref.trim().slice(0, 80) : '';

    if (source === 'web-manual' || source === 'auto-retry' || action === 'rollback' || !sessionId) {
      return { allow: true, action: 'skipped', skippedReason: !sessionId ? 'no-session' : (action === 'rollback' ? 'rollback' : source), problems: [], fixes: [], rules: [] };
    }
    const ctx = this.opts.deployCheckContext?.(sessionId);
    if (!ctx) return { allow: true, action: 'skipped', skippedReason: 'no-context', problems: [], fixes: [], rules: [] };

    const topics = this.opts.topics().filter(t => t.tier !== 'material' && !t.pending);
    const active: ActiveRule[] = [];
    for (const t of topics) {
      if (!isEnforced(t)) continue;
      const a = activeRuleOf(t);
      const code = enforcementRule(a.ruleId);
      const node = code?.node ?? a.spec?.node ?? 'turn-end';
      if (node === 'deploy-request') active.push(a);
    }
    // 兜底过渡：刚上线尚未完成流水线重判时，若存在匹配 deploy-user-confirmation 的待补规则条目，先以 observe 观察期试跑记账，绝不拦
    if (!active.length) {
      const confirmRule = enforcementRule('deploy-user-confirmation');
      if (confirmRule) {
        const candidate = topics.find(t => t.constraint?.level === 'needs-rule' && confirmRule.fits(t.statement));
        if (candidate) {
          active.push({ topicId: candidate.id, ruleId: confirmRule.id, topic: candidate.topic, statement: candidate.statement, mode: 'observe' });
        }
      }
    }
    if (!active.length) return { allow: true, action: 'none', problems: [], fixes: [], rules: [] };

    const evidence = {
      assistantText: '',
      editInputs: [],
      facts: {
        'user-confirmation': ctx.userConfirmation,
        'deploy-check-context': { source, ...(action ? { action } : {}), sessionId, ...(sha ? { sha } : {}), ...(ref ? { ref } : {}) }
      }
    };
    const res = runNodeRules('deploy-request', active, evidence);
    const enforcedFailed = res.failed.filter(f => f.rule.mode !== 'observe');
    const observedFailed = res.failed.filter(f => f.rule.mode === 'observe');
    const checkAction: CheckAction = enforcedFailed.length ? 'block' : observedFailed.length ? 'observe' : res.passed.length ? 'pass' : 'none';
    const results = memoryCheckResults(active, res);

    this.write({
      t: 'check',
      s: sessionId,
      turn: Math.max(1, ctx.turnNo),
      rt: ctx.runtime,
      since: Math.max(1, ctx.turnNo),
      attempt: 0,
      action: checkAction,
      node: 'deploy-request',
      results
    });

    const ruleSummaries = active.map(a => {
      const f = res.failed.find(x => x.rule.topicId === a.topicId && x.rule.ruleId === a.ruleId);
      const code = enforcementRule(a.ruleId);
      return {
        topicId: a.topicId,
        ruleId: a.ruleId,
        title: code?.title ?? a.title ?? a.ruleId,
        mode: (a.mode === 'observe' ? 'observe' : 'enforce') as 'observe' | 'enforce',
        pass: !f,
        ...(f ? { problem: f.problem } : {})
      };
    });

    if (enforcedFailed.length) {
      const problems = enforcedFailed.map(f => f.problem);
      const fixes = enforcedFailed.map(f => f.fix);
      try {
        this.opts.recordDeployCheckNotice?.({
          sessionId,
          key: `memory-deploy-check-block-${ctx.turnNo}-${sha.slice(0, 7) || 'head'}`,
          text: `部署登记核对未通过（已拦下 ${sha.slice(0, 7) || ref || '本次提交'}）：${problems.join('；')}`
        });
      } catch { /* 留痕失败不影响拦截 */ }
      return { allow: false, action: 'block', mode: 'enforce', problems, fixes, rules: ruleSummaries };
    }

    if (observedFailed.length) {
      const problems = observedFailed.map(f => f.problem);
      const fixes = observedFailed.map(f => f.fix);
      try {
        this.opts.recordDeployCheckNotice?.({
          sessionId,
          key: `memory-deploy-check-observe-${ctx.turnNo}-${sha.slice(0, 7) || 'head'}`,
          text: `部署登记核对（观察期，只记不拦）：${problems.join('；')}`
        });
      } catch { /* 留痕失败不影响放行 */ }
      return { allow: true, action: 'observe', mode: 'observe', problems, fixes, rules: ruleSummaries };
    }

    return { allow: true, action: checkAction, problems: [], fixes: [], rules: ruleSummaries };
  }

  /**
   * 误报偏高自动退回观察期（第二步 2B）：
   * 已转正（enforce）的规则，近 20 次不通过里被标误报 ≥ 3 次 → 自动退回 observe（只记不拦）并发通知。
   */
  autoDemoteNoisyRules(onlyTopicId?: string): Array<{ topicId: string; topic: string; ruleId: string; recentFalsePositives: number }> {
    if (!this.opts.setRuleMode) return [];
    const demoted: Array<{ topicId: string; topic: string; ruleId: string; recentFalsePositives: number }> = [];
    const rules = this.overview({ fresh: true }).rules;
    for (const r of rules) {
      if (onlyTopicId && r.topicId !== onlyTopicId) continue;
      if (!r.active || r.mode !== 'enforce' || r.topicId === PLATFORM_BROWSER_TOPIC) continue;
      if (r.recentFalsePositives < FP_THRESHOLD) continue;
      try {
        this.opts.setRuleMode({ topicId: r.topicId, mode: 'observe', by: 'auto', reason: `近 ${FP_RECENT} 次不通过里误报 ${r.recentFalsePositives} 次，自动退回观察期` });
        demoted.push({ topicId: r.topicId, topic: r.topic, ruleId: r.ruleId, recentFalsePositives: r.recentFalsePositives });
        try {
          const at = this.now().toISOString();
          this.opts.notify?.({
            id: `memory-harness-demote:${r.topicId}:${beijingDateKey(at)}`,
            app: '平台记忆',
            scene: 'memory-pending',
            title: `强约束「${r.topic}」已自动退回观察期`,
            body: `近 ${FP_RECENT} 次不通过里有 ${r.recentFalsePositives} 次误报，已自动改为只记不拦，修准后可重新转正。`,
            href: `#/settings/memoryharness/r-${encodeURIComponent(r.topicId)}__${encodeURIComponent(r.ruleId.replace(/:/g, '_'))}`,
            at
          });
        } catch { /* 通知失败不影响退回 */ }
      } catch (e) { this.opts.log?.(`自动退回观察期失败（${r.topicId}）：${(e as Error).message}`); }
    }
    if (demoted.length) this.cache = undefined;
    return demoted;
  }

  /** 一个会话里被标了「判错了」的（轮次, 记忆）；会话页用它恢复按钮状态。 */
  marksOf(sessionId: string): Array<{ turnNo: number; topicId: string }> {
    const last = new Map<string, { turnNo: number; topicId: string; fp: boolean }>();
    for (const l of this.ledger.read()) if (l.t === 'mark' && l.s === sessionId) last.set(`${l.turn}|${l.topicId}`, { turnNo: l.turn, topicId: l.topicId, fp: l.fp });
    return [...last.values()].filter(m => m.fp).map(({ turnNo, topicId }) => ({ turnNo, topicId }));
  }

  /* ------------------------------ 重提 ------------------------------ */

  /** 从记忆变更日志里找新的「有记忆仍被重提」，记进台账；按需层条目自动升常驻（第二步 2C）。返回新记了几条。 */
  syncRepeats(): number {
    try {
      const state = this.opts.state();
      if (!state) return 0;
      const topics = this.opts.topics();
      const found = detectRepeats({ changes: state.changes, topics, lines: this.ledger.read() });
      const byId = new Map(topics.map(t => [t.id, t]));
      for (const r of found) {
        this.write(r);
        const t = byId.get(r.topicId);
        if (t && t.tier === 'B' && !t.override?.tier && !t.pending && this.opts.promoteFromRepeat) {
          try {
            const res = this.opts.promoteFromRepeat({ topicId: r.topicId, changeId: r.changeId, ...(r.quote ? { quote: r.quote } : {}), sessionId: r.s });
            if (res.promoted) { t.tier = 'A'; this.cache = undefined; }
          } catch (e) { this.opts.log?.(`重提自动升常驻失败（${r.topicId}）：${(e as Error).message}`); }
        }
      }
      return found.length;
    } catch (e) { this.opts.log?.(`重提记录同步失败：${(e as Error).message}`); return 0; }
  }

  /* ------------------------------ 指标 ------------------------------ */

  private ruleInfo(topics: readonly Topic[]): (topicId: string, ruleId: string) => RuleMeta {
    const byId = new Map(topics.map(t => [t.id, t]));
    return (topicId, ruleId) => {
      const t = byId.get(topicId), code = enforcementRule(ruleId);
      if (topicId === PLATFORM_BROWSER_TOPIC) return { topic: '平台浏览器截图', title: code?.title ?? ruleId, active: true, mode: 'enforce', modeSince: null };
      // 生效中 = 这条记忆现在登记到会话的就是这条规则；记忆换过规则（比如从模型判定换成代码规则）后，旧规则的历史记录算已停检
      let current: string | undefined;
      try { if (t && !t.pending && isEnforced(t)) current = activeRuleOf(t).ruleId; } catch { /* 规则读不出来按没有在检查算 */ }
      const active = current === ruleId;
      const mode = active ? (t?.constraint?.mode ?? 'enforce') : 'enforce';
      const modeSince = active ? (t?.constraint?.modeSince ?? t?.constraint?.at ?? null) : null;
      const node = code?.node ?? t?.constraint?.rule?.node ?? 'turn-end';
      return { topic: t?.topic ?? '已不存在的记忆', title: code?.title ?? t?.constraint?.rule?.title ?? ruleId, active, mode, modeSince, node };
    };
  }

  /** 外部数据变了（记忆对齐的裁决 / 一轮跑完）：下次概况重算，不等缓存过期。 */
  invalidate(): void { this.cache = undefined; }

  overview(opts: { fresh?: boolean } = {}): HarnessOverview {
    const nowMs = this.now().getTime();
    if (!opts.fresh && this.cache && nowMs - this.cache.at < OVERVIEW_TTL_MS) return this.cache.value;
    this.syncRepeats();
    const unavailable: string[] = [];
    let topics: Topic[] = [];
    try { topics = this.opts.topics(); } catch { unavailable.push('记忆条目'); }
    let state: ReturnType<MemoryHarnessOptions['state']> = null;
    try { state = this.opts.state(); } catch { /* 下面统一标出 */ }
    if (!state) unavailable.push('冲突与归属待定');
    const lines = this.ledger.read();
    const chains = buildChains(lines, nowMs);
    const extraActive = topics.filter(t => t.tier !== 'material' && !t.pending && isEnforced(t) && t.constraint?.mode === 'observe').map(t => {
      const a = activeRuleOf(t);
      return { topicId: t.id, ruleId: a.ruleId, by: (isModelRule(a) ? 'model' : 'code') as 'code' | 'model' };
    });
    const rules = ruleRows(chains, this.ruleInfo(topics), nowMs, extraActive);
    const curFrom = nowMs - METRIC_DAYS * DAY_MS, prevFrom = curFrom - METRIC_DAYS * DAY_MS;
    const byRuntime = new Map<string, { injected: Set<string>; delivered: Set<string> }>();
    for (const l of lines) if (l.t === 'inject' && l.kind === 'first') (byRuntime.get(l.rt) ?? byRuntime.set(l.rt, { injected: new Set(), delivered: new Set() }).get(l.rt)!).injected.add(l.s);
    for (const l of lines) if (l.t === 'lookup' || (l.t === 'inject' && (l.kind === 'scene' || l.kind === 'supplement'))) for (const r of byRuntime.values()) if (r.injected.has(l.s)) r.delivered.add(l.s);
    const review = this.reviewState();
    const tRows = topicRows(topics, lines, p => this.opts.resolveLookupId?.(p), nowMs);
    const value: HarnessOverview = {
      generatedAt: new Date(nowMs).toISOString(),
      since: this.ledger.since(),
      backfilledUntil: this.backfilledUntil(),
      attention: [...attentionItems({ topics, lines, rules, topicRows: tRows, pending: state?.pending ?? { conflicts: 0, pendingScopes: 0, newest: '' }, nowMs, samplingEnabled: this.opts.samplingEnabled?.() ?? false }), ...this.alignmentAttention(unavailable)],
      unavailable,
      metrics: { days: METRIC_DAYS, current: windowMetrics(lines, chains, curFrom, nowMs + 1), previous: windowMetrics(lines, chains, prevFrom, curFrom) },
      runtimes: [...byRuntime].map(([runtime, r]) => ({ runtime, injectedSessions: r.injected.size, deliveredSessions: r.delivered.size, deliveryRate: r.injected.size ? r.delivered.size / r.injected.size : null })).sort((a, b) => b.injectedSessions - a.injectedSessions),
      rules,
      topics: tRows,
      review: { lastRunAt: review.lastRunAt, nextRunAt: nextReviewAt(new Date(nowMs)).toISOString(), soft: softConstraintSignal(lines, topics, nowMs) },
      sampling: this.samplingSummary(topics, nowMs)
    };
    this.cache = { at: nowMs, value };
    return value;
  }

  private alignmentAttention(unavailable: string[]): AttentionItem[] {
    if (!this.opts.alignmentAttention) return [];
    try { return this.opts.alignmentAttention(); } catch { unavailable.push('记忆对齐'); return []; }
  }

  /** 逐轮台账（新的在前）。 */
  turns(filter: { sessionId?: string; topicId?: string; ruleId?: string; limit?: number } = {}): { total: number; items: TurnRecord[] } {
    const all = turnRecords(this.ledger.read(), filter);
    return { total: all.length, items: all.slice(0, Math.max(1, Math.min(200, filter.limit ?? 50))) };
  }

  /** 回填标记里记的时间界限：这之前的行是回填的。 */
  private backfilledUntil(): string | null {
    try { const until = (JSON.parse(readFileSync(join(this.ledger.dir, 'backfill.json'), 'utf8')) as { until?: unknown }).until; return typeof until === 'string' && Number.isFinite(Date.parse(until)) ? until : null; } catch { return null; }
  }

  /** 一条规则的逐轮记录（新的在前）：只列检查过的轮次，带会话标题、补救链结局和「判错了」标记。 */
  ruleTurns(filter: { topicId?: string; ruleId?: string; result?: string; offset?: number; limit?: number }): { rule: RuleRow; result: RuleTurnResult; total: number; items: Array<RuleTurnRow & { title?: string }> } {
    const { topicId, ruleId } = filter;
    if (!topicId || !ruleId) throw new MemoryHarnessError('invalid-input', '需要记忆和规则');
    const result: RuleTurnResult = filter.result === 'fail' || filter.result === 'corrected' || filter.result === 'exhausted' ? filter.result : 'all';
    const rule = this.overview().rules.find(r => r.topicId === topicId && r.ruleId === ruleId);
    if (!rule) throw new MemoryHarnessError('not-found', '这条规则还没有检查记录');
    const lines = this.ledger.read();
    const all = ruleTurnRows(lines, buildChains(lines, this.now().getTime()), { topicId, ruleId, result });
    const offset = Math.max(0, Math.floor(filter.offset ?? 0)), limit = Math.max(1, Math.min(100, Math.floor(filter.limit ?? 30)));
    const titles = new Map<string, string | undefined>();
    const titleOf = (id: string): string | undefined => {
      if (!titles.has(id)) { let t: string | undefined; try { t = this.opts.sessionTitle?.(id)?.trim() || undefined; } catch { /* 标题读不到就显示编号 */ } titles.set(id, t); }
      return titles.get(id);
    };
    return { rule, result, total: all.length, items: all.slice(offset, offset + limit).map(r => { const title = titleOf(r.sessionId); return title ? { ...r, title } : r; }) };
  }

  /** 对账：台账汇总出的每条规则通过 / 不通过数，和旧的累计计数差多少。 */
  reconcile(): Array<{ topicId: string; topic: string; ledger: { pass: number; fail: number }; legacy: { pass: number; fail: number }; diff: { pass: number; fail: number } }> {
    const legacy = this.opts.legacyEnforcement?.() ?? {};
    const mine = new Map<string, { pass: number; fail: number; topic: string }>();
    for (const r of this.overview({ fresh: true }).rules) { const cur = mine.get(r.topicId) ?? { pass: 0, fail: 0, topic: r.topic }; mine.set(r.topicId, { pass: cur.pass + r.pass, fail: cur.fail + r.fail, topic: r.topic }); }
    return [...new Set([...Object.keys(legacy), ...mine.keys()])].sort().map(topicId => {
      const l = mine.get(topicId) ?? { pass: 0, fail: 0, topic: topicId }, o = legacy[topicId] ?? { pass: 0, fail: 0 };
      return { topicId, topic: l.topic, ledger: { pass: l.pass, fail: l.fail }, legacy: { pass: o.pass, fail: o.fail }, diff: { pass: l.pass - o.pass, fail: l.fail - o.fail } };
    });
  }

  /* ------------------------------ 每周数据复看 ------------------------------ */

  private get reviewFile(): string { return join(this.ledger.dir, 'review.json'); }
  private reviewState(): ReviewState {
    try { if (existsSync(this.reviewFile)) { const raw = JSON.parse(readFileSync(this.reviewFile, 'utf8')) as Partial<ReviewState>; return { lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : null, seen: raw.seen && typeof raw.seen === 'object' ? raw.seen : {} }; } } catch { /* 坏文件当没有 */ }
    return { lastRunAt: null, seen: {} };
  }

  /**
   * 每周数据复看：只读台账、不调模型。把这次新出现的待拍板项（以前没提醒过的）汇成一条通知；没有新的就静默。
   * 同一项只提醒一次：重提次数变多、误报又多了一次，键会变，才会再提醒。
   */
  review(): { at: string; attention: number; fresh: AttentionItem[]; notified: boolean } {
    this.autoDemoteNoisyRules();
    const at = this.now().toISOString();
    const overview = this.overview({ fresh: true });
    const state = this.reviewState();
    const fresh = overview.attention.filter(a => !state.seen[a.key]);
    let notified = false;
    if (fresh.length) {
      const names = fresh.slice(0, 3).map(a => `「${a.title}」`).join('、');
      try {
        this.opts.notify?.({
          id: `memory-harness-review:${beijingDateKey(at)}:${fresh.length}`,
          app: '平台记忆', scene: 'memory-pending',
          title: `记忆 harness 有 ${fresh.length} 项新的待你拍板`,
          body: `${names}${fresh.length > 3 ? ` 等 ${fresh.length} 项` : ''}。到「设置 · 记忆 harness」里看数据再决定。`,
          href: '#/settings/memoryharness', at
        });
        notified = !!this.opts.notify;
      } catch (e) { this.opts.log?.(`每周复看通知写入失败：${(e as Error).message}`); }
    }
    const seen = { ...state.seen };
    for (const a of overview.attention) seen[a.key] ??= at;
    const kept = Object.fromEntries(Object.entries(seen).sort((a, b) => b[1].localeCompare(a[1])).slice(0, SEEN_KEEP));
    try { mkdirSync(this.ledger.dir, { recursive: true, mode: 0o700 }); atomicWrite(this.reviewFile, JSON.stringify({ lastRunAt: at, seen: kept } satisfies ReviewState)); } catch (e) { this.opts.log?.(`每周复看状态写入失败：${(e as Error).message}`); }
    this.cache = undefined;
    return { at, attention: overview.attention.length, fresh, notified };
  }

  /* ------------------------------ 软约束遵守度抽样 ------------------------------ */

  samplingSummary(topics = this.opts.topics(), nowMs = this.now().getTime()): SamplingSummary {
    return summarizeSampling(readSamplingRecords(this.ledger.dir), topics, { enabled: this.opts.samplingEnabled?.() ?? false, nowMs });
  }

  setSamplingEnabled(enabled: unknown): { enabled: boolean } {
    if (typeof enabled !== 'boolean') throw new MemoryHarnessError('invalid-input', 'enabled 需为布尔值');
    if (!this.opts.setSamplingEnabled) throw new MemoryHarnessError('not-found', '当前服务未启用软约束抽样开关');
    const next = this.opts.setSamplingEnabled(enabled);
    this.cache = undefined;
    return { enabled: next };
  }

  /**
   * 跑一批软约束遵守度抽样：只统计不打回，每日最多 SAMPLING_DAILY_LIMIT（20）轮；
   * 开关默认关，未开启时除非 force=true 直接跳过。
   */
  async runSampling(opts: { force?: boolean; limit?: number } = {}): Promise<{ ran: boolean; sampled: number; failed: number; remaining: number; skippedReason?: string }> {
    const enabled = this.opts.samplingEnabled?.() ?? false;
    if (!enabled && !opts.force) return { ran: false, sampled: 0, failed: 0, remaining: SAMPLING_DAILY_LIMIT, skippedReason: 'disabled' };
    if (!this.opts.samplingPort || !this.opts.turnContent) return { ran: false, sampled: 0, failed: 0, remaining: SAMPLING_DAILY_LIMIT, skippedReason: 'unavailable' };
    if (this.samplingRunning) return { ran: false, sampled: 0, failed: 0, remaining: 0, skippedReason: 'busy' };
    this.samplingRunning = true;
    try {
      const now = this.now(), day = beijingDateKey(now);
      const existing = readSamplingRecords(this.ledger.dir);
      const todayCount = existing.filter(r => r.day === day).length;
      const remaining = Math.max(0, SAMPLING_DAILY_LIMIT - todayCount);
      if (remaining <= 0) return { ran: false, sampled: 0, failed: 0, remaining: 0, skippedReason: 'daily-limit' };
      const cap = Math.min(remaining, Math.max(1, Math.floor(opts.limit ?? remaining)));
      const sampledKeys = new Set(existing.map(r => `${r.s}|${r.turn}`));
      const candidates = selectSamplingCandidates(this.ledger.read(), this.opts.topics(), sampledKeys, cap);
      let sampled = 0, failed = 0;
      for (const c of candidates) {
        let content: { userPrompt: string; assistantReply: string } | null = null;
        try { content = this.opts.turnContent(c.sessionId, c.turnNo); } catch { content = null; }
        if (!content || !content.assistantReply.trim()) continue;
        const judged = await judgeSoftTurn(this.opts.samplingPort, { userPrompt: content.userPrompt, assistantReply: content.assistantReply, topics: c.topics });
        if (!judged.ok) { failed++; continue; }
        appendSamplingRecord(this.ledger.dir, { at: this.now().toISOString(), day, s: c.sessionId, turn: c.turnNo, rt: c.runtime, items: judged.items });
        sampled++;
      }
      if (sampled > 0) this.cache = undefined;
      return { ran: true, sampled, failed, remaining: Math.max(0, remaining - sampled) };
    } finally {
      this.samplingRunning = false;
    }
  }

  /** 每周一北京时间 09:00 复看一次；每日 04:00 软约束抽样（默认关闭，开启后才执行）；登记进平台定时任务清单（自动出现在 Agent 日历里）。 */
  startScheduler(): () => void {
    registerPlatformScheduledTask({ id: 'memory-harness-review', app: '平台', scene: '记忆', name: '记忆 harness 每周数据复看', schedule: `RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=${REVIEW_HOUR};BYMINUTE=0;BYSECOND=0`, description: '只读轮次台账、不调模型：把新出现的待拍板项（被重提的记忆、误报偏高的规则、观察期满可转正、软约束是否成了主要问题）汇成一条通知；没有新的就不打扰。', source: 'apps/web/src/memory/harness/service.ts' });
    registerPlatformScheduledTask({ id: 'memory-soft-sampling', app: '平台', scene: '记忆', name: '记忆 harness 软约束遵守度抽样', schedule: dailyBeijingSchedule(4, 0), description: '默认关闭，由用户手动开启后每天从台账抽不超过 20 轮评估软约束遵守情况，只统计不打回。', source: 'apps/web/src/memory/harness/service.ts', enabled: () => this.opts.samplingEnabled?.() === true });
    const schedule = (): void => {
      if (this.stopped) return;
      const wait = nextReviewAt(this.now()).getTime() - this.now().getTime();
      // setTimeout 的上限约 24.8 天，一周以内不会溢出；仍然封顶，避免时钟异常时一次睡过头
      this.timer = setTimeout(() => { try { if (!this.stopped) this.review(); } catch (e) { this.opts.log?.(`每周复看失败：${(e as Error).message}`); } schedule(); }, Math.max(1_000, Math.min(wait, 7 * DAY_MS)));
      this.timer.unref?.();
    };
    const scheduleSampling = (): void => {
      if (this.stopped) return;
      const wait = nextBeijingRunAt(this.now(), 4, 0).getTime() - this.now().getTime();
      this.samplingTimer = setTimeout(() => { void this.runSampling().catch(e => this.opts.log?.(`软约束抽样失败：${(e as Error).message}`)).finally(() => scheduleSampling()); }, Math.max(1_000, Math.min(wait, 2 * DAY_MS)));
      this.samplingTimer.unref?.();
    };
    schedule();
    scheduleSampling();
    return () => this.stop();
  }
  stop(): void { this.stopped = true; clearTimeout(this.timer); clearTimeout(this.samplingTimer); this.ledger.flush(); }

  /* ------------------------------ 历史回填 ------------------------------ */

  /**
   * 把上线前的回合从会话事件回填进台账（只跑一次，做完写标记）。
   * 一个会话一批，批与批之间让出事件循环；回填的行带 bf 标记，时间用事件当时的时间。
   * 回填不到的（事件已清理、注入文字里认不出条目）不编造，统计在 report 里。
   */
  async backfill(source: BackfillSource, opts: { force?: boolean; untilMs?: number } = {}): Promise<BackfillReport> {
    const marker = join(this.ledger.dir, 'backfill.json');
    if (!opts.force && existsSync(marker)) { try { return { ...(JSON.parse(readFileSync(marker, 'utf8')) as BackfillReport), skipped: true }; } catch { /* 标记坏了就重跑 */ } }
    const existing = this.ledger.read();
    const firstLive = existing.find(l => !l.bf)?.at;
    const until = opts.untilMs ?? (firstLive ? Date.parse(firstLive) : this.now().getTime());
    const have = new Set(existing.filter(l => l.bf).map(l => `${l.t}|${l.s}|${'turn' in l ? l.turn : ''}|${l.at}`));
    const topics = this.opts.topics();
    const report: BackfillReport = { at: this.now().toISOString(), sessions: 0, lines: 0, injects: 0, lookups: 0, checks: 0, unreadable: 0, until: new Date(until).toISOString() };
    for (const session of source.sessions()) {
      let events: readonly BackfillEvent[];
      try { events = source.events(session.id); } catch { report.unreadable++; continue; }
      const lines = backfillLines(session, events, topics, until).filter(l => !have.has(`${l.t}|${l.s}|${'turn' in l ? l.turn : ''}|${l.at}`));
      if (lines.length) {
        report.sessions++;
        for (const l of lines) { this.ledger.append(l); report.lines++; if (l.t === 'inject') report.injects++; else if (l.t === 'lookup') report.lookups++; else if (l.t === 'check') report.checks++; }
        this.ledger.flush();
      }
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    this.cache = undefined;
    this.syncRepeats();
    try { mkdirSync(this.ledger.dir, { recursive: true, mode: 0o700 }); atomicWrite(marker, JSON.stringify(report)); } catch { /* 标记写不了下次会重跑，重跑按键去重 */ }
    return report;
  }
}

/* ------------------------------ 回填：会话事件 → 台账行 ------------------------------ */

export interface BackfillEvent {
  key: string; kind: string; turnNo?: number; recordedAt?: string; at?: string; text?: string;
  injection?: { label?: string; text?: string; count?: number; onDemand?: number; rules?: Array<{ topicId: string; ruleId: string }> };
  enforcement?: { phase: 'passed' | 'failed' | 'exhausted' | 'skipped'; attempt: number; rules: Array<{ topicId: string; ruleId: string; problem?: string; note?: string }> };
  lookup?: { kinds: LedgerLookupKind[]; ids?: string[]; query?: string };
}
export interface BackfillSource {
  sessions(): Iterable<{ id: string; runtime: string }>;
  events(sessionId: string): readonly BackfillEvent[];
}
export interface BackfillReport { at: string; sessions: number; lines: number; injects: number; lookups: number; checks: number; unreadable: number; until: string; skipped?: boolean }

const timeOf = (e: BackfillEvent): string | undefined => e.recordedAt ?? e.at;

/**
 * 一个会话的历史事件 → 台账行。纯函数。
 * - 注入：`platform-memory:N` 通知；条目编号从注入文字里按陈述原文认（陈述后来改过的认不出，不编造）。
 * - 检查：`memory-enforce*` 通知；旧事件没有记补救链起点，同一会话里连续的打回按 attempt 归成一条链。
 * - 查阅：调用方已识别好的 lookup。
 */
export function backfillLines(session: { id: string; runtime: string }, events: readonly BackfillEvent[], topics: readonly Topic[], untilMs: number): LedgerLine[] {
  const out: LedgerLine[] = [];
  let chainStart: number | undefined;
  for (const e of events) {
    const at = timeOf(e);
    if (!at || !(Date.parse(at) < untilMs)) continue;
    const turn = e.turnNo ?? 1;
    if (e.kind === 'notice' && e.key.startsWith('platform-memory:') && e.injection?.text) {
      const text = e.injection.text;
      const ids = topics.filter(t => t.tier !== 'material' && t.statement.length >= 6 && text.includes(t.statement)).map(t => t.id);
      const scene = (e.injection.label ?? '').includes('场景补载');
      out.push({ t: 'inject', at, s: session.id, bf: true, turn, rt: session.runtime, kind: scene ? 'scene' : 'first', ids, ...(e.injection.onDemand !== undefined ? { onDemand: e.injection.onDemand } : {}), ...(e.injection.rules?.length ? { rules: e.injection.rules.map(r => r.ruleId) } : {}) });
    } else if (e.kind === 'notice' && e.key.startsWith('memory-enforce') && e.enforcement) {
      const { phase, attempt, rules } = e.enforcement;
      // 同一条补救链上的几次检查 attempt 递增；attempt 回到 0 就是新的一条链
      if (attempt === 0) chainStart = turn; else chainStart ??= turn;
      const o: CheckResult['o'] = phase === 'passed' ? 'pass' : phase === 'skipped' ? 'skip' : 'fail';
      out.push({ t: 'check', at, s: session.id, bf: true, turn, rt: session.runtime, since: chainStart, attempt, action: phase === 'failed' ? 'feedback' : phase === 'exhausted' ? 'exhausted' : phase === 'passed' ? 'pass' : 'none', results: rules.map(r => ({ topicId: r.topicId, ruleId: r.ruleId, by: enforcementRule(r.ruleId) ? 'code' as const : 'model' as const, o, ...(r.problem ?? r.note ? { note: (r.problem ?? r.note)! } : {}) })) });
    } else if (e.lookup) {
      out.push({ t: 'lookup', at, s: session.id, bf: true, turn, rt: session.runtime, kinds: e.lookup.kinds, ...(e.lookup.ids?.length ? { ids: e.lookup.ids } : {}), ...(e.lookup.query ? { query: e.lookup.query } : {}) });
    }
  }
  return out;
}
