/**
 * 记忆对齐服务（docs/requirements/memory-alignment，用户 2026-12-18 确认）：
 * 每晚读平台与各 runtime 的记忆 → 规则筛查 + 模型判定 → 冲突以平台为准交给 runtime 自己的会话去改 → 下一轮核对。
 * 平台不直接写任何 runtime 的记忆库；模型花费与会话名额计入自愈的每日预算；结果进自愈日报。
 */
import { randomBytes } from 'node:crypto';
import type { ModelInvocationPort } from '@pi-agent/model-port';
import { beijingDateKey, nextBeijingRunAt } from '../../platform-time.js';
import { dailyBeijingSchedule, registerPlatformScheduledTask } from '../../platform-scheduled-tasks.js';
import type { ServiceNoticeInput } from '../../service-notifications.js';
import type { Topic } from '../public/pipeline/types.js';
import { derive, fixQueue, reconcile, unjudged } from './engine.js';
import { estimate, judgeMissing, judgePairs, missingKey, pairKey } from './judge.js';
import { candidates, type Candidates } from './match.js';
import { codexCorrectionText, fixPrompt, parseVerdicts, verifyPrompt } from './prompts.js';
import { ruleHits } from './rules.js';
import { platformStatements } from './sources.js';
import { AlignStore } from './store.js';
import { MAX_FIX_ATTEMPTS, MAX_ITEMS_PER_SESSION, RUNTIME_LABEL, type AlignEstimate, type AlignFinding, type AlignRun, type AlignRuntime, type AlignState, type RuntimeStatement } from './types.js';

export const ALIGN_HOUR = 4;
export const ALIGN_MINUTE = 30;
const PLAN_TTL_MS = 7 * 86_400_000;
const VERIFY_CAP = 10;
/** 没接预算时（测试 / 本机脚本）一轮最多调多少次模型 */
const DEFAULT_MAX_CALLS = 200;
const PAIR_KEEP_MS = 30 * 86_400_000;

export class AlignmentError extends Error { constructor(readonly code: 'invalid-input' | 'not-found' | 'busy' | 'unavailable', message: string) { super(message); } }

export interface RuntimeRead { statements: RuntimeStatement[]; observed: AlignRuntime[]; unavailable: string[] }

export interface PlatformWriter {
  /** 按你确认的新说法改平台条目的陈述（人工决定，流水线不再改写） */
  alignStatement(topicId: string, statement: string, note: string): void;
  /** 补一条平台条目（你的确认就是原话） */
  addTopic(input: { statement: string; project: string | null; evidence: string; key: string }): { topicId: string };
  /** 合并两条重复的平台条目 */
  mergeDuplicate(keepId: string, dropId: string): void;
}

export interface AlignmentOptions {
  /** 记忆数据目录（memory-public） */
  root: string;
  topics: () => Topic[];
  readRuntime: () => Promise<RuntimeRead>;
  port?: ModelInvocationPort;
  /** 自愈的每日预算：还剩多少钱 / 会话名额；不给就不限（只按默认调用上限） */
  budget?: () => { usdLeft: number; sessionsLeft: number } | null;
  /** 记一笔模型花费进自愈预算 */
  spend?: (usd: number) => void;
  /** 开会话：runtime 给定就只用这个 runtime；null = 按平台优先级择优（核查会话） */
  launch?: (input: { runtime: AlignRuntime | null; title: string; prompt: string; key: string }) => Promise<{ sessionId: string; runtime?: string }>;
  sessionActive?: (sessionId: string) => boolean;
  /** 读核查会话写在工作目录里的结论文件；没有返回 null */
  readVerdicts?: (sessionId: string) => unknown;
  platform?: PlatformWriter;
  notify?: (notice: ServiceNoticeInput) => void;
  isServing?: () => Promise<boolean>;
  /** 状态写盘后（一轮跑完 / 你的裁决）：让记忆 harness 的「待你处理」立即重算 */
  onChange?: () => void;
  now?: () => Date;
  log?: (message: string) => void;
}

