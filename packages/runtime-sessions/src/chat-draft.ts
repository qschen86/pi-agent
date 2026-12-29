/**
 * 问答阶段出稿（v4.37）：问答会话不用先「开始改」就能出设计稿（preview.html）。
 * 只放开一个草稿区：仓库根目录的 .ui-refinement-runs/（已在 .git/info/exclude，不入库），
 * 只能跑「界面打磨」的出稿脚本。闸门规则在 packages/pi-runtime/src/chat-draft-policy.mjs（Pi 与 Claude 共用）。
 *
 * Pi：Seatbelt 只放行草稿目录 + 工具闸门；Claude：plan 换 default + PreToolUse 闸门；
 * Codex：权限档案（仓库只读、草稿目录可写）+ PreToolUse 钩子，自检没过就退回纯只读（codex-chat-draft.ts）；
 * Antigravity：plan 换 default + session/request_permission 闸门（antigravity.ts）。
 */
import { ACTIVE_RUNTIMES, INTEGRATIONS } from "./platform-capabilities.js";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { CHAT_DRAFT_DIRNAME } from "../../pi-runtime/src/chat-draft-policy.mjs";
import { effectivePermissionMode, readOnlyPermissionMode } from "./permissions.js";
import type { RuntimeKind, SessionBinding } from "./types.js";

export const CHAT_DRAFT_RUNTIMES: readonly RuntimeKind[] = Object.freeze(ACTIVE_RUNTIMES.filter(kind => INTEGRATIONS[kind].chatDraft));
export const UI_DRAFT_SKILL_DIR = "ui-design-refinement";
export const MWG_SKILL_DIR = "modern-web-guidance";

/** 出稿脚本按 git 顶层找草稿目录：从工作目录往上找最近的 .git（目录或 worktree 的 .git 文件），找不到就用工作目录本身。 */
export function chatDraftDir(workspace: string): string {
  let cur = resolve(workspace);
  for (;;) {
    if (existsSync(join(cur, ".git"))) return join(cur, CHAT_DRAFT_DIRNAME);
    const up = dirname(cur);
    if (up === cur) return join(resolve(workspace), CHAT_DRAFT_DIRNAME);
    cur = up;
  }
}

/** 宿主安装根下现代网页写法（MWG）只读查询所需路径（仅返回真实存在的路径，供沙箱与读取白名单使用）。 */
export function mwgReadRoots(skillsRoot: string | undefined): string[] {
  if (!skillsRoot) return [];
  const mwgDir = join(skillsRoot, MWG_SKILL_DIR);
  if (!existsSync(mwgDir)) return [];
  const hostRoot = resolve(skillsRoot, "..", "..");
  return [
    mwgDir,
    join(hostRoot, "scripts", "design-mwg.mjs"),
    join(hostRoot, "scripts", "lib", "mwg.mjs"),
    join(hostRoot, "node_modules", "modern-web-guidance")
  ].filter((p) => existsSync(p));
}

/** 这个会话本轮能不能在问答阶段出稿；能就返回交给 driver 的草稿区。 */
export function chatDraftFor(b: Pick<SessionBinding, "mode" | "runtimeKind" | "workspace" | "permissionMode">, opts: { skillsRoot?: string; uiSkillEnabled?: boolean } = {}): { dir: string; readRoots: string[] } | undefined {
  if (b.mode !== "chat" || !CHAT_DRAFT_RUNTIMES.includes(b.runtimeKind)) return undefined;
  if (effectivePermissionMode(b) !== readOnlyPermissionMode(b.runtimeKind)) return undefined;
  if (opts.uiSkillEnabled === false) return undefined;
  const skill = opts.skillsRoot ? join(opts.skillsRoot, UI_DRAFT_SKILL_DIR) : undefined;
  const extra = mwgReadRoots(opts.skillsRoot);
  return { dir: chatDraftDir(b.workspace), readRoots: [...(skill ? [skill] : []), ...extra] };
}

/** 工作目录所属仓库的主检出目录：worktree 的 .git 文件顺着 gitdir / commondir 找回主仓库；不在仓库里返回 undefined。 */
function canonicalGitRoot(workspace: string): string | undefined {
  let cur = resolve(workspace);
  for (;;) {
    const dotGit = join(cur, ".git");
    if (existsSync(dotGit)) {
      try {
        if (statSync(dotGit).isDirectory()) return cur;
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
        if (!m) return cur;
        const gitDir = resolve(cur, m[1]!.trim());
        const common = existsSync(join(gitDir, "commondir")) ? resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim()) : gitDir;
        return common.endsWith("/.git") ? dirname(common) : cur;
      } catch { return cur; }
    }
    const up = dirname(cur);
    if (up === cur) return undefined;
    cur = up;
  }
}

/**
 * 问答阶段 Codex 能写的私有记忆目录：`<CODEX_HOME 或 ~/.codex>/memories`。
 * 仅用于放行该目录下的 `.md` 写入/更新（不包含 `.codex` 根目录下的 auth.json / config.toml / sqlite）。
 */
export function codexMemoryDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env["CODEX_HOME"] && isAbsolute(env["CODEX_HOME"]) ? env["CODEX_HOME"] : join(homedir(), ".codex");
  return [join(home, "memories")];
}

/**
 * 问答阶段 Claude 能写的自动记忆目录：`<CLAUDE_CONFIG_DIR 或 ~/.claude>/projects/<本项目>/memory`。
 * 项目名和 Claude Code 一致：主检出目录（worktree 归到主仓库）的绝对路径，非字母数字换成「-」；
 * 超过 200 个字符时 Claude Code 会截断加哈希，这里不猜，不放行。
 */
export function claudeProjectMemoryDirs(workspace: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const root = canonicalGitRoot(workspace) ?? resolve(workspace);
  const name = root.normalize("NFC").replace(/[^a-zA-Z0-9]/g, "-");
  if (name.length > 200) return [];
  const config = env["CLAUDE_CONFIG_DIR"] && isAbsolute(env["CLAUDE_CONFIG_DIR"]) ? env["CLAUDE_CONFIG_DIR"] : join(homedir(), ".claude");
  return [join(config, "projects", name, "memory")];
}
