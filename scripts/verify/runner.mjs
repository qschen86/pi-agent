// 本地验证引擎的步骤执行器（Phase 1 · V2）：起独立进程组、记录退出码、超时 / 取消时整棵进程树清理。
// 设计见 docs/requirements/local-verification-engine/PHASE1-DESIGN.md §7。
//
// 一个步骤 = 一条命令。执行方式：
//   - 命令在新的进程组（detached → setsid）里运行，stdout / stderr 由子进程直接追加写日志文件，
//     所以 runner 自己挂了，日志也不会丢，命令也不会被带走；
//   - 外面包一层极小的 sh，命令结束后把退出码原子写进 <step>.exit：runner（或重启后的 worker）即使没能 wait 到原进程，也能读到结果；
//   - 步骤结束（含超时 / 取消）后，一律清扫它遗留的后台进程，不留孤儿。
//
// 清理一棵进程树靠三层兜底，因为任何单一办法都有盲区：
//   1. 整组信号（-pgid）：覆盖同组的所有后代；
//   2. 运行期间每 intervalMs 记一次进程树，记住出现过的所有后代（含 pid + 启动时间，防 pid 复用）：
//      后代自己 setsid 脱离了进程组、父进程又退出被 launchd 收养，只要被记到过就逃不掉；
//   3. 子进程环境里带唯一标记 PI_VERIFY_TAG，清理时用 `ps eww` 按环境变量再找一遍（尽力而为：读不到进程环境的沙箱里无效）。
// 已知盲区：出生不到一个采样间隔就脱离进程组、父进程立刻退出、又清空了环境变量的守护进程，三层都找不到它。
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------ 环境与命令 ------------------------------ */

/** 与测试门禁同口径：剔除会话带来的平台变量，保证结果与启动者无关。 */
export function sanitizeEnv(base = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (/^(PI_PLATFORM_|PI_CHAT_|PI_RUNTIME_(?!TEST_))/.test(k)) continue;
    env[k] = v;
  }
  return env;
}

export const shellQuote = (s) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/** 外层包装：命令放进 $1 原样交给 sh -c（不拼接、不转义），退出码写 $2（先写 .tmp 再 mv，读者不会读到半个）。 */
const WRAPPER = 'sh -c "$1"; ec=$?; printf %s "$ec" > "$2.tmp" && mv "$2.tmp" "$2"; exit $ec';

/** 追踪到的后代进程（pid → 启动时间）落盘：worker 重启后凭它找回已被收养的孤儿。 */
export const trackFileFor = (exitFile) => exitFile.replace(/\.exit$/, '') + '.pids.json';
export function persistTracked(file, known) {
  try { const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(Object.fromEntries(known)), { mode: 0o600 }); renameSync(tmp, file); } catch { /* 写不了：重启后少一层兜底，不影响运行 */ }
}
export function readTracked(file) {
  try { return new Map(Object.entries(JSON.parse(readFileSync(file, 'utf8'))).map(([pid, lstart]) => [Number(pid), String(lstart)])); } catch { return new Map(); }
}

export function readExitCode(file) {
  try { const t = readFileSync(file, 'utf8').trim(); return /^\d{1,3}$/.test(t) ? Number(t) : null; } catch { return null; }
}

/* ------------------------------ 进程快照 ------------------------------ */

const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})(?:\s+(.*))?$/;

export function parsePs(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const m = PS_ROW.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), stat: m[4], lstart: m[5].replace(/\s+/g, ' '), command: m[6] ?? '' });
  }
  return rows;
}

/** 全系统进程表。env=true 时带上环境变量（体积大，只在清理时用）。 */
export async function psSnapshot({ env = false } = {}) {
  const args = env ? ['eww', '-axo', 'pid=,ppid=,pgid=,stat=,lstart=,command='] : ['-axo', 'pid=,ppid=,pgid=,stat=,lstart='];
  const { stdout } = await execFileP('/bin/ps', args, { maxBuffer: 512 * 1024 * 1024, encoding: 'utf8' });
  return parsePs(stdout);
}

/** 某个 pid 的启动时间（ps lstart，标准化空白）；进程不存在返回 null。pid + 启动时间一起才能确认是同一个进程。 */
export async function processStartTime(pid) {
  try {
    const { stdout } = await execFileP('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' });
    const t = stdout.trim().replace(/\s+/g, ' ');
    return t || null;
  } catch { return null; }
}

/** 进程是否还是记录里的那一个（存活且启动时间一致）。 */
export async function isSameProcess(pid, lstart) {
  return !!lstart && (await processStartTime(pid)) === lstart;
}

