export type EntryRef = { kind: 'note'; noteId: string } | { kind: 'google'; accountId: string; calendarId: string; eventId: string; seriesId?: string };
import type { PermissionMode, PermissionOption } from "./permissions.js";
/**
 * V2.8 外部 runtime 会话的读取/管理模型（需求 §6）。
 *
 * 与 TaskSession / TaskContract / Replay 分开：外部会话是 runtime-native 执行，
 * 不写 TaskSession.aggregateVersion，不冒充合约门禁。所有原生 ID 都来自 runtime 的返回或原生记录。
 */

/** Claude Code is retained only for decoding historical records; not an available runtime. */
export type RuntimeKind = "codex" | "claude-code" | "pi" | "antigravity" | "qodercn";
export const RUNTIME_KINDS: readonly RuntimeKind[] = ["codex", "pi", "antigravity", "qodercn"];
/** 会话区域运行时默认展示优先级：QoderCN 在 Pi 前面、其余之后 */
export const DEFAULT_RUNTIME_PRIORITY: readonly RuntimeKind[] = ["codex", "antigravity", "qodercn", "pi"];
export const RUNTIME_LABEL: Record<RuntimeKind, string> = { codex: "Codex Desktop", "claude-code": "Claude Code CLI", pi: "Pi", antigravity: "Antigravity CLI", qodercn: "QoderCN" };

/** F01：每项能力单独判定，不把"发现 CLI"等同于"可执行" */
export type CapabilityName = "create" | "read" | "stream" | "resume" | "interrupt" | "approval" | "usage" | "rateLimits" | "roleInstructions" | "imageInput";
export const CAPABILITIES: readonly CapabilityName[] = ["create", "read", "stream", "resume", "interrupt", "approval", "usage", "rateLimits", "roleInstructions", "imageInput"];
/** 创建受管会话必须全部 supported 的能力 */
export const REQUIRED_FOR_CREATE: readonly CapabilityName[] = ["create", "stream", "resume", "interrupt", "approval"];
export interface Capability { status: "supported" | "unsupported" | "unknown"; reason: string; version?: string }

/** §4.1 状态：未安装、不兼容、待登录、可连接、可执行、错误 */
export type ProfileState = "not-installed" | "incompatible" | "needs-login" | "connectable" | "executable" | "error";

export interface IdentityScope {
  /** 带版本前缀；不含凭据，不由凭据求哈希 */
  identityScopeId: string;
  derivation: "stable-account-id" | "persistent-partition";
  /** 官方身份接口名 */
  source: string;
  authMode: string;
  /** 脱敏身份摘要（邮箱打码、计划类型） */
  summary: string;
  accountKnown: boolean;
}

export interface BrowserProfileOption { id: string; label: string; persistent: boolean }

export interface RuntimeProfile {
  browserProfiles?: BrowserProfileOption[];
  profileId: string;
  runtimeKind: RuntimeKind;
  hostId: string;
  hostLabel: string;
  identity?: IdentityScope;
  /** 实际服务环境里校验过的绝对路径（Codex），或固定 SDK 版本带的 CLI（Claude） */
  binaryPath?: string;
  binaryVersion?: string;
  sdkVersion?: string;
  transport: "app-server-stdio" | "agent-sdk" | "pi-rpc" | "acp-stdio";
  state: ProfileState;
  stateReason: string;
  capabilities: Record<CapabilityName, Capability>;
  models: ModelOption[];
  /** 默认权限配置（§8）：Codex workspace-write + on-request；Claude default */
  permissions: { label: string; detail: string };
  permissionOptions?: PermissionOption[];
  /** 确认页展示的生效配置摘要（hooks / MCP / 允许规则），不含秘密 */
  configSummary: string[];
  checkedAt: string;
  /** 驱动代码声明的能力签名：驱动升级新增/调整能力后，重启可自动触发一次重新探测刷新旧快照 */
  driverCapabilitySignature?: string;
  /**
   * 最近一次真实调用的认证失败：登录状态读取的是缓存身份，令牌是否有效只有真实调用能证明。
   * 记下后 profile 维持"待登录"，直到用户确认已重新登录再检查。
   */
  lastAuthFailure?: { at: string; message: string; platformSessionId: string };
  /** 最近一次真实调用因额度/限流失败：只提示，不阻止创建（额度会重置）；之后有一轮成功即清除 */
  lastQuotaFailure?: { at: string; message: string; code?: string; platformSessionId: string };
}

export type CodexSpeed = "standard" | "fast";

/** supportsFast 由 Codex 按当前账号与模型报告，和推理强度无关。 */
export interface ModelOption { inputModalities?: string[]; id: string; label: string; isDefault?: boolean; efforts?: string[]; defaultEffort?: string; supportsFast?: boolean }

export type SourceMode = "platform-managed" | "external-discovered";
export type ExecutionMode = "runtime-native" | "read-only";

export type SessionStatus = "creating" | "idle" | "running" | "waiting-input" | "stopping" | "interrupted" | "failed" | "completed" | "unknown";
export type TurnStatus = "queued" | "running" | "waiting-input" | "completed" | "failed" | "cancelled" | "interrupted" | "unknown";
export type ObservationStatus = "live" | "catching-up" | "stale" | "disconnected" | "partial";
export type OperationState = "prepared" | "queued" | "dispatching" | "confirmed" | "failed" | "unknown";

export interface TimeValue { at: string; source: "runtime" | "platform" | "history-file" }

export interface TurnRecord {
  /** 原生执行已结束，但平台还在核验交付；此时用户轮次仍在运行。 */
  completionManaged?: boolean;
  /** 正在核对自动部署，或属于静默部署链。保留在轮次上，推送恢复不会补发。 */
  suppressNotification?: boolean;
  deployFailure?: string;
  completionPending?: boolean;
  /** 自动补齐的原始执行轮次；仅平台内部 actor 可以建立关联。 */
  continuationOf?: number;
  continuedBy?: number;
  /** 展示投影字段；执行与审批仍使用真实 turnNo。 */
  displayTurnNo?: number;
  executionTurnNos?: number[];
  /** 本轮由预约消息触发时保留其时间，供服务通知明确识别来源。 */
  scheduledFor?: string;
  /** 平台 turn 号（本会话内递增） */
  turnNo: number;
  /** 这一轮输入的实际来源（V3.2）；没有的是旧数据，按 continuationOf 计轮次 */
  origin?: import("./message-origin.js").MessageOrigin;
  nativeTurnId?: string;
  status: TurnStatus;
  statusReason?: string;
  /** 这一轮因额度 / 限流中断：快捷回复可给平台兜底（不依赖模型提取） */
  quotaFailure?: boolean;
  authFailure?: boolean;
  operationId: string;
  startedAt?: string;
  endedAt?: string;
  /** 这一轮发出的用户消息摘要 */
  promptPreview: string;
  /** 客户端消息 ID（Codex clientUserMessageId / Claude user uuid）：核对首轮是否已送达 */
  clientMessageId: string;
  /** 这一轮请求的推理强度 */
  effort?: string;
  speed?: CodexSpeed;
}

