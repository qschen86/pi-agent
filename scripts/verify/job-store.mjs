// 本地验证引擎的 Job 存储与状态机（Phase 1 · V1）。纯文件操作，不起进程、不碰网络。
// 设计见 docs/requirements/local-verification-engine/PHASE1-DESIGN.md §4。
//
// 目录（默认 ~/.pi-agent-gui/verify/，权限 0700；文件 0600）：
//   jobs/<jobId>.json       Job 的权威状态（verify-job@1）。创建后只有验证服务（worker）一个写者
//   requests/<jobId>.json   创建时那份已校验请求的不可变副本（审计用）
//   requests/<jobId>.cancel 取消标记：会话只能写它，worker 读到后自己做终止与状态迁移
//   runs/<jobId>/           步骤日志与退出码（V2 起使用；这里只负责清理）
//   .lock/                  创建与清理用的目录锁
//
// 并发约定：
//   - 创建（submit）与清理（prune）在目录锁里串行，幂等键和去重都靠「锁内扫描 jobs/」判定，不另建索引，
//     所以不会出现索引与实际不一致。Job 数量由 prune 控制在百级，扫描成本可以忽略。
//   - 状态迁移（transition / patchJob）是 worker 单写者，不加锁；所有写入都是 tmp + fsync + rename，读者不会看到半份文件。
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const JOB_SCHEMA = 'verify-job@1';
export const REQUEST_SCHEMA = 'verify-request@1';

export const STATES = ['created', 'queued', 'running', 'recovering', 'succeeded', 'failed', 'timed_out', 'cancelled', 'interrupted'];
export const TERMINAL_STATES = ['succeeded', 'failed', 'timed_out', 'cancelled', 'interrupted'];
export const ACTIVE_STATES = ['created', 'queued', 'running', 'recovering'];

/** 合法迁移。终态不能再变；recovering 可以直接到终态（重启时发现步骤其实已经结束）。 */
const TRANSITIONS = {
  // created / queued 可以直接 failed：任务根本没法开始（workspace 越界、方案不存在）时不必假装 running 一下
  created: ['queued', 'failed', 'cancelled', 'interrupted'],
  queued: ['running', 'failed', 'cancelled', 'interrupted'],
  running: ['recovering', 'succeeded', 'failed', 'timed_out', 'cancelled', 'interrupted'],
  recovering: ['running', 'succeeded', 'failed', 'timed_out', 'cancelled', 'interrupted'],
  succeeded: [], failed: [], timed_out: [], cancelled: [], interrupted: [],
};

export const isTerminal = (state) => TERMINAL_STATES.includes(state);
export const isActive = (state) => ACTIVE_STATES.includes(state);
export const canTransition = (from, to) => (TRANSITIONS[from] ?? []).includes(to);

export class VerifyError extends Error {
  constructor(code, message, extra = {}) { super(message); this.name = 'VerifyError'; this.code = code; Object.assign(this, extra); }
}

/* ------------------------------ 目录与原子写 ------------------------------ */

export function verifyDirs(root = process.env.PI_AGENT_GUI_ROOT || join(homedir(), '.pi-agent-gui')) {
  const home = join(root, 'verify');
  return { root, home, jobs: join(home, 'jobs'), requests: join(home, 'requests'), runs: join(home, 'runs'), lock: join(home, '.lock') };
}

export function ensureDirs(dirs) {
  for (const d of [dirs.home, dirs.jobs, dirs.requests, dirs.runs]) mkdirSync(d, { recursive: true, mode: 0o700 });
  return dirs;
}

