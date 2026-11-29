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
