import { createHash } from "node:crypto";
import { DESIGN_CONTEXT_MARK, isDesignUiFile } from "./design-drift.js";
import { mainRoutes } from "../../../scripts/design-polish-targets.mjs";

/**
 * 交付前自动打磨 L1（docs/requirements/v4.26-design-auto-polish）：本轮改过界面文件，回合结束由平台起演示预览、
 * 用 Playwright 在手机 / PC × 浅 / 夜下打开改到的页面，跑页内断言并截图；阻断类问题自动续发给会话修，用户不用勾选、不用确认。
 * 这里只放与 manager 无关的纯逻辑；浏览器和预览由 web 层注入（宿主的 scripts/design-polish.mjs），不执行工作区里的脚本。
 */
export type DesignPolishViewport = "phone" | "pc";
export type DesignPolishTheme = "light" | "dark";
/** 首屏、滚到底，以及检查器拦截接口造出来的三种状态：加载中（接口不回）、空数据、接口出错。 */
export type DesignPolishState = "initial" | "scrolled" | "loading" | "empty" | "error" | "narrow" | "overlay-open" | "input" | "return" | "expand" | "submit" | "switch";
/** 阻断类：命中就要求会话修。 */
export type DesignPolishBlockingKind = "script-error" | "console-error" | "image-broken" | "h-scroll" | "text-clipped" | "text-overlap" | "state-blank";
/** 仅记录：存量多、误报风险高，先收数据，不触发续发。 */
export type DesignPolishAdvisoryKind = "tap-target" | "small-font" | "double-back" | "stuck-loading" | "safe-area" | "layout-shift" | "contrast" | "interaction";
export type DesignPolishKind = DesignPolishBlockingKind | DesignPolishAdvisoryKind;

export interface DesignPolishProblem {
  appId?: string;
  route: string;
  viewport: DesignPolishViewport;
  theme: DesignPolishTheme;
  state: DesignPolishState;
  kind: DesignPolishKind;
  detail: string;
  /** 能定位到的元素（简短选择器 + 文本片段），帮模型找到位置。 */
  where?: string;
}

/** passed / failed 是检查过的结论；skipped = 没检查（预览起不来、浏览器不在、超时），不等于通过。 */
export interface DesignPolishResult {
  status: "passed" | "failed" | "skipped";
  routes: string[];
  /** 阻断类问题（status=failed 时非空）。 */
  problems: DesignPolishProblem[];
  advisories: DesignPolishProblem[];
  /** 关键操作与恢复步骤。来源是脱敏预览中的实际检查，缺步骤不推断为通过。 */
  journeys?: Array<{ appId: string; route: string; viewport: string; theme: string; state: string; status: "passed" | "not_run" | "failed" | "not_applicable"; reason?: string }>;
  /** 命中界面裁定（人判过「不用修」的先例）而放行的问题，不算阻断。 */
  ruled?: Array<DesignPolishProblem & { rulingId: string }>;
  /** 截图文件（相对工作区）。 */
  shots: string[];
  /** skipped 的原因，给统计和排查用。 */
  reason?: string;
  /** 相对 main 改过的界面文件的指纹（P2 门禁用）；算不出来时为空。 */
  fingerprint?: string;
  files?: string[];
  durationMs?: number;
  fileResults?: Array<{ path: string; scope?: "sample" | "full"; incomplete?: boolean; status: "passed" | "failed" | "skipped"; reason?: string; targets: Array<{ appId: string; route: string }> }>;
  /**
   * 发布门禁证据（WP7）：这次检查按新证据合同写了几条、有没有算不出指纹而跳过的应用。
   * 缺这条记录时部署门禁不会把这轮检查当成候选证据，所以失败要显式带出来。
   */
  evidence?: { written: number; ledger?: string; error?: string; skipped?: Array<{ appId: string; reason: string }> };
  /** 本轮实现图与同会话确认稿的对照摘要，包含未能对照的画面。 */
  fidelity?: string;
  /** 视觉基准比对（只提醒）：首屏截图和人确认过的基准比，变了几张、新页面几张、涉及哪些页面。 */
  visual?: { compareId: string; changed: number; added: number; pages: string[] };
}

