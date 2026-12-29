export interface VerifyDirs {
  root: string;
  home: string;
  jobs: string;
  requests: string;
  runs: string;
  lock: string;
}

export interface VerifyStepView {
  name: string;
  state: string;
  exitCode: number | null;
  startedAt: string | null;
  endedAt: string | null;
  reason: string | null;
}

export interface VerifyReportSummary {
  result: string;
  errorClass: string | null;
  summary: string;
  suggestedAction: string;
  retryable: boolean;
  stale: boolean | null;
  locations: Array<{ file: string; line: number; col?: number; code?: string }>;
}

export interface SessionVerifyView {
  jobId: string;
  profile: string;
  target: string;
  state: string;
  active: boolean;
  stateReason: string | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  totalMs: number | null;
  currentStep: string | null;
  steps: VerifyStepView[];
  cancelRequested: boolean;
  workerStale: boolean;
  report?: VerifyReportSummary;
}

export function workerRunning(dirs: VerifyDirs): Promise<boolean>;
export function mustJob(dirs: VerifyDirs, id: string): Record<string, unknown>;
export function describeVerifyJob(dirs: VerifyDirs, job: Record<string, unknown>, opts?: { now?: () => number }): Promise<Record<string, unknown>>;
export function startVerifyJob(dirs: VerifyDirs, input: Record<string, unknown>, opts?: { cwd?: string; now?: () => number }): Promise<Record<string, unknown>>;
export function readVerifyLogs(dirs: VerifyDirs, id: string, opts?: { step?: string; offset?: number; limit?: number }): Record<string, unknown>;
export function readVerifyReport(dirs: VerifyDirs, id: string, opts?: { checkCurrent?: boolean; now?: () => number }): Record<string, unknown>;
export function cancelVerifyJob(dirs: VerifyDirs, id: string, opts?: { by?: string; reason?: string | null; now?: () => number }): Record<string, unknown>;
export function listVerifyJobs(dirs: VerifyDirs, opts?: { target?: string; limit?: number; sessionId?: string }): Record<string, unknown>;
export function verifySignature(dirs: VerifyDirs): string;
export function verifyBySession(dirs: VerifyDirs, opts?: { now?: () => number; recentTerminalMs?: number }): Map<string, SessionVerifyView>;
export function verifyForSession(dirs: VerifyDirs, sessionId: string, opts?: { now?: () => number; recentTerminalMs?: number }): SessionVerifyView | null;
