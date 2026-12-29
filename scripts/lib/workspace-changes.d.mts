export const MAX_WORKSPACE_FILES: number;
export function signatureOf(file: string): string;
export function parsePorcelainZ(output: string): string[];
export function snapshotFromGitState(state: { root: string; head?: string; dirty?: string[] } | undefined, maxFiles?: number): { root: string; head: string; files: Map<string, string> } | undefined;
export function dirtyChanges(before: { files: Map<string, string> }, after: { files: Map<string, string> }): string[];
export function unionChangedFiles(dirty?: readonly string[], committed?: readonly string[]): string[];
export function parseCommitPaths(output: string): string[];
