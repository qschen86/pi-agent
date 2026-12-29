import { screenshotReportProblems, verifyScreenshotReceipt, type ScreenshotReceipt } from "./platform-browser.js";
import type { ProjectedEvent, TurnRecord } from "./types.js";

/**
 * 模型判定的强约束规则要按「功能事实」核对，而不是只看最终回复里的措辞（用户：APK 要查有没有真的推进到发布里）。
 * 这里是平台提供的取证项目录：DeepSeek 写规则时从中挑（规则的 probes），会话里回合开始 / 结束各读一次，
 * 判定模型拿到的是「本回合前后的事实」。目录里没有的事实，规则就只能落到「待补规则」并写明缺什么取证项。
 */
export interface EvidenceProbeInfo { id: string; label: string; description: string }

export const PROBE_CATALOG: readonly EvidenceProbeInfo[] = [
  { id: "changed-files", label: "本回合改动的文件", description: "本回合（含被中断 / 补救的前几轮）工作区里新增或变化的文件路径列表（相对仓库根，最多 200 条）；值是字符串数组，取不到工作区状态时为 null。用来核对「这一轮到底改了哪些东西」（如是否动了 apps/android/ 下的原生工程）。" },
  { id: "android-release", label: "原生 App 发布状态", description: "原生 App 发布目录（release.json）在本回合前后的状态：{before, after, changed}，before / after 形如 {versionCode, versionName, sha256}，从未发布过为 null；changed=true 表示本回合发布了新版本。用来核对「改了原生 App 之后有没有真的推进到发布」。" },
  { id: "live-deploy", label: "线上部署状态", description: "线上最近一次成功部署的提交在本回合前后的状态：{before, after, changed}，形如 {commit, at}；changed=true 表示本回合有新的提交真的上线了。用来核对「有没有真的部署上线」。" },
  { id: "platform-screenshot", label: "平台浏览器截图回执", description: "本回合平台浏览器工具的真实截图回执与合规状态：{receipts: [{receiptId, path, url, width, height, theme, capturedAt, verified}], toolCalls, bannedScriptCalls, unverifiedMentions}。用来核对「页面验收截图是否全部来自平台浏览器工具、无临时手写浏览器脚本绕过、路径与回执哈希一致」。" },
  { id: "deploy-request", label: "部署登记与结果状态", description: "本会话在部署队列与部署历史中的状态：{before, after, changed, recentNotice}；before / after 形如 {queued: [{id, sha, requestedAt}], latest: {id, sha, outcome: 'ok'|'failed', at}|null}；changed=true 表示本回合登记或完成了部署；recentNotice 表示本回合前最近一条平台部署结果通知（'ok'|'failed'|null）。用来核对「部署成功/失败后的推荐选项与后续动作」。" },
  { id: "user-confirmation", label: "用户最近确认原话", description: "本会话最近 3 条真实人类消息（仅 origin.kind==='user'，不含平台自动通知与助手回复）的部署确认分析：{recentUserMessages: [{turnNo, at, text}], hasExplicitDeployConfirm, matchedQuote, matchedTurnNo, isAutoRetry}。用来核对「提交或部署前用户是否已明确确认」。" }
];
export const PROBE_IDS: readonly string[] = PROBE_CATALOG.map((p) => p.id);
export const isProbeId = (id: unknown): id is string => typeof id === "string" && PROBE_IDS.includes(id);
export const probeLabel = (id: string): string => PROBE_CATALOG.find((p) => p.id === id)?.label ?? id;

/** 取证上下文：会话级取证项（如 deploy-request）按需读取，老的全局读取器忽略即可。 */
export interface ProbeContext {
  sessionId: string;
  /** 原生会话 ID：旧版本部署请求 / 历史可能把它当作会话标识写入 */
  nativeSessionId?: string;
  turnNo: number;
  since: number;
  workspace?: string;
}

/** 取证项读取器（由平台服务注入）：返回当前状态；读不到抛错或返回 undefined。changed-files / platform-screenshot / user-confirmation 由会话管理器直接从工作区与事件账本提取。 */
export type ProbeReader = (ctx?: ProbeContext) => Promise<unknown>;
export type ProbeReaders = Partial<Record<string, ProbeReader>>;
export const READER_PROBE_IDS = ["android-release", "live-deploy", "deploy-request"] as const;