export interface AlignAttention { key: string; kind: string; title: string; detail: string; findingId?: string; at?: string; count?: number }

export interface AlignmentView {
  bootstrapped: boolean;
  running: boolean;
  plan: AlignState['plan'] | null;
  lastRun: AlignRun | null;
  nextRunAt: string;
  counts: Record<string, number>;
  findings: AlignFinding[];
}

const ACTIVE_STATUSES = new Set(['open', 'fixing', 'decide', 'verify', 'verifying', 'failed']);

export class MemoryAlignmentService {
  readonly store: AlignStore;
  private running: Promise<AlignRun> | null = null;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private readonly now: () => Date;

  constructor(private readonly opts: AlignmentOptions) {
    this.store = new AlignStore(opts.root);
    this.now = opts.now ?? (() => new Date());
  }

  isRunning(): boolean { return this.running !== null; }

  /** 跑一轮；首次全量没确认（confirm 对不上预估的 token）时只出预估。 */
  run(trigger: AlignRun['trigger'] = 'manual', opts: { confirm?: string } = {}): Promise<AlignRun> {
    if (this.running) return this.running;
    this.running = this.runOnce(trigger, opts).finally(() => { this.running = null; });
    return this.running;
  }

  private async runOnce(trigger: AlignRun['trigger'], opts: { confirm?: string }): Promise<AlignRun> {
    const started = this.now();
    const run: AlignRun = { at: started.toISOString(), durationMs: 0, trigger, statements: {}, unavailable: [], judged: 0, calls: 0, costUsd: 0, deferred: 0, found: 0, resolved: 0, recurred: 0, sessions: 0, error: null };
    const state = this.store.read();
    try {
      const platform = platformStatements(this.opts.topics());
      const rt = await this.opts.readRuntime();
      run.unavailable = rt.unavailable;
      for (const s of rt.statements) run.statements[s.runtime] = (run.statements[s.runtime] ?? 0) + 1;
      const hits = ruleHits(platform, rt.statements);
      const cand = candidates(platform, rt.statements);
      const pairsTodo = unjudged(cand, state.pairs);
      const missingTodo = uniqueMissing(cand, state);
      const est = estimate(pairsTodo, missingTodo, started, ALIGN_ESTIMATED_SESSIONS(rt.observed));

      const confirmed = !!opts.confirm && state.plan?.token === opts.confirm && Date.parse(state.plan.expiresAt) > started.getTime();
      if (!state.bootstrapped && !confirmed) {
        // 第一次全量扫描：只出预估，等你确认
        const token = randomBytes(9).toString('base64url');
        state.plan = { token, estimate: est, at: run.at, expiresAt: new Date(started.getTime() + PLAN_TTL_MS).toISOString() };
        run.planned = est;
        this.notifyPlan(est);
        return this.finish(state, run, started);
      }
      if (confirmed) { state.bootstrapped = true; delete state.plan; }

      // 模型判定（预算内能判多少判多少，剩下的排到明天）
      if (this.opts.port && (pairsTodo.length || missingTodo.length)) {
        const maxCalls = this.callAllowance(est);
        const leftUsd = () => this.opts.budget?.()?.usdLeft ?? Infinity;
        const pr = await judgePairs(this.opts.port, pairsTodo, this.now, { maxCalls, leftUsd });
        for (const [k, v] of pr.verdicts) state.pairs[k] = v;
        const left = Math.max(0, maxCalls - pr.calls);
        const mr = left ? await judgeMissing(this.opts.port, missingTodo, this.now, { maxCalls: left, leftUsd: () => leftUsd() - pr.costUsd }) : { verdicts: new Map(), calls: 0, costUsd: 0, failures: 0 };
        for (const [k, v] of mr.verdicts) state.missing[k] = v;
        run.calls = pr.calls + mr.calls;
        run.costUsd = Math.round((pr.costUsd + mr.costUsd) * 1e6) / 1e6;
        run.judged = pr.verdicts.size + mr.verdicts.size;
        run.deferred = pairsTodo.length + missingTodo.length - run.judged;
        if (run.costUsd > 0) try { this.opts.spend?.(run.costUsd); } catch (e) { this.opts.log?.(`记忆对齐记预算失败：${(e as Error).message}`); }
      } else run.deferred = pairsTodo.length + missingTodo.length;

      // 判定 → 对账
      const d = derive({ hits, cand, pairs: state.pairs, missing: state.missing, known: state.findings });
      const rec = reconcile({ stored: state.findings, current: d.current, observed: new Set(rt.observed), pendingUnits: d.pendingUnits, pendingTopics: d.pendingTopics, sessionActive: id => this.sessionActive(id), now: started });
      state.findings = rec.findings;
      run.found = rec.found; run.resolved = rec.resolved; run.recurred = rec.recurred;
      this.applyVerdicts(state);
      prunePairs(state, cand, started);

      // 交给 runtime 自己改：每个 runtime 每晚最多 1 个修正会话；runtime 之间的事实冲突开 1 个核查会话
      run.sessions = await this.dispatch(state, rt.observed);
    } catch (e) {
      run.error = (e as Error).message || String(e);
      this.opts.log?.(`记忆对齐失败：${run.error}`);
    }
    return this.finish(state, run, started);
  }

