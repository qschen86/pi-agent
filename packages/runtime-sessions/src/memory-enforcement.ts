/**
 * 公共记忆的「强约束」校验（docs/requirements/memory-hard-constraint）。
 *
 * 强约束的记忆在首轮注入时，会把它关联的检测规则一起登记到会话（注入事件的 rules 字段）；
 * 每轮正常结束后，平台用这里的规则检查这一轮的最终回复与工具事件。不通过就给模型一段明确的反馈（哪里不对、怎么改），
 * 由管理器自动续发一轮让它改，最多 MAX_ENFORCEMENT_RETRIES 次，仍不通过就停下并告知用户。
 *
 * 规则是代码里的确定性函数（不让模型生成规则）；记忆条目只引用 ruleId。每条规则声明自己挂在哪个检测节点（现在只有 turn-end）。
 */
import { rule as beijingTimeRule } from "./memory-rules/beijing-time.js";
import { rule as deployUserConfirmationRule } from "./memory-rules/deploy-user-confirmation.js";
import { rule as entryDomainRule } from "./memory-rules/entry-domain.js";
import { rule as pageAcceptanceScreenshotRule } from "./memory-rules/page-acceptance-screenshot.js";
import { rule as turnNextRecommendationsRule } from "./memory-rules/turn-next-recommendations.js";
import type { ProjectedEvent } from "./types.js";
import { frontendFilesOf as sharedFrontendFilesOf, isOnlyAssetVersionBump as sharedIsOnlyAssetVersionBump } from "../../../scripts/lib/ui-change.mjs";

/** 检测节点：turn-end 回合结束；deploy-request 部署登记（第三步 3B）。 */
export type EnforcementNode = "turn-end" | "deploy-request";
export const ENFORCEMENT_NODE_LABEL: Record<EnforcementNode, string> = { "turn-end": "回合结束", "deploy-request": "部署登记" };
export const MAX_ENFORCEMENT_RETRIES = 2;
export const ENFORCEMENT_PROMPT_MARK = "【平台强约束检查未通过】";

/** 本回合给规则看的证据：最终回复（本回合所有助手消息拼起来）与改文件类工具的输入。 */
export interface TurnEvidence {
  assistantText: string; editInputs: string[];
  screenshotProblems?: string[];
  /** 本回合访问网址的命令 / 浏览器类工具输入（curl、wget、open、浏览器工具），入口域名规则用；没有就不填 */
  commandInputs?: string[];
  /** 整个会话里所有改文件类工具的输入（不限回合）：规则用它判断「这是个改过界面的会话」，只用于跳过留痕，不参与通过判定 */
  sessionEditInputs?: string[];
  /** 本回合所有工具调用（「工具名：输入」，已截断）：模型判定的规则（DeepSeek 按四要素写的、没有对应代码的）用它看「做了什么」 */
  toolCalls?: string[];
  /** 取证项的事实（按规则声明的 probes 取）：changed-files 是路径数组，其余是 {before, after, changed}；模型判定的规则以它为准，回复里的措辞只作辅助 */
  facts?: Record<string, unknown>;
  /** 宿主已注入会话的截图证据表：最终回复必须原样保留表里的图片行（R1 收紧条件） */
  hostEvidence?: { tables: string[]; images: string[] };
  /** 宿主经源码反向引用链分析后主动跳过自动截图的结论（unmounted=true 时免除截图表要求） */
  hostEvidenceSkipped?: { unmounted?: boolean; reason?: string };
}
export interface RuleVerdict { pass: boolean; /** 不通过时：哪里不对 */ problem?: string; /** 不通过时：怎么改（具体步骤） */ fix?: string }
/**
 * 规则的实现由 DeepSeek flash 写（见 memory-rules/ 和 docs/requirements/memory-hard-constraint/deepseek-drafts/）；ui-change-screenshot-table 的判定逻辑是早期手写的，说明文字由 DeepSeek 对照代码重写。
 * 一条检测规则必须把四件事讲清楚（记忆页原样展示）：校验节点（node）、校验对象范围（scope）、校验规则（criteria）、结果反馈（feedback）。
 * 其中 scope / criteria / feedback 是给人看的说明，真正的判定在 applies / check 里，两边要一致。
 */
export interface EnforcementRule {
  id: string;
  /** 给人看的名字（记忆页、反馈里用） */
  title: string;
  /** 给入库判定模型看：什么样的记忆适合挂这条规则 */
  description: string;
  node: EnforcementNode;
  /** 校验对象范围：检查哪些东西、什么情况下才检查、哪些不算 */
  scope: string;
  /** 校验规则：怎样算通过 */
  criteria: string;
  /** 结果反馈：不通过时告诉模型什么 */
  feedback: string;
  /** 这条规则能不能用来检查这条记忆：记忆要求的就是规则检查的内容才算（语义一致），不是挂上就行 */
  fits(statement: string): boolean;
  /** 这一轮要不要检查（不相关的回合直接放行） */
  applies(ev: TurnEvidence): boolean;
  check(ev: TurnEvidence): RuleVerdict;
  /** 要不要「按结果取证」：回合开始 / 结束各拍一次工作区快照，用变化的文件补充工具事件里认出的改动（不管模型用什么命令写文件）。 */
  usesWorkspaceChanges?: boolean;
  /** 代码规则需要的功能事实取证项（与模型规则共用 memory-probes.ts 目录）。 */
  probes?: readonly string[];
  /** 这一轮因为 applies 为 false 被跳过时，要不要在会话里留一条「未检查」记录：返回说明就留，不返回就静默跳过（大多数规则每轮都会跳过，留痕会刷屏） */
  skipNote?(ev: TurnEvidence): string | undefined;
}

