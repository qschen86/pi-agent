/**
 * 服务端事件流在自愈里的采集（docs/requirements/self-heal「补采集」，用户 2026-12-01 确认的范围与门槛）：
 * - 数据来源：<诊断目录>/server-events/YYYY-MM-DD.jsonl（慢请求、5xx、事件循环卡顿、进程异常），只读，不加新埋点；
 * - 板块：按路由归到 MCP/skill、开源发布、远程访问、统计四块，每块一类一条候选（路由 × 现象）；
 * - 主机进程层：事件循环卡顿按天汇总、process_error 按错误文字分类，归「其他」板块，只提醒人，不自动修；
 * - 门槛：近 7 天同一路由同一现象 ≥2 次才出候选；慢请求按板块各自的秒数；401 / 404 / 304 不算报错。
 * 候选一律 verdict=unsure：第一版没有历史对照，只交给 ROI 和人判断，不直接走自动修复。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardId } from "./boards.js";
import type { IntakeItem } from "./intake.js";

/** 看多久的事件、同类至少几次才出候选。 */
export const SERVER_SIGNAL_WINDOW_DAYS = 7;
export const SERVER_SIGNAL_MIN = 2;
/** 主机层：单日卡顿次数超过窗口内各天中位数的几倍，才算「比平时多」。 */
export const HOST_LAG_FACTOR = 2;
/** 主机层：一天里卡顿次数低于这个数不提（平时每天 40～400 次，太少没有意义）。 */
export const HOST_LAG_FLOOR = 100;
const DAY_MS = 86_400_000;

interface BoardRule { board: Exclude<BoardId, "other">; name: string; prefixes: string[]; slowMs: number }
/** 路由前缀 → 板块；慢请求的秒数各板块自己定（开源发布本来就慢，10 秒；其余 5 秒）。 */
export const SERVER_BOARD_RULES: readonly BoardRule[] = [
  { board: "mcp-skill", name: "MCP/skill", prefixes: ["/api/capabilities"], slowMs: 5_000 },
  { board: "open-source", name: "开源发布", prefixes: ["/api/open-source-release"], slowMs: 10_000 },
  { board: "remote-access", name: "远程访问", prefixes: ["/api/remote-connect", "/api/auth/device-pairs", "/api/lan", "/api/notifications/device"], slowMs: 5_000 },
  { board: "stats", name: "统计", prefixes: ["/api/stats", "/api/host/stats", "/api/runtime-usage"], slowMs: 5_000 }
];
const ruleOf = (route: string): BoardRule | undefined => SERVER_BOARD_RULES.find((r) => r.prefixes.some((p) => route === p || route.startsWith(p + "/")));

export interface ServerEvent { at?: string; request_id?: string; event_name?: string; route?: string; status?: number; ms?: number; method?: string; lag_ms?: number; error_type?: string; error_detail?: string }

/** 读近 N 天的服务端事件（按 UTC 日期分文件，坏行跳过）。 */
export function readServerEvents(diagnosticsDir: string, now: Date, days = SERVER_SIGNAL_WINDOW_DAYS): ServerEvent[] {
  const out: ServerEvent[] = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(now.getTime() - i * DAY_MS).toISOString().slice(0, 10);
    let text = "";
    try { text = readFileSync(join(diagnosticsDir, "server-events", `${day}.jsonl`), "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line) continue;
      try { out.push(JSON.parse(line) as ServerEvent); } catch { /* 写到一半的行 */ }
    }
  }
  return out;
}

type Kind = "5xx" | "4xx" | "slow" | "401";
const KIND_LABEL: Record<Kind, string> = { "5xx": "接口返回 5xx", "4xx": "接口返回 4xx", slow: "请求太慢", "401": "登录失效（401）" };

/** 一条事件属于哪类现象：5xx 优先，其次 4xx（401 单独记，404 / 304 不算），最后才是纯慢。 */
function kindOf(e: ServerEvent, rule: BoardRule): Kind | undefined {
  const s = e.status ?? 0;
  const slowMs = rule.slowMs;
  if (s >= 500) return "5xx";
  // 401 只在远程访问里有意义（设备登录失效）；其余板块的 401 是没登录的访问，不是缺陷
  if (s === 401) return rule.board === "remote-access" ? "401" : undefined;
  if (s >= 400 && s !== 404) return "4xx";
  if (e.event_name === "slow_request" && (e.ms ?? 0) >= slowMs) return "slow";
  return undefined;
}

export interface ServerSignals {
  items: IntakeItem[];
  /** 各板块这一轮扫到的相关事件条数（页面「扫描条数」） */
  scanned: Partial<Record<BoardId, number>>;
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : 0; };

