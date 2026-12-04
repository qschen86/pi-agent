import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ENFORCEMENT_PROMPT_MARK } from "./memory-enforcement.js";
import type { ProjectedEvent } from "./types.js";

/**
 * 平台技能「界面打磨」的轻量交付检查（docs/requirements/ui-design-refinement）。
 *
 * 设计原则：
 *   1. 用户这轮明确要稿子（设计稿 / 原型 / 几个方案 …）就必须交稿：要么交付技能脚本生成并校验通过的交互原型，
 *      要么在回复里明写「本轮只澄清需求」把这一轮退回聊天（让用户看得见为什么没给稿）。不明确要稿的轮次不强迫。
 *   2. 只要本轮跑了交付脚本（draft.mjs / preview.mjs build / generate-report.mjs）或回复里引用了「带目录的」
 *      preview.html / report.html 路径，就校验文件真实存在、带有技能脚本写入的 meta 签名，且同目录 JSON 哈希与关键字段一致。
 *      单纯在文字里提到文件名（例如解释机制）不算引用，避免讨论轮被误判。
 *   3. 取消强制照搬死板 chatSummary，允许自然中文沟通；回复里写「本次未使用界面打磨」即跳过检查。
 *   4. 绕开技能不能逃过检查：用户明确要稿、本轮却没用技能（没读 SKILL.md、没跑脚本、平台也没自动载入）时，
 *      自己手写的稿子（如 designs/ 下的 HTML）不算交付，同样要求按技能出稿，或明写「本轮只澄清需求 / 本次未使用界面打磨」。
 *      配套：命中要稿词时平台会自动把技能说明载入这一轮（platform-skills.ts 的 AUTO_INVOKE），不靠模型自觉去读。
 */
export const UI_SKILL_ID = "ui-design-refinement";
export const UI_REPORT_OPT_OUT = "本次未使用界面打磨";
/** 允许的稿件 JSON 版本：2 = 无改动标记的老稿件，3 = 带改动标记与上一版对比的新稿件。 */
export const UI_PREVIEW_SCHEMA_VERSIONS = [2, 3];
/** 用户明确要稿子的说法（命中就要交稿，或明写本轮只澄清需求）。 */
export const UI_DRAFT_INTENT = /(设计稿|出稿|新稿|原型|几个方案|两套方案|三套方案|几个版本|视觉方向|界面方案|重新设计|改版|迭代一版|升级一版|再看看效果|对比一下旧版|比之前的)/;
/** 把这一轮显式退回聊天的声明（必须写给用户看，不写就是默认该交稿）。 */
export const UI_CLARIFY_DECLARATION = /(本次未使用界面打磨|(本轮|这轮)(只|仅|先)(澄清|对齐|聊清|沟通|确认)(一下)?(需求|方向)|本轮只澄清需求)/;

const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;
const PREVIEW_META_RE = /<meta name="pi-ui-preview" content="(ui-\d{8}-\d{4}-[a-z0-9]{4}):([0-9a-f]{64})">/;
const REPORT_META_RE = /<meta name="pi-ui-report" content="(ui-\d{8}-\d{4}-[a-z0-9]{4}):([0-9a-f]{64})">/;
const hash = (raw: string | Buffer) => createHash("sha256").update(raw).digest("hex");

/**
 * 只有读 / 跑**已部署**的技能才算「使用」：路径在部署槽位（~/.pi-agent-gui/slots/<槽>/skills/platform/…），
 * 或在平台实例自己的技能根目录下（skillRoot）。开发这个技能本身（worktree 里的相对路径 / 绝对路径）不算。
 */
const DEPLOYED_SLOT = new RegExp(`/slots/[^/\\s"']+/skills/platform/${UI_SKILL_ID}/`);
const isDeployedSkillPath = (text: string, skillRoot?: string): boolean =>
  DEPLOYED_SLOT.test(text) || (!!skillRoot && !skillRoot.includes(".pi-worktrees/") && text.includes(`${skillRoot}/${UI_SKILL_ID}/`));

export function usedUiSkill(events: readonly ProjectedEvent[], since: number, turnNo: number, skillRoot?: string): boolean {
  return events.some((e) => {
    if (e.turnNo === undefined || e.turnNo < since || e.turnNo > turnNo) return false;
    if (e.kind === "notice" && e.key.startsWith("platform-skill:") && e.text?.includes("界面打磨")) return true;
    const input = e.kind === "tool" ? e.tool?.input : undefined;
    if (!input) return false;
    return (input.includes(`${UI_SKILL_ID}/SKILL.md`) || input.includes(`${UI_SKILL_ID}/scripts/`)) && isDeployedSkillPath(input, skillRoot);
  });
}

