import { existsSync } from "node:fs";
import { join } from "node:path";
import { registryDesignEnabled } from "./design-contract.js";

/**
 * 设计漂移守护（docs/requirements/v4.24-design-drift-guard）：让设计规范在日常改动里生效，而不是等部署门禁才暴露。
 *   1. 构建期：本仓库有设计规范时，把一小段规范入口放进派发提示词（首轮，以及上一轮改过界面文件之后）。
 *   2. 回合结束：本轮改过样式 / 前端文件，就用宿主自己的棘轮对照基线，只把本轮「新增或恶化」的违规反馈给模型当轮改掉。
 * 这里只放与 manager 无关的纯逻辑；棘轮本身由 web 层注入（宿主的 scripts/design-ratchet.mjs），不执行工作区里的脚本。
 */
export interface DesignDriftProblem { file: string; rule: string; key: string; lines: number[]; hint: string }
/** 检查上下文：宿主的统计需要知道这次属于哪个会话、第几轮、补救链里第几次，检查逻辑本身不用它。 */
export interface DesignDriftMeta {
  platformSessionId?: string;
  turnNo?: number;
  attempt?: number;
  /** 本轮命中的登记应用与各自的界面文件（WP1）：一轮可能改多个应用，检查器按应用分别处理。 */
  apps?: Array<{ appId: string; files: string[] }>;
  /** 看起来是界面文件、却不在任何登记工作区里的路径。 */
  ambiguous?: string[];
}
/** root = 工作区 git 根；changed = 本轮改过的界面文件（相对 root）。返回本轮新增 / 恶化的违规。 */
export type DesignDriftChecker = (root: string, changed: readonly string[], meta?: DesignDriftMeta) => Promise<DesignDriftProblem[]> | DesignDriftProblem[];

export const DESIGN_CONTEXT_MARK = "【平台设计规范】";
export const MAX_DESIGN_PROBLEMS = 12;
const BASELINE_FILE = "apps/web/.design/ratchet-baseline.json";

/** 判断用户输入是否涉及界面/样式/前端改造，用于按需注入设计规范入口（避免纯排障、后端、架构会话白白加载）。 */
export const DESIGN_UI_INTENT = /(?:界面|页面|前端|样式|视觉|交互|布局|排版|组件|按钮|弹层|弹窗|卡片|导航|底栏|顶栏|侧栏|图标|主题|夜间模式|深色|浅色|配色|颜色|色值|字号|字体|圆角|间距|阴影|动画|手机端|移动端|响应式|首页|设计稿|原型|设计规范|token|\b(?:ui|ux|css|html|svg|dom|layout|style|styles\.css)\b)/i;

/** 棘轮看的界面文件：主界面 public 下的样式表和 JS，以及子应用的主样式表。 */
export const isDesignUiFile = (path: string): boolean => /^apps\/web\/public\/[^/]+\.(?:css|js)$/.test(path) || /^apps\/[^/]+\/styles\.css$/.test(path);

/** 工作区是不是带设计治理的仓库：有注册表就以注册表为准（全部 off 就是没启用）；没注册表的旧工作区退回固定路径判据。 */
export const hasDesignSystem = (root: string): boolean => registryDesignEnabled(root) ?? (existsSync(join(root, BASELINE_FILE)) && existsSync(join(root, "docs/design/ui-principles.md")));

/** 检查器不可用时注入文案里必须说清楚的一句话：拿得到规范，但这一轮没有任何自动检查。 */
export const DESIGN_CHECK_UNAVAILABLE = "- 本轮自动检查器不可用（宿主脚本、浏览器或依赖缺失）：只能人工对照上面的规范，交付时不得宣称已通过自动检查。";

/** 构建期注入的规范入口：只放入口和红线，按应用指引轻量快照，细节让模型按需去读。
 *  checkerAvailable=false 时（检查器没装 / 依赖缺失）照样注入规范，但明确告出“这轮没人替你检查”——
 *  规范上下文与检查器可用性解耦，不能让模型因为检查器缺失就完全失去应用规范。 */