/** 用户手动触发的部署：在时间线上单独成一轮，占一个显示轮次号（不是执行轮次，不进审批、计费）。 */
export interface DeployRound {
  requestId: string;
  sha: string;
  at: string;
  /** 展示投影字段：按时间插进对话轮次后的显示轮次号 */
  displayTurnNo?: number;
}
export interface SessionBinding {
  codexSelection?: import("./codex-selection.js").CodexSelection;
  /** 用户手动触发的部署轮（按登记时间排列） */
  deployRounds?: DeployRound[];
  capabilityGateway?: boolean;
  /** 平台内部会话（自愈的修复会话、部署复盘等）：不进会话列表，只能从发起它的地方（结论里的会话链接）进入；归档 / 删除照常 */
  internal?: true;
  recordSourceRefs?: EntryRef[];
  /** Opaque configuration ID owned and enforced by the runtime. */
  browserProfileId?: string;
  /** Human grant: every later approval request of this session is approved automatically until revoked. */
  /** carriedFrom：这份授权是接续时从哪个旧会话带过来的（同 runtime、同权限档的接续才带；见 handoffSession） */
  approvalGrant?: { grantedBy: string; at: string; approvalId: string; carriedFrom?: string };
  /** 卡住看门狗：false 时只提醒、不自动中止（默认开，可在会话里改） */
  stallGuardAutoAbort?: boolean;
  platformSessionId: string;
  runtimeKind: RuntimeKind;
  runtimeProfileId: string;
  hostId: string;
  identityScopeId: string;
  nativeSessionId?: string;
  sourceMode: SourceMode;
  executionMode: ExecutionMode;
  nativeParentSessionId?: string;
  title: string;
  workspace: string;
  requestedModel?: string;
  effectiveModel?: string;
  effectiveModelSource?: string;
  /** 推理强度：请求值与 runtime 回报的生效值分开；回报不了就不填 */
  requestedEffort?: string;
  /** 上一次请求的速度，旧会话没有该字段时使用标准。 */
  requestedSpeed?: CodexSpeed;
  effectiveEffort?: string;
  effectiveEffortSource?: string;
  permissionLabel: string;
  permissionMode?: PermissionMode;
  /** Codex chat 审批人独立于只读沙箱。 */
  chatApprovalsReviewer?: "user" | "auto_review";
  /** Selected during an active turn; applied only before the next native dispatch. */
  pendingPermissionMode?: PermissionMode;
  /** The already accepted turn keeps its policy, even while waiting for an account slot. */
  pendingPermissionAfterTurn?: number;
  /** One-time ordinary Pi native-default migration; subsequent explicit choices are preserved. */
  piPermissionPolicyVersion?: 1;
  titleSource?: "prompt" | "native" | "user" | "pending" | "generated" | "fallback";
  titleGeneration?: {
    inputHash: string;
    policyVersion: string;
    state: "pending" | "running" | "succeeded" | "failed" | "superseded";
    attempts: number;
    owner?: string;
    leaseUntil?: number;
    generatedAt?: string;
    model?: string;
    errorCode?: string;
  };
  projectRef?: string;
  /** 对比组里的一条通道：同一首条消息并行发给多个会话 */
  comparisonRef?: ComparisonRef;
  roomRef?: { roomId: string; memberId: string };
  /** 从待办记录发起的会话：关联的那条记录；记录被删后按 id 取不到，不影响会话本身 */
  noteRef?: { noteId: string };
  /** 首轮技能目录里不列出的平台技能 id：评测要一个「没装这个技能」的干净基线时由创建请求设置 */
  platformSkillsExclude?: string[];
  /** 平台表达规范（主动画图）：会话首轮决定启用时打上；没有标记的会话（老会话 / 首轮时开关关着）不追补 */
  presentationPolicy?: true;
  /** 会话语言（v4.36）：最近一条用户消息来自英文界面时为 en；中文（默认）不写字段 */
  locale?: "en";
  recommendationRef?: RecommendationRef;
  /**
   * 会话自己的 git worktree（创建时勾选）：path 是 worktree 根，workspace 是其中的实际工作目录（原目录在仓库子目录时不同）；
   * 分支 branch 从 baseRef 的 baseCommit 切出。「提交并部署」在这里提交、变基到 baseRef 最新提交并快进 baseRef。
   * removedAt：归档时直接删除 worktree 和分支，未提交、未合并改动随之丢弃；恢复列表不重建。
   */
  worktree?: { repoRoot: string; path: string; branch: string; baseRef: string; baseCommit: string; subdir: string; removedAt?: string };
  /** Host-frozen project job class; chat clients cannot supply it. */
  admissionClass?: import("./shared-slots.js").AdmissionClass;
  /** Frozen host job policy, re-injected unchanged on every turn. */
  evaluation?: import("./evaluation.js").EvaluationBoundary;
  /** Formal evaluator/probe pins the effective adapter policy on every native turn. */
  evaluationPolicyHash?: string;
  /**
   * V3.0 角色绑定：角色正文另存（store.role），这里只留来源、版本与哈希。
   * 证据分层：请求已构造（宿主）/ runtime 确认（两种 runtime 都不回报完整提示 → not_collected）/ 行为验收（只由验收写入）。
   */
  role?: RoleBinding;
  createdAt: TimeValue;
  lastActivityAt: TimeValue;
  /** 最近人工发送或回答问询的时间，不受流式输出影响。 */
  lastUserMessageAt?: string;
  bindingRevision: number;
  creationOperationId: string;
  status: SessionStatus;
  statusReason?: string;
  /**
   * 会话列表上的推荐操作标签：最近一次快捷回复的第一条本身是 action（部署 / 归档）时才记录。
   * 只做展示，不改 bindingRevision；新一轮开始、归档或第一条不是 action 时清掉。
   */
  quickAction?: QuickActionBadge;
  /**
   * 最终推荐操作（输入框上方或回合收束卡片里的快捷回复）：一轮结束时服务端算好并存在这里，随会话详情 / 实时同步一起到手机，
   * 打开会话不用再请求。eventKey 是它所属的那条消息；新一轮开始、归档时清掉。只做展示，不改 bindingRevision。
   */
  quickReplies?: StoredQuickReplies;
  /**
   * 只给会话列表用的「等待选择」依据：最终推荐因依赖暂时状态（如当前不能部署）没存进 quickReplies 时，
   * 记下这条消息上模型给了普通推荐（不含部署 / 归档操作）。打开会话照旧重新计算推荐；随 quickReplies 一起清掉。
   */
  choiceHint?: { eventKey: string; at: string };
  /**
   * 历史轮次的一句话结论摘要（按助手消息 eventKey 索引，最多保留最近 50 轮）：
   * 供「回合收束卡片」在回看历史轮次时直接展示，不随新一轮清掉，避免重开会话重复计费。只做展示，不改 bindingRevision。
   */
  turnSummaries?: Record<string, StoredTurnSummary>;
  /** 摘要回复：用户轮次号 → 本轮回复的结构化摘要（deepseek-flash 生成，见 turn-digest.ts） */
  turnDigests?: Record<string, import("./turn-digest.js").StoredTurnDigest>;
  /** 会话阶段计划：大项目拆分多阶段时的进度账本（仅平台元数据，跨接续继承，不改 bindingRevision） */
  phasePlan?: import("./phase-plan.js").SessionPhasePlan;
  /** Last successful negative classification, keyed by policy, event and input. */
  phasePlanNegative?: string;
  phasePlanFollowUpTurn?: number;
  /** 本会话已自动触发「重新部署」的次数：服务端累计，最多 AUTO_REDEPLOY_LIMIT 次；手动点击不计入。 */
  autoRedeployCount?: number;
  /** 只登记部署归属，保留原生会话目录。归档时不删除自行创建的工作区。 */
  deployWorktree?: SessionBinding["worktree"];
  /** 归属已核实，等待预发基线进入线上历史。只允许恢复这一轮和这份内容。 */
  deployBaselineWait?: {
    turnNo: number; since: number; startedAt: string; head: string; tree: string; retryRequest?: string;
  };
  /** 已自动部署的最后一轮，取消、刷新或重复回调都不再触发。 */
  autoDeployTurnNo?: number;
  /** 只记用户需要看到的终态。下一次登记不能覆盖尚未读过的结果。 */
  deploymentResults?: { requestId: string; at: string; failed?: boolean }[];
  /** 最近一次自动登记的请求，成功时间只由宿主核实后写入。 */
  autoDeployment?: { requestId: string; sha: string; gateExhausted?: boolean; succeededAt?: string };
  observation: ObservationStatus;
  turns: TurnRecord[];
  /** 外部写入冲突（§4.3）：存在时平台暂停写入，只读观察 */
  conflict?: { detectedAt: string; reason: string; evidence: string };
  /** 最后一次与原生记录核对的指纹（Codex updatedAt/turn 数；Claude 文件大小/末条 uuid） */
  nativeFingerprint?: { value: string; checkedAt: string; streamedKeys?: string[] };
  /**
   * 缓存变冷后的接续：长上下文会话空闲超过缓存保留时间后，续聊会把整段上下文重写一遍，
   * 所以改成新开一个会话接着做。from 在新会话上、to 在被归档的旧会话上；worktree 随之转给新会话。
   */
  handoff?: {
    from?: { platformSessionId: string; title: string; transcriptPath?: string };
    to?: { platformSessionId: string; title: string };
    at: string;
    /** upgrade（v4.37）：问答会话用户同意「开始改」后换成能改文件的会话；界面上当作同一个会话 */
    reason: "quota-resume" | "manual" | "relay" | "large-context" | "upgrade";
    idleMs?: number;
    contextTokens?: number;
  };
  /** 问答会话（v4.37）：只读、无 worktree；用户同意「开始改」后由 upgradeSession 换成能改文件的会话 */
  mode?: "chat";
  /** 平台元素改造：问答只读，开始改时必须检出独立工作区。 */
  elementRemodel?: true;
  archived?: boolean;
  /** 归档时刻（恢复时清掉）：当天会话统计据此区分「今天归档」 */
  archivedAt?: string;
  coverage: "complete" | "partial" | "unknown";
  /**
   * 排队消息：本轮运行中先存下，一轮正常结束（completed）后按顺序逐条作为新一轮发出。
   * 发送前可改顺序、改内容（含图片）、撤销；出队与建新一轮在同一次写入里完成。只用于普通单聊。
   */
  outbox?: OutboxMessage[];
  /**
   * 创建时就约定了未来发送（首条消息预约）：首轮开始前会话不进入会话列表，
   * 只能从时钟打开的预约弹窗进入；预约被撤销后仍保持隐藏，直到真正发出第一轮。
   */
  scheduledCreate?: boolean;
  /**
   * 队列暂停：本轮停止 / 失败 / 结果未知或自动发送出错时不再自动发送，需要人确认后继续。
   * auto：部署排空导致，重启后自动继续；editing：有人正在修改排队消息，保存或取消后由该页面继续
   */
  outboxPaused?: { at: string; reason: string; auto?: boolean; editing?: boolean };
  /**
   * 额度（5 小时 / 周窗口）用尽打断了最近一轮：平台已安排在窗口重置后自动续聊一轮，不需要人来点。
   * 人发新消息、取消、归档或会话不再处于被中断状态时清掉；重启后按 scheduledFor 重新挂定时器。
   */
  quotaResume?: { scheduledFor: string; /** 依据的额度窗口 */ window: string; /** scheduledFor 来自真实重置时间（否则是兜底重试） */ known: boolean; createdAt: string; /** 被打断的那一轮 */ turnNo: number; /** 额度读数与报错不一致：reportedResetAt 为报错给出的重置时刻；rechecked=false 表示先短间隔重核，true 表示已复核仍不一致、按报错时间等 */ mismatch?: { reportedResetAt: string; rechecked: boolean } };
  /** 连续自动续聊的次数（没有一轮正常结束、也没有人介入）：达到上限就不再自动安排 */
  quotaResumeStreak?: number;
  /** 读数与报错不一致的短间隔重核已发出过一次：再被额度打断且仍不一致，就信报错里的时间（本轮正常结束或人介入后清掉） */
  quotaMismatchRechecked?: boolean;
}

