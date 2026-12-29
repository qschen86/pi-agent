// 本地验证引擎的公共读写接口：供 CLI 本地模式与 Web 服务薄代理（/api/verify/*）共用，避免两处重复维护。
// 只依赖 Node 内置模块与同目录模块（满足 verify-service 副本自包含约束）。
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDirs, isActive, isTerminal, listJobs, readCancel, readJob, requestCancel, submit, VerifyError, workerStale } from './job-store.mjs';
import { PROFILES, profileNames, targetOkFor } from './profiles.mjs';
import { redact } from './redact.mjs';
import { buildReport } from './report.mjs';
import { platformRevision } from './revision.mjs';
import { isSameProcess } from './runner.mjs';

export const DEFAULT_LOG_LIMIT = 32 * 1024;
export const MAX_LOG_LIMIT = 256 * 1024;
export const DEFAULT_RECENT_TERMINAL_MS = 30 * 60_000;

/** worker 是否在运行：worker.json 里的 pid 还活着且启动时间对得上。 */
export async function workerRunning(dirs) {
  try { const w = JSON.parse(readFileSync(join(dirs.home, 'worker.json'), 'utf8')); return await isSameProcess(w.pid, w.startTime); } catch { return false; }
}

export function gitTop(cwd) {
  const r = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return r.status === 0 ? realpathSync(r.stdout.trim()) : null;
}

export function mustJob(dirs, id) {
  const r = readJob(dirs, id);
  if (!r.ok) throw new VerifyError(r.reason === 'missing' ? 'NOT_FOUND' : 'CORRUPT', r.reason === 'missing' ? `没有这个任务：${id}` : `任务文件不可读：${id}（${r.reason}）`);
  return r.job;
}

function tailOf(file, lines = 20, bytes = 8192) {
  let fd;
  try {
    const size = statSync(file).size, start = Math.max(0, size - bytes), len = size - start;
    if (len <= 0) return '';
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, start);
    const all = buf.toString('utf8').split('\n');
    if (start > 0) all.shift();
    if (all.at(-1) === '') all.pop();
    return redact(all.slice(-lines).join('\n'));
  } catch { return ''; } finally { if (fd !== undefined) closeSync(fd); }
}

export async function describeVerifyJob(dirs, job, { now = Date.now } = {}) {
  const step = [...job.steps].reverse().find((s) => s.logFile) ?? null;
  const running = await workerRunning(dirs);
  const waiting = job.state === 'created' || job.state === 'queued';
  const out = {
    ok: true, jobId: job.jobId, state: job.state, finished: isTerminal(job.state), stateReason: job.stateReason,
    profile: job.profile, target: job.target, workspace: job.workspace, revision: { id: job.revision?.id ?? null, dirty: job.revision?.dirty ?? null },
    createdAt: job.createdAt, startedAt: job.startedAt, endedAt: job.endedAt,
    elapsedMs: (job.endedAt ? Date.parse(job.endedAt) : now()) - Date.parse(job.createdAt),
    steps: job.steps.map((s) => ({ name: s.name, state: s.state, exitCode: s.exitCode ?? null, startedAt: s.startedAt ?? null, endedAt: s.endedAt ?? null, reason: s.reason ?? null })),
    currentStep: [...job.steps].reverse().find((s) => s.state === 'running' || s.state === 'starting')?.name ?? null,
    timings: job.timings, cancelRequested: !!readCancel(dirs, job.jobId), notifySession: job.notifySession ?? null, notification: job.notification ?? null,
    workerRunning: running, workerStale: workerStale(job, { now }),
    tail: step ? tailOf(step.logFile) : '',
  };
  if (job.report) out.report = { result: job.report.result, errorClass: job.report.errorClass, summary: job.report.summary, suggestedAction: job.report.suggestedAction, retryable: job.report.retryable, stale: job.report.stale, locations: job.report.locations.slice(0, 5) };
  if (!isTerminal(job.state) && waiting && !running) out.hint = '验证服务（worker）没有在运行，任务会一直排队。请先启动验证服务（scripts/verify-worker.mjs）。';
  else if (out.workerStale) out.hint = '这个任务的心跳已经超过 30 秒没有更新，看管它的验证服务可能已经停了。';
  return out;
}

