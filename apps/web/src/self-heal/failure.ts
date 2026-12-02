/**
 * 修复会话失败的原因分类（docs/requirements/self-heal「失败按原因计数」）。
 *
 * 以前所有失败共用一个「连续 2 次」上限：额度耗尽、模型不可用这类「现在做不了、过一阵就能做」的失败，
 * 和「会话跑了、代码没改好」一样消耗次数，打满就永久不再自动修。现在分三类：
 *  - quota：额度 / 限流耗尽。等额度恢复就行，不是方案的问题；
 *  - infra：服务暂时不可用（存储 503、模型不可用、网络、进程被拉走）。同样是等一等；
 *  - code：会话跑起来了但没做成（超时、没有结果、最后一轮失败、幂等键冲突这类平台缺陷）。
 * 前两类单独计数、上限更宽（连续几晚），并且会被自动重试；第三类沿用原来的 2 次上限。
 */
export type FailureKind = "quota" | "infra" | "code";

const QUOTA = /usage limit|rate[ _-]?limit|session limit|hit your (?:\w+ )?limit|quota|out of credits|billing|额度|限流|配额|\b429\b/i;
const INFRA = /\b50[234]\b|service unavailable|overloaded|timed? ?out|timeout|etimedout|econn(?:reset|refused)|enotfound|socket hang up|fetch failed|network|temporar|暂时|不可用|会话存储|超时|网络|进程已退出|server_error|internal server error/i;

/** 把失败文本归类。quotaFlag 是 runtime 已经确认的「这一轮因额度中断」，优先于文字判断。 */
export function classifyFailure(text: string, quotaFlag?: boolean): FailureKind {
  if (quotaFlag) return "quota";
  if (QUOTA.test(text)) return "quota";
  if (INFRA.test(text)) return "infra";
  return "code";
}

/** 不是「代码改不好」的失败：单独计数、自动重试。 */
export const isTransient = (k: FailureKind): boolean => k !== "code";

export const KIND_LABEL: Record<FailureKind, string> = { quota: "额度 / 限流", infra: "服务暂时不可用", code: "修复没做成" };