export interface OutboxMessage {
  codexChoice?: import("./codex-selection.js").CodexChoice;
  /** 预约发送的最早时间（UTC）；保留此字段以区别普通排队消息。 */
  scheduledFor?: string;
  /** 客户端生成；出队时以 `q-${messageId}` 作为续聊幂等键 */
  messageId: string;
  prompt: string;
  /** 入队时已绑定到会话（不再受草稿 24 小时过期影响）；元数据用于预览 */
  attachments?: import("./attachments.js").ImageAttachment[];
  effort?: string;
  speed?: CodexSpeed;
  /** 入队的人：出队时以其身份解析图片 */
  actor: string;
  /** 入队时认定的来源（V3.2）；出队发送时原样带过去。旧数据没有，按 actor 认定为用户 */
  origin?: import("./message-origin.js").MessageOrigin;
  segments?: import("./message-origin.js").MessageSegment[];
  createdAt: string;
  updatedAt?: string;
  /** 正在插话（送进运行中的第 turnNo 轮）：送达后移出队列；本轮结束仍未送达就清掉，照常排队 */
  steering?: { at: string; actor: string; turnNo: number; /** 交给 runtime 的消息 ID（UUID；送达后对话里的 key 为 user:<它>） */ clientMessageId: string };
}

export interface RoleBinding {
  /** AgentDefinition 引用：id@semver */
  definitionRef: string;
  templateVersion: string;
  instructionsHash: string;
  /** 注入位置：codex developerInstructions / claude systemPrompt.append */
  injection: "codex.developerInstructions" | "claude.systemPrompt.append" | "pi.appendSystemPrompt" | "antigravity.systemPrompt.append" | "qodercn.systemPrompt.append";
  /** 新建、每次续聊与重启恢复后的发送都重新注入同一份角色正文 */
  evidence: { requested: true; runtimeConfirmed: "not_collected" | RoleRuntimeCheck; behaviorVerified?: { at: string; ref: string } };
}

