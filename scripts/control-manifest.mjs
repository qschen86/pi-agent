// 安装器、守候进程和发布后的只读核对共用清单。所有路径源自受审代码，不按已安装清单读取文件。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const CONTROL_FILES = [
  'control-manifest.mjs', 'control-versions.mjs', 'deploy-slot-guard.mjs', 'deploy-failure-policy.mjs',
  'deployment-actions.mjs', 'deploy-gui.sh', 'deploy-cutover-probe.mjs', 'deploy-verify-gate.mjs',
  'run-test-gate.mjs', 'heavy-gate-lock.mjs', 'flaky-quarantine.mjs', 'gate-differential-policy.mjs',
  'test-durations.mjs', 'test-usage.mjs', 'prepare-dependencies.mjs', 'test-plan.mjs', 'test-graph.mjs',
  'deploy-when-idle.mjs', 'check-asset-versions.mjs', 'design-changelog.mjs', 'check-design-changelog.mjs',
  'css-append-merge.mjs', 'design-polish-gate.mjs', 'design-polish-targets.mjs',
  'design-evidence.mjs', 'lib/design-evidence.mjs', 'lib/asset-version.mjs',
  'gui-service.mjs', 'gui-control-lock.mjs', 'supervisor-client.mjs'
];
export const SCHEDULED_FILES = ['nightly-regression.mjs', 'fast-lane-report.mjs', 'deploy-review.mjs'];
export const SUPERVISOR_FILES = ['control-manifest.mjs', 'web-supervisor.mjs', 'web-proxy.mjs'];

export const readFiles = (dir, names) => new Map(names.map(name => [name, readFileSync(join(dir, name))]));

/** 要安装的文件：入口 + verify/ 下全部 .mjs。返回 Map<相对路径, Buffer>。 */
export function serviceFiles(srcDir = here) {
  const files = new Map();
  const entry = join(srcDir, 'verify-worker.mjs');
  if (!existsSync(entry)) throw new Error(`找不到验证服务入口：${entry}`);
  files.set('verify-worker.mjs', readFileSync(entry));
  files.set('control-manifest.mjs', readFileSync(join(srcDir, 'control-manifest.mjs')));
  const dir = join(srcDir, 'verify');
  if (!existsSync(dir)) throw new Error(`找不到验证服务模块目录：${dir}`);
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.mjs')).sort()) files.set(`verify/${name}`, readFileSync(join(dir, name)));
  for (const need of ['api', 'job-store', 'runner', 'recovery', 'report', 'worker', 'notify', 'profiles', 'revision', 'redact']) {
    if (!files.has(`verify/${need}.mjs`)) throw new Error(`验证服务缺少模块：verify/${need}.mjs`);
  }
  return files;
}

/** 内容哈希前 12 位：同一份文件集合版本相同，改一个字节就变。 */
export function serviceVersion(files) {
  const h = createHash('sha256');
  for (const [name, buf] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) h.update(name).update('\0').update(buf).update('\0');
  return h.digest('hex').slice(0, 12);
}

// 只在常驻进程启动时取一次，不能在查询时重新读取副本替代已加载版本。
export function processVersion(files) {
  const startTime = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', timeout: 3000 }).trim().replace(/\s+/g, ' ');
  return { pid: process.pid, startTime, version: serviceVersion(readFiles(here, files)) };
}