/** 一个「前后对比」型取证项的事实：基线读不到时不下结论（changed 不给）。 */
export function beforeAfterFact(before: unknown, after: unknown, hasBaseline: boolean): Record<string, unknown> {
  if (!hasBaseline) return { after: after ?? null, note: "没有回合开始时的状态，无法判断本回合有没有变化" };
  return { before: before ?? null, after: after ?? null, changed: JSON.stringify(before ?? null) !== JSON.stringify(after ?? null) };
}

/** 带时限地读一组取证项；失败的返回 undefined（不影响会话）。 */
export async function readProbeStates(ids: readonly string[], readers: ProbeReaders, timeoutMs = 3000, ctx?: ProbeContext): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  await Promise.all(ids.map(async (id) => {
    const read = readers[id];
    if (!read) return;
    try { out[id] = await Promise.race([read(ctx), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), timeoutMs).unref())]); } catch { /* 读不到就没有这项事实 */ }
  }));
  return out;
}

/* ------------------------------ 会话内取证项提取 ------------------------------ */

export interface PlatformScreenshotFact {
  receipts: Array<Pick<ScreenshotReceipt, "receiptId" | "path" | "url" | "width" | "height" | "theme" | "capturedAt"> & { verified: boolean }>;
  toolCalls: number;
  bannedScriptCalls: string[];
  unverifiedMentions: string[];
}

const SHELL_TOOL_NAME = /命令|bash|shell|exec/i;
/** 允许的既有回归测试与平台门禁命令（不算临时手写截图脚本）。 */
const ALLOWED_TEST_COMMAND = /\b(?:vitest|npm\s+test|npm\s+run\s+test|node\s+--test)\b|scripts\/(?:design-polish|design-ui-gate|design-baseline|run-test-gate)\.mjs/i;
/** 明显在 shell 中直接用 playwright / puppeteer / chromium 截图的临时脚本行为。 */
const BANNED_SCREENSHOT_CMD = /(?:\b(?:playwright|puppeteer|chromium|chrome)\b[\s\S]{0,160}(?:screenshot|--screenshot|\.png\b))|(?:(?:node\s+-e|python3?\s+-c|tsx\s+-e)[\s\S]{0,200}(?:playwright|puppeteer)[\s\S]{0,120}screenshot)/i;

/** 提取本回合平台浏览器截图回执与合规事实（纯函数，复用 verifyScreenshotReceipt 与 screenshotReportProblems）。 */
export function extractPlatformScreenshotFact(input: {
  text: string;
  sessionId: string;
  workspace: string;
  events: readonly ProjectedEvent[];
  since: number;
  turnNo: number;
}): PlatformScreenshotFact {
  const inRange = input.events.filter((e) => e.turnNo !== undefined && e.turnNo >= input.since && e.turnNo <= input.turnNo);
  const receipts: PlatformScreenshotFact["receipts"] = [];
  let toolCalls = 0;
  const bannedScriptCalls: string[] = [];

  for (const e of inRange) {
    if (e.kind !== "tool" || !e.tool?.name) continue;
    if (e.source === "platform" && e.tool.name === "platform_browser.receipt") {
      try {
        const r = JSON.parse(e.tool.output ?? "") as ScreenshotReceipt;
        if (r && typeof r.receiptId === "string" && typeof r.path === "string") {
          receipts.push({
            receiptId: r.receiptId,
            path: r.path,
            url: r.url ?? "",
            width: Number(r.width) || 0,
            height: Number(r.height) || 0,
            theme: r.theme ?? "",
            capturedAt: r.capturedAt ?? "",
            verified: verifyScreenshotReceipt(r, input.sessionId, input.events)
          });
        }
      } catch { /* 无效回执忽略 */ }
      continue;
    }
    if (e.source !== "platform" && /platform_browser(?:__|\.)browser|^platform_browser$/.test(e.tool.name)) {
      toolCalls++;
      continue;
    }
    if (SHELL_TOOL_NAME.test(e.tool.name) && e.tool.input) {
      const cmd = e.tool.input.trim();
      if (!ALLOWED_TEST_COMMAND.test(cmd) && BANNED_SCREENSHOT_CMD.test(cmd)) {
        bannedScriptCalls.push(cmd.replace(/\s+/g, " ").slice(0, 180));
      }
    }
  }

  const unverifiedMentions = screenshotReportProblems(input.text, input.sessionId, input.workspace, input.events);
  return { receipts, toolCalls, bannedScriptCalls: [...new Set(bannedScriptCalls)], unverifiedMentions };
}