  private finish(state: AlignState, run: AlignRun, started: Date): AlignRun {
    run.durationMs = this.now().getTime() - started.getTime();
    state.runs.push(run);
    try { this.store.write(state, this.now()); } catch (e) { this.opts.log?.(`记忆对齐状态写入失败：${(e as Error).message}`); run.error ??= '状态写入失败'; }
    this.changed();
    return run;
  }

  private sessionActive(id: string): boolean { try { return this.opts.sessionActive?.(id) ?? false; } catch { return false; } }

  /** 预算换算成这一轮最多调几次模型。 */
  private callAllowance(est: AlignEstimate): number {
    const b = this.opts.budget?.();
    if (!b) return DEFAULT_MAX_CALLS;
    if (b.usdLeft <= 0) return 0;
    const perCall = est.calls ? est.usd / est.calls : 0;
    return perCall > 0 ? Math.min(DEFAULT_MAX_CALLS, Math.floor(b.usdLeft / perCall)) : DEFAULT_MAX_CALLS;
  }

  /** 核查会话结束后读它写的结论：判出正确事实的转成「待修正」，判不出的交你决定。 */
  private applyVerdicts(state: AlignState): void {
    const bySession = new Map<string, AlignFinding[]>();
    for (const f of Object.values(state.findings)) {
      if (f.status !== 'verifying') continue;
      const last = [...f.attempts].reverse().find(a => a.purpose === 'verify');
      if (!last || this.sessionActive(last.sessionId)) continue;
      (bySession.get(last.sessionId) ?? bySession.set(last.sessionId, []).get(last.sessionId)!).push(f);
    }
    for (const [sessionId, list] of bySession) {
      let verdicts: ReturnType<typeof parseVerdicts> = [];
      try { verdicts = parseVerdicts(this.opts.readVerdicts?.(sessionId) ?? null); } catch { verdicts = []; }
      for (const f of list) {
        const v = verdicts.find(x => x.id === f.id);
        const [a, b] = f.items;
        if (!v || v.correct === 'unsure' || !a || !b) {
          f.status = 'decide';
          f.reason = `${f.reason}（核查会话没判出哪边对）`.slice(0, 160);
          f.suggest = Date.parse(b?.at ?? '') > Date.parse(a?.at ?? '') ? 'b' : 'a';
          continue;
        }
        const losers = v.correct === 'a' ? [b] : v.correct === 'b' ? [a] : [a, b];
        const winner = v.correct === 'a' ? a : v.correct === 'b' ? b : null;
        f.truth = { source: 'repo', statement: v.fact || winner!.text, ...(v.evidence ? { evidence: v.evidence } : {}) };
        f.fixUnits = losers.map(x => `${x.runtime}:${x.unit}`);
        f.items = losers;
        f.status = 'open';
      }
    }
  }

