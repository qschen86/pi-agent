export interface DesignPathRule { name: string; match: (file: string) => boolean }
export interface DesignChangelogPath { path: string; rule: string }
export interface DesignChangelogVerdict {
  status: "ok" | "missing" | "version" | "skipped";
  blocked: boolean;
  skipped?: boolean;
  message: string;
  paths: DesignChangelogPath[];
  rules: string[];
  missing: string[];
  changed: string[];
  added: number;
  base: string | null;
  version: string | null;
  baseVersion: string | null;
  versionProblem: string;
}
export const DESIGN_PATH_RULES: DesignPathRule[];
export function designRuleName(file: string): string;
export function designRulesFor(files?: string[]): string[];
export function evaluateDesignChangelog(opts?: { cwd?: string; base?: string; head?: string; workingTree?: string; files?: string[] }): DesignChangelogVerdict;
