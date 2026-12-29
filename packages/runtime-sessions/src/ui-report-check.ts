import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { extractUserContent } from "./message-origin.js";
import { inspectionTrigger, readLockRecord } from "./ui-inspection-card.js";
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
/** 明确指向界面设计的对象词：用于限定宽泛词汇（如「几个方案」「改版」），避免后端 / 架构讨论被误触发。 */
const UI_TARGET_WORD = "(?:页面|界面|[Uu][Ii]|前端|样式|视觉|交互|布局|排版|组件|弹层|弹窗|卡片|导航|首页|按钮|图标|主题|皮肤|配色|字体|手机端|移动端|稿子|网页|应用|页(?![a-zA-Z面]))";
/** 宽泛出稿 / 迭代词汇：必须与界面对象词共现才算要设计稿。 */
const UI_BROAD_DRAFT_WORD = "(?:原型|几个方案|两套方案|三套方案|几个版本|重新设计|改版|迭代一版|升级一版|再看看效果|对比一下旧版|比之前的)";
/** 用户明确要稿子的说法（命中就要交稿，或明写本轮只澄清需求）。 */
export const UI_DRAFT_INTENT = new RegExp(`(?:设计稿|出稿|新稿|界面原型|交互原型|视觉方向|界面方案|[Uu][Ii]方案|(?=[\\s\\S]*${UI_TARGET_WORD})(?=[\\s\\S]*${UI_BROAD_DRAFT_WORD}))`);
/**
 * 用户明确要对某个页面 / 界面做体检、落地验收或设计评审（命中就必须交 generate-report.mjs 生成的报告，或明写退回聊天）。
 * 评审说法（review / 评审 / 走查 + 界面类对象 + 设计 / 体验 / 问题）和「哪里丑 / 好不好看」也算：对象词必须是界面类，
 * 「review 这个接口的设计」「review PR」这类纯代码评审不命中。
 */
export const UI_REVIEW_INTENT = /((界面|页面|UI)\s*(体检|验收)|(体检|验收)(一下|下)?[^，。,.\n]{0,8}(页面|界面|页(?![a-zA-Z面]))|落地验收|对.{0,16}(页面|界面).{0,6}(做|进行)(一?下)?(体检|验收|检查)|(review|评审|走查|审查|审视)\s*(一下|下)?[^，。,.\n]{0,20}(应用|界面|页面|UI|前端|视觉|交互|布局|排版)[^，。,.\n]{0,8}(设计|体验|问题|效果|样式)|(哪里|哪儿|哪些地方)[^，。,.\n]{0,4}(丑|难看|不好看|不好用)|好不好看)/i;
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
export const isDeployedSkillPath = (text: string, skillRoot?: string): boolean =>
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
    // 只认脚本文件名：命令里常把技能目录放进 shell 变量（node $K/generate-report.mjs），文字里没有 /scripts/ 连着的完整路径
    if (command.includes("generate-report.mjs")) kind = "report";
    else if ((command.includes("preview.mjs") && /\bbuild\b/.test(command)) || command.includes("draft.mjs")) kind = "preview";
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
    const userText = userTextOf(input.events, input.since, input.turnNo);
    if (UI_CLARIFY_DECLARATION.test(input.assistantText)) return undefined;
    const file = input.skillRoot ? `${input.skillRoot}/${UI_SKILL_ID}/SKILL.md` : `${UI_SKILL_ID}/SKILL.md`;
    if (UI_REVIEW_INTENT.test(userText) && !UI_DRAFT_INTENT.test(userText)) return [`用户这一轮要的是界面体检 / 落地验收，但本轮没有使用「界面打磨」技能。体检和验收必须先读 ${file}，按它的流程先生成并锁定检查清单（inspection-plan.mjs），再逐项提交结果、用 generate-report.mjs 出报告；若这次任务不属于界面体检，写明「本次未使用界面打磨」并说明原因；若本轮只是澄清需求，明写「本轮只澄清需求」。`];
    if (!UI_DRAFT_INTENT.test(userText)) return undefined;
    return [`用户这一轮要的是设计稿 / 原型方案，但本轮没有使用「界面打磨」技能（没读它的说明、没跑出稿脚本），自己手写的稿子（例如 designs/ 下的 HTML）不算交付。请先读 ${file}，按它的流程用 draft.mjs 出稿；若这次任务不属于界面设计，写明「本次未使用界面打磨」并说明原因；若本轮只是澄清需求，明写「本轮只澄清需求」并给出选择题。`];
  }

  const previewRefs = citedArtifacts(input.assistantText, "preview");
  const reportRefs = citedArtifacts(input.assistantText, "report");
  const ran = ranDeliveryKind(input);

  // 没跑交付脚本、也没引用产物路径：这一轮是不是「合该交稿」取决于用户是不是明确要了稿子。
  if (!ran && !previewRefs.length && !reportRefs.length) {
    const userText = userTextOf(input.events, input.since, input.turnNo);
    const wantsReview = UI_REVIEW_INTENT.test(userText) && !UI_DRAFT_INTENT.test(userText);
    if (!UI_DRAFT_INTENT.test(userText) && !wantsReview) return undefined;
    // 显式退回聊天（写给用户看）就放行；不写就是默认该交稿
    if (UI_CLARIFY_DECLARATION.test(input.assistantText)) return undefined;
    if (wantsReview) return ["用户这一轮要的是界面体检 / 落地验收，但本轮没有交付 generate-report.mjs 生成的报告。请按技能流程：snapshot → inspection-plan.mjs 生成并 --lock 检查清单 → 登记截图 → 逐项填写 ruleChecks / usabilityChecks → generate-report.mjs，并把 report.html 路径给用户；若本轮只是澄清需求，明写「本轮只澄清需求」。"];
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
    const userText = userTextOf(input.events, input.since, input.turnNo);
    const delivering = ran === "preview" || UI_DRAFT_INTENT.test(userText);
    let ok = false;
    for (const ref of previewRefs) {
      const file = isAbsolute(ref) ? ref : resolve(input.workspace, ref);
      const why = previewProblem(file, delivering ? userText : undefined);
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
      const why = reportProblem(file, input.events, input.turnNo, input.skillRoot, ran === "report");
      if (!why) { ok = true; break; }
      reasons.push(`${ref}：${why}`);
    }
    if (!ok) problems.push(`引用的报告不是技能脚本生成并校验过的：${reasons.join("；")}`);
  }

  return problems;
}