/** tmp + fsync + rename：读者要么看到旧文件要么看到新文件，崩溃只会留下 .tmp。 */
export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = join(dirname(file), `.${file.split('/').pop()}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`);
  const fd = openSync(tmp, 'w', 0o600);
  try { writeSync(fd, JSON.stringify(value, null, 2)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, file);
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

/**
 * 目录锁（mkdir 原子）。持有者进程已经不在了才回收；持有者还活着就等，超时报错而不是硬抢：
 * 宁可让一次提交失败重试，也不让两个写者同时进入临界区。临界区只做毫秒级的文件读写。
 */
export function withLock(dirs, fn, { timeoutMs = 5000, now = Date.now } = {}) {
  mkdirSync(dirs.home, { recursive: true, mode: 0o700 });
  const deadline = now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(dirs.lock, { mode: 0o700 });
      writeFileSync(join(dirs.lock, 'owner'), JSON.stringify({ pid: process.pid, at: now() }), { mode: 0o600 });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let owner;
      try { owner = JSON.parse(readFileSync(join(dirs.lock, 'owner'), 'utf8')); } catch { /* 创建者还没写完 owner，或已经释放 */ }
      let stale = false;
      if (owner) stale = !pidAlive(owner.pid);
      else { try { stale = now() - statSync(dirs.lock).mtimeMs > 10_000; } catch { continue; } }
      if (stale) {
        // 先改名再删：两个等待者同时判定「过期」时，只有一个改名成功；改完再核对一次持有者，抢到活锁就还回去
        const parked = `${dirs.lock}.stale-${randomBytes(3).toString('hex')}`;
        try { renameSync(dirs.lock, parked); } catch { continue; }
        let after; try { after = JSON.parse(readFileSync(join(parked, 'owner'), 'utf8')); } catch { /* 无 owner：确实是残骸 */ }
        if (after && pidAlive(after.pid)) { try { renameSync(parked, dirs.lock); } catch { rmSync(parked, { recursive: true, force: true }); } }
        else rmSync(parked, { recursive: true, force: true });
        continue;
      }
      if (now() > deadline) throw new VerifyError('LOCK_TIMEOUT', `验证目录被另一个进程占用超过 ${timeoutMs} 毫秒`);
      sleepSync(10);
    }
  }
  try { return fn(); } finally { rmSync(dirs.lock, { recursive: true, force: true }); }
}

/* ------------------------------ 标识与校验 ------------------------------ */

const JOB_ID = /^vj-\d{14}-[0-9a-f]{6}$/;
export const assertJobId = (id) => {
  if (typeof id !== 'string' || !JOB_ID.test(id)) throw new VerifyError('BAD_REQUEST', 'jobId 格式不正确');
  return id;
};
const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14);
export const newJobId = ({ now = Date.now, random = () => randomBytes(3).toString('hex') } = {}) => `vj-${utcStamp(now())}-${random()}`;
export function dedupKeyOf({ profile, target, revisionId, workspace, gateOptions }) {
  if (!revisionId) return null;
  let extra = '';
  if (gateOptions && typeof gateOptions === 'object') {
    const { progressFile: _ignored, ...stable } = gateOptions;
    const keys = Object.keys(stable).sort();
    if (keys.length) extra = `\0${JSON.stringify(Object.fromEntries(keys.map((k) => [k, stable[k]])))}`;
  }
  return createHash('sha256').update(`${profile}\0${target}\0${revisionId}${workspace ? `\0${workspace}` : ''}${extra}`).digest('hex');
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const RUNTIMES = ['pi', 'codex', 'antigravity'];
const REQUEST_FIELDS = ['idempotencyKey', 'profile', 'target', 'notifySession', 'requester', 'revisionId', 'revisionDirty', 'workspace', 'gateOptions'];
const GATE_OPTION_FIELDS = ['base', 'baselineSlot', 'full', 'maxAgeSeconds', 'controller', 'progressFile'];
const SHA_RE = /^[0-9a-f]{7,40}$/i;
const SAFE_REL_JSON = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9._-]+)?\.json$/;
const hasControl = (s) => /[\u0000-\u001f\u007f]/.test(s);
const bad = (message) => new VerifyError('BAD_REQUEST', message);