function ranDeliveryKind(input: UiReportCheckInput): "preview" | "report" | undefined {
  let kind: "preview" | "report" | undefined;
  for (const event of input.events) {
    if (event.turnNo === undefined || event.turnNo < input.since || event.turnNo > input.turnNo || event.kind !== "tool") continue;
    const command = event.tool?.input ?? "";
    if (!isDeployedSkillPath(command, input.skillRoot)) continue;
    if (command.includes("/scripts/generate-report.mjs")) kind = "report";
    else if ((command.includes("/scripts/preview.mjs") && /\bbuild\b/.test(command)) || command.includes("/scripts/draft.mjs")) kind = "preview";
  }
  return kind;
}

export interface UiReportCheckInput {
  events: readonly ProjectedEvent[];
  since: number;
  turnNo: number;
  assistantText: string;
  workspace: string;
  /** 平台实例的技能根目录（manager 的 platformSkillsRoot） */
  skillRoot?: string;
}

/**
 * undefined = 本轮不需要检查（没用技能、声明未使用，或本轮没要求出稿且没交付）；
 * [] = 交付物校验通过；
 * string[] = 交付物问题清单。
 */
export function uiReportProblems(input: UiReportCheckInput): string[] | undefined {
  if (input.assistantText.includes(UI_REPORT_OPT_OUT)) return undefined;
  if (!usedUiSkill(input.events, input.since, input.turnNo, input.skillRoot)) {
    if (!UI_DRAFT_INTENT.test(userTextOf(input.events, input.since, input.turnNo)) || UI_CLARIFY_DECLARATION.test(input.assistantText)) return undefined;
    const file = input.skillRoot ? `${input.skillRoot}/${UI_SKILL_ID}/SKILL.md` : `${UI_SKILL_ID}/SKILL.md`;
    return [`用户这一轮要的是设计稿 / 原型方案，但本轮没有使用「界面打磨」技能（没读它的说明、没跑出稿脚本），自己手写的稿子（例如 designs/ 下的 HTML）不算交付。请先读 ${file}，按它的流程用 draft.mjs 出稿；若这次任务不属于界面设计，写明「本次未使用界面打磨」并说明原因；若本轮只是澄清需求，明写「本轮只澄清需求」并给出选择题。`];
  }

  const previewRefs = citedArtifacts(input.assistantText, "preview");
  const reportRefs = citedArtifacts(input.assistantText, "report");
  const ran = ranDeliveryKind(input);

  // 没跑交付脚本、也没引用产物路径：这一轮是不是「合该交稿」取决于用户是不是明确要了稿子。
  if (!ran && !previewRefs.length && !reportRefs.length) {
    if (!UI_DRAFT_INTENT.test(userTextOf(input.events, input.since, input.turnNo))) return undefined;
    // 显式退回聊天（写给用户看）就放行；不写就是默认该交稿
    if (UI_CLARIFY_DECLARATION.test(input.assistantText)) return undefined;
    return ["用户这一轮要的是设计稿 / 原型方案，但本轮既没有交付技能脚本生成的交互稿，也没在回复里说明本轮只澄清需求。要么跑 draft.mjs 出稿并把生成的预览路径给用户，要么明写「本轮只澄清需求」并给出选择题。"];
  }

  const problems: string[] = [];

  if (ran === "preview" && !previewRefs.length) {
    problems.push("本轮已运行出稿脚本（draft.mjs / preview.mjs build）生成交互原型，但最终回复里没有附上带目录的预览稿路径（形如 .ui-refinement-runs/<runId>/preview.html）。");
  }
  if (ran === "report" && !reportRefs.length) {
    problems.push("本轮已运行 generate-report.mjs 生成报告，但最终回复里没有附上带目录的报告路径（形如 .ui-refinement-runs/<runId>/report.html）。");
  }

  if (previewRefs.length) {
    const reasons: string[] = [];
    let ok = false;
    for (const ref of previewRefs) {
      const file = isAbsolute(ref) ? ref : resolve(input.workspace, ref);
      const why = previewProblem(file);
      if (!why) { ok = true; break; }
      reasons.push(`${ref}：${why}`);
    }
    if (!ok) problems.push(`引用的交互原型不是技能脚本生成并校验过的：${reasons.join("；")}`);
  }

  if (reportRefs.length) {
    const reasons: string[] = [];
    let ok = false;
    for (const ref of reportRefs) {
      const file = isAbsolute(ref) ? ref : resolve(input.workspace, ref);
      const why = reportProblem(file);
      if (!why) { ok = true; break; }
      reasons.push(`${ref}：${why}`);
    }
    if (!ok) problems.push(`引用的报告不是技能脚本生成并校验过的：${reasons.join("；")}`);
  }

  return problems;
}

