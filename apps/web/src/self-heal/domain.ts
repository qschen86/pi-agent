/**
 * 领域归并（docs/requirements/self-heal）：「拿不准」的结论按领域收成一张卡。
 *
 * 传输层报错有簇键和事故时间窗（cluster.ts），但「AI 把握不足」的那批不一定是传输层：设计板块的脚本加载失败、
 * 待办删了又出现、人工上报没有明细——它们各自是不同根因假设，却都指向**同一个用户能感知的现象**。
 * 人面对 13 条「拿不准」只能一条条读；按领域收拢后是 3 张卡，每张卡里列着各自的假设，一次决定。
 *
 * 这里只判「属于哪个领域」，不做任何根因判断：并进去的条目全部留在成员和分析过程里，不丢证据。
 *
 * 只收「同一个用户现象反复出现」的两类：前端脚本加载失败、待办删了又出现。
 * 部署窗口的传输层失败不在这里——它有事故时间窗（cluster.ts），跨时间合并会把两次不同的部署混成一次；
 * 人工上报也不合并——每条都是具体一次现场，并按现象合并会掩盖不同事件。
 */
export type DomainId = "static-assets" | "todo-vanish";

export const DOMAIN_LABEL: Record<DomainId, string> = {
  "static-assets": "前端脚本 / 静态资源加载失败",
  "todo-vanish": "待办删了又出现"
};

/** 归领域用的线索：错误类型、标题，加上成员结论的标题和摘要。 */
export interface DomainSignal { errorType?: string; title?: string; text?: string }

/**
 * 判断一条结论属于哪个领域；判不出来返回 undefined（不参与领域归并）。
 * 顺序有意义：先认资源加载，再认待办消失。
 */
export function domainOf(sig: DomainSignal): DomainId | undefined {
  const type = (sig.errorType ?? "").toLowerCase();
  const text = `${sig.title ?? ""}\n${sig.text ?? ""}`;
  if (type === "resource" || /\.js\b|\.css\b|chunk|脚本.{0,6}(加载失败|资源)|静态资源|资源加载失败/i.test(text)) return "static-assets";
  if (/待办.{0,8}(删除|删了|删掉|删除后).{0,10}(又|再|重复|出现|再现)|删除.{0,6}(重复|再现|又出现)/.test(text)) return "todo-vanish";
  return undefined;
}

/** 领域卡片的标题：说清「几条、共几次、按什么收的」，不假装知道根因。 */
export function domainTitle(domain: DomainId, count: number, occurrences: number): string {
  // 老结论没有影响面时不要写「共 0 次」——那看起来像没发生过
  return occurrences > 0
    ? `${DOMAIN_LABEL[domain]}：${count} 条结论按同一现象归并（共 ${occurrences} 次）`
    : `${DOMAIN_LABEL[domain]}：${count} 条结论按同一现象归并`;
}
