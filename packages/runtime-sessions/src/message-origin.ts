/**
 * 消息来源（V3.2 会话流架构，docs/requirements/v4.30-session-message-origin）。
 *
 * - `role` 只表示原生 Runtime 里的角色；「这句话实际是谁说的」一律看 `origin`。
 * - origin 只由服务端写入：公开 HTTP 入口一律是 user，平台自动消息由进程内的登记生产者产生。
 * - 平台内判断「是不是用户说的」只能调这里的 resolveMessageOrigin / isUserAuthored / extractUserContent；
 *   旧数据（没有 origin）的兼容规则（含旧正文前缀表）只放在本文件。
 */
import type { ProjectedEvent } from "./types.js";

export type OriginKind = "user" | "harness" | "agent";
export type OriginChannel = "web" | "internal" | "in-process" | "runtime" | "legacy";

export interface MessageOrigin {
  kind: OriginKind;
  producer: ProducerId;
  /** 用户账号 / 群聊作者 / 子 Agent 名 */
  actorId?: string;
  channel: OriginChannel;
  /** 触发它的操作 / 记录 id（部署记录、验证任务、群聊消息等） */
  causedBy?: string;
  /** 用户授权依据（例如用户点了「接力」） */
  authorizationRef?: string;
  /** 来源有可信入口或可靠历史证据；不代表内容真实，也不代表更高权限 */
  verified: boolean;
}

export interface MessageSegment {
  origin: MessageOrigin;
  /** 指向已有记录（不重复保存平台拼接的大段正文） */
  ref?: { type: "injection" | "recommendation" | "diagnosis" | "room-message" | "handoff"; id: string };
  /** 没有现成记录可引用时的短文本；用户段一律存原话 */
  text?: string;
}

interface ProducerSpec {
  kind: OriginKind;
  label: string;
  /** 允许的入口 */
  channels: readonly OriginChannel[];
  /** 会触发 Runtime 执行 */
  runs: boolean;
  /** 形成新的用户交互轮次（displayTurnNo +1） */
  userTurn: boolean;
  /** 属于交付检查的补救链（沿用 continuationOf / completionPending 状态机） */
  remediation: boolean;
  /** 迁移前进程内调用方使用的发送者字符串；审计日志里的历史记录据此回填 */
  legacyActors?: readonly string[];
}

const harness = (label: string, extra: Partial<ProducerSpec> = {}): ProducerSpec =>
  ({ kind: "harness", label, channels: ["in-process"], runs: true, userTurn: false, remediation: false, ...extra });

/**
 * 生产者登记表。新增任何会往会话里写消息的地方，都必须先在这里登记一行；
 * 未登记的平台发送者（`system:*` 等）在 manager 入口会被拒绝。
 */
export const PRODUCERS = {
  // ---- 用户 ----
  "user.send": { kind: "user", label: "用户发送", channels: ["web", "in-process"], runs: true, userTurn: true, remediation: false },
  "user.room": { kind: "user", label: "群聊人类指令", channels: ["in-process"], runs: true, userTurn: true, remediation: false },
  // ---- 平台：检查补救（六类） ----
  "harness.enforcement.memory": harness("记忆强约束检查", { remediation: true, legacyActors: ["system:memory-enforcement"] }),
  "harness.enforcement.ui-report": harness("界面报告检查", { remediation: true, legacyActors: ["system:ui-report-enforcement"] }),
  "harness.enforcement.deliverable": harness("交付检查", { remediation: true, legacyActors: ["system:deliverable-enforcement"] }),
  "harness.enforcement.design-drift": harness("设计漂移检查", { remediation: true, legacyActors: ["system:design-drift-enforcement"] }),
  "harness.enforcement.design-polish": harness("设计打磨检查", { remediation: true, legacyActors: ["system:design-polish-enforcement"] }),
  "harness.enforcement.combined": harness("综合检查", { remediation: true, legacyActors: ["system:combined-enforcement"] }),
  // ---- 平台：自动续聊 / 部署 / 自愈 ----
  "harness.quota-resume": harness("额度恢复续聊", { legacyActors: ["system:quota-resume"] }),
  // 进程内：提交部署时的冲突（deploy-auto-resolve.ts）；internal：部署前集成冲突（部署守候进程上报）
  "harness.deploy-auto-resolve": harness("部署冲突自动解决", { channels: ["in-process", "internal"], legacyActors: ["deploy-auto-resolve"] }),
  "harness.self-heal": harness("会话自愈", { legacyActors: ["self-heal"] }),
  // 记忆对齐（docs/requirements/memory-alignment）：交给 runtime 自己改私有记忆的修正 / 核查会话
  "harness.memory-align": harness("记忆对齐", { legacyActors: ["memory-align"] }),
  "harness.runtime-upgrade": harness("运行时自动升级", { legacyActors: ["runtime-updates"] }),
  "harness.heji-site-sync": harness("官网同步"),
  "harness.handoff": harness("会话接续说明"),
  // v4.37：问答会话同意「开始改」后换成能改文件的会话，首条消息里的交接说明（界面上不显示，用户看来是同一个会话）
  "harness.upgrade": harness("问答转动手交接说明"),
  "harness.room-delivery": harness("群聊投递说明"),
  "harness.recommendation": harness("推荐任务说明"),
  "harness.ui-evidence": harness("宿主界面截图证据", { legacyActors: ["platform"] }),
  // ---- 平台：外部脚本只报记录 id，服务端核对后生成（POST /api/platform/reports） ----
  "harness.deploy-gate-retry": harness("部署门禁修复", { channels: ["internal"] }),
  "harness.deploy-follow-up": harness("部署后续", { channels: ["internal"], userTurn: true }),
  "harness.deploy-result": harness("部署结果通知", { channels: ["internal"] }),
  "harness.verify-notify": harness("验证结果通知", { channels: ["internal"] }),
  // 纯通知：只写时间线事件，不触发执行（/system-notices）
  "harness.system-notice": harness("平台通知", { channels: ["in-process"], runs: false }),
  "harness.codex-selection": harness("模型与推理强度自动决策", { runs: false }),
  // ---- Agent ----
  "agent.reply": { kind: "agent", label: "Agent 回复", channels: ["runtime"], runs: false, userTurn: false, remediation: false },
  "agent.subagent": { kind: "agent", label: "子 Agent 消息", channels: ["runtime"], runs: false, userTurn: false, remediation: false },
  // ---- 旧数据兼容（只由 resolveMessageOrigin 产生，不能用来写入） ----
  "legacy.user": { kind: "user", label: "历史消息", channels: ["legacy"], runs: false, userTurn: true, remediation: false },
  "legacy.harness": { kind: "harness", label: "历史平台消息", channels: ["legacy"], runs: false, userTurn: false, remediation: false }
} as const satisfies Record<string, ProducerSpec>;