/** 通过提示里附的视觉基准一句话：没有变化就不说。 */
export function visualBaselineNote(visual: DesignPolishResult["visual"]): string {
  if (!visual || (!visual.changed && !visual.added)) return "";
  const parts = [visual.changed ? `${visual.changed} 张画面和基准不同` : "", visual.added ? `${visual.added} 张新画面还没有基准` : ""].filter(Boolean);
  return `；${parts.join("、")}，到 设置 → 设计 harness → 视觉基准 确认`;
}

export interface DesignPolishMeta {
  platformSessionId?: string;
  turnNo?: number;
  attempt?: number;
  /** 本轮命中的登记应用与各自的界面文件（WP1）：多应用时按应用分别规划目标。 */
  apps?: Array<{ appId: string; files: string[] }>;
  /** 看起来是界面文件、却不在任何登记工作区里的路径。 */
  ambiguous?: string[];
  /** 后台补查（v4.30 P0-d）：回合内预算不够的文件转后台分批查完，页数上限和时长上限更大。 */
  background?: boolean;
}
/** root = 工作区 git 根；changed = 本轮改过的界面文件（相对 root）。检查器自己负责超时，不抛出（抛出视为没检查）。 */
export type DesignPolishChecker = (root: string, changed: readonly string[], meta?: DesignPolishMeta) => Promise<DesignPolishResult>;

export const MAX_POLISH_ROUTES = 3;
/** 单次检查的截图总上限（每批 12 张，L2 实际送审最多 8 张）。 */
export const MAX_POLISH_SHOTS = 12;
export const MAX_POLISH_PROBLEMS = 8;
export const POLISH_RECORD_FILE = ".design-polish/record.json";

export const BLOCKING_KINDS: readonly DesignPolishBlockingKind[] = ["script-error", "console-error", "image-broken", "h-scroll", "text-clipped", "text-overlap", "state-blank"];
export const isBlockingKind = (k: string): k is DesignPolishBlockingKind => (BLOCKING_KINDS as readonly string[]).includes(k);

/** 非界面文件：测试 / 构建 / 服务脚本、Node 服务模块、纯翻译词典、service worker 与设计资产不算界面文件。 */
const isNonUiPolishPath = (path: string): boolean => /(?:^|\/)(?:\.design|scripts|test|tests|__tests__|node_modules|dist|build|coverage|data)\//.test(path) || /^apps\/homebrew\/src\//.test(path) || /\.(?:test|spec)\.[cm]?[jt]s$/.test(path) || /(?:^|\/)(?:build|serve|vite\.config|vitest\.config|webpack\.config|rollup\.config)\.[cm]?js$/.test(path) || /(?:^|\/)(?:sw|register-sw)\.js$/.test(path) || /(?:^|\/)i18n(?:-[a-z][a-z0-9_-]*)?\.[cm]?js$/.test(path);
/** 打磨看的界面文件：棘轮看的那批，再加主界面的 HTML 入口。 */
export const isPolishUiFile = (path: string): boolean => path !== "apps/android/scripts/package-release.mjs" && !isNonUiPolishPath(path) && (isDesignUiFile(path) || /^apps\/web\/public\/[^/]+\.html$/.test(path) || /^apps\/(?!web\/)[^/]+\/.+\.(?:css|js|mjs|html)$/.test(path));

/**
 * 路由清单辅助 API。保留嵌套页面、不回退首页；逐文件记账必须使用完整目标计划，不能用此截断结果。
 */
export function pickPolishRoutes(changed: readonly string[], routes: readonly string[]): string[] {
  return [...new Set(changed.flatMap(file => mainRoutes(file, routes)))].sort().slice(0, MAX_POLISH_ROUTES);
}

/** 指纹：改过的界面文件（相对 main 的累计）的 路径 + git blob 哈希，排序后取 sha256。门禁按候选提交重算同一份。 */
export function designPolishFingerprint(entries: ReadonlyArray<{ path: string; blob: string }>): string {
  const h = createHash("sha256");
  for (const e of [...entries].sort((a, b) => a.path.localeCompare(b.path))) h.update(`${e.path}\0${e.blob}\n`);
  return h.digest("hex");
}

const KIND_LABEL: Record<DesignPolishKind, string> = {
  "script-error": "页面脚本报错", "console-error": "控制台报错", "image-broken": "图片加载失败", "h-scroll": "手机出现横向滚动",
  "text-clipped": "文字被裁切", "text-overlap": "文字互相重叠", "state-blank": "整页空白", "tap-target": "可点区域偏小", "small-font": "字号偏小", "double-back": "重复的返回控件", "stuck-loading": "出错后仍在加载",
  "safe-area": "操作落入安全区", "layout-shift": "数据返回后操作移位", contrast: "颜色对比不足", interaction: "操作未达到预期"
};
export const designPolishKindLabel = (k: DesignPolishKind): string => KIND_LABEL[k] ?? k;