/**
 * 模型判定的规则：DeepSeek 开推理按记忆原句写的四要素（校验节点 / 对象范围 / 校验规则 / 结果反馈），确认强约束时和记忆绑定。
 * 没有对应的代码规则，每轮结束由判定模型按这四段文字核对本回合的回复和工具记录。
 */
export interface ModelRuleSpec {
  node: EnforcementNode; scope: string; criteria: string; feedback: string;
  /** 判定要用的取证项（见 memory-probes.ts）；为空 = 规则只看最终回复 / 工具记录 */ probes?: string[];
  /**
   * 触发词（v4.33）：只看回复 / 工具记录的规则，本回合「最终回复 + 工具调用 + 改动文件」里出现其中任一词（不分大小写）才请判定模型；
   * 一个都没出现就直接放行，不花 token。没有触发词的旧规则照旧每轮检查（不漏检）。带取证项的规则走取证项的领域预筛，不看触发词。
   */
  trigger?: string[];
}
/** 登记的规则（模型判定规则 + 声明了 probes 的代码规则）用到的取证项（去重）。 */
export const probeIdsOf = (active: readonly ActiveRule[]): string[] => [
  ...new Set(active.flatMap((a) => {
    const code = enforcementRule(a.ruleId);
    if (code) return code.probes ?? [];
    return a.spec?.probes ?? [];
  }))
];
/** 规则运行模式：observe 观察期（只判定、只记账、不打回）；enforce 正式生效（不通过就打回，缺省值）。 */
export type RuleEnforcementMode = "observe" | "enforce";
/** 首轮注入时登记到会话里的一条规则。ruleId 是代码规则的 id；模型判定的规则 ruleId 形如 model:<记忆编号>，并带 title / spec。 */
export interface ActiveRule { topicId: string; ruleId: string; /** 记忆的一句话规则（反馈里引用） */ statement: string; topic: string; title?: string; spec?: ModelRuleSpec; /** observe = 观察期只记不拦；缺省 / enforce = 正式打回 */ mode?: RuleEnforcementMode }
export const modelRuleId = (topicId: string): string => `model:${topicId}`;
/** 这条登记的规则由谁判：有代码规则就用代码（确定性、不花 token），否则看有没有模型判定的四要素。 */
export const isModelRule = (a: ActiveRule): boolean => !enforcementRule(a.ruleId) && !!a.spec;
export const ruleTitleOf = (a: Pick<ActiveRule, "ruleId" | "title">): string => enforcementRule(a.ruleId)?.title ?? a.title ?? a.ruleId;

/* ------------------------------ 规则：前端改动汇报要带改前改后截图对照表 ------------------------------ */

/**
 * 改文件类工具：Claude 的 Edit / Write / MultiEdit、Pi 的 edit / write、Codex 的「文件修改」（输入是路径列表）；
 * 另外 shell 类工具（Codex 的「命令」、Claude 的 Bash、Pi 的 bash）里用 apply_patch / sed -i / tee / 重定向写文件的也算。
 * shell 命令里只取「被写入的那个路径」：`git show HEAD:apps/web/public/styles.css > tmp/before/styles.css`
 * 是在给截图留一份「改前」副本，既不是改动前端，也不该把这两个路径当成改动。
 */
const EDIT_TOOL = /edit|write|patch|change|replace|create|文件修改/i;
const SHELL_TOOL = /命令|bash|shell|exec/i;
const FRONTEND_EXT = "(?:js|css|html|tsx|jsx|vue|svg)";
/** 前端文件：公共目录下的 js/css/html/svg，或任何 css/html/tsx/jsx/vue；再要求在 App 目录里（见 APP_PATH）。测试、文档、后端 ts 不算。 */
const FRONTEND_PATH = /(?:[^\s"'\\]*\/)?public\/[^\s"'\\]+\.(?:js|css|html|svg)\b|(?:[^\s"'\\]*\/)?apps\/[^\s"'\\/]+\/[^\s"'\\]+\.(?:js|svg)\b|[^\s"'\\]+\.(?:css|html|tsx|jsx|vue)\b/g;
/** 只认 App 的前端目录：`apps/<应用>/…`，或以 `public/` 开头的相对路径（在 apps/web 里工作时）。docs/、designs/、skills/、videos/ 里的设计稿、原型页、示例 html 不是 App 界面，不算。 */
const APP_PATH = /^(?:(?:.*\/)?apps\/[^/]+\/|public\/)/;
/** 临时 / 对照 / 产物 / 设计合同目录里的文件不算 App 界面改动（截图用的改前副本、证据图、.design 手册页等）。 */
const SCRATCH_PATH = /(?:^|\/)(?:tmp|temp|before|after|shots|evidence|node_modules|\.design)\//i;
/** 测试、脚本、配置文件不算界面（apps/<应用>/ 下的 js 多了，要把它们挡在外面）。 */
const TEST_PATH = /(?:^|\/)(?:test|tests|__tests__|e2e|scripts)\/|\.(?:test|spec)\.|(?:^|\/)[^/]*\.config\./i;
const WRITE_TARGETS: readonly RegExp[] = [
  /\*\*\* (?:Update|Add|Delete) File:\s*(\S+)/g,                                  // apply_patch
  /\*\*\* Move to:\s*(\S+)/g,
  new RegExp(`>>?\\s*([^\\s|&;<>]+\\.${FRONTEND_EXT})\\b`, "g"),                   // 重定向
  new RegExp(`\\btee\\s+(?:-a\\s+)?([^\\s|&;<>]+\\.${FRONTEND_EXT})\\b`, "g")        // tee
];
const SED_SEGMENT = /\b(?:sed\s+-[A-Za-z]*i|perl\s+-[A-Za-z]*pi)[^;&|\n]*/g;
const FILE_TOKEN = new RegExp(`[^\\s'"|&;<>]+\\.${FRONTEND_EXT}\\b`, "g");
/** shell 命令里被写入的路径（apply_patch 的目标、sed -i / perl -pi 的文件、重定向与 tee 的目标）。 */
export function shellWriteTargets(command: string): string[] {
  const out = new Set<string>();
  for (const re of WRITE_TARGETS) for (const m of command.matchAll(re)) out.add(m[1]!);
  for (const seg of command.match(SED_SEGMENT) ?? []) for (const t of seg.match(FILE_TOKEN) ?? []) out.add(t);
  return [...out];
}
export const isEditTool = (name: string | undefined, input: string): boolean => EDIT_TOOL.test(name ?? "") || (SHELL_TOOL.test(name ?? "") && shellWriteTargets(input).length > 0);
/** 取证据时的输入：shell 命令只留写入目标（一行一个），其余工具保持原样。 */
export const editEvidenceOf = (name: string | undefined, input: string): string => (EDIT_TOOL.test(name ?? "") ? input : shellWriteTargets(input).join("\n"));