  private async dispatch(state: AlignState, observed: readonly AlignRuntime[]): Promise<number> {
    if (!this.opts.launch) return 0;
    let opened = 0;
    const budgetLeft = (): number => { const b = this.opts.budget?.(); return b ? (b.usdLeft > 0 ? b.sessionsLeft : 0) : Number.POSITIVE_INFINITY; };
    const date = beijingDateKey(this.now());
    const queue = fixQueue(state.findings, MAX_ITEMS_PER_SESSION);
    for (const [runtime, list] of queue) {
      if (!observed.includes(runtime) || budgetLeft() - opened <= 0) continue;
      const items = list.map(f => ({ ...f, items: f.items.filter(i => i.runtime === runtime) }));
      const attempt = Math.max(1, ...list.map(f => f.attempts.filter(a => a.purpose === 'fix').length + 1));
      try {
        const r = await this.opts.launch({ runtime, title: `记忆对齐：修正 ${RUNTIME_LABEL[runtime]} 的私有记忆`, prompt: fixPrompt(runtime, items, attempt), key: `memory-align-fix-${runtime}-${date}` });
        const at = this.now().toISOString();
        for (const f of list) { const live = state.findings[f.id]!; live.status = 'fixing'; live.attempts = [...live.attempts, { sessionId: r.sessionId, runtime, at, purpose: 'fix' }]; }
        state.sessions.push({ at, sessionId: r.sessionId, runtime, purpose: 'fix' });
        opened++;
      } catch (e) { this.opts.log?.(`记忆对齐开 ${runtime} 修正会话失败：${(e as Error).message}`); }
    }
    const verify = Object.values(state.findings).filter(f => f.status === 'verify').sort((a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt)).slice(0, VERIFY_CAP);
    if (verify.length && budgetLeft() - opened > 0) {
      try {
        const r = await this.opts.launch({ runtime: null, title: '记忆对齐：核查 runtime 之间的事实分歧', prompt: verifyPrompt(verify), key: `memory-align-verify-${date}` });
        const at = this.now().toISOString();
        const rtKind = (r.runtime ?? 'pi') as AlignRuntime;
        for (const f of verify) { const live = state.findings[f.id]!; live.status = 'verifying'; live.attempts = [...live.attempts, { sessionId: r.sessionId, runtime: rtKind, at, purpose: 'verify' }]; }
        state.sessions.push({ at, sessionId: r.sessionId, runtime: rtKind, purpose: 'verify' });
        opened++;
      } catch (e) { this.opts.log?.(`记忆对齐开核查会话失败：${(e as Error).message}`); }
    }
    return opened;
  }

  private notifyPlan(est: AlignEstimate): void {
    try {
      this.opts.notify?.({
        id: `memory-align-plan:${beijingDateKey(this.now())}`, app: '平台记忆', scene: 'memory-pending',
        title: '记忆对齐首次扫描等你确认',
        body: `预计 ${est.pairs} 组比对、${est.calls} 次模型调用、约 $${est.usd.toFixed(2)}，之后会开最多 ${est.sessions} 个修正会话。确认后才跑，之后每晚只判新变化。`,
        href: '#/settings/memoryharness/todos'
      });
    } catch (e) { this.opts.log?.(`记忆对齐预估通知失败：${(e as Error).message}`); }
  }

  /* ------------------------------ 你的裁决 ------------------------------ */

