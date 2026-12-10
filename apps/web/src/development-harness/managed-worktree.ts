/**
 * 受管修复会话强制独立 worktree（docs/requirements/development-harness §P0-3）。
 *
 * 平台发起或平台证据驱动的修复会话（自愈修复、从诊断待办发起的修复）改动必须只属于这个会话：
 * 在共享的仓库目录里改，提交时会把别的会话没提交的文件一起带走。自愈的修复会话创建时已经固定 worktree: true；
 * 诊断待办由人在页面上发起，这里在服务端兜底——工作目录在 git 仓库里就一律建 worktree，不看页面勾没勾。
 * 工作目录不在 git 仓库里（比如在别的目录调查）就不强制：那里本来就没有可提交的代码。
 */
import { execFileSync } from "node:child_process";

const cache = new Map<string, { at: number; ok: boolean }>();
const TTL_MS = 60_000;

/** 目录是否在一个已有提交的 git 仓库里（结果缓存一分钟）。 */
export function inGitRepo(workspace: string, now = Date.now()): boolean {
  if (!workspace) return false;
  const hit = cache.get(workspace);
  if (hit && now - hit.at < TTL_MS) return hit.ok;
  let ok = false;
  try {
    execFileSync("git", ["-c", "core.fsmonitor=false", "-C", workspace, "rev-parse", "--verify", "HEAD"], { stdio: "ignore", timeout: 3_000 });
    ok = true;
  } catch { ok = false; }
  cache.set(workspace, { at: now, ok });
  return ok;
}

/** 这条待办发起的会话是否必须用独立 worktree。 */
export function managedRepairRequiresWorktree(isRepairNote: (noteId: string) => boolean, noteId: string, workspace: string): boolean {
  return !!noteId && isRepairNote(noteId) && inGitRepo(workspace);
}
