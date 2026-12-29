// deploy-when-idle.mjs 里给 Web 服务与测试用的导出（脚本本身是纯 JS，部署前不需要编译）
export interface WhenIdleRequest {
  taskId?: never;
  confirmedAt?: string;
  action?: "rollback"; expectedLive?: string;
  id: string; sha: string; ref: string; subject?: string; repo: string;
  requestedAt: string; deadline: string; liveAtRequest: string | null; notifySession: string | null;
  /** 发起部署的会话 runtime（Web 服务登记时写入；命令行请求可能没有） */
  runtimeKind?: string;
  /** 部署成功后要快进到 sha 的分支（会话页「提交并在空闲时部署」），以及登记时它的位置 */
  ffBranch?: string; ffFrom?: string;
  /** 紧急绕过界面检查门禁的原因（命令行 --design-polish-bypass；网页按钮不带） */
  designPolishBypass?: string;
  /** 守候进程已开始部署它；进入 switching 后不能取消 */
  startedAt?: string;
  /** 部署目录与运行版本核对失败时保留原请求，恢复后清掉。 */
  slotProblem?: string;
  singleStage?: boolean;
  previewJobId?: string;
  baselineRed?: BaselineRedState | null;
  file: string;
}
export interface WhenIdleDirs { root: string; home: string; requests: string; pidFile: string; log: string }
export function whenIdleDirs(root?: string): WhenIdleDirs;
export const LOG_KEEP_DAYS: number;
/** 清掉被打断的守候进程留下的集成工作区和 pi-deploy/integration-* 分支；repo 推断不出来时返回里没有 repo */
export function sweepIntegration(root?: string, opts?: { repo?: string; branch?: string }): { dirs: number; branches: number; repo?: string };
/** 清掉超过保留期的部署 / 预发 / 回滚日志（含 .gate.json）；返回清掉的个数 */
export function pruneOldLogs(root?: string, now?: number, keepDays?: number): number;
export function readRequests(root?: string): WhenIdleRequest[];
/** 标记请求已开始部署（startedAt）或退回等待（undefined）：列表页相应显示「部署中」/「待部署」 */
export function markRequests<T extends { file: string; sha: string }>(qs: T[], startedAt: string | undefined, update?: Pick<Partial<WhenIdleRequest>, "baselineRed" | "deadline" | "slotProblem" | "singleStage" | "previewJobId">): T[];
export function watcherPid(root?: string): number | undefined;
export function liveCommit(root?: string): string | undefined;
export function commitSubject(repo: string, sha: string): string | undefined;
export function isAncestor(repo: string, a: string, b: string): boolean;
export function cancelRequest(id: string, root?: string): { ok: true; request: WhenIdleRequest } | { ok: false; code: "NOT_FOUND" | "STARTED"; message: string };
export function enqueue(input: { confirmedAt?: string; repo: string; sha: string; ref?: string; notifySession: string; runtimeKind?: string; hours?: number; root?: string; startWatcher?: boolean; action?: "rollback"; expectedLive?: string; ffBranch?: string; ffFrom?: string ; designPolishBypass?: string }):
  { request: Omit<WhenIdleRequest, "file">; live: string | undefined; watcherPid: number | undefined; log: string };

export function resolveRequester(input: { explicit?: string; envId?: string; cwd: string; active: Array<{ platformSessionId: string; workspace?: string }> }): { id?: string; how?: string; why?: string };
export function busyReasons(input: { activity: unknown; piTasks: number; locked: boolean; vitest: number; preparing?: boolean }): string[];
export function planDeploy<T extends { sha: string }>(requests: T[], live: string | undefined, isAncestor: (a: string, b: string) => boolean): { done: T[]; rejected: T[]; target: string | undefined; covered: T[] };
export function notifyPrompt(input: { outcome: "ok" | "already-live" | "rejected" | "failed" | "expired" | "gate-retry"; sha: string; subject: string; live?: string; logFile: string; detail?: string; requestSha?: string; requestId?: string; attempt?: number; max?: number }): string;
export function notifyKey(requestId: string): string;
/** 先记录平台结果，再按需唤醒模型；delivery 用于隔离实际通知传输。 */
export function notify(q: Pick<WhenIdleRequest, "id" | "sha" | "notifySession" | "subject"> & { requestSha?: string }, outcome: Parameters<typeof notifyPrompt>[0]["outcome"], extra: { logFile?: string; live?: string; detail?: string; attempt?: number; max?: number }, delivery?: {
  record: (session: string, key: string, text: string, outcome: string) => Promise<boolean>;
  send: (session: string, key: string, text: string, outcome: string, fields?: Parameters<typeof notifyPrompt>[0]) => Promise<unknown>;
  retry: (q: unknown, text: string, extra: unknown, fields?: Parameters<typeof notifyPrompt>[0]) => Promise<unknown>;
}): Promise<unknown>;

