export interface UiEvidenceViewport { id: string; label: string; width: number; height: number; theme: 'light' | 'dark' }
export interface UiEvidenceShot { file: string; rel: string; viewport?: string; label?: string; which?: string; url?: string; theme?: string; width?: number; height?: number }
export interface UiPreview {
  url: string; runId?: string; runsDir?: string; hostRoot?: string; appId?: string; root?: string; target?: unknown;
}
export interface UiEvidenceResult {
  status: 'none' | 'ok';
  mode?: 'screenshots' | 'fallback';
  unmounted?: boolean;
  files?: string[];
  appId?: string;
  route?: string;
  tracedRoutes?: string[];
  dir?: string;
  shots?: UiEvidenceShot[];
  images?: string[];
  table?: string;
  markdown?: string;
  injection?: string;
  previewUrl?: string;
  preview?: UiPreview;
  previewStarted?: boolean;
  fallback?: boolean;
  fallbackNotice?: string;
  reason?: string;
}
export interface UiEvidenceOptions {
  root: string;
  sessionId: string;
  changedFiles?: string[];
  hostRoot?: string;
  baseRef?: string;
  preview?: UiPreview;
  keepPreview?: boolean;
  previewDisabled?: boolean;
  providePreviewOnNone?: boolean;
  timeoutMs?: number;
  routePlanTimeoutMs?: number;
  outDir?: string;
  capture?: (args: { url: string; outFile: string; viewport: UiEvidenceViewport; theme: string; which: string; workspace?: string }) => Promise<void>;
  target?: Record<string, unknown>;
}
export const HOST_ROOT: string;
export const EVIDENCE_DIRNAME: string;
export const PREVIEW_ENV: string;
export const FALLBACK_NOTICE: string;
export const HOST_TABLE_NOTE: string;
export const HOST_EVIDENCE_LABEL: string;
export const VIEWPORTS: readonly UiEvidenceViewport[];
export function safeSessionId(id: unknown): string;
export function evidenceDir(root: string, sessionId: string): string;
export function evidenceUrl(previewUrl: string | undefined, appId?: string, route?: string): string | undefined;
export function resolveEvidencePlan(args: { root: string; files?: readonly string[]; hostRoot?: string; baseRef?: string; target?: Record<string, unknown> }): Promise<{ status: 'none' | 'ok'; unmounted?: boolean; needsPreview?: boolean; target?: Record<string, unknown>; appId?: string; files: string[]; route?: string; tracedRoutes?: string[]; reason?: string }>;
export function resolveTarget(root: string, files: readonly string[], hostRoot?: string): Record<string, unknown> | undefined;
export function uiFilesOf(files: readonly string[]): string[];
export function isUiChange(files: readonly string[], toolCalls?: readonly string[]): boolean;
export function markdownTable(rows: string[][]): string;
export function buildInjection(args: { table: string; previewUrl?: string; mode?: string; files?: readonly string[]; reason?: string; appId?: string; route?: string }): string;
export function hostEvidenceImageRefs(text: string): string[];
export function workspaceChangedFiles(root: string, baseRef?: string): string[];
export function tableFromRows(rows: string[][]): string;
export function baseRevision(root: string, baseRef?: string): string | undefined;
export function prepareBaseWorktree(root: string, baseRef?: string): { dir: string; base: string; cleanup: () => void };
export function startPreview(args: { root?: string; appId?: string; hostRoot?: string; runsDir?: string; target?: Record<string, unknown>; runId?: string; timeoutMs?: number }): Promise<UiPreview>;
export function stopPreview(preview: UiPreview | undefined): Promise<void>;
export function generateUiEvidence(options: UiEvidenceOptions): Promise<UiEvidenceResult>;
export const runUiEvidence: typeof generateUiEvidence;
export function allowedPreviewUrl(raw: unknown): boolean;
