export const CHANGELOG: string;
export const TOKENS_FILE: string;
export const WATCHED: string[];
export interface ChangelogEntry { version: string; date: string; title: string; files: string[]; why: string; source: string }
export function parseChangelog(text: string): ChangelogEntry[];
export function parseVersion(v: string | null | undefined): [number, number, number] | null;
export function compareVersion(a: string, b: string): number;
export function topVersion(entries: Array<{ version: string }>): string | null;
export function currentVersion(text: string): string | null;
export function bumpVersion(v: string, level: 0 | 1 | 2 | "major" | "minor" | "patch"): string;
export function mergeChangelog(sides: { base?: string; ours?: string; theirs?: string }):
  { ok: true; content: string; renumbered: Array<{ title: string; from: string; to: string }> } | { ok: false; reason: string };
export function checkChangelog(opts?: { cwd?: string; base?: string; head?: string; workingTree?: string }): {
  status: "ok" | "missing" | "version" | "skipped"; base: string | null; changed: string[]; missing: string[];
  added: number; version: string | null; baseVersion: string | null; versionProblem: string;
};
