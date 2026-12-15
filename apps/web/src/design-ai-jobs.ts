// 设置 → 设计 harness 交给 AI 的活（v4.31 第 2 批）
//
// 两类：
//   - land：批准页把目标稿交给 AI 在独立工作区落地。会话每轮结束、回合末检查也跑完（会话空闲）后，
//           平台看它工作区里这个应用的风格摘要：和登记时不一样、也和上次起草的不一样，就自动「起草当前工作区这一版」，
//           新草稿出现在「等你拍板」里，人批准才生效。不替人批准，也不动仓库文件。
//   - fix： 视觉评审「让 AI 修」新开的会话。只登记会话和对应页面；修没修好不在这里判，
//           由那个会话回合末的视觉评审重新评一次（同一页面最新一次没有重要问题，待办自然消失）。
// 会话本身由页面按常规方式新建（和「交给 AI 落地」「改风格」同一条路），这里只登记会话号；
// 工作区路径取平台自己的会话记录，不信页面传来的路径。
// 存在宿主数据目录 ui-refinement/design-ai-jobs.json（与 design-modes.json 同级），只留最近 MAX_JOBS 条。
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Context, Hono } from 'hono';
import { readRegistryApps, writeJsonAtomic } from './design-overview.js';

export type DesignAiJobKind = 'land' | 'fix';
export interface DesignAiJob {
  id: string;
  kind: DesignAiJobKind;
  appId: string;
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  /** land：交给 AI 落地的目标稿。 */
  revision?: string;
  /** land：登记时这个会话工作区的风格摘要；没变就不起草。 */
  baseDigest?: string;
  /** land：最近一次自动起草出的版本与它的摘要。 */
  draftRevision?: string;
  draftDigest?: string;
  /** land：最近一次没起草成的原因（同一摘要不重复尝试）。 */
  error?: string;
  errorDigest?: string;
  /** fix：哪一页、哪次评审。 */
  route?: string;
  reviewId?: string;
}
/** 页面看到的样子：会话是否还在忙、是否还在；是哪个运行时、用的什么模型（页面据此显示「谁在修」，不笼统写 AI）。 */
export interface DesignAiJobView extends DesignAiJob { busy: boolean; gone: boolean; runtimeKind?: string; model?: string }

/** 平台会话记录里这里用到的部分（RuntimeManager.store.binding）。 */
export interface AiJobSession {
  archived?: boolean;
  runtimeKind?: string;
  requestedModel?: string;
  effectiveModel?: string;
  status?: string;
  workspace: string;
  worktree?: { path: string; removedAt?: string };
  turns: ReadonlyArray<{ status: string; completionPending?: boolean }>;
}
export interface AiJobSessions { binding(id: string): AiJobSession | undefined }
/** 设计合同脚本库（scripts/lib/design-revisions.mjs）里这里用到的部分。 */
export interface AiJobRevisions {
  currentDigestOf(input: { repoRoot: string; appId: string }): string;
  draftFromCurrent(input: Record<string, unknown>): { revision: string; digest: string };
}

const MAX_JOBS = 80;
const ID_RE = /^[\w.:-]{1,120}$/;
const REV_RE = /^r\d{4,}$/;
const jobsFileOf = (storeRoot: string) => join(dirname(storeRoot), 'design-ai-jobs.json');

// 会话事件很频繁：按文件 mtime + 大小缓存解析结果，没变就不重读。
let cache: { file: string; stamp: string; jobs: DesignAiJob[] } | null = null;
export function readAiJobs(storeRoot: string): DesignAiJob[] {
  if (!storeRoot) return [];
  const file = jobsFileOf(storeRoot);
  try {
    const st = statSync(file), stamp = `${st.mtimeMs}:${st.size}`;
    if (cache?.file !== file || cache.stamp !== stamp) {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { jobs?: unknown };
      cache = { file, stamp, jobs: Array.isArray(raw.jobs) ? raw.jobs.filter((j): j is DesignAiJob => !!j && typeof j === 'object' && typeof (j as DesignAiJob).id === 'string') : [] };
    }
    // 给调用方副本：reconcile 会就地改
    return cache.jobs.map((j) => ({ ...j }));
  } catch { return []; }
}
function writeJobs(storeRoot: string, jobs: readonly DesignAiJob[]) {
  cache = null; // 同进程写过就重读，不赌 mtime 精度
  writeJsonAtomic(jobsFileOf(storeRoot), { schemaVersion: 1, jobs: [...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MAX_JOBS) });
}

