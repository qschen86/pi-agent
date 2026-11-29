export interface SafetyFinding { file: string; line: number; rule: string }
export const sensitivePath: RegExp;
export function scanSecrets(file: string, content: string): SafetyFinding[];
export function assertSafeTree(root: string, options?: {skipDependencies?: boolean}): { status: string; files: number };
