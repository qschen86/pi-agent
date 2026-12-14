export interface PolishTarget { appId: string; route: string; dir?: string; themes?: string[]; requiredAssets?: string[]; initialOnly?: boolean }
export interface PlannedFile { path: string; targets: PolishTarget[]; reason?: string; sampled?: boolean }
export interface GatePlannedFile { path: string; tier: 'full' | 'sample' | 'none'; targets: PolishTarget[]; total: number; dropped: number; unmapped?: boolean; reason?: string }
export const GATE_MAX_PAGES: number;
export function planGateTargets(opts: { root: string; changed: readonly string[]; routes: readonly string[]; targets?: Array<{ appId: string; workspace: string; themes?: string[] }>; subRoutes?: Record<string, string[]>; base?: string; repo?: string; rev?: string; maxPages?: number }): { files: GatePlannedFile[]; targets: PolishTarget[] };
export interface StateResult { viewport: 'phone' | 'pc'; theme: 'light' | 'dark'; state: 'loading' | 'empty' | 'error'; status: 'passed' | 'failed' | 'not_run' | 'not_applicable'; reason?: string }
export interface TargetResult extends PolishTarget { status: 'passed' | 'failed' | 'skipped'; reason?: string; states?: StateResult[] }
export const COVERAGE_VERSION: number;
export const VERSIONED_HTML: string;
export function stripAssetVersions(text: string): string;
export function versionOnlyHtmlChange(before: string | undefined, after: string | undefined): boolean;
export function readAt(repo: string, rev: string | undefined, path: string): string | undefined;
export function dropVersionOnlyHtml(repo: string, base: string, rev: string, changed: readonly string[]): string[];
export function snapshotAt(repo: string, rev: string, paths: readonly string[]): { dir: string; cleanup: () => void };
export const GLOBAL_SAMPLE_ROUTES: readonly string[];
export function mainRoutes(file: string, routes: readonly string[]): string[];
export function planPolishTargets(opts: { root: string; changed: readonly string[]; routes: readonly string[]; targets?: Array<{ appId: string; workspace: string; themes?: string[] }>; maxRoutes?: number; subRoutes?: Record<string, string[]>; base?: string; repo?: string; rev?: string }): { files: PlannedFile[]; targets: PolishTarget[] };
export function fileCoverage(file: PlannedFile, results: TargetResult[]): { status: 'passed' | 'failed' | 'skipped'; reason?: string };
export interface PolishRulingLike { id: string; source?: string; scope: 'page' | 'global'; route: string; appId?: string; principle: string; element: string }
export function normalizeRulingElement(v: unknown): string;
export function polishProblemElement(p: { where?: string; detail?: string }): string;
export function polishRulingFor<P extends { kind: string; route: string; appId?: string; where?: string; detail?: string }>(problem: P, rulings: readonly PolishRulingLike[] | undefined): PolishRulingLike | undefined;
export function applyPolishRulings<R extends { problems: Array<{ kind: string; route: string; appId?: string; where?: string; detail?: string }>; coverage?: TargetResult[] }>(run: R, rulings: readonly PolishRulingLike[] | undefined): R & { ruled: Array<R['problems'][number] & { rulingId: string }> };
