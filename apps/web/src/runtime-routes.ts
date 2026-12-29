import { A2UI_PROTOCOL_VERSION, A2uiError, COMPOUND_CATALOG, SUPPORTED_CATALOG_IDS, projectA2uiSurfaces, validateA2uiSubmission, type A2uiSurfaceState } from "./a2ui.js";

import { verifyForTurn } from "./verify-routes.js";
import { SERVICE_SESSION_ID, ServiceSceneError, type ServiceNotifications } from './service-notifications.js';
import { relationSources } from "./note-relation-service.js";
import type { VerifyService } from "./verify-routes.js";
import type {RuntimeMemoryPort} from './memory/port.js';
import { deploymentProgress, readDeploymentRun } from "./deployment-progress.js";
import { createHash, randomUUID } from "node:crypto";
import { DeploymentInbox, type DeploymentSubmission } from "./deployment-inbox.js";
import type { NoteIterations } from "./note-iterations.js";
import { serveOffice } from './office-preview.js';
import { checkPreviewFile, checkPreviewFiles, FilePreviewError, readPreviewFile, serveFilePreview, temporaryFileReferences, workspaceLocation } from './file-preview.js';
import { resolveRoundFiles } from './round-file-index.js';
import type { RoomService } from "./room-service.js";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
/**
 * V2.8 外部 runtime 的 HTTP 接口（需求 §9）。
 *
 * 授权（§8 公网启用条件）：
 *  - 本机入口（127.0.0.1 / localhost，且没有反向代理的转发头）：控制与历史按设置可用
 *  - 对外入口：控制能力默认关闭（publicControl），历史读取另行开关（publicHistory），二者分别授权
 *  - 设置修改与部署排空只接受本机入口
 * 所有写操作还要经过 server.ts 的 Host / Origin 校验与对外登录（服务端会话可过期、可吊销）。
 */
import { DirectoryFeed } from "./directory-feed.js";
import { ReadState } from "./read-state.js";
import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { type CodexChoice, AttachmentError, AUTO_REDEPLOY_LIMIT, DEFAULT_RUNTIME_PRIORITY, FILE_LIMITS, IMAGE_LIMITS, isImageMime, orderQoderCnWindows, originOf, reservedOriginField, resolveFileSpec, webUserOrigin, PlatformSkillSwitchError, RELAY_PROMPT, RuntimeError, RUNTIME_KINDS, defaultPermissionMode, listPlatformSkills, permissionOption } from "@pi-agent/runtime-sessions";
import type { SessionBinding, AuthFlowMode, CodexSpeed, DirectoryEntry, MessageOrigin, MessageSegment, PermissionMode, RuntimeAuthFlowSnapshot, RuntimeAuthSubmitInput, RuntimeKind, RuntimeSessionManager, RuntimeSettings } from "@pi-agent/runtime-sessions";
import {factAuditQuery} from './memory/facts.js';
import { existsSync, readFileSync } from "node:fs";
import { revealInFileManager } from "./reveal.js";
import { compressImage, compressedImageHeaders, imageEtag, imageSizeParam, IMAGE_REVALIDATE } from "./image-compress.js";
import { inlineHtmlAssets, resolveSessionAsset, resolveSessionFile, SESSION_FILE_CSP, SESSION_HTML_INTERACTIVE_CSP, staticHtmlForThumb } from "./runtime-files.js";
import { resumeDeploymentTask, willResumeDeploymentTask } from "./deploy-follow-up.js";
import { canRequestDeploy, DeployConflictError, DeployPreflightRedError, deployNotifyMatches, isDeployRepairError, type DeployInfo, type PreparationPhase, type DeployQueue } from "./deploy-queue.js";
import { checkDeployOwner, observeDeployTurn, recoverDeployWorktree, stillWaitingForBaseline } from "./deploy-turn.js";
import { sessionWorktreeTree } from "../../../packages/runtime-sessions/src/worktree.js";
import { createDeployPrerun } from "./deploy-prerun.js";
import { readDeployHistory } from "./deploy-history.js";
import { createDeployAutoResolver } from "./deploy-auto-resolve.js";
import { needsDeployInfo, withReplyFallback } from "./quick-reply-deploy.js";
import { isPhaseStatus, waitingPhases, readyToDeployPhases, sessionWorktreeDeployPaths, type ManualPhaseEdit } from "@pi-agent/runtime-sessions";
import { createDeployReadCommands } from "./deploy-read-commands.js";
import { UNKNOWN_PHASE_PLAN_FACTS, phasePlanFactsFromPaths } from "./deploy-code-changes.js";
import { receiveUploadDiagnostics, uploadLog } from "./upload-diagnostics.js";
import {syncWindow, type SessionSyncJournal} from './session-sync.js';
import {sessionRestore} from './session-restore.js';
import type {RuntimeSyncSources} from './runtime-sync-source.js';
import {announceHandoff, streamLifetime} from './stream-lifetime.js';
import { deviceOfRequest, originKeys, turnOriginsAt } from './turn-origin.js';
import { requestLocale, sessionLocaleOf } from './i18n.js';

export interface RuntimeAuthCapability {
  managedInstall: boolean;
  requiresNetworkGate: boolean;
  installed: boolean;
  enabled: boolean;
  isolatedCredentials: boolean;
  supportsApiKey: boolean;
  loginMode: AuthFlowMode;
}

export interface RuntimeAuthService {
  capabilities(): { isolatedCredentials: boolean; runtimes: Record<RuntimeKind, RuntimeAuthCapability> };
  networkCheck?(kind: RuntimeKind, apiKey?: string): Promise<Record<string, unknown>>;
  installComponent?(kind: RuntimeKind): Promise<{ installed: boolean; reused?: boolean; version?: string }>;
  startLogin(kind: RuntimeKind): Promise<RuntimeAuthFlowSnapshot>;
  loginStatus(kind: RuntimeKind, flowId?: string): RuntimeAuthFlowSnapshot | null;
  submitLogin(kind: RuntimeKind, flowId: string, input: RuntimeAuthSubmitInput): Promise<RuntimeAuthFlowSnapshot>;
  verifyLogin(kind: RuntimeKind, flowId?: string): Promise<RuntimeAuthFlowSnapshot>;
  cancelLogin(kind: RuntimeKind, flowId?: string): Promise<RuntimeAuthFlowSnapshot | null>;
  shutdown?(): void;
}

export interface RuntimeRouteContext {
  backgroundModels?: import("./background-models.js").BackgroundModels;
  serviceNotifications?: ServiceNotifications;
  /** 本机可视化运行时安装与官方登录服务（仅 127.0.0.1 可用） */
  runtimeAuth?: RuntimeAuthService;
  validateRecordSources?: (refs: import("../../../packages/runtime-sessions/src/types.js").EntryRef[])=>Promise<import("../../../packages/runtime-sessions/src/types.js").EntryRef[]>;
  /**
   * 受管修复会话必须用独立 worktree（docs/requirements/development-harness §P0-3）：
   * 从这条待办发起、工作目录又在这个仓库里时返回 true，平台不管页面勾没勾都给它建 worktree。
   */
  requiresWorktree?: (noteId: string, workspace: string) => boolean;
  iterations?: NoteIterations;
  authPartition?: (c: Context) => string | null;
  /** 用户登录或已配对设备，不包含临时验收登录。 */
  isUserSession?: (c: Context) => boolean;
  /** 已读轮次的保存位置（手机与电脑共用）；不给就只在进程内保存 */
  readStateFile?: string;
  stillAuthenticated?: (c: Context) => boolean;
  sync?: {enabled:boolean;journal:SessionSyncJournal;sources:RuntimeSyncSources};
  /** 进程关停信号：SSE 流据此收尾，避免重启时连接被硬切 */
  shutdown?: AbortSignal;
  submissionsServing?: () => Promise<boolean>;
  rooms?: RoomService;
  isPublic: (c: Context) => boolean;
  actor: (c: Context) => string;
  /** 待办图片（已在本机）：发起会话时直接转成附件，不经手机下载再上传 */
  noteImage?: (id: string) => { bytes: Buffer; mimeType: string; name: string };
  /** 在系统文件管理器里显示文件（测试可替换） */
  revealFile?: (absPath: string) => Promise<void>;
  /** 主项目与其他接入 CI 的项目各自使用独立队列 */
  deployQueue?: DeployQueue;
  ciQueues?: readonly DeployQueue[];
  /** 界面自愈修复和部署接力会话的提交由自愈核对截图后放行。 */
  isUiFixSession?: (id: string) => boolean;
  /** 本地验证引擎状态聚合与取消能力：供会话列表徽章、会话详情状态行展示 */
  verifyService?: VerifyService;
  /** 平台脚本事实上报（维护者版由 main.ts 注入 platform-reports.ts；公开版没有部署守候/验证 worker，不挂） */
  platformReports?: (body: Record<string, unknown>) => Promise<unknown>;
  /** Codex reset 卡小结（张数 + 最近过期时刻）：和额度一起下发，页面不用再单独请求 */
  codexReset?: { refreshBadge?(): Promise<void>; badge(): { availableCount: number; soonestExpiry: string | null } };
  /** Pi 所用模型服务（DeepSeek、OpenRouter…）的账户余额；没有接入时不显示 */
  factAudit?: RuntimeMemoryPort['factAudit'];
  /** 平台公共记忆：按条目编号前缀取一句话，供会话侧栏「查阅记录」显示查了哪些条目；不给就只显示编号 */
  publicMemoryEntry?: (idPrefix: string) => { id: string; text: string; scope: string } | undefined;
  providerBalances?: (providers: string[]) => Promise<ProviderBalance[]>;
  /** 只读缓存的余额（不发请求）：会话列表底部的 runtime 摘要跟着目录一次读回去 */
  cachedBalances?: (providers: string[]) => ProviderBalance[];
  /**
   * 页面级通知（待办 / 额度 / 资源）：`app=1` 的实时流订阅它们，
   * 让浏览器只保留一条 SSE。返回取消订阅函数。
   */
  appUpdates?: (listener: (update: { kind: string; sessionId?: string }) => void) => () => void;
}

/** 一个模型服务的余额：值与单位、读取时间、是否非实时，或读不到的原因（字段同「外部资源」页） */
export interface ProviderBalance {
  provider: string;
  balance: { status: string; reason?: string; amounts?: Array<{ label: string; value: number; unit: string }>; fetchedAt?: string; stale?: boolean; consoleUrl?: string; source?: string };
}

/** Pi 模型 id 是 provider/model：取 provider */
const piProviderOf = (model: string | undefined): string | undefined => model && model.includes("/") ? model.slice(0, model.indexOf("/")) : undefined;


type Access = "control" | "history" | "local" | "backgroundModels";

/** 带中间件的路由里 Hono 推断不出路径参数，这里统一取值 */
const param = (c: Context, k: string): string => (c.req.param as (k: string) => string | undefined)(k) ?? "";

