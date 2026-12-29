export const CHAT_DRAFT_DIRNAME: ".ui-refinement-runs";
export const CHAT_DRAFT_SCRIPTS: readonly string[];
export const CHAT_DRAFT_DENIED_HINT: string;
export function chatDraftViolation(toolName: string, input: unknown, ctx: { cwd: string; draftDir: string; memoryDirs?: readonly string[] }): string | undefined;
export function chatDraftGoverns(toolName: string): boolean;
export function chatDraftReadAllowed(toolName: string, input: unknown, ctx: { cwd: string; draftDir: string; readRoots?: string[] }): boolean;
export function chatDraftBrowserAllowed(input: unknown, currentUrl: string | undefined): boolean;
export function isMwgReadOnlyCommand(command: unknown, cwd: string): boolean;
/** Codex 问答出稿：模型申请到沙箱外执行这条命令时，平台能不能直接批准（只认 capture-page 和 start-target --stop）。 */
export function chatDraftEscalationAllowed(command: unknown, ctx: { cwd: string; draftDir: string }): boolean;
/** Codex PreToolUse 钩子：按 Codex 报上来的工具名套草稿区规则，返回拒绝原因。 */
export function codexDraftHookViolation(value: unknown, draftDir: string, memoryDirs?: readonly string[]): string | undefined;
