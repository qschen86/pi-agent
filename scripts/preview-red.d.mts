export interface PreviewRed { at: number; complete: boolean; typecheck: boolean; failures: Array<{ file: string; tests: string[] }> }
export const PREVIEW_RED_MAX_AGE_MS: number;
export function previewRedFile(root: string, tree: string): string;
export function readPreviewRed(root: string, tree: string, opts?: { now?: number; maxAgeMs?: number }): PreviewRed | undefined;
export function clearPreviewRed(root: string, tree: string): void;
