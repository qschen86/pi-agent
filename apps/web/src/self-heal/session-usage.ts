import { usageCalls, usageTime, type UsageRecord } from "@pi-agent/runtime-sessions";
import { deepSeekCostUsd } from "../deepseek-usage.js";
import { beijingDateKey } from "../platform-time.js";

interface Totals { calls: number; byDate: Map<string, number> }

/** 调用上限跨日、跨轮次，费用按请求的北京时间归日。订阅模型只计请求。 */
function summarize(rows: UsageRecord[], fallback: string): Totals {
  const byDate = new Map<string, number>();
  const seen = new Set<string>();
  let main = 0, children = 0, snapshot = 0;
  for (const r of rows) {
    if (r.counterMode === "cumulative") {
      // 累计快照没有逐次时间，不能把整段用量反复算进今天。
      if (r.usageScope === "session" && !r.subagent) snapshot = Math.max(snapshot, r.requestCount ?? 0);
      continue;
    }
    const key = `${r.subagent ?? ""}|${r.requestId ?? r.sourceRef}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (r.subagent) children += usageCalls(r); else main += usageCalls(r);
    const at = usageTime(r);
    if (at === undefined) continue;
    const date = beijingDateKey(at);
    // Runtime 的 input 是未缓存输入；平台计价函数接收含缓存命中的输入总量。
    const usd = deepSeekCostUsd(r.model ?? fallback, {
      input: (r.input ?? 0) + (r.cachedInput ?? 0), output: r.output ?? 0,
      cacheRead: r.cachedInput ?? 0, cacheWrite: r.cacheCreation ?? 0
    }, new Date(at));
    byDate.set(date, (byDate.get(date) ?? 0) + usd);
  }
  return { calls: Math.max(main, snapshot) + children, byDate };
}

/** RuntimeStore 追加或替换用量行。只为变化的会话重新去重、分日与计价。 */
export class SessionUsage {
  private cache = new WeakMap<UsageRecord[], { rows: UsageRecord[]; fallback: string; totals: Totals }>();

  read(rows: UsageRecord[], fallback = ""): Totals {
    const hit = this.cache.get(rows);
    if (hit && hit.fallback === fallback && hit.rows.length === rows.length && rows.every((r, i) => r === hit.rows[i])) return hit.totals;
    const totals = summarize(rows, fallback);
    this.cache.set(rows, { rows: rows.slice(), fallback, totals });
    return totals;
  }
}