/** 需要唤醒会话的部署结果 / 集成冲突：脚本写记录、只报 id，服务端读记录生成消息（会话流 V3.2 §4.4） */
export type DeployReportType = "deploy-outcome" | "deploy-integration";
export const DEPLOY_REPORT_TYPES: readonly DeployReportType[];
export interface DeployReportRecord { type: DeployReportType; requestId: string; session: string; key?: string; fields: Record<string, unknown>; createdAt?: string }
export function writeDeployOutcome(record: Omit<DeployReportRecord, "createdAt">, root?: string): void;
export function readDeployOutcome(type: string, requestId: string, root?: string): DeployReportRecord | undefined;

export function shouldWakeSessionForDeploy(outcome: "ok" | "already-live" | "rejected" | "failed" | "expired" | "gate-retry", detail?: string): boolean;
export function failureHints(logText: string, gate?: unknown): string[];
export function failureStepOf(input?: {code?: number; gate?: unknown; logText?: string; note?: string; conflicts?: string[]; integration?: boolean}): string;
export function waivedNote(logText: string): string;
export interface FastForwardResult { result: "moved" | "contained" | "checked-out" | "diverged" | "failed" | "unchanged"; tip?: string; where?: string[]; detail?: string }
export function fastForwardAfterDeploy(repo: string, branch: string, target: string): FastForwardResult;
export function branchSyncBlocker(repo: string, branch: string, target?: string): { where?: string[]; detail: string } | undefined;
export function ffNote(input: { branch: string; sha: string; outcome: "ok" | "failed"; ff?: FastForwardResult }): string;
export function shouldYieldCutover(repo: string, sha: string, root?: string): boolean;
export function runDeploy(repo: string, sha: string, logFile: string, root?: string, syncBranches?: string[], options?: { coveredIds?: string[]; action?: "rollback"; expectedLive?: string; stageOnly?: boolean; failureBase?: string; args?: string[]; env?: Record<string, string>; timeline?: { queuedAt?: string; startedAt: string; stagedAt: string } }): Promise<number>;
/** 一批请求切换前的节点时间（登记 → 预发检查开始 → 预发完成） */
export function stagingTimeline(requests: Array<{ id: string; requestedAt?: string }>, staged: StagedState | undefined): { queuedAt?: string; startedAt: string; stagedAt: string } | undefined;
/** 叠加预发（when-idle/staged.json）：逐个叠加请求，最后一次切换 */
export interface StagedState { frozen?: boolean; sha: string; ids: string[]; skipped: Record<string, { sha: string; at: string; detail: string }>; live?: string; stale?: boolean; at?: string; timeline?: Record<string, { startedAt: string; stagedAt: string }> }
export const CUTOVER_WAIT_SECONDS: number;
export const STAGED_REF: string;
export function readStaged(root?: string): StagedState | undefined;
export function writeStaged(state: Omit<StagedState, "at">, root?: string): void;
export function clearStaged(root?: string): void;
export function keepStagedRef(repo: string, sha: string): void;
export function retireStagedRef(repo: string, sha?: string, branch?: string): void;
export function planStaging<T extends { id: string; sha: string }>(input: { now?: number; requests: T[]; live: string | undefined; staged: StagedState | undefined; isAncestor: (a: string, b: string) => boolean; isCooling?: (request: T, base?: string) => boolean }):
  | { action: "reset"; reason: string; dependent: [] }
  | { action: "stage"; request: T; base: string | undefined; dependent: Array<{ request: T; on: string }> }
  | { action: "cutover"; sha: string; covered: T[]; dependent: Array<{ request: T; on: string }> }
  | { action: "refresh"; sha: string; covered: T[]; dependent: [] }
  | { action: "idle"; dependent: Array<{ request: T; on: string }> };
export function settleDeploy<T extends Omit<WhenIdleRequest, "file"> & { file: string }>(input: { repo: string; sha: string; code: number; covered: T[]; logFile: string; root?: string }):
  { ok: boolean; live: string | undefined; ff: Record<string, FastForwardResult>; notes: Array<{ q: T; outcome: "ok" | "failed"; extra: { live?: string; logFile: string; detail?: string } }> };
