import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * 设计漂移守护（docs/requirements/v4.24-design-drift-guard）：让设计规范在日常改动里生效，而不是等部署门禁才暴露。
 *   1. 构建期：本仓库有设计规范时，把一小段规范入口放进派发提示词（首轮，以及上一轮改过界面文件之后）。
 *   2. 回合结束：本轮改过样式 / 前端文件，就用宿主自己的棘轮对照基线，只把本轮「新增或恶化」的违规反馈给模型当轮改掉。
 * 这里只放与 manager 无关的纯逻辑；棘轮本身由 web 层注入（宿主的 scripts/design-ratchet.mjs），不执行工作区里的脚本。
 */
export interface DesignDriftProblem { file: string; rule: string; key: string; lines: number[]; hint: string }
/** 检查上下文：宿主的统计需要知道这次属于哪个会话、第几轮、补救链里第几次，检查逻辑本身不用它。 */
export interface DesignDriftMeta { platformSessionId?: string; turnNo?: number; attempt?: number }
/** root = 工作区 git 根；changed = 本轮改过的界面文件（相对 root）。返回本轮新增 / 恶化的违规。 */
export type DesignDriftChecker = (root: string, changed: readonly string[], meta?: DesignDriftMeta) => Promise<DesignDriftProblem[]> | DesignDriftProblem[];

export const DESIGN_CONTEXT_MARK = "【平台设计规范】";
export const MAX_DESIGN_PROBLEMS = 12;
const BASELINE_FILE = "apps/web/.design/ratchet-baseline.json";

/** 棘轮看的界面文件：主界面 public 下的样式表和 JS，以及子应用的主样式表。 */
export const isDesignUiFile = (path: string): boolean => /^apps\/web\/public\/[^/]+\.(?:css|js)$/.test(path) || /^apps\/[^/]+\/styles\.css$/.test(path);

/** 工作区是不是带设计规范的仓库（有棘轮基线和原则文档）。其他项目的会话不注入、不检查。 */
export const hasDesignSystem = (root: string): boolean => existsSync(join(root, BASELINE_FILE)) && existsSync(join(root, "docs/design/ui-principles.md"));

/** 构建期注入的规范入口：只放入口和红线，按应用指引轻量快照，细节让模型按需去读。 */
export function designContextBlock(): string {
  return [
    `${DESIGN_CONTEXT_MARK}本仓库的界面有设计规范，改样式或前端页面时按目标应用遵守（不必复述）：`,
    "- 变量按应用查快照：主界面查 apps/web/.design/design-tokens.css（定义在 apps/web/public/styles.css 顶部 TOKENS 区段），子应用查各自 apps/<应用>/.design/design-tokens.css 与 design-system.md；不写死色值、px 字号、px 圆角、数字 z-index，主界面不在 TOKENS 外重定义基础 token。",
    "- 新的业务组件、页面布局可以自由设计，只要底层用对应应用的 token；跨页公共组件先查 docs/design/components/，页面骨架照 docs/design/standard-pages.md。",
    "- 原则与模式页：docs/design/ui-principles.md、docs/design/patterns/，按需再读。",
    "- 回合结束平台会用 `node scripts/design-ratchet.mjs` 同口径检查新增违规；确有必要写 `/* ratchet-ok: 原因 */`，不要放宽 ratchet-baseline.json。"
  ].join("\n");
}

export const DESIGN_DRIFT_FIX = [
  "1. 把下面列出的写死值改成对应的 var(--…) 变量（提示里已写明该用哪一类变量，具体名字见 styles.css 顶部 TOKENS 区段）。",
  "2. 确实没有合适的 token 又必须保留：在该声明后面紧跟 `/* ratchet-ok: 原因 */`（原因必填）。不要改 ratchet-baseline.json 去放宽基线。",
  "3. 改完后运行 `node scripts/design-ratchet.mjs` 确认通过，再重新汇报；只处理下面列出的新增违规，不要顺手改存量。"
].join("\n");

/** 反馈给模型的违规清单：一条一行，带文件、行号和该改成什么。 */
export function designDriftProblemLines(problems: readonly DesignDriftProblem[]): string[] {
  const shown = problems.slice(0, MAX_DESIGN_PROBLEMS).map((p) => `${p.file}${p.lines.length ? `:${p.lines.slice(0, 5).join(",")}` : ""}  ${p.key}（${p.rule}）→ ${p.hint}`);
  return problems.length > MAX_DESIGN_PROBLEMS ? [...shown, `……另有 ${problems.length - MAX_DESIGN_PROBLEMS} 处，改完上面这些后再跑一次棘轮检查看剩余`] : shown;
}