// 避免从「别再只给一个方案」「为什么只给一个方案」中截取肯定片段，也不能截取多位数末位。
function hasSketchRequest(text: string, quote: unknown): boolean {
  if (typeof quote !== "string" || !quote.trim() || quote.length > 80) return false;
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + quote.length)) {
    const prefix = text.slice(Math.max(0, at - 24), at).split(/[，。！？；,\n]/).pop()!.trim();
    if (/(?:别再|不要|不准|不能|不许|为什么|怎么又|上次|之前|至少|不止|\b(?:not|why|last time)\b)/i.test(prefix)) continue;
    if (!/(?:别|别只|第|[0-9０-９十百])$/.test(prefix)) return true;
  }
  return false;
}

/** 原型交付物合法性（签名 + 同目录 preview.json 哈希）：undefined = 合法，否则是人话原因。候选建档前也用它核对。 */
export function previewProblem(file: string, deliveryUserText?: string): string | undefined {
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
    // 历史稿回看和候选建档只查产物完整性。新交付不能仅凭出稿者自己声明少给方案。
    if (deliveryUserText !== undefined && data.fidelity === "sketch" && data.directions.length < 3) {
      if (!hasSketchRequest(deliveryUserText, data.sketchDirectionRequest)) {
        return "低保真至少 3 个不同方向。若明确要求更少，sketchDirectionRequest 必须是本轮用户原话中的数量要求。";
      }
    }
    return undefined;
  } catch {
    return "读取原型交付记录失败";
  }
}

/**
 * 平台自己记录的工具事件里，检查计划的锁定记录：命令是 inspection-plan.mjs --lock，输出里带计划哈希。
 * 这条记录由平台旁路保存，模型改文件、重建锁定文件都伪造不了。run 编号取自脚本输出（命令里可能是 shell 变量）。
 */
const LOCK_SHA = /sha256\W{1,4}([0-9a-f]{64})/;
function planLocks(events: readonly ProjectedEvent[], turnNo: number, skillRoot?: string): Array<{ runId: string; sha: string; seq: number }> {
  const out: Array<{ runId: string; sha: string; seq: number }> = [];
  for (const e of events) {
    if (e.kind !== "tool" || e.turnNo === undefined || e.turnNo > turnNo) continue;
    const cmd = e.tool?.input ?? "";
    if (!isDeployedSkillPath(cmd, skillRoot)) continue;
    const trigger = inspectionTrigger(cmd, e.tool?.output), sha = LOCK_SHA.exec(e.tool?.output ?? "")?.[1];
    if (trigger?.kind === "lock" && trigger.runId && sha) out.push({ runId: trigger.runId, sha, seq: e.seq });
  }
  return out;
}

/**
 * 锁定命令的输出被重定向 / 截断时（> file、| head），平台拿不到输出里的哈希。
 * 这时认脚本自己在报告同目录旁路写下的 lock-record.json，但必须真有一次成功执行的 inspection-plan.mjs --lock 命令。
 * 返回最早那次成功锁定命令的顺序号，用来核对「先锁定、再登记截图」。
 */
