/**
 * 设计漂移统计（v4.25）：回合内棘轮检查命中时记一条，之后改好再记一条，用来回答「哪条规则最常被踩、哪个文件最容易漂」。
 * 需求文档写的是「等有违规统计后再评估强门禁」，没有数据就只能凭感觉加规则，所以这里只做记录与汇总，不做判定。
 *
 * 存储：<诊断目录>/design-drift/YYYY-MM-DD.jsonl，一天一个文件，一行一个事件；只记仓库相对路径与规则名，不记文件内容。
 * 读取失败一律当成「没有数据」，统计出问题不影响会话与页面。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export interface DesignDriftEventProblem { file: string; rule: string }
export interface DesignDriftEvent {
  /** 事件时间（ISO）。 */
  ts: string;
  /** hit = 本轮检查发现新增违规；cleared = 提醒过后本轮已经没有新增违规。 */
  kind: "hit" | "cleared";
  /** 补救链里第几次检查（0 = 首次发现）。 */
  attempt: number;
  /** 违规处数；cleared 时为 0。 */
  count: number;
  rules: Array<{ rule: string; count: number }>;
  files: Array<{ file: string; count: number }>;
  /** 平台会话 id；只用于数会话个数，统计里不展示。 */
  session?: string;
  turnNo?: number;
}

export interface DesignDriftSummary {
  days: number;
  hits: number;
  violations: number;
  cleared: number;
  sessions: number;
  byRule: Array<{ rule: string; count: number }>;
  byFile: Array<{ file: string; count: number }>;
  byDay: Array<{ date: string; count: number }>;
  lastAt: string | null;
}

const DAY_MS = 86_400_000;
const BJ_OFFSET_MS = 8 * 3_600_000;
/** 北京时间下的日期（统计按用户所在时区分天）。 */
export const bjDate = (d: Date): string => new Date(d.getTime() + BJ_OFFSET_MS).toISOString().slice(0, 10);
export const dayFile = (dir: string, date: string): string => join(dir, `${date}.jsonl`);

function counts(pairs: string[]): Array<{ key: string; count: number }> {
  const m = new Map<string, number>();
  for (const k of pairs) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
}

/** 把一次检查结果变成事件；没有违规且不是补救链里的复查，不记录（否则每次改界面都写一行噪音）。 */
export function designDriftEvent(input: { problems: readonly DesignDriftEventProblem[]; changed: readonly string[]; attempt: number; now?: Date; session?: string; turnNo?: number }): DesignDriftEvent | null {
  const attempt = Number.isFinite(input.attempt) && input.attempt > 0 ? input.attempt : 0;
  if (!input.problems.length && !attempt) return null;
  return {
    ts: (input.now ?? new Date()).toISOString(),
    kind: input.problems.length ? "hit" : "cleared",
    attempt,
    count: input.problems.length,
    rules: counts(input.problems.map(p => p.rule)).map(({ key, count }) => ({ rule: key, count })),
    files: counts(input.problems.map(p => p.file)).map(({ key, count }) => ({ file: key, count })),
    ...(input.session ? { session: input.session } : {}),
    ...(input.turnNo ? { turnNo: input.turnNo } : {}),
  };
}

/** 追加一条事件；目录不存在就建。失败只返回 false，不影响回合结束流程。 */
export function appendDesignDriftEvent(dir: string, event: DesignDriftEvent): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(dayFile(dir, bjDate(new Date(event.ts))), `${JSON.stringify(event)}\n`, "utf8");
    return true;
  } catch { return false; }
}

/** 读近 days 天（含今天）的事件；坏行跳过。 */
export function readDesignDriftEvents(dir: string, days = 14, now = new Date()): DesignDriftEvent[] {
  const out: DesignDriftEvent[] = [];
  let names: string[] = [];
  try { names = existsSync(dir) ? readdirSync(dir) : []; } catch { return out; }
  const keep = new Set(Array.from({ length: days }, (_, i) => bjDate(new Date(now.getTime() - i * DAY_MS))));
  for (const name of names) {
    const date = name.replace(/\.jsonl$/, "");
    if (!keep.has(date)) continue;
    let text = "";
    try { text = readFileSync(join(dir, name), "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as DesignDriftEvent;
        if ((e.kind === "hit" || e.kind === "cleared") && Array.isArray(e.rules) && Array.isArray(e.files)) out.push(e);
      } catch { /* 坏行跳过 */ }
    }
  }
  return out.sort((a, b) => a.ts.localeCompare(b.ts));
}

/** 汇总：命中次数、违规处数、之后改好的次数、Top 规则与文件、按天分布。 */
export function summarizeDesignDrift(events: readonly DesignDriftEvent[], days = 14): DesignDriftSummary {
  const hits = events.filter(e => e.kind === "hit");
  const byRule = counts(hits.flatMap(e => e.rules.flatMap(r => Array(r.count).fill(r.rule))));
  const byFile = counts(hits.flatMap(e => e.files.flatMap(f => Array(f.count).fill(f.file))));
  const byDay = counts(events.map(e => bjDate(new Date(e.ts))));
  return {
    days,
    hits: hits.length,
    violations: hits.reduce((n, e) => n + (Number(e.count) || 0), 0),
    cleared: events.filter(e => e.kind === "cleared").length,
    sessions: new Set(events.map(e => e.session).filter(Boolean)).size,
    byRule: byRule.map(({ key, count }) => ({ rule: key, count })),
    byFile: byFile.map(({ key, count }) => ({ file: key, count })),
    byDay: byDay.map(({ key, count }) => ({ date: key, count })).sort((a, b) => a.date.localeCompare(b.date)),
    lastAt: events.length ? events[events.length - 1]!.ts : null,
  };
}