  decide(id: string, choice: string, input: { statement?: unknown } = {}): AlignFinding {
    if (this.running) throw new AlignmentError('busy', '记忆对齐正在运行，稍后再试');
    const state = this.store.read();
    const f = state.findings[id];
    if (!f) throw new AlignmentError('not-found', '这条已经不在了');
    if (!ACTIVE_STATUSES.has(f.status)) throw new AlignmentError('invalid-input', '这条已经处理过了');
    const at = this.now().toISOString();
    const text = typeof input.statement === 'string' ? input.statement.trim().slice(0, 400) : '';
    const platform = this.opts.platform;
    const done = (status: AlignFinding['status'], decision: string): void => { f.status = status; f.decision = decision; f.decidedAt = at; if (status === 'resolved') f.resolvedAt = at; };
    const need = (): PlatformWriter => { if (!platform) throw new AlignmentError('unavailable', '平台记忆暂时不可写'); return platform; };
    if (choice === 'dismiss' || choice === 'keep') { done('dismissed', choice); }
    else if (f.kind === 'user-newer' && choice === 'platform') { f.kind = 'conflict'; done('open', 'platform'); }
    else if (f.kind === 'user-newer' && choice === 'runtime') {
      const topicId = f.platform?.[0]?.topicId;
      if (!topicId) throw new AlignmentError('invalid-input', '找不到对应的平台条目');
      need().alignStatement(topicId, text || f.items[0]!.text, `记忆对齐：你确认按 ${RUNTIME_LABEL[f.items[0]!.runtime]} 记的新说法更新`);
      done('resolved', 'runtime');
    } else if (f.kind === 'platform-missing' && choice === 'adopt') {
      const item = f.items[0]!;
      need().addTopic({ statement: text || item.text, project: item.project, evidence: `记忆对齐：你确认这是你的要求（${RUNTIME_LABEL[item.runtime]} 记忆：${item.text.slice(0, 120)}）`, key: f.id });
      done('resolved', 'adopt');
    } else if (f.kind === 'runtime-conflict' && (choice === 'a' || choice === 'b' || choice === 'custom')) {
      const pick = choice === 'a' ? f.items[0] : choice === 'b' ? f.items[1] : null;
      const statement = choice === 'custom' ? text : (text || pick?.text || '');
      if (!statement) throw new AlignmentError('invalid-input', '写一句以哪个说法为准');
      // 先升到平台：补进平台记忆，下一轮各家按平台对齐（runtime 之间不互相改）
      need().addTopic({ statement, project: f.items.find(i => i.project)?.project ?? null, evidence: `记忆对齐：你裁决 runtime 之间的分歧（${f.items.map(i => RUNTIME_LABEL[i.runtime]).join(' / ')}）`, key: f.id });
      done('resolved', choice);
    } else if (f.kind === 'platform-duplicate' && choice === 'merge') {
      const [a, b] = f.platform ?? [];
      if (!a || !b) throw new AlignmentError('invalid-input', '找不到要合并的两条');
      need().mergeDuplicate(a.topicId, b.topicId);
      done('resolved', 'merge');
    } else if (f.status === 'failed' && choice === 'retry') {
      f.attempts = f.attempts.filter(x => x.purpose !== 'fix');
      done('open', 'retry');
    } else throw new AlignmentError('invalid-input', '这个选项不适用于这条');
    this.store.write(state, this.now());
    this.changed();
    return f;
  }

  private changed(): void { try { this.opts.onChange?.(); } catch { /* 只影响页面刷新 */ } }

  /** 首次全量扫描确认：带上预估的 token 后台跑一轮。 */
  confirm(token: unknown): { started: boolean } {
    const state = this.store.read();
    if (typeof token !== 'string' || !state.plan || state.plan.token !== token) throw new AlignmentError('invalid-input', '预估已过期，刷新后重新确认');
    if (Date.parse(state.plan.expiresAt) <= this.now().getTime()) throw new AlignmentError('invalid-input', '预估已过期，刷新后重新确认');
    void this.run('manual', { confirm: token }).catch(e => this.opts.log?.(`记忆对齐运行失败：${(e as Error).message}`));
    return { started: true };
  }

  /* ------------------------------ 给页面、日报、注入用的只读视图 ------------------------------ */

