import { DigestError, digestError } from './mail-digest-error.js';
import { modelSummarizer } from './mail-digest-model.js';
import { MailDigest } from './mail-digest.js';
import { mountBrowserSubscriptions } from './browser-subscriptions/index.js';
import { publishMailDigest } from './mail-digest-notification.js';
import * as local from './local-collections.js';
import { registerRuntimeAttachments } from './runtime-attachment-collections.js';
import { registerCommunications } from './communications-local-collections.js';
import { registerFootprints } from './footprints-local-collections.js';
import {LocalDataRegistry,CapabilityGateway,GatewayStore,FileVault} from '@pi-agent/capability-gateway';
import { parsePrivacyConfigJson, PrivacyConfigError, PrivacyGuardEngine, type PrivacyConfig } from '@pi-agent/privacy-guard';
import {mountCapabilityRoutes} from './capability-routes.js';
import {redact as redactCapabilityText} from '../../../packages/runtime-sessions/src/redact.js';
import type { ReleaseService } from './ui-preview-release.js';
import { CommunicationsStore } from './communications-store.js';
import { LocalCliInventory } from './local-cli-resources.js';
import { mountLinkPreviewRoutes } from './link-preview.js';
import { mountCommunicationsRoutes } from './communications-routes.js';
import { readOnlyPermissionMode } from '../../../packages/runtime-sessions/src/permissions.js';
import type { CalendarEvent } from "./calendar.js";
import { RuntimeRecordAuth, stableRecordRoot } from "./runtime-record-auth.js";
import { resolveRecordSources, relationSources } from "./note-relation-service.js";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { entryKey, parseEntryKey } from "./note-relations.js";
import { RelationError, type RelationContext } from "./note-relation-types.js";
import {RuntimeMemoryPort} from './memory/port.js';
import { MemorySyncService } from './memory/service.js';
import { mountMemoryRoutes } from './memory/routes.js';
import { PublicMemoryService } from './memory/public/service.js';
import { PublicMemoryStore } from './memory/public/store.js';
import { buildCatalog, projectAliasesOf, canonicalProjectOf } from './memory/public/projects.js';
import { mountPublicMemoryRoutes } from './memory/public/routes.js';
import { PipelineService, needsInstantIntake, pendingCountsOf, pipelineRoot } from './memory/public/pipeline/service.js';
import { memoryHeldNotice, memoryPendingNotice } from './memory/public/pending-notice.js';
import { MemoryHarnessService } from './memory/harness/service.js';
import type { AttentionItem } from './memory/harness/metrics.js';
import { MemoryAlignmentService } from './memory/alignment/service.js';
import { createRuntimeReader } from './memory/alignment/readers.js';
import { mountMemoryAlignmentRoutes } from './memory/alignment/routes.js';
import { VERDICT_FILE } from './memory/alignment/prompts.js';
import { launchPrioritizedSession } from './self-heal/executor.js';
import { mountMemoryHarnessRoutes } from './memory/harness/routes.js';
import { turnOrigin } from './development-harness/changes.js';
import { watchQuotaRecovery } from './runtime-quota-notifications.js';
import { mountArchitectureRoutes } from './memory/architecture/routes.js';
import { captureSessions } from './memory/public/pipeline/capture.js';
import { PipelineStore } from './memory/public/pipeline/store.js';
import { currentRulesOf } from './memory/public/pipeline/injection.js';
import { mountPipelineRoutes } from './memory/public/pipeline/routes.js';
import { gitTitleResolver } from './memory/public/pipeline/git-title.js';
import { createRuleJudge } from './memory/public/pipeline/rule-judge.js';
import { evidenceReaders } from './memory/public/pipeline/evidence-readers.js';
import { extractUserConfirmationFact } from '../../../packages/runtime-sessions/src/memory-probes.js';
import { RoomService } from "./room-service.js";
import { mountRoomRoutes } from "./room-routes.js";
/**
 * 控制台 HTTP 层（Hono）：接口 + 实时推送（SSE）+ 静态页面。
 *
 * 只监听 127.0.0.1。但"只监听本机"不等于安全：你浏览的任何网页都能让浏览器
 * 向 localhost 发请求。所以：
 *   - 校验 Host（防 DNS 重绑定：恶意域名解析到 127.0.0.1 后冒充同源）
 *   - 写操作校验 Origin（防跨站请求伪造：别的网页替你发起任务、替你点批准）
 */
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import type { Context } from "hono";
import type { IterationView } from "./note-iterations.js";
import { getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { ConsoleConflict, ConsoleError, ConsoleService } from "./console.js";
import type { PickFolderInput } from "./console.js";
import { NOTE_IMAGE_MAX_BYTES, NOTE_DOCUMENT_MAX_BYTES, NoteDocumentError, type NoteImage } from "./notes.js";
import { noteCalendarEvents, eventsInRange } from "./calendar.js";
import { pendingRepeatLabel, pendingScheduleHint } from "./note-schedule-pending.js";
import { validTimeZone, zoneDateKey, zoneDayStartMs } from "./platform-time.js";
import { adoptDeviceTimeZone, loadScheduleTimeZone, scheduleTimeZone, scheduleTimeZoneState, setScheduleTimeZone } from "./schedule-time-zone.js";
// 待办 / 日程的「今天」按实例「日程时区」（默认北京时间；schedule-time-zone.ts）。
const beijingDayStartMs = (day: string) => zoneDayStartMs(day, scheduleTimeZone());
const beijingDateKey = (value: Date) => zoneDateKey(value, scheduleTimeZone());
import type { DeepSeekRuntimeSession } from "./deepseek-usage.js";
import { readBilling, todayCost } from "./platform-billing.js";
import { STATS_DEFAULT_DAYS, STATS_MAX_DAYS, StatsService } from "./stats.js";
import { turnOriginsAt } from "./turn-origin.js";
import { agentCalendarEvents, scanAgentScheduledTasks, type AgentCalendarScanOptions } from "./agent-calendar.js";
import { GoogleCalendarService } from "./google-calendar.js";
import { GoogleCalendarSync } from "./google-calendar-sync.js";
import { noteRefLookup } from "./note-ref-backfill.js";
import { AuthSessions, normalizeClientId, type AuthFailureReason } from "./auth-sessions.js";
import { createDesignDriftChecker, withDesignDriftStats } from "./design-drift-checker.js";
import { createDesignMwgChecker, designMwgOverview, withDesignMwgStats } from "./design-mwg-checker.js";
import { BaselineCaptures, compareWithBaselines, mountDesignBaselines, summarizeCompare } from "./design-baselines.js";
import { ManualDesignReviews, createDesignVisualReviewer, mountDesignVisualReview } from "./design-visual-review.js";
import { designGuidance, recordDesignOpinions } from "./design-outcomes.js";
import { compareApproved } from "./design-fidelity.js";
import { createDesignPolishChecker } from "./design-polish-checker.js";
import { createDesignPreviewChecker, mountDesignCandidateShots } from "./design-preview-checker.js";
import { PREVIEW_REVIEW_CONFIG_BASE, PREVIEW_REVIEW_RUNTIMES, createPreviewReviewer, requireImageSeat } from "./design-preview-review.js";
import { resolveRuntimeSeat } from "./self-heal/risk-reviewers.js";
import { RuntimeAuthFlowManager, RUNTIME_KINDS, allowlistedEnv, originOf, readDesignDriftEvents, revisionStoreRoot, summarizeDesignDrift, type RuntimeKind, type RuntimeSessionManager, type UsageRecord } from "@pi-agent/runtime-sessions";
import { diagnosticsDir } from "./diagnostics/server-diagnostics.js";
import { mountRuntimeRoutes, type RuntimeAuthCapability, type RuntimeAuthService } from "./runtime-routes.js";
import { mountUploadRequestDiagnostics } from "./upload-diagnostics.js";
import { launchTimingLine, mountDocumentLog, mountSlowRequestLog } from "./slow-diagnostics.js";
import type { DeployQueue } from "./deploy-queue.js";
import { mountVerifyRoutes, type VerifyService } from "./verify-routes.js";
import {SessionSyncJournal} from './session-sync.js';
import {RuntimeSyncSources} from './runtime-sync-source.js';
import {announceHandoff, streamLifetime} from './stream-lifetime.js';
import {RoomSyncSources} from './room-sync-source.js';
import { WebPushService, type WebPushConfig } from "./web-push.js";
import { NoteReminders, scanNoteReminders } from "./note-reminders.js";
import type { NativeNotifications } from "./native-notifications.js";
import { mountNativeNotificationRoutes } from "./native-notification-routes.js";
import { fcmFromServiceAccount } from "./native-fcm.js";
import { localAndroidRelease, mountAndroidReleaseRoutes } from "./android-release-routes.js";
import { resolveAndroidConfig } from "./android-config.js";
import { loadProbeKey, mountLanNetworkRoute, probePort } from "./lan-probe.js";
import { mountHostStatsRoute } from "./host-stats.js";
import { DESIGN_ROOT, mountDesignHarness } from "./design-harness.js";
import { designContracts, loadRevisionsModule, mountDesignContracts } from "./design-contracts.js";
import { mountDesignOverview, readAcceptedFindings } from "./design-overview.js";
import { appendDesignTurn } from "./design-sessions.js";
import { aiJobViews, mountDesignAiJobs, reconcileAiJobs, watchAiJobs, type AiJobRevisions, type AiJobSession, type AiJobSessions } from "./design-ai-jobs.js";
import { carryUpgradeGrants, grantView, readGrants, grantLandingText, mountDesignGrants, sessionGrantViews, watchDesignGrants, type GrantRevisions, type UpgradeAwareSessions } from "./design-grants.js";
import { auditTurn, watchDeployGrantAudit, type DeployRequestLike } from "./design-grant-audit.js";
import { RevisionShots, mountRevisionShots } from "./design-revision-shots.js";
import { mountSecurityHarness, privacyConfigView } from "./security-harness.js";
import type { CodexResetService } from "./codex-reset/service.js";
import { mountCodexResetRoutes } from "./codex-reset/routes.js";
import type { RuntimeUpdatesService } from "./runtime-updates/service.js";
import { mountRuntimeUpdatesRoutes } from "./runtime-updates/routes.js";
import { lanAppPort } from "./lan-gateway.js";
import { mountNotificationRoutes } from "./notification-routes.js";
import { runtimeQuotaServices } from "./resources.js";
import {STATIC} from "./static-asset-map.js";
import {StaticEncodings,selectEncoding} from "./static-encodings.js";
import {StaticRelease} from './static-release.js';
import {ArtifactLibrary, ARTIFACT_CSP} from './artifacts.js';
import { ArtifactCollections } from './artifact-collections.js';
import { ArtifactTagger } from './artifact-tagging.js';
import { mountArtifactCollectionRoutes } from './artifact-collection-routes.js';
import { checkPreviewFile, readPreviewFile, temporaryFileReferences } from './file-preview.js';
import {EvalArtifacts, EVAL_CSP, evalEtag} from './eval-artifacts.js';
import { authenticateApiRequest } from './device-auth.js';
import { anonymousDevicePairRequest, mountDevicePairRoutes } from './device-pair-routes.js';
import { RemoteConnectStore } from './remote-connect-store.js';
import { RemoteConnectService } from './remote-connect-service.js';
import { mountRemoteConnectRoutes } from './remote-connect-routes.js';
import { NavigationPreferences, NavigationPreferencesError } from './navigation-preferences.js';
import type { ModelInvocationPort } from '@pi-agent/model-port';
import { ArtifactShares } from './artifact-shares.js';
import { isSharePath, mountShareRoutes } from './share-routes.js';
import { challengeShareExtension } from './challenge-share.js';
import { appData } from './app-data.js';
import { AppSwitchError, AppSwitches } from './app-switches.js';
import { appById, appOfArtifact, isPathOfApps } from './app-manifest.mjs';
import { ChallengeStore } from './challenge-store.js';
import { mountChallengeRoutes } from './challenge-routes.js';
import { ChallengeSample } from './challenge-sample.js';
import { ARTIFACT_SAMPLES, SAMPLE_MODE_JS, sampleOf, withSampleScript } from './artifact-samples.js';
import { FootprintStore, mountFootprintRoutes } from './footprints-store.js';
import { ChallengeIconService } from './challenge-icon.js';
import { ChallengePoemService } from './challenge-poem.js';
import { mountDiagramRoutes, type PlantUmlRenderer } from './diagram-render.js';
import { GameCompanionError, GameCompanionService } from './game-companion.js';
import type { ServerDiagnostics } from './diagnostics/server-diagnostics.js';
import { diagnosticsOf, mountDiagnosticsRoutes, mountRequestIds, requestIdOf } from './diagnostics/routes.js';
import { mountSelfHealRoutes } from './self-heal/routes.js';
import { mountUiPreviewProxy } from './ui-preview-proxy.js';
import type { CacheAlertService } from './cache-alerts.js';
import { RepairSessions, type RuntimeLike as RepairRuntime } from './diagnostics/repair.js';
import { managedRepairRequiresWorktree } from './development-harness/managed-worktree.js';
import { mountDevelopmentHarness } from './development-harness/routes.js';
import { resolveRepoRoot } from './repo-root.js';
import { SHOT_NAME as SITE_SHOT_NAME } from './heji-site-history.js';
import { pushHejiTraffic } from './heji-traffic-wiring.js';
import { markEdition } from './i18n.js';

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "../public");

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob: https:", "connect-src 'self'",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"
].join("; ");
// 登录页与浏览器标签页也要显示 pi 图标：这些品牌资源不放进登录门禁。
const PUBLIC_STATIC = new Set([
  "/favicon.svg", "/manifest.webmanifest", "/sw.js", "/image-intake-store.js", "/apple-touch-icon.png",
  "/icons/app-icon.svg", "/icons/app-icon-maskable.svg",
  "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png",
  "/icons/icon-mark-192.png", "/icons/icon-mark-512.png", "/icons/app-icon-mark.svg",
  "/icons/heji-logo-light.png", "/icons/heji-logo-dark.png"
]);
const BRAND_LOGO_STATIC: Record<string, string> = {
  "/icons/heji-logo-light.png": "icons/heji-logo-light.png",
  "/icons/heji-logo-dark.png": "icons/heji-logo-dark.png"
};
const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  webmanifest: "application/manifest+json"
};

const SESSION_COOKIE = "pi_agent_session";
const DEVICE_SESSION_COOKIE = "pi_agent_device_session";
/** 浏览器的稳定标识：只用来认出「同一个浏览器又登录了一次」，不含任何权限，也不能换登录。 */
const CLIENT_ID_COOKIE = "pi_agent_client";
const CLIENT_ID_MAX_AGE = 400 * 24 * 3600;

/**
 * 对外登录。maxFailures / windowMs：窗口内猜错这么多次，登录整体暂停到最早那次过期——不按来源 IP 算，
 * 经 frp 进来的请求来源都是本机，看不到真实 IP。failureDelayMs：每次猜错多等一会儿。
 */
export interface LoginOptions {
  password: string; maxFailures?: number; windowMs?: number; failureDelayMs?: number;
  /** V2.8：服务端登录会话的存放文件（不给则只在内存）；绝对期限与闲置期限 */
  sessionFile?: string; sessionTtlMs?: number; sessionIdleMs?: number;
}
const LOGIN_HEADERS = { "referrer-policy": "same-origin", "cache-control": "no-store" };

