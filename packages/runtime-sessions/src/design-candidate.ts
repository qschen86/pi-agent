import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ProjectedEvent } from "./types.js";
import { isDeployedSkillPath } from "./ui-report-check.js";

/**
 * 设计质量闭环 P0-a（docs/requirements/v4.30-design-quality-loop）：把「界面打磨」出的原型当成一个候选，
 * 由平台建档、按候选指纹记证据、给出验收状态。这里只放与 manager 无关的纯逻辑：
 *   - 从本轮事件里认出交付了哪些原型（runId）；
 *   - 候选状态怎么由各层证据推出来（没跑的层不能算通过）；
 *   - 时间线上那一行怎么写。
 * 真正读文件、跑规范检查、写候选档案的是宿主注入的检查器（apps/web/src/design-preview-checker.ts），不执行工作区脚本。
 */
export type DesignCandidateState = "draft" | "checking" | "revising" | "accepted" | "needs-review" | "cancelled";
/** shadow = 观察期：照跑照记，不续发、不拦；enforced = 正式闭环（P0-e 之后由用户确认开启）。 */
export type DesignQualityMode = "shadow" | "enforced";
export type DesignCandidateLayer = "L0" | "L1" | "L2";
/** not-run = 这一层还没接入 / 没轮到；skipped = 该跑但没跑成。两者都不是通过。 */
export type DesignLayerStatus = "passed" | "failed" | "skipped" | "not-run";

export interface DesignLayerEvidence { layer: DesignCandidateLayer; status: DesignLayerStatus; reason?: string; findings?: number }

/** 原型规范检查（L0 静态）的一条问题：同一份样式被多屏共用时只记一条，screens 列出出现在哪些屏。 */
export interface DesignL0Finding {
  rule: string;
  key: string;
  /** 样式来源：屏内自己的 <style>（own）、style 属性（style-attr），或打包时内联进来的文件（相对屏文件的 href）。 */
  source: string;
  line: number;
  text: string;
  hint: string;
  screens: string[];
}

/** 原型浏览器检查（L1）的一条问题：同一屏同一元素同一类问题跨设备 / 主题合并，combos 列出出现在哪些组合。 */
export interface DesignL1Finding {
  kind: string;
  detail: string;
  where?: string;
  /** 「A/list」；外壳问题是「外壳」。 */
  screen: string;
  combos: string[];
}

export interface DesignL2Summary {
  /** 哪个席位评的（claude-code/xxx、codex/xxx）；没评成时为空。 */
  reviewer?: string;
  verdict?: "accept" | "revise" | "uncertain";
  /** 7 维加权分（1–5），只用于比较和趋势。 */
  weightedScore?: number;
  /** 要修的问题：blocking 或高可信 major。 */
  findings: Array<{ severity: string; target: string; location: string; evidence: string; fix: string; confidence: string }>;
  /** 不要求修的意见条数（低可信 major / minor / suggestion）。 */
  others: number;
  /** 高保真稿的保真度核对：not-final = 评审判定不是最终稿，卡片不出「确认这版」、确认接口拒绝。 */
  fidelity?: { verdict: "final" | "not-final" | "uncertain"; evidence: string; gaps: string[] };
}

export interface DesignCandidateSummary {
  runId: string;
  appId: string;
  scope: "registered" | "provisional";
  /** 生效合同：「r0001」/「未签发」/「临时范围」。 */
  contract: string;
  mode: DesignQualityMode;
  state: DesignCandidateState;
  fingerprint: string;
  /** 指纹和上一次记录一样：证据沿用，不重复提醒。 */
  unchanged: boolean;
  targets: number;
  layers: DesignLayerEvidence[];
  l0: DesignL0Finding[];
  /** L1 阻断类问题（只记录类不在这里，见候选档案）。 */
  l1?: DesignL1Finding[];
  /** L1 截图数（相对宿主候选目录存放，L2 评审用）。 */
  shots?: number;
  /** L2 视觉评审摘要（只列要修的问题；完整结果在候选档案里）。 */
  l2?: DesignL2Summary;
  /** 卡片上展示的截图（宿主候选目录里的文件名，按 /api/design-harness/candidates/<runId>/shots/<name> 读）。 */
  shotList?: Array<{ name: string; label: string; baseline?: boolean }>;
  /** 未验收的原因（人话）。 */
  reasons: string[];
  /** 稿件类型：只有高保真稿能在会话里确认成「界面改动授权」。 */
  fidelity?: "sketch" | "hifi";
  /** 方案列表（确认时选哪个方案）；contractChanges = 这个方案带来几处合同改动。 */
  directions?: DesignCandidateDirection[];
}
export interface DesignCandidateDirection { id: string; name: string; contractChanges: number; recommended?: boolean; fidelity?: DesignL2Summary["fidelity"] }