/* ------------------------------ 进程树追踪与清理 ------------------------------ */

/**
 * 运行期间定期采样，记住 rootPid 的所有后代（pid → 启动时间）。已记住的进程即使被收养（ppid 变成 1）仍保留，
 * 它们之后生的孩子也继续追踪。
 */
export function createTracker({ rootPid, pgid = rootPid, snapshot = psSnapshot, intervalMs = 200, onChange, initial }) {
  const known = new Map(initial ?? []);
  let timer = null, busy = false;
  function absorb(rows) {
    const kids = new Map();
    for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r); }
    const byPid = new Map(rows.map((r) => [r.pid, r]));
    const before = known.size;
    const queue = rootPid ? [rootPid] : [];
    for (const [pid, lstart] of known) if (byPid.get(pid)?.lstart === lstart) queue.push(pid);
    if (pgid) for (const r of rows) if (r.pgid === pgid && r.pid !== process.pid && !r.stat.startsWith('Z')) { known.set(r.pid, r.lstart); queue.push(r.pid); }
    const seen = new Set();
    while (queue.length) {
      const pid = queue.shift();
      if (seen.has(pid)) continue;
      seen.add(pid);
      for (const c of kids.get(pid) ?? []) { if (!c.stat.startsWith('Z')) known.set(c.pid, c.lstart); queue.push(c.pid); }
    }
    if (known.size !== before) { try { onChange?.(known); } catch { /* 持久化失败不影响追踪 */ } }
  }
  async function tick() {
    if (busy) return;
    busy = true;
    try { absorb(await snapshot()); } catch { /* ps 偶发失败：下一轮再记 */ } finally { busy = false; }
  }
  return {
    known,
    absorb,
    start() { if (!timer) { void tick(); timer = setInterval(tick, intervalMs); timer.unref?.(); } },
    async stop() { if (timer) { clearInterval(timer); timer = null; } await tick(); },
  };
}

const sig = (pid, signal, kill) => { try { kill(pid, signal); return true; } catch { return false; } };

/** 当前还活着、属于这个步骤的进程（已排除僵尸、pid ≤ 1 与 runner 自己）。 */
async function liveTargets({ rootPid, pgid, known, tag, snapshot, snapshotEnv, withEnv, useGroup = true }) {
  const rows = await snapshot();
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const out = new Map();
  const add = (r) => { if (r && r.pid > 1 && r.pid !== process.pid && !r.stat.startsWith('Z')) out.set(r.pid, r); };
  for (const [pid, lstart] of known) { const r = byPid.get(pid); if (r && r.lstart === lstart) add(r); }
  // 进程组与根进程只在「确认是自己的」时才算：pid 可能已被别的进程复用
  if (useGroup) { for (const r of rows) if (r.pgid === pgid) add(r); add(byPid.get(rootPid)); }
  const kids = new Map();
  for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r); }
  const queue = [...(useGroup ? [rootPid] : []), ...out.keys()], seen = new Set();
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    for (const c of kids.get(pid) ?? []) { add(c); queue.push(c.pid); }
  }
  if (withEnv && tag && snapshotEnv) {
    try { for (const r of await snapshotEnv()) if (r.command.includes(`PI_VERIFY_TAG=${tag}`)) add(r); } catch { /* 读不到环境：只靠前两层 */ }
  }
  return [...out.values()];
}

/**
 * 终止一个步骤的整棵进程树：SIGTERM（整组 + 已知后代）→ 等 graceMs → SIGKILL（最多 4 轮，每轮重新找）。
 * 返回仍然活着的 pid（正常应为空）和发过信号的 pid。对已经没有进程的步骤是空操作。
 */
