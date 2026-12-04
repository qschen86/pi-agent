import type { RateLimitSnapshot } from "@pi-agent/runtime-sessions";
import { beijingDateKey } from "./platform-time.js";

export interface CreditCharge {
  day: string;
  amount: number;
  kind: "usage" | "opening" | "expiry";
}

/** 每个账号、每期套餐单独取累计用量的增量。首次读数作为补记，不虚构历史分日。 */
export function creditCharges(samples: RateLimitSnapshot[], monthly: number, now: Date): { charges: CreditCharge[]; partial: boolean } {
  const cycles = new Map<string, { end: number; samples: Array<{ at: number; used: number }> }>();
  let partial = false;
  for (const s of samples) {
    if (s.runtimeKind !== "qodercn" || !s.available) continue;
    const w = s.windows.find(w => w.label === "套餐");
    const at = Date.parse(s.sampledAt), end = Date.parse(w?.resetsAt ?? "");
    if (at > now.getTime()) continue;
    if (!w || w.usedPercent === null || !Number.isFinite(w.usedPercent) || !Number.isFinite(at) || !Number.isFinite(end)) {
      partial = true; continue;
    }
    // 到期后仍缓存的上一期读数不能算成新一期消耗。
    if (at >= end) continue;
    const key = `${s.identityScopeId}\u0000${end}`;
    let cycle = cycles.get(key);
    if (!cycle) { cycle = { end, samples: [] }; cycles.set(key, cycle); }
    cycle.samples.push({ at, used: Math.max(0, Math.min(1, w.usedPercent / 100)) });
  }
  const charges: CreditCharge[] = [];
  for (const cycle of cycles.values()) {
    cycle.samples.sort((a, b) => a.at - b.at || a.used - b.used);
    let used = 0;
    const end = cycle.end;
    for (const [index, s] of cycle.samples.entries()) {
      if (s.at >= end) continue;
      const next = Math.max(used, s.used); // 回落或重复读数不退费、不重复累计
      if (next > used) charges.push({ day: beijingDateKey(new Date(s.at)), amount: monthly * (next - used), kind: index === 0 ? "opening" : "usage" });
      used = next;
    }
    if (now.getTime() >= end && used < 1) {
      charges.push({ day: beijingDateKey(new Date(end)), amount: monthly * (1 - used), kind: "expiry" });
    }
  }
  return { charges, partial: partial || cycles.size === 0 };
}