function validateGateOptions(raw, profile) {
  if (raw === null || raw === undefined) return null;
  if (profile !== 'deploy-gate' && profile !== 'deploy-fast') throw bad('只有 deploy-gate / deploy-fast 方案接受 gateOptions');
  if (typeof raw !== 'object' || Array.isArray(raw)) throw bad('gateOptions 必须是对象');
  const extra = Object.keys(raw).filter((k) => !GATE_OPTION_FIELDS.includes(k));
  if (extra.length) throw bad(`gateOptions 里有不认识的字段：${extra.slice(0, 5).join('、')}`);
  const out = {};
  if (raw.base !== undefined && raw.base !== null) {
    if (typeof raw.base !== 'string' || (raw.base !== 'unknown' && !SHA_RE.test(raw.base))) throw bad('gateOptions.base 必须是提交哈希或 unknown');
    out.base = raw.base;
  }
  if (raw.baselineSlot !== undefined && raw.baselineSlot !== null) {
    if (raw.baselineSlot !== 'blue' && raw.baselineSlot !== 'green') throw bad('gateOptions.baselineSlot 只能是 blue 或 green');
    out.baselineSlot = raw.baselineSlot;
  }
  if (raw.full !== undefined) {
    if (typeof raw.full !== 'boolean') throw bad('gateOptions.full 必须是布尔值');
    out.full = raw.full;
  }
  if (raw.maxAgeSeconds !== undefined && raw.maxAgeSeconds !== null) {
    if (!Number.isInteger(raw.maxAgeSeconds) || raw.maxAgeSeconds < -1 || raw.maxAgeSeconds > 30 * 86400) throw bad('gateOptions.maxAgeSeconds 必须是有效整数');
    out.maxAgeSeconds = raw.maxAgeSeconds;
  }
  if (raw.controller !== undefined && raw.controller !== null) {
    if (!['control', 'repo', 'slot'].includes(raw.controller)) throw bad('gateOptions.controller 只能是 control、repo 或 slot');
    out.controller = raw.controller;
  }
  if (raw.progressFile !== undefined && raw.progressFile !== null) {
    if (typeof raw.progressFile !== 'string' || raw.progressFile.length > 120 || !SAFE_REL_JSON.test(raw.progressFile) || raw.progressFile.split('/').includes('..')) throw bad('gateOptions.progressFile 必须是受限的相对 JSON 路径');
    out.progressFile = raw.progressFile;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 严格校验请求：未知字段一律拒绝；请求里只能出现具名 profile 与目标，不允许命令字符串（命令由 profiles 决定）。
 * profiles：允许的 profile 名集合；targetOk(profile, target)：目标是否登记过（默认只做格式检查）。
 */
export function validateRequest(input, { profiles, targetOk = () => true } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('请求必须是对象');
  const extra = Object.keys(input).filter((k) => !REQUEST_FIELDS.includes(k));
  if (extra.length) throw bad(`请求里有不认识的字段：${extra.slice(0, 5).join('、')}`);
  const { idempotencyKey, profile, target, notifySession = null, requester = null, revisionId = null, revisionDirty = null, workspace = null, gateOptions = null } = input;
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 200 || hasControl(idempotencyKey)) throw bad('idempotencyKey 需要 8–200 个可见字符');
  if (typeof profile !== 'string' || !NAME.test(profile)) throw bad('profile 格式不正确');
  if (profiles && ![...profiles].includes(profile)) throw new VerifyError('UNKNOWN_PROFILE', `没有这个验证方案：${profile}`);
  if (typeof target !== 'string' || !NAME.test(target)) throw bad('target 格式不正确');
  if (!targetOk(profile, target)) throw new VerifyError('UNKNOWN_TARGET', `${profile} 不支持目标：${target}`);
  if (notifySession !== null && (typeof notifySession !== 'string' || !SESSION_ID.test(notifySession))) throw bad('notifySession 格式不正确');
  let req = null;
  if (requester !== null) {
    if (typeof requester !== 'object' || Array.isArray(requester) || Object.keys(requester).some((k) => !['sessionId', 'runtimeKind', 'turnNo'].includes(k))) throw bad('requester 只能包含 sessionId、runtimeKind 与 turnNo');
    if (requester.sessionId !== undefined && (typeof requester.sessionId !== 'string' || !SESSION_ID.test(requester.sessionId))) throw bad('requester.sessionId 格式不正确');
    if (requester.runtimeKind !== undefined && !RUNTIMES.includes(requester.runtimeKind)) throw bad('requester.runtimeKind 不认识');
    if (requester.turnNo !== undefined && (!Number.isSafeInteger(requester.turnNo) || requester.turnNo < 1)) throw bad('requester.turnNo 格式不正确');
    req = { ...requester };
  }
  if (revisionId !== null && (typeof revisionId !== 'string' || revisionId.length === 0 || revisionId.length > 128 || hasControl(revisionId))) throw bad('revisionId 格式不正确');
  if (revisionDirty !== null && typeof revisionDirty !== 'boolean') throw bad('revisionDirty 必须是布尔值');
  // workspace 只是「要在哪个目录上验证」的声明；是否在允许的根目录内由 worker 用 realpath 校验，这里只做格式检查
  if (workspace !== null && (typeof workspace !== 'string' || workspace.length > 500 || !workspace.startsWith('/') || hasControl(workspace) || workspace.split('/').includes('..'))) throw bad('workspace 必须是不含 .. 的绝对路径');
  const validatedGateOptions = validateGateOptions(gateOptions, profile);
  return { idempotencyKey, profile, target, notifySession, requester: req, revisionId, revisionDirty, workspace, ...(validatedGateOptions ? { gateOptions: validatedGateOptions } : {}) };
}

/* ------------------------------ 读取 ------------------------------ */

const jobFile = (dirs, id) => join(dirs.jobs, `${assertJobId(id)}.json`);
const JOB_FILE = /^vj-\d{14}-[0-9a-f]{6}\.json$/;

/** 读取一个 Job。返回 { ok:true, job } 或 { ok:false, reason: 'missing' | 'corrupt' | 'schema' }，不抛错，坏文件不会拖垮整个列表。 */
export function readJob(dirs, id) {
  let raw;
  try { raw = readFileSync(jobFile(dirs, id), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { ok: false, reason: 'missing' }; throw e; }
  let job;
  try { job = JSON.parse(raw); } catch { return { ok: false, reason: 'corrupt' }; }
  if (!job || job.schema !== JOB_SCHEMA || job.jobId !== id || !STATES.includes(job.state)) return { ok: false, reason: 'schema' };
  return { ok: true, job };
}

/** 最近的 Job（按创建时间倒序）。读不了的文件记入 skipped，调用方可以提示，但不影响其余结果。 */
export function listJobs(dirs, { target, profile, states, limit } = {}) {
  let names = [];
  try { names = readdirSync(dirs.jobs).filter((n) => JOB_FILE.test(n)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const jobs = [], skipped = [];
  for (const n of names) {
    const id = n.slice(0, -5), r = readJob(dirs, id);
    if (!r.ok) { if (r.reason !== 'missing') skipped.push({ jobId: id, reason: r.reason }); continue; }
    const j = r.job;
    if (target && j.target !== target) continue;
    if (profile && j.profile !== profile) continue;
    if (states && !states.includes(j.state)) continue;
    jobs.push(j);
  }
  jobs.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.jobId < b.jobId ? 1 : -1));
  return { jobs: limit ? jobs.slice(0, limit) : jobs, skipped };
}

/* ------------------------------ 创建 ------------------------------ */

const iso = (ms) => new Date(ms).toISOString();

function blankJob(req, jobId, ms) {
  return {
    schema: JOB_SCHEMA, jobId, idempotencyKey: req.idempotencyKey, dedupKey: dedupKeyOf(req),
    profile: req.profile, target: req.target, workspace: req.workspace, requester: req.requester, notifySession: req.notifySession,
    ...(req.gateOptions ? { gateOptions: req.gateOptions } : {}),
    revision: { id: req.revisionId, dirty: req.revisionDirty, basis: null },
    state: 'created', stateReason: null,
    createdAt: iso(ms), queuedAt: null, startedAt: null, endedAt: null, heartbeatAt: null,
    history: [{ state: 'created', at: iso(ms) }],
    plan: null, notification: null, steps: [], timings: { queueMs: null, runMs: null, totalMs: null }, report: null,
  };
}

/**
 * 提交一个验证请求。返回 { job, created, deduped, superseded }。
 *  - 同一个 idempotencyKey：返回已有的 Job（无论它现在处于什么状态），created=false。
 *  - 没有幂等命中，但同一 profile + target + revision 已有未结束的 Job：返回它，deduped=true。revision 未知时不做去重。
 *  - supersede=true（轻量检查类 profile）：同一 profile + target 下 revision 不同、还没结束的旧 Job 会被写上取消标记，
 *    由 worker 去终止；这里只写标记，不改它们的状态（单写者）。
 */
export function submit(dirs, input, { profiles, targetOk, supersede = false, now = Date.now, random } = {}) {
  const req = validateRequest(input, { profiles, targetOk });
  ensureDirs(dirs);
  return withLock(dirs, () => {
    const { jobs } = listJobs(dirs);
    const same = jobs.find((j) => j.idempotencyKey === req.idempotencyKey);
    if (same) return { job: same, created: false, deduped: false, superseded: [] };
    const key = dedupKeyOf(req);
    if (key) {
      const live = jobs.find((j) => j.dedupKey === key && isActive(j.state));
      if (live) return { job: live, created: false, deduped: true, superseded: [] };
    }
    const ms = now();
    let jobId = newJobId({ now: () => ms, ...(random ? { random } : {}) });
    while (existsSync(jobFile(dirs, jobId))) jobId = newJobId({ now: () => ms, ...(random ? { random } : {}) });
    const job = blankJob(req, jobId, ms);
    writeJsonAtomic(join(dirs.requests, `${jobId}.json`), { schema: REQUEST_SCHEMA, jobId, requestedAt: iso(ms), ...req });
    writeJsonAtomic(jobFile(dirs, jobId), job);
    const superseded = [];
    if (supersede && req.revisionId) {
      for (const old of jobs) {
        if (old.profile === req.profile && old.target === req.target && (old.workspace ?? null) === (req.workspace ?? null) && isActive(old.state) && old.revision?.id !== req.revisionId) {
          markCancel(dirs, old.jobId, { by: 'supersede', reason: `被更新的版本 ${jobId} 取代`, now: () => ms });
          superseded.push(old.jobId);
        }
      }
    }
    return { job, created: true, deduped: false, superseded };
  });
}

/* ------------------------------ 取消标记 ------------------------------ */

const cancelFile = (dirs, id) => join(dirs.requests, `${assertJobId(id)}.cancel`);

function markCancel(dirs, jobId, { by = 'session', reason = null, now = Date.now } = {}) {
  const file = cancelFile(dirs, jobId);
  if (!existsSync(file)) writeJsonAtomic(file, { jobId, at: iso(now()), by, reason });
  return readCancel(dirs, jobId);
}

/** 请求取消：幂等。Job 不存在报 NOT_FOUND；已经是终态则不写标记，直接返回当前状态（取消对终态是空操作）。 */
export function requestCancel(dirs, jobId, { by = 'session', reason = null, now = Date.now } = {}) {
  const r = readJob(dirs, jobId);
  if (!r.ok) throw new VerifyError(r.reason === 'missing' ? 'NOT_FOUND' : 'CORRUPT', r.reason === 'missing' ? `没有这个 Job：${jobId}` : `Job 文件不可读：${jobId}（${r.reason}）`);
  if (isTerminal(r.job.state)) return { job: r.job, requested: false };
  markCancel(dirs, jobId, { by, reason, now });
  return { job: r.job, requested: true };
}

export function readCancel(dirs, jobId) {
  try { return JSON.parse(readFileSync(cancelFile(dirs, jobId), 'utf8')); } catch { return null; }
}

/* ------------------------------ 状态迁移（worker 单写者） ------------------------------ */

/** patch 只能改这些字段；state 必须走 transition，其余字段（身份、时间戳、幂等键）创建后不可改。 */
const PATCHABLE = ['steps', 'heartbeatAt', 'revision', 'report', 'plan', 'notification'];

function loadOrThrow(dirs, jobId) {
  const r = readJob(dirs, jobId);
  if (!r.ok) throw new VerifyError(r.reason === 'missing' ? 'NOT_FOUND' : 'CORRUPT', r.reason === 'missing' ? `没有这个 Job：${jobId}` : `Job 文件不可读：${jobId}（${r.reason}）`);
  return r.job;
}
function applyPatch(job, patch = {}) {
  const keys = Object.keys(patch);
  const illegal = keys.filter((k) => !PATCHABLE.includes(k));
  if (illegal.length) throw new VerifyError('BAD_PATCH', `不能修改这些字段：${illegal.join('、')}`);
  return { ...job, ...patch };
}
function withTimings(job) {
  const t = (s) => (s ? Date.parse(s) : null);
  const created = t(job.createdAt), started = t(job.startedAt), ended = t(job.endedAt);
  return { ...job, timings: {
    queueMs: created === null ? null : (started ?? ended) === null ? null : (started ?? ended) - created,
    runMs: started !== null && ended !== null ? ended - started : null,
    totalMs: created !== null && ended !== null ? ended - created : null,
  } };
}

/**
 * 迁移状态。非法迁移抛 BAD_TRANSITION；目标就是当前状态且已是终态时返回 changed=false（取消、重复收尾都是空操作）。
 * 到 queued / running / 终态时分别记 queuedAt / startedAt（只记第一次）/ endedAt，并重算耗时。
 */
export function transition(dirs, jobId, to, { reason = null, patch, now = Date.now } = {}) {
  const job = loadOrThrow(dirs, jobId);
  if (job.state === to && isTerminal(to)) return { job, changed: false };
  if (!canTransition(job.state, to)) throw new VerifyError('BAD_TRANSITION', `不能从 ${job.state} 迁移到 ${to}`, { from: job.state, to });
  const at = iso(now());
  let next = applyPatch(job, patch);
  next = { ...next, state: to, stateReason: reason, history: [...job.history, { state: to, at, ...(reason ? { reason } : {}) }] };
  if (to === 'queued') next.queuedAt = at;
  if (to === 'running' && !job.startedAt) next.startedAt = at;
  if (isTerminal(to)) next.endedAt = at;
  next = withTimings(next);
  writeJsonAtomic(jobFile(dirs, jobId), next);
  return { job: next, changed: true };
}

/** 更新步骤、心跳、版本、报告；已经是终态的 Job 只允许补写 report（收尾时先迁移再写报告的顺序不能卡住）。 */
export function patchJob(dirs, jobId, patch) {
  const job = loadOrThrow(dirs, jobId);
  if (isTerminal(job.state) && Object.keys(patch).some((k) => k !== 'report' && k !== 'notification')) throw new VerifyError('BAD_PATCH', `${job.state} 状态的 Job 只能补写报告与通知记录`);
  const next = applyPatch(job, patch);
  writeJsonAtomic(jobFile(dirs, jobId), next);
  return next;
}

export const heartbeat = (dirs, jobId, { now = Date.now } = {}) => patchJob(dirs, jobId, { heartbeatAt: iso(now()) });

/** 运行中的 Job 心跳超过 staleMs（默认 30 秒）：看管它的 worker 可能已经挂了。 */
export function workerStale(job, { now = Date.now, staleMs = 30_000 } = {}) {
  if (job.state !== 'running' && job.state !== 'recovering') return false;
  const last = Date.parse(job.heartbeatAt ?? job.startedAt ?? job.createdAt);
  return Number.isFinite(last) && now() - last > staleMs;
}

/* ------------------------------ 清理 ------------------------------ */

/**
 * 保留最近 keep 个终态 Job，且不超过 maxAgeMs；未结束的 Job 永远不删。
 * 同时清理被删 Job 的请求副本、取消标记与运行目录，以及超过 1 小时的遗留 .tmp。
 */
export function prune(dirs, { keep = 100, maxAgeMs = 14 * 24 * 3600_000, now = Date.now } = {}) {
  ensureDirs(dirs);
  return withLock(dirs, () => {
    const { jobs } = listJobs(dirs);
    const finished = jobs.filter((j) => isTerminal(j.state));           // 已按创建时间倒序
    const cutoff = now() - maxAgeMs;
    const remove = finished.filter((j, i) => i >= keep || Date.parse(j.endedAt ?? j.createdAt) < cutoff);
    for (const j of remove) {
      rmSync(jobFile(dirs, j.jobId), { force: true });
      rmSync(join(dirs.requests, `${j.jobId}.json`), { force: true });
      rmSync(cancelFile(dirs, j.jobId), { force: true });
      rmSync(join(dirs.runs, j.jobId), { recursive: true, force: true });
    }
    let tmpRemoved = 0;
    for (const d of [dirs.jobs, dirs.requests]) {
      let names = []; try { names = readdirSync(d); } catch { continue; }
      for (const n of names) {
        if (!n.startsWith('.') || !n.endsWith('.tmp')) continue;
        try { if (now() - statSync(join(d, n)).mtimeMs > 3600_000) { unlinkSync(join(d, n)); tmpRemoved++; } } catch { /* 已被别人清掉 */ }
      }
    }
    return { removed: remove.map((j) => j.jobId), tmpRemoved };
  });
}