export interface RoleRuntimeCheck {
  result: "confirmed" | "mismatch";
  turnNo: number;
  at: string;
  source: string;
  detail?: string;
}

export interface OperationRecord {
  upgradeInputHash?: string;
  inputHash?: string;
  imageInput?: { prompt: string; attachmentIds: string[]; owner: string; model?: string; effort?: string };
  operationId: string;
  idempotencyKey: string;
  kind: "create" | "turn" | "interrupt";
  platformSessionId: string;
  state: OperationState;
  stateReason?: string;
  createdAt: string;
  updatedAt: string;
  /** 每一步的原生响应摘要与可恢复关联键 */
  steps: Array<{ at: string; step: string; detail: string }>;
  turnNo?: number;
  /** 输入的实际来源（V3.2）：在操作准备阶段与操作一起落盘，重启恢复时据此还原 */
  origin?: import("./message-origin.js").MessageOrigin;
  segments?: import("./message-origin.js").MessageSegment[];
  /** Claude：平台预先分配的原生会话 ID（创建前持久化，重启后据此核对） */
  presetNativeId?: string;
}

/**
 * 平台自己在派发时补进提示词的正文（目前只有首轮公共记忆）。
 * 和「已载入 N 条」的通知一起存下来，事后才能在会话里点开看当时到底注入了什么——
 * 公共记忆的正文随规则增删而变，事后没法从数据文件还原。
 */
export interface PlatformInjection {
  /** 注入块的名字，例如「平台公共记忆」 */
  label: string;
  /** 实际补在提示词最前面的正文 */
  text: string;
  /** 常驻注入的条数 */
  count: number;
  /** 只给指针、按需查阅的条数 */
  onDemand?: number;
  /** 强约束记忆登记到本会话的检测规则：每轮结束后平台据此检查（见 memory-enforcement.ts） */
  rules?: import("./memory-enforcement.js").ActiveRule[];
  /** 本次写入提示词正文的公共记忆编号（供主动补载去重、压缩后重注入与台账回溯） */
  topicIds?: string[];
  /** 设计规范注入覆盖的应用与生效 revision（如「heji-web r0003、policy-book 未签发」），供时间线核对用的是哪一版 */
  apps?: string;
}

/**
 * 强约束记忆的回合结束校验结果（平台生成的事件，挂在 notice 事件上）：侧栏「公共记忆」卡片按它画校验记录。
 * passed=通过；failed=未通过，已把反馈发给模型（attempt 是第几次反馈）；exhausted=反馈次数用完仍未通过，不再自动提醒；
 * skipped=这一轮没有触发这条规则（note 写原因），留痕是为了让人看得出平台没查而不是查过了。
 */
export interface PlatformEnforcement {
  phase: "passed" | "failed" | "exhausted" | "skipped";
  attempt: number;
  rules: Array<{ topicId: string; ruleId: string; topic: string; statement: string; title: string; problem?: string; fix?: string; note?: string }>;
}

/**
 * 界面体检（技能「界面打磨」）在会话里的状态卡：平台根据技能脚本的工具事件与运行目录里的计划 / 截图登记 / 报告自己生成，
 * 不靠模型转述。一次体检只有一张卡，同一个 key 就地更新：running = 清单已锁定、检查进行中（随截图登记更新进度）；
 * done = 已出报告（带 result：结论、覆盖率、没查什么、前几个问题、打开报告）。
 */
/** 检查矩阵里一个格子（页面 × 尺寸 × 主题 × 状态）的进展：todo 未查 / shot 已拍 / passed 通过 / failed 未通过 / na 不适用。 */
export type InspectionCellStatus = "todo" | "shot" | "passed" | "failed" | "na";
export interface PlatformInspectionScene {
  route: string; viewport: string; theme: "light" | "dark"; state: string;
  s: InspectionCellStatus;
  /** 已拍场景的截图（工作目录相对路径），点格子用文件预览打开 */
  shot?: string;
}
/** 一条规范的结论：运行中全是 todo，出报告后按 ruleChecks 定格。 */
export interface PlatformInspectionRule { id: string; title: string; s: "todo" | "passed" | "failed" | "na"; }
export interface PlatformInspection {
  runId: string;
  /** scoping = 用户还在卡片上勾选范围 / 确认规范适用性，锁定清单之后才变成 running */
  phase: "scoping" | "running" | "done";
  appId: string;
  /** 锁定清单的哈希（与报告 inspectionPlanSha256 一致） */
  planSha: string;
  /** 本次检查的页面 */
  routes: string[];
  /** 本次不检查的页面及原因 */
  excluded: Array<{ route: string; reason: string }>;
  /** 适用规范数 / 适用场景数 / 因源码无此能力自动豁免的场景数 */
  rules: number;
  scenarios: number;
  autoExempt: number;
  /** 已有真实截图登记的适用场景数 */
  captured: number;
  /** 检查矩阵：全部场景（含不适用）及其进展 */
  scenes: PlatformInspectionScene[];
  /** 25 条规范及结论 */
  ruleItems: PlatformInspectionRule[];
  /** 运行目录（平台内部用于增量读取进度，不进界面） */
  runDir?: string;
  /** phase=scoping 时：勾选与确认的状态 */
  scope?: PlatformInspectionScope;
  /** 出报告后才有 */
  result?: PlatformInspectionResult;
}
/** 体检范围卡片：脚本列出的可勾选维度（页面只列本次要检查的）。 */
export interface PlatformInspectionScopeMenu {
  routes: string[];
  viewports: Array<{ id: string; label: string }>;
  themes: string[];
  states: Array<{ id: string; required: boolean }>;
  unavailable: Array<{ id: string; reason: string }>;
}
export interface PlatformInspectionSelection { routes: string[]; viewports: string[]; themes: string[]; states: string[] }
export interface PlatformInspectionScope {
  /** select = 等用户勾选；selected = 用户已提交，等模型生成计划；rules = 等用户确认规范适用性；ready = 都确认了，等模型锁定 */
  step: "select" | "selected" | "rules" | "ready";
  menu: PlatformInspectionScopeMenu;
  selection?: PlatformInspectionSelection;
  rules?: Array<{ id: string; title: string; applicable: boolean; reason: string; auto: boolean }>;
  rulesDigest?: string;
}
export interface PlatformInspectionResult {
  mode: "review" | "deliver";
  /** passed = 全部通过；failed = 有未通过项；partial = 有未验证范围 */
  verdict: "passed" | "failed" | "partial";
  findings: { Critical: number; Major: number; Minor: number; Suggestion: number };
  top: Array<{ id: string; severity: string; location: string; impact: string }>;
  rulesPassed: number;
  rulesFailed: number;
  rulesTotal: number;
  scenesPassed: number;
  scenesFailed: number;
  scenesTotal: number;
  /** 没通过的场景里涉及的状态（initial、scrolled、keyboard …） */
  unverifiedStates: string[];
  /** 工作目录相对路径；报告不在工作目录内时缺省 */
  reportPath?: string;
  /** 会话已终止却没有报告时，明确显示停止原因，不能一直转圈。 */
  stopReason?: string;
}

