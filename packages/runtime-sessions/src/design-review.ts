import { DESIGN_CONTEXT_MARK } from "./design-drift.js";

/**
 * 应用界面 AI 视觉评审（Design Harness 升级 V2.0 · WP9，L2）：L1 自动检查通过后，拿它截好的手机 / PC × 浅 / 夜截图，
 * 对照应用设计规范、原则与人工检查项，让看图模型找「机器断言查不出、但人一眼能看出」的问题。
 * 只记录 + 下一轮提醒：不续发、不拦部署；后台跑，不拖慢回合。评审本身由宿主注入（模型凭据在宿主）。
 */
export type DesignVisualSeverity = "major" | "minor" | "suggestion";
export const DESIGN_VISUAL_CATEGORIES = ["hierarchy", "spacing", "color", "typography", "consistency", "state", "copy", "anti-pattern", "dark-mode", "other"] as const;
export type DesignVisualCategory = typeof DESIGN_VISUAL_CATEGORIES[number];

export interface DesignVisualFinding {
  severity: DesignVisualSeverity;
  category: DesignVisualCategory;
  appId: string;
  route: string;
  viewport?: string;
  theme?: string;
  state?: string;
  /** 截图里的位置（人话描述）。 */
  where: string;
  message: string;
  fix?: string;
  /** 依据：PB-0xx / 原则 n / token 名 / 合同条目。 */
  rule?: string;
  /** 之前评审确认修好过、这次又出现。 */
  regressed?: boolean;
}

export type DesignVisualReviewResult =
  /**
   * findings：回合末评审只含这次新发现（或修好又出现）的重要问题——页面上早就有、还没解决的已知问题不在里面。
   * open = 这些页面还有几个已知问题没解决；resolved = 这次确认修好了几个；reused = 截图和上次评审时一样，没调模型、沿用上次结论。
   */
  | { status: "ok"; reviewId: string; findings: DesignVisualFinding[]; shots: number; deferred?: number; open?: number; resolved?: number; reused?: boolean }
  | { status: "skipped" | "failed"; reason: string };

export interface DesignVisualReviewInput {
  root: string;
  /** L1 截图（相对 root）。 */
  shots: readonly string[];
  routes: readonly string[];
  platformSessionId?: string;
  turnNo?: number;
  source: "turn-end" | "manual";
}
export type DesignVisualReviewer = (input: DesignVisualReviewInput) => Promise<DesignVisualReviewResult>;

export const SEVERITY_LABEL: Record<DesignVisualSeverity, string> = { major: "重要", minor: "一般", suggestion: "建议" };
export const MAX_REVIEW_SHOWN = 6;

/** 时间线 / 提醒里的一行。 */
export const designVisualLine = (f: DesignVisualFinding): string =>
  `[${SEVERITY_LABEL[f.severity]}${f.regressed ? " · 修好后又出现" : ""}] ${f.appId === "heji-web" ? "" : `${f.appId} `}${f.route}${f.viewport ? ` ${f.viewport}` : ""}${f.theme ? `/${f.theme}` : ""}${f.state && f.state !== "initial" ? `/${f.state}` : ""}：${f.where ? `${f.where}——` : ""}${f.message}`;

/** 下一轮派发时补给模型的提醒：只列上一轮评审新发现的问题（回合末评审只采纳重要）；页面上的已知问题不重复提醒。 */
export function designVisualReminderBlock(findings: readonly DesignVisualFinding[]): string {
  const shown = findings.slice(0, MAX_REVIEW_SHOWN).map((f) => `- ${designVisualLine(f)}${f.fix ? `（建议：${f.fix}）` : ""}${f.rule ? `〔${f.rule}〕` : ""}`);
  return [
    `${DESIGN_CONTEXT_MARK}上一轮改到的页面做了 AI 视觉评审，下面是这次新发现的问题（只提醒、不拦，不必复述）：`,
    ...shown,
    ...(findings.length > MAX_REVIEW_SHOWN ? [`- ……另有 ${findings.length - MAX_REVIEW_SHOWN} 条，见设置 → 设计 harness → 视觉评审`] : []),
    "评审是模型看截图给的意见，可能看错：确认属实、且在设计合同允许的范围内再改；不属实或与用户要求冲突就忽略。"
  ].join("\n");
}