export const BUSY_EXIT: number;
export const TESTS_FAILED_EXIT: number;
export const BASELINE_RED_EXIT: number;
export const BASELINE_RED_COOLDOWN_MS: number;
/** 门禁发现失败的测试线上版本同样红：冷却状态跟随请求。 */
export interface BaselineRedState { live?: string; branchTip?: string; base?: string; target?: string; requestId?: string; files: string[]; at: string; logFile?: string }
export function parseBaselineRed(logText: string): { files: string[]; base?: string } | undefined;
export function waivedNote(logText: string): string;
export function writeBaselineRed(state: Omit<BaselineRedState, "at"> & { at?: string }, root?: string): void;
export function readBaselineRed(root?: string): BaselineRedState | undefined;
export function clearBaselineRed(root?: string): void;
export function holdForBaselineRed<T extends { file: string; sha: string }>(input: { repo: string; branch: string; target: string; covered: T[]; logFile: string; root?: string; inputs?: { live?: string; base?: string; branchTip?: string } }): { covered: T[]; files: string[] };
export function baselineRedHolds(state: BaselineRedState | undefined, now: { live?: string; branchTip?: string; target?: string; base?: string }, nowMs?: number): boolean;
export function baselineRedForRequest(request: Pick<WhenIdleRequest, "action" | "baselineRed" | "id" | "sha">, legacy?: BaselineRedState): BaselineRedState | undefined;
export function baselineRedWait(request: Pick<WhenIdleRequest, "sha">, state: BaselineRedState | undefined, now: { live?: string; base?: string; branchTip?: string }, nowMs?: number): BaselineRedState | undefined;
export function requestDeadline(request: Pick<WhenIdleRequest, "deadline">, state?: BaselineRedState, nowMs?: number): number;

/** 合并后自动补检的结果：ran=false 表示没法补检（缺检查器、依赖准备失败）。 */
export interface RecheckResult { ran: boolean; ok?: boolean; detail: string }
export type RecheckRunner = ((input: { path: string; root: string }) => RecheckResult) & { available?: (root: string) => boolean };
/** 用线上槽位 current/ 的检查器补检候选工作区，写宿主的界面检查台账与发布证据台账。 */
export const recheckDesign: ((input: { path: string; root?: string; timeoutSec?: number; prepare?: boolean }) => RecheckResult) & { available: (root?: string) => boolean };
export type UiGateVerdict = { status: string; claim?: string; detail?: string; pending?: unknown[]; reused?: number; pages?: number; problems?: number; partial?: string[]; unverified?: string; durationMs?: number } | { error: string };
export type UiGateExec = (script: string, args: string[], opts?: { timeoutSec?: number; root?: string }) => UiGateVerdict;
export type UiGateResult = undefined | null | { ok: false; conflicts: string[]; gate: "design-polish"; detail: string } | { gate: "design-polish"; bypassed: string } | { note: string };
export type UiGateRunner = ((input: { repo: string; baseline: string; sha: string; root?: string; bypass?: { reason: string; note?: string }; worktree: () => { path: string; cleanup?: () => void }; prepare?: boolean; exec?: UiGateExec }) => UiGateResult) & { available?: (root?: string) => boolean };
/** 界面检查（合并后查一次）：调线上槽位 current/scripts/design-ui-gate.mjs 并读结论；线上没有这份脚本返回 undefined。 */
export const designUiGate: UiGateRunner & { available: (root?: string) => boolean };
export function integrateDeploy(input: { repo: string; target: string; additional?: string[]; live?: string; branch?: string; root?: string; designPolishBypass?: { reason: string; note?: string }; designEvidenceBypass?: { reason: string; note?: string }; /** 界面门禁没过时的自动补检；false 关掉 */ recheck?: RecheckRunner | false; /** 合并后查一次的界面检查（线上有脚本才用）；false = 只走旧门禁 */ uiGate?: UiGateRunner | false }): { ok: true; sha: string; branch: string; cleanup(): void; /** 界面检查只是部分验证 / 没跑起来时的说明 */ designUiNote?: string; /** 界面检查门禁被紧急绕过时的说明 */ designPolishBypass?: string; /** 发布门禁证据被紧急绕过时的说明 */ designEvidenceBypass?: string; /** 集成时自动合并设计日志、被顺延的版本号 */ changelogRenumbered?: Array<{ title: string; from: string; to: string }> } | { ok: false; retry?: boolean; conflicts: string[]; detail: string; /** 被哪道设计门禁拦下（界面检查门禁 / 发布门禁证据） */ gate?: "design-polish" | "design-evidence"; /** 合并后自动补检的结论 */ recheck?: string };
/** 发布门禁证据（WP7）：候选指纹、生效 revision、规则版本、依赖与配置都要和证据台账里的记录对得上才放行；控制目录里没有脚本时不拦。 */
export function designEvidenceGap(repo: string, baseline: string, sha: string, options?: { root?: string; bypass?: { reason: string; note?: string } }): { ok: false; conflicts: string[]; gate: "design-evidence"; detail: string } | { gate: "design-evidence"; bypassed: string } | null;
/** 去掉失败原因句末的标点，便于拼进整句通知 */
export function failureSentence(detail: unknown): string;
export function resolveIntegratedAssetConflicts(text: string): string | undefined;
export const MECHANICAL_CONFLICT_FILES: string[];
export function isMechanicalConflictFile(file: string): boolean;
export function resolveMechanicalConflicts(path: string, conflicts: string[], run: (...args: string[]) => { status: number | null; stdout: string }): { renumbered: Array<{ title: string; from: string; to: string }> } | undefined;