export async function startVerifyJob(dirs, input, { cwd = process.cwd(), now = Date.now } = {}) {
  const name = input?.profile;
  if (!name || typeof name !== 'string') throw new VerifyError('BAD_REQUEST', `start 需要 profile（${profileNames().join(' / ')}）`);
  const profile = PROFILES[name];
  if (!profile) throw new VerifyError('UNKNOWN_PROFILE', `没有这个验证方案：${name}（可用：${profileNames().join('、')}）`);
  const target = input.target ?? profile.targets?.[0];
  let workspace = input.workspace ?? null;
  let revision = {
    id: input.revisionId ?? null,
    dirty: typeof input.revisionDirty === 'boolean' ? input.revisionDirty : null,
  };
  if (profile.needsWorkspace) {
    workspace ??= gitTop(cwd);
    if (!workspace) throw new VerifyError('BAD_REQUEST', '需要在 git 工作区里运行，或用 --workspace 指定目录');
    try { workspace = realpathSync(workspace); } catch { throw new VerifyError('BAD_REQUEST', `workspace 不存在：${workspace}`); }
    if (!input.noRevision && !revision.id) revision = platformRevision(workspace);
  }
  const sessionId = input.requester?.sessionId ?? null;
  const notify = input.notify ?? undefined;
  const notifySession = input.notifySession !== undefined
    ? input.notifySession
    : notify === 'none' ? null : notify === 'auto' || notify === undefined ? sessionId : notify;
  ensureDirs(dirs);
  const r = submit(dirs, {
    idempotencyKey: input.idempotencyKey ?? `cli-${randomBytes(8).toString('hex')}`,
    profile: name, target, notifySession,
    requester: input.requester ?? (sessionId ? { sessionId } : null),
    revisionId: revision.id, revisionDirty: revision.dirty, workspace,
    ...(input.gateOptions !== undefined ? { gateOptions: input.gateOptions } : {}),
  }, { profiles: profileNames(), targetOk: targetOkFor(), supersede: !!profile.supersede, now });
  const running = await workerRunning(dirs);
  const out = { ok: true, jobId: r.job.jobId, state: r.job.state, created: r.created, deduped: r.deduped, superseded: r.superseded, revision: { id: r.job.revision.id, dirty: r.job.revision.dirty }, workerRunning: running };
  if (r.deduped) out.note = '同一版本已有未结束的任务，返回的是它';
  if (!running && !isTerminal(r.job.state)) out.hint = '验证服务（worker）没有在运行，任务会一直排队。';
  return out;
}

export function readVerifyLogs(dirs, id, { step: wantStep, offset: wantOffset = 0, limit = DEFAULT_LOG_LIMIT } = {}) {
  const safeLimit = Math.min(MAX_LOG_LIMIT, Math.max(1, Number(limit) || DEFAULT_LOG_LIMIT));
  const safeOffset = Math.max(0, Number(wantOffset) || 0);
  const job = mustJob(dirs, id);
  const stepName = wantStep ?? [...job.steps].reverse().find((s) => s.logFile)?.name;
  if (!stepName) throw new VerifyError('NOT_FOUND', '这个任务还没有任何步骤日志');
  const step = job.steps.find((s) => s.name === stepName);
  if (!step?.logFile) throw new VerifyError('NOT_FOUND', `没有这个步骤的日志：${stepName}（步骤：${job.steps.map((s) => s.name).join('、') || '无'}）`);
  let size = 0; try { size = statSync(step.logFile).size; } catch { /* 还没产生日志 */ }
  const offset = Math.min(safeOffset, size);
  let text = '', next = offset, lineSplit = false;
  if (size > offset) {
    const fd = openSync(step.logFile, 'r');
    try {
      const buf = Buffer.alloc(Math.min(safeLimit, size - offset));
      const n = readSync(fd, buf, 0, buf.length, offset);
      let cut = n;
      if (offset + n < size) { const nl = buf.subarray(0, n).lastIndexOf(0x0a); if (nl >= 0) cut = nl + 1; else lineSplit = true; }
      text = redact(buf.subarray(0, cut).toString('utf8')); next = offset + cut;
    } finally { closeSync(fd); }
  }
  return { ok: true, jobId: id, step: stepName, offset, nextOffset: next, size, eof: next >= size, ...(lineSplit ? { lineSplit: true } : {}), text };
}

export function readVerifyReport(dirs, id, { checkCurrent = false, now = Date.now } = {}) {
  const job = mustJob(dirs, id);
  if (!isTerminal(job.state)) throw new VerifyError('NOT_FINISHED', `任务还没结束（${job.state}）：先用 wait 等它结束`);
  let report = job.report ?? { ...buildReport(job), generatedOnRead: true };
  if (checkCurrent) {
    let cur = null;
    if (job.workspace && report.revision?.id) { try { cur = platformRevision(job.workspace); } catch { cur = null; } }
    const stale = report.revision?.id && cur?.id ? cur.id !== report.revision.id : null;
    report = {
      ...report, stale, ...(stale ? { currentRevision: cur.id } : {}), checkedAt: new Date(now()).toISOString(),
      ...(stale === null ? { staleNote: report.revision?.id ? '工作区已不可读，无法判断是否过期' : '这个任务没有记录版本，无法判断是否过期' } : {}),
    };
  }
  return { ok: true, ...report };
}

export function cancelVerifyJob(dirs, id, { by = 'cli', reason = null, now = Date.now } = {}) {
  const r = requestCancel(dirs, id, { by, reason, now });
  return { ok: true, jobId: id, state: r.job.state, requested: r.requested, note: r.requested ? '已请求取消；验证服务会终止它并把状态改成 cancelled' : `任务已经是 ${r.job.state}，无需取消` };
}