/** 会话的工作区：有独立工作区就用它（和回合末检查同口径），否则用会话的工作目录。 */
export function sessionRoot(b: AiJobSession): string {
  return b.worktree?.path && !b.worktree.removedAt ? b.worktree.path : b.workspace;
}
/** 会话是否还在干活：有在跑 / 排队 / 等输入的回合，或回合末检查还没跑完。 */
export function sessionBusy(b: AiJobSession): boolean {
  return (b.status !== undefined && b.status !== 'idle') || b.turns.some((t) => ['queued', 'running', 'waiting-input'].includes(t.status)) || !!b.turns.at(-1)?.completionPending;
}

const inputError = (message: string) => Object.assign(new Error(message), { code: 'input' });
const text = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export interface RegisterAiJobInput { kind?: unknown; appId?: unknown; sessionId?: unknown; revision?: unknown; route?: unknown; reviewId?: unknown }
export function registerAiJob(opts: { root: string; storeRoot: string; sessions: AiJobSessions; revisions: AiJobRevisions | null; input: RegisterAiJobInput; now?: Date }): DesignAiJob {
  const { input } = opts;
  const kind = input.kind === 'land' || input.kind === 'fix' ? input.kind : null;
  if (!kind) throw inputError('kind 只能是 land 或 fix');
  const appId = text(input.appId), sessionId = text(input.sessionId);
  if (!readRegistryApps(opts.root).some((a) => a.appId === appId)) throw inputError(`应用注册表里没有「${appId || '（空）'}」`);
  if (!ID_RE.test(sessionId)) throw inputError('会话号不对');
  const b = opts.sessions.binding(sessionId);
  if (!b || b.archived) throw inputError('找不到这个会话（可能还没建好或已归档）');
  const at = (opts.now ?? new Date()).toISOString();
  const job: DesignAiJob = { id: `${kind}:${sessionId}`, kind, appId, sessionId, createdAt: at, updatedAt: at };
  if (kind === 'land') {
    const revision = text(input.revision);
    if (!REV_RE.test(revision)) throw inputError('revision 必须是 r0001 形式');
    job.revision = revision;
    // 登记时先记下工作区现在的风格摘要；读不到就留空，之后第一次读到的不算 AI 改的（见 reconcile）
    try { if (opts.revisions) job.baseDigest = opts.revisions.currentDigestOf({ repoRoot: sessionRoot(b), appId }); } catch { /* 之后补 */ }
  } else {
    const route = text(input.route), reviewId = text(input.reviewId, 120);
    if (!route) throw inputError('缺少页面路由');
    if (reviewId && !ID_RE.test(reviewId)) throw inputError('评审编号不对');
    job.route = route;
    if (reviewId) job.reviewId = reviewId;
  }
  const jobs = readAiJobs(opts.storeRoot).filter((j) => j.id !== job.id);
  writeJobs(opts.storeRoot, [job, ...jobs]);
  return job;
}

/**
 * 把空闲下来的落地会话自动起草成新版本。sessionId 给了就只看这一个会话（会话事件触发），否则看全部（打开首页时）。
 * 返回这次新起草的版本。任何一步失败只记在这条登记上，不抛出。
 */
export function reconcileAiJobs(opts: { storeRoot: string; sessions: AiJobSessions; revisions: AiJobRevisions | null; sessionId?: string; onDraft?: (appId: string, revision: string) => void; now?: Date }): Array<{ appId: string; revision: string; sessionId: string }> {
  if (!opts.storeRoot || !opts.revisions) return [];
  const jobs = readAiJobs(opts.storeRoot);
  const drafted: Array<{ appId: string; revision: string; sessionId: string }> = [];
  let dirty = false;
  const at = (opts.now ?? new Date()).toISOString();
  for (const job of jobs) {
    if (job.kind !== 'land' || (opts.sessionId && job.sessionId !== opts.sessionId)) continue;
    const b = opts.sessions.binding(job.sessionId);
    if (!b || b.archived || sessionBusy(b)) continue;
    let digest: string;
    try { digest = opts.revisions.currentDigestOf({ repoRoot: sessionRoot(b), appId: job.appId }); }
    catch (e) {
      const msg = ((e as Error)?.message ?? '读不到工作区的风格').slice(0, 300);
      if (job.error !== msg) { job.error = msg; delete job.errorDigest; job.updatedAt = at; dirty = true; }
      continue;
    }
    if (!job.baseDigest) { job.baseDigest = digest; job.updatedAt = at; dirty = true; continue; }
    if (digest === job.baseDigest || digest === job.draftDigest || digest === job.errorDigest) continue;
    try {
      const r = opts.revisions.draftFromCurrent({ repoRoot: sessionRoot(b), storeRoot: opts.storeRoot, appId: job.appId, parentRevision: job.revision });
      job.draftRevision = r.revision; job.draftDigest = r.digest || digest;
      delete job.error; delete job.errorDigest;
      drafted.push({ appId: job.appId, revision: r.revision, sessionId: job.sessionId });
      try { opts.onDraft?.(job.appId, r.revision); } catch { /* 只是效果图 */ }
    } catch (e) {
      job.error = ((e as Error)?.message ?? '起草失败').slice(0, 300); job.errorDigest = digest;
    }
    job.updatedAt = at; dirty = true;
  }
  if (dirty) writeJobs(opts.storeRoot, jobs);
  return drafted;
}

