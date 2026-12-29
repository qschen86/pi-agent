import type { ProjectedEvent, TurnRecord } from "./types.js";

export const AUTH_CODES = new Set(["authentication_failed", "oauth_org_not_allowed", "account_on_hold"]);
export const QUOTA_CODES = new Set(["usageLimitExceeded", "rateLimitExceeded", "sessionBudgetExceeded", "rate_limit", "billing_error"]);

export function providerFailure(code: string) {
  return AUTH_CODES.has(code) ? "auth" : QUOTA_CODES.has(code) ? "quota" : undefined;
}

// 旧记录缺少错误码时，只在异常终态识别独立报错，不搜索正常回复里的关键词。
function notice(text: string) {
  if (/^(?:API Error:\s*)?(?:401\b|failed to authenticate|your account is on hold|authentication failed|invalid api key|not logged in|登录已失效|认证失败)(?:[\s:：.,，。!].*)?$/i.test(text)) return "auth";
  if (/^(?:API Error:\s*)?(?:429\b|you['’]ve hit your [^\n]*limit|usage limit|rate limit|(?:⚠\s*)?(?:[a-z-]+ )?quota (?:reached|exceeded|exhausted)|out of credits|insufficient credits|额度(?:已)?(?:用尽|不足|耗尽))(?:[\s:：.,，。!].*)?$/i.test(text)) return "quota";
}

export function assistFailure(t?: TurnRecord, last?: ProjectedEvent) {
  if (!t || !["failed", "unknown", "interrupted", "cancelled"].includes(t.status)) return;
  if (t.quotaFailure) return "quota";
  if (t.authFailure) return "auth";
  if (t.status === "cancelled") return;
  const reason = t.statusReason?.split("；").at(-1)?.trim() ?? "";
  const current = last?.turnNo === t.turnNo ? last : undefined;
  return current?.providerError ?? notice(reason) ?? notice(current?.text?.trim() ?? "");
}

// 保留原始事件供恢复卡和排障使用。按执行轮过滤，不能因接续失败丢弃此前成果。
export function digestEvents(events: ProjectedEvent[], turns: TurnRecord[]) {
  const failed = new Map(turns.filter(t => t.status !== "completed").map(t => [t.turnNo, t]));
  if (!failed.size) return events;
  // 仅对末条助手消息用报错前缀兜底，之前的成果可能正是在讨论认证或额度。
  const last = new Map<number, ProjectedEvent>();
  for (const e of events) {
    if (e.turnNo !== undefined && failed.has(e.turnNo) && e.kind === "message" && e.role === "assistant" && !e.subagent && !e.partial && e.text?.trim()) last.set(e.turnNo, e);
  }
  return events.filter(e => {
    const t = e.turnNo === undefined ? undefined : failed.get(e.turnNo);
    if (!t || e.kind !== "message" || e.role !== "assistant") return true;
    const failure = assistFailure(t, e);
    if (!failure) return true;
    const text = e.text?.trim();
    if (!text || e.providerError || (last.get(t.turnNo) === e && notice(text) === failure)) return false;
    const reason = t.statusReason?.trim();
    return reason !== text && !reason?.endsWith("；" + text);
  });
}