  view(): AlignmentView {
    const state = this.store.read();
    const findings = Object.values(state.findings).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
    const counts: Record<string, number> = {};
    for (const f of findings) counts[f.status] = (counts[f.status] ?? 0) + 1;
    return { bootstrapped: state.bootstrapped, running: this.isRunning(), plan: state.plan ?? null, lastRun: state.runs.at(-1) ?? null, nextRunAt: nextBeijingRunAt(this.now(), ALIGN_HOUR, ALIGN_MINUTE).toISOString(), counts, findings: findings.filter(f => ACTIVE_STATUSES.has(f.status)).slice(0, 200) };
  }

  /** 记忆 harness「待你处理」里的事项。 */
  attention(): AlignAttention[] {
    const state = this.store.read();
    const out: AlignAttention[] = [];
    if (!state.bootstrapped && state.plan && Date.parse(state.plan.expiresAt) > this.now().getTime()) {
      const e = state.plan.estimate;
      out.push({ key: `align-plan:${state.plan.token}`, kind: 'align-plan', title: '记忆对齐首次扫描', detail: `预计 ${e.pairs} 组比对、${e.calls} 次模型调用、约 $${e.usd.toFixed(2)}，最多 ${e.sessions} 个修正会话；确认后才跑`, at: state.plan.at });
    }
    for (const f of Object.values(state.findings)) {
      const kind = f.status === 'failed' ? 'align-failed' : f.status !== 'decide' ? null : f.kind === 'user-newer' ? 'align-newer' : f.kind === 'platform-missing' ? 'align-missing' : f.kind === 'runtime-conflict' ? 'align-runtime' : f.kind === 'platform-duplicate' ? 'align-duplicate' : null;
      if (!kind) continue;
      out.push({ key: `align:${f.id}:${f.status}`, kind, title: titleOf(f), detail: f.reason, findingId: f.id, at: f.lastSeenAt });
    }
    return out;
  }

  /** 自愈预算：某个北京日期平台开的对齐会话数。 */
  sessionsOn(date: string): Array<{ at: string }> {
    return this.store.read().sessions.filter(s => beijingDateKey(new Date(s.at)) === date).map(s => ({ at: s.at }));
  }

  /** 自愈日报里的一句：窗口里修正了几条（按 runtime）、复发几条、还有几条等你决定。 */
  reportLine(fromMs: number, toMs: number): string | undefined {
    const state = this.store.read();
    const inWin = (iso?: string): boolean => { const t = Date.parse(iso ?? ''); return t >= fromMs && t < toMs; };
    const fixed = Object.values(state.findings).filter(f => f.status === 'resolved' && inWin(f.resolvedAt) && f.attempts.some(a => a.purpose === 'fix'));
    const byRt = new Map<AlignRuntime, number>();
    for (const f of fixed) for (const rt of new Set(f.items.map(i => i.runtime))) byRt.set(rt, (byRt.get(rt) ?? 0) + 1);
    const recurred = state.runs.filter(r => inWin(r.at)).reduce((n, r) => n + r.recurred, 0);
    const decide = Object.values(state.findings).filter(f => f.status === 'decide').length;
    const failed = Object.values(state.findings).filter(f => f.status === 'failed').length;
    const parts: string[] = [];
    if (fixed.length) parts.push(`修正了 ${fixed.length} 条冲突（${[...byRt].map(([rt, n]) => `${RUNTIME_LABEL[rt]} ${n}`).join(' / ')}）`);
    if (recurred) parts.push(`${recurred} 条修过又冒出来，已重新安排`);
    if (failed) parts.push(`${failed} 条试了 ${MAX_FIX_ATTEMPTS} 次没改成`);
    if (decide) parts.push(`${decide} 条等你决定`);
    if (!state.bootstrapped && state.plan) parts.push('首次扫描等你确认');
    return parts.length ? `记忆对齐：${parts.join('，')}` : undefined;
  }