export function aiJobViews(storeRoot: string, sessions: AiJobSessions | null): DesignAiJobView[] {
  return readAiJobs(storeRoot).map((j) => {
    const b = sessions?.binding(j.sessionId);
    const model = b?.effectiveModel || b?.requestedModel;
    return { ...j, busy: !!b && !b.archived && sessionBusy(b), gone: !b || !!b.archived, ...(b?.runtimeKind ? { runtimeKind: b.runtimeKind } : {}), ...(model ? { model } : {}) };
  });
}

/**
 * 路由：登记一条（页面建好会话后调）。会话事件触发的自动起草由 watchAiJobs 接。
 * 权限同设计 harness（平台控制权限）。
 */
export function mountDesignAiJobs(app: Hono, allowed: (c: Context) => boolean, opts: { root: string; storeRoot: string; sessions: AiJobSessions | null; revisions: () => Promise<AiJobRevisions | null> }) {
  const guard = (c: Context) => {
    c.header('Cache-Control', 'private, no-store');
    return allowed(c) ? null : c.json({ error: '需要平台控制权限才能交给 AI', code: 'RT_FORBIDDEN' }, 403);
  };
  app.post('/api/design-harness/ai-jobs', async (c) => {
    const denied = guard(c); if (denied) return denied;
    if (!opts.storeRoot || !opts.sessions) return c.json({ error: '当前服务没有平台数据目录或会话管理，记不下这次交给 AI 的活', code: 'unavailable' }, 503);
    let input: RegisterAiJobInput = {};
    try { const v = await c.req.json(); if (v && typeof v === 'object') input = v as RegisterAiJobInput; } catch { return c.json({ error: '请求体不是 JSON', code: 'input' }, 400); }
    try {
      const revisions = input.kind === 'land' ? await opts.revisions().catch(() => null) : null;
      return c.json({ ok: true, job: registerAiJob({ root: opts.root, storeRoot: opts.storeRoot, sessions: opts.sessions, revisions, input }) });
    } catch (e) {
      const err = e as Error & { code?: string };
      return c.json({ error: err.message, code: err.code ?? 'error' }, err.code === 'input' ? 400 : 500);
    }
  });
}

/** 会话有动静就看一眼（防抖）：只对登记过的落地会话起作用。返回停止函数。 */
export function watchAiJobs(runtime: { on(event: 'session', fn: (e: { platformSessionId: string }) => void): unknown; off?(event: 'session', fn: (e: { platformSessionId: string }) => void): unknown }, opts: { storeRoot: string; sessions: AiJobSessions; revisions: () => Promise<AiJobRevisions | null>; onDraft?: (appId: string, revision: string) => void; delayMs?: number }): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const onSession = ({ platformSessionId: id }: { platformSessionId: string }) => {
    if (!id || timers.has(id)) return;
    if (!readAiJobs(opts.storeRoot).some((j) => j.kind === 'land' && j.sessionId === id)) return;
    const t = setTimeout(() => {
      timers.delete(id);
      void opts.revisions().then((revisions) => { reconcileAiJobs({ storeRoot: opts.storeRoot, sessions: opts.sessions, revisions, sessionId: id, ...(opts.onDraft ? { onDraft: opts.onDraft } : {}) }); }).catch(() => { /* 下次再看 */ });
    }, opts.delayMs ?? 1500);
    t.unref?.();
    timers.set(id, t);
  };
  runtime.on('session', onSession);
  return () => { for (const t of timers.values()) clearTimeout(t); timers.clear(); runtime.off?.('session', onSession); };
}