export type ProducerId = keyof typeof PRODUCERS;
export const producerSpec = (id: ProducerId): ProducerSpec => PRODUCERS[id];
export const isProducerId = (x: unknown): x is ProducerId => typeof x === "string" && Object.hasOwn(PRODUCERS, x);

const LEGACY_ACTOR_PRODUCER: ReadonlyMap<string, ProducerId> = new Map(
  (Object.entries(PRODUCERS) as Array<[ProducerId, ProducerSpec]>).flatMap(([id, s]) => (s.legacyActors ?? []).map((a) => [a, id] as const))
);
/** 历史审计记录里的发送者 → 登记的平台生产者（不认识的返回 undefined，不推定为用户） */
export const producerOfLegacyActor = (actor: string | undefined): ProducerId | undefined => (actor ? LEGACY_ACTOR_PRODUCER.get(actor) : undefined);
/** 看起来是平台内部发送者（用于拦截未登记的平台调用） */
export const looksLikePlatformActor = (actor: string): boolean => actor.startsWith("system:") || LEGACY_ACTOR_PRODUCER.has(actor);

export function originOf(producer: ProducerId, extra: { actorId?: string; channel?: OriginChannel; causedBy?: string; authorizationRef?: string } = {}): MessageOrigin {
  const spec: ProducerSpec = PRODUCERS[producer];
  if (spec.channels.includes("legacy")) throw new Error(`legacy producer ${producer} 不能用于写入`);
  const channel = extra.channel ?? spec.channels[0]!;
  if (!spec.channels.includes(channel as never)) throw new Error(`producer ${producer} 不允许从 ${channel} 入口写入`);
  return {
    kind: spec.kind, producer, channel, verified: true,
    ...(extra.actorId ? { actorId: extra.actorId } : {}),
    ...(extra.causedBy ? { causedBy: extra.causedBy } : {}),
    ...(extra.authorizationRef ? { authorizationRef: extra.authorizationRef } : {})
  };
}

/** 公开 HTTP 入口：一律是用户（威胁模型 A，见方案第二节） */
export const webUserOrigin = (actorId: string): MessageOrigin => originOf("user.send", { actorId, channel: "web" });

/** 请求体里不允许出现的保留字段：来源只能由服务端认定 */
export const RESERVED_ORIGIN_FIELDS = ["origin", "producer", "verified", "segments"] as const;
export function reservedOriginField(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  return RESERVED_ORIGIN_FIELDS.find((k) => Object.hasOwn(body, k));
}

/**
 * 旧正文前缀：只用于没有 origin 的历史数据。新数据一律看 origin——
 * 用户今天手打一句「【平台强约束检查未通过】」仍然是用户消息。
 */