  /** Codex 新会话首轮注入的更正（没有就 null）。 */
  codexCorrection(): string | null {
    try { return codexCorrectionText(Object.values(this.store.read().findings)); } catch { return null; }
  }

  /* ------------------------------ 定时 ------------------------------ */

  startScheduler(): () => void {
    registerPlatformScheduledTask({
      id: 'memory-alignment', app: '平台', scene: '记忆', name: '记忆对齐', billing: 'deepseek', schedule: dailyBeijingSchedule(ALIGN_HOUR, ALIGN_MINUTE),
      description: '每天北京时间 04:30 比对平台记忆和 Claude / Codex / Pi 的私有记忆：规则先查、再用 DeepSeek flash 判冲突；冲突以平台为准交给该 runtime 自己的会话修正，下一轮核对。花费和会话计入自愈预算，结果进自愈日报。首次全量扫描要你确认预估后才跑。',
      source: 'apps/web/src/memory/alignment/service.ts'
    });
    const schedule = (): void => {
      if (this.stopped) return;
      const wait = nextBeijingRunAt(this.now(), ALIGN_HOUR, ALIGN_MINUTE).getTime() - this.now().getTime();
      this.timer = setTimeout(() => {
        void (async () => {
          try { if (this.opts.isServing && !(await this.opts.isServing())) return; await this.run('schedule'); }
          catch (e) { this.opts.log?.(`记忆对齐定时运行失败：${(e as Error).message}`); }
        })().finally(() => schedule());
      }, Math.max(1_000, Math.min(wait, 2 * 86_400_000)));
      this.timer.unref?.();
    };
    schedule();
    return () => this.stop();
  }
  stop(): void { this.stopped = true; clearTimeout(this.timer); }
}

/** 修正会话的估算：每个有记忆的 runtime 最多 1 个，加 1 个核查会话。 */
const ALIGN_ESTIMATED_SESSIONS = (observed: readonly AlignRuntime[]): number => observed.length + 1;

function uniqueMissing(cand: Candidates, state: AlignState) {
  const seen = new Set<string>();
  return cand.missing.filter(c => { const k = missingKey(c); if (state.missing[k] || seen.has(k)) return false; seen.add(k); return true; });
}

/** 判定缓存只留这一轮还用得上的、或 30 天内判的（内容变了的旧配对自然淘汰）。 */
function prunePairs(state: AlignState, cand: Candidates, now: Date): void {
  const live = new Set<string>([...cand.pr.map(p => pairKey({ kind: 'pr', p })), ...cand.rr.map(p => pairKey({ kind: 'rr', p })), ...cand.pp.map(p => pairKey({ kind: 'pp', p }))]);
  const cutoff = now.getTime() - PAIR_KEEP_MS;
  for (const [k, v] of Object.entries(state.pairs)) if (!live.has(k) && Date.parse(v.at) < cutoff) delete state.pairs[k];
  const liveM = new Set(cand.missing.map(missingKey));
  for (const [k, v] of Object.entries(state.missing)) if (!liveM.has(k) && Date.parse(v.at) < cutoff) delete state.missing[k];
}

function titleOf(f: AlignFinding): string {
  const rts = [...new Set(f.items.map(i => RUNTIME_LABEL[i.runtime]))].join(' / ');
  const clip = (s: string): string => (s.length > 24 ? `${s.slice(0, 24)}…` : s);
  if (f.kind === 'platform-duplicate') return `平台条目重复：${clip(f.platform?.[0]?.topic ?? '')}`;
  if (f.kind === 'platform-missing') return `平台漏了 ${rts} 记的要求`;
  if (f.kind === 'runtime-conflict') return `${rts} 说法不一`;
  if (f.kind === 'user-newer') return `${rts} 记了更新的说法：${clip(f.platform?.[0]?.topic ?? '')}`;
  return `${rts} 和平台冲突：${clip(f.platform?.[0]?.topic ?? '')}`;
}