export async function terminateTree({ rootPid, pgid = rootPid, known = new Map(), tag, groupSafe = true, graceMs = 5000, snapshot = psSnapshot, snapshotEnv = () => psSnapshot({ env: true }), kill = process.kill.bind(process), pollMs = 50 }) {
  const ctx = { rootPid, pgid, known, tag, snapshot, snapshotEnv, useGroup: groupSafe };
  const signalled = new Set();
  const hit = (targets, signal) => {
    if (groupSafe && pgid > 1 && pgid !== process.pid) sig(-pgid, signal, kill);
    for (const t of targets) { if (sig(t.pid, signal, kill)) signalled.add(t.pid); }
  };
  let targets = await liveTargets({ ...ctx, withEnv: true });
  if (!targets.length) { if (groupSafe && pgid > 1 && pgid !== process.pid) sig(-pgid, 'SIGKILL', kill); return { leftovers: [], signalled: [] }; }
  hit(targets, 'SIGTERM');
  const deadline = Date.now() + graceMs;
  for (;;) {
    targets = await liveTargets({ ...ctx, withEnv: false });
    if (!targets.length || Date.now() >= deadline) break;
    await sleep(pollMs);
  }
  for (let round = 0; round < 4; round++) {
    targets = await liveTargets({ ...ctx, withEnv: true });
    if (!targets.length) break;
    hit(targets, 'SIGKILL');
    await sleep(100);
  }
  // 给内核一点时间回收，再确认
  const end = Date.now() + 2000;
  for (;;) {
    targets = await liveTargets({ ...ctx, withEnv: false });
    if (!targets.length || Date.now() >= end) break;
    await sleep(pollMs);
  }
  return { leftovers: targets.map((t) => t.pid), signalled: [...signalled] };
}

/* ------------------------------ 执行一个步骤 ------------------------------ */

const DEFAULT_MAX_LOG = 50 * 1024 * 1024;

/**
 * 执行一个步骤并返回结果，不抛错（启动失败也作为结果返回）。
 *   name, argv | shell, cwd, env, timeoutMs, graceMs(默认 5000), logFile, exitFile, maxLogBytes, signal(AbortSignal 取消),
 *   wrap(cmd, args) => [cmd, ...args]（V8 在这里套 Seatbelt）, onUpdate(record)（落盘步骤记录；抛错不影响执行）,
 *   trackIntervalMs, tag
 * 返回 { state: 'succeeded'|'failed'|'timed_out'|'cancelled', exitCode, signal, reason, startedAt, endedAt, ms, leftovers, swept, logBytes }。
 * onUpdate 的记录依次是 state: 'starting'（spawn 之前，已带 tag，崩溃后可按 tag 找回）→ 'running'（带 pid / pgid / pidStartTime）→ 终态。
 */