export function mountRuntimeRoutes(app: Hono, mgr: RuntimeSessionManager, ctx: RuntimeRouteContext): void {
  const allowed = (c: Context, need: Access): string | null => {
    const pub = ctx.isPublic(c);
    if (need === "local") return pub ? "只能在本机入口（127.0.0.1）修改" : null;
    if (!pub) return null;
    const s = mgr.settings();
    if ((need === "control" || need === "backgroundModels") && !s.publicControl) return "对外入口未启用外部 runtime 控制（需在本机的运行时设置中开启）";
    if (need === "backgroundModels" && !ctx.isUserSession?.(c)) return "请使用已登录的浏览器或已配对的设备修改后台模型配置";
    if (need === "history" && !s.publicHistory && !s.publicControl) return "对外入口未启用外部会话查看（需在本机的运行时设置中开启）";
    return null;
  };
  const guard = (need: Access) => async (c: Context, next: () => Promise<void>) => {
    const why = allowed(c, need);
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    await next();
  };
  const run = async (c: Context, fn: () => Promise<unknown> | unknown, ok: 200 | 201 = 200) => {
    try { const result=await fn();return result instanceof Response ? result : c.json(result as object, ok); }
    catch (e) {
      if (e instanceof AttachmentError && e.decodeReason) uploadLog("decode_failed", { uploadId: c.res.headers.get("x-upload-id"), reason: e.decodeReason });
      if (e instanceof RuntimeError || e instanceof AttachmentError) return c.json({ error: e.message, code: e.code, ...(e instanceof RuntimeError && e.details ? { details: e.details } : {}) }, e.status);
      const err = e as { code?: string; message?: string; decision?: unknown };
      if (err.code === "RUNTIME_NETWORK_BLOCKED") return c.json({ error: err.message ?? "当前网络检查未通过，已停止操作", code: err.code, ...(err.decision ? { decision: err.decision } : {}) }, 409);
      if (err.code === 'SYNC_CURSOR') return c.json({error:err.message,code:err.code},400);
      if (err.code === "RT_STORE_BUSY") return c.json({ error: err.message, code: err.code }, 503);
      if (err.code === "RT_CONFLICT") return c.json({ error: err.message, code: err.code }, 409);
      if (err.code === "RT_NOT_FOUND") return c.json({ error: err.message, code: err.code }, 404);
      console.error("外部 runtime 接口出错：", e);
      return c.json({ error: err.message ?? String(e), code: "INTERNAL" }, 500);
    }
  };
  const kindOf = (v: string): RuntimeKind => {
    if (!(RUNTIME_KINDS as readonly string[]).includes(v)) throw new RuntimeError("runtime 只能是 codex、pi、antigravity 或 qodercn", 400, "RT_INPUT");
    return v as RuntimeKind;
  };
  /** 受管会话的读取：对外入口要求控制或查看任一已开启；已发现历史要求查看授权 */
  const canRead = (c: Context, _id: string): string | null => allowed(c, "history");
  // 点了「提交部署」、还没进部署队列的准备阶段（提交 / 同步 main / 类型检查 / 登记），只在本进程内存里
  type Preparation = { id: string; startedAt: string; phase: PreparationPhase };
  const preparing = new Map<string, { preparation: Preparation; done?: Promise<void> }>();
  const queues = [...new Set([...(ctx.deployQueue ? [ctx.deployQueue] : []), ...(ctx.ciQueues ?? [])])];
  const queueFor = (s?: SessionBinding) => {
    const repo = s?.worktree?.repoRoot ?? s?.deployWorktree?.repoRoot;
    return queues.find(q => q.project && q.project.repo === repo)
      ?? queues.filter(q => q.project && s && (s.workspace === q.project.repo || s.workspace.startsWith(q.project.repo + sep)))
        .sort((a, b) => b.project!.repo.length - a.project!.repo.length)[0]
      ?? queues[0];
  };
  /** 会话目录条目带上「空闲时部署」和「本地验证」的状态（两者都由宿主常驻服务写文件，runtime 目录本身不知道） */
  const withDeploy = async <T extends { entries: DirectoryEntry[] }>(d: T): Promise<T> => {
    const by = new Map((await Promise.all(queues.map(q => q.byNotifySession(mgr.activity())))).flatMap(rows => [...rows]));
    const verifyBy = ctx.verifyService?.bySession();
    if (!queues.length && (!verifyBy || verifyBy.size === 0)) return d;
    return { ...d, entries: d.entries.map((e) => {
      let next: Record<string, unknown> = { ...e };
      const binding = mgr.store.binding(e.id);
      const q = queueFor(binding);
      if (q) {
        const nativeId = binding?.nativeSessionId;
        const candidates = [by?.get(e.id), ...(nativeId ? [by?.get(nativeId)] : [])].filter((x): x is NonNullable<typeof x> => !!x);
        const r = candidates.find((x) => x.startedAt) || candidates.sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt))[0];
        const p = preparing.get(e.id)?.preparation;
        // 准备阶段：列表显示「提交中」并计时；已在部署（startedAt）的请求优先，排队中的旧请求会被这次提交替换
        if (p && !r?.startedAt) next = { ...next, deploy: { state: "preparing", phase: p.phase, requestedAt: p.startedAt, id: p.id } };
        else if (r) next = { ...next, deploy: { state: r.startedAt ? "started" : "pending", sha: r.sha, subject: r.subject, requestedAt: r.requestedAt, ...(r.startedAt ? { startedAt: r.startedAt } : {}), id: r.id, notifySession: e.id, ...(r.staging ? { staging: r.staging, stage: r.stage } : {}), ...(r.action ? { action: r.action } : {}), ...(r.progress ? { progress: r.progress } : {}), ...(r.wait ? { wait: { kind: r.wait.kind, short: r.wait.short, detail: r.wait.detail } } : {}) } };
        else {
          // 冲突自动解决中 / 需要人处理：列表上也要看得到（尤其是需要人的时候）
          const a = e.worktreeBranch || binding?.deployWorktree ? q.autoResolveState(e.id) : undefined;
          const failed = binding?.turns.at(-1);
          if (failed?.deployFailure) next = { ...next, deploy: { state: "needs-human", subject: failed.deployFailure, requestedAt: failed.endedAt, sha: binding?.autoDeployment?.sha ?? "" } };
          if (a && a.phase !== "queued") next = { ...next, deploy: { state: a.phase, sha: a.head ?? "", subject: a.phase === "needs-human" ? a.reason ?? "" : a.conflicts.join("、"), requestedAt: a.at, ...(a.phase === "resolving" && a.waitingQuota ? { waitingQuota: a.waitingQuota } : {}) } };
        }
      }
      const v = verifyForTurn(verifyBy?.get(e.id), binding?.turns.at(-1)?.turnNo);
      if (v) next = { ...next, verify: v };
      return next;
    }) } as T;
  };

  let activeUploads = 0;
  app.post("/api/runtime-attachment-diagnostics", guard("control"), receiveUploadDiagnostics);
  // Binary uploads avoid base64 amplification in ordinary message JSON. Never read an unbounded body.
  app.post("/api/runtime-attachments", guard("control"), (c) => run(c, async () => {
    if (activeUploads >= 2) throw new RuntimeError("附件上传繁忙，请稍后重试", 503, "RT_UPLOAD_BUSY");
    activeUploads++;
    try {
    const mime = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const isImage = isImageMime(mime);
    const maxBytes = isImage ? IMAGE_LIMITS.singleBytes : FILE_LIMITS.singleBytes;
    const overLimitMsg = isImage ? "单图不能超过 10 MiB" : "单个文件不能超过 30 MiB";
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > maxBytes) throw new AttachmentError(overLimitMsg, 413);
    const reader = c.req.raw.body?.getReader();
    if (!reader) throw new AttachmentError("附件内容为空");
    const chunks: Uint8Array[] = []; let size = 0;
    // 手机上行慢但持续有数据时不应被杀：这是空闲超时，每收到一块就重置。
    let timer = setTimeout(() => void reader.cancel("upload idle timeout"), 30_000);
    const resetIdle = () => { clearTimeout(timer); timer = setTimeout(() => void reader.cancel("upload idle timeout"), 30_000); };
    try {
      while (true) {
        const part = await reader.read(); if (part.done) break;
        resetIdle();
        size += part.value.byteLength;
        if (size > maxBytes) { await reader.cancel(); throw new AttachmentError(overLimitMsg, 413); }
        chunks.push(part.value);
      }
    } finally { clearTimeout(timer); reader.releaseLock(); }
    uploadLog("body_received", { uploadId: c.res.headers.get("x-upload-id"), bytes: size });
    const attachment = await mgr.attachments.upload(Buffer.concat(chunks), mime, c.req.query("name") ?? (isImage ? "图片" : "文件"), ctx.actor(c), c.req.query("draftId") ?? "", c.req.header("x-source-sha256") || undefined);
    uploadLog("stored", { uploadId: c.res.headers.get("x-upload-id"), attachmentId: attachment.attachmentId, kind: attachment.kind ?? "image", bytes: attachment.byteSize, width: attachment.width, height: attachment.height, mime: attachment.mimeType });
    return attachment;
    } finally { activeUploads--; }
  }, 201));
  // 再次添加同一张图或同一份文件：浏览器先报原文件哈希，命中本人已存的就直接建新草稿条目，不再传字节。
  app.post("/api/runtime-attachments/reuse", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const name = typeof b["name"] === "string" ? b["name"] : undefined;
    const attachment = mgr.attachments.reuse(String(b["sha256"] ?? ""), ctx.actor(c), String(b["draftId"] ?? ""), name);
    if (!attachment) return c.json({ error: "没有可复用的附件", code: "RT_ATTACHMENT_MISS" }, 404);
    uploadLog("reused", { attachmentId: attachment.attachmentId, kind: attachment.kind ?? "image", bytes: attachment.byteSize });
    return { ...attachment, reused: true };
  }));
  // 从待办带图发起会话：图片本来就在本机，按待办图片 id 直接建附件（相同字节会链接到已存的那份）。
  app.post("/api/runtime-attachments/from-note", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    if (!ctx.noteImage) throw new AttachmentError("待办图片不可用", 404);
    let image: ReturnType<NonNullable<typeof ctx.noteImage>>;
    try { image = ctx.noteImage(String(b["noteImageId"] ?? "")); } catch { throw new AttachmentError("待办图片不存在或已删除", 404); }
    const attachment = await mgr.attachments.upload(image.bytes, image.mimeType, image.name, ctx.actor(c), String(b["draftId"] ?? ""));
    uploadLog("from_note", { noteImageId: String(b["noteImageId"]), attachmentId: attachment.attachmentId, bytes: attachment.byteSize });
    return attachment;
  }, 201));
  app.get("/api/runtime-attachments/:attachmentId", async (c) => {
    try {
      const session = c.req.query("session"), why = allowed(c, session ? "history" : "control");
      if (why) throw new AttachmentError(why, 403);
      if (session) await mgr.view(session);
      const id = param(c, "attachmentId"), thumbnail = c.req.query("thumbnail") === "1";
      const read = mgr.attachments.read(id, ctx.actor(c), thumbnail, session);
      if (read.kind === "file") {
        if (c.req.query("office") === "1" && c.req.query("download") !== "1") {
          return await serveOffice(c, read.originalName, Buffer.from(read.bytes));
        }
        const spec = resolveFileSpec(read.mimeType, read.originalName);
        const download = c.req.query("download") === "1" || !spec?.inlinePreview;
        const safeAscii = (read.originalName || "file").replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
        const disp = `${download ? "attachment" : "inline"}; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(read.originalName || "file")}`;
        const contentType = spec?.magic === "utf8" ? `${read.mimeType}; charset=utf-8` : read.mimeType;
        return c.body(new Uint8Array(read.bytes), 200, {
          "Content-Type": contentType,
          "Content-Disposition": disp,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; script-src 'none'; frame-ancestors 'self'"
        });
      }
      // ?size=view：放大查看用的压缩图（附件不可变，按 id 缓存）；原图仍是不带参数的地址
      const size = thumbnail ? undefined : imageSizeParam(c.req.query("size"));
      if (size) {
        const key = `attachment|${id}|${read.bytes.length}`, etag = imageEtag(size, key);
        const cacheHeaders = { "Cache-Control": IMAGE_REVALIDATE, ETag: etag, "X-Content-Type-Options": "nosniff" };
        if (c.req.header("if-none-match") === etag) return c.body(null, 304, cacheHeaders);
        const out = await compressImage(key, read.mimeType, size, () => read.bytes);
        return c.body(new Uint8Array(out.bytes), 200, { ...cacheHeaders, ...compressedImageHeaders(out), "Content-Type": out.mimeType });
      }
      return c.body(new Uint8Array(read.bytes), 200, { "Content-Type": read.mimeType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    } catch (e) { return run(c, () => { throw e; }); }
  });

  /* ------------------------------ 能力与设置 ------------------------------ */

  app.get("/api/runtime/access", (c) => {
    const pub = ctx.isPublic(c);
    const s = mgr.settings();
    return c.json({
      public: pub, control: !allowed(c, "control"), history: !allowed(c, "history"), canEditSettings: !pub,
      canEditBackgroundModels: !!ctx.backgroundModels && !allowed(c, "backgroundModels"),
      draining: mgr.isDraining(), host: mgr.store.host,
      ...(pub ? { publicControl: s.publicControl, publicHistory: s.publicHistory } : {})
    });
  });
  const background = ctx.backgroundModels;
  if (background) {
    app.get("/api/background-models", guard("control"), c => run(c, () => background.view()));
    const write = (action: "update" | "assign") => (c: Context) => run(c, async () => {
      try { return background[action](await c.req.json()); }
      catch (e) {
        if (!(e instanceof Error) || "code" in e) throw e;
        return c.json({ error: e instanceof SyntaxError ? "配置不是有效 JSON" : e.message }, 400);
      }
    });
    app.put("/api/background-models", guard("backgroundModels"), write("update"));
    app.patch("/api/background-models", guard("backgroundModels"), write("assign"));
  }
  app.get("/api/runtime-settings", (c) => c.json(mgr.settings()));
  app.put("/api/runtime-settings", guard("local"), (c) => run(c, async () => {
    const body = await c.req.json<Partial<RuntimeSettings>>();
    const next: Partial<RuntimeSettings> = {};
    if (Array.isArray(body.workspaceRoots)) next.workspaceRoots = body.workspaceRoots.map(String).map((x) => x.trim()).filter(Boolean);
    if (body.workspaceRootsByRuntime && typeof body.workspaceRootsByRuntime === "object") {
      next.workspaceRootsByRuntime = {};
      for (const k of RUNTIME_KINDS) {
        const roots = body.workspaceRootsByRuntime[k];
        if (roots === undefined) continue;
        if (roots === null) { next.workspaceRootsByRuntime[k] = undefined; continue; }
        if (!Array.isArray(roots) || roots.some((root) => typeof root !== "string" || !root.trim())) throw new RuntimeError("逐运行时根必须是目录字符串数组", 400, "RT_INPUT");
        next.workspaceRootsByRuntime[k] = roots.map((root) => root.trim());
      }
    }
    if (body.enabledModelsByRuntime && typeof body.enabledModelsByRuntime === "object") {
      next.enabledModelsByRuntime = {};
      for (const k of RUNTIME_KINDS) {
        const models = body.enabledModelsByRuntime[k];
        if (models === undefined) continue;
        if (models === null) { next.enabledModelsByRuntime[k] = undefined; continue; }
        if (!Array.isArray(models) || models.some((m) => typeof m !== "string" || !m.trim())) throw new RuntimeError("可选模型必须是模型 id 的字符串数组", 400, "RT_INPUT");
        next.enabledModelsByRuntime[k] = [...new Set(models.map((m) => m.trim()))];
      }
    }
    if (body.history && typeof body.history === "object") {
      next.history = { ...mgr.settings().history };
      for (const k of RUNTIME_KINDS) {
        const h = (body.history as Record<string, { enabled?: unknown; roots?: unknown }>)[k];
        if (h) {
          const orig = (h as { originators?: unknown }).originators;
          const originators = Array.isArray(orig) ? orig.map(String).map((x) => x.trim()).filter(Boolean) : [];
          next.history[k] = { enabled: h.enabled === true, roots: Array.isArray(h.roots) ? h.roots.map(String).map((x) => x.trim()).filter(Boolean) : [], ...(originators.length ? { originators } : {}) };
        }
      }
    }
    if (typeof body.publicControl === "boolean") next.publicControl = body.publicControl;
    if (typeof body.publicHistory === "boolean") next.publicHistory = body.publicHistory;
    if (body.maxRunningPerProfile !== undefined) next.maxRunningPerProfile = Number(body.maxRunningPerProfile);
    if (body.cacheHandoff !== undefined) next.cacheHandoff = body.cacheHandoff as RuntimeSettings["cacheHandoff"];
    return mgr.updateSettings(next, ctx.actor(c));
  }));

  // 与点击部署使用同一控制权限，客户端只能切换开关，不能指定追溯时间或部署目标。
  app.get("/api/runtime-settings/auto-deploy", guard("control"), (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ enabled: !!mgr.settings().autoDeploySince, available: !!queues.length });
  });
  app.put("/api/runtime-settings/auto-deploy", guard("control"), (c) => run(c, async () => {
    const body = await c.req.json<{ enabled?: unknown }>().catch(() => null);
    if (typeof body?.enabled !== "boolean") throw new RuntimeError("自动部署开关必须是布尔值", 400, "RT_INPUT");
    if (body.enabled && !queues.length) throw new RuntimeError("这个服务没有开启从页面部署", 404, "RT_NOT_FOUND");
    const autoDeploySince = body.enabled ? mgr.settings().autoDeploySince || Date.now() : null;
    const saved = mgr.updateSettings({ autoDeploySince }, ctx.actor(c));
    return { enabled: !!saved.autoDeploySince, available: !!queues.length };
  }));

  /**
   * 共享账号同时调用上限（并发会话上限）：和可选模型一样跟着控制权限走——对外入口开了控制就能调，
   * 其余设置（目录根、对外开关、历史授权）仍只收本机入口。范围 1–8 由 updateSettings 校验。
   */
  app.put("/api/runtime-settings/max-running", guard("control"), (c) => run(c, async () => {
    const body = await c.req.json<{ maxRunningPerProfile?: unknown }>().catch(() => ({} as { maxRunningPerProfile?: unknown }));
    if (typeof body.maxRunningPerProfile !== "number") throw new RuntimeError("maxRunningPerProfile 必须是 1–8 的整数", 400, "RT_INPUT");
    return mgr.updateSettings({ maxRunningPerProfile: body.maxRunningPerProfile }, ctx.actor(c));
  }));
  /**
   * 新建会话最近一次选择（工作目录、上次 runtime、运行时优先级、逐运行时模型/强度/审批）：
   * 落盘到服务端 settings.json，手机（公网/局域网/中继）和电脑共用一份；前端 localStorage 仅作首帧缓存。
   */
  app.put("/api/runtime-settings/preferences", guard("control"), (c) => run(c, async () => {
    const raw = await c.req.json<unknown>().catch(() => null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RuntimeError("新建偏好格式无效", 400, "RT_INPUT");
    const body = raw as Record<string, unknown>;
    const prev = mgr.settings().newSessionPreferences;
    const lastRuntimeKind = body.lastRuntimeKind === undefined
      ? prev?.lastRuntimeKind
      : (body.lastRuntimeKind === "" || body.lastRuntimeKind === null
        ? undefined
        : (typeof body.lastRuntimeKind === "string" && (RUNTIME_KINDS as readonly string[]).includes(body.lastRuntimeKind)
          ? (body.lastRuntimeKind as RuntimeKind)
          : (() => { throw new RuntimeError("不支持的运行时类型", 400, "RT_INPUT"); })()));
    let lastWorkspace = prev?.lastWorkspace ?? "";
    if (body.lastWorkspace !== undefined) {
      if (body.lastWorkspace === null) {
        lastWorkspace = "";
      } else {
        if (typeof body.lastWorkspace !== "string" || body.lastWorkspace.length > 8192 || /[\0\r\n]/.test(body.lastWorkspace)) {
          throw new RuntimeError("工作目录格式无效", 400, "RT_INPUT");
        }
        lastWorkspace = body.lastWorkspace;
      }
    }
    let runtimePriority: RuntimeKind[] | undefined = prev?.runtimePriority;
    if (body.runtimePriority !== undefined) {
      if (body.runtimePriority === null) {
        runtimePriority = undefined;
      } else {
        if (!Array.isArray(body.runtimePriority) || body.runtimePriority.length === 0) {
          throw new RuntimeError("runtimePriority 必须是非空的运行时数组，或 null（恢复默认）", 400, "RT_INPUT");
        }
        const seen = new Set<RuntimeKind>();
        const ordered: RuntimeKind[] = [];
        for (const item of body.runtimePriority) {
          if (typeof item !== "string" || !(RUNTIME_KINDS as readonly string[]).includes(item)) {
            throw new RuntimeError("runtimePriority 包含不支持的运行时类型", 400, "RT_INPUT");
          }
          const kind = item as RuntimeKind;
          if (!seen.has(kind)) {
            seen.add(kind);
            ordered.push(kind);
          }
        }
        for (const kind of DEFAULT_RUNTIME_PRIORITY) {
          if (!seen.has(kind)) {
            seen.add(kind);
            ordered.push(kind);
          }
        }
        runtimePriority = ordered;
      }
    }
    let disabledRuntimes: RuntimeKind[] | undefined = prev?.disabledRuntimes;
    if (body.disabledRuntimes !== undefined) {
      if (body.disabledRuntimes === null) {
        disabledRuntimes = undefined;
      } else {
        if (!Array.isArray(body.disabledRuntimes)) {
          throw new RuntimeError("disabledRuntimes 必须是运行时数组，或 null（恢复全部开启）", 400, "RT_INPUT");
        }
        const seen = new Set<RuntimeKind>();
        const list: RuntimeKind[] = [];
        for (const item of body.disabledRuntimes) {
          if (typeof item !== "string" || !(RUNTIME_KINDS as readonly string[]).includes(item)) {
            throw new RuntimeError("disabledRuntimes 包含不支持的运行时类型", 400, "RT_INPUT");
          }
          const kind = item as RuntimeKind;
          if (!seen.has(kind)) {
            seen.add(kind);
            list.push(kind);
          }
        }
        if (list.length >= RUNTIME_KINDS.length) {
          throw new RuntimeError("至少要保留 1 个开启的运行时", 400, "RT_INPUT");
        }
        disabledRuntimes = list.length ? list : undefined;
      }
    }
    let drafts: NonNullable<RuntimeSettings["newSessionPreferences"]>["drafts"] = prev?.drafts ? { ...prev.drafts } : {};
    if (body.drafts !== undefined) {
      if (!body.drafts || typeof body.drafts !== "object" || Array.isArray(body.drafts)) {
        throw new RuntimeError("drafts 必须是对象", 400, "RT_INPUT");
      }
      drafts = {};
      const rawDrafts = body.drafts as Record<string, unknown>;
      for (const kind of RUNTIME_KINDS) {
        const entry = rawDrafts[kind];
        if (entry === undefined || entry === null) continue;
        if (typeof entry !== "object" || Array.isArray(entry)) throw new RuntimeError(`${kind} 偏好格式无效`, 400, "RT_INPUT");
        const rec = entry as Record<string, unknown>;
        const clean: NonNullable<typeof drafts[typeof kind]> = {};
        for (const field of ["model", "effort", "permissionMode"] as const) {
          const v = rec[field];
          if (v === undefined || v === null) continue;
          if (typeof v !== "string" || v.length > 256 || /[\0\r\n]/.test(v)) throw new RuntimeError(`${kind}.${field} 格式无效`, 400, "RT_INPUT");
          clean[field] = v;
        }
        if (rec.explicit !== undefined && rec.explicit !== null) {
          if (typeof rec.explicit !== "object" || Array.isArray(rec.explicit)) throw new RuntimeError(`${kind}.explicit 格式无效`, 400, "RT_INPUT");
          const exp = rec.explicit as Record<string, unknown>;
          const cleanExp: Partial<Record<"model" | "effort" | "permissionMode", boolean>> = {};
          for (const field of ["model", "effort", "permissionMode"] as const) {
            if (typeof exp[field] === "boolean") cleanExp[field] = exp[field] as boolean;
          }
          if (Object.keys(cleanExp).length) clean.explicit = cleanExp;
        }
        if (Object.keys(clean).length) drafts[kind] = clean;
      }
    }
    const nextPrefs: NonNullable<RuntimeSettings["newSessionPreferences"]> = {
      version: 1,
      piPermissionPolicyVersion: 1,
      antigravityPermissionPolicyVersion: 1,
      ...(lastRuntimeKind ? { lastRuntimeKind } : {}),
      lastWorkspace,
      ...(runtimePriority ? { runtimePriority } : {}),
      ...(disabledRuntimes?.length ? { disabledRuntimes } : {}),
      drafts,
      updatedAt: new Date().toISOString()
    };
    const saved = mgr.updateSettings({ newSessionPreferences: nextPrefs }, ctx.actor(c));
    return saved.newSessionPreferences ?? nextPrefs;
  }));
  /**
   * 新建会话可选的模型：只在 runtime 报告的模型里收窄或放开，不扩大能力——对外入口开了控制本来就能用任何报告的模型，
   * 所以跟着控制权限走，不像其他设置那样只收本机入口。null = 恢复全部可选。
   */
  app.put("/api/runtime-profiles/:kind/models", guard("control"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    const body = await c.req.json<{ models?: unknown }>().catch(() => ({} as { models?: unknown }));
    if (body.models === null) return mgr.updateSettings({ enabledModelsByRuntime: { [kind]: undefined } }, ctx.actor(c));
    if (!Array.isArray(body.models) || body.models.some((m) => typeof m !== "string" || !m.trim())) throw new RuntimeError("models 必须是模型 id 的字符串数组，或 null（恢复全部可选）", 400, "RT_INPUT");
    const reported = mgr.profile(kind)?.models.map((m) => m.id);
    const models = [...new Set((body.models as string[]).map((m) => m.trim()))];
    const unknown = reported ? models.filter((m) => !reported.includes(m)) : [];
    if (unknown.length) throw new RuntimeError(`该 runtime 没有报告这些模型：${unknown.join("、")}`, 400, "RT_INPUT");
    return mgr.updateSettings({ enabledModelsByRuntime: { [kind]: models } }, ctx.actor(c));
  }));
  app.put("/api/runtime-profiles/codex/auto-selection", guard("control"), (c) => run(c, async () => {
    const body = await c.req.json<{ enabled?: unknown }>().catch(() => null);
    if (typeof body?.enabled !== "boolean") throw new RuntimeError("自动选择须为布尔值", 400, "RT_INPUT");
    return mgr.updateSettings({ codexAutoSelection: body.enabled }, ctx.actor(c));
  }));
  /**
   * 新建会话默认配置（模型 / 推理强度 / 审批模式）：浏览器里没有最近一次选择时的兜底。
   * 和可选模型一样只在 runtime 报告的范围内取值，跟着控制权限走。null = 清除。
   */
  app.put("/api/runtime-profiles/:kind/session-defaults", guard("control"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    const body = await c.req.json<{ defaults?: unknown }>().catch(() => ({} as { defaults?: unknown }));
    if (body.defaults === null) return mgr.updateSettings({ defaultSessionByRuntime: { [kind]: undefined } }, ctx.actor(c));
    const d = body.defaults as Record<string, unknown> | undefined;
    if (!d || typeof d !== "object" || ["model", "effort", "permissionMode"].some((k) => typeof d[k] !== "string")) throw new RuntimeError("defaults 必须包含字符串 model、effort、permissionMode（空串 = 运行时默认），或为 null（清除）", 400, "RT_INPUT");
    const model = (d.model as string).trim(), effort = (d.effort as string).trim(), permissionMode = (d.permissionMode as string).trim();
    const profile = mgr.profile(kind);
    if (!profile) throw new RuntimeError("先到运行时配置检查连接，再设置默认配置", 409, "RT_INPUT");
    if (model) {
      if (!profile.models.some((m) => m.id === model)) throw new RuntimeError(`该 runtime 没有报告模型 ${model}`, 400, "RT_INPUT");
      const allowed = mgr.settings().enabledModelsByRuntime?.[kind];
      if (allowed && !allowed.includes(model)) throw new RuntimeError(`模型 ${model} 没有在运行时配置中勾选，不能作为新建会话默认`, 400, "RT_INPUT");
    }
    if (effort) {
      const option = model ? profile.models.find((m) => m.id === model) : (profile.models.find((m) => m.isDefault) ?? (kind === "pi" ? profile.models[0] : undefined));
      if (!(option?.efforts ?? []).includes(effort)) throw new RuntimeError(`该模型不支持推理强度 ${effort}`, 400, "RT_INPUT");
    }
    if (permissionMode && (!permissionOption(kind, permissionMode) || (profile.permissionOptions && !profile.permissionOptions.some((x) => x.id === permissionMode)))) throw new RuntimeError(`该 runtime 没有审批模式 ${permissionMode}`, 400, "RT_INPUT");
    return mgr.updateSettings({ defaultSessionByRuntime: { [kind]: { model, effort, permissionMode } } }, ctx.actor(c));
  }));
  /**
   * 额度余量 <3% 时发送前的提醒偏好：off = 该运行时永久不再提醒（设置里可改回）；snoozeUntil = 本周期内不再提醒，
   * 到该时间（窗口重置）自动失效。只影响浏览器里的提醒，不改变任何发送能力，所以和可选模型一样跟着控制权限走。
   */
  app.put("/api/runtime-profiles/:kind/quota-low-prompt", guard("control"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    const body = await c.req.json<{ off?: unknown; snoozeUntil?: unknown }>().catch(() => ({} as { off?: unknown; snoozeUntil?: unknown }));
    if (body.off !== undefined && typeof body.off !== "boolean") throw new RuntimeError("off 必须是布尔值", 400, "RT_INPUT");
    if (body.snoozeUntil !== undefined && body.snoozeUntil !== null && (typeof body.snoozeUntil !== "string" || !Number.isFinite(Date.parse(body.snoozeUntil)))) throw new RuntimeError("snoozeUntil 必须是时间字符串，或 null（清除）", 400, "RT_INPUT");
    const all = mgr.settings().quotaLowPromptByRuntime ?? {};
    const next = { ...(all[kind] ?? {}) };
    if (body.off !== undefined) { if (body.off) next.off = true; else delete next.off; }
    if (body.snoozeUntil !== undefined) { if (body.snoozeUntil) next.snoozeUntil = new Date(Date.parse(body.snoozeUntil as string)).toISOString(); else delete next.snoozeUntil; }
    return mgr.updateSettings({ quotaLowPromptByRuntime: { ...all, [kind]: Object.keys(next).length ? next : undefined } }, ctx.actor(c));
  }));
  /**
   * 回复里主动画图（平台表达规范）：off = 该运行时的新会话不注入规范，已启用的会话下一轮起也不再带。
   * 改变的是给模型的指引（影响会话行为），所以和默认会话配置一样跟着控制权限走。
   */
  app.put("/api/runtime-profiles/:kind/presentation-policy", guard("control"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    const body = await c.req.json<{ off?: unknown }>().catch(() => ({} as { off?: unknown }));
    if (typeof body.off !== "boolean") throw new RuntimeError("off 必须是布尔值", 400, "RT_INPUT");
    const all = mgr.settings().presentationPolicyByRuntime ?? {};
    return mgr.updateSettings({ presentationPolicyByRuntime: { ...all, [kind]: body.off ? { off: true } : undefined } }, ctx.actor(c));
  }));
  // 平台级技能目录：输入框 `/` 菜单读取。只给展示用字段，不含服务器上的目录路径与说明正文。
  // 被用户禁用的技能不出现在菜单里（与不存在一样）。
  app.get("/api/platform-skills", (c) => c.json({ skills: listPlatformSkills(undefined, mgr.platformSkillSwitches?.disabledIds()) }));
  // 技能开关：全部技能（含已禁用）+ enabled；只改启用状态，不动技能目录与它产生的数据。
  app.get("/api/platform-skills/switches", (c) => {
    c.header("Cache-Control", "private, no-store");
    return c.json(mgr.platformSkillSwitches?.get() ?? { version: 1, revision: 0, updatedAt: null, skills: listPlatformSkills().map((s) => ({ ...s, enabled: true })) });
  });
  app.put("/api/platform-skills/:id", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const switches = mgr.platformSkillSwitches;
    if (!switches) return c.json({ error: "这个实例没有开启技能开关", code: "SKILL_SWITCH_INVALID" }, 400);
    let body: { enabled?: unknown } = {};
    try { body = await c.req.json(); } catch { return c.json({ error: "请求不是合法的 JSON", code: "SKILL_SWITCH_INVALID" }, 400); }
    try { return c.json(switches.set(c.req.param("id"), body.enabled)); }
    catch (e) {
      if (e instanceof PlatformSkillSwitchError) return c.json({ error: e.message, code: e.code }, e.code === "SKILL_SWITCH_UNKNOWN" ? 404 : 400);
      throw e;
    }
  });
  app.get("/api/runtime-profiles", async (c) => {
    // 重置卡数是对外 HTTPS（最长 5s）：后台刷新，本次直接用上一份快照，不让档案列表等外网。
    void ctx.codexReset?.refreshBadge?.()?.catch(() => {});
    const profiles: Array<ReturnType<RuntimeSessionManager["profiles"]>[number] & { balances?: ProviderBalance[] }> = mgr.profiles();
    // Pi 没有订阅额度窗口：改为显示它所用模型服务的账户余额
    const pi = profiles.find((p) => p.runtimeKind === "pi");
    if (pi && ctx.providerBalances) {
      const providers = pi.models.map((m) => piProviderOf(m.id)).filter((p): p is string => !!p);
      try { const balances = await ctx.providerBalances(providers); if (balances.length) pi.balances = balances; } catch { /* 余额读不到不影响运行时列表 */ }
    }
    return c.json({ profiles, codexSelectionAvailable: true, host: mgr.store.host, upgradeChecks: mgr.upgradeChecks(), ...(ctx.codexReset ? { codexReset: ctx.codexReset.badge() } : {}) });
  });
  app.post("/api/runtime-profiles/:kind/probe", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<{ reloggedIn?: unknown }>().catch(() => ({} as { reloggedIn?: unknown }));
    return mgr.probe(kindOf(param(c, "kind")), { reloggedIn: b.reloggedIn === true });
  }));

  // 升级自检：立即重新探测并冒烟（后台跑，结果经 profiles 事件与 /api/runtime-profiles 的 upgradeChecks 回到页面）
  app.post("/api/runtime-profiles/:kind/upgrade-check", guard("control"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    if (!mgr.supportsUpgradeCheck(kind)) throw new RuntimeError(`${kind} 暂不支持升级自检`, 400, "RT_INPUT");
    void mgr.runUpgradeCheck(kind).catch(() => {});
    await new Promise((r) => setTimeout(r, 50));
    return { started: true, check: mgr.upgradeChecks()[kind] ?? null };
  }));

  /* ------------------------------ 可视化运行时安装与官方登录（仅本机 127.0.0.1） ------------------------------ */

  app.get("/api/runtime-auth/capabilities", guard("local"), (c) => {
    c.header("Cache-Control", "private, no-store");
    if (!ctx.runtimeAuth) return c.json({ available: false, isolatedCredentials: false, runtimes: {} });
    const caps = ctx.runtimeAuth.capabilities();
    return c.json({ available: true, ...caps });
  });
  app.post("/api/runtime-auth/:kind/network-check", guard("local"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    if (!ctx.runtimeAuth?.networkCheck) throw new RuntimeError("当前实例不需要网络门禁检查", 400, "RT_UNSUPPORTED");
    const body = await c.req.json<{ apiKey?: unknown }>().catch(() => ({} as { apiKey?: unknown }));
    if (body.apiKey !== undefined && typeof body.apiKey !== "string") throw new RuntimeError("网络检测 Key 格式无效", 400, "RT_INPUT");
    return ctx.runtimeAuth.networkCheck(kind, body.apiKey as string | undefined);
  }));
  app.post("/api/runtime-auth/:kind/install", guard("local"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    if (!ctx.runtimeAuth?.installComponent) throw new RuntimeError("当前实例不支持在此托管安装组件", 400, "RT_UNSUPPORTED");
    const result = await ctx.runtimeAuth.installComponent(kind);
    return { ...result, capabilities: ctx.runtimeAuth.capabilities() };
  }));
  app.post("/api/runtime-auth/:kind/start", guard("local"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    if (!ctx.runtimeAuth) throw new RuntimeError("当前实例不支持网页登录", 400, "RT_UNSUPPORTED");
    return ctx.runtimeAuth.startLogin(kind);
  }));
  app.get("/api/runtime-auth/:kind/status", guard("local"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    if (!ctx.runtimeAuth) throw new RuntimeError("当前实例不支持网页登录", 400, "RT_UNSUPPORTED");
    const flowId = c.req.query("flowId") || undefined;
    return { flow: ctx.runtimeAuth.loginStatus(kind, flowId) };
  }));
  app.post("/api/runtime-auth/:kind/submit", guard("local"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    if (!ctx.runtimeAuth) throw new RuntimeError("当前实例不支持网页登录", 400, "RT_UNSUPPORTED");
    const body = await c.req.json<{ flowId?: unknown; code?: unknown; provider?: unknown; apiKey?: unknown; modelId?: unknown }>().catch(() => ({} as Record<string, unknown>));
    if (typeof body.flowId !== "string" || !body.flowId.trim()) throw new RuntimeError("缺少登录会话编号", 400, "RT_INPUT");
    try {
      return await ctx.runtimeAuth.submitLogin(kind, body.flowId.trim(), {
        ...(typeof body.code === "string" ? { code: body.code } : {}),
        ...(typeof body.provider === "string" ? { provider: body.provider } : {}),
        ...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}),
        ...(typeof body.modelId === "string" ? { modelId: body.modelId } : {}),
      });
    } catch (error) {
      if (error instanceof RuntimeError) throw error;
      throw new RuntimeError(error instanceof Error ? error.message : "提交失败", 400, "RT_AUTH_INPUT");
    }
  }));
  app.post("/api/runtime-auth/:kind/verify", guard("local"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    if (!ctx.runtimeAuth) throw new RuntimeError("当前实例不支持网页登录", 400, "RT_UNSUPPORTED");
    const body = await c.req.json<{ flowId?: unknown }>().catch(() => ({} as { flowId?: unknown }));
    return ctx.runtimeAuth.verifyLogin(kind, typeof body.flowId === "string" ? body.flowId : undefined);
  }));
  app.post("/api/runtime-auth/:kind/cancel", guard("local"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    if (!ctx.runtimeAuth) throw new RuntimeError("当前实例不支持网页登录", 400, "RT_UNSUPPORTED");
    const body = await c.req.json<{ flowId?: unknown }>().catch(() => ({} as { flowId?: unknown }));
    return { flow: await ctx.runtimeAuth.cancelLogin(kind, typeof body.flowId === "string" ? body.flowId : undefined) };
  }));
  app.post("/api/runtime-profiles/:kind/rate-limits", guard("control"), (c) => run(c, async () => {
    const body = await c.req.json<{ automatic?: unknown }>().catch(() => ({} as { automatic?: unknown }));
    const kind = kindOf(param(c, "kind"));
    const reset = kind === "codex" ? ctx.codexReset : undefined;
    // 重置卡是对外 HTTPS（最长 5s）：后台刷新，本次直接用上一份快照，不让每分钟一次的额度刷新等外网；
    // 数值有变化时再通过 profiles 事件推给页面。
    const badge = reset?.badge();
    if (reset?.refreshBadge) {
      void reset.refreshBadge().then(() => {
        const after = reset.badge();
        if (after.availableCount !== badge?.availableCount || after.soonestExpiry !== badge?.soonestExpiry) mgr.emit("profiles", { rateLimit: true });
      }).catch(() => {});
    }
    const rateLimit = await mgr.refreshRateLimit(kind, { automatic: body.automatic === true });
    return { rateLimit: rateLimit ?? null, ...(reset && badge ? { codexReset: badge } : {}) };
  }));
  app.get("/api/runtime-profiles/:kind/settings-preview", guard("control"), (c) => run(c, async () => {
    const kind = kindOf(param(c, "kind"));
    const cwd = c.req.query("cwd") ?? "";
    const p = mgr.profile(kind);
    if (!p) throw new RuntimeError("还没检查过这个 runtime", 409, "RT_PROFILE");
    const model = c.req.query("model");
    if (model !== undefined) mgr.checkSelectableModel(kind, model);
    // Claude：按所选目录解析项目级设置（允许规则、hooks、MCP）；Codex 的项目层随 AGENTS.md 与配置文件原生加载
    const drv = mgr.drivers[kind] as { settingsSummary?: (cwd: string) => Promise<string[]> };
    const lines = kind === "claude-code" && drv.settingsSummary && cwd.startsWith("/") ? await drv.settingsSummary(cwd) : p.configSummary;
    const savedMode = mgr.settings().defaultSessionByRuntime?.[kind]?.permissionMode;
    const fallbackMode = savedMode && permissionOption(kind, savedMode) && (!p.permissionOptions || p.permissionOptions.some((x) => x.id === savedMode)) ? savedMode : defaultPermissionMode(kind);
    const mode = c.req.query("permissionMode") || fallbackMode;
    const permissions = permissionOption(kind, mode);
    if (!permissions || (p.permissionOptions && !p.permissionOptions.some((x) => x.id === mode))) throw new RuntimeError("该运行时不支持所选权限模式，请重新检查连接", 400, "RT_INPUT");
    return { lines, permissions, permissionMode: mode, workspaceRoots: mgr.workspaceRoots(kind), profileVersion: p.checkedAt };
  }));
  /** 新建会话的文件夹浏览：只列允许根之内的子目录 */
  app.get("/api/runtime-profiles/:kind/folders", guard("control"), (c) => run(c, () => mgr.browseFolders(kindOf(param(c, "kind")), c.req.query("path") || undefined)));
  /** 增量索引：在授权范围内重新列出历史（只读，不写原文件） */
  app.post("/api/runtime-profiles/:kind/history-index", guard("history"), (c) => run(c, async () => {
    kindOf(param(c, "kind"));
    const d = await mgr.directory({ limit: 1, includeHistory: true });
    return { history: d.history };
  }));

  /* ------------------------------ 目录与查看 ------------------------------ */

  app.get('/api/service-notifications', guard('history'), c => run(c, () => {
    c.header('Cache-Control', 'private, no-store');
    const inbox = ctx.serviceNotifications;
    const messages = inbox?.list(Number(c.req.query('before')), 50) ?? [];
    return { entry: inbox?.entry(), messages, hasMore: messages.length > 0 && !!inbox?.list(messages[0]!.seq, 1).length };
  }));
  // Platform jobs can publish through the trusted local entry; remote readers cannot forge notices.
  app.post('/api/service-notifications', guard('local'), c => run(c, async () => {
    if (!ctx.serviceNotifications) throw new RuntimeError('通知服务不可用', 503, 'RT_STATE');
    const raw = await c.req.text();
    if (raw.length > 12000) throw new RuntimeError('通知过大', 400, 'RT_INPUT');
    let notice;
    try { notice = ctx.serviceNotifications.publish(JSON.parse(raw)); }
    catch (error) { throw new RuntimeError((error as Error).message, 400, 'RT_INPUT'); }
    // 场景在设置里被关掉：不写入，也不算失败，调用方无需重试。
    return notice ?? c.json({ skipped: true, reason: 'scene-disabled' });
  }, 201));
  // 设置 → 通知服务：逐个场景开关。只影响之后的新通知，历史保留。
  app.get('/api/service-notifications/settings', guard('history'), c => run(c, () => {
    c.header('Cache-Control', 'private, no-store');
    if (!ctx.serviceNotifications) throw new RuntimeError('服务通知不可用', 503, 'RT_STATE');
    return ctx.serviceNotifications.settings();
  }));
  app.put('/api/service-notifications/settings/:scene', guard('control'), c => run(c, async () => {
    c.header('Cache-Control', 'private, no-store');
    if (!ctx.serviceNotifications) throw new RuntimeError('服务通知不可用', 503, 'RT_STATE');
    let body: { enabled?: unknown } = {};
    try { body = await c.req.json(); } catch { throw new RuntimeError('请求不是合法的 JSON', 400, 'RT_INPUT'); }
    try { return ctx.serviceNotifications.setScene(param(c, 'scene'), body.enabled); }
    catch (error) {
      if (error instanceof ServiceSceneError) throw new RuntimeError(error.message, error.code === 'SCENE_UNKNOWN' ? 404 : 400, error.code === 'SCENE_UNKNOWN' ? 'RT_NOT_FOUND' : 'RT_INPUT');
      throw error;
    }
  }));
  const directoryFeed = new DirectoryFeed<any>();
  const readState = new ReadState(ctx.readStateFile);
  const readStatePayload = () => {
    const readAt = readState.readAtSnapshot();
    return { turns: readState.snapshot(), ...(Object.keys(readAt).length ? { readAt } : {}) };
  };
  app.get("/api/runtime/read-state", (c) => run(c, async () => {
    c.header('Cache-Control', 'private, no-store');
    if (allowed(c, "history")) throw new RuntimeError("未授予会话读取权限", 403, "RT_FORBIDDEN");
    return readStatePayload();
  }));
  app.post("/api/runtime/read-state", (c) => run(c, async () => {
    c.header('Cache-Control', 'private, no-store');
    if (allowed(c, "history")) throw new RuntimeError("未授予会话读取权限", 403, "RT_FORBIDDEN");
    const raw = await c.req.text();
    if (raw.length > 65536) throw new RuntimeError("请求过大", 400, "RT_TOO_LARGE");
    let body: unknown; try { body = JSON.parse(raw); } catch { throw new RuntimeError("请求无效", 400, "RT_BAD_REQUEST"); }
    const b = body as { turns?: unknown; readAt?: unknown } | null;
    const prevService = readState.snapshot()[SERVICE_SESSION_ID] ?? -1;
    readState.merge(b?.turns, true, b?.readAt);
    const nextService = readState.snapshot()[SERVICE_SESSION_ID] ?? -1;
    const hasServiceReadAt = !!(b?.readAt && typeof b.readAt === 'object' && !Array.isArray(b.readAt) && typeof (b.readAt as Record<string, unknown>)[SERVICE_SESSION_ID] === 'string');
    if (nextService > prevService && !hasServiceReadAt) readState.merge(undefined, true, { [SERVICE_SESSION_ID]: new Date().toISOString() });
    return readStatePayload();
  }));
  const readDirectory = async (c: Context, q: Record<string, string>) => {
    const pub = ctx.isPublic(c);
    const canHistory = !allowed(c, "history");
    if (pub && !canHistory) {
      // 对外入口没开查看：外部会话不出现
      return { entries: [], total: 0, history: {}, restricted: "对外入口未启用外部会话查看" };
    }
    const directory = await mgr.directory({
      ...(q["source"] ? { source: q["source"] } : {}), ...(q["status"] ? { status: q["status"] } : {}), ...(q["q"] ? { q: q["q"] } : {}),
      ...(q["runtime"] ? { runtime: q["runtime"] } : {}), ...(q["cursor"] ? { cursor: q["cursor"] } : {}), ...(q["archived"] ? { archived: q["archived"] } : {}),
      limit: Number(q["limit"] ?? 50)
    }, [], new Map(ctx.rooms?.list().map((room) => [room.roomId, room.workspace]))).then(withDeploy).then((d) => {
      // 成员会话的标题是建群时的样子；列表上的群名称以群当前的标题为准（建群后可以改名）。
      // 同时合并群聊成员未结束的投递状态（queued / dispatching / running），避免 sendTurn 核对期间列表仍显示已完成。
      const titles = new Map((ctx.rooms?.list() ?? []).map((room) => [room.roomId, room.title]));
      const deliveries = ctx.rooms?.activeDeliveries() ?? new Map<string, "running" | "dispatching" | "queued">();
      return titles.size || deliveries.size ? {
        ...d,
        entries: d.entries.map((e) => {
          const roomTitle = e.roomRef ? titles.get(e.roomRef.roomId) : undefined;
          const roomDelivery = e.roomRef ? deliveries.get(e.id) : undefined;
          if (!roomTitle && !roomDelivery) return e;
          return { ...e, ...(roomTitle ? { roomTitle } : {}), ...(roomDelivery ? { roomDelivery } : {}) };
        })
      } : d;
    });
    // 时钟上的预约计数：与预约弹窗同一口径（未归档、按每条会话的读取权限过滤），不随列表的搜索 / 运行筛选变化
    const scheduledCount = canHistory ? mgr.scheduledMessages().filter((m) => !canRead(c, m.platformSessionId)).length : 0;
    // 列表底部那三行弱化文字（每个 runtime 的额度 / 余额）搭目录这一次读带回去：
    // 列表首屏不多发请求，余额只用服务端缓存，不在这里向服务商读取。
    const service = ctx.serviceNotifications?.entry();
    const includeService = service && q['archived'] !== 'only'
      && (!q['source'] || q['source'] === 'chat') && !q['runtime'] && !q['status']
      && (!q['q'] || `${service.title} ${service.preview}`.toLowerCase().includes(q['q'].toLowerCase()));
    const withSchedule = { ...directory, ...(includeService ? { entries: q["cursor"] ? directory.entries : [...directory.entries, service], total: directory.total + 1 } : {}), scheduledCount, runtimes: runtimeSummary() };
    return withSchedule;
  };
  /** 每个 runtime 一句摘要：额度窗口与 Pi 模型服务的余额（同会话详情里的口径） */
  const runtimeSummary = () => {
    const profiles = mgr.profiles();
    const pi = profiles.find((p) => p.runtimeKind === "pi");
    const providers = pi ? [...new Set(pi.models.map((m) => piProviderOf(m.id)).filter((p): p is string => !!p))] : [];
    const balances = providers.length && ctx.cachedBalances ? ctx.cachedBalances(providers) : [];
    return profiles.map((p) => {
      const rl = p.rateLimit;
      return {
        runtimeKind: p.runtimeKind, state: p.state,
        ...(rl && rl.available && rl.windows?.length
          ? { rateLimit: { windows: (p.runtimeKind === "qodercn" ? orderQoderCnWindows(rl.windows) : rl.windows).map((w) => ({ label: w.label, ...(w.group ? { group: w.group } : {}), usedPercent: w.usedPercent ?? null, resetsAt: w.resetsAt ?? null })), sampledAt: rl.sampledAt ?? null, stale: !!rl.stale } }
          : {}),
        ...(p.runtimeKind === "pi" && balances.length ? { balances } : {})
      };
    });
  };
  const withCacheAccess = (c: Context, q: Record<string, string>, withSchedule: any) => {
    if (withSchedule.restricted) return withSchedule;
    const directory = withSchedule;
    if (q['cacheAccess'] !== '1') return withSchedule;
    c.header('Cache-Control','private, no-store');
    if(ctx.stillAuthenticated && !ctx.stillAuthenticated(c))throw new RuntimeError('请重新登录',401,'SYNC_AUTH');
    if(allowed(c,'history'))throw new RuntimeError('查看权限已变化',403,'RT_FORBIDDEN');
    return {...withSchedule,cacheAccess:{schema:1,partition:ctx.authPartition?.(c)??null,resources:[
      ...directory.entries.filter((e:any)=>e.id!==SERVICE_SESSION_ID && e.href===`#/rt/${e.id}`).map((e:any)=>({kind:'rt',id:e.id})),
      ...(ctx.rooms?.list()??[]).map(room=>({kind:'room',id:room.roomId}))
    ]}};
  };
  app.get("/api/session-directory", (c) => run(c, async () => {
    const q = c.req.query();
    const dir = await readDirectory(c, q);
    // Codex reset 小结跟着目录一起下发：会话列表底部的额度方框直接画，不再单独请求
    return withCacheAccess(c, q, ctx.codexReset ? { ...dir, codexReset: ctx.codexReset.badge() } : dir);
  }));
  // The list as a numbered change feed: a client holding a cursor receives only what changed.
  app.get("/api/session-directory/feed", (c) => run(c, async () => {
    const q = { source: "chat", limit: "200", ...(c.req.query()["cacheAccess"] ? { cacheAccess: c.req.query()["cacheAccess"]! } : {}) };
    const full = withCacheAccess(c, q, await readDirectory(c, q)) as any;
    c.header('Cache-Control', 'private, no-store');
    // Restricted or paged lists have no stable ordering to follow: hand back the plain directory.
    // Codex reset 小结也带上：走增量 feed 的客户端（复用游标）同样能画右上角的小标
    const reset = ctx.codexReset ? { codexReset: ctx.codexReset.badge() } : {};
    if (full.restricted || full.nextCursor) return { protocolVersion: 1, mode: 'snapshot', plain: { ...full, ...reset } };
    const { entries, cacheAccess, ...meta } = full;
    return { ...directoryFeed.read(c.req.query()["cursor"], entries), meta: { ...meta, ...reset }, ...(cacheAccess ? { cacheAccess } : {}) };
  }));

  app.get("/api/runtime-usage", (c) => {
    const why = allowed(c, "history");
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    const days = Math.min(90, Math.max(1, Number(c.req.query("days") ?? "14") || 14));
    let tz = c.req.query("tz") ?? "UTC";
    try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { tz = "UTC"; }
    return c.json(mgr.usageSummary({ days, timeZone: tz }));
  });

  app.get('/api/runtime-sessions/:id/restore', (c) => run(c, async () => {
    c.header('Cache-Control','private, no-store');
    const id=param(c,'id');
    const check=()=>{
      if(ctx.stillAuthenticated&&!ctx.stillAuthenticated(c))throw new RuntimeError('请重新登录',401,'SYNC_AUTH');
      if(canRead(c,id))throw new RuntimeError('查看权限已变化',403,'RT_FORBIDDEN');
    };
    check();await mgr.view(id, { includeUsage: false });check();
    if(c.req.query('targetCursor')!==undefined)throw new RuntimeError('首次恢复不接受追页终点，请使用同步接口',400,'RESTORE_INPUT');
    const result=await sessionRestore({
      resource:{kind:'rt',id},partition:ctx.authPartition?.(c)??null,
      candidatePartition:c.req.query('candidatePartition'),cursor:c.req.query('cursor'),window:syncWindow(c.req.query(),'rt'),
      ...(ctx.sync?{sync:{enabled:ctx.sync.enabled,journal:ctx.sync.journal,source:ctx.sync.sources.source(id)}}:{})
    });
    check();await mgr.view(id, { includeUsage: false });check();return result;
  }));
  app.get('/api/runtime-sessions/:id/sync', (c) => run(c, async () => {
    c.header('Cache-Control','private, no-store');
    const id=param(c,'id');
    if(canRead(c,id))throw new RuntimeError('查看权限已变化',403,'RT_FORBIDDEN');
    if(!ctx.sync?.enabled)throw new RuntimeError('增量同步已关闭',503,'SYNC_DISABLED');
    await mgr.view(id, { includeUsage: false });
    const result=await ctx.sync.journal.sync({kind:'rt',id},ctx.sync.sources.source(id),syncWindow(c.req.query(),'rt'),c.req.query('cursor'),c.req.query('targetCursor'),c.req.query('resume')==='1');
    if(ctx.stillAuthenticated && !ctx.stillAuthenticated(c))throw new RuntimeError('请重新登录',401,'SYNC_AUTH');
    if(canRead(c,id))throw new RuntimeError('查看权限已变化',403,'RT_FORBIDDEN');
    return result;
  }));
  for (const endpoint of ['cache-access', 'bootstrap']) app.get(`/api/runtime-sessions/:id/${endpoint}`, (c) => {
    c.header('Cache-Control', 'private, no-store');
    const id = param(c, 'id'), why = canRead(c, id);
    if (why) return c.json({ error: why, code: 'RT_FORBIDDEN' }, 403);
    return run(c, async () => {
      await mgr.view(id, { includeUsage: false });
      if(ctx.stillAuthenticated && !ctx.stillAuthenticated(c))throw new RuntimeError('请重新登录',401,'SYNC_AUTH');
      if (canRead(c, id)) throw new RuntimeError('查看权限已变化', 403, 'RT_FORBIDDEN');
      return { schema: 1, resource: { kind: 'rt', id }, partition: ctx.authPartition?.(c) ?? null,
        ...(endpoint === 'bootstrap' ? { display: { allowed: true }, control: { requiresLatestState: true }, incremental: { supported: !!ctx.sync?.enabled, protocolVersion: 1 } } : {}) };
    });
  });
  app.get("/api/runtime-scheduled-messages", guard("history"), c => run(c, () => {
    c.header("Cache-Control", "private, no-store");
    return { messages: mgr.scheduledMessages().filter(m => !canRead(c, m.platformSessionId)) };
  }));
  app.get("/api/runtime-sessions/:id", (c) => {
    const why = canRead(c, param(c, "id"));
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    return run(c, async () => {
      const v: Awaited<ReturnType<RuntimeSessionManager["view"]>> & { balances?: ProviderBalance[] } = await mgr.view(param(c, "id"), { includeUsage: c.req.query("detail") !== "summary" });
      // Pi 会话：显示这次所用模型服务的账户余额
      const provider = v.session.runtimeKind === "pi" ? piProviderOf(v.session.effectiveModel || v.session.requestedModel || mgr.profile("pi")?.models.find((m) => m.isDefault)?.id) : undefined;
      if (provider && ctx.providerBalances) {
        try { const balances = await ctx.providerBalances([provider]); if (balances.length) v.balances = balances; } catch { /* 余额读不到不影响会话画面 */ }
      }
      return v;
    });
  });
  app.get('/api/runtime-sessions/:id/memory-fact-decisions',c=>{
    c.header('Cache-Control','private, no-store');const id=param(c,'id'),why=canRead(c,id);if(why)return c.json({error:why,code:'RT_FORBIDDEN'},403);
    return run(c,async()=>{
      let query;try{query=factAuditQuery(new URL(c.req.url).searchParams);}catch{throw new RuntimeError('无效校验查询',400,'RT_INPUT');}
      const binding=mgr.store.binding(id),empty={version:1,sourceId:'',ledgerIdentity:'',items:[],hasMore:false,nextCursor:null,supported:false,health:'unsupported'};
      if(!binding){await mgr.view(id);return empty;}if(binding.runtimeKind!=='pi'||binding.hostId!==mgr.store.host.hostId||!ctx.factAudit)return empty;
      let page;try{page=await ctx.factAudit(binding.workspace,id,query,c.req.raw.signal);}catch{throw new RuntimeError('校验记录暂时无法读取',503,'MEMORY_UNAVAILABLE');}
      if(ctx.stillAuthenticated&&!ctx.stillAuthenticated(c))throw new RuntimeError('请重新登录',401,'SYNC_AUTH');if(canRead(c,id))throw new RuntimeError('查看权限已变化',403,'RT_FORBIDDEN');
      const latest=mgr.store.binding(id);if(!latest||latest.workspace!==binding.workspace||latest.nativeSessionId!==binding.nativeSessionId||latest.runtimeKind!==binding.runtimeKind||latest.hostId!==binding.hostId)throw new RuntimeError('会话已变化，请刷新',409,'RT_CONFLICT');return page;
    });
  });
  app.get("/api/runtime-sessions/:id/usage", (c) => {
    const id = param(c, "id"), why = canRead(c, id);
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    return run(c, async () => {
      const view = await mgr.view(id);
      if (ctx.stillAuthenticated && !ctx.stillAuthenticated(c)) throw new RuntimeError("请重新登录", 401, "SYNC_AUTH");
      if (canRead(c, id)) throw new RuntimeError("查看权限已变化", 403, "RT_FORBIDDEN");
      return view.usage;
    });
  });
  /* ------------------------------ 会话里提到的图片 / HTML ------------------------------ */

  /** 会话工作目录：受管会话与授权历史都从会话画面取 */
  const sessionWorkspace = async (id: string): Promise<string | undefined> => (await mgr.view(id)).session.workspace;
  /** 批量检查路径：只返回本会话工作目录之内、真实存在的图片 / HTML（页面据此决定显示哪些预览卡片） */
  for (const endpoint of ["file-preview", "file-content"]) app.get(`/api/runtime-sessions/:id/${endpoint}`, guard("history"), async c => {
    try {
      const session = (await mgr.view(param(c, "id"))).session;
      if (session.hostId !== mgr.store.host.hostId) throw new RuntimeError("文件所在运行主机不可用", 409, "FILE_HOST_UNAVAILABLE");
      if (session.sourceMode === "external-discovered" && !mgr.settings().history[session.runtimeKind].enabled) throw new RuntimeError("历史来源已停用", 403, "RT_FORBIDDEN");
      const references = mgr.store.binding(session.platformSessionId) ? temporaryFileReferences(mgr.store.events(session.platformSessionId)) : [];
      return serveFilePreview(c, { workspace: session.workspace, roots: mgr.workspaceRoots(session.runtimeKind), referencedFiles: references }, endpoint === "file-content");
    } catch(e) { if(e instanceof RuntimeError) return c.json({error:e.message,code:e.code},e.status); return c.json({error:"会话不可用"},404); }
  });
  /** 消息里的文件引用渲染前预检：判断规则与上面点开读取完全一致（定位 + 授权），不读正文；读不到的引用前端不做成可点胶囊 */
  app.get("/api/runtime-sessions/:id/file-check", guard("history"), async c => {
    c.header("Cache-Control", "private, no-store");
    try {
      const session = (await mgr.view(param(c, "id"))).session;
      if (session.hostId !== mgr.store.host.hostId) throw new RuntimeError("文件所在运行主机不可用", 409, "FILE_HOST_UNAVAILABLE");
      if (session.sourceMode === "external-discovered" && !mgr.settings().history[session.runtimeKind].enabled) throw new RuntimeError("历史来源已停用", 403, "RT_FORBIDDEN");
      const references = mgr.store.binding(session.platformSessionId) ? temporaryFileReferences(mgr.store.events(session.platformSessionId)) : [];
      return c.json(await checkPreviewFiles({ workspace: session.workspace, roots: mgr.workspaceRoots(session.runtimeKind), referencedFiles: references }, c.req.queries("ref") ?? []));
    } catch(e) { if(e instanceof RuntimeError) return c.json({error:e.message,code:e.code},e.status); return c.json({error:"会话不可用"},404); }
  });
  app.get("/api/runtime-sessions/:id/files/stat", (c) => {
    const why = canRead(c, param(c, "id"));
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    return run(c, async () => {
      const ws = await sessionWorkspace(param(c, "id"));
      const paths = [...new Set(c.req.queries("path") ?? [])].slice(0, 30);
      return { files: paths.map((p) => { const f = resolveSessionFile(ws, p); return f.ok ? { path: p, ok: true, rel: f.rel, kind: f.kind, size: f.size, mtime: f.mtime, absPath: f.real } : { path: p, ok: false, reason: f.reason }; }) };
    });
  });
  app.get("/api/runtime-sessions/:id/files/raw", async (c) => {
    const why = canRead(c, param(c, "id"));
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    let ws: string | undefined;
    try { ws = await sessionWorkspace(param(c, "id")); }
    catch (e) { return c.json({ error: (e as Error).message, code: "RT_NOT_FOUND" }, 404); }
    const f = resolveSessionFile(ws, c.req.query("path") ?? "");
    if (!f.ok) return c.json({ error: f.reason, code: "RT_FILE" }, 404);
    const sandboxed = f.kind === "html" || f.mediaType.startsWith("image/svg");
    const size = f.kind === "image" ? imageSizeParam(c.req.query("size")) : undefined;
    if (size) {
      const key = `${f.real}|${f.size}|${f.mtime}`, etag = imageEtag(size, key);
      if (c.req.header("if-none-match") === etag) return c.body(null, 304, { etag, "cache-control": IMAGE_REVALIDATE, "x-content-type-options": "nosniff" });
      const out = await compressImage(key, f.mediaType, size, () => readFileSync(f.real));
      return c.body(new Uint8Array(out.bytes), 200, {
        ...compressedImageHeaders(out), etag, "content-type": out.mimeType, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": IMAGE_REVALIDATE,
        "content-disposition": "inline", ...(sandboxed ? { "content-security-policy": SESSION_FILE_CSP } : {})
      });
    }
    return c.body(new Uint8Array(readFileSync(f.real)), 200, {
      "content-type": f.mediaType, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-cache",
      "content-disposition": "inline", ...(sandboxed ? { "content-security-policy": SESSION_FILE_CSP } : {})
    });
  });
  /**
   * HTML 交互预览：路径形式的地址，页面里相对引用的同目录资源（js / css / 图片 / 字体…）能按原样解析。
   * HTML 带交互沙箱 CSP（可执行脚本，不给同源权限）；其余资源同样只读工作目录之内。
   */
  app.get("/api/runtime-sessions/:id/files/view/*", async (c) => {
    const id = param(c, "id");
    const why = canRead(c, id);
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    const prefix = `/api/runtime-sessions/${encodeURIComponent(id)}/files/view/`;
    const pathname = new URL(c.req.url).pathname;
    if (!pathname.startsWith(prefix)) return c.json({ error: "路径无效", code: "RT_FILE" }, 404);
    let rel: string;
    try { rel = pathname.slice(prefix.length).split("/").map(decodeURIComponent).join("/"); }
    catch { return c.json({ error: "路径无效", code: "RT_FILE" }, 404); }
    let ws: string | undefined;
    try { ws = await sessionWorkspace(id); }
    catch (e) { return c.json({ error: (e as Error).message, code: "RT_NOT_FOUND" }, 404); }
    const f = resolveSessionAsset(ws, rel);
    if (!f.ok) return c.json({ error: f.reason, code: "RT_FILE" }, 404);
    const csp = f.kind === "html" ? SESSION_HTML_INTERACTIVE_CSP : f.mediaType.startsWith("image/svg") ? SESSION_FILE_CSP : undefined;
    // HTML：把同目录的脚本、样式与图片内联进去（沙箱页面再请求时不带登录 Cookie，对外域名上会被拦）
    const body = f.kind === "html" ? new TextEncoder().encode(inlineHtmlAssets(readFileSync(f.real, "utf8"), ws!, f.rel)) : new Uint8Array(readFileSync(f.real));
    return c.body(body, 200, {
      "content-type": f.mediaType, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-cache",
      ...(csp ? { "content-security-policy": csp } : {})
    });
  });

  /**
   * HTML 缩略图（消息里文件引用的一帧预览）：内联同目录的样式与图片、去掉脚本，用静态沙箱 CSP 下发。
   * 这一层只给「看起来像截图」的静态快照，不执行页面脚本、不向外请求；点开才走上面的交互预览。
   */
  app.get("/api/runtime-sessions/:id/files/thumb", guard("history"), async (c) => {
    let file: Awaited<ReturnType<typeof readPreviewFile>> | undefined;
    try {
      const session = (await mgr.view(param(c, "id"))).session;
      if (session.hostId !== mgr.store.host.hostId) throw new RuntimeError("文件所在运行主机不可用", 409, "FILE_HOST_UNAVAILABLE");
      if (session.sourceMode === "external-discovered" && !mgr.settings().history[session.runtimeKind].enabled) throw new RuntimeError("历史来源已停用", 403, "RT_FORBIDDEN");
      const references = mgr.store.binding(session.platformSessionId) ? temporaryFileReferences(mgr.store.events(session.platformSessionId)) : [];
      file = await readPreviewFile({ workspace: session.workspace, roots: mgr.workspaceRoots(session.runtimeKind), referencedFiles: references }, c.req.query("path") || "", c.req.queries("hint") ?? []);
      if (!/\.html?$/i.test(file.meta.path)) throw new RuntimeError("缩略预览只支持 HTML", 400, "FILE_UNSUPPORTED");
      const root = await workspaceLocation(session.workspace);
      const rel = relative(root, file.meta.path).split(sep).join("/");
      const bytes = await file.content(0, Math.max(0, file.meta.size) - 1);
      const html = staticHtmlForThumb(bytes.toString("utf8"), root, rel.startsWith("..") ? file.meta.name : rel);
      return c.body(new TextEncoder().encode(html), 200, {
        "Cache-Control": "private, no-cache", "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": SESSION_FILE_CSP, "Referrer-Policy": "no-referrer", "X-Frame-Options": "SAMEORIGIN"
      });
    } catch (e) {
      if (e instanceof RuntimeError || e instanceof FilePreviewError) return c.json({ error: e.message, code: e.code }, e.status);
      return c.json({ error: "缩略预览不可用", code: "FILE_UNAVAILABLE" }, 404);
    } finally { await file?.close(); }
  });

  /** 在本机的访达里显示（只显示、不打开）；只接受本机入口的 POST */
  app.post("/api/runtime-sessions/:id/files/reveal", guard("local"), (c) => run(c, async () => {
    const b = await c.req.json<{ path?: unknown }>().catch(() => ({} as { path?: unknown }));
    const f = resolveSessionFile(await sessionWorkspace(param(c, "id")), typeof b.path === "string" ? b.path : "");
    if (!f.ok) throw new RuntimeError(f.reason, 404, "RT_FILE");
    await (ctx.revealFile ?? revealInFileManager)(f.real);
    return { ok: true };
  }));

  app.get("/api/runtime-sessions/:id/images/:seq", async (c) => {
    const id = param(c, "id");
    const why = canRead(c, id);
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    const seq = Number(param(c, "seq"));
    if (!Number.isFinite(seq) || seq <= 0) return c.json({ error: "图片不存在" }, 404);
    try {
      const view = await mgr.view(id);
      const page = await mgr.messages(id, { before: seq + 1, limit: 200 });
      const event = page.events.find(e => e.seq === seq && e.kind === "image");
      if (view.session.runtimeKind !== "codex" || !event?.image?.path || event.image.status !== "completed") throw new RuntimeError("图片不存在", 404, "RT_NOT_FOUND");
      // 路径只能来自已授权会话的事件，且必须属于该原生会话的生成图片目录。
      const home = await realpath(process.env["CODEX_HOME"] || join(homedir(), ".codex"));
      const root = join(home, "generated_images", view.session.nativeSessionId!);
      const file = await realpath(event.image.path);
      if (!file.startsWith(root + sep)) throw new RuntimeError("图片不在该会话的生成目录内", 403, "RT_FORBIDDEN");
      const info = await stat(file);
      if (!info.isFile() || info.size > 25 * 1024 * 1024) throw new RuntimeError("图片无法读取", 404, "RT_NOT_FOUND");
      const size = imageSizeParam(c.req.query("size"));
      const key = `${file}|${info.size}|${info.mtimeMs}`, etag = size ? imageEtag(size, key) : "";
      const cacheHeaders: Record<string, string> = size ? { "Cache-Control": IMAGE_REVALIDATE, ETag: etag } : { "Cache-Control": "private, no-store" };
      if (size && c.req.header("if-none-match") === etag) return c.body(null, 304, { ...cacheHeaders, "X-Content-Type-Options": "nosniff" });
      const bytes = await readFile(file);
      if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new RuntimeError("图片格式不支持", 404, "RT_NOT_FOUND");
      const out = size ? await compressImage(key, "image/png", size, () => bytes) : undefined;
      return c.body(new Uint8Array(out?.bytes ?? bytes), 200, { ...(out ? compressedImageHeaders(out) : {}), "Content-Type": out?.mimeType ?? "image/png", ...cacheHeaders, "X-Content-Type-Options": "nosniff" });
    } catch (e) {
      if (e instanceof RuntimeError) return c.json({ error: e.message, code: e.code }, e.status);
      return c.json({ error: "图片文件不可用", code: "RT_NOT_FOUND" }, 404);
    }
  });

  app.get("/api/runtime-sessions/:id/image-index", (c) => {
    const why = canRead(c, param(c, "id"));
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    c.header("Cache-Control", "private, no-store");
    return run(c, async () => {
      const id = param(c, "id"), index = await mgr.imageIndex(id);
      // 消息里写到但读不到的图（文件已删、在别的会话目录里、越出授权范围）不进图库：判断规则与点开读取（file-content）完全一致
      let scope: Parameters<typeof checkPreviewFile>[0];
      try {
        const session = (await mgr.view(id)).session;
        if (session.hostId !== mgr.store.host.hostId) return { ...index, items: index.items.filter(item => item.kind !== "file") };
        scope = { workspace: session.workspace, roots: mgr.workspaceRoots(session.runtimeKind), referencedFiles: mgr.store.binding(session.platformSessionId) ? temporaryFileReferences(mgr.store.events(session.platformSessionId)) : [] };
      } catch { return index; }
      const readable = await Promise.all(index.items.map(item => item.kind !== "file" || !item.path ? true : checkPreviewFile(scope, item.path, item.hints ?? []).then(r => r.ok)));
      return { ...index, items: index.items.filter((_, i) => readable[i]) };
    });
  });

  app.get("/api/runtime-sessions/:id/message-index", (c) => {
    const why = canRead(c, param(c, "id"));
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    c.header("Cache-Control", "private, no-store");
    const id = param(c, "id");
    if (c.req.query("files") !== "1") return run(c, () => mgr.messageIndex(id));
    // 轮次目录展开时才带每轮的文件：只留点得开的，并补上可读名称（核对规则与 file-check / file-preview 一致）
    return run(c, async () => {
      const index = await mgr.messageIndex(id, { files: true });
      const session = (await mgr.view(id)).session;
      const readable = !allowed(c, "history") && session.hostId === mgr.store.host.hostId && !(session.sourceMode === "external-discovered" && !mgr.settings().history[session.runtimeKind].enabled);
      if (!readable) return { ...index, items: index.items.map(({ files: _files, ...item }) => item) };
      const references = mgr.store.binding(session.platformSessionId) ? temporaryFileReferences(mgr.store.events(session.platformSessionId)) : [];
      const items = await resolveRoundFiles({ workspace: session.workspace, roots: mgr.workspaceRoots(session.runtimeKind), referencedFiles: references }, index.items);
      if (ctx.stillAuthenticated && !ctx.stillAuthenticated(c)) throw new RuntimeError("请重新登录", 401, "SYNC_AUTH");
      if (canRead(c, id)) throw new RuntimeError("查看权限已变化", 403, "RT_FORBIDDEN");
      return { ...index, items };
    });
  });

  /** 会话里用到的联网搜索 / 网页抓取记录（所有 runtime；从工具调用事件里挑出） */
  app.get("/api/runtime-sessions/:id/web-activity", (c) => {
    const why = canRead(c, param(c, "id"));
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    c.header("Cache-Control", "private, no-store");
    return run(c, () => mgr.webActivity(param(c, "id")));
  });

  /** 平台首轮注入的正文（目前只有公共记忆）：侧栏记忆卡片点开可查看当时实际注入的内容 */
  app.get("/api/runtime-sessions/:id/injections", (c) => {
    const why = canRead(c, param(c, "id"));
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    c.header("Cache-Control", "private, no-store");
    return run(c, async () => {
      const page = await mgr.injections(param(c, "id"));
      // 查阅记录里的条目编号 → 当时能对上的条目（已删除 / 改编号的对不上就不给，界面只显示编号）
      const entries: Record<string, { id: string; text: string; scope: string }> = {};
      if (ctx.publicMemoryEntry) for (const l of page.lookups) for (const op of l.ops) for (const prefix of op.ids) {
        if (prefix in entries) continue;
        try { const hit = ctx.publicMemoryEntry(prefix); if (hit) entries[prefix] = hit; } catch { /* 对不上就只显示编号 */ }
      }
      return { ...page, entries };
    });
  });

  const formatA2uiSurface = (surface: A2uiSurfaceState, archived: boolean) => ({
    ...surface,
    archived,
    ...(surface.catalogId === COMPOUND_CATALOG && surface.status === 'active' ? { values: surface.dataModel } : {}),
  });

  app.get('/api/runtime-sessions/:id/a2ui', (c) => {
    const why = canRead(c, param(c, 'id'));
    if (why) return c.json({ error: why }, 403);
    return run(c, () => {
      c.header('Cache-Control', 'private, no-store');
      const id = param(c, 'id'), binding = mgr.store.binding(id), archived = !!binding?.archived;
      const surfaces = [...projectA2uiSurfaces(mgr.store.events(id)).values()].map(s => formatA2uiSurface(s, archived));
      return {
        protocolVersion: A2UI_PROTOCOL_VERSION,
        supportedCatalogIds: [...SUPPORTED_CATALOG_IDS],
        archived,
        surfaces,
      };
    });
  });

  app.get('/api/runtime-sessions/:id/a2ui/:surface', (c) => {
    const why = canRead(c, param(c, 'id'));
    if (why) return c.json({error: why}, 403);
    return run(c, () => {
      c.header('Cache-Control', 'private, no-store');
      const id = param(c, 'id'), binding = mgr.store.binding(id), archived = !!binding?.archived;
      const surface = projectA2uiSurfaces(mgr.store.events(id)).get(param(c, 'surface'));
      if (!surface) throw new RuntimeError('Surface 不存在', 404, 'RT_INPUT');
      return formatA2uiSurface(surface, archived);
    });
  });
  app.get("/api/runtime-sessions/:id/messages", (c) => {
    const why = canRead(c, param(c, "id"));
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    const n = (k: string) => { const v = c.req.query(k); return v === undefined || v === "" ? undefined : Number(v); };
    return run(c, () => mgr.messages(param(c, "id"), {
      ...(n("before") !== undefined ? { before: n("before")! } : {}), ...(n("after") !== undefined ? { after: n("after")! } : {}),
      ...(n("limit") !== undefined ? { limit: n("limit")! } : {}), ...(c.req.query("kind") ? { kind: c.req.query("kind")! } : {})
    }));
  });

  /**
   * 断线续传：先补 after 之后的事件，再推送新事件；始终绑定目标会话 ID。
   * 同一条流也带目录、profile 与审批的变化通知（页面据此局部刷新）。
   */
  app.get("/api/runtime/stream", (c) => run(c, async () => {
    const id = c.req.query("session") ?? "";
    const watch: Array<{kind:'rt'|'room';id:string}> = [];
    if(c.req.query('watch')) {
      let parsed:unknown;try{parsed=JSON.parse(c.req.query('watch')!);}catch{throw new RuntimeError('非法订阅',400,'RT_INPUT');}
      if(!Array.isArray(parsed)||parsed.length>12)throw new RuntimeError('订阅最多 12 个会话',400,'RT_INPUT');
      for(const resource of parsed) {
        if(!resource||!['rt','room'].includes(resource.kind)||typeof resource.id!=='string'||resource.id.length>200)throw new RuntimeError('非法订阅',400,'RT_INPUT');
        if(canRead(c,resource.id))throw new RuntimeError('查看权限已变化',403,'RT_FORBIDDEN');
        if(resource.kind==='rt')await mgr.view(resource.id);else {if(!ctx.rooms)throw new RuntimeError('群聊不存在',404,'RT_NOT_FOUND');ctx.rooms.view(resource.id);}
        watch.push(resource);
      }
      if(ctx.stillAuthenticated&&!ctx.stillAuthenticated(c))throw new RuntimeError('请重新登录',401,'SYNC_AUTH');
    }
    if (id || c.req.query("comparison") || c.req.query("room")) { const why = canRead(c, id); if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403); }
    const roomId = c.req.query("room") ?? "";
    if (roomId) { try { ctx.rooms?.view(roomId); } catch { return c.json({ error: "群聊不存在", code: "RT_NOT_FOUND" }, 404); } }
    const noticesOnly=!!ctx.sync?.enabled&&c.req.query("sync")==="1";
    // app=1：同一条流也承载页面级通知（待办、余额、资源），页面不必再开 /api/stream。
    const appUpdates = c.req.query("app")==="1" ? ctx.appUpdates : undefined;
    const after = Number(c.req.query("after") ?? "0") || 0;
    return streamSSE(c, async (stream) => {
      let last = after;
      const lifetime=streamLifetime(stream,ctx.shutdown),finishStream=lifetime.finish;
      const send = (event: string, data: unknown) => {
        if(ctx.stillAuthenticated&&!ctx.stillAuthenticated(c)) {finishStream();void stream.close();return;}
        void stream.writeSSE({ event, data: JSON.stringify(data) });
      };
      const hint=(kind:'rt'|'room',resourceId:string)=>{
        if(watch.some(r=>r.kind===kind&&r.id===resourceId)&&!canRead(c,resourceId))send('sync-notice',{resource:{kind,id:resourceId},...(ctx.sync?.enabled?{noticeCoverage:ctx.sync.journal.noticeCoverage()}:{})});
      };
      if (id && mgr.store.binding(id) && !noticesOnly) {
        const backlog = await mgr.messages(id, { after, limit: 200 }).catch(() => null);
        for (const e of backlog?.events ?? []) { send("event", e); last = Math.max(last, e.seq); }
        if (backlog && backlog.events.length === 200) send("gap", { after: last });
      }
      // 对比页：订阅一组通道的事件（带会话 ID），用来实时显示各列的回复
      const groupId = c.req.query("comparison") ?? "";
      const laneIds = (): Set<string> => new Set((mgr.store.comparison(groupId)?.lanes ?? []).map((l) => l.platformSessionId).filter((x): x is string => !!x));
      let lanes = groupId ? laneIds() : new Set<string>();
      const onEvent = (u: { platformSessionId: string; event: { seq: number } }) => {
        hint('rt',u.platformSessionId);
        if (u.platformSessionId === id) send(noticesOnly?"sync-notice":"event", noticesOnly?{seq:u.event.seq}:u.event);
        if (lanes.has(u.platformSessionId)) send("lane-event", { platformSessionId: u.platformSessionId, event: u.event });
      };
      const onComparison = (u: { groupId: string }) => { if (u.groupId === groupId) { lanes = laneIds(); send("comparison", { groupId }); } };
      const onSession = (u: { platformSessionId: string }) => {hint('rt',u.platformSessionId);send("session", { id: u.platformSessionId, current: u.platformSessionId === id });};
      const onDir = (update?: { archiveChanged?: boolean }) => send("directory", update?.archiveChanged ? { archiveChanged: true } : {});
      const onProfiles = (update: { rateLimit?: boolean } = {}) => send("profiles", update);
      const onApprovals = () => send("approvals", { pending: mgr.pendingApprovals().length });
      const onRoom = (u: { roomId: string; type: string }) => {hint('room',u.roomId);if (u.roomId === roomId) send(u.type, { roomId });};
      // 与 /api/stream 的 update 同义：只转发 kind/sessionId，不带待办正文。
      const onAppUpdate = (u: { kind: string; sessionId?: string }) => send("update", { kind: u.kind, ...(u.sessionId ? { sessionId: u.sessionId } : {}) });
      const offAppUpdates = appUpdates ? appUpdates(onAppUpdate) : undefined;
      mgr.on("room", onRoom);
      mgr.on("comparison", onComparison);
      mgr.on("event", onEvent); mgr.on("session", onSession); mgr.on("directory", onDir); mgr.on("profiles", onProfiles); mgr.on("approvals", onApprovals);
      // All addressed listeners are installed before this barrier is issued.
      send("ready", { session: id || null, after: last,...(watch.length&&ctx.sync?.enabled?{noticeCoverage:ctx.sync.journal.noticeCoverage()}:{}) });
      const keepalive = setInterval(() => send("ping", {}), 15_000);
      await lifetime.done;
      clearInterval(keepalive);
      await announceHandoff(stream, ctx.shutdown);
      mgr.off("room", onRoom);
      mgr.off("comparison", onComparison);
      mgr.off("event", onEvent); mgr.off("session", onSession); mgr.off("directory", onDir); mgr.off("profiles", onProfiles); mgr.off("approvals", onApprovals);
      offAppUpdates?.();
    });
  }));

  /* ------------------------------ 控制 ------------------------------ */

  const readCodexChoice = (raw: unknown): CodexChoice | undefined => {
    if (raw === undefined) return;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const { mode, model, effort, revision } = raw as Record<string, unknown>;
      if (mode === "auto" && typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0)
        return { mode, revision };
      if (mode === "recommend" || (mode === "manual" && model === undefined && effort === undefined)) return { mode };
      if ((mode === "accepted" || mode === "manual") && typeof model === "string" && model.trim() && model.length <= 120 &&
          typeof effort === "string" && effort.trim() && effort.length <= 32)
        return { mode, model: model.trim(), effort: effort.trim() };
    }
    throw new RuntimeError("Codex 选模参数无效", 400, "RT_INPUT");
  };
  // 省略速度表示续用会话选择，不能把非法值当作省略，否则可能意外沿用加速。
  const turnOptions = (body: Record<string, unknown>): { effort?: string; speed?: CodexSpeed; codexChoice?: CodexChoice } => {
    const codexChoice = readCodexChoice(body.codexChoice);
    const { effort, speed } = body;
    if (speed !== undefined && speed !== "standard" && speed !== "fast") throw new RuntimeError("speed 只能是 standard 或 fast", 400, "RT_INPUT");
    return { ...(typeof effort === "string" && effort ? { effort } : {}), ...(speed ? { speed } : {}), ...(codexChoice ? { codexChoice } : {}) };
  };

  const createSubmission = async (b: Record<string, unknown>, actor: string) => {
    const kind = kindOf(String(b["runtimeKind"] ?? ""));
    const options = turnOptions(b);
    if (options.codexChoice && (kind !== "codex" || b.mode !== "chat" || b.scheduledFor !== undefined || b.recommendationId !== undefined))
      throw new RuntimeError("该入口不支持 Codex 选模", 400, "RT_INPUT");
    // 已有同一幂等键的操作直接回放结果；选模请求在 manager 内校验实际模型
    if (!options.codexChoice && !mgr.store.operationByKey(String(b["idempotencyKey"] ?? "").trim())) mgr.checkSelectableModel(kind, typeof b["model"] === "string" ? b["model"] : undefined);
    // 只认宿主主项目，不从用户文字或上次选择的父目录猜仓库。未接入部署的实例沿用本地工作目录。
    const remodel = b["mode"] === "chat" && b["elementRemodel"] === true && !!ctx.deployQueue;
    const repo = remodel ? ctx.deployQueue?.project?.repo : undefined;
    if (remodel && !repo) throw new RuntimeError("找不到合己源码仓库，无法创建改造会话", 400, "RT_WORKSPACE");
    const input = {
      idempotencyKey: String(b["idempotencyKey"] ?? ""), runtimeKind: kind,
      ...(remodel ? { elementRemodel: true as const } : {}),
      workspace: repo ?? String(b["workspace"] ?? ""), prompt: String(b["prompt"] ?? ""),
      attachmentIds: b["attachmentIds"] as string[] | undefined,
      ...(b["recordSourceRefs"]!==undefined?{recordSourceRefs:relationSources(b["recordSourceRefs"])}:{}),
      ...(b["scheduledFor"] !== undefined ? { scheduledFor: b["scheduledFor"] as string } : {}),
      ...(typeof b["model"] === "string" && b["model"] ? { model: b["model"] } : {}),
      ...options,
      ...(b["permissionMode"] !== undefined ? { permissionMode: String(b["permissionMode"]) as PermissionMode } : {}),
      ...(b["capabilityGateway"] === false ? {capabilityGateway:false}:{}),
      ...(typeof b["browserProfileId"] === "string" ? { browserProfileId: b["browserProfileId"] } : {}),
      ...(typeof b["title"] === "string" ? { title: b["title"] } : {}),
      ...(typeof b["noteId"] === "string" && b["noteId"].trim() ? { noteRef: { noteId: String(b["noteId"]).trim().slice(0, 200) } } : {}),
      ...(b["mode"] === "chat" ? { mode: "chat" as const } : {}),
      ...(b["mode"] !== "chat" && (b["worktree"] === true || (typeof b["noteId"] === "string" && ctx.requiresWorktree?.(String(b["noteId"]).trim(), String(b["workspace"] ?? "")))) ? { worktree: true } : {}),
      // 评测基线：首轮技能目录里不列这些技能（只能少列，不能多给权限）
      ...(b["locale"] === "en" ? { locale: "en" as const } : {}),
      ...(Array.isArray(b["platformSkillsExclude"]) ? { platformSkillsExclude: (b["platformSkillsExclude"] as unknown[]).filter((x): x is string => typeof x === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(x)).slice(0, 8) } : {}),
      confirmedProfileVersion: String(b["confirmedProfileVersion"] ?? "")
    };
    if(ctx.validateRecordSources){if(input.recordSourceRefs)input.recordSourceRefs=await ctx.validateRecordSources(input.recordSourceRefs);}
    // 部署排空时也先把会话建出来：首条消息放进排队，等新进程起来再发，不让“创建”等整个部署。
    const firstMessageId = createHash("sha256").update(`first:${input.idempotencyKey}`).digest("hex").slice(0, 32);
    const queueFirstMessage = (session: { platformSessionId: string }, prompt: string, from: { origin?: MessageOrigin; segments?: MessageSegment[] } = {}) => {
      const current = mgr.store.binding(session.platformSessionId);
      // 正常创建（首轮已作为 turn 提交）或重放已有首轮：不重复排队
      if (input.scheduledFor !== undefined || !current || current.turns.length || current.outbox?.some(m => m.messageId === firstMessageId)) return;
      mgr.enqueueMessage(session.platformSessionId, {
        messageId: firstMessageId, prompt, ...from,
        ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}),
        effort: current.requestedEffort, speed: current.requestedSpeed
      }, actor, { hold: mgr.isDraining() });
    };
    const taskId = b["recommendationId"];
    if (taskId !== undefined) {
      if (!ctx.iterations || typeof taskId !== "string" || b["noteId"] !== undefined) throw new RuntimeError("推荐任务引用无效", 400, "RT_INPUT");
      const create = async (ref: import("@pi-agent/runtime-sessions").RecommendationRef, prompt: string) => {
        const additional = input.prompt.replace(prompt, "").trim();
        const finalPrompt = additional ? `${prompt}\n\n人类补充要求：\n${additional}` : prompt;
        // 来源（V3.2）：任务说明由服务端按推荐任务拼接，是平台段；「人类补充要求」才是用户的话
        const taskRef = { type: "recommendation" as const, id: `${ref.taskId}@${ref.revision}` };
        const task = originOf("harness.recommendation", { causedBy: taskRef.id, authorizationRef: `user:${actor}` });
        const from = additional
          ? { origin: webUserOrigin(actor), segments: [{ origin: task, ref: taskRef }, { origin: webUserOrigin(actor), text: additional }] }
          : { origin: task };
        const managed = ref.sources?.some((x) => ctx.requiresWorktree?.(x.noteId, input.workspace));
        const r = await mgr.create({ ...input, ...(managed ? { worktree: true } : {}), noteRef: undefined, recommendationRef: ref, prompt: finalPrompt, deferWhenDraining: true, ...from }, actor);
        queueFirstMessage(r.session, finalPrompt, from);
        return r;
      };
      const existing = mgr.store.operationByKey(input.idempotencyKey.trim());
      if (existing) {
        const ref = mgr.store.binding(existing.platformSessionId)?.recommendationRef;
        if (!ref || ref.taskId !== taskId || ref.revision !== b["recommendationRevision"]) throw new RuntimeError("请求键已用于其他需求", 409, "RT_CONFLICT");
        const r = await create(ref, ref.requirement); ctx.iterations.reconcile(mgr.store.allBindings()); return r;
      }
      try { return await ctx.iterations.launch(taskId, b["recommendationRevision"], input.idempotencyKey, create); }
      catch (e) { if (e instanceof RuntimeError) throw e; throw new RuntimeError((e as Error).message, 409, "RT_CONFLICT"); }
    }
    const r = await mgr.create({ ...input, deferWhenDraining: true }, actor);
    queueFirstMessage(r.session, input.prompt);
    return r;
  };
  let submissionsExecuting = 0;
  const activity = () => { const a = mgr.activity(); return { ...a, deploymentInbox: 1, dispatching: a.dispatching + submissionsExecuting }; };
  const executeSubmission = async (entry: DeploymentSubmission, deferred = false) => {
    // 创建不再等部署：createSubmission 会只建会话并把首条消息放进排队。续聊/排队消息仍等部署完成。
    if (mgr.isDraining() && entry.action !== "create") throw new RuntimeError("部署完成后自动发送", 503, "RT_DRAINING");
    if (entry.public && !mgr.settings().publicControl) throw new RuntimeError("对外控制权限已关闭", 403, "RT_FORBIDDEN");
    submissionsExecuting++;
    try {
      if (entry.action === 'create') return await createSubmission(entry.body, entry.actor);
      const b = entry.body, id = entry.sessionId!, options = turnOptions(b);
      // 会话语言跟着这条消息的界面语言走（v4.36）；locale 是 submit() 按 cookie 写进去的，不信任客户端。
      if (b['locale'] !== undefined) { try { mgr.setSessionLocale(id, sessionLocaleOf(b['locale'])); } catch { /* 会话不存在等由后面的流程报错 */ } }
      // 等待箱恢复后仍按原出队流程重新核对升级同意，不让选模意图触发升级。
      if (entry.action === 'outbox' || (deferred && !mgr.store.operationByKey(String(b['idempotencyKey'] ?? '')))) {
        const messageId = entry.action === 'outbox' ? String(b['messageId'] ?? '') : createHash('sha256').update(String(b['idempotencyKey'])).digest('hex').slice(0, 32);
        return { session: mgr.enqueueMessage(id, { messageId, prompt: String(b['prompt'] ?? ''), attachmentIds: b['attachmentIds'] as string[] | undefined, ...(b['scheduledFor'] !== undefined ? { scheduledFor: b['scheduledFor'] as string } : {}), ...options }, entry.actor, { admittedReservation: deferred }), queued: true };
      }
      return await mgr.sendTurn(id, { idempotencyKey: String(b['idempotencyKey'] ?? ''), prompt: String(b['prompt'] ?? ''), attachmentIds: b['attachmentIds'] as string[] | undefined, expectedRevision: Number(b['expectedRevision']), ...options }, entry.actor);
    } finally { submissionsExecuting--; }
  };
  let inboxReady = false;
  void mgr.recovered.then(() => { inboxReady = true; });
  const inbox = new DeploymentInbox(join(mgr.store.dir, 'deployment-inbox'), entry => executeSubmission(entry, true), () => !inboxReady || mgr.isDraining() || !!ctx.shutdown?.aborted, ctx.submissionsServing, entry => mgr.attachments.retainDrafts(entry.body['attachmentIds'], entry.actor, entry.sessionId));
  const submit = async (c: Context, action: DeploymentSubmission['action'], sessionId?: string) => {
    const entry = { action, sessionId, body: await c.req.json<Record<string, unknown>>(), actor: ctx.actor(c), public: ctx.isPublic(c) };
    let compoundSubmission = false;
    if(entry.body['a2ui'] !== undefined) {
      if(Object.keys(entry.body).some(k=>!['a2ui','idempotencyKey','expectedRevision'].includes(k))) throw new RuntimeError('Action 只允许声明字段与提交版本',400,'RT_INPUT');
      if(action!=='turn'||!sessionId) throw new RuntimeError('Action 只能用于续聊',400,'RT_INPUT');
      const a=entry.body['a2ui'] as Record<string,unknown>;
      const archived=!!mgr.store.binding(sessionId)?.archived;
      try {
        if(!a||typeof a!=='object'||Array.isArray(a)) throw new A2uiError('Action 字段无效','RT_INPUT',400);
        const surface=projectA2uiSurfaces(mgr.store.events(sessionId)).get(String(a['surfaceId']??''));
        const validated=validateA2uiSubmission(surface,a,archived);
        if(typeof entry.body['idempotencyKey'] !== 'string' || !/^[-\w]{8,128}$/.test(entry.body['idempotencyKey'])) throw new A2uiError('缺少有效的 idempotencyKey','RT_INPUT',400);
        entry.body['prompt']=validated.prompt;
        compoundSubmission = true;
        delete entry.body['a2ui'];
      } catch(e) {
        if(e instanceof A2uiError) {
          const details=e.details ? {
            ...e.details,
            ...(e.details['surface'] ? { surface: formatA2uiSurface(e.details['surface'] as A2uiSurfaceState, archived) } : {}),
          } : undefined;
          const status = (e.status === 409 || e.status === 410 || e.status === 404 ? e.status : 400) as 400 | 404 | 409 | 410;
          throw new RuntimeError(e.message, status, e.code, details);
        }
        throw new RuntimeError((e as Error).message,400,'RT_INPUT');
      }
    }
    // 来源只能由服务端认定（V3.2 §4.2）：请求体带保留字段直接拒绝，不静默忽略
    const reserved = reservedOriginField(entry.body);
    if (reserved) throw new RuntimeError(`请求里不能包含保留字段 ${reserved}`, 400, "RT_INPUT");
    // 在部署等待箱受理前校验，恢复执行时按同一规则读取持久化请求。
    const options = turnOptions(entry.body);
    if (action !== "create" && (options.effort || entry.body.model || options.codexChoice)) {
      const binding = sessionId ? mgr.store.binding(sessionId) : undefined;
      if (binding) mgr.checkCodexExecutionPair(binding, options.effort, typeof entry.body.model === "string" ? entry.body.model : undefined);
      if (options.codexChoice && ((action === "turn" && entry.body.upgrade !== true) ||
          binding?.runtimeKind !== "codex" || binding.mode !== "chat")) {
        throw new RuntimeError("只允许在 Codex 新建或转入执行时选模", 400, "RT_INPUT");
      }
    }
    // 界面语言（v4.36）只由服务端按 cookie 认定，覆盖请求体里同名字段；随排队消息一起落盘，部署后补发也不丢。
    entry.body['locale'] = requestLocale({ header: (name) => c.req.header(name) });
    // 统计应用的「发起端」：这条消息从手机还是 PC 发来，按消息的操作键记下来（部署等待箱、排队转发后仍能对上）。
    if (action === 'create' || action === 'turn' || action === 'outbox') {
      turnOriginsAt(join(mgr.store.dir, 'turn-origins.jsonl')).record(originKeys(action, entry.body), deviceOfRequest(name => c.req.header(name)));
    }
    // 缓存变冷：空闲超过缓存保留时间、上下文又很长的会话，续聊会把整段上下文重写一遍。
    // 默认先拒绝并带上数字，由页面问用户；用户选「新开会话」就在这里建新会话并归档旧会话，选「继续旧会话」带 continue 放行。
    // 问答会话（v4.37）：用户同意「开始改」时这条消息带 upgrade，换成能改文件的会话发出（旧问答会话归档、界面上当同一个会话）
    if (action === 'turn' && sessionId && entry.body['upgrade'] === true && !mgr.isDraining()) {
      try { mgr.setSessionLocale(sessionId, sessionLocaleOf(entry.body['locale'])); } catch { /* 交给升级流程报错 */ }
      return mgr.upgradeSession(sessionId, {
        idempotencyKey: String(entry.body['idempotencyKey'] ?? ''), prompt: String(entry.body['prompt'] ?? ''),
        ...options,
        ...(entry.body.expectedRevision !== undefined ? { expectedRevision: Number(entry.body.expectedRevision) } : {}),
        ...(Array.isArray(entry.body['attachmentIds']) ? { attachmentIds: entry.body['attachmentIds'] as string[] } : {})
      }, entry.actor);
    }
    if (action === 'turn' && sessionId && !mgr.isDraining()) {
      const choice = entry.body['cacheHandoff'];
      if (choice === 'new') {
        // 接续会话沿用旧会话语言：先按这条消息的界面语言更新旧会话
        try { mgr.setSessionLocale(sessionId, sessionLocaleOf(entry.body['locale'])); } catch { /* 交给接续流程报错 */ }
        return mgr.handoffSession(sessionId, {
          idempotencyKey: String(entry.body['idempotencyKey'] ?? ''), prompt: String(entry.body['prompt'] ?? ''),
          ...(Array.isArray(entry.body['attachmentIds']) ? { attachmentIds: entry.body['attachmentIds'] as string[] } : {}),
          ...options,
          // 上下文过大提醒里选的「新开会话」与缓存变冷时选的区分开：接续说明口径不同
          reason: entry.body['handoffReason'] === 'large-context' ? 'large-context' : 'manual'
        }, entry.actor);
      }
      if (choice !== 'continue') {
        let cold: ReturnType<typeof mgr.cacheHandoff> | undefined;
        try { cold = mgr.cacheHandoff(sessionId); } catch { /* 会话不存在 / 只读：交给原来的流程报错 */ }
        if (cold?.due) {
          const hours = (cold.idleMs ?? 0) / 3_600_000;
          throw new RuntimeError(`这个会话已空闲约 ${hours >= 1 ? `${hours.toFixed(1)} 小时` : `${Math.round(hours * 60)} 分钟`}，缓存已过期；上下文约 ${Math.round((cold.contextTokens ?? 0) / 1000)}k token，继续会先整段重写一次缓存`, 409, 'RT_CACHE_COLD',
            { idleMs: cold.idleMs, ttlMs: cold.ttlMs, ttlBasis: cold.ttlBasis, contextTokens: cold.contextTokens, thresholdTokens: cold.thresholdTokens, runtimeKind: cold.runtimeKind });
        }
      }
    }
    if (compoundSubmission) {
      entry.action = 'outbox';
      entry.body['messageId'] = createHash('sha256').update(String(entry.body['idempotencyKey'])).digest('hex').slice(0,32);
    }
    const queued = inbox.submit(entry);
    return queued && (queued as { deploymentQueued?: boolean }).deploymentQueued ? c.json(queued as object, 202) : queued ?? executeSubmission(entry);
  };
  if (ctx.shutdown) {
    const timer = setInterval(() => { void inbox.flush().catch(e => console.error('部署等待消息恢复失败', e)); }, 1000);
    timer.unref(); ctx.shutdown.addEventListener('abort', () => clearInterval(timer), { once: true });
  }
  app.get('/api/runtime-sessions/:id/deployment-queue', guard('control'), c => run(c, () => {
    const why = canRead(c, param(c, 'id'));
    if (why) throw new RuntimeError(why, 403, 'RT_FORBIDDEN');
    c.header('Cache-Control', 'private, no-store');
    return { messages: inbox.list(param(c, 'id'), ctx.actor(c)) };
  }));
  app.get('/api/runtime-submissions/:ticket', guard('control'), c => run(c, () => {
    c.header('Cache-Control', 'private, no-store');
    return inbox.status(param(c, 'ticket'), ctx.actor(c));
  }));
  app.post("/api/runtime-sessions", guard("control"), c => run(c, () => submit(c, 'create'), 201));
  /* ------------------------------ 对比组 ------------------------------ */

  // 2026-10-07 对比并入群聊（COMPARE-MERGE 第三步）：不再新建对比组，结论与采用不再可用
  app.post("/api/runtime-comparisons", guard("control"), (c) => run(c, () => { throw new RuntimeError("对比已并入群聊：新建群聊并 @ 多个成员，每一轮都能切到对比视图；已有对比组只能查看、归档或删除", 410, "RT_GONE"); }));
  app.get("/api/runtime-comparisons/workspace-info", guard("control"), (c) => run(c, () => {
    const kinds = (c.req.query("runtimes") ?? "").split(",").filter(Boolean).map(kindOf);
    return mgr.comparisonWorkspaceInfo(c.req.query("cwd") ?? "", kinds.length ? kinds : ["codex"]);
  }));
  app.get("/api/runtime-comparisons/:id", (c) => {
    const why = allowed(c, "history");
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    return run(c, () => mgr.comparisonView(param(c, "id")));
  });
  app.post("/api/runtime-comparisons/:id/verdict", guard("control"), (c) => run(c, () => { throw new RuntimeError("对比已并入群聊：新建群聊并 @ 多个成员，每一轮都能切到对比视图；已有对比组只能查看、归档或删除", 410, "RT_GONE"); }));
  app.post("/api/runtime-comparisons/:id/archive", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    return mgr.archiveComparison(param(c, "id"), b["archived"] !== false, ctx.actor(c));
  }));
  app.delete("/api/runtime-comparisons/:id", guard("control"), (c) => run(c, async () => { await mgr.deleteComparison(param(c, "id"), ctx.actor(c)); return { ok: true, note: "已删除对比组、各通道的平台数据与 worktree；原生 transcript 未改动" }; }));
  /** L3：通道相对 base 的代码改动（worktree 隔离才有） */
  app.get("/api/runtime-comparisons/:id/lanes/:laneNo/diff", (c) => {
    const why = allowed(c, "history");
    if (why) return c.json({ error: why, code: "RT_FORBIDDEN" }, 403);
    return run(c, () => mgr.comparisonLaneDiff(param(c, "id"), Number(param(c, "laneNo"))));
  });
  /** 采用一条通道：必须带上查看时的 patchHash（二次确认） */
  app.post("/api/runtime-comparisons/:id/lanes/:laneNo/adopt", guard("control"), (c) => run(c, () => { throw new RuntimeError("对比已并入群聊：新建群聊并 @ 多个成员，每一轮都能切到对比视图；已有对比组只能查看、归档或删除", 410, "RT_GONE"); }));
  app.post("/api/runtime-sessions/:id/permission-mode", guard("control"), c => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>();
    return { session: mgr.updatePermissionMode(param(c, "id"), String(b["permissionMode"] ?? ""), b["expectedRevision"] as number, ctx.actor(c)) };
  }));
  app.post("/api/runtime-sessions/:id/stall-guard", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>();
    return { session: mgr.setStallGuardAutoAbort(param(c, "id"), b["autoAbort"] === true, ctx.actor(c)) };
  }));
  app.post("/api/runtime-profiles/codex/recommendation", guard("control"), c => run(c, async () => {
    const body = await c.req.json<Record<string, unknown>>();
    c.header("Cache-Control", "private, no-store");
    return mgr.codexPlanningRecommendation(typeof body.idempotencyKey === "string" ? body.idempotencyKey : "",
      typeof body.prompt === "string" ? body.prompt : "", turnOptions(body).speed, body.hasImages === true);
  }));
  app.post("/api/runtime-sessions/:id/codex-recommendation", guard("control"), c => run(c, async () => {
    const id = param(c, "id");
    if (canRead(c, id)) throw new RuntimeError("查看权限已变化", 403, "RT_FORBIDDEN");
    const body = await c.req.json<Record<string, unknown>>();
    c.header("Cache-Control", "private, no-store");
    return mgr.codexUpgradeRecommendation(id, typeof body.prompt === "string" ? body.prompt : "",
      Number(body.expectedRevision), turnOptions(body).speed, body.hasImages === true);
  }));
  app.post("/api/runtime-sessions/:id/turns", guard("control"), c => run(c, () => submit(c, 'turn', param(c, 'id')), 201));
  // 通知只负责落盘。仅本机守候回传、且部署历史与当前手动请求一致时才检查是否有后续任务。
  app.post("/api/runtime-sessions/:id/system-notices", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const id = param(c, "id");
    const idempotencyKey = String(b["idempotencyKey"] ?? "");
    const localResult = !ctx.isPublic(c) && idempotencyKey.startsWith("deploy-when-idle-");
    const binding = localResult ? mgr.store.binding(id) : undefined;
    const automatic = binding?.autoDeployment;
    const round = binding?.deployRounds?.find(d => "deploy-when-idle-" + d.requestId === idempotencyKey);
    const display = round && mgr.store.events(id).find(e => e.key === "platform:notice:deploy-start-" + round.requestId)?.displayTurnNo;
    const lastDeploy = round || automatic ? queueFor(binding)?.lastDeploy(id, binding?.nativeSessionId) : undefined;
    const awaitingFollowUp = !!round && willResumeDeploymentTask(mgr, id, idempotencyKey, lastDeploy);
    const result = mgr.recordSystemNotice(id, { idempotencyKey, text: String(b["text"] ?? "") }, ctx.actor(c), display, { awaitingFollowUp });
    if (automatic && idempotencyKey === "deploy-when-idle-" + automatic.requestId &&
        lastDeploy?.requestId === automatic.requestId && automatic.sha.startsWith(lastDeploy.sha)) {
      if (lastDeploy.state === "ok" || lastDeploy.state === "already-live") mgr.confirmAutoDeployment(id, automatic.requestId);
      // 守候进程无法派发修复时仅回写系统通知。只接受与本机历史相符的终态。
      else if ((lastDeploy.state === "failed" || lastDeploy.state === "expired") && binding?.turns.length &&
          queueFor(binding)?.autoResolveState(id)?.phase !== "resolving") {
        mgr.failAutoDeployment(id, binding.autoDeployTurnNo ?? binding.turns.at(-1)!.turnNo, "部署失败，请查看会话。", automatic.requestId);
      }
    }
    if (round && !result.replayed) await resumeDeploymentTask(mgr, result, lastDeploy);
    return result;
  }, 201));
  /*
   * 平台脚本的事实上报（会话流 V3.2 §4.4）：部署守候进程、验证 worker 只报记录 id，
   * 服务端读记录、核对后用原模板生成消息并以平台来源发出。只接受本机。
   */
  app.post("/api/platform/reports", guard("control"), (c) => run(c, async () => {
    if (ctx.isPublic(c)) throw new RuntimeError("平台上报只接受本机请求", 403, "RT_FORBIDDEN");
    if (!ctx.platformReports) throw new RuntimeError("本机没有启用平台上报", 404, "RT_NOT_FOUND");
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    return ctx.platformReports(b);
  }, 201));
  /* 排队消息：本轮运行中先排队，正常结束后按顺序逐条发出；发出前可调整顺序、修改、撤销 */
  app.post("/api/runtime-sessions/:id/outbox", guard("control"), c => run(c, () => submit(c, 'outbox', param(c, 'id')), 201));
  app.post("/api/runtime-sessions/:id/outbox-order", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>();
    return { session: mgr.reorderQueuedMessages(param(c, "id"), b["order"], ctx.actor(c)) };
  }));
  app.post("/api/runtime-sessions/:id/outbox-resume", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    return { session: mgr.resumeOutbox(param(c, "id"), ctx.actor(c), { onlyEditHold: b["onlyEditHold"] === true }) };
  }));
  /* 额度用尽后的自动续聊：到点前随时取消 */
  app.post("/api/runtime-sessions/:id/quota-resume-cancel", guard("control"), (c) => run(c, () => ({ session: mgr.cancelQuotaResume(param(c, "id"), ctx.actor(c)) })));
  app.post("/api/runtime-sessions/:id/outbox-hold", guard("control"), (c) => run(c, () => ({ session: mgr.holdOutboxForEdit(param(c, "id"), ctx.actor(c)) })));
  /* 插话（Pi / Codex / Claude Code）：把排队消息送进正在运行的这一轮；送达后才离开队列 */
  app.post("/api/runtime-sessions/:id/outbox/:messageId/steer", guard("control"), (c) => run(c, async () => ({ session: await mgr.steerQueuedMessage(param(c, "id"), param(c, "messageId"), ctx.actor(c)) })));
  app.post("/api/runtime-sessions/:id/outbox/:messageId", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>();
    return { session: mgr.editQueuedMessage(param(c, "id"), param(c, "messageId"), { prompt: String(b["prompt"] ?? ""), attachmentIds: b["attachmentIds"] as string[] | undefined, ...(b["scheduledFor"] !== undefined ? { scheduledFor: b["scheduledFor"] as string } : {}) }, ctx.actor(c)) };
  }));
  app.delete("/api/runtime-sessions/:id/outbox/:messageId", guard("control"), (c) => run(c, () => ({ session: mgr.removeQueuedMessage(param(c, "id"), param(c, "messageId"), ctx.actor(c)) })));
  /**
   * 快捷回复：最后一条助手回复里推荐的选择（deepseek-flash 提取）。一轮结束时服务端已经算好最终结果并存到会话记录上
   * （随会话详情 / 实时同步到达手机）；这个接口只在还没有存下来的结果时才现算，之后同一条消息直接返回存下来的。
   * POST 以经过同源校验，避免被跨站触发计费。
   */
  // 独立于快捷回复和重型预跑。一次仅预查一个会话，用户点击部署不等后台队列。
  const warmed = new Map<string, number>();
  let warming = Promise.resolve();
  const onSessionIdle = ({ platformSessionId: id }: { platformSessionId: string }) => {
    const s = mgr.store.binding(id);
    const turn = s?.turns.at(-1);
    if (!s?.worktree || s.sourceMode !== "platform-managed" || s.status !== "idle" ||
        turn?.status !== "completed" || turn.completionPending || warmed.get(id) === turn.turnNo) return;
    if (warmed.size >= 512) warmed.delete(warmed.keys().next().value!);
    warmed.set(id, turn.turnNo);
    warming = warming.then(async () => {
      if (ctx.shutdown?.aborted) return;
      const latest = mgr.store.binding(id);
      if (latest?.status === "idle" && latest.turns.at(-1)?.turnNo === turn.turnNo) await queueFor(latest)?.warmTypecheck?.(latest);
    }).catch(() => { /* 预查失败时登记路径仍会检查 */ });
  };
  if (queues.some(q => q.warmTypecheck)) mgr.on("session", onSessionIdle);
  const previewKeys = new Set<string>();
  // 后台预跑：会话还停在那一轮、没在跑、自己没排队时才值得继续（否则内容已经变了，或正式门禁马上就跑）
  const prerun = ctx.verifyService ? createDeployPrerun({
    verify: ctx.verifyService,
    busy: () => (ctx.deployQueue?.rawRequests?.().length ?? 0) > 0,
    // 只给测试缩短「多久看一次」
    ...(Number(process.env["PI_DEPLOY_PRERUN_RETRY_MS"]) > 0 ? { retryMs: Number(process.env["PI_DEPLOY_PRERUN_RETRY_MS"]) } : {}),
    stillWanted: async ({ sessionId, turnNo }) => {
      const b = mgr.store.binding(sessionId);
      if (!b || b.status !== "idle" || b.turns.at(-1)?.turnNo !== turnNo) return false;
      const nativeId = b.nativeSessionId;
      return !ctx.deployQueue?.rawRequests?.().some((q) => deployNotifyMatches(q.notifySession, sessionId, nativeId));
    }
  }) : undefined;
  const phaseReads = createDeployReadCommands();
  const readPhaseFacts = async (s: SessionBinding) => {
    // 和部署门禁同一口径：只剩测试 / 文档时不算「还有未部署的代码」，否则阶段停在「待部署」又部署不了
    const wt = s.worktree ?? s.deployWorktree;
    if (!wt || wt.removedAt) return UNKNOWN_PHASE_PLAN_FACTS;
    try {
      const liveSha = await phaseReads.live(queueFor(s)?.project?.root);
      if (!liveSha) return UNKNOWN_PHASE_PLAN_FACTS;
      const paths = await sessionWorktreeDeployPaths(wt.repoRoot, wt.path, wt.baseRef, liveSha);
      return { ...phasePlanFactsFromPaths(paths), liveSha };
    } catch {
      return UNKNOWN_PHASE_PLAN_FACTS;
    }
  };
  if (typeof mgr.setPhasePlanFactsProvider === "function") mgr.setPhasePlanFactsProvider(readPhaseFacts);
  mgr.setQuickReplyFinalizer(async (id, result) => {
    const canFallback = result.state === "ready" || (result.state === "unavailable" && !!result.eventKey);
    if (!canFallback) return { result, cacheable: false };
    // 模型给了选项时也可能要补「部署」胶囊；只有确实要补才读部署状态（要跑 git）
    // 阶段计划里有「待部署」的阶段时，部署是它唯一的出口：模型给了归档等别的操作也要读部署状态、补部署
    const binding = mgr.store.binding(id);
    const plan = binding?.phasePlan;
    const readyToDeploy = readyToDeployPhases(plan).length > 0;
    const blocked = !readyToDeploy && !!plan && waitingPhases(plan).length > 0;
    let wantDeploy = !blocked && needsDeployInfo(result, { readyToDeploy });
    // Deployment info counts commits ahead of local main. Do not re-offer a covered release.
    if (binding?.worktree && plan && !result.deployment && (wantDeploy || result.replies.some(r => r.action === "deploy"))
      && binding.turns.at(-1)?.status === "completed" && (await readPhaseFacts(binding)).nothingToDeploy) {
      wantDeploy = false;
      result = { ...result, replies: result.replies.filter(r => r.action !== "deploy") };
    }
    if (!wantDeploy && result.replies.length) return { result, cacheable: true };
    const s = (await mgr.view(id)).session;
    if (s.sourceMode !== "platform-managed") return { result, cacheable: true };
    const turnStatus = s.turns.at(-1)?.status;
    // 一轮正常完成后，能从页面部署的会话先补平台「部署」：模型没提部署、或只给了别的建议时插到第一位；
    // 提取不到下一步时它就是唯一一条。都为空就补「继续 / 重试本轮」（都不经过模型）
    let deploy: DeployInfo | undefined;
    let cacheable = true;
    if (queues.length && wantDeploy && turnStatus === "completed") {
      try {
        deploy = await queueFor(s)!.info(s, mgr.activity());
        // Speculative validation must not delay the deploy action or enqueue a release.
        const wt = deploy.worktree;
        // 别的会话在排队不妨碍预跑（预跑只用重型名额的空档，被正式部署抢占后稍后接着跑）；这个会话自己已经排队就不用了
        const previewKey = `preflight-${id}-${s.turns.at(-1)?.turnNo}-${deploy.main?.sha}`;
        if (prerun && queueFor(s) === ctx.deployQueue && !previewKeys.has(previewKey) && deploy.eligible && deploy.mode === "worktree" && wt &&
            (wt.ahead || wt.changes.length) && !deploy.requests.some((q) => deployNotifyMatches(q.notifySession, s)) && s.status === "idle") {
          if (previewKeys.size >= 512) previewKeys.delete(previewKeys.values().next().value!);
          previewKeys.add(previewKey);
          prerun.schedule({ key: previewKey, sessionId: id, workspace: wt.path, turnNo: s.turns.at(-1)?.turnNo ?? -1 });
        }
        // 现在不能部署（主工作区被占用等）是暂时状态：不存下来，之后能部署了再重新算
        if (!deploy.eligible) cacheable = false;
        // 预检可修复时仍提供提交入口。后台只读预跑不能触发修复。
        deploy = { ...deploy, eligible: canRequestDeploy(deploy) };
      } catch { cacheable = false; /* 读不到部署状态就只走通用兜底，也不存 */ }
    }
    return { result: withReplyFallback(result, { completed: turnStatus === "completed", ...(turnStatus ? { turnStatus } : {}), deploy, readyToDeploy }), cacheable };
  });
  app.patch("/api/runtime-sessions/:id/phase-plan", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const action = b["action"];
    let edit: ManualPhaseEdit;
    if (action === "clear") {
      edit = { action: "clear" };
    } else if (action === "remove") {
      const phaseId = typeof b["phaseId"] === "string" ? b["phaseId"].trim() : "";
      if (!phaseId) throw new RuntimeError("缺少 phaseId", 400, "RT_INPUT");
      edit = { action: "remove", phaseId };
    } else if (action === "set-status") {
      const phaseId = typeof b["phaseId"] === "string" ? b["phaseId"].trim() : "";
      if (!phaseId || !isPhaseStatus(b["status"])) throw new RuntimeError("缺少合法的 phaseId 或 status", 400, "RT_INPUT");
      edit = { action: "set-status", phaseId, status: b["status"] };
    } else if (action === "add") {
      const title = typeof b["title"] === "string" ? b["title"].trim() : "";
      if (!title) throw new RuntimeError("缺少阶段标题 title", 400, "RT_INPUT");
      const note = typeof b["note"] === "string" && b["note"].trim() ? b["note"].trim() : undefined;
      const parentId = typeof b["parentId"] === "string" && b["parentId"].trim() ? b["parentId"].trim() : undefined;
      edit = { action: "add", title, ...(note ? { note } : {}), ...(parentId ? { parentId } : {}) };
    } else {
      throw new RuntimeError("不支持的 phase-plan 操作", 400, "RT_INPUT");
    }
    return { session: mgr.editPhasePlan(param(c, "id"), edit) };
  }));
  app.post("/api/runtime-sessions/:id/quick-replies", guard("control"), (c) => run(c, () => mgr.finalQuickReplies(param(c, "id"))));
  // 摘要回复：补生成某一轮的摘要（新一轮结束时平台已自动生成；这里给还没有摘要的历史轮次按需补）
  app.post("/api/runtime-sessions/:id/turn-digests/:turnNo", guard("control"), (c) => run(c, async () => {
    const turnNo = Number(param(c, "turnNo"));
    if (!Number.isInteger(turnNo) || turnNo < 0) return { state: "none" };
    const d = await mgr.ensureTurnDigest(param(c, "id"), turnNo);
    return d ? { state: d.state, digest: d } : { state: "none" };
  }));
  // 体检范围卡片：用户提交勾选 / 确认规范适用性（平台写下用户的选择，脚本只认这份）
  app.post("/api/runtime-sessions/:id/inspection-scope", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>();
    if (typeof b["key"] !== "string" || !b["key"].startsWith("ui-inspection:")) throw new RuntimeError("缺少体检卡片 key", 400, "RT_INPUT");
    const out = await mgr.inspectionScopeAction(param(c, "id"), b["key"], { action: b["action"], selection: b["selection"], rulesDigest: b["rulesDigest"] });
    const { runDir: _internal, ...display } = out.card;
    return { card: display, message: out.message };
  }));
  app.post("/api/runtime-sessions/:id/interrupt", guard("control"), (c) => run(c, () => mgr.interrupt(param(c, "id"), ctx.actor(c))));
  app.post("/api/runtime-sessions/:id/approvals/:approvalId", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>();
    if (typeof b["approve"] !== "boolean") throw new RuntimeError("approve 必须是布尔值", 400, "RT_INPUT");
    return mgr.decideApproval(param(c, "id"), param(c, "approvalId"), { approve: b["approve"], paramsDigest: String(b["paramsDigest"] ?? ""), turnNo: Number(b["turnNo"]), ...(b["scope"] === "session" ? { scope: "session" as const } : {}), ...(b["answers"] !== undefined ? { answers: b["answers"] } : {}) }, ctx.actor(c));
  }));
  app.get('/api/runtime-sessions/:id/permission-grants',guard('history'),c=>run(c,()=>mgr.permissionGrants(param(c,'id'))));
  app.post('/api/runtime-sessions/:id/permission-grants/revoke',guard('control'),c=>run(c,async()=>{
    const b=await c.req.json<Record<string,unknown>>();
    if(b.id!==undefined&&typeof b.id!=='string')throw new RuntimeError('授权 ID 无效',400,'RT_INPUT');
    if(Object.keys(b).some(k=>k!=='id'))throw new RuntimeError('只接受 runtime 授权 ID',400,'RT_INPUT');
    return mgr.revokeRuntimeGrant(param(c,'id'),ctx.actor(c),b.id as string|undefined);
  }));
  app.post("/api/runtime-sessions/:id/local-data-grants/:grantId/revoke", guard("control"), (c) => run(c, async () => {
    mgr.revokeLocalDataGrant(param(c, "id"), param(c, "grantId"), ctx.actor(c));
    return { ok: true };
  }));
  app.post("/api/runtime-sessions/:id/approval-grant/revoke", guard("control"), (c) => run(c, async () => ({ session: await mgr.revokeAllApprovalGrants(param(c, "id"), ctx.actor(c)) })));
  app.post("/api/runtime-sessions/:id/resume-writes", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>();
    return mgr.resumeWrites(param(c, "id"), Number(b["expectedRevision"]), ctx.actor(c));
  }));
  // 手动「接力干活」：新开一个会话（可换 runtime）接管旧会话的 worktree 和待办，旧会话归档；流程同缓存变冷后的自动接续
  app.post("/api/runtime-sessions/:id/relay", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const kind = kindOf(String(b["runtimeKind"] ?? ""));
    const str = (k: string) => typeof b[k] === "string" && b[k] ? String(b[k]) : undefined;
    const model = str("model"), effort = str("effort"), permissionMode = str("permissionMode") as PermissionMode | undefined; // 具体值由 create 的 validateCreate 校验
    return mgr.handoffSession(param(c, "id"), {
      idempotencyKey: String(b["idempotencyKey"] ?? ""), prompt: RELAY_PROMPT, reason: "relay",
      relay: { runtimeKind: kind, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(permissionMode ? { permissionMode } : {}) }
    }, ctx.actor(c));
  }, 201));
  app.post("/api/runtime-sessions/:id/backfill", guard("control"), (c) => run(c, () => mgr.backfill(param(c, "id"))));
  app.post("/api/runtime-sessions/:id/archive", guard("control"), (c) => run(c, async () => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    // 归档会删掉会话分支；排队中的部署提交还只在那个分支上（部署成功后才进 main），删了就部署不了
    const sessionId = param(c, "id");
    const q = b["archived"] !== false ? queueFor(mgr.store.binding(sessionId))?.branchDeployOf(sessionId, mgr.store.binding(sessionId)?.nativeSessionId) : undefined;
    if (q) throw new RuntimeError(`这个会话的提交 ${q.sha.slice(0, 7)} ${q.startedAt ? "正在部署" : "还在排队等部署"}，它还没进 main，归档会删掉它所在的会话分支。等部署结束（结果会发回这个会话）再归档${q.startedAt ? "" : "，或先取消部署"}`, 409, "RT_DEPLOY_PENDING");
    return mgr.archive(param(c, "id"), b["archived"] !== false, ctx.actor(c));
  }));
  app.delete("/api/runtime-sessions/:id", guard("control"), (c) => run(c, () => { mgr.deletePlatformData(param(c, "id"), ctx.actor(c)); return { ok: true, note: "只删除了平台数据，原生 transcript 未改动" }; }));

  /* ------------------------------ 空闲时部署（会话页按钮） ------------------------------ */

  // 与续聊同一权限：能控制会话的人本来就能让会话自己执行 deploy-gui.sh --when-idle
  const resolvers = new Map(queues.map(q => [q, createDeployAutoResolver(mgr, q, { isUiFixSession: ctx.isUiFixSession })]));
  // 守候进程只改请求文件（开始部署、部署结束、冲突自动解决、验证任务推进）：轮询指纹，变了就推「目录已变」，
  // 列表的「待部署 / 部署中 / 验证中」、会话头部、详情状态行和关联部署的快捷回复据此一起更新，不会各说各的
  const readCombinedSig = () => `${queues.map(q => q.signature()).join("#")}#${ctx.verifyService?.signature() ?? ""}`;
  let deploySig = queues.length || ctx.verifyService ? readCombinedSig() : "";
  const deployWatch = queues.length || ctx.verifyService ? setInterval(() => {
    let sig: string;
    try { sig = readCombinedSig(); } catch { return; }
    if (sig !== deploySig) { deploySig = sig; mgr.emit("directory", {}); }
  }, 2_000) : undefined;
  deployWatch?.unref?.();
  ctx.shutdown?.addEventListener("abort", () => { mgr.off("session", onSessionIdle); for (const resolver of resolvers.values()) resolver.stop(); prerun?.stop(); clearInterval(deployWatch); }, { once: true });

  app.get("/api/runtime-sessions/:id/verify", guard("history"), (c) => run(c, async () => {
    const id = param(c, "id");
    await mgr.view(id, { includeUsage: false });
    c.header("Cache-Control", "private, no-store");
    return { verify: verifyForTurn(ctx.verifyService?.forSession(id), mgr.store.binding(id)?.turns.at(-1)?.turnNo) };
  }));
  app.post("/api/runtime-sessions/:id/verify/:jobId/cancel", guard("control"), (c) => run(c, async () => {
    if (!ctx.verifyService) throw new RuntimeError("验证服务未启用", 404, "RT_NOT_FOUND");
    const id = param(c, "id"), jobId = param(c, "jobId");
    await mgr.view(id, { includeUsage: false });
    const status = await ctx.verifyService.status(jobId).catch(() => null) as { notifySession?: string | null } | null;
    const owned = ctx.verifyService.forSession(id);
    if (!status && !owned) throw new RuntimeError("找不到对应的验证任务", 404, "RT_NOT_FOUND");
    const res = ctx.verifyService.cancel(jobId, { by: ctx.actor(c), reason: "用户在页面取消" });
    mgr.emit("directory", {});
    return { ...res, verify: ctx.verifyService.forSession(id) };
  }));
  const deployTarget = async (c: Context, recover = false) => {
    if (!queues.length) throw new RuntimeError("这个服务没有开启从页面部署", 404, "RT_NOT_FOUND");
    const s = (await mgr.view(param(c, "id"))).session;
    if (s.sourceMode !== "platform-managed") throw new RuntimeError("只读历史会话不能请求部署", 400, "RT_INPUT");
    if (recover && !s.worktree && !s.deployWorktree && s.status === "idle" &&
        queues.some(q => q.project && existsSync(join(q.project.repo, ".pi-worktrees", s.platformSessionId)))) {
      try {
        const target = await recoverDeployWorktree(queues, s, mgr.store.events(s.platformSessionId));
        if (target?.worktree) {
          checkDeployOwner(mgr.store.allBindings(), s.platformSessionId, target.worktree.path);
          return { q: target.queue, s: { ...s, deployWorktree: target.worktree }, recovered: true };
        }
      } catch (error) {
        throw new RuntimeError((error as Error).message, 409, "RT_DEPLOY_OWNERSHIP");
      }
    }
    return { q: queueFor(s)!, s, recovered: false };
  };
  // 受理与正式入队分开。只缓存本进程的短期回执，队列仍是部署事实来源。（preparing 定义在 withDeploy 旁边，列表也要读）
  const receipts = new Map<string, { session: string; outcome: { result: unknown } | { error: unknown } }>();
  app.get("/api/runtime-sessions/:id/deploy", guard("control"), (c) => run(c, async () => {
    const key = c.req.query("preparation");
    const id = param(c, "id");
    if (key) {
      // 轮询不重读会话历史、Git 及队列。
      c.header("Cache-Control", "no-store");
      const active = preparing.get(id)?.preparation;
      if (active?.id === key) return { preparation: active };
      const receipt = receipts.get(key);
      if (!receipt || receipt.session !== id) throw new RuntimeError("部署准备记录已失效，请核对最新部署状态", 404, "RT_DEPLOY_EXPIRED");
      if ("error" in receipt.outcome) throw receipt.outcome.error;
      return receipt.outcome.result;
    }
    const { q, s, recovered } = await deployTarget(c, true);
    const activity = mgr.activity();
    const last = q.lastDeploy(s.platformSessionId, s.nativeSessionId);
    const preparation = preparing.get(s.platformSessionId)?.preparation;
    const info = await q.info(s, activity);
    const failed = s.turns.at(-1);
    const failure = !recovered && failed?.deployFailure && (!info.autoResolve || info.autoResolve.phase === "queued")
      ? { autoResolve: { session: s.platformSessionId, phase: "needs-human", at: failed.endedAt, reason: failed.deployFailure,
          head: s.autoDeployment?.sha ?? "", conflicts: [], attempts: s.autoRedeployCount ?? 0, max: AUTO_REDEPLOY_LIMIT, branch: info.branch, stage: "gate" } }
      : {};
    return { ...info, eligible: canRequestDeploy(info), ...failure, ...(last ? { last } : {}), activity, preparation };
  }));
  // GET 只读。手动恢复在串行预检通过后才落绑定，后续类型修复也能找回工作区。
  const verifyOwner = (s: SessionBinding, automatic: boolean) => {
    const id = s.platformSessionId, wt = s.deployWorktree!;
    try { checkDeployOwner(mgr.store.allBindings(), id, wt.path); }
    catch (error) { throw new RuntimeError((error as Error).message, 409, "RT_DEPLOY_OWNERSHIP"); }
    if (automatic) return; // 自动提交由 claimAutoDeploy 在同一把写锁下登记和去重。
    const ready = (b: SessionBinding) => !b.worktree && !b.archived && !b.conflict && b.status === "idle" &&
      b.turns.at(-1)?.turnNo === s.turns.at(-1)?.turnNo;
    const latest = mgr.store.binding(id);
    const bound = latest?.deployWorktree ? latest : mgr.store.updateBinding(id, b => { b.deployWorktree = wt; }, undefined,
      { bump: false, guard: b => ready(b) && !b.deployWorktree });
    if (!ready(bound) || bound.deployWorktree?.path !== wt.path || bound.deployWorktree.branch !== wt.branch ||
        bound.deployWorktree.baseCommit !== wt.baseCommit || bound.deployWorktree.removedAt) {
      throw new RuntimeError("会话或部署工作区已变化，请重新核对。", 409, "RT_DEPLOY_OWNERSHIP");
    }
  };
  // 手动点击和自动部署共用准备状态、检查、修复、入队及回执。首次自动部署不是失败重试。
  const startDeploy = (q: DeployQueue, s: SessionBinding, actor: string, b: Record<string, unknown>, claimAutoDeploy?: () => boolean, expectedWorktree?: { head: string; tree: string }) => {
    const id = s.platformSessionId;
    const since = claimAutoDeploy ? mgr.settings().autoDeploySince ?? undefined : undefined;
    const autoResolver = resolvers.get(q);
    const register = async (job: Preparation) => {
      // 只有失败后的自动重试才占用配额；手动点击重新部署不带这个标记，不受上限影响。
      // Failure deduplication is host-owned in enqueue(), for manual, automatic and CLI requests alike.
      const claim = b["autoRedeploy"] === true ? mgr.claimAutoRedeploy(s.platformSessionId) : undefined;
      if (claim && !claim.allowed) throw new RuntimeError(`本会话自动重新部署已达 ${claim.limit} 次上限，可手动点击「重新部署」`, 409, "RT_AUTO_REDEPLOY_LIMIT");
      let result;
      try {
        result = await q.request({
          session: s, expectedSha: String(b["expectedSha"] ?? ""),
          progress: phase => { job.phase = phase; },
          ...(claimAutoDeploy ? { claimAutoDeploy } : {}),
          ...(expectedWorktree ? { expectedWorktree } : {}),
          ...(s.deployWorktree ? { verifyOwner: () => verifyOwner(s, !!claimAutoDeploy) } : {}),
          ...(typeof b["message"] === "string" ? { message: b["message"] } : {})
        });
      } catch (e) {
        // 部署没有登记成功：退回刚占用的自动部署配额。
        if (claim) mgr.releaseAutoRedeploy(s.platformSessionId);
        if (!autoResolver || !isDeployRepairError(e)) throw e;
        const autoResolve = await autoResolver.begin(s, e, since);
        if (autoResolve.phase === "resolving") q.noteConfirmed?.(id, job.startedAt);
        mgr.emit("directory", {});
        // 手动操作也可能正在轮询同一份准备回执，始终返回对应的预检结果。
        if (e instanceof DeployPreflightRedError) {
          return { preflight: { message: e.message, files: e.files, typecheck: e.red.typecheck, ...(e.committed ? { committed: e.committed } : {}) }, ...(await q.info(s, mgr.activity())), autoResolve, activity: mgr.activity() };
        }
        if (e instanceof DeployConflictError) {
          return { conflict: { message: e.message, conflicts: e.conflicts, ...(e.committed ? { committed: e.committed } : {}) }, ...(await q.info(s, mgr.activity())), autoResolve, activity: mgr.activity() };
        }
        const action = autoResolve.phase === "resolving" ? "已交给会话自动修复，修好后自动重新提交部署，无需再次点击。" : autoResolve.reason;
        throw new RuntimeError(`${e.message}\n${action ?? ""}`.trim(), 409, e.code, { reason: e.message, autoResolve });
      }
      mgr.noteDeployRequest(s.platformSessionId, actor, result, !!claim || !!claimAutoDeploy);
      return { ...result, ...(claim ? { autoRedeploy: claim } : {}), ...(await q.info(s, mgr.activity())), activity: mgr.activity() };
    };
    const preparation: Preparation = { id: randomUUID(), startedAt: new Date().toISOString(), phase: "waiting" };
    const job: { preparation: Preparation; done?: Promise<void> } = { preparation };
    preparing.set(id, job);
    // 列表马上换成「提交中」，不等准备结束进队
    mgr.emit("directory", {});
    const finish = (outcome: { result: unknown } | { error: unknown }) => {
      receipts.set(preparation.id, { session: id, outcome });
      preparing.delete(id);
      setTimeout(() => receipts.delete(preparation.id), 10 * 60_000).unref();
      mgr.emit("directory", {});
    };
    const outcome = register(preparation);
    job.done = outcome.then(result => finish({ result }), error => finish({ error }));
    return { preparation, outcome };
  };
  app.post("/api/runtime-sessions/:id/deploy", guard("control"), (c) => run(c, async () => {
    const { q, s } = await deployTarget(c, true);
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const asyncRequested = c.req.header("Prefer") === "respond-async";
    // 旧客户端还会从渲染函数提交。同一条失败链只允许宿主自动登记，手动点击不带该标记。
    if (b["autoRedeploy"] === true && (s.autoDeployTurnNo || s.turns.at(-1)?.origin?.producer === "harness.deploy-result")) throw new RuntimeError("自动重新部署由服务端处理", 409, "RT_DEPLOY_STALE_RECOMMENDATION");
    const existing = preparing.get(s.platformSessionId)?.preparation;
    if (existing) {
      if (asyncRequested) return c.json({ preparation: existing }, 202);
      throw new RuntimeError("正在准备部署", 409, "RT_DEPLOY_PREPARING");
    }
    const { preparation, outcome } = startDeploy(q, s, ctx.actor(c), b);
    return asyncRequested ? c.json({ preparation }, 202) : outcome;
  }, 201));

  type Observation = { first: number; since: number; origin?: MessageOrigin; check: Awaited<ReturnType<typeof observeDeployTurn>> };
  const observations = new Map<string, Observation>();
  type BaselineWait = NonNullable<SessionBinding["deployBaselineWait"]>;
  const checkCompletedTurn = async (id: string, turnNo: number, wait?: BaselineWait) => {
    const skip = (reason: string) => mgr.store.audit({ type: "auto-deploy-skipped", platformSessionId: id, turnNo, reason });
    const obs = wait ? undefined : observations.get(id);
    if (!obs && !wait) return;
    if (ctx.shutdown?.aborted) return skip("shutdown");
    // 请求已入队但上一次回执可能还在读取 Git。快速修复不能在这个窗口被当作重复提交丢掉。
    const previous = preparing.get(id);
    if (previous && obs?.origin?.producer === "harness.deploy-result") {
      await previous.done;
      if (ctx.shutdown?.aborted || observations.get(id) !== obs) return skip(ctx.shutdown?.aborted ? "shutdown" : "turn-changed");
    }
    const s = mgr.store.binding(id);
    const turn = s?.turns.find(t => t.turnNo === turnNo);
    if (!s || !turn || (obs && (turn.continuationOf ?? turnNo) !== obs.first)) return skip("turn-changed");
    if (obs) observations.delete(id);
    const since = wait?.since ?? obs!.since;
    const repair = wait ? !!wait.retryRequest : obs!.origin?.producer === "harness.deploy-result";
    const retry = repair ? s.autoDeployment : undefined;
    let silent = repair && !!retry && (wait ? wait.retryRequest === retry.requestId : obs!.origin?.causedBy === "deploy:" + retry.requestId);
    let failure: string | undefined;
    let claimBlock: string | undefined;
    try {
      if (preparing.has(id)) return skip("already-preparing");
      if (mgr.settings().autoDeploySince !== since) return skip("setting-changed");
      const blocked = mgr.autoDeployBlockReason(s, turnNo);
      if (wait && blocked === "evidence-running") { silent = true; return "waiting"; }
      if (blocked) return skip(blocked);
      if (turn.status !== "completed" || turn.completionPending) return skip("turn-unfinished");
      if (repair && (!silent || retry?.succeededAt)) return skip("stale-repair");
      // 失败由平台上报的请求与部署历史共同确认。助手文字、旧的失败推荐均不能触发重试。
      const retryCurrent = (q: DeployQueue) => {
        if (!retry) return true;
        const last = q.lastDeploy(id, s.nativeSessionId);
        return last?.requestId === retry.requestId && last.state === "failed" && !last.failureDeterministic && retry.sha.startsWith(last.sha);
      };
      if (retry) {
        const last = queueFor(s)?.lastDeploy(id, s.nativeSessionId);
        if (last?.requestId !== retry.requestId || !retry.sha.startsWith(last.sha)) return skip("stale-repair");
        if (last.state !== "failed" || last.failureDeterministic || retry.gateExhausted) {
          if (last.state === "failed" || last.state === "expired") failure = "部署失败，已停止自动重试。";
          return skip("retry-stopped");
        }
      }
      const resumeQueue = wait && s.deployWorktree && queues.find(q => q.project && q.project.repo === s.deployWorktree!.repoRoot);
      if (wait && !resumeQueue) throw new Error("等待基线的项目已不在部署配置中，请核对工作区。");
      const target: Awaited<ReturnType<Observation["check"]>> = resumeQueue
        ? { queue: resumeQueue } : await obs!.check(mgr.store.events(id), turnNo);
      if (!target) {
        if (retry) failure = "部署失败，未检测到新的修复。";
        return skip("no-deployable-change");
      }
      const q = target.queue;
      const worktree = target.worktree ?? s.deployWorktree;
      if (worktree) checkDeployOwner(mgr.store.allBindings(), id, worktree.path);
      const session = worktree ? { ...s, deployWorktree: worktree } : s;
      const wt = session.worktree ?? session.deployWorktree;
      // 预检和入串行队列之间也可能有外部改写。首次登记与预发等待复用同一份内容快照。
      const [d, tree] = await Promise.all([
        q.info(session), wait ? wait.tree : wt && sessionWorktreeTree(wt.repoRoot, wt.path)
      ]);
      if (d.blockedCode === "RT_DEPLOY_NO_CODE") {
        if (retry) failure = "部署失败，未检测到新的修复。";
        return skip("no-deployable-change");
      }
      silent = true;
      if (ctx.shutdown?.aborted) return skip("shutdown");
      if (preparing.has(id)) return skip("already-preparing");
      if (d.requests.some(r => deployNotifyMatches(r.notifySession, s))) return skip("already-queued");
      if (d.autoResolve?.phase === "needs-human") failure = d.autoResolve.reason ?? "部署失败，请查看会话。";
      if (d.autoResolve?.phase === "resolving" || d.autoResolve?.phase === "needs-human") return skip(d.autoResolve.phase);
      if (d.blockedCode === "RT_DEPLOY_BASE_PENDING" && worktree && d.worktree && tree) {
        if (wait) return "waiting";
        const pending: BaselineWait = { turnNo, since, startedAt: new Date().toISOString(), head: d.worktree.head, tree,
          ...(retry ? { retryRequest: retry.requestId } : {}) };
        if (mgr.settings().autoDeploySince !== since) return skip("setting-changed");
        checkDeployOwner(mgr.store.allBindings(), id, worktree.path);
        const saved = mgr.store.updateBinding(id, b => {
          b.deployWorktree = worktree;
          b.deployBaselineWait = pending;
        }, undefined, { bump: false, guard: b => !b.worktree && (!b.deployWorktree || b.deployWorktree.path === worktree.path) &&
          !mgr.autoDeployBlockReason(b, turnNo) && b.turns.at(-1)?.turnNo === turnNo && !b.deployRounds?.some(r => r.at >= turn.endedAt!) });
        if (saved.deployBaselineWait?.startedAt === pending.startedAt) {
          mgr.recordSystemNotice(id, { idempotencyKey: `auto-deploy-wait-${id}-${turnNo}`,
            text: `${d.reason}上线后平台会自动复核本轮改动。` }, "auto-deploy");
          mgr.emit("directory", {});
        } else skip(mgr.autoDeployBlockReason(saved, turnNo) ?? "baseline-wait-rejected");
        return;
      }
      if (!canRequestDeploy(d) || !d.main) throw new Error(d.reason ?? "无法核实本轮改动，未自动部署。");
      if (d.mode === "worktree" ? !d.worktree?.changes.length && !d.worktree?.ahead : d.live?.sha === d.main.sha) {
        if (retry) failure = "部署失败，未检测到新的修复。";
        else silent = false;
        return skip("no-deployable-change");
      }
      if (retry && (!d.worktree || (!d.worktree.changes.length && d.worktree.head === retry.sha))) {
        failure = "部署失败，未检测到新的修复。";
        return skip("no-repair-change");
      }
      const snapshot = !wait && tree && d.worktree ? { head: d.worktree.head, tree } : undefined;
      const claim = () => {
        if (ctx.shutdown?.aborted || (wait && mgr.isDraining())) { claimBlock = "shutdown"; return false; }
        if (!retryCurrent(q)) { claimBlock = "stale-repair"; return false; }
        return mgr.claimAutoDeploy(id, turnNo, since, worktree, retry?.requestId, wait?.startedAt, reason => { claimBlock = reason; });
      };
      await startDeploy(q, session, "auto-deploy", { expectedSha: target.main ?? d.main.sha, autoRedeploy: !!retry }, claim, snapshot).outcome;
    } catch (error) {
      // 预检已交由原会话跟进，409 是准备回执，不能再报一次自动部署错误。
      if (error instanceof RuntimeError && error.details?.autoResolve) return;
      // 守候进程刚切完版本还会快进 main，下一次用最新基线重新预检，不消费本轮。
      if (wait && error instanceof RuntimeError && (error.code === "RT_DEPLOY_MOVED" || error.code === "RT_DEPLOY_BASE_PENDING")) return "waiting";
      if (error instanceof RuntimeError && error.code === "RT_DEPLOY_STALE_RECOMMENDATION") {
        if (!repair && mgr.settings().autoDeploySince !== since) silent = false;
        return skip(claimBlock ?? "deployment-in-progress");
      }
      if (error instanceof RuntimeError && error.code === "RT_DEPLOY_CONTENT_CHANGED") skip("content-changed");
      const reason = error instanceof Error ? error.message : String(error);
      mgr.store.audit({ type: "auto-deploy-error", platformSessionId: id, turnNo, reason });
      if (queues.some(q => q.autoResolveState(id)?.phase === "resolving" || q.rawRequests?.().some(r => deployNotifyMatches(r.notifySession, s)))) return;
      const current = mgr.store.binding(id);
      if (!current || (current.turns.at(-1)?.turnNo !== turnNo && current.deployBaselineWait?.turnNo !== turnNo) ||
          mgr.settings().autoDeploySince !== since) return;
      silent = true;
      failure = reason;
      mgr.recordSystemNotice(id, { idempotencyKey: `auto-deploy-error-${id}-${turnNo}`, text: `自动部署遇到问题：${reason}` }, "auto-deploy");
    } finally {
      // 先落静默标记再发完成事件。只有核对后无需部署的轮次才重新开放普通通知。
      if (failure) mgr.failAutoDeployment(id, turnNo, failure, retry?.requestId);
      else if (!silent) {
        mgr.store.updateBinding(id, b => {
          const finished = b.turns.find(t => t.turnNo === turnNo);
          if (!finished) return;
          delete finished.suppressNotification;
        }, undefined, { bump: false });
        mgr.emit("session", { platformSessionId: id });
        mgr.emit("directory", {});
      }
    }
  };
  const onTurnComplete = async (id: string, turnNo: number, wait?: BaselineWait) => {
    if (!wait && !observations.has(id)) return;
    return mgr.withAutoDeployCheck(id, turnNo, () => checkCompletedTurn(id, turnNo, wait));
  };
  if (queues.length) {
    // 预热实例与旧实例共享会话存储。只有正在对外服务的实例可以恢复，且每次串行，还有最终的绑定写锁。
    let scanning = false;
    const resumeWaiting = async () => {
      if (scanning || !inboxReady || mgr.isDraining() || ctx.shutdown?.aborted) return;
      scanning = true;
      try {
        // 守候进程若连门禁修复轮都没能派发，只留下 needs-human 文件，不会再有会话事件。
        const waiting = mgr.store.allBindings().filter(b => {
          if (b.deployBaselineWait) return true;
          const r = b.autoDeployment;
          if (b.archived || !r || r.succeededAt || b.deploymentResults?.some(x => x.requestId === r.requestId)) return false;
          const state = queueFor(b)?.autoResolveState(b.platformSessionId);
          return state?.phase === "needs-human" && state.stage === "gate" && !state.source && state.head === r.sha;
        });
        if (!waiting.length || (ctx.submissionsServing && !await ctx.submissionsServing())) return;
        for (const b of waiting) {
          if (ctx.shutdown?.aborted || mgr.isDraining()) return;
          const id = b.platformSessionId, wait = b.deployBaselineWait;
          if (preparing.has(id)) continue;
          const queue = queueFor(b);
          if (!wait) {
            const r = b.autoDeployment!, state = queue?.autoResolveState(id);
            const last = queue?.lastDeploy(id, b.nativeSessionId);
            const turnNo = b.autoDeployTurnNo ?? b.turns.at(-1)?.turnNo;
            if (turnNo && state?.phase === "needs-human" && state.head === r.sha && last?.state === "failed" &&
                last.requestId === r.requestId && r.sha.startsWith(last.sha)) {
              mgr.failAutoDeployment(id, turnNo, undefined, r.requestId);
            }
            continue;
          }
          const project = queue?.project;
          if (wait.since === mgr.settings().autoDeploySince && project && b.deployWorktree?.repoRoot === project.repo &&
              await stillWaitingForBaseline(project, b.deployWorktree)) continue;
          const result = await onTurnComplete(id, wait.turnNo, wait);
          if (result === "waiting" || ctx.shutdown?.aborted || mgr.isDraining() || preparing.has(id)) continue;
          if (mgr.store.binding(id)?.deployBaselineWait?.startedAt === wait.startedAt) {
            mgr.store.updateBinding(id, x => { delete x.deployBaselineWait; }, undefined, { bump: false,
              guard: x => x.deployBaselineWait?.startedAt === wait.startedAt });
            mgr.emit("directory", {});
          }
        }
      } finally { scanning = false; }
    };
    const resumeTimer = setInterval(() => { void resumeWaiting().catch(err => console.error("部署基线复核失败", err)); }, 5000);
    resumeTimer.unref();
    ctx.shutdown?.addEventListener("abort", () => clearInterval(resumeTimer), { once: true });
    mgr.setAutoDeployObserver({
      primaryRepo: ctx.deployQueue?.project?.repo,
      pending: (id, first) => observations.get(id)?.first === first,
      async start(s, turnNo, origin) {
        const first = s.turns.at(-1)?.continuationOf ?? turnNo;
        const id = s.platformSessionId;
        if (observations.get(id)?.first === first) return;
        const since = mgr.settings().autoDeploySince;
        if (!since || ctx.shutdown?.aborted) return;
        const check = await observeDeployTurn(queues, s, first).catch(error => async () => { throw error; });
        if (observations.size >= 512) observations.delete(observations.keys().next().value!);
        observations.set(id, { first, since, check, origin });
      },
      complete(id, turnNo) {
        void onTurnComplete(id, turnNo).catch(error => console.error("自动部署通知失败", id, error));
      }
    });
    ctx.shutdown?.addEventListener("abort", () => { mgr.setAutoDeployObserver(undefined); observations.clear(); }, { once: true });
  }
  app.post("/api/runtime-sessions/:id/deploy-rollback", guard("control"), (c) => run(c, async () => {
    const { q, s } = await deployTarget(c);
    const b = await c.req.json<Record<string, unknown>>();
    const result = await q.rollback({ session: s, expectedLive: String(b["expectedLive"] || ""), expectedSha: String(b["expectedSha"] || "") });
    return { ...result, ...(await q.info(s, mgr.activity())), activity: mgr.activity() };
  }, 201));
  app.delete("/api/runtime-sessions/:id/deploy/:requestId", guard("control"), (c) => run(c, async () => {
    const { q, s } = await deployTarget(c);
    const info = await q.info(s);
    if (!info.requests.some(r => r.id === param(c, "requestId") && r.notifySession === s.platformSessionId)) throw new RuntimeError("没有这个会话的部署请求", 404, "RT_NOT_FOUND");
    return { cancelled: q.cancel(param(c, "requestId")), ...(await q.info(s, mgr.activity())), activity: mgr.activity() };
  }));

  /* ------------------------------ 平台设置：部署历史 ------------------------------ */

  // 只读守候进程追加的 history.log；会话标题从平台自己的会话绑定里补，点击可回到对应会话。
  app.get("/api/platform/deployments", guard("history"), (c) => run(c, async () => {
    const params = new URL(c.req.url).searchParams;
    const limit = Math.max(1, Math.min(500, Number(params.get("limit")) || 200));
    const offset = Math.max(0, Math.min(100000, Math.floor(Number(params.get("offset")) || 0)));
    let timeZone = params.get("tz") || undefined;
    if (timeZone) {
      try { timeZone = new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone; }
      catch { timeZone = "UTC"; }
    }
    const allBindings = mgr.store.allBindings();
    const bindings = new Map(allBindings.map((b) => [b.platformSessionId, b]));
    const byNative = new Map(allBindings.flatMap((b) => (b.nativeSessionId ? [[b.nativeSessionId, b] as const] : [])));
    const bindingOf = (id: string | null | undefined) => (id ? bindings.get(id) ?? byNative.get(id) : undefined);
    const history = readDeployHistory(undefined, {
      limit,
      offset,
      timeZone,
      runtimeFor: (sessionId) => (sessionId ? bindingOf(sessionId)?.runtimeKind : undefined),
    });
    const sessionOf = (id: string | null) => {
      const b = bindingOf(id);
      if (!id || !b) return null;
      return {
        id: b.platformSessionId,
        title: b.title || "未命名会话",
        runtimeKind: b.runtimeKind,
        status: b.status,
        archived: !!b.archived,
        href: `#/rt/${encodeURIComponent(b.platformSessionId)}`,
      };
    };
    return {
      ...history,
      progress: deploymentProgress({ id: params.get("requestId") || "", startedAt: params.get("startedAt") || undefined }, undefined, mgr.activity()),
      entries: history.entries.map((entry) => ({ ...entry, session: sessionOf(entry.sessionId) })),
      active: history.active.map((entry) => ({ ...entry, session: sessionOf(entry.sessionId) })),
    };
  }));

  // 已结束部署的流程步骤存档（部署结果通知里的「部署详情」用）；旧部署没有存档，run 为 null
  app.get("/api/platform/deployments/runs/:sha", guard("history"), (c) => run(c, async () => ({ run: readDeploymentRun(c.req.param("sha") ?? "") ?? null })));

  /* ------------------------------ 部署排空（仅本机） ------------------------------ */

  app.get("/api/runtime/activity", guard("local"), (c) => c.json(activity()));
  app.post("/api/runtime/drain", guard("local"), (c) => run(c, async () => {
    const b = await c.req.json<{ release?: boolean; force?: boolean; reason?: string; finishQueued?: boolean }>().catch(() => ({} as { release?: boolean; force?: boolean; reason?: string; finishQueued?: boolean }));
    if (b.release) { mgr.setDraining(false); return { ...activity(), released: true }; }
    mgr.setDraining(true, b.finishQueued === true);
    if (b.force) return { ...(await mgr.forceStop(b.reason || "强制部署：服务重启中断", "deploy")), ...mgr.activity() };
    return activity();
  }));
}