export interface UserConfirmationFact {
  recentUserMessages: Array<{ turnNo: number; at: string; text: string }>;
  hasExplicitDeployConfirm: boolean;
  matchedQuote: string | null;
  matchedTurnNo: number | null;
  isAutoRetry: boolean;
}

const EXPLICIT_DEPLOY_CONFIRM = /(?:确认部署|可以部署|部署吧|开始部署|直接部署|同意部署|允许部署|请部署|现在部署|推进部署|去部署|执行部署|安排部署|提交并部署|确认上线|可以上线|直接上线|同意上线|去上线|重新部署|帮我部署|那就部署|好[，,、]?\s*部署)/;
const NEGATED_DEPLOY_CONFIRM = /(?:不要部署|先不部署|暂不部署|别部署|勿部署|还没确认部署|未确认部署|确认后再部署|确认后才部署|先别上线|不要上线|暂不上线|不要自动部署|别直接部署|不能直接部署)/;
const PLATFORM_AUTO_PREFIX = /^(?:【平台|\[pi-agent\s)/;

/** 提取最近 3 条真实人类消息并判断是否有明确部署确认（只认 origin.kind === 'user'，绝不把平台自动消息或助手回复当确认）。 */
export function extractUserConfirmationFact(input: {
  turns?: readonly Pick<TurnRecord, "turnNo" | "origin" | "startedAt">[];
  events: readonly ProjectedEvent[];
  turnNo: number;
  isAutoRetry?: boolean;
}): UserConfirmationFact {
  const turnMap = new Map((input.turns ?? []).map((t) => [t.turnNo, t]));
  const byTurn = new Map<number, { at: string; parts: string[] }>();

  for (const e of input.events) {
    if (e.kind !== "message" || e.role !== "user" || e.partial || !e.text?.trim()) continue;
    const tn = e.turnNo ?? 0;
    if (tn <= 0 || tn > input.turnNo) continue;
    if (e.source === "platform") continue;
    const t = turnMap.get(tn);
    if (t?.origin && t.origin.kind !== "user") continue;
    if (!t?.origin && PLATFORM_AUTO_PREFIX.test(e.text.trim())) continue;
    const entry = byTurn.get(tn) ?? { at: e.recordedAt ?? t?.startedAt ?? "", parts: [] };
    entry.parts.push(e.text.trim());
    byTurn.set(tn, entry);
  }

  const recentUserMessages = [...byTurn.entries()]
    .sort((a, b) => b[0] - a[0])
    .slice(0, 3)
    .map(([turnNo, v]) => ({ turnNo, at: v.at, text: v.parts.join("\n").slice(0, 300) }));

  let hasExplicitDeployConfirm = false;
  let matchedQuote: string | null = null;
  let matchedTurnNo: number | null = null;
  for (const m of recentUserMessages) {
    if (NEGATED_DEPLOY_CONFIRM.test(m.text)) continue;
    if (EXPLICIT_DEPLOY_CONFIRM.test(m.text)) {
      hasExplicitDeployConfirm = true;
      matchedQuote = m.text.slice(0, 120);
      matchedTurnNo = m.turnNo;
      break;
    }
  }

  return {
    recentUserMessages,
    hasExplicitDeployConfirm,
    matchedQuote,
    matchedTurnNo,
    isAutoRetry: input.isAutoRetry === true
  };
}

/** 从本会话事件里找本回合之前最近一条平台部署结果通知（部署成功 / 部署失败），用于核对部署后的推荐选项。 */
export function extractRecentDeployNotice(events: readonly ProjectedEvent[], turnNo: number): "ok" | "failed" | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.kind !== "notice" || !e.text) continue;
    if (e.turnNo !== undefined && e.turnNo > turnNo) continue;
    const txt = e.text;
    if (/^\[pi-agent 部署成功\]/.test(txt) || (e.key.startsWith("platform:notice:deploy-") && /部署成功|已上线/.test(txt))) return "ok";
    if (/^\[pi-agent 部署失败\]/.test(txt) || (e.key.startsWith("platform:notice:deploy-") && /部署失败|未上线|门禁未通过/.test(txt))) return "failed";
    if (e.kind === "notice" && e.key.startsWith("platform:notice:deploy-start-")) return null;
  }
  return null;
}