function lockCommandSeq(events: readonly ProjectedEvent[], turnNo: number, skillRoot?: string): number | undefined {
  let first: number | undefined;
  for (const e of events) {
    if (e.kind !== "tool" || e.turnNo === undefined || e.turnNo > turnNo) continue;
    const cmd = e.tool?.input ?? "";
    if (!isDeployedSkillPath(cmd, skillRoot) || !cmd.includes("inspection-plan.mjs") || !/--lock\b/.test(cmd)) continue;
    const ok = e.tool?.exitCode === 0 || (e.tool?.exitCode === undefined && e.tool?.status === "completed");
    if (ok && (first === undefined || e.seq < first)) first = e.seq;
  }
  return first;
}

/** 该运行第一次登记截图（record-capture 登记，不含 --list / --shots 查询）的平台顺序号；无法确定 run 编号的登记不计。 */
function firstCaptureSeq(events: readonly ProjectedEvent[], turnNo: number, runId: string): number | undefined {
  let first: number | undefined;
  for (const e of events) {
    if (e.kind !== "tool" || e.turnNo === undefined || e.turnNo > turnNo) continue;
    const trigger = inspectionTrigger(e.tool?.input ?? "", e.tool?.output);
    if (trigger?.kind !== "capture" || trigger.runId !== runId) continue;
    if (first === undefined || e.seq < first) first = e.seq;
  }
  return first;
}

/** 体检 / 验收报告必须来自「先锁定清单、再登记截图」的流程，且清单哈希与平台记录的锁定输出一致。 */
function inspectionPlanProblem(json: Record<string, unknown>, events: readonly ProjectedEvent[], turnNo: number, skillRoot: string | undefined, required: boolean, reportDir: string): string | undefined {
  const sha = json.inspectionPlanSha256;
  if (typeof sha !== "string" || !/^[0-9a-f]{64}$/.test(sha) || !json.inspectionPlan || !Array.isArray(json.ruleChecks)) {
    return required ? "报告没有已锁定的检查清单与逐条规范结果（缺 inspectionPlan / ruleChecks）：请先用 inspection-plan.mjs 生成并 --lock 清单，再逐项填写结果" : undefined;
  }
  const runId = String(json.runId);
  let lock = planLocks(events, turnNo, skillRoot).find((l) => l.runId === runId && l.sha === sha);
  if (!lock) {
    const record = readLockRecord(reportDir), seq = lockCommandSeq(events, turnNo, skillRoot);
    if (record && record.runId === runId && record.sha256 === sha && seq !== undefined) lock = { runId, sha, seq };
  }
  if (!lock) return required ? "平台没有记录到这份报告的清单锁定（inspection-plan.mjs --lock 的输出哈希与报告里的 inspectionPlanSha256 对不上）：清单必须先锁定，不能事后补做或改写" : undefined;
  const first = firstCaptureSeq(events, turnNo, runId);
  if (first !== undefined && first < lock.seq) return "截图登记发生在清单锁定之前：必须先定范围、锁定清单，再检查和登记截图";
  return undefined;
}

function reportProblem(file: string, events: readonly ProjectedEvent[], turnNo: number, skillRoot: string | undefined, required: boolean): string | undefined {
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
    return inspectionPlanProblem(json, events, turnNo, skillRoot, required, dirname(file));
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
    .filter((e) => e.turnNo !== undefined && e.turnNo >= since && e.turnNo <= turnNo && e.kind === "message" && !e.partial)
    .map((e) => extractUserContent(e))
    .filter(Boolean)
    .join("\n");
}

/** 反馈给模型的「怎么补」。 */
export const UI_REPORT_FIX = [
  "1. 要交交互稿：跑 `node <SKILL_DIR>/scripts/draft.mjs --manifest <runDir>/proto/manifest.json`（一条命令完成校验+打包+起预览服务+返回可点路径），回复里给返回的 `previewPath`；升级已有稿子时默认会找上一版做「按住看上一版」对比，并要求屏里给改过的元素加 `data-changed=\"一句说明\"` 改动标记。",
  "2. 要交 UI 体检或代码落地验收报告：先 `inspection-plan.mjs` 生成并 `--lock` 检查清单（再登记截图），逐项填 ruleChecks / usabilityChecks 后跑 `generate-report.mjs --run <runId>`，回复里给生成的 `report.html` 路径（体检 `review` / 落地 `deliver`）。",
  "3. 回复请用自然中文向用户说明重点，无需照抄死板模板；本轮只聊需求/给选择题时，在回复里明写「本轮只澄清需求」。",
  `4. 如果这次任务不属于界面设计或打磨，请在回复里写明「${UI_REPORT_OPT_OUT}」并说明原因即可。`
].join("\n");