export type DesignCandidateCheckResult =
  | { status: "ok"; candidate: DesignCandidateSummary }
  | { status: "invalid"; runId: string; reason: string };

export interface DesignCandidateCheckInput {
  /** 可能放着 .ui-refinement-runs 的根目录（会话 worktree 优先，再到工作区）。 */
  roots: readonly string[];
  runIds: readonly string[];
  /** 本轮（补救链）用户原话，给 L2 评审当需求依据；平台自动发的整改提示不算。 */
  userText?: string;
  platformSessionId?: string;
  turnNo?: number;
}
/** 检查器自己负责超时，不抛出（抛出视为这一轮没检查）。 */
export type DesignCandidateChecker = (input: DesignCandidateCheckInput) => Promise<DesignCandidateCheckResult[]>;

export const RUNS_DIRNAME = ".ui-refinement-runs";
export const RUN_ID_RE = /\bui-\d{8}-\d{4}-[a-z0-9]{4}\b/g;
/** 一轮最多建档几个原型（防止模型一轮里反复出稿把检查拖得很长）。 */
export const MAX_CANDIDATES_PER_TURN = 3;

const isOneRunId = (s: string) => /^ui-\d{8}-\d{4}-[a-z0-9]{4}$/.test(s);

/**
 * 本轮（since..turnNo）交付了哪些原型：
 *   1. 跑了已部署技能的 draft.mjs / preview.mjs build，输出里的 runId；
 *   2. 回复里引用的带目录 preview.html 路径里的 runId；
 *   3. 跑了出稿脚本但输出被截断 / 重定向时，退回看 sinceMs 之后新生成的 preview.json（只在确实跑了脚本时才看，避免误认）。
 */
export function previewRunsOfTurn(opts: { events: readonly ProjectedEvent[]; since: number; turnNo: number; assistantText: string; skillRoot?: string; roots?: readonly string[]; sinceMs?: number }): string[] {
  const ids: string[] = [];
  const add = (id: string) => { if (isOneRunId(id) && !ids.includes(id)) ids.push(id); };
  let ran = false;
  for (const e of opts.events) {
    if (e.kind !== "tool" || e.turnNo === undefined || e.turnNo < opts.since || e.turnNo > opts.turnNo) continue;
    const cmd = e.tool?.input ?? "";
    if (!isDeployedSkillPath(cmd, opts.skillRoot)) continue;
    if (!cmd.includes("draft.mjs") && !(cmd.includes("preview.mjs") && /\bbuild\b/.test(cmd))) continue;
    if (e.tool?.exitCode !== undefined && e.tool.exitCode !== null && e.tool.exitCode !== 0) continue;
    ran = true;
    const out = e.tool?.output ?? "";
    const named = /"runId"\s*:\s*"(ui-\d{8}-\d{4}-[a-z0-9]{4})"/.exec(out)?.[1] ?? /--run\s+(ui-\d{8}-\d{4}-[a-z0-9]{4})/.exec(cmd)?.[1];
    if (named) add(named);
  }
  for (const m of opts.assistantText.matchAll(new RegExp(`${RUNS_DIRNAME.replace(".", "\\.")}/(ui-\\d{8}-\\d{4}-[a-z0-9]{4})/preview\\.html`, "g"))) add(m[1]!);
  if (ran && !ids.length && opts.roots && opts.sinceMs !== undefined) for (const id of recentPreviewRuns(opts.roots, opts.sinceMs)) add(id);
  return ids.slice(-MAX_CANDIDATES_PER_TURN);
}

