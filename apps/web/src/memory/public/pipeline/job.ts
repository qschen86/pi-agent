import type { ModelInvocationPort } from '@pi-agent/model-port';
import { reviewTopics } from './topic-review.js';
import { captureSessionsAsync, type ManualMarks } from './capture.js';
import { distillSession, isMemoryMeta, type DistillDrops } from './distill.js';
import { adoptLegacyMark, applyFuse, applyRedistill, earlierOf, heldOf, lastFullRunAt, legacyDigestHash, messageId, scopeLabel, summarize, workOf, type RedistillScope } from './incremental.js';
import { SCOPE_JUDGE_VERSION, judgeScopes } from './scope-judge.js';
import { resolveModule } from './modules.js';
import { applyConstraintSplits, bindRules, fillTriggers, judgeConstraints, needsConstraintJudge, preferCodeRules, settleConstraint } from './constraint.js';
import { proposeStableHandoffs } from './handoff.js';
import { RepetitionIndex } from './repetition.js';
import { buildProgress } from './progress.js';
import { appendChanges, diffChanges, type RelationDecision } from './changes.js';
import { Corpus, bothMaterial, enforceCaps, isPinned, memberBasis, placeGroups, planAttach, rebuildTopic, topicIdFor, writeStatements } from './topics.js';
import { MATERIAL_TTL_DAYS, PROGRESS_SUB, PROGRESS_TTL_DAYS, emptyPipelineState, trimRuns, type Observation, type Pending, type PipelineState, type RunRecord, type SessionDigest, type Shipped, type Topic } from './types.js';

const day = 86_400_000;

async function pool<T>(items: readonly T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, n) }, async () => { while (next < items.length) { const i = next++; await fn(items[i]!); } }));
}

/**
 * 项目进展已废弃，不再生成：进展以 git 为准、当前状态以仓库里的代码为准，记忆里再存一份就会出现两个互相打架的版本。
 * 存量进展条目（若有）在下一次运行里自然消失；采集也不再接入部署通知。
 * 留着逻辑与开关只为兼容历史数据与回放脚本，不要再打开。
 */
export const PROGRESS_ENABLED = false;

export interface PipelineRunOptions {
  dataDir: string; port: ModelInvocationPort; now?: Date; since?: string; concurrency?: number; limit?: number;
  trigger?: RunRecord['trigger']; log?: (s: string) => void;
  /** 只提炼这些会话（即时通道）：别的变化了的会话留给每日运行。仍然采集全部会话，进展与主题重算不受影响。 */
  onlySessions?: readonly string[];
  /** 用户手动「加入记忆」的消息：采集时标 manual，当作明确的记忆指令。 */
  manualMarks?: ManualMarks;
  resolveTitle?: (s: Shipped) => string;
  /** 是否生成项目进展；缺省取 PROGRESS_ENABLED（目前关） */
  progress?: boolean;
  /** 人确认过的手动重新提炼（v4.33）：先按范围把消息从进度里拿掉，只处理涉及的会话，不过闸门。 */
  redistill?: RedistillScope;
  /** 闸门上限（测试用；缺省 incremental.ts 的 FUSE_*）。即时运行与重新提炼不过闸门。 */
  fuse?: { sessions: number; tokens: number };
}
export interface PipelineRunResult { state: PipelineState; run: RunRecord; drops: DistillDrops; projects: string[] }

/**
 * 一次增量运行：采集 → 只提炼变化了的会话 → 新观察归属（确定性先行，其余问模型一次并落盘）→ 成员变了的主题才重写陈述 → 既有主题复核 → 重算信号与上限 → 进展。
 * 输入状态不被修改，返回新状态；未变化且已复核的主题不重复调用模型。首次运行（空状态）就是全量回填。
 */