/** §6.3 标准事件类型 */
export type EventKind = "message" | "image" | "tool" | "turn-status" | "approval" | "usage" | "compaction" | "error" | "reasoning" | "notice" | "unknown";
/** 沿用 Replay 的 availability 语义 */
export type Availability = "recorded" | "not_applicable" | "not_collected" | "redacted";

export interface ProjectedEvent {
  authFailure?: boolean;
  providerError?: "auth" | "quota";
  displayTurnNo?: number;
  /** 仅平台自动反馈携带；正文前缀不能替代执行归属证明。 */
  remediation?: { afterTurnNo: number; rootTurnNo: number };
  /** 平台核验期间及已被补齐接续的执行结束记录不作为用户完成态。 */
  completionPending?: boolean;
  /** 去重键：原生 item/message ID；没有稳定 ID 时为文件身份+偏移 */
  key: string;
  /** 平台内顺序号（首次出现时分配，更新不改变） */
  seq: number;
  kind: EventKind;
  role?: "user" | "assistant" | "system";
  /** 平台认定的实际来源（V3.2）；判断请走 message-origin.ts，不要直接比 role */
  origin?: import("./message-origin.js").MessageOrigin;
  /** 混合输入的分段来源（平台段 + 用户段） */
  segments?: import("./message-origin.js").MessageSegment[];
  text?: string;
  attachments?: import("./attachments.js").ImageAttachment[];
  image?: { path?: string; prompt?: string; status: string };
  /** 流式片段：完成消息到达后被替换 */
  partial?: boolean;
  tool?: { name: string; input?: string; output?: string; status?: string; exitCode?: number | null };
  backgroundTask?: { id: string; status: string; startedAt?: string; endedAt?: string; description?: string };
  status?: string;
  nativeTurnId?: string;
  nativeItemId?: string;
  turnNo?: number;
  /** 子 Agent 消息：关联父会话但保持独立来源 */
  subagent?: string;
  occurredAt?: string;
  recordedAt: string;
  source: "stream" | "history" | "platform";
  parserVersion: string;
  availability: Availability;
  truncated?: { originalChars: number };
  redactions?: number;
  approvalId?: string;
  /** 平台注入的正文（首轮公共记忆）：侧栏卡片点开可查看 */
  injection?: PlatformInjection;
  /** 强约束记忆的回合结束校验结果：侧栏卡片点开可查看 */
  enforcement?: PlatformEnforcement;
  /** 界面体检状态卡（平台生成）：会话里画成「体检进度 / 体检结果」卡片 */
  inspection?: PlatformInspection;
  /** 上下文压缩（Pi 原生 compaction_start/end）：界面画成可展开的「上下文已压缩」卡 */
  compaction?: CompactionEventInfo;
  /** 部署前界面检查（L1，平台生成）：发现的阻断问题逐条列出，会话里可判「不用修」记成先例 */
  designPolish?: import("./design-polish.js").DesignPolishCard;
  /** 原型质量验收（v4.30，平台生成）：时间线画成可展开的「原型质量验收」卡 */
  designCandidate?: import("./design-candidate.js").PlatformDesignCandidate;
  /** 本轮上下文缓存命中统计：挂在 turn-status 结束行上，点开看首调 / 整轮 / 热窗与前缀明细 */
  cacheStats?: TurnCacheStats;
  /** 本轮结束时的上下文占用与分类占比估算：挂在 turn-status 结束行上，默认收起展示总量，点开看堆叠占比条 */
  contextStats?: TurnContextStats;
  /** 本轮隐私脱敏与还原汇总：仅本轮发生保护或检测到代理旁路时挂载在 turn-status 结束行上 */
  privacyStats?: import("@pi-agent/privacy-guard").TurnPrivacyStats;
  /** 回合结束门禁结果（挂在 turn-status 结束行上）：结束卡第二行「开发 / 设计」通过 / 没通过计数，见 turn-gates.ts */
  gates?: import("./turn-gates.js").TurnGate[];
  /** 平台核验与全部门禁（含后台视觉评审等）跑完的时刻：结束卡以它为「本轮完成」时间；没有就是还在检查 */
  gatesSettledAt?: string;
  /** 本轮（含自动补救链）开始时刻，结束卡算用时 */
  turnStartedAt?: string;
  /** 本轮隐私护航状态（即使 0 命中也记录，供回合展开态确认本轮确已受保护及代理请求数） */
  privacyGuard?: {
    active: boolean;
    scope: "full-proxy" | "app-io";
    profile: import("@pi-agent/privacy-guard").PrivacyProfile;
    proxyRequests?: number;
  };
}

/** 压缩设置：派发时按本轮 provider/model 解析出的实际生效值（与写进沙箱的 settings 同一条路径） */
export interface CompactionPolicy {
  enabled: boolean;
  /** 预留给回复与提示的 tokens；阈值触发水位 = 模型窗口 − reserveTokens */
  reserveTokens: number;
  /** 压缩时保留最近多少 tokens 原文不摘要 */
  keepRecentTokens: number;
  /** 数值来源：用户 Pi 设置 / 平台为 DeepSeek 叠加的默认值 / Pi 默认值；混合时写 settings */
  source: "settings" | "platform-default" | "pi-default";
}

/**
 * Pi 原生压缩事件的结构化投影。
 * start 只有触发原因；end 带摘要、压缩前后 tokens 与摘要用量；aborted/error 表示历史没被替换。
 * 其它 runtime（Claude / Codex）只说一句「上下文已压缩」，没有这段结构化信息。
 */