/** 访问网址的工具：shell 里的 curl / wget / open，或浏览器类工具（名字带 browser / playwright / navigate / 浏览器）。grep 之类只是在搜文本，不算访问。 */
const BROWSER_TOOL = /browser|playwright|navigate|goto|浏览器/i;
const URL_COMMAND = /\b(?:curl|wget|open|xdg-open)\b/;
export const isUrlTool = (name: string | undefined, input: string): boolean => BROWSER_TOOL.test(name ?? "") || (SHELL_TOOL.test(name ?? "") && URL_COMMAND.test(input));

export const frontendFilesOf = (inputs: readonly string[]): string[] => sharedFrontendFilesOf(inputs);

const IMAGE_REF = /\[[^\]]*\]\([^)\s]+\.(?:png|jpe?g|webp|gif)(?:\?[^)\s]*)?\)/gi;
/** 平台规范里的反引号或相对截图路径（如 `.platform-browser/.../xxx.png` 或 `docs/requirements/.../xxx.png`）；先剥掉 IMAGE_REF 再匹配避免重复计数。 */
const BACKTICK_IMAGE_REF = /`[^`\n]+\.(?:png|jpe?g|webp|gif)(?:\?[^`\n]*)?`/gi;
const BARE_SHOT_PATH = /(?:^|[\s|（(])(?:\.platform-browser\/|docs\/requirements\/)[^\s|`）)]+\.(?:png|jpe?g|webp|gif)\b/gi;
const NEW_PAGE_HINT = /新页面|新增页面|新建页面|没有[「"']?改前[」"']?|无改前|首次上线/;

/** 仅因运行 version-web-assets 更新入口页资源版本号（无其他前端文件改动）不算界面视觉改动。 */
const isOnlyAssetVersionBump = (ev: TurnEvidence, files: readonly string[]): boolean => sharedIsOnlyAssetVersionBump(files, ev.toolCalls ?? []);

/** markdown 表格的数据行：`| a | b |` 形式，且不是分隔行。 */
const tableRows = (text: string): string[][] => {
  const rows: string[][] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("|") || !t.endsWith("|") || t.length < 3) continue;
    if (/^\|[\s:|-]+\|$/.test(t)) continue;
    rows.push(t.slice(1, -1).split("|").map((c) => c.trim()));
  }
  return rows;
};
const imagesIn = (cell: string): number => {
  const md = cell.match(IMAGE_REF) ?? [];
  const rest1 = cell.replace(IMAGE_REF, " ");
  const bt = rest1.match(BACKTICK_IMAGE_REF) ?? [];
  const rest2 = rest1.replace(BACKTICK_IMAGE_REF, " ");
  const bare = rest2.match(BARE_SHOT_PATH) ?? [];
  return md.length + bt.length + bare.length;
};

/** 宿主注入的截图证据表：从会话里的 ui-evidence 通知事件提取表格与图片引用（只读数据）。 */
export function hostEvidenceFrom(events: readonly ProjectedEvent[], fromTurn?: number, toTurn?: number): { tables: string[]; images: string[] } | undefined {
  const tables: string[] = [];
  const images = new Set<string>();
  let lastAssistantIndex = -1;
  if (toTurn !== undefined) {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (e.kind === "message" && e.role === "assistant" && e.turnNo === toTurn) { lastAssistantIndex = i; break; }
    }
  }
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    if (e.kind !== "notice" || !String(e.key ?? "").startsWith("ui-evidence:")) continue;
    if (fromTurn !== undefined && e.turnNo !== undefined && e.turnNo < fromTurn) continue;
    if (toTurn !== undefined && e.turnNo !== undefined && e.turnNo > toTurn) continue;
    // 本轮结束校验时刚落库的表格还没交给模型，不能要求本轮回复已引用；之前轮次已通过插话/前言送达。
    if (lastAssistantIndex >= 0 && e.turnNo === toTurn && i > lastAssistantIndex) continue;
    const text = typeof e.injection?.text === "string" && e.injection.text ? e.injection.text : e.text ?? "";
    if (!text) continue;
    tables.push(text);
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (!t.startsWith("|") || !t.endsWith("|")) continue;
      for (const cell of t.slice(1, -1).split("|")) {
        for (const m of cell.matchAll(/!?\[[^\]]*\]\(<?([^)\s]+?\.(?:png|jpe?g|webp))>?\)/gi)) images.add(m[1]!.replace(/^\.\//, ""));
      }
    }
  }
  return images.size ? { tables, images: [...images] } : undefined;
}

const uiScreenshotTable: EnforcementRule = {
  id: "ui-change-screenshot-table",
  title: "界面改动汇报：改前/改后截图对照表",
  description: "界面（前端页面、弹层、样式、交互）改动后，汇报时必须给真实渲染截图，并用 Markdown 表格对照改前和改后（每个宽度或主题一行）。",
  node: "turn-end",
  scope:
    [
      "什么时候查：本回合改过 App 前端文件（apps/<应用>/ 下的 js、css、html、svg、tsx、vue，或 public/ 下的前端文件）",
      "怎么认定改过：按结果。回合开始和结束各取一次工作区状态（git status 的未提交文件 + 文件修改时间，再加期间本分支自己的提交），期间新增或变化的文件都算，不管是编辑工具、apply_patch、sed、重定向、tee，还是 python / node 脚本、cp、mv 写的；编辑工具事件里的路径一并计入（取并集）；取不到工作区状态时只看工具事件",
      "中断的回合：额度 / 失败 / 被停止中断的前几轮也算，改动一直记到下一次正常结束并检查为止",
      "宿主已注入证据表：若宿主在会话里注入了改前 / 改后截图对照表，回复必须原样保留表里的图片行",
      "不算改动：",
      "· docs/、designs/、skills/、videos/ 里的设计稿和示例页，以及各应用 .design/ 里的设计手册与合同页",
      "· 仅因运行 version-web-assets 更新入口页资源版本号（无其他前端文件改动）",
      "· 宿主经源码反向引用链分析确认改动代码未挂载到任何页面（如未接入页面的 P0 组件或仅更新资源版本号）",
      "· 测试和脚本文件（test/、scripts/、*.test.*、*.config.*）、后端 .ts",
      "· tmp / temp / before / after / shots / evidence 等临时、对照、产物目录",
      "· ../ 上级路径"
    ].join("\n"),
  criteria:
    [
      "通过：",
      "· 最终回复里有 Markdown 表格（| 开头并结尾的行，分隔行不算）",
      "· 至少一行里合计 2 张及以上截图（支持 Markdown 图片链接或平台反引号截图路径），改前、改后放同一行即通过",
      "· 或明确说明是「新页面 / 无改前」且表格里至少 2 行各带真实截图（如浅色 + 夜间或多宽度）",
      "· 宿主已注入证据表时，最终回复必须原样保留该表的图片行（可加一两句说明），不得删图或改写成无图表格",
      "不校验：图注是否写了「改前 / 改后」，只数图"
    ].join("\n"),
  feedback:
    [
      "1. 告知本回合改了哪些前端文件（最多列 4 个）",
      "2. 区分是「完全没有截图」还是「有截图但没放进改前 / 改后对照表」",
      "3. 给 4 步改法：真实渲染截图（改前用未改动的代码、改后再截）→ 手机浅色 + 夜间 + 一个桌面宽度 → Markdown 表格（首列维度，后两列改前 / 改后）→ 表格外只补一两句说明"
    ].join("\n"),
  // 记忆要求的得是「界面改动汇报时给改前/改后截图对照表」；「页面验收必须用平台浏览器工具」或具体样式取值由各自规则管，不串挂
  fits: (statement) => !pageAcceptanceScreenshotRule.fits(statement) && /截图|对照|改前|改后/.test(statement),
  usesWorkspaceChanges: true,
  applies: (ev) => {
    if (ev.hostEvidenceSkipped?.unmounted) return false;
    const files = frontendFilesOf(ev.editInputs);
    return files.length > 0 && !isOnlyAssetVersionBump(ev, files);
  },
  // 只在「本会话改过界面、这一轮没改」或「宿主源码分析确认未挂载」时留痕：纯聊天会话不提
  skipNote: (ev) => {
    if (ev.hostEvidenceSkipped?.unmounted) return ev.hostEvidenceSkipped.reason || "宿主经源码反向引用链分析确认本轮改动的前端代码未挂载到任何页面，本次不要求截图对照表。";
    return frontendFilesOf(ev.sessionEditInputs ?? []).length > 0 ? "本回合（含被中断的前几轮）没有改界面文件，所以没有检查截图对照表；本会话之前改过的界面不在这一轮的检查范围内。" : undefined;
  },
  check(ev) {
    const rows = tableRows(ev.assistantText);
    // 对照 = 同一行里至少两张图（改前一张、改后一张）；新页面无改前时，表格里至少 2 行各带真实截图即通过
    const compared = rows.filter((r) => r.reduce((n, c) => n + imagesIn(c), 0) >= 2).length;
    if (compared > 0) {
      // 收紧：宿主已注入证据表时，最终回复必须原样保留该表的图片行
      const missing = (ev.hostEvidence?.images ?? []).filter((img) => !ev.assistantText.includes(img));
      if (missing.length) return { pass: false, problem: `宿主已注入证据表，但最终回复删掉了其中的图片行：${missing.slice(0, 4).join("、")}。`, fix: "原样保留宿主注入的表格图片行（可加一两句说明），不得删图或改写成无图表格。" };
      return { pass: true };
    }
    const singleShotRows = rows.filter((r) => r.reduce((n, c) => n + imagesIn(c), 0) >= 1).length;
    if (singleShotRows >= 2 && NEW_PAGE_HINT.test(ev.assistantText)) return { pass: true };
    const files = frontendFilesOf(ev.editInputs).slice(0, 4).join("、");
    const anyImage = imagesIn(ev.assistantText);
    return {
      pass: false,
      problem: anyImage
        ? `本回合改动了前端文件（${files}），回复里有截图，但没有放进「改前 / 改后」对照表（需要至少一行里并排有两张图）。`
        : `本回合改动了前端文件（${files}），但回复里没有「改前 / 改后」截图对照表。`,
      fix: [
        "1. 用真实渲染截图：改前用未改动的代码（比如另开一个 git worktree 或临时副本）截一次，改后再截一次；",
        "2. 手机浅色和夜间各一组，再加一个桌面宽度；没有夜间模式的界面，在表格下面一句话说明；",
        "3. 用 Markdown 表格汇报：首列写维度（如「手机浅色 390」），后两列分别是「改前」「改后」，单元格里放截图相对路径 ![改前](相对路径.png)；",
        "4. 表格之外只补一两句说明，不要把图嵌在句子中间。"
      ].join("\n")
    };
  }
};


const screenshotProvenance:EnforcementRule={id:"platform-screenshot-provenance",title:"核验平台浏览器截图与原生工具调用来源",description:"截图必须关联真实平台浏览器工具调用与文件哈希",node:"turn-end",scope:"本轮验收汇报中声明为浏览器截图的图片链接",criteria:"图片路径、会话、真实 screenshot 工具调用及 SHA-256 一致",feedback:"使用 platform_browser 重新截图并引用工具返回的路径与 receiptId",fits:()=>false,applies:ev=>!!ev.screenshotProblems?.length,check:ev=>({pass:!ev.screenshotProblems?.length,problem:ev.screenshotProblems?.join("\n"),fix:"使用 platform_browser 重新截图，引用工具返回的路径与 receiptId；不得用本地脚本或手工图片冒充验收截图。"})};
export const ENFORCEMENT_RULES: readonly EnforcementRule[] = [
  uiScreenshotTable,
  entryDomainRule,
  beijingTimeRule,
  pageAcceptanceScreenshotRule,
  turnNextRecommendationsRule,
  deployUserConfirmationRule,
  screenshotProvenance
];
export const enforcementRule = (id: string): EnforcementRule | undefined => ENFORCEMENT_RULES.find((r) => r.id === id);
/** 给入库判定和记忆页看的规则清单。 */
export interface EnforcementRuleInfo { id: string; title: string; description: string; node: EnforcementNode; nodeLabel: string; scope: string; criteria: string; feedback: string }
export const enforcementRuleCatalog = (): EnforcementRuleInfo[] => ENFORCEMENT_RULES.filter(r=>r.id!=="platform-screenshot-provenance").map(({ id, title, description, node, scope, criteria, feedback }) => ({ id, title, description, node, nodeLabel: ENFORCEMENT_NODE_LABEL[node], scope, criteria, feedback }));
/** 规则清单的版本：加 / 改规则后，已判定过的记忆会据此重新判定一次（人工指定的除外）。 */
export const ENFORCEMENT_RULES_VERSION = ENFORCEMENT_RULES.map((r) => r.id).sort().join(",");

/* ------------------------------ 从会话事件取证据 ------------------------------ */

/**
 * 最终回复取本回合；改文件的工具输入从 sinceTurn 起算。补救回合（平台反馈后的续发）模型通常不会再改文件，
 * 所以补救链的证据要带上起始回合的改动，否则规则会判「本回合没改前端」而直接放行。
 * changedFiles：工作区快照对比出来的、这一段回合里变化的文件（见 workspace-evidence.ts），补上工具事件认不出的写法（python / node 脚本、cp、mv 等）。
 */
export function turnEvidence(events: readonly ProjectedEvent[], turnNo: number, sinceTurn = turnNo, changedFiles: readonly string[] = []): TurnEvidence {
  const mine = events.filter((e) => e.turnNo === turnNo);
  const isEdit = (e: ProjectedEvent): boolean => e.kind === "tool" && !!e.tool?.input && isEditTool(e.tool.name, e.tool.input);
  const sessionEditInputs = events.filter((e) => e.turnNo !== undefined && e.turnNo <= turnNo && isEdit(e)).map((e) => editEvidenceOf(e.tool!.name, e.tool!.input!));
  const assistantText = mine.filter((e) => e.kind === "message" && e.role === "assistant" && !e.partial && e.text).map((e) => e.text!).join("\n\n");
  const editInputs = events.filter((e) => e.turnNo !== undefined && e.turnNo >= sinceTurn && e.turnNo <= turnNo && e.kind === "tool" && e.tool?.input && isEditTool(e.tool.name, e.tool.input)).map((e) => editEvidenceOf(e.tool!.name, e.tool!.input!));
  // 按结果取证：工作区快照对比出来的改动文件（一行一个），与工具事件里认出的并集
  if (changedFiles.length) editInputs.push(changedFiles.join("\n"));
  // 访问网址只算本回合：补救回合重新核查后才能通过，不会被起始回合的旧命令一直拖着
  const commandInputs = mine.filter((e) => e.kind === "tool" && e.tool?.input && isUrlTool(e.tool.name, e.tool.input)).map((e) => e.tool!.input!);
  const flat = (v: string | undefined, n: number): string => (v ?? "").replace(/\s+/g, " ").slice(0, n);
  const toolCalls = mine.filter((e) => e.kind === "tool" && e.tool?.name).slice(0, MODEL_RULE_MAX_TOOLS).map((e) => `${e.tool!.name}：${flat(e.tool!.input, MODEL_RULE_TOOL_CHARS)}${e.tool!.output ? ` ⇒ ${flat(e.tool!.output.slice(-MODEL_RULE_OUTPUT_CHARS), MODEL_RULE_OUTPUT_CHARS)}` : ""}`);
  const hostEvidence = hostEvidenceFrom(events, sinceTurn, turnNo);
  return { assistantText, editInputs, commandInputs, sessionEditInputs, toolCalls, ...(hostEvidence ? { hostEvidence } : {}) };
}
const MODEL_RULE_MAX_TOOLS = 40, MODEL_RULE_TOOL_CHARS = 300, MODEL_RULE_OUTPUT_CHARS = 200;

/**
 * 这一轮之前，连续「没正常结束」（额度中断 / 失败 / 被停止）的回合里最早的一轮；前一轮正常结束就是本轮自己。
 * 回合结束检查只在正常结束时跑，被中断的回合里改的文件没人查过，要并进接续那一轮的证据里，否则「改界面的一轮」和「汇报的一轮」错开就查不到。
 */
export function unfinishedChainStart(turns: ReadonlyArray<{ turnNo: number; status: string }>, turnNo: number): number {
  let start = turnNo;
  for (const t of [...turns].sort((a, b) => b.turnNo - a.turnNo)) {
    if (t.turnNo >= turnNo) continue;
    if (t.turnNo !== start - 1 || t.status === "completed") break;
    start = t.turnNo;
  }
  return start;
}

/** 会话里最近一次注入登记的规则（注入事件的 rules 字段）。 */
export function activeRulesOf(events: readonly ProjectedEvent[]): ActiveRule[] {
  for (let i = events.length - 1; i >= 0; i--) {
    const rules = events[i]!.injection?.rules;
    if (rules?.length) return rules;
  }
  return [];
}

/**
 * 按记忆编号取这些条目「现在」的规则：有规则 = 现在该怎么查；null = 这条记忆已经不是带规则的强约束（删了 / 改成软约束 / 规则失效）；
 * 没有这个 key = 不知道（照登记时的查）。整体返回 null / undefined 或抛错 = 记忆库这会儿读不到，全部照登记时的查。
 */
export type RuleResolver = (topicIds: readonly string[]) => ReadonlyMap<string, ActiveRule | null> | null | undefined;
/**
 * 回合结束时按最新规则检查：查「哪几条」仍以首轮登记的为准（模型只被告知过这几条会被检查，后来新增的强约束不追加到老会话），
 * 「怎么查」用记忆库里现在的规则——规则改挂代码规则、补了触发词 / 取证项、收紧了范围，老会话下一轮就用上，不必等它归档。
 * 背景：会话可以开好几天，登记的是首轮那一刻的快照；2026-12-13 账本显示「备用域名」已改挂代码规则，但老会话仍每轮调一次判定模型。
 */
export function refreshActiveRules(registered: readonly ActiveRule[], resolve: RuleResolver | undefined): ActiveRule[] {
  if (!resolve || !registered.length) return [...registered];
  let latest: ReturnType<RuleResolver>;
  try { latest = resolve([...new Set(registered.map((a) => a.topicId))]); } catch { latest = null; }
  if (!latest) return [...registered];
  const out: ActiveRule[] = [];
  for (const a of registered) {
    if (!latest.has(a.topicId)) { out.push(a); continue; }
    const cur = latest.get(a.topicId);
    if (cur) out.push(cur);
  }
  return out;
}

export interface RuleFailure { rule: ActiveRule; title: string; problem: string; fix: string }
/** 按指定检测节点跑一遍登记的代码规则；返回不通过的、通过的，以及被跳过且要留痕的（规则声明了 skipNote 才有）。 */
export function runNodeRules(node: EnforcementNode, active: readonly ActiveRule[], ev: TurnEvidence): { failed: RuleFailure[]; passed: ActiveRule[]; skipped: Array<{ rule: ActiveRule; note: string }> } {
  const failed: RuleFailure[] = [], passed: ActiveRule[] = [], skipped: Array<{ rule: ActiveRule; note: string }> = [];
  for (const a of active) {
    const rule = enforcementRule(a.ruleId);
    if (!rule || rule.node !== node) continue;
    if (!rule.applies(ev)) { const note = rule.skipNote?.(ev); if (note) skipped.push({ rule: a, note }); continue; }
    const v = rule.check(ev);
    if (v.pass) passed.push(a); else failed.push({ rule: a, title: rule.title, problem: v.problem ?? "不符合这条记忆的要求。", fix: v.fix ?? "按这条记忆的要求重做。" });
  }
  return { failed, passed, skipped };
}
/** 对本回合跑一遍登记的 turn-end 规则。 */
export function runRules(active: readonly ActiveRule[], ev: TurnEvidence): { failed: RuleFailure[]; passed: ActiveRule[]; skipped: Array<{ rule: ActiveRule; note: string }> } {
  return runNodeRules("turn-end", active, ev);
}

/** 模型判定的结论：applies=false 表示这一轮不在规则的校验对象范围内（放行）；null = 判定模型没给出可用结论（调用失败 / 输出不合格）。 */
export type ModelRuleJudge = (input: { rule: ActiveRule; evidence: TurnEvidence }) => Promise<{ applies: boolean; pass: boolean; problem?: string; fix?: string } | null>;
/**
 * 模型判定规则的零成本前置过滤：对于依赖特定功能事实（probes）的规则，
 * 在明显不涉及该领域（如纯排障、纯问答、未碰相关目录且回复/工具无相关迹象）时直接放行，
 * 避免每轮结束都空跑 DeepSeek 判定模型浪费延迟与 token。
 * 纯回复类规则（无 probes）：带触发词的按触发词筛（v4.33）；没有触发词、或证据不完整时一律返回 true，保证不漏检。
 * 带取证项的规则先看它自己写明的事实前提（factPreconditionUnmet）：前提明确不成立就放行，再看领域信号。
 */
const ANDROID_RELEASE_SIGNAL = /(?:\bapk\b|apps\/android|android|gradle|assembleRelease|package-release|原生\s*app|安装包|应用发布|发布新版本)/i;
/**
 * 安卓发布类规则的触发词（和 ANDROID_RELEASE_SIGNAL 同一组词，写成触发词的形式：小写、按子串匹配）。
 * 只看回复的模型规则讲的是安卓 / APK 发布时，流水线直接用这一组，不请模型另写（fillTriggers）：
 * 模型写触发词可能连续写不成（2026-12-13 那晚两次都不合格），规则就一直每轮调判定模型。
 * 比信号多出的几个词（安卓 / 原生app / native app / 发版）是规则原文里常见的说法，宁多勿漏。
 */
export const ANDROID_RELEASE_TRIGGER: readonly string[] = ["apk", "安装包", "apps/android", "android", "安卓", "gradle", "assemblerelease", "package-release", "原生 app", "原生app", "native app", "应用发布", "发布新版本", "发版"];
/** 这段规则文字（标题 + 什么时候查）讲的是不是安卓发布：是就返回那组触发词，否则 null。 */
export const androidReleaseTriggerFor = (ruleText: string): string[] | null => (ANDROID_RELEASE_SIGNAL.test(ruleText) ? [...ANDROID_RELEASE_TRIGGER] : null);
const LIVE_DEPLOY_SIGNAL = /(?:部署|上线|更新源|deploy|release|发布|切槽|蓝绿|promote|slot|更新包|构建产物)/i;
const PLATFORM_SCREENSHOT_SIGNAL = /(?:截图|screenshot|platform_browser|playwright|puppeteer|验收|改前|改后)/i;
const DEPLOY_REQUEST_SIGNAL = /(?:部署|上线|发布|推荐下一步|推荐选项|下一步|归档|重新部署|deploy)/i;
const USER_CONFIRM_SIGNAL = /(?:部署|上线|发布|提交|确认|deploy|commit)/i;

/**
 * 规则自己在校验范围里写明的事实前提：「仅当 …（facts.<取证项>.changed = true）… 才检查」。
 * 这些前提涉及的取证项本回合都读到了、且全部 changed=false ⇒ 规则按自己的范围必然放行，不必请判定模型。
 * 只认 scope 里带「仅当 / 只有 … 才」的那一行（criteria 里的同样写法是断言，不是前提）；
 * 一行里写了多项事实时要全部为 false 才算不成立（「或」的写法不会漏检，「且」的写法只是少省几次）；
 * 任一项没读到（null / 缺失）就不下结论，交回后面的领域信号。
 * 背景：领域信号按回复措辞匹配「部署 / 发布」，而几乎每条回复的推荐选项里都有「部署」，约 86% 的回合筛不掉（2026-12-12 账本）。
 */
const FACT_PRECONDITION_LINE = /(?:仅当|只有|仅在|只在|只当)[^\n]*才/;
const FACT_CHANGED_TRUE = /facts\.([a-z][a-z0-9-]*)\.changed\s*(?:===?|=|为|是)\s*true/gi;

export function factPreconditionUnmet(scope: string | undefined, facts: Record<string, unknown>): boolean {
  for (const line of (scope ?? "").split("\n")) {
    if (!FACT_PRECONDITION_LINE.test(line)) continue;
    const ids = [...line.matchAll(FACT_CHANGED_TRUE)].map((m) => m[1]!.toLowerCase());
    if (!ids.length) continue;
    const allFalse = ids.every((id) => {
      const f = facts[id];
      return !!f && typeof f === "object" && (f as { changed?: unknown }).changed === false;
    });
    if (allFalse) return true;
  }
  return false;
}

export function shouldRunModelRule(rule: ActiveRule, ev: TurnEvidence): boolean {
  const probes = rule.spec?.probes;
  const facts = ev.facts ?? {};
  if (probes?.length && factPreconditionUnmet(rule.spec?.scope, facts)) return false;
  const changedFiles = Array.isArray(facts["changed-files"]) ? (facts["changed-files"] as unknown[]).map(String) : null;
  const corpus = [ev.assistantText, ...(ev.toolCalls ?? []), ...ev.editInputs, ...(changedFiles ?? [])].join("\n");
  if (!probes?.length) {
    const words = (rule.spec?.trigger ?? []).map((w) => w.trim().toLowerCase()).filter(Boolean);
    if (!words.length) return true;
    const hay = corpus.toLowerCase();
    return words.some((w) => hay.includes(w));
  }
  const hasDomainProbe = probes.includes("android-release")
    || probes.includes("live-deploy")
    || probes.includes("platform-screenshot")
    || probes.includes("deploy-request")
    || probes.includes("user-confirmation");
  if (hasDomainProbe) {
    if (probes.includes("android-release")) {
      const f = facts["android-release"] as { changed?: unknown } | undefined;
      if (f?.changed === true || ANDROID_RELEASE_SIGNAL.test(corpus)) return true;
    }
    if (probes.includes("live-deploy")) {
      const f = facts["live-deploy"] as { changed?: unknown } | undefined;
      if (f?.changed === true || LIVE_DEPLOY_SIGNAL.test(corpus)) return true;
    }
    if (probes.includes("platform-screenshot")) {
      const f = facts["platform-screenshot"] as { receipts?: unknown[]; bannedScriptCalls?: unknown[]; unverifiedMentions?: unknown[] } | undefined;
      if ((f?.receipts?.length ?? 0) > 0 || (f?.bannedScriptCalls?.length ?? 0) > 0 || (f?.unverifiedMentions?.length ?? 0) > 0 || PLATFORM_SCREENSHOT_SIGNAL.test(corpus)) return true;
    }
    if (probes.includes("deploy-request")) {
      const f = facts["deploy-request"] as { changed?: unknown; recentNotice?: unknown } | undefined;
      if (f?.changed === true || f?.recentNotice === "ok" || f?.recentNotice === "failed" || DEPLOY_REQUEST_SIGNAL.test(corpus)) return true;
    }
    if (probes.includes("user-confirmation")) {
      const f = facts["user-confirmation"] as { hasExplicitDeployConfirm?: unknown } | undefined;
      if (f?.hasExplicitDeployConfirm === true || USER_CONFIRM_SIGNAL.test(corpus)) return true;
    }
    return false;
  }
  // 仅声明了 changed-files：明确取到 0 个改动文件、且无任何编辑工具调用、且规则范围要求有改动时才跳过
  if (probes.includes("changed-files") && changedFiles !== null && changedFiles.length === 0 && ev.editInputs.length === 0) {
    if (/(?:改动|修改|改过|变更|新增|提交)/.test(rule.spec?.scope ?? "")) return false;
  }
  return true;
}

/** 对本回合跑一遍模型判定的规则（和代码规则同样的返回形状）；判定失败就放行并留一条「未检查」，不会因为判定模型不可用而让会话被无谓地要求重做。 */
export async function runModelRules(active: readonly ActiveRule[], ev: TurnEvidence, judge: ModelRuleJudge): Promise<ReturnType<typeof runRules>> {
  const failed: RuleFailure[] = [], passed: ActiveRule[] = [], skipped: Array<{ rule: ActiveRule; note: string }> = [];
  const mine = active.filter((a) => isModelRule(a) && a.spec!.node === "turn-end" && shouldRunModelRule(a, ev));
  const verdicts = await Promise.all(mine.map((rule) => judge({ rule, evidence: ev }).catch(() => null)));
  mine.forEach((a, i) => {
    const v = verdicts[i];
    if (!v) { skipped.push({ rule: a, note: "判定模型这一轮没有给出结论，所以没有检查；不影响会话。" }); return; }
    if (!v.applies || v.pass) { if (v.applies) passed.push(a); return; }
    failed.push({ rule: a, title: ruleTitleOf(a), problem: v.problem?.trim() || "不符合这条记忆的要求。", fix: v.fix?.trim() || a.spec!.feedback });
  });
  return { failed, passed, skipped };
}

/* ------------------------------ 检查结果的只读观察（记忆 harness 台账） ------------------------------ */

/** 一条登记规则在这次回合结束检查里的结果：pass 通过、fail 不通过、skip 留了「未检查」记录、na 这一轮不在规则的检查范围里。 */
export interface MemoryCheckResult { topicId: string; ruleId: string; by: "code" | "model"; o: "pass" | "fail" | "skip" | "na"; note?: string; /** 仅观察期规则标注 observe；正式规则省略以保持向后兼容 */ mode?: RuleEnforcementMode }
/**
 * 一次回合结束检查的全貌。action 是检查之后平台做了什么：
 * pass = 没有不通过的，放行；feedback = 把问题发回模型（第 attempt + 1 次）；exhausted = 提醒次数用完，停下；observe = 只有观察期规则不通过，只记账不打回；none = 没有一条规则适用。
 * since 是补救链起点的轮次：同一条链上的几次检查 since 相同。
 */
export interface MemoryCheckObservation { platformSessionId: string; runtimeKind: string; turnNo: number; since: number; attempt: number; action: "pass" | "feedback" | "exhausted" | "none" | "observe"; results: MemoryCheckResult[] }

/** 把一次检查的三类结果摊成「每条登记规则一个结果」；三类里都没有的就是不适用。 */
export function memoryCheckResults(active: readonly ActiveRule[], r: { passed: readonly ActiveRule[]; failed: readonly RuleFailure[]; skipped: ReadonlyArray<{ rule: ActiveRule; note: string }> }): MemoryCheckResult[] {
  const key = (a: ActiveRule): string => `${a.topicId}|${a.ruleId}`;
  const passed = new Set(r.passed.map(key)), failed = new Map(r.failed.map((f) => [key(f.rule), f.problem])), skipped = new Map(r.skipped.map((x) => [key(x.rule), x.note]));
  return active.map((a) => {
    const k = key(a), base = { topicId: a.topicId, ruleId: a.ruleId, by: (isModelRule(a) ? "model" : "code") as "code" | "model", ...(a.mode === "observe" ? { mode: "observe" as const } : {}) };
    if (failed.has(k)) return { ...base, o: "fail" as const, note: failed.get(k)! };
    if (passed.has(k)) return { ...base, o: "pass" as const };
    if (skipped.has(k)) return { ...base, o: "skip" as const, note: skipped.get(k)! };
    return { ...base, o: "na" as const };
  });
}

/**
 * 反馈给模型的消息：引用记忆原句、说清哪里不对、怎么改，并要求直接改完重新汇报。
 * 同一条检查项、同样的问题和改法（多条记忆挂了同一条规则）合并成一段，各条记忆的原句并列，不重复列改法。
 */
export function composeFeedback(failed: readonly RuleFailure[], attempt: number): string {
  const groups = new Map<string, RuleFailure[]>();
  for (const f of failed) {
    const key = [f.rule.ruleId, f.problem, f.fix].join("\n");
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const list = [...groups.values()];
  const parts = list.map((g, i) => [
    `${list.length > 1 ? `（${i + 1}）` : ""}${g.map((f) => `记忆「${f.rule.topic}」：${f.rule.statement}`).join("\n")}`,
    `检查项：${g[0]!.title}`,
    `问题：${g[0]!.problem}`,
    `怎么改：\n${g[0]!.fix}`
  ].join("\n"));
  return [
    `${ENFORCEMENT_PROMPT_MARK}这是平台自动发的检查反馈（第 ${attempt + 1} 次，最多 ${MAX_ENFORCEMENT_RETRIES} 次），不是用户的新需求。`,
    ...parts,
    "请按上面的步骤补齐后重新汇报；不需要道歉或解释，也不要重复已经完成的内容。"
  ].join("\n\n");
}