export async function runPipeline(prev: PipelineState, opts: PipelineRunOptions): Promise<PipelineRunResult> {
  const started = Date.now();
  const now = opts.now ?? new Date();
  const log = opts.log ?? (() => undefined);
  const state: PipelineState = structuredClone(prev);
  state.retired ??= {}; state.changes ??= []; state.pendingObservations ??= {}; state.humanScopeLabels ??= [];
  // 旧迁移合并的条目可能只剩人工确认与导入依据，按导入条目保留，避免无成员时被重算清掉。
  for (const topic of Object.values(state.topics)) {
    if (topic.imported && topic.memberIds.length === 0) topic.origin = 'imported';
  }
  const retired = state.retired;
  const pending = state.pendingObservations;
  const dismissed = state.dismissedObservations ?? {};
  for (const id of Object.keys(dismissed)) delete pending[id];
  const run: RunRecord = { at: now.toISOString(), durationMs: 0, trigger: opts.trigger ?? 'manual', sessions: 0, changedSessions: 0, distillCalls: 0, observationsAdded: 0, observationsRemoved: 0, attachCalls: 0, statementCalls: 0, modelFailures: 0, topicsPublic: 0, topicsMaterial: 0, error: null };
  const drops: DistillDrops = { ungrounded: 0, timePoint: 0, invalid: 0, meta: 0 };

  const cap = await captureSessionsAsync({ dataDir: opts.dataDir, ...(opts.since ? { since: opts.since } : {}), ...(opts.manualMarks ? { manualMarks: opts.manualMarks } : {}) });
  const sessions = opts.limit ? cap.sessions.slice(-opts.limit) : cap.sessions;
  run.sessions = sessions.length;

  // 0 清掉已有的“讨论公共记忆机制本身”的观察（过滤规则是后来加的）。v4.33 起不再因此重提炼整个会话：规则只作用于新消息
  for (const [id, o] of Object.entries(state.observations)) if (isMemoryMeta(o)) { delete state.observations[id]; delete state.assignment[id]; run.observationsRemoved++; drops.meta++; }

  // 0b 旧进度（只有整段指纹）迁移成按消息的进度：不调模型；旧版截断从没送过的长会话尾巴记 backlog，不自动补
  const fullAt = lastFullRunAt(state.runs);
  for (const s of cap.sessions) { const m = state.sessions[s.sessionId]; if (m && !m.done) state.sessions[s.sessionId] = adoptLegacyMark(s, m, cap.projects, fullAt); }

  // 1 提炼：只送没送过模型的用户消息（按消息增量，见 incremental.ts）。已有观察只增不改
  let only = opts.onlySessions ? new Set(opts.onlySessions) : null;
  if (opts.redistill) { only = new Set(applyRedistill(state, sessions, opts.redistill)); run.redistill = scopeLabel(opts.redistill); if (opts.redistill.kind === 'held') delete state.held; }
  const candidates = sessions.filter(s => !only || only.has(s.sessionId)).map(s => workOf(s, state.sessions[s.sessionId]));
  const mark = (s: SessionDigest, ids: readonly string[], obsIds: readonly string[] = []): void => {
    const m = state.sessions[s.sessionId] ?? { hash: '', obsIds: [], done: [] };
    m.done = [...new Set([...(m.done ?? []), ...ids])];
    m.obsIds = [...new Set([...m.obsIds, ...obsIds])];
    m.hash = legacyDigestHash(s, cap.projects) ?? m.hash;                            // 旧版指纹照旧更新：回滚到旧版本时不会全量重跑
    state.sessions[s.sessionId] = m;
  };
  // 没有值得送模型的新消息（全是「继续」「好的」）：只推进进度，不调用
  for (const w of candidates) if (w.pending.length && !w.batches.length) mark(w.session, w.pending.map(messageId));
  const work = candidates.filter(w => w.batches.length);
  const batchRun = run.trigger !== 'instant' && !opts.redistill;
  const { run: todo, held } = batchRun ? applyFuse(work, opts.fuse) : { run: work, held: [] };
  run.changedSessions = todo.length; run.estimatedTokens = summarize(work).tokens;
  if (batchRun && !only) {                                                          // 只跑部分会话的运行不改挂起记录（没看全量，不能判断挂起的是否还在）
    const h = heldOf(held, now);
    if (h) { state.held = h; run.heldSessions = held.length; log(`闸门：待提炼 ${work.length} 个会话（预计 ${run.estimatedTokens} token），本次只处理最近的 ${todo.length} 个，其余 ${held.length} 个等人确认`); }
    else delete state.held;
  }
  const repetitionIndex = todo.length ? new RepetitionIndex(cap.sessions) : null;
  await pool(todo, opts.concurrency ?? 6, async w => {
    const s = w.session;
    for (const batch of w.batches) {                                                  // 按时间顺序一批批送；某批失败就停，剩下的下次再送
      run.distillCalls++;
      const d: SessionDigest = { ...s, messages: batch };
      const r = await distillSession(opts.port, d, cap.projects, drops, repetitionIndex?.forSession(d), earlierOf(s, batch));
      if (!r.ok) { run.modelFailures++; log(`提炼失败 ${s.sessionId}: ${r.error}`); return; }
      const obs = r.observations.filter(o => !dismissed[o.id]);
      for (const o of obs) { if (state.observations[o.id]) continue; state.observations[o.id] = o; run.observationsAdded++; }
      for (const d2 of r.unscoped) if (!dismissed[d2.id] && !state.observations[d2.id]) pending[d2.id] ??= { ...d2, sessionProject: s.project, addedAt: now.toISOString() };
      mark(s, batch.map(messageId), obs.map(o => o.id));
    }
  });

  // 2 归属二判：提炼时没把握的，开推理再判一次；high 直接落地，仍 uncertain 的冻结（不进主题 / 注入 / 索引），等人判定
  const toJudge = Object.values(pending).filter(p => p.judged?.version !== SCOPE_JUDGE_VERSION);
  if (toJudge.length) {
    const judged = await judgeScopes(opts.port, toJudge.map(p => ({ draft: p, sessionProject: p.sessionProject })), cap.projects, state.humanScopeLabels);
    run.modelFailures += judged.failures;
    for (const p of toJudge) {
      const s = judged.results.get(p.id);
      if (!s || pending[p.id] !== p) continue;                                    // 模型失败 / 结果不合法：下次再判
      if (s.confidence === 'high') {
        state.observations[p.id] = { id: p.id, sessionId: p.sessionId, runtime: p.runtime, at: p.at, domain: s.domain, project: s.project, ...(s.domain === 'personal' ? { sub: s.sub } : { module: resolveModule(s.module ?? p.module ?? null) }), topic: p.topic, statement: p.statement, quote: p.quote, explicit: p.explicit, redLine: p.redLine, crossFeature: p.crossFeature, ...(p.remember ? { remember: true } : {}), ...(p.repetition ? { repetition: p.repetition } : {}) };
        run.observationsAdded++;
        delete pending[p.id];
      } else {
        p.judged = { at: now.toISOString(), version: SCOPE_JUDGE_VERSION, confidence: 'uncertain', ...(s.reason ? { reason: s.reason } : {}) };
        p.suggestion = s;
      }
    }
  }
  // 没人处理的待判定条目不会永久堆积：90 天后连同原话一起丢掉
  for (const [id, p] of Object.entries(pending)) if (now.getTime() - Date.parse(p.addedAt) > MATERIAL_TTL_DAYS * day) delete pending[id];

  for (const id of Object.keys(retired)) if (!state.observations[id]) delete retired[id];     // 会话重新提炼后观察没了，退役记录跟着清理

  // 2 部署通知 → 进展来源（按提交去重，只留 30 天）
  const progressOn = opts.progress ?? PROGRESS_ENABLED;
  if (progressOn) {
    const known = new Set(state.shipped.map(x => x.sha));
    for (const s of sessions) for (const x of s.shipped) if (!known.has(x.sha)) { known.add(x.sha); state.shipped.push(x); }
    state.shipped = state.shipped.filter(x => now.getTime() - Date.parse(x.at) <= 30 * day).sort((a, b) => b.at.localeCompare(a.at));
  } else state.shipped = [];                                                       // 关着：不接入部署通知，也清掉之前攒下的
  const projectOfSession = new Map(cap.sessions.map(s => [s.sessionId, s.project]));
  for (const x of state.shipped) if (!projectOfSession.has(x.sessionId)) projectOfSession.set(x.sessionId, null);

  // 3 归属：已落盘的不动；新观察先走确定性高相似度，其余分组交给模型一次
  const all = Object.values(state.observations).filter(o => !retired[o.id]).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const byId = new Map(all.map(o => [o.id, o]));
  for (const id of Object.keys(state.assignment)) if (!byId.has(id) || !state.topics[state.assignment[id]!]) delete state.assignment[id];
  const members = new Map<string, Observation[]>();
  for (const [oid, tid] of Object.entries(state.assignment)) (members.get(tid) ?? members.set(tid, []).get(tid)!).push(byId.get(oid)!);
  const unassigned = all.filter(o => !state.assignment[o.id]);
  const dirty = new Set<string>();
  const decisions: RelationDecision[] = [];
  const pendingNew = new Map<string, Pending>();
  if (unassigned.length) {
    const corpus = new Corpus(all);
    const plan = planAttach(corpus, unassigned, members);
    for (const [oid, tid] of plan.attach) { state.assignment[oid] = tid; (members.get(tid) ?? members.set(tid, []).get(tid)!).push(byId.get(oid)!); dirty.add(tid); }
    const topicInfo = new Map([...members].map(([id, m]) => [id, { topic: state.topics[id]?.topic ?? '', statement: state.topics[id]?.statement ?? '', members: m }]));
    const placed = plan.groups.length ? await placeGroups(opts.port, corpus, plan.groups, topicInfo) : { placements: [], calls: 0, failures: 0 };
    run.attachCalls += placed.calls; run.modelFailures += placed.failures;
    const nowIso = now.toISOString();
    for (const p of placed.placements) {
      const target = p.topicId ? state.topics[p.topicId] : undefined;
      let relation = p.relation;
      // 明确记忆意图（记住或引用纠正）才自动取代；人定的旧条目及推断的取代仍交给人裁决。
      if (relation === 'replace' && (!target || isPinned(target) || !!target.override?.statement || !p.observations.some(o => o.remember))) relation = 'conflict';
      if (relation === 'replace' && p.topicId) {
        const tid = p.topicId;
        for (const m of members.get(tid) ?? []) { retired[m.id] = { at: nowIso, by: p.observations[0]!.id, topicId: tid }; delete state.assignment[m.id]; }
        members.set(tid, [...p.observations]);
        for (const o of p.observations) state.assignment[o.id] = tid;
        dirty.add(tid);
        decisions.push({ kind: 'superseded', topicId: tid, ...(p.reason ? { reason: p.reason } : {}) });
        continue;
      }
      if (relation === 'conflict' && p.topicId) {
        const tid = topicIdFor(p.observations);
        for (const o of p.observations) state.assignment[o.id] = tid;
        (members.get(tid) ?? members.set(tid, []).get(tid)!).push(...p.observations);
        dirty.add(tid);
        const reason = p.reason ?? '与已有条目相反，需要你判断以哪个为准';
        pendingNew.set(tid, { kind: 'conflict', withTopicId: p.topicId, reason, at: nowIso });
        decisions.push({ kind: 'conflict', topicId: tid, withTopicId: p.topicId, reason });
        continue;
      }
      const tid = p.topicId ?? topicIdFor(p.observations);
      for (const o of p.observations) state.assignment[o.id] = tid;
      (members.get(tid) ?? members.set(tid, []).get(tid)!).push(...p.observations);
      dirty.add(tid);
    }
  }
  for (const tid of [...members.keys()]) if (!members.get(tid)!.length) members.delete(tid);

  // 4 陈述：成员变了（或还没有陈述）才重写；没变的保持原样——这是结果稳定的关键
  const jobs = [...members].filter(([tid, m]) => !state.topics[tid]?.override?.statement && (!state.topics[tid] || state.topics[tid]!.basis !== memberBasis(m) || dirty.has(tid))).map(([id, m]) => ({ id, members: m }));
  const written = jobs.length ? await writeStatements(opts.port, jobs) : { results: new Map(), calls: 0, failures: 0 };
  run.statementCalls += written.calls; run.modelFailures += written.failures;
  const topics: Topic[] = [];
  for (const [tid, m] of members) topics.push(rebuildTopic(tid, state.topics[tid], m, written.results.get(tid), now));
  for (const t of topics) { const pn = pendingNew.get(t.id); if (pn) t.pending = pn; }

  // 导入的条目没有成员，不走重算，原样带过去
  for (const t of Object.values(state.topics)) if (t.origin === 'imported') topics.push(t);

  // 4b 约束类型：入库的公共层条目判一次强 / 软约束（强制措辞默认强约束，拿不准的留给人）；人定的不动，规则清单变了才重判；复合要求拆成原子条目
  const toConstrain = topics.filter(needsConstraintJudge);
  if (toConstrain.length) {
    const judged = await judgeConstraints(opts.port, toConstrain, now);
    run.constraintCalls = (run.constraintCalls ?? 0) + judged.calls; run.modelFailures += judged.failures;
    for (const t of toConstrain) {
      if (judged.splits.has(t.id)) continue;
      const ow = judged.ownerships.get(t.id);
      if (ow && t.ownership?.by !== 'human') t.ownership = ow;
      const c = judged.results.get(t.id);
      if (!c) continue;
      const prev = t.constraint;
      // 规则清单升级重判时，同一条已生效的代码规则保持原有运行模式（不把已转正的 enforce 意外退回 observe）
      if (c.level === 'hard' && prev?.level === 'hard' && c.ruleId && prev.ruleId === c.ruleId) {
        t.constraint = { ...c, ...(prev.mode ? { mode: prev.mode } : { mode: 'enforce' }), ...(prev.modeSince ? { modeSince: prev.modeSince } : {}) };
      } else {
        t.constraint = c;
      }
    }
    if (judged.splits.size) applyConstraintSplits(topics, judged.splits, now, state);
  }
  // 强约束必须绑定规则：自动判成强约束的，DeepSeek 开推理写四要素、写成了才确认并绑定；写不成的留在「待补规则」
  const bound = await bindRules(opts.port, topics, now);
  run.constraintCalls = (run.constraintCalls ?? 0) + bound.calls; run.modelFailures += bound.failures;
  // 代码规则优先：能用代码确定性判的，不让判定模型每轮去判（v4.33）
  preferCodeRules(topics, now);
  // 只看回复的模型规则补触发词：每轮先按词预筛，不相关的回合不调判定模型（v4.33）
  const triggered = await fillTriggers(opts.port, topics);
  run.constraintCalls = (run.constraintCalls ?? 0) + triggered.calls; run.modelFailures += triggered.failures;
  // 兜底：没有可用规则的强约束（旧数据、代码规则被删）落到「待补规则」，含人指定过的
  for (const t of topics) settleConstraint(t);
  // 第三步 3C：判为专业领域、常驻且近 30 天没冲突的条目出「移交提议」（不调模型；批准、落地都要人来）
  proposeStableHandoffs(topics, state.changes ?? [], now);

  // 即时采集不增加复核延迟；定时和手动运行也会处理既有主题，无需新观察。
  state.topics = Object.fromEntries(topics.map(t => [t.id, t]));
  if (run.trigger !== 'instant') {
    const review = await reviewTopics(state, opts.port, now);
    run.reviewCalls = review.calls; run.modelFailures += review.failures;
  }
  topics.splice(0, topics.length, ...Object.values(state.topics));

  // 5 进展（不经模型）+ 上限与过期
  const shippedBy = new Map<string, Shipped[]>();
  for (const x of state.shipped) { const p = projectOfSession.get(x.sessionId); if (p) (shippedBy.get(p) ?? shippedBy.set(p, []).get(p)!).push(x); }
  if (progressOn) for (const [p, list] of shippedBy) { const t = buildProgress(p, list, now, opts.resolveTitle); if (t) topics.push(t); }
  // 待裁决的冲突，如果被冲突的旧条目已经不在了（过期 / 清理），冲突自然消解，新条目按普通条目处理
  const liveIds = new Set(topics.map(t => t.id));
  for (const t of topics) if (t.pending && !liveIds.has(t.pending.withTopicId)) delete t.pending;
  // 两边都在素材层的冲突不需要人裁决
  const topicById = new Map(topics.map(t => [t.id, t]));
  for (const t of topics) if (t.pending && bothMaterial(t, topicById.get(t.pending.withTopicId))) delete t.pending;
  const final = enforceCaps(topics, now);
  // 素材层过期的主题连同它的成员观察一起清掉
  const keep = new Set(final.map(t => t.id));
  for (const t of topics) if (!keep.has(t.id)) for (const oid of t.memberIds) { delete state.observations[oid]; delete state.assignment[oid]; }
  state.topics = Object.fromEntries(final.map(t => [t.id, t]));
  for (const s of Object.values(state.sessions)) s.obsIds = s.obsIds.filter(id => state.observations[id]);

  appendChanges(state, diffChanges(prev, state, { at: now.toISOString(), trigger: run.trigger, decisions }));

  run.topicsPublic = final.filter(t => t.tier !== 'material').length;
  run.topicsMaterial = final.length - run.topicsPublic;
  run.durationMs = Date.now() - started;
  state.runs = trimRuns([...state.runs, run]);
  log(`运行完成：会话 ${run.sessions}（变化 ${run.changedSessions}），观察 +${run.observationsAdded}/-${run.observationsRemoved}，公共层 ${run.topicsPublic}，素材层 ${run.topicsMaterial}，模型调用 提炼 ${run.distillCalls} / 归属 ${run.attachCalls} / 陈述 ${run.statementCalls} / 存量复核 ${run.reviewCalls ?? 0}，失败 ${run.modelFailures}`);
  return { state, run, drops, projects: cap.projects };
}

export { emptyPipelineState, MATERIAL_TTL_DAYS, PROGRESS_SUB, PROGRESS_TTL_DAYS };
