import type { EnforcementRule, RuleVerdict, TurnEvidence } from "../memory-enforcement.js";
import type { PlatformScreenshotFact } from "../memory-probes.js";

const ACCEPTANCE_HINT = /(?:页面验收|验收截图|浏览器验收|platform_browser|改前|改后)/i;
const IMAGE_REF = /\.(?:png|jpe?g|webp)\b/i;

function factOf(ev: TurnEvidence): PlatformScreenshotFact | null {
  const raw = ev.facts?.["platform-screenshot"];
  if (!raw || typeof raw !== "object") return null;
  const f = raw as Partial<PlatformScreenshotFact>;
  return {
    receipts: Array.isArray(f.receipts) ? f.receipts : [],
    toolCalls: typeof f.toolCalls === "number" ? f.toolCalls : 0,
    bannedScriptCalls: Array.isArray(f.bannedScriptCalls) ? f.bannedScriptCalls : [],
    unverifiedMentions: Array.isArray(f.unverifiedMentions) ? f.unverifiedMentions : []
  };
}

export const rule: EnforcementRule = {
  id: "page-acceptance-screenshot",
  title: "页面验收截图：必须使用平台浏览器工具并核验回执",
  description:
    "适合记录「页面验收必须使用平台统一的浏览器截图工具、禁止临时手写 Playwright/Puppeteer 脚本截图、验收截图须带真实工具回执」这类要求。不要挂给只要求改前改后对照表或具体页面样式的记忆。",
  node: "turn-end",
  probes: ["platform-screenshot"],
  scope:
    [
      "什么时候查：本回合调用了平台浏览器截图、出现疑似手写浏览器截图脚本命令、或汇报了页面验收截图链接；纯文字讨论和未涉及页面验收截图的回合放行",
      "查哪三处：",
      "· 本回合工具调用里是否出现临时手写 Playwright / Puppeteer / Chromium 截图命令（项目既有 vitest / node --test 回归测试与 design-polish 门禁脚本不算违规）",
      "· 汇报的验收截图路径是否都有对应的 platform_browser.receipt 回执且文件 SHA-256 校验通过",
      "· 不算违规：仅讨论截图方案、解释工具限制或工具不可用时如实报告原因"
    ].join("\n"),
  criteria:
    [
      "通过：",
      "· facts.platform-screenshot.bannedScriptCalls 为空（未使用临时手写脚本绕过平台浏览器）",
      "· facts.platform-screenshot.unverifiedMentions 为空且所有引用截图对应的回执 verified 为 true",
      "不要求：没有进行页面验收的回合不需要截图"
    ].join("\n"),
  feedback:
    [
      "1. 指出具体违规的临时截图命令或缺少平台回执校验的截图路径",
      "2. 要求改用 platform_browser 工具重新打开目标地址并截图，引用工具返回的原始路径与 receiptId",
      "3. 如平台浏览器工具当前不可用，直接如实报告原因，不得临时编写脚本绕过"
    ].join("\n"),
  fits: (statement) =>
    /平台.{0,10}(?:浏览器)?截图工具|手写.{0,10}脚本截图|禁止.{0,12}(?:Playwright|Puppeteer|脚本).{0,10}截图|页面验收.{0,12}平台/i.test(statement),
  applies(ev) {
    const f = factOf(ev);
    if (f) {
      if (f.bannedScriptCalls.length > 0 || f.unverifiedMentions.length > 0 || f.receipts.length > 0) return true;
    }
    if (ev.screenshotProblems?.length) return true;
    return ACCEPTANCE_HINT.test(ev.assistantText) && IMAGE_REF.test(ev.assistantText);
  },
  check(ev): RuleVerdict {
    const f = factOf(ev);
    const problems: string[] = [];
    if (f?.bannedScriptCalls.length) {
      problems.push(`检测到疑似临时手写浏览器截图命令：${f.bannedScriptCalls.slice(0, 2).join("；")}`);
    }
    const badReceipts = (f?.receipts ?? []).filter((r) => !r.verified);
    if (badReceipts.length) {
      problems.push(`有 ${badReceipts.length} 张平台截图回执校验未通过：${badReceipts.slice(0, 2).map((r) => r.path).join("、")}`);
    }
    const unverified = f ? f.unverifiedMentions : (ev.screenshotProblems ?? []);
    if (unverified.length) {
      problems.push(...unverified.slice(0, 3));
    }
    if (!problems.length) return { pass: true };
    return {
      pass: false,
      problem: problems.join("\n"),
      fix: [
        "1. 停止使用临时手写的 Playwright / Puppeteer / Chromium 截图脚本；",
        "2. 使用 platform_browser 工具打开目标页面并执行 screenshot，获取真实的截图路径与 receiptId；",
        "3. 在汇报中引用 platform_browser 返回的原始路径与 receiptId；若工具不可用则直接说明原因。"
      ].join("\n")
    };
  }
};
