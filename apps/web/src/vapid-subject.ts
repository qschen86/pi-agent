/**
 * Web Push 的 VAPID subject 构造。
 *
 * 硬约定：Web Push 的 subject 必须是 `mailto:` 或 `https://` 地址，且不得指向
 * localhost / 127.0.0.1 / ::1；否则 web-push 启动时会打印
 * “Vapid subject points to a localhost web URI” 告警（BadJwtToken）。
 * 所有启动路径（包括预览与临时数据目录）都必须走这里，不按目录各写一份。
 */
import { DEFAULT_PREFERRED_ORIGIN } from "./entry-origin.js";

export const DEFAULT_VAPID_SUBJECT = DEFAULT_PREFERRED_ORIGIN;

const LOCAL_URI = /(?:^|[^a-z0-9-])(?:localhost|127\.0\.0\.1|\[?::1\]?)(?:[^a-z0-9-]|$)/i;

/** 合法则返回规范化后的原值；非法返回 undefined。 */
export function validVapidSubject(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (!value || LOCAL_URI.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "mailto:") {
      const address = value.slice("mailto:".length).trim();
      return address && !/\s/.test(address) ? value : undefined;
    }
    if (url.protocol === "https:" && url.hostname && !LOCAL_URI.test(url.hostname)) return value;
  } catch { /* 非法 URL */ }
  return undefined;
}

function parsePublicHosts(env: Record<string, string | undefined> | NodeJS.ProcessEnv): string[] {
  return (env["PI_AGENT_WEB_PUBLIC_HOSTS"] ?? "").split(",").map((h) => h.trim()).filter(Boolean);
}

/**
 * 构造 Web Push 的 VAPID subject。
 * 显式环境变量（PI_WEB_PUSH_SUBJECT，兼容 PI_AGENT_VAPID_SUBJECT）非法时告警并回落到合法默认值。
 */
export function buildVapidSubject(
  env: Record<string, string | undefined> | NodeJS.ProcessEnv = process.env,
  publicHosts: string[] = parsePublicHosts(env),
  warn: (message: string) => void = (message) => console.warn(message)
): string {
  const explicitKey = env["PI_WEB_PUSH_SUBJECT"] !== undefined && env["PI_WEB_PUSH_SUBJECT"] !== ""
    ? "PI_WEB_PUSH_SUBJECT"
    : env["PI_AGENT_VAPID_SUBJECT"] !== undefined && env["PI_AGENT_VAPID_SUBJECT"] !== ""
      ? "PI_AGENT_VAPID_SUBJECT"
      : undefined;
  if (explicitKey) {
    const explicit = validVapidSubject(env[explicitKey]);
    if (explicit) return explicit;
  }
  for (const host of publicHosts) {
    const candidate = validVapidSubject(/^https?:\/\//i.test(host) ? host.replace(/^http:\/\//i, "https://") : `https://${host}`);
    if (candidate) {
      if (explicitKey) warn(`[web-push] ${explicitKey} 不是合法的 VAPID subject（需为 mailto: 或 https:// 且不得指向 localhost），改用 ${candidate}`);
      return candidate;
    }
  }
  const fallback = validVapidSubject(DEFAULT_VAPID_SUBJECT) ?? `https://${new URL(DEFAULT_PREFERRED_ORIGIN).host}`;
  if (explicitKey) warn(`[web-push] ${explicitKey} 不是合法的 VAPID subject（需为 mailto: 或 https:// 且不得指向 localhost），改用 ${fallback}`);
  return fallback;
}