const VIEWPORT_LABEL: Record<DesignPolishViewport, string> = { phone: "手机", pc: "PC" };
const THEME_LABEL: Record<DesignPolishTheme, string> = { light: "浅色", dark: "夜间" };
const STATE_LABEL: Record<DesignPolishState, string> = { initial: "首屏", scrolled: "滚到底", loading: "加载中", empty: "空数据", error: "接口出错", narrow: "320 窄屏", "overlay-open": "打开弹层", input: "输入", return: "返回", expand: "展开", submit: "提交", switch: "切换" };

/** 反馈给模型的问题清单：同一类问题在同一页同一元素只留一条（合并出现的组合），最多 MAX_POLISH_PROBLEMS 条。 */
export function designPolishProblemLines(problems: readonly DesignPolishProblem[]): string[] {
  const merged = new Map<string, { p: DesignPolishProblem; combos: string[] }>();
  for (const p of problems) {
    const key = `${p.appId ?? "heji-web"}|${p.route}|${p.kind}|${p.where ?? p.detail}`;
    const combo = `${VIEWPORT_LABEL[p.viewport]}${THEME_LABEL[p.theme]}${STATE_LABEL[p.state]}`;
    const got = merged.get(key);
    if (got) { if (!got.combos.includes(combo)) got.combos.push(combo); } else merged.set(key, { p, combos: [combo] });
  }
  const all = [...merged.values()].map(({ p, combos }) => `${p.appId && p.appId !== "heji-web" ? p.appId + " " : ""}#${p.route}  ${designPolishKindLabel(p.kind)}：${p.detail}${p.where ? `（${p.where}）` : ""}  出现在：${combos.join("、")}`);
  return all.length > MAX_POLISH_PROBLEMS ? [...all.slice(0, MAX_POLISH_PROBLEMS), `……另有 ${all.length - MAX_POLISH_PROBLEMS} 类，改完上面这些后平台会再检查一遍`] : all;
}

/** 会话里「界面检查」提示的结构化部分：逐条问题可判「不用修」（记成界面裁定先例）。 */
export interface DesignPolishCardItem {
  appId: string;
  route: string;
  kind: DesignPolishKind;
  kindLabel: string;
  /** 匹配先例用的元素：能定位就是定位（选择器 + 文本片段），否则是报错原文；与宿主 polishProblemElement 同口径。 */
  element: string;
  detail: string;
  combos: string[];
}
export interface DesignPolishCard { problems: DesignPolishCardItem[]; more?: number; ruled?: number }

export function designPolishCard(result: Pick<DesignPolishResult, "problems" | "ruled">): DesignPolishCard {
  const merged = new Map<string, DesignPolishCardItem>();
  for (const p of result.problems) {
    const appId = p.appId ?? "heji-web", element = String(p.where || p.detail || "").slice(0, 200);
    const key = `${appId}|${p.route}|${p.kind}|${element}`;
    const combo = `${VIEWPORT_LABEL[p.viewport]}${THEME_LABEL[p.theme]}${STATE_LABEL[p.state]}`;
    const got = merged.get(key);
    if (got) { if (!got.combos.includes(combo)) got.combos.push(combo); continue; }
    merged.set(key, { appId, route: p.route, kind: p.kind, kindLabel: designPolishKindLabel(p.kind), element, detail: String(p.detail ?? "").slice(0, 200), combos: [combo] });
  }
  const all = [...merged.values()];
  const ruled = result.ruled?.length ?? 0;
  return { problems: all.slice(0, MAX_POLISH_PROBLEMS), ...(all.length > MAX_POLISH_PROBLEMS ? { more: all.length - MAX_POLISH_PROBLEMS } : {}), ...(ruled ? { ruled } : {}) };
}

export const DESIGN_POLISH_FIX = [
  "1. 按下面每条的页面、组合和元素位置，在对应样式或脚本里修掉；只处理列出的问题，不要顺手改别的。",
  "2. 手机端只上下滚动：不要靠 overflow-x 隐藏来掩盖横向溢出，要让内容换行、收缩或改布局；长文字要么完整展示，要么用省略号并保留查看全文的途径。",
  "3. 吸顶 / 悬浮元素不能压住正文；文字之间不能互相覆盖。",
  "4. 本次自动打磨补救改完后平台会自动复查，不需要你自己手工补截图（常规功能交付仍按强约束截图规则执行）；确认是误报（装饰层、有意为之）时，在回复里用一句话说明原因即可。"
].join("\n");

