// 槽位是独立的运行副本。禁止把槽位里的提交当成源码，也不自动覆盖意外改动。
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'core.fsmonitor=false', ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : undefined;
};

export function isSlotSource(root, repo) {
  try { return realpathSync(repo).startsWith(realpathSync(join(root, 'slots')) + sep); }
  catch { return false; }
}

// prepare-commit-msg 也会在 git commit --no-verify 时执行。fetch/checkout 不触发它。
const hook = `#!/bin/sh
echo '部署槽位禁止直接提交。请先保全改动，再到主仓库创建会话工作区。' >&2
exit 1
`;

export function installSlotGuards(root) {
  const slots = join(root, 'slots');
  for (const name of ['blue', 'green']) {
    const dir = join(slots, name);
    if (!existsSync(join(dir, '.git'))) continue;
    const hooks = join(dir, '.git/hooks');
    const path = join(hooks, 'prepare-commit-msg');
    if (realpathSync(dir) !== join(realpathSync(slots), name) || !lstatSync(join(dir, '.git')).isDirectory() ||
        git(dir, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks/prepare-commit-msg') !== join(realpathSync(dir), '.git/hooks/prepare-commit-msg')) {
      throw new Error(`部署槽位 ${name} 的 Git 目录或钩子路径异常，拒绝写入`);
    }
    mkdirSync(hooks, { recursive: true });
    if (!lstatSync(hooks).isDirectory()) throw new Error(`部署槽位 ${name} 的 hooks 目录异常`);
    if (!existsSync(path)) writeFileSync(path, hook, { flag: 'wx', mode: 0o755 });
    const stat = lstatSync(path);
    if (!stat.isFile() || !(stat.mode & 0o100) || readFileSync(path, 'utf8') !== hook) {
      throw new Error(`部署槽位 ${name} 已有其他提交钩子或钩子不可执行，请先核对 ${path}`);
    }
  }
}

// 守候进程在集成前检查，部署脚本取得互斥锁、监督进程校正 current 后再检查一次。
export function slotProblem(root, repo, expectedSlot, expectedHead) {
  const file = join(root, 'control/web-supervisor.json');
  if (!existsSync(file)) return; // 未安装监督进程的旧环境
  let marker;
  try { marker = JSON.parse(readFileSync(file, 'utf8')); }
  catch { return '无法核对线上提交，监督进程记录不可读'; }
  if (marker.protocol !== 2) return;
  const { slot, sha, dead } = marker.running ?? {};
  if (!slot && !expectedSlot) return; // 没有槽位身份时沿用原有服务可用性检查
  if (dead || !Number.isInteger(marker.pid) || marker.pid < 1 ||
      !['blue', 'green'].includes(slot) || !/^[a-f0-9]{40}$/.test(sha ?? '') ||
      (expectedSlot && slot !== expectedSlot)) return '无法核对线上提交，请检查监督进程与部署目录';
  try { process.kill(marker.pid, 0); }
  catch { return '无法核对线上提交，监督进程不在运行'; }
  const head = expectedHead ?? git(join(root, 'slots', slot), 'rev-parse', '--verify', 'HEAD^{commit}');
  if (head !== sha) {
    return `部署目录 ${slot} 的版本为 ${head?.slice(0, 7) ?? '未知'}，实际运行 ${sha.slice(0, 7)}。请先保全改动，再把目录恢复到运行版本，队列将自动继续`;
  }
  if (git(repo, 'cat-file', '-e', sha + '^{commit}') === undefined) {
    return `源码仓库缺少正在运行的提交 ${sha.slice(0, 7)}，请核对仓库并恢复该提交`;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , action, root, ...args] = process.argv;
  if (action === 'install') installSlotGuards(root);
  else if (action === 'check') {
    const issue = slotProblem(root, ...args);
    if (issue) { console.error(issue); process.exitCode = 74; }
  } else throw new Error('未知的部署槽位操作');
}
