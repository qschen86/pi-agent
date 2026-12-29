/** 发布资格按文件用途判断；设计稿里的 HTML/JS 和测试代码都不能冒充产品实现。 */
export function isFunctionalDeployPath(path: string): boolean {
  if (path.startsWith(".shots/")) return false;
  if (/(^|\/)(?:designs?|docs?|documentation|artifacts?|evidence|screenshots?|videos?|reports?|coverage|dist|test|tests|__tests__|__snapshots__|fixtures|\.platform-browser|\.diagnostics|\.agents|\.codex)(\/|$)/i.test(path)) return false;
  if (/(?:^|\/)(?:readme|changelog|license|agents)(?:\.|$)|\.(?:test|spec)\.[^/]+$/i.test(path)) return false;
  // 源码、页面、样式以及影响构建/运行的配置；Markdown、PDF、设计元数据等不计入。
  return /\.(?:[cm]?[jt]sx?|vue|svelte|css|scss|sass|less|html?|kt|kts|java|swift|m|mm|c|h|cpp|hpp|rs|go|py|sh|bash|zsh|sql|json|ya?ml|toml|xml|gradle|properties)$/i.test(path)
    || /(?:^|\/)(?:Dockerfile|Makefile|Caddyfile|Gemfile|Procfile)(?:\.[^/]+)?$/.test(path);
}

export const NO_FUNCTIONAL_DEPLOY_CHANGES = "没有有效代码变动可提交：仅有设计稿、文档、测试或其他非功能文件变动，不能提交部署。";

/**
 * 阶段计划状态机用的部署事实，和上面的部署门禁同一口径（同 `RT_DEPLOY_NO_CODE`）。
 *
 * 之前按「有未提交改动或领先提交」算：分支上只剩测试 / 文档提交时，阶段锁说「还有未部署的代码，不能标完成」，
 * 部署门禁却说「没有有效代码，不能部署」——阶段停在「待部署」，没有任何出口（2026-12-16，会话 rt-754be6964a7b47e2）。
 */
export interface PhasePlanDeployFacts {
  /** 还有没上线的有效代码：做完的阶段最多标「待部署」 */
  hasUndeployedCode: boolean;
  /** 确定没有能部署的东西：回合结束时，停在「待部署」的阶段收口为「已完成」。读不到 worktree / 共享目录会话不给 */
  nothingToDeploy?: boolean;
  /** 分支上还有没进 main 的改动，但全是测试 / 文档这类部署不了的：不等下一轮，打开会话时就把卡住的「待部署」收口 */
  undeployableLeftovers?: boolean;
}

/** paths：会话 worktree 里还没进 main 的全部路径（已提交 + 未提交 + 未跟踪） */
export function phasePlanFactsFromPaths(paths: readonly string[]): PhasePlanDeployFacts {
  const functional = paths.some(isFunctionalDeployPath);
  return { hasUndeployedCode: functional, nothingToDeploy: !functional, undeployableLeftovers: !functional && paths.length > 0 };
}

/** 共享目录会话、worktree 已删除或读不到：不知道这个会话有什么没上线，既不锁完成也不自动收口 */
export const UNKNOWN_PHASE_PLAN_FACTS: PhasePlanDeployFacts = Object.freeze({ hasUndeployedCode: false });
