// 平台自身的版本标识（Phase 1 · V4）：验证结果对应的是哪一版代码。
//   干净工作区：tree:<HEAD 的 git tree 哈希>      —— 与提交历史无关，内容相同则相同
//   有未提交改动：wt:<sha256(tree + 改动 + 未跟踪文件内容)>，dirty=true
// 不是 git 目录时返回 id=null（调用方据此不去重、不做过期判断）。
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_UNTRACKED_BYTES = 8 * 1024 * 1024;

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, '-c', 'core.fsmonitor=false', ...args], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

export function platformRevision(workspace) {
  const top = git(workspace, ['rev-parse', '--show-toplevel']);
  const treeOut = git(workspace, ['rev-parse', 'HEAD^{tree}']);
  if (!top || !treeOut) return { id: null, dirty: null, basis: null };
  const root = top.toString('utf8').trim(), tree = treeOut.toString('utf8').trim();
  const status = git(workspace, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (status === null) return { id: null, dirty: null, basis: null };
  if (status.length === 0) return { id: `tree:${tree}`, dirty: false, basis: 'git-tree' };
  const h = createHash('sha256');
  h.update(tree).update('\0');
  h.update(git(workspace, ['diff', 'HEAD', '--binary', '--no-ext-diff']) ?? Buffer.alloc(0));
  const untracked = (git(workspace, ['ls-files', '--others', '--exclude-standard', '-z']) ?? Buffer.alloc(0)).toString('utf8').split('\0').filter(Boolean).sort();
  for (const rel of untracked) {
    h.update('\0U\0').update(rel).update('\0');
    try { const f = join(root, rel); if (statSync(f).size <= MAX_UNTRACKED_BYTES) h.update(readFileSync(f)); else h.update(`size:${statSync(f).size}`); } catch { h.update('unreadable'); }
  }
  return { id: `wt:${h.digest('hex')}`, dirty: true, basis: 'git-worktree' };
}