export async function runStep(o) {
  const { name, argv, shell, cwd, timeoutMs, logFile, exitFile, graceMs = 5000, maxLogBytes = DEFAULT_MAX_LOG, signal, wrap, onUpdate = () => {}, trackIntervalMs = 200 } = o;
  if (!!argv === !!shell) throw new TypeError('runStep 需要 argv 或 shell 其中之一');
  if (!(timeoutMs > 0)) throw new TypeError('runStep 需要 timeoutMs');
  const command = shell ?? argv.map(shellQuote).join(' ');
  const tag = o.tag ?? `vt-${randomBytes(6).toString('hex')}`;
  const trackFile = o.trackFile ?? trackFileFor(exitFile);
  const record = { name, trackFile, command: command.length > 300 ? `${command.slice(0, 300)}…` : command, state: 'starting', tag, logFile, exitFile, timeoutMs, pid: null, pgid: null, pidStartTime: null, startedAt: null, endedAt: null, exitCode: null, signal: null };
  const publish = (patch) => { Object.assign(record, patch); try { onUpdate({ ...record }); } catch { /* 记录写不进去不能拖垮执行 */ } };
  const finish = (r) => { const endedAt = new Date().toISOString(); publish({ state: r.state, endedAt, exitCode: r.exitCode ?? null, signal: r.signal ?? null, reason: r.reason ?? null }); return { exitCode: null, signal: null, reason: null, leftovers: [], swept: 0, logBytes: 0, ...r, startedAt: record.startedAt, endedAt, ms: record.startedAt ? Date.parse(endedAt) - Date.parse(record.startedAt) : 0, tag }; };

  mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(exitFile), { recursive: true, mode: 0o700 });
  rmSync(exitFile, { force: true });
  rmSync(`${exitFile}.tmp`, { force: true });
  if (!existsSync(logFile)) writeFileSync(logFile, '', { mode: 0o600 });
  const note = (text) => { try { appendFileSync(logFile, `\n[verify] ${text}\n`); } catch { /* 日志写不了不影响结果 */ } };

  if (signal?.aborted) { publish({}); return finish({ state: 'cancelled', reason: '开始前已被取消' }); }
  publish({});

  const [cmd, ...args] = (wrap ?? ((c, a) => [c, ...a]))('/bin/sh', ['-c', WRAPPER, 'sh', command, exitFile]);
  let child, fd;
  try {
    fd = openSync(logFile, 'a', 0o600);
    child = spawn(cmd, args, { cwd, env: { ...(o.env ?? sanitizeEnv()), PI_VERIFY_TAG: tag }, detached: true, stdio: ['ignore', fd, fd] });
  } catch (e) {
    if (fd !== undefined) closeSync(fd);
    note(`启动失败：${e.message}`);
    return finish({ state: 'failed', reason: `启动失败：${e.message}` });
  }
  closeSync(fd);
  child.unref();

  const exited = new Promise((resolve) => {
    child.once('exit', (code, sg) => resolve({ code, signal: sg }));
    child.once('error', (e) => resolve({ error: e }));
  });
  const pid = child.pid;
  if (!pid) { const x = await exited; note(`启动失败：${x.error?.message ?? '未知原因'}`); return finish({ state: 'failed', reason: `启动失败：${x.error?.message ?? '未知原因'}` }); }
  const startedAt = new Date().toISOString();
  publish({ state: 'running', pid, pgid: pid, startedAt, pidStartTime: await processStartTime(pid) });

  const tracker = createTracker({ rootPid: pid, pgid: pid, intervalMs: trackIntervalMs, onChange: (known) => persistTracked(trackFile, known) });
  tracker.start();

  // 触发器：超时 / 日志超限 / 取消，三者谁先到谁说了算；命令自己先结束则全部撤销
  let timeoutTimer, logTimer, onAbort;
  const trigger = new Promise((resolve) => {
    timeoutTimer = setTimeout(() => resolve({ why: 'timeout', reason: `步骤 ${name} 超过 ${Math.round(timeoutMs / 1000)} 秒（${timeoutMs} 毫秒），已终止` }), timeoutMs);
    logTimer = setInterval(() => { try { if (statSync(logFile).size > maxLogBytes) resolve({ why: 'log', reason: `步骤 ${name} 的日志超过上限 ${Math.round(maxLogBytes / 1048576)} MB，已终止` }); } catch { /* 日志被删：忽略 */ } }, 500);
    if (signal) { onAbort = () => resolve({ why: 'cancel', reason: `步骤 ${name} 被取消` }); signal.addEventListener('abort', onAbort, { once: true }); }
  });
  const first = await Promise.race([exited.then((x) => ({ exited: x })), trigger.then((t) => ({ trigger: t }))]);
  clearTimeout(timeoutTimer); clearInterval(logTimer); if (onAbort) signal.removeEventListener('abort', onAbort);

  let result;
  if (first.trigger) {
    note(first.trigger.reason);
    const t = await terminateTree({ rootPid: pid, pgid: pid, known: tracker.known, tag, graceMs });
    await exited;
    result = { state: first.trigger.why === 'timeout' ? 'timed_out' : first.trigger.why === 'cancel' ? 'cancelled' : 'failed', reason: first.trigger.reason, leftovers: t.leftovers, swept: t.signalled.length };
  } else {
    const x = first.exited;
    // 命令自己结束了：先看退出码文件（wrapper 写的），没有再用进程退出事件
    const code = readExitCode(exitFile) ?? (x.code ?? null);
    // 命令结束后仍可能留着后台进程（例如它启动的开发服务）：清扫，不留孤儿
    const t = await terminateTree({ rootPid: pid, pgid: pid, known: tracker.known, tag, graceMs: Math.min(graceMs, 500) });
    if (x.error) result = { state: 'failed', reason: `启动失败：${x.error.message}` };
    else if (code === 0) result = { state: 'succeeded', exitCode: 0 };
    else result = { state: 'failed', exitCode: code, signal: x.signal ?? null, reason: x.signal ? `被信号 ${x.signal} 终止` : `退出码 ${code}` };
    result.leftovers = t.leftovers; result.swept = t.signalled.length;
    if (t.signalled.length) note(`步骤结束后清扫了 ${t.signalled.length} 个遗留进程`);
  }
  await tracker.stop();
  let logBytes = 0; try { logBytes = statSync(logFile).size; } catch { /* 无日志 */ }
  return finish({ ...result, logBytes });
}

/* ------------------------------ 重启后重新关联 ------------------------------ */

/**
 * 重新关联一个在 worker 重启前启动的步骤（它不是我们的子进程，不能 wait，只能靠「进程还在不在」和「退出码文件」判断）。
 *   record：job.steps 里保存的步骤记录（需要 pid / pgid / pidStartTime / startedAt / timeoutMs / logFile / exitFile / tag）
 *   signal：取消；onUpdate(record)：与 runStep 相同；pollMs：轮询间隔
 * 判定顺序每轮：退出码文件 → 进程是否还是原来那个 → 取消 → 超时（从**原始开始时间**起算，重启不给它多一次时限）→ 日志上限。
 * 返回 runStep 同形的结果，recovered=true；多一种状态 'lost'：进程已经没了、也没有退出码，无法知道结果。
 * 进程组信号只在「确认组还是自己的」时才发：组长 pid 若已被别的进程复用（启动时间对不上），整组信号与根进程都不动，
 * 只清理 known / 标记里能核对身份的进程。
 */