export function designContextBlock(checkerAvailable = true, appsSection?: string, extras: { mwg?: boolean } = {}): string {
  return [
    `${DESIGN_CONTEXT_MARK}本仓库的界面有设计规范，改样式或前端页面时按目标应用遵守（不必复述）：`,
    ...(appsSection?.trim() ? [appsSection.trim()] : []),
    "- 变量按应用查快照：主界面查 apps/web/.design/design-tokens.css（定义在 apps/web/public/styles.css 顶部 TOKENS 区段），子应用查各自 apps/<应用>/.design/design-tokens.css 与 design-system.md；不写死色值、px 字号、px 圆角、数字 z-index，主界面不在 TOKENS 外重定义基础 token。",
    "- 新的业务组件、页面布局可以自由设计，只要底层用对应应用的 token；跨页公共组件先查 docs/design/components/，页面骨架照 docs/design/standard-pages.md。",
    "- 原则与模式页：docs/design/ui-principles.md、docs/design/patterns/，按需再读。",
    "- 回合结束平台会用 `node scripts/design-ratchet.mjs` 同口径检查新增违规；确有必要写 `/* ratchet-ok: 原因 */`，不要放宽 ratchet-baseline.json。",
    DESIGN_AESTHETIC_TIER_LINE,
    ...(extras.mwg ? [DESIGN_MWG_LINE] : []),
    ...(checkerAvailable ? [] : [DESIGN_CHECK_UNAVAILABLE])
  ].join("\n");
}

/** 同一会话已注入过完整设计规范后，再次改动界面时的 1 行精简提醒（避免反复贴 300 字全文）。 */
export function designReminderBlock(): string {
  return `${DESIGN_CONTEXT_MARK}继续沿用本仓库设计规范：使用对应应用的 design-tokens.css 变量（不写死色值 / px 字号 / px 圆角 / 数字 z-index），勿放宽 ratchet-baseline.json。`;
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

/**
 * 上游现代网页写法（Modern Web Guidance，WP4）：宿主锁定版本、关遥测；回合结束扫本轮改过的界面文件，
 * 只挑比应用基线（<workspace>/.design/mwg-legacy-baseline.json）多出来的过时写法——只记录、下一轮提醒，不续发、不拦部署。
 */
export interface DesignLegacyFinding { file: string; line: number; guideId: string; ruleId: string; message: string; appId?: string }
export type DesignLegacyResult = { ok: true; findings: DesignLegacyFinding[]; scanned: number; notes?: string[] } | { ok: false; reason: string };
/** root = 工作区 git 根；changed = 本轮改过的界面文件（polish 口径，相对 root）。 */
export type DesignLegacyChecker = (root: string, changed: readonly string[], meta?: DesignDriftMeta) => Promise<DesignLegacyResult> | DesignLegacyResult;

export const DESIGN_MWG_SKILL_NAME = "现代网页写法";
/** WP5 审美指导分层：已签发合同的应用不引入上游审美偏好；新应用 / 用户明说重新设计才用上游指南定方向。 */
export const DESIGN_AESTHETIC_TIER_LINE = "- 审美分层：显示「生效 r…」的应用按合同做，上游审美指南（Google / Stitch）只用来自查反例；新应用或用户明说重新设计时，按「界面打磨」技能 references/aesthetics-tiers.md 用上游指南定方向。";
export const DESIGN_MWG_LINE = `- 写弹层、表单、输入框、无障碍、性能这类前端实现前，先按平台技能「${DESIGN_MWG_SKILL_NAME}」查 Modern Web Guidance（锁定版本、离线）；视觉和 token 以本规范为准，MWG 只管实现写法。回合结束会扫本轮改过的界面文件，比基线多出来的过时写法只记录、下一轮提醒，不拦。`;
export const MAX_LEGACY_SHOWN = 8;

/** 一条发现的展示：文件:行 指南 id。 */
export const designLegacyLine = (f: DesignLegacyFinding): string => `${f.file}${f.line ? `:${f.line}` : ""}  ${f.guideId}`;

/** 下一轮派发时补给模型的提醒（只提醒，不要求当轮改）。 */
export function designLegacyReminderBlock(findings: readonly DesignLegacyFinding[]): string {
  const shown = findings.slice(0, MAX_LEGACY_SHOWN).map((f) => `- ${designLegacyLine(f)}`);
  return [
    `${DESIGN_CONTEXT_MARK}上一轮改动比基线多出 ${findings.length} 处过时写法（Modern Web Guidance 扫描，只提醒、不拦，不必复述）：`,
    ...shown,
    ...(findings.length > MAX_LEGACY_SHOWN ? [`- ……另有 ${findings.length - MAX_LEGACY_SHOWN} 处`] : []),
    `之后改到这些位置时，按平台技能「${DESIGN_MWG_SKILL_NAME}」retrieve 对应指南再改；确有理由保留旧写法就保留，不要为了清零硬改，也不要改 mwg-legacy-baseline.json。`
  ].join("\n");
}
