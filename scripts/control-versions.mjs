#!/usr/bin/env node
// 只比较正在服务的发布与控制面。不会加载宿主副本的代码，也不会启动或替换服务。
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CONTROL_FILES, SCHEDULED_FILES, SUPERVISOR_FILES, serviceFiles, serviceVersion } from './control-manifest.mjs';

export { SCHEDULED_FILES };
const exec = promisify(execFile);
const json = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const names = { deploy: '部署控制器', verify: '验证服务', supervisor: 'Web 监督进程', scheduled: '定时脚本' };
const validVersion = v => typeof v === 'string' && /^[a-f0-9]{12}$/.test(v) ? v : null;

function published(root, slotDir) {
  const marker = json(join(root, 'control/web-supervisor.json'));
  const running = marker?.running;
  if (marker?.protocol !== 2 || !Number.isSafeInteger(marker.pid) || marker.pid <= 1
      || !running || running.dead || !['blue', 'green'].includes(running.slot)
      || !/^[0-9a-f]{40}$/.test(running.sha)) return null;
  try {
    process.kill(marker.pid, 0);
    const slot = realpathSync(join(root, 'slots', running.slot));
    // deploy-gui.sh 用 --detach 检出正式槽位，发布标记残留时还须核对磁盘上的实际提交。
    if (realpathSync(join(root, 'current')) !== slot || realpathSync(slotDir) !== slot
        || readFileSync(join(slot, '.git/HEAD'), 'utf8').trim() !== running.sha
        || readFileSync(join(slot, '.deploy-ok'), 'utf8').trim() !== running.sha) return null;
    return { slot, sha: running.sha, marker };
  } catch { return null; }
}

export async function processDigest(claim) {
  if (!Number.isSafeInteger(claim?.pid) || claim.pid <= 1 || !claim.startTime || !validVersion(claim.version)) return null;
  try {
    const { stdout } = await exec('/bin/ps', ['-o', 'lstart=', '-p', String(claim.pid)], { timeout: 3000 });
    return stdout.trim().replace(/\s+/g, ' ') === claim.startTime ? claim.version : null;
  } catch { return null; }
}

function bytes(dir, name) {
  try {
    const file = join(dir, name);
    if (lstatSync(file).isFile()) return readFileSync(file);
  } catch { /* 按缺失记录 */ }
  return null;
}

function compare({ scripts, dir, files, receipt, running }) {
  const expected = new Map(), installed = new Map(), changed = [], missing = [], unavailable = [];
  for (const name of files) {
    const src = bytes(scripts, name);
    // 旧发布可能根本没有新版清单列出的文件。缺少来源时不能判定安装副本丢失。
    if (!src) { unavailable.push(name); continue; }
    expected.set(name, src);
    const dst = bytes(dir, name);
    if (dst) installed.set(name, dst); else missing.push(name);
    if (dst && !src.equals(dst)) changed.push(name);
  }
  const sourceVersion = unavailable.length ? null : serviceVersion(expected);
  const installedVersion = missing.length || unavailable.length ? null : serviceVersion(installed);
  const drift = missing.length || changed.length || (receipt && installedVersion && receipt !== installedVersion)
    || (running && sourceVersion && running !== sourceVersion);
  const state = drift ? 'drift' : unavailable.length || running === null || receipt === null ? 'unknown' : 'current';
  return { state, sourceVersion, installedVersion, receipt, running, changed, missing, unavailable };
}

export async function checkControlVersions({ root, slotDir = join(root, 'current'), publish = false, log = () => {} }) {
  const active = published(root, slotDir);
  if (!active) return null;
  const { slot, sha, marker } = active;
  const scripts = join(slot, 'scripts'), control = join(root, 'control'), verify = join(root, 'verify-service');
  const watcher = json(join(root, 'when-idle/watcher-version.json'));
  const owner = json(join(root, 'when-idle/watcher.pid'));
  const [deployVersion, verifyVersion, supervisorVersion] = await Promise.all([
    watcher?.pid === owner ? processDigest(watcher) : null, processDigest(json(join(root, 'verify/worker.json'))), processDigest(marker)
  ]);
  const groups = {
    deploy: compare({ scripts, dir: control, files: CONTROL_FILES, running: deployVersion,
      receipt: validVersion(json(join(control, 'deploy-manifest.json'))?.version) }),
    supervisor: compare({ scripts, dir: control, files: SUPERVISOR_FILES, running: supervisorVersion }),
  };
  try {
    groups.verify = compare({ scripts, dir: verify, files: [...serviceFiles(scripts).keys()], running: verifyVersion,
      receipt: validVersion(json(join(verify, 'MANIFEST.json'))?.version) });
    if (groups.verify.installedVersion) {
      const actual = serviceVersion(serviceFiles(verify));
      if (actual !== groups.verify.installedVersion) {
        groups.verify.installedVersion = actual;
        groups.verify.state = 'drift';
      }
    }
  } catch { groups.verify = { state: 'unknown', unavailable: ['verify-service'] }; }
  // 没安装的定时任务不要求启用。
  const scheduled = SCHEDULED_FILES.filter(name => existsSync(join(control, name)));
  if (scheduled.length) groups.scheduled = compare({ scripts, dir: control, files: scheduled });
  const report = { schema: 1, sha, checkedAt: new Date().toISOString(), groups,
    ok: Object.values(groups).every(g => g.state === 'current') };
  // 取进程身份期间可能已经切换或回滚，旧进程不能覆盖新发布的检查。
  const latest = published(root, slot);
  if (latest?.sha !== sha || latest.marker.pid !== marker.pid) return null;
  if (publish) {
    const file = join(control, 'versions.json'), tmp = file + '.' + randomUUID();
    const prev = json(file);
    try {
      writeFileSync(tmp, JSON.stringify(report, null, 2), { mode: 0o600 });
      renameSync(tmp, file);
    } finally { rmSync(tmp, { force: true }); }
    if (prev?.sha !== sha || JSON.stringify(prev.groups) !== JSON.stringify(report.groups)) log(versionSummary(report));
  }
  return report;
}

export function versionSummary(report) {
  if (!report) return '控制面版本未核实，运行槽位、发布标记或监督进程记录不一致';
  const issues = Object.entries(names).flatMap(([key, label]) => {
    const state = report.groups?.[key]?.state;
    return !state || state === 'current' ? [] : [label + (state === 'drift' ? '版本不一致' : '版本未核实')];
  });
  return issues.length ? '控制面待核对，' + issues.join('、') + '。请在可信检出运行 node scripts/control-versions.mjs 查看差异。' : '控制面版本一致';
}

export function controlWarning(root, sha) {
  const report = json(join(root, 'control/versions.json'));
  return report?.schema === 1 && report.sha === sha && report.ok === false ? versionSummary(report) : '';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.env.PI_AGENT_GUI_ROOT || join(homedir(), '.pi-agent-gui');
  const report = await checkControlVersions({ root });
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(versionSummary(report));
    for (const [key, group] of Object.entries(report?.groups ?? {})) {
      console.log([names[key], group.state, '发布 ' + (group.sourceVersion ?? '?'), '安装 ' + (group.installedVersion ?? '?'),
        ...(key === 'scheduled' ? [] : ['运行 ' + (group.running ?? '?')])].join('　'));
      for (const field of ['changed', 'missing', 'unavailable']) if (group[field]?.length) console.log('  ' + field + ' ' + group[field].join('、'));
    }
  }
  if (!report?.ok) process.exitCode = report ? 1 : 2;
}