/** process_error 的文字里把变动的部分（路径、数字）抹掉，才能把同一类错误归成一条。 */
const processErrorKind = (e: ServerEvent) => `${e.error_type ?? "Error"}：${String(e.error_detail ?? "").replace(/\/[^\s"']+/g, "<路径>").replace(/\d+/g, "N").slice(0, 80)}`;

export function serverSignals(events: ServerEvent[], now: Date): ServerSignals {
  const items: IntakeItem[] = [];
  const scanned: Partial<Record<BoardId, number>> = {};
  const seen = (board: BoardId, n = 1) => { scanned[board] = (scanned[board] ?? 0) + n; };

  // —— 板块：路由 × 现象 ——
  const groups = new Map<string, { rule: BoardRule; route: string; kind: Kind; statuses: Map<number, number>; n: number; first: string; last: string; maxMs: number; sample: ServerEvent }>();
  // 一个 5xx 请求会同时记 slow_request 和 server_error 两条，按请求 id 去重
  const requestIds = new Set<string>();
  for (const e of events) {
    if (e.event_name !== "slow_request" && e.event_name !== "server_error") continue;
    const rule = ruleOf(e.route ?? "");
    if (!rule) continue;
    if (e.request_id) { if (requestIds.has(e.request_id)) continue; requestIds.add(e.request_id); }
    seen(rule.board);
    const kind = kindOf(e, rule);
    if (!kind) continue;
    const key = `${rule.board}\u0001${e.route}\u0001${kind}`;
    const g = groups.get(key) ?? { rule, route: e.route!, kind, statuses: new Map(), n: 0, first: e.at ?? "", last: e.at ?? "", maxMs: 0, sample: e };
    g.n++; g.statuses.set(e.status ?? 0, (g.statuses.get(e.status ?? 0) ?? 0) + 1);
    if ((e.at ?? "") < g.first) g.first = e.at ?? ""; if ((e.at ?? "") > g.last) g.last = e.at ?? "";
    g.maxMs = Math.max(g.maxMs, e.ms ?? 0);
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    if (g.n < SERVER_SIGNAL_MIN) continue;
    const label = KIND_LABEL[g.kind];
    const statusText = [...g.statuses].map(([s, n]) => `${s || "无状态"}×${n}`).join("、");
    const title = `${g.rule.name}：${g.route} ${label}（${g.n} 次）`.slice(0, 60);
    items.push({
      board: g.rule.board, source: "server", key: `server|${g.rule.board}|${g.route}|${g.kind}`, title,
      impact: { occurrences: g.n }, verdict: "unsure", confidence: "low",
      reason: `近 ${SERVER_SIGNAL_WINDOW_DAYS} 天服务端事件流里这个接口出现 ${g.n} 次「${label}」，第一版采集没有历史对照，交给收益评估和人判断`,
      plan: {
        title: `${g.route} ${label}`.slice(0, 40),
        rootCause: `未核实。事件流只记了状态码和耗时（${statusText}${g.maxMs ? `，最长 ${Math.round(g.maxMs / 1000)} 秒` : ""}），没有报错正文；需要对照该接口的代码和同时段日志`,
        impact: `${g.rule.name}相关功能在这些时段失败或明显变慢`,
        proposal: [`读 ${g.route} 对应的路由代码，确认这类状态码 / 耗时是预期行为还是缺陷`, "是预期行为（例如并发时的 409）就改成不上报，或给出明确的用户提示", "是缺陷就补回归测试后修复"],
        benefit: "减少重复失败 / 慢响应，也让之后的采集更准", cost: "未评估", risk: "把预期行为误当缺陷来改",
        acceptance: [`同一接口连续 ${SERVER_SIGNAL_WINDOW_DAYS} 天没有同类事件`, "新增或调整的行为有回归测试"]
      },
      analysis: [
        `来源：服务端事件流（server-events），近 ${SERVER_SIGNAL_WINDOW_DAYS} 天`,
        `接口：${g.sample.method ?? ""} ${g.route}`.trim(), `现象：${label}，共 ${g.n} 次，状态码分布 ${statusText}`,
        `首次 ${g.first}，最近 ${g.last}${g.maxMs ? `；单次最长 ${Math.round(g.maxMs)} 毫秒` : ""}`,
        `门槛：同一接口同一现象 ≥ ${SERVER_SIGNAL_MIN} 次；慢请求按 ${g.rule.slowMs / 1000} 秒算`
      ]
    });
  }

  // —— 主机进程层：事件循环卡顿按天汇总 + process_error ——
  const lagByDay = new Map<string, { n: number; max: number }>();
  const procErrors = new Map<string, { n: number; first: string; last: string; sample: ServerEvent }>();
  for (const e of events) {
    if (e.event_name === "event_loop_lag") {
      const day = (e.at ?? "").slice(0, 10); if (!day) continue;
      const d = lagByDay.get(day) ?? { n: 0, max: 0 }; d.n++; d.max = Math.max(d.max, e.lag_ms ?? 0); lagByDay.set(day, d);
      seen("other");
    } else if (e.event_name === "process_error") {
      const k = processErrorKind(e); const p = procErrors.get(k) ?? { n: 0, first: e.at ?? "", last: e.at ?? "", sample: e };
      p.n++; if ((e.at ?? "") < p.first) p.first = e.at ?? ""; if ((e.at ?? "") > p.last) p.last = e.at ?? ""; procErrors.set(k, p);
      seen("other");
    }
  }
  const today = now.toISOString().slice(0, 10), yesterday = new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);
  const base = median([...lagByDay.values()].map((d) => d.n));
  // 只看「刚过去的一天」：今天还没过完，次数不全；每晚检查时昨天是完整的一天。
  for (const day of [yesterday, today]) {
    const d = lagByDay.get(day);
    if (!d || d.n < HOST_LAG_FLOOR || d.n < base * HOST_LAG_FACTOR) continue;
    items.push({
      board: "other", source: "host", key: `host|event-loop-lag|${day}`, title: `主机进程：${day} 事件循环卡顿 ${d.n} 次`.slice(0, 60),
      impact: { occurrences: d.n }, verdict: "unsure", confidence: "low",
      reason: `这一天的卡顿次数是近 ${SERVER_SIGNAL_WINDOW_DAYS} 天各天中位数（${base}）的 ${(d.n / Math.max(base, 1)).toFixed(1)} 倍，最长一次 ${Math.round(d.max)} 毫秒`,
      plan: {
        title: `${day} 事件循环卡顿偏多`.slice(0, 40),
        rootCause: "未核实。卡顿通常来自主线程上的同步读写、大 JSON 解析或同一时段的重活（部署门禁、全量测试）争用机器",
        impact: "页面请求变慢，部署切换、消息发送在这些时段更容易超时",
        proposal: ["对照当天的部署记录和慢请求路由，找出同时段的重活", "确认是机器争用就把重活挪出高峰；是主线程同步操作就改成异步或分批"],
        benefit: "减少慢响应与切换期失败", cost: "未评估", risk: "把机器负载问题当成代码问题",
        acceptance: ["同一类场景的卡顿次数回到中位数附近"]
      },
      analysis: [
        `来源：服务端事件流 event_loop_lag，近 ${SERVER_SIGNAL_WINDOW_DAYS} 天`,
        `${day}：${d.n} 次，最长 ${Math.round(d.max)} 毫秒；各天中位数 ${base} 次`,
        `各天次数：${[...lagByDay].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k.slice(5)}=${v.n}`).join("，")}`,
        `门槛：单日 ≥ ${HOST_LAG_FLOOR} 次且 ≥ 中位数 ${HOST_LAG_FACTOR} 倍`
      ]
    });
  }
  for (const [kind, p] of procErrors) {
    if (p.n < SERVER_SIGNAL_MIN) continue;
    items.push({
      board: "other", source: "host", key: `host|process-error|${kind}`, title: `主机进程：${kind}（${p.n} 次）`.slice(0, 60),
      impact: { occurrences: p.n }, verdict: "unsure", confidence: "low",
      reason: `近 ${SERVER_SIGNAL_WINDOW_DAYS} 天同一类进程级异常出现 ${p.n} 次`,
      plan: {
        title: `进程异常：${kind}`.slice(0, 40), rootCause: "未核实，需要看异常出现的位置和当时的操作",
        impact: "进程级异常没有被业务代码接住，可能让一次操作整体失败", proposal: ["定位抛出异常的调用点", "能预期的失败改成业务内处理并给出提示"],
        benefit: "减少未接住的异常", cost: "未评估", risk: "", acceptance: [`连续 ${SERVER_SIGNAL_WINDOW_DAYS} 天没有同类进程异常`]
      },
      analysis: [`来源：服务端事件流 process_error，近 ${SERVER_SIGNAL_WINDOW_DAYS} 天`, `类别：${kind}`, `共 ${p.n} 次，首次 ${p.first}，最近 ${p.last}`]
    });
  }
  return { items, scanned };
}
