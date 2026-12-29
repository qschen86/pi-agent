// 门禁 flaky 自动隔离（docs/requirements/gate-flaky-quarantine）。
//
// 名单只由门禁写：门禁在全机唯一的重型 gate 锁内更新它，所以没有并发写；错误统计与设置页只读。
// 隔离 = 仍然运行、结果照常记录，但红了不拦部署。夜间回归（--no-quarantine）和「被改动的测试文件」不受隔离影响。
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SMOKE_TESTS } from './test-plan.mjs';

export const FLAKY_LOG = 'flaky-tests.jsonl';
export const QUARANTINE_FILE = 'quarantine.json';
export const QUARANTINE_LOG = 'quarantine-log.jsonl';
/** 7 天内「复跑才通过」达到这个次数就隔离 */
export const FLAKY_THRESHOLD = 3;
export const FLAKY_WINDOW_DAYS = 7;
export const QUARANTINE_TTL_DAYS = 14;
/** 同时隔离的上限：超过说明整体在恶化，不再继续藏 */
export const QUARANTINE_MAX = 12;
export const RECOVERED_QUARANTINE_MAX = 3;
/** 隔离期间连续这么多次都红，说明不再是时好时坏而是真坏了：自动恢复阻塞 */
export const RED_STREAK_RELEASE = 3;
/** 同一文件连续这么多次「超时类放行」，就不再当作偶发：按真实失败拦下 */
export const TIMEOUT_WAIVE_STREAK = 2;
const RUNS_KEPT = 10;
const DAY_MS = 86_400_000;

// 旧版 lastSuccessAt 不能证明严格全量已恢复。启用后，跨两天失败或 36 小时断档才加严。
export function readRegressionGuard(root, now = Date.now()) {
  let state;
  try { state = JSON.parse(readFileSync(join(root, 'control/nightly-regression.json'), 'utf8')).assurance; } catch { /* 首次启用前 */ }
  const age = now - Date.parse(state?.lastVerifiedAt);
  const enabled = state?.version === 1 && age >= 0;
  const degraded = enabled && (age > 36 * 3600_000 || state.failedDays >= 2);
  return { enabled, degraded, failedFiles: new Set(degraded && Array.isArray(state.failedFiles) ? state.failedFiles : []) };
}

/** 只隔离浏览器用例；固定关键检查永不隔离（控制器测试不在 vitest 清单里，天然不会进来）。 */
export function eligible(file) {
  return /-browser\.test\.ts$/.test(file) && !SMOKE_TESTS.includes(file);
}

const emptyState = () => ({ version: 1, entries: [], released: [], runs: {} });

export function loadState(cacheDir) {
  try {
    const s = JSON.parse(readFileSync(join(cacheDir, QUARANTINE_FILE), 'utf8'));
    if (s?.version !== 1) return emptyState();
    return { ...emptyState(), ...s, entries: Array.isArray(s.entries) ? s.entries : [], released: Array.isArray(s.released) ? s.released : [], runs: s.runs && typeof s.runs === 'object' ? s.runs : {} };
  } catch { return emptyState(); }
}

function saveState(cacheDir, state) {
  mkdirSync(cacheDir, { recursive: true });
  const file = join(cacheDir, QUARANTINE_FILE), tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  renameSync(tmp, file);
}

/** 未过期的隔离项（文件名集合）。 */
export function activeFiles(state, now = Date.now()) {
  return new Set(state.entries.filter(e => Date.parse(e.expiresAt) > now && eligible(e.file)).map(e => e.file));
}

/**
 * 把计划里的测试拆成「阻塞」和「隔离（不拦）」两组。
 * 被改动的测试文件永远阻塞：改了它就要证明它是好的，通过后还会自动解除隔离。
 */
export function splitAdvisory(tests, changedFiles, state, now = Date.now()) {
  const active = activeFiles(state, now), changed = new Set(changedFiles);
  const advisory = tests.filter(f => active.has(f) && !changed.has(f));
  return { blocking: tests.filter(f => !advisory.includes(f)), advisory };
}

