/**
 * Codex 问答阶段出稿（v4.37 二期）：会话仍记只读档，但这一轮换成「权限档案」——整个仓库只读、
 * 只有草稿目录（.ui-refinement-runs）和临时目录可写、放开本机网络（预览要监听端口），
 * 再挂 PreToolUse 钩子套 Pi / Claude 共用的草稿区规则。两层都用真 Codex（0.178）实测过。
 *
 * 档案只在这一个会话的 config 里定义，不动用户的 ~/.codex/config.toml。三个实测出来的坑：
 *   1. 自定义档案必须同时写 default_permissions，否则会话能建、每一轮都报
 *      `failed to load workspace requirements`；
 *   2. `permissions`（选档案）不能和旧的 `sandbox` 参数一起传；
 *   3. Codex 的沙箱里起不了无头浏览器、停不了别的命令起的进程：capture-page 和 start-target --stop
 *      由模型申请到沙箱外执行，平台按 chatDraftEscalationAllowed 自动批或拒（不问人）。
 *
 * 权限档案是 beta，Codex 又跟着桌面 App 升级：每次开 / 续会话都核对读回来的生效权限，
 * 对不上就退回纯只读（出稿前先问「要我开始改吗？」）。
 */
import { mkdirSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { codexMemoryDirs } from "./chat-draft.js";
import { codexHookCommand } from "./codex-browser-config.js";

export const CODEX_DRAFT_PROFILE = "pi_chat_draft";
export const CODEX_DRAFT_HOOK_PATH = fileURLToPath(new URL("../../pi-runtime/src/chat-draft-codex-hook.mjs", import.meta.url));
/**
 * 只开「申请到沙箱外执行」这一种询问（平台按规则自动答）；MCP 询问也开放；execpolicy 规则询问、扩权申请照旧不问，
 * 和只读档的 approvalPolicy=never 保持一致。
 */
export const CODEX_DRAFT_APPROVAL = Object.freeze({ granular: Object.freeze({ sandbox_approval: true, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false }) });

/** 草稿目录的真实路径（不存在就先建）：档案和自检都用它，符号链接不会让两边对不上。 */
export function codexDraftDir(dir: string): string {
  if (!isAbsolute(dir)) throw new Error("Codex chat draft dir must be absolute");
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
}

/** Codex 问答阶段可写的私有记忆目录真实路径（`~/.codex/memories`）：建好并去重，供权限档案与钩子共用。 */
export function codexDraftMemoryDirs(dirs: readonly string[] = codexMemoryDirs()): string[] {
  const out: string[] = [];
  for (const dir of dirs) {
    if (!isAbsolute(dir)) continue;
    mkdirSync(dir, { recursive: true });
    const resolved = realpathSync(dir);
    if (!out.includes(resolved)) out.push(resolved);
  }
  return out;
}

export function codexDraftHook(draftDir: string, memoryDirs: readonly string[] = []): string {
  return codexHookCommand(process.execPath, CODEX_DRAFT_HOOK_PATH, draftDir, ...memoryDirs);
}

/** thread/start、thread/resume 的 config：档案定义 + 默认档案。草稿目录与记忆目录均用绝对路径，工作目录是仓库子目录时也对。 */
export function codexDraftProfileConfig(draftDir: string, memoryDirs: readonly string[] = []): Record<string, unknown> {
  const filesystem: Record<string, string> = { ":tmpdir": "write", [draftDir]: "write" };
  for (const dir of memoryDirs) filesystem[dir] = "write";
  return {
    default_permissions: CODEX_DRAFT_PROFILE,
    [`permissions.${CODEX_DRAFT_PROFILE}`]: {
      extends: ":read-only",
      filesystem,
      network: { enabled: true }
    }
  };
}

/** 代替 codexPermissions("read-only") 的会话参数。 */
export function codexDraftThreadParams(reviewer: "user" | "auto_review" = "user") {
  return { permissions: CODEX_DRAFT_PROFILE, approvalPolicy: CODEX_DRAFT_APPROVAL, approvalsReviewer: reviewer };
}

const real = (p: unknown): string | undefined => { if (typeof p !== "string") return undefined; try { return realpathSync(p); } catch { return p; } };

/**
 * 核对 thread/start、thread/resume 读回来的生效权限：选中的是平台档案、可写目录只有草稿目录（及可选私有记忆目录）、
 * 审批方式是请求的那种。返回对不上的原因；一致返回 undefined。
 */
export function codexDraftMismatch(response: unknown, draftDir: string, reviewer: "user" | "auto_review" = "user", memoryDirs: readonly string[] = []): string | undefined {
  const r = (response ?? {}) as Record<string, unknown>;
  const profile = r["activePermissionProfile"] as { id?: unknown } | null | undefined;
  if (profile?.id !== CODEX_DRAFT_PROFILE) return `生效档案是 ${String(profile?.id ?? "（无）")}`;
  const sandbox = r["sandbox"] as Record<string, unknown> | undefined;
  if (sandbox?.["type"] !== "workspaceWrite") return `生效沙箱是 ${String(sandbox?.["type"] ?? "（无）")}`;
  const roots = sandbox["writableRoots"];
  const expected = [...new Set([real(draftDir) ?? draftDir, ...memoryDirs.map((d) => real(d) ?? d)])];
  const actual = Array.isArray(roots) ? roots.map(real) : undefined;
  if (!actual || actual.length !== expected.length || actual.some((p) => !p || !expected.includes(p)) || new Set(actual).size !== expected.length) {
    return memoryDirs.length
      ? `可写目录不是只有草稿目录和记忆目录：${JSON.stringify(roots)}`
      : `可写目录不是只有草稿目录：${JSON.stringify(roots)}`;
  }
  if (sandbox["networkAccess"] !== true) return "本机网络没放开，预览起不来";
  const granular = (r["approvalPolicy"] as { granular?: Record<string, unknown> } | undefined)?.granular;
  if (!granular || granular["sandbox_approval"] !== true || granular["mcp_elicitations"] !== true || granular["rules"] !== false || granular["request_permissions"] === true) return `审批方式是 ${JSON.stringify(r["approvalPolicy"])}`;
  if (r["approvalsReviewer"] !== undefined && r["approvalsReviewer"] !== reviewer) return `审批人是 ${String(r["approvalsReviewer"])}`;
  return undefined;
}