/** 冲突自动解决：按会话记录的状态（Web 服务与守候进程共用） */
export interface AutoResolveState {
  session: string;
  phase: "resolving" | "queued" | "needs-human";
  /** 已自动处理的次数（发出解决冲突那一轮的次数） */
  attempts: number;
  max?: number;
  conflicts: string[];
  /** request：登记时变基冲突；integration：部署前集成冲突；gate：门禁失败后让会话修复（conflicts 里放失败文件） */
  stage: "request" | "integration" | "gate";
  /** 登记前的修复来源：预跑失败、提交前或登记时的文件检查、类型检查。正式门禁不写此字段。 */
  source?: "preflight" | "registration" | "typecheck";
  /** 同一部署的发起轮和此前修复轮，只用于核对宿主签发的截图补送。 */
  priorTurns?: number[];
  /** 仅自动发起的部署保留开关版本，手动确认的部署不受开关影响。 */
  autoDeploySince?: number;
  /** 冲突时会话分支的提交：那一轮结束后没有新提交、也没合进 main，说明会话没完成合并 */
  head?: string;
  branch?: string;
  /** resolving：解决冲突那一轮的操作 id */
  operationId?: string;
  /** queued：自动重新登记的请求 */
  requestId?: string;
  /** needs-human：为什么需要人 */
  reason?: string;
  /** resolving：那一轮被额度打断、平台已排好自动续聊，这是预计续聊的时刻（续聊开始后清掉，改跟续聊那一轮） */
  waitingQuota?: string;
  at: string;
}
export const AUTO_RESOLVE_MAX: number;
export function readAutoResolve(session: string, root?: string): AutoResolveState | undefined;
export function writeAutoResolve(state: Omit<AutoResolveState, "at">, root?: string): AutoResolveState;
export function clearAutoResolve(session: string, root?: string): void;
export function autoResolveKey(session: string, attempt: number): string;
export function autoResolvePrompt(input: { branch?: string; conflicts: string[]; attempt: number; max?: number; stage: "request" | "integration"; live?: string }): string;

/** 门禁失败后自动修复重试：重试链按会话记录（部署耗时、修复耗时、失败文件） */
export interface GateRetryAttempt { inputKey?: string; fingerprint?: string; sha: string; failedAt: string; /** 这次部署（准备 + 门禁）用了多久 */ deployMs?: number; phase?: string; files: string[]; fixStartedAt?: string; /** 会话修复用了多久（发出修复任务 → 自动重新登记部署） */ fixMs?: number }
export interface GateRetryChain { confirmedAt?: string; session: string; startedAt: string; attempts: GateRetryAttempt[]; updatedAt: string }
export const GATE_RETRY_MAX: number;
export function readGateRetry(session: string, root?: string): GateRetryChain | undefined;
export function writeGateRetry(state: Omit<GateRetryChain, "updatedAt">, root?: string): GateRetryChain;
export function clearGateRetry(session: string, root?: string): void;
export function gateRetryable(gate: unknown): boolean;
export function runDurationMs(root: string, sha: string): number | undefined;
export function formatDuration(ms: number | undefined): string;
export function gateRetrySummary(chain: GateRetryChain | undefined, finalMs?: number): string;

export function rollbackTarget(root?: string): { sha: string; live: string; subject: string } | undefined;
export function enqueueRollback(input: { repo: string; expectedLive: string; expectedSha: string; notifySession: string; runtimeKind?: string; root?: string; startWatcher?: boolean }): { request: WhenIdleRequest };

/** 目标提交里还没合并的设计变更日志片段（docs/design/changelog.d/*.md） */
export function pendingChangelogFragments(repo: string, target: string): string[];
export function designChangelogGap(repo: string, baseline: string, sha: string, opts?: { files?: string[] }): { ok: false; conflicts: string[]; detail: string } | null;
export function registrationChangelogGap(repo: string, sha: string, branch?: string): { ok: false; conflicts: string[]; detail: string } | null;
/** 在集成工作区里把片段编号并合并进 CHANGELOG.md */
export function compileChangelogFragments(path: string): { count: number } | { ok: false; detail: string };
export function assetVersion(absPath: string): string;
export function integratedAssetVersions(path: string, text: string): string;
export function checkDeployGate(
  input: { sessionId?: string | null; sha?: string; ref?: string; source?: string; action?: string },
  opts?: { baseUrl?: string; timeoutMs?: number; fetchImpl?: typeof fetch }
): Promise<{ allow: boolean; action: string; problems: string[]; fixes: string[] }>;