function previewProblem(file: string): string | undefined {
  try {
    if (!existsSync(file)) return "文件不存在";
    if (statSync(file).size > MAX_ARTIFACT_BYTES) return "文件过大";
    const html = readFileSync(file, "utf8");
    const meta = PREVIEW_META_RE.exec(html);
    if (!meta) return "缺少原型交付标记（疑似手写，请用 draft.mjs 或 preview.mjs build 生成）";
    const jsonFile = join(dirname(file), "preview.json");
    if (!existsSync(jsonFile)) return "同目录缺少 preview.json";
    const raw = readFileSync(jsonFile, "utf8");
    if (hash(raw) !== meta[2]) return "preview.json 与原型标记的哈希不一致（被改过）";
    const data = JSON.parse(raw);
    if (!UI_PREVIEW_SCHEMA_VERSIONS.includes(data.schemaVersion) || data.mode !== "preview" || data.runId !== meta[1]) return "preview.json 的阶段或 runId 不一致";
    if (!Array.isArray(data.directions) || !data.directions.length) return "preview.json 里没有方案方向";
    return undefined;
  } catch {
    return "读取原型交付记录失败";
  }
}

function reportProblem(file: string): string | undefined {
  try {
    if (!existsSync(file)) return "文件不存在";
    if (statSync(file).size > MAX_ARTIFACT_BYTES) return "文件过大";
    const html = readFileSync(file, "utf8");
    const meta = REPORT_META_RE.exec(html);
    if (!meta) return "不含技能脚本写入的报告标记（疑似手写）";
    const jsonFile = join(dirname(file), "report.json");
    if (!existsSync(jsonFile)) return "同目录缺少 report.json";
    const raw = readFileSync(jsonFile, "utf8");
    if (hash(raw) !== meta[2]) return "report.json 与报告标记的哈希不一致（被改过）";
    const json = JSON.parse(raw);
    if (json.runId !== meta[1]) return "report.json 的 runId 与报告标记不一致";
    if (!["review", "deliver"].includes(json.mode)) return "报告 mode 只能是 review（只读体检）或 deliver（落地验收）";
    return undefined;
  } catch {
    return "读取报告失败";
  }
}

/**
 * 只把「带目录的」写法当成引用（如 .ui-refinement-runs/<runId>/preview.html 或 /abs/.../preview.html）；
 * 纯文字里提到文件名（解释机制、引用代码）不算引用，否则讨论轮会被误判为交了一个不存在的文件。
 */
function citedArtifacts(text: string, kind: "preview" | "report"): string[] {
  const re = new RegExp(`[^\\s()<>"'\`\\[\\]]*${kind}\\.html`, "g");
  return [...new Set([...text.matchAll(re)].map((m) => m[0]).filter((ref) => ref.includes("/")))];
}

/** 本轮（含自动接续的前一轮）用户说的话：用来判断用户是不是明确要了稿子。 */
function userTextOf(events: readonly ProjectedEvent[], since: number, turnNo: number): string {
  return events
    .filter((e) => e.turnNo !== undefined && e.turnNo >= since && e.turnNo <= turnNo && e.kind === "message" && e.role === "user" && e.text && !e.text.startsWith(ENFORCEMENT_PROMPT_MARK))
    .map((e) => e.text!)
    .join("\n");
}

/** 反馈给模型的「怎么补」。 */
export const UI_REPORT_FIX = [
  "1. 要交交互稿：跑 `node <SKILL_DIR>/scripts/draft.mjs --manifest <runDir>/proto/manifest.json`（一条命令完成校验+打包+起预览服务+返回可点路径），回复里给返回的 `previewPath`；升级已有稿子时默认会找上一版做「按住看上一版」对比，并要求屏里给改过的元素加 `data-changed=\"一句说明\"` 改动标记。",
  "2. 要交 UI 体检或代码落地验收报告：跑 `generate-report.mjs --run <runId>`，回复里给生成的 `report.html` 路径（体检 `review` / 落地 `deliver`）。",
  "3. 回复请用自然中文向用户说明重点，无需照抄死板模板；本轮只聊需求/给选择题时，在回复里明写「本轮只澄清需求」。",
  `4. 如果这次任务不属于界面设计或打磨，请在回复里写明「${UI_REPORT_OPT_OUT}」并说明原因即可。`
].join("\n");
