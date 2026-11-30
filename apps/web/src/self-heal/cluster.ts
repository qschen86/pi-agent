/**
 * 结论的簇键（方案 B）：让同一现象不再按路由 / 页面拆成几十条结论。
 *
 * 链路指纹是 sha256(组件|错误类型|路由或栈顶帧)，对定位很有用，但「读取超时 / 网络断开 / 接口 5xx」
 * 这类传输层报错天生会一次部署切换就同时打在很多路由和页面上：按指纹走，一次切换就裂成二三十条
 * 结论，人看到的是「一堆重复的待确认」。
 *
 * 所以自愈的结论候选对这类报错改用固定簇键（cluster:v1|transport|<错误类型>）：
 * - 同一个板块里同类报错只有一条结论，后续同类的报错挂到它下面（members 记原始指纹）；
 * - 定位信息不丢：原始指纹、组件 / 路由都写在分析过程里；
 * - 屏蔽规则仍然可以按指纹命中原句（见 service.nightly 里把 members 一起交给 ignoredBy）。
 *
 * 其余报错（js、promise、resource、server 端异常等）保持按指纹一条，它们本来就不是同一根因。
 */
/** 传输层报错：连接层 / 网关 / 部署切换造成的那一类，不按接口拆。 */
export const TRANSPORT_TYPES = ["timeout", "network", "http_5xx"] as const;
export type TransportType = (typeof TRANSPORT_TYPES)[number];

export const TRANSPORT_LABEL: Record<TransportType, string> = { timeout: "读取超时", network: "网络断开", http_5xx: "接口 5xx" };

export const isTransportType = (t: string | undefined): t is TransportType => !!t && (TRANSPORT_TYPES as readonly string[]).includes(t);

/** 固定簇键：只由错误类型决定，和路由、页面、栈顶帧无关。 */
export const transportClusterKey = (t: string | undefined): string | undefined => (isTransportType(t) ? `cluster:v1|transport|${t}` : undefined);

/** 簇键里的错误类型（不是族键返回 undefined）。 */
export const transportTypeOfKey = (key: string): TransportType | undefined => {
  const m = /^cluster:v1\|transport\|(.+)$/.exec(key);
  return m && isTransportType(m[1]) ? m[1] : undefined;
};

/** 结论标题：保留被选中那条的原标题，只在末尾标注同类条数。 */
export function clusterTitle(base: string, count: number): string {
  const clean = base.replace(/（同类 \d+ 条）$/, "");
  return count > 1 ? `${clean}（同类 ${count} 条）` : clean;
}

/** 传输层报错的中文说法（不是传输层返回 undefined）。 */
export const transportLabel = (t: string | undefined): string | undefined => (isTransportType(t) ? TRANSPORT_LABEL[t] : undefined);

/* ------------------------------ 跨板块同源：同一次事故 ------------------------------ */

/**
 * 传输层报错是「一次部署切换打在所有页面」造成的：同一次窗口里，ci-deploy 看到读取超时、设计板块看到脚本加载失败、
 * 会话板块看到接口 5xx，按板块 / 按指纹算就是七八条结论，人看到的是「一堆待确认」，其实只有一次事故。
 * 所以这些按**时间窗**再聚一层：首末次挨着（间隔 ≤ 6 小时）算同一次，单簇跨度不超过 12 小时，不限板块、不限类型。
 */
export const INCIDENT_GAP_MS = 6 * 3_600_000;
export const INCIDENT_SPAN_MS = 12 * 3_600_000;

/** 事故簇键：由窗口起点所在小时决定，所以同一个窗口每晚算出同一个键（跨板块共用）。 */
export const incidentKey = (startMs: number): string => `cluster:v1|incident|${new Date(startMs).toISOString().slice(0, 13)}`;
export const isIncidentKey = (key: string): boolean => key.startsWith("cluster:v1|incident|");

/** 一次事故的标题：说清「几个板块、几种类型、几条」，不假装知道根因。 */
export function incidentTitle(boards: number, types: number, count: number): string {
  return `一次事故：${boards > 1 ? `${boards} 个板块` : "多个页面"}集中出现传输层报错（${types} 种类型 / ${count} 条）`;
}

export interface IncidentEntry { board: string; type?: string; start?: number; end?: number }

/** 按时间窗把条目聚成事故簇（只收有传输层类型、有首末次时间的条目）。 */
export function incidentClusters<T>(items: T[], of: (t: T) => IncidentEntry): Array<{ at: number; items: T[] }> {
  const entries = items
    .map((t) => ({ t, e: of(t) }))
    .filter((x): x is { t: T; e: IncidentEntry & { type: string; start: number } } => !!x.e.type && x.e.start !== undefined && Number.isFinite(x.e.start))
    .sort((a, b) => a.e.start - b.e.start);
  const out: Array<{ at: number; items: T[]; end: number }> = [];
  for (const x of entries) {
    const cur = out.at(-1);
    const end = Math.max(x.e.start, x.e.end ?? x.e.start);
    if (cur && x.e.start <= cur.end + INCIDENT_GAP_MS && x.e.start - cur.at <= INCIDENT_SPAN_MS) {
      cur.items.push(x.t);
      cur.end = Math.max(cur.end, end);
      continue;
    }
    out.push({ at: x.e.start, items: [x.t], end });
  }
  return out.map(({ at, items }) => ({ at, items }));
}
