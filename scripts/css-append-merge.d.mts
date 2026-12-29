export function isAppendMergeableCss(file: string): boolean;
export function scanCss(text: string, state?: { depth: number; mode: string }): { depth: number; mode: string } | undefined;
export function resolveAppendOnlyConflicts(text: string): string | undefined;
export function mergeAppendOnlyCss(sides: { base?: string; ours?: string; theirs?: string }): string | undefined;
