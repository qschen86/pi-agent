export const MAX_REPORTED_ERRORS: number;
export interface TscError { file: string; line: number; col: number; code: string; message: string }
export type TypecheckResult =
  | { ok: true; ms: number; skipped?: string }
  | { ok: false; ms: number; total: number; errors: TscError[]; files: string[] }
  | { ok: null; ms: number; reason: string };
export function workspacePaths(cwd: string): Record<string, string[]>;
export function parseTscOutput(text: string, cwd?: string): TscError[];
export function typecheckWorktree(input: { cwd: string; tsc?: string; timeoutMs?: number; maxErrors?: number }): Promise<TypecheckResult>;