/** 检查台账里的一条记录（P2 部署门禁按 路径 + 内容哈希 查）。格式与 scripts/design-polish-gate.mjs 的读取方一致。 */
export interface DesignPolishLedgerEntry { v: 1; scope?: "sample" | "full"; incomplete?: boolean; coverageVersion?: number; targets?: Array<{ appId: string; route: string }>; path: string; blob: string; status: "passed" | "failed" | "skipped"; at: string; source: "turn-end"; session?: string; summary?: string }

/** 台账同一（路径 + 内容哈希）以最新一条为准。但「没检查成」不构成新证据：预算不够、预览起不来、浏览器被回收时，
 *  不能把这份内容**已经**通过过的记录降级成未检查，否则一个文件（如全局样式表要 53 个页面）永远通不过。失败记录照常覆盖。 */
export function keepPassedEntries(incoming: DesignPolishLedgerEntry[], existing: ReadonlyArray<Pick<DesignPolishLedgerEntry, "path" | "blob" | "status">>): DesignPolishLedgerEntry[] {
  const passed = new Set(existing.filter((e) => e.status === "passed").map((e) => `${e.path}\0${e.blob}`));
  return incoming.filter((e) => !(e.status === "skipped" && passed.has(`${e.path}\0${e.blob}`)));
}

/** 本次检查对「本轮改过的界面文件」各记一条：passed / failed / skipped 与整次检查结论一致；failed 带第一条问题，skipped 带原因。 */
export function designPolishLedgerEntries(opts: { files: ReadonlyArray<{ path: string; blob: string }>; result: Pick<DesignPolishResult, "status" | "problems" | "reason" | "fileResults">; at: string; session?: string }): DesignPolishLedgerEntry[] {
  const { files, result, at, session } = opts;
  const summary = result.status === "failed" ? designPolishProblemLines(result.problems)[0] : result.status === "skipped" ? result.reason : undefined;
  return files.map((f) => {
    const covered = result.fileResults?.find(r => r.path === f.path);
    const status = covered?.status ?? (result.status === "failed" ? "failed" : "skipped");
    const note = covered?.reason ?? summary ?? (covered ? undefined : "缺少逐文件页面覆盖记录");
    return { v: 1, coverageVersion: 2, ...(covered?.scope ? { scope: covered.scope } : {}), ...(covered?.incomplete ? { incomplete: true } : {}), targets: covered?.targets ?? [], path: f.path, blob: f.blob, status, at, source: "turn-end", ...(session ? { session } : {}), ...(note ? { summary: note.slice(0, 200) } : {}) };
  });
}

/** 后台补查（v4.30 P0-d）：回合内因为页数预算没查的文件。 */
export const isPolishBudgetReason = (reason: string | undefined): boolean => !!reason && /预算/.test(reason);
export const POLISH_BACKGROUND_MINUTES = 10;

/** 没查完的文件和它们要查的页面数（去重）；filter 只挑某类原因（如预算不足）。 */
export function polishUnchecked(result: Pick<DesignPolishResult, "fileResults">, filter: (reason: string | undefined) => boolean = () => true): { files: string[]; routes: number } {
  const files: string[] = []; const routes = new Set<string>();
  for (const f of result.fileResults ?? []) {
    if (!(f.status === "passed" && f.incomplete) && !(f.status === "skipped" && filter(f.reason))) continue;
    files.push(f.path);
    for (const t of f.targets) routes.add(`${t.appId}:${t.route}`);
  }
  return { files, routes: routes.size };
}

/** 后台补查发现的问题：下一轮人发消息时提醒一次（只提醒，不自动续轮）。 */
export function designPolishReminderBlock(lines: readonly string[]): string {
  return [
    `${DESIGN_CONTEXT_MARK}上一轮改到的页面在后台补查（手机 / PC × 浅色 / 夜间）时发现下面的问题，请在这一轮顺手修掉（不必复述）：`,
    ...lines.map((l) => `- ${l}`),
    `怎么改：\n${DESIGN_POLISH_FIX}`,
  ].join("\n");
}
