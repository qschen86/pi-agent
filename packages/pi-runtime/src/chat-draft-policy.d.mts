export const CHAT_DRAFT_DIRNAME: ".ui-refinement-runs";
export const CHAT_DRAFT_SCRIPTS: readonly string[];
export function chatDraftViolation(toolName: string, input: unknown, ctx: { cwd: string; draftDir: string; memoryDirs?: readonly string[] }): string | undefined;
export function chatDraftGoverns(toolName: string): boolean;
export function chatDraftReadAllowed(toolName: string, input: unknown, ctx: { cwd: string; draftDir: string; readRoots?: string[] }): boolean;
export function chatDraftBrowserAllowed(input: unknown, currentUrl: string | undefined): boolean;