const LEGACY_AUTO_PREFIXES = [
  "【平台强约束检查未通过】",
  "【宿主界面改动截图证据",
  "额度已恢复（平台自动",
  "[pi-agent 自动",
  "[自愈 · ",
  "[群聊 ",
  "[故障诊断"
] as const;
const legacyAutoText = (text: string | undefined): boolean => {
  const t = (text ?? "").trimStart();
  return LEGACY_AUTO_PREFIXES.some((p) => t.startsWith(p));
};

/** 历史审计里含义模糊的发送者：本机用户和旧版平台脚本都记成过它们 */
const AMBIGUOUS_LEGACY_ACTORS: ReadonlySet<string> = new Set(["local", "public"]);
/** 历史上没登记成生产者、但明确不是人的发送者（评测 harness、宿主） */
const NON_HUMAN_LEGACY_ACTORS: ReadonlySet<string> = new Set(["harness", "host"]);

type OriginEvent = Pick<ProjectedEvent, "kind" | "role" | "text" | "subagent" | "remediation" | "origin" | "segments">;

export interface ResolveHints {
  /** 历史审计里这条消息的发送者（第三批：读时补算） */
  legacyActor?: string;
}

/**
 * 解析一条事件的来源。非消息事件返回 undefined。
 * 已写入的 origin（channel 不是 legacy）直接用；没有的按历史证据补算，标为未验证。
 */
export function resolveMessageOrigin(e: OriginEvent, hints: ResolveHints = {}): MessageOrigin | undefined {
  if (e.kind !== "message") return undefined;
  if (e.origin && e.origin.channel !== "legacy") return e.origin;
  if (e.subagent) return { kind: "agent", producer: "agent.subagent", channel: "runtime", actorId: e.subagent, verified: true };
  if (e.role === "assistant") return { kind: "agent", producer: "agent.reply", channel: "runtime", verified: true };
  if (e.role === "system") return { kind: "harness", producer: "legacy.harness", channel: "legacy", verified: false };
  // 平台自己写的补救标记：可靠证据
  if (e.remediation) return { kind: "harness", producer: "legacy.harness", channel: "legacy", verified: true };
  const actor = hints.legacyActor;
  const known = producerOfLegacyActor(actor);
  if (known) return { kind: PRODUCERS[known].kind, producer: known, channel: "legacy", verified: true };
  if (actor && (NON_HUMAN_LEGACY_ACTORS.has(actor) || looksLikePlatformActor(actor))) return { kind: "harness", producer: "legacy.harness", channel: "legacy", verified: true };
  if (legacyAutoText(e.text)) return { kind: "harness", producer: "legacy.harness", channel: "legacy", verified: false };
  // 登录设备（ls-…）是明确的人；local / public 旧平台脚本也用过，只能算未验证
  const verified = !!actor && !AMBIGUOUS_LEGACY_ACTORS.has(actor);
  return { kind: "user", producer: "legacy.user", channel: "legacy", verified, ...(actor ? { actorId: actor } : {}) };
}

/** 是否有用户表达。requireVerified：作为偏好证据时只认可信来源。 */
export function isUserAuthored(e: OriginEvent, opts: { requireVerified?: boolean; hints?: ResolveHints } = {}): boolean {
  if (e.kind !== "message") return false;
  if (e.segments?.length) return e.segments.some((s) => s.origin.kind === "user" && (!opts.requireVerified || s.origin.verified) && !!s.text?.trim());
  const o = resolveMessageOrigin(e, opts.hints);
  return !!o && o.kind === "user" && (!opts.requireVerified || o.verified);
}

/** 用户亲手写的内容：混合消息只取用户段；不是用户消息返回空串。 */
export function extractUserContent(e: OriginEvent, opts: { requireVerified?: boolean; hints?: ResolveHints } = {}): string {
  if (e.kind !== "message") return "";
  if (e.segments?.length) {
    return e.segments.filter((s) => s.origin.kind === "user" && (!opts.requireVerified || s.origin.verified)).map((s) => s.text ?? "").join("\n\n").trim();
  }
  return isUserAuthored(e, opts) ? (e.text ?? "") : "";
}

/** 这条事件在原生里是用户输入、但实际是平台自动消息（显示为平台卡片、不占用户轮次） */
export function isHarnessMessage(e: OriginEvent, hints?: ResolveHints): boolean {
  return resolveMessageOrigin(e, hints)?.kind === "harness";
}

/**
 * 这一轮输入是不是检查补救（派发时据此不再补技能自动调用、设计提醒等）。
 * 有来源看登记表；没有来源（迁移前已排队的旧操作）才看旧前缀。
 */
export function isRemediationInput(origin: MessageOrigin | undefined, text: string): boolean {
  if (origin) return isProducerId(origin.producer) && PRODUCERS[origin.producer].remediation;
  return text.trimStart().startsWith(LEGACY_AUTO_PREFIXES[0]);
}
