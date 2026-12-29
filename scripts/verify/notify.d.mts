export const NOTIFY_RETRY_MS: number;
export const NOTIFY_TRIES: number;
export const WAITABLE: readonly string[];
export function notifyKey(jobId: string): string;
export function webBase(env?: Record<string, string | undefined>): string;
/** 通知正文：只用报告里平台生成的字段，不含日志原文 */
export function notificationPrompt(job: Record<string, any>): string;
export function shouldNotify(job: Record<string, any>): boolean;
/** 只上报任务 id（会话流 V3.2 §4.4）；永远不抛错 */
export function sendToSession(session: string, report: { type: "verify-finished"; jobId: string }, opts?: Record<string, unknown>): Promise<{ sent: boolean; reason: string; operationId?: string }>;
export function notifyJob(dirs: unknown, jobId: string, opts?: Record<string, unknown>): Promise<unknown>;
export function pendingNotifications(dirs: unknown, opts?: Record<string, unknown>): string[];
