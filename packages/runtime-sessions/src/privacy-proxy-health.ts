export type ProxyFallback = "upstream-unavailable" | "proxy-unavailable";
type ProxyFailure = ProxyFallback | "handshake-failed" | "no-proxy-request" | "request-rejected";

/** 当前进程的 Pi 代理证据。快照不包含身份、请求内容、凭据或异常原文。 */
export interface PrivacyProxyHealth {
  state: "unverified" | "degraded" | "verified";
  reason?: ProxyFailure;
  observedAt?: string;
  verifiedRequests: number;
  degradedTurns: number;
}

export class PrivacyProxyMonitor {
  private readonly pending = new Map<string, { reason: ProxyFailure; observedAt: string }>();
  private verifiedAt?: string;
  private verifiedRequests = 0;
  private degradedTurns = 0;

  /** 仅在同一供应商故障之后开始的回合才可解除该告警。 */
  begin(provider: string) {
    const previous = this.pending.get(provider);
    return (verified: number, reason?: ProxyFailure) => {
      const observedAt = new Date().toISOString();
      this.verifiedRequests += verified;
      if (reason) {
        this.degradedTurns++;
        this.pending.delete(provider);
        this.pending.set(provider, { reason, observedAt });
      } else if (verified > 0) {
        this.verifiedAt = observedAt;
        if (previous && this.pending.get(provider) === previous) this.pending.delete(provider);
      }
    };
  }

  snapshot(): PrivacyProxyHealth {
    const counts = { verifiedRequests: this.verifiedRequests, degradedTurns: this.degradedTurns };
    const failure = Array.from(this.pending.values()).at(-1);
    if (failure) return { ...counts, state: "degraded", ...failure };
    if (this.verifiedAt) return { ...counts, state: "verified", observedAt: this.verifiedAt };
    return { ...counts, state: "unverified" };
  }
}