function sameSecret(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

function imageShareReturn(c: Context): string {
  const ids = new URL(c.req.url).searchParams.getAll('shareId');
  return ids.length === 1 && /^[a-f0-9]{32}$/.test(ids[0] ?? '') ? ids[0]! : '';
}
function notificationReturn(c: Context): string {
  const id = c.req.query("notification-session") ?? "";
  return /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : "";
}
/** 图标按内容版本取：标签页图标浏览器缓存很久，换图标后 URL 不变就不会刷新 */
const assetVersion = (file: string): string => { try { return createHash("sha256").update(readFileSync(join(PUBLIC_DIR, file))).digest("hex").slice(0, 12); } catch { return "0"; } };
function devicePairReturn(c: Context): string {
  const id = c.req.query("device-pair") ?? (new URL(c.req.url).pathname === "/device-pair" ? c.req.query("id") : "") ?? "";
  return /^[a-f0-9]{32}$/.test(id) ? id : "";
}
function loginPage(error?: string, session = "", shareId = "", pairId = ""): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>登录 · 合己 heji</title><meta name="theme-color" content="#f1f1f9"><link rel="icon" type="image/svg+xml" sizes="any" href="/favicon.svg?v=${assetVersion("favicon.svg")}"><link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=${assetVersion("apple-touch-icon.png")}"><link rel="manifest" href="/manifest.webmanifest?v=${assetVersion("manifest.webmanifest")}" crossorigin="use-credentials"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="heji"><link rel="stylesheet" href="/styles.css"></head>
<body><main class="login-page"><form method="post" action="/login${pairId ? `?device-pair=${pairId}` : shareId ? `?shareId=${shareId}` : session ? `?notification-session=${session}` : ""}" class="login-card">
<h1>合己 heji</h1>${error ? `<p class="login-error">${error}</p>` : ""}
<label>密码 <input type="password" name="password" autocomplete="current-password" autofocus required></label>
<button type="submit">登录</button></form></main></body></html>`;
}

/**
 * publicHosts：经反向代理（Cloudflare Tunnel、frp）对外提供时的域名，Origin 按同域名放行。
 * login：对外域名上的请求必须先登录（cookie）；本机 127.0.0.1 / localhost 不受影响。
 * 不配 login 时对外域名不带任何鉴权，身份校验只能靠代理那一层（例如 Cloudflare Access）。
 */
/**
 * 启动对账：把关联会话已归档的待办标记完成。
 * 本特性上线前归档的会话不会再发 `archived` 事件，所以启动时按当前绑定补标一次；幂等，可在每次启动调用。
 * 不放进 createWebApp：它是服务启动的职责，且测试会用只实现了部分方法的 runtime 替身。
 */
export function reconcileArchivedNotes(svc: ConsoleService, runtime: RuntimeSessionManager): number {
  return svc.completeArchivedSessionNotes(runtime.archivedNoteIds()) + reconcileIterations(svc, runtime);
}

/** 推荐任务会话归档：来源待办一并标记完成；每个任务只处理一次，不让归档或启动失败。 */
function reconcileIterations(svc: ConsoleService, runtime: RuntimeSessionManager): number {
  try { return svc.noteIterations.reconcile(runtime.store.allBindings()); }
  catch (e) { console.error("推荐任务归档对账失败：", e); return 0; }
}

/**
 * 启动对账：从待办发起的会话历史上可能丢了 noteRef（删掉引用 chip 就把整条关联清空了，正文里还留着引用块）。
 * 按引用块的「记于」时间与首行文字反查待办（规则见 note-ref-backfill.ts），唯一命中才补。
 * 幂等，可在每次启动调用；不动已归档会话（它们的待办完成状态已单独对账）。
 */
export function reconcileSessionNoteRefs(svc: ConsoleService, runtime: RuntimeSessionManager): number {
  try {
    const { repaired } = runtime.backfillNoteRefs(noteRefLookup(svc.listNotes()));
    if (repaired.length) console.log(`补记会话关联待办：${repaired.map((r) => `${r.platformSessionId} → ${r.noteId}`).join("、")}`);
    return repaired.length;
  } catch (e) { console.error("会话关联待办对账失败：", e); return 0; }
}

export function createWebApp(svc: ConsoleService, options: { port?: number; dataDir?: string; googleCalendar?: GoogleCalendarService; googleSync?: GoogleCalendarSync; publicHosts?: string[]; deviceAuth?: AuthSessions; login?: LoginOptions; runtime?: RuntimeSessionManager; runtimeAuth?: RuntimeAuthService; rooms?: RoomService; revealFile?: (absPath: string) => Promise<void>; deployQueue?: DeployQueue; ciQueues?: readonly DeployQueue[]; verifyService?: VerifyService; platformReports?: (body: Record<string, unknown>) => Promise<unknown>; sessionSyncEnabled?:boolean;sessionSyncJournal?:SessionSyncJournal;shutdownSignal?:AbortSignal;submissionsServing?:()=>Promise<boolean>;proxyPort?:number;codexReset?:CodexResetService;runtimeUpdates?:RuntimeUpdatesService; webPush?: WebPushConfig; staticCompression?:boolean;staticEncodingDir?:string;staticReleaseDir?:string; shareFile?: string; evalDir?: string; mailDigestPort?: import('@pi-agent/model-port').ModelInvocationPort; gameCompanion?: GameCompanionService; plantUml?: PlantUmlRenderer;
  /** 心愿挑战岛打卡纪念卡小诗（默认 DeepSeek Flash，关闭推理）。 */
  challengePoemPort?: ModelInvocationPort;
  /** 心愿挑战岛「自动配一个图标」：按名字挑一个 emoji（默认 DeepSeek Flash，关闭推理）。 */
  challengeIconPort?: ModelInvocationPort;
  browserSubscriptionPort?: ModelInvocationPort;
  /** 应用界面 AI 视觉评审（设计 harness WP9）：看图模型，用量记「平台 · 视觉评审」；不配就不启用。 */
  backgroundRouter?: import("./background-router.js").BackgroundRouter;
  designReviewPort?: ModelInvocationPort;
  /** 可选应用开关（设置里启用 / 关闭）：edition 'full' 是完整实例（默认全开，保持现状）；'homebrew' 是公开版（默认只开基础）。不传按完整实例。 */
  openSourceRelease?: ReleaseService;
  /** 开源发布 → 官网 heji.pro 同步（只在维护实例里有） */
  hejiSiteSync?: Pick<import('./heji-site-sync.js').HejiSiteSync, 'status' | 'sync'>;
  /** 官网 heji.pro 发布记录与前后对比（只在维护实例里有） */
  hejiSiteHistory?: import('./heji-site-history.js').SiteHistoryService;
  appSwitches?: { edition: 'full' | 'homebrew' };
  /** 产物智能打标：点「加入产物」时按内容选标签；不传则接口返回 503。 */
  artifactTagPort?: ModelInvocationPort;
  /** 异步生成人类阅读标题，记忆原文及检索不依赖此端口。 */
  memoryTitlePort?: ModelInvocationPort;
  /** Codex / Claude 记忆只读视图；null 关闭（测试用），不给则按账本目录自动创建 */
  /** Agent 日历：Codex automations / Pi launchd 定时任务的扫描目录（测试注入） */
  agentCalendar?: AgentCalendarScanOptions;
  /** V1.4 故障诊断：请求 ID、服务端事件、前端事件与证据包（main.ts 创建；不传则只有请求 ID） */
  memorySyncEnabled?: boolean; diagnostics?: ServerDiagnostics; cacheAlerts?: CacheAlertService;
  /** 可逆隐私脱敏引擎与配置文件路径（默认落在宿主机 shell 数据目录，0600 权限） */
  privacy?: { engine: PrivacyGuardEngine; configFile?: string } } = {}): Hono & { appSwitches: AppSwitches | null; remoteConnect: RemoteConnectService | null; memoryAlignment: MemoryAlignmentService | null } {
  const app = new Hono();
  // 实例「日程时区」：数据目录里有设置就用，没有就是北京时间。
  { const dir = options.dataDir ?? svc.dataDir; if (dir) loadScheduleTimeZone(join(dir, "schedule-time-zone.json")); }
  if (options.runtime && svc.serviceNotifications) watchQuotaRecovery(options.runtime, svc.serviceNotifications, options.shutdownSignal);
  // 日历服务按需创建：通知等测试替身没有 dataDir，不应因为无关接口而报错。
  let googleCalendar: GoogleCalendarService | undefined = options.googleCalendar;
  const calendarService = (): GoogleCalendarService => {
    if (!googleCalendar) {
      const dir = options.dataDir ?? svc.dataDir;
      if (!dir) throw new ConsoleError("没有可用的日历数据目录");
      googleCalendar = new GoogleCalendarService({ dir });
    }
    return googleCalendar;
  };
  if(svc.noteRelations){svc.noteRelations.resolveExternal=ref=>calendarService().resolveRelationEntry(ref);svc.noteRelations.externalAuthorized=ref=>calendarService().relationAuthorized(ref);}
  // 双向同步服务也按需创建：映射与基线存在同一个数据目录，不和只读通路混存。
  let googleSync: GoogleCalendarSync | undefined = options.googleSync;
  const googleSyncService = (): GoogleCalendarSync => {
    if (googleSync) return googleSync;
    const dir = options.dataDir ?? svc.dataDir;
    if (!dir) throw new ConsoleError("没有可用的日历数据目录");
    googleSync = new GoogleCalendarSync({ dir, service: calendarService(), notes: svc.notes, onChange: () => svc.emit("update", { sessionId: "", kind: "notes" }) });
    return googleSync;
  };
  // 自动同步：笔记改动后 5 秒防抖推一轮，另有 5 分钟对账轮兜底。
  // 测试不挂定时器（每次 createWebApp 都会起一个，会拖慢且不可控）。
  if (process.env["VITEST"] !== "true" && typeof svc.on === "function") {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const kick = () => {
      let sync: GoogleCalendarSync;
      try { sync = googleSyncService(); } catch { return; }
      if (!sync.enabled()) return;
      void sync.sync().catch(() => undefined);
    };
    svc.on("update", (u: { kind?: string }) => {
      if (u.kind !== "notes") return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = undefined; kick(); }, 5_000);
      timer.unref?.();
    });
    const tick = setInterval(kick, 5 * 60_000);
    tick.unref?.();
    options.shutdownSignal?.addEventListener("abort", () => { if (timer) clearTimeout(timer); clearInterval(tick); }, { once: true });
  }
  let recordAuth:RuntimeRecordAuth|undefined;
  if(options.runtime?.setRecordAccessProvider){recordAuth=new RuntimeRecordAuth(stableRecordRoot(),`http://127.0.0.1:${options.proxyPort??options.port??8780}`);// 记录入口写的是笔记 / 待办 / 日程：笔记应用关闭时不再把入口交给模型，免得它去写一个已关闭的应用。
    options.runtime.setRecordAccessProvider((binding,turn)=>appSwitches&&!appSwitches.enabled('notes')?undefined:recordAuth!.issue(binding.platformSessionId,turn));options.runtime.on('session',({platformSessionId}:{platformSessionId:string})=>{const binding=options.runtime!.store.binding(platformSessionId);recordAuth?.retain(platformSessionId,binding&&!binding.archived?binding.turns.filter(t=>t.status==='running'||t.status==='waiting-input').map(t=>t.clientMessageId):[]);});options.runtime.on("archived",({platformSessionId}:{platformSessionId:string})=>recordAuth?.revoke(platformSessionId));options.shutdownSignal?.addEventListener("abort",()=>recordAuth?.dispose(),{once:true});}
  const staticEncodings=new StaticEncodings(options.staticEncodingDir??join(PUBLIC_DIR,".precompressed"),options.staticCompression??process.env["PI_WEB_STATIC_COMPRESSION"]!=="0");
  const verifyService = options.verifyService;

  const staticRelease=new StaticRelease(options.staticReleaseDir??join(PUBLIC_DIR,'.release'));
  const artifacts = new ArtifactLibrary();
  const ledgerDir = options.dataDir ?? svc.dataDir;
  // 产物里的「我的」内容：图片 / 视频 / md / html 打标签收进来，条目只记来源。
  const artifactCollections = ledgerDir ? new ArtifactCollections(appData(ledgerDir, 'artifacts').path('artifact-collections.json')) : null;
  const artifactTagger = options.artifactTagPort ? new ArtifactTagger(options.artifactTagPort) : null;
  // 心愿挑战岛：打卡记录、照片、积分都落在 主机 的数据目录，换设备不会丢。
  const challenge = ledgerDir ? new ChallengeStore(ledgerDir) : null;
  // 年度足迹：手机扫描相册后把坐标点同步过来，电脑 / 其它设备只读展示同一份。
  const footprints = ledgerDir ? new FootprintStore(ledgerDir) : null;
  // 卡上的四句小诗：只把心愿与相框主题发给模型，照片不出本机。
  const challengePoem = challenge ? new ChallengePoemService({ port: options.challengePoemPort }) : null;
  // 图标：同上，只把名字和类别发给模型。
  const challengeIcon = challenge ? new ChallengeIconService({ port: options.challengeIconPort }) : null;
  // 一级导航偏好是账号级配置：保存到服务端数据目录，登录的其它设备读取同一份。
  // 可选应用开关：同样是实例级配置，关闭只隐藏入口、拒绝请求、停后台任务，不删数据。
  const appSwitchEdition = options.appSwitches?.edition ?? 'full';
  if (appSwitchEdition === 'homebrew') svc.serviceNotifications?.setSceneAvailable('browser-subscription', false);
  const appSwitches = ledgerDir ? new AppSwitches(appData(ledgerDir, 'shell').path('app-switches.json'), { edition: appSwitchEdition, defaultOn: appSwitchEdition === 'full' ? 'all' : 'core' }) : null;
  const navigationPreferences = ledgerDir ? new NavigationPreferences(appData(ledgerDir, 'shell').path('navigation.json')) : null;
  const localData = new LocalDataRegistry(id=>!!appById(id) && !!appSwitches?.enabled(id) && !options.shutdownSignal?.aborted);
  const attachmentHistory = options.runtime && registerRuntimeAttachments(localData, options.runtime);
  if (options.runtime) {
    const runtime=options.runtime;
    if (svc.notes) local.registerNotes(localData,svc,runtime);
    localData.register({app:'runtime-sessions',name:'sessions',title:'会话目录',sensitive:true,
      fields:['platformSessionId','title','runtimeKind','mode','status','archived','createdAt','updatedAt'],
      rows:()=>runtime.store.allBindings().filter(b=>b.sourceMode==='platform-managed'&&!b.evaluation&&!b.roomRef)});
    if (svc.callLog) localData.register({app:'resources',name:'usage',title:'资源用量 模型调用记录',sensitive:true,
      fields:['at','service','capability','role','model','ok','errorClass','tokens'],rows:()=>svc.callLog.read()});
    if (svc.serviceNotifications) {
      localData.register({app:'notifications',name:'inbox',title:'通知服务 历史通知',sensitive:true,
        fields:['id','app','title','body','seq','at'],rows:()=>{
          const rows = svc.serviceNotifications.list(undefined,100);
          for (let page=rows;page.length===100;) {
            page=svc.serviceNotifications.list(page[0].seq,100);
            rows.push(...page);
          }
          return rows.sort((a,b)=>b.seq-a.seq);
        }});
      localData.register({app:'notifications',name:'scenes',title:'通知场景 开关',fields:['id','name','enabled'],
        rows:()=>svc.serviceNotifications.settings().scenes,
        writes:{update:{fields:['enabled'],run:(id,d)=>{svc.serviceNotifications.setScene(id,d.enabled);}}}});
    }
  }
  if (navigationPreferences) localData.register({app:'shell',name:'navigation',title:'设置 导航偏好',fields:['id','label','position'],
    rows:()=>navigationPreferences.get().items});
  if (challenge) local.registerChallenge(localData,challenge);
  if (artifactCollections) local.registerArtifacts(localData,artifactCollections);
  if (footprints) registerFootprints(localData,footprints);
  const diagnostics = options.diagnostics;
  if (diagnostics) localData.register({app:'deploy-ops',name:'findings',title:'诊断 故障 发现',sensitive:true,
    fields:['id','status','component','summary','occurrences','sessions','firstSeen','lastSeen','noteId'],rows:()=>diagnostics.findings.all()});
  diagnostics?.attachRelease(() => staticRelease.manifest);
  // 诊断待办不进推荐整理器的合并池，直接成为单条推荐（V1.4 §7.2）
  if (diagnostics) svc.noteIterations.setDirectSingles((noteId) => diagnostics.findings.noteIds().has(noteId) || (diagnostics.errorStatsNoteIds?.().has(noteId) ?? false));
  // C 期：从诊断待办发起的会话拿到证据包副本，报告由平台校验后导入（V1.4 §8）
  if (diagnostics && options.runtime && !diagnostics.repair) { diagnostics.repair = new RepairSessions({ diagnostics, runtime: options.runtime as unknown as RepairRuntime }); diagnostics.repair.start(); }
  mountRequestIds(app, diagnostics);
  mountUploadRequestDiagnostics(app);
  mountSlowRequestLog(app, diagnostics ? { onSlow: (e) => diagnostics.slowRequest(e) } : {});
  mountDocumentLog(app);
  const port = options.port ?? 8788;
  const publicHosts = options.publicHosts ?? [];
  // 经前置代理访问时，本机请求的 Host/Origin 是代理端口（如 127.0.0.1:8780），也要放行。
  const localPorts = [port, ...(options.proxyPort && options.proxyPort !== port ? [options.proxyPort] : [])];
  const allowedHosts = new Set([...localPorts.flatMap((p) => [`127.0.0.1:${p}`, `localhost:${p}`]), ...publicHosts]);
  const allowedOrigins = new Set([...localPorts.flatMap((p) => [`http://127.0.0.1:${p}`, `http://localhost:${p}`]), ...publicHosts.flatMap((h) => [`https://${h}`, `http://${h}`])]);
  const publicHostSet = new Set(publicHosts);
  // 临时预览使用独立随机能力 URL 与 opaque sandbox；不使用正式站点的登录 Cookie。
  // 必须在登录跳转之前接入，否则 sandbox 的无凭据接口请求会被重定向到正式登录页。
  if (options.runtime) mountUiPreviewProxy(app, {
    binding: id => options.runtime!.store.binding(id),
    // 国内备用入口的 Caddy 会改写 Host；与正式入口共用受信配置，不能只认外部域名。
    allowedHosts: new Set([...allowedHosts, 'console.example.com']),
    enabled: () => !!options.runtime?.settings().publicControl
  });
  // V2.8：每次登录一个随机 token，服务端可让它过期、单独吊销（旧的密码派生固定 token 不再有效）
  const auth = options.deviceAuth ?? (options.login ? new AuthSessions({
    password: options.login.password,
    ...(options.login.sessionFile ? { file: options.login.sessionFile } : {}),
    ...(options.login.sessionTtlMs ? { ttlMs: options.login.sessionTtlMs } : {}),
    ...(options.login.sessionIdleMs ? { idleMs: options.login.sessionIdleMs } : {})
  }) : undefined);
  // 验收登录态：上个进程没来得及作废的一律作废；本进程按会话签发、由平台浏览器写进自己的 Cookie，模型拿不到令牌。
  if (auth) {
    const swept = auth.revokeAllAcceptance("服务启动清扫");
    if (swept) console.log(`作废遗留验收登录 ${swept} 条`);
    // 同一台手机重复配对留下的旧设备登录：只留最近活跃的一条，其余收进历史（再也不会被使用）。
    const superseded = auth.sweepSupersededDevices();
    if (superseded) console.log(`作废同一台手机的旧登录 ${superseded} 条`);
    options.runtime?.setAcceptanceAuthProvider?.((platformSessionId) => {
      const { token, record } = auth.issueAcceptance(`session=${platformSessionId}`);
      console.log(`[acceptance-login] issue ${record.id} session=${platformSessionId}`);
      return { value: token, expiresAtMs: Date.parse(record.expiresAt), revoke: () => { if (auth.revoke(record.id, "验收浏览器关闭")) console.log(`[acceptance-login] revoke ${record.id} session=${platformSessionId}`); } };
    });
  }
  // 诊断：每次因登录无效拒绝请求都记一行（不含 token），同一原因/登录/路径每分钟最多一行。
  // 槽位与进程号用来对照部署时间线（两个槽位各自持有一份登录记录）。
  const authLogAt = new Map<string, number>();
  const logAuthFailure = (c: Context, kind: "api-401" | "page-login" | "sync-401", reason: AuthFailureReason | "session-changed", id?: string): void => {
    if (new URL(c.req.url).pathname.startsWith('/api/auth/device-pairs')) return;
    // 部署健康检查等本机探测不经过 Cloudflare，不带登录是预期的
    if (reason === "no-cookie" && !c.req.header("cf-connecting-ip")) return;
    const path = new URL(c.req.url).pathname, now = Date.now(), key = `${kind}|${reason}|${id ?? ""}|${path}`;
    if (now - (authLogAt.get(key) ?? 0) < 60_000) return;
    if (authLogAt.size > 500) authLogAt.clear();
    authLogAt.set(key, now);
    const ua = (c.req.header("user-agent") ?? "").replace(/\s+/g, " ").slice(0, 80);
    console.warn(`[auth-401] ${new Date(now).toISOString()} ${kind} ${c.req.method} ${path} reason=${reason}${id ? ` login=${id}` : ""} slot=${process.env["PI_AGENT_WEB_SLOT"] ?? "-"} pid=${process.pid} ua="${ua}"`);
  };
  /** 请求来自对外入口：Host 是对外域名，或经过反向代理（带转发头） */
  const isPublic = (c: Context) => getCookie(c, DEVICE_SESSION_COOKIE) !== undefined || c.req.header('authorization') !== undefined || publicHostSet.has(c.req.header("host") ?? "") || !!c.req.header("cf-connecting-ip") || !!c.req.header("x-forwarded-for");
  const maxFailures = options.login?.maxFailures ?? 10;
  const windowMs = options.login?.windowMs ?? 15 * 60_000;
  let failures: number[] = [];

  app.use("*", async (c, next) => {
    if (new URL(c.req.url).pathname.startsWith("/api/communications/")) c.header("Cache-Control", "private, no-store");
    const host = c.req.header("host");
    // 进程内测试请求不带 Host；真实浏览器请求一定带。
    if (host !== undefined && !allowedHosts.has(host)) return c.json({ error: "Host 不被允许" }, 403);
    const path = new URL(c.req.url).pathname;
    // 登录表单不查 Origin：登录只能登进这唯一一个账号，被别的网站代提交也没有危害
    const loginSubmit = options.login !== undefined && path === "/login" && publicHostSet.has(host ?? "");
    if (c.req.method !== "GET" && !loginSubmit) {
      const origin = c.req.header("origin");
      // 有的浏览器（隐私设置、no-referrer）把同源请求的 Origin 报成 "null"：改看浏览器自己加、网页伪造不了的 Sec-Fetch-Site
      const sameOriginNull = origin === "null" && c.req.header("sec-fetch-site") === "same-origin";
      if (origin !== undefined && !allowedOrigins.has(origin) && !sameOriginNull) {
        console.warn(`拒绝跨站请求：${c.req.method} ${path.startsWith("/api/auth/device-pairs") ? "/api/auth/device-pairs/[redacted]" : path}，Origin ${origin}，Sec-Fetch-Site ${c.req.header("sec-fetch-site") ?? "-"}，Host ${host ?? "-"}，UA ${c.req.header("user-agent") ?? "-"}`);
        return c.json({ error: "跨站请求被拒绝" }, 403);
      }
    }
    await next();
    // 不许被嵌入：否则别的网站能用透明 iframe 诱导你点「批准」（点击劫持，Origin 检查拦不住）。
    // CSP 是渲染模型输出的纵深防御：页面只认同源脚本与样式，内联脚本一律不执行。
    // 交付物的 HTML 预览自带更严的 CSP（v2.5 F03，只能被控制台自己嵌入）：不覆盖，框架限同源
    const own = c.res.headers.get("content-security-policy");
    c.res.headers.set("x-frame-options", own ? "SAMEORIGIN" : "DENY");
    if (!own) c.res.headers.set("content-security-policy", CSP);
    c.res.headers.set("x-content-type-options", "nosniff");
    // 登录页例外（same-origin）：no-referrer 下浏览器提交表单时 Origin 会变成 "null"，被上面的检查拒掉
    if (!c.res.headers.has("referrer-policy")) c.res.headers.set("referrer-policy", "no-referrer");
  });

  // Read diagnostics include downstream authorization, projection and JSON serialization.
  // No URL, cursor, partition or payload is exposed in the timing header.
  app.use("/api/*", async (c, next) => {
    const measured = c.req.method === "GET" && /^(?:\/api\/(?:runtime-sessions|rooms)\/[^/]+\/(?:bootstrap|restore|sync)|\/api\/session-directory|\/api\/session-sync\/capabilities)$/.test(new URL(c.req.url).pathname);
    if (!measured) return next();
    const start = performance.now();
    await next();
    if (!c.res.headers.has("Server-Timing")) c.res.headers.set("Server-Timing", `handler;dur=${(performance.now() - start).toFixed(2)}`);
  });

  app.post('/share-target', c => c.html('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>接收截图</title><p>请先打开应用完成更新，再重新分享或从相册上传。</p><a href="/#/notes">打开待办</a></html>', 200, { 'cache-control': 'no-store' }));

  // 对外域名的登录：放在上面的中间件之后，登录页同样带 CSP 等响应头
  app.use("*", async (c, next) => {
    const apiPath = new URL(c.req.url).pathname;
    const deviceCookie = getCookie(c, DEVICE_SESSION_COOKIE);
    if ((apiPath.startsWith('/api/') && c.req.header('authorization') !== undefined) || deviceCookie !== undefined) {
      if (!auth) return c.json({ error: '设备认证未启用' }, 401);
      const checked = authenticateApiRequest(auth, c.req.header('authorization') ?? `Bearer ${deviceCookie}`, undefined);
      if (!checked.ok || (c.req.header('authorization') === undefined && checked.record.kind !== 'device')) return c.json({ error: '请重新连接设备' }, 401);
      c.set('authSession' as never, checked.record.id as never);
      c.set('authSource' as never, 'bearer' as never);
      return next();
    }
    if (auth && anonymousDevicePairRequest(c.req.method, apiPath)) return next();
    if (!options.login || !auth || !publicHostSet.has(c.req.header("host") ?? "")) return next();
    const path = new URL(c.req.url).pathname;
    // 产物分享链接：有自己的分享密码与设备绑定（share-routes.ts），不走控制台登录
    if (isSharePath(path)) return next();
    if (path === "/styles.css" || PUBLIC_STATIC.has(path)) return next();
    if (path === "/login" && c.req.method === "POST") {
      const now = Date.now();
      failures = failures.filter((at) => now - at < windowMs);
      if (failures.length >= maxFailures) {
        const minutes = Math.ceil((failures[0]! + windowMs - now) / 60_000);
        return c.html(loginPage(`密码错误次数太多，登录已暂停，约 ${minutes} 分钟后再试`, notificationReturn(c), imageShareReturn(c), devicePairReturn(c)), 429, { ...LOGIN_HEADERS, "retry-after": String(minutes * 60) });
      }
      const body = await c.req.parseBody();
      const password = typeof body["password"] === "string" ? body["password"] : "";
      if (!sameSecret(password, options.login.password)) {
        failures.push(now);
        console.warn(`对外登录密码错误（${failures.length}/${maxFailures}，${Math.round(windowMs / 60_000)} 分钟内）`);
        await new Promise((r) => setTimeout(r, options.login?.failureDelayMs ?? 1000)); // 拖慢暴力猜密码
        return c.html(loginPage("密码不对", notificationReturn(c), imageShareReturn(c), devicePairReturn(c)), 401, LOGIN_HEADERS);
      }
      failures = [];
      // 同一浏览器的稳定标识：首次登录下发，之后再次登录都复用它原来那条会话，不再堆出重复登录。
      const clientId = normalizeClientId(getCookie(c, CLIENT_ID_COOKIE)) ?? randomBytes(16).toString("base64url");
      const secure = c.req.header("origin")?.startsWith("https://") ?? false;
      const { token } = auth.issue(c.req.header("user-agent") ?? "", "browser", { clientId, host: c.req.header("host") ?? "" });
      // 登录态 Cookie 先发（既有调用方按第一条读它），客户端标识跟在后面。
      setCookie(c, SESSION_COOKIE, token, {
        path: "/", httpOnly: true, sameSite: "Lax", maxAge: auth.maxAgeSeconds,
        secure
      });
      setCookie(c, CLIENT_ID_COOKIE, clientId, { path: "/", httpOnly: true, sameSite: "Lax", maxAge: CLIENT_ID_MAX_AGE, secure });
      const target = notificationReturn(c), shareId = imageShareReturn(c);
      return c.redirect(devicePairReturn(c) ? `/device-pair?id=${devicePairReturn(c)}` : shareId ? `/?shareId=${shareId}#/notes` : target ? `/?notification-session=${target}#/rt/${target}` : "/", 303);
    }
    // 令牌可能由另一个进程（部署时的另一槽位）刚签发：内存里没有但磁盘上有，就从磁盘重读一次再判断
    let checked = auth.inspect(getCookie(c, SESSION_COOKIE));
    if (!checked.ok && checked.reason === "unknown-in-memory") checked = auth.inspectFresh(getCookie(c, SESSION_COOKIE));
    if (checked.ok) {
      // 验收登录态只用来看和操作页面：不许新增设备、退出或吊销别的登录
      if (checked.record.kind === "acceptance" && (path.startsWith("/api/auth/") || path.startsWith("/device-pair"))) return c.json({ error: "验收登录态无权访问登录管理" }, 403);
      c.set("authSession" as never, checked.record.id as never); return next();
    }
    if (path === "/login") return c.html(loginPage(undefined, notificationReturn(c), imageShareReturn(c), devicePairReturn(c)), 200, LOGIN_HEADERS);
    if (path.startsWith("/api/")) { logAuthFailure(c, "api-401", checked.reason, checked.id); return c.json({ error: "请先登录" }, 401); }
    logAuthFailure(c, "page-login", checked.reason, checked.id);
    const target = notificationReturn(c), shareId = imageShareReturn(c);
    return c.redirect(devicePairReturn(c) ? `/login?device-pair=${devicePairReturn(c)}` : shareId ? `/login?shareId=${shareId}` : target ? `/login?notification-session=${target}` : "/login", 302);
  });

  // 已关闭的可选应用：它的接口与页面一律 404（入口在客户端同步隐藏，这里是服务端的兜底）。
  if (appSwitches) app.use('*', async (c, next) => {
    const off = appSwitches.disabledIds();
    if (off.size && isPathOfApps(new URL(c.req.url).pathname, off)) return c.json({ error: '这个应用没有启用，可以在设置 → 应用里打开', code: 'APP_DISABLED' }, 404);
    await next();
    // 把「已关闭清单」放进一个小 Cookie（只含应用 / 入口 / 路由模块的标识，不是凭据）：页面脚本同步读到，
    // 首次进入新设备时首帧就按它隐藏入口，不用先加载再刷新。清单变了才重写。
    // 公开版额外带上 edition，页面首帧就知道要按公开版收纳入口；完整实例的 Cookie 内容不变。
    const wanted = appSwitches.get().disabled;
    const value = JSON.stringify(appSwitchEdition === 'homebrew' ? { ...wanted, edition: appSwitchEdition } : wanted);
    const current = getCookie(c, 'pi_apps_off');
    const quiet = JSON.stringify({ apps: [], views: [], routeModules: [] });
    // setCookie / getCookie 自己做 URL 编解码，这里直接用原文
    if (current === undefined ? value !== quiet : current !== value) {
      setCookie(c, 'pi_apps_off', value, { path: '/', sameSite: 'Lax', maxAge: 31_536_000, httpOnly: false, secure: c.req.header('origin')?.startsWith('https://') ?? new URL(c.req.url).protocol === 'https:' });
    }
  });

  // V2.8：登录会话管理——退出、单独吊销、退出其他登录（服务端立即生效）
  const authId = (c: Context): string | undefined => c.get("authSession" as never) as string | undefined;
  const pairFile = options.login?.sessionFile ? `${options.login.sessionFile}.pairs.json` : ledgerDir ? appData(ledgerDir, 'auth').path('device-pairs.json') : undefined;
  if (auth && pairFile) mountDevicePairRoutes(app, auth, pairFile);
  const remoteFile = ledgerDir ? appData(ledgerDir, 'auth').path('remote-connect.json') : options.login?.sessionFile ? `${options.login.sessionFile}.remote.json` : undefined;
  const remoteConnect = remoteFile ? new RemoteConnectService({
    store: new RemoteConnectStore(remoteFile),
    targetOrigin: `http://127.0.0.1:${port}`,
    ...(auth ? { auth } : {}),
    ...(options.appSwitches?.edition === 'homebrew' ? { webPairingOrigin: 'https://relay.heji.pro' } : {}),
  }) : null;
  if (remoteConnect) {
    mountRemoteConnectRoutes(app, remoteConnect);
    options.shutdownSignal?.addEventListener('abort', () => remoteConnect.close(), { once: true });
  }
  const localIntakeBinding = randomBytes(32).toString('hex');
  mountLinkPreviewRoutes(app);
  app.get('/api/image-intake/access', c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({ binding: authId(c) ?? localIntakeBinding });
  });
  app.get("/api/auth/sessions", (c) => { c.header('Cache-Control', 'private, no-store'); return c.json({ enabled: !!auth, public: isPublic(c), current: authId(c) ?? null, sessions: auth ? auth.list() : [] }); });
  const designControl = (c: Context) => !isPublic(c) || !!options.runtime?.settings().publicControl;
  mountDesignHarness(app, designControl, undefined, async () => {
    // 漂移统计（v4.25）：近 14 天回合内棘轮命中的条数、规则与文件；读不到就当没有数据，不影响页面。
    try { return summarizeDesignDrift(readDesignDriftEvents(join(diagnosticsDir(ledgerDir), "design-drift"), 14), 14); } catch { return null; }
  });
  // 现代网页写法（WP4）：上游工具状态、各应用过时写法存量、近 14 天回合检查；不可用要如实显示。
  app.get('/api/design-harness/mwg', async c => {
    c.header('Cache-Control', 'private, no-store');
    if (!designControl(c)) return c.json({ error: '需要平台控制权限才能查看设计规范与源码', code: 'RT_FORBIDDEN' }, 403);
    return c.json(await designMwgOverview(DESIGN_ROOT, ledgerDir ? join(diagnosticsDir(ledgerDir), "design-mwg") : null));
  });
  // 应用界面 AI 视觉评审（WP9）：回合末后台评审 + 页面手动评审，记录与截图副本在宿主诊断目录。
  const designReviewDir = ledgerDir ? join(diagnosticsDir(ledgerDir), "design-review") : null;
  // 人在设置页判过「不是问题」的评审结论：评审时带进提示词，同一页面不再报同一问题
  const acceptedReviewNotes = (pages: ReadonlyArray<{ appId: string; route: string }>) => (ledgerDir ? readAcceptedFindings(revisionStoreRoot(ledgerDir), pages) : []);
  mountDesignVisualReview(app, designControl, { dir: designReviewDir, available: !!options.designReviewPort, manual: designReviewDir ? new ManualDesignReviews({ port: options.designReviewPort, root: DESIGN_ROOT, dir: designReviewDir, accepted: acceptedReviewNotes }) : null });
  // 视觉基准库（设计 harness 2.0）：每页一张人确认过的首屏基准，回合末逐像素比，变了等人接受或保留。
  const designBaselineDir = ledgerDir ? join(diagnosticsDir(ledgerDir), "design-baselines") : null;
  mountDesignBaselines(app, designControl, { dir: designBaselineDir, root: DESIGN_ROOT, captures: designBaselineDir ? new BaselineCaptures({ root: DESIGN_ROOT, dir: designBaselineDir }) : null });
  // 设计合同（WP8）：revision 表与批准/回退；与 runtime 注入、发布门禁读的是同一份存储。
  const contractStore = ledgerDir ? revisionStoreRoot(ledgerDir) : "";
  const contractShots = ledgerDir ? new RevisionShots({ root: DESIGN_ROOT, storeRoot: contractStore, dir: join(diagnosticsDir(ledgerDir), "design-revision-shots") }) : null;
  mountRevisionShots(app, designControl, contractShots, async (appId) => {
    const mod = await loadRevisionsModule(DESIGN_ROOT);
    return mod.listRevisions(contractStore, appId).revisions.map((r) => r.revision);
  });
  // 原型质量验收卡片的截图（v4.30 P0-d）：宿主候选目录 shots/<runId>/。
  mountDesignCandidateShots(app, designControl, ledgerDir ? join(diagnosticsDir(ledgerDir), "design-candidates") : null);
  mountDesignContracts(app, designControl, { root: DESIGN_ROOT, storeRoot: contractStore, onDraft: (appId, revision) => { void contractShots?.request(appId, revision, "draft"); } });
  // 设计 harness 首页（v4.31）：7 天汇总、等你拍板、各应用风格与检查严格度、检查与上线记录。
  // 交给 AI 的活（v4.31 第 2 批）：落地会话空闲后自动起草新版本；「让 AI 修」的会话登记，供首页显示进度。
  const aiJobSessions: AiJobSessions | null = options.runtime ? { binding: (id) => options.runtime!.store.binding(id) as AiJobSession | undefined } : null;
  const aiJobRevisions = () => loadRevisionsModule(DESIGN_ROOT).then((m) => m as unknown as AiJobRevisions).catch(() => null);
  const onAiDraft = (appId: string, revision: string) => { void contractShots?.request(appId, revision, "draft"); };
  mountDesignAiJobs(app, designControl, { root: DESIGN_ROOT, storeRoot: contractStore, sessions: aiJobSessions, revisions: aiJobRevisions });
  if (options.runtime && aiJobSessions && contractStore) {
    const stopAiJobs = watchAiJobs(options.runtime as unknown as Parameters<typeof watchAiJobs>[0], { storeRoot: contractStore, sessions: aiJobSessions, revisions: aiJobRevisions, onDraft: onAiDraft });
    options.shutdownSignal?.addEventListener('abort', stopAiJobs, { once: true });
  }
  // 界面改动授权：会话里确认高保真稿 = 授权改界面代码 + 绑定设计合同；带合同改动的等改完代码核对一致后自动生效。
  const grantRevisions = () => loadRevisionsModule(DESIGN_ROOT).then((m) => m as unknown as GrantRevisions).catch(() => null);
  const grantNotify = (sessionId: string, key: string, text: string) => { try { options.runtime?.recordSystemNotice(sessionId, { idempotencyKey: key.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80), text }, 'platform'); } catch { /* 会话不在了就不提示 */ } };
  mountDesignGrants(app, designControl, { candidatesDir: ledgerDir ? join(diagnosticsDir(ledgerDir), "design-candidates") : null, storeRoot: contractStore, sessions: aiJobSessions, revisions: grantRevisions, actor: (c) => authId(c) ?? (isPublic(c) ? 'public' : 'local'), notify: grantNotify });
  if (options.runtime && aiJobSessions && contractStore) {
    if (ledgerDir && typeof options.runtime.setDesignFeedback === "function") {
      const dir = join(diagnosticsDir(ledgerDir), "design-candidates");
      options.runtime.setDesignFeedback({ record: (turn) => recordDesignOpinions(dir, turn), guidance: (ids) => designGuidance(dir, ids) });
    }
    if (typeof options.runtime.setDesignGrantsProvider === 'function') options.runtime.setDesignGrantsProvider((id) => {
      // 问答阶段确认的稿子：「开始改」后授权跟到新会话（v4.37 问答出稿）
      try { carryUpgradeGrants(contractStore, id, aiJobSessions as unknown as UpgradeAwareSessions); } catch { /* 迁不动就按原会话读 */ }
      return sessionGrantViews(contractStore, id);
    });
    const stopGrants = watchDesignGrants(options.runtime as unknown as Parameters<typeof watchDesignGrants>[0], { storeRoot: contractStore, sessions: aiJobSessions, revisions: grantRevisions,
      onLanding: (l) => { grantNotify(l.grant.sessionId, `${l.grant.id}-${l.event}`, grantLandingText(l)); if (l.grant.contract.revision) void contractShots?.request(l.grant.appId, l.grant.contract.revision, "draft"); else if (l.grant.contract.draftRevision) void contractShots?.request(l.grant.appId, l.grant.contract.draftRevision, "draft"); } });
    options.shutdownSignal?.addEventListener('abort', stopGrants, { once: true });
    // 第二批（观察期只记录不拦）：回合末核对改界面有没有授权；部署请求逐个核对一次，结果写台账并在发起会话里留一句。
    if (typeof options.runtime.setDesignGrantAuditor === 'function') options.runtime.setDesignGrantAuditor((input) => auditTurn({ storeRoot: contractStore, baselinesDir: designBaselineDir, input }));
    const auditQueues = [options.deployQueue, ...(options.ciQueues ?? [])].filter(q => q?.rawRequests);
    if (auditQueues.length) {
      const stopDeployAudit = watchDeployGrantAudit({ storeRoot: contractStore, readRequests: () => {
        const all = options.runtime?.store.allBindings() ?? [];
        const platformOf = new Map(all.flatMap((b) => (b.nativeSessionId ? [[b.nativeSessionId, b.platformSessionId] as const] : [])));
        return auditQueues.flatMap(queue => queue?.rawRequests?.() ?? []).map((q) => ({ ...q, ...(q.notifySession && platformOf.has(q.notifySession) ? { notifySession: platformOf.get(q.notifySession) } : {}) })) as DeployRequestLike[];
      }, notify: grantNotify });
      options.shutdownSignal?.addEventListener('abort', stopDeployAudit, { once: true });
    }
  }
  mountDesignOverview(app, designControl, { root: DESIGN_ROOT, storeRoot: contractStore, diagnosticsDir: ledgerDir ? diagnosticsDir(ledgerDir) : null, whenIdleDir: join(process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui"), "when-idle"), contracts: () => designContracts(DESIGN_ROOT, contractStore),
    activeGrants: (contracts) => {
      const revisions = new Map(contracts.map((c) => [c.appId, c.activeRevision]));
      return new Set(readGrants(contractStore).filter((g) => g.status === "active" && revisions.has(g.appId)
        && grantView(g, revisions.get(g.appId)!).valid).map((g) => g.id));
    },
    aiJobs: { reconcile: async () => { if (aiJobSessions && contractStore) reconcileAiJobs({ storeRoot: contractStore, sessions: aiJobSessions, revisions: await aiJobRevisions(), onDraft: onAiDraft }); }, list: () => aiJobViews(contractStore, aiJobSessions) },
    sessionTitle: (id) => { try { const t = options.runtime?.store.binding(id)?.title; return typeof t === 'string' && t.trim() ? t.trim() : undefined; } catch { return undefined; } } });
  app.post('/api/auth/device-session/renew', c => {
    c.header('Cache-Control', 'private, no-store');
    const id = authId(c);
    if (!auth || !id) return c.json({error: '需要设备身份'}, 401);
    const record = auth.renewDevice(id);
    if (!record) return c.json({error: '设备身份不可续期'}, 403);
    return c.json({current: record.id, expiresAt: record.expiresAt});
  });
  app.get('/api/web-release', c => {
    c.header('Cache-Control', 'private, no-store');
    const m = staticRelease.manifest;
    if (!m) return c.json({ error: 'release unavailable' }, 404);
    // 大小按本次请求的 Accept-Encoding 选出的传输字节算（和真正下载时一致），bytes 是解压后的字节，用于下载进度。
    const accept = c.req.header('accept-encoding');
    const measure = (digest: string, body: Uint8Array) => {
      const reps = staticEncodings.get(digest, body), coding = selectEncoding(accept, reps) ?? 'identity';
      return { bytes: body.byteLength, transfer: (reps[coding] ?? reps.identity!).body.byteLength };
    };
    const sizes: Record<string, { bytes: number; transfer: number }> = {};
    for (const [url, digest] of Object.entries(m.assets)) { const body = staticRelease.get(url); if (body) sizes[url] = measure(digest, body); }
    const html = staticRelease.html;
    const version = (commit?: string, committedAt?: string) => ({ commit: commit && /^[a-f0-9]{40}$/.test(commit) ? commit : null, committedAt: committedAt && !Number.isNaN(Date.parse(committedAt)) ? committedAt : null });
    return c.json({
      schema: 1, release: m.release, previousRelease: m.previousRelease ?? null, assets: Object.keys(m.assets),
      sizes, document: html ? measure(createHash('sha256').update(html).digest('hex'), html) : null,
      version: { ...version(m.gitCommit, m.committedAt), dirty: !!m.dirty },
      previousVersion: m.previousRelease && m.previousVersion ? version(m.previousVersion.gitCommit, m.previousVersion.committedAt) : null,
    });
  });
  // PWA 冷启动上报：页面在启动完成时报一次，记一行 [launch]（走没走 app shell、首屏多少毫秒）。
  // 原来「杀掉重进」在日志里是空白，只能靠猜；字段固定有界，不含 UA / IP / URL。
  app.post("/api/launch-timing", async (c) => {
    c.header("Cache-Control", "private, no-store");
    let body: unknown;
    try { body = await c.req.json(); }
    catch { return c.json({ error: "记录格式不对", code: "LAUNCH_TIMING_INPUT" }, 400); }
    const line = launchTimingLine(body);
    if (!line) return c.json({ error: "记录格式不对", code: "LAUNCH_TIMING_INPUT" }, 400);
    console.warn(`[launch] ${line}`);
    try { diagnostics?.launch(JSON.parse(line)); } catch { /* 诊断失败不影响上报 */ }
    return c.json({ ok: true });
  });
  mountDiagnosticsRoutes(app, diagnostics);
  // 主机清理会枚举并永久删除本机文件，远程只读设备不可调用。
  app.use("/api/self-heal/host-guard/cleanup/*", async (c, next) => {
    if (isPublic(c) && (!authId(c) || !options.runtime?.settings().publicControl)) {
      return c.json({ error: "需要平台控制权限才能清理硬盘", code: "RT_FORBIDDEN" }, 403);
    }
    return next();
  });
  mountSelfHealRoutes(app, diagnostics);
  // harness 成绩单（docs/requirements/harness-scorecard）：只读——状态、最近 7 天滚动预览、上一份发出的周成绩单
  app.get("/api/harness-scorecard", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = diagnostics?.harnessScorecard;
    return s ? c.json(s.snapshot()) : c.json({ error: "harness 成绩单没有接上", code: "HARNESS_SCORECARD_OFF" }, 404);
  });
  app.get("/api/diagnostics/cache-alerts/:id", (c) => {
    c.header("Cache-Control", "private, no-store");
    if (!options.cacheAlerts) return c.json({ error: "缓存异常监控未开启", code: "CACHE_ALERTS_OFF" }, 404);
    const bundle = options.cacheAlerts.readBundle(c.req.param("id"));
    return bundle ? c.json(bundle) : c.json({ error: "没有这个缓存证据包", code: "CACHE_ALERT_NOT_FOUND" }, 404);
  });
  app.post("/api/auth/logout", (c) => {
    const id = authId(c);
    if (auth && id) auth.revoke(id, "退出登录");
    setCookie(c, SESSION_COOKIE, "", { path: "/", maxAge: 0 });
    setCookie(c, DEVICE_SESSION_COOKIE, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "Lax" });
    return c.json({ ok: true });
  });
  app.post("/api/auth/sessions/:id/revoke", (c) => {
    if (!auth) return c.json({ error: "没有启用对外登录" }, 400);
    return c.json({ ok: auth.revoke(c.req.param("id"), "手动吊销") });
  });
  app.post("/api/auth/revoke-others", (c) => {
    const id = authId(c);
    if (!auth || !id) return c.json({ error: "只能在对外登录状态下使用" }, 400);
    return c.json({ revoked: auth.revokeOthers(id) });
  });

  // 一级导航偏好（名称、位置、顺序、隐藏）：多端共用服务端这一份。
  if (navigationPreferences) {
    app.get("/api/navigation", (c) => {
      c.header("Cache-Control", "private, no-store");
      return c.json(navigationPreferences.get());
    });
    app.put("/api/navigation", async (c) => {
      c.header("Cache-Control", "private, no-store");
      let body: unknown;
      try { body = await c.req.json(); }
      catch { return c.json({ error: "导航配置不是合法的 JSON", code: "NAVIGATION_INPUT_INVALID" }, 400); }
      try {
        const saved = navigationPreferences.save(body);
        // 其它标签页 / 设备收到事件后重读服务端配置，不需要各自轮询。
        svc.emit("update", { sessionId: "", kind: "navigation" });
        return c.json(saved);
      } catch (e) {
        if (e instanceof NavigationPreferencesError) return c.json({ error: e.message, code: e.code }, 400);
        throw e;
      }
    });
  }

  // 可选应用开关：设置 → 应用。客户端据 disabled 隐藏入口、不加载对应的路由模块。
  if (appSwitches) {
    app.get('/api/apps', (c) => { c.header('Cache-Control', 'private, no-store'); return c.json(appSwitches.get()); });
    app.put('/api/apps/:id', async (c) => {
      c.header('Cache-Control', 'private, no-store');
      let body: { enabled?: unknown } = {};
      try { body = await c.req.json(); } catch { return c.json({ error: '请求不是合法的 JSON', code: 'APP_SWITCH_INVALID' }, 400); }
      try {
        const saved = appSwitches.set(c.req.param('id'), body.enabled);
        svc.emit('update', { sessionId: '', kind: 'apps' });
        return c.json(saved);
      } catch (e) {
        if (e instanceof AppSwitchError) return c.json({ error: e.message, code: e.code }, e.code === 'APP_SWITCH_UNKNOWN' ? 404 : 400);
        throw e;
      }
    });
  }

  let gatewayAccess: (() => CapabilityGateway) | undefined;
  let pushDailyReport: ((notice: { id: string; title: string; body: string; url: string }) => void) | undefined;
  const openSourceRelease = options.openSourceRelease;
  if (appSwitchEdition === 'full' && openSourceRelease) {
    if (openSourceRelease.localJobs) localData.register({app:'open-source-release',name:'jobs',title:'开源发布 本地任务',fields:['id','version','phase','startedAt','run'],
      rows:()=>openSourceRelease.localJobs!()});
    // 管理员 = 浏览器密码登录，或经浏览器登录批准配对的设备（device-pair-routes 要求浏览器会话才能配对），
    // 以及不对外暴露的本地控制台。只认浏览器 cookie 会让手机上的原生 App 只能看到 403。
    const authorizeRelease = (c: Context) => {
      c.header('Cache-Control', 'private, no-store');
      return !!auth?.inspect(getCookie(c, SESSION_COOKIE)).ok || c.get('authSource' as never) === 'bearer' || !isPublic(c);
    };
    const releaseRequest = async (c: Context, action: () => Promise<unknown>) => {
      if (!authorizeRelease(c)) return c.json({ error: '请使用管理员登录访问开源发布' }, 403);
      try { return c.json(await action() as object); }
      catch (error) { return c.json({ error: String((error as Error).message).split('\n')[0]?.slice(0, 400) }, 409); }
    };
    app.get('/api/open-source-release', c => releaseRequest(c, () => openSourceRelease.status()));
    app.post('/api/open-source-release/analyze', c => releaseRequest(c, async () => {
      const raw = await c.req.text();
      const repairId: unknown = raw ? JSON.parse(raw)?.repairId : undefined;
      return repairId === undefined ? openSourceRelease.inspect(true) : openSourceRelease.inspect(true, false, repairId);
    }));
    app.post('/api/open-source-release/publish', c => releaseRequest(c, async () => {
      const body = await c.req.json<{ id?: string; selected?: unknown }>();
      return openSourceRelease.approve(body.id, body.selected);
    }));
    app.post('/api/open-source-release/cancel', c => releaseRequest(c, async () => {
      const body = await c.req.json<{ id?: string }>();
      return openSourceRelease.cancel(body.id);
    }));
    app.post('/api/open-source-release/dismiss', c => releaseRequest(c, async () => {
      const body = await c.req.json<{ id?: string }>();
      return openSourceRelease.dismiss(body.id);
    }));
    app.post('/api/open-source-release/retry', c => releaseRequest(c, async () => {
      const body = await c.req.json<{ id?: string }>();
      return openSourceRelease.retry(body.id);
    }));
    const siteSync = options.hejiSiteSync;
    if (siteSync) {
      app.get('/api/open-source-release/site', c => releaseRequest(c, () => siteSync.status()));
      app.post('/api/open-source-release/site/sync', c => releaseRequest(c, () => siteSync.sync()));
    }
    const siteHistory = options.hejiSiteHistory;
    if (siteHistory) {
      app.get('/api/open-source-release/site/releases', c => releaseRequest(c, async () => ({ releases: await siteHistory.summaries() })));
      app.get('/api/open-source-release/site/releases/:sha', c => releaseRequest(c, () => siteHistory.diff(c.req.param('sha'))));
      // 对比里的改前 / 改后截图：经本服务转发公开仓里那次提交的图，浏览器不直连 GitHub（CSP 也只放同源）
      app.get('/api/open-source-release/site/shot', async c => {
        if (!authorizeRelease(c)) return c.json({ error: '请使用管理员登录访问开源发布' }, 403);
        const ref = c.req.query('ref') ?? '', name = c.req.query('name') ?? '';
        if (!/^[0-9a-f]{40}$/.test(ref) || !SITE_SHOT_NAME.test(name)) return c.json({ error: '截图参数不对' }, 400);
        try {
          const bytes = await siteHistory.shot(ref, name);
          const type = name.endsWith('.png') ? 'image/png' : name.endsWith('.jpg') ? 'image/jpeg' : 'image/webp';
          // 同一提交里的图永远不变：可以放心缓存
          c.header('Cache-Control', 'private, max-age=604800, immutable');
          return c.body(new Uint8Array(bytes), 200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
        } catch (error) { return c.json({ error: String((error as Error).message).split('\n')[0]?.slice(0, 200) }, 404); }
      });
    }
  }

  // 小游戏里的「小马伙伴」：固定 DeepSeek Flash、关闭推理；人设与儿童安全边界都在服务端。
  const gameCompanion = options.gameCompanion ?? new GameCompanionService({ webProvider: () => svc.webResearchProvider() });
  app.post("/api/game-companion/chat", async (c) => {
    c.header("Cache-Control", "private, no-store");
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "消息格式不对", code: "COMPANION_INPUT" }, 400);
    }
    const client = c.req.header("cf-connecting-ip") ?? authId(c) ?? "local";
    try {
      return c.json(await gameCompanion.chat(body, `game-companion:${client}`));
    } catch (e) {
      if (e instanceof GameCompanionError) return c.json({ error: e.message, code: e.code }, e.status);
      return c.json({ error: "小马伙伴暂时没准备好，等会儿再聊吧。", code: "COMPANION_UNAVAILABLE" }, 503);
    }
  });

  // Communications never inherit anonymous local or public-history access.
  if (ledgerDir && appSwitchEdition === 'full') {
    const commAuth = (c: Context) => auth ? authenticateApiRequest(auth, c.req.header('authorization') ?? (getCookie(c, DEVICE_SESSION_COOKIE) ? `Bearer ${getCookie(c, DEVICE_SESSION_COOKIE)}` : undefined), getCookie(c, SESSION_COOKIE)) : undefined;
    const communications = new CommunicationsStore(appData(ledgerDir, 'communications').path('communications'), Date.now, () => undefined);
    registerCommunications(localData,communications);
    mountCommunicationsRoutes(app, communications, {
      // Local console access follows the same trust boundary as other local APIs.
      reader: c => !isPublic(c) || commAuth(c)?.ok === true,
      device: c => { const result = auth && authenticateApiRequest(auth, c.req.header('authorization'), undefined); return result && result.ok && result.source === 'bearer' && result.record.kind === 'device' ? result.record.id : undefined; }
    });
  }
  const androidConfig: ReturnType<typeof resolveAndroidConfig> = appSwitchEdition === 'full' ? resolveAndroidConfig(process.env, ledgerDir) : {};
  if (androidConfig.releaseDir) localData.register({app:'android',name:'release',sensitive:false,title:'Android 正式版本 更新说明',
    fields:['versionCode','versionName','minSdk','notes'],rows:async()=>{
      const release=await localAndroidRelease(androidConfig.releaseDir!);
      return release?[release]:[];
    }});
  mountAndroidReleaseRoutes(app, { dir: androidConfig.releaseDir, isPublic, serviceNotifications: svc.serviceNotifications, canRead: c => !!authId(c) && (!isPublic(c) || !!(options.runtime?.settings().publicHistory || options.runtime?.settings().publicControl)) });
  // V3.52：局域网直连识别。探针本身在 main.ts 里监听；这里只给已登录设备读取候选地址、端口与验证密钥。测试不带数据目录时不开。
  if (ledgerDir) mountLanNetworkRoute(app, { canRead: c => !!authId(c) && (!isPublic(c) || !!(options.runtime?.settings().publicHistory || options.runtime?.settings().publicControl)), key: loadProbeKey(ledgerDir), port: probePort(process.env), appPort: lanAppPort(process.env) });
  // 连接状态弹层里的 主机 资源占比与网速；与局域网探测同一读取权限。
  mountHostStatsRoute(app, { canRead: c => !!authId(c) && (!isPublic(c) || !!(options.runtime?.settings().publicHistory || options.runtime?.settings().publicControl)) });
  if (ledgerDir) {
    let capabilityGateway:CapabilityGateway|undefined;
    if (appSwitchEdition === 'full' && svc.serviceNotifications) {
      mountBrowserSubscriptions(app, {
        file: appData(ledgerDir, 'web-x').path('browser-subscriptions', 'subscriptions.sqlite'),
        registry: localData, inbox: svc.serviceNotifications, port: options.browserSubscriptionPort,
        enabled: () => !!appSwitches?.enabled('web-x'),
        allowed: (c: Context, write: boolean) => !isPublic(c) || !!(options.runtime?.settings().publicControl ||
          (!write && options.runtime?.settings().publicHistory)),
        serving: options.submissionsServing, signal: options.shutdownSignal,
      });
    }
    const gateway=()=>{
      if(!capabilityGateway){
        const root=appData(ledgerDir,'resources').path('capability-gateway');
        capabilityGateway=new CapabilityGateway(new GatewayStore(join(root,'gateway.sqlite')),new FileVault(join(root,'vault')),undefined,s=>redactCapabilityText(s).text);
        options.shutdownSignal?.addEventListener('abort',()=>capabilityGateway?.store.close(),{once:true});
      }
      return capabilityGateway;
    };
    const mailDigest = new MailDigest(appData(ledgerDir,'resources').path('mail-digest.json'), gateway,
      report => publishMailDigest(report, svc.serviceNotifications, pushDailyReport),
      options.mailDigestPort ? modelSummarizer(options.mailDigestPort) : undefined);
    const digestBody = (c: Context) => c.req.json().catch(() => { throw new DigestError('INVALID_RULES'); });
    const digestRequest = async (c: Context, work: () => Promise<object>, respondAsync = false) => {
      c.header('Cache-Control','private, no-store');
      if (isPublic(c) && !options.runtime?.settings().publicControl) return c.json({ error: '需要控制权限' },403);
      try {
        const result = await work();
        const pending = respondAsync && (('previewRequest' in result &&
          (result.previewRequest as { status?: string } | undefined)?.status === 'pending') || ('importRequest' in result &&
          (result.importRequest as { status?: string } | undefined)?.status === 'pending'));
        return c.json(result, pending ? 202 : 200);
      } catch (error) {
        const failure = digestError(error);
        return c.json({ code: failure.code, error: failure.message }, failure.status);
      }
    };
    app.get('/api/mail-digest', c => digestRequest(c, () => {
      const requestId = c.req.query('previewRequestId');
      return requestId ? mailDigest.previewStatus(requestId) : mailDigest.view();
    }));
    app.post('/api/mail-digest/preview', c => {
      const respondAsync = c.req.header('Prefer')?.toLowerCase() === 'respond-async';
      return digestRequest(c, async () => {
        const raw = await digestBody(c);
        return respondAsync ? mailDigest.startPreview(raw) : mailDigest.preview(raw);
      }, respondAsync);
    });
    app.post('/api/mail-digest/configure', c => digestRequest(c, async () => mailDigest.configure(await digestBody(c))));
    app.post('/api/mail-digest/retry', c => digestRequest(c, async () => mailDigest.retry()));
    app.post('/api/mail-digest/imports/retry', c => digestRequest(c, async () => mailDigest.startImportRetry(), true));
    // Existing serving predicate prevents blue/green duplicate generation. No predicate: no background work.
    if (options.submissionsServing) {
      const timer = setInterval(() => { void options.submissionsServing!().then(async active => { if (active) await mailDigest.tick(); }).catch(() => {}); }, 60000);
      timer.unref();
      options.shutdownSignal?.addEventListener('abort', () => clearInterval(timer), { once: true });
    }
    // Initialize storage only when an enabled session or connection-management request needs it.
    options.runtime?.setCapabilityGateway(gateway,localData);
    gatewayAccess = gateway;
    mountCapabilityRoutes(app,gateway,options.runtime,()=>{
      const calendar=calendarService().status();
      const devices=new CommunicationsStore(appData(ledgerDir,'communications').path('communications')).devices();
      return [{id:'google-calendar',name:'Google 日历 / ICS',connected:calendar.connected||calendar.sharedUrls.length>0,detail:'由日历管理，只读展示'},
        {id:'communications',name:'通讯记录',connected:devices.some(d=>d.enabled),detail:'由通讯录管理，只读展示'}];
    },(c,write)=>!isPublic(c)||!!(write?options.runtime?.settings().publicControl:options.runtime?.settings().publicHistory||options.runtime?.settings().publicControl));
  }
  if (options.runtime) {
    const notifyChanged = (u: { kind?: string }) => { if (u.kind === 'service-notifications') options.runtime!.emit('directory', {}); };
    svc.on?.('update', notifyChanged);
    options.shutdownSignal?.addEventListener('abort', () => svc.off('update', notifyChanged), { once: true });
    // 原生 FCM 队列在下面创建；日程提醒两个通道都要入队，任一失败不影响另一个。
    let nativeReminders: NativeNotifications | undefined;
    let noteReminderService: NoteReminders | undefined;
    let webReminders: WebPushService | undefined;
    if (options.webPush) {
      const runtime = options.runtime;
      const push = new WebPushService({ ...options.webPush, runtime, authorized: (owner, publicDevice) => {
        if (!publicDevice) return owner === "local";
        const settings = runtime.settings();
        return !!auth?.isActive(owner) && !!(settings.publicHistory || settings.publicControl);
      } });
      webReminders = push;
      mountNotificationRoutes(app, push, {
        owner: c => authId(c) ?? (!isPublic(c) ? "local" : undefined), isPublic,
        canRead: c => !isPublic(c) || !!(runtime.settings().publicHistory || runtime.settings().publicControl)
      });

    }
    let nativeSend: ReturnType<typeof fcmFromServiceAccount> | undefined;
    const nativeAccount=androidConfig.fcmServiceAccount;
    if(nativeAccount)try{const send=fcmFromServiceAccount(nativeAccount);nativeSend=appSwitches?(async(token,data,authorized)=>{if(!appSwitches.enabled('android'))throw new Error('Android 客户端已在设置里关闭');await send(token,data,authorized);}):send;}catch{console.error('原生推送配置无效，服务未启用');}
    nativeReminders = mountNativeNotificationRoutes(app, { runtime: options.runtime,
      ...(nativeSend && ledgerDir ? {config:{dir:appData(ledgerDir,'android').path('native-notifications'),send:nativeSend}}:{}),
      owner:c=>{if(!auth)return undefined;const result=authenticateApiRequest(auth,c.req.header('authorization'),undefined);return result.ok && result.record.kind==='device'?result.record.id:undefined;},
      authorized:owner=>!!auth?.isActive(owner),canRead:()=>!!(options.runtime?.settings().publicHistory || options.runtime?.settings().publicControl),shutdown:options.shutdownSignal });
    // 日程提醒：记录里的提醒时间由 note-reminder 在新建 / 编辑时算好，这里只负责到点全端推送。
    // 测试里的轻量 svc 桩没有记录存储与事件总线，跳过（不影响通知路由本身）。
    const reminderPush = ledgerDir && svc.notes && typeof svc.on === "function" ? new NoteReminders({
      notes: svc.notes,
      dir: join(appData(ledgerDir!, "notifications").path("notifications"), "note-reminders"),
      autoStart: false,
      send: (notice) => {
        svc.serviceNotifications?.publish({ id: notice.id, app: '日程', scene: 'schedule-reminder', title: notice.title, body: notice.body, href: notice.url, at: new Date(notice.at).toISOString() });
        let failure: unknown;
        try {
          webReminders?.remind({ id: notice.id, title: notice.title, body: notice.body, url: notice.url, at: notice.at, expires: notice.at + 15 * 60_000 });
        } catch (error) { failure = error; }
        try {
          nativeReminders?.enqueueReminder({ eventId: notice.id, title: notice.title, body: notice.body,
            route: notice.url.replace(/^\//, ""), at: notice.at, expiresAt: notice.at + 15 * 60_000 });
        } catch (error) { failure ??= error; }
        if (failure) throw failure;
      }
    }) : undefined;
    if (reminderPush) {
      noteReminderService = reminderPush;
      svc.on("update", (u: { kind?: string }) => { if (u.kind === "notes") reminderPush.wake(); });
      options.shutdownSignal?.addEventListener("abort", () => reminderPush.stop(), { once: true });
    }
    // 两个推送通道都就绪后再开始扫描。
    noteReminderService?.start();
    // 邮件日报提醒：和日程提醒同一套两路推送（各通道的保留时长见 pushHejiTraffic）。
    pushDailyReport = (notice) => pushHejiTraffic(notice, { ...(webReminders ? { web: webReminders } : {}), ...(nativeReminders ? { native: nativeReminders } : {}) });
    // runtime 升级自检不兼容：推送到所有已开启通知的设备（成功只在设置页卡片留痕，不推送）
    if (options.runtime && typeof options.runtime.on === "function") {
      const onUpgradeCheck = ({ record, notify }: { record: import("@pi-agent/runtime-sessions").UpgradeCheckRecord; notify: boolean }) => {
        if (!notify) return;
        const label = record.runtimeKind === "codex" ? "Codex" : record.runtimeKind;
        const notice = { id: `runtime-upgrade:${record.id}`, title: `${label} 升级后自检未通过`, body: (record.reason ?? "升级后的版本与平台可能不兼容").slice(0, 200), url: "/#/runtimes", at: Date.now() };
        try { webReminders?.remind({ ...notice, expires: notice.at + 24 * 3600_000 }); } catch { /* 没开通知或推送存储忙：卡片上仍有记录 */ }
        try { nativeReminders?.enqueueReminder({ eventId: notice.id, title: notice.title, body: notice.body, route: notice.url.replace(/^\//, ""), at: notice.at, expiresAt: notice.at + 24 * 3600_000 }); } catch { /* 同上 */ }
      };
      options.runtime.on("upgrade-check", onUpgradeCheck);
      options.shutdownSignal?.addEventListener("abort", () => options.runtime!.off("upgrade-check", onUpgradeCheck), { once: true });
    }
    const rooms = options.rooms ?? new RoomService(options.runtime);
    const enabled=options.sessionSyncEnabled??process.env['PI_SESSION_SYNC']!=='0',journal=options.sessionSyncJournal??new SessionSyncJournal();
    const stillAuthenticated=(c:Context)=>{
      if (c.req.header('authorization') !== undefined || getCookie(c, DEVICE_SESSION_COOKIE) !== undefined) {
        if (!auth) return false;
        const device = authenticateApiRequest(auth, c.req.header('authorization') ?? `Bearer ${getCookie(c, DEVICE_SESSION_COOKIE)}`, undefined);
        return device.ok && device.record.id === authId(c);
      }
      if(!options.login||!isPublic(c)) return true;
      const checked=auth?.inspect(getCookie(c,SESSION_COOKIE));
      if(checked?.ok&&checked.record.id===authId(c)) return true;
      logAuthFailure(c,"sync-401",checked&&!checked.ok?checked.reason:"session-changed",checked?.ok?checked.record.id:checked?.id);
      return false;
    };
    app.get('/api/session-sync/capabilities', (c) => { c.header('Cache-Control', 'private, no-store'); return c.json({ protocolVersion: 1, persistence: { supported: true, schema: 1 }, incremental: { supported: enabled,protocolVersion:1 }, restore:{supported:true,schema:1} }); });
    local.registerRooms(localData,rooms);
    mountRoomRoutes(app, rooms, { isPublic, actor: (c) => authId(c) ?? (isPublic(c) ? "public" : "local"), authPartition: (c) => authId(c) ?? null,stillAuthenticated,sync:{enabled,journal,sources:new RoomSyncSources(rooms)} });
    const sessionMemoryPort=new RuntimeMemoryPort();
    const resolveLocalRuntimeBin = (kind: Exclude<RuntimeKind, "pi">): string | undefined => {
      const home = homedir();
      const pathDirs = (process.env["PATH"] ?? "").split(":").filter(Boolean);
      if (kind === "codex") {
        const list = [
          process.env["PI_AGENT_CODEX_BIN"],
          "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
          "/Applications/Codex.app/Contents/Resources/codex",
          join(home, ".local/bin/codex"), "/opt/homebrew/bin/codex", "/usr/local/bin/codex",
          ...pathDirs.map((d) => join(d, "codex")),
        ];
        return list.find((p): p is string => !!p && existsSync(p));
      }
      if (kind === "antigravity") {
        const list = [
          process.env["PI_AGENT_AGY_BIN"],
          join(home, ".local/bin/agy"), "/opt/homebrew/bin/agy", "/usr/local/bin/agy",
          ...pathDirs.map((d) => join(d, "agy")),
        ];
        return list.find((p): p is string => !!p && existsSync(p));
      }
      if (kind === "qodercn") {
        const list = [
          process.env["PI_AGENT_QODERCN_BIN"],
          join(home, ".qoder-cn/entry/qodercn"),
          join(home, ".local/bin/qoderclicn"),
          join(home, ".qoder-cn/bin/qoderclicn/qoderclicn"),
          ...pathDirs.flatMap((d) => [join(d, "qodercn"), join(d, "qoderclicn")]),
        ];
        return list.find((p): p is string => !!p && existsSync(p));
      }
      const list = [
        process.env["PI_AGENT_CLAUDE_BIN"],
        join(home, ".local/bin/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude",
        ...pathDirs.map((d) => join(d, "claude")),
      ];
      return list.find((p): p is string => !!p && existsSync(p));
    };
    const defaultRuntimeAuth: RuntimeAuthService | undefined = options.runtimeAuth ?? (typeof options.runtime.probe === "function" ? (() => {
      const flows = new RuntimeAuthFlowManager({
        cwd: homedir(),
        resolveBinary: resolveLocalRuntimeBin,
        envFor: () => allowlistedEnv(),
        verifyProfile: (kind) => options.runtime!.probe(kind, { reloggedIn: true }),
      });
      options.shutdownSignal?.addEventListener("abort", () => flows.shutdown(), { once: true });
      const capOf = (kind: RuntimeKind): RuntimeAuthCapability => ({
        managedInstall: false,
        requiresNetworkGate: false,
        installed: kind === "pi" ? true : Boolean(resolveLocalRuntimeBin(kind)),
        enabled: true,
        isolatedCredentials: false,
        supportsApiKey: kind === "pi" || kind === "codex",
        loginMode: kind === "pi" ? "api-key" : kind === "codex" ? "callback" : kind === "antigravity" ? "code-paste" : kind === "qodercn" ? "terminal" : "hybrid",
      });
      return {
        capabilities: () => ({
          isolatedCredentials: false,
          runtimes: {
            codex: capOf("codex"),
            "claude-code": { ...capOf("claude-code"), enabled: false, installed: false },
            pi: capOf("pi"),
            antigravity: capOf("antigravity"),
            qodercn: capOf("qodercn"),
          },
        }),
        startLogin: (kind) => flows.start(kind),
        loginStatus: (kind, flowId) => flows.status(kind, flowId),
        submitLogin: (kind, flowId, input) => flows.submit(kind, flowId, input),
        verifyLogin: (kind, flowId) => flows.verify(kind, flowId),
        cancelLogin: (kind, flowId) => flows.cancel(kind, flowId),
        shutdown: () => flows.shutdown(),
      };
    })() : undefined);
    // 回合结束时检查回复里写给用户的文件路径：用与点开时同一套定位 + 授权判断（checkPreviewFile），读不到的自动反馈给 runtime
    if (options.runtime && typeof options.runtime.setDeliverableChecker === 'function') {
      const mgr = options.runtime;
      mgr.setDeliverableChecker(async ({ pid, workspace, runtimeKind, refs }) => {
        const scope = { workspace, roots: mgr.workspaceRoots(runtimeKind as RuntimeKind), referencedFiles: mgr.store.binding(pid) ? temporaryFileReferences(mgr.store.events(pid)) : [] };
        const bad: Array<{ ref: string; reason: string }> = [];
        for (const ref of refs) { const r = await checkPreviewFile(scope, ref.path, ref.hints); if (!r.ok) bad.push({ ref: ref.path, reason: r.reason }); }
        return bad;
      });
    }
    // 设计轮次日志（v4.32）：轮前载入的合同版本、回合结束每道设计检查的结论，给「检查与上线记录」按会话汇总
    if (options.runtime && typeof (options.runtime as { setDesignJournal?: unknown }).setDesignJournal === 'function') {
      const turnsDir = join(diagnosticsDir(ledgerDir), "design-turns");
      (options.runtime as unknown as { setDesignJournal: (fn: (row: unknown) => void) => void }).setDesignJournal((row) => appendDesignTurn(turnsDir, row));
    }
    // 设计漂移守护：宿主的棘轮（scripts/design-ratchet.mjs）不可用时不启用，不影响会话
    if (options.runtime && typeof options.runtime.setDesignDriftChecker === 'function') {
      const mgr = options.runtime;
      const driftDir = join(diagnosticsDir(ledgerDir), "design-drift");
      void createDesignDriftChecker().then((checker) => { if (checker) mgr.setDesignDriftChecker(withDesignDriftStats(checker, driftDir)); }).catch(() => {});
    }
    // 现代网页写法（WP4）：宿主 scripts/lib/mwg.mjs 不在就不启用；上游包没装时检查器照样注入，由它在会话里报「不可用」
    if (options.runtime && typeof options.runtime.setDesignLegacyChecker === 'function') {
      const mgr = options.runtime;
      const mwgDir = join(diagnosticsDir(ledgerDir), "design-mwg");
      void createDesignMwgChecker().then((checker) => { if (checker) mgr.setDesignLegacyChecker(withDesignMwgStats(checker, mwgDir)); }).catch(() => {});
    }
    // 视觉评审（WP9）：L1 通过后后台评审，只记录 + 下一轮提醒；没有看图模型就不启用
    if (options.runtime && typeof options.runtime.setDesignVisualReviewer === 'function' && ledgerDir) {
      const reviewer = createDesignVisualReviewer(options.designReviewPort, join(diagnosticsDir(ledgerDir), "design-review"), acceptedReviewNotes);
      if (reviewer) options.runtime.setDesignVisualReviewer(reviewer);
    }
    // 交付前自动打磨 L1（v4.26）：宿主的 scripts/design-polish.mjs 或 Playwright 不可用时不启用，不影响会话
    if (options.runtime && typeof options.runtime.setDesignPolishChecker === 'function') {
      const mgr = options.runtime;
      const ledgerFile = join(diagnosticsDir(ledgerDir), "design-polish", "ledger.jsonl");
      // 发布门禁证据（WP7）：同一轮检查按候选指纹再记一份 v2，部署守候进程读它判定放行
      const evidenceLedgerFile = join(diagnosticsDir(ledgerDir), "design-evidence", "ledger.jsonl");
      // 界面裁定：会话里判过「不用修」的先例（自愈的界面裁定，source=polish），命中就按先例放行
      const rulingStore = () => diagnostics?.selfHeal?.store;
      void createDesignPolishChecker(undefined, undefined, ledgerFile, {
        evidenceLedgerFile, designRevisionsRoot: revisionStoreRoot(ledgerDir),
        rulings: () => (rulingStore()?.uiRulings() ?? []).filter((r) => r.source === "polish"),
        onRulingHits: (ids) => rulingStore()?.hitUiRulings(ids),
        fidelity: (o) => compareApproved(join(diagnosticsDir(ledgerDir), "design-candidates"), revisionStoreRoot(ledgerDir), o),
        baselines: async (o) => summarizeCompare(await compareWithBaselines({ dir: join(diagnosticsDir(ledgerDir), "design-baselines"), shots: o.shots, routes: o.routes, root: o.root, source: "turn-end", ...(o.session ? { session: o.session } : {}), ...(o.turnNo ? { turnNo: o.turnNo } : {}) })),
      })
        .then((checker) => { if (checker) mgr.setDesignPolishChecker(checker); }).catch(() => {});
    }
    // 设计质量闭环 P0-a（v4.30）：原型候选建档 + 规范检查，观察期只记录；宿主棘轮脚本不可用时不启用
    if (options.runtime && typeof options.runtime.setDesignCandidateChecker === 'function' && ledgerDir) {
      const mgr = options.runtime;
      // L2 看图评审（P0-c）：订阅制 runtime 按自愈风险评审 2 号位同一顺位（Claude → Antigravity → Codex），每次评审时现解析席位
      // （登录、额度会变），额度耗尽就换下一个，默认模型看不了图的跳过；都不可用就记「没评成」
      const reviewWork = join(appData(ledgerDir, 'deploy-ops').foreign('runtime-sessions', 'runtime'), 'design-preview-review');
      const reviewer = createPreviewReviewer(async () => {
        const router = options.backgroundRouter;
        const configured = await router?.seats("ui-preview-review", { ...PREVIEW_REVIEW_CONFIG_BASE, provider: "", model: "" }, true);
        if (configured) return configured;
        const seats = await Promise.all(PREVIEW_REVIEW_RUNTIMES.map(async kind => {
          const seat = await resolveRuntimeSeat(kind, {
            workspaceRoot: reviewWork,
            settings: () => mgr.settings(),
            profile: k => mgr.profile(k),
            driver: k => mgr.drivers[k],
            readRateLimit: async (k, scopeId) => { try { return await mgr.refreshRateLimit(k, { automatic: true }); } catch { return mgr.store.rateLimits()[scopeId]; } },
          }, PREVIEW_REVIEW_CONFIG_BASE, "原型视觉评审");
          return { ...requireImageSeat(seat, mgr.profile(kind)), runtime: kind };
        }));
        return router?.observeSeats("ui-preview-review", seats) ?? seats;
      });
      void createDesignPreviewChecker({ storeDir: join(diagnosticsDir(ledgerDir), "design-candidates"), designRevisionsRoot: revisionStoreRoot(ledgerDir), reviewer })
        .then((checker) => { if (checker) mgr.setDesignCandidateChecker(checker); }).catch(() => {});
    }
    mountRuntimeRoutes(app, options.runtime, {
      backgroundModels: options.backgroundRouter?.models,
      isUiFixSession: id => diagnostics?.selfHeal?.isUiFixSession(id) ?? false,
      isUserSession: c => {
        const id = authId(c);
        if (!id || !auth) return false;
        // Bearer 和设备 Cookie 已由 authenticateApiRequest 刷新并排除验收登录。
        if (c.get("authSource" as never) === "bearer") return true;
        const token = getCookie(c, SESSION_COOKIE);
        const login = c.req.method === "GET" ? auth.inspect(token) : auth.inspectFresh(token);
        return login.ok && login.record.id === id && login.record.kind === "browser";
      },
      serviceNotifications: svc.serviceNotifications,
      ...(defaultRuntimeAuth ? { runtimeAuth: defaultRuntimeAuth } : {}),
      ...(options.codexReset ? { codexReset: options.codexReset } : {}),
      factAudit:(...args)=>sessionMemoryPort.factAudit(...args),
      publicMemoryEntry:prefix=>publicMemoryService?.entryByPrefix(prefix),
      iterations: svc.noteIterations,
      validateRecordSources: refs=>svc.noteRelations.verifySources(refs),
      ...(diagnostics ? { requiresWorktree: (noteId: string, workspace: string) => managedRepairRequiresWorktree((id) => diagnostics.findings.noteIds().has(id), noteId, workspace) } : {}),
      rooms, isPublic, actor: (c) => authId(c) ?? (isPublic(c) ? "public" : "local"), authPartition: (c) => authId(c) ?? null,
      ...(ledgerDir ? { readStateFile: appData(ledgerDir, 'notifications').path('read-state.json') } : {}),
      stillAuthenticated,sync:{enabled,journal,sources:new RuntimeSyncSources(options.runtime)},
      ...(options.shutdownSignal ? { shutdown: options.shutdownSignal } : {}),
      ...(options.submissionsServing ? { submissionsServing: options.submissionsServing } : {}),
      ...(options.revealFile ? { revealFile: options.revealFile } : {}),
      ...(options.deployQueue ? { deployQueue: options.deployQueue } : {}),
      ...(options.ciQueues ? { ciQueues: options.ciQueues } : {}),
      ...(verifyService ? { verifyService } : {}),
      ...(options.platformReports ? { platformReports: options.platformReports } : {}),
      providerBalances: (providers) => svc.modelBalances(providers, { waitMs: 0 }),
      cachedBalances: (providers) => svc.modelBalancesCached(providers),
      // 页面级通知合并进 runtime 实时流：浏览器只保留一条 SSE（app=1）。
      appUpdates: (listener) => { svc.on("update", listener); return () => svc.off("update", listener); },
      noteImage: (id) => svc.noteImageOriginal(id),
    });
    // 归档会话时把从这条待办发起的关联待办标记完成（待办可能在别的入口被删掉，这里幂等且不抛错）
    const archiveRuntime = options.runtime;
    // 对话应用中已关联会话的待办（含已归档单条会话；推荐会话在“重新推荐”前）先过滤，不再进入推荐候选或触发 AI 分析
    svc.noteIterations?.setLinkedNotes(() => svc.noteIterations.linkedNoteIds(archiveRuntime.store.allBindings()));
    svc.noteIterations?.sync();
    // 直接从待办发起会话后立即调整推荐，不依赖列表读取或下一次后台轮询。
    archiveRuntime.on("session", (u: { platformSessionId: string }) => {
      if (!archiveRuntime.store.binding(u.platformSessionId)?.noteRef) return;
      svc.noteIterations?.sync();
      svc.noteIterations?.wake();
    });
    archiveRuntime.on("archived", (u: { platformSessionId: string; noteId?: string }) => {
      const binding = archiveRuntime.store.binding(u.platformSessionId);
      const noteId = u.noteId ?? binding?.noteRef?.noteId;
      if (noteId) svc.completeNoteFromSession(noteId);
      // 推荐任务是多条待办聚合的大待办：归档后它的全部来源待办同样标记完成
      if (binding?.recommendationRef) reconcileIterations(svc, archiveRuntime);
    });
  }

  if (verifyService) mountVerifyRoutes(app, verifyService);
  let publicMemoryService: PublicMemoryService | undefined;
  // 记忆对齐（docs/requirements/memory-alignment）：平台记忆与各 runtime 私有记忆的冲突，每晚发现并交给 runtime 自己修
  let memoryAlignment: MemoryAlignmentService | undefined;
  const memorySync = options.runtime && ledgerDir ? new MemorySyncService({root:appData(ledgerDir,'memory').path('memory'),runtime:options.runtime,...(options.memorySyncEnabled === undefined ? {} : {enabled:options.memorySyncEnabled})}) : undefined;
  if(memorySync && options.runtime) {
    const runtime=options.runtime;
    // 平台公共记忆：条目由 v2 流水线从平台会话里提炼（见下方 PipelineService），这里是设置 / 新会话注入 / 按需索引 / 使用率。
    // 已知项目：来自所有会话的仓库根 / 工作目录（worktree 会话归到原仓库）
    const catalog=()=>buildCatalog([...runtime.store.allBindings()].reverse().map(b=>({workspace:b.workspace,repoRoot:b.worktree?.repoRoot})));
    const pipelineStore=new PipelineStore(pipelineRoot(ledgerDir!));
    publicMemoryService=new PublicMemoryService({
      store:new PublicMemoryStore(appData(ledgerDir!,'memory').path('memory-public')),
      topicsSource:()=>pipelineStore.topics(),
      projects:catalog,
      baseUrl:`http://127.0.0.1:${options.proxyPort??options.port??8788}`
    });
    // 新会话首轮注入：开关默认关；关闭或没有可注入条目时返回 null（manager 不动提示词）
    const injecting=publicMemoryService;
    if(typeof runtime.setPublicMemoryProvider==='function')runtime.setPublicMemoryProvider(ctx=>{const block=injecting.injectionFor(projectAliasesOf({workspace:ctx.workspace,repoRoot:ctx.repoRoot}),{...(ctx.prompt!==undefined?{prompt:ctx.prompt}:{}),...(ctx.onlyScenes?.length?{onlyScenes:ctx.onlyScenes}:{})});
      // Codex 的保险：它的主记忆由后台合并生成、手记可能被覆盖，还没核对通过的更正在首轮一起告诉它（只首轮，不进场景补载）
      const correction=block&&ctx.runtimeKind==='codex'&&!ctx.onlyScenes?.length?memoryAlignment?.codexCorrection():null;
      return block?{text:correction?`${block.text}\n\n${correction}`:block.text,count:block.count,onDemand:block.onDemand,...(block.rules.length?{rules:block.rules}:{}),...(block.sceneSupplement?{sceneSupplement:true}:{}),topicIds:block.topicIds}:null;});
    if(typeof runtime.setPublicMemorySupplementProvider==='function')runtime.setPublicMemorySupplementProvider(ctx=>{const s=injecting.settings();if(!s.injectEnabled||!s.proactiveSupplement)return{active:false,block:null};const block=injecting.supplementFor(projectAliasesOf({workspace:ctx.workspace,repoRoot:ctx.repoRoot}),{prompt:ctx.prompt,excludeTopicIds:ctx.excludeTopicIds,...(ctx.extraScenes?.length?{extraScenes:ctx.extraScenes}:{})});return{active:true,block:block?{text:block.text,count:block.count,topicIds:block.topicIds}:null};});
    if(typeof runtime.setPublicMemoryReinjectProvider==='function')runtime.setPublicMemoryReinjectProvider(ctx=>{const block=injecting.reinjectionFor(projectAliasesOf({workspace:ctx.workspace,repoRoot:ctx.repoRoot}),{topicIds:ctx.topicIds});return block?{text:block.text,count:block.count,topicIds:block.topicIds}:null;});
    // 回合结束按最新规则检查：老会话登记的是首轮快照，规则后来改挂代码规则 / 补了触发词，下一轮就用上
    if(typeof runtime.setPublicMemoryRuleResolver==='function')runtime.setPublicMemoryRuleResolver((ids:readonly string[])=>currentRulesOf(pipelineStore.topics(),ids));
    // 即时通道：明确记忆指令、引用纠正及随后确认，本轮结束只提炼当前会话。
    let instantPipeline:PipelineService|undefined;
    const onTurnEnded=(c:{platformSessionId:string;turnNo:number})=>{
      try{
        if (!instantPipeline || !ledgerDir) return;
        // 触发与提炼共用原始平台账本，避免原生回传覆盖来源，并复用引用修订及真人过滤。
        const session = captureSessions({ dataDir: ledgerDir, sessionIds: [c.platformSessionId], manualMarks: instantPipeline.store.manualMarks() }).sessions[0];
        const messages = session?.messages.filter(message => message.turnNo === c.turnNo) ?? [];
        // 用户已在这一轮的消息上手动「加入记忆」：那次已经提炼过，本轮结束不再自动提炼
        if (messages.some(message => message.manual)) return;
        if (!needsInstantIntake(messages.map(message => message.text)) && !messages.some(message => message.memoryRevision)) return;
        void instantPipeline.instant(c.platformSessionId).catch(e=>console.warn(`[memory-pipeline] 即时提炼异常：${(e as Error).message}`));
      }catch(e){console.warn(`[memory-pipeline] 即时提炼判断失败：${(e as Error).message}`);}   // manager 会吞观察者的异常，这里留下痕迹
    };
    // 强约束里 DeepSeek 写的规则（没有对应代码的）每轮结束由判定模型按四要素核对
    if(options.memoryTitlePort&&typeof runtime.setModelRuleJudge==='function')runtime.setModelRuleJudge(createRuleJudge(options.memoryTitlePort));
    if(typeof runtime.setEvidenceReaders==='function')runtime.setEvidenceReaders(evidenceReaders({releaseDir:androidConfig.releaseDir??(ledgerDir?appData(ledgerDir,'memory').foreign('android','android-release'):undefined)}));
    // 记忆 harness（docs/requirements/memory-harness）：轮次台账 + 指标 + 观察期转正/退回 + 软约束抽样 + 每周复看。
    const memoryHarness=new MemoryHarnessService({
      root:pipelineRoot(ledgerDir!),
      topics:()=>pipelineStore.topics(),
      state:()=>{try{const st=pipelineStore.read();return{changes:st.changes??[],pending:pendingCountsOf(st)};}catch{return null;}},
      legacyEnforcement:()=>injecting.enforcementStats(),
      resolveLookupId:prefix=>injecting.topicIdByPrefix(prefix),
      originOf:(sessionId,turnNo)=>{const turn=runtime.store.binding(sessionId)?.turns.find(t=>t.turnNo===turnNo);if(!turn)return'auto';if(turn.origin?.kind==='user')return'human';const origin=turnOrigin(runtime.store.operation(turn.operationId)?.idempotencyKey);return origin==='human'&&turn.origin?'auto':origin;},
      sessionTitle:sessionId=>runtime.store.binding(sessionId)?.title,
      notify:notice=>svc.serviceNotifications.publish(notice),
      samplingEnabled:()=>injecting.settings().softSamplingEnabled===true,
      setSamplingEnabled:enabled=>{const view=injecting.view() as {mutationVersion:string};return injecting.updateSettings(view.mutationVersion,{softSamplingEnabled:enabled}).softSamplingEnabled;},
      ...(options.memoryTitlePort?{samplingPort:options.memoryTitlePort}:{}),
      turnContent:(sessionId,turnNo)=>{try{const evs=runtime.store.events(sessionId).filter(e=>e.turnNo===turnNo&&e.kind==='message'&&!e.partial&&e.text);const userPrompt=evs.filter(e=>e.role==='user').map(e=>e.text!).join('\n');const assistantReply=evs.filter(e=>e.role==='assistant').map(e=>e.text!).join('\n\n');return assistantReply?{userPrompt,assistantReply}:null;}catch{return null;}},
      setRuleMode:input=>{if(!instantPipeline)throw new Error('流水线服务未启动');return instantPipeline.setRuleMode(input.topicId,{mode:input.mode,by:input.by,...(input.reason?{reason:input.reason}:{})});},
      promoteFromRepeat:input=>{if(!instantPipeline)return{promoted:false};return instantPipeline.promoteFromRepeat(input.topicId,{changeId:input.changeId,...(input.quote?{quote:input.quote}:{}),...(input.sessionId?{sessionId:input.sessionId}:{})});},
      reviewTopic:input=>{if(!instantPipeline)throw new Error('流水线服务未启动');return instantPipeline.reviewStaleTopic(input.topicId,{action:input.action,...(input.note?{note:input.note}:{})});},
      revertAutoPromotedTier:input=>{if(!instantPipeline)throw new Error('流水线服务未启动');return instantPipeline.revertAutoPromotedTier(input.topicId,{...(input.note?{note:input.note}:{})});},
      acknowledgeRepeats:input=>{if(!instantPipeline)throw new Error('流水线服务未启动');return instantPipeline.acknowledgeRepeats(input.topicId,{...(input.note?{note:input.note}:{})});},
      // 第三步 3C：分流与移交（归属 / 注入方式 / 移交通道 / 存量审计）
      setOwnership:input=>{if(!instantPipeline)throw new Error('流水线服务未启动');return instantPipeline.setOwnership(input.topicId,{area:input.area});},
      setInjectMode:input=>{if(!instantPipeline)throw new Error('流水线服务未启动');return instantPipeline.setInjectMode(input.topicId,{mode:input.mode});},
      handoffAction:input=>{if(!instantPipeline)throw new Error('流水线服务未启动');const{topicId,...rest}=input;return instantPipeline.handoffAction(topicId,rest);},
      ownershipAuditEstimate:()=>{if(!instantPipeline)throw new Error('流水线服务未启动');return instantPipeline.ownershipAuditEstimate();},
      auditOwnership:()=>{if(!instantPipeline)throw new Error('流水线服务未启动');return instantPipeline.auditOwnership();},
      deployCheckContext:sessionId=>{try{const b=runtime.store.binding(sessionId);if(!b)return null;const events=runtime.store.events(sessionId);const turnNo=b.turns.at(-1)?.turnNo??1;const lastOrigin=b.turns.at(-1)?.origin;const isAutoRetry=!!(lastOrigin&&lastOrigin.kind!=='user');return{runtime:b.runtimeKind,turnNo,userConfirmation:extractUserConfirmationFact({turns:b.turns,events,turnNo,isAutoRetry})};}catch{return null;}},
      alignmentAttention:()=>(memoryAlignment?.attention()??[]) as AttentionItem[],
      recordDeployCheckNotice:input=>{try{runtime.recordSystemNotice(input.sessionId,{idempotencyKey:input.key.replace(/[^A-Za-z0-9_-]/g,'-').slice(0,80),text:input.text},'platform');}catch{/* 会话不在了就不提示 */}},
      log:m=>console.warn(`[memory-harness] ${m}`)
    });
    if(typeof runtime.setPublicMemoryObserver==='function')runtime.setPublicMemoryObserver({
      turnEnded:c=>{memoryHarness.observeTurnEnded({sessionId:c.platformSessionId,runtime:c.runtimeKind,turnNo:c.turnNo,status:c.status});onTurnEnded(c);},
      // 使用率里「收到注入的会话数」只数首轮；场景补载只进台账
      injected:c=>{if((c.kind??'first')==='first')injecting.observeInjection({runtime:c.runtimeKind,sessionId:c.platformSessionId});memoryHarness.observeInjection({sessionId:c.platformSessionId,runtime:c.runtimeKind,...(c.turnNo!==undefined?{turnNo:c.turnNo}:{}),...(c.kind?{kind:c.kind}:{}),...(c.topicIds?{topicIds:c.topicIds}:{}),...(c.ruleIds?{ruleIds:c.ruleIds}:{}),...(c.onDemand!==undefined?{onDemand:c.onDemand}:{})});},
      enforced:c=>injecting.recordEnforcement(c.topicId,c.pass),
      checked:c=>memoryHarness.observeCheck({sessionId:c.platformSessionId,runtime:c.runtimeKind,turnNo:c.turnNo,since:c.since,attempt:c.attempt,action:c.action,results:c.results}),
      tool:c=>{const read=injecting.observeToolEvent({runtime:c.runtimeKind,sessionId:c.platformSessionId,key:c.key,...(c.name?{name:c.name}:{}),...(c.input?{input:c.input}:{})});if(read)memoryHarness.observeLookup({sessionId:c.platformSessionId,runtime:c.runtimeKind,kinds:read.kinds,ids:read.ids,...(read.query?{query:read.query}:{}),...(c.turnNo!==undefined?{turnNo:c.turnNo}:{})});}
    });
    injecting.startMaintenance();
    const stopPublicMemory=()=>injecting.stop();
    options.shutdownSignal?.addEventListener('abort',stopPublicMemory,{once:true});runtime.on('shutdown',stopPublicMemory);
    mountPublicMemoryRoutes(app,publicMemoryService,{allowed:c=>!isPublic(c)||runtime.settings().publicControl});
    mountArchitectureRoutes(app,{allowed:c=>!isPublic(c)||runtime.settings().publicControl});
    mountMemoryHarnessRoutes(app,memoryHarness,{allowed:c=>!isPublic(c)||runtime.settings().publicControl,localOnly:c=>!isPublic(c)});
    const stopMemoryHarness=memoryHarness.startScheduler();
    options.shutdownSignal?.addEventListener('abort',stopMemoryHarness,{once:true});runtime.on('shutdown',stopMemoryHarness);
    // v2 流水线：直接从平台会话账本提炼（独立于各 runtime 的私有记忆）；每日定时运行默认关，手动触发随时可用
    if(options.memoryTitlePort&&ledgerDir){
      // 记忆的待决策（冲突 + 归属待判定）也进通知服务：一轮运行 / 整理落盘后按这一刻的条数记一条。
      const publishMemoryPending = (counts: { conflicts: number; pendingScopes: number; newest: string }): void => {
        const notice = memoryPendingNotice(counts);
        if (!notice) return;
        try { svc.serviceNotifications.publish(notice); } catch (e) { console.warn(`[memory-pipeline] 待决策通知写入失败：${(e as Error).message}`); }
      };
      const pipeline=new PipelineService({dataDir:ledgerDir,root:pipelineRoot(ledgerDir),port:options.memoryTitlePort,repoRoot:resolveRepoRoot(fileURLToPath(new URL("../../../", import.meta.url))),enabled:()=>publicMemoryService?.settings().pipelineEnabled===true,log:m=>console.warn(`[memory-pipeline] ${m}`),
        onChange:()=>{try{publicMemoryService?.ensureIndex();}catch{/* 接口兜底 */}},
        onSettled:counts=>publishMemoryPending(counts),
        // 每日提炼被闸门挂起（待提炼的太多）：记一条通知，请人确认后再继续（v4.33）
        onHeld:held=>{try{svc.serviceNotifications.publish(memoryHeldNotice(held));}catch(e){console.warn(`[memory-pipeline] 挂起通知写入失败：${(e as Error).message}`);}},
        // 进展标题：集成部署的“Merge commit …”换成会话自己的提交标题（到各项目的仓库根里查）
        resolveTitle:gitTitleResolver(()=>[...new Set([...runtime.store.allBindings()].map(b=>b.worktree?.repoRoot).filter((r):r is string=>!!r))])});
      local.registerMemory(localData,pipeline);
      instantPipeline=pipeline;
      mountPipelineRoutes(app,pipeline,{allowed:c=>!isPublic(c)||runtime.settings().publicControl});
      // 记忆对齐：平台不直接写任何 runtime 的记忆库，冲突交给该 runtime 自己的会话改；花费和会话计入自愈预算
      const alignRepo=resolveRepoRoot(fileURLToPath(new URL("../../../", import.meta.url)));
      memoryAlignment=new MemoryAlignmentService({
        root:pipelineRoot(ledgerDir),
        topics:()=>pipelineStore.topics(),
        readRuntime:createRuntimeReader({projects:()=>catalog().names,workspace:alignRepo,pi:new RuntimeMemoryPort(),log:m=>console.warn(`[memory-align] ${m}`)}),
        port:options.memoryTitlePort,
        budget:()=>{const sh=diagnostics?.selfHeal;if(!sh)return null;const b=sh.budget();return{usdLeft:b.usd.left,sessionsLeft:b.sessions.left};},
        spend:usd=>diagnostics?.selfHeal?.recordExtraSpend(usd),
        launch:input=>launchPrioritizedSession({
          idempotencyKey:input.key,title:input.title,prompt:input.prompt,internal:true,label:'记忆对齐',actor:'memory-align',
          origin:originOf('harness.memory-align',{}),
          ...(input.runtime?{excludeRuntimes:RUNTIME_KINDS.filter(k=>k!==input.runtime)}:{}),
          ...(diagnostics?.selfHeal?{quotaCeilingPct:diagnostics.selfHeal.budget().quotaCeilingPct}:{})
        },{runtime,backgroundModels:options.backgroundRouter?.models,scene:input.runtime?"correctMemory":"verifyFacts",workspace:alignRepo,balances:providers=>svc.modelBalances(providers,{waitMs:5_000}),log:m=>console.warn(`[memory-align] ${m}`)}),
        sessionActive:id=>{const b=runtime.store.binding(id);if(!b)return false;const turn=b.turns.at(-1);return['creating','running','waiting-input','stopping'].includes(String(b.status))||['queued','running','waiting-input'].includes(String(turn?.status));},
        readVerdicts:id=>{const wt=runtime.store.binding(id)?.worktree?.path;if(!wt)return null;const f=join(wt,VERDICT_FILE);try{return existsSync(f)?JSON.parse(readFileSync(f,'utf8')):null;}catch{return null;}},
        platform:{
          alignStatement:(topicId,statement,note)=>{pipeline.alignStatement(topicId,statement,note);},
          addTopic:input=>({topicId:pipeline.addAlignedTopic(input).topicId}),
          mergeDuplicate:(keepId,dropId)=>{pipeline.mergeDuplicate(keepId,dropId);}
        },
        notify:notice=>svc.serviceNotifications.publish(notice),
        onChange:()=>memoryHarness.invalidate(),
        ...(options.submissionsServing?{isServing:options.submissionsServing}:{}),
        log:m=>console.warn(`[memory-align] ${m}`)
      });
      const alignment=memoryAlignment;
      mountMemoryAlignmentRoutes(app,alignment,{allowed:c=>!isPublic(c)||runtime.settings().publicControl});
      const stopAlignment=alignment.startScheduler();
      options.shutdownSignal?.addEventListener('abort',stopAlignment,{once:true});runtime.on('shutdown',stopAlignment);
      const stopPipeline=pipeline.startScheduler();
      options.shutdownSignal?.addEventListener('abort',stopPipeline,{once:true});runtime.on('shutdown',stopPipeline);
    }
    memorySync.start();
    options.shutdownSignal?.addEventListener('abort',memorySync.stop,{once:true});
    mountMemoryRoutes(app,memorySync,{isPublic,settings:()=>runtime.settings(),workspaceAllowed:workspace=>runtime.store.allBindings().some(b=>b.runtimeKind==='pi' && b.workspace===workspace && !b.worktree)});
  }

  // 可逆隐私脱敏配置接口（本机，或已登录且开启对外控制 publicControl 的远程/手机端可编辑；与公共记忆/资源管理同口径）
  const privacyConfigFile = options.privacy?.configFile ?? (ledgerDir ? appData(ledgerDir, 'shell').path('privacy-config.json') : undefined);
  const privacyEngine = options.privacy?.engine ?? options.runtime?.privacyEngine ?? new PrivacyGuardEngine();
  if (privacyConfigFile) privacyEngine.getConfigHealth(privacyConfigFile);
  const canReadPrivacy = (c: Context) => {
    if (!isPublic(c)) return true;
    const settings = options.runtime?.settings();
    return !!(settings?.publicHistory || settings?.publicControl);
  };
  const canEditPrivacy = (c: Context) => !isPublic(c) || !!options.runtime?.settings().publicControl;
  app.get("/api/privacy/config", (c) => {
    c.header("Cache-Control", "private, no-store");
    if (!canReadPrivacy(c)) {
      return c.json({ error: "对外入口未开放查看权限", code: "PRIVACY_FORBIDDEN" }, 403);
    }
    return c.json(privacyConfigView(privacyEngine, canEditPrivacy(c)));
  });
  app.put("/api/privacy/config", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const forbidden = () => c.json({ error: "对外入口未启用控制权限，不能修改隐私脱敏配置", code: "PRIVACY_FORBIDDEN" }, 403);
    if (!canEditPrivacy(c)) return forbidden();
    let body: Partial<PrivacyConfig>;
    try {
      body = parsePrivacyConfigJson(await c.req.arrayBuffer()) as Partial<PrivacyConfig>;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("配置格式必须是对象");
    } catch {
      return c.json({ error: "无效的隐私配置" }, 400);
    }
    if (!canEditPrivacy(c)) return forbidden();
    try {
      if (privacyConfigFile) {
        // 未携带版本的词库只可首次创建，不能借用后台刚读到的修复版本覆盖已有词库。
        const revision = c.req.header("If-Match") ?? (body.lexicon !== undefined ? '"default"' : undefined);
        privacyEngine.saveConfig(privacyConfigFile, body, revision);
      } else privacyEngine.updateConfig(body);
    } catch (error) {
      if (error instanceof PrivacyConfigError) return c.json({ error: error.message, code: error.code }, 409);
      return c.json({ error: "无法保存隐私配置，请检查文件权限" }, 500);
    }
    return c.json(privacyConfigView(privacyEngine, true));
  });
  mountSecurityHarness(app, {
    engine: privacyEngine,
    proxyHealth: () => options.runtime?.privacyProxyHealth?.(),
    allowed: canReadPrivacy,
    canEdit: canEditPrivacy
  });
  // 研发记录（docs/requirements/development-harness §P1a）保留不挂载运行时的独立只读模式。
  mountDevelopmentHarness(app, {
    ...(options.runtime ? { runtime: options.runtime } : {}),
    repoRoot: resolveRepoRoot(fileURLToPath(new URL("../../../", import.meta.url))),
    ...(diagnostics ? { diagnosticsFindings: () => diagnostics.findings.all(), selfHealFindings: () => diagnostics.selfHeal?.store.state.findings ?? [], autoReverse: () => diagnostics.autoReverse } : {}),
    ...(ledgerDir ? { postReleaseCacheFile: join(diagnosticsDir(ledgerDir), "development-harness", "release-content.json") } : {}),
    allowed: c => !options.runtime || canReadPrivacy(c)
  });

  /**
   * DeepSeek 汇总读取 Pi 受管会话的用量：用量文件和绑定文件没变（mtime/size 相同）就复用上次的汇总，
   * 连十几 MB 的 usage.json 都不用重新读。没有 runtime 时只用平台账本。
   */
  const deepseekRuntimeInput = (): [() => DeepSeekRuntimeSession[], string?] => {
    const runtime = options.runtime;
    if (!runtime) return [() => []];
    const stamp = (name: string): string => {
      try { const st = statSync(join(runtime.store.dir, name)); return `${st.mtimeMs}:${st.size}`; } catch { return "-"; }
    };
    return [() => {
      const bindings = runtime.store.allBindings();
      // allUsage 一次读完 usage.json；旧版 runtime-sessions 没有这个方法时按会话兜底。
      const store = runtime.store as typeof runtime.store & { allUsage?: () => Record<string, UsageRecord[]> };
      const usage = typeof store.allUsage === "function"
        ? store.allUsage()
        : Object.fromEntries(bindings.map((binding) => [binding.platformSessionId, runtime.store.usageFor(binding.platformSessionId)]));
      return bindings.map((binding) => ({ binding, records: usage[binding.platformSessionId] ?? [] }));
    }, `${stamp("usage.json")}|${stamp("bindings.json")}`];
  };

  // 会话列表「今天」卡片的消耗：Pi 按 DeepSeek 用量 × 单价，Claude Code / Codex 按订阅月费摊到每小时；统一折成美元。
  app.get("/api/platform/today-cost", (c) => {
    const settings = options.runtime?.settings();
    // 和资源页同一门槛：对外入口没有查看或控制授权时不给费用。
    if (isPublic(c) && (!settings || (!settings.publicHistory && !settings.publicControl))) return c.json({ error: "对外入口未开放查看权限", code: "RT_FORBIDDEN" }, 403);
    if (!ledgerDir) return c.json({ error: "没有可用的数据目录", code: "INTERNAL" }, 500);
    c.header("Cache-Control", "private, no-store");
    const [sessions, signature] = deepseekRuntimeInput();
    return handle(c, () => todayCost({
      billing: readBilling(ledgerDir), now: new Date(), dataDir: ledgerDir,
      creditSamples: options.runtime?.store.creditSamples(),
      apiUsd: { pi: svc.deepseekTodayCost(sessions, signature) }
    }));
  });

  // 统计应用：消耗 / 会话 / 部署的按日数据（北京时间），区间合计、拆解、趋势、热力图都由前端从这份按日明细算出来。
  const statsService = options.runtime && ledgerDir ? (() => {
    const runtime = options.runtime!, dataDir = ledgerDir;
    const stamp = (file: string): string => { try { const st = statSync(file); return `${st.mtimeMs}:${st.size}`; } catch { return "-"; } };
    const origins = turnOriginsAt(join(runtime.store.dir, "turn-origins.jsonl"));
    return new StatsService({
      bindings: () => runtime.store.allBindings(),
      usage: () => runtime.store.allUsage(),
      operations: () => runtime.store.allOperations(),
      origins,
      deepseekRows: (deviceOf) => svc.deepseekDailyRows(() => {
        const usage = runtime.store.allUsage();
        return runtime.store.allBindings().map((binding) => ({ binding, records: usage[binding.platformSessionId] ?? [] }));
      }, deviceOf),
      billing: () => readBilling(dataDir),
      creditSamples: () => runtime.store.creditSamples(),
      dataDir,
      cacheHealth: (now) => runtime.cacheHealthSummary(7, now),
      signature: () => [
        stamp(join(runtime.store.dir, "usage.json")), stamp(join(runtime.store.dir, "bindings.json")), stamp(join(runtime.store.dir, "turn-origins.jsonl")),
        stamp(join(runtime.store.dir, "cache-monitor-samples.jsonl")),
        stamp(join(runtime.store.dir, "credit-samples.jsonl")), stamp(join(runtime.store.dir, "rate-limits.json")),
        stamp(appData(dataDir, "resources").path("deepseek-usage.jsonl")), stamp(appData(dataDir, "resources").foreign("shell", "runtime-billing.json")),
        stamp(join(process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui"), "when-idle", "history.log"))
      ].join("|")
    });
  })() : undefined;
  app.get("/api/stats/:domain", (c) => {
    const domain = c.req.param("domain");
    if (domain !== "cost" && domain !== "sessions" && domain !== "deploys") return c.json({ error: "未知的统计类型", code: "RT_INPUT" }, 404);
    const settings = options.runtime?.settings();
    if (isPublic(c) && (!settings || (!settings.publicHistory && !settings.publicControl))) return c.json({ error: "对外入口未开放查看权限", code: "RT_FORBIDDEN" }, 403);
    if (!statsService) return c.json({ error: "统计服务不可用", code: "INTERNAL" }, 503);
    c.header("Cache-Control", "private, no-store");
    const days = Math.min(STATS_MAX_DAYS, Math.max(1, Number(c.req.query("days")) || STATS_DEFAULT_DAYS));
    return handle(c, () => statsService.get(domain, days));
  });

  // v2.5 F11：外部资源（只读）；余额只在你点刷新时向服务商的只读接口请求
  // 订阅额度（Claude / OpenAI）也是模型账号的额度，作为 model 行并入同一张表（与「新建会话」同源）；
  // 账户级信息：对外入口只在开了查看或控制授权时才随资源一起显示，本机入口照常显示。
  const localCliInventory = new LocalCliInventory();
  app.get("/api/resources", (c) => handle(c, async () => {
    const base = svc.resources();
    const runtime = options.runtime;
    // 资源页不能因为 runtime 存储恰好被写入而整页失败：读不到会话用量时仍显示平台账本。
    const deepseekUsage = svc.deepseekUsageView(...deepseekRuntimeInput());
    const canSyncMemory = !isPublic(c) || !!runtime?.settings().publicControl;
    const withUsage = { ...base, deepseekUsage, ...(publicMemoryService && canSyncMemory ? {publicMemory:true} : {}) };
    const settings = runtime?.settings();
    // 运行时配置里含本机绝对路径：对外入口没有查看或控制授权时不下发，和账号级信息同一门槛。
    if (isPublic(c) && (!runtime || !settings || (!settings.publicHistory && !settings.publicControl))) {
      const { runtimeConfigs: _runtimeConfigs, ...rest } = withUsage;
      return rest;
    }
    const withLocalClis = { ...withUsage, localClis: await localCliInventory.read(), decisionService: runtime?.codexDecisionUsage?.() };
    if (!runtime || !settings) return withLocalClis;
    const runtimes = runtimeQuotaServices(runtime.profiles(), { canRefresh: !isPublic(c) || settings.publicControl });
    return runtimes.length ? { ...withLocalClis, services: [...base.services, ...runtimes] } : withLocalClis;
  }));
  app.post("/api/resources/:service/refresh", (c) => handle(c, async () => svc.refreshBalance(c.req.param("service"))));
  // 「测一下」：对联网搜索 / 抓取服务发一次最小请求，结果写进调用日志；会消耗服务商额度，对外入口沿用 runtime 控制授权。
  app.post("/api/resources/:service/probe", (c) => {
    if (isPublic(c) && !options.runtime?.settings()?.publicControl) return c.json({ error: "对外入口未启用 runtime 控制，不能测试服务", code: "RESOURCE_FORBIDDEN" }, 403);
    return handle(c, async () => svc.probeService(c.req.param("service")));
  });
  // 基础设施（自购 VPS）的到期日只能人工登记：服务商接口不返回账单字段，所以单独一个只写日期的入口。
  app.post("/api/resources/bandwagon/next-due", (c) => {
    const settings = options.runtime?.settings();
    if (isPublic(c) && !settings?.publicControl) return c.json({ error: "对外入口未启用 runtime 控制，不能修改到期日", code: "RESOURCE_FORBIDDEN" }, 403);
    return handle(c, async () => {
      const body = await c.req.json<{ date?: unknown }>().catch(() => ({} as { date?: unknown }));
      return svc.setBandwagonNextDue(body.date);
    });
  });
  // 平台默认联网供应商：手动切换（auto/brave/deepseek）。对外入口沿用 runtime 控制授权。
  app.post("/api/resources/web-research/provider", (c) => {
    if (isPublic(c)) {
      const settings = options.runtime?.settings();
      if (!settings?.publicControl) return c.json({ error: "对外入口未启用 runtime 控制，不能切换联网供应商", code: "RESOURCE_FORBIDDEN" }, 403);
    }
    return handle(c, async () => {
      const body = await c.req.json<{ provider?: unknown }>().catch(() => ({} as { provider?: unknown }));
      return svc.setWebResearchProvider(body.provider);
    });
  });
  // 待办记录（大备忘录）：按时间顺序记下每次的小想法；新的在前。
  // 顺带给出每条记录关联的会话（从会话绑定里的 noteRef 反查），供待办页跳转查看。
  const iterationAction = (fn: () => unknown) => { try { return fn(); } catch (e) { throw new ConsoleError((e as Error).message); } };
  // 不带 limit 返回整份快照（兼容）；带 status / offset / limit 只返回一页，操作类接口同样按这组参数回写，不再回传整份。
  const iterationView = (c: Context): IterationView | undefined => {
    const limit = c.req.query("limit");
    const scope = c.req.query("scope");
    if (scope && !["window", "backup", "assessment"].includes(scope)) throw new Error("推荐视图无效");
    return limit === undefined && !scope ? undefined : { ...(scope ? { scope: scope as IterationView["scope"] } : {}), status: c.req.query("status") ?? "all", offset: Number(c.req.query("offset") ?? 0), limit: Number(limit ?? 10) };
  };
  const iterationReply = <T>(c: Context, run: () => T): T => { const out = run(); const view = iterationView(c); return view ? (svc.noteIterations.snapshot({ view }) as unknown as T) : out; };
  app.get("/api/note-iterations", (c) => handle(c, async () => {
    if (options.runtime) svc.noteIterations.reconcile(options.runtime.store.allBindings());
    return svc.noteIterations.snapshot({ view: iterationView(c) });
  }));
  app.get("/api/note-iterations/summary", (c) => handle(c, async () => {
    if (options.runtime) svc.noteIterations.reconcile(options.runtime.store.allBindings());
    return svc.noteIterations.summary(Number(c.req.query("limit") ?? 3) || 3);
  }));
  app.get("/api/note-iterations/runs", (c) => handle(c, async () => svc.noteIterations.runs(Number(c.req.query("limit") ?? 10) || 10)));
  app.post("/api/note-iterations/exposures", (c) => handle(c, async () => { const body = await c.req.json(); return iterationAction(() => svc.noteIterations.recordExposure(body)); }));
  app.get("/api/note-iterations/:id", (c) => handle(c, async () => iterationAction(() => svc.noteIterations.task(c.req.param("id")))));
  app.post("/api/note-iterations/retry", (c) => handle(c, async () => iterationReply(c, () => svc.noteIterations.retry())));
  app.post("/api/note-iterations/regroup", (c) => handle(c, async () => iterationReply(c, () => svc.noteIterations.regroup())));
  app.post("/api/note-iterations/:id/decision", (c) => handle(c, async () => {
    const body = await c.req.json(); return iterationReply(c, () => iterationAction(() => svc.noteIterations.decide(c.req.param("id"), body)));
  }));
  app.post("/api/note-iterations/:id/ignore", (c) => handle(c, async () => {
    const body = await c.req.json<{ revision?: unknown; reason?: unknown }>();
    return iterationReply(c, () => iterationAction(() => svc.noteIterations.ignore(c.req.param("id"), body.revision, body.reason)));
  }));
  app.post("/api/note-iterations/:id/done", (c) => handle(c, async () => {
    const body = await c.req.json<{ done?: unknown }>();
    return iterationReply(c, () => iterationAction(() => svc.noteIterations.setDone(c.req.param("id"), body.done, options.runtime?.store.allBindings() ?? [])));
  }));
  app.post("/api/note-iterations/:id/recommend-again", (c) => handle(c, async () => iterationReply(c, () => iterationAction(() => svc.noteIterations.release(c.req.param("id"), options.runtime?.store.allBindings() ?? [])))));
  app.post("/api/notes/:id/development", (c) => handle(c, async () => {
    const body = await c.req.json(); return iterationReply(c, () => iterationAction(() => svc.noteIterations.override(c.req.param("id"), body.inputHash, body.kind)));
  }));
  app.get("/api/note-categories", (c) => handle(c, async () => svc.noteCategories.snapshot()));
  app.post("/api/note-categories", (c) => handle(c, async () => {
    try { return svc.noteCategories.create(await c.req.json()); }
    catch (e) { throw new ConsoleError((e as Error).message); }
  }));
  app.post("/api/note-categories/:id", (c) => handle(c, async () => {
    try { return svc.noteCategories.manage(c.req.param("id"), await c.req.json()); }
    catch (e) { throw new ConsoleError((e as Error).message); }
  }));
  app.post("/api/notes/:id/classification", (c) => handle(c, async () => {
    try { return svc.noteCategories.decide(c.req.param("id"), await c.req.json()); }
    catch (e) { throw new ConsoleError((e as Error).message); }
  }, 200, true));
  app.get("/api/notes", (c) => handle(c, async () => {
    // 顺带给出每条记录关联的会话（从会话绑定里的 noteRef 反查），供待办页跳转查看。
    svc.noteRelations.scheduleExternalRefresh();
    const links = options.runtime?.noteSessions();
    // 诊断待办带一行状态（V1.4 §7.3）：结论以 finding 为准
    diagnostics?.findings.reloadIfChanged();
    const withDiagnostic = <T extends { id: string }>(n: T): T => { const d = diagnostics?.noteDecoration(n.id); return d ? { ...n, diagnostic: d } : n; };
    const withSessions = <T extends { id: string }>(notes: T[]): T[] => svc.noteRelations.decorate(notes).map((n) => withDiagnostic(links && links[n.id]?.length ? { ...n, sessions: links[n.id] } : n));
    const q = c.req.query();
    // 不传 limit 时保持原来的完整数组（会话提示按 id 读取等仍走这条）；
    // 待办页传 limit 走分页，响应里带 total / counts / categoryCounts / nextCursor。
    if (!q["limit"]) return withSessions(svc.listNotes());
    // 筛选条件跟分页一起下推到服务端：分类 / 完成状态命中的记录少时，不必把整份列表
    // 一页页拉完才显示结果。关联对话筛选用会话绑定反查出的 id 集合。
    // 分类支持多选（categories=a,b），同时兼容旧的单分类参数 category。
    const link = q["link"] === "linked" || q["link"] === "unlinked" ? q["link"] : "all";
    const page = svc.pageNotes({
      limit: q["limit"],
      hideDebug: q["hideDebug"],
      tabFilters: q["tabFilters"],
      linkedNoteIds: new Set(Object.keys(links ?? {})),
      ...(q["cursor"] ? { cursor: q["cursor"] } : {}),
      ...(q["status"] ? { status: q["status"] } : {}),
      ...(q["categories"] !== undefined ? { categories: q["categories"] } : q["category"] !== undefined ? { category: q["category"] } : {}),
      ...(link !== "all" ? { link } : {}),
      ...(q["kind"] ? { kind: q["kind"] } : {}),
      ...(q["q"] ? {
        q: q["q"],
        sessionTitles: new Map(Object.entries(links ?? {}).map(([id, list]) => [id, (list as Array<{ title?: string }>).map((s) => s.title ?? "").filter(Boolean)]))
      } : {})
    });
    return { ...page, notes: withSessions(page.notes) };
  }));
  // 单条读取：页面跟踪刚记下的内容被 AI 归到哪一类（归入日程后它会离开当前列表筛选）。
  app.get("/api/notes/:id{n-[^/]+}", (c) => handle(c, async () => {
    svc.noteRelations.scheduleExternalRefresh();
    const note = svc.getNote(c.req.param("id"));
    const links = options.runtime?.noteSessions()?.[note.id];
    c.header("cache-control", "private, no-store");
    diagnostics?.findings.reloadIfChanged();
    const diagnostic = diagnostics?.noteDecoration(note.id);
    return { ...note, ...(links?.length ? { sessions: links } : {}), ...(diagnostic ? { diagnostic } : {}) };
  }));
  app.post("/api/runtime-sessions/:id/records",c=>appSwitches&&!appSwitches.enabled('notes')?c.json({error:'这个应用没有启用，可以在设置 → 应用里打开',code:'APP_DISABLED'},404):handle(c,async()=>{
    if(!recordAuth||!options.runtime)throw new RelationError("记录能力不可用",503);
    const id=c.req.param("id"),proof=recordAuth.verify(id,c.req.header("x-pi-record-capability"));
    const binding=options.runtime.store.binding(id);if(!binding||binding.archived)throw new RelationError("会话已归档或删除",403);
    if(binding.evaluation||binding.roomRef&&binding.permissionMode===readOnlyPermissionMode(binding.runtimeKind))throw new RelationError('当前会话只读，不能创建记录',403);
    if(!binding.turns.some(t=>t.clientMessageId===proof.turnId&&(t.status==='running'||t.status==='waiting-input')))throw new RelationError('原运行轮次已结束',403);
    const input=await c.req.json();if(input.actor!==undefined||input.evidence!==undefined||input.relations!==undefined)throw new RelationError("不能伪造来源证据");
    const refs=resolveRecordSources(binding,input.sourceRefs===undefined?undefined:relationSources(input.sourceRefs));
    return svc.noteRelations.create({...input,sourceRefs:refs},{actor:{kind:"runtime",scopeId:id},channel:"runtime",evidence:{sessionId:id,turnId:proof.turnId,toolCallId:String(input.idempotencyKey??"")}});
  },201));
  const relationContext = (c: Context): RelationContext => ({actor:{kind:"user",scopeId:authId(c)??"local"},channel:"web"});
  app.post("/api/notes", (c) => handle(c, async () => {
    const body = await c.req.json<Record<string, unknown>>();
    if (body.actor !== undefined || body.evidence !== undefined || body.relations !== undefined) throw new RelationError("不能伪造来源证据");
    if (body.sourceRefs !== undefined || body.idempotencyKey !== undefined) return svc.noteRelations.create(body, relationContext(c));
    return svc.addNote(body.text, body.images, body.schedule, { kind: body.kind, timeZone: body.timeZone, pinned: body.pinned, automation: body.automation, schedulePending: body.schedulePending, documentIds: body.documents });
  }, 201, true));
  const relationQuery=(c:Context)=>{let expanded;try{expanded=JSON.parse(c.req.query("expanded")??"[]");}catch{throw new RelationError("展开范围无效");}return {root:parseEntryKey(c.req.query("root")??""),expanded,revision:c.req.query("revision"),cursor:c.req.query("cursor")};};
  app.get("/api/note-relations/graph",c=>handle(c,async()=>{c.header("cache-control","private, no-store");return svc.noteRelations.graph(relationQuery(c));}));
  app.get("/api/note-relations/timeline",c=>handle(c,async()=>{c.header("cache-control","private, no-store");return svc.noteRelations.timeline(relationQuery(c));}));
  app.post("/api/note-relations", c => handle(c, async () => {const b=await c.req.json();return svc.noteRelations.relate(b.from,b.to,relationContext(c),b.idempotencyKey);},201));
  app.post("/api/note-relations/:id/revoke", c => handle(c, async () => {const b=await c.req.json();await svc.noteRelations.revoke(c.req.param("id"),b.reason,relationContext(c));return {ok:true};}));
  // 批量导入外部笔记（flomo 等）：保留原始记录时间；默认不触发 AI 分类与整理。
  app.post("/api/notes/import", (c) => handle(c, async () => {
    const body = await c.req.json<{ notes?: unknown; classify?: unknown }>().catch(() => ({} as { notes?: unknown; classify?: unknown }));
    if (body.classify !== undefined && typeof body.classify !== "boolean") throw new ConsoleError("classify 必须是布尔值");
    return svc.importNotes(body.notes, { classify: body.classify === true });
  }, 200, true));
  app.patch("/api/notes/:id", (c) => handle(c, async () => {
    type NotePatch = Parameters<typeof svc.updateNote>[1];
    const body = await c.req.json<NotePatch>().catch(() => ({} as NotePatch));
    return svc.updateNote(c.req.param("id"), body);
  }, 200, true));
  app.delete("/api/notes/:id", (c) => handle(c, async () => svc.deleteNote(c.req.param("id"))));
  // 待定日程补一个起算日期：转成真正的日程（沿用周期 + 默认提醒），补完就不再是「待定」。
  app.post("/api/notes/:id/schedule", (c) => handle(c, async () => {
    const body = await c.req.json<{ start?: unknown }>().catch(() => ({} as { start?: unknown }));
    return svc.resolvePendingSchedule(c.req.param("id")!, body);
  }, 200, true));
  // 待办图片：粘贴 / 相册选图后先上传，再把返回的 id 放进记录。二进制走流，不经过 base64。
  app.post("/api/notes/images", (c) => handle(c, async () => {
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > NOTE_IMAGE_MAX_BYTES) throw new ConsoleError("单张图片不能超过 10 MiB");
    const reader = c.req.raw.body?.getReader();
    if (!reader) throw new ConsoleError("图片内容为空");
    const chunks: Uint8Array[] = []; let size = 0;
    // 手机上行走得慢：每收到一块就重置空闲超时，避免正常上传被杀。
    let timer = setTimeout(() => void reader.cancel("upload idle timeout"), 30_000);
    const resetIdle = () => { clearTimeout(timer); timer = setTimeout(() => void reader.cancel("upload idle timeout"), 30_000); };
    try {
      while (true) {
        const part = await reader.read(); if (part.done) break;
        resetIdle();
        size += part.value.byteLength;
        if (size > NOTE_IMAGE_MAX_BYTES) { await reader.cancel(); throw new ConsoleError("单张图片不能超过 10 MiB"); }
        chunks.push(part.value);
      }
    } finally { clearTimeout(timer); reader.releaseLock(); }
    return svc.addNoteImage(Buffer.concat(chunks), (c.req.header("content-type") ?? "").split(";")[0]!.trim(), c.req.query("name") ?? "图片", c.req.header("x-source-sha256") || undefined);
  }, 201));
  // 同一张图再次添加：浏览器先报原文件哈希，命中就不传字节
  app.post("/api/notes/images/reuse", async (c) => {
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    let image: NoteImage | undefined;
    try { image = svc.reuseNoteImage(String(b["sha256"] ?? "")); } catch (e) { return handle(c, async () => { throw e; }); }
    return image ? c.json({ ...image, reused: true }) : c.json({ error: "没有可复用的图片" }, 404);
  });
  app.get("/api/notes/images/:id", (c) => {
    try {
      const result = svc.readNoteImage(c.req.param("id"), c.req.query("thumbnail") === "1");
      return c.body(new Uint8Array(result.bytes), 200, { "content-type": result.mimeType, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 404);
    }
  });
  // 文档附件：粘贴的长文本按 Markdown 存（.md），记录正文只留摘要。读取时也不解析，页面自己渲染格式。
  app.post("/api/notes/documents", (c) => handle(c, async () => {
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > NOTE_DOCUMENT_MAX_BYTES) throw new ConsoleError("一份文档最多 2 MiB");
    const body = await c.req.json<{ text?: unknown; name?: unknown }>().catch(() => ({} as { text?: unknown; name?: unknown }));
    return svc.addNoteDocument(body.text, body.name);
  }, 201));
  app.get("/api/notes/documents/:id", (c) => {
    try {
      const result = svc.readNoteDocument(c.req.param("id"));
      const filename = encodeURIComponent(`${result.name || "文档"}.md`);
      return c.body(new Uint8Array(result.bytes), 200, {
        "content-type": "text/markdown; charset=utf-8",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        ...(c.req.query("download") === "1" ? { "content-disposition": `attachment; filename*=UTF-8''${filename}` } : {})
      });
    } catch (e) {
      return c.json({ error: (e as Error).message }, e instanceof NoteDocumentError ? e.status : 404);
    }
  });

  /* --------------------------- 日历：本地 + Google 只读 --------------------------- */
  const googleInput = (fn: () => unknown) => {
    try { return fn(); } catch (e) { throw new ConsoleError((e as Error).message); }
  };
  const googleInputAsync = async (fn: () => Promise<unknown>) => {
    try { return await fn(); } catch (e) { throw new ConsoleError((e as Error).message); }
  };
  app.get("/api/google-calendar/status", (c) => handle(c, async () => {
    c.header("cache-control", "private, no-store");
    return calendarService().status();
  }));
  app.post("/api/google-calendar/settings", (c) => handle(c, async () => {
    const body = await c.req.json<{ clientId?: unknown; clientSecret?: unknown; calendarIds?: unknown; sharedUrls?: unknown }>().catch(() => ({}));
    return googleInput(() => calendarService().configure(body));
  }));
  app.post("/api/google-calendar/oauth/start", (c) => handle(c, async () => {
    const body = await c.req.json<{ redirectUri?: unknown }>().catch(() => ({} as { redirectUri?: unknown }));
    if (typeof body.redirectUri !== "string") throw new ConsoleError("缺少 OAuth 回调地址");
    let uri: URL;
    try { uri = new URL(body.redirectUri); } catch { throw new ConsoleError("OAuth 回调地址不合法"); }
    if (!allowedOrigins.has(uri.origin)) throw new ConsoleError("OAuth 回调地址不在允许的域名内");
    if (uri.pathname !== "/api/google-calendar/oauth/callback") throw new ConsoleError("OAuth 回调地址路径不正确");
    return googleInput(() => ({ url: calendarService().authorizationUrl(uri.toString()) }));
  }));
  app.get("/api/google-calendar/oauth/callback", async (c) => {
    const code = c.req.query("code") ?? "";
    const state = c.req.query("state") ?? "";
    const denied = c.req.query("error") ?? "";
    if (denied) return c.redirect(`/?google_calendar=error&reason=${encodeURIComponent(c.req.query("error_description") || denied)}#/notes`, 302);
    try {
      await calendarService().completeAuthorization(code, state);
      return c.redirect("/?google_calendar=connected#/notes", 302);
    } catch (e) {
      return c.redirect(`/?google_calendar=error&reason=${encodeURIComponent((e as Error).message)}#/notes`, 302);
    }
  });
  app.post("/api/google-calendar/disconnect", (c) => handle(c, async () => calendarService().disconnect()));
  /* --------------------------- Google 双向同步 --------------------------- */
  app.get("/api/google-calendar/sync/status", (c) => handle(c, async () => {
    const sync = googleSyncService();
    c.header("cache-control", "private, no-store");
    return { sync: sync.status(), conflicts: sync.conflicts() };
  }));
  app.post("/api/google-calendar/sync", (c) => handle(c, async () => {
    const sync = googleSyncService();
    const result = await sync.sync();
    calendarService().invalidate();
    return { result, sync: sync.status(), conflicts: sync.conflicts() };
  }));
  app.post("/api/google-calendar/sync/settings", (c) => handle(c, async () => {
    const body = await c.req.json<{ enabled?: unknown }>().catch(() => ({} as { enabled?: unknown }));
    if (typeof body.enabled !== "boolean") throw new ConsoleError("同步开关必须是布尔值");
    return calendarService().configure({ syncEnabled: body.enabled });
  }));
  app.post("/api/google-calendar/conflicts/resolve", (c) => handle(c, async () => {
    const body = await c.req.json<{ noteId?: unknown; choice?: unknown }>().catch(() => ({} as { noteId?: unknown; choice?: unknown }));
    if (typeof body.noteId !== "string" || !body.noteId.trim()) throw new ConsoleError("缺少记录 id");
    if (body.choice !== "local" && body.choice !== "remote") throw new ConsoleError("请选择保留本地还是 Google");
    const sync = googleSyncService();
    await sync.resolve(body.noteId.trim(), body.choice);
    calendarService().invalidate();
    return { sync: sync.status(), conflicts: sync.conflicts() };
  }));
  app.get("/api/google-calendar/calendars", (c) => handle(c, async () => ({ calendars: await googleInputAsync(() => calendarService().calendars()) })));
  const calendarBounds = (c: Context): { fromIso: string; toIso: string } => {
    const from = Date.parse(c.req.query("from") ?? ""), to = Date.parse(c.req.query("to") ?? "");
    if (!Number.isFinite(from) || !Number.isFinite(to)) throw new ConsoleError("日历时间范围不合法");
    if (to <= from) throw new ConsoleError("日历结束时间必须晚于开始时间");
    if (to - from > 366 * 24 * 60 * 60_000) throw new ConsoleError("一次最多读取一年内的日历");
    return { fromIso: new Date(from).toISOString(), toIso: new Date(to).toISOString() };
  };
  const localCalendarEvents = (fromIso: string, toIso: string) =>
    svc.notes.list().flatMap((note) => noteCalendarEvents(note, { from: fromIso, to: toIso }));
  const agentRecordEvents = (fromIso: string, toIso: string) => localCalendarEvents(fromIso, toIso).filter(e => e.source === "agent");
  const humanCalendarEvents = (fromIso: string, toIso: string) => localCalendarEvents(fromIso, toIso).filter(e => e.source === "pi");
  // 本地与 Google 分开取：Google 慢或不可用时，本地日程先出来，不被外部网络拖住。
  // 待办页「最近日程」一行：还没结束的本地日程，按开始时间先后。
  // 日程没有完成状态：以前标记过 done 的记录也照时间显示，不因 done 被藏起来。
  const withCalendarRelations=(events:CalendarEvent[]):CalendarEvent[]=>{
    if(!svc.noteRelations)return events;
    for(const e of events)if(e.source==="google"&&e.calendarId&&typeof calendarService().relationRef==="function"){const ref=calendarService().relationRef(e);svc.noteRelations.externalNodes.set(entryKey(ref),{ref,state:"available",title:e.title,displayKind:"event",relationCount:0,checkedAt:new Date().toISOString()});}
    const idx=svc.noteRelations.index();return events.map(e=>{const ref=e.noteId?{kind:"note" as const,noteId:e.noteId}:e.source==="google"&&e.calendarId&&typeof calendarService().relationRef==="function"?calendarService().relationRef(e):undefined;return ref?{...e,relationRef:ref,relationCount:idx.nodes.get(entryKey(ref))?.relationCount??0,relationRevision:idx.revision}:e;});
  };
  const calendarRecords = (events: CalendarEvent[], from: string, to: string) => {
    const ids = new Set(eventsInRange(events, from, to).map(event => event.noteId).filter(Boolean));
    const links = options.runtime?.noteSessions();
    return svc.listNotes().filter(note => ids.has(note.id))
      .map(note => links?.[note.id]?.length ? { ...note, sessions: links[note.id] } : note);
  };
  // 会话列表顶部快捷栏的两个数字（只有数字，不含正文）：置顶未完成的记录几条（待办 + 日程，与「今日推荐」里的置顶同口径）、
  // 今天还没结束的日程几件事（周期日程同一件事当天只算一次）。删完 / 改完后的记录不再计入。
  // 日程时区（v4.36 · P2 3a）：设置 → 语言页读写；公开版英文设备第一次进来时上报自己的时区作为默认值。
  app.get("/api/schedule-time-zone", (c) => handle(c, async () => ({ ...scheduleTimeZoneState(), edition: appSwitchEdition })));
  app.put("/api/schedule-time-zone", (c) => handle(c, async () => {
    const body = await c.req.json().catch(() => ({})) as { timeZone?: unknown };
    if (!validTimeZone(body.timeZone)) throw new ConsoleError("时区名不合法");
    return { ...setScheduleTimeZone(body.timeZone), edition: appSwitchEdition };
  }));
  app.post("/api/schedule-time-zone/device", (c) => handle(c, async () => {
    const body = await c.req.json().catch(() => ({})) as { timeZone?: unknown; locale?: unknown };
    const adopted = adoptDeviceTimeZone(body.timeZone, { edition: appSwitchEdition, locale: body.locale });
    return { adopted, ...scheduleTimeZoneState(), edition: appSwitchEdition };
  }));
  app.get("/api/notes/badges", (c) => handle(c, async () => {
    const now = Date.now();
    const dayStart = beijingDayStartMs(beijingDateKey(new Date(now)));
    const dayEnd = dayStart + 86_400_000;
    const notes = svc.notes.list();
    const from = new Date(dayStart).toISOString(), to = new Date(dayEnd).toISOString();
    // 全天事件的起止是日期（end 已排除当天），时刻事件是 ISO：两者都先换算成毫秒再比。
    const time = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? beijingDayStartMs(value) : Date.parse(value);
    const today = new Set<string>();
    for (const note of notes) {
      if (note.done || note.kind === "note") continue;
      const events = noteCalendarEvents(note, { from, to });
      // 还没结束（end > now）且落在今天（start < 明天零点）：明天的事件、昨天已经过去的不算。
      if (events.some((event) => time(event.end) > now && time(event.start) < dayEnd)) today.add(note.id);
    }
    c.header("cache-control", "private, no-store");
    return { pinnedTodos: notes.filter((note) => note.pinned && !note.done).length, todaySchedules: today.size };
  }));
  // 日程提醒：未来 N 天内到点的提醒（人自己的日程）；页面「即将提醒」与调试都用它。
  app.get("/api/notes/reminders", (c) => handle(c, async () => {
    const days = Math.max(1, Math.min(30, Number(c.req.query("days")) || 8));
    const limit = Math.max(1, Math.min(20, Number(c.req.query("limit")) || 5));
    const now = Date.now();
    const reminders = scanNoteReminders(svc.notes.list(), now, now + days * 86_400_000, now).slice(0, limit)
      .map(({ key: _key, ...rest }) => rest);
    c.header("cache-control", "private, no-store");
    return { days, reminders };
  }));
  app.get("/api/notes/upcoming", (c) => handle(c, async () => {
    const limit = Math.max(1, Math.min(50, Number(c.req.query("limit")) || 10));
    const now = Date.now();
    const time = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) ? beijingDayStartMs(v) : Date.parse(v);
    const seen = new Set<string>();
    // 同一条待办重复几天时只占一行：取还没结束的最早一次（卡片点进去仍是同一条日程）。
    // 周期日程按「现在往后两年」展开，避免把一条每周日程当成一次已经过去的事件。
    const fromIso = new Date(now - 31 * 24 * 60 * 60_000).toISOString();
    const toIso = new Date(now + 2 * 366 * 24 * 60 * 60_000).toISOString();
    const events = svc.notes.list().flatMap((note) => noteCalendarEvents(note, { from: fromIso, to: toIso }))
      .filter((e) => e.source === "pi" && time(e.end) > now)
      .sort((a, b) => time(a.start) - time(b.start) || a.title.localeCompare(b.title))
      .filter((e) => {
        if (!e.noteId) return true;
        if (seen.has(e.noteId)) return false;
        seen.add(e.noteId);
        return true;
      });
    c.header("cache-control", "private, no-store");
    // 待定日程（已判定为日程但缺起算日期）不上日历：卡片里单独列出来，让用户随手补一句。
    const pending = svc.notes.list().filter((note) => note.kind !== "note" && note.schedulePending).map((note) => ({
      id: note.id, text: note.text, createdAt: note.createdAt,
      pending: { ...note.schedulePending!, repeatLabel: pendingRepeatLabel(note.schedulePending!.repeat), hint: pendingScheduleHint(note.schedulePending!) }
    }));
    return { events: withCalendarRelations(events.slice(0, limit)), total: events.length, pending, pendingTotal: pending.length };
  }));
  app.get("/api/calendar/local", (c) => handle(c, async () => {
    const { fromIso, toIso } = calendarBounds(c);
    c.header("cache-control", "private, no-store");
    const local = withCalendarRelations(humanCalendarEvents(fromIso, toIso));
    return { from: fromIso, to: toIso, local, records: calendarRecords(local, fromIso, toIso) };
  }));
  // Agent 日历：各平台的定时任务。只读；读不到的平台放进 warnings，不影响本地 / Google 日程。
  app.get("/api/calendar/agent", (c) => handle(c, async () => {
    const { fromIso, toIso } = calendarBounds(c);
    c.header("cache-control", "private, no-store");
    try {
      const scanned = scanAgentScheduledTasks(options.agentCalendar ?? {});
      const agent = withCalendarRelations([...agentCalendarEvents(scanned.tasks, fromIso, toIso), ...agentRecordEvents(fromIso, toIso)]);
      return { from: fromIso, to: toIso, agent, records: calendarRecords(agent, fromIso, toIso), tasks: scanned.tasks.length, warnings: scanned.warnings };
    } catch (e) {
      return { from: fromIso, to: toIso, agent: withCalendarRelations(agentRecordEvents(fromIso, toIso)), records: calendarRecords(agentRecordEvents(fromIso, toIso), fromIso, toIso), tasks: 0, warnings: [(e as Error).message || "Agent 定时任务读取失败"] };
    }
  }));
  app.get("/api/calendar/google", (c) => handle(c, async () => {
    const { fromIso, toIso } = calendarBounds(c);
    const google = await calendarService().events(fromIso, toIso, { force: c.req.query("force") === "1" });
    c.header("cache-control", "private, no-store");
    return { from: fromIso, to: toIso, google: withCalendarRelations(google.events), googleStatus: google.status, errors: google.errors, cached: google.cached };
  }));
  // 兼容一次性取完整日历的调用；页面本身用上面两个端点并行读取。
  app.get("/api/calendar", (c) => handle(c, async () => {
    const { fromIso, toIso } = calendarBounds(c);
    const google = await calendarService().events(fromIso, toIso, { force: c.req.query("force") === "1" });
    c.header("cache-control", "private, no-store");
    return {
      from: fromIso, to: toIso, local: withCalendarRelations(humanCalendarEvents(fromIso, toIso)),
      agent: (() => { try { return withCalendarRelations([...agentCalendarEvents(scanAgentScheduledTasks(options.agentCalendar ?? {}).tasks, fromIso, toIso), ...agentRecordEvents(fromIso, toIso)]); } catch { return withCalendarRelations(agentRecordEvents(fromIso, toIso)); } })(),
      google: withCalendarRelations(google.events),
      googleStatus: google.status,
      errors: google.errors,
      cached: google.cached
    };
  }));

  // 同样只有 POST：会在本机弹系统对话框；返回 null 表示用户取消
  app.post("/api/pick-folder", (c) => handle(c, async () => {
    const body = await c.req.json<PickFolderInput>();
    return { picked: await svc.pickFolder(body) };
  }));

  // 实时推送：会话事件、状态、审批变化都经这里通知页面刷新
  app.get("/api/stream", (c) =>
    streamSSE(c, async (stream) => {
      const lifetime = streamLifetime(stream, options.shutdownSignal);
      const onUpdate = (u: { sessionId: string; kind: string }) => {
        void stream.writeSSE({ event: "update", data: JSON.stringify(u) });
      };
      svc.on("update", onUpdate);
      const keepalive = setInterval(() => void stream.writeSSE({ event: "ping", data: "{}" }), 15_000);
      try {
        // Flush the response now so EventSource opens without waiting for the 15s keepalive.
        await stream.writeSSE({ event: "ping", data: "{}" });
        await lifetime.done;
        await announceHandoff(stream, options.shutdownSignal);
      } finally {
        clearInterval(keepalive);
        svc.off("update", onUpdate);
      }
    })
  );

  // V3.9 产物：小游戏直接在控制台里加载。版本号是运行时文件的内容哈希，
  // 页面拿它跟本地记录比对，决定要不要提示「有更新」（与顶栏前端更新同一套做法）。
  app.get("/api/artifacts", (c) => {
    c.header("Cache-Control", "private, no-store");
    const catalog = artifacts.catalog();
    const off = appSwitches?.disabledIds();
    // 关闭的应用（小游戏、心愿挑战岛、练习册）不再出现在产物目录里；数据与文件原样保留。
    return c.json(off?.size ? { ...catalog, items: catalog.items.filter((item) => { const owner = appOfArtifact(item.id); return !owner || !off.has(owner.id); }) } : catalog);
  });
  if (artifactCollections) mountArtifactCollectionRoutes(app, artifactCollections, {
    ...(options.runtime ? { readImage: async (source: import('./artifact-collections.js').ArtifactSource) => {
      if (source.type !== 'file') return null;
      const mgr = options.runtime!;
      const view = await mgr.view(source.sessionId);
      const session = view.session;
      if (session.sourceMode === 'external-discovered' && !mgr.settings().history[session.runtimeKind].enabled) throw new Error('历史来源已停用');
      const file = await readPreviewFile({ workspace: session.workspace, roots: mgr.workspaceRoots(session.runtimeKind),
        referencedFiles: mgr.store.binding(session.platformSessionId) ? temporaryFileReferences(mgr.store.events(session.platformSessionId)) : [] }, source.path, source.hints);
      if (file.meta.mode !== 'image') throw new Error('来源不是图片');
      return { bytes: new Uint8Array(await file.content(0, file.meta.size - 1)), mimeType: file.meta.type };
    } } : {}),
    // 测试替身没有运行时管理器时跳过校验；生产里加入已删除的会话直接拒绝。
    ...(options.runtime ? { sessionExists: (id: string) => { try { return !!options.runtime!.store.binding(id); } catch { return false; } } } : {}),
    ...(artifactTagger ? { tagging: artifactTagger } : {}),
  });
  if (footprints) mountFootprintRoutes(app, footprints);
  // Codex reset 卡：每晚扫描一次（service 由 main.ts 创建并挂调度器），这里只挂读取与手动扫描。
  mountCodexResetRoutes(app, options.codexReset);
  // runtime 版本更新：每天检测 Pi / Claude Code / Codex 的新稳定版（只检测与提示，升级由人手动做）。
  mountRuntimeUpdatesRoutes(app, options.runtimeUpdates);
  if (challenge) mountChallengeRoutes(app, challenge, { ...(challengePoem ? { poem: challengePoem } : {}), ...(challengeIcon ? { icon: challengeIcon } : {}) });
  // 独立版里未发布的分享扩展只有空桩（返回 undefined）：列表里不能放 undefined，否则整套 API 一起挂。
  const challengeShare = challenge ? challengeShareExtension({ store: challenge, ...(challengePoem ? { poem: challengePoem } : {}), ...(challengeIcon ? { icon: challengeIcon } : {}) }) : undefined;
  const shares = new ArtifactShares(options.shareFile);
  localData.register({app:'artifact-shares',name:'links',title:'产物分享记录 撤销链接',sensitive:true,
    fields:['id','artifactId','label','status','createdAt','expiresAt','opens','maxDevices'],rows:()=>shares.list(),
    writes:{delete:{fields:[],run:id=>{if(!shares.revoke(id))throw new Error('Missing share');}}}});
  mountShareRoutes(app, { artifacts, shares, publicHosts,
    extensions: challengeShare ? [challengeShare] : [] });
  // 消息里的 Mermaid / PlantUML 图表预览
  mountDiagramRoutes(app, options.plantUml ? { plantuml: options.plantUml } : {});

  // 评测产物：固定的 TestCase 集 + 各 runtime / 各版本跑出来的 HTML。结果页带 CSP sandbox（不透明源），
  // 只能被控制台自己嵌入；走和其他接口一样的登录。
  const evalArtifacts = new EvalArtifacts(options.evalDir);
  localData.register({app:'runtime-extras',name:'evaluations',title:'评测产物 评测结果',
    fields:['suite','caseId','id','runtime','model','version','status','createdAt'],
    rows:()=>evalArtifacts.catalog().suites.flatMap(s=>s.cases.flatMap(c=>c.results.map(r=>({...r,suite:s.id,caseId:c.id}))))});
  if (artifactCollections) {
    // 系统产物按目录里的分类名导入成用户目录的同一棵分类树：小游戏归小游戏、评测归评测。
    // 工具型产物不导入目录——它们跟内置应用一起放在「应用」页签，
    // 单开一个分类就会多出一个「持仓」页签（2026-11-28 用户反馈）。
    const catalog = artifacts.catalog();
    const groups = catalog.categories
      .filter((category) => category.kind !== "eval")
      .map((category) => ({
        name: category.name,
        entries: catalog.items.filter((item) => item.category === category.id).map((item) => ({ ref: "game:" + item.id, name: item.name })),
      }))
      .filter((group) => group.entries.length > 0);
    const evalEntries = evalArtifacts.catalog().suites.map((suite) => ({ ref: "eval:" + suite.id, name: suite.name }));
    // 旧版目录里同步出来的「持仓」等分类：引用已经改归别处，启动时整枝清掉，不留下空页签。
    artifactCollections.pruneStaleCatalogGroups([...groups.flatMap((group) => group.entries.map((entry) => entry.ref)), ...evalEntries.map((entry) => entry.ref)]);
    artifactCollections.syncCatalog([
      ...groups,
      { name: "评测产物", entries: evalEntries },
    ]);
  }
  app.get("/api/eval-artifacts", (c) => { c.header("Cache-Control", "private, no-store"); return c.json(evalArtifacts.catalog()); });
  app.get("/evals/*", (c) => {
    const parts = new URL(c.req.url).pathname.slice("/evals/".length).split("/");
    const [suite = "", testCase = "", result = "", ...rest] = parts;
    let rel = "";
    try { rel = decodeURIComponent(rest.join("/")); } catch { return c.json({ error: "not found" }, 404); }
    const payload = evalArtifacts.read(suite, testCase, result, rel);
    if (!payload) return c.json({ error: "not found" }, 404);
    const etag = evalEtag(payload.body);
    const headers = {
      "content-type": payload.type,
      "cache-control": "private, no-cache",
      "content-security-policy": EVAL_CSP,
      "x-frame-options": "SAMEORIGIN",
      "x-content-type-options": "nosniff",
      "etag": etag,
    };
    const validators = c.req.header("if-none-match")?.split(",").map((tag) => tag.trim().replace(/^W\//, ""));
    if (validators?.some((tag) => tag === "*" || tag === etag)) return c.body(null, 304, headers);
    return c.body(new Uint8Array(payload.body), 200, headers);
  });

  // 产物库「示例作品」（v4.35 A5）：可选应用关着时也能试玩，数据是虚构的，关掉就还原。只在有应用开关的实例上提供。
  const challengeSample = appSwitches ? new ChallengeSample() : null;
  if (challengeSample) {
    options.shutdownSignal?.addEventListener('abort', () => challengeSample.dispose(), { once: true });
    challengeSample.mount(app);
  }
  app.get('/api/artifact-samples', (c) => {
    c.header('Cache-Control', 'private, no-store');
    const off = appSwitches?.disabledIds();
    const items = off ? ARTIFACT_SAMPLES.filter((sample) => off.has(sample.app) && artifacts.read(sample.id, 'index.html')) : [];
    return c.json({ items: items.map(({ id, app: owner, category, name, emoji, summary }) => ({ id, app: owner, category, name, emoji, summary })) });
  });
  app.get('/samples/sample-mode.js', (c) => c.body(SAMPLE_MODE_JS, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff' }));
  app.get('/samples/*', (c) => {
    if (!challengeSample) return c.json({ error: 'not found' }, 404);
    const parts = new URL(c.req.url).pathname.slice('/samples/'.length).split('/').filter(Boolean);
    const sample = sampleOf(parts.shift() ?? '');
    if (!sample) return c.json({ error: 'not found' }, 404);
    let rel = 'index.html';
    try { rel = decodeURIComponent(parts.join('/')) || 'index.html'; } catch { return c.json({ error: 'not found' }, 404); }
    const payload = artifacts.read(sample.id, rel);
    if (!payload) return c.json({ error: 'not found' }, 404);
    const page = rel === 'index.html';
    // 每次打开试玩首页都换一份全新的虚构账本
    if (page && sample.app === 'challenge') challengeSample.reset();
    const body = page ? Buffer.from(withSampleScript(payload.body.toString('utf8'))) : payload.body;
    return c.body(new Uint8Array(body), 200, {
      'content-type': payload.type,
      'cache-control': page ? 'private, no-store' : 'private, no-cache',
      'content-security-policy': ARTIFACT_CSP,
      'x-frame-options': 'SAMEORIGIN',
      'x-content-type-options': 'nosniff',
    });
  });

  app.get("/games/*", (c) => {
    const pathname = new URL(c.req.url).pathname;
    const parts = pathname.slice("/games/".length).split("/").filter(Boolean);
    const id = parts.shift() ?? "";
    let rel = "index.html";
    try { rel = decodeURIComponent(parts.join("/")) || "index.html"; } catch { return c.json({ error: "not found" }, 404); }
    let payload: { body: Buffer; type: string } | null;
    if (rel === "version.json") {
      const manifest = artifacts.versionManifest(id);
      payload = manifest ? { body: Buffer.from(JSON.stringify(manifest)), type: "application/json; charset=utf-8" } : null;
    } else {
      payload = artifacts.read(id, rel);
    }
    if (!payload) return c.json({ error: "not found" }, 404);
    // Pin the whole offline shell to one release, including across a slot switch.
    const version = id === "blue-claw" ? artifacts.version(id) : null;
    const expected = c.req.header("X-Pi-Artifact-Version");
    if (version && expected && expected !== version) return c.json({ error: "version changed" }, 409);
    if (version && rel === "index.html") {
      payload.body = Buffer.from(payload.body.toString("utf8").replace("<html ", `<html data-artifact-version="${version}" `));
    }
    const etag = `"${createHash("sha256").update(payload.body).digest("hex").slice(0, 32)}"`;
    const headers = {
      ...(version ? { "X-Pi-Artifact-Version": version } : {}),
      "content-type": payload.type,
      "cache-control": payload.type.startsWith("image/") ? "public, max-age=86400" : "private, no-cache",
      "content-security-policy": ARTIFACT_CSP,
      // 允许被同源的控制台页面嵌入（点击劫持仍被拦住）
      "x-frame-options": "SAMEORIGIN",
      "x-content-type-options": "nosniff",
      "etag": etag,
    };
    const validators = c.req.header("if-none-match")?.split(",").map((tag) => tag.trim().replace(/^W\//, ""));
    if (validators?.some((tag) => tag === "*" || tag === etag)) return c.body(null, 304, headers);
    return c.body(new Uint8Array(payload.body), 200, headers);
  });

  app.get("*", (c) => {
    const url = new URL(c.req.url);
    if (appSwitchEdition === 'homebrew' && /^\/open-source-release\.(?:js|css)$/.test(url.pathname)) return c.json({ error: "not found" }, 404);
    const archived = staticRelease.get(url.pathname);
    const file = archived ? url.pathname : STATIC[url.pathname] ?? BRAND_LOGO_STATIC[url.pathname];
    if (!file) return c.json({ error: "not found" }, 404);
    const ext = file.slice(file.lastIndexOf(".") + 1);
    const raw = archived ?? (url.pathname==='/' ? staticRelease.html : url.pathname==='/sw.js' ? staticRelease.worker : undefined) ?? readFileSync(join(PUBLIC_DIR, file));
    // 公开版在 <html> 上标 data-edition：i18n.js 据此决定没手动选语言时是否跟随系统语言（完整实例默认中文）。
    const content = url.pathname === '/' && appSwitchEdition === 'homebrew' ? markEdition(raw, appSwitchEdition) : raw;
    if(url.pathname==='/' && staticRelease.manifest)c.header('X-Pi-Web-Release',staticRelease.manifest.release);
    const digest = createHash("sha256").update(content).digest("hex");
    const representations=staticEncodings.get(digest,content);
    const encoding=selectEncoding(c.req.header('accept-encoding'),representations);
    c.header('Vary','Accept-Encoding');
    if(!encoding)return c.json({error:'没有可接受的内容编码'},406,{'Cache-Control':'private, no-store'});
    const selected=representations[encoding]!;
    const versions = url.searchParams.getAll("v");
    // Content URLs identify decoded source bytes; ETags identify selected wire bytes.
    const versioned = !!archived || (ext === "js" || ext === "css") && versions.length === 1 && versions[0] === digest.slice(0, 12);
    const headers = {
      "content-type": MIME[ext] ?? "text/plain",
      "cache-control": versioned ? "private, max-age=31536000, immutable" : ext === "svg" || ext === "png" || ext === "webmanifest" ? "public, max-age=86400" : "private, no-cache",
      "etag": `"${selected.digest}"`,
      "content-length":String(selected.body.byteLength),
      ...(encoding==='identity'?{}:{'content-encoding':encoding})
    };
    const validators = c.req.header("if-none-match")?.split(",").map(tag => tag.trim().replace(/^W\//, ""));
    if (validators?.some(tag => tag === "*" || tag === headers.etag)) return c.body(null, 304, headers);
    if(c.req.method==='HEAD')return c.body(null,200,headers);
    return c.body(new Uint8Array(selected.body),200,headers);
  });

  // 没被 handle() 接住的异常（Hono 默认回 500 纯文本）：照旧回 500，同时记诊断事件。
  app.onError((err, c) => {
    try { diagnosticsOf(c)?.serverError({ method: c.req.method, path: new URL(c.req.url).pathname, status: 500, requestId: requestIdOf(c), error: err }); } catch { /* 诊断失败不影响响应 */ }
    console.error(err);
    return c.text("Internal Server Error", 500);
  });
  // 装配入口（main.ts）要用开关去管后台监听（局域网端口等），所以挂在返回值上。
  return Object.assign(app, { appSwitches, remoteConnect, memoryAlignment: memoryAlignment ?? null });
}
async function handle(c: Context, fn: () => Promise<unknown>, okStatus: 200 | 201 = 200, timing = false): Promise<Response> {
  try {
    if (!timing && process.env.PI_AGENT_SERVER_TIMING !== "on") return c.json(await fn(), okStatus);
    const start = performance.now();
    const body = await fn();
    const projected = performance.now();
    const response = c.json(body, okStatus);
    const serialized = performance.now();
    response.headers.set("Server-Timing", `projection;dur=${(projected - start).toFixed(2)}, serialization;dur=${(serialized - projected).toFixed(2)}, handler;dur=${(serialized - start).toFixed(2)}`);
    return response;
  } catch (e) {
    // 输入/状态问题是调用方的问题（400/409），其余才是 500
    const err = e as { code?: string; message?: string; issues?: unknown[] };
    const status = e instanceof RelationError ? e.status : e instanceof ConsoleConflict ? 409 : e instanceof ConsoleError ? 400 : 500;
    // V1.4：服务端 500 记成结构化事件并生成证据包（400 / 409 是调用方的问题，不记）
    if (status === 500) { try { diagnosticsOf(c)?.serverError({ method: c.req.method, path: new URL(c.req.url).pathname, status, requestId: requestIdOf(c), error: e }); } catch { /* 诊断失败不影响响应 */ } }
    return c.json({
      error: err.message ?? String(e),
      code: err.code ?? "INTERNAL",
      // 校验失败时逐条列出问题，页面据此标到对应字段上
      ...(Array.isArray(err.issues) && err.issues.length > 0 ? { issues: err.issues } : {})
    }, status);
  }
}
