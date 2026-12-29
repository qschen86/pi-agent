export interface VerifyDirs {
  root: string;
  home: string;
  jobs: string;
  requests: string;
  runs: string;
  lock: string;
}

export class VerifyError extends Error {
  code: string;
  constructor(code: string, message: string, extra?: Record<string, unknown>);
}

export function verifyDirs(root?: string): VerifyDirs;
export function ensureDirs(dirs: VerifyDirs): VerifyDirs;
export function readJob(dirs: VerifyDirs, id: string): { ok: true; job: Record<string, any> } | { ok: false; reason: string };
export function isTerminal(state: string): boolean;
export function isActive(state: string): boolean;
export function submit(dirs: VerifyDirs, input: Record<string, unknown>, opts?: Record<string, unknown>): { job: { jobId: string } & Record<string, unknown>; created: boolean; deduped: boolean; superseded: string[] };
export function transition(dirs: VerifyDirs, jobId: string, to: string, opts?: Record<string, unknown>): { job: Record<string, unknown>; changed: boolean };
export function assertJobId(id: unknown): string;
export function writeJsonAtomic(file: string, value: unknown): void;