export function listVerifyJobs(dirs, { target, limit = 10, sessionId } = {}) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 10));
  const { jobs, skipped } = listJobs(dirs, { target });
  const filtered = sessionId ? jobs.filter((j) => j.requester?.sessionId === sessionId || j.notifySession === sessionId) : jobs;
  const sliced = filtered.slice(0, safeLimit);
  return {
    ok: true,
    jobs: sliced.map((j) => ({ jobId: j.jobId, state: j.state, profile: j.profile, target: j.target, createdAt: j.createdAt, endedAt: j.endedAt, revision: j.revision?.id ?? null, reason: j.stateReason })),
    ...(skipped.length ? { skipped } : {}),
  };
}

/* ------------------------------ 会话态聚合与指纹（供前端轻量透出） ------------------------------ */

/** 只扫目录 mtime/size，不解析 JSON：供 Web 服务 2 秒轮询，变动时推目录更新。 */
export function verifySignature(dirs) {
  const parts = [];
  for (const [tag, dir] of [['j', dirs.jobs], ['r', dirs.requests]]) {
    let names = [];
    try { names = readdirSync(dir).filter((n) => !n.startsWith('.')).sort(); } catch { continue; }
    for (const n of names) {
      try { const st = statSync(join(dir, n)); parts.push(`${tag}:${n}:${st.size}:${Math.trunc(st.mtimeMs)}`); } catch { /* 已被清理 */ }
    }
  }
  try { const st = statSync(join(dirs.home, 'worker.json')); parts.push(`w:${st.size}:${Math.trunc(st.mtimeMs)}`); } catch { parts.push('w:-'); }
  return parts.join('|');
}

function summarizeForSession(dirs, job, now) {
  const report = job.report;
  const active = isActive(job.state);
  const cancel = readCancel(dirs, job.jobId);
  return {
    jobId: job.jobId,
    profile: job.profile,
    turnNo: job.requester?.turnNo ?? null,
    target: job.target,
    state: job.state,
    active,
    stateReason: job.stateReason ?? null,
    createdAt: job.createdAt,
    startedAt: job.startedAt ?? null,
    endedAt: job.endedAt ?? null,
    totalMs: job.timings?.totalMs ?? null,
    currentStep: [...job.steps].reverse().find((s) => s.state === 'running' || s.state === 'starting')?.name ?? null,
    steps: job.steps.map((s) => ({ name: s.name, state: s.state, exitCode: s.exitCode ?? null, startedAt: s.startedAt ?? null, endedAt: s.endedAt ?? null, reason: s.reason ?? null })),
    cancelRequested: !!cancel,
    workerStale: workerStale(job, { now }),
    ...(report ? {
      report: {
        result: report.result,
        errorClass: report.errorClass ?? null,
        summary: report.summary,
        suggestedAction: report.suggestedAction,
        retryable: !!report.retryable,
        stale: report.stale ?? null,
        locations: Array.isArray(report.locations) ? report.locations.slice(0, 5) : [],
      },
    } : {}),
  };
}

/**
 * 按会话聚合最近一条值得展示的验证任务：
 *   - 有活跃任务（created / queued / running / recovering）优先返回最新一条；
 *   - 否则若存在 recentTerminalMs（默认 30 分钟）内结束的终态任务（跳过被新版本 supersede 取消的噪音），返回最新一条。
 */
export function verifyBySession(dirs, { now = Date.now, recentTerminalMs = DEFAULT_RECENT_TERMINAL_MS } = {}) {
  const { jobs } = listJobs(dirs); // 已按 createdAt 倒序
  const map = new Map();
  const cutoff = now() - recentTerminalMs;
  for (const job of jobs) {
    // 队列预检只在部署等待原因中展示，不能盖住正式门禁，也不单独报告取消或失败。
    if (job.profile === 'deploy-preview') continue;
    const sid = job.requester?.sessionId || job.notifySession;
    if (!sid) continue;
    const prev = map.get(sid);
    if (isActive(job.state)) {
      if (!prev || !prev.active) map.set(sid, summarizeForSession(dirs, job, now));
      continue;
    }
    if (prev) continue; // 已有更新的活跃或终态任务
    if (job.state === 'cancelled' && readCancel(dirs, job.jobId)?.by === 'supersede') continue;
    const endMs = Date.parse(job.endedAt ?? job.createdAt);
    if (!Number.isFinite(endMs) || endMs < cutoff) continue;
    map.set(sid, summarizeForSession(dirs, job, now));
  }
  return map;
}

/** 查询单个会话的当前验证状态（详情页用；与 verifyBySession 同口径，但可放宽时间窗口到 24 小时）。 */
export function verifyForSession(dirs, sessionId, { now = Date.now, recentTerminalMs = 24 * 3600_000 } = {}) {
  if (!sessionId) return null;
  return verifyBySession(dirs, { now, recentTerminalMs }).get(sessionId) ?? null;
}