/** 近 FLAKY_WINDOW_DAYS 天内每个文件「复跑才通过」的次数；after 里有时刻的文件只算那个时刻之后的（解除隔离后旧账不再算）。 */
export function flakyCounts(cacheDir, now = Date.now(), after = new Map(), since = 0) {
  const counts = new Map();
  let text = '';
  try { text = readFileSync(join(cacheDir, FLAKY_LOG), 'utf8'); } catch { return counts; }
  for (const line of text.split('\n')) {
    if (!line) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    const at = Date.parse(r.at);
    if (!Number.isFinite(at) || at > now || at <= since || now - at > FLAKY_WINDOW_DAYS * DAY_MS) continue;
    for (const f of r.files ?? []) if (at > (after.get(f) ?? 0)) counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return counts;
}

/**
 * 同一文件近 FLAKY_WINDOW_DAYS 天内连续「超时类放行」的次数；中间夹着别的记录（例如复跑通过）就从头算。
 * 用于超时类偶发放行的升级判据：连续 TIMEOUT_WAIVE_STREAK 次就不再放行，交回原来的「串行复跑仍红才拦」路径。
 */
export function timeoutWaiveStreak(file, cacheDir, now = Date.now()) {
  const records = [];
  let text = '';
  try { text = readFileSync(join(cacheDir, FLAKY_LOG), 'utf8'); } catch { return 0; }
  for (const line of text.split('\n')) {
    if (!line.includes(file)) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if ((r.files ?? []).includes(file)) records.push(r);
  }
  let n = 0;
  for (const r of records.reverse()) {
    if (now - Date.parse(r.at) > FLAKY_WINDOW_DAYS * DAY_MS) break;
    if (r.reason !== 'timeout-waived') break;
    n++;
  }
  return n;
}

const note = (cacheDir, now, entry) => {
  try { appendFileSync(join(cacheDir, QUARANTINE_LOG), `${JSON.stringify({ at: new Date(now).toISOString(), ...entry })}\n`); } catch { /* 日志写不进不影响门禁 */ }
};

/**
 * 刚解除隔离（7 天内）的文件：这段时间里不再享受超时类偶发放行，红/超时都走复跑路径，
 * 避免刚解除就靠放行又悄悄红回来。
 */
export function recentlyReleasedFiles(state, now = Date.now(), windowDays = FLAKY_WINDOW_DAYS) {
  const since = now - windowDays * DAY_MS;
  return new Set((state?.released ?? [])
    .filter(r => { const at = Date.parse(r?.at); return Number.isFinite(at) && at > since && at <= now; })
    .map(r => r.file));
}

function appendRun(state, file, run) {
  const runs = (state.runs[file] ??= []);
  runs.push(run);
  if (runs.length > RUNS_KEPT) runs.splice(0, runs.length - RUNS_KEPT);
}

// 重型门禁锁内调用。失败的夜检只中断对应文件的连续通过，不做名单增减或首次成功复核。
export function recordNightlyFailures({ cacheDir, files, now = Date.now() }) {
  if (!files.size) return;
  const state = loadState(cacheDir);
  const failed = [...activeFiles(state, now)].filter(file => files.has(file));
  if (!failed.length) return;
  for (const file of failed) {
    appendRun(state, file, { at: new Date(now).toISOString(), ok: false, source: 'nightly' });
    delete state.pendingFixed?.[file];
  }
  saveState(cacheDir, state);
  for (const file of failed) note(cacheDir, now, { action: 'reset', file, reason: 'nightly-failure' });
}

/**
 * 一次门禁运行结束后更新名单（调用方持有重型 gate 锁）：
 *  - advisory：本次隔离文件的结果 Map<文件, 是否通过>；
 *  - fixed：被改动、阻塞通过、且不是靠复跑通过的隔离文件；连续两次门禁都这样通过才解除，
 *    中间有任何一次没通过就清掉观察记录，避免偶发通过就放回阻塞名单；
 *  - review：严格全量通过后的首轮绿文件，和近 7 天三次独立通过交叉验证；
 *  - 恢复后不因历史候补项马上填满空位，保留现有未证实的隔离项，只限制新增。
 * 返回 { added, released, pending }，供门禁打印。
 */
export function evolve({ cacheDir, now = Date.now(), advisory = new Map(), fixed = [], review }) {
  const state = loadState(cacheDir);
  const added = [], released = [];
  const release = (file, reason, extra = {}) => {
    state.entries = state.entries.filter(e => e.file !== file);
    state.released.push({ file, at: new Date(now).toISOString(), reason, ...extra });
    released.push({ file, reason });
    note(cacheDir, now, { action: 'release', file, reason, ...extra });
  };
  for (const [file, ok] of advisory) appendRun(state, file, { at: new Date(now).toISOString(), ok });
  for (const e of [...state.entries]) {
    if (Date.parse(e.expiresAt) <= now) { release(e.file, 'expired'); continue; }
    const runs = state.runs[e.file] ?? [];
    const since = runs.filter(r => Date.parse(r.at) >= Date.parse(e.since));
    // 夜检只补记失败，不用这种单向记录判定日常门禁连续红。
    const observed = since.filter(r => r.source !== 'nightly');
    if (observed.length >= RED_STREAK_RELEASE && observed.slice(-RED_STREAK_RELEASE).every(r => !r.ok)) release(e.file, 'red-streak', { suspectedRegression: true });
    else if (review?.has(e.file)) {
      const recent = since.slice(-3);
      if (new Set(recent.map(r => r.at)).size === 3 && recent.every(r => r.ok === true && Date.parse(r.at) <= now && now - Date.parse(r.at) <= FLAKY_WINDOW_DAYS * DAY_MS)) {
        release(e.file, 'verified');
      }
    }
  }
  const pendingFixed = state.pendingFixed && typeof state.pendingFixed === 'object' ? { ...state.pendingFixed } : {};
  let pendingChanged = false;
  const fixedSet = new Set(fixed);
  for (const file of Object.keys(pendingFixed)) if (!fixedSet.has(file) || !state.entries.some(e => e.file === file)) { delete pendingFixed[file]; pendingChanged = true; }
  for (const file of fixed) if (state.entries.some(e => e.file === file)) {
    if (pendingFixed[file]) { delete pendingFixed[file]; pendingChanged = true; release(file, 'fixed'); state.runs[file] = []; }
    else { pendingFixed[file] = now; pendingChanged = true; }
  }
  state.pendingFixed = pendingFixed;
  const releasedAt = new Map();
  for (const r of state.released) releasedAt.set(r.file, Math.max(releasedAt.get(r.file) ?? 0, Date.parse(r.at)));
  if (review) state.reviewedAt ??= new Date(now).toISOString();
  const counts = review ? new Map() : flakyCounts(cacheDir, now, releasedAt, Date.parse(state.reviewedAt) || 0);
  const recentlySuspect = new Set(state.released.filter(r => ['red-streak', 'verified'].includes(r.reason) && now - Date.parse(r.at) < FLAKY_WINDOW_DAYS * DAY_MS).map(r => r.file));
  const candidates = [...counts].filter(([f, n]) => n >= FLAKY_THRESHOLD && eligible(f) && !state.entries.some(e => e.file === f) && !recentlySuspect.has(f)).sort((a, b) => b[1] - a[1]);
  for (const [file, n] of candidates) {
    if (state.entries.length >= (state.reviewedAt ? RECOVERED_QUARANTINE_MAX : QUARANTINE_MAX)) { note(cacheDir, now, { action: 'skip', file, reason: 'cap', count: n }); continue; }
    state.entries.push({ file, since: new Date(now).toISOString(), expiresAt: new Date(now + QUARANTINE_TTL_DAYS * DAY_MS).toISOString(), count: n });
    state.runs[file] = [];
    added.push({ file, count: n });
    note(cacheDir, now, { action: 'add', file, count: n });
  }
  state.released = state.released.filter(r => now - Date.parse(r.at) < 30 * DAY_MS);
  for (const file of Object.keys(state.runs)) if (!state.entries.some(e => e.file === file) && !state.runs[file].length) delete state.runs[file];
  if (review || added.length || released.length || advisory.size || pendingChanged) saveState(cacheDir, state);
  return { added, released, pending: Object.keys(pendingFixed) };
}