export async function attachStep(o) {
  const { record, graceMs = 5000, maxLogBytes = DEFAULT_MAX_LOG, signal, onUpdate = () => {}, pollMs = 200, trackIntervalMs = 200 } = o;
  const rec = { ...record };
  const publish = (patch) => { Object.assign(rec, patch); try { onUpdate({ ...rec }); } catch { /* 同 runStep */ } };
  const { logFile, exitFile, tag, pid, pgid } = rec;
  const trackFile = rec.trackFile ?? trackFileFor(exitFile);
  const note = (text) => { try { appendFileSync(logFile, `\n[verify] ${text}\n`); } catch { /* 日志写不了不影响结果 */ } };
  const startMs = Date.parse(rec.startedAt);

  const leaderSame = pid ? await isSameProcess(pid, rec.pidStartTime) : false;
  let groupSafe = false;
  if (pgid) {
    const leaderRow = (await psSnapshot()).find((r) => r.pid === pgid);
    groupSafe = !leaderRow || leaderRow.lstart === rec.pidStartTime;   // 组长不在了（组由残留成员撑着）或还是原来那个
  }
  const tracker = createTracker({ rootPid: leaderSame ? pid : null, pgid: groupSafe ? pgid : null, intervalMs: trackIntervalMs, initial: readTracked(trackFile), onChange: (known) => persistTracked(trackFile, known) });
  tracker.start();
  note(`worker 重启后重新关联步骤 ${rec.name}（pid ${pid}${leaderSame ? '，进程仍在' : '，进程已不在'}）`);

  let outcome = null;
  for (;;) {
    const code = readExitCode(exitFile);
    if (code !== null) { outcome = { natural: true, code }; break; }
    if (!(await isSameProcess(pid, rec.pidStartTime))) {
      await sleep(100);                                           // 包装可能正好在写退出码
      const late = readExitCode(exitFile);
      outcome = late !== null ? { natural: true, code: late } : { lost: true };
      break;
    }
    if (signal?.aborted) { outcome = { why: 'cancel', reason: `步骤 ${rec.name} 被取消` }; break; }
    if (Number.isFinite(startMs) && Date.now() - startMs >= rec.timeoutMs) { outcome = { why: 'timeout', reason: `步骤 ${rec.name} 超过 ${Math.round(rec.timeoutMs / 1000)} 秒（${rec.timeoutMs} 毫秒），已终止` }; break; }
    try { if (statSync(logFile).size > maxLogBytes) { outcome = { why: 'log', reason: `步骤 ${rec.name} 的日志超过上限 ${Math.round(maxLogBytes / 1048576)} MB，已终止` }; break; } } catch { /* 日志被删：忽略 */ }
    await sleep(pollMs);
  }

  const forced = !!outcome.why;
  if (forced) note(outcome.reason);
  const t = await terminateTree({ rootPid: pid, pgid, known: tracker.known, tag, groupSafe, graceMs: forced ? graceMs : Math.min(graceMs, 500) });
  if (!forced && t.signalled.length) note(`步骤结束后清扫了 ${t.signalled.length} 个遗留进程`);
  await tracker.stop();

  let state, exitCode = null, reason = null;
  if (outcome.natural) { exitCode = outcome.code; state = exitCode === 0 ? 'succeeded' : 'failed'; reason = exitCode === 0 ? null : `退出码 ${exitCode}`; }
  else if (outcome.lost) { state = 'lost'; reason = '重新关联时进程已经不存在，也没有退出码，无法确认结果'; note(reason); }
  else { state = outcome.why === 'timeout' ? 'timed_out' : outcome.why === 'cancel' ? 'cancelled' : 'failed'; reason = outcome.reason; }
  const endedAt = new Date().toISOString();
  let logBytes = 0; try { logBytes = statSync(logFile).size; } catch { /* 无日志 */ }
  publish({ state: state === 'lost' ? 'interrupted' : state, endedAt, exitCode, reason });
  return { state, exitCode, signal: null, reason, startedAt: rec.startedAt, endedAt, ms: Number.isFinite(startMs) ? Date.parse(endedAt) - startMs : 0, leftovers: t.leftovers, swept: t.signalled.length, logBytes, tag, recovered: true };
}
