// 公开版空桩：该应用不在公开版里（见 apps/web/src/app-manifest.mjs）。
export function releaseHistory():undefined{}
export function isShutdownInterruption():undefined{}
export function retryTransient():undefined{}
export function parseSha256Sums():undefined{}
export function failureReason():undefined{}
export function whitespaceProblems():undefined{}
export function blockingWhitespaceProblems():undefined{}
export function isPrivacyAuditExcludedPath():undefined{}
export function extractPrivacyAuditDiff():undefined{}
export function loadPrivacyAuditCache():undefined{}
export function auditPrivacySemantics():undefined{}
export class OpenSourceRelease { constructor(..._args: unknown[]){} declare localJobs: () => Promise<object[]>; declare status: () => Promise<{plan: {id:string; version:string; changes:unknown[]; assessment:{features:{title:string; [k:string]:unknown}[]; [k:string]:unknown}; [k:string]:unknown} | null;job: {phase:string; startedAt:number; error?:string; approved:string[]; plan:{id:string;version:string}} | null}>; declare inspect: (refresh?: boolean, autostart?: boolean, repairId?: unknown) => Promise<unknown>; declare approve: (id:unknown, selected:unknown) => Promise<unknown>;declare cancel: (id:unknown) => Promise<unknown>; declare dismiss: this["cancel"]; declare retry: this["cancel"]; }
export function verifySyntheticAudit():undefined{}
export const AUTO_DETECT_DELAY_MS=undefined,LONG_STEP_MS=undefined,isTransientNetworkError=undefined,VENDORED_LICENSE=undefined,PUBLIC_INFRASTRUCTURE=undefined;
