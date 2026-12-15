/**
 * 自动上线之后的兜底（docs/requirements/self-heal「上线后自动撤回」）：
 * 没经人确认就上线的修复，上线后 24 小时内盯着「新出现、而且和这次改动有关」的报错；够数就自动撤回这次修复。
 *
 * 「新出现」：上线前 14 天里没见过的报错指纹（错误统计），或上线后才第一次出现的前端 / 链路结论。
 * 「和这次改动有关」：报错的指纹、样例或组件里提到了这次改动的某个模块名（文件名去掉扩展名，太通用的名字不算）。
 * 只看证据、不猜：关联不上的新报错不算这次修复的账（交给正常的夜检处理）。
 */
import { beijingDateKey } from "../platform-time.js";

/** 自动上线后盯多久。 */
export const GUARD_MS = 24 * 3_600_000;
/** 上线后多久之内的报错不算（切换瞬间的在途请求、还没刷新的旧页面）。 */
export const GUARD_GRACE_MS = 30 * 60_000;
/** 新报错累计到几次才撤回。 */
export const GUARD_MIN_ERRORS = 3;
/** 往回看多少天判「以前没见过」。 */
const LOOKBACK_DAYS = 14;

/** 太通用、到处都会出现的文件名：拿它们关联报错会误伤。 */
const GENERIC = new Set(["index", "main", "service", "store", "routes", "route", "utils", "util", "types", "type", "test", "app", "server", "client", "config", "common", "shared", "helpers", "helper", "styles", "style", "constants", "readme", "changelog", "settings", "schema", "schemas"]);

/** 改动文件 → 用来关联报错的模块名（测试、文档不算）。 */
export function moduleTokens(files: readonly string[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    if (/(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.|^docs\/|\.md$/.test(f)) continue;
    const base = f.split("/").pop()!.replace(/\.[^.]+$/, "").toLowerCase();
    if (base.length >= 5 && !GENERIC.has(base)) out.add(base);
  }
  return [...out];
}

export interface BucketEntry { n: number; last: number; sample?: string; kind?: string }
export interface GuardInput {
  /** 修复上线（记成已修复）的时刻 */
  sinceMs: number;
  nowMs: number;
  files: readonly string[];
  /** 这条结论自己的去重键 / 成员：它们再出现是「复发」，不归这里管 */
  ownKeys: readonly string[];
  /** 错误统计的按天分桶：日期 → 「runtime\u0001指纹」→ 次数 */
  buckets: Record<string, Record<string, BucketEntry>>;
  /** 前端 / 链路结论 */
  traces?: ReadonlyArray<{ fingerprint: string; component?: string; summary?: string; firstSeen?: string; occurrences: number }>;
}

export interface GuardHit { reason: string; count: number }

/** 上线后的新报错里，能关联到这次改动的有哪些；累计不够数返回空。 */
export function regressionSignals(input: GuardInput): GuardHit[] {
  const tokens = moduleTokens(input.files);
  if (!tokens.length) return [];
  const from = input.sinceMs + GUARD_GRACE_MS;
  const sinceDate = beijingDateKey(input.sinceMs);
  const lookback = beijingDateKey(input.sinceMs - LOOKBACK_DAYS * 86_400_000);
  const own = new Set(input.ownKeys);
  const related = (text: string) => tokens.find((t) => text.toLowerCase().includes(t));
  const before = new Set<string>();
  const after = new Map<string, { n: number; token: string; sample: string }>();
  for (const [date, day] of Object.entries(input.buckets)) {
    if (date < lookback) continue;
    for (const [k, v] of Object.entries(day)) {
      const fp = k.includes("\u0001") ? k.slice(k.indexOf("\u0001") + 1) : k;
      if (own.has(fp)) continue;
      // 上线那天的桶里只有「最近一次」的时间：最近一次在上线前就算见过；落在宽限期里的两头都不算
      if (date < sinceDate || (date === sinceDate && v.last < input.sinceMs)) { before.add(fp); continue; }
      if (v.last < from || v.last > input.nowMs + 60_000) continue;
      const token = related(`${fp} ${v.sample ?? ""}`);
      if (!token) continue;
      const cur = after.get(fp) ?? { n: 0, token, sample: v.sample ?? fp };
      cur.n += v.n; after.set(fp, cur);
    }
  }
  const hits: GuardHit[] = [];
  for (const [fp, v] of after) {
    if (before.has(fp)) continue;
    hits.push({ reason: `上线后新出现的报错「${clip(v.sample, 60)}」（${v.n} 次，和改动的 ${v.token} 有关）`, count: v.n });
  }
  for (const t of input.traces ?? []) {
    const first = Date.parse(t.firstSeen ?? "");
    if (!Number.isFinite(first) || first < from || first > input.nowMs + 60_000 || own.has(t.fingerprint)) continue;
    const token = related(`${t.fingerprint} ${t.component ?? ""} ${t.summary ?? ""}`);
    if (!token) continue;
    hits.push({ reason: `上线后新出现的页面报错「${clip(t.summary || t.fingerprint, 60)}」（${t.occurrences} 次，和改动的 ${token} 有关）`, count: t.occurrences });
  }
  const total = hits.reduce((n, h) => n + h.count, 0);
  return total >= GUARD_MIN_ERRORS ? hits.sort((a, b) => b.count - a.count) : [];
}

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