export interface CompactionEventInfo {
  phase: "start" | "end";
  /** 触发方式：manual 手动、threshold 达到水位、overflow 单次请求超窗被迫压缩 */
  reason?: "manual" | "threshold" | "overflow";
  /** 压缩前上下文 tokens（Pi 实测） */
  tokensBefore?: number;
  /** 压缩后上下文 tokens（Pi 的估算值；历史回放时 Pi 不落这个数，省略而不猜） */
  tokensAfter?: number;
  /** 摘要正文：压缩后模型实际看到的内容 */
  summary?: string;
  /** 生成摘要那一次调用的用量 */
  summaryUsage?: { input?: number; output?: number; total?: number };
  policy?: CompactionPolicy;
  aborted?: boolean;
  error?: string;
  /** 压缩后第一段保留的原文条目（核对用，不展示） */
  firstKeptEntryId?: string;
}

export interface TurnContextBreakdownPart {
  key: "tool" | "system" | "chat" | "reasoning";
  label: string;
  /** 百分比（整数 0–100，各项相加 = 100） */
  percent: number;
  /** 按实测总上下文折算的估算 tokens */
  tokens: number;
}

/** 工具输出再拆一层：按「读代码与搜索 / 改文件 / Git / 测试与构建 / 浏览器 / 其他工具」归类（启发式，按工具名再按命令内容）。 */
export interface TurnContextToolPart {
  key: "read" | "edit" | "git" | "test" | "browser" | "other";
  label: string;
  /** 本类工具调用次数 */
  calls: number;
  /** 占整个上下文的百分比（整数，四舍五入） */
  percent: number;
  /** 按工具输出段折算的估算 tokens */
  tokens: number;
}

export interface TurnContextStats {
  /** 本轮结束时实测上下文总 tokens */
  totalTokens: number;
  /** 模型上下文窗口上限（已知模型或 runtime 直报；未知时省略） */
  windowTokens?: number;
  /** 相对上一轮结束时的上下文增量（可正可负） */
  deltaTokens?: number;
  /** 相对窗口的占用比例（0..1，有 windowTokens 时存在） */
  usageRatio?: number;
  /** 水位状态：≥85% bad，≥70% warn，其余 neutral */
  tone: "neutral" | "warn" | "bad";
  /** 总量来源：reported=runtime 直报 contextTokens，last-request=最近一次请求总输入 */
  source: "reported" | "last-request";
  /** 各部分估算占比（基于本会话截至本轮的事件字符权重，按 totalTokens 归一化） */
  parts: TurnContextBreakdownPart[];
  /** 工具输出占比较高时附带的分类构成（旧消息与占比很低时没有） */
  toolBreakdown?: TurnContextToolPart[];
}

export interface TurnCacheStats {
  /** 折叠行主徽章展示的命中率（第 ≥2 轮测到首调时为首调命中率，否则为本轮整轮命中率） */
  primaryRate: number;
  primaryKind: "first-call" | "turn";
  tone: "ok" | "warn" | "bad" | "neutral";
  /** 折叠行紧凑标签（如「缓存 96.9%」「整轮 83.7%」「缓存 0.0% · 异常」） */
  badgeLabel: string;
  firstCall?: {
    hitRate: number;
    cachedIn: number;
    totalIn: number;
    uncachedIn: number;
    source: string;
  };
  turnTotal?: {
    hitRate: number;
    cachedIn: number;
    totalIn: number;
  };
  warm?: boolean;
  idleMs?: number;
  warmWindowMs?: number;
  prevContextTokens?: number;
  expectedMinHitRate?: number;
  severity: "ok" | "degraded" | "severe" | "skipped";
  skipReason?: string;
  prefixChanged?: boolean;
  prefixChangedFields?: string[];
  summary: string;
  detail: string;
}

/** §7 用量口径 */
export interface UsageRecord {
  usageScope: "session" | "turn" | "request";
  counterMode: "cumulative" | "delta";
  model?: string;
  /** 原始计数字段，保持来源字段名 */
  raw: Record<string, number>;
  /** 统一映射（附口径说明） */
  input?: number;
  cachedInput?: number;
  cacheCreation?: number;
  output?: number;
  reasoningOutput?: number;
  total?: number;
  /** 这次请求（或这一轮最后一次请求）带上的上下文大小：只用来判断缓存冷了之后续跑贵不贵，不参与任何求和 */
  contextTokens?: number;
  /** runtime 直报的模型上下文窗口上限（如 Antigravity usage_update.size、Codex modelContextWindow） */
  contextWindow?: number;
  semantics: string;
  sourceRef: string;
  /** 单请求 ID（只有它存在时 delta 才求和） */
  requestId?: string;
  /** 累计快照可以附带累计请求数（Codex 的 tokenUsage 更新次数） */
  requestCount?: number;
  sampledAt: string;
  occurredAt?: string;
  reliability: "complete" | "partial" | "unknown";
  subagent?: string;
  /**
   * 归档压缩后的合计行：同一会话、同一小时（UTC）、同一模型、同一子 Agent 的单请求 delta 加在一起。
   * 形状仍是一条带 requestId 的 delta 记录（旧版本照样能求和）；calls 是合并的请求数，
   * folded 是被合并记录身份的短指纹，回补时据此丢弃已经计过的请求，避免重复计数。
   */
  aggregate?: { hour: string; calls: number; folded: string[] };
}

export interface UsageSummary {
  coverage: "complete" | "partial" | "unknown";
  semantics: string;
  totals: { input?: number; cachedInput?: number; cacheCreation?: number; output?: number; reasoningOutput?: number; total?: number };
  byModel: Array<{ model: string; input?: number; output?: number; cachedInput?: number; cacheCreation?: number }>;
  requestCount?: number;
  sampledAt?: string;
  sourceRef?: string;
  notes: string[];
  subagentTotals?: { input?: number; output?: number };
}

export interface RateLimitSnapshot {
  identityScopeId: string;
  runtimeKind: RuntimeKind;
  windows: Array<{ label: string; usedPercent: number | null; resetsAt: string | null; windowMinutes?: number | null; group?: string }>;
  plan?: string;
  source: string;
  experimental?: boolean;
  sampledAt: string;
  available: boolean;
  reason?: string;
}

/** runtime 向人类提出的一道题（Claude AskUserQuestion、Codex request_user_input / MCP 表单、Pi 扩展的 select/input）。 */
export interface QuestionOption { label: string; description?: string }
export interface QuestionItem {
  /** 答案的键：同一请求内唯一 */
  id: string;
  header?: string;
  question: string;
  /** 为空 = 纯文本题 */
  options: QuestionOption[];
  multiSelect: boolean;
  /** 除了选项，是否允许自己写（Claude 的「其他」、Codex isOther、纯文本题） */
  allowOther: boolean;
  /** 答案不进入记录、审计与时间线 */
  secret?: boolean;
  /** 可以不答（MCP 表单的非必填字段） */
  optional?: boolean;
  /** 文本题的输入提示（Pi input 的 placeholder 等） */
  placeholder?: string;
  /** 文本题预填 / 多行（Pi editor） */
  prefill?: string;
  multiline?: boolean;
}
/** 题目 id → 所选标签或自填文本（单选长度为 1） */
export type QuestionAnswers = Record<string, string[]>;

