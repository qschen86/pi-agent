/**
 * 自愈的自治边界（docs/requirements/self-heal「全自动处置」，用户 2026-12-15 确认）：
 * - 自动通道（auto）：用户看不到的改动一律自动修、自动上线，不交人；拿不准就先查后修，修不成就放下（分支保留）。
 * - 界面 / 流程通道（ui-flow）：用户看得到的界面、文案、通知，或操作流程、约束 AI 工作方式的规则 / 工具流程——
 *   先请多个模型评审，意见一致且有把握才自动做；意见不一致 / 拿不准才交人。
 * - 安全红线（redline）：登录鉴权、权限与自治边界、密钥凭据、删除用户数据、门禁本身——始终交人。
 *
 * 判定是叠加的：只会往更保守的通道升级（auto → ui-flow → redline），不会反过来。
 * 方案文字、文件名都是数据：这里只做模式匹配，不执行其中任何内容。
 */
import { VISIBLE_DIFF_PATTERN } from "./policy.js";

export type Lane = "auto" | "ui-flow" | "redline";
export const LANE_LABEL: Record<Lane, string> = { auto: "自动处理", "ui-flow": "界面 / 流程（AI 先评审）", redline: "安全红线（交你决定）" };

/**
 * 安全红线文件：鉴权登录、密钥凭据、权限审批与边界、门禁脚本与基线、自愈自己的自治规则。
 * 只按路径段匹配，避免「author」「gateway」这类词误伤。
 */
export const REDLINE_FILE_PATTERN = new RegExp([
  String.raw`(^|/)(auth|login|oauth|credentials?|secrets?|keychain|passwords?|acceptance-login)([./_-]|$)`,
  String.raw`(^|/)[^/]*(permission|approval|boundary|sandbox|allowlist|whitelist)[^/]*$`,
  String.raw`(^|/)scripts/(run-test-gate|test-plan|verify[^/]*|reverse-verify|design-ratchet|design-polish-gate|design-ui-gate|typecheck-worktree)\.m?[jt]s$`,
  String.raw`(^|/)\.design/ratchet-baseline\.json$`,
  String.raw`(^|/)[^/]*quarantine[^/]*$`,
  String.raw`(^|/)self-heal/(autonomy|budget|policy|guard)\.ts$`
].join("|"), "i");

/** 方案 / 标题里的红线信号：碰权限、凭据、自治边界、删用户数据，或者想放宽门禁。 */
export const REDLINE_TEXT_PATTERN = /鉴权|登录态|登录凭|口令|密码|密钥|凭据|令牌|权限|自治边界|审批策略|越界写入|删除用户数据|清空(?:用户)?数据|批量删除|(?:放宽|跳过|豁免|关掉|移出|降低)[^，。；\n]{0,8}(?:门禁|检查|测试|阈值|基线)|隔离名单/;

/**
 * 命中词前面紧挨着否定（同一分句里）的不算红线：方案常写「不放宽任何现有门禁」「不跳过或减少已有门禁」「不涉及登录态」。
 * 否定词和命中词之间最多夹一个动词（不涉及 / 不改 / 不碰）和「任何」这类限定词。
 * 「不仅 / 不只 / 不但 / 不光」不是否定；「不得不 / 不能不」是双重否定，照样算命中。
 */
const NEGATED_BEFORE = /(?:不|勿|别|未|没有?|无需|无须|禁止|严禁|避免|绝不|决不|并不|从不)(?:会|能|得|要|再|应|可以?|允许|需要|打算)?(?:涉及|改动?|动|碰|触及|修改|影响|新增|使用|读取|放开)?(?:任何|擅自|主动|自动|顺带)?$/;
const DOUBLE_NEGATION = /(?:得|能|可|会)不(?:涉及|改动?|动|碰|触及|修改|影响|新增|使用|读取|放开)?(?:任何|擅自|主动|自动|顺带)?$/;

/** 文字里真正碰红线的片段（否定写法不算）；没有返回 null。 */
export function redlineText(text: string): string | null {
  const re = new RegExp(REDLINE_TEXT_PATTERN.source, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const clause = text.slice(0, m.index).split(/[，。；！？,;!?\n]/).pop() ?? "";
    const before = clause.slice(-10);
    if (NEGATED_BEFORE.test(before) && !DOUBLE_NEGATION.test(before)) continue;
    return m[0];
  }
  return null;
}

/** 「流程」：操作步骤、确认环节、通知时机，以及约束 AI 怎么工作的强约束规则。 */
export const FLOW_TEXT_PATTERN = /(?:改|调整|新增|去掉|取消|合并|拆分)[^，。；\n]{0,8}(?:流程|步骤|确认环节|审核环节|通知时机|提醒规则|强约束)/;

export interface LaneInput {
  source?: string;
  /** 分类医生判「用户看得到」 */
  perceptible?: boolean;
  /** 分类医生判「改操作流程」 */
  flow?: boolean;
  promoteTo?: "rule" | "test" | "doc" | "tooling";
  /** 预计 / 实际改动的文件 */
  files?: readonly string[];
  /** 标题、方案、根因等文字 */
  texts?: readonly string[];
}

export interface LaneVerdict { lane: Lane; reason: string }

export function redlineFiles(files: readonly string[]): string[] {
  return files.filter((f) => REDLINE_FILE_PATTERN.test(f));
}

/** 判一条结论走哪个通道（方案阶段用预计文件，提交后用实际文件）。 */
export function laneOf(input: LaneInput): LaneVerdict {
  const files = input.files ?? [];
  const text = (input.texts ?? []).join("\n");
  const red = redlineFiles(files);
  if (red.length) return { lane: "redline", reason: `碰到安全红线文件：${red.slice(0, 4).join("、")}` };
  const redText = redlineText(text);
  if (redText) return { lane: "redline", reason: `方案涉及安全红线（「${redText}」）` };
  if (input.source === "ui") return { lane: "ui-flow", reason: "界面巡检出的界面问题" };
  if (input.perceptible) return { lane: "ui-flow", reason: "用户看得到的界面 / 文案改动" };
  if (input.promoteTo === "rule" || input.promoteTo === "tooling") return { lane: "ui-flow", reason: input.promoteTo === "rule" ? "改约束 AI 工作方式的规则（流程类）" : "改工具流程（流程类）" };
  if (input.flow || FLOW_TEXT_PATTERN.test(text)) return { lane: "ui-flow", reason: "改操作流程" };
  const visible = files.filter((f) => VISIBLE_DIFF_PATTERN.test(f));
  if (visible.length) return { lane: "ui-flow", reason: `改了用户看得到的文件：${visible.slice(0, 4).join("、")}` };
  return { lane: "auto", reason: "用户看不到的改动" };
}

/** 两个判定取更保守的那个。 */
export function stricter(a: LaneVerdict, b: LaneVerdict): LaneVerdict {
  const rank: Record<Lane, number> = { auto: 0, "ui-flow": 1, redline: 2 };
  return rank[b.lane] > rank[a.lane] ? b : a;
}