/** sinceMs 之后写过 preview.json 的运行目录（新到旧）。读不了的目录跳过。 */
export function recentPreviewRuns(roots: readonly string[], sinceMs: number): string[] {
  const found: Array<{ id: string; at: number }> = [];
  for (const root of new Set(roots)) {
    let names: string[] = [];
    try { names = readdirSync(join(root, RUNS_DIRNAME)); } catch { continue; }
    for (const id of names) {
      if (!isOneRunId(id)) continue;
      try { const at = statSync(join(root, RUNS_DIRNAME, id, "preview.json")).mtimeMs; if (at >= sinceMs) found.push({ id, at }); } catch { /* 没有 preview.json 的不是原型 */ }
    }
  }
  return [...new Map(found.sort((a, b) => b.at - a.at).map((f) => [f.id, f])).keys()];
}

const LAYER_LABEL: Record<DesignCandidateLayer, string> = { L0: "规范检查", L1: "浏览器检查", L2: "视觉评审" };
export const designLayerLabel = (l: DesignCandidateLayer): string => LAYER_LABEL[l];

/**
 * 候选状态由证据推出：三层都 passed 才是 accepted；任何一层失败、没跑成、还没接入都是 needs-review，并写明原因。
 * 用户明确要草稿时是 draft（之后正式交付要重新验收）。不存在「没检查就当通过」。
 */
export function deriveCandidateState(layers: readonly DesignLayerEvidence[], opts: { draftRequested?: boolean } = {}): { state: DesignCandidateState; reasons: string[] } {
  if (opts.draftRequested) return { state: "draft", reasons: ["用户要的是草稿，未做正式验收"] };
  const reasons: string[] = [];
  for (const layer of ["L0", "L1", "L2"] as const) {
    const ev = layers.find((l) => l.layer === layer);
    const label = LAYER_LABEL[layer];
    if (!ev || ev.status === "not-run") reasons.push(`${label}${ev?.reason ? `：${ev.reason}` : "未运行"}`);
    else if (ev.status === "skipped") reasons.push(`${label}没能运行（${ev.reason ?? "未知原因"}）`);
    else if (ev.status === "failed") reasons.push(`${label}发现 ${ev.findings ?? 0} 处问题`);
  }
  return reasons.length ? { state: "needs-review", reasons } : { state: "accepted", reasons: [] };
}

const STATE_LABEL: Record<DesignCandidateState, string> = { draft: "草稿", checking: "检查中", revising: "打磨中", accepted: "已验收", "needs-review": "未验收", cancelled: "已取消" };
export const designCandidateStateLabel = (s: DesignCandidateState): string => STATE_LABEL[s];

/** 一条 L0 问题的展示：来源:行 规则 → 改法（出现在几屏）。 */
export const designL0Line = (f: DesignL0Finding): string =>
  `${f.source}${f.line ? `:${f.line}` : ""}  ${f.text}（${f.rule}）→ ${f.hint}${f.screens.length > 1 ? `（${f.screens.length} 屏共用）` : ""}`;

const L1_KIND_LABEL: Record<string, string> = {
  "script-error": "页面脚本报错", "console-error": "控制台报错", "image-broken": "图片加载失败", "h-scroll": "手机出现横向滚动",
  "text-clipped": "文字被裁切", "text-overlap": "文字互相重叠", "shell-empty": "预览外壳切屏后是空的", "shell-broken": "预览外壳打不开", "shell-script-error": "预览外壳脚本报错"
};
const COMBO_LABEL: Record<string, string> = { phone: "手机", tablet: "平板", pc: "PC", light: "浅色", dark: "夜间", initial: "首屏", scrolled: "滚到底" };
/** 一条 L1 问题的展示：屏 类型：说明（元素） 出现在：手机浅色首屏、… */
export const designL1Line = (f: DesignL1Finding): string =>
  `${f.screen} ${L1_KIND_LABEL[f.kind] ?? f.kind}：${f.detail}${f.where ? `（${f.where}）` : ""}${f.combos.length ? `，出现在 ${f.combos.slice(0, 3).map((c) => c.split("/").map((x) => COMBO_LABEL[x] ?? x).join("")).join("、")}${f.combos.length > 3 ? ` 等 ${f.combos.length} 种组合` : ""}` : ""}`;

