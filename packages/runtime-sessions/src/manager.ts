import { ACTIVE_RUNTIMES, INTEGRATIONS } from "./platform-capabilities.js";
import {applyA2uiTransaction, compoundTransaction, describeA2uiCatalog, projectA2uiSurfaces} from "./a2ui.js";
import { automaticAccess } from "./access-policy.js";
import { AUTH_CODES, QUOTA_CODES, assistFailure, digestEvents, providerFailure } from "./failure-assist.js";
import { resolvePiProviderUpstream } from "@pi-agent/adapter-pi";
import { LocalPrivacyProxy, PrivacyGuardEngine, type PrivacyProfile, type RegisteredProxyRoute, type TurnPrivacyStats } from "@pi-agent/privacy-guard";
import { presentRounds, visibleBinding } from "./turn-presentation.js";
import {startCapabilityAccess} from './capability-access.js';
import type {CapabilityHttpAccess} from './capability-access.js';
import {capabilityPointerPath} from './mcp-access.js';
import {startSessionCapabilityMcp} from '@pi-agent/capability-gateway';
import type {CapabilityGateway, ExecutionContext, LocalDataRegistry, SessionCapabilityMcp} from '@pi-agent/capability-gateway';
import {startPlatformBrowser, verifyScreenshotReceipt, screenshotReportProblems, type AcceptanceAuthProvider} from "./platform-browser.js";
import {SCREENSHOT_INSTRUCTIONS} from "../../pi-runtime/src/screenshot-policy.mjs";
import { deployInstruction, platformPrompts, previewUrlInstruction } from "./platform-prompts-en.js";
import { generateUiEvidence, buildInjection, stopPreview, allowedPreviewUrl, safeSessionId, FALLBACK_NOTICE, HOST_EVIDENCE_LABEL, PREVIEW_ENV, isUiChange, workspaceChangedFiles, type UiEvidenceResult, type UiPreview } from "../../../scripts/ui-evidence.mjs";
import { webActivity, type WebActivityItem } from "./web-activity.js";
import { chatDraftFor, mwgReadRoots } from "./chat-draft.js";
import { chatModeInstructions, CHAT_PLAN_EXIT_DENIED, platformChecks, platformInjections, type PlatformCheckItem, type PlatformInjectionItem } from "./platform-injection.js";
import { snapshotWorkspace, changedFilesSince, type WorkspaceSnapshot } from "./workspace-evidence.js";
import { attributeBoundary, boundaryChanges, boundaryNotice, snapshotBoundary, type BoundarySnapshot } from "./boundary-watch.js";
import { DESIGN_POLISH_FIX, POLISH_BACKGROUND_MINUTES, designPolishCard, designPolishProblemLines, designPolishReminderBlock, isPolishBudgetReason, isPolishUiFile, polishUnchecked, visualBaselineNote, type DesignPolishCard, type DesignPolishChecker, type DesignPolishResult } from "./design-polish.js";
import { DESIGN_DRIFT_FIX, DESIGN_UI_INTENT, MAX_LEGACY_SHOWN, designContextBlock, designDriftProblemLines, designLegacyLine, designLegacyReminderBlock, designReminderBlock, hasDesignSystem, isDesignUiFile, type DesignDriftChecker, type DesignLegacyChecker, type DesignLegacyFinding } from "./design-drift.js";
import { designSourceRoot, designTargetAppIds, renderDesignAppSection, renderDesignRevisionChange, resolveDesignContext, type DesignContextResolution } from "./design-context.js";
import { designGrantAuditNotice, designGrantPromptBlock, type DesignGrantAuditor, type SessionDesignGrant } from "./design-grants.js";
import { collectDesignChanges, designModesFileOf, setDesignModeOverridesFile, type DesignChangeSet } from "./design-contract.js";
import { designVisualLine, designVisualReminderBlock, type DesignVisualFinding, type DesignVisualReviewer } from "./design-review.js";
import { RUNS_DIRNAME, designCandidateCard, designCandidateNotice, previewRunsOfTurn, type PlatformDesignCandidate, type DesignCandidateChecker } from "./design-candidate.js";
import { beforeAfterFact, extractPlatformScreenshotFact, extractRecentDeployNotice, extractUserConfirmationFact, readProbeStates, READER_PROBE_IDS, type ProbeContext, type ProbeReaders } from "./memory-probes.js";
import { activeRulesOf, composeFeedback, memoryCheckResults, probeIdsOf, refreshActiveRules, type RuleResolver, ENFORCEMENT_PROMPT_MARK, enforcementRule, MAX_ENFORCEMENT_RETRIES, runModelRules, runRules, ruleTitleOf, turnEvidence, unfinishedChainStart, frontendFilesOf, type ActiveRule, type MemoryCheckObservation, type ModelRuleJudge } from "./memory-enforcement.js";
import { platformLookups, type PlatformLookupItem } from "./platform-memory-lookups.js";
import { sessionImageIndex } from "./image-index.js";
import { roundFiles, type RoundFile } from "./round-files.js";
import { PLATFORM_SKILLS_ROOT, preparePlatformPrompt, prependPlatformPreamble, type PlatformSkillInfo } from "./platform-skills.js";
import { planPresentationPolicy } from "./presentation-policy.js";
import { localeInstructions, sessionLocaleOf, type SessionLocale } from "./locale-instructions.js";
import { PlatformSkillSwitches } from "./platform-skill-switches.js";
import { UI_REPORT_FIX, UI_SKILL_ID, uiReportProblems } from "./ui-report-check.js";
import { confirmScopeRules, doneCard, inspectionText, inspectionTrigger, inspectionUpdates, outputPath, progressCard, recentLockRecords, recentRunFiles, scopeCardFromMenu, scopeCardWithRules, startedCard, submitScopeSelection, supersededCard } from "./ui-inspection-card.js";
import { CodexDecisions, type CodexDecisionProvider, type CodexDecisionResult } from "./codex-decision.js";
import { assessUpgradeScope, codexAutoEnabled, codexExecutionLocked, resolveCodex, type CodexChoice, type CodexSelection } from "./codex-selection.js";
import type { PlatformInspection } from "./types.js";
import { DELIVERABLE_FIX, deliverableProblems, type DeliverableFileChecker } from "./deliverable-check.js";
import { evaluationPermission, normalizeEvaluation } from "./evaluation.js";
import type { EvaluationBoundary } from "./evaluation.js";
import { COMPARE_WORKTREE_PERMISSION_MODES, defaultPermissionMode, effectivePermissionMode, fullAccessPermissionMode, permissionOption, permissionOptions, readOnlyPermissionMode } from "./permissions.js";
import { addSessionWorktree, addWorktree, applyPatch, defaultBase, gitWorkspaceInfo, insideRepo, laneDiff, removeSessionWorktree, removeSessionWorktreeIfMerged, removeWorktree, sessionWorktreeBranch, sessionWorktreePath, treeHasPath, worktreePath } from "./worktree.js";
import type { GitWorkspaceInfo, LaneDiff } from "./worktree.js";
import { reapWorkspacePreviews } from "./preview-reaper.js";
import type { PermissionMode } from "./permissions.js";
/**
 * 外部 runtime 会话管理器（V2.8）。
 *
 * 职责：profile 探测与身份分区、幂等的创建/续聊/中断、每会话单写租约、每 profile 并发上限与排队、
 * 审批时效与绑定、事件投影持久化与实时推送、外部写入冲突、重启核对（生命周期方案 A）、
 * 授权历史只读、用量与额度、部署排空。
 *
 * 不做的事：不实现 RuntimeAdapter.start、不写 TaskSession、不宣称合约门禁（runtime-native）。
 */
import { createHash, randomUUID } from "node:crypto";
import { runSmoke, type SmokeOptions, type SmokeOutcome, type UpgradeCheckRecord } from "./upgrade-check.js";
import { EventEmitter } from "node:events";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { assessCacheHandoff, assessLargeContext, buildTranscript, estimateContextTokens, handoffPreamble, handoffTitle, handoffTail, upgradePreamble, type CacheHandoffAssessment, type LargeContextHint } from "./cache-handoff.js";
import { buildTurnCacheStats, CacheMonitor, computePrefixFingerprint, summarizeCacheHealth, type CacheAlertEvent, type CacheHealthSummary, type PrefixFingerprint } from "./cache-monitor.js";
import { buildTurnContextStats } from "./context-stats.js";
import { PiDriver, ProxyHandshakeError } from "./pi.js";
import { PrivacyProxyMonitor, type PrivacyProxyHealth, type ProxyFallback } from "./privacy-proxy-health.js";
import { ClaudeDriver } from "./claude.js";
import { AntigravityDriver, ANTIGRAVITY_IDENTITY_SOURCE, ANTIGRAVITY_IDENTITY_FINGERPRINT } from "./antigravity.js";
import { QoderCnDriver } from "./qodercn.js";
import { CodexDriver, underRoots } from "./codex.js";
import { DriverStageError } from "./driver.js";
import type { ApprovalDecision, DriverApproval, DriverEvent, HistoryItem, HistoryRead, NativeFingerprint, RuntimeDriver, TurnHandle, TurnResult, TurnSink } from "./driver.js";
import { bounded, LIMITS } from "./redact.js";
import { answersSummary, questionsText, validateAnswers } from "./questions.js";
import { nativeTurnUsageReceipt, type NativeTurnUsageReceipt } from "./execution-budget.js";
import { SharedSlots } from "./shared-slots.js";
import type { AdmissionClass, ProjectAdmissionPolicy } from "./shared-slots.js";
import { RuntimeStore } from "./store.js";
import { extractUserContent, isRemediationInput, isUserAuthored, looksLikePlatformActor, originOf, producerOfLegacyActor, PRODUCERS, webUserOrigin, type MessageOrigin, type MessageSegment } from "./message-origin.js";

import type {
  ApprovalRequest, ComparisonGroup, ComparisonLane, ComparisonRef, DirectoryEntry, IdentityScope, NoteSessionLink, OperationRecord, ProjectedEvent, QuickActionBadge, RateLimitSnapshot, StoredQuickReplies, StoredTurnSummary, RuntimeKind, RuntimeProfile,
  CodexSpeed, OutboxMessage, RuntimeSettings, SessionBinding, SessionPurpose, SessionStatus, TurnRecord, UsageRecord, UsageSummary
} from "./types.js";
import { COMPARE_MAX_LANES, REQUIRED_FOR_CREATE, RUNTIME_KINDS, RUNTIME_LABEL } from "./types.js";
import type { PlatformEnforcement } from "./types.js";
import { dailyUsage, summarizeUsage, usageCalls, usageTime } from "./usage.js";

import { AttachmentStore, formatAttachmentBytes, isFileAttachment } from "./attachments.js";
import type { ImageAttachment, MaterializedSessionFile } from "./attachments.js";
import type { ModelInvocationPort } from "@pi-agent/model-port";
import { pendingSessionTitle, SessionTitleWorker } from "./session-title.js";
import { QUOTA_RESUME_MARGIN_MS, QUOTA_RESUME_MAX_STREAK, QUOTA_RESUME_PROMPT, filterQuotaWindowsForModel, isQuotaExpiryWindow, planQuotaResume, stillExhaustedUntil } from "./quota-resume.js";
import { AUTO_REDEPLOY_LIMIT, RETRY_REPLY, canonicalizeQuickActions, isUpgradeConsent, lastAssistantMessage, lastDeploymentOutcome, lastTurnEnd, quotaInterruptedReplies, QuickReplyService, withDeploymentPriority, withPhasePlanGuard } from "./quick-replies.js";
import { turnAssistPort } from "./turn-assist.js";
import type { QuickReplyResult } from "./quick-replies.js";
import { captureConfirmedPlan, previousProposal, repairHistoricalPlan } from "./phase-confirmation.js";
import { PHASE_PLAN_POLICY_VERSION, shouldAttemptPhasePlanCreate, PhasePlanService, applyDeploymentEventToPhasePlan, applyManualPhaseEdit, extractPhaseTurnContext, formatPhasePlanForPrompt, phaseFocus, phasePlanStats, readyToDeployPhases, remainingPhases, settleUndeployablePhases } from "./phase-plan.js";
import type { ManualPhaseEdit, PhasePlanFacts, SessionPhasePlan } from "./phase-plan.js";
import { DIGEST_KEEP, TURN_DIGEST_POLICY_VERSION, TurnDigestService, digestInputHash, digestRootTurn, digestTurnNos, turnDigestInput, turnDigestSource } from "./turn-digest.js";
import type { StoredTurnDigest } from "./turn-digest.js";
import { settleTurnGates, withTurnGate, type TurnGateInput } from "./turn-gates.js";

export const PROJECTION_VERSION = "rt-projection@1";
/** 用户手动触发部署的时间线记录前缀（前端据此把同一部署请求的检测、结果收成一段）。 */
export const DEPLOY_START_MARK = "[pi-agent 部署开始]";
const deployStartKey = (id: string) => `deploy-start-${id.replace(/[^A-Za-z0-9_-]/g, "-")}`.slice(0, 80);
const FOLDER_LIST_MAX = 500;

/** 只认宿主给本轮签发的补送。用户改写后的排队消息会重新标记为 user.send。 */
function isTurnEvidence(origin: MessageOrigin | undefined, id: string, turnNo: number): boolean {
  return origin?.verified === true && origin.kind === "harness" && origin.channel === "in-process" &&
    origin.producer === "harness.ui-evidence" && origin.causedBy === `${id}#${turnNo}`;
}

/** 门禁补齐与额度接续仍归属于原部署修复，不能成为一次新的自动部署。 */
function deploymentOrigin(turns: TurnRecord[], turn: TurnRecord) {
  let root = turns.find(t => t.turnNo === turn.continuationOf) ?? turn;
  while (root.origin?.producer === "harness.quota-resume") {
    const prior = turns[turns.indexOf(root) - 1];
    if (!prior || prior.status !== "interrupted") break;
    root = turns.find(t => t.turnNo === prior.continuationOf && t.turnNo < prior.turnNo) ?? prior;
  }
  return root.origin;
}

/** 修复和截图会折叠到前一轮。只看发起轮及其交付补齐，避免后来的静默任务抹掉普通未读。 */
function silentDisplayTurns(turns: TurnRecord[], visible: TurnRecord[]): number[] | undefined {
  if (!turns.some(t => t.suppressNotification)) return;
  const byNo = new Map(turns.map(t => [t.turnNo, t]));
  const silent: number[] = [];
  for (const round of visible) {
    const executions = round.executionTurnNos ?? [round.turnNo];
    const root = executions[0]!;
    let end = root;
    for (const n of executions) if (byNo.get(n)?.continuationOf === root) end = n;
    if (byNo.get(end)?.suppressNotification) silent.push(round.displayTurnNo ?? round.turnNo);
  }
  return silent;
}

/** 成功与转人工共享幂等键。时间还用作跨设备已读位置，须严格递增。 */
function appendDeploymentResult(b: SessionBinding, requestId: string, failed: boolean) {
  const results = b.deploymentResults ??= [];
  if (results.some(r => r.requestId === requestId)) return;
  const at = new Date(Math.max(Date.now(), (Date.parse(results.at(-1)?.at ?? "") || 0) + 1)).toISOString();
  results.push({ requestId, at, ...(failed ? { failed: true } : {}) });
  return at;
}

/** 设计轮次日志的一行（宿主写到 <诊断目录>/design-turns/<日期>.jsonl）。context = 轮前载入设计规范；gate = 回合结束的一道设计检查。 */
export type DesignJournalRow =
  | { at: string; session: string; turnNo: number; kind: "context"; mode: "full" | "reminder"; apps: Array<{ appId: string; revision: string | null }> }
  | { at: string; session: string; turnNo: number; kind: "gate"; id: string; state: string; summary?: string; attempts?: number };

export interface FolderListing {
  /** null：列出的是允许的根本身 */
  path: string | null;
  /** 上一级仍在允许范围内时给出；否则回到根列表 */
  parent: string | null;
  roots: string[];
  entries: Array<{ name: string; path: string }>;
  truncated: boolean;
}

/** 给人看的工作目录：独立 worktree 的会话显示原来选的目录（仓库根 + 子目录），而不是 .pi-worktrees/<会话> */
export function sessionDisplayWorkspace(b: Pick<SessionBinding, "workspace" | "worktree">): string {
  return b.worktree ? (b.worktree.subdir ? join(b.worktree.repoRoot, b.worktree.subdir) : b.worktree.repoRoot) : b.workspace;
}

/** 聊天优先（v4.37）的会话阶段只有两种：问答会话 = chat；其余（开始改之后、一开始就能改文件、老会话）一律 build */
export function sessionStage(b: Pick<SessionBinding, "mode">): "chat" | "build" {
  return b.mode === "chat" ? "chat" : "build";
}

export class RuntimeError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 503, readonly code: string, readonly details?: Record<string, unknown>) { super(message); }
}

/**
 * 输入来源（V3.2）：内部调用方显式给出（originOf(登记的 producer)）；没给的一律按用户入口认定。
 * 平台内部发送者没带登记的来源时直接拒绝，避免新的自动消息又被记成用户。
 */
function inputOrigin(given: MessageOrigin | undefined, actor: string): MessageOrigin {
  if (given) {
    if (given.channel === "legacy" || !Object.hasOwn(PRODUCERS, given.producer)) throw new RuntimeError(`未登记的消息来源 ${given.producer}`, 409, "RT_INTERNAL");
    return given;
  }
  if (looksLikePlatformActor(actor)) throw new RuntimeError(`平台发送者 ${actor} 没有登记消息来源`, 409, "RT_INTERNAL");
  return webUserOrigin(actor);
}
/** 同一个幂等键不能被不同来源复用（旧操作没有来源记录时不比较） */
function sameOriginOrThrow(existing: OperationRecord, origin: MessageOrigin): void {
  if (existing.origin && (existing.origin.producer !== origin.producer || existing.origin.kind !== origin.kind)) throw new RuntimeError("idempotencyKey 已被另一来源使用", 409, "RT_CONFLICT");
}
const originFields = (origin: MessageOrigin, segments?: MessageSegment[]) => ({ origin, ...(segments?.length ? { segments } : {}) });
/** 检查补救条目仍以发送者字符串标识：按登记表换成来源，没登记的直接报错 */
function enforcementOrigin(actor: string, causedBy: string): MessageOrigin {
  const producer = producerOfLegacyActor(actor);
  if (!producer) throw new RuntimeError(`检查补救发送者 ${actor} 没有登记消息来源`, 409, "RT_INTERNAL");
  return originOf(producer, { causedBy });
}

export interface ManagerOptions {
  /** Supplied only by the host. Test and preview managers never read host credentials. */
  codexDecision?: CodexDecisionProvider;
  linkProvider?: import("./link-download.js").LinkProvider;
  dataDir: string;
  /** Host-owned admission directory shared by managers for the same account scope. */
  sharedSlotsDir?: string;
  drivers?: Partial<Record<RuntimeKind, RuntimeDriver>>;
  /** 仅供提问使用，人工权限审批始终不设期限。 */
  questionTtlMs?: number;
  /** 测试：不在构造时自动核对 */
  skipRecovery?: boolean;
  historyCacheMs?: number;
  /** 测试：替换会话 worktree 的检出（默认 git worktree add），用来控制检出何时完成 */
  addSessionWorktree?: (repoRoot: string, path: string, branch: string, commit: string) => Promise<void>;
  /** Platform metadata completion; production wires an isolated no-tools model port. */
  titlePort?: ModelInvocationPort;
  /**
   * 平台级技能：展开用户写的 `/技能名`，并在会话首轮补一份技能目录。生产装配处（apps/web/src/main.ts）开启；
   * 不传时提示词原样交给驱动，所有只关心提示词本身的测试与脚本不受影响。root 默认是仓库的 skills/platform。
   */
  /** 平台 revision 表目录（<数据目录>/ui-refinement/design-revisions）。不给就只注入规范入口，不声称知道生效版本。 */
  designRevisionsRoot?: string;
  /** switchesFile：技能开关存盘位置；不给就没有开关（全部启用） */
  platformSkills?: { root?: string; switchesFile?: string };
  /** 卡住看门狗阈值（测试用毫秒注入；不传就是 2/5/10 分钟提醒、20 分钟自动中止） */
  stallGuard?: { shellMs?: number[]; browserMs?: number[]; abortMs?: number; tickMs?: number };
  /** 认证失败后首次自动补一次在线认证的延迟（测试用毫秒注入；不传就是 5 秒） */
  authAutoVerifyDelayMs?: number;
  /** 首次自动复核仍未恢复后的低频复核间隔（测试用毫秒注入；不传就是 2 分钟） */
  authAutoVerifyRetryMs?: number;
  /** 检查 runtime 二进制是否升级的间隔（测试用毫秒注入；不传就是 60 秒） */
  binaryWatchMs?: number;
  /** 测试：自检的重试间隔、冒烟执行器与要自检的 runtime */
  upgradeCheck?: { retryMs?: number; kinds?: RuntimeKind[]; smoke?: (driver: RuntimeDriver, opts: SmokeOptions) => Promise<SmokeOutcome>; smokeOptions?: SmokeOptions };
  /** 当前部署代码版本（用于缓存监控区分同版本飘移与跨版本发版变更） */
  platformSha?: string;
  /** Antigravity 数据目录覆盖（测试用） */
  antigravityDataDir?: string;
  /** Codex 数据目录覆盖（测试用） */
  codexHome?: string;
  /** 缓存监控触发异常时的回调 */
  onCacheAlert?: (event: CacheAlertEvent) => void;
  /** 可逆隐私脱敏引擎（生产装配注入；不传时测试与脚本默认不改动提示词） */
  privacy?: {
    engine: PrivacyGuardEngine;
    /** Pi 配置源目录（用于解析上游 baseUrl 与宿主机凭据） */
    piSourceAgentDir?: string;
    /** 可选复用外部已启动的 LocalPrivacyProxy */
    proxy?: LocalPrivacyProxy;
  };
}

interface StallEntry {
  key: string; name: string; input: string; startedAt: number;
  /** 最近一次看到新输出的时刻；没回传过输出就等于 startedAt */
  lastActiveAt: number;
  /** 命令自己声明的静默等待（sleep N），不计入卡住时长 */
  waitMs: number;
  sawOutput: boolean; lastOutput: string; turnNo?: number;
  /** 登记时事件在会话里的序号：之后才出现的助手消息说明这个工具已经返回 */
  seq: number;
  alerted: Set<number>; aborted: boolean;
  /** 会话在等审批 / 提问时暂停计时，记下暂停的起点 */
  pausedAt?: number;
}
interface Running {
  turnNo: number;
  operationId: string;
  handle?: TurnHandle;
  stopRequested?: boolean;
  approvals: Set<string>;
  closeBrowser?:()=>Promise<void>;
  /** 本轮注入的环境变量对象（预览地址就绪后同步更新，供后续进程 / 验证读取） */
  env?: Record<string, string>;
  /** 把宿主分配的会话预览地址登记到 platform_browser 白名单（仅新增条目） */
  registerPreviewUrl?: (url: string) => void;
  privacy?: {
    trackerKey: string;
    scope: "full-proxy" | "app-io";
    profile: PrivacyProfile;
    route?: RegisteredProxyRoute;
    fallback?: ProxyFallback;
    reportProxy?: ReturnType<PrivacyProxyMonitor["begin"]>;
  };
  cacheProbe?: {
    turnStartedAtMs: number;
    prevTurnEndedAtMs?: number;
    prevContextTokens?: number;
    prevModel?: string;
    prevPrefix?: PrefixFingerprint;
    prefix: PrefixFingerprint;
    beforeUsageCount: number;
    codexBefore?: { input: number; cachedInput: number };
  };
}

interface PendingApproval { resolve: (d: ApprovalDecision) => void; timer?: NodeJS.Timeout }

export interface CreateInput {
  codexChoice?: CodexChoice;
  /** Internal only. An upgrade has already been resolved before the handoff prefix is attached. */
  resolvedSelection?: CodexSelection;
  upgradeInputHash?: string;
  capabilityGateway?: boolean;
  recordSourceRefs?: import("./types.js").EntryRef[];
  scheduledFor?: string;
  browserProfileId?: string;
  attachmentIds?: string[];
  idempotencyKey: string;
  runtimeKind: RuntimeKind;
  workspace: string;
  prompt: string;
  /** 内部：首条消息的来源（接口不接受，见 message-origin.ts） */
  origin?: MessageOrigin;
  segments?: MessageSegment[];
  model?: string;
  /** 推理强度：必须是所选模型（不选则 runtime 默认模型）报告支持的值 */
  effort?: string;
  speed?: CodexSpeed;
  title?: string;
  permissionMode?: PermissionMode;
  /** 内部：create 在收回只读档前提取，不从 API 透传。 */
  chatApprovalsReviewer?: "user" | "auto_review";
  /** 确认页看到的 profile 版本（checkedAt）：之后重新探测过则要求重新确认 */
  confirmedProfileVersion: string;
  /** V3.0：项目任务的角色（AgentDefinition v2 渲染的角色指令）与项目引用 */
  role?: { definitionRef: string; templateVersion: string; instructions: string };
  projectRef?: string;
  admissionClass?: AdmissionClass;
  /** Internal project job policy; public chat route does not accept this field. */
  evaluation?: EvaluationBoundary;
  evaluationPolicyHash?: string;
  /** 对比组内部创建通道时设置（接口不直接接受） */
  comparisonRef?: ComparisonRef;
  roomRef?: { roomId: string; memberId: string };
  /** 从待办记录发起的会话：关联的那条记录 id */
  noteRef?: { noteId: string };
  platformSkillsExclude?: string[];
  recommendationRef?: import("./types.js").RecommendationRef;
  /** 发起这次创建的界面语言（服务端按 cookie 认定）；en 记在会话上，中文不写 */
  locale?: SessionLocale;
  deferFirstTurn?: boolean;
  /** 路由入口用：当前正在部署排空时，自动改为只建会话、首条消息进排队（不启动原生执行）。 */
  deferWhenDraining?: boolean;
  /** 在会话自己的 git worktree 里改（从 main 切出）；只用于普通单会话 */
  worktree?: boolean;
  /** 问答会话（v4.37）：不建 worktree、权限固定为只读档；需要改文件时由 upgradeSession 换成能改文件的会话 */
  mode?: "chat";
  /** 平台元素改造：问答只读，开始改时必须检出独立工作区。 */
  elementRemodel?: true;
  /** 平台内部会话：不进会话列表（接口不接受这个字段，只由平台自己发起） */
  internal?: true;
  /** 内部：缓存变冷后从旧会话接续（handoffSession 设置，接口不接受）：接管旧会话的 worktree，并记下来源 */
  handoff?: { from: NonNullable<NonNullable<SessionBinding["handoff"]>["from"]>; at: string; reason: NonNullable<NonNullable<SessionBinding["handoff"]>["reason"]>; idleMs?: number; contextTokens?: number; adoptWorktree?: SessionBinding["worktree"]; phasePlan?: SessionPhasePlan; approvalGrant?: SessionBinding["approvalGrant"] };
  /** 内部：允许创建已停用 runtime（仅用于从已有单聊拉群时保留原单聊成员，接口不直接接受） */
  allowDisabledRuntime?: boolean;
}

interface LocalDataGrant { id: string; label: string }

export interface SessionView {
  codexSelectionSettings?: { codexAutoSelection: boolean; codexSelectionRevision: number };
  localDataGrants?: LocalDataGrant[];
  session: SessionBinding;
  readOnly: boolean;
  readOnlyReason?: string;
  usage: UsageSummary;
  approvals: ApprovalRequest[];
  /** 可变体检卡不受最新消息分页窗口限制。只包含展示字段。 */
  inspectionUpdates?: ProjectedEvent[];
  rateLimit?: RateLimitSnapshot & { stale: boolean };
  profile?: Pick<RuntimeProfile, "profileId" | "state" | "binaryVersion" | "sdkVersion" | "permissions" | "hostLabel">;
  /** 续聊时可选的推理强度（本会话模型报告的） */
  effortOptions?: { efforts: string[]; defaultEffort?: string };
  supportsFast?: boolean;
  permissionOptions?: import("./permissions.js").PermissionOption[];
  /** 在本机终端里继续这个原生会话的命令（P1：Desktop 打开的替代；平台会把它识别为外部写入） */
  resumeCommand?: string;
  queuePosition?: number;
  /** 上下文已经很大（默认 ≥30 万）：输入框上方建议新开会话接着做 */
  largeContext?: LargeContextHint;
  notes: string[];
  executionNotice: string;
  /** 本会话的界面改动授权（确认高保真稿时绑定的设计合同）；没有就不给。 */
  designGrants?: SessionDesignGrant[];
}

export interface ComparisonInput {
  idempotencyKey: string;
  workspace: string;
  prompt: string;
  lanes: Array<{ runtimeKind: RuntimeKind; model?: string; effort?: string; permissionMode?: PermissionMode }>;
  /** 确认页看到的各运行时 profile 版本（checkedAt） */
  confirmedProfileVersions: Partial<Record<RuntimeKind, string>>;
  /** read-only（默认）或 worktree（工作目录须在有 commit 的 git 仓库里） */
  isolation?: "read-only" | "worktree";
  /** worktree：确认页看到的 base commit；之后 HEAD 变了要求重新确认 */
  confirmedBaseCommit?: string;
}

/** 新建对比前查看工作目录：是不是 git 仓库、base commit、未提交改动数、worktree 能否放在允许根内 */
export interface ComparisonWorkspaceInfo {
  workspace: string;
  git?: GitWorkspaceInfo & { worktreeRoot: string; worktreeAllowed: boolean };
}

/** L3：一条通道相对 base 的代码改动（补丁过长时截断，采用时仍用完整补丁） */
export interface ComparisonLaneDiff extends Omit<LaneDiff, "patch"> {
  laneNo: number;
  patch: string;
  truncated?: { originalChars: number };
}
const DIFF_PATCH_MAX = 400_000;

/** 对比页的一列：会话状态、可比较的指标（L1）与最终回复（L2） */
export interface ComparisonLaneView extends ComparisonLane {
  localDataGrants?: LocalDataGrant[];
  session?: Pick<SessionBinding, "platformSessionId" | "status" | "statusReason" | "requestedModel" | "effectiveModel" | "requestedEffort" | "effectiveEffort" | "permissionLabel" | "archived" | "bindingRevision" | "conflict" | "nativeSessionId" | "approvalGrant">;
  queuePosition?: number;
  approvals: ApprovalRequest[];
  metrics: {
    turns: number;
    latestTurn?: { turnNo: number; status: TurnRecord["status"]; startedAt?: string; endedAt?: string; durationMs?: number };
    /** 已结束各轮的耗时之和（缺开始或结束时间的轮次不计） */
    totalDurationMs?: number;
    toolCalls: number;
    toolFailures: number;
    errors: number;
    usage: UsageSummary["totals"];
    usageCoverage: UsageSummary["coverage"];
  };
  /** 最新一轮里最后一条主 Agent 回复；生成中为 partial */
  answer?: { text: string; seq: number; turnNo?: number; partial: boolean; truncated?: { originalChars: number } };
}

export interface ComparisonView {
  group: ComparisonGroup;
  lanes: ComparisonLaneView[];
  /** 全部通道都已不在运行（含失败/中断） */
  settled: boolean;
  notes: string[];
}

const ACTIVE: SessionStatus[] = ["creating", "running", "waiting-input", "stopping"];
/** 会话 worktree 后台检出期间的状态说明；检出完成后换回「提交中」 */
const PREPARING_WORKTREE = "正在准备工作目录";
/** 排队消息上限：条数与单条长度（与续聊一致） */
export const OUTBOX_LIMITS = { count: 20, prompt: 100_000 };
const OUTBOX_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** 出队时校验内容没被并发修改：只比较会发出去的部分 */
function outboxDigest(m: OutboxMessage): string {
  return createHash("sha256").update(JSON.stringify({ codexChoice: m.codexChoice, prompt: m.prompt, images: (m.attachments ?? []).map(a => a.attachmentId), effort: m.effort ?? null, speed: m.speed ?? null, scheduledFor: m.scheduledFor ?? null })).digest("hex");
}

/** 会话用途：项目角色会话带 projectRef/role；验收资格探针目前只能从工作目录识别（.evaluation-qualification/<id>） */
export function sessionPurpose(b: Pick<SessionBinding, "projectRef" | "role" | "workspace" | "comparisonRef" | "roomRef">): SessionPurpose {
  if (b.roomRef) return "room";
  if (b.projectRef || b.role) return "project";
  if (b.comparisonRef) return "compare";
  if (/[\\/]\.evaluation-qualification[\\/]/.test(b.workspace)) return "probe";
  return "chat";
}

/**
 * 首条消息开头的待办引用块：「引用待办记录（记于 2026-10-19 09:35）：」+ 「> 正文」。
 * 从待办发起对话时由待办页写入（见 apps/web/public/notes.js:noteConversationPrompt），用于把丢掉的 noteRef 反查回来。
 */
const SESSION_NOTE_QUOTE = /^引用待办记录（记于 ([^）\n]+)）：\n\n/;
function sessionNoteQuote(events: ProjectedEvent[], promptPreview?: string): { stamp: string; line: string } | null {
  const text = events.find((e) => e.kind === "message" && e.role === "user" && e.text)?.text ?? promptPreview ?? "";
  const head = SESSION_NOTE_QUOTE.exec(text);
  if (!head) return null;
  const line = text.slice(head[0].length).split("\n").map((l) => l.replace(/^>\s?/, "")).find((l) => l.trim());
  return line ? { stamp: head[1]!.trim(), line: line.trim() } : null;
}
export type NoteRefQuery = { stamp: string; line: string };
type NoteRefRepair = { platformSessionId: string; noteId: string };

/**
 * 与 RuntimeSessionManager.backfillNoteRefs 同实现，但不发事件：给维护脚本直接对一个 RuntimeStore 用
 * （scripts/repair-session-note-refs.ts：改历史数据；dryRun 只看会补哪些；includeArchived 连已归档会话一起看，
 * 只给人工点名的修复用 —— 已归档会话补上关联后，下次启动对账会按「归档即完成」把那条待办标完成）。
 */
export function backfillSessionNoteRefs(store: RuntimeStore, lookup: (quote: NoteRefQuery) => string | null, opts: { only?: string; dryRun?: boolean; includeArchived?: boolean } = {}): { repaired: NoteRefRepair[]; unresolved: string[] } {
  const repaired: NoteRefRepair[] = [], unresolved: string[] = [];
  for (const b of store.allBindings()) {
    if (opts.only && b.platformSessionId !== opts.only) continue;
    if ((b.archived && !opts.includeArchived) || b.noteRef?.noteId || b.recommendationRef || b.roomRef || b.comparisonRef || b.projectRef || b.role) continue;
    const quote = sessionNoteQuote(store.events(b.platformSessionId), b.turns[0]?.promptPreview);
    if (!quote) continue;
    let noteId: string | null = null;
    try { noteId = lookup(quote); } catch (e) { store.audit({ type: "note-ref-backfill", platformSessionId: b.platformSessionId, ok: false, error: bounded((e as Error).message, 200).text }); }
    if (!noteId) { unresolved.push(b.platformSessionId); continue; }
    if (!opts.dryRun) {
      try {
        store.updateBinding(b.platformSessionId, (x) => { if (!x.noteRef && !x.recommendationRef) x.noteRef = { noteId: noteId! }; });
        store.audit({ type: "note-ref-backfill", platformSessionId: b.platformSessionId, noteId });
      } catch { unresolved.push(b.platformSessionId); continue; }
    }
    repaired.push({ platformSessionId: b.platformSessionId, noteId });
  }
  return { repaired, unresolved };
}

/** 结构化错误码：认证 / 额度（Codex codexErrorInfo、Claude assistant error） */
const QUOTA_FAILURE = /usage limit|rate limit|session limit|hit your (?:\w+ )?limit|quota|out of credits|额度/i;
/**
 * 额度用尽后只能靠人升级 / 充值才能恢复的运行时：本轮照常记「被中断」并提示升级 / 充值，
 * 但不排自动续聊——qoder 的套餐窗口要到期才重置（可能一个月），等它没意义，只会让人以为平台会自己续上。
 */
const QUOTA_MANUAL_TOPUP: ReadonlySet<string> = new Set(["qodercn"]);
/** runtime 报告的认证失败（令牌过期、未登录、被拒） */
const AUTH_FAILURE = /\b401\b|authenticat|oauth|access token|not logged in|log ?in required|re-?authenticate|invalid api key|unauthori[sz]ed/i;
const RATE_STALE_MS = 15 * 60_000;
/**
 * 卡住看门狗：单个工具连续运行时到阈值就提醒，到 abortMs 自动中止这一轮（可在会话里关掉）。
 * platform_browser 的等待里包含真人操作，门槛放宽到 5 分钟起步。
 */
const STALL_GUARD = { shellMs: [120_000, 300_000, 600_000], browserMs: [300_000, 600_000, 900_000], abortMs: 1_200_000, tickMs: 5_000 };
const STALL_BROWSER = /^(?:platform_browser|platform_browser\.browser|mcp__platform_browser__browser|mcp_platform_browser(?:_[0-9a-f]+)?_browser|browser)$/i;
/**
 * 不登记计时的工具：等真人回答的提问，以及子 Agent 容器（它的耗时是内部工具之和，内部工具各自计时）。
 * 等审批 / 提问期间其余工具的计时另外暂停，见 sweepStalls。
 */
const STALL_EXEMPT = /^(?:AskUserQuestion|request_user_input|Agent|Task)$/;
/** 明确还在跑的状态；空或未知状态的非 partial 事件按已结束处理（Codex 的 webSearch 状态恒为空串）。 */
const TOOL_IN_FLIGHT = /^(?:pending|inProgress|in_progress|running)$/i;
function stallMinutes(ms: number): number { return Math.max(1, Math.round(ms / 60_000)); }
/** 工具入参的展示形态：runtime 把入参序列化成 JSON，提醒里只该看到命令本身。 */
function stallCommand(raw: string): string {
  try { const v = JSON.parse(raw) as unknown; if (v && typeof v === "object" && typeof (v as { command?: unknown }).command === "string") return (v as { command: string }).command; } catch { /* 不是 JSON：原样使用 */ }
  return raw;
}
function stallInputLabel(raw: string): string { return bounded(stallCommand(raw), 90).text.replace(/\s+/g, " "); }
/**
 * 命令自己声明的静默等待：开头连续的 `sleep N`（可带 s/m/h，以 ; 或 && 衔接）本来就不会有输出，
 * 这段时间不算卡住。只认命令开头，后面的检查命令仍然按静默时长计。
 */
function declaredWaitMs(command: string): number {
  let total = 0, rest = command.trim();
  for (;;) {
    const m = /^sleep\s+(\d+(?:\.\d+)?)([smh]?)\s*(?:;|&&|$)\s*/.exec(rest);
    if (!m) break;
    total += Number(m[1]) * ({ "": 1, s: 1, m: 60, h: 3600 }[m[2]!] ?? 1) * 1000;
    rest = rest.slice(m[0].length);
  }
  return total;
}
/** 工具自己声明的等待：bash 开头的 sleep，或 bash_output 的 wait_seconds（等后台任务结束，期间没有输出是正常的）。 */
function declaredWaitFor(name: string, raw: string): number {
  if (name === "bash_output") {
    try { const v = (JSON.parse(raw) as { wait_seconds?: unknown }).wait_seconds; return typeof v === "number" && v > 0 ? v * 1000 : 0; } catch { return 0; }
  }
  return declaredWaitMs(stallCommand(raw));
}
/**
 * 提醒只陈述事实和下一步（时长与命令就是证据），不猜原因。
 * quietMs 是「多久没有新输出」：runtime 回传过输出（Pi）就按静默时长报，没回传过就只能按总时长报。
 */
function stallNotice(name: string, input: string, markMs: number, abortMs: number, kind: "quiet" | "running" | "overdue"): string {
  const what = kind === "quiet" ? `已 ${stallMinutes(markMs)} 分钟没有新输出` : kind === "overdue" ? `已超出命令里写明的等待时间 ${stallMinutes(markMs)} 分钟仍未结束` : `已运行 ${stallMinutes(markMs)} 分钟`;
  const head = `${name} ${what}${input ? `：${input}` : ""}。`;
  if (markMs < abortMs && abortMs - markMs <= 300_000) return `${head}还在跑就继续等；卡住了可以点停止，${stallMinutes(abortMs - markMs)} 分钟后会自动中止（可在「授权」入口关掉自动中止）。`;
  if (markMs >= 600_000) return `${head}建议停止这一轮，把范围改小再重跑。`;
  return `${head}还在跑就继续等；卡住了可以点停止，或把命令范围改小。`;
}
/**
 * 自动额度刷新走 stale-while-revalidate：快照超过 60 秒就在后台单飞刷新，但请求立即返回现有快照。
 * Claude 的原生额度查询会启动一次 Agent SDK，稳定耗时 3–4 秒；15 秒一次的自动轮询不能等它。
 */
const RATE_AUTO_REFRESH_MS = 60_000;
/** 自动刷新失败或快照过期后的最小重试间隔，避免每次轮询都启动原生查询。 */
const RATE_AUTO_RETRY_MS = 30_000;
/**
 * 真实调用报认证失败后首次自动补一次在线认证的延迟：等本轮原生进程收尾，也给瞬时令牌刷新留出时间。
 * 首次未通过时转入低频复核（AUTH_AUTO_VERIFY_RETRY_MS），只认在线认证证据（Claude/Antigravity 的 authVerified），
 * 没通过就保留「待登录」，不降级成启动失败。
 */
const AUTH_AUTO_VERIFY_DELAY_MS = 5_000;
const AUTH_AUTO_VERIFY_RETRY_MS = 120_000;
const BINARY_WATCH_MS = 60_000;
/** 版本变了就自动冒烟自检的 runtime（目前只有跟随桌面 App 悄悄升级的 Codex） */
const UPGRADE_CHECK_KINDS = ACTIVE_RUNTIMES.filter(kind => INTEGRATIONS[kind].autoSmoke);
/** 自检没通过或没能完成时，隔多久自动再试一次 */
const UPGRADE_CHECK_RETRY_MS = 5 * 60_000;

type SampledRateLimit = Omit<RateLimitSnapshot, "identityScopeId" | "runtimeKind">;

/**
 * 运行中采样的单窗口与已有快照合并：同名窗口更新，其余保留。
 * Claude 的 rate_limit_event 常常只带窗口类型和重置时间、不带 utilization；
 * 这时同一窗口（上次的重置时间还没到）已知的已用比例要保留，不能被 null 覆盖成「?」。
 * 没带任何比例的采样也不刷新 sampledAt / source，好让定时额度查询照常补上真实数值。
 */
export function mergeSampledRateLimit(prev: SampledRateLimit | undefined, s: SampledRateLimit, now = Date.now()): SampledRateLimit {
  const windows = [...(prev?.windows ?? [])];
  for (const w of s.windows) {
    const i = windows.findIndex((x) => x.label === w.label && x.group === w.group);
    const old = i >= 0 ? windows[i]! : undefined;
    const sameWindow = old?.usedPercent != null && Date.parse(old.resetsAt ?? "") > now;
    const merged = w.usedPercent == null && sameWindow ? { ...w, usedPercent: old!.usedPercent, ...(old!.windowMinutes != null && w.windowMinutes == null ? { windowMinutes: old!.windowMinutes } : {}) } : w;
    if (i >= 0) windows[i] = merged; else windows.push(merged);
  }
  const informative = !prev || s.windows.some((w) => w.usedPercent != null);
  const { reason: _prevReason, ...base } = prev ?? ({} as Partial<SampledRateLimit>);
  return {
    ...base, ...s, windows,
    ...(informative ? {} : { sampledAt: prev!.sampledAt, source: prev!.source, ...(prev!.experimental !== undefined ? { experimental: prev!.experimental } : {}) })
  } as SampledRateLimit;
}

export type HostUiEvidenceRunner = (options: {
  root: string;
  sessionId: string;
  changedFiles: string[];
  preview?: UiPreview;
  keepPreview?: boolean;
  previewDisabled?: boolean;
  providePreviewOnNone?: boolean;
}) => Promise<UiEvidenceResult>;

interface UiEvidenceState { turnNo: number; since: number; status: "running" | "failed" | "done"; promise?: Promise<void>; result?: UiEvidenceResult; files: string[]; }

export class RuntimeSessionManager extends EventEmitter {
  private readonly codexDecisions: CodexDecisions;
  private capabilityGateway?: ()=>CapabilityGateway;
  /** 会话级 HTTP 端点：一个会话一个地址 + 稳定令牌，能进子进程 env；回合身份由 setTurn 切换。 */
  private capabilityHttp = new Map<string, SessionCapabilityMcp>();
  /** Host-owned collection and operation grants. Never carried to another session or across a restart. */
  private localDataGrants = new Map<string, Map<string, LocalDataGrant>>();
  private localData?: LocalDataRegistry;
  setCapabilityGateway(gateway:CapabilityGateway|(()=>CapabilityGateway), localData?:LocalDataRegistry):void {this.localDataGrants.clear();this.localData=localData;this.capabilityGateway=typeof gateway==='function'?gateway:()=>gateway;}
  private recordAccessProvider?: (binding: SessionBinding, turnId: string) => {contextFile:string;clientPath:string}|undefined;
  setRecordAccessProvider(provider: (binding:SessionBinding,turnId:string)=>{contextFile:string;clientPath:string}|undefined): void {this.recordAccessProvider=provider;}
  private acceptanceAuthProvider?: AcceptanceAuthProvider;
  /** 验收浏览器登录：宿主进程内签发短期令牌，只写进平台浏览器的 Cookie，不经过模型。 */
  setAcceptanceAuthProvider(provider: AcceptanceAuthProvider): void {this.acceptanceAuthProvider=provider;}

  readonly store: RuntimeStore;
  readonly drivers: Record<RuntimeKind, RuntimeDriver>;
  private readonly sharedSlots: SharedSlots;
  private projectAdmissionSource?: (projectId: string) => ProjectAdmissionPolicy | undefined;
  private readonly slotOwner = randomUUID();
  private slotTimer?: NodeJS.Timeout;
  private sharedReconciliation?: Promise<void>;
  private slotFacts = new Map<string, { scope: string; outcome: "completed" | "not-executed"; sourceRef: string }>();
  private usageFacts = new Map<string, { scope: string; receipt: NativeTurnUsageReceipt }>();
  private queueRetirements = new Map<string, { scope: string; sourceRef: string }>();
  private running = new Map<string, Running>();
  private dispatches = new Set<Promise<void>>();
  private archiveReclaimer?: (id: string) => Promise<boolean>;
  setArchiveReclaimer(reclaim: (id: string) => Promise<boolean>) { this.archiveReclaimer = reclaim; }
  private worktreeCleanups = new Map<string, Promise<SessionBinding>>();
  private pending = new Map<string, PendingApproval>();
  private draining = false;
  private finishQueuedOnDrain = false;
  private shuttingDown = false;
  /** 一轮刚结束、原生指纹还没刷新的会话：此时续聊会把自己这轮的写入误判为外部写入，排队消息等指纹刷新后再发 */
  private fingerprintPending = new Set<string>();
  private continuationTimers = new Map<string, NodeJS.Timeout>();
  private continuationFinalizers = new Map<string, { turnNo: number; stopRequested: boolean }>();
  private continuationFinalizing = new Set<string>();
  /** 强约束自动反馈：上一次发出反馈的那一轮与已重试次数（人发新消息后轮号对不上，自然清零） */
  private enforcement = new Map<string, { turnNo: number; attempt: number; since: number }>();
  /** 「界面打磨」交付检查的补救进度（与记忆强约束分开计数，同样最多 MAX_ENFORCEMENT_RETRIES 次） */
  private uiReportEnforcement = new Map<string, { turnNo: number; attempt: number; since: number }>();
  /** 交付物可达性检查的补救进度（同样最多 MAX_ENFORCEMENT_RETRIES 次；不在时间线给用户加提示） */
  private deliverableEnforcement = new Map<string, { turnNo: number; attempt: number; since: number }>();
  private deliverableChecker: DeliverableFileChecker | undefined;
  setDeliverableChecker(fn: DeliverableFileChecker | undefined): void { this.deliverableChecker = fn; }
  // 设计漂移守护：棘轮由 web 层注入（宿主自己的脚本）；没注入就整套不启用。baselines = 回合开始的工作区快照；touched = 上一轮改过界面文件的会话（下一轮再注入一次规范入口）
  private designDriftChecker: DesignDriftChecker | undefined;
  setDesignDriftChecker(fn: DesignDriftChecker | undefined): void { this.designDriftChecker = fn; }
  private designBaselines = new Map<string, Map<number, WorkspaceSnapshot>>();
  /** 越界写入检查：回合开始时主检出目录和其他会话 worktree 的快照（只保留当前回合）。 */
  private boundaryBaselines = new Map<string, { turnNo: number; snap: BoundarySnapshot }>();
  private designDriftEnforcement = new Map<string, { turnNo: number; attempt: number; since: number }>();
  private designUiTouched = new Set<string>();
  private designTouchedApps = new Map<string, string[]>();
  /** 已提示过「设计基线等人重新绑定」的会话（每个会话只提示一次）。 */
  private designBaselineNoticed = new Set<string>();
  // 生效设计上下文（WP2）：宿主给 revision 表位置后，注入时按应用展开「哪一版合同在生效 + token 入口 + 组件索引」。
  // designContexts 记录每个会话上次注入的解析结果，用来判断 revision 是否变了（重新签发 / 回退都要提醒一次）。
  private readonly designRevisionsRoot?: string;
  private designContexts = new Map<string, DesignContextResolution>();
  // 交付前自动打磨 L1（docs/requirements/v4.26-design-auto-polish）：浏览器和预览由 web 层注入（宿主的 scripts/design-polish.mjs）；没注入就不启用。
  // designChanged = 设计漂移检查在本轮（补救链）算出的「改过的文件」，打磨据此决定要不要跑；designPolishEnforcement = 补救链里已续发的次数。
  private designPolishChecker: DesignPolishChecker | undefined;
  setDesignPolishChecker(fn: DesignPolishChecker | undefined): void { this.designPolishChecker = fn; }
  private designChanged = new Map<string, { turnNo: number; files: string[]; apps: DesignChangeSet["apps"]; ambiguous: string[] }>();
  private designPolishEnforcement = new Map<string, { turnNo: number; attempt: number; since: number }>();
  // 现代网页写法（WP4，Modern Web Guidance）：宿主注入扫描器；只记录 + 下一轮提醒，从不续发、从不拦。
  // legacyPending = 等下一轮派发时提醒模型的发现；legacyReported = 本会话已经提醒过的「文件|规则|条数」，同一处不反复提醒。
  private designLegacyChecker: DesignLegacyChecker | undefined;
  setDesignLegacyChecker(fn: DesignLegacyChecker | undefined): void { this.designLegacyChecker = fn; }
  // 设计轮次日志（v4.32 检查与上线记录按会话）：轮前载入了哪版设计合同、回合结束每道设计检查的结论，各记一行给设置页汇总。
  // 由 web 层注入写盘函数；写失败不影响会话。
  private designJournal: ((row: DesignJournalRow) => void) | undefined;
  setDesignJournal(fn: ((row: DesignJournalRow) => void) | undefined): void { this.designJournal = fn; }
  // 宿主界面截图证据（scripts/ui-evidence.mjs）：回合末按真实改动目标触发，预览由宿主托管；测试可注入替身
  private uiEvidenceRunner?: HostUiEvidenceRunner;
  setUiEvidenceRunner(fn: HostUiEvidenceRunner | undefined): void { this.uiEvidenceRunner = fn; }
  private uiPreviews = new Map<string, UiPreview>();
  private uiPreviewUnavailable = new Map<string, string>();
  private uiEvidence = new Map<string, UiEvidenceState>();
  private uiEvidencePending = new Map<string, string>();
  private journalDesign(row: DesignJournalRow): void { try { this.designJournal?.(row); } catch { /* 记账失败不影响会话 */ } }
  private designLegacyPending = new Map<string, DesignLegacyFinding[]>();
  private designLegacyReported = new Map<string, Set<string>>();
  private designLegacyUnavailableNoticed = new Set<string>();
  // 应用界面 AI 视觉评审（WP9，L2）：L1 通过后后台跑，结果只记录 + 下一轮提醒。running = 正在评审的会话（同一会话不并发）。
  private designVisualReviewer: DesignVisualReviewer | undefined;
  setDesignVisualReviewer(fn: DesignVisualReviewer | undefined): void { this.designVisualReviewer = fn; }
  private designReviewPending = new Map<string, DesignVisualFinding[]>();
  private designReviewRunning = new Set<string>();
  /** 测试用：等后台评审跑完。 */
  readonly designReviewTasks = new Set<Promise<void>>();
  // 设计质量闭环 P0-a（v4.30）：原型候选建档 + 规范检查，由宿主注入（apps/web/src/design-preview-checker.ts）。
  // 观察期只在回合结束后后台记录：不续发、不拦、不拖慢回合。running = 正在检查的会话（同一会话不并发）。
  private designCandidateChecker: DesignCandidateChecker | undefined;
  setDesignCandidateChecker(fn: DesignCandidateChecker | undefined): void { this.designCandidateChecker = fn; }
  private designCandidateRunning = new Set<string>();
  /** 测试用：等后台候选检查跑完。 */
  readonly designCandidateTasks = new Set<Promise<void>>();
  /** 应用页后台补查（v4.30 P0-d）：全局同时只跑一个；每个会话只排最新一次。 */
  private designPolishBgQueue = new Map<string, { turnNo: number; root: string; files: string[]; routes: number; unresolved: number }>();
  // 界面改动授权核对（docs/requirements/design-grant 第二批）：补救链结束后后台核对「改界面有没有授权」，观察期只记录，不续发、不拦。
  // grantChain = 设计漂移算出的整条链改动（起点轮、起点 HEAD、起点时已存在的改动文件），核对完就删。
  private designGrantAuditor: DesignGrantAuditor | undefined;
  setDesignGrantAuditor(fn: DesignGrantAuditor | undefined): void { this.designGrantAuditor = fn; }
  private designGrantChain = new Map<string, { turnNo: number; since: number; files: string[]; baseHead: string; existed: string[] }>();
  /** 测试用：等后台授权核对跑完。 */
  readonly designGrantAuditTasks = new Set<Promise<void>>();
  private designPolishBgRunning = false;
  readonly designPolishBgTasks = new Set<Promise<void>>();
  /** 后台补查发现的问题：下一轮人发消息时提醒一次。 */
  private designPolishPending = new Map<string, string[]>();
  setCacheAlertHandler(fn: ((event: CacheAlertEvent) => void) | undefined): void { this.cacheMonitor.setAlertHandler(fn); }
  cacheHealthSummary(days = 7, now = new Date()): CacheHealthSummary {
    const sinceMs = now.getTime() - Math.max(1, Math.min(30, days)) * 86_400_000;
    return summarizeCacheHealth({
      samples: this.cacheMonitor.readSamples(sinceMs),
      bindings: this.store.allBindings(),
      usage: this.store.allUsage(),
      days,
      now,
      ...(this.antigravityDataDir ? { antigravityDataDir: this.antigravityDataDir } : {}),
      ...(this.codexHome ? { codexHome: this.codexHome } : {}),
      piSessionsDir: join(this.store.dir, "pi-sessions")
    });
  }
  /** 回合开始时的工作区快照（强约束「按结果取证」用）：会话 → 回合号 → 快照；只留最近几轮，校验结束就清掉 */
  private workspaceBaselines = new Map<string, Map<number, WorkspaceSnapshot>>();
  /** 取证项（发布状态、线上部署）回合开始时的状态：会话 → 回合号 → 取证项 id → 状态；和工作区快照同一生命周期 */
  private probeBaselines = new Map<string, Map<number, Record<string, unknown>>>();
  private evidenceReaders: ProbeReaders = {};
  private outboxSending = new Set<string>();
  private reservationTimers = new Map<string, NodeJS.Timeout>();
  private quotaTimers = new Map<string, NodeJS.Timeout>();
  /** runtime → 认证失败后的自动复核计时（每类只排一个，避免重试风暴） */
  private authVerifyTimers = new Map<RuntimeKind, NodeJS.Timeout>();
  private readonly authAutoVerifyDelayMs: number;
  private readonly authAutoVerifyRetryMs: number;
  /** runtime 二进制升级自检：上一轮看到的指纹（连续两轮不变才动手，避免升级写文件到一半就探测）与已自动探测过的指纹（同一指纹只探一次） */
  private binarySeen = new Map<RuntimeKind, string>();
  private binaryProbed = new Map<RuntimeKind, string>();
  /** 驱动能力升级自检：同一 (runtime, capabilitySignature) 只自动重检一次 */
  private capabilityProbed = new Map<RuntimeKind, string>();
  private binaryWatchTimer?: NodeJS.Timeout;
  private readonly linkProvider: ManagerOptions["linkProvider"];
  /** 升级自检：同一 runtime 同时只跑一轮；等重试的计时器 */
  private readonly upgradeOpts: ManagerOptions["upgradeCheck"];
  private upgradeRunning = new Map<RuntimeKind, Promise<UpgradeCheckRecord>>();
  private upgradeRetryTimers = new Map<RuntimeKind, NodeJS.Timeout>();
  /** 正在等 runtime 应答的插话：`${pid}|${messageId}` */
  private steeringInFlight = new Set<string>();
  /** 卡住看门狗：会话 → 工具 key → 在跑的工具；只有非终态工具在表里，本轮结束就清。并行工具各自计时。 */
  private stalls = new Map<string, Map<string, StallEntry>>();
  private stallTimer?: NodeJS.Timeout;
  private readonly stallGuard: { shellMs: number[]; browserMs: number[]; abortMs: number; tickMs: number };
  private readonly titleWorker?: SessionTitleWorker;
  private readonly assistPort?: ModelInvocationPort;
  private readonly quickReplyService?: QuickReplyService;
  private readonly turnDigestService?: TurnDigestService;
  private readonly phasePlanService?: PhasePlanService;
  private phasePlanFactsProvider?: (session: SessionBinding) => Promise<PhasePlanFacts> | PhasePlanFacts;
  private readonly questionTtlMs: number;
  private readonly historyCacheMs: number;
  private readonly addSessionWorktree: (repoRoot: string, path: string, branch: string, commit: string) => Promise<void>;
  /** 正在执行的创建（按 idempotencyKey）：同一个键的重试等第一次的结果，不再并发检出第二份 worktree */
  private creating = new Map<string, Promise<unknown>>();
  /** 会话 worktree 正在后台检出：完成前 schedule 跳过这个会话（首轮不派发），检出完成或失败后移除 */
  private preparingWorktrees = new Map<string, Promise<void>>();
  private historyCache = new Map<RuntimeKind, { at: number; rootsKey: string; items: HistoryItem[]; coverage: string; notes: string[] }>();
  private readCache = new Map<string, { at: number; read: HistoryRead; seqd: ProjectedEvent[] }>();
  private discovered = new Map<string, { kind: RuntimeKind; item: HistoryItem }>();
  private partialTimers = new Map<string, NodeJS.Timeout>();
  private rateLimitRequests = new Map<string, Promise<RateLimitSnapshot | undefined>>();
  private rateLimitAttempts = new Map<string, number>();
  private rateLimitFailures = new Set<string>();
  readonly attachments: AttachmentStore;
  readonly cacheMonitor: CacheMonitor;
  private readonly platformSha: string;
  private readonly antigravityDataDir?: string;
  private readonly codexHome?: string;
  readonly privacyEngine?: PrivacyGuardEngine;
  private readonly privacyPiSourceDir?: string;
  private privacyProxy?: LocalPrivacyProxy;
  private privacyProxyStarting?: Promise<LocalPrivacyProxy>;
  private ownsPrivacyProxy = false;
  private readonly privacyMonitor = new PrivacyProxyMonitor();
  readonly recovered: Promise<void>;

  constructor(opts: ManagerOptions) {
    super();
    this.linkProvider = opts.linkProvider;
    this.upgradeOpts = opts.upgradeCheck;
    this.setMaxListeners(200);
    this.store = new RuntimeStore(opts.dataDir);
    this.codexDecisions = new CodexDecisions(this.store.dir, opts.codexDecision);
    this.designRevisionsRoot = opts.designRevisionsRoot;
    // 检查严格度覆盖（设置页可调）与合同存档同一父目录；回合内注入与检查读注册表时叠加它
    if (opts.designRevisionsRoot) setDesignModeOverridesFile(designModesFileOf(opts.designRevisionsRoot));
    this.platformSha = opts.platformSha ?? process.env["PI_AGENT_WEB_SHA"] ?? "local";
    this.antigravityDataDir = opts.antigravityDataDir;
    this.codexHome = opts.codexHome;
    if (opts.privacy) {
      this.privacyEngine = opts.privacy.engine;
      this.privacyPiSourceDir = opts.privacy.piSourceAgentDir;
      this.privacyProxy = opts.privacy.proxy;
    }
    this.cacheMonitor = new CacheMonitor(this.store.dir, ...(opts.onCacheAlert ? [{ onAlert: opts.onCacheAlert }] : []));
    const migrated = this.store.migratePiNativePermissions();
    if (migrated.length) this.store.audit({ type: "pi-native-default-migration", sessions: migrated });
    // 已归档会话的逐次用量压缩成每小时 × 模型合计（一次性；之后每次归档时压缩）。失败不影响启动。
    try { const n = this.store.compactArchivedUsage(); if (n) this.store.audit({ type: "usage-compacted", sessions: n }); }
    catch (e) { console.error("归档会话用量压缩失败：", e); }
    this.attachments = new AttachmentStore(this.store.dir);
    // Durable accepted operations pin refs before expired draft cleanup, even after a crash before attach.
    for (const op of this.store.allOperations()) if (op.imageInput && this.store.binding(op.platformSessionId)) {
      try { this.attachments.restoreReferences(op.imageInput.attachmentIds, op.imageInput.owner, op.platformSessionId); }
      catch (e) { this.store.audit({ type: "image-reference-missing", operationId: op.operationId, reason: String(e) }); }
    }
    // 兼容历史接续 / 升级（开始改）会话：把来源会话的附件引用幂等补齐到目标会话，确保原件可按当前会话查回。
    try {
      const edges = this.store.allBindings().flatMap((b) => b.handoff?.from?.platformSessionId ? [{ from: b.handoff.from.platformSessionId, to: b.platformSessionId }] : []);
      const backfilled = this.attachments.backfillHandoffReferences(edges);
      if (backfilled) this.store.audit({ type: "attachment-handoff-backfilled", count: backfilled });
    } catch (e) { this.store.audit({ type: "attachment-handoff-backfill-failed", reason: bounded(String(e), 200).text }); }
    this.attachments.cleanup();
    this.sharedSlots = new SharedSlots(opts.sharedSlotsDir ?? join(this.store.dir, "shared-slots"));
    this.drivers = { codex: opts.drivers?.codex ?? new CodexDriver({ evaluationRoot: join(this.store.dir, "codex-evaluation") }), "claude-code": opts.drivers?.["claude-code"] ?? new ClaudeDriver({ evaluationRoot: join(this.store.dir, "claude-evaluation") }), pi: opts.drivers?.pi ?? new PiDriver({ sessionDir: join(this.store.dir, "pi-sessions") }), antigravity: opts.drivers?.antigravity ?? new AntigravityDriver({ stateDir: join(this.store.dir, "antigravity-probe") }), qodercn: opts.drivers?.qodercn ?? new QoderCnDriver({ stateDir: join(this.store.dir, "qodercn-probe") }) };
    this.stallGuard = { ...STALL_GUARD, ...(opts.stallGuard ?? {}) };
    this.authAutoVerifyDelayMs = opts.authAutoVerifyDelayMs ?? AUTH_AUTO_VERIFY_DELAY_MS;
    this.authAutoVerifyRetryMs = opts.authAutoVerifyRetryMs ?? AUTH_AUTO_VERIFY_RETRY_MS;
    this.questionTtlMs = opts.questionTtlMs ?? 0;
    this.historyCacheMs = opts.historyCacheMs ?? 30_000;
    this.addSessionWorktree = opts.addSessionWorktree ?? addSessionWorktree;
    if (opts.platformSkills) {
      this.platformSkillsRoot = opts.platformSkills.root ?? PLATFORM_SKILLS_ROOT;
      if (opts.platformSkills.switchesFile) this.platformSkillSwitches = new PlatformSkillSwitches(opts.platformSkills.switchesFile, this.platformSkillsRoot);
    }
    if (opts.titlePort) this.titleWorker = new SessionTitleWorker(this.store, opts.titlePort, id => {
      this.emit("session", { platformSessionId: id });
      this.emit("directory", {});
    }, () => this.draining || this.shuttingDown);
    this.assistPort = opts.titlePort;
    if (opts.titlePort) this.quickReplyService = new QuickReplyService(opts.titlePort, entry => this.store.audit(entry));
    if (opts.titlePort) this.turnDigestService = new TurnDigestService(opts.titlePort, entry => this.store.audit(entry));
    if (opts.titlePort) this.phasePlanService = new PhasePlanService(opts.titlePort, entry => this.store.audit(entry));
    // Retry persisted terminal facts and cross-manager queue admission without expiring leases.
    for (const op of this.store.allOperations()) {
      const fact = op.steps.find(x => x.step === "shared-slot-terminal");
      const b = this.store.binding(op.platformSessionId);
      const usage = op.steps.find(x => x.step === "native-turn-usage");
      if (usage && b) {
        try { this.usageFacts.set(op.operationId, { scope: b.identityScopeId, receipt: this.validateTurnUsage(op, b, JSON.parse(usage.detail)) }); }
        catch (error) { this.store.audit({ type: "native-usage-rejected", operationId: op.operationId, reason: String(error) }); }
      }
      const retired = op.steps.find(x => x.step === "shared-queue-cancelled");
      if (retired && b) this.queueRetirements.set(op.operationId, { scope: b.identityScopeId, sourceRef: `runtime-operation:${op.operationId}:shared-queue-cancelled` });
      if (fact && b) {
        const outcome = fact.detail === "not-executed" ? "not-executed" : fact.detail === "completed" ? "completed" : undefined;
        if (outcome) this.slotFacts.set(op.operationId, { scope: b.identityScopeId, outcome, sourceRef: `runtime-operation:${op.operationId}:shared-slot-terminal` });
      } else if (b && op.steps.some(s => s.step === "process-ended" && s.detail.trim()) && op.steps.some(s => s.step === "shared-slot-reserved" && s.detail === b.identityScopeId)) {
        // A crash between persisting the executor exit and recording the release must not strand capacity.
        this.slotFacts.set(op.operationId, { scope: b.identityScopeId, outcome: "completed", sourceRef: `runtime-operation:${op.operationId}:process-ended` });
      }
    }
    this.restoreUiEvidenceDelivery();
    this.slotTimer = setInterval(() => { this.flushSlotFacts(); this.flushUiEvidenceDelivery(); this.schedule(); }, 100);
    this.slotTimer.unref();
    this.binaryWatchTimer = setInterval(() => this.watchBinaries(), opts.binaryWatchMs ?? BINARY_WATCH_MS);
    this.binaryWatchTimer.unref();
    this.recovered = opts.skipRecovery ? Promise.resolve() : this.recover().catch((e) => { console.error("外部会话重启核对失败：", e); });
  }

  /* ============================ 设置与 profile ============================ */

  settings(): RuntimeSettings { return this.store.settings(); }

  workspaceRoots(kind: RuntimeKind): string[] {
    const settings = this.settings();
    return settings.workspaceRootsByRuntime?.[kind] ?? settings.workspaceRoots;
  }

  private driver(kind: RuntimeKind): RuntimeDriver {
    const driver = this.drivers[kind];
    if (!driver) throw new RuntimeError(`${RUNTIME_LABEL[kind]} 驱动尚不可用`, 409, "RT_INCOMPATIBLE");
    return driver;
  }

  /** 动态热替换某个 runtime 的驱动（例如开源版按需安装组件后立即启用，无需重启服务）。 */
  setDriver(kind: RuntimeKind, driver: RuntimeDriver): void {
    const prev = this.drivers[kind];
    if (prev && prev !== driver) {
      try { prev.shutdown(); } catch { /* 旧驱动收尾异常不影响新驱动注册 */ }
    }
    this.drivers[kind] = driver;
    this.binarySeen.delete(kind);
    this.binaryProbed.delete(kind);
    this.capabilityProbed.delete(kind);
    this.emit("profiles", {});
    this.reprobeIfCapabilitiesChanged(kind);
  }

  updateSettings(next: Omit<Partial<RuntimeSettings>, "history"> & { history?: Partial<RuntimeSettings["history"]> }, actor: string): RuntimeSettings {
    const cur = this.store.settings();
    const capacity = next.maxRunningPerProfile === undefined ? cur.maxRunningPerProfile : next.maxRunningPerProfile;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 8) throw new RuntimeError("共享账号调用上限必须是 1–8 的整数", 400, "RT_INPUT");
    const merged: RuntimeSettings = {
      ...cur, ...next,
      history: { ...cur.history, ...(next.history ?? {}) },
      workspaceRootsByRuntime: { ...cur.workspaceRootsByRuntime, ...next.workspaceRootsByRuntime },
      enabledModelsByRuntime: { ...cur.enabledModelsByRuntime, ...next.enabledModelsByRuntime },
      defaultSessionByRuntime: { ...cur.defaultSessionByRuntime, ...next.defaultSessionByRuntime },
      quotaLowPromptByRuntime: { ...cur.quotaLowPromptByRuntime, ...next.quotaLowPromptByRuntime },
      presentationPolicyByRuntime: { ...cur.presentationPolicyByRuntime, ...next.presentationPolicyByRuntime },
      maxRunningPerProfile: capacity
    };
    if (next.codexAutoSelection !== undefined && typeof next.codexAutoSelection !== "boolean") {
      throw new RuntimeError("自动选模设置须为布尔值", 400, "RT_INPUT");
    }
    if (next.codexAutoSelection !== undefined && next.codexAutoSelection !== cur.codexAutoSelection) {
      merged.codexSelectionRevision = (cur.codexSelectionRevision ?? 0) + 1;
    }
    const ch = merged.cacheHandoff;
    if (ch !== undefined && (typeof ch !== "object" || ch === null || (ch.enabled !== undefined && typeof ch.enabled !== "boolean") || (ch.thresholdTokens !== undefined && (!Number.isInteger(ch.thresholdTokens) || ch.thresholdTokens < 10_000 || ch.thresholdTokens > 2_000_000)))) throw new RuntimeError("缓存接续设置不对：enabled 为布尔，thresholdTokens 为 1 万–200 万的整数", 400, "RT_INPUT");
    for (const kind of RUNTIME_KINDS) {
      const models = merged.enabledModelsByRuntime?.[kind];
      if (models === undefined) continue;
      if (!Array.isArray(models) || models.some((m) => typeof m !== "string" || !m.trim())) throw new RuntimeError("可选模型必须是模型 id 的字符串数组", 400, "RT_INPUT");
      if (!models.length) throw new RuntimeError(`${RUNTIME_LABEL[kind]} 至少要勾选一个可选模型`, 400, "RT_INPUT");
    }
    const disabledRuntimes = merged.newSessionPreferences?.disabledRuntimes;
    if (disabledRuntimes !== undefined) {
      if (!Array.isArray(disabledRuntimes) || disabledRuntimes.some((k) => typeof k !== "string" || !RUNTIME_KINDS.includes(k as RuntimeKind))) {
        throw new RuntimeError("disabledRuntimes 包含不支持的运行时类型", 400, "RT_INPUT");
      }
      if (new Set(disabledRuntimes).size >= RUNTIME_KINDS.length) {
        throw new RuntimeError("至少要保留 1 个开启的运行时", 400, "RT_INPUT");
      }
    }
    for (const root of [...merged.workspaceRoots, ...Object.values(merged.workspaceRootsByRuntime ?? {}).flatMap((roots) => roots ?? []), ...Object.values(merged.history).flatMap((h) => h.roots)]) {
      if (!root.startsWith("/")) throw new RuntimeError(`根目录必须是绝对路径：${root}`, 400, "RT_INPUT");
      if (!existsSync(root) || !statSync(root).isDirectory()) throw new RuntimeError(`目录不存在：${root}`, 400, "RT_INPUT");
    }
    // 撤销：被移除的历史根停止观察并清理索引/缓存（V28-18）；不删除原生 transcript
    for (const kind of RUNTIME_KINDS) {
      const before = cur.history[kind];
      const after = merged.history[kind];
      const removed = before.roots.filter((r) => !after.enabled || !after.roots.includes(r));
      const narrowed = (after.originators ?? []).length > 0 && (after.originators ?? []).join("|") !== (before.originators ?? []).join("|");
      if (removed.length || (before.enabled && !after.enabled) || narrowed) {
        this.historyCache.delete(kind);
        for (const [k, v] of this.readCache) if (k.startsWith(`${kind}:`) && !(after.enabled && underRoots(v.read.workspace, after.roots))) this.readCache.delete(k);
        for (const [id, d] of this.discovered) if (d.kind === kind) this.discovered.delete(id);
        this.store.audit({ type: "history-revoked", runtimeKind: kind, removedRoots: removed.length, disabled: before.enabled && !after.enabled, actor });
      }
    }
    if (next.maxRunningPerProfile !== undefined) {
      const scopes = new Set([...Object.values(this.store.profiles()).flatMap(p => p.identity ? [p.identity.identityScopeId] : []), ...this.store.allBindings().map(b => b.identityScopeId)]);
      for (const scope of scopes) {
        if (this.sharedSlots.configure(scope, merged.maxRunningPerProfile, `settings:${actor}:${randomUUID()}`).status === "busy") throw new RuntimeError("共享账号名额正在更新，请重试", 409, "RT_BUSY");
      }
    }
    this.store.saveSettings(merged);
    this.store.audit({ type: "settings-updated", actor, publicControl: merged.publicControl, publicHistory: merged.publicHistory, workspaceRoots: merged.workspaceRoots.length });
    this.emit("directory", {});
    return this.store.settings();
  }

  /** Host projection only; project agents and chat request bodies do not choose their limits. */
  setProjectAdmissionSource(source: (projectId: string) => ProjectAdmissionPolicy | undefined): void { this.projectAdmissionSource = source; }

  profiles(): Array<RuntimeProfile & { rateLimit?: RateLimitSnapshot & { stale: boolean } }> {
    const all = this.store.profiles();
    return RUNTIME_KINDS.map((k) => all[this.profileId(k)]).filter((p): p is RuntimeProfile => !!p).map((p) => {
      const rl = p.identity ? this.rateLimitFor(p.identity.identityScopeId) : undefined;
      return { ...p, ...(rl ? { rateLimit: rl } : {}) };
    });
  }

  profileId(kind: RuntimeKind): string { return `${kind}@${this.store.host.hostId}`; }
  profile(kind: RuntimeKind): RuntimeProfile | undefined { return this.store.profiles()[this.profileId(kind)]; }

  private rateLimitFor(identityScopeId: string): (RateLimitSnapshot & { stale: boolean }) | undefined {
    const s = this.store.rateLimits()[identityScopeId];
    return s ? { ...s, stale: this.rateLimitFailures.has(identityScopeId) || Date.now() - Date.parse(s.sampledAt) > RATE_STALE_MS } : undefined;
  }

  /**
   * CLI 升级后自动重新检测：桌面 App 升级会原地替换 Codex 二进制，而平台存的是上一次检测的快照
   * （模型目录、版本、能力），不重测就会一直停在旧版本能看到的模型上。
   * 判定：二进制路径变了，或修改时间晚于上次检测时间。只看已检测过的 runtime，没人检测过的不替它做。
   */
  private watchBinaries(): void {
    if (this.shuttingDown) return;
    for (const kind of RUNTIME_KINDS) {
      const stamp = this.drivers[kind]?.binaryStamp?.();
      if (!stamp) continue;
      const key = `${stamp.path}|${stamp.mtimeMs}`;
      const stable = this.binarySeen.get(kind) === key;
      this.binarySeen.set(kind, key);
      const prev = this.profile(kind);
      if (!stable || !prev || this.binaryProbed.get(kind) === key) continue;
      const checkedAt = Date.parse(prev.checkedAt);
      if (prev.binaryPath === stamp.path && !(stamp.mtimeMs > checkedAt)) continue;
      this.binaryProbed.set(kind, key);
      void this.probe(kind).then((next) => {
        this.store.audit({ type: "runtime-binary-changed", runtimeKind: kind, path: stamp.path, from: prev.binaryVersion ?? null, to: next.binaryVersion ?? null, models: next.models.length });
      }).catch((e) => this.store.audit({ type: "runtime-binary-reprobe-failed", runtimeKind: kind, reason: bounded(String(e), 200).text }));
    }
  }

  /**
   * 驱动代码能力升级后自动重新检测：仅处理已经探测过且非「未安装 / 待登录」的 runtime。
   * 驱动新增或调整能力签名（例如 QoderCN 新增 rateLimits）后，服务重启或热替换驱动时
   * 自动异步重检一次，刷新 profiles.json 与额度快照，避免停留在旧快照上。
   */
  private reprobeIfCapabilitiesChanged(kind: RuntimeKind): void {
    if (this.shuttingDown) return;
    const sig = this.drivers[kind]?.capabilitySignature;
    const prev = this.profile(kind);
    if (!sig || !prev) return;
    if (prev.state === "not-installed" || prev.state === "needs-login") return;
    if (prev.driverCapabilitySignature === sig) return;
    if (this.capabilityProbed.get(kind) === sig) return;
    this.capabilityProbed.set(kind, sig);
    void this.probe(kind).then((next) => {
      this.store.audit({ type: "runtime-driver-capabilities-changed", runtimeKind: kind, from: prev.driverCapabilitySignature ?? null, to: sig, state: next.state });
    }).catch((e) => {
      this.store.audit({ type: "runtime-driver-reprobe-failed", runtimeKind: kind, from: prev.driverCapabilitySignature ?? null, to: sig, reason: bounded(String(e), 200).text });
    });
  }

  private reprobeChangedDrivers(): void {
    for (const kind of RUNTIME_KINDS) this.reprobeIfCapabilitiesChanged(kind);
  }

  /** 只读兼容性/认证检查：不执行模型任务 */
  async probe(kind: RuntimeKind, opts: { reloggedIn?: boolean; autoVerify?: boolean } = {}): Promise<RuntimeProfile> {
    if (kind === "claude-code") throw new RuntimeError("Claude Code runtime 已下线，仅可查看历史", 403, "RT_READ_ONLY");
    const failureBeforeProbe = this.profile(kind)?.lastAuthFailure;
    const driver = this.driver(kind);
    const out = await driver.probe();
    const prev = this.profile(kind);
    // A failed/logged-out probe is not evidence of an account switch. Keep the
    // last partition for recovery, but the non-executable state still blocks use.
    const authenticated = out.state === "executable" && !!out.identity;
    const identity = authenticated ? this.deriveIdentity(kind, out.identity!) : prev?.identity;
    // Claude must prove a live authenticated request, even for a manual relogin
    // confirmation. Never erase a failure that arrived while this probe ran.
    const sameFailure = prev?.lastAuthFailure?.at === failureBeforeProbe?.at
      && prev?.lastAuthFailure?.platformSessionId === failureBeforeProbe?.platformSessionId
      && prev?.lastAuthFailure?.message === failureBeforeProbe?.message;
    const recovered = sameFailure && (kind === "antigravity" || kind === "qodercn" ? authenticated && out.authVerified === true : opts.reloggedIn === true);
    const authFailure = recovered ? undefined : prev?.lastAuthFailure;
    if (recovered && prev?.lastAuthFailure) this.store.audit({ type: opts.reloggedIn ? "auth-relogin-confirmed" : "auth-recovered", runtimeKind: kind, ...(opts.autoVerify ? { auto: true } : {}) });
    if (opts.autoVerify && !recovered && prev?.state === "needs-login") {
      // 自动复核只负责确认恢复：没通过就保留「待登录」并写明复核结论（不降级成启动失败，也不掩盖原因）
      out.state = "needs-login";
      out.stateReason = `真实调用认证失败（${authFailure?.message ?? "认证失败"}）；自动复核在线认证未通过（${bounded(out.stateReason ?? out.state, 160).text}）。请在本机重新登录 ${RUNTIME_LABEL[kind]} 后点"已重新登录，重新检查"`;
    } else if (authFailure && out.state === "executable") {
      out.state = "needs-login";
      out.stateReason = kind === "antigravity" || kind === "qodercn"
        ? `最近一次真实调用认证失败（${authFailure.message.slice(0, 160)}）。在线认证尚未确认恢复；请在本机重新登录后点击检查。`
        : `最近一次真实调用认证失败（${authFailure.message.slice(0, 160)}）。请在本机重新登录 ${RUNTIME_LABEL[kind]}，再点"已重新登录，重新检查"`;
    }
    const profile: RuntimeProfile = {
      profileId: this.profileId(kind), runtimeKind: kind, hostId: this.store.host.hostId, hostLabel: this.store.host.label,
      ...(identity ? { identity } : {}),
      ...(out.binaryPath ? { binaryPath: out.binaryPath } : {}), ...(out.binaryVersion ? { binaryVersion: out.binaryVersion } : {}), ...(out.sdkVersion ? { sdkVersion: out.sdkVersion } : {}),
      transport: INTEGRATIONS[kind].transport,
      state: out.state, stateReason: out.stateReason, capabilities: out.capabilities, models: out.models,
      ...(out.browserProfiles ? { browserProfiles: out.browserProfiles } : {}),
      permissions: out.permissions, ...(out.permissionOptions ? { permissionOptions: out.permissionOptions } : {}), configSummary: out.configSummary, checkedAt: new Date().toISOString(),
      ...(driver.capabilitySignature ? { driverCapabilitySignature: driver.capabilitySignature } : {}),
      ...(authFailure ? { lastAuthFailure: authFailure } : {}),
      ...(prev?.lastQuotaFailure ? { lastQuotaFailure: prev.lastQuotaFailure } : {})
    };
    // 身份空间或 binary 变了：不静默改绑已有会话；旧会话按原身份空间保留，记审计
    if (prev?.identity && identity && prev.identity.identityScopeId !== identity.identityScopeId) {
      this.store.audit({ type: "identity-changed", runtimeKind: kind, from: prev.identity.identityScopeId, to: identity.identityScopeId });
    }
    this.store.saveProfile(profile);
    if (profile.state !== "needs-login" || !profile.lastAuthFailure) this.cancelAuthVerify(kind);
    if (authenticated && identity && out.rateLimit) this.saveRateLimit({ ...out.rateLimit, identityScopeId: identity.identityScopeId, runtimeKind: kind });
    this.emit("profiles", {});
    this.maybeStartUpgradeCheck(kind, prev?.binaryVersion, profile);
    return profile;
  }

  /* ---------------- runtime 升级自检（docs/requirements/runtime-version-updates） ---------------- */

  private upgradeKinds(): readonly RuntimeKind[] { return this.upgradeOpts?.kinds ?? UPGRADE_CHECK_KINDS; }
  supportsUpgradeCheck(kind: RuntimeKind): boolean { return this.upgradeKinds().includes(kind); }

  /** 每个 runtime 最近一次自检记录 */
  upgradeChecks(): Partial<Record<RuntimeKind, UpgradeCheckRecord>> {
    const out: Partial<Record<RuntimeKind, UpgradeCheckRecord>> = {};
    for (const r of this.store.upgradeChecks()) out[r.runtimeKind] = r;
    return out;
  }

  /** 探测发现 CLI 版本号变了（桌面 App 悄悄升级）：后台自检，不阻塞探测。只在版本号变化时触发，文件时间变了版本没变不跑。 */
  private maybeStartUpgradeCheck(kind: RuntimeKind, from: string | undefined, profile: RuntimeProfile): void {
    if (this.shuttingDown || !this.upgradeKinds().includes(kind)) return;
    if (!from || !profile.binaryVersion || from === profile.binaryVersion) return;
    if (profile.state === "not-installed") return;
    void this.beginUpgradeCheck(kind, { from, to: profile.binaryVersion, manual: false }, profile).catch((e) => {
      this.store.audit({ type: "runtime-upgrade-check-failed", runtimeKind: kind, reason: bounded(String(e), 200).text });
    });
  }

  /** 设置页「立即自检」：先重新探测，再冒烟；已有一轮在跑就返回那一轮 */
  async runUpgradeCheck(kind: RuntimeKind): Promise<UpgradeCheckRecord> {
    if (kind === "claude-code") throw new RuntimeError("Claude Code runtime 已下线，仅可查看历史", 403, "RT_READ_ONLY");
    if (!this.upgradeKinds().includes(kind)) throw new RuntimeError(`${RUNTIME_LABEL[kind]} 暂不支持升级自检`, 400, "RT_INPUT");
    const running = this.upgradeRunning.get(kind);
    if (running) return running;
    const prev = this.profile(kind)?.binaryVersion;
    const profile = await this.probe(kind);
    return this.upgradeRunning.get(kind) ?? this.beginUpgradeCheck(kind, { from: prev, to: profile.binaryVersion, manual: true }, profile);
  }

  private beginUpgradeCheck(kind: RuntimeKind, info: { from?: string; to?: string; manual: boolean }, probed: RuntimeProfile): Promise<UpgradeCheckRecord> {
    const running = this.upgradeRunning.get(kind);
    if (running) return running;
    const clearTimer = () => { const t = this.upgradeRetryTimers.get(kind); if (t) { clearTimeout(t); this.upgradeRetryTimers.delete(kind); } };
    clearTimer();
    const rec: UpgradeCheckRecord = { id: randomUUID(), runtimeKind: kind, ...(info.from ? { from: info.from } : {}), ...(info.to ? { to: info.to } : {}), manual: info.manual, state: "checking", attempt: 1, startedAt: new Date().toISOString(), steps: [] };
    this.publishUpgradeCheck(rec, false);
    const run = this.attemptUpgradeCheck(rec, probed).finally(() => { this.upgradeRunning.delete(kind); });
    this.upgradeRunning.set(kind, run);
    return run;
  }

  private publishUpgradeCheck(rec: UpgradeCheckRecord, final: boolean): void {
    this.store.saveUpgradeCheck(rec);
    if (final) this.store.audit({ type: "runtime-upgrade-check", runtimeKind: rec.runtimeKind, from: rec.from ?? null, to: rec.to ?? null, manual: rec.manual, attempt: rec.attempt, verdict: rec.verdict, reason: rec.reason ? bounded(rec.reason, 300).text : undefined, steps: rec.steps.map((s) => `${s.id}:${s.status}`) });
    this.emit("upgrade-check", { record: rec, final, notify: final && rec.verdict === "incompatible" });
    this.emit("profiles", {});
  }

  private async attemptUpgradeCheck(rec: UpgradeCheckRecord, probed?: RuntimeProfile): Promise<UpgradeCheckRecord> {
    const kind = rec.runtimeKind;
    let outcome: SmokeOutcome;
    let deterministic = false;
    try {
      const profile = probed ?? await this.probe(kind);
      rec.probeState = profile.state;
      if (profile.state === "incompatible") {
        outcome = { verdict: "incompatible", steps: [], reason: profile.stateReason };
        deterministic = true;
      } else if (profile.state !== "executable") {
        const hard = profile.state === "error";
        outcome = { verdict: hard ? "incompatible" : "inconclusive", steps: [], reason: `${RUNTIME_LABEL[kind]} 当前不可用：${profile.stateReason}` };
      } else {
        const driver = this.driver(kind);
        const model = profile.models.find((m) => m.isDefault) ?? profile.models[0];
        const smoke = this.upgradeOpts?.smoke ?? runSmoke;
        outcome = await smoke(driver, {
          ...(model ? { model: model.id } : {}), ...(model?.efforts?.includes("low") ? { effort: "low" } : {}),
          ...(driver.discardNativeSession ? { discard: (id: string) => driver.discardNativeSession!(id) } : {}),
          ...this.upgradeOpts?.smokeOptions
        });
      }
    } catch (e) {
      outcome = { verdict: "inconclusive", steps: [], reason: `自检本身出错：${bounded(String((e as Error).message ?? e), 200).text}` };
    }
    rec.steps = outcome.steps;
    rec.reason = outcome.reason;
    rec.verdict = outcome.verdict;
    const retryMs = this.upgradeOpts?.retryMs ?? UPGRADE_CHECK_RETRY_MS;
    if (outcome.verdict !== "passed" && !deterministic && rec.attempt < 2 && !this.shuttingDown) {
      rec.state = "waiting-retry";
      rec.nextRetryAt = new Date(Date.now() + retryMs).toISOString();
      this.publishUpgradeCheck(rec, false);
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => { this.upgradeRetryTimers.delete(kind); resolve(); }, retryMs);
        t.unref?.();
        this.upgradeRetryTimers.set(kind, t);
      });
      if (this.shuttingDown) return rec;
      rec.attempt += 1; rec.state = "checking"; delete rec.nextRetryAt; delete rec.verdict;
      this.publishUpgradeCheck(rec, false);
      return this.attemptUpgradeCheck(rec);
    }
    rec.state = "done";
    delete rec.nextRetryAt;
    rec.finishedAt = new Date().toISOString();
    this.publishUpgradeCheck(rec, true);
    return rec;
  }

  /**
   * §6.1 身份分区：有稳定账号 ID 时按 (runtimeKind, hostId, authMode, stableAccountId) 带版本前缀哈希；
   * 否则生成持久分区 ID，指纹（不含凭据）变化即换新分区。不对凭据求哈希，不凭邮箱合并。
   */
  deriveIdentity(kind: RuntimeKind, id: NonNullable<Awaited<ReturnType<RuntimeDriver["probe"]>>["identity"]>): IdentityScope {
    const base = { source: id.source, authMode: id.authMode, summary: id.summary };
    if (id.stableAccountId) {
      const h = createHash("sha256").update(`${kind}|${this.store.host.hostId}|${id.authMode}|${id.stableAccountId}`).digest("hex").slice(0, 24);
      return { ...base, identityScopeId: `id1:${h}`, derivation: "stable-account-id", accountKnown: true };
    }
    const key = this.profileId(kind);
    const fp = createHash("sha256").update(id.fingerprint).digest("hex").slice(0, 24);
    const previous = this.profile(kind)?.identity;
    // 移除旧版套餐指纹时保留当前分区，不修改会话绑定、不合并更早的分区或额度。
    const legacy = kind === "antigravity" && id.source === ANTIGRAVITY_IDENTITY_SOURCE
      && id.fingerprint === ANTIGRAVITY_IDENTITY_FINGERPRINT && id.authMode === "google-oauth"
      && previous?.source === "agy acp session/new _meta.antigravity.tier"
      && previous.authMode === id.authMode && previous.derivation === "persistent-partition"
      ? this.store.identityPartitions()[key] : undefined;
    const migrateFrom = legacy && legacy.partitionId === previous?.identityScopeId ? legacy : undefined;
    const p = this.store.getOrCreateIdentityPartition(key, fp, migrateFrom);
    return { ...base, identityScopeId: p.partitionId, derivation: "persistent-partition", accountKnown: false };
  }

  async refreshRateLimit(kind: RuntimeKind, opts: { automatic?: boolean } = {}): Promise<RateLimitSnapshot | undefined> {
    const p = this.profile(kind);
    if (!p?.identity) throw new RuntimeError("先检查连接，确定账号身份后才能读取额度", 409, "RT_PROFILE");
    const scope = p.identity.identityScopeId;
    const now = Date.now(), cached = this.rateLimitFor(scope);
    const sampled = Date.parse(cached?.sampledAt ?? "");
    const aged = Number.isFinite(sampled) ? now - sampled : Infinity;
    const crossedReset = !!cached?.windows.some(w => {
      const reset = Date.parse(w.resetsAt ?? "");
      return reset <= now && sampled < reset;
    });
    const pending = this.rateLimitRequests.get(scope);
    // 自动请求：有快照就立即返回，过期 / 跨重置点时后台刷新（单飞），新值由 profiles 事件推给页面。
    // 没有快照（首次）才等待一次原生查询。
    if (opts.automatic && cached) {
      const due = crossedReset || aged >= RATE_AUTO_REFRESH_MS;
      if (due && !pending && now - (this.rateLimitAttempts.get(scope) ?? -Infinity) >= RATE_AUTO_RETRY_MS) {
        void this.startRateLimitRefresh(kind, scope).catch(() => { /* 失败保留上次数值，按退避节奏再试 */ });
      }
      return cached;
    }
    // 手动刷新仍等待最新结果；已有在飞请求时共用，避免重复启动原生进程。
    if (pending) return pending;
    return this.startRateLimitRefresh(kind, scope);
  }

  /** 所有额度来源走同一个变更事件，消费者可比较同账号的前后快照。 */
  private saveRateLimit(current: RateLimitSnapshot): void {
    const previous = this.store.rateLimits()[current.identityScopeId];
    this.store.saveRateLimit(current);
    this.emit("rate-limit", { previous, current });
    this.wakeRecoveredQuotaSessions(previous, current);
  }

  /** 额度提前恢复时撤掉旧等待时间；发送前仍走 fireQuotaResume 的原生复核和去重。 */
  private wakeRecoveredQuotaSessions(previous: RateLimitSnapshot | undefined, current: RateLimitSnapshot): void {
    const now = Date.now(), sampled = Date.parse(current.sampledAt);
    if (this.shuttingDown || !previous?.available || !current.available
      || previous.identityScopeId !== current.identityScopeId || previous.runtimeKind !== current.runtimeKind
      || !Number.isFinite(sampled) || sampled <= Date.parse(previous.sampledAt)
      || sampled > now || now - sampled > 5 * 60_000) return;
    for (const b of this.store.allBindings()) {
      const q = b.quotaResume;
      if (!q || b.status !== "interrupted" || !this.quotaResumeEligible(b)
        || b.identityScopeId !== current.identityScopeId || b.runtimeKind !== current.runtimeKind
        || b.turns.at(-1)?.turnNo !== q.turnNo || sampled <= Date.parse(q.createdAt)
        || Date.parse(q.scheduledFor) <= now + 1000) continue;
      const filter = this.quotaModelFilter(b);
      const before = filterQuotaWindowsForModel(previous, filter).filter((w) => !isQuotaExpiryWindow(w));
      const after = filterQuotaWindowsForModel(current, filter).filter((w) => !isQuotaExpiryWindow(w));
      // 所有当前窗口都明确可用才唤醒；未知读数、仍耗尽的周窗口和无关模型组不能放行。
      if (!after.length || !after.every(w => typeof w.usedPercent === "number" && Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent < 99)) continue;
      const recovered = before.some(old => {
        const next = after.find(w => w.label === old.label && w.group === old.group);
        return next && old.usedPercent != null && next.usedPercent != null
          && (old.usedPercent >= 99 || (Date.parse(old.resetsAt ?? "") <= sampled
            && Date.parse(next.resetsAt ?? "") > Date.parse(old.resetsAt ?? "") && next.usedPercent < old.usedPercent));
      });
      if (!recovered) continue;
      this.store.updateBinding(b.platformSessionId, x => { if (x.quotaResume) x.quotaResume.scheduledFor = new Date(now).toISOString(); }, undefined, { bump: false });
      this.setQuotaTimer(b.platformSessionId, now);
      this.store.audit({ type: "quota-resume-woken", platformSessionId: b.platformSessionId, turnNo: q.turnNo, sampledAt: current.sampledAt });
      this.emit("session", { platformSessionId: b.platformSessionId });
    }
  }

  /** 单飞的原生额度查询；成功 / 失败都会更新快照与失败标记，并通知页面刷新。 */
  private startRateLimitRefresh(kind: RuntimeKind, scope: string): Promise<RateLimitSnapshot | undefined> {
    const pending = this.rateLimitRequests.get(scope);
    if (pending) return pending;
    this.rateLimitAttempts.set(scope, Date.now());
    const request = (async () => {
      try {
        const rl = await this.driver(kind).rateLimits();
        // 查询途中切换账号或关闭服务：不能把迟到数据写回原身份空间。
        if (this.shuttingDown || this.profile(kind)?.identity?.identityScopeId !== scope) return undefined;
        if (!rl) throw new RuntimeError("runtime 没有返回账户额度快照", 503, "RT_QUOTA_UNAVAILABLE");
        const snap: RateLimitSnapshot = { ...rl, identityScopeId: scope, runtimeKind: kind };
        this.saveRateLimit(snap);
        this.rateLimitFailures.delete(scope);
        this.emit("profiles", { rateLimit: true });
        return snap;
      } catch (e) {
        if (!this.shuttingDown && this.profile(kind)?.identity?.identityScopeId === scope) {
          this.rateLimitFailures.add(scope);
          this.emit("profiles", { rateLimit: true });
        }
        throw e;
      } finally { this.rateLimitRequests.delete(scope); }
    })();
    this.rateLimitRequests.set(scope, request);
    return request;
  }

  /* ============================ 创建 ============================ */

  /**
   * 手动新建会话只能用运行时配置里勾选的模型；没有配置过 = 全部可选。
   * 不选模型时按运行时默认模型核对：默认模型没被勾选就要求明确选择。项目内部的角色会话不经过这里。
   */
  checkSelectableModel(kind: RuntimeKind, model: string | undefined): void {
    const allowed = this.store.settings().enabledModelsByRuntime?.[kind];
    if (!allowed) return;
    const profile = this.profile(kind);
    const effective = model?.trim() || (profile ? (profile.models.find((m) => m.isDefault) ?? (kind === "pi" ? profile.models[0] : undefined))?.id : undefined);
    if (!effective) throw new RuntimeError("运行时配置限定了可选模型，请选择一个已勾选的模型", 400, "RT_MODEL");
    if (!allowed.includes(effective)) throw new RuntimeError(`模型 ${effective} 没有在运行时配置中勾选，不能用于新建会话`, 403, "RT_MODEL");
  }

  setDraining(on: boolean, finishQueued = false): void {
    const was = this.draining;
    this.draining = on; this.finishQueuedOnDrain = on && finishQueued;
    this.store.audit({ type: on ? "drain-start" : "drain-release" });
    this.schedule();
    // 部署取消/失败时旧服务继续运行：排空期间压在队列里的首条消息要接着发
    if (was && !on) void this.resumeHeldOutboxes();
  }
  isDraining(): boolean { return this.draining; }

  private checkWorkspace(workspace: string, kind: RuntimeKind): string {
    if (!workspace.startsWith("/")) throw new RuntimeError("工作目录必须是绝对路径", 400, "RT_INPUT");
    if (!existsSync(workspace) || !statSync(workspace).isDirectory()) throw new RuntimeError(`工作目录不存在：${workspace}`, 400, "RT_INPUT");
    const real = realpathSync(workspace);
    const roots = this.workspaceRoots(kind);
    if (!roots.length) throw new RuntimeError("还没有配置允许的工作目录根（运行时 → 设置，仅本机可改）", 403, "RT_WORKSPACE");
    if (!underRoots(real, roots)) throw new RuntimeError(`工作目录不在允许的根范围内：${real}`, 403, "RT_WORKSPACE");
    return real;
  }

  /**
   * 新建会话时在网页里逐级浏览文件夹：只列允许的工作目录根之内的子目录（不含隐藏目录与文件）。
   * 不传 path 时列出各个根本身；对外入口也能用，不依赖本机的系统对话框。
   */
  browseFolders(kind: RuntimeKind, path?: string): FolderListing {
    const roots = this.workspaceRoots(kind);
    if (!roots.length) throw new RuntimeError("还没有配置允许的工作目录根（运行时 → 设置，仅本机可改）", 403, "RT_WORKSPACE");
    const realRoots = roots.flatMap((r) => { try { return [realpathSync(r)]; } catch { return []; } });
    if (!path) return { path: null, parent: null, roots, entries: realRoots.map((r) => ({ name: r, path: r })), truncated: false };
    if (!path.startsWith("/")) throw new RuntimeError("文件夹必须是绝对路径", 400, "RT_INPUT");
    let real: string;
    try { real = realpathSync(path); if (!statSync(real).isDirectory()) throw new Error("not a directory"); }
    catch { throw new RuntimeError(`文件夹不存在：${path}`, 400, "RT_INPUT"); }
    if (!underRoots(real, roots)) throw new RuntimeError(`文件夹不在允许的根范围内：${real}`, 403, "RT_WORKSPACE");
    const names: string[] = [];
    for (const d of readdirSync(real, { withFileTypes: true })) {
      if (d.name.startsWith(".")) continue;
      let dir = d.isDirectory();
      if (d.isSymbolicLink()) { try { const t = realpathSync(join(real, d.name)); dir = statSync(t).isDirectory() && underRoots(t, roots); } catch { dir = false; } }
      if (dir) names.push(d.name);
    }
    names.sort((a, b) => a.localeCompare(b, "zh-Hans-CN", { numeric: true, sensitivity: "base" }));
    const up = dirname(real);
    return {
      path: real, parent: up !== real && underRoots(up, roots) ? up : null, roots,
      entries: names.slice(0, FOLDER_LIST_MAX).map((name) => ({ name, path: join(real, name) })), truncated: names.length > FOLDER_LIST_MAX
    };
  }

  async create(input: CreateInput, actor: string): Promise<{ session: SessionBinding; operation: OperationRecord; replayed: boolean }> {
    const chatApprovalsReviewer = input.mode === "chat" && input.runtimeKind === "codex"
      ? (input.handoff ? input.chatApprovalsReviewer : undefined)
        ?? ((input.permissionMode ?? this.settings().defaultSessionByRuntime?.codex?.permissionMode) === "auto-review" ? "auto_review" as const : "user" as const) : undefined;
    if (input.mode === "chat") {
      if (input.roomRef || input.comparisonRef || input.projectRef || input.evaluation || input.role) throw new RuntimeError("问答会话只用于普通单聊", 400, "RT_INPUT");
      // 问答阶段只读、不建 worktree：要改文件时 upgradeSession 再新建能改文件的会话
      const { worktree: _wt, ...rest } = input;
      input = { ...rest, chatApprovalsReviewer, mode: "chat", permissionMode: readOnlyPermissionMode(input.runtimeKind) };
    }
    const key = String(input.idempotencyKey ?? "").trim();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) throw new RuntimeError("缺少有效的 idempotencyKey", 400, "RT_INPUT");
    // 网关超时后页面会用同一个键重试：第一次还没落盘时，重试若并发往下走会再检出一份 worktree（成了没人认领的孤儿）。
    // 同一个键排队：等前一次结束，再按已落盘的操作记录重放（或在前一次失败后重新创建）。
    for (let inflight = this.creating.get(key); inflight; inflight = this.creating.get(key)) await inflight.catch(() => undefined);
    const run = this.createOnce(input, actor, key);
    this.creating.set(key, run);
    try { return await run; }
    finally { if (this.creating.get(key) === run) this.creating.delete(key); }
  }

  /** 明确选择的 Git 目录优先。普通问答常从主项目的父目录起步，只在开始改时定位宿主登记的仓库。 */
  private async sessionWorktreeSource(input: CreateInput, workspace: string): Promise<GitWorkspaceInfo | undefined> {
    const info = await gitWorkspaceInfo(workspace);
    if (input.elementRemodel && info && info.repoRoot !== workspace) throw new RuntimeError("合己源码仓库根目录已变化，不能创建改造工作区", 409, "RT_WORKSPACE");
    if (info) return info;

    const repo = this.autoDeployObserver?.primaryRepo;
    if (repo && workspace === dirname(repo) && !input.elementRemodel) {
      // 重新校验真实路径与允许根，不能跟随已经换掉的仓库或退回父目录写入。
      const root = this.checkWorkspace(repo, input.runtimeKind);
      const project = root === repo ? await gitWorkspaceInfo(root) : undefined;
      if (project?.repoRoot === repo) return project;
      throw new RuntimeError("主项目仓库不可用，无法创建独立工作区", 409, "RT_WORKSPACE");
    }
    if (input.worktree || input.elementRemodel || (repo && (workspace === repo || insideRepo(repo, workspace)))) {
      throw new RuntimeError("工作目录不在 git 仓库里（或仓库还没有提交），不能用独立 worktree", 400, "RT_INPUT");
    }
    // 非项目目录里的普通任务沿用原目录。
    return;
  }

  private async createOnce(input: CreateInput, actor: string, key: string): Promise<{ session: SessionBinding; operation: OperationRecord; replayed: boolean }> {
    const attachments = this.attachments.resolve(input.attachmentIds, actor);
    const inputHash = this.imageInputHash(input, attachments);
    const origin = inputOrigin(input.origin, actor), segments = input.segments;
    const existing = this.store.operationByKey(key);
    if (existing) {
      if (existing.inputHash && existing.inputHash !== inputHash) throw new RuntimeError("idempotencyKey 已用于另一条消息或配置", 409, "RT_CONFLICT");
      if (existing.kind !== "create") throw new RuntimeError("idempotencyKey 已用于别的操作", 409, "RT_CONFLICT");
      sameOriginOrThrow(existing, origin);
      return { session: this.store.binding(existing.platformSessionId)!, operation: existing, replayed: true };
    }
    const scheduledFor = this.reservationTime(input.scheduledFor);
    if (scheduledFor && (input.roomRef || input.comparisonRef || input.projectRef || input.role || input.evaluation)) throw new RuntimeError("预约消息只支持普通单聊", 400, "RT_INPUT");
    const deferFirstTurn = !!scheduledFor || !!input.deferFirstTurn || (this.draining && !!input.deferWhenDraining);
    if (this.draining && !deferFirstTurn) throw new RuntimeError("服务即将重启（部署排空中），暂停新的创建；草稿已保留", 503, "RT_DRAINING");
    let selection = input.resolvedSelection;
    if (input.codexChoice && input.mode === "chat" && input.runtimeKind === "codex" && !input.handoff &&
        !input.recommendationRef && !input.roomRef && !input.projectRef && !input.comparisonRef && !input.role &&
        !input.evaluation && !input.internal && !scheduledFor && !segments?.length && origin.verified && origin.producer === "user.send") {
      const settings = this.settings();
      const profile = this.profile("codex");
      const automatic = codexAutoEnabled(input.codexChoice, settings);
      const evaluated: CodexDecisionResult = !attachments.some(isFileAttachment) && !input.recordSourceRefs?.length && !input.noteRef &&
        !input.elementRemodel && profile?.state === "executable" && profile.checkedAt === input.confirmedProfileVersion
        ? await this.codexDecisions.select({ stage: "chat", key, text: input.prompt,
            hasImages: !!attachments.length, models: this.codexCandidates(profile, !!attachments.length),
            allowed: settings.enabledModelsByRuntime?.codex, speed: input.speed }, !automatic) : {};
      if (this.shuttingDown) throw new RuntimeError("服务正在重启，请稍后重试", 503, "RT_DRAINING");
      const choice = resolveCodex("chat", input.codexChoice, this.settings(), { model: input.model, effort: input.effort }, evaluated.recommendation);
      input = { ...input, model: choice.model, effort: choice.effort };
      selection = { ...choice.selection, decision: evaluated.decision };
    }
    if (selection || input.codexChoice) this.checkSelectableModel(input.runtimeKind, input.model);
    const validated = this.validateCreate(input);
    const { profile, identity, prompt, model, effort, speed, permissionMode, permissions, evaluation, role } = validated;
    const generateTitle = !!this.titleWorker && !input.title?.trim() && !input.comparisonRef && !input.roomRef && !input.projectRef && !role && !evaluation;
    let workspace = validated.workspace;
    this.checkImageInput(profile, model, attachments);
    if (attachments.length && (input.roomRef || input.comparisonRef || input.projectRef || input.evaluation)) throw new RuntimeError("首期图片附件仅支持普通单会话", 400, "RT_INPUT");
    if (input.worktree && (input.roomRef || input.comparisonRef || input.projectRef || input.evaluation)) throw new RuntimeError("独立 worktree 只用于普通单会话", 400, "RT_INPUT");

    const now = new Date().toISOString();
    const platformSessionId = `rt-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    // 独立 worktree：从仓库的 main 切出这个会话专用的 worktree，会话在里面改（改动全属于它，可以由宿主提交）
    let worktree: SessionBinding["worktree"];
    let createdWorktree = false;
    const needsCheckout = !input.handoff?.adoptWorktree && (input.worktree || input.handoff?.reason === "upgrade");
    const info = needsCheckout ? await this.sessionWorktreeSource(input, workspace) : undefined;
    if (input.handoff?.adoptWorktree) {
      // 接续：沿用旧会话的 worktree 和分支（未提交的改动都在里面）；旧会话归档时不再删除它
      worktree = structuredClone(input.handoff.adoptWorktree);
    } else if (info) {
      if (!underRoots(info.repoRoot, this.workspaceRoots(input.runtimeKind))) throw new RuntimeError(`仓库根 ${info.repoRoot} 不在允许的工作目录根里，worktree 放不进去`, 400, "RT_INPUT");
      const base = await defaultBase(info.repoRoot, this.platformSha);
      // 子目录没提交进 base 时 worktree 里不会有它：检出前就拒绝，不用先检出再删
      if (info.subdir && !(await treeHasPath(info.repoRoot, base.commit, info.subdir))) throw new RuntimeError(`子目录 ${info.subdir} 没有提交进 ${base.ref}，worktree 里没有它`, 400, "RT_INPUT");
      const path = sessionWorktreePath(info.repoRoot, platformSessionId);
      const branch = sessionWorktreeBranch(platformSessionId);
      // 检出整个仓库可能要几十秒（大仓库、磁盘忙），放到会话落盘之后在后台做：创建请求马上返回，不撞网关超时。
      worktree = { repoRoot: info.repoRoot, path, branch, baseRef: base.ref, baseCommit: base.commit, subdir: info.subdir };
      createdWorktree = true;
      workspace = info.subdir ? join(path, info.subdir) : path;
    }
    const operationId = `op-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const clientMessageId = randomUUID();
    const turn: TurnRecord = { completionManaged: true, turnNo: 1, origin, status: "queued", operationId, promptPreview: bounded(prompt, LIMITS.preview).text, clientMessageId, ...(effort ? { effort } : {}), ...(speed ? { speed } : {}) };
    const binding: SessionBinding = {
      ...(selection ? { codexSelection: selection } : {}),
      platformSessionId, runtimeKind: input.runtimeKind, runtimeProfileId: profile.profileId, hostId: profile.hostId,
      identityScopeId: identity.identityScopeId, sourceMode: "platform-managed", executionMode: "runtime-native",
      title: input.title?.trim() ? bounded(input.title.trim(), 80).text : generateTitle ? "正在生成标题…" : autoSessionTitle(prompt),
      titleSource: input.title?.trim() ? "user" : generateTitle ? "pending" : "prompt",
      ...(generateTitle ? { titleGeneration: pendingSessionTitle(bounded(prompt, LIMITS.message).text) } : {}),
      // 外部连接是平台级能力：新会话默认带上，账号授权见设置 → 外部连接；仅显式传 false 才关闭。
      ...(input.capabilityGateway !== false ? {capabilityGateway:true} : {}),
      ...(input.internal ? { internal: true as const } : {}),
      ...(input.browserProfileId ? { browserProfileId: input.browserProfileId } : {}),
      workspace, ...(model ? { requestedModel: model } : {}), ...(effort ? { requestedEffort: effort } : {}), ...(speed ? { requestedSpeed: speed } : {}), permissionMode, permissionLabel: permissions.label, ...(input.mode === "chat" && input.chatApprovalsReviewer ? { chatApprovalsReviewer: input.chatApprovalsReviewer } : {}),
      ...(input.runtimeKind === "pi" ? { piPermissionPolicyVersion: 1 as const } : {}),
      ...(input.projectRef ? { projectRef: input.projectRef } : {}),
      ...(input.comparisonRef ? { comparisonRef: input.comparisonRef } : {}),
      ...(input.roomRef ? { roomRef: input.roomRef } : {}),
      ...(input.noteRef ? { noteRef: input.noteRef } : {}),
      ...(input.recordSourceRefs ? {recordSourceRefs:structuredClone(input.recordSourceRefs)} : {}),
      ...(input.platformSkillsExclude?.length ? { platformSkillsExclude: [...input.platformSkillsExclude] } : {}),
      ...(input.recommendationRef ? { recommendationRef: structuredClone(input.recommendationRef) } : {}),
      ...(input.locale === "en" ? { locale: "en" as const } : {}),
      ...(input.mode === "chat" ? { mode: "chat" as const } : {}),
      ...(input.mode === "chat" && input.elementRemodel ? { elementRemodel: true as const } : {}),
      ...(worktree ? { worktree } : {}),
      ...(input.handoff?.phasePlan ? { phasePlan: structuredClone(input.handoff.phasePlan) } : {}),
      // 接续带过来的「本会话全部批准」：随会话一起落盘，第一轮派发前就生效（否则第一条工具请求照样等人审批）
      ...(input.handoff?.approvalGrant ? { approvalGrant: { ...input.handoff.approvalGrant, carriedFrom: input.handoff.from.platformSessionId } } : {}),
      ...(input.handoff ? { handoff: { from: input.handoff.from, at: input.handoff.at, reason: input.handoff.reason, ...(input.handoff.idleMs !== undefined ? { idleMs: input.handoff.idleMs } : {}), ...(input.handoff.contextTokens !== undefined ? { contextTokens: input.handoff.contextTokens } : {}) } } : {}),
      ...(input.admissionClass ? { admissionClass: input.admissionClass } : {}),
      ...(evaluation ? { evaluation } : {}),
      ...(input.evaluationPolicyHash ? { evaluationPolicyHash: input.evaluationPolicyHash } : {}),
      ...(role ? { role: {
        definitionRef: role.definitionRef, templateVersion: role.templateVersion, instructionsHash: `sha256:${createHash("sha256").update(role.instructions, "utf8").digest("hex")}`,
        injection: input.runtimeKind === "codex" ? "codex.developerInstructions" as const : input.runtimeKind === "pi" ? "pi.appendSystemPrompt" as const : input.runtimeKind === "antigravity" ? "antigravity.systemPrompt.append" as const : input.runtimeKind === "qodercn" ? "qodercn.systemPrompt.append" as const : "claude.systemPrompt.append" as const,
        evidence: { requested: true as const, runtimeConfirmed: "not_collected" as const }
      } } : {}),
      createdAt: { at: now, source: "platform" }, lastActivityAt: { at: now, source: "platform" },
      ...(origin.kind === "user" && (!deferFirstTurn || scheduledFor) ? { lastUserMessageAt: now } : {}),
      bindingRevision: 1, creationOperationId: operationId, status: "creating", statusReason: createdWorktree ? PREPARING_WORKTREE : "提交中",
      observation: "live", turns: deferFirstTurn ? [] : [turn], coverage: "complete",
      ...(scheduledFor ? { scheduledCreate: true as const, outbox: [{ messageId: createHash("sha256").update(`first:${key}`).digest("hex").slice(0, 32), prompt, scheduledFor, actor, ...originFields(origin, segments), createdAt: now, ...(attachments.length ? { attachments } : {}), ...(effort ? { effort } : {}), ...(speed ? { speed } : {}) }] } : {})
    };
    // Claude / Pi：平台预先分配原生会话 ID，响应丢失或重启后可按 ID 核对，不会建第二份
    const presetSessionId = input.runtimeKind !== "codex" && input.runtimeKind !== "antigravity" && input.runtimeKind !== "qodercn" ? randomUUID() : undefined;
    const op: OperationRecord = {
      ...(input.upgradeInputHash ? { upgradeInputHash: input.upgradeInputHash } : {}),
      operationId, idempotencyKey: key, inputHash, ...(attachments.length ? { imageInput: { prompt, attachmentIds: attachments.map(a => a.attachmentId), owner: actor, model, effort } } : {}), kind: "create", platformSessionId, state: "prepared", createdAt: now, updatedAt: now, turnNo: 1, ...originFields(origin, segments),
      ...(presetSessionId ? { presetNativeId: presetSessionId } : {}),
      steps: [{ at: now, step: "prepared", detail: `${RUNTIME_LABEL[input.runtimeKind]} · ${workspace}${presetSessionId ? ` · 预分配会话 ID ${presetSessionId}` : ""}` }]
    };
    // 先持久化操作记录，再创建原生会话（§4.2 第 4 步）；角色正文先于绑定落盘，续聊与重启恢复都从这里取
    if (role) this.store.putRole(platformSessionId, role.instructions);
    if (deferFirstTurn) {
      // 群聊等人类 @；普通单聊在部署排空时只建会话、把首条消息放进排队，部署结束后再由新进程发出。
      binding.status = "idle"; binding.statusReason = scheduledFor ? "等待预约发送" : input.roomRef ? "等待人类 @" : "等待部署完成后发送";
      op.state = "confirmed"; delete op.turnNo;
      const publication = this.store.createSessionOperation(binding, op);
      if (!publication.replayed && worktree && createdWorktree) this.prepareSessionWorktree(platformSessionId, worktree);
      // 首条消息的图片先绑定到会话，排队消息出队时还要用
      this.attachments.attach(attachments.map(a => a.attachmentId), actor, platformSessionId);
      if (binding.handoff?.from?.platformSessionId) {
        try { this.attachments.inheritSession(binding.handoff.from.platformSessionId, platformSessionId); } catch { /* 继承附件引用失败不阻断创建 */ }
      }
      this.emit("directory", {});
      this.emit("session", { platformSessionId });
      setImmediate(() => this.titleWorker?.wake());
      if (scheduledFor) void this.drainOutbox(platformSessionId);
      return publication;
    }
    if (!binding.evaluation && !binding.role && !binding.roomRef && !binding.projectRef && !binding.comparisonRef) {
      const user = extractUserContent({ kind: "message", role: "user", text: prompt, ...originFields(origin, segments) });
      const previous = user && binding.handoff?.from ? previousProposal(this.store.events(binding.handoff.from.platformSessionId)) : "";
      const confirmed = captureConfirmedPlan(binding.phasePlan, binding.title, 1, user, previous);
      if (confirmed) binding.phasePlan = confirmed;
    }
    const publication = this.store.createSessionOperation(binding, op);
    if (publication.replayed) return publication;
    // 先登记「检出中」再登记首轮：schedule 跳过检出中的会话，检出完成后再排队派发
    if (worktree && createdWorktree) this.prepareSessionWorktree(platformSessionId, worktree);
    this.attachments.attach(attachments.map(a => a.attachmentId), actor, platformSessionId);
    if (binding.handoff?.from?.platformSessionId) {
      try { this.attachments.inheritSession(binding.handoff.from.platformSessionId, platformSessionId); } catch { /* 继承附件引用失败不阻断创建 */ }
    }
    this.recordCodexSelection(binding, now);
    const userEvent = this.store.upsertEvent(platformSessionId, {
      displayTurnNo: 1 + this.upgradeRoundOffset(binding), ...originFields(origin, segments),
      key: `user:${clientMessageId}`, kind: "message", role: "user", text: bounded(prompt, LIMITS.message).text, ...(attachments.length ? { attachments } : {}),
      source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", recordedAt: now, occurredAt: now, turnNo: 1
    });
    // 用户消息也走实时流：页面发送后不重新拉取对话，不推送就要等刷新才看到自己发的这条
    if (userEvent) this.emit("event", { platformSessionId, event: userEvent });
    this.store.audit({ type: "create", platformSessionId, runtimeKind: input.runtimeKind, workspace, ...(worktree ? { worktree: { branch: worktree.branch, baseRef: worktree.baseRef, baseCommit: worktree.baseCommit } } : {}), model: model ?? null, effort: effort ?? null, ...(speed ? { speed } : {}), permissionMode, actor, producer: origin.producer, channel: origin.channel, operationId });
    this.pendingPrompts.set(operationId, { prompt, ...(attachments.length ? { attachmentIds: attachments.map(a => a.attachmentId) } : {}), ...(presetSessionId ? { presetSessionId } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
    // 创建响应先离开进程，首轮再启动：同步阶段只登记共享队列的排队意图（跨 manager 的优先级要马上可见），
    // 真正的 dispatch（operations/bindings 整表 fsync、会话/目录广播、driver.startTurn）留到 setImmediate。
    // 以前 schedule() 会同步执行到 dispatch() 的第一个 await，真实 runtime 的这段要几百毫秒到数秒；
    // POST 因此会等到原生进程已经跑起来才返回，页面显示「创建成功」时工具已经执行了好几轮。
    try { this.schedule({ dispatch: false }); } catch (e) { console.error("创建后登记首轮排队失败：", e); }
    setImmediate(() => {
      try { this.schedule(); } catch (e) { console.error("创建后排空首轮失败：", e); }
      try { this.emit("directory", {}); } catch (e) { console.error("创建后广播目录失败：", e); }
    });
    // Yield creation first; title completion never delays the first native turn.
    setImmediate(() => this.titleWorker?.wake());
    return { session: this.store.binding(platformSessionId)!, operation: this.store.operation(operationId)!, replayed: false };
  }

  /** 后台检出会话 worktree（会话已落盘）。完成前 schedule 不派发这个会话；失败把会话和排队的首轮标成失败。 */
  private prepareSessionWorktree(pid: string, wt: NonNullable<SessionBinding["worktree"]>): void {
    const job = (async () => {
      let failure: string | undefined;
      try {
        await this.addSessionWorktree(wt.repoRoot, wt.path, wt.branch, wt.baseCommit);
        const inner = wt.subdir ? join(wt.path, wt.subdir) : wt.path;
        if (!existsSync(inner)) failure = `子目录 ${wt.subdir} 没有提交进 ${wt.baseRef}，worktree 里没有它`;
      } catch (e) {
        const msg = (e as Error).message || String(e);
        failure = msg.startsWith("创建 worktree 失败") ? msg : `创建 worktree 失败：${msg}`;
      } finally { this.preparingWorktrees.delete(pid); }
      const b = this.store.binding(pid);
      if (!b || b.archived) {
        // 检出期间会话被删除：worktree 没人认领，直接删掉（没有任何改动）
        if (!failure && !b) await removeSessionWorktree(wt.repoRoot, wt.path, wt.branch).catch(() => undefined);
        return;
      }
      if (failure) { this.failWorktreePrep(pid, failure); return; }
      if (b.statusReason === PREPARING_WORKTREE) {
        this.store.updateBinding(pid, (x) => { if (x.statusReason === PREPARING_WORKTREE) x.statusReason = "提交中"; }, undefined, { bump: false });
        this.emit("session", { platformSessionId: pid });
      }
      this.schedule();
    })().catch((e) => { console.error(`会话 worktree 检出收尾出错（${pid}）：`, e); });
    this.preparingWorktrees.set(pid, job);
  }

  private failWorktreePrep(pid: string, reason: string): void {
    const now = new Date().toISOString();
    for (const op of this.store.allOperations()) {
      if (op.platformSessionId !== pid || (op.state !== "prepared" && op.state !== "queued") || !this.pendingPrompts.has(op.operationId)) continue;
      this.pendingPrompts.delete(op.operationId);
      this.store.stepOperation(op.operationId, "worktree-failed", reason, "failed", `${reason}（未执行）`);
      if (op.turnNo) this.finishTurn(pid, op.turnNo, { status: "failed", reason }, false);
    }
    this.store.updateBinding(pid, (x) => {
      x.status = x.nativeSessionId ? "idle" : "failed";
      x.statusReason = reason;
      if (x.outbox?.length && !x.outboxPaused) x.outboxPaused = { at: now, reason };
    });
    this.store.audit({ type: "worktree-prepare-failed", platformSessionId: pid, reason });
    this.emit("session", { platformSessionId: pid });
    this.emit("directory", {});
  }

  /** 判断某运行时是否已在「设置 › 会话及回复 › 运行时优先级」中停用 */
  isRuntimeDisabled(kind: RuntimeKind): boolean {
    const list = this.settings().newSessionPreferences?.disabledRuntimes;
    return Array.isArray(list) && list.includes(kind);
  }

  /** 创建前的全部校验（不落盘）：单个创建与对比组的整组预检共用 */
  preflightCreate(input: Omit<CreateInput, "idempotencyKey">): void { this.validateCreate(input); }

  private validateCreate(input: Omit<CreateInput, "idempotencyKey">) {
    if (!RUNTIME_KINDS.includes(input.runtimeKind)) throw new RuntimeError("runtimeKind 只能是 codex、pi、antigravity 或 qodercn", 400, "RT_INPUT");
    const isContinuation = !!input.handoff && input.handoff.reason !== "relay";
    if (!isContinuation && !input.allowDisabledRuntime && this.isRuntimeDisabled(input.runtimeKind)) {
      throw new RuntimeError(`${RUNTIME_LABEL[input.runtimeKind]} 已在「设置 › 会话及回复 › 运行时优先级」中停用，无法新建会话`, 409, "RT_RUNTIME_DISABLED");
    }
    const profile = this.profile(input.runtimeKind);
    if (input.browserProfileId !== undefined && (input.runtimeKind !== "pi" || typeof input.browserProfileId !== "string" || !profile?.browserProfiles?.some(p => p.id === input.browserProfileId))) throw new RuntimeError("所选浏览器配置不可用，请重新检查运行时配置", 400, "RT_INPUT");
    if (!profile) throw new RuntimeError(`还没检查过 ${RUNTIME_LABEL[input.runtimeKind]} 的连接`, 409, "RT_PROFILE");
    if (profile.checkedAt !== input.confirmedProfileVersion) throw new RuntimeError("运行时配置在确认之后重新检查过，请核对后重新确认", 409, "RT_PROFILE_CHANGED");
    if (profile.state !== "executable") throw new RuntimeError(`${RUNTIME_LABEL[input.runtimeKind]} 当前不可执行：${profile.stateReason}`, 409, "RT_PROFILE");
    const missing = REQUIRED_FOR_CREATE.filter((c) => profile.capabilities[c]?.status !== "supported");
    if (missing.length) throw new RuntimeError(`缺少必需能力：${missing.join("、")}`, 409, "RT_INCOMPATIBLE");
    if (!profile.identity) throw new RuntimeError("账号身份未确定，不能创建", 409, "RT_PROFILE");
    const workspace = this.checkWorkspace(String(input.workspace ?? "").trim(), input.runtimeKind);
    const prompt = String(input.prompt ?? "");
    if (!prompt.trim() && !input.attachmentIds?.length) throw new RuntimeError("首条消息不能为空", 400, "RT_INPUT");
    if (prompt.length > 100_000) throw new RuntimeError("首条消息过长（上限 100000 字符）", 400, "RT_INPUT");
    const model = input.model?.trim() || (input.runtimeKind === "pi" ? (profile.models.find((m) => m.isDefault)?.id ?? profile.models[0]?.id) : undefined);
    if (model && !profile.models.some((m) => m.id === model)) throw new RuntimeError(`该 runtime 没有报告这个模型：${model}`, 400, "RT_INPUT");
    const effort = this.checkEffort(profile, model, input.effort);
    const speed = this.checkSpeed(input.runtimeKind, input.speed, this.supportsFast(profile, model));
    const savedPerm = !input.permissionMode && !input.evaluation && !input.projectRef && !input.role && !input.comparisonRef && !input.roomRef
      ? this.settings().defaultSessionByRuntime?.[input.runtimeKind]?.permissionMode || undefined
      : undefined;
    const validSavedPerm = savedPerm && permissionOption(input.runtimeKind, savedPerm) && (!profile.permissionOptions || profile.permissionOptions.some((p) => p.id === savedPerm))
      ? savedPerm as typeof input.permissionMode
      : undefined;
    const permissionMode = effectivePermissionMode({ ...input, ...(validSavedPerm ? { permissionMode: validSavedPerm } : {}) });
    const permissions = permissionOption(input.runtimeKind, permissionMode);
    if (!permissions || (input.permissionMode && profile.permissionOptions && !profile.permissionOptions.some((p) => p.id === permissionMode))) throw new RuntimeError("该运行时不支持所选权限模式，请重新检查连接", 400, "RT_INPUT");
    let evaluation: EvaluationBoundary | undefined;
    if (input.evaluation) {
      try {
        if (!evaluationPermission(input.runtimeKind, permissionMode)) throw new Error("Evaluation cannot use permissions that bypass host protection");
        evaluation = normalizeEvaluation(workspace, input.evaluation);
      } catch (error) { throw new RuntimeError((error as Error).message, 409, "RT_EVALUATION"); }
    }
    if (input.evaluationPolicyHash && (!evaluation || this.evaluationPolicy(input.runtimeKind)?.policyHash !== input.evaluationPolicyHash)) throw new RuntimeError("Evaluation policy 未确定或保护策略已变化", 409, "RT_EVALUATION");
    if (input.recommendationRef) {
      const r = input.recommendationRef;
      if (input.noteRef || typeof r.taskId !== "string" || !r.taskId.trim() || r.taskId.length > 200 || !Number.isSafeInteger(r.revision) || r.revision < 1 || typeof r.title !== "string" || !r.title.trim() || typeof r.requirement !== "string" || !r.requirement.trim() || !Array.isArray(r.sources) || !r.sources.length || r.sources.some(n => typeof n.noteId !== "string" || !n.noteId.trim() || typeof n.text !== "string" || typeof n.inputHash !== "string") || new Set(r.sources.map(n => n.noteId)).size !== r.sources.length) throw new RuntimeError("推荐任务引用格式不对", 400, "RT_INPUT");
    }
    if(input.recordSourceRefs!==undefined && (!Array.isArray(input.recordSourceRefs)||input.recordSourceRefs.length>100||input.recordSourceRefs.some(r=>!r||r.kind!=='note'&&r.kind!=='google'||r.kind==='note'&&(!r.noteId||typeof r.noteId!=='string')||r.kind==='google'&&[r.accountId,r.calendarId,r.eventId].some(v=>typeof v!=='string'||!v))))throw new RuntimeError("记录来源格式不对",400,"RT_INPUT");
    if (input.noteRef !== undefined && (typeof input.noteRef?.noteId !== "string" || !input.noteRef.noteId.trim() || input.noteRef.noteId.length > 200)) throw new RuntimeError("待办引用格式不对", 400, "RT_INPUT");
    const role = input.role;
    if (role) {
      if (!String(role.instructions ?? "").trim()) throw new RuntimeError("角色指令不能为空", 400, "RT_INPUT");
      if (role.instructions.length > 60_000) throw new RuntimeError("角色指令过长（上限 60000 字符）", 400, "RT_INPUT");
      // 角色指令必须由 runtime 实际支持的通道注入；不支持时不退回为"拼进首条消息"
      if (profile.capabilities.roleInstructions?.status !== "supported") throw new RuntimeError(`${RUNTIME_LABEL[input.runtimeKind]} 所选版本未确认支持角色指令注入：${profile.capabilities.roleInstructions?.reason ?? "未探测"}`, 409, "RT_INCOMPATIBLE");
    }
    return { profile, identity: profile.identity, workspace, prompt, model, effort, speed, permissionMode, permissions, evaluation, role };
  }

  /** 尚未发出的 prompt 只在内存里：重启后不自动重发（§4.4） */
  /** Host policy identity, never accepted from an Agent report or capability checkbox. */
  evaluationPolicy(kind: RuntimeKind): { policyHash: string; channels: string[] } | undefined {
    const profile = this.profile(kind), policy = this.drivers[kind].evaluationPolicy?.();
    if (!profile || !policy?.version?.trim() || !Array.isArray(policy.channels) || !policy.channels.length || policy.channels.some((c) => typeof c !== "string" || !c.trim()) || new Set(policy.channels).size !== policy.channels.length) return;
    const channels = [...policy.channels].sort();
    const descriptor = { runtimeKind: kind, version: policy.version, channels, binaryPath: profile.binaryPath ?? null, binaryVersion: profile.binaryVersion ?? null, sdkVersion: profile.sdkVersion ?? null, transport: profile.transport };
    return { policyHash: `sha256:${createHash("sha256").update(JSON.stringify(descriptor)).digest("hex")}`, channels };
  }

  /** 开启平台技能时的技能目录；未开启为 undefined */
  private platformSkillsRoot: string | undefined;
  /** 技能开关（设置里禁用的技能不展开、不进首轮目录）；没配置存盘位置时为 undefined */
  platformSkillSwitches: PlatformSkillSwitches | undefined;
  private publicMemoryProvider: ((ctx: { runtimeKind: RuntimeKind; workspace: string; repoRoot?: string; prompt?: string; onlyScenes?: readonly ("ui" | "family" | "deploy")[] }) => { text: string; count: number; onDemand?: number; rules?: import("./memory-enforcement.js").ActiveRule[]; sceneSupplement?: boolean; /** 这次送到模型面前的记忆编号（记忆 harness 台账用） */ topicIds?: string[] } | null | undefined) | undefined;
  /** 平台公共记忆：新会话首轮把已确认的条目补进提示词（和技能目录同一条路径）。提供者必须同步、不抛错；返回空表示不注入。 */
  setPublicMemoryProvider(fn: RuntimeSessionManager["publicMemoryProvider"]): void { this.publicMemoryProvider = fn; }
  /** 开关开启时，每轮人发消息按确定性匹配主动补载尚未送过的按需条目（合并 ui / family / deploy 场景补载）。 */
  private publicMemorySupplementProvider: ((ctx: { runtimeKind: RuntimeKind; workspace: string; repoRoot?: string; prompt: string; excludeTopicIds: readonly string[]; extraScenes?: readonly ("ui" | "family" | "deploy")[] }) => { active: boolean; block: { text: string; count: number; topicIds?: string[] } | null } | null | undefined) | undefined;
  setPublicMemorySupplementProvider(fn: RuntimeSessionManager["publicMemorySupplementProvider"]): void { this.publicMemorySupplementProvider = fn; }
  /** 上下文压缩后下一轮人发消息重新注入强约束与本会话已命中条目（受开关控制）。 */
  private publicMemoryReinjectProvider: ((ctx: { runtimeKind: RuntimeKind; workspace: string; repoRoot?: string; topicIds: readonly string[] }) => { text: string; count: number; topicIds?: string[] } | null | undefined) | undefined;
  setPublicMemoryReinjectProvider(fn: RuntimeSessionManager["publicMemoryReinjectProvider"]): void { this.publicMemoryReinjectProvider = fn; }
  /** 强约束规则的最新版本（按记忆编号查）：回合结束检查时用它替换首轮登记的快照；没装或读不到就照登记时的查。 */
  private publicMemoryRuleResolver: RuleResolver | undefined;
  setPublicMemoryRuleResolver(fn: RuleResolver | undefined): void { this.publicMemoryRuleResolver = fn; }
  /** 这个会话现在要查的规则：首轮登记了哪几条 × 这几条现在的规则。 */
  private currentRules(pid: string, events?: readonly ProjectedEvent[]): ActiveRule[] {
    return refreshActiveRules(activeRulesOf(events ?? this.store.events(pid)), this.publicMemoryRuleResolver);
  }
  /** 用户对已出稿件的明确意见，跨需求提示必须由宿主固定词表生成。 */
  private designFeedback?: {
    record(turn: { session: string; turnNo: number; prompt: string; candidates: PlatformDesignCandidate[] }): void;
    guidance(appIds: string[]): string[];
  };
  setDesignFeedback(provider: RuntimeSessionManager["designFeedback"]): void { this.designFeedback = provider; }
  /** 界面改动授权的读取方（宿主 apps/web/src/design-grants.ts）：按会话给出已确认的高保真稿与绑定的合同。读失败当没有。 */
  private designGrantsProvider: ((platformSessionId: string) => SessionDesignGrant[]) | undefined;
  setDesignGrantsProvider(fn: RuntimeSessionManager["designGrantsProvider"]): void { this.designGrantsProvider = fn; }
  private designGrantsFor(platformSessionId: string): SessionDesignGrant[] {
    try { return this.designGrantsProvider?.(platformSessionId) ?? []; } catch { return []; }
  }
  /** 公共记忆观察（只读）：注入发生（首轮 / 场景补载）/ 会话里出现一次工具调用 / 一轮结束（即时提炼用）/ 强约束检查完成一次（记忆 harness 台账用）。出错只丢统计，不影响会话。 */
  private publicMemoryObserver: { injected?: (ctx: { platformSessionId: string; runtimeKind: RuntimeKind; turnNo?: number; /** first = 首轮注入；scene = 场景补载；supplement = 按需主动补载；reinject = 压缩后重注入 */ kind?: "first" | "scene" | "supplement" | "reinject"; topicIds?: string[]; ruleIds?: string[]; onDemand?: number }) => void; turnEnded?: (ctx: { platformSessionId: string; runtimeKind: RuntimeKind; turnNo: number; status: string }) => void; tool?: (ctx: { platformSessionId: string; runtimeKind: RuntimeKind; key: string; name?: string; input?: string; turnNo?: number }) => void; enforced?: (ctx: { platformSessionId: string; runtimeKind: RuntimeKind; topicId: string; ruleId: string; pass: boolean }) => void; /** 回合结束的强约束检查做完一次：每条登记规则一个结果（记忆 harness 台账用，只读） */ checked?: (ctx: MemoryCheckObservation) => void } | undefined;
  setPublicMemoryObserver(o: RuntimeSessionManager["publicMemoryObserver"]): void { this.publicMemoryObserver = o; }
  /** 模型判定的强约束规则（DeepSeek 按四要素写的、没有对应代码的）由谁来判；不设置就只查代码规则。 */
  private modelRuleJudge: ModelRuleJudge | undefined;
  setModelRuleJudge(fn: ModelRuleJudge | undefined): void { this.modelRuleJudge = fn; }
  /** 取证项读取器（原生 App 发布状态、线上部署状态）：模型判定的规则按功能事实核对，不只看回复措辞。 */
  setEvidenceReaders(readers: ProbeReaders): void { this.evidenceReaders = readers; }
  private pendingPrompts = new Map<string, { prompt: string; attachmentIds?: string[]; presetSessionId?: string; model?: string; effort?: string }>();

  private imageInputHash(input: { codexChoice?: CodexChoice; upgradeInputHash?: string; prompt: string; model?: string; effort?: string; speed?: CodexSpeed; workspace?: string; runtimeKind?: string; capabilityGateway?: boolean; browserProfileId?: string; permissionMode?: string; role?: unknown; noteRef?: unknown; recordSourceRefs?: unknown; recommendationRef?: unknown; scheduledFor?: string }, images: ImageAttachment[]): string {
    return createHash("sha256").update(JSON.stringify({ codexChoice: input.codexChoice, upgradeInputHash: input.upgradeInputHash, prompt: input.prompt, images: images.map(a => ({id: a.attachmentId, hash: a.sha256})), model: input.model ?? null, effort: input.effort ?? null, ...(input.speed !== undefined ? { speed: input.speed } : {}), workspace: input.workspace ?? null, runtime: input.runtimeKind ?? null, permission: input.permissionMode ?? null, ...(input.capabilityGateway?{capabilityGateway:true}:{}), ...(input.browserProfileId ? { browserProfileId: input.browserProfileId } : {}), role: input.role ?? null, ...(input.recordSourceRefs?{recordSourceRefs:input.recordSourceRefs}:{}), ...(input.scheduledFor !== undefined ? { scheduledFor: input.scheduledFor } : {}), ...(input.recommendationRef ? { recommendationRef: input.recommendationRef } : {}) })).digest("hex");
  }
  private checkImageInput(profile: RuntimeProfile, model: string | undefined, attachments: ImageAttachment[]): void {
    const images = attachments.filter((a) => !isFileAttachment(a));
    if (!images.length) return;
    if (profile.capabilities.imageInput?.status !== "supported" || !this.modelOption(profile, model)?.inputModalities?.includes("image")) throw new RuntimeError("所选运行时或模型未确认支持图片输入，请选择支持图片的模型或移除图片", 409, "RT_IMAGE_UNSUPPORTED");
    if (profile.runtimeKind === "claude-code") for (const image of images) {
      if (image.width > 8000 || image.height > 8000) throw new RuntimeError(`${image.originalName}：Claude 图片单边不能超过 8000 像素`, 400, "RT_IMAGE_LIMIT");
      if (4 * Math.ceil(image.byteSize / 3) > 10_000_000) throw new RuntimeError(`${image.originalName}：Claude 图片 base64 编码后不能超过 10 MB，请使用较小图片`, 400, "RT_IMAGE_LIMIT");
    }
  }
  private appendAttachedFilesPrompt(prompt: string, files: MaterializedSessionFile[]): string {
    if (!files.length) return prompt;
    const block = [
      "【用户上传的文件附件（本机只读路径，可直接读取分析）】",
      ...files.map((f) => `- ${f.originalName}（${f.label}，${formatAttachmentBytes(f.byteSize)}，attachmentId: ${f.attachmentId}）：${f.path}`)
    ].join("\n");
    return prompt.trim() ? `${prompt}\n\n${block}` : block;
  }

  /** 推理强度只接受该模型报告支持的值；模型没报告支持就拒绝，不悄悄忽略 */
  private checkEffort(profile: RuntimeProfile, model: string | undefined, effort: string | undefined): string | undefined {
    const e = effort?.trim() || undefined;
    if (!e) return undefined;
    const m = this.modelOption(profile, model);
    if (!m?.efforts?.length) throw new RuntimeError(`模型 ${model ?? "（runtime 默认）"} 没有报告可选的推理强度`, 400, "RT_INPUT");
    if (!m.efforts.includes(e)) throw new RuntimeError(`模型 ${m.id} 不支持推理强度 ${e}（可选：${m.efforts.join("、")}）`, 400, "RT_INPUT");
    return e;
  }

  // 不用目录第一项猜默认模型，也不把未知的实际模型当成请求的模型。
  private supportsFast(profile: RuntimeProfile | undefined, model: string | undefined): boolean {
    return profile?.runtimeKind === "codex" && profile.state === "executable"
      && profile.models.some(m => (model ? m.id === model : m.isDefault) && m.supportsFast === true);
  }

  private checkSpeed(kind: RuntimeKind, speed: CodexSpeed | undefined, supported: boolean): CodexSpeed | undefined {
    if (speed === undefined) return;
    if (kind !== "codex" || (speed !== "standard" && speed !== "fast")) throw new RuntimeError("只有 Codex 可选标准或加速", 400, "RT_INPUT");
    if (speed === "fast" && !supported) throw new RuntimeError("当前账号或模型不支持加速，请使用标准速度", 400, "RT_INPUT");
    return speed;
  }

  private sessionSupportsFast(profile: RuntimeProfile | undefined, b: SessionBinding): boolean {
    return profile?.identity?.identityScopeId === b.identityScopeId && this.supportsFast(profile, b.effectiveModel ?? b.requestedModel);
  }

  private sessionSpeed(b: SessionBinding, speed: CodexSpeed | undefined, profile: RuntimeProfile | undefined): CodexSpeed | undefined {
    const supported = this.sessionSupportsFast(profile, b);
    // 显式选择（包括已入队的快照）必须可用。旧选择失效时，新消息按标准发送。
    if (speed !== undefined) return this.checkSpeed(b.runtimeKind, speed, supported);
    return b.requestedSpeed === "fast" && !supported ? "standard" : b.requestedSpeed;
  }

  private modelOption(profile: RuntimeProfile | undefined, model: string | undefined) {
    if (!profile) return undefined;
    return model ? profile.models.find((m) => m.id === model) : profile.models.find((m) => m.isDefault) ?? profile.models[0];
  }

  /**
   * 会话所用模型在 runtime 模型目录里的那一项（决定可选的推理强度）。
   * 先按实际模型找（runtime 改道时以实际为准）；找不到再按创建时请求的目录 ID；都没指定就是默认模型。
   * Claude 的目录用别名（opus / sonnet / default），init 回报的实际模型是完整型号（claude-opus-5-5），只按实际模型会找不到。
   */
  private sessionModelOption(profile: RuntimeProfile | undefined, b: Pick<SessionBinding, "effectiveModel" | "requestedModel">) {
    if (!profile) return undefined;
    const byId = (id: string | undefined) => id ? profile.models.find((m) => m.id === id) : undefined;
    return byId(b.effectiveModel) ?? byId(b.requestedModel) ?? (b.requestedModel ? undefined : this.modelOption(profile, undefined));
  }


  /* ============================ 对比组 ============================ */

  /**
   * 同一首条消息并行发给 2~4 条通道。整组先预检，任何一条不合格就整组拒绝（不建一半）；
   * 每条通道的幂等键由组键派生（<组键>-L<n>），响应丢失后重放会逐条核对、补齐缺的，不重复创建。
   * 首期只读隔离：各通道权限固定为该运行时的只读模式。并发仍受每个 runtime 的上限约束，多出的排队。
   */
  async createComparison(input: ComparisonInput, actor: string): Promise<{ group: ComparisonGroup; replayed: boolean }> {
    const key = String(input.idempotencyKey ?? "").trim();
    if (!/^[A-Za-z0-9_-]{8,76}$/.test(key)) throw new RuntimeError("缺少有效的 idempotencyKey", 400, "RT_INPUT");
    const prompt = String(input.prompt ?? "");
    const promptHash = `sha256:${createHash("sha256").update(prompt, "utf8").digest("hex")}`;
    const existing = this.store.comparisonByKey(key);
    if (existing) {
      if (existing.promptHash !== promptHash) throw new RuntimeError("idempotencyKey 已用于另一组对比", 409, "RT_CONFLICT");
      if (existing.lanes.some((l) => !l.platformSessionId && !l.error)) await this.createLanes(existing.groupId, prompt, input.confirmedProfileVersions, actor);
      return { group: this.store.comparison(existing.groupId)!, replayed: true };
    }
    if (this.draining) throw new RuntimeError("服务即将重启（部署排空中），暂停新的创建；草稿已保留", 503, "RT_DRAINING");
    const lanes = Array.isArray(input.lanes) ? input.lanes : [];
    if (lanes.length < 2 || lanes.length > COMPARE_MAX_LANES) throw new RuntimeError(`对比需要 2~${COMPARE_MAX_LANES} 条通道`, 400, "RT_INPUT");
    const workspace = String(input.workspace ?? "").trim();
    const isolation = input.isolation ?? "read-only";
    if (isolation !== "read-only" && isolation !== "worktree") throw new RuntimeError("isolation 只能是 read-only 或 worktree", 400, "RT_INPUT");
    const normalized: ComparisonLane[] = lanes.map((l, i) => {
      if (!RUNTIME_KINDS.includes(l?.runtimeKind)) throw new RuntimeError(`通道 ${i + 1}：runtimeKind 只能是 codex、pi、antigravity 或 qodercn`, 400, "RT_INPUT");
      const ro = readOnlyPermissionMode(l.runtimeKind);
      let mode: PermissionMode = ro;
      if (isolation === "worktree") {
        mode = l.permissionMode ?? (l.runtimeKind === "pi" ? "pi-ask" : defaultPermissionMode(l.runtimeKind));
        if (!COMPARE_WORKTREE_PERMISSION_MODES[l.runtimeKind].includes(mode)) throw new RuntimeError(`通道 ${i + 1}：worktree 对比不允许能写到工作区之外的权限（可选：${COMPARE_WORKTREE_PERMISSION_MODES[l.runtimeKind].map((m) => permissionOption(l.runtimeKind, m)?.label ?? m).join("、")}）`, 400, "RT_INPUT");
      } else if (l.permissionMode && l.permissionMode !== ro) throw new RuntimeError(`通道 ${i + 1}：只读对比只支持只读权限（${permissionOption(l.runtimeKind, ro)?.label ?? ro}），各通道共用同一工作目录；要让通道改文件请用 git worktree 隔离`, 400, "RT_INPUT");
      const model = typeof l.model === "string" && l.model.trim() ? l.model.trim() : undefined;
      const effort = typeof l.effort === "string" && l.effort.trim() ? l.effort.trim() : undefined;
      return { laneNo: i + 1, runtimeKind: l.runtimeKind, ...(model ? { model } : {}), ...(effort ? { effort } : {}), permissionMode: mode };
    });
    // 整组预检：与单个创建同一套校验（运行时配置里勾选的模型、profile 版本、可执行、能力、目录、模型、强度、权限）
    for (const l of normalized) {
      try {
        this.checkSelectableModel(l.runtimeKind, l.model);
        this.validateCreate({ runtimeKind: l.runtimeKind, workspace, prompt, ...(l.model ? { model: l.model } : {}), ...(l.effort ? { effort: l.effort } : {}), permissionMode: l.permissionMode, confirmedProfileVersion: String(input.confirmedProfileVersions?.[l.runtimeKind] ?? "") });
      } catch (e) {
        if (e instanceof RuntimeError) throw new RuntimeError(`通道 ${l.laneNo}（${RUNTIME_LABEL[l.runtimeKind]}）：${e.message}`, e.status, e.code);
        throw e;
      }
    }
    const groupId = `cmp-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const realWorkspace = this.checkWorkspace(workspace, normalized[0]!.runtimeKind);
    let wt: ComparisonGroup["worktree"];
    if (isolation === "worktree") {
      const info = await gitWorkspaceInfo(realWorkspace);
      if (!info) throw new RuntimeError("工作目录不在 git 仓库里（或仓库还没有 commit），只能只读对比", 400, "RT_INPUT");
      if (input.confirmedBaseCommit && input.confirmedBaseCommit !== info.head) throw new RuntimeError("仓库 HEAD 在确认之后变了，请核对后重新确认", 409, "RT_PROFILE_CHANGED");
      for (const l of normalized) {
        const path = worktreePath(info.repoRoot, groupId, l.laneNo);
        if (!insideRepo(info.repoRoot, path) || !underRoots(info.repoRoot, this.workspaceRoots(l.runtimeKind))) throw new RuntimeError(`通道 ${l.laneNo}（${RUNTIME_LABEL[l.runtimeKind]}）：仓库根 ${info.repoRoot} 不在允许的工作目录根之内，放不了 worktree`, 403, "RT_WORKSPACE");
        l.worktree = { path, workspace: info.subdir ? join(path, info.subdir) : path };
      }
      // 全部建好才登记；中途失败把已建的删掉，不留半组
      const made: string[] = [];
      try {
        for (const l of normalized) { await addWorktree(info.repoRoot, l.worktree!.path, info.head); made.push(l.worktree!.path); }
      } catch (e) {
        for (const path of made) await removeWorktree(info.repoRoot, path).catch(() => undefined);
        throw new RuntimeError((e as Error).message, 409, "RT_WORKTREE");
      }
      wt = { repoRoot: info.repoRoot, subdir: info.subdir, baseCommit: info.head, ...(info.branch ? { baseBranch: info.branch } : {}), dirtyAtCreate: info.dirty };
    }
    const group: ComparisonGroup = {
      groupId, idempotencyKey: key, promptHash,
      title: autoSessionTitle(prompt), workspace: realWorkspace,
      promptPreview: bounded(prompt, LIMITS.preview).text, isolation, ...(wt ? { worktree: wt } : {}), lanes: normalized, createdAt: new Date().toISOString(), createdBy: actor
    };
    this.store.putComparison(group);
    this.store.audit({ type: "comparison-create", groupId: group.groupId, isolation, ...(wt ? { baseCommit: wt.baseCommit } : {}), lanes: normalized.map((l) => `${l.runtimeKind}:${l.model ?? "default"}:${l.effort ?? "default"}:${l.permissionMode}`), workspace: group.workspace, actor });
    await this.createLanes(group.groupId, prompt, input.confirmedProfileVersions, actor);
    return { group: this.store.comparison(group.groupId)!, replayed: false };
  }

  private async createLanes(groupId: string, prompt: string, versions: Partial<Record<RuntimeKind, string>> | undefined, actor: string): Promise<void> {
    const g = this.store.comparison(groupId)!;
    for (const lane of structuredClone(g.lanes)) {
      if (lane.platformSessionId) continue;
      let result: { platformSessionId?: string; error?: string };
      try {
        const r = await this.create({
          idempotencyKey: `${g.idempotencyKey}-L${lane.laneNo}`, runtimeKind: lane.runtimeKind, workspace: lane.worktree?.workspace ?? g.workspace, prompt,
          ...(lane.model ? { model: lane.model } : {}), ...(lane.effort ? { effort: lane.effort } : {}), permissionMode: lane.permissionMode,
          confirmedProfileVersion: String(versions?.[lane.runtimeKind] ?? ""), comparisonRef: { groupId, laneNo: lane.laneNo }
        }, actor);
        result = { platformSessionId: r.session.platformSessionId };
      } catch (e) {
        result = { error: bounded((e as Error).message, 300).text };
      }
      this.store.updateComparison(groupId, (x) => {
        const target = x.lanes.find((l) => l.laneNo === lane.laneNo)!;
        if (result.platformSessionId) { target.platformSessionId = result.platformSessionId; delete target.error; }
        else target.error = result.error!;
      });
    }
    this.emit("comparison", { groupId });
  }

  comparisonView(groupId: string): ComparisonView {
    const group = this.store.comparison(groupId);
    if (!group) throw new RuntimeError("对比组不存在", 404, "RT_NOT_FOUND");
    const lanes = group.lanes.map((lane): ComparisonLaneView => {
      const b = lane.platformSessionId ? this.store.binding(lane.platformSessionId) : undefined;
      const empty: ComparisonLaneView["metrics"] = { turns: 0, toolCalls: 0, toolFailures: 0, errors: 0, usage: {}, usageCoverage: "unknown" };
      if (!b) return { ...lane, ...(lane.platformSessionId && !lane.error ? { error: "会话的平台数据已删除" } : {}), approvals: [], metrics: empty };
      const events = this.store.events(b.platformSessionId);
      const usage = summarizeUsage(this.store.usageFor(b.platformSessionId));
      const ms = (t: TurnRecord) => t.startedAt && t.endedAt ? Math.max(0, Date.parse(t.endedAt) - Date.parse(t.startedAt)) : undefined;
      const display = visibleBinding(b);
      const finished = display.turns.map(ms).filter((x): x is number => x !== undefined);
      const latest = display.turns.at(-1);
      const tools = events.filter((e) => e.kind === "tool" && !e.subagent);
      const replies = events.filter((e) => e.kind === "message" && e.role === "assistant" && !e.subagent && e.text);
      const inLatest = latest ? replies.filter((e) => e.turnNo === latest.turnNo) : [];
      const last = (inLatest.length ? inLatest : replies).at(-1);
      const qp = this.queuePosition(b.platformSessionId);
      return {
        ...lane,
        localDataGrants: this.localGrantViews(b.platformSessionId),
        session: {
          platformSessionId: b.platformSessionId, status: display.status, ...(display.statusReason ? { statusReason: display.statusReason } : {}),
          ...(b.requestedModel ? { requestedModel: b.requestedModel } : {}), ...(b.effectiveModel ? { effectiveModel: b.effectiveModel } : {}),
          ...(b.requestedEffort ? { requestedEffort: b.requestedEffort } : {}), ...(b.effectiveEffort ? { effectiveEffort: b.effectiveEffort } : {}),
          permissionLabel: b.permissionLabel, bindingRevision: b.bindingRevision, ...(b.archived ? { archived: true } : {}),
          ...(b.conflict ? { conflict: b.conflict } : {}), ...(b.nativeSessionId ? { nativeSessionId: b.nativeSessionId } : {}),
          ...(b.approvalGrant ? { approvalGrant: b.approvalGrant } : {})
        },
        ...(qp ? { queuePosition: qp } : {}),
        approvals: this.store.allApprovals().filter((a) => a.platformSessionId === b.platformSessionId && a.state === "pending"),
        metrics: {
          turns: display.turns.length,
          ...(latest ? { latestTurn: { turnNo: latest.turnNo, status: latest.status, ...(latest.startedAt ? { startedAt: latest.startedAt } : {}), ...(latest.endedAt ? { endedAt: latest.endedAt } : {}), ...(ms(latest) !== undefined ? { durationMs: ms(latest)! } : {}) } } : {}),
          ...(finished.length ? { totalDurationMs: finished.reduce((x, y) => x + y, 0) } : {}),
          toolCalls: tools.length,
          toolFailures: tools.filter((e) => e.tool?.status === "failed" || e.tool?.status === "declined" || (typeof e.tool?.exitCode === "number" && e.tool.exitCode !== 0)).length,
          errors: events.filter((e) => e.kind === "error").length,
          usage: usage.totals, usageCoverage: usage.coverage
        },
        ...(last ? { answer: { text: last.text!, seq: last.seq, ...(last.turnNo !== undefined ? { turnNo: last.turnNo } : {}), partial: !!last.partial, ...(last.truncated ? { truncated: last.truncated } : {}) } } : {})
      };
    });
    const settled = lanes.every((l) => !l.session || !(ACTIVE.includes(l.session.status) || l.queuePosition));
    const wt = group.worktree;
    const notes = [
      wt ? `worktree 隔离：各通道在 ${wt.repoRoot}/.pi-compare/${group.groupId}/ 下各自的 worktree 里运行，都从 ${wt.baseCommit.slice(0, 10)}${wt.baseBranch ? `（${wt.baseBranch}）` : ""} 切出；原目录在“采用”之前不会被改动${wt.cleanedAt ? "。worktree 已在归档时清理" : ""}`
        : "只读对比：各通道共用同一工作目录，权限固定为只读，不会改动文件",
      ...(lanes.some((l) => l.runtimeKind === "claude-code" && l.permissionMode === "plan") ? ["Claude Code 使用原生计划模式：退出计划需要你批准，批准后的操作仍按原生规则审批"] : [])
    ];
    return { group, lanes, settled, notes };
  }

  /**
   * 某一轮的指标（群聊轮内对比）：耗时取这一轮的开始到结束；工具与错误按事件的 turnNo；
   * token 取这一轮时间窗内回报的用量记录（各 runtime 口径不同，没有回报为 unknown）。
   */
  turnMetrics(platformSessionId: string, turnNo: number): { status?: TurnRecord["status"]; startedAt?: string; endedAt?: string; durationMs?: number; toolCalls: number; toolFailures: number; errors: number; usage: UsageSummary["totals"]; usageCoverage: UsageSummary["coverage"] } {
    const b = this.store.binding(platformSessionId);
    const empty = { toolCalls: 0, toolFailures: 0, errors: 0, usage: {}, usageCoverage: "unknown" as const };
    const t = b?.turns.find((x) => x.turnNo === turnNo);
    if (!b || !t) return empty;
    const events = this.store.events(platformSessionId).filter((e) => e.turnNo === turnNo && !e.subagent);
    const tools = events.filter((e) => e.kind === "tool");
    const from = t.startedAt ? Date.parse(t.startedAt) : NaN, to = t.endedAt ? Date.parse(t.endedAt) : Date.now();
    // 压缩后的合计行按小时合并，分不到具体某一轮：不计入单轮用量
    const records = Number.isFinite(from) ? this.store.usageFor(platformSessionId).filter((r) => { if (r.aggregate) return false; const at = Date.parse(r.occurredAt ?? r.sampledAt); return at >= from && at <= to + 5_000; }) : [];
    const usage = summarizeUsage(records);
    return {
      status: t.status, ...(t.startedAt ? { startedAt: t.startedAt } : {}), ...(t.endedAt ? { endedAt: t.endedAt } : {}),
      ...(t.startedAt && t.endedAt ? { durationMs: Math.max(0, Date.parse(t.endedAt) - Date.parse(t.startedAt)) } : {}),
      toolCalls: tools.length,
      toolFailures: tools.filter((e) => e.tool?.status === "failed" || e.tool?.status === "declined" || (typeof e.tool?.exitCode === "number" && e.tool.exitCode !== 0)).length,
      errors: events.filter((e) => e.kind === "error").length,
      usage: records.length ? usage.totals : {}, usageCoverage: records.length ? usage.coverage : "unknown"
    };
  }

  /** 人工结论：选出一条通道（null = 都不满意）并附备注 */
  setComparisonVerdict(groupId: string, verdict: { laneNo: number | null; note?: string }, actor: string): ComparisonGroup {
    const g = this.store.comparison(groupId);
    if (!g) throw new RuntimeError("对比组不存在", 404, "RT_NOT_FOUND");
    if (verdict.laneNo !== null && !g.lanes.some((l) => l.laneNo === verdict.laneNo)) throw new RuntimeError("没有这条通道", 400, "RT_INPUT");
    const note = String(verdict.note ?? "").trim();
    if (note.length > 2000) throw new RuntimeError("备注过长（上限 2000 字符）", 400, "RT_INPUT");
    const out = this.store.updateComparison(groupId, (x) => { x.verdict = { laneNo: verdict.laneNo, note, at: new Date().toISOString(), by: actor }; });
    this.store.audit({ type: "comparison-verdict", groupId, laneNo: verdict.laneNo, actor });
    this.emit("comparison", { groupId });
    return out;
  }

  /** 整组归档/恢复：运行中的通道不能归档，整组拒绝 */
  async archiveComparison(groupId: string, archived: boolean, actor: string): Promise<ComparisonGroup> {
    const g = this.store.comparison(groupId);
    if (!g) throw new RuntimeError("对比组不存在", 404, "RT_NOT_FOUND");
    const ids = g.lanes.map((l) => l.platformSessionId).filter((id): id is string => !!id && !!this.store.binding(id));
    if (archived && ids.some((id) => this.running.has(id))) throw new RuntimeError("还有通道在运行，不能归档", 409, "RT_BUSY");
    for (const id of ids) await this.archive(id, archived, actor);
    // 归档即清理 worktree（未采用的改动随之删除；恢复归档不重建）
    if (archived) await this.cleanupWorktrees(groupId, actor);
    return this.store.comparison(groupId)!;
  }

  /** 删除整组：清理 worktree，删各通道的平台数据（原生 transcript 不动），再删组记录 */
  async deleteComparison(groupId: string, actor: string): Promise<void> {
    const g = this.store.comparison(groupId);
    if (!g) throw new RuntimeError("对比组不存在", 404, "RT_NOT_FOUND");
    const ids = g.lanes.map((l) => l.platformSessionId).filter((id): id is string => !!id && !!this.store.binding(id));
    if (ids.some((id) => this.running.has(id))) throw new RuntimeError("还有通道在运行，不能删除", 409, "RT_BUSY");
    await this.cleanupWorktrees(groupId, actor);
    for (const id of ids) this.deletePlatformData(id, actor);
    this.store.deleteComparison(groupId);
    this.store.audit({ type: "comparison-delete", groupId, actor });
    this.emit("directory", {});
  }

  private async cleanupWorktrees(groupId: string, actor: string): Promise<void> {
    const g = this.store.comparison(groupId);
    if (!g?.worktree || g.worktree.cleanedAt) return;
    const repoRoot = g.worktree.repoRoot;
    for (const l of g.lanes) if (l.worktree) await removeWorktree(repoRoot, l.worktree.path);
    this.store.updateComparison(groupId, (x) => { if (x.worktree) x.worktree.cleanedAt = new Date().toISOString(); });
    this.store.audit({ type: "comparison-worktree-cleanup", groupId, actor });
    this.emit("comparison", { groupId });
  }

  /** 新建前查看工作目录（只读）：git 信息与 worktree 能否放进允许根 */
  async comparisonWorkspaceInfo(workspace: string, kinds: RuntimeKind[]): Promise<ComparisonWorkspaceInfo> {
    const real = this.checkWorkspace(workspace.trim(), kinds[0] ?? "codex");
    const info = await gitWorkspaceInfo(real);
    if (!info) return { workspace: real };
    const worktreeRoot = join(info.repoRoot, ".pi-compare");
    return { workspace: real, git: { ...info, worktreeRoot, worktreeAllowed: kinds.every((k) => underRoots(info.repoRoot, this.workspaceRoots(k))) } };
  }

  private worktreeLane(groupId: string, laneNo: number): { g: ComparisonGroup; lane: ComparisonLane; wt: NonNullable<ComparisonGroup["worktree"]> } {
    const g = this.store.comparison(groupId);
    if (!g) throw new RuntimeError("对比组不存在", 404, "RT_NOT_FOUND");
    const lane = g.lanes.find((l) => l.laneNo === laneNo);
    if (!lane) throw new RuntimeError("没有这条通道", 404, "RT_NOT_FOUND");
    if (!g.worktree || !lane.worktree) throw new RuntimeError("这组对比没有用 worktree 隔离，没有代码改动可比", 400, "RT_INPUT");
    if (g.worktree.cleanedAt) throw new RuntimeError("worktree 已在归档时清理", 410, "RT_GONE");
    return { g, lane, wt: g.worktree };
  }

  /** L3：通道相对 base commit 的全部改动（已提交、未提交与未跟踪） */
  async comparisonLaneDiff(groupId: string, laneNo: number): Promise<ComparisonLaneDiff> {
    const { lane, wt } = this.worktreeLane(groupId, laneNo);
    let d: LaneDiff;
    try { d = await laneDiff(wt.repoRoot, lane.worktree!.path, wt.baseCommit); }
    catch (e) { throw new RuntimeError((e as Error).message, 409, "RT_WORKTREE"); }
    const long = d.patch.length > DIFF_PATCH_MAX;
    return { ...d, laneNo, patch: long ? d.patch.slice(0, DIFF_PATCH_MAX) : d.patch, ...(long ? { truncated: { originalChars: d.patch.length } } : {}) };
  }

  /**
   * 采用一条通道：把它相对 base 的完整补丁应用到原仓库的工作区（不暂存、不 commit）。
   * 二次确认：请求必须带上用户看到的 patchHash，改动在那之后又变了就拒绝；运行中的通道不能采用；整组只采用一次。
   * 同一组的采用串行执行（进程内），记录在宿主临界区内再核对一次，避免并发采用两条。
   */
  private adopting = new Set<string>();
  async adoptComparisonLane(groupId: string, laneNo: number, patchHash: string, actor: string): Promise<ComparisonGroup> {
    if (this.adopting.has(groupId)) throw new RuntimeError("这组对比正在采用另一条通道", 409, "RT_CONFLICT");
    this.adopting.add(groupId);
    try {
      const { g, lane, wt } = this.worktreeLane(groupId, laneNo);
      if (g.adopted) throw new RuntimeError(`这组对比已经采用了通道 ${g.adopted.laneNo}`, 409, "RT_CONFLICT");
      if (lane.platformSessionId && this.running.has(lane.platformSessionId)) throw new RuntimeError("通道还在运行，结束后再采用", 409, "RT_BUSY");
      let d: LaneDiff;
      try { d = await laneDiff(wt.repoRoot, lane.worktree!.path, wt.baseCommit); }
      catch (e) { throw new RuntimeError((e as Error).message, 409, "RT_WORKTREE"); }
      if (d.patchHash !== patchHash) throw new RuntimeError("通道的改动在你查看之后又变了，请重新查看再确认", 409, "RT_CONFLICT");
      if (this.store.comparison(groupId)?.adopted) throw new RuntimeError("这组对比已经采用过", 409, "RT_CONFLICT");
      try { await applyPatch(wt.repoRoot, d.patch); }
      catch (e) { throw new RuntimeError((e as Error).message, 409, "RT_APPLY"); }
      const out = this.store.updateComparison(groupId, (x) => { x.adopted = { laneNo, patchHash, files: d.files.length, at: new Date().toISOString(), by: actor }; });
      this.store.audit({ type: "comparison-adopt", groupId, laneNo, patchHash, files: d.files.length, repoRoot: wt.repoRoot, actor });
      this.emit("comparison", { groupId });
      return out;
    } finally { this.adopting.delete(groupId); }
  }

  /* ============================ 续聊 ============================ */

  async sendTurn(platformSessionId: string, input: { idempotencyKey: string; prompt: string; attachmentIds?: string[]; expectedRevision: number; effort?: string; speed?: CodexSpeed; roomDelivery?: boolean; canDeliver?: () => boolean; outbox?: { messageId: string; digest: string }; quotaResumeStreak?: number; origin?: MessageOrigin; segments?: MessageSegment[] }, actor: string): Promise<{ session: SessionBinding; operation: OperationRecord; replayed: boolean }> {
    const key = String(input.idempotencyKey ?? "").trim();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) throw new RuntimeError("缺少有效的 idempotencyKey", 400, "RT_INPUT");
    const attachments = this.attachments.resolve(input.attachmentIds, actor, platformSessionId);
    const inputHash = this.imageInputHash(input, attachments);
    const origin = inputOrigin(input.origin, actor), segments = input.segments;
    const existing = this.store.operationByKey(key);
    if (existing) {
      if (existing.inputHash && existing.inputHash !== inputHash) throw new RuntimeError("idempotencyKey 已用于另一条消息或图片顺序", 409, "RT_CONFLICT");
      if (existing.kind !== "turn" || existing.platformSessionId !== platformSessionId) throw new RuntimeError("idempotencyKey 已用于别的操作", 409, "RT_CONFLICT");
      sameOriginOrThrow(existing, origin);
      return { session: this.store.binding(platformSessionId)!, operation: existing, replayed: true };
    }
    const b = this.managed(platformSessionId);
    if (b.runtimeKind === "claude-code") throw new RuntimeError("Claude Code runtime 已下线，仅可查看历史", 403, "RT_READ_ONLY");
    const isRemediation = PRODUCERS[origin.producer].remediation;
    if (b.turns.at(-1)?.completionPending && !isRemediation) throw new RuntimeError("本轮还在检查并补齐交付；草稿已保留", 409, "RT_BUSY");
    if (this.draining && !(this.finishQueuedOnDrain && input.outbox)) throw new RuntimeError("服务即将重启（部署排空中），暂停新的续聊；草稿已保留", 503, "RT_DRAINING");
    if (b.roomRef && !input.roomDelivery) throw new RuntimeError("请通过群聊的人类消息投递给成员", 409, "ROOM_OWNED");
    if (b.archived) throw new RuntimeError("会话已归档，请先恢复", 409, "RT_STATE");
    if (b.worktree?.removedAt) throw new RuntimeError("会话 worktree 已在归档时删除，请新建会话继续工作", 409, "RT_GONE");
    if (b.conflict) throw new RuntimeError(`检测到外部写入，平台已暂停写入：${b.conflict.reason}。核对后可显式恢复`, 409, "RT_EXTERNAL_WRITE");
    // 部署排空时只建了会话、首条消息在排队：允许这条排队消息作为第一轮创建原生会话。
    const deferredFirstTurn = !b.nativeSessionId && b.status === "idle" && b.turns.length === 0;
    if (!b.nativeSessionId && !deferredFirstTurn && !(b.roomRef && b.turns.every((t) => t.status === "failed" || t.status === "cancelled"))) throw new RuntimeError("原生会话没有创建成功，不能续聊", 409, "RT_STATE");
    if (this.running.has(platformSessionId) || b.status === "waiting-input" || b.turns.some((t) => t.status === "queued" || t.status === "running" || t.status === "waiting-input")) {
      throw new RuntimeError("本轮还在运行，首期不支持并行提交；草稿已保留", 409, "RT_BUSY");
    }
    if (b.bindingRevision !== Number(input.expectedRevision)) throw new RuntimeError(`会话已被更新（版本 ${b.bindingRevision}），请刷新后再发送`, 409, "RT_CONFLICT");
    const prompt = String(input.prompt ?? "");
    if (!prompt.trim() && !attachments.length) throw new RuntimeError("消息不能为空", 400, "RT_INPUT");
    if (prompt.length > 100_000) throw new RuntimeError("消息过长（上限 100000 字符）", 400, "RT_INPUT");
    const profile = this.profile(b.runtimeKind);
    if (!profile || profile.state !== "executable") throw new RuntimeError(`${RUNTIME_LABEL[b.runtimeKind]} 当前不可执行：${profile?.stateReason ?? "未检查"}`, 409, "RT_PROFILE");
    if (profile.identity?.identityScopeId !== b.identityScopeId) throw new RuntimeError("当前登录账号与创建会话时的身份空间不同，不静默改绑；请切回原账号或新建会话", 409, "RT_IDENTITY");
    this.checkImageInput(profile, this.sessionModelOption(profile, b)?.id, attachments);
    if (attachments.length && (b.roomRef || b.comparisonRef || b.projectRef || b.evaluation)) throw new RuntimeError("首期图片附件仅支持普通单会话", 400, "RT_INPUT");
    this.checkCodexExecutionPair(b, input.effort);
    // 续聊的推理强度：不给就沿用会话上次请求的值
    const effort = input.effort !== undefined && String(input.effort).trim() ? this.checkEffort(profile, this.sessionModelOption(profile, b)?.id ?? b.effectiveModel ?? b.requestedModel, input.effort) : b.requestedEffort;
    const speed = this.sessionSpeed(b, input.speed, profile);
    // 外部写入核对（§4.3）：原生记录在平台上次核对之后变化 → 暂停写入、转只读
    const driver = this.driver(b.runtimeKind);
    const continuation = await this.syncNativeContinuation(platformSessionId);
    if (continuation?.active || continuation?.pending) throw new RuntimeError("本轮后台任务尚未回报完毕，请稍后再发送；草稿已保留", 409, "RT_BUSY");
    let previous = this.store.binding(platformSessionId)?.nativeFingerprint?.value;
    const lifecycle = b.nativeSessionId ? driver.continuationState?.(b.nativeSessionId) : undefined;
    let fp = b.nativeSessionId ? await driver.fingerprint(b.nativeSessionId, { workspace: b.workspace, ...(previous ? { previous } : {}) }).catch(() => undefined) : { value: "room-not-started" };
    if (!fp) throw new RuntimeError("无法核对原生会话状态，维持只读；稍后重试", 409, "RT_UNVERIFIED");
    if (fp.note) this.noteFingerprint(platformSessionId, fp.note);
    if (previous && fp.value !== previous && !fp.migrated && driver.readContinuation) {
      const retry = await this.syncNativeContinuation(platformSessionId);
      if (retry?.active || retry?.pending) throw new RuntimeError("本轮后台任务尚未回报完毕，请稍后再发送；草稿已保留", 409, "RT_BUSY");
      previous = this.store.binding(platformSessionId)?.nativeFingerprint?.value;
      // A proof snapshot at or beyond the observed fingerprint supersedes the stale read.
      if (retry && previous === retry.fingerprint) fp = { value: retry.fingerprint };
    }
    const latestLifecycle = b.nativeSessionId ? driver.continuationState?.(b.nativeSessionId) : undefined;
    if (latestLifecycle?.active || (lifecycle && latestLifecycle && lifecycle.revision !== latestLifecycle.revision)) {
      throw new RuntimeError("原轮次仍有后台续写，请稍后再发送；草稿已保留", 409, "RT_BUSY");
    }
    if (previous && fp.value !== previous) {
      // 指纹语式升级（上一版格式与现在不可比）：只重建基线，不判外部写入
      if (fp.migrated) {
        this.store.updateBinding(platformSessionId, (x) => { x.nativeFingerprint = { value: fp.value, checkedAt: new Date().toISOString() }; }, undefined, { bump: false });
        this.noteFingerprint(platformSessionId, "指纹格式升级，已重建外部写入基线");
      } else {
        this.markConflict(platformSessionId, "原生会话在平台之外被续聊或修改（可能是 CLI / Desktop）", `上次核对 ${previous} → 现在 ${fp.value}`);
        throw new RuntimeError("检测到平台之外的写入，已暂停平台写入并转为只读观察", 409, "RT_EXTERNAL_WRITE");
      }
    }
    if (input.canDeliver && !input.canDeliver()) throw new RuntimeError("成员已移出或群聊已关闭，取消未发送投递", 409, "ROOM_CANCELLED");
    const now = new Date().toISOString();
    const operationId = `op-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const turnNo = Math.max(0, ...b.turns.map((t) => t.turnNo)) + 1;
    const clientMessageId = randomUUID();
    const scheduledFor = input.outbox ? b.outbox?.find(m => m.messageId === input.outbox!.messageId)?.scheduledFor : undefined;
    const operation: OperationRecord = { operationId, idempotencyKey: key, inputHash, ...(attachments.length ? { imageInput: { prompt, attachmentIds: attachments.map(a => a.attachmentId), owner: actor, effort } } : {}), kind: "turn", platformSessionId, ...originFields(origin, segments), ...(!b.nativeSessionId && b.runtimeKind !== "codex" ? { presetNativeId: randomUUID() } : {}), state: "prepared", createdAt: now, updatedAt: now, turnNo, steps: [{ at: now, step: "prepared", detail: `续聊第 ${turnNo} 轮，沿原生 ID ${b.nativeSessionId}` }] };
    const phaseUser = !b.evaluation && !b.role && !b.roomRef && !b.projectRef && !b.comparisonRef
      ? extractUserContent({ kind: "message", role: "user", text: prompt, ...originFields(origin, segments) }) : "";
    const priorPhaseEvents = phaseUser || b.phasePlan ? this.store.events(platformSessionId) : [];
    const proposal = phaseUser ? previousProposal(priorPhaseEvents)
      || (turnNo === 1 && b.handoff?.from ? previousProposal(this.store.events(b.handoff.from.platformSessionId)) : "") : "";
    let retitle = false;
    let supersededWait: number | undefined;
    const publication = this.store.appendSessionOperation(platformSessionId, Number(input.expectedRevision), (x) => {
      // 排队消息出队与新一轮在同一次写入：要么都发生，要么都不发生；期间被撤销或修改就不发
      if (input.outbox) {
        const i = (x.outbox ?? []).findIndex(m => m.messageId === input.outbox!.messageId);
        if (i < 0) throw new RuntimeError("这条排队消息已撤销", 409, "RT_OUTBOX_GONE");
        if (outboxDigest(x.outbox![i]!) !== input.outbox.digest) throw new RuntimeError("这条排队消息刚被修改", 409, "RT_OUTBOX_CHANGED");
        x.outbox!.splice(i, 1);
        if (!x.outbox!.length) delete x.outbox;
      }
      if (x.phasePlan?.policyVersion === "phase-plan@1") x.phasePlan = repairHistoricalPlan(x, x.phasePlan, priorPhaseEvents);
      if (phaseUser) {
        const confirmed = captureConfirmedPlan(x.phasePlan, x.title, turnNo, phaseUser, proposal);
        if (confirmed) x.phasePlan = confirmed;
      }
      const previousTurn = x.turns.at(-1);
      if (isRemediation && (previousTurn?.turnNo !== b.turns.at(-1)?.turnNo || !previousTurn?.completionPending)) throw new RuntimeError("本轮检查已停止或被更新，不再自动补齐", 409, "RT_STATE");
      const continuationOf = isRemediation && previousTurn ? previousTurn.continuationOf ?? previousTurn.turnNo : undefined;
      if (x.deployBaselineWait && !isTurnEvidence(origin, platformSessionId, x.deployBaselineWait.turnNo)) {
        supersededWait = x.deployBaselineWait.turnNo;
        delete x.deployBaselineWait;
      }
      // 队列自动出队沿用人工入队时刻。
      if (!input.outbox && origin.kind === "user") x.lastUserMessageAt = now;
      x.turns.push({ completionManaged: true, ...(continuationOf !== undefined ? { continuationOf } : {}), turnNo, origin, ...(scheduledFor ? { scheduledFor } : {}), status: "queued", operationId, promptPreview: bounded(prompt, LIMITS.preview).text, clientMessageId, ...(effort ? { effort } : {}), ...(speed ? { speed } : {}) });
      // 预约首条到点才产生第 1 轮：创建时因为还没有输入而失败的标题任务，改用这条用户消息重试一次。
      if (input.outbox && turnNo === 1 && x.titleGeneration?.state === "failed" && x.titleGeneration.errorCode === "TITLE_EMPTY_INPUT") {
        x.titleGeneration = pendingSessionTitle(bounded(prompt, LIMITS.message).text);
        x.title = "正在生成标题…"; x.titleSource = "pending"; retitle = true;
      }
      // 新的用户消息让上一条回复的推荐操作标签失效；新一轮结束后由快捷回复重新写入。
      delete x.quickAction;
      delete x.quickReplies;
      delete x.choiceHint;
      // 任何新的一轮都取消待执行的额度续聊；自动续聊带着累计次数，人发的消息则把次数清零
      const mismatchPending = !!x.quotaResume?.mismatch;
      delete x.quotaResume;
      if (input.quotaResumeStreak) {
        x.quotaResumeStreak = input.quotaResumeStreak;
        if (mismatchPending) x.quotaMismatchRechecked = true;
        if (x.outboxPaused && !x.outboxPaused.editing && x.outboxPaused.reason === "本轮被中断") delete x.outboxPaused;
      } else { delete x.quotaResumeStreak; delete x.quotaMismatchRechecked; }
      if (effort) x.requestedEffort = effort;
      if (speed) x.requestedSpeed = speed;
      x.status = "running"; x.statusReason = "提交中"; x.lastActivityAt = { at: now, source: "platform" };
    }, operation, isRemediation ? { continueTurn: b.turns.at(-1)!.turnNo } : {});
    if (publication.replayed) return publication;
    if (supersededWait) this.store.audit({ type: "auto-deploy-skipped", platformSessionId, turnNo: supersededWait, reason: "turn-changed" });
    this.attachments.attach(attachments.map(a => a.attachmentId), actor, platformSessionId);
    // 排空时只建会话，等首条消息实际出队后再记选模结果。
    if (turnNo === 1 && input.outbox) this.recordCodexSelection(publication.session, now);
    const userEvent = this.store.upsertEvent(platformSessionId, {
      displayTurnNo: this.displayTurnNo(publication.session, turnNo),
      ...(isRemediation ? { remediation: { afterTurnNo: turnNo - 1, rootTurnNo: this.store.binding(platformSessionId)!.turns.at(-1)!.continuationOf! } } : {}),
      ...originFields(origin, segments),
      key: `user:${clientMessageId}`, kind: "message", role: "user", text: bounded(prompt, LIMITS.message).text, ...(attachments.length ? { attachments } : {}),
      source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", recordedAt: now, occurredAt: now, turnNo
    });
    // 用户消息也走实时流：页面发送后不重新拉取对话，不推送就要等刷新才看到自己发的这条
    if (userEvent) this.emit("event", { platformSessionId, event: userEvent });
    this.store.audit({ type: "turn", platformSessionId, turnNo, actor, producer: origin.producer, channel: origin.channel, ...(origin.causedBy ? { causedBy: origin.causedBy } : {}), operationId });
    this.pendingPrompts.set(operationId, { prompt, ...(attachments.length ? { attachmentIds: attachments.map(a => a.attachmentId) } : {}), ...(operation.presetNativeId ? { presetSessionId: operation.presetNativeId } : {}), ...(effort ? { effort } : {}) });
    this.schedule();
    this.emit("session", { platformSessionId });
    if (retitle) setImmediate(() => this.titleWorker?.wake());
    return { session: this.store.binding(platformSessionId)!, operation: this.store.operation(operationId)!, replayed: false };
  }

  /* ============================ 排队消息 ============================ */

  private reservationTime(value: unknown, admitted = false): string | undefined {
    if (value === undefined) return undefined;
    const ms = typeof value === "string" ? Date.parse(value) : NaN;
    if (!Number.isFinite(ms) || (!admitted && ms <= Date.now())) throw new RuntimeError("预约时间必须是未来的有效时间", 400, "RT_INPUT");
    return new Date(ms).toISOString();
  }

  private clearReservationTimer(pid: string): void {
    const timer = this.reservationTimers.get(pid);
    if (timer) clearTimeout(timer);
    this.reservationTimers.delete(pid);
  }

  /** 挂最近预约的唤醒；空闲会话在重挂期间刚到点也必须唤醒，运行中到点则等本轮结束。 */
  private armReservation(pid: string): void {
    this.clearReservationTimer(pid);
    const b = this.store.binding(pid);
    if (this.shuttingDown || !b || b.archived) return;
    const now = Date.now();
    const head = b.outbox?.find(m => !m.scheduledFor || Date.parse(m.scheduledFor) <= now);
    // drainOutbox 的到点判断和这里的重挂之间可能跨过截止时间，不能把已到点的消息丢掉。
    // 忙碌、暂停、冲突及等待指纹核对时由原有恢复流程续发，避免为不可发送的消息反复空转。
    const wakeDue = !!head?.scheduledFor && !head.steering && !b.outboxPaused && !b.conflict && b.status === "idle"
      && !this.running.has(pid) && !this.fingerprintPending.has(pid) && !this.outboxSending.has(pid)
      && !b.turns.at(-1)?.completionPending && !b.turns.some(t => ["queued", "running", "waiting-input"].includes(t.status));
    const times = (b.outbox ?? []).map(m => Date.parse(m.scheduledFor ?? "")).filter(t => Number.isFinite(t) && (t > now || wakeDue));
    if (!times.length) return;
    const timer = setTimeout(() => {
      this.reservationTimers.delete(pid);
      void this.recovered.then(() => this.drainOutbox(pid));
    }, Math.max(1, Math.min(Math.min(...times) - Date.now(), 2_147_000_000)));
    timer.unref(); this.reservationTimers.set(pid, timer);
  }

  scheduledMessages() {
    return this.store.allBindings().filter(b => !b.archived).flatMap(b => (b.outbox ?? []).filter(m => m.scheduledFor).map(m => ({
      platformSessionId: b.platformSessionId, title: b.title, messageId: m.messageId,
      // 预约弹窗和会话列表用同一套头像：模型系列图标 + 运行时角标
      runtimeKind: b.runtimeKind, ...(b.effectiveModel ?? b.requestedModel ? { model: (b.effectiveModel ?? b.requestedModel)! } : {}),
      prompt: bounded(m.prompt, 240).text, images: m.attachments?.length ?? 0, scheduledFor: m.scheduledFor!,
      ...(b.outboxPaused ? { paused: b.outboxPaused.reason } : {})
    }))).sort((a, b) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor));
  }

  /** 能排队的会话：普通单聊（群聊、对比、项目、验收会话有自己的投递流程） */
  private outboxSession(platformSessionId: string): SessionBinding {
    const b = this.managed(platformSessionId);
    if (b.roomRef || b.comparisonRef || b.projectRef || b.role || b.evaluation) throw new RuntimeError("排队消息只支持普通单聊", 409, "RT_STATE");
    if (b.archived) throw new RuntimeError("会话已归档，请先恢复", 409, "RT_STATE");
    if (b.worktree?.removedAt) throw new RuntimeError("会话 worktree 已在归档时删除，请新建会话继续工作", 409, "RT_GONE");
    if (b.conflict) throw new RuntimeError(`检测到外部写入，平台已暂停写入：${b.conflict.reason}`, 409, "RT_EXTERNAL_WRITE");
    return b;
  }

  /** 校验一条排队消息的内容，并把图片绑定到会话（不再按草稿过期） */
  private outboxContent(b: SessionBinding, input: { prompt?: unknown; attachmentIds?: unknown }, actor: string): { prompt: string; attachments: ImageAttachment[] } {
    const prompt = String(input.prompt ?? "");
    const attachments = this.attachments.resolve(input.attachmentIds, actor, b.platformSessionId);
    if (!prompt.trim() && !attachments.length) throw new RuntimeError("消息不能为空", 400, "RT_INPUT");
    if (prompt.length > OUTBOX_LIMITS.prompt) throw new RuntimeError(`消息过长（上限 ${OUTBOX_LIMITS.prompt} 字符）`, 400, "RT_INPUT");
    if (attachments.length) {
      const profile = this.profile(b.runtimeKind);
      if (!profile) throw new RuntimeError(`${RUNTIME_LABEL[b.runtimeKind]} 尚未检查`, 409, "RT_PROFILE");
      this.checkImageInput(profile, this.sessionModelOption(profile, b)?.id, attachments);
      this.attachments.attach(attachments.map(a => a.attachmentId), actor, b.platformSessionId);
    }
    return { prompt, attachments };
  }

  private outboxChanged(pid: string, type: string, actor: string, extra: Record<string, unknown> = {}): SessionBinding {
    this.armReservation(pid);
    this.store.audit({ type: `outbox-${type}`, platformSessionId: pid, actor, ...extra });
    this.emit("session", { platformSessionId: pid });
    return this.store.binding(pid)!;
  }

  /**
   * 首条消息还排在队里（预约发送 / 部署排空）：标题输入取队首内容。
   * 修改、撤销或调整顺序时同步标题任务，别让标题描述已经改掉的内容；第 1 轮出现后由那条用户消息接管（同一段文本，哈希不变）。
   */
  private syncQueuedTitle(platformSessionId: string): void {
    const b = this.store.binding(platformSessionId);
    const job = b?.titleGeneration;
    if (!b || b.turns.length || !job || !["pending", "generated", "fallback"].includes(b.titleSource ?? "")) return;
    const prompt = b.outbox?.[0]?.prompt ?? "";
    const next = prompt.trim() ? pendingSessionTitle(bounded(prompt, LIMITS.message).text) : undefined;
    // 内容没变就不重跑：只有「输入为空」的失败（撤销后重新排队）值得按同一哈希再试一次。
    const emptyFailure = job.state === "failed" && job.errorCode === "TITLE_EMPTY_INPUT";
    const needsRun = next ? next.inputHash !== job.inputHash || emptyFailure : !emptyFailure;
    if (!needsRun) return;
    this.store.updateBinding(platformSessionId, (x) => {
      if (!x.titleGeneration || x.turns.length) return;
      if (next) {
        x.titleGeneration = next;
        // 生成结果先保留在列表里，不让标题闪回占位；来源必须回到 pending，worker 才会按新内容重跑。
        if (x.titleSource !== "generated") x.title = "正在生成标题…";
        x.titleSource = "pending";
      } else {
        x.titleGeneration.state = "failed"; x.titleGeneration.errorCode = "TITLE_EMPTY_INPUT";
        delete x.titleGeneration.owner; delete x.titleGeneration.leaseUntil;
        x.title = "新会话"; x.titleSource = "fallback";
      }
    }, undefined, { bump: false });
    setImmediate(() => this.titleWorker?.wake());
  }

  /** 加入排队：同一个 messageId 重复提交不重复入队（网络重试） */
  enqueueMessage(platformSessionId: string, input: { codexChoice?: CodexChoice; messageId: string; prompt: string; attachmentIds?: string[]; effort?: string; speed?: CodexSpeed; scheduledFor?: string; origin?: MessageOrigin; segments?: MessageSegment[] }, actor: string, opts: { hold?: boolean; admittedReservation?: boolean } = {}): SessionBinding {
    const messageId = String(input.messageId ?? "");
    if (!OUTBOX_ID.test(messageId)) throw new RuntimeError("缺少有效的 messageId", 400, "RT_INPUT");
    const b = this.outboxSession(platformSessionId);
    if (b.outbox?.some(m => m.messageId === messageId) || this.store.operationByKey(`q-${messageId}`)) return b;
    if ((b.outbox?.length ?? 0) >= OUTBOX_LIMITS.count) throw new RuntimeError(`最多排队 ${OUTBOX_LIMITS.count} 条消息`, 409, "RT_OUTBOX_FULL");
    this.checkCodexExecutionPair(b, input.effort);
    const scheduledFor = this.reservationTime(input.scheduledFor, opts.admittedReservation);
    const origin = inputOrigin(input.origin, actor);
    const profile = this.profile(b.runtimeKind);
    const speed = this.sessionSpeed(b, input.speed, profile) ?? (b.runtimeKind === "codex" ? "standard" : undefined);
    let effort: string | undefined;
    if (input.effort !== undefined && String(input.effort).trim()) {
      if (!profile) throw new RuntimeError(`${RUNTIME_LABEL[b.runtimeKind]} 尚未检查`, 409, "RT_PROFILE");
      effort = this.checkEffort(profile, this.sessionModelOption(profile, b)?.id ?? b.effectiveModel ?? b.requestedModel, input.effort);
    }
    const { prompt, attachments } = this.outboxContent(b, input, actor);
    const now = new Date().toISOString();
    this.store.updateBinding(platformSessionId, (x) => {
      if (x.outbox?.some(m => m.messageId === messageId)) return;
      if ((x.outbox?.length ?? 0) >= OUTBOX_LIMITS.count) throw new RuntimeError(`最多排队 ${OUTBOX_LIMITS.count} 条消息`, 409, "RT_OUTBOX_FULL");
      if (origin.kind === "user") x.lastUserMessageAt = now;
      (x.outbox ??= []).push({ messageId, prompt,
        ...(input.codexChoice && b.mode === "chat" && b.runtimeKind === "codex" && !scheduledFor && origin.producer === "user.send" ? { codexChoice: input.codexChoice } : {}), ...(scheduledFor ? { scheduledFor } : {}), ...(attachments.length ? { attachments } : {}), ...(effort ? { effort } : {}), ...(speed ? { speed } : {}), actor, ...originFields(origin, input.segments), createdAt: now });
      // 部署排空中创建的会话：首条消息先压住，等新进程起来再发；否则会在这里启动一轮又被重启打断
      if (opts.hold) x.outboxPaused = { at: now, reason: "等待部署完成后发送", auto: true };
    }, undefined, { bump: false });
    this.syncQueuedTitle(platformSessionId);
    const out = this.outboxChanged(platformSessionId, "enqueue", actor, { messageId, images: attachments.length });
    // 入队时会话刚好空闲（本轮恰在此时结束）：直接发，不让它等下一轮
    if (!opts.hold) void this.drainOutbox(platformSessionId);
    return out;
  }

  /** 修改一条还没发出的排队消息（文字与图片整体替换） */
  editQueuedMessage(platformSessionId: string, messageId: string, input: { prompt: string; attachmentIds?: string[]; scheduledFor?: string }, actor: string): SessionBinding {
    const b = this.outboxSession(platformSessionId);
    if (!b.outbox?.some(m => m.messageId === messageId)) throw new RuntimeError("这条排队消息已发送或已撤销", 404, "RT_OUTBOX_GONE");
    if (b.outbox.find(m => m.messageId === messageId)?.steering) throw new RuntimeError("这条正在插话，送达或退回排队后才能修改", 409, "RT_OUTBOX_STEERING");
    const previousTime = b.outbox.find(m => m.messageId === messageId)?.scheduledFor;
    const scheduledFor = input.scheduledFor !== undefined && input.scheduledFor === previousTime ? previousTime : this.reservationTime(input.scheduledFor);
    const { prompt, attachments } = this.outboxContent(b, input, actor);
    const now = new Date().toISOString();
    this.store.updateBinding(platformSessionId, (x) => {
      const m = x.outbox?.find(y => y.messageId === messageId);
      if (!m) throw new RuntimeError("这条排队消息已发送或已撤销", 404, "RT_OUTBOX_GONE");
      m.prompt = prompt; m.updatedAt = now;
      // 用户改写过的排队消息就是用户自己的话：不再沿用入队时的平台分段
      m.origin = webUserOrigin(actor); delete m.segments;
      if (scheduledFor) m.scheduledFor = scheduledFor;
      if (attachments.length) m.attachments = attachments; else delete m.attachments;
    }, undefined, { bump: false });
    this.syncQueuedTitle(platformSessionId);
    return this.outboxChanged(platformSessionId, "edit", actor, { messageId, images: attachments.length });
  }

  /** 撤销一条还没发出的排队消息 */
  removeQueuedMessage(platformSessionId: string, messageId: string, actor: string): SessionBinding {
    const b = this.managed(platformSessionId);
    if (!b.outbox?.some(m => m.messageId === messageId)) throw new RuntimeError("这条排队消息已发送或已撤销", 404, "RT_OUTBOX_GONE");
    if (b.outbox.find(m => m.messageId === messageId)?.steering) throw new RuntimeError("这条正在插话，送达或退回排队后才能撤销", 409, "RT_OUTBOX_STEERING");
    this.store.updateBinding(platformSessionId, (x) => {
      x.outbox = (x.outbox ?? []).filter(m => m.messageId !== messageId);
      if (!x.outbox.length) { delete x.outbox; delete x.outboxPaused; }
    }, undefined, { bump: false });
    this.syncQueuedTitle(platformSessionId);
    return this.outboxChanged(platformSessionId, "remove", actor, { messageId });
  }

  /** 调整顺序：order 必须恰好是当前队列的全部 messageId（另一端已改动时拒绝，避免覆盖） */
  reorderQueuedMessages(platformSessionId: string, order: unknown, actor: string): SessionBinding {
    this.outboxSession(platformSessionId);
    if (!Array.isArray(order) || order.some(id => typeof id !== "string")) throw new RuntimeError("order 必须是 messageId 数组", 400, "RT_INPUT");
    this.store.updateBinding(platformSessionId, (x) => {
      const cur = x.outbox ?? [];
      if (order.length !== cur.length || new Set(order).size !== order.length || order.some(id => !cur.some(m => m.messageId === id))) throw new RuntimeError("排队消息已变化（可能刚发出一条），请按最新顺序再调整", 409, "RT_OUTBOX_CHANGED");
      x.outbox = (order as string[]).map(id => cur.find(m => m.messageId === id)!);
    }, undefined, { bump: false });
    this.syncQueuedTitle(platformSessionId);
    return this.outboxChanged(platformSessionId, "reorder", actor);
  }

  /** 开始修改排队消息：先暂停自动发送，免得正在改的那条被发出去（已暂停时保持原因不变） */
  holdOutboxForEdit(platformSessionId: string, actor: string): SessionBinding {
    const b = this.outboxSession(platformSessionId);
    if (!b.outbox?.length || b.outboxPaused) return b;
    this.store.updateBinding(platformSessionId, (x) => { if (x.outbox?.length && !x.outboxPaused) x.outboxPaused = { at: new Date().toISOString(), reason: "正在修改排队消息", editing: true }; }, undefined, { bump: false });
    return this.outboxChanged(platformSessionId, "hold", actor);
  }

  /** 继续发送：解除暂停；会话空闲就立刻发队首。onlyEditHold：只解除「正在修改」造成的暂停，别的暂停原因保留 */
  resumeOutbox(platformSessionId: string, actor: string, opts: { onlyEditHold?: boolean } = {}): SessionBinding {
    const b = this.outboxSession(platformSessionId);
    if (opts.onlyEditHold && !b.outboxPaused?.editing) return b;
    if (b.outboxPaused) this.store.updateBinding(platformSessionId, (x) => { delete x.outboxPaused; }, undefined, { bump: false });
    const out = this.outboxChanged(platformSessionId, "resume", actor);
    void this.drainOutbox(platformSessionId);
    return out;
  }

  /**
   * 插话（Pi / Codex / Claude Code）：把一条排队消息送进正在运行的这一轮，在当前工具执行完、下一次调用模型前送达。
   * 送达（原生记录里出现这条用户消息）才移出队列；没送出或本轮结束前没送达，就留在排队里照常处理。
   * 插话沿用本轮的模型与推理强度。
   */
  async steerQueuedMessage(platformSessionId: string, messageId: string, actor: string): Promise<SessionBinding> {
    const b = this.outboxSession(platformSessionId);
    const m = b.outbox?.find(x => x.messageId === messageId);
    if (!m) throw new RuntimeError("这条排队消息已发送或已撤销", 404, "RT_OUTBOX_GONE");
    if (m.scheduledFor) throw new RuntimeError("预约消息不能插话，请修改预约时间", 409, "RT_STATE");
    if (m.steering) return b;
    const run = this.running.get(platformSessionId);
    if (!run?.handle || run.stopRequested) throw new RuntimeError("本轮没有在运行，无法插话；消息会在本轮结束后照常发出", 409, "RT_STEER_UNAVAILABLE");
    if (!run.handle.steer) throw new RuntimeError(`${RUNTIME_LABEL[b.runtimeKind]} 不支持插话，请排队发送`, 409, "RT_STEER_UNAVAILABLE");
    const attachmentIds = m.attachments?.map(a => a.attachmentId) ?? [];
    const driverImages = attachmentIds.length ? this.attachments.images(attachmentIds, platformSessionId) : [];
    const sessionFiles = attachmentIds.length ? this.attachments.materializeSessionFiles(attachmentIds, platformSessionId) : [];
    const key = `${platformSessionId}|${messageId}`, turnNo = run.turnNo, clientMessageId = randomUUID();
    this.steeringInFlight.add(key);
    try {
      this.store.updateBinding(platformSessionId, (x) => { const y = x.outbox?.find(z => z.messageId === messageId); if (y) y.steering = { at: new Date().toISOString(), actor, turnNo, clientMessageId }; }, undefined, { bump: false });
      this.outboxChanged(platformSessionId, "steer", actor, { messageId, turnNo });
      let steerPrompt = m.prompt;
      if (this.privacyEngine && run.privacy?.scope === "app-io" && this.privacyEngine.getConfig().enabled) {
        steerPrompt = (await this.privacyEngine.anonymize(m.prompt, {
          sessionId: platformSessionId,
          trackerKey: run.privacy.trackerKey,
          channel: "user_prompt",
          profile: run.privacy.profile
        })).text;
      }
      if (sessionFiles.length) steerPrompt = this.appendAttachedFilesPrompt(steerPrompt, sessionFiles);
      await run.handle.steer({ clientMessageId, prompt: steerPrompt, ...(driverImages.length ? { images: driverImages } : {}) });
    } catch (e) {
      this.steeringInFlight.delete(key);
      this.clearSteering(platformSessionId, [messageId]);
      throw new RuntimeError(`插话没有送出：${bounded((e as Error).message, 300).text}。这条仍在排队`, 409, "RT_STEER_FAILED");
    } finally {
      this.steeringInFlight.delete(key);
      // 插话请求期间本轮已经结束：没送达的退回排队，接着照常发
      if (this.running.get(platformSessionId)?.turnNo !== turnNo) { this.clearUndeliveredSteers(platformSessionId); void this.drainOutbox(platformSessionId); }
    }
    const session = this.store.updateBinding(platformSessionId, x => {
      x.lastUserMessageAt = new Date().toISOString();
    }, undefined, { bump: false });
    this.emit("session", { platformSessionId });
    return session;
  }

  private clearSteering(pid: string, messageIds: string[]): void {
    this.store.updateBinding(pid, (x) => { for (const m of x.outbox ?? []) if (m.steering && messageIds.includes(m.messageId)) delete m.steering; }, undefined, { bump: false });
    this.emit("session", { platformSessionId: pid });
  }

  /** 本轮结束：还标着插话、又不在等应答的，说明没赶上本轮，退回排队并在对话里说明 */
  private clearUndeliveredSteers(pid: string): void {
    const stale = (this.store.binding(pid)?.outbox ?? []).filter(m => m.steering && !this.steeringInFlight.has(`${pid}|${m.messageId}`));
    if (!stale.length) return;
    this.clearSteering(pid, stale.map(m => m.messageId));
    const now = new Date().toISOString(), turnNo = stale[0]!.steering!.turnNo;
    this.store.upsertEvent(pid, {
      key: `platform:steer-undelivered:${stale.map(m => m.messageId).join(",")}`, kind: "notice", text: `插话没赶上第 ${turnNo} 轮（${stale.length} 条），已留在排队里`, turnNo,
      source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", recordedAt: now, occurredAt: now
    });
    this.emitEvent(pid);
    this.store.audit({ type: "outbox-steer-undelivered", platformSessionId: pid, messageIds: stale.map(m => m.messageId) });
  }

  private pauseOutbox(pid: string, reason: string, auto = false): void {
    const b = this.store.binding(pid);
    if (!b?.outbox?.length || b.outboxPaused) return;
    this.store.updateBinding(pid, (x) => { if (x.outbox?.length && !x.outboxPaused) x.outboxPaused = { at: new Date().toISOString(), reason: bounded(reason, 300).text, ...(auto ? { auto } : {}) }; }, undefined, { bump: false });
    this.store.audit({ type: "outbox-paused", platformSessionId: pid, reason: bounded(reason, 300).text });
    this.emit("session", { platformSessionId: pid });
  }

  /**
   * 发出队首：会话空闲、没暂停、指纹已刷新时才发。正在运行就什么也不做（本轮结束会再触发）。
   * 发送失败（排空、账号、图片等）暂停队列并写明原因，消息留在队首。
   */
  private async drainOutbox(pid: string): Promise<void> {
    if (this.outboxSending.has(pid) || this.fingerprintPending.has(pid) || this.shuttingDown) return;
    this.outboxSending.add(pid);
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const b = this.store.binding(pid), head = b?.outbox?.find(m => !m.scheduledFor || Date.parse(m.scheduledFor) <= Date.now());
        if (!b || !head || b.outboxPaused || b.archived || b.conflict || head.steering) return;
        if (this.running.has(pid) || b.turns.at(-1)?.completionPending || b.status !== "idle" || b.turns.some(t => ["queued", "running", "waiting-input"].includes(t.status))) return;
        // 截图照常持久化。仅推迟派发，避免它在自动提交前抢占执行轮次。
        const checking = this.autoDeployChecks.get(pid);
        if (checking?.evidenceTurns.some(n => isTurnEvidence(head.origin, pid, n))) { checking.deferred = true; return; }
        // 问答会话（v4.37）：页面当时以为还在运行、把「开始改」的同意放进了排队——发出时照样升级，不当普通问答发给只读会话
        if (this.outboxUpgrade(b, head)) { await this.upgradeQueued(pid, head); return; }
        try {
          const r = await this.sendTurn(pid, { idempotencyKey: `q-${head.messageId}`, prompt: head.prompt, attachmentIds: (head.attachments ?? []).map(a => a.attachmentId), expectedRevision: b.bindingRevision, ...(head.effort ? { effort: head.effort } : {}), speed: head.speed, outbox: { messageId: head.messageId, digest: outboxDigest(head) }, ...(head.origin ? { origin: head.origin } : {}), ...(head.segments?.length ? { segments: head.segments } : {}) }, head.actor);
          this.store.audit({ type: "outbox-sent", platformSessionId: pid, messageId: head.messageId, turnNo: r.operation.turnNo ?? null });
          return;
        } catch (e) {
          const code = (e as { code?: string }).code ?? "";
          if (code === "RT_BUSY") return;
          if (["RT_CONFLICT", "RT_OUTBOX_GONE", "RT_OUTBOX_CHANGED"].includes(code) && attempt < 3) continue;
          this.pauseOutbox(pid, `自动发送失败：${(e as Error).message}`, code === "RT_DRAINING");
          return;
        }
      }
    } finally { this.outboxSending.delete(pid); this.armReservation(pid); }
  }

  /** 排队的这条是不是在同意「开始改」：只认问答会话、队里只剩这一条、末尾那条回复在问要不要开始改（推荐里有「开始改」或回复自己问了） */
  private outboxUpgrade(b: SessionBinding, head: OutboxMessage): boolean {
    if (b.mode !== "chat" || b.outbox?.length !== 1) return false;
    const replies = b.quickReplies && this.quickKeyCurrent(b.platformSessionId, b.quickReplies.eventKey) ? b.quickReplies.replies : undefined;
    return isUpgradeConsent(head.prompt, replies, lastAssistantMessage(this.store.events(b.platformSessionId))?.text);
  }
  private async upgradeQueued(pid: string, head: OutboxMessage): Promise<void> {
    try {
      const r = await this.upgradeSession(pid, { idempotencyKey: `q-${head.messageId}`, prompt: head.prompt, outboxMessageId: head.messageId, codexChoice: head.codexChoice, speed: head.speed, effort: head.effort, ...(head.attachments?.length ? { attachmentIds: head.attachments.map(a => a.attachmentId) } : {}) }, head.actor);
      // 旧问答会话已归档：这条已经作为新会话的第一条发出，从旧会话的排队里拿掉
      this.store.updateBinding(pid, x => { x.outbox = x.outbox?.filter(m => m.messageId !== head.messageId); if (!x.outbox?.length) { delete x.outbox; delete x.outboxPaused; } }, undefined, { bump: false });
      this.store.audit({ type: "outbox-upgraded", platformSessionId: pid, messageId: head.messageId, to: r.session.platformSessionId });
      this.emit("session", { platformSessionId: pid });
    } catch (e) {
      const code = (e as { code?: string }).code ?? "";
      if (code !== "RT_BUSY") this.pauseOutbox(pid, `自动发送失败：${(e as Error).message}`, code === "RT_DRAINING");
    }
  }

  /** V3.0：角色行为验收证据（第三层）。只记验收结论引用，不改会话版本号 */
  recordRoleBehavior(platformSessionId: string, ref: string): SessionBinding {
    const b = this.managed(platformSessionId);
    if (!b.role) throw new RuntimeError("该会话没有角色绑定", 409, "RT_STATE");
    this.store.audit({ type: "role-behavior-verified", platformSessionId, ref });
    return this.store.updateBinding(platformSessionId, (x) => { x.role!.evidence.behaviorVerified = { at: new Date().toISOString(), ref }; }, undefined, { bump: false });
  }

  /** 外部写入冲突后：重新核对绑定与版本，用户显式恢复写入 */
  async resumeWrites(platformSessionId: string, expectedRevision: number, actor: string): Promise<SessionBinding> {
    const b = this.managed(platformSessionId);
    if (!b.conflict) return b;
    if (!b.nativeSessionId) throw new RuntimeError("没有原生会话", 409, "RT_STATE");
    const fp = await this.driver(b.runtimeKind).fingerprint(b.nativeSessionId, { workspace: b.workspace, ...(b.nativeFingerprint ? { previous: b.nativeFingerprint.value } : {}) }).catch(() => undefined);
    if (!fp) throw new RuntimeError("无法核对原生会话状态，维持只读", 409, "RT_UNVERIFIED");
    if (fp.note) this.noteFingerprint(platformSessionId, fp.note);
    if ((fp as { active?: boolean }).active) throw new RuntimeError("原生会话仍有活动，维持只读", 409, "RT_EXTERNAL_WRITE");
    await this.backfill(platformSessionId).catch(() => {});
    const out = this.store.updateBinding(platformSessionId, (x) => {
      delete x.conflict;
      x.nativeFingerprint = { value: fp.value, checkedAt: new Date().toISOString() };
      x.statusReason = "已核对并恢复平台写入";
    }, expectedRevision);
    this.store.audit({ type: "resume-writes", platformSessionId, actor });
    this.emit("session", { platformSessionId });
    return out;
  }

  private markConflict(platformSessionId: string, reason: string, evidence: string): void {
    const current = this.store.binding(platformSessionId);
    if (current?.conflict) return;
    const at = new Date().toISOString();
    const conflictId = randomUUID();
    this.store.updateBinding(platformSessionId, (x) => { x.conflict = { detectedAt: at, reason, evidence }; });
    this.store.audit({ type: "external-write", at, platformSessionId, runtimeKind: current?.runtimeKind, conflictId, reason, evidence });
    // 审计先持久化，指标监听器只异步发起检测，不解除冲突或恢复写入。
    this.emit("external-write", { platformSessionId, conflictId });
    void this.backfill(platformSessionId).catch(() => {});
    this.emit("session", { platformSessionId });
  }

  /** 指纹相关但不是冲突的情况（读不到原生记录沿用上次、语式升级重建基线）：只记审计，不拦写入 */
  private noteFingerprint(platformSessionId: string, note: string): void {
    this.store.audit({ type: "fingerprint-note", platformSessionId, note: bounded(note, 200).text });
  }

  /** 只接收 driver 从同一原生快照证明的本轮后台续写，不加载或猜测整段历史。 */
  private async syncNativeContinuation(pid: string) {
    const b = this.store.binding(pid);
    const live = b?.nativeSessionId ? this.driver(b.runtimeKind).continuationState?.(b.nativeSessionId) : undefined;
    const turn = live ? b?.turns.find(t => t.clientMessageId === live.clientMessageId) : b?.turns.at(-1);
    const latestTurnNo = b?.turns.at(-1)?.turnNo;
    if (this.shuttingDown || !b?.nativeSessionId || !b.nativeFingerprint || b.conflict || b.archived || this.running.has(pid) || turn?.status !== "completed" || !turn.endedAt) return undefined;
    const read = this.driver(b.runtimeKind).readContinuation;
    if (!read) return undefined;
    const toolCallIds = this.store.events(pid).filter(e => e.turnNo === turn.turnNo && e.source === "stream" && e.kind === "tool")
      .map(e => e.key.split(":tool:")[1]).filter((id): id is string => !!id);
    const previous = b.nativeFingerprint.value;
    const result = await read.call(this.driver(b.runtimeKind), b.nativeSessionId, { previous, toolCallIds, endedAt: turn.endedAt }).catch(() => undefined);
    const cur = this.store.binding(pid);
    if (!result || this.shuttingDown || !cur || cur.conflict || cur.bindingRevision !== b.bindingRevision || cur.nativeFingerprint?.value !== previous || this.running.has(pid) || cur.turns.at(-1)?.turnNo !== latestTurnNo) return undefined;
    const sameTurn = (x: SessionBinding) => !x.conflict && !x.archived && x.bindingRevision === b.bindingRevision && x.turns.at(-1)?.turnNo === latestTurnNo && x.turns.find(t => t.turnNo === turn.turnNo)?.status === "completed";
    let changed = false;
    const existing = new Map(this.store.events(pid).map(e => [e.key, e]));
    const streamedKeys = new Set([...(b.nativeFingerprint.streamedKeys ?? []), ...(result.streamedKeys ?? [])]);
    for (const event of result.events) {
      if (streamedKeys.has(event.key)) continue;
      const old = existing.get(event.key);
      if (old && old.text === event.text && old.partial === event.partial &&
          old.tool?.name === event.tool?.name && old.tool?.input === event.tool?.input &&
          old.tool?.output === event.tool?.output && old.tool?.status === event.tool?.status) continue;
      this.ingest(pid, event, turn.turnNo); changed = true;
    }
    // Partial responses keep the old baseline, so a later status/text update of the same native step is read again.
    if (!result.active && (result.fingerprint !== previous || streamedKeys.size !== (b.nativeFingerprint.streamedKeys?.length ?? 0))) this.store.updateBinding(pid, x => { x.nativeFingerprint = { value: result.fingerprint, checkedAt: new Date().toISOString(), ...(streamedKeys.size ? { streamedKeys: [...streamedKeys] } : {}) }; }, undefined, { bump: false, guard: x => sameTurn(x) && x.nativeFingerprint?.value === previous });
    if (changed) {
      this.store.updateBinding(pid, x => { delete x.quickReplies; delete x.quickAction; delete x.choiceHint; }, undefined, { bump: false, guard: sameTurn });
      this.store.audit({ type: "native-background-continuation", platformSessionId: pid, turnNo: turn.turnNo, previous, fingerprint: result.fingerprint, active: result.active });
      this.emit("session", { platformSessionId: pid }); this.emit("directory", {});
      if (!result.active) this.prepareCompletedTurn(pid, turn.turnNo);
    }
    return result;
  }

  /** 有界观察原进程的后台任务；超出观察期后，查看和发送前仍会重新核对。 */
  private watchNativeContinuation(pid: string, until = Date.now() + 10 * 60_000): void {
    if (this.shuttingDown || this.continuationTimers.has(pid) || Date.now() >= until) return;
    const b = this.store.binding(pid);
    if (!b || b.conflict || b.archived || this.running.has(pid) || b.turns.at(-1)?.status !== "completed" || !this.driver(b.runtimeKind).readContinuation) return;
    const timer = setTimeout(() => {
      this.continuationTimers.delete(pid);
      void this.syncNativeContinuation(pid).then(result => {
        if (!result || result.pending || result.active) this.watchNativeContinuation(pid, until);
        else {
          const pending = this.continuationFinalizers.get(pid);
          if (pending) void this.completeIdleTurn(pid, pending.turnNo, pending.stopRequested);
          else void this.drainOutbox(pid);
        }
      }).catch(() => {});
    }, 2000);
    timer.unref(); this.continuationTimers.set(pid, timer);
  }

  /** Automatic checks and queued inputs share the same continuation boundary. */
  private async completeIdleTurn(pid: string, turnNo: number, stopRequested: boolean): Promise<void> {
    if (this.continuationFinalizing.has(pid)) return;
    this.continuationFinalizing.add(pid);
    try {
      const b = this.store.binding(pid);
      if (!b || b.turns.at(-1)?.turnNo !== turnNo || this.running.has(pid)) return;
      if (b.nativeSessionId && this.driver(b.runtimeKind).continuationState?.(b.nativeSessionId)) {
        const proof = await this.syncNativeContinuation(pid);
        const live = this.driver(b.runtimeKind).continuationState?.(b.nativeSessionId);
        if (proof?.active || proof?.pending || live?.active) {
          this.continuationFinalizers.set(pid, { turnNo, stopRequested });
          this.watchNativeContinuation(pid);
          return;
        }
      }
      this.continuationFinalizers.delete(pid);
      try {
        const sent = await this.enforceFastChecks(pid, turnNo, stopRequested) || await this.enforceDesignPolish(pid, turnNo, stopRequested);
        if (!sent) {
          const latest = this.store.binding(pid);
          if (latest?.nativeSessionId && this.driver(latest.runtimeKind).continuationState?.(latest.nativeSessionId)?.active) {
            this.continuationFinalizers.set(pid, { turnNo, stopRequested }); this.watchNativeContinuation(pid); return;
          }
          this.startDesignCandidateCheck(pid, turnNo, stopRequested);
          this.startDesignGrantAudit(pid, turnNo);
          this.publishTurnCompletion(pid, turnNo); await this.drainOutbox(pid);
        }
      } catch { this.publishTurnCompletion(pid, turnNo); await this.drainOutbox(pid); }
      // A notification arriving during asynchronous evidence collection defers checks again.
      const cur = this.store.binding(pid);
      if (cur?.turns.at(-1)?.turnNo === turnNo && cur.nativeSessionId && this.driver(cur.runtimeKind).continuationState?.(cur.nativeSessionId)?.active) {
        this.continuationFinalizers.set(pid, { turnNo, stopRequested }); this.watchNativeContinuation(pid);
      }
    } finally { this.continuationFinalizing.delete(pid); }
  }

  /* ============================ 调度 ============================ */

  private runningCount(profileId: string): number {
    let n = 0;
    for (const [id] of this.running) if (this.store.binding(id)?.runtimeProfileId === profileId) n++;
    return n;
  }

  /** Room capacity spans all rooms; uncertain native effects retain their place. */
  private roomCapacityReached(binding: SessionBinding): boolean {
    if (!binding.roomRef) return false;
    const members = this.store.allBindings().filter(b => b.roomRef && b.runtimeKind === binding.runtimeKind);
    const held = new Set(members.filter(b => this.running.has(b.platformSessionId)).map(b => b.platformSessionId));
    const ledgers = new Map<string, ReturnType<SharedSlots["inspect"]>>();
    for (const member of members) {
      if (!ledgers.has(member.identityScopeId)) ledgers.set(member.identityScopeId, this.sharedSlots.inspect(member.identityScopeId));
      const ledger = ledgers.get(member.identityScopeId);
      if (ledger && "status" in ledger) return true;
      const operations = new Set(member.turns.map(t => t.operationId));
      if (ledger?.reservations.some(r => operations.has(r.operationId) && r.status !== "released")) held.add(member.platformSessionId);
    }
    return held.size >= 2;
  }

  projectExecutionUsage(projectId: string) {
    const policy = this.projectAdmissionSource?.(projectId);
    const scopes = this.store.allBindings().filter(b => b.projectRef === projectId).map(b => b.identityScopeId);
    return this.sharedSlots.projectUsage(projectId, policy ? { ...policy, existingScopes: scopes } : undefined, scopes);
  }

  private admissionRequest(b: SessionBinding, operationId: string) {
    const policy = b.projectRef ? this.projectAdmissionSource?.(b.projectRef) : undefined;
    const projectPolicy = policy ? { ...policy, existingScopes: this.store.allBindings().filter(x => x.projectRef === b.projectRef).map(x => x.identityScopeId) } : undefined;
    return { identityScopeId: b.identityScopeId, projectId: b.projectRef ?? b.platformSessionId, operationId, ownerId: this.slotOwner, limit: this.settings().maxRunningPerProfile, admissionClass: b.admissionClass ?? "business", ...(projectPolicy ? { projectPolicy } : {}) };
  }

  /** Publish the entire local queue before shared priority selection; never reserve for a waiting turn. */
  private schedule(opts: { dispatch?: boolean } = {}): void {
    const max = this.settings().maxRunningPerProfile;
    const queued = this.store.allOperations().filter(o => (o.state === "prepared" || o.state === "queued") && this.pendingPrompts.has(o.operationId))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const ready = new Set<string>();
    for (const op of queued) {
      const b = this.store.binding(op.platformSessionId); if (!b) continue;
      // worktree 还在后台检出：工作目录还不存在，先不进共享队列；检出结束会再调一次 schedule
      if (this.preparingWorktrees.has(b.platformSessionId)) continue;
      try {
        const ledger = this.sharedSlots.inspect(b.identityScopeId);
        const previous = new Set(b.turns.filter(t => t.operationId !== op.operationId).map(t => t.operationId));
        const held = !!ledger && ("status" in ledger || ledger.reservations.some(r => previous.has(r.operationId) && r.status !== "released"));
        const available = (!this.draining || this.finishQueuedOnDrain) && !this.running.has(b.platformSessionId) && this.runningCount(b.runtimeProfileId) < max && !this.roomCapacityReached(b) && !held;
        const result = this.sharedSlots.enqueue(this.admissionRequest(b, op.operationId), available);
        if (available && result.status === "queued") ready.add(op.operationId);
        else if (op.state !== "queued") {
          this.store.stepOperation(op.operationId, "queued", "等待共享调度、原生终态或 runtime 名额", "queued");
          this.store.updateBinding(b.platformSessionId, x => { x.statusReason = "排队中：等待共享调度与名额核对"; });
          this.emit("session", { platformSessionId: b.platformSessionId });
        }
      } catch (e) { console.error(`Shared queue held (${op.operationId}):`, e); }
    }
    // 创建请求里只同步登记排队意图（共享名额的优先级要能看到它），真正启动原生进程留到响应之后。
    if (opts.dispatch === false) return;
    if (this.draining && !this.finishQueuedOnDrain) return;
    for (const op of queued) {
      const b = this.store.binding(op.platformSessionId);
      if (!b || !ready.has(op.operationId) || this.running.has(b.platformSessionId) || this.runningCount(b.runtimeProfileId) >= max || this.roomCapacityReached(b)) continue;
      const dispatch = this.dispatch(op.operationId).catch(e => {
        console.error(`外部会话派发出错（${op.operationId}）：`, e);
        this.running.delete(op.platformSessionId);
        try { this.store.stepOperation(op.operationId, "dispatch-error", bounded((e as Error).message, 200).text, "unknown"); } catch { /* Hold durable capacity. */ }
        try { this.store.updateBinding(b.platformSessionId, x => { x.status = "unknown"; x.statusReason = `平台内部错误：${bounded((e as Error).message, 200).text}`; }); } catch { /* Storage unavailable. */ }
      });
      this.dispatches.add(dispatch);
      void dispatch.finally(() => this.dispatches.delete(dispatch));
    }
  }

  queuePosition(platformSessionId: string): number | undefined {
    const b = this.store.binding(platformSessionId);
    if (!b) return undefined;
    const op = this.store.allOperations().find(o => o.platformSessionId === platformSessionId && o.state === "queued");
    if (!op) return undefined;
    try { return this.sharedSlots.queuePosition(b.identityScopeId, op.operationId); } catch { return undefined; }
  }

  private retireQueue(op: OperationRecord, b: SessionBinding): void {
    this.store.stepOperation(op.operationId, "shared-queue-cancelled", "host observed undispatched intent", "failed");
    this.queueRetirements.set(op.operationId, { scope: b.identityScopeId, sourceRef: `runtime-operation:${op.operationId}:shared-queue-cancelled` });
    this.flushSlotFacts();
  }

  private flushSlotFacts(): void {
    for (const [id, fact] of this.queueRetirements) {
      try { if (this.sharedSlots.cancelQueued(fact.scope, id, { outcome: "not-executed", sourceRef: fact.sourceRef }).status === "cancelled") this.queueRetirements.delete(id); }
      catch (error) { console.error(`Shared queue cancellation held (${id}):`, error); }
    }
    for (const [id, fact] of this.usageFacts) {
      try { if (this.sharedSlots.recordUsage(fact.scope, id, fact.receipt).status !== "busy") this.usageFacts.delete(id); }
      catch (error) { console.error(`Native usage reconciliation held (${id}):`, error); }
    }
    for (const [id, fact] of this.slotFacts) {
      if (this.usageFacts.has(id)) continue; // Receipt publication must precede capacity release.
      try {
        if (this.sharedSlots.release(fact.scope, id, { outcome: fact.outcome, sourceRef: fact.sourceRef }).status === "released") this.slotFacts.delete(id);
      } catch (error) { console.error(`Shared slot reconciliation failed (${id}):`, error); }
    }
  }

  private validateTurnUsage(op: OperationRecord, b: SessionBinding, value: unknown): NativeTurnUsageReceipt {
    const receipt = nativeTurnUsageReceipt(value), turn = b.turns.find(t => t.operationId === op.operationId);
    if (!turn || receipt.runtimeKind !== b.runtimeKind || receipt.nativeSessionId !== b.nativeSessionId || receipt.nativeTurnId !== turn.nativeTurnId || receipt.clientMessageId !== turn.clientMessageId) throw new Error("Native usage receipt belongs to another turn/session/runtime/client");
    return receipt;
  }

  private observeTurnUsage(op: OperationRecord, b: SessionBinding, value: NativeTurnUsageReceipt): void {
    try {
      const receipt = this.validateTurnUsage(op, b, value);
      const prior = op.steps.find(x => x.step === "native-turn-usage");
      if (prior && JSON.stringify(nativeTurnUsageReceipt(JSON.parse(prior.detail))) !== JSON.stringify(receipt)) throw new Error("Conflicting persisted native usage receipt");
      if (!prior) this.store.stepOperation(op.operationId, "native-turn-usage", JSON.stringify(receipt));
      this.usageFacts.set(op.operationId, { scope: b.identityScopeId, receipt });
    } catch (error) { this.store.audit({ type: "native-usage-rejected", operationId: op.operationId, reason: String(error) }); }
  }

  /**
   * 本轮原生结果是不是「明确拒绝执行」：额度不足 / 账号认证失败。
   * 只看本轮的 native 证据（结构化错误码或错误正文），不看超时、断连这类传输现象——那些仍然留 unknown 等人核对。
   */
  private rejectionOf(result: { status: string; code?: string; reason?: string }): "quota" | "auth" | undefined {
    if (result.status === "completed") return undefined;
    const code = result.code ?? "", text = result.reason ?? "";
    if (AUTH_CODES.has(code) || AUTH_FAILURE.test(text)) return "auth";
    if (QUOTA_CODES.has(code) || QUOTA_FAILURE.test(text)) return "quota";
    return undefined;
  }

  private observeSlot(op: OperationRecord, b: SessionBinding, outcome: "completed" | "not-executed", state: OperationRecord["state"] = outcome === "completed" ? "confirmed" : "failed"): void {
    // Durable host observation precedes release; a crash retries this exact proof, never the native effect.
    this.store.stepOperation(op.operationId, "shared-slot-terminal", outcome, state);
    this.slotFacts.set(op.operationId, { scope: b.identityScopeId, outcome, sourceRef: `runtime-operation:${op.operationId}:shared-slot-terminal` });
    this.flushSlotFacts();
  }

  private async dispatch(operationId: string): Promise<void> {
    const op = this.store.operation(operationId)!;
    const pid = op.platformSessionId;
    const b = this.store.binding(pid)!;
    const input = this.pendingPrompts.get(operationId);
    if (!input) return;
    const previousOperations = new Set(b.turns.filter(t => t.operationId !== operationId).map(t => t.operationId));
    const ledger = this.sharedSlots.inspect(b.identityScopeId);
    const sameSessionHeld = ledger && !("status" in ledger) && ledger.reservations.some(r => previousOperations.has(r.operationId) && r.status !== "released");
    if (sameSessionHeld || ledger && "status" in ledger) {
      if (op.state !== "queued") {
        this.store.stepOperation(operationId, "queued", "原会话旧轮次尚无可信终态，等待核对", "queued");
        this.store.updateBinding(pid, x => { x.statusReason = "排队中：旧轮次停止结果仍需核对"; });
        this.emit("session", { platformSessionId: pid });
      }
      return;
    }
    const slot = this.sharedSlots.reserve(this.admissionRequest(b, operationId));
    if (slot.status !== "reserved") {
      const budgetBlocked = slot.status === "budget-exhausted" || slot.status === "budget-unknown";
      const reason = budgetBlocked ? `预算阻塞：${slot.reason}` : `排队中：共享账号名额 ${slot.status}`;
      if (op.state !== "queued" || budgetBlocked && b.statusReason !== reason) {
        this.store.stepOperation(operationId, budgetBlocked ? "budget-blocked" : "queued", slot.reason ?? `共享账号名额等待核对：${slot.status}`, "queued");
        this.store.updateBinding(pid, x => { x.statusReason = reason; });
        this.emit("session", { platformSessionId: pid });
      }
      return;
    }
    // 问答会话的权限固定在只读档：旧版本允许在「本轮选项」里改，存下的别的权限 / 待生效权限在派发前收回
    if (b.mode === "chat" && (b.permissionMode !== readOnlyPermissionMode(b.runtimeKind) || b.pendingPermissionMode)) {
      const ro = permissionOption(b.runtimeKind, readOnlyPermissionMode(b.runtimeKind))!;
      this.store.updateBinding(pid, x => {
        x.permissionMode = ro.id; x.permissionLabel = ro.label;
        delete x.pendingPermissionMode; delete x.pendingPermissionAfterTurn; delete x.approvalGrant;
        this.localDataGrants.delete(pid);
      });
      this.store.audit({ type: "chat-permission-reset", platformSessionId: pid, previous: b.pendingPermissionMode ?? b.permissionMode, mode: ro.id });
    }
    // Keep the active turn and its approval handling on the old policy until a new dispatch.
    if (b.mode !== "chat" && b.pendingPermissionMode && op.turnNo! > (b.pendingPermissionAfterTurn ?? 0)) {
      const next = this.sessionPermissionOptions(b).find(p => p.id === b.pendingPermissionMode);
      if (!next) {
        this.observeSlot(op, b, "not-executed");
        this.pendingPrompts.delete(operationId);
        this.store.stepOperation(operationId, "permission-invalid", "待生效权限已不受支持", "failed");
        this.finishTurn(pid, op.turnNo!, { status: "failed", reason: "待生效权限已不受支持，请重新选择权限模式" }, false);
        this.schedule(); return;
      }
      this.store.updateBinding(pid, x => {
        x.permissionMode = next.id; x.permissionLabel = next.label;
        delete x.pendingPermissionMode; delete x.pendingPermissionAfterTurn; delete x.approvalGrant;
        this.localDataGrants.delete(pid);
      });
    }
    this.store.stepOperation(operationId, "shared-slot-reserved", b.identityScopeId);
    this.pendingPrompts.delete(operationId);
    const turnNo = op.turnNo!;
    const turn = b.turns.find((t) => t.turnNo === turnNo)!;
    const run: Running = { turnNo, operationId, approvals: new Set() };
    this.running.set(pid, run);
    this.store.stepOperation(operationId, "dispatching", `发往 ${RUNTIME_LABEL[b.runtimeKind]}`, "dispatching");
    this.store.updateBinding(pid, (x) => {
      const t = x.turns.find((y) => y.turnNo === turnNo)!;
      t.status = "running"; t.startedAt = new Date().toISOString();
      x.lastActivityAt = { at: t.startedAt, source: "platform" };
      x.statusReason = op.kind === "create" ? "正在创建原生会话" : "正在恢复原生会话";
    });
    this.emit("session", { platformSessionId: pid });
    this.emit("directory", {});
    const sink = this.sinkFor(pid, turnNo, operationId);
    // V3.0：有角色绑定的会话每轮都重新注入同一份角色正文；正文丢失则不发送（不以无角色身份继续）
    let roleInstructions = b.role ? this.store.role(pid) : undefined;
    if (b.role && !roleInstructions) {
      this.running.delete(pid);
      this.observeSlot(op, b, "not-executed");
      this.store.stepOperation(operationId, "role-missing", "角色正文缺失", "failed", "角色正文缺失，未发送；不以无角色身份继续");
      this.finishTurn(pid, turnNo, { status: "failed", reason: "角色正文缺失，未发送" }, false);
      this.schedule();
      return;
    }
    let handle: TurnHandle;
    let startArgs: import("./driver.js").StartTurnArgs;
    let capabilityAccess: Awaited<ReturnType<typeof startCapabilityAccess>> | undefined;
    let platformBrowser: Awaited<ReturnType<typeof startPlatformBrowser>> | undefined;
    let privacyTurn: Running["privacy"] | undefined;
    let privacyProxyArg: import("./driver.js").StartTurnArgs["privacyProxy"] | undefined;
    try {
      if (b.evaluationPolicyHash && this.evaluationPolicy(b.runtimeKind)?.policyHash !== b.evaluationPolicyHash) throw new DriverStageError("Evaluation policy changed; not dispatched", "create");
      if (b.evaluation) {
        let checked: EvaluationBoundary;
        try { checked = normalizeEvaluation(b.workspace, b.evaluation); }
        catch (error) { throw new DriverStageError(`Evaluation boundary invalid: ${(error as Error).message}`, "create"); }
        if (!evaluationPermission(b.runtimeKind, effectivePermissionMode(b)) || JSON.stringify(checked) !== JSON.stringify(b.evaluation)) throw new DriverStageError("Evaluation policy paths or permissions changed; not dispatched", "create");
      }
      const selectedModel = input.model ?? b.requestedModel ?? (b.evaluation && b.nativeSessionId ? b.effectiveModel : undefined);
      if (b.evaluation && b.nativeSessionId && !selectedModel?.trim()) throw new DriverStageError("Protected continuation has no original effective model; preserve binding and reconcile before input", "create", b.nativeSessionId, true);
      // Codex 的累计快照携带请求数；续聊时把已持久化的基数带下去，避免驱动重启后从 0 重新数
      const priorRequestCount = b.runtimeKind === "codex" ? summarizeUsage(this.store.usageFor(b.platformSessionId)).requestCount : undefined;
      // 平台技能：派发这一刻对提示词做两件事，所有 runtime 同一条路径——
      //   1) 用户写的 `/技能名` 展开成「技能说明 + 用户原文」；2) 会话首轮补一份技能目录，让模型自己判断要不要调用。
      // 会话里记录的用户消息、幂等键、排队摘要仍是原文；评估保护会话和群聊只读成员两件事都不做（边界不允许跑技能里的命令）。
      // 自动化会话（项目 / 角色 / 评估）和群聊只读成员不展开也不补目录：它们的提示词是平台写的，不该带上给人用的技能。
      const platformPromptOn = !b.evaluation && !b.projectRef && !b.role
        && !(b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind));
      const skillsOn = this.platformSkillsRoot !== undefined && platformPromptOn;
      // 检查补救轮按登记的来源判断（V3.2），不再看正文前缀
      const turnOrigin = b.turns.find((t) => t.turnNo === turnNo)?.origin;
      const remediationTurn = isRemediationInput(turnOrigin, input.prompt);
      const humanTurn = !remediationTurn && (!turnOrigin || turnOrigin.kind === "user");
      const skillPrep = skillsOn
        ? preparePlatformPrompt(input.prompt, { firstTurn: turnNo === 1, root: this.platformSkillsRoot!, autoInvoke: !remediationTurn, ...(this.platformSkillSwitches?.disabledIds().length ? { disabled: this.platformSkillSwitches.disabledIds() } : {}), ...(b.platformSkillsExclude?.length ? { exclude: b.platformSkillsExclude } : {}) })
        : { prompt: input.prompt, skills: [] as PlatformSkillInfo[], indexed: [] as PlatformSkillInfo[], injectedText: undefined as string | undefined };
      // 平台公共记忆：首轮按场景条件注入，同样不进自动化 / 评估会话；失败只是不注入，不影响派发。
      let dispatchPrompt = skillPrep.prompt;
      const priorEvents = turnNo > 1 ? this.store.events(pid) : [];
      const deliveredTopicIds = new Set<string>();
      for (const e of priorEvents) {
        if (e.kind === "notice" && e.key.startsWith("platform-memory:") && e.injection?.topicIds?.length) {
          for (const id of e.injection.topicIds) deliveredTopicIds.add(id);
        }
      }
      if (platformPromptOn && turnNo === 1 && this.publicMemoryProvider) {
        try {
          const memory = this.publicMemoryProvider({ runtimeKind: b.runtimeKind, workspace: b.workspace, ...(b.worktree ? { repoRoot: b.worktree.repoRoot } : {}), prompt: input.prompt });
          if (memory?.text?.trim()) {
            dispatchPrompt = prependPlatformPreamble(memory.text, dispatchPrompt);
            if (memory.topicIds?.length) for (const id of memory.topicIds) deliveredTopicIds.add(id);
            this.ingest(pid, { key: `platform-memory:${turnNo}`, kind: "notice", text: (memory.count>0?`已载入平台公共记忆：${memory.count} 条`:`已载入公共记忆按需索引${memory.onDemand!==undefined?`：${memory.onDemand} 条`:""}`)+(memory.rules?.length?`，其中 ${memory.rules.length} 条强约束已登记检查规则（每轮结束后校验）`:""), source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", injection: { label: "平台公共记忆", text: memory.text, count: memory.count, ...(memory.onDemand !== undefined ? { onDemand: memory.onDemand } : {}), ...(memory.rules?.length ? { rules: memory.rules } : {}), ...(memory.topicIds?.length ? { topicIds: memory.topicIds } : {}) } }, turnNo);
            try { this.publicMemoryObserver?.injected?.({ platformSessionId: pid, runtimeKind: b.runtimeKind, turnNo, kind: "first", ...(memory.topicIds ? { topicIds: memory.topicIds } : {}), ...(memory.rules?.length ? { ruleIds: memory.rules.map((r) => r.ruleId) } : {}), ...(memory.onDemand !== undefined ? { onDemand: memory.onDemand } : {}) }); } catch { /* 统计失败不影响派发 */ }
          }
        } catch { /* 公共记忆读不了就不注入 */ }
      }
      const freshDesignAppIds: string[] = [];
      // 界面改动授权：用户刚在会话里确认了高保真稿，下一轮派发时告诉模型一次（按哪版稿、哪个方案、哪版合同改）。
      if (this.designScope(b) && !remediationTurn) {
        const announced = new Set(priorEvents.filter((e) => e.kind === "notice" && e.key.startsWith("platform-design-grant:")).flatMap((e) => (e.key.split(":")[1] ?? "").split(",")));
        const fresh = this.designGrantsFor(pid).filter((g) => g.valid && !announced.has(g.id));
        if (fresh.length) {
          freshDesignAppIds.push(...fresh.map((g) => g.appId));
          const block = designGrantPromptBlock(fresh);
          dispatchPrompt = prependPlatformPreamble(block, dispatchPrompt);
          this.ingest(pid, { key: `platform-design-grant:${fresh.map((g) => g.id).join(",")}:${turnNo}`, kind: "notice", text: `已告知模型界面改动授权：${fresh.map((g) => `${g.appId} 方案「${g.directionName}」`).join("、")}`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", injection: { label: "界面改动授权", text: block, count: fresh.length } }, turnNo);
        }
      }
      // 设计规范入口：通用规范共享，按本轮目标展开应用合同；新目标 / 合同换版补载，已加载的同版合同只提醒；平台检查反馈不补。
      // 注入只依赖「工作区有生效的设计合同」，不依赖检查器是否装好：检查器缺失时照样给规范，并明确告出这轮没有自动检查（WP1）。
      const touchedDesign = this.designUiTouched.has(pid);
      const priorDesign = priorEvents.some((e) => e.kind === "notice" && e.key.startsWith("platform-design:"));
      const enteredUiSceneLater = turnNo > 1 && !priorDesign && !remediationTurn && (touchedDesign || DESIGN_UI_INTENT.test(input.prompt));
      const designPromptOn = this.designScope(b);
      // 只读设计资产允许从安装目录解析。快照、变更检测、交付和应用写入仍严格使用会话工作区。
      const sourceRoot = designSourceRoot(this.designRoot(b), this.platformSkillsRoot && resolve(this.platformSkillsRoot, "../.."));
      if (designPromptOn && humanTurn && this.designFeedback && /^(?:【设计稿标注】|ui-\d{8}-)/.test(input.prompt.trimStart())) {
        const candidates = priorEvents.flatMap((e) => e.kind === "notice" && e.source === "platform" && e.designCandidate ? [e.designCandidate] : []).reverse();
        if (candidates.length) try { this.designFeedback.record({ session: pid, turnNo, prompt: input.prompt, candidates }); } catch { /* 反馈不可用不影响派发 */ }
      }
      if (designPromptOn && !remediationTurn && hasDesignSystem(sourceRoot)) {
        const uiIntent = DESIGN_UI_INTENT.test(input.prompt);
        // 生效设计上下文（WP2）：按应用展开「哪一版合同在生效」+ token 入口 + 组件/模式索引。
        // revision 变了（重新签发或回退）也触发一次注入，避免模型沿用上一轮的变量名或取值。
        const explicitAppIds = designTargetAppIds(sourceRoot, input.prompt);
        const appIds = explicitAppIds.length ? explicitAppIds
          : [...new Set([...freshDesignAppIds, ...(touchedDesign ? this.designTouchedApps.get(pid) ?? [] : [])])];
        const resolution = this.resolveDesignContextFor(sourceRoot, appIds);
        const changeNote = renderDesignRevisionChange(this.designContexts.get(pid), resolution);
        const previous = this.designContexts.get(pid);
        const needsContracts = resolution.contexts.some((c) => !previous?.contexts.some((old) => old.appId === c.appId && old.fingerprint === c.fingerprint));
        const shouldInjectDesign = touchedDesign || uiIntent || freshDesignAppIds.length > 0 || (priorDesign && explicitAppIds.length > 0 && needsContracts);
        if (shouldInjectDesign) {
          this.designUiTouched.delete(pid);
          this.designTouchedApps.delete(pid);
          const reminder = priorDesign && !needsContracts;
          const appsSection = renderDesignAppSection(resolution);
          let guidance: string[] = [];
          if (!reminder && this.designFeedback) try { guidance = this.designFeedback.guidance(resolution.contexts.map((c) => c.appId)); } catch { /* 读取失败只用生效合同 */ }
          if (!reminder) this.designContexts.set(pid, resolution);
          const block = [
            reminder ? designReminderBlock() : designContextBlock(!!this.designDriftChecker, appsSection, { mwg: !!this.designLegacyChecker }),
            ...(sourceRoot !== this.designRoot(b) ? [`设计资产根目录（只读）：${sourceRoot}。以上规范入口相对该目录，稿件仍放当前工作区的 .ui-refinement-runs/，不要修改安装目录。`] : []),
            ...guidance,
            ...(changeNote ? [changeNote] : [])
          ].join("\n");
          this.journalDesign({ at: new Date().toISOString(), session: pid, turnNo, kind: "context", mode: reminder ? "reminder" : "full", apps: (reminder ? [] : resolution.contexts).map((c) => ({ appId: c.appId, revision: c.revision?.revision ?? null })) });
          const unchecked = !reminder && !this.designDriftChecker;
          const signed = (reminder ? [] : resolution.contexts).map((c) => `${c.appId}${c.revision ? ` ${c.revision.revision}` : c.state === "stale" ? " 存档异常" : " 未签发"}`);
          dispatchPrompt = prependPlatformPreamble(block, dispatchPrompt);
          this.ingest(pid, { key: `platform-design:${turnNo}`, kind: "notice", text: reminder ? "已提醒沿用设计规范（回合结束会检查本轮新增的设计违规）" : unchecked ? "已载入设计规范入口（本轮自动检查器不可用，只能人工对照）" : "已载入设计规范入口（回合结束会检查本轮新增的设计违规）", source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", injection: { label: reminder ? "平台设计规范（提醒）" : "平台设计规范", text: block, count: 1, ...(signed.length ? { apps: signed.join("、") } : {}) } }, turnNo);
        }
      }
      // 现代网页写法（WP4）：上一轮回合末扫出比基线多的过时写法，这一轮派发时提醒一次（平台检查反馈轮不补，等人发的下一轮）。
      const legacyPending = this.designLegacyPending.get(pid);
      if (designPromptOn && legacyPending?.length && !remediationTurn) {
        this.designLegacyPending.delete(pid);
        const block = designLegacyReminderBlock(legacyPending);
        dispatchPrompt = prependPlatformPreamble(block, dispatchPrompt);
        this.ingest(pid, { key: `platform-design-mwg:${turnNo}`, kind: "notice", text: `已提醒模型上一轮多出的 ${legacyPending.length} 处过时写法（只提醒，不拦）`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", injection: { label: "现代网页写法提醒", text: block, count: legacyPending.length } }, turnNo);
      }
      // 后台补查（v4.30 P0-d）：上一轮预算外的页面补查出的问题，这一轮人发消息时提醒一次。
      const polishPending = this.designPolishPending.get(pid);
      if (designPromptOn && polishPending?.length && !input.prompt.startsWith(ENFORCEMENT_PROMPT_MARK)) {
        this.designPolishPending.delete(pid);
        const block = designPolishReminderBlock(polishPending);
        dispatchPrompt = prependPlatformPreamble(block, dispatchPrompt);
        this.ingest(pid, { key: `platform-design-polish-bg:${turnNo}`, kind: "notice", text: `已提醒模型后台补查发现的 ${polishPending.length} 类界面问题`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", injection: { label: "界面补查提醒", text: block, count: polishPending.length } }, turnNo);
      }
      // 视觉评审（WP9）：上一轮后台评审出的重要 / 一般问题，这一轮人发消息时提醒一次。
      const reviewPending = this.designReviewPending.get(pid);
      if (designPromptOn && reviewPending?.length && !remediationTurn) {
        this.designReviewPending.delete(pid);
        const block = designVisualReminderBlock(reviewPending);
        dispatchPrompt = prependPlatformPreamble(block, dispatchPrompt);
        this.ingest(pid, { key: `platform-design-review:${turnNo}`, kind: "notice", text: `已提醒模型上一轮视觉评审的 ${reviewPending.length} 条问题（只提醒，不拦）`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", injection: { label: "视觉评审提醒", text: block, count: reviewPending.length } }, turnNo);
      }
      // 压缩后重注入（第二步 2A，受开关控制）：检测到上下文压缩后的下一轮人发消息，重送强约束与本会话已命中条目（每次压缩只重送一次）。
      if (platformPromptOn && turnNo > 1 && humanTurn && this.publicMemoryReinjectProvider) {
        let lastCompactIdx = -1, lastReinjectIdx = -1;
        for (let i = 0; i < priorEvents.length; i++) {
          const e = priorEvents[i]!;
          if ((e.kind === "compaction" && (!e.compaction || (e.compaction.phase === "end" && !e.compaction.aborted && !e.compaction.error)))
            || (e.kind === "notice" && !e.key.startsWith("platform-memory:") && /压缩|compact/i.test(e.text ?? ""))) {
            lastCompactIdx = i;
          }
          if (e.kind === "notice" && e.key.startsWith("platform-memory:reinject:")) lastReinjectIdx = i;
        }
        if (lastCompactIdx >= 0 && lastCompactIdx > lastReinjectIdx) {
          try {
            const re = this.publicMemoryReinjectProvider({ runtimeKind: b.runtimeKind, workspace: b.workspace, ...(b.worktree ? { repoRoot: b.worktree.repoRoot } : {}), topicIds: [...deliveredTopicIds] });
            if (re?.text?.trim() && re.count > 0) {
              dispatchPrompt = prependPlatformPreamble(re.text, dispatchPrompt);
              if (re.topicIds?.length) for (const id of re.topicIds) deliveredTopicIds.add(id);
              this.ingest(pid, { key: `platform-memory:reinject:${turnNo}`, kind: "notice", text: `上下文压缩后已重注入平台公共记忆：${re.count} 条`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", injection: { label: "平台公共记忆（压缩后重注入）", text: re.text, count: re.count, ...(re.topicIds?.length ? { topicIds: re.topicIds } : {}) } }, turnNo);
              try { this.publicMemoryObserver?.injected?.({ platformSessionId: pid, runtimeKind: b.runtimeKind, turnNo, kind: "reinject", ...(re.topicIds ? { topicIds: re.topicIds } : {}) }); } catch { /* 统计失败不影响派发 */ }
            }
          } catch { /* 重注入失败不影响派发 */ }
        }
      }
      const currentPlan = b.phasePlan && this.store.binding(pid)?.phasePlan;
      if (platformPromptOn && !b.roomRef && !b.comparisonRef && currentPlan && remainingPhases(currentPlan).length) {
        dispatchPrompt = prependPlatformPreamble(phaseFocus(currentPlan), dispatchPrompt);
      }
      // 压缩重建后的下一轮另补完整阶段表。
      if (platformPromptOn && turnNo > 1 && humanTurn && currentPlan && remainingPhases(currentPlan).length > 0) {
        let lastCompactIdx = -1, lastPhaseReinjectIdx = -1;
        for (let i = 0; i < priorEvents.length; i++) {
          const e = priorEvents[i]!;
          if ((e.kind === "compaction" && (!e.compaction || (e.compaction.phase === "end" && !e.compaction.aborted && !e.compaction.error)))
            || (e.kind === "notice" && !e.key.startsWith("platform-memory:") && !e.key.startsWith("platform-phase-plan:") && /压缩|compact/i.test(e.text ?? ""))) {
            lastCompactIdx = i;
          }
          if (e.kind === "notice" && e.key.startsWith("platform-phase-plan:reinject:")) lastPhaseReinjectIdx = i;
        }
        if (lastCompactIdx >= 0 && lastCompactIdx > lastPhaseReinjectIdx) {
          const block = formatPhasePlanForPrompt(currentPlan, "compaction");
          dispatchPrompt = prependPlatformPreamble(block, dispatchPrompt);
          this.ingest(pid, { key: `platform-phase-plan:reinject:${turnNo}`, kind: "notice", text: "上下文压缩后已同步当前项目阶段进度", source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", injection: { label: "项目阶段进度（压缩后同步）", text: block, count: remainingPhases(currentPlan).length } }, turnNo);
        }
      }
      // 按需条目主动补载（第二步 2A，受开关控制）：每轮人发消息确定性匹配未送过的按需条目（含 ui/family/deploy 场景）；
      // 开关关闭时保持原行为（首轮非界面会话后续首次进入界面任务时按 onlyScenes: ["ui"] 补载一次）。
      let proactiveHandled = false;
      if (platformPromptOn && humanTurn && this.publicMemorySupplementProvider) {
        try {
          const sup = this.publicMemorySupplementProvider({ runtimeKind: b.runtimeKind, workspace: b.workspace, ...(b.worktree ? { repoRoot: b.worktree.repoRoot } : {}), prompt: input.prompt, excludeTopicIds: [...deliveredTopicIds], ...(touchedDesign ? { extraScenes: ["ui"] } : {}) });
          if (sup?.active) {
            proactiveHandled = true;
            if (sup.block?.text?.trim() && sup.block.count > 0) {
              dispatchPrompt = prependPlatformPreamble(sup.block.text, dispatchPrompt);
              if (sup.block.topicIds?.length) for (const id of sup.block.topicIds) deliveredTopicIds.add(id);
              const supKey = turnNo === 1 ? "platform-memory:1:supplement" : `platform-memory:${turnNo}`;
              this.ingest(pid, { key: supKey, kind: "notice", text: `已按需补载相关公共记忆：${sup.block.count} 条`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", injection: { label: "平台公共记忆（按需补载）", text: sup.block.text, count: sup.block.count, ...(sup.block.topicIds?.length ? { topicIds: sup.block.topicIds } : {}) } }, turnNo);
              try { this.publicMemoryObserver?.injected?.({ platformSessionId: pid, runtimeKind: b.runtimeKind, turnNo, kind: "supplement", ...(sup.block.topicIds ? { topicIds: sup.block.topicIds } : {}) }); } catch { /* 统计失败不影响派发 */ }
            }
          }
        } catch { /* 补载失败不影响派发 */ }
      }
      // 中途转场补载（旧行为兜底）：主动补载开关未开时，首轮非界面会话未加载 UI 类公共记忆，后续首次进入界面任务时自动补载一次
      if (!proactiveHandled && platformPromptOn && enteredUiSceneLater && this.publicMemoryProvider) {
        const firstUserText = priorEvents.find((e) => e.kind === "message" && e.role === "user" && e.turnNo === 1)?.text ?? "";
        const alreadyLoadedUiMemory = DESIGN_UI_INTENT.test(firstUserText) || priorEvents.some((e) => e.kind === "notice" && e.key.startsWith("platform-memory:") && !e.key.startsWith("platform-memory:reinject:") && (e.turnNo ?? 0) > 1);
        if (!alreadyLoadedUiMemory) {
          try {
            const extra = this.publicMemoryProvider({ runtimeKind: b.runtimeKind, workspace: b.workspace, ...(b.worktree ? { repoRoot: b.worktree.repoRoot } : {}), prompt: input.prompt, onlyScenes: ["ui"] });
            if (extra?.sceneSupplement && extra.text?.trim() && extra.count > 0) {
              dispatchPrompt = prependPlatformPreamble(extra.text, dispatchPrompt);
              this.ingest(pid, { key: `platform-memory:${turnNo}`, kind: "notice", text: `已补载界面相关公共记忆：${extra.count} 条`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", injection: { label: "平台公共记忆（场景补载）", text: extra.text, count: extra.count, ...(extra.topicIds?.length ? { topicIds: extra.topicIds } : {}) } }, turnNo);
              try { this.publicMemoryObserver?.injected?.({ platformSessionId: pid, runtimeKind: b.runtimeKind, turnNo, kind: "scene", ...(extra.topicIds ? { topicIds: extra.topicIds } : {}) }); } catch { /* 统计失败不影响派发 */ }
            }
          } catch { /* 补载失败不影响派发 */ }
        }
      }
      if (skillPrep.skills.length) this.ingest(pid, { key: `platform-skill:${turnNo}`, kind: "notice", text: `已载入平台技能：${skillPrep.skills.map((x) => x.name).join("、")}`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", ...(skillPrep.injectedText ? { injection: { label: "平台技能", text: skillPrep.injectedText, count: skillPrep.skills.length } } : {}) }, turnNo);
      const recordBinding = this.store.binding(pid) ?? b;
      const roleInstructionsSupported = this.profile(recordBinding.runtimeKind)?.capabilities.roleInstructions?.status === "supported";
      // Chat file isolation stays in the driver. Only host-side business actions may request explicit approval.
      const localOnly = effectivePermissionMode(b) === readOnlyPermissionMode(b.runtimeKind) || effectivePermissionMode(b) === 'plan';
      const businessChat = b.mode === 'chat' && humanTurn && !b.internal && !b.comparisonRef && !b.role && !b.projectRef;
      const readOnly = localOnly && !businessChat;
      const registry = this.localData;
      const gatewayRecordAvailable = !!(
        recordBinding.mode === "chat" && businessChat && recordBinding.capabilityGateway && this.capabilityGateway &&
        !recordBinding.evaluation && !recordBinding.roomRef &&
        registry && (registry.hasEnabled("local.notes.entries") || registry.hasEnabled("local.calendar.events"))
      );
      const recordAccess = recordBinding.mode !== "chat" && roleInstructionsSupported && !recordBinding.evaluation && !(recordBinding.roomRef && recordBinding.permissionMode === readOnlyPermissionMode(recordBinding.runtimeKind)) ? this.recordAccessProvider?.(recordBinding,turn.clientMessageId) : undefined;
      // 固定的平台提示块按会话语言出中文 / 英文版（多语言 v4.36）
      const prompts = platformPrompts(recordBinding.locale);
      if (recordAccess) roleInstructions = [roleInstructions, prompts.record(recordAccess)].filter(Boolean).join("\n\n");
      else if (gatewayRecordAvailable) {
        if (roleInstructionsSupported) roleInstructions = [roleInstructions, prompts.recordGateway].filter(Boolean).join("\n\n");
        else if (humanTurn) dispatchPrompt = prependPlatformPreamble(prompts.recordGateway, dispatchPrompt);
      }
      if (platformPromptOn && recordBinding.mode !== "chat" && /部署|上线|\bdeploy(?:ment)?\b/i.test(input.prompt)) {
        const instruction = deployInstruction(pid, recordBinding.locale);
        if (roleInstructionsSupported) roleInstructions = [roleInstructions, instruction].filter(Boolean).join("\n\n");
        else dispatchPrompt = prependPlatformPreamble(instruction, dispatchPrompt);
      }
      const existingPreview = this.uiPreviews.get(pid);
      const previewUrl = existingPreview?.url;
      if (!b.evaluation && !(b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind))) {
        const assertUiTurnActive = () => {
          const current = this.store.binding(pid);
          const latest = current?.turns.at(-1);
          if (current?.archived || latest?.clientMessageId !== turn.clientMessageId || latest?.endedAt) throw new Error('Surface turn expired');
        };
        const publishA2ui = (messages: unknown, opts?: { allowLegacyCompoundReinit?: boolean }) => {
          assertUiTurnActive();
          const projected = projectA2uiSurfaces(this.store.events(pid));
          const applied = applyA2uiTransaction(projected, messages, opts);
          sink.event({
            key: `platform:a2ui:${applied.surfaceId}:r${applied.revision}`,
            kind: 'message',
            role: 'assistant',
            text: '```a2ui\n' + applied.source + '\n```',
            source: 'platform',
            parserVersion: 'a2ui-p1@1',
            availability: 'recorded',
          });
          return applied;
        };
        platformBrowser = await startPlatformBrowser({
          ...(this.linkProvider ? { linkProvider: this.linkProvider } : {}),
          sessionId:pid,turnId:turn.clientMessageId,workspace:b.workspace,outputDir:join(b.workspace,".platform-browser",pid),event:e=>sink.event(e),renderCompound:input=>{
          assertUiTurnActive();
          const tx = compoundTransaction(input);
          const applied = publishA2ui(tx.messages, { allowLegacyCompoundReinit: true });
          return {ok:true,surfaceId:applied.surfaceId,revision:applied.revision,published:true};
        },platformUi:input=>{
          assertUiTurnActive();
          if (input.action === 'describe') return describeA2uiCatalog(input.catalogId);
          if (input.action === 'emit') {
            const applied = publishA2ui(input.messages);
            return {ok:true,surfaceId:applied.surfaceId,revision:applied.revision,status:applied.status,changedPaths:applied.changedPaths,published:true};
          }
          throw new Error('Unsupported platform_ui action');
        },...(this.acceptanceAuthProvider?{acceptanceAuth:this.acceptanceAuthProvider}:{}),...(previewUrl?{previewUrl}:{})});
        run.closeBrowser=platformBrowser.dispose;
        run.registerPreviewUrl=platformBrowser.registerPreviewUrl;
        const browserBlocks=[prompts.browserAcceptance,prompts.platformUi,prompts.uiEvidence,prompts.linkRead,prompts.processCleanup];
        if (roleInstructionsSupported) {
          roleInstructions=[roleInstructions,...browserBlocks].filter(Boolean).join("\n\n");
        } else if (turnNo === 1 && !remediationTurn) {
          // 不支持系统提示追加的 runtime（如 QoderCN）：将运行红线降级拼入首轮前言，避免静默丢失却照常受回合结束强约束拦截
          const runtimeRules = [prompts.runtimeRulesHeader, ...browserBlocks].join("\n");
          dispatchPrompt = prependPlatformPreamble(runtimeRules, dispatchPrompt);
        }
      }
      if (previewUrl) {
        const previewLine = previewUrlInstruction(previewUrl, recordBinding.locale);
        if (roleInstructionsSupported) roleInstructions=[roleInstructions,previewLine].filter(Boolean).join("\n\n");
        else dispatchPrompt = prependPlatformPreamble(previewLine, dispatchPrompt);
      }
      // 平台表达规范（生成式消息 V1.1 WP1）：合适的场景主动画 Mermaid 图。首轮决定、打标记，老会话不追补；
      // 支持系统提示追加的 runtime 每轮走 roleInstructions（压缩不丢），其余只在首轮前言里给一次。
      const presentation = planPresentationPolicy({
        platformPromptOn, turnNo, marked: !!recordBinding.presentationPolicy, roleInstructionsSupported,
        off: !!this.store.settings().presentationPolicyByRuntime?.[b.runtimeKind]?.off
      });
      if (presentation.mark) this.store.updateBinding(pid, (x) => { x.presentationPolicy = true; }, undefined, { bump: false });
      if (presentation.channel === "role-instructions") roleInstructions = [roleInstructions, prompts.presentation].filter(Boolean).join("\n\n");
      else if (presentation.channel === "preamble") dispatchPrompt = prependPlatformPreamble(prompts.presentation, dispatchPrompt);
      // 会话语言（v4.36）：英文会话让模型用英文回复。支持系统提示追加的每轮带上；其余 runtime 在用户发的轮次前言里带一句。
      const languageNote = localeInstructions(recordBinding.locale, platformPromptOn);
      if (languageNote && roleInstructionsSupported) roleInstructions = [roleInstructions, languageNote].filter(Boolean).join("\n\n");
      else if (languageNote && humanTurn) dispatchPrompt = prependPlatformPreamble(languageNote, dispatchPrompt);
      // 问答会话（v4.37）：只读，要改文件先问用户；每轮都带（压缩不丢），不支持系统提示追加的 runtime 在用户发的轮次前言里带。
      // Pi / Claude / Codex / Antigravity 问答阶段可以在草稿区出设计稿（chatDraft 交给 driver 放开 .ui-refinement-runs/ 与出稿脚本）；
      // driver 报这条路当前不可用（如 Codex 权限档案自检没过）时按纯只读问答处理
      const chatDraft = this.chatDraftForBinding(recordBinding);
      const chatModeText = chatModeInstructions(recordBinding.runtimeKind, !!chatDraft);
      if (recordBinding.mode === "chat" && roleInstructionsSupported) roleInstructions = [roleInstructions, chatModeText].filter(Boolean).join("\n\n");
      else if (recordBinding.mode === "chat" && humanTurn) dispatchPrompt = prependPlatformPreamble(chatModeText, dispatchPrompt);
      if (b.capabilityGateway && this.capabilityGateway && !b.evaluation && !b.roomRef && (!localOnly || registry || businessChat)) {
        if (!localOnly || businessChat) {
          const hint = localOnly
            ? '问答阶段外部只读能力默认免审批：所有已连接外部服务的只读查询能力（如邮件搜索/正文/附件、日历、GitHub、Cloudflare、阿里云、Bing）均直接开放，使用 capability_search → capability_describe → capability_invoke（邮件读取调用 google.mailbox.threads / google.mailbox.message / google.mailbox.attachment，不要用 gwscli 或 shell 绕过网关）；外部写入、发送或变更操作不在问答阶段开放。本地业务数据先查询核对重复，再用 create / update 申请本地业务授权；拒绝后说明受阻步骤和原因，不得声称成功或改走其他通道。'
            : '在已连接账号和当前会话的访问范围内，外部只读能力默认免审批。查询、搜索、读取和下载附件直接使用 capability_search → capability_describe → capability_invoke。新增、修改、删除、发送等变更需要授权，已有授权可复用，不得绕过拒绝结果。';
          if (roleInstructionsSupported) roleInstructions = [roleInstructions,hint].filter(Boolean).join('\n\n');
          else if (humanTurn) dispatchPrompt = prependPlatformPreamble(hint,dispatchPrompt);
        }
        if (registry) {
          const attachmentHint = registry.hasEnabled('local.runtime-sessions.history-attachments')
            ? ' 用户明确要求查找或复用以前上传的文件时，用 local.runtime-sessions.history-attachments 搜索。核对来源后用 download 临时读取，需长期保留时才用 local.runtime-sessions.attachments 的 create。'
            : '';
          const hint = '合己本地应用数据优先 capability_search → capability_describe → capability_invoke，先筛选聚合再取明细，避免浏览器逐页操作。本地查询和汇总无需授权。'+(readOnly?'当前仅允许本地查询。':'新增、修改、删除和批量写入需要授权，可选批准本次或本会话全部允许，已有授权可复用，不得绕过拒绝结果。') + attachmentHint;
          if (roleInstructionsSupported) roleInstructions = [roleInstructions,hint].filter(Boolean).join('\n\n');
          else if (humanTurn) dispatchPrompt = prependPlatformPreamble(hint,dispatchPrompt);
        }
        const approve: NonNullable<ExecutionContext['approve']> = async (req, signal) => {
          const action = req.localSession;
          const key = action && req.scope + ':' + action.operation;
          const granted = key && this.localDataGrants.get(pid)?.get(key);
          if (action && granted && granted.label === action.label) {
            this.store.audit({ type:'local-data-grant-used', platformSessionId:pid, scope:key, grantId:granted.id, requestId:req.id });
            return true;
          }
          const result = await sink.approval({
            nativeRequestId:req.id, kind:'tool', title:req.title, action:req.action, scope:req.scope,
            source:req.scope.startsWith('local:') ? '本地应用数据' : '外部能力网关',
            params:req.params, requiresExplicitApproval:true
          }, signal);
          return result.approve;
        };
        const capabilityHttp=await this.capabilityHttpFor(pid);
        const active = () => {
          const current = this.store.binding(pid);
          return this.running.get(pid) === run && !!current?.capabilityGateway && !current.archived && !current.roomRef && !current.evaluation &&
            this.localData === registry && current.mode === b.mode && effectivePermissionMode(current) === effectivePermissionMode(b) &&
            current.turns.some(t=>t.clientMessageId===turn.clientMessageId && (t.status==='running'||t.status==='waiting-input')) && current.status!=='stopping';
        };
        const notify: NonNullable<ExecutionContext['notify']> = (notice) => {
          try {
            sink.event({ key:`platform-capability-result:${notice.key}`, kind:'notice', text:notice.text, source:'platform', parserVersion:PROJECTION_VERSION, availability:'recorded', occurredAt:new Date().toISOString() });
          } catch { /* 会话流通知失败不影响能力执行与审计 */ }
        };
        const context = {sessionId:pid, turnId:turn.clientMessageId, approve, notify, ...(localOnly && businessChat ? {externalReadOnly:{active}} : {}), ...(registry ? {localData:{registry,readOnly,localOnly,active}} : {})};
        capabilityAccess=await startCapabilityAccess(this.capabilityGateway(),context,{http:capabilityHttp,deferApproval:b.runtimeKind !== "pi"});
        // 令牌绑会话、不绑回合；身份靠这里把「当前活动回合」换进来，模型改不了。
        this.capabilityHttp.get(pid)?.setTurn(context,capabilityAccess.dispatchHttp);
        const closeBrowser=run.closeBrowser;run.closeBrowser=async()=>{await capabilityAccess?.dispose();await closeBrowser?.();};
      }
      if (!b.evaluation) {
        const preUsage = this.store.usageFor(pid);
        const lastCache = this.cacheMonitor.lastSessionState(pid);
        const prevEndedIso = b.turns.filter((t) => t.turnNo < turnNo && t.endedAt).sort((a, c) => c.turnNo - a.turnNo)[0]?.endedAt;
        const prevTurnEndedAtMs = lastCache?.endedAtMs ?? (prevEndedIso ? Date.parse(prevEndedIso) : undefined);
        const prevContextTokens = lastCache?.contextTokens ?? estimateContextTokens(preUsage)?.tokens;
        const profile = this.profile(b.runtimeKind);
        const cliVersion = b.runtimeKind === "claude-code" ? (profile?.sdkVersion ?? profile?.binaryVersion ?? "unknown") : (profile?.binaryVersion ?? "unknown");
        const readOnlyRoom = !!(b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind));
        const codexSnap = b.runtimeKind === "codex" ? preUsage.filter((r) => r.counterMode === "cumulative").at(-1) : undefined;
        run.cacheProbe = {
          turnStartedAtMs: Date.now(),
          ...(prevTurnEndedAtMs !== undefined && Number.isFinite(prevTurnEndedAtMs) ? { prevTurnEndedAtMs } : {}),
          ...(prevContextTokens !== undefined ? { prevContextTokens } : {}),
          ...(lastCache?.model ?? b.effectiveModel ?? b.requestedModel ? { prevModel: lastCache?.model ?? b.effectiveModel ?? b.requestedModel } : {}),
          ...(lastCache?.prefix ? { prevPrefix: lastCache.prefix } : {}),
          prefix: computePrefixFingerprint({
            runtimeKind: b.runtimeKind,
            ...(roleInstructions ? { roleInstructions } : {}),
            ...(platformBrowser ? { platformBrowser: platformBrowser.access } : {}),
            ...(capabilityAccess ? {capabilityGateway:{...capabilityAccess.access,...(b.runtimeKind === 'antigravity' || b.runtimeKind === 'qodercn' ? {pointerPath: capabilityPointerPath(pid)} : {})}}:{}),
            readOnlyRoom,
            ...(selectedModel ?? b.effectiveModel ?? b.requestedModel ? { model: selectedModel ?? b.effectiveModel ?? b.requestedModel } : {}),
            platformSha: this.platformSha,
            cliVersion
          }),
          beforeUsageCount: preUsage.length,
          ...(codexSnap && typeof codexSnap.input === "number" ? { codexBefore: { input: codexSnap.input, cachedInput: codexSnap.cachedInput ?? 0 } } : {})
        };
      }
      const writable = b.mode !== "chat" && !b.evaluation && effectivePermissionMode(b) !== readOnlyPermissionMode(b.runtimeKind) && effectivePermissionMode(b) !== "plan";
      const producer = deploymentOrigin(b.turns, turn)?.producer;
      const observeDeployment = writable && this.autoDeployObserver && this.settings().autoDeploySince &&
        producer !== "harness.ui-evidence" && producer !== "harness.self-heal" && producer !== "harness.deploy-auto-resolve" && producer !== "harness.deploy-gate-retry";
      const sessionScripts = resolve(import.meta.dirname, "../../../scripts");
      const selfCheckout = writable && !b.worktree && !b.deployWorktree && !b.roomRef && !b.comparisonRef
        && (observeDeployment || (platformPromptOn && !!this.archiveReclaimer));
      if (selfCheckout || (writable && !b.worktree && b.deployWorktree)) {
        const createCmd = `node ${JSON.stringify(join(sessionScripts, "session-worktree.mjs"))} ${pid}`;
        const hint = b.deployWorktree
          ? `本会话已登记的部署工作区为 ${JSON.stringify(b.deployWorktree.path)}，修改该项目时请继续使用这个工作区。`
          : sessionLocaleOf(b.locale) === "en"
          ? `If you need a new Git worktree, run ${createCmd} at the repository root (optionally append a base ref, default to the live version when it is ahead of main). This creates .pi-worktrees/${pid} on pi/${pid} with sparse checkout. Avoid raw git worktree add. Skip this for read-only tasks.`
          : `需要新建 Git 工作区时，在目标仓库根目录运行 ${createCmd}（可在末尾追加基线版本，主分支落后时默认用线上版本），由平台精简检出到 .pi-worktrees/${pid}，分支 pi/${pid}。不要自行执行 git worktree add。只读任务无需建工作区。`;
        if (roleInstructionsSupported) roleInstructions = [roleInstructions, hint].filter(Boolean).join("\n\n");
        else dispatchPrompt = prependPlatformPreamble(hint, dispatchPrompt);
      }
      if (observeDeployment && this.autoDeployObserver) {
        try { await this.autoDeployObserver.start(b, turnNo, deploymentOrigin(b.turns, turn)); }
        catch (e) { this.store.audit({ type: "auto-deploy-baseline-error", platformSessionId: pid, turnNo, reason: String(e) }); }
      }
      await this.markWorkspaceBaseline(b, turnNo);
      await this.markDesignBaseline(b, turnNo);
      await this.markBoundaryBaseline(b, turnNo);
      const preparedPrivacy = await this.prepareTurnPrivacy(b, turnNo, selectedModel);
      if (preparedPrivacy) {
        privacyTurn = preparedPrivacy.running;
        privacyProxyArg = preparedPrivacy.driverProxy;
        run.privacy = privacyTurn;
        if (privacyTurn.scope === "app-io" && this.privacyEngine) {
          dispatchPrompt = (await this.privacyEngine.anonymize(dispatchPrompt, {
            sessionId: pid,
            trackerKey: privacyTurn.trackerKey,
            channel: "user_prompt",
            profile: privacyTurn.profile
          })).text;
        }
      }
      const turnEnv: Record<string, string> = {};
      if (previewUrl) turnEnv[PREVIEW_ENV] = previewUrl;
      // 与驱动的可写范围一致。技能的 --cwd 可以另指只读源码，不能据此改写交付位置。
      if (chatDraft || writable) turnEnv.UI_REFINE_RUNS_DIR = chatDraft?.dir ?? join(this.designRoot(b), RUNS_DIRNAME);
      if (selfCheckout && process.env.PATH) {
        turnEnv.PATH = join(sessionScripts, "session-bin") + ":" + process.env.PATH;
        turnEnv.PI_AGENT_RUNTIME_SESSION_ID = pid;
        turnEnv.PI_AGENT_SESSION_BASE = this.platformSha;
      }
      run.env = turnEnv;
      const dispatchAttachmentIds = input.attachmentIds ?? [];
      const driverImages = dispatchAttachmentIds.length ? this.attachments.images(dispatchAttachmentIds, pid) : [];
      const sessionFiles = dispatchAttachmentIds.length ? this.attachments.materializeSessionFiles(dispatchAttachmentIds, pid) : [];
      if (sessionFiles.length) dispatchPrompt = this.appendAttachedFilesPrompt(dispatchPrompt, sessionFiles);
      const sessionFilesDir = this.attachments.sessionFilesDir(pid);
      const ancestorFileDirs: string[] = [];
      let curAncestor = b.handoff?.from?.platformSessionId;
      for (let hop = 0; curAncestor && hop < 16; hop++) {
        const dir = this.attachments.sessionFilesDir(curAncestor);
        if (existsSync(dir) && !ancestorFileDirs.includes(dir)) ancestorFileDirs.push(dir);
        curAncestor = this.store.binding(curAncestor)?.handoff?.from?.platformSessionId;
      }
      const mwgReads = !b.evaluation && !(b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind)) ? mwgReadRoots(this.platformSkillsRoot) : [];
      const readRoots = [
        ...(recordAccess ? [recordAccess.contextFile, recordAccess.clientPath] : []),
        ...(capabilityAccess?.downloadDir ? [capabilityAccess.downloadDir] : []),
        ...(sessionFiles.length || existsSync(sessionFilesDir) ? [sessionFilesDir] : []),
        ...ancestorFileDirs,
        ...mwgReads
      ];
      if (b.runtimeKind === "claude-code") throw new RuntimeError("Claude Code runtime 已下线，仅可查看历史", 403, "RT_READ_ONLY");
      startArgs = {
        platformSessionId: b.platformSessionId,
        ...(capabilityAccess ? {capabilityGateway:capabilityAccess.access}:{}),
        ...(platformBrowser ? {platformBrowser:platformBrowser.access}:{}),
        ...(readRoots.length ? { recordReadRoots: readRoots } : {}),
        ...(b.nativeSessionId ? { nativeSessionId: b.nativeSessionId } : {}),
        ...(input.presetSessionId ? { presetSessionId: input.presetSessionId } : {}),
        workspace: b.workspace, ...(selectedModel ? { model: selectedModel } : {}),
        ...(b.worktree ? { worktree: { repoRoot: b.worktree.repoRoot, path: b.worktree.path, branch: b.worktree.branch } } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        ...(turn.speed ? { speed: turn.speed } : {}),
        ...(b.browserProfileId ? { browserProfileId: b.browserProfileId } : {}),
        permissionMode: effectivePermissionMode(b),
        ...(b.chatApprovalsReviewer ? { chatApprovalsReviewer: b.chatApprovalsReviewer } : {}),
        // 群聊只读成员：工具收紧到只读；可写成员（独立 worktree）按所选权限走审批
        ...(b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind) ? { readOnlyRoom: true } : {}),
        ...(chatDraft ? { chatDraft } : {}),
        ...(roleInstructions ? { roleInstructions } : {}),
        ...(b.evaluation ? { evaluation: structuredClone(b.evaluation) } : {}),
        ...(privacyProxyArg ? { privacyProxy: privacyProxyArg } : {}),
        env: turnEnv,
        prompt: dispatchPrompt, ...(driverImages.length ? { images: driverImages } : {}), clientMessageId: turn.clientMessageId,
        ...(priorRequestCount !== undefined ? { priorRequestCount } : {})
      };
      handle = await this.driver(b.runtimeKind).startTurn(startArgs, sink);
    } catch (e) {
      if (privacyTurn?.reportProxy) {
        const rejected = privacyTurn.route?.getRejectedCount?.();
        privacyTurn.reportProxy(privacyTurn.route?.getRequestCount() ?? 0,
          e instanceof ProxyHandshakeError ? "handshake-failed" : rejected ? "request-rejected" : undefined);
      }
      privacyTurn?.route?.dispose();
      this.capabilityHttp.get(pid)?.setTurn(undefined);
      await capabilityAccess?.dispose();
      await platformBrowser?.dispose();
      this.running.delete(pid);
      const err = e as Error;
      const stage = e instanceof DriverStageError ? e.stage : "unknown";
      const native = e instanceof DriverStageError ? e.nativeSessionId : undefined;
      const msg = bounded(err.message, 600).text;
      const cur = this.store.binding(pid)!;
      const notExecuted = stage === "spawn" || stage === "create" || e instanceof DriverStageError && e.notExecuted;
      if (!notExecuted) {
        if (!cur.nativeSessionId && native) this.bindNative(pid, native, { modelSource: "异常前的原生响应" });
        this.store.stepOperation(operationId, "unknown", msg, "unknown", "响应异常，结果未知；不会自动重发");
        this.finishTurn(pid, turnNo, { status: "unknown", reason: `结果未知：${msg}` }, false);
      } else if (native || cur.nativeSessionId) {
        // V28-05：原生会话已建、首轮发送失败 → 保留原生 ID，恢复时不再建一份
        if (!cur.nativeSessionId && native) this.bindNative(pid, native, { modelSource: "失败前的原生响应" });
        this.store.stepOperation(operationId, "dispatch-failed", msg, "failed", `原生会话已就绪，发送本轮失败：${msg}`);
        this.finishTurn(pid, turnNo, { status: "failed", reason: `发送失败：${msg}` }, false);
      } else {
        this.store.stepOperation(operationId, "create-failed", msg, "failed", `创建原生会话失败（${stage}）：${msg}`);
        this.store.updateBinding(pid, (x) => {
          const t = x.turns.find((y) => y.turnNo === turnNo)!;
          t.status = "failed"; t.statusReason = msg; t.endedAt = new Date().toISOString();
          x.status = "failed"; x.statusReason = `创建失败：${msg}`;
        });
      }
      const processEnded = e instanceof DriverStageError ? e.processEnded : undefined;
      if (notExecuted) this.observeSlot(op, b, "not-executed");
      else if (processEnded) {
        // 进程已确认退出：不会再有残留执行，放名额；回合结果仍如实标「未知」，不自动重发
        this.store.stepOperation(operationId, "process-ended", bounded(processEnded, 400).text);
        this.observeSlot(op, b, "completed", "unknown");
      } else this.sharedSlots.markUnknown(b.identityScopeId, operationId, `Dispatch outcome requires reconciliation: ${msg}`);
      this.store.audit({ type: "dispatch-failed", platformSessionId: pid, operationId, stage, message: msg });
      this.emit("session", { platformSessionId: pid });
      this.emit("directory", {});
      this.schedule();
      return;
    }
    run.handle = handle;
    if (/^(?:重试截图|retry screenshots)[。！!\s]*$/i.test(input.prompt.trim())) {
      const ev = turnEvidence(this.store.events(pid), turnNo, 1);
      const wsFiles = existsSync(join(b.workspace, ".git")) ? workspaceChangedFiles(b.workspace) : [];
      const files = frontendFilesOf([...(ev.sessionEditInputs ?? []), ...wsFiles]);
      this.uiEvidence.delete(pid);
      void this.triggerUiEvidence(pid, turnNo, files);
    }
    this.store.stepOperation(operationId, "confirmed", "原生会话已就绪，本轮输入已送出", "confirmed");
    this.store.updateBinding(pid, (x) => {
      if (x.status === "creating" || x.status === "idle" || x.status === "interrupted" || x.status === "unknown") x.status = "running";
      x.statusReason = "本轮运行中";
    });
    this.emit("session", { platformSessionId: pid });
    // 运行中途收到停止请求（还没拿到 handle 时）
    if (run.stopRequested) void handle.interrupt().catch(() => {});
    let result = await handle.done;
    // A pending MCP receipt ends just the native response. Keep the same host
    // turn, socket and authorization context until the original call settles.
    while (capabilityAccess && result.terminalObserved && result.status === "completed" && !run.stopRequested && !this.shuttingDown) {
      run.handle = undefined;
      const prompt = await capabilityAccess.continuation();
      if (!prompt) break;
      if (run.stopRequested || this.shuttingDown || this.running.get(pid) !== run) {
        result = { status: "interrupted", terminalObserved: true };
        break;
      }
      const nativeSessionId = this.store.binding(pid)?.nativeSessionId;
      if (!nativeSessionId) {
        result = { status: "failed", terminalObserved: true, reason: "授权处理已结束，原生会话不可用，未重发操作" };
        break;
      }
      const { images, presetSessionId, priorRequestCount, ...resume } = startArgs;
      try {
        if (result.usageReceipt) this.observeTurnUsage(op, this.store.binding(pid)!, result.usageReceipt);
        handle = await this.driver(b.runtimeKind).startTurn({ ...resume, nativeSessionId, prompt, clientMessageId: randomUUID() }, sink);
        run.handle = handle;
        if (run.stopRequested) void handle.interrupt().catch(() => {});
        result = await handle.done;
      } catch (error) {
        result = { status: "failed", terminalObserved: error instanceof DriverStageError && !!error.notExecuted,
          reason: "授权后的原生续接失败，操作未重发：" + bounded(String(error), 400).text };
        break;
      }
    }
    run.handle = undefined; // 原生终态已到，清理期间也不能再向该句柄插话
    const closeBrowser = async () => {
      privacyTurn?.route?.dispose();
      this.capabilityHttp.get(pid)?.setTurn(undefined);
      await capabilityAccess?.dispose();
      await platformBrowser?.dispose();
      if(platformBrowser?.receipts.length){
        const events=this.store.events(pid),failed=platformBrowser.receipts.filter(r=>!verifyScreenshotReceipt(r,pid,events));
        this.ingest(pid,{key:`browser-provenance:${turnNo}`,kind:"notice",source:"platform",parserVersion:PROJECTION_VERSION,availability:"recorded",text:failed.length?`截图来源校验未通过：${failed.length} 张图片缺少真实工具调用关联或字节已变化，不可用作验收证据。`:`截图来源校验通过：${platformBrowser.receipts.length} 张，已关联真实工具调用与 SHA-256。`},turnNo);
      }
    };
    if (handle.continuationDone) void handle.continuationDone.then(closeBrowser).catch(() => {});
    else await closeBrowser();
    const terminal = result.terminalObserved === true && result.status !== "unknown";
    // 原生明确拒绝执行（额度 / 认证错误 result）：本轮不会再产出原生工作，名额按 not-executed 放掉。
    // 这类预留留在 unknown 就是永久占用（unknown 永不按时间过期），部署脚本见 unknownOps > 0 就永远等不到空闲，
    // 排空一开就一直压住用户新消息。证据只认本轮原生报出的错误码 / 错误正文，不拿传输异常去猜。
    const rejection = terminal ? undefined : this.rejectionOf(result);
    if (terminal) {
      if (result.usageReceipt) this.observeTurnUsage(op, this.store.binding(pid)!, result.usageReceipt);
      this.observeSlot(op, b, "completed");
    } else if (result.processEnded) {
      // 进程已确认退出：这一轮不可能还在运行，释放名额；结果仍按原生记录如实标注（可能仍是未知）
      this.store.stepOperation(operationId, "process-ended", bounded(result.processEnded, 400).text);
      this.observeSlot(op, b, "completed");
    } else if (rejection) {
      this.store.stepOperation(operationId, "native-rejected", `${rejection === "quota" ? "额度" : "认证"}拒绝执行，名额按未执行释放：${bounded(result.reason ?? result.code ?? "", 400).text}`, "failed");
      this.observeSlot(op, b, "not-executed");
    } else this.sharedSlots.markUnknown(b.identityScopeId, operationId, result.reason ?? "Native terminal result unconfirmed");
    const cacheProbe = run.cacheProbe;
    const finishedPrivacy = run.privacy;
    this.running.delete(pid);
    const finalTurnResult = terminal ? result
      : result.processEnded && result.status !== "unknown" ? result
      : rejection ? { ...result, status: "failed" as const }
      : { ...result, status: "unknown" as const, reason: [result.reason ?? "原生终态尚未确认", result.processEnded ? "进程已结束，名额已释放" : ""].filter(Boolean).join("；") };
    this.finishTurn(pid, turnNo, finalTurnResult, run.stopRequested === true, cacheProbe, finishedPrivacy);
    // 额度：本轮结束后刷新一次（失败不影响会话）
    void this.refreshRateLimit(b.runtimeKind).catch(() => {});
    if (turnNo === 1 && b.nativeSessionId && this.store.binding(pid)?.titleGeneration) {
      const nativeId = b.nativeSessionId;
      void this.driver(b.runtimeKind).readTitle?.(nativeId, { workspace: b.workspace }).then(info => {
        if (this.shuttingDown || !info?.title?.trim() || info.titleKind === "preview" || !this.store.binding(pid)) return;
        this.bindNative(pid, nativeId, { ...info, modelSource: "首轮结束原生标题元数据" });
        this.emit("session", { platformSessionId: pid }); this.emit("directory", {});
      }).catch(() => {});
    }
    this.schedule();
  }

  private observeTurnCache(pid: string, turnNo: number, probe: NonNullable<Running["cacheProbe"]>, endedAtMs?: number): import("./types.js").TurnCacheStats | undefined {
    try {
      const cur = this.store.binding(pid);
      if (!cur || cur.evaluation) return undefined;
      const allUsage = this.store.usageFor(pid);
      const turnUsage = allUsage.slice(probe.beforeUsageCount);
      const nextCtx = estimateContextTokens(allUsage)?.tokens;
      const turn = cur.turns.find((t) => t.turnNo === turnNo);
      const turnEndedAtMs = endedAtMs ?? (turn?.endedAt ? Date.parse(turn.endedAt) : Date.now());
      const model = cur.effectiveModel ?? cur.requestedModel ?? probe.prefix.model;
      const codexSnap = cur.runtimeKind === "codex" ? allUsage.filter((r) => r.counterMode === "cumulative").at(-1) : undefined;
      const events = this.store.events(pid);
      const compactDetected = events.some((e) => e.turnNo === turnNo && e.kind === "notice" && /压缩|compact/i.test(e.text ?? ""));
      const input = {
        platformSessionId: pid,
        ...(cur.nativeSessionId ? { nativeSessionId: cur.nativeSessionId } : {}),
        ...(cur.title ? { sessionTitle: cur.title } : {}),
        runtimeKind: cur.runtimeKind,
        model,
        ...(probe.prevModel ? { prevModel: probe.prevModel } : {}),
        turnNo,
        turnStartedAtMs: probe.turnStartedAtMs,
        turnEndedAtMs: Number.isFinite(turnEndedAtMs) ? turnEndedAtMs : Date.now(),
        ...(probe.prevTurnEndedAtMs !== undefined ? { prevTurnEndedAtMs: probe.prevTurnEndedAtMs } : {}),
        ...(probe.prevContextTokens !== undefined ? { prevContextTokens: probe.prevContextTokens } : {}),
        ...(probe.prevPrefix ? { prevPrefix: probe.prevPrefix } : {}),
        prefix: { ...probe.prefix, model },
        turnUsageRecords: turnUsage,
        ...(probe.codexBefore ? { codexBefore: probe.codexBefore } : {}),
        ...(codexSnap && typeof codexSnap.input === "number" ? { codexAfter: { input: codexSnap.input, cachedInput: codexSnap.cachedInput ?? 0 } } : {}),
        compactDetected,
        ...(this.antigravityDataDir ? { antigravityDataDir: this.antigravityDataDir } : {}),
        ...(this.codexHome ? { codexHome: this.codexHome } : {})
      };
      const sample = this.cacheMonitor.observeTurn(input, nextCtx);
      if (sample && (sample.severity === "degraded" || sample.severity === "severe")) {
        this.store.audit({
          type: "cache-monitor-anomaly",
          platformSessionId: pid,
          runtimeKind: cur.runtimeKind,
          turnNo,
          hitRate: Number(sample.hitRate.toFixed(4)),
          wastedTokens: sample.wastedTokens,
          severity: sample.severity,
          sameVersionPrefixDrift: sample.sameVersionPrefixDrift
        });
      }
      return buildTurnCacheStats(input, sample);
    } catch { return undefined; /* 缓存监控失败绝不影响会话主流程 */ }
  }

  private observeTurnContext(pid: string, turnNo: number, probe?: Running["cacheProbe"], cacheStats?: import("./types.js").TurnCacheStats): import("./types.js").TurnContextStats | undefined {
    try {
      const cur = this.store.binding(pid);
      if (!cur || cur.evaluation) return undefined;
      const allUsage = this.store.usageFor(pid);
      const events = this.store.events(pid);
      const model = cur.effectiveModel ?? cur.requestedModel ?? probe?.prefix.model;
      return buildTurnContextStats({
        runtimeKind: cur.runtimeKind,
        ...(model ? { model } : {}),
        turnNo,
        events,
        usageRecords: allUsage,
        ...(probe?.prevContextTokens !== undefined ? { prevContextTokens: probe.prevContextTokens } : {}),
        ...(cacheStats?.firstCall?.totalIn ? { fallbackTotalTokens: cacheStats.firstCall.totalIn } : {})
      });
    } catch { return undefined; /* 上下文统计失败绝不影响会话主流程 */ }
  }

  private bindNative(pid: string, nativeId: string, info: { effectiveModel?: string; modelSource: string; effectiveEffort?: string; effortSource?: string; title?: string; titleKind?: "name" | "summary" | "preview" }): void {
    const b = this.store.binding(pid)!;
    if (b.nativeSessionId && b.nativeSessionId !== nativeId) throw new Error(`原生 ID 不一致：${b.nativeSessionId} ≠ ${nativeId}`);
    const other = this.store.findByNative(b.runtimeKind, b.hostId, nativeId);
    if (other && other.platformSessionId !== pid) throw new Error(`原生会话 ${nativeId} 已绑定到 ${other.platformSessionId}`);
    this.store.updateBinding(pid, (x) => {
      x.nativeSessionId = nativeId;
      if (info.title?.trim() && info.titleKind !== "preview" && x.titleSource !== "user") {
        x.title = bounded(info.title.trim(), 80).text; x.titleSource = "native";
        if (x.titleGeneration && ["pending", "running"].includes(x.titleGeneration.state)) x.titleGeneration.state = "superseded";
      }
      if (info.effectiveModel) { x.effectiveModel = info.effectiveModel; x.effectiveModelSource = info.modelSource; }
      if (info.effectiveEffort) { x.effectiveEffort = info.effectiveEffort; x.effectiveEffortSource = info.effortSource ?? info.modelSource; }
      if (x.status === "creating") { x.status = "running"; x.statusReason = "会话已创建"; }
    }, undefined, { bump: !b.nativeSessionId }); // Titles are metadata; do not invalidate a pending turn's operation revision.
  }

  /** 只有交付检查结束且未续发内部执行时，才发布一次用户完成态。 */
  /** 回合门禁结果记到这一轮的执行结束事件上（结束卡「开发 / 设计」计数的数据源）；记录失败不影响门禁本身。 */
  private recordGate(pid: string, turnNo: number, input: TurnGateInput): void {
    if (input.id.startsWith("design-") && input.state !== "running") {
      this.journalDesign({ at: new Date().toISOString(), session: pid, turnNo, kind: "gate", id: input.id, state: input.state, ...(input.summary ? { summary: input.summary.slice(0, 240) } : {}), ...(input.attempts ? { attempts: input.attempts } : {}) });
    }
    try {
      const end = [...this.store.events(pid)].reverse().find((e) => e.kind === "turn-status" && e.turnNo === turnNo);
      if (!end) return;
      const event = this.store.upsertEvent(pid, withTurnGate(end, input, new Date().toISOString()));
      if (event) this.emit("event", { platformSessionId: pid, event });
    } catch { /* 同上 */ }
  }

  private publishTurnCompletion(pid: string, turnNo: number): void {
    const b = this.store.binding(pid), turn = b?.turns.at(-1);
    if (!b || turn?.turnNo !== turnNo || !turn.completionPending || turn.continuedBy || this.running.has(pid)) return;
    const endedAt = new Date().toISOString();
    this.store.updateBinding(pid, x => { const t = x.turns.at(-1)!; delete t.completionPending; t.endedAt = endedAt; x.status = "idle"; x.statusReason = "本轮完成"; }, undefined, { bump: false });
    const end = this.store.events(pid).find(e => e.kind === "turn-status" && e.turnNo === turnNo && e.completionPending);
    if (end) {
      const event = this.store.upsertEvent(pid, settleTurnGates({ ...end, completionPending: false, occurredAt: endedAt }, endedAt));
      if (event) this.emit("event", { platformSessionId: pid, event });
    }
    this.emit("session", { platformSessionId: pid }); this.emit("directory", {});
    try { this.publicMemoryObserver?.turnEnded?.({ platformSessionId: pid, runtimeKind: b.runtimeKind, turnNo, status: turn.status }); } catch { /* observer */ }
    this.prepareCompletedTurn(pid, turnNo);
  }

  private abortCompletionCheck(pid: string, turnNo: number, reason: string, status: "interrupted" | "cancelled" = "interrupted"): void {
    const b = this.store.binding(pid), turn = b?.turns.at(-1);
    if (!b || turn?.turnNo !== turnNo || !turn.completionPending) return;
    this.finishTurn(pid, turnNo, { status, reason }, status === "cancelled");
  }

  privacyProxyHealth(): PrivacyProxyHealth {
    const health = this.privacyMonitor.snapshot();
    // 一轮仍在降级运行或已经拦下请求时，并发成功的另一轮不能盖住告警。
    for (const { privacy } of this.running.values()) {
      if (privacy?.fallback) return { ...health, state: "degraded", reason: privacy.fallback };
      if (privacy?.reportProxy && privacy.route?.getRejectedCount?.()) {
        return { ...health, state: "degraded", reason: "request-rejected" };
      }
    }
    return health;
  }

  private async ensurePrivacyProxy(): Promise<LocalPrivacyProxy | undefined> {
    if (!this.privacyEngine) return undefined;
    if (this.privacyProxy) return this.privacyProxy;
    if (!this.privacyProxyStarting) {
      const proxy = new LocalPrivacyProxy({ engine: this.privacyEngine });
      this.privacyProxyStarting = proxy.start().then(() => {
        this.privacyProxy = proxy;
        this.ownsPrivacyProxy = true;
        return proxy;
      }).catch((err) => {
        this.privacyProxyStarting = undefined;
        throw err;
      });
    }
    return this.privacyProxyStarting;
  }

  private async prepareTurnPrivacy(
    b: SessionBinding,
    turnNo: number,
    selectedModel: string | undefined
  ): Promise<{ running: NonNullable<Running["privacy"]>; driverProxy?: import("./driver.js").StartTurnArgs["privacyProxy"] } | undefined> {
    const engine = this.privacyEngine;
    if (!engine || b.evaluation) return undefined;
    const cfg = engine.getConfig();
    if (!cfg.enabled || cfg.defaultProfile === "off") return undefined;
    const profile: PrivacyProfile = cfg.defaultProfile;
    const trackerKey = `${b.platformSessionId}:turn:${turnNo}`;

    // Pi 支持走宿主机本地 LLM Proxy（全链路脱敏 + 真实 API Key 离沙箱）
    if (b.runtimeKind === "pi") {
      const modelRef = selectedModel ?? b.effectiveModel ?? b.requestedModel;
      const slash = modelRef?.indexOf("/") ?? -1;
      const provider = modelRef && slash > 0 ? modelRef.slice(0, slash) : undefined;
      const reportProxy = this.privacyMonitor.begin(provider ?? "");
      const upstream = provider ? resolvePiProviderUpstream(provider, { sourceAgentDir: this.privacyPiSourceDir }) : undefined;
      if (upstream) {
        try {
          const proxy = await this.ensurePrivacyProxy();
          if (proxy) {
            const route = proxy.registerRoute({
              sessionId: b.platformSessionId,
              trackerKey,
              upstreamBaseUrl: upstream.baseUrl,
              protocol: upstream.protocol,
              upstreamAuth: { headerName: upstream.authHeaderName, headerValue: upstream.authHeaderValue },
              profile
            });
            return {
              running: { trackerKey, scope: "full-proxy", profile, route, reportProxy },
              driverProxy: { baseUrl: route.proxyBaseUrl, placeholderApiKey: route.placeholderApiKey, protocol: upstream.protocol, replaceApiKeyEnv: true }
            };
          }
        } catch {
          /* 只记录失败类别，避免带出异常中的凭据和上游地址。 */
        }
      }
      const fallback = upstream ? "proxy-unavailable" : "upstream-unavailable";
      reportProxy(0, fallback);
      return { running: { trackerKey, scope: "app-io", profile, fallback } };
    } else if (b.runtimeKind === "claude-code") {
      try {
        const proxy = await this.ensurePrivacyProxy();
        if (proxy) {
          const upstreamBase = process.env["ANTHROPIC_BASE_URL"]?.trim() || "https://api.anthropic.com";
          const apiKey = process.env["ANTHROPIC_API_KEY"]?.trim();
          const route = proxy.registerRoute({
            sessionId: b.platformSessionId,
            trackerKey,
            upstreamBaseUrl: upstreamBase,
            protocol: "anthropic",
            ...(apiKey ? { upstreamAuth: { headerName: "x-api-key", headerValue: apiKey } } : {}),
            profile
          });
          return {
            running: { trackerKey, scope: "full-proxy", profile, route },
            driverProxy: { baseUrl: route.proxyBaseUrl, placeholderApiKey: route.placeholderApiKey, protocol: "anthropic", replaceApiKeyEnv: Boolean(apiKey) }
          };
        }
      } catch {
        /* 回退到 app-io 编排层 */
      }
    }

    return { running: { trackerKey, scope: "app-io", profile } };
  }

  private deanonymizeEventIfNeeded(pid: string, turnNo: number, e: DriverEvent): DriverEvent {
    const engine = this.privacyEngine;
    if (!engine) return e;
    const run = this.running.get(pid);
    if (run && run.privacy?.scope === "full-proxy") return e;
    const trackerKey = run?.turnNo === turnNo && run.privacy ? run.privacy.trackerKey : `${pid}:turn:${turnNo}`;
    const ctx = { sessionId: pid, trackerKey };
    let changed = false;
    let nextText = e.text;
    if (typeof e.text === "string" && e.text.includes("⟪PII:")) {
      const restored = engine.deanonymize(e.text, ctx);
      if (restored !== e.text) { nextText = restored; changed = true; }
    }
    let nextTool = e.tool;
    if (e.tool) {
      let toolChanged = false;
      let input = e.tool.input;
      let output = e.tool.output;
      if (typeof input === "string" && input.includes("⟪PII:")) {
        const r = engine.deanonymize(input, ctx);
        if (r !== input) { input = r; toolChanged = true; }
      }
      if (typeof output === "string" && output.includes("⟪PII:")) {
        const r = engine.deanonymize(output, ctx);
        if (r !== output) { output = r; toolChanged = true; }
      }
      if (toolChanged) {
        nextTool = { ...e.tool, ...(input !== undefined ? { input } : {}), ...(output !== undefined ? { output } : {}) };
        changed = true;
      }
    }
    if (!changed) return e;
    return { ...e, ...(nextText !== undefined ? { text: nextText } : {}), ...(nextTool ? { tool: nextTool } : {}) };
  }

  private finishTurn(pid: string, turnNo: number, r: TurnResult, stopRequested: boolean, cacheProbe?: Running["cacheProbe"], privacyCtx?: Running["privacy"]): void {
    // 本轮结束：看门狗计时随本轮失效，不能跨轮累计
    this.stalls.delete(pid);
    this.armStallSweep();
    // 平台审批随本轮结束失效
    for (const a of this.store.allApprovals()) {
      if (a.platformSessionId === pid && a.turnNo === turnNo && a.state === "pending") this.settleApproval(a.approvalId, "invalidated", { approve: false, reason: "本轮已结束" });
    }
    // 额度 / 限流不是一次普通的运行失败：额度会重置，会话应如实标成被中断，之后可显式续聊。
    const failed = r.status === "failed" || r.status === "unknown";
    const provider = providerFailure(r.code ?? "");
    const quotaFailure = failed && (provider ? provider === "quota" : QUOTA_FAILURE.test(r.reason ?? ""));
    const authFailure = failed && (provider ? provider === "auth" : AUTH_FAILURE.test(r.reason ?? ""));
    let status = r.status;
    if (stopRequested && (status === "interrupted" || status === "failed" || (quotaFailure && status === "unknown"))) status = "cancelled";
    else if (quotaFailure && (status === "failed" || status === "unknown")) status = "interrupted";
    const now = new Date().toISOString();
    const b = this.store.updateBinding(pid, (x) => {
      const t = x.turns.find((y) => y.turnNo === turnNo);
      if (status === "completed") { delete x.quotaResumeStreak; delete x.quotaMismatchRechecked; }
      delete x.quotaResume;
      if (t) {
        const origin = deploymentOrigin(x.turns, t);
        const repair = origin?.producer === "harness.deploy-auto-resolve" || origin?.producer === "harness.deploy-gate-retry" ||
          (origin?.producer === "harness.deploy-result" && !!x.autoDeployment && origin.causedBy === "deploy:" + x.autoDeployment.requestId);
        const evidence = origin?.producer === "harness.ui-evidence" &&
          x.turns.some(prior => prior.suppressNotification && isTurnEvidence(origin, pid, prior.turnNo));
        if (repair || evidence || (status === "completed" && this.autoDeployObserver?.pending(pid, t.continuationOf ?? turnNo))) t.suppressNotification = true;
        else delete t.suppressNotification;
        // 预检和门禁的失败仍可由 resolver 再次派发，只有它转人工时才算终态。
        if (repair && status === "failed" && origin?.producer === "harness.deploy-result" && x.autoDeployment && !x.autoDeployment.succeededAt) {
          t.deployFailure = "部署修复未完成，请查看会话。";
          appendDeploymentResult(x, x.autoDeployment.requestId, true);
        }
        t.completionPending = status === "completed" && !stopRequested && !!x.nativeSessionId;
        t.status = status;
        t.endedAt = now;
        if (r.reason || stopRequested) t.statusReason = stopRequested ? "已按请求停止" : r.reason;
        if (quotaFailure) t.quotaFailure = true;
        else if (authFailure) t.authFailure = true;
      }
      // 普通 turn 结束后会话回 idle；没有终态的中断标 interrupted；结果未知标 unknown
      x.status = t?.completionPending ? "running" : status === "interrupted" ? "interrupted" : status === "unknown" ? "unknown" : x.nativeSessionId ? "idle" : "failed";
      x.statusReason = status === "completed" ? "本轮完成" : status === "cancelled" ? "已按请求停止本轮" : status === "failed" ? `本轮失败${r.reason ? `：${r.reason}` : ""}` : status === "interrupted" ? `本轮被中断${r.reason ? `：${r.reason}` : ""}` : `本轮结果未知${r.reason ? `：${r.reason}` : ""}`;
      x.lastActivityAt = { at: now, source: "platform" };
      // 排队消息只在正常结束后自动接着发；停止 / 失败 / 未知时暂停，等人确认
      if (x.outbox?.length && status !== "completed" && !x.outboxPaused) x.outboxPaused = { at: now, reason: status === "cancelled" ? "已停止本轮" : status === "failed" ? "本轮失败" : status === "interrupted" ? "本轮被中断" : "本轮结果未知" };
    });
    if (b.turns.find(t => t.turnNo === turnNo)?.completionPending) this.store.updateBinding(pid, x => { x.statusReason = "正在检查并补齐本轮交付"; }, undefined, { bump: false });
    this.clearUndeliveredSteers(pid);
    const nt = b.turns.find((t) => t.turnNo === turnNo)?.nativeTurnId;
    const cacheStats = status === "completed" && cacheProbe ? this.observeTurnCache(pid, turnNo, cacheProbe, Date.parse(now)) : undefined;
    const contextStats = this.observeTurnContext(pid, turnNo, cacheProbe, cacheStats);
    const rawPrivacyStats: TurnPrivacyStats | undefined = this.privacyEngine && privacyCtx
      ? this.privacyEngine.consumeTurnStats(privacyCtx.trackerKey, { scope: privacyCtx.scope, profile: privacyCtx.profile })
      : undefined;
    const proxyRequests = privacyCtx?.scope === "full-proxy" ? privacyCtx.route?.getRequestCount() : undefined;
    const rejected = privacyCtx?.route?.getRejectedCount?.() ?? 0;
    // Pi 被拦截后也可能留下全零用量记录。只有本轮实际消耗过 token，才提示有用量却未确认代理请求。
    const missingProxy = proxyRequests === 0 && !!cacheProbe && this.store.usageFor(pid).slice(cacheProbe.beforeUsageCount)
      .some(r => [r.input, r.cachedInput, r.cacheCreation, r.output, r.reasoningOutput, r.total].some(n => (n ?? 0) > 0));
    privacyCtx?.reportProxy?.(proxyRequests ?? 0, missingProxy ? "no-proxy-request" : rejected ? "request-rejected" : undefined);
    const bypassReason = privacyCtx?.fallback
      ? (privacyCtx.fallback === "upstream-unavailable" ? "未能解析 Pi 上游配置" : "本机隐私代理启动或注册失败")
        + "，本轮仅保护会话输入与回复，工具输出和密钥隔离未受代理保护。"
      : missingProxy
        ? "本轮有模型用量，但没有经本机代理脱敏并由上游接收的模型请求，请检查 Pi runtime 和代理配置。"
        : undefined;
    const hasProtection = privacyCtx && (privacyCtx.scope === "app-io" || !!proxyRequests);
    const privacyStats: TurnPrivacyStats | undefined = bypassReason && privacyCtx
      ? {
          protectedCount: 0,
          uniqueEntities: 0,
          restoredCount: 0,
          unrestoredPlaceholders: 0,
          scope: privacyCtx.scope,
          engine: this.privacyEngine?.getConfig().l2Presidio?.enabled ? "node-l1+presidio" : "node-l1",
          profile: privacyCtx.profile,
          proxyRequests: 0,
          bypassed: true,
          bypassReason,
          byCategory: [],
          items: [],
          ...(privacyCtx.fallback ? rawPrivacyStats : undefined)
        }
      : hasProtection && rawPrivacyStats && rawPrivacyStats.protectedCount > 0
        ? { ...rawPrivacyStats, ...(proxyRequests !== undefined ? { proxyRequests } : {}) }
        : undefined;
    const privacyGuard = hasProtection && !bypassReason && !rejected
      ? {
          active: true,
          scope: privacyCtx.scope,
          profile: privacyCtx.profile,
          ...(proxyRequests !== undefined ? { proxyRequests } : {})
        }
      : undefined;
    const execTurn = b.turns.find((t) => t.turnNo === turnNo);
    const turnStartedAt = b.turns.find((t) => t.turnNo === (execTurn?.continuationOf ?? turnNo))?.startedAt ?? execTurn?.startedAt;
    this.store.upsertEvent(pid, settleTurnGates({
      // 与原生历史里的 turn 结束记录同 key：回补时合并，不重复显示
      key: nt ? `turn:${nt}` : `platform:turn-end:${turnNo}`, kind: "turn-status", status, text: status === "completed" ? "本轮完成" : b.statusReason ?? "", turnNo,
      source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", recordedAt: now, occurredAt: now,
      ...(execTurn?.authFailure ? { authFailure: true } : {}),
      completionPending: b.turns.find(t => t.turnNo === turnNo)?.completionPending === true,
      displayTurnNo: this.displayTurnNo(b, turnNo),
      ...(cacheStats ? { cacheStats } : {}),
      ...(contextStats ? { contextStats } : {}),
      ...(privacyStats ? { privacyStats } : {}),
      ...(privacyGuard ? { privacyGuard } : {}),
      ...(turnStartedAt ? { turnStartedAt } : {})
    }, now));
    this.emitEvent(pid);
    this.emit("session", { platformSessionId: pid });
    this.emit("directory", {});
    if (!b.turns.find(t => t.turnNo === turnNo)?.completionPending) try { this.publicMemoryObserver?.turnEnded?.({ platformSessionId: pid, runtimeKind: b.runtimeKind, turnNo, status }); } catch { /* 同上 */ }
    if (authFailure) { this.noteAuthFailure(b.runtimeKind, pid, r.reason ?? r.code ?? "认证失败"); this.scheduleAuthVerify(b.runtimeKind); }
    else if (quotaFailure) this.noteQuotaFailure(b.runtimeKind, pid, r.reason ?? r.code ?? "额度不足", r.code);
    else if (status === "completed") this.clearQuotaFailure(b.runtimeKind);
    if (quotaFailure && status === "interrupted") {
      if (QUOTA_MANUAL_TOPUP.has(b.runtimeKind)) this.store.audit({ type: "quota-manual-topup", runtimeKind: b.runtimeKind, platformSessionId: pid, turnNo });
      else void this.armQuotaResume(pid, turnNo).catch((e) => this.store.audit({ type: "quota-resume-arm-failed", platformSessionId: pid, reason: bounded(String(e), 200).text }));
    }
    // 快捷回复：本轮正常结束就预先生成，打开会话时按钮已就绪（结果只在内存缓存）
    if (status === "completed" && !b.turns.at(-1)?.completionPending) setTimeout(() => this.prepareCompletedTurn(pid, turnNo), 300).unref();
    // 摘要回复：失败 / 中断的轮次也总结已经写给用户的回复（正常结束的由快捷回复入口一并触发）
    if (status !== "completed" && !b.turns.find(t => t.turnNo === turnNo)?.completionPending) setTimeout(() => { void this.ensureTurnDigest(pid, turnNo).catch(() => {}); }, 300).unref();
    // 记录原生指纹：之后的外部写入据此判断（结束记录可能稍后落盘，延迟一点再取）
    // 指纹刷新后再发排队消息：否则自己这轮的写入会被当成外部写入
    if (b.nativeSessionId) {
      const id = b.nativeSessionId;
      this.fingerprintPending.add(pid);
      setTimeout(() => {
        const prev = this.store.binding(pid)?.nativeFingerprint?.value;
        void this.driver(b.runtimeKind).fingerprint(id, { workspace: b.workspace, ...(prev ? { previous: prev } : {}) }).then((fp) => {
          if (!fp) { this.fingerprintPending.delete(pid); this.abortCompletionCheck(pid, turnNo, "无法核对原生会话状态，本轮交付尚未验收"); this.pauseOutbox(pid, "无法核对原生会话状态，排队消息未自动发送"); return; }
          if (fp.note) this.noteFingerprint(pid, fp.note);
          const cur = this.store.binding(pid);
          if (!cur || cur.conflict || this.running.has(pid)) { this.fingerprintPending.delete(pid); return; }
          this.store.updateBinding(pid, (x) => { x.nativeFingerprint = { ...x.nativeFingerprint, value: fp.value, checkedAt: new Date().toISOString() }; }, undefined, { bump: false });
          this.fingerprintPending.delete(pid);
          this.watchNativeContinuation(pid);
          if (status === "completed") void this.completeIdleTurn(pid, turnNo, stopRequested);
        }).catch(() => { this.fingerprintPending.delete(pid); this.abortCompletionCheck(pid, turnNo, "无法核对原生会话状态，本轮交付尚未验收"); this.pauseOutbox(pid, "无法核对原生会话状态，排队消息未自动发送"); });
      }, 1500).unref();
    }
  }

  private designRoot = (b: SessionBinding): string => b.worktree?.path ?? b.workspace;
  /** 解析生效设计上下文；任何异常都降级成「只有规范入口」，不让注入把派发搞挂，也不假装知道生效版本。 */
  private resolveDesignContextFor = (sourceRoot: string, appIds: readonly string[]): DesignContextResolution => {
    try {
      return resolveDesignContext(sourceRoot, { appIds, ...(this.designRevisionsRoot ? { storeRoot: this.designRevisionsRoot } : {}) });
    } catch (e) {
      return { contexts: [], warnings: [`设计合同解析失败：${(e as Error).message}`], fingerprint: "error", storeRoot: this.designRevisionsRoot ?? "" };
    }
  };
  /**
   * 设计治理（规范注入 + 回合末检查 + 写法 / 评审提醒）的适用范围：只豁免评估会话、项目角色会话（旧栈）和群聊只读成员。
   * 群聊可写成员也带 role 绑定（room-member），但它在自己的 worktree 里真改界面文件，必须同样注入并检查——
   * 不能沿用「有 role 就不给平台提示词」的口径（那条管的是公共记忆和技能，不是设计治理）。
   */
  private designScope = (b: SessionBinding): boolean => !b.evaluation && !b.projectRef && !(b.role && !b.roomRef) && !(b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind));
  private designDriftApplies = (b: SessionBinding): boolean => !!this.designDriftChecker && this.designScope(b) && hasDesignSystem(this.designRoot(b));

  /** 回合开始给带设计规范的工作区拍一次快照，回合结束据此知道本轮改过哪些界面文件。与强约束记忆各拍各的，互不清理。 */
  private async markDesignBaseline(b: SessionBinding, turnNo: number): Promise<void> {
    try {
      if (!this.designDriftApplies(b)) return;
      const snap = await snapshotWorkspace(this.workspaceRef(b));
      if (!snap) return;
      const m = this.designBaselines.get(b.platformSessionId) ?? new Map<number, WorkspaceSnapshot>();
      m.set(turnNo, snap);
      for (const k of [...m.keys()]) if (k < turnNo - 3) m.delete(k);
      this.designBaselines.set(b.platformSessionId, m);
    } catch { /* 取证失败不影响派发 */ }
  }

  /** 当前登记中的会话 worktree（未归档、未开始清理）：越界写入只盯主检出目录和这些树。 */
  private boundaryWorktrees = (): string[] => [...this.store.allBindings()]
    .filter((x) => !x.archived && x.worktree && !x.worktree.removedAt)
    .map((x) => x.worktree!.path);

  /** worktree 会话（群聊只读成员除外）回合开始给主检出目录和其他会话的 worktree 拍快照，回合结束据此发现越界写入。 */
  private async markBoundaryBaseline(b: SessionBinding, turnNo: number): Promise<void> {
    try {
      if (!b.worktree || (b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind))) return;
      const snap = await snapshotBoundary(b.worktree.repoRoot, b.worktree.path, this.boundaryWorktrees());
      if (snap) this.boundaryBaselines.set(b.platformSessionId, { turnNo, snap });
      else this.boundaryBaselines.delete(b.platformSessionId);
    } catch { /* 取证失败不影响派发 */ }
  }

  /**
   * 越界写入的回合结束检查（只记录、不提醒，2026-12-09 用户要求）：本轮期间主检出目录 / 其他会话 worktree 的已跟踪文件变了，
   * 记审计（错误统计从这里采集）和时间线通知；不给模型续发，不影响会话。
   */
  private async recordBoundary(pid: string, turnNo: number): Promise<void> {
    try {
      const base = this.boundaryBaselines.get(pid);
      if (!base || base.turnNo !== turnNo) return;
      this.boundaryBaselines.delete(pid);
      const b = this.store.binding(pid);
      if (!b?.worktree || b.turns.at(-1)?.turnNo !== turnNo) return;
      const after = await snapshotBoundary(b.worktree.repoRoot, b.worktree.path, this.boundaryWorktrees());
      if (!after) return;
      const raw = boundaryChanges(base.snap, after);
      if (!raw.length) { this.recordGate(pid, turnNo, { id: "boundary", state: "passed" }); return; }
      const sessions = [...this.store.allBindings()].map((x) => ({ platformSessionId: x.platformSessionId, workspace: x.workspace, ...(x.worktree ? { worktreePath: x.worktree.path } : {}), turns: x.turns }));
      const a = attributeBoundary(raw, { pid, repoRoot: b.worktree.repoRoot, start: base.snap.at, end: after.at, sessions });
      if (!a.changes.length) { this.recordGate(pid, turnNo, { id: "boundary", state: "passed" }); return; }
      this.recordGate(pid, turnNo, { id: "boundary", state: "advisory", summary: "本轮期间主检出目录或其他会话的 worktree 有改动（只记录）" });
      this.store.audit({
        type: "boundary-write", platformSessionId: pid, turnNo, confidence: a.confidence, concurrent: a.concurrent.length,
        files: a.changes.reduce((n, c) => n + c.files.length, 0),
        trees: a.changes.slice(0, 10).map((c) => ({ path: c.path, main: c.main, files: c.files.slice(0, 10) }))
      });
      this.ingest(pid, { key: `boundary-write:${turnNo}`, kind: "notice", text: boundaryNotice(a), source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
      this.emit("session", { platformSessionId: pid });
    } catch { /* 取证失败不影响会话 */ }
  }

  /**
   * 合并回合结束的 4 道快速 / 确定性检查（强约束记忆、设计漂移、界面打磨交付物、交付物可达性；越界写入只记录，同时跑）：
   * 并行采集全部问题；若多项同时不通过，合成一条综合整改反馈一次性续发，避免挤牙膏式分批打回；
   * 全部通过后再由调用方执行耗时的 Playwright 自动打磨（enforceDesignPolish）。
   */
  private async enforceFastChecks(pid: string, turnNo: number, stopRequested: boolean): Promise<boolean> {
    const [results] = await Promise.all([Promise.all([
      this.evaluateMemoryRules(pid, turnNo, stopRequested),
      this.evaluateDesignDrift(pid, turnNo, stopRequested),
      this.evaluateUiReport(pid, turnNo, stopRequested),
      this.evaluateDeliverables(pid, turnNo, stopRequested)
    ]), this.recordBoundary(pid, turnNo)]);
    await this.recordDesignLegacy(pid, turnNo, stopRequested);
    const items = results.filter((x): x is NonNullable<typeof x> => !!x);
    if (!items.length) return false;
    const latest = this.store.binding(pid);
    if (!latest?.turns.find((t) => t.turnNo === turnNo)?.completionPending) return false;
    for (const item of items) item.beforeSend?.();
    const single = items.length === 1 ? items[0]! : undefined;
    const key = single ? single.idKey : `ce-${pid}-${turnNo}-${items.map((x) => x.idKey.slice(0, 2)).join("")}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
    const prompt = single
      ? single.singlePrompt
      : [
          `${ENFORCEMENT_PROMPT_MARK}这是平台自动发的综合检查反馈（共 ${items.length} 项未通过，每项最多 ${MAX_ENFORCEMENT_RETRIES} 次），不是用户的新需求。`,
          ...items.map((item, i) => `【待补齐项 ${i + 1}】\n${item.body}`),
          "请一次性按上面的步骤全部补齐后重新汇报；不需要道歉或解释，也不要重复已经完成的内容。"
        ].join("\n\n");
    const actor = single ? single.actor : "system:combined-enforcement";
    const r = await this.sendTurn(pid, { idempotencyKey: key, prompt, expectedRevision: latest.bindingRevision, origin: enforcementOrigin(actor, `${pid}#${turnNo}`) }, actor);
    for (const item of items) item.onSent(r.operation.turnNo);
    return true;
  }

  /**
   * 设计漂移的回合结束检查：本轮（补救链）改过样式 / 前端文件，才用宿主的棘轮对照基线，只反馈本轮新增或恶化的违规。
   * 有违规就返回待续发项由 enforceFastChecks 统一发出，最多 MAX_ENFORCEMENT_RETRIES 次；用尽后在时间线留一条通知，不阻断（部署门禁仍是最后一道）。
   */
  private async evaluateDesignDrift(pid: string, turnNo: number, stopRequested: boolean): Promise<{ idKey: string; actor: string; singlePrompt: string; body: string; beforeSend?: () => void; onSent: (nextTurnNo: number | undefined) => void } | null> {
    try {
      const b = this.store.binding(pid);
      const checker = this.designDriftChecker;
      if (!b || !checker || stopRequested || this.shuttingDown || this.draining || b.archived || b.conflict || b.turns.at(-1)?.status !== "completed" || b.turns.at(-1)?.turnNo !== turnNo || !this.designDriftApplies(b)) return null;
      const start = unfinishedChainStart(b.turns, turnNo);
      const prev = this.designDriftEnforcement.get(pid), inChain = prev !== undefined && prev.turnNo >= start && prev.turnNo <= turnNo;
      const attempt = inChain ? prev.attempt : 0, since = inChain ? Math.min(prev.since, start) : start;
      const m = this.designBaselines.get(pid);
      const first = m ? Math.min(...[...m.keys()].filter((k) => k >= since)) : Infinity;
      const base = m?.get(first);
      const done = () => { this.designDriftEnforcement.delete(pid); this.designBaselines.delete(pid); };
      if (!base) { this.designDriftEnforcement.delete(pid); return null; }
      const changedAll = await changedFilesSince(base, this.workspaceRef(b));
      const changes = collectDesignChanges(base.root, changedAll, "drift", { legacy: isDesignUiFile });
      this.designChanged.set(pid, { turnNo, files: changedAll, apps: changes.apps, ambiguous: changes.ambiguous });
      if (this.designGrantAuditor) this.designGrantChain.set(pid, { turnNo, since: first, files: changedAll, baseHead: base.head, existed: changedAll.filter((p) => { const sig = base.files.get(p); return sig !== undefined && sig !== "gone"; }) });
      // 没登记却动到了界面文件：不静默当作「非 UI」，明确告知模型本轮不会被自动检查、交付前需要登记。
      if (changes.ambiguous.length) {
        const shown = changes.ambiguous.slice(0, 3).join("、");
        this.ingest(pid, { key: `design-unregistered:${turnNo}`, kind: "notice", text: `本轮改动里有 ${changes.ambiguous.length} 个界面文件不属于任何已登记应用（${shown}${changes.ambiguous.length > 3 ? " 等" : ""}），这些文件不会进入设计检查`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
      }
      const changed = changes.uiFiles;
      if (!changed.length) { done(); return null; }
      this.designUiTouched.add(pid);
      this.designTouchedApps.set(pid, [...new Set([...(this.designTouchedApps.get(pid) ?? []), ...changes.apps.map((app) => app.appId)])]);
      const found = await checker(base.root, changed, {
        platformSessionId: pid, turnNo, attempt,
        apps: changes.apps.map((a) => ({ appId: a.appId, files: a.files })),
        ...(changes.ambiguous.length ? { ambiguous: changes.ambiguous } : {}),
      });
      // 基线不可用（合同换了、基线等人重新绑定）不是模型改得了的样式问题：不发回模型返工，每个会话只在时间线提示一次
      const unavailable = found.filter((p) => p.rule === "baseline-unavailable");
      if (unavailable.length && !this.designBaselineNoticed.has(pid)) {
        this.designBaselineNoticed.add(pid);
        this.ingest(pid, { key: `design-baseline-unavailable:${turnNo}`, kind: "notice", text: `设计基线等人重新绑定（${unavailable.map((p) => p.key).join("、")}）：这不是本轮的样式问题，不会让模型改；样式新增违规本轮没法按基线判，部署前门禁仍会检查。`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
        this.store.audit({ type: "design-baseline-unavailable", platformSessionId: pid, turnNo, problems: unavailable.length });
      }
      const problems = found.filter((p) => p.rule !== "baseline-unavailable");
      if (!problems.length) {
        done();
        this.recordGate(pid, turnNo, unavailable.length ? { id: "design-drift", state: "skipped", summary: "设计基线等人重新绑定，没能按基线判" } : { id: "design-drift", state: "passed", attempts: attempt });
        return null;
      }
      const lines = designDriftProblemLines(problems);
      // 群聊成员只能由人在群里 @ 投递（ROOM_OWNED），平台不能自己续一轮：如实记下违规，留给人决定，部署门禁仍会拦。
      if (b.roomRef) {
        done();
        this.ingest(pid, { key: `design-drift:${turnNo}`, kind: "notice", text: `设计规范检查发现本轮新增 ${problems.length} 处违规（群聊成员不自动续轮，请在群聊里 @ 它改；部署前仍会被门禁拦下）：${lines.slice(0, 3).join("；")}`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
        this.recordGate(pid, turnNo, { id: "design-drift", state: "failed", summary: `新增 ${problems.length} 处违规` });
        this.store.audit({ type: "design-drift-room", platformSessionId: pid, turnNo, problems: problems.length });
        return null;
      }
      if (attempt >= MAX_ENFORCEMENT_RETRIES) {
        done();
        this.ingest(pid, { key: `design-drift:${turnNo}`, kind: "notice", text: `设计规范检查仍有 ${problems.length} 处新增违规（已提醒 ${attempt} 次，不再自动提醒；部署前仍会被门禁拦下）：${lines.slice(0, 3).join("；")}`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
        this.recordGate(pid, turnNo, { id: "design-drift", state: "failed", attempts: attempt, summary: `仍有 ${problems.length} 处新增违规` });
        this.store.audit({ type: "design-drift-exhausted", platformSessionId: pid, turnNo, problems: problems.length });
        return null;
      }
      const key = `dd-${pid}-${turnNo}-${attempt}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
      const body = [
        "检查项：本轮改动不能新增设计 token 违规（写死的色值 / px 字号 / px 圆角 / 数字 z-index / 重定义基础 token）",
        `问题：\n${lines.join("\n")}`,
        `怎么改：\n${DESIGN_DRIFT_FIX}`
      ].join("\n\n");
      const singlePrompt = [
        `${ENFORCEMENT_PROMPT_MARK}这是平台自动发的检查反馈（第 ${attempt + 1} 次，最多 ${MAX_ENFORCEMENT_RETRIES} 次），不是用户的新需求。`,
        body,
        "请按上面的步骤改完后重新汇报；不需要道歉或解释，也不要重复已经完成的内容。"
      ].join("\n\n");
      return {
        idKey: key,
        actor: "system:design-drift-enforcement",
        singlePrompt,
        body,
        beforeSend: () => {
          this.ingest(pid, { key: `design-drift:${turnNo}`, kind: "notice", text: `设计规范检查发现本轮新增 ${problems.length} 处违规，已自动反馈给模型要求改掉（第 ${attempt + 1} 次）`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
          this.emit("session", { platformSessionId: pid });
        },
        onSent: (nextTurnNo) => {
          if (nextTurnNo !== undefined) this.designDriftEnforcement.set(pid, { turnNo: nextTurnNo, attempt: attempt + 1, since });
          this.store.audit({ type: "design-drift-sent", platformSessionId: pid, turnNo, attempt, problems: problems.length });
        }
      };
    } catch { return null; }
  }

  /**
   * 现代网页写法（WP4）：借用设计漂移算出的「本轮改过的文件」，按 polish 口径挑出界面文件交给宿主扫描器，
   * 只把比基线多出来的过时写法记进时间线、留到下一轮派发时提醒模型。不续发、不拦、不影响其它检查；任何失败只是不记录。
   * 扫描器不可用（没装、版本不符、超时）每个会话在时间线说一次，不当作「扫过没问题」。
   */
  private async recordDesignLegacy(pid: string, turnNo: number, stopRequested: boolean): Promise<void> {
    try {
      const b = this.store.binding(pid);
      const checker = this.designLegacyChecker;
      if (!b || !checker || stopRequested || this.shuttingDown || this.draining || b.archived || b.conflict || !this.designDriftApplies(b)) return;
      const rec = this.designChanged.get(pid);
      if (!rec || rec.turnNo !== turnNo) return;
      const changes = collectDesignChanges(this.designRoot(b), rec.files, "polish", { legacy: isPolishUiFile });
      if (!changes.uiFiles.length) return;
      const result = await checker(this.designRoot(b), changes.uiFiles, { platformSessionId: pid, turnNo, apps: changes.apps.map((a) => ({ appId: a.appId, files: a.files })) });
      if (!result.ok) {
        this.store.audit({ type: "design-mwg-unavailable", platformSessionId: pid, turnNo, reason: result.reason });
        this.recordGate(pid, turnNo, { id: "design-mwg", state: "skipped", summary: "没能运行" });
        if (this.designLegacyUnavailableNoticed.has(pid)) return;
        this.designLegacyUnavailableNoticed.add(pid);
        this.ingest(pid, { key: `design-mwg:${turnNo}`, kind: "notice", text: `现代网页写法检查没能运行（${result.reason}），本轮没有扫描过时写法`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
        return;
      }
      const reported = this.designLegacyReported.get(pid) ?? new Set<string>();
      const counts = new Map<string, number>();
      for (const f of result.findings) counts.set(`${f.file}|${f.ruleId}`, (counts.get(`${f.file}|${f.ruleId}`) ?? 0) + 1);
      const fresh = result.findings.filter((f) => !reported.has(`${f.file}|${f.ruleId}|${counts.get(`${f.file}|${f.ruleId}`)}`));
      if (!fresh.length) { this.recordGate(pid, turnNo, { id: "design-mwg", state: "passed" }); return; }
      this.recordGate(pid, turnNo, { id: "design-mwg", state: "advisory", summary: `多出 ${fresh.length} 处过时写法（只记录）` });
      for (const f of fresh) reported.add(`${f.file}|${f.ruleId}|${counts.get(`${f.file}|${f.ruleId}`)}`);
      this.designLegacyReported.set(pid, reported);
      const pending = [...(this.designLegacyPending.get(pid) ?? []), ...fresh];
      this.designLegacyPending.set(pid, pending.slice(-40));
      const shown = fresh.slice(0, 3).map(designLegacyLine).join("；");
      this.ingest(pid, { key: `design-mwg:${turnNo}`, kind: "notice", text: `现代网页写法：本轮改动比基线多出 ${fresh.length} 处过时写法（只记录，不拦；下一轮提醒模型）：${shown}${fresh.length > 3 ? " 等" : ""}`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
      this.emit("session", { platformSessionId: pid });
      this.store.audit({ type: "design-mwg-recorded", platformSessionId: pid, turnNo, findings: fresh.length, shown: Math.min(fresh.length, MAX_LEGACY_SHOWN) });
    } catch { /* 只是不记录 */ }
  }

  /**
   * 视觉评审（WP9）：L1 通过后在后台评审这轮截图。不 await——回合照常结束；评审完成后在时间线记一条，
   * 这次新发现的问题留到下一轮派发时提醒模型（页面上的已知问题不重复提醒；截图和上次评审时一样就沿用结论、时间线不再记）。
   * 同一会话同时只跑一个；任何失败只记审计 + 一行通知，不影响会话。
   */
  private startDesignVisualReview(pid: string, turnNo: number, root: string, shots: readonly string[], routes: readonly string[]): void {
    const reviewer = this.designVisualReviewer;
    if (!reviewer || !shots.length || this.designReviewRunning.has(pid)) return;
    this.designReviewRunning.add(pid);
    this.recordGate(pid, turnNo, { id: "design-review", state: "running" });
    const task = (async () => {
      let settled = false;
      try {
        const r = await reviewer({ root, shots: [...shots], routes: [...routes], platformSessionId: pid, turnNo, source: "turn-end" });
        if (this.shuttingDown || !this.store.binding(pid)) return;
        if (r.status !== "ok") {
          this.store.audit({ type: "design-review-skipped", platformSessionId: pid, turnNo, reason: r.reason });
          this.recordGate(pid, turnNo, { id: "design-review", state: "skipped", summary: r.status === "failed" ? "没能完成" : "未评审" }); settled = true;
          if (r.status === "failed") this.ingest(pid, { key: `design-review:${turnNo}`, kind: "notice", text: `视觉评审没能完成（${r.reason}），这轮界面没有 AI 评审意见`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
          this.emit("session", { platformSessionId: pid });
          return;
        }
        const actionable = r.findings.filter((f) => f.severity !== "suggestion");
        const suggestions = r.findings.length - actionable.length;
        if (actionable.length) {
          const pending = [...(this.designReviewPending.get(pid) ?? []), ...actionable];
          this.designReviewPending.set(pid, pending.slice(-20));
        }
        const major = actionable.filter((f) => f.severity === "major").length;
        // 已知问题（页面上早就有、还没解决的）不重复提醒，只在这里带一句数量；确认修好的也说一句
        const open = Math.max(0, r.open ?? 0), resolved = Math.max(0, r.resolved ?? 0);
        const knownOpen = Math.max(0, open - major);
        const deferred = r.deferred ? `本次看了 ${r.shots} 张，另有 ${r.deferred} 张待评` : "";
        const tail = [deferred, knownOpen ? `另有 ${knownOpen} 个已知问题还没解决` : "", resolved ? `确认修好 ${resolved} 个` : ""].filter(Boolean).join("，");
        if (r.reused) {
          // 截图和上次评审时一样：沿用上次结论，不在时间线上再说一遍
          this.recordGate(pid, turnNo, { id: "design-review", state: "passed", summary: `截图没变，沿用上次结论${open ? `（${open} 个已知问题还没解决）` : ""}` }); settled = true;
          this.emit("session", { platformSessionId: pid });
          this.store.audit({ type: "design-review-recorded", platformSessionId: pid, turnNo, reviewId: r.reviewId, findings: 0, actionable: 0, reused: true });
          return;
        }
        const text = actionable.length
          ? `视觉评审：上一轮改到的页面新发现 ${actionable.length} 条问题（重要 ${major}${actionable.length - major ? ` / 一般 ${actionable.length - major}` : ""}${suggestions ? ` / 另有建议 ${suggestions}` : ""}；只提醒，不拦，下一轮提醒模型）：${actionable.slice(0, 2).map(designVisualLine).join("；")}${tail ? `。${tail}` : ""}`
          : `视觉评审：上一轮改到的页面没有发现新问题${[tail, suggestions ? `${suggestions} 条建议见设计 harness` : ""].filter(Boolean).length ? `（${[tail, suggestions ? `${suggestions} 条建议见设计 harness` : ""].filter(Boolean).join("；")}）` : ""}`;
        this.ingest(pid, { key: `design-review:${turnNo}`, kind: "notice", text, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        const summary = actionable.length ? [`新发现 ${actionable.length} 条问题（重要 ${major}，只提醒）`, deferred].filter(Boolean).join("，") : tail;
        this.recordGate(pid, turnNo, { id: "design-review", state: actionable.length || deferred ? "advisory" : "passed", ...(summary ? { summary } : {}) }); settled = true;
        this.emit("session", { platformSessionId: pid });
        this.store.audit({ type: "design-review-recorded", platformSessionId: pid, turnNo, reviewId: r.reviewId, findings: r.findings.length, actionable: actionable.length });
      } catch { /* 评审失败不影响会话 */ } finally {
        this.designReviewRunning.delete(pid);
        if (!settled) this.recordGate(pid, turnNo, { id: "design-review", state: "skipped", summary: "没能完成" });
      }
    })();
    this.designReviewTasks.add(task);
    void task.finally(() => this.designReviewTasks.delete(task));
  }

  /**
   * 原型候选（v4.30 P0-a）：本轮（补救链）用「界面打磨」交付了原型，就交给宿主检查器建档、跑规范检查、记验收状态。
   * 不 await——回合照常结束；结果在时间线记一行（指纹没变就不重复记）。任何失败只记审计，不影响会话。
   */
  private startDesignCandidateCheck(pid: string, turnNo: number, stopRequested: boolean): void {
    const checker = this.designCandidateChecker;
    const b = this.store.binding(pid);
    if (!checker || !b || stopRequested || this.shuttingDown || this.draining || b.archived || b.conflict || !this.designScope(b) || this.designCandidateRunning.has(pid)) return;
    if (this.platformSkillSwitches && !this.platformSkillSwitches.enabled(UI_SKILL_ID)) return;
    let runIds: string[], userText = "";
    const roots = [...new Set([this.uiDeliveryWorkspace(b), this.designRoot(b), b.workspace])];
    try {
      const events = this.store.events(pid);
      const since = unfinishedChainStart(b.turns, turnNo);
      const startedAt = b.turns.find((t) => t.turnNo === since)?.startedAt;
      const sinceMs = startedAt ? Date.parse(startedAt) : NaN;
      const assistantText = b.turns.filter((t) => t.turnNo >= since && t.turnNo <= turnNo).map((t) => turnEvidence(events, t.turnNo).assistantText).join("\n");
      userText = events.filter((e) => e.turnNo !== undefined && e.turnNo >= since && e.turnNo <= turnNo && e.kind === "message" && e.role === "user" && e.text && !e.text.startsWith(ENFORCEMENT_PROMPT_MARK)).map((e) => e.text!).join("\n").slice(0, 4000);
      runIds = previewRunsOfTurn({ events, since, turnNo, assistantText, ...(this.platformSkillsRoot !== undefined ? { skillRoot: this.platformSkillsRoot } : {}), roots, ...(Number.isFinite(sinceMs) ? { sinceMs } : {}) });
    } catch { return; }
    if (!runIds.length) return;
    this.designCandidateRunning.add(pid);
    this.recordGate(pid, turnNo, { id: "design-candidate", state: "running" });
    const task = (async () => {
      let passed = 0, failed = 0, advisory = 0;
      try {
        const results = await checker({ roots, runIds, ...(userText ? { userText } : {}), platformSessionId: pid, turnNo });
        if (this.shuttingDown || !this.store.binding(pid)) return;
        for (const r of results) {
          if (r.status !== "ok") {
            this.store.audit({ type: "design-candidate-invalid", platformSessionId: pid, turnNo, runId: r.runId, reason: r.reason });
            continue;
          }
          const c = r.candidate;
          if (c.state === "accepted") passed++;
          else if (c.state === "needs-review" || c.state === "revising") { if (c.mode === "shadow") advisory++; else failed++; }
          this.store.audit({ type: "design-candidate-recorded", platformSessionId: pid, turnNo, runId: c.runId, appId: c.appId, scope: c.scope, mode: c.mode, state: c.state, unchanged: c.unchanged, l0: c.l0.length });
          if (c.unchanged) continue;
          this.ingest(pid, { key: `design-candidate:${turnNo}:${c.runId}`, kind: "notice", text: designCandidateNotice(c), designCandidate: designCandidateCard(c), source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        }
        this.emit("session", { platformSessionId: pid });
      } catch (e) {
        this.store.audit({ type: "design-candidate-failed", platformSessionId: pid, turnNo, reason: (e as Error)?.message?.slice(0, 200) ?? "unknown" });
      } finally {
        this.designCandidateRunning.delete(pid);
        this.recordGate(pid, turnNo, { id: "design-candidate", state: failed ? "failed" : advisory ? "advisory" : passed ? "passed" : "skipped", passed, failed, ...(advisory ? { summary: `${advisory} 份原型待复核（观察期，只记录）` } : {}) });
      }
    })();
    this.designCandidateTasks.add(task);
    void task.finally(() => this.designCandidateTasks.delete(task));
  }

  /**
   * 界面改动授权核对（第二批，观察期）：补救链结束、不再续发时，把整条链改过的登记应用界面文件交给宿主核对
   * 「有授权 / 按修复绑定当前合同 / 缺授权 / 授权失效」。宿主写台账；这里只在时间线留一句（全部有授权不提示）。
   * 不续发、不拦、不发给模型；任何失败只记审计。
   */
  private startDesignGrantAudit(pid: string, turnNo: number): void {
    const auditor = this.designGrantAuditor;
    const rec = this.designGrantChain.get(pid);
    this.designGrantChain.delete(pid);
    const b = this.store.binding(pid);
    if (!auditor || !rec || rec.turnNo !== turnNo || !b || this.shuttingDown || this.draining || b.archived || !this.designScope(b)) return;
    const root = this.designRoot(b);
    let apps: Array<{ appId: string; files: string[] }>;
    try { apps = collectDesignChanges(root, rec.files, "polish", { legacy: isPolishUiFile }).apps.map((a) => ({ appId: a.appId, files: a.files })); } catch { return; }
    if (!apps.length) return;
    const task = (async () => {
      try {
        const results = await auditor({ root, platformSessionId: pid, turnNo, since: rec.since, apps, baseHead: rec.baseHead, existedAtBase: rec.existed });
        if (this.shuttingDown || !this.store.binding(pid)) return;
        this.store.audit({ type: "design-grant-audit", platformSessionId: pid, turnNo, results: results.map((r) => ({ appId: r.appId, verdict: r.verdict, revision: r.revision, signals: r.signals.length })) });
        const text = designGrantAuditNotice(results);
        if (!text) return;
        this.ingest(pid, { key: `design-grant-audit:${turnNo}`, kind: "notice", text, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
      } catch (e) {
        this.store.audit({ type: "design-grant-audit-failed", platformSessionId: pid, turnNo, reason: (e as Error)?.message?.slice(0, 200) ?? "unknown" });
      }
    })();
    this.designGrantAuditTasks.add(task);
    void task.finally(() => this.designGrantAuditTasks.delete(task));
  }

  /**
   * 交付前自动打磨 L1：本轮（补救链）改过界面文件，就由平台起演示预览、用浏览器在手机 / PC × 浅 / 夜下检查改到的页面。
   * 通过：时间线留一行通知；有阻断问题：续发给同一会话，最多 MAX_ENFORCEMENT_RETRIES 次，用尽后留通知、不阻断（P2 起部署门禁会看记录）；
   * 没检查成（预览起不来、没有浏览器、超时）只记审计，不当作通过也不打扰会话。返回 true = 已经续发了一轮。任何失败都只是不检查。
   */
  private async enforceDesignPolish(pid: string, turnNo: number, stopRequested: boolean): Promise<boolean> {
    try {
      const b = this.store.binding(pid);
      const checker = this.designPolishChecker;
      if (!b || !checker || stopRequested || this.shuttingDown || this.draining || b.archived || b.conflict || b.turns.at(-1)?.status !== "completed" || b.turns.at(-1)?.turnNo !== turnNo || !this.designDriftApplies(b)) return false;
      const rec = this.designChanged.get(pid);
      this.designChanged.delete(pid);
      const changes = rec && rec.turnNo === turnNo ? collectDesignChanges(this.designRoot(b), rec.files, "polish", { legacy: isPolishUiFile }) : null;
      const changed = changes?.uiFiles ?? [];
      if (!changed.length) { this.designPolishEnforcement.delete(pid); return false; }
      const start = unfinishedChainStart(b.turns, turnNo);
      const prev = this.designPolishEnforcement.get(pid), inChain = prev !== undefined && prev.turnNo >= start && prev.turnNo <= turnNo;
      const attempt = inChain ? prev.attempt : 0, since = inChain ? Math.min(prev.since, start) : start;
      this.ingest(pid, { key: `design-polish:${turnNo}`, kind: "notice", text: "正在自动检查界面（手机 / PC × 浅色 / 夜间）…", source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
      this.emit("session", { platformSessionId: pid });
      const result = await checker(this.designRoot(b), changed, {
        platformSessionId: pid, turnNo, attempt,
        ...(changes && changes.apps.length ? { apps: changes.apps.map((a) => ({ appId: a.appId, files: a.files })) } : {}),
        ...(changes?.ambiguous.length ? { ambiguous: changes.ambiguous } : {}),
      });
      if (this.store.binding(pid)?.turns.at(-1)?.turnNo !== turnNo) return false;
      if (result.fidelity) this.ingest(pid, { key: `design-fidelity:${turnNo}`, kind: "notice", text: result.fidelity, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
      const gaps = result.fileResults?.some(f => f.incomplete);
      if (result.status === "skipped" || (result.status === "passed" && gaps)) {
        this.designPolishEnforcement.delete(pid);
        // 页数预算不够或接口状态、操作路径未完成：回合内不拖，转后台分批查完；预览起不来等别的原因照旧如实写「没能运行」。
        const over = polishUnchecked(result, isPolishBudgetReason);
        const other = (result.fileResults ?? []).filter((f) => f.status === "skipped" && !isPolishBudgetReason(f.reason));
        const queued = over.files.length > 0 && this.queueDesignPolishBackground(pid, turnNo, this.designRoot(b), over.files, over.routes, other.length);
        const text = queued
          ? `未验收：还有 ${over.routes} 个页面${gaps ? "有状态或操作没查完" : "超出本轮检查预算没查"}，正在后台补查（最多 ${POLISH_BACKGROUND_MINUTES} 分钟）${other.length ? `；另有 ${other.length} 个文件没能检查：${other.slice(0, 2).map((f) => `${f.path}：${f.reason ?? "未知原因"}`).join("；")}` : ""}`
          : `界面自动检查没能运行（${result.reason ?? "未知原因"}），本轮界面未经自动检查`;
        this.ingest(pid, { key: `design-polish:${turnNo}`, kind: "notice", text, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.recordGate(pid, turnNo, queued ? { id: "design-polish", state: "running", summary: `${over.routes} 个页面后台补查中` } : { id: "design-polish", state: "skipped", summary: "没能运行" });
        this.emit("session", { platformSessionId: pid });
        this.store.audit({ type: "design-polish-skipped", platformSessionId: pid, turnNo, reason: result.reason, ...(queued ? { background: { files: over.files.length, routes: over.routes } } : {}) });
        return false;
      }
      if (result.status === "passed") {
        this.designPolishEnforcement.delete(pid);
        const ruled = result.ruled?.length ?? 0;
        this.ingest(pid, { key: `design-polish:${turnNo}`, kind: "notice", text: `界面检查通过（${result.routes.join("、")}；手机 / PC × 浅色 / 夜间${ruled ? `；按先例放行 ${ruled} 处` : ""}${visualBaselineNote(result.visual)}）`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
        this.recordGate(pid, turnNo, { id: "design-polish", state: "passed", attempts: attempt, summary: `${result.routes.length} 个页面` });
        this.store.audit({ type: "design-polish-passed", platformSessionId: pid, turnNo, attempt, advisories: result.advisories.length });
        this.startDesignVisualReview(pid, turnNo, this.designRoot(b), result.shots, result.routes);
        return false;
      }
      const lines = designPolishProblemLines(result.problems);
      // 逐条问题带结构化字段：会话里可对每一处判「不用修」，记成先例后同页同类同元素以后直接放行
      const designPolish = designPolishCard(result);
      if (b.roomRef) {
        this.designPolishEnforcement.delete(pid);
        this.ingest(pid, { key: `design-polish:${turnNo}`, kind: "notice", text: `界面检查发现 ${lines.length} 类问题（群聊成员不自动续轮，请在群聊里 @ 它改）：${lines.slice(0, 3).join("；")}`, designPolish, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
        this.recordGate(pid, turnNo, { id: "design-polish", state: "failed", summary: `${lines.length} 类问题` });
        this.store.audit({ type: "design-polish-room", platformSessionId: pid, turnNo, problems: result.problems.length });
        return false;
      }
      if (attempt >= MAX_ENFORCEMENT_RETRIES) {
        this.designPolishEnforcement.delete(pid);
        this.ingest(pid, { key: `design-polish:${turnNo}`, kind: "notice", text: `界面检查仍有 ${lines.length} 类问题（已提醒 ${attempt} 次，不再自动提醒）：${lines.slice(0, 3).join("；")}`, designPolish, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
        this.recordGate(pid, turnNo, { id: "design-polish", state: "failed", attempts: attempt, summary: `仍有 ${lines.length} 类问题` });
        this.store.audit({ type: "design-polish-exhausted", platformSessionId: pid, turnNo, problems: result.problems.length });
        return false;
      }
      this.ingest(pid, { key: `design-polish:${turnNo}`, kind: "notice", text: `界面检查发现 ${lines.length} 类问题，已自动反馈给模型要求改掉（第 ${attempt + 1} 次）`, designPolish, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
      this.emit("session", { platformSessionId: pid });
      const key = `dp-${pid}-${turnNo}-${attempt}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
      const prompt = [
        `${ENFORCEMENT_PROMPT_MARK}这是平台自动发的检查反馈（第 ${attempt + 1} 次，最多 ${MAX_ENFORCEMENT_RETRIES} 次），不是用户的新需求。`,
        "检查项：本轮改到的界面页面，在手机 / PC × 浅色 / 夜间下不能有脚本报错、横向滚动、文字被裁切或互相重叠", `问题：\n${lines.join("\n")}`, `怎么改：\n${DESIGN_POLISH_FIX}`,
        "请按上面的步骤改完后重新汇报；不需要道歉或解释，也不要重复已经完成的内容。"
      ].join("\n\n");
      if (!this.store.binding(pid)?.turns.find(t => t.turnNo === turnNo)?.completionPending) return false;
      const r = await this.sendTurn(pid, { idempotencyKey: key, prompt, expectedRevision: b.bindingRevision, origin: originOf("harness.enforcement.design-polish", { causedBy: `${pid}#${turnNo}` }) }, "system:design-polish-enforcement");
      if (r.operation.turnNo !== undefined) this.designPolishEnforcement.set(pid, { turnNo: r.operation.turnNo, attempt: attempt + 1, since });
      this.store.audit({ type: "design-polish-sent", platformSessionId: pid, turnNo, attempt, problems: result.problems.length });
      return true;
    } catch { return false; }
  }

  /** 排进后台补查；检查器不在或正在关机时返回 false（调用方照旧写「没能运行」）。 */
  private queueDesignPolishBackground(pid: string, turnNo: number, root: string, files: string[], routes: number, unresolved: number): boolean {
    if (!this.designPolishChecker || this.shuttingDown || this.draining) return false;
    this.designPolishBgQueue.set(pid, { turnNo, root, files, routes, unresolved });
    this.pumpDesignPolishBackground();
    return true;
  }

  private pumpDesignPolishBackground(): void {
    if (this.designPolishBgRunning || this.shuttingDown) return;
    const checker = this.designPolishChecker;
    const next = this.designPolishBgQueue.entries().next();
    if (!checker || next.done) return;
    const [pid, job] = next.value;
    this.designPolishBgQueue.delete(pid);
    this.designPolishBgRunning = true;
    const task = (async () => {
      const key = `design-polish-bg:${job.turnNo}`;
      const note = (text: string, designPolish?: DesignPolishCard) => { this.ingest(pid, { key, kind: "notice", text, ...(designPolish ? { designPolish } : {}), source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, job.turnNo); this.emit("session", { platformSessionId: pid }); };
      let result: DesignPolishResult;
      try { result = await checker(job.root, job.files, { platformSessionId: pid, turnNo: job.turnNo, background: true }); }
      catch (e) { result = { status: "skipped", reason: String((e as Error)?.message ?? e), routes: [], problems: [], advisories: [], shots: [] }; }
      const b = this.store.binding(pid);
      if (!b || b.archived) return;
      if (result.fidelity) this.ingest(pid, { key: `design-fidelity-bg:${job.turnNo}`, kind: "notice", text: result.fidelity, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, job.turnNo);
      const left = polishUnchecked(result);
      if (result.status === "failed") {
        const lines = designPolishProblemLines(result.problems);
        this.designPolishPending.set(pid, lines);
        this.recordGate(pid, job.turnNo, { id: "design-polish", state: "failed", summary: `后台补查发现 ${lines.length} 类问题` });
        note(`后台补查发现 ${lines.length} 类界面问题，下一轮会提醒模型修：${lines.slice(0, 3).join("；")}${left.routes ? `；另有 ${left.routes} 个页面没查完` : ""}`, designPolishCard(result));
      } else if (result.status === "passed" && (left.files.length || job.unresolved)) {
        const pending = [left.routes && `${left.routes} 个页面`, job.unresolved && `${job.unresolved} 个文件`].filter(Boolean).join("、");
        const summary = `补查后仍有 ${pending || `${left.files.length} 个文件`}未完整验证`;
        this.recordGate(pid, job.turnNo, { id: "design-polish", state: "advisory", summary });
        const why = result.journeys?.find(j => j.status === "not_run" || j.status === "failed");
        note(`${summary}${why ? `（${why.route} · ${why.reason ?? why.state}）` : ""}`);
      } else if (result.status === "passed") {
        // 先登记视觉评审 running，再结算补查，避免两道后台检查之间短暂显示完成。
        this.startDesignVisualReview(pid, job.turnNo, job.root, result.shots, result.routes);
        this.recordGate(pid, job.turnNo, { id: "design-polish", state: "passed", summary: `后台补查 ${result.routes.length} 个页面` });
        note(`后台补查完成：${result.routes.length} 个页面都通过（手机 / PC × 浅色 / 夜间）`);
      } else {
        this.recordGate(pid, job.turnNo, { id: "design-polish", state: "skipped", summary: "后台补查没查完" });
        note(`未验收：后台补查后还有 ${left.routes || job.routes} 个页面没查（${(result.reason ?? "未知原因").slice(0, 160)}）`);
      }
      this.store.audit({ type: `design-polish-background-${result.status}`, platformSessionId: pid, turnNo: job.turnNo, files: job.files.length, routes: result.routes.length, unchecked: left.routes, uncheckedFiles: left.files.length + job.unresolved, problems: result.problems.length, durationMs: result.durationMs });
    })().catch(() => { /* 后台补查失败只影响这次记录 */ }).finally(() => {
      this.designPolishBgRunning = false;
      this.designPolishBgTasks.delete(task);
      this.pumpDesignPolishBackground();
    });
    this.designPolishBgTasks.add(task);
  }

  private uiDeliveryWorkspace(b: SessionBinding): string {
    const draft = this.chatDraftForBinding(b);
    return draft ? dirname(draft.dir) : this.designRoot(b);
  }

  /** 本轮（或刚结束的这一轮）会话是否启用了问答阶段草稿区。 */
  private chatDraftForBinding(b: SessionBinding): { dir: string; readRoots: string[] } | undefined {
    if (this.driver(b.runtimeKind).chatDraftAvailable?.() === false) return undefined;
    return chatDraftFor(b, { ...(this.platformSkillsRoot !== undefined ? { skillsRoot: this.platformSkillsRoot } : {}), uiSkillEnabled: !this.platformSkillSwitches || this.platformSkillSwitches.enabled(UI_SKILL_ID) });
  }

  /**
   * 平台技能「界面打磨」的轻量交付检查（ui-report-check.ts）：放行纯对话需求澄清轮次；
   * 当本轮实际交付原型预览（preview.html）或体检/落地报告（report.html）时，核对脚本签名与哈希。
   * 不通过就返回待续发项由 enforceFastChecks 统一发出，最多 MAX_ENFORCEMENT_RETRIES 次。
   */
  private async evaluateUiReport(pid: string, turnNo: number, stopRequested: boolean): Promise<{ idKey: string; actor: string; singlePrompt: string; body: string; beforeSend?: () => void; onSent: (nextTurnNo: number | undefined) => void } | null> {
    try {
      const b = this.store.binding(pid);
      if (!b || this.platformSkillsRoot === undefined || stopRequested || this.shuttingDown || this.draining || b.archived || b.conflict || b.turns.at(-1)?.status !== "completed" || b.turns.at(-1)?.turnNo !== turnNo) return null;
      if (b.evaluation || b.projectRef || b.role || (b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind))) return null;
      if (this.platformSkillSwitches && !this.platformSkillSwitches.enabled(UI_SKILL_ID)) return null;
      // 纯只读且没有草稿区的会话（如 QoderCN 问答、Codex 档案自检失败退回只读、或非问答的只读模式）：
      // 权限与系统提示都不允许写文件（含出稿），不再强逼模型交稿造成左右互搏。
      if (effectivePermissionMode(b) === readOnlyPermissionMode(b.runtimeKind) && !this.chatDraftForBinding(b)) return null;
      const events = this.store.events(pid);
      const start = unfinishedChainStart(b.turns, turnNo);
      const prev = this.uiReportEnforcement.get(pid), inChain = prev !== undefined && prev.turnNo >= start && prev.turnNo <= turnNo;
      const attempt = inChain ? prev.attempt : 0, since = inChain ? Math.min(prev.since, start) : start;
      const problems = uiReportProblems({ events, since, turnNo, assistantText: turnEvidence(events, turnNo).assistantText, workspace: this.uiDeliveryWorkspace(b), skillRoot: this.platformSkillsRoot });
      if (!problems?.length) { this.uiReportEnforcement.delete(pid); if (problems) this.recordGate(pid, turnNo, { id: "ui-report", state: "passed", attempts: attempt }); return null; }
      if (attempt >= MAX_ENFORCEMENT_RETRIES) {
        this.uiReportEnforcement.delete(pid);
        this.ingest(pid, { key: `ui-report-enforce:${turnNo}`, kind: "notice", text: `「界面打磨」的交付物仍未交付（已提醒 ${attempt} 次，不再自动提醒）：${problems.join(" ")}`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
        this.recordGate(pid, turnNo, { id: "ui-report", state: "failed", attempts: attempt, summary: "交付物仍未交付" });
        this.store.audit({ type: "ui-report-enforcement-exhausted", platformSessionId: pid, turnNo });
        return null;
      }
      const key = `ur-${pid}-${turnNo}-${attempt}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
      const body = [
        "检查项：「界面打磨」交付交互原型（preview.html）或验收报告（report.html）时，必须由技能脚本生成并校验通过",
        `问题：${problems.join("\n")}`,
        `怎么改：\n${UI_REPORT_FIX}`
      ].join("\n\n");
      const singlePrompt = [
        `${ENFORCEMENT_PROMPT_MARK}这是平台自动发的检查反馈（第 ${attempt + 1} 次，最多 ${MAX_ENFORCEMENT_RETRIES} 次），不是用户的新需求。`,
        body,
        "请按上面的步骤补齐后重新汇报；不需要道歉或解释，也不要重复已经完成的内容。"
      ].join("\n\n");
      return {
        idKey: key,
        actor: "system:ui-report-enforcement",
        singlePrompt,
        body,
        beforeSend: () => {
          this.ingest(pid, { key: `ui-report-enforce:${turnNo}`, kind: "notice", text: `「界面打磨」的交付物未通过校验，已自动反馈给模型要求补齐（第 ${attempt + 1} 次）：${problems.join(" ")}`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
          this.emit("session", { platformSessionId: pid });
        },
        onSent: (nextTurnNo) => {
          if (nextTurnNo !== undefined) this.uiReportEnforcement.set(pid, { turnNo: nextTurnNo, attempt: attempt + 1, since });
          this.store.audit({ type: "ui-report-enforcement-sent", platformSessionId: pid, turnNo, attempt });
        }
      };
    } catch { return null; }
  }

  /**
   * 交付物可达性检查（deliverable-check.ts）：回复里写给用户的文件路径必须点得开（与点击时同一套定位 + 授权判断），
   * 且不能把本机地址当链接发给用户。不通过就返回待续发项由 enforceFastChecks 统一发出，最多 MAX_ENFORCEMENT_RETRIES 次。
   */
  private async evaluateDeliverables(pid: string, turnNo: number, stopRequested: boolean): Promise<{ idKey: string; actor: string; singlePrompt: string; body: string; beforeSend?: () => void; onSent: (nextTurnNo: number | undefined) => void } | null> {
    try {
      const b = this.store.binding(pid);
      if (!b || stopRequested || this.shuttingDown || this.draining || b.archived || b.conflict || b.turns.at(-1)?.status !== "completed" || b.turns.at(-1)?.turnNo !== turnNo) return null;
      if (b.evaluation || b.projectRef || b.role || (b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind))) return null;
      const events = this.store.events(pid);
      const start = unfinishedChainStart(b.turns, turnNo);
      const prev = this.deliverableEnforcement.get(pid), inChain = prev !== undefined && prev.turnNo >= start && prev.turnNo <= turnNo;
      const attempt = inChain ? prev.attempt : 0, since = inChain ? Math.min(prev.since, start) : start;
      const problems = await deliverableProblems({ pid, workspace: b.workspace, runtimeKind: b.runtimeKind, assistantText: turnEvidence(events, turnNo).assistantText, checkFiles: this.deliverableChecker });
      if (!problems.length) { this.deliverableEnforcement.delete(pid); this.recordGate(pid, turnNo, { id: "deliverables", state: "passed", attempts: attempt }); return null; }
      if (attempt >= MAX_ENFORCEMENT_RETRIES) {
        this.deliverableEnforcement.delete(pid);
        this.recordGate(pid, turnNo, { id: "deliverables", state: "failed", attempts: attempt, summary: `${problems.length} 处文件或链接点不开` });
        this.store.audit({ type: "deliverable-enforcement-exhausted", platformSessionId: pid, turnNo, problems: problems.length });
        return null;
      }
      const key = `dl-${pid}-${turnNo}-${attempt}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
      const body = [
        "检查项：回复里给用户的文件路径和链接，用户在手机上点开必须能打开",
        `问题：\n${problems.slice(0, 10).join("\n")}`,
        `怎么改：\n${DELIVERABLE_FIX}`
      ].join("\n\n");
      const singlePrompt = [
        `${ENFORCEMENT_PROMPT_MARK}这是平台自动发的检查反馈（第 ${attempt + 1} 次，最多 ${MAX_ENFORCEMENT_RETRIES} 次），不是用户的新需求。`,
        body,
        "请按上面的步骤补齐后重新汇报；不需要道歉或解释，也不要重复已经完成的内容。"
      ].join("\n\n");
      return {
        idKey: key,
        actor: "system:deliverable-enforcement",
        singlePrompt,
        body,
        onSent: (nextTurnNo) => {
          if (nextTurnNo !== undefined) this.deliverableEnforcement.set(pid, { turnNo: nextTurnNo, attempt: attempt + 1, since });
          this.store.audit({ type: "deliverable-enforcement-sent", platformSessionId: pid, turnNo, attempt });
        }
      };
    } catch { return null; }
  }

  /** 前端改动文件归一化成相对工作区路径；只接受工作区内的 apps/ 或 public/ 前端路径。 */
  private normalizeUiFiles(root: string, inputs: readonly string[]): string[] {
    const absRoot = resolve(root), rootNoSlash = absRoot.replace(/^\/+/, "");
    const out = new Set<string>();
    for (const raw of frontendFilesOf(inputs)) {
      let file = raw.replace(/^\.\//, "");
      if (file.startsWith(rootNoSlash + "/")) file = file.slice(rootNoSlash.length + 1);
      if (!file || file.startsWith("../") || isAbsolute(file)) continue;
      if (!file.startsWith("apps/") && !file.startsWith("public/") && !existsSync(join(absRoot, file))) continue;
      const full = resolve(absRoot, file);
      if (full !== absRoot && !full.startsWith(absRoot + "/")) continue;
      out.add(file);
    }
    return [...out];
  }

  private canHostUiEvidence(b: SessionBinding): boolean {
    if (b.evaluation || (b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind))) return false;
    return !!this.uiEvidenceRunner || existsSync(join(b.workspace, ".git"));
  }

  /** 回合末或手动重试时按本轮全部改动文件运行宿主证据脚本（同一补救链只触发一次）；已有结果则等待。 */
  private async triggerUiEvidence(pid: string, turnNo: number, rawFiles: readonly string[]): Promise<void> {
    try {
      const b = this.store.binding(pid);
      if (!b || !this.canHostUiEvidence(b)) return;
      const files = this.normalizeUiFiles(b.workspace, rawFiles);
      if (!files.length) return;
      const since = unfinishedChainStart(b.turns, turnNo);
      const existing = this.uiEvidence.get(pid);
      const sameFiles = existing ? existing.files.length === files.length && existing.files.every((f, i) => f === files[i]) : false;
      if (existing && (existing.status !== "failed" && (existing.since === since || sameFiles))) { if (existing.promise) await existing.promise; return; }
      const toolCalls = turnEvidence(this.store.events(pid), turnNo, since).toolCalls ?? [];
      if (!isUiChange(files, toolCalls)) return;
      const preview = this.uiPreviews.get(pid);
      const previewDisabled = this.uiPreviewUnavailable.has(pid);
      const state: UiEvidenceState = { turnNo, since, status: "running", files };
      this.uiEvidence.set(pid, state);
      this.uiEvidenceStatus(pid, turnNo, "running", "截图生成中，完成后宿主会自动补送，无需重试。");
      const runner: HostUiEvidenceRunner = this.uiEvidenceRunner ?? ((options) => generateUiEvidence(options));
      const promise = (async () => {
        let result: UiEvidenceResult;
        try {
          result = await runner({ root: b.workspace, sessionId: pid, changedFiles: files, ...(preview ? { preview } : {}), keepPreview: true, previewDisabled, providePreviewOnNone: true });
        } catch (error) {
          const reason = String((error as Error)?.message ?? error).slice(0, 160);
          state.status = "failed";
          this.uiEvidenceStatus(pid, turnNo, "failed", `截图生成失败：${reason}。重试入口：在本会话发送“重试截图”。`);
          return;
        }
        state.result = result;
        state.status = "done";
        if (result?.status === "ok") this.publishUiEvidence(pid, turnNo, result);
        else if (result?.status === "none") {
          this.uiEvidenceStatus(pid, turnNo, "settled", result.reason ?? "无需自动截图。");
          const previewUrl = result.previewUrl ?? result.preview?.url;
          if (!result.unmounted && previewUrl && allowedPreviewUrl(previewUrl)) {
            const nextPreview: UiPreview = result.preview ?? { url: previewUrl, ...(result.appId ? { appId: result.appId } : {}) };
            const prevPreview = this.uiPreviews.get(pid);
            if (prevPreview && prevPreview !== nextPreview && prevPreview.appId && nextPreview.appId && prevPreview.appId !== nextPreview.appId) {
              void stopPreview(prevPreview).catch(() => {});
            }
            this.uiPreviews.set(pid, nextPreview);
            const running = this.running.get(pid);
            if (running?.turnNo === turnNo) {
              if (running.env) running.env[PREVIEW_ENV] = previewUrl;
              running.registerPreviewUrl?.(previewUrl);
            }
          }
        }
      })().catch(() => { state.status = "done"; });
      state.promise = promise;
      await promise;
    } catch { /* 宿主证据失败不影响会话 */ }
  }

  /** 把宿主生成的表格与来源回执写进会话事件，并立即插话/留给下一轮前言供模型原样引用。 */
  private publishUiEvidence(pid: string, turnNo: number, result: UiEvidenceResult): void {
    const b = this.store.binding(pid);
    if (!b) return;
    const root = resolve(b.workspace);
    const files = result.files ?? [];
    const mode = result.mode ?? (result.fallback ? "fallback" : "screenshots");
    const previewUrl = result.previewUrl ?? result.preview?.url;
    const table = result.table ?? result.markdown ?? "";
    let injection = typeof result.injection === "string" && result.injection.trim()
      ? result.injection
      : buildInjection({ table, ...(previewUrl ? { previewUrl } : {}), mode, files, ...(result.reason ? { reason: result.reason } : {}) });
    if (mode === "fallback" && !injection.includes(FALLBACK_NOTICE)) injection = `【宿主界面改动截图证据（fallback）】${FALLBACK_NOTICE}\n${injection}`;
    const rels = new Set<string>();
    for (const shot of result.shots ?? []) {
      if (shot.rel) rels.add(shot.rel);
      else if (shot.file) { const rel = relative(root, shot.file).split("\\").join("/"); if (rel && !rel.startsWith("..")) rels.add(rel); }
    }
    for (const rel of result.images ?? []) rels.add(rel);
    let index = 0;
    for (const rel of rels) {
      try {
        const path = resolve(root, rel);
        if (!path.startsWith(root + "/")) continue;
        const sha256 = createHash("sha256").update(readFileSync(path)).digest("hex");
        const receipt = { receiptId: randomUUID(), sessionId: pid, path, sha256, hostGenerated: true as const };
        this.ingest(pid, { key: `ui-evidence-receipt:${turnNo}:${index++}`, kind: "tool", source: "platform", parserVersion: "ui-evidence@1", availability: "recorded", tool: { name: "ui_evidence.receipt", status: "completed", output: JSON.stringify(receipt) } }, turnNo);
      } catch { /* 文件不在时仍注入文字表格 */ }
    }
    this.ingest(pid, { key: `ui-evidence:${turnNo}`, kind: "notice", text: mode === "fallback" ? `宿主界面改动截图证据（fallback）：${FALLBACK_NOTICE}` : "宿主已注入界面改动截图对照表", source: "platform", parserVersion: "ui-evidence@1", availability: "recorded", injection: { label: HOST_EVIDENCE_LABEL, text: injection, count: 1 } }, turnNo);
    if (mode === "fallback") {
      this.uiPreviewUnavailable.set(pid, result.reason ?? FALLBACK_NOTICE);
      const current = this.uiPreviews.get(pid);
      if (current) { this.uiPreviews.delete(pid); void stopPreview(current).catch(() => {}); }
      const running = this.running.get(pid);
      if (running?.env) delete running.env[PREVIEW_ENV];
    } else if (previewUrl && allowedPreviewUrl(previewUrl)) {
      const preview: UiPreview = result.preview ?? { url: previewUrl, ...(result.appId ? { appId: result.appId } : {}) };
      const prevPreview = this.uiPreviews.get(pid);
      if (prevPreview && prevPreview !== preview && prevPreview.appId && preview.appId && prevPreview.appId !== preview.appId) {
        void stopPreview(prevPreview).catch(() => {});
      }
      this.uiPreviews.set(pid, preview);
      const running = this.running.get(pid);
      if (running?.turnNo === turnNo) {
        if (running.env) running.env[PREVIEW_ENV] = previewUrl;
        running.registerPreviewUrl?.(previewUrl);
      }
    }
    const running = this.running.get(pid);
    const handle = running?.turnNo === turnNo && !running.stopRequested && b.turns.find(t => t.turnNo === turnNo)?.status === "running" ? running.handle : undefined;
    this.uiEvidencePending.set(pid, injection);
    this.uiEvidenceStatus(pid, turnNo, "pending", "截图已生成，待补送。", injection);
    if (handle?.steer) {
      void handle.steer({ clientMessageId: randomUUID(), prompt: injection }).then(() => {
        if (this.running.get(pid) !== running || this.store.binding(pid)?.turns.find(t => t.turnNo === turnNo)?.status !== "running") return;
        this.uiEvidencePending.delete(pid);
        this.uiEvidenceStatus(pid, turnNo, "delivered", "截图已送达运行时。");
      }).catch(() => { /* 保留待补送，空闲后进入持久化队列 */ });
    }
  }

  private uiEvidenceStatus(pid: string, turnNo: number, status: string, text: string, prompt?: string): void {
    this.ingest(pid, { key: `ui-evidence-delivery:${turnNo}:${status}`, kind: "notice", text,
      source: "platform", parserVersion: "ui-evidence-delivery@1", availability: "recorded",
      ...(prompt ? { injection: { label: "截图待补送", text: prompt, count: 1 } } : {}) }, turnNo);
  }

  private restoreUiEvidenceDelivery(): void {
    for (const b of this.store.allBindings()) {
      if (b.archived) continue;
      const states = new Map<number, ReturnType<typeof this.store.events>[number]>();
      for (const e of this.store.events(b.platformSessionId)) {
        if (e.parserVersion === "ui-evidence-delivery@1") states.set(e.turnNo ?? 0, e);
      }
      for (const [turnNo, e] of states) {
        if (String(e.key).endsWith(":pending") && e.injection?.text) this.uiEvidencePending.set(b.platformSessionId, e.injection.text);
        else if (String(e.key).endsWith(":running")) this.uiEvidenceStatus(b.platformSessionId, turnNo, "failed", "截图生成被服务重启中断；在本会话发送“重试截图”可重新生成。");
      }
    }
  }

  private clearPendingUiEvidence(pid: string, fallbackTurnNo: number): void {
    const prompt = this.uiEvidencePending.get(pid);
    if (!prompt) return;
    this.uiEvidencePending.delete(pid);
    const event = [...this.store.events(pid)].reverse().find(e => e.parserVersion === "ui-evidence-delivery@1" && String(e.key).endsWith(":pending") && e.injection?.text === prompt);
    this.uiEvidenceStatus(pid, event?.turnNo ?? fallbackTurnNo, "settled", "本轮已完成核对，无需再补送截图。");
  }

  private flushUiEvidenceDelivery(): void {
    if (this.shuttingDown || this.draining) return;
    for (const [pid, prompt] of this.uiEvidencePending) {
      if (this.running.has(pid)) continue;
      const b = this.store.binding(pid);
      if (!b || b.archived || b.conflict || b.turns.at(-1)?.completionPending) continue;
      const event = [...this.store.events(pid)].reverse().find(e => e.parserVersion === "ui-evidence-delivery@1" && String(e.key).endsWith(":pending") && e.injection?.text === prompt);
      if (!event) continue;
      const turnNo = event.turnNo ?? 0;
      try {
        const messageId = createHash("sha256").update(`${pid}:ui-evidence:${turnNo}`).digest("hex").slice(0, 32);
        this.enqueueMessage(pid, {
          messageId,
          prompt: `${prompt}\n请补充回复并原样保留以上截图图片行，无须重新截图。`,
          origin: originOf("harness.ui-evidence", { causedBy: `${pid}#${turnNo}` })
        }, "system:ui-evidence");
        this.uiEvidencePending.delete(pid);
        this.uiEvidenceStatus(pid, turnNo, "queued", "截图已进入持久化补送队列。");
      } catch { /* 下次时钟重试；失败期间保留落盘的 pending */ }
    }
  }

  private stopUiPreview(pid: string): void {
    const preview = this.uiPreviews.get(pid);
    if (!preview) return;
    this.uiPreviews.delete(pid);
    void stopPreview(preview).catch(() => {});
  }

  /** 会话退出时回收工作区里还挂着的预览/页面服务（含技能脚本起的 start-target / preview.mjs 服务）。 */
  private reapSessionPreviews(workspace: string): void {
    try { reapWorkspacePreviews(workspace); } catch { /* 回收失败不影响会话收尾 */ }
  }

  /**
   * 强约束记忆的回合结束校验：会话首轮注入时登记了规则（注入事件的 rules）才检查。
   * 不通过就返回待续发项由 enforceFastChecks 统一发出，最多 MAX_ENFORCEMENT_RETRIES 次；仍不通过就在时间线里留一条通知并停下。
   */
  private async evaluateMemoryRules(pid: string, turnNo: number, stopRequested: boolean): Promise<{ idKey: string; actor: string; singlePrompt: string; body: string; beforeSend?: () => void; onSent: (nextTurnNo: number | undefined) => void } | null> {
    try {
      const b = this.store.binding(pid);
      if (!b || stopRequested || this.shuttingDown || this.draining || b.archived || b.conflict || b.turns.at(-1)?.status !== "completed" || b.turns.at(-1)?.turnNo !== turnNo) return null;
      const events = this.store.events(pid), active = this.currentRules(pid, events);
      if(!b.evaluation && !(b.roomRef && b.permissionMode === readOnlyPermissionMode(b.runtimeKind)))active.push({topicId:"platform-browser",ruleId:"platform-screenshot-provenance",topic:"平台浏览器截图",statement:SCREENSHOT_INSTRUCTIONS});
      if (!active.length) { this.workspaceBaselines.delete(pid); this.probeBaselines.delete(pid); return null; }
      const start = unfinishedChainStart(b.turns, turnNo);
      const prev = this.enforcement.get(pid), inChain = prev !== undefined && prev.turnNo >= start && prev.turnNo <= turnNo;
      const attempt = inChain ? prev.attempt : 0, since = inChain ? Math.min(prev.since, start) : start;
      const changed = await this.changedWorkspaceFiles(b, active, since);   // null = 没有基线快照（取不到）
      // 回合末按本轮（含补救链）全部改动文件触发宿主自动截图：已自带合规截图通过 R1 时不重复启动预览
      const preEvidence = turnEvidence(events, turnNo, since, changed ?? []);
      preEvidence.screenshotProblems = screenshotReportProblems(preEvidence.assistantText, pid, b.workspace, events);
      const uiFiles = this.normalizeUiFiles(b.workspace, frontendFilesOf(preEvidence.editInputs));
      const uiRule = active.find((a) => a.ruleId === "ui-change-screenshot-table");
      const uiRuleDef = uiRule ? enforcementRule(uiRule.ruleId) : undefined;
      const needsHostEvidence = uiFiles.length > 0 && !!uiRuleDef?.applies(preEvidence) && (!uiRuleDef.check(preEvidence).pass || !!preEvidence.screenshotProblems.length);
      if (needsHostEvidence) await this.triggerUiEvidence(pid, turnNo, uiFiles);
      const waitingUi = this.uiEvidence.get(pid);
      if (waitingUi?.promise) await waitingUi.promise;
      const latestEvents = this.store.events(pid);
      const evidence = turnEvidence(latestEvents, turnNo, since, changed ?? []);
      if (waitingUi?.result?.status === "none" && waitingUi.result.unmounted) {
        evidence.hostEvidenceSkipped = { unmounted: true, ...(waitingUi.result.reason ? { reason: waitingUi.result.reason } : {}) };
      }
      evidence.screenshotProblems=screenshotReportProblems(evidence.assistantText,pid,b.workspace,latestEvents);
      const facts = await this.probeFacts(b, active, since, turnNo, changed, latestEvents, evidence.assistantText);
      if (facts) evidence.facts = facts;
      const code = runRules(active, evidence), modeled = this.modelRuleJudge ? await runModelRules(active, evidence, this.modelRuleJudge) : { failed: [], passed: [], skipped: [] };
      const failed = [...code.failed, ...modeled.failed], passed = [...code.passed, ...modeled.passed], skipped = [...code.skipped, ...modeled.skipped];
      // 观察期（mode === "observe"）只判定、只记账，不打回、不发会话通知、不计入门禁失败
      const enforcedFailed = failed.filter((f) => f.rule.mode !== "observe");
      const observedFailed = failed.filter((f) => f.rule.mode === "observe");
      const enforcedPassed = passed.filter((a) => a.mode !== "observe");
      const enforcedSkipped = skipped.filter((x) => x.rule.mode !== "observe");
      for (const a of passed) try { this.publicMemoryObserver?.enforced?.({ platformSessionId: pid, runtimeKind: b.runtimeKind, topicId: a.topicId, ruleId: a.ruleId, pass: true }); } catch { /* 统计失败不影响 */ }
      for (const f of observedFailed) try { this.publicMemoryObserver?.enforced?.({ platformSessionId: pid, runtimeKind: b.runtimeKind, topicId: f.rule.topicId, ruleId: f.rule.ruleId, pass: false }); } catch { /* 统计失败不影响 */ }
      const ruleInfo = (a: ActiveRule): PlatformEnforcement["rules"][number] => ({ topicId: a.topicId, ruleId: a.ruleId, topic: a.topic, statement: a.statement, title: ruleTitleOf(a) });
      const record = (phase: PlatformEnforcement["phase"], text: string, rules: PlatformEnforcement["rules"]): void => {
        const key = phase === "passed" && enforcedFailed.length ? `memory-enforce-pass:${turnNo}` : `memory-enforce:${turnNo}`;
        this.ingest(pid, { key, kind: "notice", text, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", enforcement: { phase, attempt, rules } }, turnNo);
        this.emit("session", { platformSessionId: pid });
      };
      const observeChecked = (action: MemoryCheckObservation["action"]): void => {
        try { this.publicMemoryObserver?.checked?.({ platformSessionId: pid, runtimeKind: b.runtimeKind, turnNo, since, attempt, action, results: memoryCheckResults(active, { passed, failed, skipped }) }); } catch { /* 统计失败不影响 */ }
      };
      if (enforcedSkipped.length) {
        this.ingest(pid, { key: `memory-enforce-skip:${turnNo}`, kind: "notice", text: `强约束未检查：${enforcedSkipped.map((x) => `「${x.rule.topic}」`).join("、")}（${enforcedSkipped[0]!.note}）`, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", enforcement: { phase: "skipped", attempt: 0, rules: enforcedSkipped.map((x) => ({ ...ruleInfo(x.rule), note: x.note })) } }, turnNo);
        this.emit("session", { platformSessionId: pid });
      }
      if (enforcedPassed.length) record("passed", `强约束检查通过：${enforcedPassed.map((a) => `「${a.topic}」`).join("、")}${attempt > 0 ? "（补救后）" : ""}`, enforcedPassed.map(ruleInfo));
      if (!enforcedFailed.length) {
        if (enforcedPassed.some((a) => a.ruleId === "ui-change-screenshot-table")) this.clearPendingUiEvidence(pid, turnNo);
        if (this.uiEvidence.get(pid)?.result?.status === "none") this.uiEvidence.delete(pid);
        this.workspaceBaselines.delete(pid); this.probeBaselines.delete(pid);
        this.enforcement.delete(pid);
        this.recordGate(pid, turnNo, enforcedPassed.length ? { id: "memory", state: "passed", passed: enforcedPassed.length, attempts: attempt, ...(enforcedSkipped.length ? { summary: `${enforcedSkipped.length} 条未检查` } : {}) } : { id: "memory", state: "skipped", summary: `${enforcedSkipped.length} 条未检查` });
        observeChecked(observedFailed.length ? "observe" : passed.length ? "pass" : "none");
        return null;
      }
      const failedRules = enforcedFailed.map((f) => ({ ...ruleInfo(f.rule), problem: f.problem, fix: f.fix }));
      for (const f of enforcedFailed) try { this.publicMemoryObserver?.enforced?.({ platformSessionId: pid, runtimeKind: b.runtimeKind, topicId: f.rule.topicId, ruleId: f.rule.ruleId, pass: false }); } catch { /* 同上 */ }
      const names = enforcedFailed.map((f) => `「${f.rule.topic}」`).join("、");
      if (attempt >= MAX_ENFORCEMENT_RETRIES) {
        this.clearPendingUiEvidence(pid, turnNo);
        if (this.uiEvidence.get(pid)?.result?.status === "none") this.uiEvidence.delete(pid);
        this.enforcement.delete(pid); this.workspaceBaselines.delete(pid); this.probeBaselines.delete(pid);
        record("exhausted", `强约束检查仍未通过：${names}（已提醒 ${attempt} 次，不再自动提醒）。${enforcedFailed.map((f) => f.problem).join(" ")}`, failedRules);
        this.recordGate(pid, turnNo, { id: "memory", state: "failed", passed: enforcedPassed.length, failed: enforcedFailed.length, attempts: attempt, summary: `${names} 未通过` });
        this.store.audit({ type: "memory-enforcement-exhausted", platformSessionId: pid, turnNo, rules: enforcedFailed.map((f) => f.rule.ruleId) });
        observeChecked("exhausted");
        return null;
      }
      observeChecked("feedback");
      const key = `me-${pid}-${turnNo}-${attempt}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
      const feedback = composeFeedback(enforcedFailed, attempt);
      const pendingEvidence = this.uiEvidencePending.get(pid);
      const previewOnlyNote = !pendingEvidence && waitingUi?.result?.status === "none" && !waitingUi.result.unmounted
        ? [
            waitingUi.result.reason ? `宿主未自动截对照图（${waitingUi.result.reason}），不强塞无关默认页图。` : "宿主未自动截对照图，不强塞无关默认页图。",
            waitingUi.result.previewUrl ? `本会话预览地址：${waitingUi.result.previewUrl}（已写入环境变量 ${PREVIEW_ENV} 并登记 platform_browser 白名单），请直接用 platform_browser 打开受影响页面或交互态截图验收。` : "请用 platform_browser 打开实际受影响页面或交互态截图验收。",
          ].join("\n")
        : undefined;
      const extraContext = pendingEvidence || previewOnlyNote;
      const singlePrompt = [feedback, extraContext].filter(Boolean).join("\n\n");
      const body = [feedback.split("\n\n").slice(1, -1).join("\n\n"), extraContext].filter(Boolean).join("\n\n");
      return {
        idKey: key,
        actor: "system:memory-enforcement",
        singlePrompt,
        body,
        beforeSend: () => {
          record("failed", `强约束检查未通过：${names}，已自动反馈给模型要求补齐（第 ${attempt + 1} 次）`, failedRules);
        },
        onSent: (nextTurnNo) => {
          if (nextTurnNo !== undefined) {
            this.enforcement.set(pid, { turnNo: nextTurnNo, attempt: attempt + 1, since });
            if (pendingEvidence && this.uiEvidencePending.get(pid) === pendingEvidence) {
              const pendingEvent = [...this.store.events(pid)].reverse().find(e => e.parserVersion === "ui-evidence-delivery@1" && String(e.key).endsWith(":pending") && e.injection?.text === pendingEvidence);
              this.uiEvidencePending.delete(pid);
              this.uiEvidenceStatus(pid, pendingEvent?.turnNo ?? turnNo, "queued", "截图已进入持久化补送队列。");
            }
          }
          this.store.audit({ type: "memory-enforcement-sent", platformSessionId: pid, turnNo, attempt, rules: enforcedFailed.map((f) => f.rule.ruleId) });
        }
      };
    } catch (e) {
      this.store.audit({ type: "memory-enforcement-skipped", platformSessionId: pid, turnNo, reason: bounded(String((e as Error).message ?? e), 200).text });
      return null;
    }
  }

  /** 强约束规则要不要按结果取证：已登记的规则里有声明要的；首轮规则还没登记，只要装了公共记忆就先拍。 */
  private needsWorkspaceChanges(pid: string, turnNo: number, active?: readonly ActiveRule[]): boolean {
    if (turnNo === 1 && !active?.length) return !!this.publicMemoryProvider;
    const rules = active ?? this.currentRules(pid);
    return rules.some((a) => enforcementRule(a.ruleId)?.usesWorkspaceChanges) || probeIdsOf(rules).includes("changed-files");
  }
  private workspaceRef = (b: SessionBinding) => ({ workspace: b.workspace, ...(b.worktree ? { worktree: { repoRoot: b.worktree.repoRoot, path: b.worktree.path } } : {}) });

  /** 回合开始（发给 runtime 之前）拍一次工作区快照。拍不了就不记，之后只看工具事件。 */
  private async markWorkspaceBaseline(b: SessionBinding, turnNo: number): Promise<void> {
    const pid = b.platformSessionId;
    try { await this.markProbeBaseline(pid, turnNo); } catch { /* 取证失败不影响派发 */ }
    try {
      if (!this.needsWorkspaceChanges(pid, turnNo)) return;
      const snap = await snapshotWorkspace(this.workspaceRef(b));
      if (!snap) return;
      const m = this.workspaceBaselines.get(pid) ?? new Map<number, WorkspaceSnapshot>();
      m.set(turnNo, snap);
      for (const k of [...m.keys()]) if (k < turnNo - 3) m.delete(k);
      this.workspaceBaselines.set(pid, m);
    } catch { /* 取证失败不影响派发 */ }
  }

  /** 回合开始读一次取证项（发布状态、线上部署、部署队列）：已登记规则用到的；首轮规则还没登记，装了读取器就全读（很轻，只读本机文件）。 */
  private async markProbeBaseline(pid: string, turnNo: number): Promise<void> {
    const active = this.currentRules(pid);
    const ids = turnNo === 1 && !active.length ? READER_PROBE_IDS.filter((id) => this.evidenceReaders[id]) : probeIdsOf(active).filter((id) => this.evidenceReaders[id]);
    if (!ids.length) return;
    const b = this.store.binding(pid);
    const ctx: ProbeContext = { sessionId: pid, ...(b?.nativeSessionId ? { nativeSessionId: b.nativeSessionId } : {}), turnNo, since: turnNo, ...(b?.workspace ? { workspace: b.workspace } : {}) };
    const state = await readProbeStates(ids, this.evidenceReaders, 3000, ctx);
    const m = this.probeBaselines.get(pid) ?? new Map<number, Record<string, unknown>>();
    m.set(turnNo, { ...(m.get(turnNo) ?? {}), ...state, __read: ids });
    for (const k of [...m.keys()]) if (k < turnNo - 3) m.delete(k);
    this.probeBaselines.set(pid, m);
  }

  /** 登记的规则（代码规则或模型规则）要的功能事实：改动的文件、发布状态、线上部署、部署队列与结果、平台截图回执与用户确认原话。没有规则用取证项就不取。 */
  private async probeFacts(
    b: SessionBinding,
    active: readonly ActiveRule[],
    since: number,
    turnNo: number,
    changed: string[] | null,
    events: readonly ProjectedEvent[],
    assistantText: string
  ): Promise<Record<string, unknown> | undefined> {
    const pid = b.platformSessionId;
    const ids = probeIdsOf(active);
    if (!ids.length) return undefined;
    const facts: Record<string, unknown> = {};
    if (ids.includes("changed-files")) facts["changed-files"] = changed === null ? null : changed.slice(0, 200);
    const readerIds = ids.filter((id) => this.evidenceReaders[id]);
    const ctx: ProbeContext = { sessionId: pid, ...(b.nativeSessionId ? { nativeSessionId: b.nativeSessionId } : {}), turnNo, since, workspace: b.workspace };
    const now = readerIds.length ? await readProbeStates(readerIds, this.evidenceReaders, 3000, ctx) : {};
    const m = this.probeBaselines.get(pid);
    const first = m ? Math.min(...[...m.keys()].filter((k) => k >= since)) : Infinity;
    const base = m?.get(first);
    for (const id of readerIds) {
      const hasBaseline = !!base && Array.isArray(base["__read"]) && (base["__read"] as string[]).includes(id);
      const fact = id in now ? beforeAfterFact(base?.[id], now[id], hasBaseline) : { note: "读取不到这项状态，无法核对" };
      if (id === "deploy-request") fact["recentNotice"] = extractRecentDeployNotice(events, turnNo);
      facts[id] = fact;
    }
    if (ids.includes("deploy-request") && !("deploy-request" in facts)) {
      facts["deploy-request"] = { recentNotice: extractRecentDeployNotice(events, turnNo), note: "读取不到部署队列状态，仅提供会话内部署通知" };
    }
    if (ids.includes("platform-screenshot")) {
      facts["platform-screenshot"] = extractPlatformScreenshotFact({ text: assistantText, sessionId: pid, workspace: b.workspace, events, since, turnNo });
    }
    if (ids.includes("user-confirmation")) {
      facts["user-confirmation"] = extractUserConfirmationFact({ turns: b.turns, events, turnNo });
    }
    return facts;
  }

  /** 从补救链起点的快照到现在，工作区里变化的文件；没有快照 / 规则不需要就返回空。 */
  private async changedWorkspaceFiles(b: SessionBinding, active: readonly ActiveRule[], since: number): Promise<string[] | null> {
    try {
      if (!this.needsWorkspaceChanges(b.platformSessionId, since, active)) return [];
      // 链起点（含被中断的前几轮）的快照；起点那一轮没拍到就用它之后最早的一张
      const m = this.workspaceBaselines.get(b.platformSessionId);
      const first = m ? Math.min(...[...m.keys()].filter((k) => k >= since)) : Infinity;
      const base = m?.get(first);
      return base ? await changedFilesSince(base, this.workspaceRef(b)) : null;
    } catch { return null; }
  }

  /** 真实调用认证失败：profile 转"待登录"，不再显示可执行（登录状态读取的只是缓存身份） */
  private noteAuthFailure(kind: RuntimeKind, pid: string, message: string): void {
    const p = this.profile(kind);
    if (!p) return;
    this.store.saveProfile({ ...p, state: "needs-login", stateReason: `真实调用认证失败：${bounded(message, 200).text}。请在本机重新登录后再检查`, lastAuthFailure: { at: new Date().toISOString(), message: bounded(message, 300).text, platformSessionId: pid } });
    this.store.audit({ type: "auth-failure", runtimeKind: kind, platformSessionId: pid });
    this.emit("profiles", {});
  }

  private cancelAuthVerify(kind: RuntimeKind): void {
    const timer = this.authVerifyTimers.get(kind);
    if (timer) { clearTimeout(timer); this.authVerifyTimers.delete(kind); }
  }

  private shouldAuthVerify(kind: RuntimeKind): boolean {
    const p = this.profile(kind);
    return !this.shuttingDown && (kind === "antigravity" || kind === "qodercn") && p?.state === "needs-login" && !!p.lastAuthFailure;
  }

  /**
   * 认证失败后自动在线复核：首次延迟 authAutoVerifyDelayMs（默认 5 秒，处理令牌刷新竞争），
   * 若仍处于「待登录」则转为低频轮询（默认每 2 分钟一次，应对代理重启或稍后重新登录的场景）；
   * 只在有在线认证证据的 runtime 上做（Claude / Antigravity），恢复、离态或 shutdown 时立即停表。
   */
  private scheduleAuthVerify(kind: RuntimeKind, delayMs = this.authAutoVerifyDelayMs): void {
    if (!this.shouldAuthVerify(kind) || this.authVerifyTimers.has(kind) || delayMs <= 0) return;
    const timer = setTimeout(() => {
      this.authVerifyTimers.delete(kind);
      if (!this.shouldAuthVerify(kind)) return;
      void this.probe(kind, { autoVerify: true })
        .catch((e) => {
          this.store.audit({ type: "auth-auto-verify-failed", runtimeKind: kind, reason: bounded(String(e), 200).text });
        })
        .finally(() => {
          if (this.shouldAuthVerify(kind)) this.scheduleAuthVerify(kind, this.authAutoVerifyRetryMs);
        });
    }, delayMs);
    timer.unref?.();
    this.authVerifyTimers.set(kind, timer);
  }

  /** 额度不足：不改可执行状态（额度会重置），在配置页与新建页显示，不自动换 runtime / 模型 / 计费渠道 */
  private noteQuotaFailure(kind: RuntimeKind, pid: string, message: string, code?: string): void {
    const p = this.profile(kind);
    if (!p) return;
    this.store.saveProfile({ ...p, lastQuotaFailure: { at: new Date().toISOString(), message: bounded(message, 300).text, ...(code ? { code } : {}), platformSessionId: pid } });
    this.store.audit({ type: "quota-failure", runtimeKind: kind, platformSessionId: pid, code: code ?? null });
    this.emit("profiles", {});
    void this.refreshRateLimit(kind).catch(() => {});
  }

  /* ============================ 缓存变冷后新开会话接续 ============================ */

  /** 同一账号两次自动接续之间至少隔这么久：额度刚恢复时几个大会话不一起冷启动 */
  private static readonly HANDOFF_STAGGER_MS = 3 * 60_000;
  private handoffNext = new Map<string, number>();

  /** 这个会话现在续聊会不会把一大段冷上下文重写一遍：空闲超过缓存保留时间、上下文又超过阈值才算（见 cache-handoff.ts） */
  cacheHandoff(platformSessionId: string): CacheHandoffAssessment {
    const b = this.managed(platformSessionId);
    const cfg = this.settings().cacheHandoff;
    return assessCacheHandoff(b, this.store.usageFor(platformSessionId), { now: Date.now(), ...(cfg?.thresholdTokens !== undefined ? { thresholdTokens: cfg.thresholdTokens } : {}), ...(cfg?.enabled !== undefined ? { enabled: cfg.enabled } : {}) });
  }

  /** 上下文过大提醒（见 cache-handoff.ts assessLargeContext）：算不出来就不提醒，绝不影响会话画面 */
  largeContextHint(platformSessionId: string): LargeContextHint | undefined {
    try {
      const b = this.store.binding(platformSessionId);
      if (!b || this.running.has(platformSessionId)) return undefined;
      const cfg = this.settings().cacheHandoff;
      return assessLargeContext(b, this.store.usageFor(platformSessionId), { ...(cfg?.largeContextTokens !== undefined ? { thresholdTokens: cfg.largeContextTokens } : {}), ...(cfg?.enabled !== undefined ? { enabled: cfg.enabled } : {}) });
    } catch { return undefined; }
  }

  /** 手动接力的可用性：不看缓存，只看会话本身能不能被接走（普通单会话、没归档、没冲突） */
  private relayAssessment(b: SessionBinding, sendingOutbox?: string): { eligible: boolean; skip?: string; idleMs?: number; contextTokens?: number } {
    if (b.archived) return { eligible: false, skip: "archived" };
    if (b.roomRef || b.comparisonRef || b.projectRef || b.evaluation) return { eligible: false, skip: "not-plain-session" };
    if (b.conflict) return { eligible: false, skip: "conflict" };
    // 正在发出的那条排队消息（排队的「开始改」）本身不算「还有排队没发」
    if (b.outbox?.some(m => m.messageId !== sendingOutbox)) return { eligible: false, skip: "outbox-pending" };
    return { eligible: true };
  }

  /**
   * 升级用的审批档（2026-12-17 用户确认）：「开始改」后默认 Full access，不再弹审批；不看新建偏好。
   * 只有探测到的 profile 明确不支持 Full access 档时，才退回：新建会话最近一次的选择 → 新建默认 → runtime 默认（只认非只读档）。
   */
  private upgradePermission(kind: RuntimeKind): PermissionMode | undefined {
    const full = fullAccessPermissionMode(kind);
    const supported = this.profile(kind)?.permissionOptions;
    if (!supported || supported.some((p) => p.id === full)) return full;
    const s = this.settings();
    for (const v of [s.newSessionPreferences?.drafts?.[kind]?.permissionMode, s.defaultSessionByRuntime?.[kind]?.permissionMode]) {
      if (v && permissionOption(kind, v) && v !== readOnlyPermissionMode(kind)) return v as PermissionMode;
    }
    return undefined;
  }

  /**
   * 问答会话升级（v4.37）：用户同意「开始改」后，新建一个能改文件的会话（同 runtime、同目录、git 仓库里建独立 worktree），
   * 带上整段问答，问答会话归档。界面上把两者当作同一个会话（来源消息接在最前、已归档列表不出现旧的那个）。
   */
  async upgradeSession(platformSessionId: string, input: { expectedRevision?: number; codexChoice?: CodexChoice; idempotencyKey: string; prompt: string; attachmentIds?: string[]; effort?: string; speed?: CodexSpeed; outboxMessageId?: string }, actor: string): Promise<{ session: SessionBinding; operation: OperationRecord; replayed: boolean; handedOffFrom: string; archiveError?: string }> {
    const prior = this.store.operationByKey(String(input.idempotencyKey ?? "").trim());
    const upgradeInputHash = createHash("sha256").update(JSON.stringify([platformSessionId, input.prompt,
      input.attachmentIds ?? [], input.effort, input.speed, input.codexChoice, actor])).digest("hex");
    if (prior) {
      const session = this.store.binding(prior.platformSessionId);
      if (prior.kind !== "create" || session?.handoff?.from?.platformSessionId !== platformSessionId ||
          session.handoff.reason !== "upgrade" || (prior.upgradeInputHash && prior.upgradeInputHash !== upgradeInputHash)) {
        throw new RuntimeError("idempotencyKey 已用于其他升级或配置", 409, "RT_CONFLICT");
      }
      return { session, operation: prior, replayed: true, handedOffFrom: platformSessionId };
    }
    const old = this.managed(platformSessionId);
    if (input.codexChoice && input.expectedRevision !== undefined && input.expectedRevision !== old.bindingRevision)
      throw new RuntimeError("会话已更新，请重新确认开工", 409, "RT_CONFLICT");
    if (old.mode !== "chat") throw new RuntimeError("这个会话已经可以改文件，不需要升级", 409, "RT_NOT_CHAT");
    if (!String(input.prompt ?? "").trim()) throw new RuntimeError("缺少要发送的内容", 400, "RT_INPUT");
    return this.handoffSession(platformSessionId, { idempotencyKey: input.idempotencyKey, prompt: input.prompt, ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}), ...(input.outboxMessageId ? { outboxMessageId: input.outboxMessageId } : {}), speed: input.speed, effort: input.effort, codexChoice: input.codexChoice, upgradeInputHash, reason: "upgrade" }, actor);
  }

  /**
   * 新开一个会话接续旧会话并归档旧会话：新会话沿用旧会话的 runtime、模型、权限、工作目录、worktree 与分支、待办关联，
   * 首条消息 = 接续说明（旧会话记录位置 + 最近一问一答）+ 本次要发的内容。不调用任何模型做摘要。
   * 新会话建成之后才归档旧会话；建不成就什么都不动，调用方照常续旧会话。
   */
  async handoffSession(platformSessionId: string, input: { codexChoice?: CodexChoice; upgradeInputHash?: string; idempotencyKey: string; prompt: string; attachmentIds?: string[]; effort?: string; speed?: CodexSpeed; reason: "quota-resume" | "manual" | "relay" | "large-context" | "upgrade"; relay?: { runtimeKind: RuntimeKind; model?: string; effort?: string; permissionMode?: PermissionMode }; quotaResumeStreak?: number; quotaMismatchRechecked?: boolean; outboxMessageId?: string }, actor: string): Promise<{ session: SessionBinding; operation: OperationRecord; replayed: boolean; handedOffFrom: string; archiveError?: string }> {
    // 同一个请求键重放（网络重试）：直接返回已建好的新会话，不再检查旧会话（它这时已经归档了）
    const prior = this.store.operationByKey(String(input.idempotencyKey ?? "").trim());
    if (prior?.kind === "create") return { session: this.store.binding(prior.platformSessionId)!, operation: prior, replayed: true, handedOffFrom: platformSessionId };
    this.repairPhaseHistory(platformSessionId);
    const old = this.managed(platformSessionId);
    // 手动接力不看缓存冷不冷，也不要求旧会话有原生会话（可以换 runtime）：只要是普通单会话、没归档、没冲突
    const upgrade = input.reason === "upgrade";
    if (!input.relay) this.checkCodexExecutionPair(old, input.effort);
    const a = input.relay || upgrade ? this.relayAssessment(old, input.outboxMessageId) : this.cacheHandoff(platformSessionId);
    if (!a.eligible) throw new RuntimeError(`这个会话现在不能新开接续（${a.skip}）`, 409, "RT_HANDOFF_UNAVAILABLE");
    if (this.running.has(platformSessionId) || old.turns.some((t) => ["queued", "running", "waiting-input"].includes(t.status))) throw new RuntimeError("会话正在运行，不能新开接续", 409, "RT_BUSY");
    const target = input.relay?.runtimeKind ?? old.runtimeKind;
    const sameRuntime = target === old.runtimeKind;
    const profile = this.profile(target);
    const events = this.store.events(platformSessionId);
    const dir = join(this.store.dir, "handoffs");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const transcriptPath = join(dir, `${platformSessionId}.md`);
    const transcriptText = buildTranscript(old.title, events);
    writeFileSync(transcriptPath, transcriptText, { mode: 0o600 });
    const preamble = upgrade ? upgradePreamble({ transcriptPath, transcript: transcriptText, tail: handoffTail(events) }) : handoffPreamble({ title: old.title, platformSessionId, transcriptPath, ...(a.idleMs !== undefined ? { idleMs: a.idleMs } : {}), ...(a.contextTokens !== undefined ? { contextTokens: a.contextTokens } : {}), ...(input.relay ? { relay: { fromRuntime: old.runtimeKind, toRuntime: target } } : {}), ...(input.reason === "large-context" ? { largeContext: true } : {}), tail: handoffTail(events), ...(old.phasePlan ? { phasePlan: old.phasePlan } : {}) });
    // 接力：模型 / 推理强度 / 权限由调用方按新建会话的偏好给（没给就用 runtime 默认）；其余沿用旧会话
    let model = input.relay ? input.relay.model : old.requestedModel;
    let effort = input.relay ? (input.relay.effort || undefined) : (input.effort ?? old.requestedEffort);
    const speed = input.relay ? undefined : this.sessionSpeed(old, input.speed, profile);
    let resolvedSelection = !input.relay && codexExecutionLocked(old) ? old.codexSelection : undefined;
    if (upgrade && old.runtimeKind === "codex" && input.codexChoice) {
      const settings = this.settings();
      const automatic = codexAutoEnabled(input.codexChoice, settings);
      // 规划时手选和临时的本轮强度不覆盖自动开工。推荐在确认弹框前已计算，提交时只校验所选组合。
      if (automatic) effort = old.requestedEffort;
      const attachments = this.attachments.resolve(input.attachmentIds, actor, platformSessionId);
      const evaluated: CodexDecisionResult = attachments.some(isFileAttachment)
        ? { decision: { provider: "none", status: "attachment" } }
        : profile ? await this.codexUpgradeSuggestion(old, events, profile, settings, input.prompt, speed, !!attachments.length, !automatic) : {};
      // The confirmation and the account must still be current after the provider round trip.
      if (this.shuttingDown || this.draining) throw new RuntimeError("服务正在重启，请稍后重试", 503, "RT_DRAINING");
      if (this.managed(platformSessionId).bindingRevision !== old.bindingRevision)
        throw new RuntimeError("会话已更新，请重新确认开工", 409, "RT_CONFLICT");
      const choice = resolveCodex("upgrade", input.codexChoice, this.settings(), { model, effort }, evaluated.recommendation,
        speed === "fast" ? undefined : old.codexSelection);
      // 将目录里明确标记的默认值也固定下来，后续默认配置变动不应改变本次执行。
      model = choice.model || profile?.models.find(m => m.isDefault)?.id;
      const option = profile?.models.find(m => m.id === model);
      effort = choice.effort || (option?.defaultEffort && option.efforts?.includes(option.defaultEffort) ? option.defaultEffort : undefined);
      resolvedSelection = { ...choice.selection, decision: evaluated.decision };
    }
    // 升级（v4.37）：问答阶段是只读档，能改文件的会话默认 Full access（upgradePermission）
    const permissionMode = upgrade ? this.upgradePermission(old.runtimeKind) : input.relay ? input.relay.permissionMode : old.permissionMode;
    // 「本会话全部批准」随接续带过去：只在同一 runtime、权限档不变时带。升级（只读问答 → 能改文件）、
    // 问答会话、换 runtime 或换权限档的接力都不带，新会话的工具请求重新等人审批。
    const carryGrant = old.approvalGrant && !upgrade && old.mode !== "chat" && !old.evaluation && sameRuntime && permissionMode === effectivePermissionMode(old)
      ? { grantedBy: old.approvalGrant.grantedBy, at: old.approvalGrant.at, approvalId: old.approvalGrant.approvalId }
      : undefined;
    const at = new Date().toISOString();
    // 首条消息 = 平台接续说明 + 正文：额度续聊 / 接力的正文是平台写的；手动新开时正文是用户刚输入的话
    const handoffSegment: MessageSegment = { origin: originOf(upgrade ? "harness.upgrade" : "harness.handoff", { causedBy: platformSessionId }), ref: { type: "handoff", id: platformSessionId } };
    const handoffOrigin: { origin: MessageOrigin; segments?: MessageSegment[] } = input.reason === "quota-resume"
      ? { origin: originOf("harness.quota-resume", { causedBy: platformSessionId }) }
      : input.reason === "relay" || !input.prompt.trim()
        ? { origin: originOf("harness.handoff", { causedBy: platformSessionId, authorizationRef: `user:${actor}` }) }
        : { origin: webUserOrigin(actor), segments: [handoffSegment, { origin: webUserOrigin(actor), text: bounded(input.prompt, LIMITS.message).text }] };
    const created = await this.create({
      idempotencyKey: input.idempotencyKey, runtimeKind: target, workspace: old.workspace, ...handoffOrigin,
      upgradeInputHash: input.upgradeInputHash, resolvedSelection,
      prompt: `${preamble}\n${input.prompt}`, title: upgrade ? old.title : handoffTitle(old),
      // 普通接续保留问答阶段。只读档本身无法区分人工和自动审核，不能重新套用当前默认值。
      ...(!upgrade && !input.relay ? { capabilityGateway: !!old.capabilityGateway } : {}),
      ...(!upgrade && !input.relay && old.mode === "chat"
        ? { mode: "chat" as const, chatApprovalsReviewer: old.chatApprovalsReviewer } : {}),
      ...(upgrade && old.elementRemodel ? { elementRemodel: true as const } : {}),
      ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(speed ? { speed } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      confirmedProfileVersion: profile?.checkedAt ?? "",
      ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}),
      ...(old.browserProfileId && sameRuntime ? { browserProfileId: old.browserProfileId } : {}),
      ...(old.internal ? { internal: true as const } : {}),
      ...(old.noteRef ? { noteRef: old.noteRef } : {}),
      ...(old.recordSourceRefs ? { recordSourceRefs: old.recordSourceRefs } : {}),
      ...(old.platformSkillsExclude?.length ? { platformSkillsExclude: old.platformSkillsExclude } : {}),
      // 接续会话沿用旧会话的语言（v4.36）
      ...(old.locale === "en" ? { locale: "en" as const } : {}),
      handoff: {
        from: { platformSessionId, title: old.title, transcriptPath }, at, reason: input.reason,
        ...(a.idleMs !== undefined ? { idleMs: a.idleMs } : {}), ...(a.contextTokens !== undefined ? { contextTokens: a.contextTokens } : {}),
        ...(old.worktree && !old.worktree.removedAt ? { adoptWorktree: old.worktree } : {}),
        ...(old.phasePlan ? { phasePlan: old.phasePlan } : {}),
        ...(carryGrant ? { approvalGrant: carryGrant } : {})
      }
    }, actor);
    const newId = created.session.platformSessionId;
    try { this.attachments.inheritSession(platformSessionId, newId); } catch { /* 继承附件引用失败不阻断接续 */ }
    if (created.replayed) return { ...created, handedOffFrom: platformSessionId };
    if (input.quotaResumeStreak) this.store.updateBinding(newId, (x) => { x.quotaResumeStreak = input.quotaResumeStreak; if (input.quotaMismatchRechecked) x.quotaMismatchRechecked = true; }, undefined, { bump: false });
    if (carryGrant) this.store.audit({ type: "approval-session-grant-carried", platformSessionId: newId, fromPlatformSessionId: platformSessionId, approvalId: carryGrant.approvalId, grantedBy: carryGrant.grantedBy, reason: input.reason, actor });
    this.store.audit({ type: "cache-handoff", platformSessionId, newPlatformSessionId: newId, reason: input.reason, idleMs: a.idleMs ?? null, contextTokens: a.contextTokens ?? null, ttlMs: "ttlMs" in a ? a.ttlMs : null, actor });
    let archiveError: string | undefined;
    try {
      await this.archive(platformSessionId, true, actor, { handoff: true });
      // worktree 已经属于新会话：旧会话不再指向它（避免两个会话认领同一个目录）
      this.store.updateBinding(platformSessionId, (x) => { delete x.worktree; x.handoff = { to: { platformSessionId: newId, title: created.session.title }, at, reason: input.reason, ...(a.idleMs !== undefined ? { idleMs: a.idleMs } : {}), ...(a.contextTokens !== undefined ? { contextTokens: a.contextTokens } : {}) }; }, undefined, { bump: false });
      this.emit("session", { platformSessionId });
    } catch (e) {
      archiveError = bounded(String((e as Error).message ?? e), 200).text;
      this.store.audit({ type: "cache-handoff-archive-failed", platformSessionId, newPlatformSessionId: newId, reason: archiveError });
    }
    return { ...created, session: this.store.binding(newId) ?? created.session, handedOffFrom: platformSessionId, ...(archiveError ? { archiveError } : {}) };
  }

  /* ============================ 额度用尽后自动续聊 ============================ */

  private quotaResumeEligible(b: SessionBinding): boolean {
    return !!b.nativeSessionId && !b.archived && !b.roomRef && !b.comparisonRef && !b.projectRef && !b.evaluation && !b.conflict;
  }

  private quotaModelFilter(b: SessionBinding): { runtimeKind: RuntimeKind; model?: string; modelLabel?: string } {
    const model = b.effectiveModel ?? b.requestedModel;
    const modelLabel = model ? this.sessionModelOption(this.profile(b.runtimeKind), b)?.label : undefined;
    return { runtimeKind: b.runtimeKind, ...(model ? { model } : {}), ...(modelLabel ? { modelLabel } : {}) };
  }

  private clearQuotaTimer(pid: string): void {
    const t = this.quotaTimers.get(pid);
    if (t) { clearTimeout(t); this.quotaTimers.delete(pid); }
  }

  private setQuotaTimer(pid: string, atMs: number): void {
    this.clearQuotaTimer(pid);
    if (this.shuttingDown) return;
    const timer = setTimeout(() => { void this.fireQuotaResume(pid).catch((e) => this.store.audit({ type: "quota-resume-error", platformSessionId: pid, reason: bounded(String(e), 200).text })); }, Math.min(Math.max(atMs - Date.now(), 1000), 2 ** 31 - 1));
    timer.unref();
    this.quotaTimers.set(pid, timer);
  }

  /**
   * 一轮因额度 / 限流被打断：读取最新额度快照，定在窗口重置之后自动续聊。
   * 5 小时、周窗口都会处理；重置时间查不到时每半小时再试。连续自动续聊有次数上限。
   */
  private async armQuotaResume(pid: string, turnNo: number): Promise<void> {
    const first = this.store.binding(pid);
    if (!first || !this.quotaResumeEligible(first)) return;
    if ((first.quotaResumeStreak ?? 0) >= QUOTA_RESUME_MAX_STREAK) {
      this.store.updateBinding(pid, x => {
        x.statusReason = `${bounded(x.statusReason || "", 250).text}；自动继续已达 ${QUOTA_RESUME_MAX_STREAK} 次上限，不再自动继续`;
      }, undefined, { bump: false });
      this.store.audit({ type: "quota-resume-capped", platformSessionId: pid });
      this.emit("session", { platformSessionId: pid });
      return;
    }
    let snap: RateLimitSnapshot | undefined;
    try { snap = await this.refreshRateLimit(first.runtimeKind); } catch { /* 用最近一次采样兜底 */ }
    snap ??= this.store.rateLimits()[first.identityScopeId];
    const b = this.store.binding(pid);
    if (!b || this.shuttingDown || b.status !== "interrupted" || b.quotaResume || !this.quotaResumeEligible(b) || b.turns.at(-1)?.turnNo !== turnNo) return;
    const reason = b.turns.at(-1)?.statusReason ?? b.statusReason;
    const plan = planQuotaResume(snap, Date.now(), { ...this.quotaModelFilter(b), ...(reason ? { reason } : {}), ...(b.quotaMismatchRechecked ? { mismatchRechecked: true } : {}) });
    const state: NonNullable<SessionBinding["quotaResume"]> = {
      scheduledFor: new Date(plan.at).toISOString(), window: plan.window, known: plan.known, createdAt: new Date().toISOString(), turnNo,
      ...(plan.mismatch ? { mismatch: { reportedResetAt: new Date(plan.mismatch.reportedResetAt).toISOString(), rechecked: plan.mismatch.rechecked } } : {})
    };
    this.store.updateBinding(pid, (x) => { x.quotaResume = state; }, undefined, { bump: false });
    this.store.audit({ type: "quota-resume-scheduled", platformSessionId: pid, turnNo, scheduledFor: state.scheduledFor, window: plan.window, known: plan.known, ...(state.mismatch ? { mismatch: state.mismatch } : {}) });
    this.setQuotaTimer(pid, plan.at);
    this.emit("session", { platformSessionId: pid });
  }

  private async fireQuotaResume(pid: string): Promise<void> {
    this.quotaTimers.delete(pid);
    if (this.shuttingDown) return;
    const b = this.store.binding(pid), q = b?.quotaResume;
    if (!b || !q) return;
    const due = Date.parse(q.scheduledFor);
    if (Date.now() < due - 1000) { this.setQuotaTimer(pid, due); return; } // 超过定时器上限的长等待：到点前重新挂
    const drop = (reason: string, note?: string): void => {
      this.store.updateBinding(pid, (x) => { delete x.quotaResume; if (note) x.statusReason = bounded(`${x.statusReason ?? ""}；${note}`, 400).text; }, undefined, { bump: false });
      this.store.audit({ type: "quota-resume-dropped", platformSessionId: pid, reason });
      this.emit("session", { platformSessionId: pid });
    };
    if (!this.quotaResumeEligible(b) || b.status !== "interrupted" || b.turns.at(-1)?.turnNo !== q.turnNo) { drop("session-changed"); return; }
    const streak = (b.quotaResumeStreak ?? 0) + 1;
    if (streak > QUOTA_RESUME_MAX_STREAK) { drop("streak-cap", `已连续自动继续 ${QUOTA_RESUME_MAX_STREAK} 次仍被额度打断，不再自动继续`); return; }
    // 先核对额度确实回来了：窗口还没重置（或重置时间被往后推）就继续等
    try {
      const until = stillExhaustedUntil(await this.refreshRateLimit(b.runtimeKind), Date.now(), this.quotaModelFilter(b));
      if (until) {
        const next = until + QUOTA_RESUME_MARGIN_MS;
        this.store.updateBinding(pid, (x) => { if (x.quotaResume) { x.quotaResume.scheduledFor = new Date(next).toISOString(); x.quotaResume.known = true; } }, undefined, { bump: false });
        this.setQuotaTimer(pid, next);
        this.emit("session", { platformSessionId: pid });
        return;
      }
    } catch { /* 查不到额度也试着发：再被额度打断会重新安排 */ }
    const key = `qr-${pid}-${q.turnNo}-${streak}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
    // 缓存早就过期、上下文又很长：续旧会话第一步就要把整段上下文重写一遍。改成新开会话接续并归档旧会话；
    // 同一账号两次接续错开几分钟，不让几个大会话在额度刚恢复时一起冷启动。接续失败就照常续旧会话。
    const cold = this.cacheHandoff(pid);
    if (cold.due) {
      const now = Date.now(), slot = this.handoffNext.get(b.identityScopeId) ?? 0;
      if (slot > now) {
        this.store.updateBinding(pid, (x) => { if (x.quotaResume) x.quotaResume.scheduledFor = new Date(slot).toISOString(); }, undefined, { bump: false });
        this.setQuotaTimer(pid, slot);
        this.emit("session", { platformSessionId: pid });
        return;
      }
      this.handoffNext.set(b.identityScopeId, now + RuntimeSessionManager.HANDOFF_STAGGER_MS);
      try {
        const r = await this.handoffSession(pid, { idempotencyKey: `qh-${pid}-${q.turnNo}-${streak}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80), prompt: QUOTA_RESUME_PROMPT, reason: "quota-resume", quotaResumeStreak: streak, ...(q.mismatch ? { quotaMismatchRechecked: true } : {}) }, "system:quota-resume");
        this.store.audit({ type: "quota-resume-handoff", platformSessionId: pid, newPlatformSessionId: r.session.platformSessionId, turnNo: q.turnNo, streak });
        return;
      } catch (e) {
        this.store.audit({ type: "quota-resume-handoff-failed", platformSessionId: pid, reason: bounded(String((e as Error).message ?? e), 200).text });
      }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const cur = this.store.binding(pid);
      if (!cur?.quotaResume || cur.quotaResume.turnNo !== q.turnNo) return; // 期间被人取消 / 人已经发了新消息
      try {
        await this.sendTurn(pid, { idempotencyKey: key, prompt: QUOTA_RESUME_PROMPT, expectedRevision: cur.bindingRevision, quotaResumeStreak: streak, origin: originOf("harness.quota-resume", { causedBy: `${pid}#${q.turnNo}` }) }, "system:quota-resume");
        this.store.audit({ type: "quota-resume-sent", platformSessionId: pid, turnNo: q.turnNo, streak });
        return;
      } catch (e) {
        const code = (e as { code?: string }).code ?? "";
        if (code === "RT_CONFLICT" && attempt < 2) continue;
        if (code === "RT_BUSY" || code === "RT_DRAINING" || code === "RT_CONFLICT") { this.setQuotaTimer(pid, Date.now() + 60_000); return; }
        drop(`send-failed:${code}`, `自动继续没有执行：${bounded((e as Error).message, 160).text}`);
        return;
      }
    }
  }

  /** 重启后：磁盘上还挂着的额度续聊重新排上定时器（已过期的稍后就发）。 */
  private async rearmQuotaResumes(): Promise<void> {
    let n = 0;
    for (const b of this.store.allBindings()) {
      // 旧版已标明额度失败、却留在 unknown 的末轮：补分类并安排恢复。
      // 只迁移有持久化额度标记且原因匹配的记录；普通未知、已停止及后续轮次均不重放。
      const last = b.turns.at(-1);
      if (!b.quotaResume && b.status === "unknown" && last?.status === "unknown" && last.quotaFailure
        && QUOTA_FAILURE.test(last.statusReason || "") && this.quotaResumeEligible(b)) {
        const reason = `本轮被中断：${last.statusReason}`;
        this.store.updateBinding(b.platformSessionId, x => {
          x.status = "interrupted"; x.statusReason = reason;
          x.turns.at(-1)!.status = "interrupted";
        });
        this.store.upsertEvent(b.platformSessionId, {
          key: last.nativeTurnId ? `turn:${last.nativeTurnId}` : `platform:turn-end:${last.turnNo}`,
          kind: "turn-status", status: "interrupted", text: reason, turnNo: last.turnNo,
          source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded",
          recordedAt: new Date().toISOString(), occurredAt: last.endedAt || new Date().toISOString()
        });
        this.store.audit({ type: "quota-unknown-recovered", platformSessionId: b.platformSessionId, turnNo: last.turnNo });
        await this.armQuotaResume(b.platformSessionId, last.turnNo);
        continue;
      }
      if (!b.quotaResume) continue;
      if (!this.quotaResumeEligible(b) || b.status !== "interrupted") { this.store.updateBinding(b.platformSessionId, (x) => { delete x.quotaResume; }, undefined, { bump: false }); continue; }
      this.setQuotaTimer(b.platformSessionId, Math.max(Date.parse(b.quotaResume.scheduledFor), Date.now() + 3000 + n++ * 1000));
    }
  }

  /** 人取消自动续聊：本次中断不再自动继续（之后再被额度打断仍会重新安排）。 */
  cancelQuotaResume(platformSessionId: string, actor: string): SessionBinding {
    const b = this.managed(platformSessionId);
    if (!b.quotaResume && b.quotaResumeStreak === undefined) return b;
    this.clearQuotaTimer(platformSessionId);
    const out = this.store.updateBinding(platformSessionId, (x) => { delete x.quotaResume; delete x.quotaResumeStreak; delete x.quotaMismatchRechecked; }, undefined, { bump: false });
    this.store.audit({ type: "quota-resume-cancelled", platformSessionId, actor });
    this.emit("session", { platformSessionId });
    return out;
  }

  private clearQuotaFailure(kind: RuntimeKind): void {
    const p = this.profile(kind);
    if (!p?.lastQuotaFailure) return;
    const { lastQuotaFailure: _q, ...rest } = p;
    this.store.saveProfile(rest);
    this.emit("profiles", {});
  }

  private sinkFor(pid: string, turnNo: number, operationId: string): TurnSink {
    return {
      evaluationInventory: (inventory) => {
        const binding = this.store.binding(pid)!, turn = binding.turns.find(t => t.turnNo === turnNo);
        if (!["pi", "claude-code"].includes(binding.runtimeKind) || !binding.evaluation || inventory.version !== 1 || inventory.nativeSessionId !== binding.nativeSessionId || inventory.clientMessageId !== turn?.clientMessageId) throw new Error("Evaluation inventory source does not match the protected turn");
        this.store.audit({type: "evaluation-tool-inventory", platformSessionId: pid, operationId, turnNo,
          evaluationPolicyHash: binding.evaluationPolicyHash ?? null, inventory: {version: 1, nativeSessionId: inventory.nativeSessionId,
            clientMessageId: inventory.clientMessageId, activeTools: [...inventory.activeTools], registeredTools: inventory.registeredTools.map(t => ({name: t.name, source: t.source}))}});
      },
      nativeSession: (id, info) => {
        this.bindNative(pid, id, info);
        this.store.stepOperation(operationId, "native-session", `原生会话 ${id}${info.effectiveModel ? `，生效模型 ${info.effectiveModel}（${info.modelSource}）` : ""}${info.effectiveEffort ? `，推理强度 ${info.effectiveEffort}（${info.effortSource ?? info.modelSource}）` : ""}`);
        this.emit("session", { platformSessionId: pid });
        this.emit("directory", {});
      },
      nativeTurn: (turnId) => {
        this.store.updateBinding(pid, (x) => { const t = x.turns.find((y) => y.turnNo === turnNo); if (t) t.nativeTurnId = turnId; });
        this.store.stepOperation(operationId, "native-turn", `原生 turn ${turnId}`);
      },
      event: (e) => {
        const projected = this.deanonymizeEventIfNeeded(pid, turnNo, e);
        this.ingest(pid, projected, turnNo);
        const b = this.store.binding(pid);
        if (!this.running.has(pid) && b?.turns.at(-1)?.turnNo === turnNo && b.turns.at(-1)?.status === "completed") {
          this.store.updateBinding(pid, x => { delete x.quickReplies; delete x.quickAction; delete x.choiceHint; }, undefined, { bump: false });
          if (b.nativeSessionId && this.driver(b.runtimeKind).continuationState?.(b.nativeSessionId)) this.continuationFinalizers.set(pid, { turnNo, stopRequested: false });
          this.watchNativeContinuation(pid);
        }
      },
      steerDelivered: (clientMessageId) => {
        const hit: { m?: OutboxMessage } = {};
        this.store.updateBinding(pid, (x) => {
          hit.m = x.outbox?.find(m => m.steering?.clientMessageId === clientMessageId);
          if (!hit.m) return;
          x.outbox = x.outbox!.filter(m => m !== hit.m);
          if (!x.outbox.length) { delete x.outbox; delete x.outboxPaused; }
        }, undefined, { bump: false });
        if (!hit.m) return;
        // 平台这份带图片元数据；随后到的原生用户消息同 key 合并
        const now = new Date().toISOString();
        const userEvent = this.store.upsertEvent(pid, {
          displayTurnNo: this.displayTurnNo(this.store.binding(pid)!, turnNo),
          ...originFields(hit.m.origin ?? webUserOrigin(hit.m.actor), hit.m.segments),
          key: `user:${clientMessageId}`, kind: "message", role: "user", text: bounded(hit.m.prompt, LIMITS.message).text, ...(hit.m.attachments?.length ? { attachments: hit.m.attachments } : {}),
          source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", recordedAt: now, occurredAt: now, turnNo
        });
        if (userEvent) this.emit("event", { platformSessionId: pid, event: userEvent });
        this.store.audit({ type: "outbox-steered", platformSessionId: pid, messageId: hit.m.messageId, turnNo, operationId });
        this.emit("session", { platformSessionId: pid });
      },
      roleApplied: (check) => {
        const b = this.store.binding(pid);
        if (!b?.role) return;
        this.store.updateBinding(pid, (x) => { x.role!.evidence.runtimeConfirmed = { result: check.matched ? "confirmed" : "mismatch", turnNo, at: new Date().toISOString(), source: check.source, ...(check.detail ? { detail: check.detail } : {}) }; }, undefined, { bump: false });
        this.store.stepOperation(operationId, "role-check", check.matched ? `角色注入已核对（${check.source}）` : `角色注入核对不一致：${check.detail ?? check.source}`);
        // 不一致要让人看见：这一轮可能没有按角色身份执行
        if (!check.matched) this.ingest(pid, { key: `role-check:${turnNo}`, kind: "notice", text: `角色注入核对不一致：${check.detail ?? check.source}。这一轮可能没有按角色身份执行。`, source: "stream", parserVersion: PROJECTION_VERSION, availability: "recorded" }, turnNo);
        this.emit("session", { platformSessionId: pid });
      },
      usage: (r) => { this.store.addUsage(pid, r); this.emit("session", { platformSessionId: pid, usage: true }); },
      approval: (req, signal) => this.requestApproval(pid, turnNo, req, signal),
      rateLimit: (s) => {
        const b = this.store.binding(pid);
        if (!b) return;
        this.saveRateLimit({ ...mergeSampledRateLimit(this.store.rateLimits()[b.identityScopeId], s), identityScopeId: b.identityScopeId, runtimeKind: b.runtimeKind });
        this.emit("profiles", {});
      },
      status: (s) => {
        const b = this.store.binding(pid);
        // 本轮已结束（或不是这一轮）：迟到的状态信号不能把会话改回运行中
        if (!b || b.status === "stopping" || this.running.get(pid)?.turnNo !== turnNo) return;
        if (s === "running" && this.running.get(pid)?.approvals.size) return;
        if (b.status !== s) {
          this.store.updateBinding(pid, (x) => {
            x.status = s;
            const t = x.turns.find((y) => y.turnNo === turnNo);
            if (t && (t.status === "running" || t.status === "waiting-input")) t.status = s;
          });
          if (s === "waiting-input") this.ingest(pid, {
            key: `waiting-input:${turnNo}`, kind: "turn-status", status: "waiting-input", text: "等待你的回复或处理",
            source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", occurredAt: new Date().toISOString()
          }, turnNo);
          this.emit("session", { platformSessionId: pid });
        }
      }
    };
  }

  /** 写入一条投影事件并推送；流式片段合并后节流推送 */
  private ingest(pid: string, e: DriverEvent, turnNo?: number, seqHint?: number): void {
    // 先于入库记输出动静：Pi 的进度片段在工具块已完成入库后会被丢弃，只能在这里看到它
    if (e.kind === "tool" && e.partial) this.touchStall(pid, e);
    const b = this.store.binding(pid);
    const tn = turnNo ?? (e.nativeTurnId ? b?.turns.find((t) => t.nativeTurnId === e.nativeTurnId || t.clientMessageId === e.nativeTurnId)?.turnNo : undefined);
    const execution = b?.turns.find(t => t.turnNo === tn);
    const pendingEnd = e.kind === "turn-status" && e.status === "completed" && execution?.completionManaged && (execution.completionPending || execution.continuedBy || !execution.endedAt);
    const out = this.store.upsertEvent(pid, { ...e, ...(pendingEnd ? { completionPending: true } : {}), recordedAt: new Date().toISOString(), ...(tn !== undefined ? { turnNo: tn, displayTurnNo: b ? this.displayTurnNo(b, tn) : undefined } : {}) }, seqHint);
    if (!out) return;
    if (out.kind === "tool" && out.tool?.input && this.publicMemoryObserver?.tool && b) {
      try { this.publicMemoryObserver.tool({ platformSessionId: pid, runtimeKind: b.runtimeKind, key: out.key, ...(out.tool.name ? { name: out.tool.name } : {}), input: out.tool.input, ...(out.turnNo !== undefined ? { turnNo: out.turnNo } : {}) }); } catch { /* 同上 */ }
    }
    // 在 partial 分支之前：Codex 的 item/started 是 partial，不在这里登记就永远没有计时
    if (out.kind === "tool") this.trackStall(pid, out, tn);
    else if (out.kind === "reasoning" || (out.kind === "message" && out.role === "assistant")) this.settleReturnedStalls(pid, out.seq);
    if (out.partial) {
      // 片段：每个 key 每 120ms 最多推一次
      const k = `${pid}|${out.key}`;
      if (this.partialTimers.has(k)) return;
      this.partialTimers.set(k, setTimeout(() => {
        this.partialTimers.delete(k);
        const cur = this.store.events(pid).find((x) => x.key === out.key);
        if (cur) this.emit("event", { platformSessionId: pid, event: cur });
      }, 120));
      return;
    }
    this.emit("event", { platformSessionId: pid, event: out });
    if (out.kind === "tool") this.syncInspectionCard(pid, out, tn);
    // 最后活动时间：内存里即时更新，落盘最多每 2 秒一次
    this.store.updateBinding(pid, (x) => { x.lastActivityAt = { at: out.occurredAt ?? out.recordedAt, source: out.occurredAt ? "runtime" : "platform" }; }, undefined, { bump: false, persist: false });
    this.armBindingFlush();
  }
  /**
   * 界面体检状态卡：看到技能脚本的锁定清单 / 登记截图 / 生成报告三类工具事件，就由平台自己读运行目录，
   * 画「体检已启动」「进度」「体检结果」卡片给用户；任何读取失败都只是没有卡片，不影响事件入库。
   */
  private syncInspectionCard(pid: string, tool: ProjectedEvent, turnNo?: number): void {
    try {
      const t = tool.tool;
      if (!t?.input || tool.partial || (t.status !== "completed" && t.exitCode !== 0)) return;
      const trigger = inspectionTrigger(t.input, t.output);
      if (!trigger) return;
      const base = { source: "platform" as const, parserVersion: PROJECTION_VERSION, availability: "recorded" as const };
      const put = (k: string, inspection: PlatformInspection) => this.ingest(pid, { key: k, kind: "notice", text: inspectionText(inspection), inspection, ...base }, turnNo);
      // 列维度：生成「体检范围」卡片（同一张卡之后会变成进度卡、结果卡）；同应用没出结果的旧卡定格为已取代
      // 卡片内容优先读脚本写进运行目录的文件：Antigravity 会截断长输出、Codex 会把输出再转义，输出不可靠
      const workspace = this.store.binding(pid)?.workspace;
      const since = Date.parse(tool.occurredAt ?? tool.recordedAt ?? "") - 5 * 60_000;
      const fileTexts = (name: string) => (workspace && Number.isFinite(since) ? recentRunFiles(workspace, name, since) : []);
      if (trigger.kind === "menu") {
        const known = new Set(this.store.events(pid).filter((e) => e.inspection).map((e) => e.inspection!.runId));
        const texts = [...fileTexts("scope-menu.json").map((f) => f.text), ...(t.output ? [t.output] : [])];
        for (const text of texts) {
          const card = scopeCardFromMenu(text);
          if (!card || known.has(card.runId)) continue;
          known.add(card.runId);
          put(`ui-inspection:${card.runId}`, card);
          this.supersedeOtherCards(pid, card, put);
        }
        return;
      }
      // --confirm-rules：同一张卡进入「确认规范适用性」（用户还没提交勾选就不动）
      if (trigger.kind === "rules") {
        const texts = [...fileTexts("scope-rules.json").map((f) => f.text), ...(t.output ? [t.output] : [])];
        for (const existing of this.store.events(pid).filter((e) => e.inspection?.phase === "scoping" && (!trigger.runId || e.inspection.runId === trigger.runId))) {
          for (const text of texts) {
            const next = scopeCardWithRules(existing.inspection!, text);
            if (next) { put(existing.key, next); break; }
          }
        }
        return;
      }
      if (trigger.kind === "lock") {
        const locked = outputPath(t.output, "locked");
        let cards = (locked ? [startedCard(dirname(locked))] : []).filter((c): c is PlatformInspection => !!c);
        if (!cards.length) {
          // 锁定命令的输出被重定向 / 截断：从脚本写的旁路记录里找刚锁定的运行（已有卡的不重建）
          const workspace = this.store.binding(pid)?.workspace;
          const since = Date.parse(tool.occurredAt ?? tool.recordedAt ?? "") - 5 * 60_000;
          const known = new Set(this.store.events(pid).filter((e) => e.inspection && e.inspection.phase !== "scoping").map((e) => e.inspection!.runId));
          cards = (workspace && Number.isFinite(since) ? recentLockRecords(workspace, since) : [])
            .filter((r) => !known.has(r.runId)).map((r) => startedCard(r.runDir)).filter((c): c is PlatformInspection => !!c);
        }
        for (const card of cards) {
          put(`ui-inspection:${card.runId}`, card);
          this.supersedeOtherCards(pid, card, put);
        }
        return;
      }
      // 登记截图 / 生成报告：更新本会话里对应的体检卡（登记输出里没有 run 编号的旧脚本，就更新所有进行中的卡）
      const cards = this.store.events(pid).filter((e) => e.inspection && (trigger.runId ? e.inspection.runId === trigger.runId : e.inspection.phase === "running"));
      for (const card of cards) {
        const existing = card.inspection!;
        if (trigger.kind === "capture") {
          const next = existing.phase === "running" ? progressCard(existing) : undefined;
          if (next) put(card.key, next);
          continue;
        }
        // 输出被截断 / 转义拿不到报告路径时，读卡片自己记着的运行目录里的 report.json
        const reportJson = outputPath(t.output, "reportJson") ?? (existing.runDir ? join(existing.runDir, "report.json") : undefined);
        const done = reportJson ? doneCard(existing, reportJson, this.store.binding(pid)?.workspace) : undefined;
        if (done) put(card.key, done);
      }
    } catch { /* 状态卡只是展示增强 */ }
  }
  /** 同一个会话、同一应用的新一轮体检出现后：上一轮没出结果（勾选中 / 进行中）的卡定格成「已被新一轮取代」。 */
  private supersedeOtherCards(pid: string, card: PlatformInspection, put: (key: string, inspection: PlatformInspection) => void): void {
    for (const old of this.store.events(pid).filter((e) => e.inspection && e.inspection.phase !== "done" && e.inspection.appId === card.appId && e.inspection.runId !== card.runId)) {
      put(old.key, supersededCard(old.inspection!, card.runId));
    }
  }

  /**
   * 用户在「体检范围」卡片上的操作：提交勾选 / 确认规范适用性。平台把用户的选择写进运行目录
   * （脚本 --select / --lock 只认这两份文件），更新同一张卡，并把要发给模型的话交给前端走正常发消息的路径。
   */
  async inspectionScopeAction(pid: string, key: string, body: { action: unknown; selection?: unknown; rulesDigest?: unknown }): Promise<{ card: PlatformInspection; message: string }> {
    const b = this.store.binding(pid);
    if (!b) throw new RuntimeError("会话不存在", 404, "RT_NOT_FOUND");
    const event = this.store.events(pid).find((e) => e.key === key && e.inspection?.phase === "scoping");
    if (!event?.inspection) throw new RuntimeError("找不到这张体检范围卡片，或它已经不在勾选阶段", 404, "RT_NOT_FOUND");
    let out: { card: PlatformInspection; message: string };
    try {
      out = body.action === "select" ? submitScopeSelection(event.inspection, body.selection, b.workspace)
        : body.action === "confirm-rules" ? confirmScopeRules(event.inspection, body.rulesDigest, b.workspace)
        : (() => { throw new Error("不认识的操作"); })();
    } catch (error) { throw new RuntimeError(error instanceof Error ? error.message : String(error), 400, "RT_INPUT"); }
    this.ingest(pid, { key, kind: "notice", text: inspectionText(out.card), inspection: out.card, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, event.turnNo);
    return out;
  }

  private flushTimer: NodeJS.Timeout | undefined;
  private armBindingFlush(): void {
    if (this.flushTimer || this.shuttingDown) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      try { this.store.flushBindings(); }
      catch (error) { console.error("Runtime bookkeeping flush held:", error); this.armBindingFlush(); }
    }, 2000);
    this.flushTimer.unref();
  }

  private emitEvent(pid: string): void {
    const ev = this.store.events(pid);
    const last = ev[ev.length - 1];
    if (last) this.emit("event", { platformSessionId: pid, event: last });
  }

  /* ============================ 卡住看门狗 ============================ */

  /** 工具进入非终态就开计时，终态就清；同一个 key 的后续更新不重置起点（要从第一次出现算起）。 */
  private trackStall(pid: string, e: ProjectedEvent, turnNo?: number): void {
    const t: NonNullable<ProjectedEvent["tool"]> = e.tool ?? { name: "工具" };
    const entries = this.stalls.get(pid);
    const inFlight = typeof t.exitCode !== "number" && TOOL_IN_FLIGHT.test(t.status ?? "");
    if (!inFlight) { if (entries?.delete(e.key)) this.dropEmptyStalls(pid); return; }
    // 历史回放不是正在跑的工具；提问和子 Agent 容器不按「卡住」算
    if (e.source === "history" || STALL_EXEMPT.test(t.name || "") || entries?.has(e.key)) return;
    const seen = Date.parse(e.occurredAt ?? e.recordedAt);
    const at = Number.isFinite(seen) ? seen : Date.now();
    const entry: StallEntry = {
      key: e.key, name: t.name || "工具", input: stallInputLabel(t.input ?? ""), waitMs: declaredWaitFor(t.name || "", t.input ?? ""),
      startedAt: at, lastActiveAt: at, sawOutput: false, lastOutput: "", seq: e.seq, ...(turnNo !== undefined ? { turnNo } : {}), alerted: new Set(), aborted: false
    };
    if (entries) entries.set(e.key, entry); else this.stalls.set(pid, new Map([[e.key, entry]]));
    this.armStallSweep();
  }

  /** 助手消息 / 推理事件第一次出现在某工具登记之后：模型只会在工具返回后继续说话，所以那些工具已经返回，清掉（防完成事件丢失造成误报）。 */
  private settleReturnedStalls(pid: string, seq: number): void {
    const entries = this.stalls.get(pid);
    if (!entries) return;
    for (const [key, s] of entries) if (s.seq < seq) entries.delete(key);
    this.dropEmptyStalls(pid);
  }

  private dropEmptyStalls(pid: string): void {
    if (this.stalls.get(pid)?.size === 0) this.stalls.delete(pid);
    this.armStallSweep();
  }

  /** 正在跑的工具回传了和上次不同的输出：不算卡住，静默计时从现在重来，已发过的提醒档位作废（之后再静默会重新提醒）。 */
  private touchStall(pid: string, e: DriverEvent): void {
    const s = this.stalls.get(pid)?.get(e.key);
    const output = e.tool?.output;
    if (!s || !output || output === s.lastOutput) return;
    s.lastOutput = output; s.sawOutput = true; s.lastActiveAt = Date.now(); s.waitMs = 0; s.alerted.clear();
  }

  /** 只有真的有工具在跑才挂定时器；表空了就摘掉，不在空闲会话上白转。 */
  private armStallSweep(): void {
    if (this.shuttingDown) return;
    if (!this.stalls.size) { if (this.stallTimer) { clearInterval(this.stallTimer); this.stallTimer = undefined; } return; }
    if (this.stallTimer) return;
    this.stallTimer = setInterval(() => this.sweepStalls(), this.stallGuard.tickMs);
    this.stallTimer.unref();
  }

  private sweepStalls(): void {
    const now = Date.now();
    for (const [pid, entries] of [...this.stalls]) {
      // 本轮已经不在跑了（正常结束、用户先手停止、进程重启）：计时作废，不留尾账
      const b = this.store.binding(pid);
      const run = this.running.get(pid);
      if (!b || this.shuttingDown || !run) { this.stalls.delete(pid); continue; }
      // 在等用户审批 / 回答：这段时间不算工具卡住，暂停计时，处理完后从暂停处接着走
      const waitingForUser = run.approvals.size > 0;
      for (const [key, s] of [...entries]) {
        if (waitingForUser) { s.pausedAt ??= now; continue; }
        if (s.pausedAt !== undefined) { const paused = now - s.pausedAt; s.startedAt += paused; s.lastActiveAt += paused; s.pausedAt = undefined; }
        // 有输出回传的工具按「多久没有新输出」判卡住；没有回传的只能按总时长
        const elapsed = Math.max(0, now - (s.sawOutput ? s.lastActiveAt : s.startedAt) - s.waitMs);
        const marks = STALL_BROWSER.test(s.name) ? this.stallGuard.browserMs : this.stallGuard.shellMs;
        for (const mark of marks) {
          if (elapsed < mark || s.alerted.has(mark)) continue;
          s.alerted.add(mark);
          this.ingest(pid, {
            key: `stall:${s.key}:${mark}`, kind: "notice", text: stallNotice(s.name, s.input, mark, this.stallGuard.abortMs, s.waitMs ? "overdue" : s.sawOutput ? "quiet" : "running"),
            source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", occurredAt: new Date(now).toISOString()
          }, s.turnNo);
        }
        if (s.aborted || elapsed < this.stallGuard.abortMs) continue;
        // 并行工具里有一个超时就中止整轮，其余条目一并标记，不重复中止
        for (const other of entries.values()) other.aborted = true;
        // 关掉自动中止的会话只留提醒，不做处置
        if (b.stallGuardAutoAbort === false) continue;
        this.ingest(pid, {
          key: `stall:${key}:abort`, kind: "notice",
          text: `已自动中止：${s.name} ${s.sawOutput ? `连续 ${stallMinutes(elapsed)} 分钟没有新输出` : `连续运行 ${stallMinutes(elapsed)} 分钟没有结束`}${s.input ? `（${s.input}）` : ""}。常见原因是全盘扫描、大文件下载、交互式命令没喂输入。自动中止可在「授权」入口关掉。`,
          source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", occurredAt: new Date(now).toISOString()
        }, s.turnNo);
        this.store.audit({ type: "stall-guard-abort", platformSessionId: pid, tool: s.name, elapsedMs: elapsed });
        void this.interrupt(pid, "stall-guard").catch((e) => this.store.audit({ type: "stall-guard-abort-failed", platformSessionId: pid, reason: bounded(String(e), 200).text }));
        break;
      }
    }
    this.armStallSweep();
  }

  /** 会话内开关：卡住的工具是否允许自动中止（默认开；关掉后仍然提醒）。 */
  setStallGuardAutoAbort(platformSessionId: string, enabled: boolean, actor: string): SessionBinding {
    const session = this.store.updateBinding(platformSessionId, (x) => { x.stallGuardAutoAbort = enabled; });
    this.store.audit({ type: "stall-guard-setting", platformSessionId, actor, autoAbort: enabled });
    this.emit("session", { platformSessionId });
    return session;
  }

  /* ============================ 中断 ============================ */

  async interrupt(platformSessionId: string, actor: string): Promise<{ ok: true; noop: boolean; message: string; session: SessionBinding }> {
    const b = this.managed(platformSessionId);
    const run = this.running.get(platformSessionId);
    const queued = b.turns.find((t) => t.status === "queued");
    if (!run && queued) {
      // 排队中的直接取消：没有发出，不涉及原生会话
      this.pendingPrompts.delete(queued.operationId);
      this.store.stepOperation(queued.operationId, "cancelled", "排队中被取消，未发出", "failed", "已取消（未执行）");
      this.retireQueue(this.store.operation(queued.operationId)!, b);
      this.finishTurn(platformSessionId, queued.turnNo, { status: "cancelled", reason: "排队中被取消" }, true);
      this.store.audit({ type: "interrupt", platformSessionId, actor, turnNo: queued.turnNo, queued: true });
      return { ok: true, noop: false, message: "已取消排队中的一轮（未执行）", session: this.store.binding(platformSessionId)! };
    }
    if (!run && b.turns.at(-1)?.completionPending) {
      const turnNo = b.turns.at(-1)!.turnNo;
      this.abortCompletionCheck(platformSessionId, turnNo, "已停止本轮检查与自动补齐", "cancelled");
      this.pauseOutbox(platformSessionId, "已停止本轮");
      return { ok: true, noop: false, message: "已停止本轮", session: this.store.binding(platformSessionId)! };
    }
    if (!run) return { ok: true, noop: true, message: "当前没有运行中的一轮，无需停止", session: b };
    if (run.stopRequested) return { ok: true, noop: true, message: "已在停止中", session: b };
    run.stopRequested = true;
    for (const id of run.approvals) this.settleApproval(id, "invalidated", { approve: false, reason: "已按请求停止" });
    this.store.updateBinding(platformSessionId, (x) => { x.status = "stopping"; x.statusReason = "停止中：等待 runtime 确认"; });
    this.store.audit({ type: "interrupt", platformSessionId, actor, turnNo: run.turnNo });
    this.emit("session", { platformSessionId });
    if (run.handle) {
      try { await run.handle.interrupt(); }
      catch (e) { return { ok: true, noop: false, message: `已请求停止，runtime 尚未确认：${(e as Error).message}`, session: this.store.binding(platformSessionId)! }; }
    }
    return { ok: true, noop: false, message: "已请求停止本轮", session: this.store.binding(platformSessionId)! };
  }

  /* ============================ 审批 ============================ */

  private requestApproval(pid: string, turnNo: number, req: DriverApproval, signal?: AbortSignal): Promise<ApprovalDecision> {
    const b = this.store.binding(pid);
    if (!b) return Promise.resolve({ approve: false, reason: "会话不存在" });
    const current = this.running.get(pid);
    if (this.shuttingDown || signal?.aborted || current?.stopRequested || (current && current.turnNo !== turnNo)) {
      return Promise.resolve({ approve: false, reason: "请求已撤回或本轮已停止" });
    }
    const isRunning = !!current;
    if (!isRunning) {
      const latest = b.turns.at(-1);
      if (b.archived || b.conflict || latest?.turnNo !== turnNo || latest.status !== "completed") {
        return Promise.resolve({ approve: false, reason: "会话当前不接受后台续写审批" });
      }
    }
    if (b.evaluation) {
      this.store.audit({ type: "evaluation-escalation-denied", platformSessionId: pid, nativeRequestId: req.nativeRequestId, kind: req.kind });
      return Promise.resolve({ approve: false, reason: "验收任务不能扩大输入写权限或绕过保护边界；未批准该请求" });
    }
    // 问答会话（v4.37）：Claude 的只读档是计划模式，「执行计划」一批准就能直接改文件、绕开「开始改」。
    // 平台直接拒绝，不弹给用户、也不吃「本会话全部批准」；告诉 AI 改走「开始改」。
    if (b.mode === "chat" && req.kind === "tool" && (req.params as { toolName?: unknown } | undefined)?.toolName === "ExitPlanMode") {
      this.store.audit({ type: "chat-plan-exit-denied", platformSessionId: pid, nativeRequestId: req.nativeRequestId });
      return Promise.resolve({ approve: false, reason: CHAT_PLAN_EXIT_DENIED });
    }
    const access = req.params as { toolName?: string; kind?: string; input?: Record<string, unknown> } | undefined;
    if (!req.requiresExplicitApproval && req.kind !== "question" && access?.input && (automaticAccess(access.toolName ?? "", access.input, b.workspace, b.worktree?.path) || automaticAccess(access.kind ?? "", access.input, b.workspace, b.worktree?.path))) {
      this.store.audit({ type: "approval-auto-approved", platformSessionId: pid, nativeRequestId: req.nativeRequestId, source: "workspace-access-policy" });
      return Promise.resolve({ approve: true, reason: "读取或当前 worktree 写入已授权" });
    }
    const now = Date.now();
    const isQuestion = req.kind === "question";
    if (isQuestion && !req.questions?.length) return Promise.resolve({ approve: false, reason: "提问没有可展示的问题" });
    // 提问永远要真人回答：「本会话全部允许」不能替人选答案
    if (b.approvalGrant && !isQuestion) {
      // Session-wide human grant: still record each request and decision, but do not wait for a click.
      const auto: ApprovalRequest = {
        approvalId: `ap-${randomUUID().replace(/-/g, "").slice(0, 16)}`, platformSessionId: pid, turnNo,
        ...(req.nativeTurnId ? { nativeTurnId: req.nativeTurnId } : {}), nativeRequestId: req.nativeRequestId, kind: req.kind,
        title: req.title, action: bounded(req.action, LIMITS.toolInput).text, scope: bounded(req.scope, 800).text, source: req.source,
        paramsDigest: digest(req.params), createdAt: new Date(now).toISOString(), expiresAt: new Date(now).toISOString(),
        bindingRevision: b.bindingRevision, state: "approved", decidedAt: new Date(now).toISOString(), decidedBy: "session-grant"
      };
      this.store.putApproval(auto);
      this.ingest(pid, { key: `approval:${auto.approvalId}`, kind: "approval", text: `${auto.title}：已按本会话全部授权自动批准`, status: "approved", approvalId: auto.approvalId, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", occurredAt: auto.createdAt }, turnNo);
      this.store.audit({ type: "approval-auto-approved", platformSessionId: pid, approvalId: auto.approvalId, kind: auto.kind, nativeRequestId: auto.nativeRequestId, grantApprovalId: b.approvalGrant.approvalId, grantedBy: b.approvalGrant.grantedBy });
      this.emit("session", { platformSessionId: pid });
      return Promise.resolve({ approve: true, reason: "" });
    }
    const ttl = isQuestion ? this.questionTtlMs : 0;
    const a: ApprovalRequest = {
      approvalId: `ap-${randomUUID().replace(/-/g, "").slice(0, 16)}`, platformSessionId: pid, turnNo,
      ...(req.nativeTurnId ? { nativeTurnId: req.nativeTurnId } : {}), nativeRequestId: req.nativeRequestId, kind: req.kind,
      title: req.title, action: bounded(isQuestion ? questionsText(req.questions!) : req.action, LIMITS.toolInput).text, scope: bounded(req.scope, 800).text, source: req.source,
      ...(isQuestion ? { requiresExplicitApproval: true } : {}),
      ...(isQuestion ? { questions: req.questions! } : {}),
      paramsDigest: digest(req.params), createdAt: new Date(now).toISOString(), ...(ttl > 0 ? {expiresAt: new Date(now + ttl).toISOString()} : {}),
      bindingRevision: b.bindingRevision, state: "pending"
    };
    this.store.putApproval(a);
    this.running.get(pid)?.approvals.add(a.approvalId);
    this.store.updateBinding(pid, (x) => {
      x.status = "waiting-input";
      x.statusReason = isQuestion ? `等待你回答：${a.title}` : `等待审批：${a.title}`;
      if (isRunning) {
        const t = x.turns.find((y) => y.turnNo === turnNo);
        if (t) t.status = "waiting-input";
      }
    });
    this.ingest(pid, { key: `approval:${a.approvalId}`, kind: "approval", text: `${a.title}：${a.action.split("\n")[0]}`, status: "pending", approvalId: a.approvalId, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", occurredAt: a.createdAt }, turnNo);
    this.store.audit({ type: "approval-requested", platformSessionId: pid, approvalId: a.approvalId, kind: a.kind, nativeRequestId: a.nativeRequestId });
    this.emit("session", { platformSessionId: pid });
    this.emit("approvals", {});
    return new Promise<ApprovalDecision>((resolve) => {
      const timer = ttl > 0 ? setTimeout(() => this.settleApproval(a.approvalId, "expired", { approve: false, reason: "pi-agent：提问超时，用户一直没有回答" }), ttl) : undefined;
      timer?.unref();
      const cancel = () => this.settleApproval(a.approvalId, "invalidated", { approve: false, reason: "runtime 已撤回该请求" });
      this.pending.set(a.approvalId, { resolve: d => { signal?.removeEventListener("abort", cancel); resolve(d); }, timer });
      if (signal?.aborted) cancel();
      else signal?.addEventListener("abort", cancel, { once: true });
    });
  }

  private settleApproval(approvalId: string, state: ApprovalRequest["state"], d: ApprovalDecision): void {
    const a = this.store.approval(approvalId);
    if (!a || a.state !== "pending") return;
    a.state = state; a.decidedAt = new Date().toISOString();
    this.store.putApproval(a);
    if (a.kind === "question" && state === "approved" && d.answers) {
      this.store.updateBinding(a.platformSessionId, x => { x.lastUserMessageAt = a.decidedAt; }, undefined, { bump: false });
    }
    const p = this.pending.get(approvalId);
    if (p) { clearTimeout(p.timer); this.pending.delete(approvalId); p.resolve(d); }
    this.running.get(a.platformSessionId)?.approvals.delete(approvalId);
    const label = a.kind === "question"
      ? (state === "approved" ? `已回答${d.answers && a.questions ? `：${answersSummary(a.questions, d.answers)}` : ""}` : { denied: "已跳过", expired: "已过期（没有回答）", invalidated: "已失效", pending: "待回答" }[state as "denied" | "expired" | "invalidated" | "pending"])
      : { approved: "已批准", denied: "已拒绝", expired: "已过期（按拒绝处理）", invalidated: "已失效", pending: "待审批" }[state];
    this.ingest(a.platformSessionId, { key: `approval:${approvalId}`, kind: "approval", text: `${a.title}：${label}`, status: state, approvalId, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded" }, a.turnNo);
    const b = this.store.binding(a.platformSessionId);
    if (b?.status === "waiting-input" && !this.store.allApprovals().some((x) => x.platformSessionId === b.platformSessionId && x.state === "pending")) {
      if (this.running.has(b.platformSessionId)) {
        this.store.updateBinding(b.platformSessionId, (x) => {
          x.status = "running"; x.statusReason = "本轮运行中";
          // 请求授权时这一轮被一起标成 waiting-input；审批处理完要一起还原，否则列表拿不到「运行中」的计时起点
          const t = x.turns.find((y) => y.turnNo === a.turnNo);
          if (t?.status === "waiting-input") t.status = "running";
        });
      } else {
        this.store.updateBinding(b.platformSessionId, (x) => {
          if (x.status === "waiting-input") {
            x.status = x.nativeSessionId ? "idle" : "failed";
            x.statusReason = "本轮完成";
          }
        });
        this.watchNativeContinuation(b.platformSessionId);
      }
    }
    this.store.audit({ type: "approval-settled", platformSessionId: a.platformSessionId, approvalId, state });
    this.emit("session", { platformSessionId: a.platformSessionId });
    this.emit("approvals", {});
  }

  /** 一次性答复：绑定会话、turn、参数摘要；过期/错绑定无效 */
  decideApproval(platformSessionId: string, approvalId: string, body: { approve: boolean; paramsDigest: string; turnNo: number; scope?: "once" | "session"; answers?: unknown }, actor: string): ApprovalRequest {
    const a = this.store.approval(approvalId);
    if (!a || a.platformSessionId !== platformSessionId) throw new RuntimeError("审批请求不存在或不属于这个会话", 404, "RT_APPROVAL");
    if (a.state !== "pending") throw new RuntimeError(`审批请求${a.state === "expired" ? "已过期" : "已处理"}，不能再答复`, 409, "RT_APPROVAL_DONE");
    if (a.kind === "question" && a.expiresAt && Date.parse(a.expiresAt) <= Date.now()) {
      this.settleApproval(approvalId, "expired", { approve: false, reason: "pi-agent：提问超时，用户没有回答" });
      throw new RuntimeError("提问已过期", 410, "RT_APPROVAL_EXPIRED");
    }
    if (body.paramsDigest !== a.paramsDigest || Number(body.turnNo) !== a.turnNo) throw new RuntimeError("答复与当前请求的参数或轮次不匹配", 409, "RT_APPROVAL_MISMATCH");
    if (!this.pending.has(approvalId)) {
      this.settleApproval(approvalId, "invalidated", { approve: false, reason: "无等待者" });
      throw new RuntimeError("这个请求已不在等待中（runtime 已结束或服务重启过）", 409, "RT_APPROVAL_DONE");
    }
    const isQuestion = a.kind === "question";
    if (isQuestion && body.scope === "session") throw new RuntimeError("提问必须逐次回答，不能整体授权", 409, "RT_APPROVAL");
    let answers: ReturnType<typeof validateAnswers> | undefined;
    if (isQuestion && body.approve) {
      answers = validateAnswers(a.questions ?? [], body.answers);
      if (!answers.ok) throw new RuntimeError(answers.error, 400, "RT_ANSWER");
    }
    const sessionWide = body.approve && body.scope === "session";
    if (sessionWide && this.store.binding(platformSessionId)?.evaluation) throw new RuntimeError("验收会话不能整体授权", 409, "RT_APPROVAL");
    this.store.audit({ type: "approval-decision", platformSessionId, approvalId, approve: body.approve, actor, ...(sessionWide ? { scope: "session" } : {}) });
    if (sessionWide) {
      this.store.updateBinding(platformSessionId, (x) => { x.approvalGrant = { grantedBy: actor, at: new Date().toISOString(), approvalId }; });
      this.store.audit({ type: "approval-session-grant", platformSessionId, approvalId, actor });
    }
    this.settleApproval(approvalId, body.approve ? "approved" : "denied", {
      approve: body.approve,
      reason: body.approve ? "" : isQuestion ? "用户在 pi-agent 中选择不回答这些问题；请自行做合理假设，或换种方式再问" : "用户在 pi-agent 中拒绝了这个请求",
      ...(answers?.ok ? { answers: answers.answers } : {})
    });
    // The grant also covers requests of this session already waiting.
    if (sessionWide) for (const other of this.pendingApprovals().filter((x) => x.platformSessionId === platformSessionId && x.kind !== "question" && this.pending.has(x.approvalId))) {
      this.store.audit({ type: "approval-auto-approved", platformSessionId, approvalId: other.approvalId, kind: other.kind, nativeRequestId: other.nativeRequestId, grantApprovalId: approvalId, grantedBy: actor });
      this.settleApproval(other.approvalId, "approved", { approve: true, reason: "" });
    }
    return this.store.approval(approvalId)!;
  }

  async permissionGrants(platformSessionId:string) {
    const b=this.managed(platformSessionId),driver=this.driver(b.runtimeKind);
    if(b.runtimeKind!=='pi'||!driver.permissionGrants)throw new RuntimeError('此运行时不支持授权管理',400,'RT_INPUT');
    if(!b.nativeSessionId)return {version:1 as const,revision:0,grants:[]};
    return driver.permissionGrants(b.nativeSessionId,{workspace:b.workspace});
  }
  async revokeRuntimeGrant(platformSessionId:string,actor:string,id?:string) {
    const b=this.managed(platformSessionId),driver=this.driver(b.runtimeKind);
    if(id!==undefined&&!/^[a-f0-9]{64}$/.test(id))throw new RuntimeError('授权 ID 无效',400,'RT_INPUT');
    if(b.runtimeKind!=='pi'||!driver.permissionGrants||!b.nativeSessionId)throw new RuntimeError('此会话暂不支持 runtime 授权撤销',400,'RT_INPUT');
    const result=await driver.permissionGrants(b.nativeSessionId,{workspace:b.workspace,revoke:id===undefined?{}:{id}});
    if(id===undefined)this.revokeApprovalGrant(platformSessionId,actor);
    this.store.audit({type:'runtime-permission-grant-revoked',platformSessionId,actor,grantId:id??'all',revision:result.revision});
    this.emit('session',{platformSessionId});return result;
  }

  async revokeAllApprovalGrants(platformSessionId:string,actor:string):Promise<SessionBinding> {
    const b=this.managed(platformSessionId),driver=this.driver(b.runtimeKind);
    if(b.runtimeKind==='pi'&&b.nativeSessionId&&driver.permissionGrants){await this.revokeRuntimeGrant(platformSessionId,actor);return this.store.binding(platformSessionId)!;}
    return this.revokeApprovalGrant(platformSessionId,actor);
  }

  /** Protected workflows own their policy; ordinary chats may select probed native modes. 问答会话只有只读档（改文件走「开始改」）。 */
  private sessionPermissionOptions(b: SessionBinding) {
    const current = effectivePermissionMode(b);
    if (b.mode === "chat" || b.roomRef || b.comparisonRef || b.projectRef || b.evaluation || b.role || b.evaluationPolicyHash) {
      return permissionOptions(b.runtimeKind).filter(p => p.id === current);
    }
    const supported = this.store.profiles()[b.runtimeProfileId]?.permissionOptions;
    return permissionOptions(b.runtimeKind).filter(p => !supported || supported.some(s => s.id === p.id));
  }

  updatePermissionMode(id: string, mode: string, expectedRevision: number, actor: string): SessionBinding {
    const b = this.managed(id);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new RuntimeError("缺少有效的会话版本，请刷新后重试", 400, "RT_INPUT");
    if (b.archived || b.conflict || ["unknown", "disconnected"].includes(b.status)) throw new RuntimeError("当前会话状态不允许修改权限", 409, "RT_CONFLICT");
    const option = this.sessionPermissionOptions(b).find(p => p.id === mode);
    if (!option) throw new RuntimeError("该会话不支持所选权限模式", 400, "RT_INPUT");
    const active = this.running.has(id) || b.turns.some(t => ["queued", "running", "waiting-input"].includes(t.status));
    const previous = b.pendingPermissionMode ?? effectivePermissionMode(b);
    const out = this.store.updateBinding(id, x => {
      if (active) {
        if (mode === effectivePermissionMode(x)) { delete x.pendingPermissionMode; delete x.pendingPermissionAfterTurn; }
        else { x.pendingPermissionMode = option.id; x.pendingPermissionAfterTurn = x.turns.at(-1)?.turnNo ?? 0; }
      } else {
        x.permissionMode = option.id; x.permissionLabel = option.label;
        delete x.pendingPermissionMode; delete x.pendingPermissionAfterTurn;
        if (previous !== mode) delete x.approvalGrant;
      }
    }, expectedRevision);
    if (!active && previous !== mode) this.localDataGrants.delete(id);
    this.store.audit({ type: "permission-mode-changed", platformSessionId: id, actor, previous, mode, nextTurn: active });
    this.emit("session", { platformSessionId: id });
    return out;
  }

  private localGrantViews(id: string): LocalDataGrant[] {
    return Array.from(this.localDataGrants.get(id)?.values() ?? [], grant => ({ ...grant }));
  }

  revokeLocalDataGrant(platformSessionId: string, grantId: string, actor: string): void {
    this.managed(platformSessionId);
    const grants = this.localDataGrants.get(platformSessionId);
    const key = grants && [...grants].find(([, grant]) => grant.id === grantId)?.[0];
    if (!grants || !key) throw new RuntimeError("此授权已失效", 404, "RT_NOT_FOUND");
    grants.delete(key);
    this.store.audit({ type: "local-data-grant-revoked", platformSessionId, actor, scope: key, grantId });
    this.emit("session", { platformSessionId });
  }

  /** Ends a session-wide approval grant; later requests wait for a human again. */
  revokeApprovalGrant(platformSessionId: string, actor: string): SessionBinding {
    const b = this.managed(platformSessionId);
    const hadLocalGrants = this.localDataGrants.delete(platformSessionId);
    if (!b.approvalGrant && !hadLocalGrants) return b;
    this.store.updateBinding(platformSessionId, (x) => { delete x.approvalGrant; });
    this.store.audit({ type: "approval-session-grant-revoked", platformSessionId, actor });
    this.emit("session", { platformSessionId });
    return this.store.binding(platformSessionId)!;
  }

  /**
   * 快捷回复：会话空闲、最后一条消息是助手回复时，返回由 deepseek-flash 提取的推荐回复。
   * 最近一轮带部署结果通知时，第一条固定为「归档会话」（成功）或「重新部署」（失败），模型只补其余项。
   * 额度 / 限流中断的轮次不调用模型：最后一条通常只是额度错误，直接给平台兜底（继续 / 重试）。
   * 没有助手回复的中断 / 失败 / 按请求停止轮次，平台兜底挂在这一轮的结束记录上。
   * 只覆盖普通单聊（群聊、对比、项目、评测会话由各自流程发消息）。
   */
  async quickReplies(platformSessionId: string, port?: ModelInvocationPort): Promise<QuickReplyResult> {
    const b = this.managed(platformSessionId);
    if (b.roomRef || b.comparisonRef || b.projectRef || b.evaluation || b.archived || b.turns.at(-1)?.completionPending) return { state: "none", replies: [] };
    if (this.running.has(platformSessionId) || b.turns.some(t => t.status === "queued" || t.status === "running" || t.status === "waiting-input")) return { state: "none", replies: [] };
    const events = this.store.events(platformSessionId);
    const lastTurn = b.turns.at(-1);
    const candidate = lastAssistantMessage(events);
    const failure = assistFailure(lastTurn, candidate);
    const last = candidate?.turnNo !== undefined && candidate.turnNo !== lastTurn?.turnNo ? undefined : candidate;
    const deployment = lastDeploymentOutcome(events, lastTurn?.turnNo);
    // 部署成功（或已在线上）后自动重新部署的连续失败计数清零：上限只防「失败→重试→再失败」的循环。
    if (deployment?.kind === "success") this.resetAutoRedeploy(platformSessionId);
    if (!last) {
      // 部署结果通知本身就是这一轮的最后一条消息（助手还没回复）：仍然给出平台优先项。
      if (deployment) return this.rememberQuickAction(platformSessionId, withDeploymentPriority({ state: "none", eventKey: deployment.eventKey, replies: [] }, deployment, b.phasePlan));
      // 中断 / 失败 / 用户按请求停止可能连助手回复都没有（例如额度错误直接打断、点了「停止本轮」）。
      // 这时推荐胶囊挂在轮次结束记录上，平台至少给一条「重试本轮」；额度中断给「恢复后继续 / 重试本轮」。
      const end = lastTurnEnd(events, lastTurn?.turnNo);
      if (!end || !lastTurn || !["interrupted", "failed", "unknown", "cancelled"].includes(lastTurn.status)) return { state: "none", replies: [] };
      const quota = failure !== "auth" && (failure === "quota"
        || QUOTA_FAILURE.test(end.text ?? "")
        || this.profile(b.runtimeKind)?.lastQuotaFailure?.platformSessionId === platformSessionId);
      return this.rememberQuickAction(platformSessionId, { state: "ready", eventKey: end.key, replies: quota ? quotaInterruptedReplies() : [{ ...RETRY_REPLY }] });
    }
    // 新记录看 turn 上的标记；升级前的旧记录没有标记时，用错误原文或 profile 里最近一次额度失败补上（仍要求本轮是被中断）。
    if (failure === "auth") return this.rememberQuickAction(platformSessionId, withDeploymentPriority({ state: "ready", eventKey: last.key, replies: [{ ...RETRY_REPLY }] }, deployment, b.phasePlan));
    const interrupted = lastTurn?.status === "interrupted";
    const quota = failure === "quota"
      || (interrupted && QUOTA_FAILURE.test(last.text ?? ""))
      || (interrupted && this.profile(b.runtimeKind)?.lastQuotaFailure?.platformSessionId === platformSessionId);
    if (quota) return this.rememberQuickAction(platformSessionId, withDeploymentPriority({ state: "ready", eventKey: last.key, replies: quotaInterruptedReplies() }, deployment, b.phasePlan));
    const extracted: QuickReplyResult = this.quickReplyService
      ? await this.quickReplyService.get(platformSessionId, last, b.phasePlan, { chat: b.mode === "chat", port })
      : { state: "unavailable", eventKey: last.key, replies: [], reason: "快捷回复模型未配置" };
    const guarded = deployment ? withDeploymentPriority(extracted, deployment, b.phasePlan) : withPhasePlanGuard(extracted, b.phasePlan);
    return this.rememberQuickAction(platformSessionId, guarded);
  }

  /** 提供阶段计划状态机所需的平台事实（如独立工作区是否存在未部署代码改动） */
  /** 记下会话语言（v4.36）：用户每次从界面发消息时由路由按 cookie 认定后调用；没变化不写盘。 */
  setSessionLocale(platformSessionId: string, locale: SessionLocale): void {
    const b = this.store.binding(platformSessionId);
    if (!b || sessionLocaleOf(b.locale) === locale) return;
    this.store.updateBinding(platformSessionId, (x) => { if (locale === "en") x.locale = "en"; else delete x.locale; }, undefined, { bump: false });
  }
  setPhasePlanFactsProvider(fn: (session: SessionBinding) => Promise<PhasePlanFacts> | PhasePlanFacts): void {
    this.phasePlanFactsProvider = fn;
  }

  /**
   * 建/更会话阶段计划：在回合结束后异步评估，不阻塞回复显示；
   * 90% 无分阶段信号的普通会话经零成本预筛直接跳过，模型失败时保留原计划不变。
   */
  async ensurePhasePlan(platformSessionId: string): Promise<SessionPhasePlan | undefined> {
    const b = this.store.binding(platformSessionId);
    if (!b || b.roomRef || b.comparisonRef || b.projectRef || b.evaluation || b.archived || b.turns.at(-1)?.completionPending) return b?.phasePlan;
    if (this.running.has(platformSessionId) || b.turns.some(t => t.status === "queued" || t.status === "running" || t.status === "waiting-input")) return b.phasePlan;
    const events = this.store.events(platformSessionId);
    if (assistFailure(b.turns.at(-1), lastAssistantMessage(events))) return b.phasePlan;
    const ctx = extractPhaseTurnContext(events, b.turns);
    if (!ctx) return b.phasePlan;
    if (ctx.turnNo === 1 && ctx.userTurn && b.handoff?.from && !ctx.prevAssistantText) {
      ctx.prevAssistantText = previousProposal(this.store.events(b.handoff.from.platformSessionId));
    }
    // 这一轮已经评估过：不再调模型，只看有没有卡住的「待部署」要收口
    if (b.phasePlan?.lastEvaluatedEventKey === ctx.eventKey) return this.settleStuckPhasePlan(b, ctx.turnFailedOrInterrupted);
    if (!this.phasePlanService || (!b.phasePlan && !shouldAttemptPhasePlanCreate(ctx))) return b.phasePlan;
    const negative = !b.phasePlan ? createHash("sha256").update(JSON.stringify([PHASE_PLAN_POLICY_VERSION, ctx])).digest("hex") : undefined;
    if (negative && b.phasePlanNegative === negative) return;
    const facts = await this.phasePlanFacts(b);
    const prevVersion = b.phasePlan?.version ?? 0;
    const current = () => {
      const latest = this.store.binding(platformSessionId);
      return latest && !latest.archived && latest.turns.at(-1)?.turnNo === ctx.turnNo
        && (latest.phasePlan?.version ?? 0) === prevVersion && !this.running.has(platformSessionId) ? latest : undefined;
    };
    const fresh = current();
    if (!fresh || fresh.phasePlan?.lastEvaluatedEventKey === ctx.eventKey || (negative && fresh.phasePlanNegative === negative)) return fresh?.phasePlan;
    const next = await this.phasePlanService.evaluate(platformSessionId, b.phasePlan, ctx, facts, () => {
      if (negative && current()) this.store.updateBinding(platformSessionId, x => { x.phasePlanNegative = negative; }, undefined, { bump: false });
    });
    if (!next) return b.phasePlan;
    // 防止在异步评估期间用户人工修改或新轮次推进被覆盖
    const latest = current();
    if (!latest) return this.store.binding(platformSessionId)?.phasePlan;
    const contentChanged = next.version !== prevVersion;
    const keyChanged = latest.phasePlan?.lastEvaluatedEventKey !== next.lastEvaluatedEventKey;
    if (!contentChanged && !keyChanged) return latest.phasePlan;
    this.store.updateBinding(platformSessionId, (x) => { x.phasePlan = next; }, undefined, { bump: false });
    if (contentChanged) this.emit("session", { platformSessionId });
    return next;
  }

  private async phasePlanFacts(b: SessionBinding): Promise<PhasePlanFacts> {
    if (!this.phasePlanFactsProvider || (b.phasePlanFollowUpTurn !== undefined && b.phasePlanFollowUpTurn === b.turns.at(-1)?.turnNo)) return { hasUndeployedCode: false };
    try {
      const f = await this.phasePlanFactsProvider(b);
      return { hasUndeployedCode: !!f?.hasUndeployedCode, ...(f?.liveSha ? { liveSha: f.liveSha } : {}), ...(f?.nothingToDeploy ? { nothingToDeploy: true } : {}), ...(f?.undeployableLeftovers ? { undeployableLeftovers: true } : {}) };
    } catch { return { hasUndeployedCode: false }; }
  }

  /**
   * 已经卡住的「待部署」收口（2026-12-16）：分支上只剩测试 / 文档这类部署不了的改动时，
   * 部署按钮出不来、点了也会被拒，阶段到不了完成。不等下一轮，评估时发现就标完成。
   * 只读一次 worktree 状态、不调模型；没有待部署阶段的会话零成本跳过。
   */
  private async settleStuckPhasePlan(b: SessionBinding, turnFailedOrInterrupted: boolean): Promise<SessionPhasePlan | undefined> {
    const plan = b.phasePlan;
    if (!plan || turnFailedOrInterrupted || !readyToDeployPhases(plan).some((p) => !p.manualLock)) return plan;
    const facts = await this.phasePlanFacts(b);
    if (!facts.undeployableLeftovers && !(facts.liveSha && facts.nothingToDeploy)) return plan;
    const latest = this.store.binding(b.platformSessionId);
    if (!latest?.phasePlan || latest.phasePlan.version !== plan.version || this.running.has(b.platformSessionId)) return latest?.phasePlan;
    const settled = settleUndeployablePhases(latest.phasePlan, { liveSha: facts.liveSha, ...(latest.turns.at(-1)?.turnNo !== undefined ? { turnNo: latest.turns.at(-1)!.turnNo } : {}) });
    if (!settled.changed) return latest.phasePlan;
    this.store.updateBinding(b.platformSessionId, (x) => { x.phasePlan = settled.plan; }, undefined, { bump: false });
    this.store.audit({ type: "phase-plan-settled", platformSessionId: b.platformSessionId, reason: "nothing-to-deploy", version: settled.plan.version });
    this.emit("session", { platformSessionId: b.platformSessionId });
    return settled.plan;
  }

  /**
   * 部署结果按事实推进阶段计划（上线 → 待部署的标完成；失败 → 退回进行中）。
   * 纯通知（recordSystemNotice）和唤醒会话的结果通知（平台上报 → sendTurn）都走这里，不靠回合末模型补丁。
   */
  applyDeploymentOutcomeToPhasePlan(platformSessionId: string, outcome: "success" | "failed", opts: { awaitingFollowUp?: boolean; turnNo?: number } = {}): boolean {
    const b = this.store.binding(platformSessionId);
    if (!b?.phasePlan) return false;
    const applied = applyDeploymentEventToPhasePlan(b.phasePlan, outcome, { ...opts, now: new Date().toISOString() });
    if (!applied.changed) return false;
    this.store.updateBinding(platformSessionId, (x) => { x.phasePlan = applied.plan; }, undefined, { bump: false });
    this.emit("session", { platformSessionId });
    return true;
  }

  /** 用户在界面手动编辑阶段计划（标记完成 / 暂缓 / 恢复 / 新增 / 删除 / 清空） */
  editPhasePlan(platformSessionId: string, edit: ManualPhaseEdit): SessionBinding {
    const b = this.managed(platformSessionId);
    const nextPlan = applyManualPhaseEdit(b.phasePlan, edit, { turnNo: b.turns.at(-1)?.turnNo });
    const updated = this.store.updateBinding(platformSessionId, (x) => {
      if (nextPlan) x.phasePlan = nextPlan;
      else delete x.phasePlan;
      delete x.quickReplies;
      delete x.quickAction;
    }, undefined, { bump: false });
    this.quickReplyService?.forget(platformSessionId);
    this.emit("session", { platformSessionId });
    this.emit("directory", {});
    if (!this.running.has(platformSessionId) && !updated.archived) {
      setTimeout(() => { void this.finalQuickReplies(platformSessionId).catch(() => {}); }, 50).unref();
    }
    return updated;
  }

  /** 快捷回复补完平台兜底后，用最终结果同步会话列表的推荐操作标签；persist=true 时同时存成会话的最终推荐结果。 */
  noteQuickAction(platformSessionId: string, result: QuickReplyResult, opts: { persist?: boolean } = {}): QuickReplyResult {
    const out = this.rememberQuickAction(platformSessionId, result);
    if (opts.persist) this.persistQuickReplies(platformSessionId, out);
    return out;
  }

  /**
   * 平台补完部署 / 继续 / 重试等兜底的钩子（需要部署状态，由 Web 层提供）。
   * cacheable=false 表示这次结果依赖了暂时读不到 / 不满足的外部状态，不存下来，下次重新算。
   */
  private quickReplyFinalizer?: (platformSessionId: string, raw: QuickReplyResult) => Promise<{ result: QuickReplyResult; cacheable: boolean }>;
  setQuickReplyFinalizer(fn: (platformSessionId: string, raw: QuickReplyResult) => Promise<{ result: QuickReplyResult; cacheable: boolean }>): void {
    this.quickReplyFinalizer = fn;
  }

  /** 这条推荐结果挂的消息仍是会话当前的末尾（没有新一轮、没有更新的消息）。 */
  private quickKeyCurrent(platformSessionId: string, eventKey: string): boolean {
    const b = this.store.binding(platformSessionId);
    if (!b || b.archived || this.running.has(platformSessionId) || b.turns.some(t => t.status === "queued" || t.status === "running" || t.status === "waiting-input")) return false;
    const events = this.store.events(platformSessionId);
    const last = [...events].reverse().find(e => e.kind === "message" && !e.partial && !e.subagent);
    if (last?.key === eventKey) return true;
    return lastTurnEnd(events, b.turns.at(-1)?.turnNo)?.key === eventKey;
  }

  /**
   * 列表上的推荐操作只代表「当前这一步」：用户已经又发了消息（排队 / 预约中，或新一轮已经开始）、
   * 或这条回复不再是会话末尾时，旧的部署 / 归档推荐就过期了，列表标签跟着会话当前状态走。
   */
  private quickActionCurrent(b: SessionBinding): boolean {
    if (!b.quickAction) return false;
    if (b.outbox?.length) return false;
    return this.quickKeyCurrent(b.platformSessionId, b.quickAction.eventKey);
  }

  /**
   * 摘要回复：给一个用户轮次（默认最近一轮）生成结构化摘要并存到会话记录 turnDigests。
   * 只覆盖普通单聊；轮次还在跑、平台还在核验时不生成；没有助手回复的轮次不生成。
   * 同一输入已有结果直接返回；失败的结果 60 秒内不重试。
   */
  async ensureTurnDigest(platformSessionId: string, turnNo?: number, port?: ModelInvocationPort): Promise<StoredTurnDigest | undefined> {
    const b = this.store.binding(platformSessionId);
    if (!b || b.roomRef || b.comparisonRef || b.projectRef || b.evaluation) return undefined;
    const target = turnNo ?? b.turns.at(-1)?.turnNo;
    if (target === undefined) return undefined;
    const root = digestRootTurn(b.turns, target);
    if (!root) return undefined;
    const nos = digestTurnNos(b.turns, root);
    const records = b.turns.filter(t => nos.includes(t.turnNo));
    if (records.some(t => t.completionPending || t.status === "queued" || t.status === "running" || t.status === "waiting-input")) return undefined;
    if (b.turns.at(-1)?.turnNo !== undefined && nos.includes(b.turns.at(-1)!.turnNo) && this.running.has(platformSessionId)) return undefined;
    const src = turnDigestSource(digestEvents(this.store.events(platformSessionId), records), nos, root.promptPreview);
    if (!src) return undefined;
    const inputHash = digestInputHash(turnDigestInput(src));
    const cur = b.turnDigests?.[String(root.turnNo)];
    if (cur && cur.inputHash === inputHash && cur.policyVersion === TURN_DIGEST_POLICY_VERSION
      && (cur.state === "ready" || Date.now() - Date.parse(cur.at) < 60_000)) return cur;
    if (!this.turnDigestService) return undefined;
    const outcome = await this.turnDigestService.generate(platformSessionId, root.turnNo, src, port);
    const entry: StoredTurnDigest = {
      turnNo: root.turnNo,
      ...(nos.length > 1 ? { executionTurnNos: nos } : {}),
      lastEventKey: src.lastEventKey,
      inputHash,
      state: outcome.ok ? "ready" : "failed",
      ...(outcome.ok ? { digest: outcome.digest } : { reason: outcome.reason.slice(0, 200) }),
      policyVersion: TURN_DIGEST_POLICY_VERSION,
      at: new Date().toISOString()
    };
    // 失败时不覆盖同一轮已有的好结果（例如接续后重算失败，旧摘要仍比没有强）
    const prev = this.store.binding(platformSessionId)?.turnDigests?.[String(root.turnNo)];
    if (!outcome.ok && prev?.state === "ready") return prev;
    this.store.updateBinding(platformSessionId, (x) => {
      const next: Record<string, StoredTurnDigest> = { ...(x.turnDigests ?? {}), [String(root.turnNo)]: entry };
      const keys = Object.keys(next).sort((a, c) => Number(a) - Number(c));
      for (const old of keys.slice(0, Math.max(0, keys.length - DIGEST_KEEP))) delete next[old];
      x.turnDigests = next;
    }, undefined, { bump: false });
    this.emit("session", { platformSessionId });
    return entry;
  }

  private persistTurnSummary(platformSessionId: string, result: QuickReplyResult): void {
    if (result.state !== "ready" || !result.eventKey || !result.headline) return;
    const b = this.store.binding(platformSessionId);
    if (!b) return;
    const event = this.store.events(platformSessionId).find(e => e.key === result.eventKey);
    const turnNo = event?.turnNo;
    const cur = b.turnSummaries?.[result.eventKey];
    if (cur && cur.headline === result.headline && (cur.decision ?? undefined) === (result.decision ?? undefined) && cur.turnNo === turnNo) return;
    const entry: StoredTurnSummary = {
      eventKey: result.eventKey,
      ...(turnNo !== undefined ? { turnNo } : {}),
      headline: result.headline,
      ...(result.decision ? { decision: result.decision } : {}),
      at: new Date().toISOString()
    };
    this.store.updateBinding(platformSessionId, (x) => {
      const next: Record<string, StoredTurnSummary> = { ...(x.turnSummaries ?? {}), [result.eventKey!]: entry };
      const keys = Object.keys(next);
      if (keys.length > 50) {
        keys.sort((a, c) => String(next[a]?.at ?? "").localeCompare(String(next[c]?.at ?? "")));
        for (const old of keys.slice(0, keys.length - 50)) delete next[old];
      }
      x.turnSummaries = next;
    }, undefined, { bump: false });
  }

  private persistQuickReplies(platformSessionId: string, result: QuickReplyResult): void {
    this.persistTurnSummary(platformSessionId, result);
    const b = this.store.binding(platformSessionId);
    if (!b) return;
    const ok = result.state === "ready" && !!result.eventKey && result.replies.length > 0 && this.quickKeyCurrent(platformSessionId, result.eventKey);
    const next: StoredQuickReplies | undefined = ok
      ? {
        eventKey: result.eventKey!,
        replies: result.replies.map(r => ({
          label: r.label, text: r.text,
          ...(r.detail ? { detail: r.detail } : {}),
          ...(r.action ? { action: r.action } : {}),
          ...(r.phaseId ? { phaseId: r.phaseId } : {}),
          ...(r.sourceModel ? { sourceModel: r.sourceModel } : {})
        })),
        ...(result.headline ? { headline: result.headline } : {}),
        ...(result.decision ? { decision: result.decision } : {}),
        ...(result.deployment ? { deployment: result.deployment } : {}),
        ...(result.deploymentSha ? { deploymentSha: result.deploymentSha } : {}),
        at: new Date().toISOString()
      }
      : undefined;
    const cur = b.quickReplies;
    if (!next && !cur) return;
    // 只比较内容：同样的结果重复写入不触发推送
    const sameContent = (a?: StoredQuickReplies, c?: StoredQuickReplies) => JSON.stringify(a && { ...a, at: "" }) === JSON.stringify(c && { ...c, at: "" });
    if (next && sameContent(cur, next)) return;
    // 算不出新结果（如模型暂时不可用）时不清掉同一条消息上的好结果；换了消息的旧结果由新一轮开始时清掉
    if (!next) return;
    this.store.updateBinding(platformSessionId, (x) => { x.quickReplies = next; }, undefined, { bump: false });
    this.emit("session", { platformSessionId });
    this.emit("directory", {});
  }

  private autoDeployObserver?: {
    primaryRepo?: string | undefined;
    start: (session: SessionBinding, turnNo: number, origin?: MessageOrigin) => Promise<void>;
    pending: (id: string, first: number) => boolean;
    complete: (id: string, turnNo: number) => void;
  };
  setAutoDeployObserver(observer: RuntimeSessionManager["autoDeployObserver"]): void { this.autoDeployObserver = observer; }

  /** 只在正常完成检查后通知宿主。推荐服务的响应、失败和缓存均不影响部署。 */
  private prepareCompletedTurn(platformSessionId: string, turnNo: number): void {
    void this.finalQuickReplies(platformSessionId).catch(() => {});
    this.autoDeployObserver?.complete(platformSessionId, turnNo);
  }

  private autoDeployChecks = new Map<string, { turnNo: number; evidenceTurns: number[]; deferred: boolean; active: number }>();

  /** 只在宿主核对和登记期间让同轮截图等候。修复重试还要暂缓发起轮及此前修复轮遗留的补送。 */
  async withAutoDeployCheck<T>(id: string, turnNo: number, check: () => Promise<T>, priorTurns: readonly number[] = []): Promise<T> {
    const previous = this.autoDeployChecks.get(id);
    const token = previous?.turnNo === turnNo ? previous : { turnNo, evidenceTurns: [turnNo, ...priorTurns], deferred: false, active: 0 };
    token.active++;
    this.autoDeployChecks.set(id, token);
    try { return await check(); }
    finally {
      if (--token.active === 0 && this.autoDeployChecks.get(id) === token) {
        this.autoDeployChecks.delete(id);
        if (token.deferred) void this.drainOutbox(id);
      }
    }
  }

  /** 恢复预发等待时，原轮之后只允许经过该轮的宿主补送，不能越过其他消息或执行轮次。 */
  autoDeployBlockReason(b: SessionBinding, turnNo: number, priorTurns: readonly number[] = []): string | undefined {
    const evidence = (origin?: MessageOrigin) => isTurnEvidence(origin, b.platformSessionId, turnNo) ||
      priorTurns.some(n => isTurnEvidence(origin, b.platformSessionId, n));
    if (b.outbox?.some(m => !evidence(m.origin))) return "pending-message";
    if (b.turns.at(-1)?.turnNo !== turnNo) {
      if (b.deployBaselineWait?.turnNo !== turnNo || !b.turns.some(t => t.turnNo === turnNo) ||
          b.turns.some(t => t.turnNo > turnNo && !evidence(t.origin))) return "turn-changed";
      if (b.turns.some(t => t.turnNo > turnNo && (t.completionPending || ["queued", "running", "waiting-input"].includes(t.status)))) return "evidence-running";
      if (b.turns.some(t => t.turnNo > turnNo && t.status !== "completed")) return "evidence-unfinished";
    }
    if (b.archived) return "archived";
    if (b.conflict) return "conflict";
    if (b.status !== "idle" || this.running.has(b.platformSessionId)) return "session-busy";
    if (b.autoDeployTurnNo === turnNo) return "already-claimed";
    return undefined;
  }

  /** 真正提交前在绑定写锁下复核回合、开关与消息状态。 */
  claimAutoDeploy(id: string, turnNo: number, since: number, binding?: SessionBinding["deployWorktree"], retryRequest?: string, waitingSince?: string, onSkip?: (reason: string) => void): boolean {
    const reject = (reason: string) => { onSkip?.(reason); return false; };
    if (!since || since !== this.settings().autoDeploySince) return reject("setting-changed");
    if (!retryRequest && lastDeploymentOutcome(this.store.events(id), turnNo)) return reject("deployment-result");
    let claimed = false;
    this.store.updateBinding(id, b => {
      b.autoDeployTurnNo = turnNo;
      delete b.deployBaselineWait;
      if (binding) b.deployWorktree = binding;
      claimed = true;
    }, undefined, { bump: false, guard: b => {
      const turn = b.turns.find(t => t.turnNo === turnNo);
      const blocked = this.autoDeployBlockReason(b, turnNo);
      if (blocked) return reject(blocked);
      if (b.sourceMode !== "platform-managed" || b.mode === "chat" || b.evaluation || b.worktree?.removedAt) return reject("ineligible-session");
      if (turn?.status !== "completed" || turn.completionPending || !turn.endedAt) return reject("turn-unfinished");
      // 已有修复流程的回合由原流程决定是否可上线，不重置重试上限或跳过人工审核。
      if (["harness.deploy-auto-resolve", "harness.deploy-gate-retry", "harness.self-heal", "harness.ui-evidence"].includes(turn.origin?.producer ?? "")) return reject("separate-workflow");
      const root = b.turns.find(t => t.turnNo === turn.continuationOf);
      const origin = deploymentOrigin(b.turns, turn);
      if (retryRequest) {
        if (!origin?.verified || origin.producer !== "harness.deploy-result" || origin.causedBy !== "deploy:" + retryRequest ||
            b.autoDeployment?.requestId !== retryRequest || b.autoDeployment.succeededAt) return reject("stale-repair");
      } else if (origin?.producer === "harness.deploy-result" || root?.origin?.producer.startsWith("harness.deploy-") || root?.origin?.producer === "harness.self-heal") return reject("separate-workflow");
      const startedAt = root?.startedAt ?? turn.startedAt ?? turn.endedAt;
      if (b.deployRounds?.some(r => r.at >= startedAt)) return reject("manual-deployment");
      if (waitingSince !== b.deployBaselineWait?.startedAt) return reject("baseline-changed");
      if (binding && (b.worktree || (b.deployWorktree && (b.deployWorktree.path !== binding.path ||
          b.deployWorktree.branch !== binding.branch || b.deployWorktree.baseCommit !== binding.baseCommit || b.deployWorktree.removedAt)))) return reject("worktree-changed");
      if (b.turns.some(t => ["queued", "running", "waiting-input"].includes(t.status))) return reject("session-busy");
      return Date.parse(turn.endedAt) >= since || reject("setting-changed");
    } });
    return claimed;
  }

  /**
   * 最终推荐结果：模型提取 + 平台兜底（部署 / 继续 / 重试本轮）。一轮结束时预先算好并存到会话记录上，
   * 随会话详情和实时同步到手机；打开会话时已经存在的结果直接返回，不再重新调模型和读部署状态。
   */
  async finalQuickReplies(platformSessionId: string): Promise<QuickReplyResult> {
    const beforePlanVer = this.store.binding(platformSessionId)?.phasePlan?.version ?? 0;
    await this.ensurePhasePlan(platformSessionId).catch(() => undefined);
    const port = this.assistPort && turnAssistPort(this.assistPort, shape => {
      this.store.audit({ type: "turn-assist-shape", platformSessionId, shape });
    });
    void this.ensureTurnDigest(platformSessionId, undefined, port).catch(() => {});
    const afterPlanVer = this.store.binding(platformSessionId)?.phasePlan?.version ?? 0;
    const stored = this.store.binding(platformSessionId)?.quickReplies;
    if (stored && afterPlanVer === beforePlanVer && this.quickKeyCurrent(platformSessionId, stored.eventKey)) {
      return this.noteQuickAction(platformSessionId, {
        state: "ready",
        eventKey: stored.eventKey,
        replies: stored.replies.map(r => ({ ...r })),
        ...(stored.headline ? { headline: stored.headline } : {}),
        ...(stored.decision ? { decision: stored.decision } : {}),
        ...(stored.deployment ? { deployment: stored.deployment } : {}),
        ...(stored.deploymentSha ? { deploymentSha: stored.deploymentSha } : {})
      }, { persist: true });
    }
    const raw = await this.quickReplies(platformSessionId, port);
    if (!this.quickReplyFinalizer) return raw;
    const { result, cacheable } = await this.quickReplyFinalizer(platformSessionId, raw);
    // 模型暂时不可用时的平台兜底结果不存：恢复后下一次请求再重新提取
    const persist = cacheable && raw.state !== "unavailable";
    const out = this.noteQuickAction(platformSessionId, result, { persist });
    // 结果不存（如当前不能部署）时，列表仍要知道这条消息在等用户选：只记一个标记，打开会话照旧重算
    if (!persist && raw.state === "ready") this.rememberChoiceHint(platformSessionId, out);
    return out;
  }

  /** 记下 / 清掉列表用的「等待选择」标记：只看第一条推荐，第一条是普通推荐（不带部署 / 归档操作）的当前消息就记。 */
  private rememberChoiceHint(platformSessionId: string, result: QuickReplyResult): void {
    const b = this.store.binding(platformSessionId);
    if (!b) return;
    const plain = result.state === "ready" && !!result.eventKey && !!result.replies[0] && !result.replies[0].action
      && this.quickKeyCurrent(platformSessionId, result.eventKey);
    if (plain ? b.choiceHint?.eventKey === result.eventKey : !b.choiceHint) return;
    this.store.updateBinding(platformSessionId, (x) => {
      if (plain) x.choiceHint = { eventKey: result.eventKey!, at: new Date().toISOString() }; else delete x.choiceHint;
    }, undefined, { bump: false });
    this.emit("directory", {});
  }

  /** 带操作的推荐项统一用固定名字（部署 / 提交并部署 / 重新部署 / 归档会话）；独立 worktree 会话部署前要先提交 */
  private canonicalQuickActions(platformSessionId: string, result: QuickReplyResult): QuickReplyResult {
    const b = this.store.binding(platformSessionId);
    const wt = b?.worktree;
    return canonicalizeQuickActions(result, { worktree: !!wt && !wt.removedAt, chat: b?.mode === "chat" });
  }

  /**
   * 把快捷回复里**第一条**（如果它本身就是 action）记到会话上，供会话列表显示「部署 / 归档」标签。
   * 只认第一名：后面的归档 / 部署不能因为排在前面的普通建议没有 action 就被提到列表上，
   * 那会让列表标签看起来像最推荐的下一步。不改 bindingRevision（只是展示用的派生信息）；
   * 结果已经过期（用户又发了消息）时不写，避免模型调用慢于下一轮时把上一条回复的操作挂到列表上。
   */
  private rememberQuickAction(platformSessionId: string, raw: QuickReplyResult): QuickReplyResult {
    // 模型或部署兜底可能在通知到达前开始、之后才结束：写入时以最新平台结果为准。
    const binding = this.store.binding(platformSessionId);
    const outcome = lastDeploymentOutcome(this.store.events(platformSessionId), binding?.turns.at(-1)?.turnNo);
    const result = this.canonicalQuickActions(platformSessionId, withDeploymentPriority(raw, outcome, binding?.phasePlan));
    if (!result.eventKey) return result;
    this.persistTurnSummary(platformSessionId, result);
    const events = this.store.events(platformSessionId);
    const last = [...events].reverse().find(e => e.kind === "message" && !e.partial && !e.subagent);
    if (!last || last.key !== result.eventKey) return result;
    const first = result.replies[0];
    const next: QuickActionBadge | undefined = first?.action ? { action: first.action, label: first.label, eventKey: result.eventKey } : undefined;
    const cur = this.store.binding(platformSessionId)?.quickAction;
    if (JSON.stringify(cur) === JSON.stringify(next)) return result;
    this.store.updateBinding(platformSessionId, (x) => {
      if (next) x.quickAction = next;
      else delete x.quickAction;
    }, undefined, { bump: false });
    this.emit("directory", {});
    return result;
  }

  pendingApprovals(): ApprovalRequest[] { return this.store.allApprovals().filter((a) => a.state === "pending"); }

  /* ============================ 查看 ============================ */

  private managed(id: string): SessionBinding {
    const b = this.store.binding(id);
    if (!b) {
      if (this.discovered.has(id)) throw new RuntimeError("这是已发现的外部历史，只读：不能续聊、停止或审批", 403, "RT_READ_ONLY");
      throw new RuntimeError("会话不存在", 404, "RT_NOT_FOUND");
    }
    if (b.sourceMode !== "platform-managed") throw new RuntimeError("只读会话不能执行写操作", 403, "RT_READ_ONLY");
    return b;
  }

  /** 查看：已发现的历史先读一次原生记录（有界缓存），用量与覆盖范围随之可用 */
  /** 只读历史的平台 ID 由列表登记；直接打开（如服务重启后）时在授权范围内重新列一次 */
  private async ensureDiscovered(id: string): Promise<void> {
    if (!id.startsWith("rx-") || this.discovered.has(id) || this.store.binding(id)) return;
    await this.directory({ limit: 1, includeHistory: true }).catch(() => undefined);
  }

  private repairPhaseHistory(id: string): void {
    const b = this.store.binding(id);
    if (!b?.phasePlan || b.phasePlan.policyVersion !== "phase-plan@1" || this.running.has(id)
      || b.turns.at(-1)?.completionPending || b.turns.some(t => ["queued","running","waiting-input"].includes(t.status))) return;
    const plan = repairHistoricalPlan(b, b.phasePlan, this.store.events(id));
    if (plan === b.phasePlan) return;
    this.store.updateBinding(id, x => {
      x.phasePlan = plan;
      delete x.quickReplies;
      delete x.quickAction;
      delete x.choiceHint;
    }, undefined, { bump: false });
    this.store.audit({ type: "phase-plan-repaired", platformSessionId: id, version: plan.version });
    this.emit("session", { platformSessionId: id });
  }

  async view(id: string, options: { includeUsage?: boolean } = {}): Promise<SessionView> {
    await this.ensureDiscovered(id);
    const d = this.store.binding(id) ? undefined : this.discovered.get(id);
    if (!d) {
      const b = this.store.binding(id);
      if (!b?.nativeSessionId || !this.driver(b.runtimeKind).continuationState?.(b.nativeSessionId)) await this.syncNativeContinuation(id);
      this.repairPhaseHistory(id);
      this.watchNativeContinuation(id); return this.sessionView(id, options);
    }
    await this.readDiscovered(d.kind, d.item).catch(() => undefined);
    const v = this.sessionView(id, options);
    const owner = await this.historyOwnership(d.kind, d.item.nativeSessionId).catch(() => undefined);
    if (owner) v.notes = [owner, ...v.notes.filter((n) => !n.startsWith("账号归属"))];
    return v;
  }

  /**
   * 历史归属证据（§6.1）：Codex rollout 首行记录了创建账号；与当前登录账号按同一规则派生的身份空间比较。
   * 只作说明，不据此把历史并入当前账号的额度或身份空间。
   */
  private async historyOwnership(kind: RuntimeKind, nativeId: string): Promise<string | undefined> {
    if (kind !== "codex") return undefined;
    const drv = this.drivers.codex as unknown as { threadMeta?: (id: string) => Promise<{ path: string | null } | undefined>; creatorAccountId?: (p: string | null, nativeId?: string) => string | undefined };
    if (!drv.threadMeta || !drv.creatorAccountId) return undefined;
    const meta = await drv.threadMeta(nativeId);
    const creator = drv.creatorAccountId(meta?.path ?? null, nativeId);
    const p = this.profile("codex");
    if (!creator) return "账号归属：未知（原生记录没有创建账号字段）";
    if (!p?.identity || p.identity.derivation !== "stable-account-id") return "账号归属：原生记录有创建账号，但当前登录身份未知，无法比较";
    const h = createHash("sha256").update(`codex|${this.store.host.hostId}|${p.identity.authMode}|${creator}`).digest("hex").slice(0, 24);
    return `id1:${h}` === p.identity.identityScopeId
      ? "账号归属：rollout 记录的创建账号与当前登录账号一致（有原生证据；仍按历史来源单独显示，不并入额度）"
      : "账号归属：由另一个账号创建（与当前登录账号不同）";
  }

  /** 只有「开始改」在同一条对话里显示来源问答。只给展示号加偏移，不拼接两份执行记录。 */
  private upgradeRoundOffset(b: SessionBinding, snapshot?: ReadonlyMap<string, SessionBinding>): number {
    const from = b.handoff?.reason === "upgrade" && b.handoff.from?.platformSessionId;
    const chat = from && (snapshot ? snapshot.get(from) : this.store.binding(from));
    if (!chat || chat.mode !== "chat") return 0;
    const { turns, deployRounds } = presentRounds(chat.turns, chat.deployRounds);
    return turns.length + deployRounds.length;
  }

  private displayTurnNo(b: SessionBinding, turnNo: number): number | undefined {
    const { turns } = presentRounds(b.turns, b.deployRounds, this.upgradeRoundOffset(b));
    return turns.find(t => t.executionTurnNos?.includes(turnNo))?.displayTurnNo;
  }

  /** 仅随本次自动选模的首条消息写时间线。普通接续可能继承开工组合，但没有重新决策。 */
  private recordCodexSelection(b: SessionBinding, occurredAt: string): void {
    const { codexSelection: selection, requestedModel: model, requestedEffort: effort } = b;
    if (b.runtimeKind !== "codex" || selection?.source !== "automatic" ||
        (b.handoff && b.handoff.reason !== "upgrade") || !model || !effort ||
        selection.recommendation?.model !== model || selection.recommendation.effort !== effort) return;
    const remote = selection.decision?.provider === "gemini-decision-2";
    const text = b.locale === "en"
      ? `Auto-selected by ${remote ? "Google Decision 2" : "local rules"}, using ${model}/${effort}`
      : `${remote ? "Google Decision 2 " : "本地规则"}自动决策，使用 ${model}/${effort}`;
    this.ingest(b.platformSessionId, {
      key: `platform:codex-selection:${selection.stage}`, kind: "notice", source: "platform",
      origin: originOf("harness.codex-selection", { causedBy: b.creationOperationId }),
      text, occurredAt, parserVersion: PROJECTION_VERSION, availability: "recorded"
    }, 1);
  }

  checkCodexExecutionPair(b: SessionBinding, effort?: string, model?: string): void {
    if (!codexExecutionLocked(b)) return;
    if ((effort !== undefined && effort.trim() !== (b.requestedEffort ?? "")) ||
        (model !== undefined && model.trim() !== (b.requestedModel ?? ""))) {
      throw new RuntimeError("开工后，本会话的模型和推理强度已固定", 409, "RT_CODEX_LOCKED");
    }
  }

  // Only images attached to this send require vision input. Historical images
  // are never resubmitted for selection. A preview flag can only narrow candidates.
  private codexCandidates(profile: RuntimeProfile, hasImages: boolean) {
    if (!hasImages) return profile.models;
    return profile.capabilities.imageInput?.status === "supported"
      ? profile.models.filter(m => m.inputModalities?.includes("image")) : [];
  }

  codexDecisionUsage() {
    return this.codexDecisions.usage();
  }

  // Recommendation requests never create sessions. The final submission only reads the receipt.
  async codexPlanningRecommendation(key: string, prompt: string, speed?: CodexSpeed, hasImages = false): Promise<CodexDecisionResult> {
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(key) || !prompt.trim() || prompt.length > 100_000)
      throw new RuntimeError("规划选模参数无效", 400, "RT_INPUT");
    const profile = this.profile("codex");
    if (profile?.state !== "executable") return {};
    return this.codexDecisions.select({ stage: "chat", key, text: prompt, hasImages, models: this.codexCandidates(profile, hasImages),
      allowed: this.settings().enabledModelsByRuntime?.codex, speed });
  }

  async codexUpgradeRecommendation(id: string, prompt: string, expectedRevision: number, speed?: CodexSpeed, hasImages = false): Promise<CodexDecisionResult> {
    const b = this.managed(id);
    if (b.mode !== "chat" || b.runtimeKind !== "codex" || b.archived || b.conflict || b.bindingRevision !== expectedRevision)
      throw new RuntimeError("会话已更新，请重新确认开工", 409, "RT_CONFLICT");
    if (!prompt.trim() || prompt.length > 100_000) throw new RuntimeError("开工消息无效", 400, "RT_INPUT");
    const profile = this.profile("codex");
    if (!profile) return { decision: { provider: "none", status: "unavailable" } };
    const result = await this.codexUpgradeSuggestion(b, this.store.events(id), profile, this.settings(),
      prompt, this.sessionSpeed(b, speed, profile), hasImages);
    if (this.managed(id).bindingRevision !== expectedRevision)
      throw new RuntimeError("会话已更新，请重新确认开工", 409, "RT_CONFLICT");
    return result;
  }

  private async codexUpgradeSuggestion(b: SessionBinding, events: ProjectedEvent[], profile: RuntimeProfile,
    settings: RuntimeSettings, confirmation: string, speed?: CodexSpeed, hasImages = false, readOnly = false): Promise<CodexDecisionResult> {
    if (b.mode !== "chat" || b.runtimeKind !== "codex" || b.recordSourceRefs?.length || b.elementRemodel || b.noteRef ||
        b.roomRef || b.role || b.projectRef || b.evaluation || b.comparisonRef || b.recommendationRef)
      return { decision: { provider: "none", status: "unsupported" } };
    if (profile.state !== "executable" || profile.identity?.identityScopeId !== b.identityScopeId)
      return { decision: { provider: "none", status: "unavailable" } };
    if (speed === "fast") return { decision: { provider: "none", status: "fast" } };
    const scope = assessUpgradeScope(b, events, confirmation);
    if ("status" in scope) return { decision: scope };
    const result = await this.codexDecisions.select({ stage: "upgrade", key: b.platformSessionId + ":" + b.turns.length,
      text: scope.text, hasImages: hasImages || scope.imageTurnNo !== undefined, models: this.codexCandidates(profile, hasImages),
      allowed: settings.enabledModelsByRuntime?.codex, speed }, readOnly);
    if (scope.imageTurnNo !== undefined && result.decision?.status === "image-context")
      return { decision: { provider: "none", status: "history-image", turnNo: scope.imageTurnNo } };
    return result;
  }

  sessionView(id: string, options: { includeUsage?: boolean } = {}): SessionView {
    const b = this.store.binding(id);
    if (b) {
      const profile = this.store.profiles()[b.runtimeProfileId];
      const rl = this.rateLimitFor(b.identityScopeId);
      const notes: string[] = [];
      if (profile?.identity && profile.identity.identityScopeId !== b.identityScopeId) notes.push("当前登录的账号空间与创建时不同：续聊会被拒绝，避免串账号");
      const qp = this.queuePosition(id);
      const mo = this.sessionModelOption(profile, b);
      const largeContext = this.largeContextHint(id);
      const events = this.store.events(id);
      const codexSettings = !b.archived && b.mode === "chat" && b.runtimeKind === "codex" ? this.settings() : undefined;
      return {
        ...(codexSettings ? { codexSelectionSettings: {
          codexAutoSelection: codexSettings.codexAutoSelection === true,
          codexSelectionRevision: codexSettings.codexSelectionRevision ?? 0
        } } : {}),
        permissionOptions: this.sessionPermissionOptions(b),
        ...(this.sessionSupportsFast(profile, b) ? { supportsFast: true } : {}),
        ...(!codexExecutionLocked(b) && mo?.efforts?.length ? { effortOptions: { efforts: mo.efforts, ...(mo.defaultEffort ? { defaultEffort: mo.defaultEffort } : {}) } } : {}),
        ...(b.nativeSessionId ? { resumeCommand: resumeCommand(b.runtimeKind, b.nativeSessionId, b.workspace, profile?.binaryPath, b.runtimeKind === "pi" ? (this.drivers.pi as PiDriver).nativeSessionPath?.(b.nativeSessionId, b.workspace) : undefined) } : {}),
        session: visibleBinding(b, this.upgradeRoundOffset(b)), readOnly: b.runtimeKind === "claude-code" || !!b.conflict || !!b.roomRef, ...(b.runtimeKind === "claude-code" ? { readOnlyReason: "Claude Code runtime 已下线，仅可查看历史" } : {}), ...(b.roomRef ? { readOnlyReason: "请回到群聊，通过引用和 @ 投递人类指令" } : {}), ...(b.conflict ? { readOnlyReason: `外部写入：${b.conflict.reason}` } : {}),
        usage: options.includeUsage === false ? { coverage: "unknown", semantics: "打开用量面板后读取", totals: {}, byModel: [], notes: [] } : summarizeUsage(this.store.usageFor(id)),
        approvals: this.store.allApprovals().filter((a) => a.platformSessionId === id).sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, 20),
        localDataGrants: this.localGrantViews(id),
        inspectionUpdates: inspectionUpdates(events, b),
        ...(rl ? { rateLimit: rl } : {}),
        ...(profile ? { profile: { profileId: profile.profileId, state: profile.state, ...(profile.binaryVersion ? { binaryVersion: profile.binaryVersion } : {}), ...(profile.sdkVersion ? { sdkVersion: profile.sdkVersion } : {}), permissions: profile.permissions, hostLabel: profile.hostLabel } } : {}),
        ...(qp ? { queuePosition: qp } : {}), ...(largeContext ? { largeContext } : {}), notes,
        ...(() => { const grants = this.designGrantsFor(id); return grants.length ? { designGrants: grants } : {}; })(),
        executionNotice: `使用 ${RUNTIME_LABEL[b.runtimeKind]} 原生权限（${b.permissionLabel}），尚未启用完整 pi-agent 合约门禁`
      };
    }
    const d = this.discovered.get(id);
    if (!d) throw new RuntimeError("会话不存在（外部历史需在授权范围内重新列出）", 404, "RT_NOT_FOUND");
    const cached = this.readCache.get(`${d.kind}:${d.item.nativeSessionId}`);
    const now = new Date().toISOString();
    const pseudo: SessionBinding = {
      platformSessionId: id, runtimeKind: d.kind, runtimeProfileId: this.profileId(d.kind), hostId: this.store.host.hostId,
      identityScopeId: this.historyScope(d.kind), nativeSessionId: d.item.nativeSessionId, sourceMode: "external-discovered", executionMode: "read-only",
      ...(d.item.parentId ? { nativeParentSessionId: d.item.parentId } : {}),
      title: d.item.title, workspace: d.item.workspace ?? "（未知）", ...(cached?.read.model ?? d.item.model ? { effectiveModel: (cached?.read.model ?? d.item.model)!, effectiveModelSource: "原生历史记录" } : {}),
      permissionLabel: "只读", createdAt: { at: d.item.createdAt ?? d.item.updatedAt ?? now, source: "history-file" },
      lastActivityAt: { at: d.item.updatedAt ?? now, source: "history-file" }, bindingRevision: 0, creationOperationId: "",
      status: d.item.status, statusReason: "外部历史：没有可靠运行证据时状态为未知", observation: "partial", turns: [], coverage: cached?.read.coverage ?? "unknown"
    };
    return {
      session: pseudo, readOnly: true, readOnlyReason: "已发现的外部历史，首期只读：不续聊、不停止、不抢占外部进程",
      usage: options.includeUsage !== false && cached ? summarizeUsage(cached.read.usage) : { coverage: "unknown", semantics: "打开会话后读取", totals: {}, byModel: [], notes: [] },
      approvals: [], notes: [...(cached?.read.notes ?? []), "账号归属：历史来源按授权目录隔离；当前登录身份不能证明旧历史属于同一账号"],
      ...(d.item.workspace ? { resumeCommand: resumeCommand(d.kind, d.item.nativeSessionId, d.item.workspace, this.profile(d.kind)?.binaryPath) } : {}),
      executionNotice: "只读查看：不会 resume、不调用模型、不写原文件"
    };
  }

  /** 历史只读的身份分区：按 runtime + host + 授权来源隔离，标“账号归属未知” */
  private historyScope(kind: RuntimeKind): string {
    return `hist1:${createHash("sha256").update(`${kind}|${this.store.host.hostId}|history`).digest("hex").slice(0, 16)}`;
  }

  /** Both the transcript window and its compact index use the same authorized history source. */
  private async messageSource(id: string): Promise<{ all: ProjectedEvent[]; coverage: string; notes: string[] }> {
    let all: ProjectedEvent[];
    let coverage = "complete";
    let notes: string[] = [];
    await this.ensureDiscovered(id);
    const b = this.store.binding(id);
    if (b) {
      if (!b.nativeSessionId || !this.driver(b.runtimeKind).continuationState?.(b.nativeSessionId)) await this.syncNativeContinuation(id);
      this.watchNativeContinuation(id);
      all = this.store.events(id);
      // 升级前保存的图片事件没有资源字段（或只有旧文案）；按原生 key 回补并覆盖，保留原序号。
      const staleImage = (e: ProjectedEvent) => e.kind === "unknown" && e.text === "未识别的记录类型：imageGeneration"
        || e.kind === "notice" && !e.image && !!e.text?.startsWith("查看图片：") && e.text.endsWith("（图片未加载）");
      if (b.runtimeKind === "codex" && all.some(staleImage)) {
        await this.backfill(id);
        all = this.store.events(id);
      }
      coverage = b.coverage;
    }
    else {
      const d = this.discovered.get(id);
      if (!d) throw new RuntimeError("会话不存在（外部历史需在授权范围内重新列出）", 404, "RT_NOT_FOUND");
      const r = await this.readDiscovered(d.kind, d.item);
      all = r.seqd; coverage = r.read.coverage; notes = r.read.notes;
    }
    return { all, coverage, notes };
  }

  /** 会话里用到的联网搜索 / 网页抓取（从工具调用事件里挑出；不另存） */
  async webActivity(id: string): Promise<{ items: WebActivityItem[]; total: number; lastSeq?: number }> {
    const { all } = await this.messageSource(id);
    const last = all.at(-1)?.seq;
    const items = webActivity(all);
    // 只回最近 300 条，避免极长会话把侧栏请求撑大
    return { items: items.slice(-300), total: items.length, ...(last !== undefined ? { lastSeq: last } : {}) };
  }

  /**
   * 平台公共记忆在本会话里的两类记录（不另存，从事件里挑出）：
   * items = 首轮注入的正文，侧栏卡片点开可查看当时实际注入了什么；
   * lookups = 会话后来对按需索引的查阅（读目录 / 检索 / 看详情 / 接口），从工具调用的命令原文里识别；
   * checks = 强约束记忆每轮结束后的校验记录（通过 / 未通过已反馈 / 仍未通过）。
   */
  async injections(id: string): Promise<{ items: PlatformInjectionItem[]; lookups: PlatformLookupItem[]; checks: PlatformCheckItem[] }> {
    const { all } = await this.messageSource(id);
    return { items: platformInjections(all), lookups: platformLookups(all).slice(-300), checks: platformChecks(all).slice(-100) };
  }

  async imageIndex(id: string) {
    const { all } = await this.messageSource(id);
    return sessionImageIndex(all);
  }

  /**
   * 往会话时间线写入一条平台系统通知事件（不唤醒底层模型、不消耗缓存/额度）：
   * 主要用于「部署已上线（无带红）」这类纯状态告知；按 idempotencyKey 幂等，写入后刷新快捷回复（如推荐「归档会话」）。
   */
  recordSystemNotice(platformSessionId: string, input: { idempotencyKey: string; text: string }, actor: string, displayTurnNo?: number, opts?: { awaitingFollowUp?: boolean }): { session: SessionBinding; event: ProjectedEvent; replayed: boolean } {
    const rawKey = String(input.idempotencyKey ?? "").trim();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(rawKey)) throw new RuntimeError("idempotencyKey 须为 8~80 位字母数字或 -_", 400, "RT_INPUT");
    const text = String(input.text ?? "").trim();
    if (!text) throw new RuntimeError("通知正文不能为空", 400, "RT_INPUT");
    const b = this.managed(platformSessionId);
    const key = `platform:notice:${rawKey}`;
    const existing = this.store.events(platformSessionId).find((e) => e.key === key);
    if (existing) return { session: b, event: existing, replayed: true };
    const now = new Date().toISOString();
    const lastTurnNo = b.turns.at(-1)?.turnNo;
    const upserted = this.store.upsertEvent(platformSessionId, {
      key,
      kind: "notice",
      // 纯通知（不触发执行）：来源按接口认定，不看正文（V3.2 §4.4）
      origin: originOf("harness.system-notice", { actorId: actor }),
      source: "platform",
      parserVersion: PROJECTION_VERSION,
      availability: "recorded",
      text: bounded(text, LIMITS.message).text,
      ...(lastTurnNo !== undefined ? { turnNo: lastTurnNo } : {}),
      ...(displayTurnNo !== undefined ? { displayTurnNo } : {}),
      recordedAt: now,
      occurredAt: now
    });
    const event = upserted ?? this.store.events(platformSessionId).find((e) => e.key === key)!;
    const outcome = lastDeploymentOutcome([event], lastTurnNo);
    if (outcome?.kind === "success") this.resetAutoRedeploy(platformSessionId);
    const previousReplies = b.quickReplies;
    const updated = this.store.updateBinding(platformSessionId, (x) => {
      x.lastActivityAt = { at: now, source: "platform" };
      if (outcome) {
        delete x.quickReplies;
        delete x.quickAction;
        delete x.choiceHint;
        if (x.phasePlan) {
          if (opts?.awaitingFollowUp) x.phasePlanFollowUpTurn = lastTurnNo;
          else delete x.phasePlanFollowUpTurn;
          const applied = applyDeploymentEventToPhasePlan(x.phasePlan, outcome.kind, {
            ...(opts?.awaitingFollowUp ? { awaitingFollowUp: true } : {}),
            ...(lastTurnNo !== undefined ? { turnNo: lastTurnNo } : {}),
            now
          });
          if (applied.changed) x.phasePlan = applied.plan;
        }
      }
    }, undefined, { bump: false });
    if (outcome && !this.running.has(platformSessionId) && !updated.archived) {
      // 平台优先操作同步落盘，模型不可用或后续提取失败也能立即显示正确结果。
      const last = lastAssistantMessage(this.store.events(platformSessionId));
      this.noteQuickAction(platformSessionId, withDeploymentPriority({
        state: "ready",
        ...(last ? { eventKey: last.key } : {}),
        replies: [],
        ...(previousReplies && previousReplies.eventKey === last?.key ? previousReplies : {})
      }, outcome, updated.phasePlan), { persist: true });
    }
    this.store.audit({ type: "system-notice", platformSessionId, key, actor, preview: text.slice(0, 120) });
    this.emitEvent(platformSessionId);
    this.emit("session", { platformSessionId });
    this.emit("directory", {});
    if (!this.running.has(platformSessionId) && !updated.archived) {
      setTimeout(() => { void this.finalQuickReplies(platformSessionId).catch(() => {}); }, 50).unref();
    }
    return { session: updated, event, replayed: false };
  }

  /** 历史事件可能仍带着升级后从 1 重数的旧号，按当前绑定重算，不改写原始日志。 */
  private eventRoundNumbers(b: SessionBinding) {
    const projection = presentRounds(b.turns, b.deployRounds, this.upgradeRoundOffset(b));
    const numbers = new Map<number, number>();
    for (const t of projection.turns) {
      for (const n of t.executionTurnNos ?? []) numbers.set(n, t.displayTurnNo!);
    }
    const deployments = new Map(projection.deployRounds.map(d => ["platform:notice:" + deployStartKey(d.requestId), d.displayTurnNo]));
    return (e: ProjectedEvent) => e.kind === "notice" && e.text?.startsWith(DEPLOY_START_MARK)
      ? deployments.get(e.key) ?? e.displayTurnNo
      : e.turnNo !== undefined ? numbers.get(e.turnNo) : undefined;
  }

  /** User messages (not the platform's enforcement feedback) and deployment landmarks without assistant/tool bodies or attachment data. */
  async messageIndex(id: string, opts: { files?: boolean } = {}) {
    const { all } = await this.messageSource(id);
    const b = this.store.binding(id);
    const roundNumber = b && this.eventRoundNumbers(b);
    const items: Array<{ key: string; seq: number; summary: string; displayTurnNo?: number; type?: "deployment"; files?: RoundFile[] }> = all.filter(e => {
        if (e.subagent) return false;
        if (e.kind === "message" && e.origin?.producer === "harness.deploy-follow-up") return true;
        if (e.kind === "notice" && e.source === "platform") return !!e.text?.startsWith(DEPLOY_START_MARK) || /^\[pi-agent 自动部署通知\] /.test(e.text ?? "");
        return e.kind === "message" && (isUserAuthored(e) || /^\[pi-agent 自动部署通知\] /.test(e.text ?? ""));
      }).map(e => {
        const displayTurnNo = roundNumber?.(e);
        const number = displayTurnNo === undefined ? {} : { displayTurnNo };
        if (e.origin?.producer === "harness.deploy-follow-up") return { key: e.key, seq: e.seq, ...number, summary: "部署后续" };
        if (e.kind === "notice" && e.text?.startsWith(DEPLOY_START_MARK)) {
          const sha = /用户触发部署：([a-f0-9]{7})/i.exec(e.text)?.[1];
          return { key: e.key, seq: e.seq, ...number, summary: "用户触发部署" + (sha ? " · " + sha : "") };
        }
        const deployment = (e.kind === "notice" || !e.attachments?.length) && /^\[pi-agent 自动部署通知\] ([^\n]+)(?:\n[\s\S]*)?$/.exec(e.text || "");
        const headline = deployment ? deployment[1]!.trim() : "";
        const result = headline.startsWith("已上线：") ? "部署成功"
          : headline.startsWith("不用部署：") ? "已在线上"
          : /^部署 .*没有成功/.test(headline) ? "部署失败"
          : /^部署 [0-9a-f]{7,40} 门禁未通过，自动重试/i.test(headline) ? "自动重试"
          : headline.startsWith("等空闲超时") ? "部署超时"
          : headline.startsWith("没有部署 ") ? "未部署" : "部署结果";
        const commit = /(?:^已上线：|^不用部署：|^没有部署 |^部署 |放弃部署 )([a-f0-9]{7,40})(?![a-f0-9])/i.exec(headline)?.[1];
        return {
          key: e.key, seq: e.seq,
          ...(deployment ? { type: "deployment" as const } : number),
          summary: (deployment ? result + (commit ? ` · ${commit.slice(0, 7)}` : "") : extractUserContent(e)).replace(/\s+/g, " ").trim().slice(0, 120)
            || (e.attachments?.length ? "图片 / 附件消息" : "用户消息")
        };
      });
    // 轮次目录：每轮下面挂这一轮 AI 产出的图片 / 网页 / Markdown / PDF（部署状态行不算一轮）
    if (opts.files) {
      const byRound = roundFiles(all, new Set(items.filter(item => item.type !== "deployment").map(item => item.key)));
      for (const item of items) { const files = byRound.get(item.key); if (files?.length) item.files = files; }
    }
    return { firstSeq: all[0]?.seq, lastSeq: all.at(-1)?.seq, items };
  }

  /** 分页 transcript：默认取最新一页；before/after 是 seq 游标。查看不会 resume */
  async messages(id: string, q: { before?: number; after?: number; limit?: number; kind?: string }): Promise<{ events: ProjectedEvent[]; hasMoreBefore: boolean; hasMoreAfter: boolean; total: number; firstSeq?: number; lastSeq?: number; projectionVersion: string; coverage: string; notes: string[] }> {
    const limit = Math.min(200, Math.max(1, q.limit ?? 100));
    let { all, coverage, notes } = await this.messageSource(id);
    if (q.kind) all = all.filter((e) => q.kind === "tool" ? e.kind === "tool" : q.kind === "conversation" ? e.kind !== "tool" : true);
    let page: ProjectedEvent[];
    let hasMoreBefore: boolean;
    if (q.after !== undefined) { page = all.filter((e) => e.seq > q.after!).slice(0, limit); hasMoreBefore = false; }
    else {
      const upto = q.before !== undefined ? all.filter((e) => e.seq < q.before!) : all;
      page = upto.slice(Math.max(0, upto.length - limit));
      hasMoreBefore = upto.length > page.length;
    }
    const b = this.store.binding(id);
    if (b?.handoff?.reason === "upgrade" && b.handoff.from) {
      const roundNumber = this.eventRoundNumbers(b);
      page = page.map(e => {
        const n = roundNumber(e);
        return n !== undefined && n !== e.displayTurnNo ? { ...e, displayTurnNo: n } : e;
      });
    }
    // ordered by seq：本页之后是否还有更新的记录（用于客户端上拉续读）。
    const lastAll = all.at(-1)?.seq;
    const hasMoreAfter = !!page.length && lastAll !== undefined && page[page.length - 1]!.seq < lastAll;
    return {
      events: page, hasMoreBefore, hasMoreAfter, total: all.length, ...(page[0] ? { firstSeq: page[0].seq } : {}), ...(page.length ? { lastSeq: page[page.length - 1]!.seq } : {}),
      projectionVersion: PROJECTION_VERSION, coverage, notes
    };
  }

  private async readDiscovered(kind: RuntimeKind, item: HistoryItem): Promise<{ read: HistoryRead; seqd: ProjectedEvent[] }> {
    const s = this.settings();
    if (!s.history[kind].enabled || !underRoots(item.workspace, s.history[kind].roots)) throw new RuntimeError("这个会话不在已授权的历史范围内", 403, "RT_HISTORY_SCOPE");
    const k = `${kind}:${item.nativeSessionId}`;
    const hit = this.readCache.get(k);
    if (hit && Date.now() - hit.at < 60_000) return hit;
    const read = await this.driver(kind).readHistory(item.nativeSessionId, { ...(item.workspace ? { workspace: item.workspace } : {}) });
    const recordedAt = new Date().toISOString();
    // 历史回读按原生 key 去重（同一条消息只出现一次），seq 按原生顺序编号
    const byKey = new Map<string, ProjectedEvent>();
    let seq = 1;
    for (const e of read.events) {
      const prev = byKey.get(e.key);
      if (prev) { byKey.set(e.key, { ...prev, ...e, seq: prev.seq, recordedAt, ...(prev.tool && e.tool ? { tool: { ...prev.tool, ...Object.fromEntries(Object.entries(e.tool).filter(([, v]) => v !== "" && v !== undefined)) } } : {}) }); continue; }
      byKey.set(e.key, { ...e, seq: seq++, recordedAt });
    }
    const out = { at: Date.now(), read, seqd: [...byKey.values()].sort((a, b) => a.seq - b.seq) };
    this.readCache.set(k, out);
    // 有界缓存：最多 20 个会话
    while (this.readCache.size > 20) this.readCache.delete(this.readCache.keys().next().value!);
    return out;
  }

  /** 重连/恢复回补：从原生记录补齐受管会话缺的事件（按 key 去重，不重复） */
  async backfill(platformSessionId: string): Promise<{ added: number; coverage: string }> {
    const b = this.store.binding(platformSessionId);
    if (!b?.nativeSessionId) return { added: 0, coverage: "unknown" };
    this.store.updateBinding(platformSessionId, (x) => { x.observation = "catching-up"; }, undefined, { bump: false });
    this.emit("session", { platformSessionId });
    try {
      const read = await this.driver(b.runtimeKind).readHistory(b.nativeSessionId, { workspace: b.workspace });
      // 缺的事件按原生顺序插在前后两个已知事件之间（不追加到末尾，避免重启后顺序错乱）
      const existing = new Map(this.store.events(platformSessionId).map((e) => [e.key, e.seq]));
      const known = read.events.map((e) => existing.get(e.key));
      let added = 0;
      let i = 0;
      while (i < read.events.length) {
        if (known[i] !== undefined) { this.ingest(platformSessionId, { ...read.events[i]!, partial: false }); i++; continue; }
        let j = i;
        while (j < read.events.length && known[j] === undefined) j++;
        const lo = i > 0 ? known[i - 1]! : 0;
        const hi = j < read.events.length ? known[j]! : undefined;
        const n = j - i;
        for (let k = 0; k < n; k++) {
          const hint = hi === undefined ? undefined : lo + ((hi - lo) * (k + 1)) / (n + 1);
          this.ingest(platformSessionId, { ...read.events[i + k]!, partial: false }, undefined, hint !== undefined && hint < hi! ? hint : undefined);
          added++;
        }
        i = j;
      }
      for (const u of read.usage) this.store.addUsage(platformSessionId, u);
      this.store.updateBinding(platformSessionId, (x) => {
        x.observation = "live"; x.coverage = read.coverage;
        if (read.title?.trim() && read.titleKind !== "preview" && x.titleSource !== "user") {
          x.title = bounded(read.title.trim(), 80).text; x.titleSource = "native";
          if (x.titleGeneration && ["pending", "running"].includes(x.titleGeneration.state)) x.titleGeneration.state = "superseded";
        }
      }, undefined, { bump: false });
      this.emit("session", { platformSessionId });
      this.emit("directory", {});
      return { added, coverage: read.coverage };
    } catch (e) {
      this.store.updateBinding(platformSessionId, (x) => { x.observation = "stale"; x.statusReason = `${x.statusReason ?? ""}（补读原生记录失败：${bounded((e as Error).message, 200).text}）`; });
      this.emit("session", { platformSessionId });
      throw e;
    }
  }

  /* ============================ 目录 ============================ */

  /**
   * 待办记录 → 关联会话（含已归档）：会话持有 noteRef 或推荐任务来源，待办不知道有哪些会话。
   * 待办页调用一次拿到全部关联，按最近活动时间从新到旧排列。
   */
  noteSessions(): Record<string, NoteSessionLink[]> {
    // 待办列表每次读取都会来问一遍：全部绑定约 1.6MB，重读 + 解析会占住事件循环。
    // 绑定表指纹没变就直接复用上次结果（返回值只读，调用方不得修改）。
    const stamp = this.store.bindingsStamp();
    if (stamp && this.noteSessionsCache?.stamp === stamp) return this.noteSessionsCache.value;
    const out: Record<string, NoteSessionLink[]> = {};
    for (const b of this.store.allBindings()) {
      // 单条待办发起的会话，或推荐任务（多条待办聚合）发起的会话：每条来源待办都关联到它
      const noteIds = new Set([...(b.noteRef?.noteId ? [b.noteRef.noteId] : []), ...(b.recommendationRef?.sources ?? []).map((s) => s.noteId)]);
      for (const noteId of noteIds) (out[noteId] ??= []).push({
        platformSessionId: b.platformSessionId, runtimeKind: b.runtimeKind, title: b.title, status: b.status,
        archived: !!b.archived, lastActivityAt: b.lastActivityAt.at, href: `#/rt/${b.platformSessionId}`
      });
    }
    for (const list of Object.values(out)) list.sort((a, b) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""));
    this.noteSessionsCache = stamp ? { stamp, value: out } : undefined;
    return out;
  }
  private noteSessionsCache: { stamp: string; value: Record<string, NoteSessionLink[]> } | undefined;

  /**
   * 已归档会话引用的待办 id（去重）：启动时据此把历史遗留的关联待办补标完成
   * （这些归档发生在本特性上线之前，不会再收到 archived 事件）。
   */
  archivedNoteIds(): string[] {
    const out = new Set<string>();
    for (const b of this.store.allBindings()) if (b.archived && b.noteRef?.noteId) out.add(b.noteRef.noteId);
    return [...out];
  }

  /**
   * 从待办发起的会话历史上可能丢了 noteRef（正文里还留着引用块，当时把引用 chip 删掉就整条清空了）：
   * 按首条消息里引用块的「记于」时间与首行文字反查待办，lookup 返回 null（对不上 / 有多条候选）就不补，不猜。
   * 只修普通单会话中仍未归档、也没有推荐任务来源的那些；幂等，可在每次启动调用。
   */
  backfillNoteRefs(lookup: (quote: NoteRefQuery) => string | null): { repaired: NoteRefRepair[]; unresolved: string[] } {
    const result = backfillSessionNoteRefs(this.store, lookup);
    for (const r of result.repaired) this.emit("session", { platformSessionId: r.platformSessionId });
    if (result.repaired.length) this.emit("directory", {});
    return result;
  }

  /**
   * archived：默认不列已归档；include = 一并列出（带 archived 标记）；only = 只列已归档。
   * source=chat 只列普通对话（不含项目角色会话与验收探针），不读历史目录。
   */
  async directory(q: { source?: string; status?: string; q?: string; runtime?: string; limit?: number; cursor?: string; includeHistory?: boolean; archived?: string } = {}, extra: DirectoryEntry[] = [], roomWorkspaces?: ReadonlyMap<string, string>): Promise<{ entries: DirectoryEntry[]; nextCursor?: string; resetRequired?: boolean; total: number; history: Record<string, { enabled: boolean; coverage?: string; notes: string[]; error?: string }> }> {
    const out: DirectoryEntry[] = [];
    const nativeSeen = new Set<string>();
    // 请求内快照：避免每个 binding 重新解析整份 profile / approval 表。
    const profiles = this.store.profiles();
    const pendingBySession = new Map<string, number>();
    const questions = new Set<string>();
    for (const a of this.store.allApprovals()) {
      if (a.state !== "pending") continue;
      pendingBySession.set(a.platformSessionId, (pendingBySession.get(a.platformSessionId) ?? 0) + 1);
      if (a.kind === "question") questions.add(a.platformSessionId);
    }
    const bindings = new Map(this.store.allBindings().map(b => [b.platformSessionId, b]));
    for (const b of bindings.values()) {
      if (b.nativeSessionId) nativeSeen.add(`${b.runtimeKind}:${b.nativeSessionId}`);
      if (b.archived ? q.archived !== "include" && q.archived !== "only" : q.archived === "only") continue;
      // 平台内部会话（自愈的修复会话）：不占列表，只能从结论里的会话链接直接打开
      if (b.internal) continue;
      // 已升级的问答会话（v4.37）：界面上它和升级后的会话是同一个会话，已归档列表里也不单独出现
      if (b.archived && b.handoff?.to && b.handoff.reason === "upgrade") continue;
      // 创建时约定了未来发送、首轮还没开始：会话不进入会话列表，只能从时钟打开的预约弹窗进入；
      // 预约被撤销后仍按 scheduledCreate 保持隐藏，直到真正发出第一轮（turns 出现）才回到列表。
      // 旧数据没有 scheduledCreate 标记，用队首预约消息兜底。
      if (!b.archived && !b.turns.length && (b.scheduledCreate || b.outbox?.[0]?.scheduledFor)) continue;
      // 列表的 latestTurn.turnNo 也是按会话存储的已读游标，不能把已读的问答重复算成未读。
      const display = visibleBinding(b);
      const offset = this.upgradeRoundOffset(b, bindings);
      const latest = display.turns.at(-1);
      const silentTurns = silentDisplayTurns(b.turns, display.turns);
      const result = b.deploymentResults?.at(-1);
      // 存下来的推荐优先；没存（依赖暂时状态）时看列表专用的 choiceHint。
      // 和 quickAction 一样只看第一条：第一条是普通推荐就「等待选择」，后面带归档 / 部署也不影响（否则会落回「本轮完成」）
      const storedReplies = b.quickReplies && this.quickKeyCurrent(b.platformSessionId, b.quickReplies.eventKey) ? b.quickReplies : undefined;
      const plainReplies = storedReplies
        ? !!storedReplies.replies[0] && !storedReplies.replies[0].action
        : !!b.choiceHint && this.quickKeyCurrent(b.platformSessionId, b.choiceHint.eventKey);
      const waitingChoice = display.status === "waiting-input" && questions.has(b.platformSessionId) ? "question"
        : display.status === "idle" && latest?.status === "completed" && !b.outbox?.length && !b.quickAction && plainReplies ? "replies" : undefined;
      const lastEnded = [...display.turns].reverse().find((t) => !!t.endedAt);
      const scheduledNext = b.archived ? undefined : (b.outbox ?? []).map(m => m.scheduledFor).filter((t): t is string => !!t && Number.isFinite(Date.parse(t))).sort((a, c) => Date.parse(a) - Date.parse(c))[0];
      // 额度用尽后的自动续聊：列表显示「自动续聊 5h23m」（只有真被额度打断、且平台已排定时间时才有）
      const quotaResumeNext = !b.archived && b.status === "interrupted" && b.quotaResume && Number.isFinite(Date.parse(b.quotaResume.scheduledFor))
        ? { scheduledFor: b.quotaResume.scheduledFor, window: b.quotaResume.window, known: b.quotaResume.known, ...(b.quotaResume.mismatch ? { mismatch: b.quotaResume.mismatch } : {}) } : undefined;
      // 群聊列表按所选目录分组、搜索；成员的执行 workspace 可能是独立 worktree。
      const workspace = (b.roomRef ? roomWorkspaces?.get(b.roomRef.roomId) : undefined) ?? sessionDisplayWorkspace(b);
      const stage = sessionStage(b);
      const phaseStats = Array.isArray(b.phasePlan?.phases) ? phasePlanStats(b.phasePlan) : undefined;
      out.push({
        id: b.platformSessionId, runtimeKind: b.runtimeKind, sourceMode: b.sourceMode, executionMode: b.executionMode, title: b.title,
        workspace, ...(b.worktree ? { worktreeBranch: b.worktree.branch } : {}), ...(b.effectiveModel ?? b.requestedModel ? { model: (b.effectiveModel ?? b.requestedModel)! } : {}),
        status: display.status, ...(display.statusReason ? { statusReason: display.statusReason } : {}), lastActivityAt: b.lastActivityAt.at,
        ...(b.createdAt?.at ? { createdAt: b.createdAt.at } : {}), ...(b.archivedAt ? { archivedAt: b.archivedAt } : {}),
        ...(b.nativeSessionId ? { nativeSessionId: b.nativeSessionId } : {}),
        identityScopeId: b.identityScopeId, accountKnown: profiles[b.runtimeProfileId]?.identity?.accountKnown ?? false,
        ...(b.quickAction && this.quickActionCurrent(b) ? { quickAction: b.quickAction } : {}),
        ...(scheduledNext ? { scheduledNext } : {}),
        ...(quotaResumeNext ? { quotaResumeNext } : {}),
        ...(b.observation && b.observation !== "live" && !b.archived ? { observation: b.observation } : {}),
        href: `#/rt/${b.platformSessionId}`, ...(b.conflict ? { conflict: true } : {}),
        ...(stage ? { stage } : {}),
        ...(b.noteRef ? { noteRef: b.noteRef } : {}),
        ...(b.recommendationRef ? { recommendationRef: { taskId: b.recommendationRef.taskId, revision: b.recommendationRef.revision, title: b.recommendationRef.title, sourceCount: b.recommendationRef.sources.length } } : {}),
        ...(waitingChoice ? { waitingChoice } : {}),
        ...(phaseStats?.total ? { phaseProgress: { done: phaseStats.done, total: phaseStats.total } } : {}),
        pendingApprovals: pendingBySession.get(b.platformSessionId) ?? 0,
        ...(b.lastUserMessageAt ? { lastUserMessageAt: b.lastUserMessageAt } : {}),
        ...(lastEnded?.endedAt ? { lastTurnEndedAt: lastEnded.endedAt } : {}),
        ...(latest?.suppressNotification ? { suppressNotification: true } : {}),
        ...(silentTurns ? { silentTurns } : {}),
        ...(result ? { deploymentTimes: b.deploymentResults!.map(r => Date.parse(r.at)) } : {}),
        ...(result?.failed ? { deploymentFailure: { requestId: result.requestId, at: result.at } } : {}),
        ...(!result?.failed && b.autoDeployment?.succeededAt ? { deploymentSuccess: { requestId: b.autoDeployment.requestId, at: b.autoDeployment.succeededAt } } : {}),
        ...(latest ? { latestTurn: { turnNo: latest.displayTurnNo ?? latest.turnNo, ...(offset && latest.displayTurnNo ? { displayTurnNo: offset + latest.displayTurnNo } : {}), status: latest.status, ...(latest.status === "queued" && this.store.operation(latest.operationId)?.createdAt ? { queuedAt: this.store.operation(latest.operationId)!.createdAt } : {}), ...(latest.startedAt ? { startedAt: latest.startedAt } : {}), ...(latest.endedAt ? { endedAt: latest.endedAt } : {}) } } : {}),
        purpose: sessionPurpose(b), ...(b.projectRef ? { projectRef: b.projectRef } : {}), ...(b.comparisonRef ? { comparisonRef: b.comparisonRef } : {}), ...(b.roomRef ? { roomRef: b.roomRef } : {}), ...(b.archived ? { archived: true } : {})
      });
    }
    const history: Record<string, { enabled: boolean; coverage?: string; notes: string[]; error?: string }> = {};
    if (q.includeHistory !== false && q.source !== "chat" && q.archived !== "only") {
      const s = this.settings();
      for (const kind of RUNTIME_KINDS) {
        const h = s.history[kind];
        if (!h.enabled || !h.roots.length) { history[kind] = { enabled: false, notes: [] }; continue; }
        try {
          const list = await this.historyList(kind, h.roots, h.originators ?? []);
          history[kind] = { enabled: true, coverage: list.coverage, notes: list.notes };
          for (const item of list.items) {
            // 同一原生会话从流和历史读到：合并为受管那一项（V28-11）
            if (nativeSeen.has(`${kind}:${item.nativeSessionId}`)) continue;
            const id = `rx-${createHash("sha256").update(`${kind}|${this.store.host.hostId}|${item.nativeSessionId}`).digest("hex").slice(0, 16)}`;
            this.discovered.set(id, { kind, item });
            out.push({
              id, runtimeKind: kind, sourceMode: "external-discovered", executionMode: "read-only", title: item.title,
              ...(item.workspace ? { workspace: item.workspace } : {}), ...(item.model ? { model: item.model } : {}),
              status: item.status, ...(item.updatedAt ? { lastActivityAt: item.updatedAt } : {}), nativeSessionId: item.nativeSessionId,
              identityScopeId: this.historyScope(kind), accountKnown: false, href: `#/rt/${id}`
            });
          }
        } catch (e) {
          history[kind] = { enabled: true, notes: [], error: bounded((e as Error).message, 300).text };
        }
      }
    }
    if (q.source !== "chat" && q.archived !== "only") out.push(...extra);
    let list = out;
    if (q.source === "chat") list = list.filter((e) => e.purpose === "chat" || e.purpose === "compare" || e.purpose === "room");
    else if (q.source === "managed") list = list.filter((e) => e.sourceMode === "platform-managed");
    else if (q.source === "readonly") list = list.filter((e) => e.sourceMode === "external-discovered");
    else if (q.source === "pi") list = list.filter((e) => e.runtimeKind === "pi");
    if (q.runtime) list = list.filter((e) => e.runtimeKind === q.runtime);
    if (q.status) list = list.filter((e) => e.status === q.status || (q.status === "active" && ACTIVE.includes(e.status as SessionStatus)));
    if (q.q) { const needle = q.q.toLowerCase(); list = list.filter((e) => `${e.title} ${e.workspace ?? ""} ${e.nativeSessionId ?? ""}`.toLowerCase().includes(needle)); }
    // 人工发送、轮次开始和结束都更新排序；流式事件不改变顺序。无轮次时间的历史退回活动时间。
    const orderAt = (e: DirectoryEntry): string => [e.lastUserMessageAt, e.lastTurnEndedAt, e.latestTurn?.startedAt, e.latestTurn?.endedAt]
      .filter((at): at is string => !!at && Number.isFinite(Date.parse(at)))
      .sort().at(-1) ?? e.lastActivityAt ?? "";
    list.sort((a, b) => orderAt(b).localeCompare(orderAt(a)));
    const limit = Math.min(200, Math.max(1, q.limit ?? 50));
    // Archive cursors are bound to the filtered, ordered summary snapshot. A restore,
    // archive or metadata update invalidates the chain instead of skipping/duplicating rows.
    const stamp = q.archived === "only" ? createHash("sha256").update(JSON.stringify([q.source, q.runtime, q.status, q.q, limit, list])).digest("hex") : undefined;
    let offset = 0;
    if (q.cursor) {
      const decoded = Buffer.from(q.cursor, "base64url").toString();
      if (stamp) {
        let cursor: { offset?: number; stamp?: string } = {};
        try { cursor = JSON.parse(decoded); } catch { /* stale legacy cursor */ }
        if (!cursor || cursor.stamp !== stamp || !Number.isSafeInteger(cursor.offset) || cursor.offset! < 0) return { entries: [], total: list.length, history, resetRequired: true };
        offset = cursor.offset!;
      } else offset = Math.max(0, Number(decoded) || 0);
    }
    const page = list.slice(offset, offset + limit);
    const next = offset + limit;
    return { entries: page, total: list.length, ...(next < list.length ? { nextCursor: Buffer.from(stamp ? JSON.stringify({ offset: next, stamp }) : String(next)).toString("base64url") } : {}), history };
  }

  private async historyList(kind: RuntimeKind, roots: string[], originators: string[]): Promise<{ items: HistoryItem[]; coverage: string; notes: string[] }> {
    const rootsKey = `${roots.join("|")}#${originators.join("|")}`;
    const hit = this.historyCache.get(kind);
    if (hit && hit.rootsKey === rootsKey && Date.now() - hit.at < this.historyCacheMs) return hit;
    const r = await this.driver(kind).listHistory({ roots, limit: 1000, ...(originators.length ? { originators } : {}) });
    const v = { at: Date.now(), rootsKey, items: r.items, coverage: r.coverage, notes: r.notes };
    this.historyCache.set(kind, v);
    return v;
  }

  /**
   * 用量汇总（P1）：受管会话里带请求时间的单请求用量按日归属；只有会话累计值的来源（Codex）不分日，单列合计。
   */
  usageSummary(opts: { days: number; timeZone: string }): {
    timeZone: string; days: Array<{ day: string; byRuntime: Record<string, { input: number; output: number; requests: number }> }>;
    unattributed: Array<{ runtimeKind: RuntimeKind; sessions: number; total: number; input: number; output: number }>;
    notes: string[];
  } {
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: opts.timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    const since = Date.now() - opts.days * 86_400_000;
    const days = new Map<string, Record<string, { input: number; output: number; requests: number }>>();
    const un = new Map<RuntimeKind, { runtimeKind: RuntimeKind; sessions: number; total: number; input: number; output: number }>();
    const allUsage = this.store.allUsage();
    for (const b of this.store.allBindings()) {
      const recs = allUsage[b.platformSessionId] ?? [];
      const d = dailyUsage(recs, opts.timeZone);
      const seen = new Set<string>();
      for (const r of recs) {
        if (r.subagent || r.counterMode !== "delta" || !r.requestId || seen.has(r.requestId)) continue;
        seen.add(r.requestId);
        const at = usageTime(r);
        if (at === undefined || at < since) continue;
        const day = fmt.format(new Date(at));
        const row = days.get(day) ?? {};
        const cur = row[b.runtimeKind] ?? { input: 0, output: 0, requests: 0 };
        cur.input += (r.input ?? 0) + (r.cachedInput ?? 0) + (r.cacheCreation ?? 0); cur.output += r.output ?? 0; cur.requests += usageCalls(r);
        row[b.runtimeKind] = cur; days.set(day, row);
      }
      if (d.unattributed && !d.days.length && Date.parse(b.lastActivityAt.at) >= since) {
        const s = summarizeUsage(recs);
        if (s.coverage !== "unknown") {
          const u = un.get(b.runtimeKind) ?? { runtimeKind: b.runtimeKind, sessions: 0, total: 0, input: 0, output: 0 };
          u.sessions++; u.total += s.totals.total ?? (s.totals.input ?? 0) + (s.totals.output ?? 0); u.input += s.totals.input ?? 0; u.output += s.totals.output ?? 0;
          un.set(b.runtimeKind, u);
        }
      }
    }
    return {
      timeZone: opts.timeZone,
      days: [...days.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, byRuntime]) => ({ day, byRuntime })),
      unattributed: [...un.values()],
      notes: ["只统计平台受管会话；只读历史不计入", "Claude / Pi 按每次请求时间或归档小时桶归入日期（输入含缓存读写）", "Codex 只提供会话累计值、没有每次请求的时间：不分到日期，按最后活动在范围内的会话单列合计", "这是 runtime 报告的 token 用量，不是账单，也不反推订阅额度"]
    };
  }

  /** handoff：缓存变冷后由新会话接续——worktree 转给新会话（不删），也不把关联待办标成完成（待办跟着新会话走） */
  archive(platformSessionId: string, archived: boolean, actor: string, options: { roomControl?: boolean; handoff?: boolean } = {}): Promise<SessionBinding> {
    const b = this.managed(platformSessionId);
    if (b.roomRef && !options.roomControl) throw new RuntimeError("请在群聊中归档或恢复", 409, "ROOM_OWNED");
    const pending = this.worktreeCleanups.get(platformSessionId);
    if (pending) {
      if (archived) return pending;
      throw new RuntimeError("worktree 正在清理，请稍后恢复", 409, "RT_BUSY");
    }
    if (archived && this.preparingWorktrees.has(platformSessionId)) throw new RuntimeError("工作目录还在准备中，稍后再归档", 409, "RT_BUSY");
    if (archived && (b.turns.at(-1)?.completionPending || this.running.has(b.platformSessionId) || b.turns.some((t) => ["queued", "running", "waiting-input"].includes(t.status)))) throw new RuntimeError("运行中的会话不能归档", 409, "RT_BUSY");
    const out = this.store.updateBinding(platformSessionId, (x) => {
      x.archived = archived;
      if (archived) delete x.deployBaselineWait;
      // 今天归档 / 恢复：记下归档时刻，恢复时清掉，给待办页的当日会话统计用。
      if (archived) x.archivedAt = new Date().toISOString(); else delete x.archivedAt;
      if (archived) { delete x.approvalGrant; delete x.quickAction; delete x.quickReplies; delete x.choiceHint; delete x.quotaResume; delete x.quotaResumeStreak; delete x.quotaMismatchRechecked; x.outbox = x.outbox?.filter(m => !m.scheduledFor); if (!x.outbox?.length) { delete x.outbox; delete x.outboxPaused; } } });
    if (archived) { this.localDataGrants.delete(platformSessionId); this.clearQuotaTimer(platformSessionId); this.clearReservationTimer(platformSessionId); this.syncQueuedTitle(platformSessionId); this.stopUiPreview(platformSessionId); this.reapSessionPreviews(b.workspace); }
    // 归档后不再有新的用量：逐次明细压缩成每小时 × 模型合计。失败只影响文件大小，不影响归档。
    if (archived) { try { this.store.compactArchivedUsage([platformSessionId]); } catch (e) { console.error("用量压缩失败：", e); } }
    this.store.audit({ type: archived ? "archive" : "unarchive", platformSessionId, actor });
    this.emit("directory", { archiveChanged: true });
    // 归档后通知宿主（例如把从这条待办发起的会话对应的待办标记完成）；noteId 由会话绑定携带。
    if (archived) this.emit("archived", { platformSessionId, ...(out.noteRef && !options.handoff ? { noteId: out.noteRef.noteId } : {}) });
    // 先归档阻止续聊；请求等待清理结束，失败返回调用方，可再次归档重试。
    const wt = b.worktree;
    if (archived && wt && !wt.removedAt && !options.handoff) {
      const cleanup = removeSessionWorktree(wt.repoRoot, wt.path, wt.branch).then(() => {
        const cleaned = this.store.updateBinding(platformSessionId, (x) => { if (x.worktree) x.worktree.removedAt = new Date().toISOString(); });
        this.store.audit({ type: "session-worktree-removed", platformSessionId, branch: wt.branch, actor });
        this.emit("directory", {});
        return cleaned;
      }).finally(() => { this.worktreeCleanups.delete(platformSessionId); });
      this.worktreeCleanups.set(platformSessionId, cleanup);
      return cleanup;
    }
    if (archived && !wt && !options.handoff && this.archiveReclaimer) {
      // 自建副本没有托管 worktree 的删除授权。按主机守护的保守规则在后台尝试，避免阻塞归档接口。
      const cleanup = this.archiveReclaimer(platformSessionId).then(removed => {
        if (!removed) return out;
        this.store.audit({ type: "archived-worktree-reclaimed", platformSessionId, actor });
        if (!out.deployWorktree || !out.deployWorktree.path.endsWith("/.pi-worktrees/" + platformSessionId)) return out;
        return this.store.updateBinding(platformSessionId, x => { delete x.deployWorktree; });
      }).catch(() => out).finally(() => { this.worktreeCleanups.delete(platformSessionId); });
      this.worktreeCleanups.set(platformSessionId, cleanup);
    }
    return Promise.resolve(out);
  }

  /**
   * 自动重新部署配额：每个会话连续最多自动触发 3 次（部署成功后清零）。先占位再登记部署；部署没有登记成功时由调用方 release。
   * 手动点击「重新部署」不经过这里，因此不受上限影响。
   */
  claimAutoRedeploy(platformSessionId: string): { allowed: boolean; count: number; limit: number } {
    const limit = AUTO_REDEPLOY_LIMIT;
    let out = { allowed: false, count: limit, limit };
    this.store.updateBinding(platformSessionId, (x) => {
      const count = x.autoRedeployCount ?? 0;
      if (count >= limit) { out = { allowed: false, count, limit }; return; }
      x.autoRedeployCount = count + 1;
      out = { allowed: true, count: count + 1, limit };
    }, undefined, { bump: false });
    return out;
  }

  /** 部署成功后清零自动重新部署计数（不改 bindingRevision）。 */
  resetAutoRedeploy(platformSessionId: string): void {
    if (!this.store.binding(platformSessionId)?.autoRedeployCount) return;
    this.store.updateBinding(platformSessionId, (x) => { delete x.autoRedeployCount; }, undefined, { bump: false });
  }

  /** 自动部署登记失败（冲突、重复、服务拒绝等）时退回刚占用的配额。 */
  releaseAutoRedeploy(platformSessionId: string): void {
    this.store.updateBinding(platformSessionId, (x) => {
      const count = x.autoRedeployCount ?? 0;
      if (count <= 1) delete x.autoRedeployCount;
      else x.autoRedeployCount = count - 1;
    }, undefined, { bump: false });
  }

  /**
   * 会话级 HTTP 端点：进程内稳定（令牌不再每回合变），所以能放进子进程 env；
   * 端口起不来只是没有 HTTP 通道，本机 stdio 主通道照常。
   */
  private async capabilityHttpFor(sessionId: string): Promise<CapabilityHttpAccess | undefined> {
    const gateway = this.capabilityGateway?.();
    if (!gateway) return undefined;
    const existing = this.capabilityHttp.get(sessionId);
    if (existing && Date.parse(existing.expiresAt) > Date.now() + 60_000) return {url: existing.url, token: existing.token, expiresAt: existing.expiresAt};
    if (existing) { this.capabilityHttp.delete(sessionId); await existing.close().catch(() => undefined); }
    const started = await startSessionCapabilityMcp({gateway, sessionId}).catch(() => undefined);
    if (!started) return undefined;
    this.capabilityHttp.set(sessionId, started);
    return {url: started.url, token: started.token, expiresAt: started.expiresAt};
  }

  private async closeCapabilityHttp(sessionId: string): Promise<void> {
    const endpoint = this.capabilityHttp.get(sessionId);
    if (!endpoint) return;
    this.capabilityHttp.delete(sessionId);
    endpoint.setTurn(undefined);
    await endpoint.close().catch(() => undefined);
  }

  /** 未入队的预检失败按发起轮去重，已有请求则必须和当前自动部署一致。 */
  failAutoDeployment(id: string, turnNo: number, reason?: string, requestId?: string): void {
    const key = requestId ?? "turn-" + turnNo;
    this.store.updateBinding(id, b => {
      const turn = b.turns.find(t => t.turnNo === turnNo);
      if (!turn || !appendDeploymentResult(b, key, true)) return;
      if (reason) turn.deployFailure = reason;
    }, undefined, { bump: false, guard: b => (!requestId || (b.autoDeployment?.requestId === requestId && !b.autoDeployment.succeededAt))
      && !b.deploymentResults?.some(r => r.requestId === key) });
    this.emit("session", { platformSessionId: id });
    this.emit("directory", {});
  }

  /** 只由已核对部署记录的宿主调用，重复回传不能刷新通知时效。 */
  confirmAutoDeployment(id: string, requestId: string): void {
    const request = this.store.binding(id)?.autoDeployment;
    if (!request || request.requestId !== requestId || request.succeededAt) return;
    this.store.updateBinding(id, x => {
      const at = appendDeploymentResult(x, requestId, false);
      if (!at) return;
      x.autoDeployment!.succeededAt = at;
      delete x.autoRedeployCount;
    }, undefined, { bump: false, guard: x => x.autoDeployment?.requestId === requestId && !x.autoDeployment.succeededAt });
    this.emit("session", { platformSessionId: id });
    this.emit("directory", {});
  }

  /** 会话页「提交并在空闲时部署」：记审计；会话 worktree 的提交与 main 的快进由 Web 服务的部署队列完成 */
  noteDeployRequest(platformSessionId: string, actor: string, r: { request: { id: string; sha: string }; committed?: string; rebased?: boolean; gateExhausted?: boolean }, auto = false): void {
    this.store.audit({ type: "deploy-request", platformSessionId, actor, requestId: r.request.id, sha: r.request.sha, ...(auto ? { auto: true } : {}), ...(r.committed ? { committed: r.committed } : {}), ...(r.rebased ? { rebased: true } : {}) });
    if (auto) {
      this.store.updateBinding(platformSessionId, x => {
        x.autoDeployment = { requestId: r.request.id, sha: r.request.sha, ...(r.gateExhausted ? { gateExhausted: true } : {}) };
      }, undefined, { bump: false });
    }
    // 用户手动点的部署在时间线上单独成段：先记一条「用户触发部署」，检测与结果通知按同一个部署请求接在它后面（自动重试不记）。
    if (!auto) {
      try {
        // 先记部署轮（占显示轮次号），再写开始记录，记录上带同一个显示轮次号
        const at = new Date().toISOString();
        const updated = this.store.updateBinding(platformSessionId, (x) => {
          const last = x.turns.at(-1);
          if (last) delete last.deployFailure;
          delete x.deployBaselineWait;
          if (!(x.deployRounds ??= []).some(d => d.requestId === r.request.id)) x.deployRounds.push({ requestId: r.request.id, sha: r.request.sha, at });
        }, undefined, { bump: false });
        const displayTurnNo = presentRounds(updated.turns, updated.deployRounds, this.upgradeRoundOffset(updated)).deployRounds.find(d => d.requestId === r.request.id)?.displayTurnNo;
        this.recordSystemNotice(platformSessionId, {
          idempotencyKey: deployStartKey(r.request.id),
          text: `${DEPLOY_START_MARK} 用户触发部署：${r.request.sha.slice(0, 7)}\n部署请求：${r.request.id}\n请求提交：${r.request.sha}`
        }, actor, displayTurnNo);
      } catch { /* 只是少一条时间线记录，不影响部署本身 */ }
    }
    // 部署已登记：排队 / 等待 / 部署中期间列表的下一步是看部署结果，旧的推荐操作标签不再展示。
    // 部署结束会发回结果通知并重新生成快捷回复，到时的推荐操作再写入。
    if (this.store.binding(platformSessionId)?.quickAction) {
      this.store.updateBinding(platformSessionId, (x) => { delete x.quickAction; }, undefined, { bump: false });
      this.emit("directory", {});
    }
  }

  /** 平台删除：只删平台数据，不删除原生 transcript（V28-18） */
  deletePlatformData(platformSessionId: string, actor: string, options: { roomControl?: boolean } = {}): void {
    const b = this.managed(platformSessionId);
    if (this.worktreeCleanups.has(platformSessionId)) throw new RuntimeError("worktree 正在清理，请稍后删除记录", 409, "RT_BUSY");
    if (b.roomRef && !options.roomControl) throw new RuntimeError("请在群聊中删除成员平台记录", 409, "ROOM_OWNED");
    if (this.running.has(b.platformSessionId)) throw new RuntimeError("运行中的会话不能删除", 409, "RT_BUSY");
    this.localDataGrants.delete(platformSessionId);
    this.reapSessionPreviews(b.workspace);
    this.store.deleteBinding(platformSessionId);
    this.attachments.removeSession(platformSessionId);
    void this.closeCapabilityHttp(platformSessionId);
    // 对比组里的通道：一并删掉它的 worktree（其余通道不受影响）
    const g = b.comparisonRef ? this.store.comparison(b.comparisonRef.groupId) : undefined;
    const lane = g?.lanes.find((l) => l.laneNo === b.comparisonRef?.laneNo);
    if (g?.worktree && !g.worktree.cleanedAt && lane?.worktree) void removeWorktree(g.worktree.repoRoot, lane.worktree.path).catch((e) => console.error("删除通道 worktree 失败：", e));
    this.store.audit({ type: "delete-platform-data", platformSessionId, nativeSessionId: b.nativeSessionId ?? null, actor });
    this.emit("directory", {});
  }

  /* ============================ 部署排空与重启核对 ============================ */

  activity(): { draining: boolean; active: Array<{ platformSessionId: string; title: string; status: string; workspace: string; turnNo?: number }>; pendingApprovals: number; queued: number; dispatching: number; unknownOps: number } {
    // 还有排队消息要自动发送的会话也算在忙：空闲时部署不应卡在两条排队消息之间
    const active = this.store.allBindings().filter((b) => ACTIVE.includes(b.status) || !!b.turns.at(-1)?.completionPending || this.running.has(b.platformSessionId) || (b.outbox?.some(m => !m.scheduledFor || Date.parse(m.scheduledFor) <= Date.now()) && !b.outboxPaused && !b.archived && !b.conflict))
      .map((b) => ({ platformSessionId: b.platformSessionId, title: b.title, status: b.status, workspace: b.workspace, ...(this.running.get(b.platformSessionId) ? { turnNo: this.running.get(b.platformSessionId)!.turnNo } : {}) }));
    const ops = this.store.allOperations();
    const uncertain = new Set(ops.filter(o => o.state === "unknown").map(o => o.operationId));
    const runningIds = new Set([...this.running.values()].map(r => r.operationId));
    const released = new Set<string>();
    for (const scope of new Set(this.store.allBindings().map(b => b.identityScopeId))) {
      try {
        const ledger = this.sharedSlots.inspect(scope);
        if (ledger && "status" in ledger) uncertain.add(`scope-unavailable:${scope}`);
        else for (const reservation of ledger?.reservations ?? []) {
          if (reservation.status === "released") released.add(reservation.operationId);
          else if (reservation.status === "unknown" || reservation.status === "reserved" && (reservation.ownerId !== this.slotOwner || !runningIds.has(reservation.operationId))) uncertain.add(reservation.operationId);
        }
      } catch { uncertain.add(`scope-unavailable:${scope}`); }
    }
    // 结果未知的操作，名额已凭终态依据释放（进程退出、未执行或人工核实）：不再算部署要等的未知项；操作记录本身仍是未知
    for (const id of released) if (!runningIds.has(id)) uncertain.delete(id);
    return {
      draining: this.draining, active, pendingApprovals: this.pendingApprovals().length,
      queued: ops.filter((o) => (o.state === "queued" || o.state === "prepared") && this.pendingPrompts.has(o.operationId)).length,
      // 后台检出 worktree 也算派发中：部署要等它结束，不能在检出一半时重启
      dispatching: ops.filter((o) => o.state === "dispatching").length + this.preparingWorktrees.size,
      unknownOps: uncertain.size
    };
  }

  /** 强制部署：列出并中断受影响的会话，持久化审计与状态，失效审批 */
  async forceStop(reason: string, actor: string): Promise<{ affected: string[] }> {
    const affected: string[] = [];
    for (const [pid, run] of [...this.running]) {
      affected.push(pid);
      this.sharedSlots.markUnknown(this.store.binding(pid)!.identityScopeId, run.operationId, "Forced stop requested; native termination unconfirmed");
      run.stopRequested = false;
      void run.handle?.interrupt().catch(() => {});
      this.running.delete(pid);
      this.finishTurn(pid, run.turnNo, { status: "unknown", reason: `${reason}：停止请求已发送，原生终态等待核对` }, false);
      this.store.stepOperation(run.operationId, "force-stopped", reason, "unknown");
    }
    for (const o of this.store.allOperations()) {
      if ((o.state === "queued" || o.state === "prepared") && this.pendingPrompts.has(o.operationId)) {
        this.pendingPrompts.delete(o.operationId);
        this.store.stepOperation(o.operationId, "cancelled", reason, "failed", `${reason}：排队中的请求未发出（未执行）`);
        const binding = this.store.binding(o.platformSessionId); if (binding) this.retireQueue(o, binding);
        if (o.turnNo) this.finishTurn(o.platformSessionId, o.turnNo, { status: "cancelled", reason }, true);
        affected.push(o.platformSessionId);
      }
    }
    for (const a of this.pendingApprovals()) this.settleApproval(a.approvalId, "invalidated", { approve: false, reason });
    this.store.audit({ type: "force-stop", reason, actor, affected });
    return { affected: [...new Set(affected)] };
  }

  /** Reconcile host-owned uncertain effects against the exact authenticated native source; never replay. */
  reconcileSharedReservations(): Promise<void> {
    if (this.sharedReconciliation) return this.sharedReconciliation;
    this.sharedReconciliation = this.scanSharedReservations().finally(() => { this.sharedReconciliation = undefined; });
    return this.sharedReconciliation;
  }

  private matchesNativeTerminal(b: SessionBinding, turn: TurnRecord, fp: NativeFingerprint | undefined, delivered: boolean | undefined): boolean {
    if (delivered !== true || fp?.active !== false || fp.terminalObserved !== true || !["completed", "failed", "interrupted"].includes(fp.lastTurnStatus ?? "")) return false;
    return b.runtimeKind === "codex" ? !!turn.nativeTurnId && fp.lastTurnId === turn.nativeTurnId : b.runtimeKind === "pi" && fp.lastClientMessageId === turn.clientMessageId;
  }

  private async scanSharedReservations(): Promise<void> {
    const profiles = new Map<RuntimeKind, RuntimeProfile>();
    for (const scope of new Set(this.store.allBindings().map(b => b.identityScopeId))) {
      let ledger: ReturnType<SharedSlots["inspect"]>;
      try { ledger = this.sharedSlots.inspect(scope); }
      catch (error) { console.error(`Shared account reconciliation held (${scope}):`, error); continue; }
      if (!ledger || "status" in ledger) continue;
      for (const reservation of ledger.reservations.filter(r => r.status !== "released")) {
        const op = this.store.operation(reservation.operationId), b = op && this.store.binding(op.platformSessionId);
        const turn = b?.turns.find(t => t.operationId === op?.operationId && t.turnNo === op?.turnNo);
        if (!op || !b || !turn || this.running.has(b.platformSessionId) || b.identityScopeId !== scope || reservation.projectId !== (b.projectRef ?? b.platformSessionId) || !op.steps.some(s => s.step === "shared-slot-reserved" && s.detail === scope)) continue;
        try {
          this.sharedSlots.markUnknown(scope, op.operationId, "Awaiting exact authenticated native terminal observation");
          if (!b.nativeSessionId) continue;
          let profile = profiles.get(b.runtimeKind);
          if (!profile) { profile = await this.probe(b.runtimeKind); profiles.set(b.runtimeKind, profile); }
          if (profile.state !== "executable" || profile.identity?.identityScopeId !== scope) continue;
          const driver = this.driver(b.runtimeKind);
          const delivered = await driver.findClientMessage(b.nativeSessionId, turn.clientMessageId, { workspace: b.workspace });
          const fp = await driver.fingerprint(b.nativeSessionId, { workspace: b.workspace, ...(b.nativeFingerprint ? { previous: b.nativeFingerprint.value } : {}) });
          if (!this.matchesNativeTerminal(b, turn, fp, delivered)) continue;
          const status = fp!.lastTurnStatus as "completed" | "failed" | "interrupted";
          const reason = `原生记录已核对原操作终态：${status}`;
          this.store.stepOperation(op.operationId, "shared-slot-reconciled", JSON.stringify({ nativeSessionId: b.nativeSessionId, nativeTurnId: turn.nativeTurnId ?? null, clientMessageId: turn.clientMessageId, identityScopeId: scope, fingerprint: fp!.value, status }), "confirmed", reason);
          this.observeSlot(op, b, "completed");
          this.store.updateBinding(b.platformSessionId, x => {
            const t = x.turns.find(t => t.operationId === op.operationId)!;t.status = status;t.statusReason = reason;t.endedAt = new Date().toISOString();
            if (x.turns.at(-1)?.operationId === op.operationId) { x.status = status === "interrupted" ? "interrupted" : "idle";x.statusReason = reason; }
            if (!x.conflict) x.nativeFingerprint = { value: fp!.value, checkedAt: new Date().toISOString() };
          });
          this.store.upsertEvent(b.platformSessionId, { key: turn.nativeTurnId ? `turn:${turn.nativeTurnId}` : `platform:turn-end:${turn.turnNo}`, kind: "turn-status", status, text: reason, turnNo: turn.turnNo, source: "history", parserVersion: PROJECTION_VERSION, availability: "recorded", recordedAt: new Date().toISOString() });
          this.emit("session", { platformSessionId: b.platformSessionId });
        } catch (error) { console.error(`Shared native reconciliation held (${op.operationId}):`, error); }
      }
    }
    this.flushSlotFacts();
    this.schedule();
  }

  /**
   * 方案 A 的重启核对：runtime 进程随旧 Web 进程结束。
   * - 未发出的请求标为未执行（不自动重发）
   * - dispatching 的按原生记录核对首轮是否送达；无法判断标 unknown
   * - 受共享名额管理的 turn 无精确终态 → unknown并保留占用；审批全部失效
   * - 从原生记录补读事件
   */
  async recover(): Promise<void> {
    const reason = "平台服务重启：runtime 进程随服务结束";
    for (const a of this.store.allApprovals()) {
      if (a.state === "pending") { a.state = "invalidated"; a.decidedAt = new Date().toISOString(); this.store.putApproval(a); }
    }
    // 旧记录里额度 / 限流被当成普通失败、会话又回到空闲；升级后按同一口径改成被中断，列表与详情直接显示中断标签。
    for (const b of this.store.allBindings()) {
      if (b.status !== "idle" || !b.nativeSessionId) continue;
      const last = b.turns.at(-1);
      if (last?.status !== "failed" || !last.statusReason || !QUOTA_FAILURE.test(last.statusReason)) continue;
      this.store.updateBinding(b.platformSessionId, (x) => {
        const t = x.turns.at(-1)!;
        t.status = "interrupted";
        t.quotaFailure = true;
        x.status = "interrupted";
        x.statusReason = `本轮被中断：${t.statusReason ?? "额度 / 限流"}`;
      });
    }
    const touched = new Set<string>();
    for (const op of this.store.allOperations()) {
      if (op.state === "prepared" || op.state === "queued") {
        if (op.imageInput && this.store.binding(op.platformSessionId)) {
          try {
            const i = op.imageInput;
            this.attachments.restoreReferences(i.attachmentIds, i.owner, op.platformSessionId);
            const turn = this.store.binding(op.platformSessionId)!.turns.find(t => t.operationId === op.operationId);
            if (!turn) throw new Error("图片消息轮次记录缺失");
            const attachments = this.attachments.resolve(i.attachmentIds, i.owner, op.platformSessionId);
            this.store.upsertEvent(op.platformSessionId, { ...(op.origin ? originFields(op.origin, op.segments) : {}), key: `user:${turn.clientMessageId}`, kind: "message", role: "user", text: bounded(i.prompt, LIMITS.message).text, attachments, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", recordedAt: op.createdAt, occurredAt: op.createdAt, turnNo: turn.turnNo });
            this.pendingPrompts.set(op.operationId, { prompt: i.prompt, attachmentIds: i.attachmentIds, model: i.model, effort: i.effort, presetSessionId: op.presetNativeId });
            continue;
          } catch (e) { this.store.audit({ type: "image-recovery-failed", operationId: op.operationId, reason: String(e) }); }
        }
        this.store.stepOperation(op.operationId, "restart", `${reason}；请求尚未发出，未执行，不自动重发`, "failed", "服务重启前未发出（未执行）");
        const b = this.store.binding(op.platformSessionId);
        if (b) {
          this.retireQueue(op, b);
          this.store.updateBinding(b.platformSessionId, (x) => {
            const t = x.turns.find((y) => y.turnNo === op.turnNo);
            if (t) { t.status = "cancelled"; t.statusReason = "服务重启前未发出，未执行"; t.endedAt = new Date().toISOString(); }
            x.status = x.nativeSessionId ? "idle" : "failed";
            x.statusReason = x.nativeSessionId ? "服务重启：排队中的一轮未发出，可重新发送" : "服务重启：创建请求未发出";
          });
        }
        continue;
      }
      if (op.state === "dispatching") touched.add(op.platformSessionId);
    }
    for (const b of this.store.allBindings()) {
      if (!this.store.allOperations().some(o => o.platformSessionId === b.platformSessionId && this.pendingPrompts.has(o.operationId)) && (ACTIVE.includes(b.status) || b.turns.some((t) => t.status === "running" || t.status === "waiting-input"))) touched.add(b.platformSessionId);
    }
    for (const pid of touched) {
      try { await this.reconcile(pid, reason); }
      catch (e) {
        this.store.updateBinding(pid, (x) => { x.status = "unknown"; x.observation = "stale"; x.statusReason = `重启后核对失败：${bounded((e as Error).message, 200).text}`; });
      }
    }
    for (const binding of this.store.allBindings()) {
      const last = binding.turns.at(-1);
      if (last?.completionPending) this.abortCompletionCheck(binding.platformSessionId, last.turnNo, "服务重启中断了交付检查，请继续本轮");
    }
    await this.reconcileSharedReservations();
    this.schedule();
    this.resumeOutboxesAfterRestart();
    await this.rearmQuotaResumes();
    for (const kind of RUNTIME_KINDS) {
      if (this.shouldAuthVerify(kind)) this.scheduleAuthVerify(kind, this.authAutoVerifyRetryMs);
    }
    this.reprobeChangedDrivers();
  }

  /** 部署排空解除（部署取消/失败）后，把因排空压住的首条消息接着发出去。 */
  private resumeHeldOutboxes(): void {
    for (const b of this.store.allBindings()) {
      if (!b.outbox?.length || !b.outboxPaused?.auto) continue;
      const last = b.turns.at(-1);
      if (b.status !== "idle" || (last && last.status !== "completed")) continue;
      this.store.updateBinding(b.platformSessionId, x => { if (x.outboxPaused?.auto) delete x.outboxPaused; }, undefined, { bump: false });
      void this.drainOutbox(b.platformSessionId);
    }
  }

  /**
   * 重启后的排队消息：上一轮已结束（正常 / 被人停止 / 失败）、会话空闲且队列没被人暂停（或只是因部署排空暂停）时接着发；
   * 其他情况（上一轮被重启打断、结果未知）暂停，等人确认。
   */
  private resumeOutboxesAfterRestart(): void {
    for (const b of this.store.allBindings()) {
      // 插话状态只对上一个进程里的那一轮有效
      if (b.outbox?.some(m => m.steering)) this.store.updateBinding(b.platformSessionId, x => { for (const m of x.outbox ?? []) delete m.steering; }, undefined, { bump: false });
      this.armReservation(b.platformSessionId);
      if (!b.outbox?.length || (b.outboxPaused && !b.outboxPaused.auto)) continue;
      const last = b.turns.at(-1);
      // 上一轮是人停止 / 失败后才排的消息（典型是预约）没有被这次重启打断；停止 / 失败当时若有排队消息，暂停已持久化（非自动），上面已跳过
      if (b.status === "idle" && (!last || ["completed", "cancelled", "failed"].includes(last.status))) {
        if (b.outboxPaused) this.store.updateBinding(b.platformSessionId, x => { delete x.outboxPaused; }, undefined, { bump: false });
        void this.drainOutbox(b.platformSessionId);
      } else if (!ACTIVE.includes(b.status)) this.pauseOutbox(b.platformSessionId, "服务重启时上一轮没有正常结束", true);
    }
  }

  private async reconcile(pid: string, reason: string): Promise<void> {
    const b = this.store.binding(pid)!;
    const driver = this.driver(b.runtimeKind);
    const op = this.store.operation(b.turns[b.turns.length - 1]?.operationId ?? "");
    const turn = b.turns[b.turns.length - 1];
    // Claude 预分配 ID：从操作记录里取回
    const preset = op?.presetNativeId ?? this.store.operation(b.creationOperationId)?.presetNativeId;
    const nativeId = b.nativeSessionId ?? (b.runtimeKind !== "codex" && b.runtimeKind !== "antigravity" && b.runtimeKind !== "qodercn" ? preset : undefined);
    if (!nativeId) {
      if (op?.state === "dispatching") this.store.stepOperation(op.operationId, "restart", `${reason}；没有收到原生 ID，无法确认是否已在 runtime 创建（不自动重发）`, "unknown", "结果未知");
      this.store.updateBinding(pid, (x) => {
        if (turn && (turn.status === "running" || turn.status === "waiting-input" || turn.status === "queued")) { const t = x.turns.find((y) => y.turnNo === turn.turnNo)!; t.status = "unknown"; t.statusReason = "服务重启时还没有原生 ID"; }
        x.status = "unknown"; x.statusReason = "服务重启：原生会话是否已创建无法确认；不会自动重发首条消息"; x.observation = "partial";
      });
      return;
    }
    const delivered = turn ? await driver.findClientMessage(nativeId, turn.clientMessageId, { workspace: b.workspace }).catch(() => undefined) : undefined;
    if (!b.nativeSessionId && delivered) this.bindNative(pid, nativeId, { modelSource: "重启核对" });
    if (!b.nativeSessionId && delivered === false) {
      if (op) this.store.stepOperation(op.operationId, "restart", `${reason}；已核对原生记录：首条消息未送达，未执行`, "failed", "未送达（已核对）");
      this.store.updateBinding(pid, (x) => {
        const t = x.turns.find((y) => y.turnNo === turn?.turnNo); if (t) { t.status = "failed"; t.statusReason = "未送达（已核对原生记录）"; t.endedAt = new Date().toISOString(); }
        x.status = "failed"; x.statusReason = "服务重启：已核对，原生会话未创建";
      });
      return;
    }
    const previous = b.nativeFingerprint?.value;
    const fp = await driver.fingerprint(nativeId, { workspace: b.workspace, ...(previous ? { previous } : {}) }).catch(() => undefined);
    let status: TurnRecord["status"] = op?.steps.some(s => s.step === "shared-slot-reserved") ? "unknown" : "interrupted";
    let why = `${reason}，本轮没有结束记录`;
    if (turn && this.matchesNativeTerminal(b, turn, fp, delivered) && !op?.steps.some(s => s.step === "shared-slot-reserved")) {
      const s = fp!.lastTurnStatus;
      if (s === "completed" || s === "failed" || s === "interrupted") { status = s === "completed" ? "completed" : s === "failed" ? "failed" : "interrupted"; why = `重启后核对原生 turn 状态：${s}`; }
    }
    if (delivered === undefined) { status = "unknown"; why = `${reason}；无法核对本轮是否送达`; }
    if (op && (op.state === "dispatching")) this.store.stepOperation(op.operationId, "restart", why, delivered ? "confirmed" : "unknown");
    if (turn && (turn.status === "running" || turn.status === "waiting-input" || turn.status === "queued")) {
      this.store.updateBinding(pid, (x) => {
        const t = x.turns.find((y) => y.turnNo === turn.turnNo)!;
        t.status = status; t.statusReason = why; t.endedAt = new Date().toISOString();
        x.status = status === "completed" || status === "failed" ? "idle" : status === "unknown" ? "unknown" : "interrupted";
        x.statusReason = status === "interrupted" ? "服务重启中断了本轮：可显式续聊（沿原 ID 新建一轮，不重放原 turn）" : why;
      });
      this.store.upsertEvent(pid, { key: turn.nativeTurnId ? `turn:${turn.nativeTurnId}` : `platform:turn-end:${turn.turnNo}`, kind: "turn-status", status, text: why, turnNo: turn.turnNo, source: "platform", parserVersion: PROJECTION_VERSION, availability: "recorded", recordedAt: new Date().toISOString() });
    }
    else if (ACTIVE.includes(this.store.binding(pid)!.status)) {
      // 没有进行中的一轮却停在运行中（迟到的状态信号留下的）：按最后一轮的结果改回
      this.store.updateBinding(pid, (x) => { x.status = x.nativeSessionId ? "idle" : "unknown"; x.statusReason = `重启核对：没有进行中的一轮（最后一轮${turn ? `：${turn.status}` : "不存在"}）`; });
    }
    await this.backfill(pid).catch(() => {});
    // 回补后重新取指纹：回补本身不算外部写入
    const fp2 = await driver.fingerprint(nativeId, { workspace: b.workspace, ...(previous ? { previous } : {}) }).catch(() => undefined) ?? fp;
    if (fp2 && !this.store.binding(pid)?.conflict) this.store.updateBinding(pid, (x) => { x.nativeFingerprint = { value: fp2.value, checkedAt: new Date().toISOString() }; }, undefined, { bump: false });
    this.store.audit({ type: "recovered", platformSessionId: pid, turnStatus: status });
  }

  /** Let native cleanup persist its exit evidence before the web process exits. A deadline never releases capacity. */
  async shutdownAndWait(timeoutMs = 30_000): Promise<void> {
    this.shutdown();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled([...this.dispatches]),
        new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      this.flushSlotFacts();
      this.store.flushBindings();
    }
  }

  shutdown(): void {
    this.emit("shutdown");
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.codexDecisions.close();
    this.localDataGrants.clear();
    for (const pid of [...this.uiPreviews.keys()]) this.stopUiPreview(pid);
    // 会话级 MCP 端点的令牌随进程失效：关机即关端口，不等最后一条连接超时。
    for (const sessionId of [...this.capabilityHttp.keys()]) void this.closeCapabilityHttp(sessionId);
    if (this.ownsPrivacyProxy && this.privacyProxy) {
      void this.privacyProxy.close().catch(() => {});
      this.privacyProxy = undefined;
      this.ownsPrivacyProxy = false;
    }
    for (const timer of this.reservationTimers.values()) clearTimeout(timer);
    this.reservationTimers.clear();
    this.titleWorker?.stop();
    this.draining = true;
    this.finishQueuedOnDrain = false;
    try { this.schedule(); } catch (error) { console.error("Runtime shutdown scheduling held:", error); }
    if (this.slotTimer) clearInterval(this.slotTimer);
    if (this.binaryWatchTimer) { clearInterval(this.binaryWatchTimer); this.binaryWatchTimer = undefined; }
    for (const t of this.upgradeRetryTimers.values()) clearTimeout(t);
    this.upgradeRetryTimers.clear();
    if (this.stallTimer) { clearInterval(this.stallTimer); this.stallTimer = undefined; }
    this.stalls.clear();
    for (const timer of this.continuationTimers.values()) clearTimeout(timer);
    this.continuationTimers.clear();
    this.continuationFinalizers.clear();
    for (const [pid, run] of this.running) {
      void run.closeBrowser?.();
      try { this.sharedSlots.markUnknown(this.store.binding(pid)!.identityScopeId, run.operationId, "Host shutdown; native termination unconfirmed"); } catch (error) { console.error("Shared slot shutdown observation failed:", error); }
    }
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = undefined; }
    try { this.store.flushBindings(); } catch (error) { console.error("Runtime shutdown bookkeeping held:", error); }
    for (const d of Object.values(this.drivers)) {
      try { d?.shutdown(); } catch (error) { console.error("Native driver shutdown failed; termination remains unconfirmed:", error); }
    }
    for (const [, p] of this.pending) clearTimeout(p.timer);
    for (const t of this.quotaTimers.values()) clearTimeout(t);
    this.quotaTimers.clear();
    for (const t of this.authVerifyTimers.values()) clearTimeout(t);
    this.authVerifyTimers.clear();
  }
}

/** 本机终端继续原生会话的命令：Codex 用验证过的绝对路径（用户 shell 里不一定有 codex） */
export function resumeCommand(kind: RuntimeKind, nativeId: string, workspace: string, binaryPath?: string, nativeSessionPath?: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const nativeArg = /^[A-Za-z0-9_-]+$/.test(nativeId) ? nativeId : q(nativeId);
  const codex = binaryPath && binaryPath.startsWith("/") ? q(binaryPath) : "codex";
  return kind === "codex" ? `cd ${q(workspace)} && ${codex} resume ${nativeArg}` : kind === "antigravity" ? `cd ${q(workspace)} && ${binaryPath ? q(binaryPath) : "agy"} --conversation ${nativeArg}` : kind === "qodercn" ? `cd ${q(workspace)} && ${binaryPath ? q(binaryPath) : "qodercn"} --resume ${nativeArg}` : kind === "pi" ? `cd ${q(workspace)} && ${binaryPath ? q(binaryPath) : "pi"} --session ${q(nativeSessionPath ?? nativeId)}` : `cd ${q(workspace)} && claude --resume ${nativeArg}`;
}

function digest(v: unknown): string {
  return createHash("sha256").update(stableStringify(v)).digest("hex").slice(0, 16);
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
}

export type { UsageRecord };

/** 首条消息先提供一个可读的短标题，后续原生标题回报可替换。 */
function autoSessionTitle(prompt: string): string {
  const first = prompt.trim().split(/[\n。！？!?]/u)[0]?.replace(/^#+\s*|^[-*]\s+/g, "").replace(/\s+/g, " ").trim() || "新会话";
  const chars = Array.from(first);
  return chars.length > 32 ? `${chars.slice(0, 32).join("")}…` : first;
}
