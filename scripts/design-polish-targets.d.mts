export interface PolishTarget { appId: string; route: string; dir?: string; themes?: string[]; requiredAssets?: string[] }
export interface PlannedFile { path: string; targets: PolishTarget[]; reason?: string }
export interface TargetResult extends PolishTarget { status: 'passed' | 'failed' | 'skipped'; reason?: string }
export const COVERAGE_VERSION: number;
export const GLOBAL_SAMPLE_ROUTES: readonly string[];
export function mainRoutes(file: string, routes: readonly string[]): string[];
export function planPolishTargets(opts: { root: string; changed: readonly string[]; routes: readonly string[]; targets?: Array<{ appId: string; workspace: string; themes?: string[] }>; maxRoutes?: number; subRoutes?: Record<string, string[]>; base?: string }): { files: PlannedFile[]; targets: PolishTarget[] };
export function fileCoverage(file: PlannedFile, results: TargetResult[]): { status: 'passed' | 'failed' | 'skipped'; reason?: string };