/** 时间线上的一行：默认只说状态和最主要的原因；观察期明确标「只记录」。 */
export function designCandidateNotice(c: DesignCandidateSummary): string {
  const head = `原型质量验收${c.mode === "shadow" ? "（观察期，只记录、不拦）" : ""}：${c.runId} ${STATE_LABEL[c.state]}`;
  const scope = c.scope === "registered" ? `${c.appId} · 合同 ${c.contract}` : "未登记应用 · 临时范围";
  const why = c.reasons.length ? `——${c.reasons.join("；")}` : "";
  const l0 = c.l0.length ? `。规范问题示例：${c.l0.slice(0, 2).map((f) => `${f.source}${f.line ? `:${f.line}` : ""} ${f.text}`).join("；")}${c.l0.length > 2 ? ` 等 ${c.l0.length} 处` : ""}` : "";
  const l1 = c.l1?.length ? `。画面问题示例：${c.l1.slice(0, 2).map(designL1Line).join("；")}${c.l1.length > 2 ? ` 等 ${c.l1.length} 处` : ""}` : "";
  const l2 = c.l2?.reviewer ? `。视觉评审（${c.l2.reviewer}${c.l2.weightedScore !== undefined ? `，综合 ${c.l2.weightedScore}/5` : ""}）：${c.l2.findings.length ? c.l2.findings.slice(0, 2).map((f) => `${f.target}${f.location ? ` ${f.location}` : ""}——${f.evidence}`).join("；") : "没有必须修的问题"}${c.l2.others ? `；另有 ${c.l2.others} 条建议` : ""}` : "";
  return `${head}（${scope}）${why}${l0}${l1}${l2}`;
}

/** 时间线卡片的数据：只放展示要用的、已经人话化的字段，不放宿主路径。 */
export interface PlatformDesignCandidate {
  runId: string;
  state: DesignCandidateState;
  mode: DesignQualityMode;
  appId: string;
  scope: "registered" | "provisional";
  contract: string;
  targets: number;
  /** 内容指纹前 12 位：截图地址带上它，同一 runId 改稿重拍后不吃旧缓存。 */
  version: string;
  reasons: string[];
  layers: DesignLayerEvidence[];
  l0: string[];
  l0Total: number;
  l1: string[];
  l1Total: number;
  l2?: DesignL2Summary;
  /** 视觉评审要修的问题总数（卡片只放前 MAX_CARD_LINES 条）。 */
  l2Total: number;
  shots: Array<{ name: string; label: string; baseline?: boolean }>;
  fidelity?: "sketch" | "hifi";
  directions?: DesignCandidateDirection[];
}
export const MAX_CARD_LINES = 5;
export const MAX_CARD_SHOTS = 8;

export function designCandidateCard(c: DesignCandidateSummary): PlatformDesignCandidate {
  const l1 = c.l1 ?? [];
  return {
    runId: c.runId, state: c.state, mode: c.mode, appId: c.appId, scope: c.scope, contract: c.contract, targets: c.targets, version: c.fingerprint.slice(0, 12), reasons: c.reasons,
    layers: c.layers.map((l) => ({ ...l })),
    l0: c.l0.slice(0, MAX_CARD_LINES).map(designL0Line), l0Total: c.l0.length,
    l1: l1.slice(0, MAX_CARD_LINES).map(designL1Line), l1Total: l1.length,
    ...(c.l2 ? { l2: { ...c.l2, findings: c.l2.findings.slice(0, MAX_CARD_LINES) } } : {}), l2Total: c.l2?.findings.length ?? 0,
    shots: (c.shotList ?? []).slice(0, MAX_CARD_SHOTS),
    ...(c.fidelity ? { fidelity: c.fidelity } : {}),
    ...(c.directions?.length ? { directions: c.directions.map((d) => ({ ...d })) } : {}),
  };
}