export interface ApprovalRequest {
  approvalId: string;
  platformSessionId: string;
  turnNo: number;
  nativeTurnId?: string;
  nativeRequestId: string;
  kind: "command" | "file-change" | "permissions" | "tool" | "question";
  title: string;
  /** kind=question：需要人类选择/填写的问题；答复必须带 answers，且永远单次，不受「本会话全部批准」影响 */
  questions?: QuestionItem[];
  /** 动作与范围（脱敏后） */
  action: string;
  scope: string;
  source: string;
  /** 真人提问要求单独应答。兼容旧记录的显式审批标记。 */
  requiresExplicitApproval?: boolean;
  /** 原生范围提示，平台会话授权由用户的审批选择决定。 */
  runtimeSessionScope?: string;
  /** 参数摘要：答复必须携带，防止跨请求答复 */
  paramsDigest: string;
  createdAt: string;
  /** Absent means wait for a human without automatic expiry. */
  expiresAt?: string;
  bindingRevision: number;
  state: "pending" | "approved" | "denied" | "expired" | "invalidated";
  decidedAt?: string;
  /** Approved automatically under a human "approve all for this session" grant. */
  decidedBy?: "session-grant";
}

/** 服务端保存的新建会话默认配置；空串 = 该项用运行时默认。只在浏览器里没有「最近一次的选择」时兜底。 */
export interface SessionDefaults { model: string; effort: string; permissionMode: string }

/** 新建会话最近一次选择（按运行时）：文件夹、上次 runtime、模型/强度/审批；各端共用一份，localStorage 仅作缓存。 */
export interface RuntimeDraftPref {
  model?: string;
  effort?: string;
  permissionMode?: string;
  explicit?: Partial<Record<"model" | "effort" | "permissionMode", boolean>>;
}

export interface RuntimeNewSessionPreferences {
  version: 1;
  piPermissionPolicyVersion?: 1;
  antigravityPermissionPolicyVersion?: 1;
  lastRuntimeKind?: RuntimeKind;
  lastWorkspace?: string;
  /** 会话区域运行时展示优先级（各设备共用）；缺省时按 DEFAULT_RUNTIME_PRIORITY */
  runtimePriority?: RuntimeKind[];
  /** 已停用的运行时（各设备共用）；缺省或空表示全部启用，至少保留 1 个开启 */
  disabledRuntimes?: RuntimeKind[];
  drafts: Partial<Record<RuntimeKind, RuntimeDraftPref>>;
  updatedAt?: string;
}

export interface QuotaLowPromptPref { off?: boolean; snoozeUntil?: string }

export interface RuntimeSettings {
  codexAutoSelection?: boolean;
  codexSelectionRevision?: number;
  /** 自动部署的开启时间（毫秒）。未设置或 null 时仅手动部署。 */
  autoDeploySince?: number | null;
  /** 新建会话允许的工作目录根 */
  workspaceRoots: string[];
  /** 未配置继承全局根；显式 [] 禁止该运行时创建 */
  workspaceRootsByRuntime?: Partial<Record<RuntimeKind, string[]>>;
  /** 手动新建会话可选的模型（运行时配置里勾选的模型 id）；未配置 = 运行时报告的全部模型 */
  enabledModelsByRuntime?: Partial<Record<RuntimeKind, string[]>>;
  /** 新建会话默认配置（手动在运行时对比表「支持模型」一行里设置）；浏览器里没有最近一次的选择时用它 */
  defaultSessionByRuntime?: Partial<Record<RuntimeKind, SessionDefaults>>;
  /** 新建会话最近一次选择（文件夹、上次 runtime、逐运行时模型/强度/审批），跟随账号保存在服务端，各设备与各线路共用 */
  newSessionPreferences?: RuntimeNewSessionPreferences;
  /**
   * 额度余量 <3% 时发送前的提醒：off = 该运行时永久不再提醒；snoozeUntil = 本周期内（到该窗口重置前）不再提醒。
   * 跟随账号保存在服务端，各设备共用同一份。
   */
  quotaLowPromptByRuntime?: Partial<Record<RuntimeKind, QuotaLowPromptPref>>;
  /**
   * 回复里主动画图（平台表达规范）：off = 该运行时的新会话不再注入规范，已启用的会话下一轮起也不再带。
   * 默认开启；只影响给模型的指引，不影响消息里已有图表的预览。
   */
  presentationPolicyByRuntime?: Partial<Record<RuntimeKind, { off?: boolean }>>;
  /** 历史只读授权：按项目根目录限定（空 = 未授权） */
  /** originators：只列这些创建方的会话（Codex 原生记录的 originator，如 Codex Desktop）；空 = 不限 */
  history: Record<RuntimeKind, { enabled: boolean; roots: string[]; originators?: string[] }>;
  /** 公网（对外域名）控制能力：默认关闭（§8） */
  publicControl: boolean;
  /** 公网历史读取：与控制分别开关 */
  publicHistory: boolean;
  /** 宿主配置的共享账号调用上限（1–8，初始2），同时限制单个profile；项目不能自行提高。 */
  maxRunningPerProfile: number;
  /**
   * 缓存变冷后的长上下文会话改为新开会话接续：enabled 默认开；thresholdTokens 默认 Claude 10 万、其余 20 万。
   * largeContextTokens：缓存还热、但上下文已经很大时，在输入框上方建议新开会话（默认 30 万，≤0 关闭）。
   */
  cacheHandoff?: { enabled?: boolean; thresholdTokens?: number; largeContextTokens?: number };
  updatedAt?: string;
}

export interface DirectoryEntry {
  id: string;
  runtimeKind: RuntimeKind | "pi";
  sourceMode: SourceMode | "pi-task";
  executionMode: ExecutionMode | "contract-governed";
  title: string;
  /** 独立 worktree 的会话：这里是原来选的目录（列表按它分组），实际在 worktree 分支里改 */
  workspace?: string;
  worktreeBranch?: string;
  model?: string;
  status: SessionStatus | string;
  statusReason?: string;
  /** 新建时刻（ISO）：待办页 Agent 卡片按它统计「当日新建」 */
  createdAt?: string;
  /** 归档时刻（ISO）：按它统计「当日归档」；恢复后不再有 */
  archivedAt?: string;
  lastActivityAt?: string;
  /** 最近人工发送或回答问询的时间，不受流式输出影响。 */
  lastUserMessageAt?: string;
  /** 最近已结束轮次的时间；新一轮运行时保留上一轮的结束时间。 */
  lastTurnEndedAt?: string;
  nativeSessionId?: string;
  identityScopeId?: string;
  accountKnown: boolean;
  href: string;
  conflict?: boolean;
  /**
   * 聊天优先（v4.37）的会话阶段，列表在状态标签后用小图标标出：chat = 问答阶段（只读）；
   * build = 能改文件的会话（问答里同意「开始改」后换成的、一开始就能改文件的、老会话都算）。
   */
  stage?: "chat" | "build";
  /** 从待办记录发起的会话：列表用它显示单独的待办图标（记录本身另有接口读取） */
  noteRef?: { noteId: string };
  /** 从推荐任务发起的会话：列表显示聚合待办图标；完整需求只在会话详情里读，目录只带摘要 */
  recommendationRef?: { taskId: string; revision: number; title: string; sourceCount: number };
  pendingApprovals?: number;
  /** 列表等待选择的原因，不下发问题和推荐正文。 */
  waitingChoice?: "question" | "replies";
  /** 与详情胶囊一致，仅统计已完成和全部叶子阶段。没有阶段时省略。 */
  phaseProgress?: { done: number; total: number };
  /** 受管会话的最后一轮（页面据此按「已结束的轮次」算未读） */
  suppressNotification?: boolean;
  /** 当前会话已读游标所用的显示轮次，不含接续前的问答偏移。 */
  silentTurns?: number[];
  /** 结果独立于对话轮次，按服务端毫秒时间与 readAt 合并。 */
  deploymentTimes?: number[];
  deploymentFailure?: { requestId: string; at: string };
  deploymentSuccess?: { requestId: string; at: string };
  /** turnNo 供本会话已读同步；「开始改」接上问答后，连续展示用 displayTurnNo。 */
  latestTurn?: { turnNo: number; displayTurnNo?: number; status: string; queuedAt?: string; startedAt?: string; endedAt?: string };
  /** 受管会话的用途：chat = 用户在「新建运行时会话」里开的普通对话；project = 项目角色会话；probe = 宿主验收资格探针 */
  purpose?: SessionPurpose;
  projectRef?: string;
  comparisonRef?: ComparisonRef;
  roomRef?: { roomId: string; memberId: string };
  /** 最近一次快捷回复的第一条本身是 action（部署 / 归档）；会话列表据此显示标签 */
  quickAction?: QuickActionBadge;
  /** 排队里最早的一条预约发送时间（UTC ISO）；会话列表据此显示「预约」标签 */
  scheduledNext?: string;
  /**
   * 额度（5 小时 / 周窗口）用尽打断了最近一轮、平台已安排在窗口重置后自动续聊：会话列表据此
   * 用「自动续聊 5h23m」替代「被中断」标签。window 是依据的额度窗口，known=false 表示到点只是再试一次。
   */
  quotaResumeNext?: { scheduledFor: string; window: string; known: boolean; mismatch?: { reportedResetAt: string; rechecked: boolean } };
  /** 观察不是实时的受管会话（补读中 / 待核对 / 观察中断 / 部分）：状态可能不是最新，列表与详情都在状态标签这一档显示；实时（live）不带 */
  observation?: string;
  archived?: boolean;
}

export interface StoredQuickReplies {
  eventKey: string;
  replies: Array<{ label: string; text: string; detail?: string; action?: "deploy" | "archive" | "upgrade"; phaseId?: string; sourceModel?: string }>;
  /** 本轮一句话结论（deepseek-flash 异步生成，前端卡片标明「摘要」） */
  headline?: string;
  /** 仅当助手明确提出待拍板/确认事项时存在（宁漏勿误） */
  decision?: string;
  /** 最近一轮带部署结果通知时的结果（失败时前端据此判断是否自动重新部署） */
  deployment?: "success" | "failed";
  /** 部署失败通知里的提交（自动重新部署据此判断提交有没有变化） */
  deploymentSha?: string;
  at: string;
}

export interface StoredTurnSummary {
  eventKey: string;
  turnNo?: number;
  headline: string;
  decision?: string;
  at: string;
}

/** 推荐操作标签：label 用模型给的按钮文字，eventKey 用来确认它仍属于最后一条消息 */
export interface QuickActionBadge {
  action: "deploy" | "archive" | "upgrade";
  label: string;
  eventKey: string;
}

/** compare = 对比组里的通道会话（列表里按组折叠） */
export type SessionPurpose = "chat" | "project" | "probe" | "compare" | "room";

/**
 * 待办记录关联的会话摘要：会话创建时记下 noteRef，待办本身不知道有哪些会话。
 * 待办页据此列出并跳转；一个待办可以关联多个会话。
 */
export interface NoteSessionLink {
  platformSessionId: string;
  runtimeKind: RuntimeKind;
  title: string;
  status: SessionStatus;
  archived: boolean;
  lastActivityAt?: string;
  /** 控制台内的跳转地址（#/rt/<id>） */
  href: string;
}

/* ============================ 对比组 ============================ */

/** 一组最多几条通道 */
export const COMPARE_MAX_LANES = 4;
export interface ComparisonRef { groupId: string; laneNo: number }

export interface ComparisonLane {
  laneNo: number;
  runtimeKind: RuntimeKind;
  model?: string;
  effort?: string;
  permissionMode: PermissionMode;
  /** 已创建的会话；缺失说明创建还没完成（重试会补齐）或失败（见 error） */
  platformSessionId?: string;
  /** 整组预检通过后单条创建失败：记原因，不回滚其他通道 */
  error?: string;
  /** worktree 隔离：通道自己的 worktree 根与会话实际工作目录（原工作目录在仓库子目录时两者不同） */
  worktree?: { path: string; workspace: string };
}

/**
 * 对比组只是一层外壳：每条通道都是普通受管会话，幂等、排队、审批、恢复全部沿用。
 * 隔离两种：read-only = 共用同一工作目录、权限固定为只读；
 * worktree = 工作目录在 git 仓库里时，每条通道一个从同一 commit 切出的 worktree，可用不越出工作区的写权限。
 */
export interface ComparisonGroup {
  groupId: string;
  idempotencyKey: string;
  /** 首条消息的哈希：同一幂等键换了内容重放时拒绝 */
  promptHash: string;
  title: string;
  workspace: string;
  promptPreview: string;
  isolation: "read-only" | "worktree";
  /** worktree 隔离的仓库信息；cleanedAt 之后各通道的 worktree 已删除 */
  worktree?: { repoRoot: string; subdir: string; baseCommit: string; baseBranch?: string; dirtyAtCreate: number; cleanedAt?: string };
  /** 已采用的通道：其改动已应用到原工作目录（只采用一次） */
  adopted?: { laneNo: number; patchHash: string; files: number; at: string; by: string };
  lanes: ComparisonLane[];
  createdAt: string;
  createdBy: string;
  /** 人工结论：选出的通道（null = 都不满意）与备注 */
  verdict?: { laneNo: number | null; note: string; at: string; by: string };
}

/** Frozen requirement and source locators for a recommended iteration. */
export interface RecommendationRef {
  taskId: string; revision: number; title: string; requirement: string;
  sources: Array<{ noteId: string; text: string; inputHash: string; imageIds?: string[] }>;
}
