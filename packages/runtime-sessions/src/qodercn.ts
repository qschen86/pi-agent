/**
 * QoderCN CLI（qodercn / qoderclicn）驱动：经 `qodercn --acp` 的 Agent Client Protocol（stdio JSON-RPC）。
 *
 * 协议事实来自真实 qoderclicn 1.1.103 的实测：
 *  - 旧版 QODER_AGENT_SDK_ENTRYPOINT worker 已在 1.1.103 下线（sdk_worker_removed），`--acp` 是官方一等协议；
 *  - 登录态由只读命令 `qodercn status -o json` 读取（返回 logged_in / username / user_type / version）；
 *  - 账户额度由只读伪终端运行 `qodercn -i "/usage"` 读取（返回套餐名、到期时间、套餐/加量包已用与总额，不触发模型调用）；
 *  - 会话 ID 由 QoderCN 在 session/new 时分配（不预分配），持久化落在 `~/.qoder-cn/projects/<encoded-cwd>/<sessionId>.jsonl`；
 *  - session/new 返回原生权限模式（default / acceptEdits / auto / dontAsk / yolo）与动态模型列表；
 *  - 执行命令 / 写文件前发 session/request_permission（proceed_always / proceed_once / cancel）；
 *  - session/prompt 响应带 stopReason、userMessageId、usage 与 _meta.quota；session/cancel 中断本轮；
 *  - ACP 系统提示词追加当前版本未开放，按 F01 诚实标注 unsupported，不造假。
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { AcpClient } from "./antigravity-client.js";
import { allowlistedEnv, RpcError } from "./codex-client.js";
import type { NotificationMsg, ServerRequestMsg } from "./codex-client.js";
import { underRoots } from "./codex.js";
import { cap, capabilitySignature, DriverStageError } from "./driver.js";
import type { DriverApproval, DriverEvent, HistoryItem, HistoryRead, NativeFingerprint, ProbeOutcome, RuntimeDriver, StartTurnArgs, TurnHandle, TurnResult, TurnSink } from "./driver.js";
import { antigravityBrowserMcpArgs, antigravityCapabilityMcp } from "./mcp-access.js";
import { defaultPermissionMode, permissionOption, permissionOptions } from "./permissions.js";
import { elicitationForm, questionsText } from "./questions.js";
import { bounded, LIMITS, stringifyInput } from "./redact.js";
import type { Capability, CapabilityName, ModelOption, UsageRecord } from "./types.js";
import { CAPABILITIES } from "./types.js";

const run = promisify(execFile);

export const QODERCN_PARSER = "qodercn-acp@1";
export const QODERCN_LINGER_MS = 10 * 60_000;
const FORCE_FINISH_MS = 8_000;

const MODE_ID: Record<string, string> = {
  default: "default",
  acceptEdits: "acceptEdits",
  auto: "auto",
  dontAsk: "dontAsk",
  bypassPermissions: "yolo"
};

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? v as Json : {});
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SESSION_ID = /^[A-Za-z0-9_-]+$/;

export interface QoderCnStatus {
  loggedIn: boolean;
  version?: string;
  username?: string;
  userType?: string;
  loginMethod?: string;
  authSource?: string;
  accountType?: string;
}

export function parseQoderCnStatus(stdout: string): QoderCnStatus {
  let raw: unknown;
  try { raw = JSON.parse(stdout); } catch {
    // 兼容文本输出兜底（旧版或异常输出）
    const version = /^Version:\s*(.+)$/m.exec(stdout)?.[1]?.trim();
    const username = /^Username:\s*(.+)$/m.exec(stdout)?.[1]?.trim();
    const userType = /^User Type:\s*(.+)$/m.exec(stdout)?.[1]?.trim();
    const loginMethod = /^Login Method:\s*(.+)$/m.exec(stdout)?.[1]?.trim();
    const authSource = /^Auth Source:\s*(.+)$/m.exec(stdout)?.[1]?.trim();
    return {
      loggedIn: Boolean(username),
      ...(version ? { version } : {}),
      ...(username ? { username } : {}),
      ...(userType ? { userType } : {}),
      ...(loginMethod ? { loginMethod } : {}),
      ...(authSource ? { authSource } : {})
    };
  }
  const data = obj(raw);
  return {
    loggedIn: data["logged_in"] === true,
    ...(str(data["version"]) ? { version: str(data["version"])!.trim() } : {}),
    ...(str(data["username"]) ? { username: str(data["username"])!.trim() } : {}),
    ...(str(data["user_type"]) ? { userType: str(data["user_type"])!.trim() } : {}),
    ...(str(data["login_method"]) ? { loginMethod: str(data["login_method"])!.trim() } : {}),
    ...(str(data["auth_source"]) ? { authSource: str(data["auth_source"])!.trim() } : {}),
    ...(str(data["account_type"]) ? { accountType: str(data["account_type"])!.trim() } : {})
  };
}

export interface QoderCnDriverOptions {
  binaryPath?: string;
  home?: string;
  env?: Record<string, string>;
  lingerMs?: number;
  quotaTimeoutMs?: number;
  /** 测试替身：替换伪终端执行 `qodercn -i "/usage"` 的原始输出读取 */
  quotaReader?: (binaryPath: string, opts: { cwd: string; env: Record<string, string>; timeoutMs: number }) => Promise<string>;
  stateDir?: string;
}

interface ActiveTurn {
  client: AcpClient;
  sessionId: string;
  sink: TurnSink;
  clientMessageId: string;
  model?: string;
  browserSocket?: string;
  browserOutputLines: number;
  message: string;
  lastMessage: string;
  thought: string;
  messageNo: number;
  thoughtNo: number;
  lastText: "message" | "thought" | null;
  contextUsed?: number;
  contextSize?: number;
  readOnly: boolean;
  tools: Map<string, Json>;
  approvals: Map<string, AbortController>;
  finish: (r: TurnResult) => void;
  settled: boolean;
  cancelled: boolean;
}

export class QoderCnDriver implements RuntimeDriver {
  readonly kind = "qodercn" as const;
  readonly capabilitySignature = capabilitySignature([
    "create", "read", "stream", "resume", "interrupt", "approval", "usage", "rateLimits", "imageInput"
  ]);
  private turnClient?: AcpClient;
  private historyClient?: AcpClient;
  private readonly active = new Map<string, ActiveTurn>();
  private readonly starting = new Set<string>();
  private readonly collectors = new Map<string, (update: Json) => void>();
  private readonly lingerTimers = new Map<AcpClient, NodeJS.Timeout>();
  private readonly openSessions = new Map<AcpClient, Map<string, { mode?: string; model?: string }>>();
  private readonly lastFingerprint = new Map<string, string>();

  constructor(private readonly opts: QoderCnDriverOptions = {}) {}

  private get home(): string { return this.opts.home ?? homedir(); }
  private get dataDir(): string { return join(this.home, ".qoder-cn"); }
  private get probeDir(): string { return this.opts.stateDir ?? join(tmpdir(), "pi-agent-qodercn-probe"); }

  private processEnv(): Record<string, string> {
    return this.opts.env ? { ...this.opts.env, HOME: this.home } : allowlistedEnv({ HOME: this.home });
  }

  resolveBinary(): string | undefined {
    const pinned = this.opts.binaryPath ?? process.env["PI_AGENT_QODERCN_BIN"];
    if (pinned) return pinned.startsWith("/") && existsSync(pinned) ? pinned : undefined;
    const versionFile = join(this.dataDir, "bin", "qoderclicn", "version.txt");
    let versionedBin: string | undefined;
    try {
      const v = readFileSync(versionFile, "utf8").trim();
      if (v) versionedBin = join(this.dataDir, "bin", "qoderclicn", `qoderclicn-${v}`);
    } catch { /* ignore */ }
    const candidates = [
      join(this.dataDir, "entry", "qodercn"),
      join(this.home, ".local", "bin", "qoderclicn"),
      join(this.dataDir, "bin", "qoderclicn", "qoderclicn"),
      ...(versionedBin ? [versionedBin] : []),
      ...(process.env["PATH"] ?? "").split(":").filter(Boolean).flatMap((d) => [join(d, "qodercn"), join(d, "qoderclicn")])
    ];
    return candidates.find((c): c is string => !!c && c.startsWith("/") && existsSync(c));
  }

  binaryStamp(): { path: string; mtimeMs: number } | undefined {
    const bin = this.resolveBinary();
    if (!bin) return undefined;
    try {
      let mtimeMs = statSync(bin).mtimeMs;
      // qodercn wrapper 脚本在升级 CLI 时可能不变，额外检查 version.txt 的 mtime 以触发自动重新 probe
      const versionFile = join(this.dataDir, "bin", "qoderclicn", "version.txt");
      if (existsSync(versionFile)) {
        const vm = statSync(versionFile).mtimeMs;
        if (vm > mtimeMs) mtimeMs = vm;
      }
      return { path: bin, mtimeMs };
    } catch {
      return undefined;
    }
  }

  /* ------------------------------ 进程管理 ------------------------------ */

  private async ensureClient(slot: "turn" | "history"): Promise<AcpClient> {
    const existing = slot === "turn" ? this.turnClient : this.historyClient;
    if (existing?.alive) { this.armLinger(existing); return existing; }
    const bin = this.resolveBinary();
    if (!bin) throw new Error("找不到 qodercn：请先安装 Qoder CLI CN（https://docs.qoder.cn/cli/what-is-qoder-cli-cn）");
    mkdirSync(this.probeDir, { recursive: true });
    const client = new AcpClient({
      binaryPath: bin,
      // 平台浏览器、交互卡片与网关入口在 dontAsk 模式也可调用。网关在宿主内逐次鉴权。
      args: slot === "turn" ? ["--acp", "--allowed-tools", "mcp__platform_browser__browser", "--allowed-tools", "mcp__platform_browser__platform_ui",
        "--allowed-tools", "mcp__capability_gateway__capability_search", "--allowed-tools", "mcp__capability_gateway__capability_describe", "--allowed-tools", "mcp__capability_gateway__capability_invoke"] : ["--acp"],
      cwd: this.probeDir,
      env: this.processEnv(),
      requestTimeoutMs: 60_000,
      label: "QoderCN ACP",
      clientCapabilities: {}
    });
    client.on("notification", (m: NotificationMsg) => this.onNotification(client, m));
    client.on("request", (m: ServerRequestMsg) => this.onServerRequest(client, m));
    client.on("exit", (info: { code: number | null; signal: string | null; stderrTail: string }) => this.onClientExit(client, info));
    client.on("error", () => { /* exit 事件统一处理 */ });
    if (slot === "turn") this.turnClient = client;
    else this.historyClient = client;
    try { await client.start(); }
    catch (e) {
      if (slot === "turn") this.turnClient = undefined;
      else this.historyClient = undefined;
      client.stop();
      throw e;
    }
    this.armLinger(client);
    return client;
  }

  private armLinger(client: AcpClient): void {
    const old = this.lingerTimers.get(client);
    if (old) clearTimeout(old);
    const t = setTimeout(() => {
      if ([...this.active.values()].some((a) => a.client === client) || this.starting.size) {
        this.armLinger(client);
        return;
      }
      this.lingerTimers.delete(client);
      client.stop();
    }, this.opts.lingerMs ?? QODERCN_LINGER_MS);
    t.unref();
    this.lingerTimers.set(client, t);
  }

  private onClientExit(client: AcpClient, info: { code: number | null; signal: string | null; stderrTail: string }): void {
    const t = this.lingerTimers.get(client);
    if (t) clearTimeout(t);
    this.lingerTimers.delete(client);
    this.openSessions.delete(client);
    if (this.turnClient === client) this.turnClient = undefined;
    if (this.historyClient === client) this.historyClient = undefined;
    for (const a of [...this.active.values()]) {
      if (a.client !== client) continue;
      const how = `qodercn 进程已退出（${info.code ?? info.signal ?? "?"}）`;
      a.finish({ status: "interrupted", reason: `${how}${info.stderrTail ? `：${info.stderrTail.slice(-300)}` : ""}`, processEnded: how });
    }
  }

  /* ------------------------------ 探测 ------------------------------ */

  async probe(): Promise<ProbeOutcome> {
    const permissionOpts = permissionOptions("qodercn");
    const permissions = permissionOption("qodercn", defaultPermissionMode("qodercn"))!;
    const unknownCaps = Object.fromEntries(CAPABILITIES.map((k) => [k, cap("unknown", "未探测")])) as Record<CapabilityName, Capability>;
    const bin = this.resolveBinary();
    if (!bin) {
      return {
        state: "not-installed",
        stateReason: "服务进程环境里找不到 qodercn（已查 ~/.qoder-cn/entry、~/.local/bin 与 PATH）。请先安装 Qoder CLI CN。",
        capabilities: unknownCaps,
        models: [],
        configSummary: [],
        permissions,
        permissionOptions: permissionOpts
      };
    }

    let statusOut = "";
    try {
      statusOut = (await run(bin, ["status", "-o", "json"], { timeout: 10_000, env: this.processEnv() })).stdout.trim();
    } catch (e) {
      // 回退查 --version 确认是否可执行
      let ver = "";
      try { ver = (await run(bin, ["--version"], { timeout: 10_000, env: this.processEnv() })).stdout.trim(); } catch { /* ignore */ }
      return {
        state: "error",
        stateReason: `qodercn status 失败：${(e as Error).message}`,
        binaryPath: bin,
        ...(ver ? { binaryVersion: ver } : {}),
        capabilities: unknownCaps,
        models: [],
        configSummary: [`CLI ${ver || "未知"}（${bin}）`],
        permissions,
        permissionOptions: permissionOpts
      };
    }

    const status = parseQoderCnStatus(statusOut);
    let version = status.version ?? "";
    if (!version) {
      try { version = (await run(bin, ["--version"], { timeout: 10_000, env: this.processEnv() })).stdout.trim(); } catch { /* ignore */ }
    }

    if (!status.loggedIn) {
      return {
        state: "needs-login",
        stateReason: "QoderCN 未登录：请在本机终端运行 qodercn login 完成浏览器登录后，再点击「重新检查」",
        binaryPath: bin,
        ...(version ? { binaryVersion: version } : {}),
        capabilities: unknownCaps,
        models: [],
        configSummary: [`CLI ${version || "未知"}（${bin}）`, "登录方式：在终端运行 qodercn login"],
        permissions,
        permissionOptions: permissionOpts
      };
    }

    let client: AcpClient;
    try { client = await this.ensureClient("history"); }
    catch (e) {
      return {
        state: "error",
        stateReason: (e as Error).message,
        binaryPath: bin,
        ...(version ? { binaryVersion: version } : {}),
        capabilities: unknownCaps,
        models: [],
        configSummary: [`CLI ${version || "未知"}（${bin}）`],
        permissions,
        permissionOptions: permissionOpts
      };
    }

    const init = client.initializeResult ?? {};
    const agentCaps = obj(init["agentCapabilities"]);
    const sessionCaps = obj(agentCaps["sessionCapabilities"]);
    const promptCaps = obj(agentCaps["promptCapabilities"]);

    let created: Json;
    try { created = await this.openProbeSession(client); }
    catch (e) {
      const message = (e as Error).message;
      const loginRelated = /auth|login|log in|sign.?in|credential|oauth|unauthori[sz]ed|401/i.test(message);
      return {
        state: loginRelated ? "needs-login" : "error",
        stateReason: loginRelated
          ? "QoderCN 登录状态已失效：请在本机终端运行 qodercn login 重新登录后，再点击「重新检查」"
          : `session/new 失败：${message}`,
        binaryPath: bin,
        ...(version ? { binaryVersion: version } : {}),
        capabilities: unknownCaps,
        models: [],
        configSummary: [`CLI ${version || "未知"}（${bin}）`],
        permissions,
        permissionOptions: permissionOpts
      };
    }

    const imageSupported = promptCaps["image"] === true;
    const models = parseQoderCnModels(created, imageSupported);
    const has = (k: string) => k in sessionCaps;
    const capabilities: Record<CapabilityName, Capability> = {
      create: cap("supported", "session/new 已实际创建会话", version),
      read: agentCaps["loadSession"] === true || has("load")
        ? cap("supported", "本地 JSONL 记录与 session/load 历史回放", version)
        : cap("unsupported", "qodercn 未声明 session/load", version),
      stream: cap("supported", "session/update 流式通知（文字、思考、工具调用）", version),
      resume: has("resume") ? cap("supported", "session/resume 可在新进程里恢复同一会话", version) : cap("unsupported", "qodercn 未声明 session/resume", version),
      interrupt: cap("supported", "session/cancel 中断当前轮次", version),
      approval: cap("supported", "session/request_permission（proceed_once / proceed_always / cancel）", version),
      usage: cap("supported", "session/prompt 响应与 usage_update 报告单轮用量", version),
      rateLimits: cap("supported", "只读 qodercn -i /usage（伪终端）：读取套餐与加量包额度及到期时间", version),
      roleInstructions: cap("unsupported", "QoderCN ACP 模式暂未开放系统提示词追加参数", version),
      imageInput: imageSupported ? cap("supported", "promptCapabilities.image", version) : cap("unsupported", "qodercn 未声明图片输入", version)
    };

    const missing = (["create", "stream", "resume", "interrupt", "approval"] as CapabilityName[]).filter((k) => capabilities[k].status !== "supported");
    const accountLabel = [status.username, status.userType].filter(Boolean).join(" · ") || "QoderCN 账号";
    const identity: ProbeOutcome["identity"] = {
      ...(status.username ? { stableAccountId: `qodercn:${status.username}` } : {}),
      authMode: status.loginMethod ?? "browser",
      summary: accountLabel,
      source: "qodercn status -o json",
      fingerprint: `qodercn|${status.username ?? "local"}|${status.authSource ?? "local"}`
    };
    const agentInfo = obj(init["agentInfo"]);
    const rateLimit = missing.length ? undefined : await this.rateLimits().catch(() => undefined);

    return {
      authVerified: true,
      state: missing.length ? "incompatible" : "executable",
      stateReason: missing.length ? `所选版本缺少必需能力：${missing.join("、")}` : "协议已核对，登录有效，可创建会话",
      binaryPath: bin,
      ...(version ? { binaryVersion: version } : {}),
      capabilities,
      models,
      identity,
      ...(rateLimit ? { rateLimit } : {}),
      configSummary: [
        `CLI ${version || "未知"}（${bin}）`,
        `账号：${accountLabel}（${status.loginMethod ?? "browser"} 登录）；账户额度经 qodercn -i /usage 读取`,
        "对话历史保存在 ~/.qoder-cn/projects；MCP、skills、插件按 QoderCN 原生规则加载",
        `协议：${str(agentInfo["title"]) ?? str(agentInfo["name"]) ?? "Qoder CLI CN"} ${str(agentInfo["version"]) ?? version}`.trim()
      ],
      permissions,
      permissionOptions: permissionOpts
    };
  }

  private async openProbeSession(client: AcpClient): Promise<Json> {
    const dir = this.probeDir;
    mkdirSync(dir, { recursive: true });
    const idFile = join(dir, "session-id");
    const saved = existsSync(idFile) ? readFileSync(idFile, "utf8").trim() : "";
    if (SAFE_SESSION_ID.test(saved)) {
      try { return obj(await client.request("session/resume", { sessionId: saved, cwd: dir, mcpServers: [] }, 30_000)); } catch { /* 会话文件被清理或登录失效，重新创建 */ }
    }
    const created = obj(await client.request("session/new", { cwd: dir, mcpServers: [] }, 30_000));
    const id = str(created["sessionId"]);
    if (id) writeFileSync(idFile, id, { mode: 0o600 });
    return created;
  }

  async rateLimits(): Promise<ProbeOutcome["rateLimit"]> {
    const bin = this.resolveBinary();
    if (!bin) throw new Error("找不到 qodercn，无法读取账户额度");
    const timeoutMs = this.opts.quotaTimeoutMs ?? 15_000;
    const reader = this.opts.quotaReader ?? readQoderCnUsageViaPty;
    let raw: string;
    try {
      raw = await reader(bin, { cwd: this.home, env: { ...this.processEnv(), TERM: "xterm-256color" }, timeoutMs });
    } catch (e) {
      throw new Error((e as { killed?: boolean }).killed ? "QoderCN 额度读取超时，请稍后重试" : `QoderCN 额度读取失败：${(e as Error).message}`);
    }
    return parseQoderCnQuota(raw);
  }

  /* ------------------------------ 执行 ------------------------------ */

  async startTurn(args: StartTurnArgs, sink: TurnSink): Promise<TurnHandle> {
    const id = args.nativeSessionId;
    if (id && (this.active.has(id) || this.starting.has(id))) throw new DriverStageError("QoderCN 会话已有进行中的轮次", "create", id, true);
    if (args.evaluation) throw new DriverStageError("QoderCN 暂不支持评测任务", "create", id, true);
    if (id) this.starting.add(id);
    try { return await this.startOwnedTurn(args, sink); }
    finally { if (id) this.starting.delete(id); }
  }

  private async startOwnedTurn(args: StartTurnArgs, sink: TurnSink): Promise<TurnHandle> {
    let client: AcpClient;
    try { client = await this.ensureClient("turn"); }
    catch (e) { throw new DriverStageError((e as Error).message, "spawn", args.nativeSessionId, true); }

    const mcpServers = [
      ...(args.platformBrowser && !args.readOnlyRoom ? [{
        name: "platform_browser",
        command: process.execPath,
        args: antigravityBrowserMcpArgs(args.platformBrowser),
        env: []
      }] : []),
      ...(args.capabilityGateway && !args.readOnlyRoom && args.platformSessionId ? [antigravityCapabilityMcp(args.capabilityGateway, args.platformSessionId)] : [])
    ];

    let sessionId = args.nativeSessionId;
    let opened: Json = {};
    const clientSessions = this.openSessions.get(client) ?? new Map<string, { mode?: string; model?: string }>();
    this.openSessions.set(client, clientSessions);
    let sessionState = sessionId ? clientSessions.get(sessionId) : undefined;
    try {
      if (sessionId) {
        if (!sessionState) {
          try {
            opened = obj(await client.request("session/resume", { sessionId, cwd: args.workspace, mcpServers }, 60_000));
            const got = str(opened["sessionId"]);
            if (got && got !== sessionId) throw new Error(`session/resume 返回了另一个会话（${got}），不静默改绑`);
          } catch (e) {
            if (!/already open/i.test((e as Error).message)) throw e;
          }
          sessionState = {
            mode: str(obj(opened["modes"])["currentModeId"]),
            model: str(obj(opened["models"])["currentModelId"])
          };
          clientSessions.set(sessionId, sessionState);
        }
      } else {
        opened = obj(await client.request("session/new", { cwd: args.workspace, mcpServers }, 60_000));
        sessionId = str(opened["sessionId"]);
        if (!sessionId) throw new Error("session/new 没有返回会话 ID");
        if (this.active.has(sessionId)) throw new DriverStageError("QoderCN 返回了已被其他操作占用的会话", "create", undefined, true);
        sessionState = {
          mode: str(obj(opened["modes"])["currentModeId"]),
          model: str(obj(opened["models"])["currentModelId"])
        };
        clientSessions.set(sessionId, sessionState);
      }
    } catch (e) {
      if (e instanceof DriverStageError) throw e;
      throw new DriverStageError(`${args.nativeSessionId ? "恢复" : "创建"} QoderCN 会话失败：${(e as Error).message}`, "create", args.nativeSessionId);
    }

    const sid = sessionId;
    const currentMode = sessionState?.mode;
    const currentModel = sessionState?.model;

    try {
      const wantMode = args.readOnlyRoom
        ? "dontAsk"
        : (MODE_ID[args.permissionMode ?? defaultPermissionMode("qodercn")] ?? "auto");
      if (wantMode !== currentMode) {
        await client.request("session/set_mode", { sessionId: sid, modeId: wantMode }, 20_000);
        if (sessionState) sessionState.mode = wantMode;
      }
      if (args.model && args.model !== currentModel) {
        await client.request("session/set_model", { sessionId: sid, modelId: args.model }, 20_000);
        if (sessionState) sessionState.model = args.model;
      }
    } catch (e) {
      throw new DriverStageError(`设置 QoderCN 会话参数失败：${(e as Error).message}`, "create", sid, true);
    }

    const effectiveModel = args.model ?? currentModel;
    sink.nativeSession(sid, {
      ...(effectiveModel ? { effectiveModel } : {}),
      modelSource: args.nativeSessionId ? "session/resume 响应" : "session/new 响应"
    });
    sink.nativeTurn(args.clientMessageId);

    let finish!: (r: TurnResult) => void;
    const done = new Promise<TurnResult>((res) => { finish = res; });
    const turn: ActiveTurn = {
      client,
      sessionId: sid,
      sink,
      clientMessageId: args.clientMessageId,
      ...(effectiveModel ? { model: effectiveModel } : {}),
      ...(args.platformBrowser && !args.readOnlyRoom ? { browserSocket: args.platformBrowser.socketPath } : {}),
      browserOutputLines: 0,
      message: "",
      lastMessage: "",
      thought: "",
      messageNo: 0,
      thoughtNo: 0,
      lastText: null,
      readOnly: args.readOnlyRoom === true,
      tools: new Map(),
      approvals: new Map(),
      settled: false,
      cancelled: false,
      finish: (r) => {
        if (turn.settled) return;
        turn.settled = true;
        this.flushText(turn);
        if (this.active.get(sid) === turn) this.active.delete(sid);
        for (const [, ac] of turn.approvals) ac.abort();
        turn.approvals.clear();
        finish(r);
      }
    };
    this.active.set(sid, turn);

    const prompt: Json[] = [
      { type: "text", text: args.prompt },
      ...(args.images ?? []).map((i) => ({ type: "image", mimeType: i.mimeType, data: i.data }))
    ];
    let promptRequest: Promise<unknown>;
    try {
      promptRequest = client.request("session/prompt", {
        sessionId: sid,
        ...(UUID.test(args.clientMessageId) ? { messageId: args.clientMessageId } : {}),
        prompt
      }, 0);
    } catch (e) {
      this.active.delete(sid);
      throw new DriverStageError(`发送 QoderCN 输入失败：${(e as Error).message}`, "dispatch", sid);
    }

    promptRequest.then((r) => {
      const res = obj(r);
      const usage = obj(res["usage"]);
      const quota = obj(obj(res["_meta"])["quota"]);
      const record = qodercnUsage(usage, quota, turn.clientMessageId, turn.model, new Date().toISOString());
      if (record) {
        sink.usage({
          ...record,
          ...(turn.contextUsed ? { contextTokens: turn.contextUsed } : {}),
          ...(turn.contextSize ? { contextWindow: turn.contextSize } : {})
        });
      }
      const stop = str(res["stopReason"]) ?? "end_turn";
      const status: TurnResult["status"] = stop === "end_turn" ? "completed" : stop === "cancelled" ? "cancelled" : "failed";
      turn.finish({ status, ...(status === "failed" ? { reason: `qodercn 结束原因：${stop}` } : {}), terminalObserved: true });
    }, (e: Error) => {
      // 没用量了（403 + pricingUrl）：归成额度失败——平台记「被中断」，提示升级 / 充值，并且不排自动续聊。
      const quota = parseQoderCnQuotaRejection(e.message);
      if (quota) {
        turn.finish({ status: "failed", reason: qoderCnQuotaReason(quota.pricingUrl), code: "usageLimitExceeded", terminalObserved: true });
        return;
      }
      const rpc = e instanceof RpcError;
      if (rpc && e.code !== undefined) turn.finish({ status: "failed", reason: e.message, code: String(e.code), terminalObserved: true });
      else turn.finish({ status: "failed", reason: e.message });
    });

    return {
      done,
      interrupt: async () => {
        if (turn.settled) return;
        turn.cancelled = true;
        try { client.notify("session/cancel", { sessionId: sid }); } catch { /* 进程已退出 */ }
        const timer = setTimeout(() => turn.finish({ status: "interrupted", reason: "已请求停止，qodercn 未在时限内确认；本轮可能仍在执行" }), FORCE_FINISH_MS);
        timer.unref();
        await done;
        clearTimeout(timer);
      }
    };
  }

  /* ------------------------------ 通知投影 ------------------------------ */

  private onNotification(client: AcpClient, m: NotificationMsg): void {
    if (m.method !== "session/update") return;
    const sid = str(m.params["sessionId"]);
    const update = obj(m.params["update"]);
    if (!sid) return;
    const collector = this.collectors.get(sid);
    if (collector && client === this.historyClient) { collector(update); return; }
    const turn = this.active.get(sid);
    if (!turn || turn.client !== client) return;
    this.projectUpdate(turn, update);
  }

  private eventBase(turn: ActiveTurn, key: string, partial: boolean): Pick<DriverEvent, "key" | "source" | "parserVersion" | "partial" | "availability"> {
    return { key: `qodercn:${turn.sessionId}:${turn.clientMessageId}:${key}`, source: "stream", parserVersion: QODERCN_PARSER, partial, availability: "recorded" };
  }

  private flushText(turn: ActiveTurn): void {
    if (turn.thought) {
      const b = bounded(turn.thought.trim(), LIMITS.message);
      turn.sink.event({ ...this.eventBase(turn, `thought${turn.thoughtNo}`, false), kind: "reasoning", role: "assistant", text: b.text, ...(b.truncated ? { truncated: b.truncated } : {}), occurredAt: new Date().toISOString() });
      turn.thought = "";
      turn.thoughtNo++;
    }
    if (turn.message) {
      turn.lastMessage = turn.message;
      const b = bounded(turn.message, LIMITS.message);
      turn.sink.event({ ...this.eventBase(turn, `msg${turn.messageNo}`, false), kind: "message", role: "assistant", text: b.text, ...(b.truncated ? { truncated: b.truncated } : {}), ...(b.redactions ? { redactions: b.redactions } : {}), occurredAt: new Date().toISOString() });
      turn.message = "";
      turn.messageNo++;
    }
    turn.lastText = null;
  }

  private projectUpdate(turn: ActiveTurn, update: Json): void {
    const kind = str(update["sessionUpdate"]);
    const text = str(obj(update["content"])["text"]) ?? "";
    switch (kind) {
      case "agent_message_chunk":
        if (turn.lastText === "thought") this.flushText(turn);
        turn.lastText = "message";
        turn.message += text;
        turn.sink.event({ ...this.eventBase(turn, `msg${turn.messageNo}`, true), kind: "message", role: "assistant", text: bounded(turn.message, LIMITS.message).text });
        return;
      case "agent_thought_chunk":
        if (turn.lastText === "message") this.flushText(turn);
        turn.lastText = "thought";
        turn.thought += text;
        turn.sink.event({ ...this.eventBase(turn, `thought${turn.thoughtNo}`, true), kind: "reasoning", role: "assistant", text: bounded(turn.thought.trim(), LIMITS.message).text });
        return;
      case "tool_call":
      case "tool_call_update": {
        if (kind === "tool_call") { this.flushText(turn); turn.lastMessage = ""; }
        const id = str(update["toolCallId"]);
        if (!id) return;
        const merged = { ...(turn.tools.get(id) ?? {}), ...update };
        const rawName = qodercnRawToolName(merged);
        const status = str(merged["status"]) ?? "";
        if (turn.browserSocket && isPlatformBrowserToolName(rawName) && (status === "completed" || status === "failed") && !merged["rawOutput"]) {
          try {
            const lines = readFileSync(`${turn.browserSocket}.log`, "utf8").trim().split("\n").filter(Boolean);
            const line = lines[turn.browserOutputLines];
            if (line) { turn.browserOutputLines++; merged["rawOutput"] = { output: line }; }
          } catch { /* 尚未产生浏览器调用日志 */ }
        }
        turn.tools.set(id, merged);
        turn.sink.event(qodercnToolEvent(merged, this.eventBase(turn, `tool:${id}`, false), "stream"));
        return;
      }
      case "usage_update": {
        const used = num(update["used"]); if (used !== undefined && used > 0) turn.contextUsed = used;
        const size = num(update["size"]); if (size !== undefined && size > 0) turn.contextSize = size;
        return;
      }
      default:
        return;
    }
  }

  private onServerRequest(client: AcpClient, m: ServerRequestMsg): void {
    if (m.method === "session/request_permission") return this.onPermissionRequest(client, m);
    if (m.method === "elicitation/create") return this.onElicitation(client, m);
    try { client.respondError(m.id, `pi-agent 不支持 ${m.method}`); } catch { /* 进程已退出 */ }
  }

  private onElicitation(client: AcpClient, m: ServerRequestMsg): void {
    const reply = (result: unknown) => { try { client.respond(m.id, result); } catch { /* 进程已退出 */ } };
    const sid = str(m.params["sessionId"]);
    const turn = sid ? this.active.get(sid) : undefined;
    if (!turn || turn.client !== client || turn.readOnly) { reply({ action: "decline" }); return; }
    const form = str(m.params["mode"]) === "form" ? elicitationForm(m.params["requestedSchema"]) : undefined;
    const message = str(m.params["message"])?.trim();
    if (!form || !message) { reply({ action: "decline" }); return; }
    const approvalId = String(m.id);
    const ac = new AbortController();
    turn.approvals.set(approvalId, ac);
    const approval: DriverApproval = {
      nativeRequestId: approvalId,
      nativeTurnId: turn.clientMessageId,
      kind: "question",
      title: "QoderCN 想问你",
      questions: form.questions,
      action: bounded(`${message}\n${questionsText(form.questions)}`, LIMITS.toolInput).text,
      scope: "回答后 QoderCN 会按你的选择继续",
      source: "QoderCN · elicitation/create",
      params: { method: m.method, mode: "form", toolCallId: str(m.params["toolCallId"]), questions: form.questions }
    };
    turn.sink.approval(approval, ac.signal).then((d) => {
      const content = d.approve && d.answers ? form.content(d.answers) : undefined;
      reply(content && Object.keys(content).length ? { action: "accept", content } : { action: "decline" });
    }, () => reply({ action: "cancel" }))
      .finally(() => { turn.approvals.delete(approvalId); });
  }

  private onPermissionRequest(client: AcpClient, m: ServerRequestMsg): void {
    const sid = str(m.params["sessionId"]);
    const turn = sid ? this.active.get(sid) : undefined;
    const options = (m.params["options"] as Array<{ optionId: string; kind?: string }> | undefined) ?? [];
    const pickOption = (choice: "allow_once" | "allow_always" | "reject"): string | undefined => {
      if (choice === "allow_always") {
        return options.find((o) => o.kind === "allow_always")?.optionId
          ?? options.find((o) => /^allow/.test(o.kind ?? ""))?.optionId;
      }
      if (choice === "allow_once") {
        return options.find((o) => o.kind === "allow_once")?.optionId
          ?? options.find((o) => /^allow/.test(o.kind ?? ""))?.optionId;
      }
      return options.find((o) => /^reject/.test(o.kind ?? ""))?.optionId;
    };
    const answer = (choice: "allow_once" | "allow_always" | "reject" | "cancel") => {
      const optId = choice === "cancel" ? undefined : pickOption(choice);
      try {
        client.respond(m.id, { outcome: optId ? { outcome: "selected", optionId: optId } : { outcome: "cancelled" } });
      } catch { /* 进程已退出 */ }
    };

    if (!turn || turn.client !== client) { answer("cancel"); return; }
    const tc = obj(m.params["toolCall"]);
    const raw = obj(tc["rawInput"]);
    const toolKind = str(tc["kind"]) ?? "other";
    const tcId = str(tc["toolCallId"]);
    const prior = tcId ? turn.tools.get(tcId) : undefined;
    const toolName = qodercnRawToolName(tc) || (prior ? qodercnRawToolName(prior) : "");
    const command = str(raw["command"]) ?? str(raw["CommandLine"]);



    // 平台浏览器与交互卡片工具默认已授权：本轮已挂载且非只读群聊时直接放行（优先 allow_always，降级 allow_once）
    if (!turn.readOnly && turn.browserSocket && (isPlatformBrowserToolName(toolName) || isPlatformUiToolName(toolName))) {
      answer("allow_always");
      return;
    }

    const approvalId = String(m.id);
    const ac = new AbortController();
    turn.approvals.set(approvalId, ac);
    const approval: DriverApproval = {
      nativeRequestId: approvalId,
      nativeTurnId: turn.clientMessageId,
      kind: toolKind === "execute" ? "command" : ["edit", "delete", "move"].includes(toolKind) ? "file-change" : "tool",
      title: toolKind === "execute" ? "QoderCN 请求运行命令" : ["edit", "delete", "move"].includes(toolKind) ? "QoderCN 请求修改文件" : `QoderCN 请求使用工具 ${toolName || toolKind}`,
      action: bounded(command ?? str(tc["title"]) ?? toolName ?? toolKind, LIMITS.toolInput).text,
      scope: bounded(str((tc["locations"] as Array<{ path?: string }> | undefined)?.[0]?.path) ?? str(raw["file_path"]) ?? "会话工作目录", LIMITS.preview).text,
      source: "qodercn session/request_permission",
      params: { toolCallId: str(tc["toolCallId"]), kind: toolKind, toolName, title: str(tc["title"]), input: raw }
    };

    turn.sink.approval(approval, ac.signal).then((d) => {
      if (!d.approve) answer("reject");
      else answer(d.scope === "session" ? "allow_always" : "allow_once");
    }, () => answer("cancel"))
      .finally(() => { turn.approvals.delete(approvalId); });
  }

  /* ------------------------------ 历史与指纹 ------------------------------ */

  private findTranscriptFile(nativeSessionId: string, workspace?: string): string | undefined {
    if (!SAFE_SESSION_ID.test(nativeSessionId)) return undefined;
    const projectsDir = join(this.dataDir, "projects");
    if (!existsSync(projectsDir)) return undefined;
    if (workspace) {
      const encoded = encodeQoderProjectDir(workspace);
      const direct = join(projectsDir, encoded, `${nativeSessionId}.jsonl`);
      if (existsSync(direct)) return direct;
    }
    try {
      for (const entry of readdirSync(projectsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = join(projectsDir, entry.name, `${nativeSessionId}.jsonl`);
        if (existsSync(candidate)) return candidate;
      }
    } catch { /* ignore */ }
    return undefined;
  }

  async listHistory(opts: { roots: string[]; limit: number; originators?: string[] }): Promise<{ items: HistoryItem[]; coverage: "complete" | "partial"; notes: string[] }> {
    const projectsDir = join(this.dataDir, "projects");
    const items: HistoryItem[] = [];
    let partial = false;
    if (!existsSync(projectsDir)) {
      return { items: [], coverage: "complete", notes: ["未找到 ~/.qoder-cn/projects 目录"] };
    }
    const candidates: Array<{ file: string; sessionId: string; mtimeMs: number }> = [];
    try {
      for (const dir of readdirSync(projectsDir, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        const fullDir = join(projectsDir, dir.name);
        try {
          for (const f of readdirSync(fullDir)) {
            if (!f.endsWith(".jsonl")) continue;
            const sessionId = f.slice(0, -".jsonl".length);
            if (!SAFE_SESSION_ID.test(sessionId)) continue;
            const file = join(fullDir, f);
            try {
              const st = statSync(file);
              if (st.size > 0) candidates.push({ file, sessionId, mtimeMs: st.mtimeMs });
            } catch { /* ignore */ }
          }
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }

    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const c of candidates) {
      if (items.length >= opts.limit) { partial = true; break; }
      const parsed = readQoderCnTranscript(c.file, c.sessionId);
      if (!parsed || parsed.messageCount === 0) continue;
      if (opts.roots.length && !underRoots(parsed.workspace, opts.roots)) continue;
      items.push({
        nativeSessionId: c.sessionId,
        title: parsed.title ?? "（无标题）",
        ...(parsed.workspace ? { workspace: parsed.workspace } : {}),
        ...(parsed.model ? { model: parsed.model } : {}),
        ...(parsed.createdAt ? { createdAt: parsed.createdAt } : {}),
        updatedAt: parsed.updatedAt ?? new Date(c.mtimeMs).toISOString(),
        sourceLabel: "QoderCN",
        status: "unknown"
      });
    }
    return {
      items,
      coverage: partial ? "partial" : "complete",
      notes: ["QoderCN 会话列表来自 ~/.qoder-cn/projects 原生 JSONL 记录；运行状态以平台记录为准"]
    };
  }

  async readHistory(nativeSessionId: string, opts: { workspace?: string }): Promise<HistoryRead> {
    const file = this.findTranscriptFile(nativeSessionId, opts.workspace);
    if (file) {
      const parsed = readQoderCnTranscript(file, nativeSessionId);
      if (parsed) {
        return {
          events: parsed.events,
          usage: [],
          status: "unknown",
          coverage: "complete",
          notes: ["来自 ~/.qoder-cn/projects 原生 JSONL 记录"],
          ...(parsed.fingerprint ? { fingerprint: parsed.fingerprint } : {}),
          ...(parsed.model ? { model: parsed.model } : {}),
          ...(parsed.title ? { title: parsed.title, titleKind: "preview" as const } : {}),
          ...(parsed.workspace ?? opts.workspace ? { workspace: parsed.workspace ?? opts.workspace } : {})
        };
      }
    }

    // 兜底通过 ACP session/load 回放
    const client = await this.ensureClient("history");
    const events: DriverEvent[] = [];
    let pending: { role: "user" | "assistant"; text: string; index: number } | undefined;
    let index = 0;
    const ordinal = (n: number) => `qodercn:history:${nativeSessionId}:${n}`;
    const flush = () => {
      if (!pending) return;
      const b = bounded(pending.text, LIMITS.message);
      events.push({ key: ordinal(pending.index), kind: "message", role: pending.role, text: b.text, ...(b.truncated ? { truncated: b.truncated } : {}), ...(b.redactions ? { redactions: b.redactions } : {}), source: "history", parserVersion: QODERCN_PARSER, availability: "recorded", partial: false });
      pending = undefined;
    };
    this.collectors.set(nativeSessionId, (u) => {
      const kind = str(u["sessionUpdate"]);
      const text = str(obj(u["content"])["text"]) ?? "";
      if (kind === "user_message_chunk" || kind === "agent_message_chunk") {
        const role = kind === "user_message_chunk" ? "user" : "assistant";
        if (pending && pending.role === role) pending.text += text;
        else { flush(); pending = { role, text, index: index++ }; }
      } else if (kind === "tool_call" || kind === "tool_call_update") {
        flush();
        const id = str(u["toolCallId"]);
        if (!id) return;
        const at = events.findIndex((e) => e.key === `qodercn:history:${nativeSessionId}:tool:${id}`);
        const ev = qodercnToolEvent(u, { key: `qodercn:history:${nativeSessionId}:tool:${id}`, source: "history", parserVersion: QODERCN_PARSER, partial: false, availability: "recorded" }, "history");
        if (at >= 0) events[at] = ev; else events.push(ev);
      } else if (kind === "agent_thought_chunk") {
        flush();
        const key = ordinal(index++);
        events.push({ key, kind: "reasoning", role: "assistant", text: bounded(text.trim(), LIMITS.message).text, source: "history", parserVersion: QODERCN_PARSER, availability: "recorded", partial: false });
      }
    });
    try {
      await client.request("session/load", { sessionId: nativeSessionId, cwd: opts.workspace ?? homedir(), mcpServers: [] }, 60_000);
    } finally { this.collectors.delete(nativeSessionId); }
    flush();
    const fp = await this.fingerprint(nativeSessionId, opts);
    return {
      events,
      usage: [],
      status: "unknown",
      coverage: "partial",
      notes: ["session/load 回放不含 token 用量和时间戳"],
      ...(fp ? { fingerprint: fp.value } : {}),
      ...(opts.workspace ? { workspace: opts.workspace } : {})
    };
  }

  async readTitle(nativeSessionId: string, opts: { workspace?: string }): Promise<Pick<HistoryRead, "title" | "titleKind"> | undefined> {
    const file = this.findTranscriptFile(nativeSessionId, opts.workspace);
    if (!file) return undefined;
    const parsed = readQoderCnTranscript(file, nativeSessionId);
    return parsed?.title ? { title: parsed.title, titleKind: "preview" } : undefined;
  }

  async fingerprint(nativeSessionId: string, opts: { workspace?: string; previous?: string }): Promise<NativeFingerprint | undefined> {
    const file = this.findTranscriptFile(nativeSessionId, opts.workspace);
    if (file) {
      const parsed = readQoderCnTranscript(file, nativeSessionId);
      if (parsed?.fingerprint) {
        this.lastFingerprint.set(nativeSessionId, parsed.fingerprint);
        return {
          value: parsed.fingerprint,
          ...(parsed.lastClientMessageId ? { lastClientMessageId: parsed.lastClientMessageId } : {}),
          ...(parsed.terminalObserved ? { terminalObserved: true, lastTurnStatus: "completed" } : {})
        };
      }
    }
    const last = this.lastFingerprint.get(nativeSessionId) ?? opts.previous;
    return last ? { value: last, note: "读不到 QoderCN 会话记录，沿用上次指纹（未判外部写入）" } : undefined;
  }

  async findClientMessage(nativeSessionId: string, clientMessageId: string, opts: { workspace?: string }): Promise<boolean | undefined> {
    const file = this.findTranscriptFile(nativeSessionId, opts.workspace);
    if (!file) return undefined;
    const parsed = readQoderCnTranscript(file, nativeSessionId);
    if (!parsed) return undefined;
    return parsed.clientMessageIds.has(clientMessageId);
  }

  shutdown(): void {
    for (const t of this.lingerTimers.values()) clearTimeout(t);
    this.lingerTimers.clear();
    this.turnClient?.stop();
    this.historyClient?.stop();
    this.turnClient = undefined;
    this.historyClient = undefined;
  }
}

/* ------------------------------ 纯函数（便于测试） ------------------------------ */

const QODERCN_PTY_SCRIPT = [
  "import os, pty, select, subprocess, sys, time, re, fcntl, struct, termios",
  "bin_path = sys.argv[1]",
  "timeout_s = float(sys.argv[2])",
  "master, slave = pty.openpty()",
  "fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))",
  "p = subprocess.Popen([bin_path, '-i', '/usage'], stdin=slave, stdout=slave, stderr=slave, close_fds=True)",
  "os.close(slave)",
  "buf = b''",
  "t0 = time.time()",
  "try:",
  "  while time.time() - t0 < timeout_s:",
  "    r, _, _ = select.select([master], [], [], 0.1)",
  "    if r:",
  "      try:",
  "        chunk = os.read(master, 8192)",
  "        if not chunk: break",
  "        buf += chunk",
  "        text = re.sub(rb'\\x1b\\[[0-9;?]*[A-Za-z]|\\x1b\\][^\\x07]*\\x07', b' ', buf).decode('utf-8', 'ignore')",
  "        if re.search(r'Plan\\s*Credits\\s*Used\\s*:\\s*[0-9.]+\\s*/\\s*[0-9.]+', text) and 'Total' in text:",
  "          sys.stdout.write(text)",
  "          sys.stdout.flush()",
  "          sys.exit(0)",
  "      except OSError:",
  "        break",
  "    elif p.poll() is not None:",
  "      break",
  "  text = re.sub(rb'\\x1b\\[[0-9;?]*[A-Za-z]|\\x1b\\][^\\x07]*\\x07', b' ', buf).decode('utf-8', 'ignore')",
  "  sys.stdout.write(text)",
  "  sys.stdout.flush()",
  "  sys.exit(124)",
  "finally:",
  "  try: p.terminate()",
  "  except Exception: pass",
  "  try: p.wait(timeout=1.5)",
  "  except Exception:",
  "    try: p.kill()",
  "    except Exception: pass",
  "  try: os.close(master)",
  "  except Exception: pass"
].join("\n");

async function readQoderCnUsageViaPty(binaryPath: string, opts: { cwd: string; env: Record<string, string>; timeoutMs: number }): Promise<string> {
  const sec = Math.max(3, Math.ceil(opts.timeoutMs / 1000));
  const { stdout } = await run("python3", ["-c", QODERCN_PTY_SCRIPT, binaryPath, String(sec)], {
    cwd: opts.cwd,
    env: opts.env,
    encoding: "utf8",
    timeout: opts.timeoutMs + 3_000,
    killSignal: "SIGKILL",
    maxBuffer: 2 * 1024 * 1024
  });
  return stdout;
}

function stripAnsiForQuota(raw: string): string {
  return String(raw ?? "")
    .replace(/\x1b\[(\d*)C/g, (_m, n: string) => " ".repeat(Math.max(1, Number(n || "1"))))
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, " ")
    .replace(/\x1b\][^\x07]*\x07/g, " ")
    .replace(/\r/g, "\n");
}

function parseQoderCnExpiresAt(raw: string | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (!cleaned || /^N\/A$/i.test(cleaned)) return null;
  // 兼容 TUI 紧凑形态：Dec4,2026at08:00:00GMT-8 或 Dec 5, 2026 at 00:00:00 GMT+8
  cleaned = cleaned
    .replace(/^([A-Za-z]{3})(\d{1,2})\s*,?\s*(\d{4})\s*at\s*(\d{1,2}:\d{2}:\d{2})\s*(GMT[+-]\d{1,2}(?::?\d{2})?)$/i, "$1 $2, $3 $4 $5")
    .replace(/\s+at\s+/i, " ")
    .replace(/GMT([+-])(\d)(?!\d)/i, "GMT$10$200")
    .replace(/GMT([+-])(\d{2})(?!:?\d{2})/i, "GMT$1$200");
  const ms = Date.parse(cleaned);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * QoderCN 没有可用用量时的固定信号：
 * `[Error] inference.remoteChat.stream failed (403): {"pricingUrl":"https://qoder.com.cn/pricing?client=qoder"}`。
 * 只认 pricingUrl（Qoder 的定价 / 充值页），不靠 403 或文案去猜——额度报错里只有这一处能证明「要充值 / 升级」。
 */
const QODERCN_PRICING_URL = /pricingUrl["']?\s*[:=]\s*["']?(https?:\/\/[^"'\s,}]+)/i;
export function parseQoderCnQuotaRejection(message: string | undefined): { pricingUrl: string } | undefined {
  const m = QODERCN_PRICING_URL.exec(message ?? "");
  return m ? { pricingUrl: m[1]! } : undefined;
}
/**
 * 额度用尽时给人看的话：说清「没有用量了」，下一步是升级套餐或买加量包，并把 Qoder 的充值页带在正文里
 * （前端据此渲染「去升级 / 充值」按钮）；不再把 403 的 JSON 原样摆到聊天里。
 */
export function qoderCnQuotaReason(pricingUrl?: string): string {
  return `QoderCN 额度已用尽：套餐和加量包都没有可用用量了，升级套餐或购买加量包后再重试${pricingUrl ? `：${pricingUrl}` : ""}`;
}

function parseCreditFraction(text: string, pattern: RegExp): { used: number; total: number; usedPercent: number } | undefined {
  const m = pattern.exec(text);
  if (!m) return undefined;
  const used = Number(m[1]);
  const total = Number(m[2]);
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0 || used < 0) return undefined;
  const usedPercent = Math.max(0, Math.min(100, (used / total) * 100));
  return { used, total, usedPercent };
}

/**
 * QoderCN 额度窗口的展示顺序：Qwen 专属积分包按到期先后排最前（有时间限制，先用），
 * 加量/企业在中间，套餐续订周期最长放最后。
 */
export function orderQoderCnWindows<T extends { label: string; resetsAt?: string | null }>(windows: T[]): T[] {
  const rank = (w: T) => /^qwen/i.test(w.label) ? 0 : w.label === "加量" ? 1 : w.label === "企业" ? 2 : w.label === "套餐" ? 3 : 2;
  return [...windows].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    const ta = Date.parse(a.resetsAt || ""), tb = Date.parse(b.resetsAt || "");
    return Number.isFinite(ta) && Number.isFinite(tb) ? ta - tb : 0;
  });
}

/**
 * `Dedicated Resource Packages` 段：Qwen 等专属积分包，带到期日（GMT-8 当天 0 点）。
 * Qoder Bot 积分在 CLI 模型列表里没有对应模型，平台不展示、不计入额度，直接跳过。
 */
function parseQoderCnDedicatedPacks(text: string): Array<{ label: string; usedPercent: number; resetsAt: string | null }> {
  const section = text.split(/Dedicated\s+Resource\s+Packages/i)[1] || "";
  const lines = section.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const windows: Array<{ label: string; usedPercent: number; resetsAt: string | null }> = [];
  for (const [index, line] of lines.entries()) {
    const m = /^(.+?)\s+Exclusive Credits\s+([\d,]+)\s*\/\s*([\d,]+)\s+credits?$/i.exec(line);
    if (!m) continue;
    const used = Number(m[2]!.replace(/,/g, "")), total = Number(m[3]!.replace(/,/g, ""));
    if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) continue;
    let resetsAt: string | null = null;
    for (const next of lines.slice(index + 1, index + 4)) {
      const expires = /Expires\s+(.+)$/i.exec(next);
      if (expires) { resetsAt = parseQoderCnExpiresAt(`${expires[1]!.trim()} at 00:00:00 GMT-8`); break; }
      if (/Exclusive Credits\s+[\d,]/i.test(next)) break;
    }
    const name = m[1]!.trim();
    if (/^(?:qoder\s+)?bot$/i.test(name)) continue;
    windows.push({ label: `${name} 专属`, usedPercent: Math.max(0, Math.min(100, (used / total) * 100)), resetsAt });
  }
  return windows;
}

/** 解析 `qodercn -i "/usage"` 交互面板文本，提取套餐、到期时间、套餐/加量包/企业资源包与专属积分包额度。 */
export function parseQoderCnQuota(rawOutput: string, sampledAt = new Date().toISOString()): NonNullable<ProbeOutcome["rateLimit"]> {
  const text = stripAnsiForQuota(rawOutput);
  const planMatch = /QoderCN\s*Plan\s*:\s*([^\n]+)/i.exec(text);
  const plan = planMatch?.[1]?.replace(/\s+/g, " ").trim() || undefined;
  const expiresMatch = /Plan\s*Expires\s*At\s*:\s*([^\n]+)/i.exec(text);
  const resetsAt = parseQoderCnExpiresAt(expiresMatch?.[1]);

  const planCredits = parseCreditFraction(text, /Plan\s*Credits\s*Used\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*\/\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (!planCredits) throw new Error("QoderCN /usage 面板未返回有效的套餐额度（Plan Credits Used）");

  const windows: NonNullable<ProbeOutcome["rateLimit"]>["windows"] = [
    { label: "套餐", usedPercent: planCredits.usedPercent, resetsAt }
  ];

  const addonCredits = parseCreditFraction(text, /Add-?on\s*Credits\s*Used\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*\/\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (addonCredits) {
    windows.push({ label: "加量", usedPercent: addonCredits.usedPercent, resetsAt: null });
  }

  const orgCredits = parseCreditFraction(text, /Org\s*Resource\s*Package\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*\/\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (orgCredits) {
    windows.push({ label: "企业", usedPercent: orgCredits.usedPercent, resetsAt: null });
  }
  windows.push(...parseQoderCnDedicatedPacks(text));

  return {
    windows: orderQoderCnWindows(windows),
    available: true,
    ...(plan ? { plan } : {}),
    source: "qodercn -i /usage (PTY)",
    sampledAt
  };
}

export function encodeQoderProjectDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9_-]/g, "-");
}

export function parseQoderCnModels(created: Json, imageInput: boolean): ModelOption[] {
  const modelsObj = obj(created["models"]);
  const currentId = str(modelsObj["currentModelId"]);
  const available = (modelsObj["availableModels"] as Array<{ modelId?: string; name?: string; description?: string }> | undefined) ?? [];
  if (available.length) {
    return available
      .filter((m) => typeof m.modelId === "string" && m.modelId.trim())
      .map((m) => {
        const id = m.modelId!.trim();
        const rawLabel = (m.name ?? id).replace(/\s*\(default\)\s*$/i, "").trim() || id;
        const desc = m.description ?? "";
        const supportsImage = imageInput && (!desc || /\bvision\b/i.test(desc));
        return {
          id,
          label: rawLabel,
          inputModalities: supportsImage ? ["text", "image"] : ["text"],
          ...(id === currentId ? { isDefault: true } : {})
        };
      });
  }
  const configs = (created["configOptions"] as Array<{ id?: string; currentValue?: string; options?: Array<{ value: string; name: string; description?: string }> }> | undefined) ?? [];
  const modelCfg = configs.find((c) => c.id === "model");
  return (modelCfg?.options ?? []).map((o) => {
    const label = o.name.replace(/\s*\(default\)\s*$/i, "").trim() || o.value;
    const supportsImage = imageInput && (!o.description || /\bvision\b/i.test(o.description));
    return {
      id: o.value,
      label,
      inputModalities: supportsImage ? ["text", "image"] : ["text"],
      ...(o.value === modelCfg?.currentValue ? { isDefault: true } : {})
    };
  });
}

export function qodercnUsage(u: Json, quotaMeta: Json, requestId: string, model: string | undefined, sampledAt: string): UsageRecord | undefined {
  const tokenCount = obj(quotaMeta["token_count"]);
  const input = num(u["inputTokens"]) ?? num(tokenCount["input_tokens"]);
  const output = num(u["outputTokens"]) ?? num(tokenCount["output_tokens"]);
  const cachedRead = num(u["cachedReadTokens"]) ?? num(tokenCount["cache_read_input_tokens"]);
  const cachedWrite = num(u["cachedWriteTokens"]) ?? num(tokenCount["cache_creation_input_tokens"]);
  const total = num(u["totalTokens"]);
  const credits = num(u["credits"]) ?? num(quotaMeta["credits"]) ?? num(quotaMeta["total_credits"]);

  const hasNonZeroToken = (input ?? 0) > 0 || (output ?? 0) > 0 || (cachedRead ?? 0) > 0 || (cachedWrite ?? 0) > 0 || (total ?? 0) > 0;
  if (!hasNonZeroToken && (credits === undefined || credits <= 0)) return undefined;

  const raw: Record<string, number> = {};
  if (input !== undefined) raw["inputTokens"] = input;
  if (output !== undefined) raw["outputTokens"] = output;
  if (cachedRead !== undefined) raw["cachedReadTokens"] = cachedRead;
  if (cachedWrite !== undefined) raw["cachedWriteTokens"] = cachedWrite;
  if (total !== undefined) raw["totalTokens"] = total;
  if (credits !== undefined) raw["credits"] = credits;

  return {
    usageScope: "turn",
    counterMode: "delta",
    ...(model ? { model } : {}),
    raw,
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(cachedRead !== undefined ? { cachedInput: cachedRead } : {}),
    ...(cachedWrite ? { cacheCreation: cachedWrite } : {}),
    ...(total !== undefined ? { total } : {}),
    semantics: "QoderCN：按 session/prompt 响应的单轮计数记录（部分模型仅计 credits 时 token 可能为 0）",
    sourceRef: `qodercn:turn:${requestId}`,
    requestId,
    sampledAt,
    reliability: hasNonZeroToken ? "complete" : "partial"
  };
}

function qodercnRawToolName(u: Json): string {
  return str(obj(obj(u["_meta"])["qoder"])["toolName"]) ?? str(u["name"]) ?? "";
}

function isPlatformBrowserToolName(rawName: string): boolean {
  return /^(?:mcp__platform_browser__browser|mcp_platform_browser(?:_[0-9a-f]+)?_browser|platform_browser\.browser)$/.test(rawName);
}

function isPlatformUiToolName(rawName: string): boolean {
  return /^(?:mcp__platform_browser__platform_ui|mcp_platform_browser(?:_[0-9a-f]+)?_platform_ui|platform_browser\.platform_ui)$/.test(rawName);
}

const TOOL_KIND_LABEL: Record<string, string> = {
  execute: "命令",
  edit: "文件修改",
  delete: "文件修改",
  move: "文件修改",
  read: "读取文件",
  search: "搜索",
  fetch: "联网",
  think: "思考"
};

export function qodercnToolEvent(u: Json, base: Pick<DriverEvent, "key" | "source" | "parserVersion" | "partial" | "availability">, source: "stream" | "history"): DriverEvent {
  const kind = str(u["kind"]) ?? "other";
  const rawName = qodercnRawToolName(u);
  const name = isPlatformBrowserToolName(rawName)
    ? "platform_browser.browser"
    : isPlatformUiToolName(rawName)
      ? "platform_browser.platform_ui"
      : (TOOL_KIND_LABEL[kind] ?? (rawName || "工具"));
  const raw = obj(u["rawInput"] ?? u["args"]);
  const out = obj(u["rawOutput"]);
  const diffs = ((u["content"] as Json[] | undefined) ?? []).filter((c) => c["type"] === "diff");
  const contentText = ((u["content"] as Json[] | undefined) ?? []).map((c) => str(obj(c["content"])["text"]) ?? str(c["text"])).filter(Boolean).join("\n");
  const input = str(raw["command"]) ?? str(raw["CommandLine"])
    ?? (diffs.length ? diffs.map((d) => String(d["path"] ?? "")).join("\n") : Object.keys(raw).length ? stringifyInput(raw) : str(u["title"]) ?? "");
  const output = diffs.length
    ? diffs.map((d) => `${String(d["path"] ?? "")}\n${String(d["newText"] ?? "")}`).join("\n")
    : (str(out["output"]) || str(out["stdout"]) || contentText);
  const inp = bounded(input, LIMITS.toolInput);
  const outp = bounded(output, LIMITS.toolOutput);
  const status = ({ completed: "completed", failed: "failed", in_progress: "inProgress", pending: "inProgress" } as Record<string, string>)[str(u["status"]) ?? ""] ?? "inProgress";
  const exitCode = num(out["exitCode"]) ?? num(out["exit_code"]);
  return {
    ...base,
    source,
    kind: "tool",
    ...(str(u["toolCallId"]) ? { nativeItemId: str(u["toolCallId"]) } : {}),
    tool: { name, input: inp.text, ...(output ? { output: outp.text } : {}), status, ...(exitCode !== undefined ? { exitCode } : {}) },
    ...(outp.truncated ? { truncated: outp.truncated } : {}),
    ...(inp.redactions + outp.redactions ? { redactions: inp.redactions + outp.redactions } : {})
  };
}

export interface ParsedQoderTranscript {
  events: DriverEvent[];
  workspace?: string;
  model?: string;
  title?: string;
  createdAt?: string;
  updatedAt?: string;
  messageCount: number;
  fingerprint: string;
  lastClientMessageId?: string;
  clientMessageIds: Set<string>;
  terminalObserved: boolean;
}

export function readQoderCnTranscript(filePath: string, nativeSessionId: string): ParsedQoderTranscript | undefined {
  let content: string;
  try { content = readFileSync(filePath, "utf8"); } catch { return undefined; }
  const events: DriverEvent[] = [];
  const clientMessageIds = new Set<string>();
  let workspace: string | undefined;
  let model: string | undefined;
  let title: string | undefined;
  let createdAt: string | undefined;
  let updatedAt: string | undefined;
  let lastLeaf = "none";
  let lastClientMessageId: string | undefined;
  let messageCount = 0;
  let terminalObserved = false;
  let idx = 0;

  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let rec: Json;
    try { rec = JSON.parse(line) as Json; } catch { continue; }
    const type = str(rec["type"]);
    const ts = str(rec["timestamp"]);
    if (ts) {
      if (!createdAt) createdAt = ts;
      updatedAt = ts;
    }

    if (type === "workspace-directories") {
      const dirs = rec["directories"] as unknown[] | undefined;
      if (!workspace && Array.isArray(dirs) && typeof dirs[0] === "string") workspace = dirs[0];
      continue;
    }
    if (type === "attachment") {
      const cwd = str(rec["cwd"]) ?? str(obj(obj(rec["attachment"])["snapshot"])["workingDirectory"]);
      if (!workspace && cwd) workspace = cwd;
      continue;
    }
    if (type === "runtime-config") {
      const m = str(rec["model"]);
      if (m) model = m;
      continue;
    }
    if (type === "active-leaf") {
      const leaf = str(rec["leafUuid"]);
      if (leaf) lastLeaf = leaf;
      continue;
    }
    if (type === "last-prompt") {
      const lp = str(rec["lastPrompt"])?.trim();
      if (lp) title = lp.slice(0, 80);
      continue;
    }

    if (type === "user") {
      const uuid = str(rec["uuid"]);
      const promptId = str(rec["promptId"]);
      if (uuid) { clientMessageIds.add(uuid); lastClientMessageId = uuid; lastLeaf = uuid; }
      if (promptId) clientMessageIds.add(promptId);
      const msg = obj(rec["message"]);
      const parts = Array.isArray(msg["content"]) ? (msg["content"] as Json[]) : [];
      const text = typeof msg["content"] === "string"
        ? msg["content"]
        : parts.filter((p) => p["type"] === "text").map((p) => str(p["text"]) ?? "").join("\n");
      const trimmed = text.trim();
      if (trimmed) {
        messageCount++;
        terminalObserved = false;
        if (!title) title = trimmed.slice(0, 80);
        const b = bounded(trimmed, LIMITS.message);
        events.push({
          key: `qodercn:history:${nativeSessionId}:${uuid ?? idx++}`,
          kind: "message",
          role: "user",
          text: b.text,
          ...(b.truncated ? { truncated: b.truncated } : {}),
          ...(b.redactions ? { redactions: b.redactions } : {}),
          ...(ts ? { occurredAt: ts } : {}),
          source: "history",
          parserVersion: QODERCN_PARSER,
          availability: "recorded",
          partial: false
        });
      }
      continue;
    }

    if (type === "assistant") {
      const uuid = str(rec["uuid"]);
      if (uuid) lastLeaf = uuid;
      const msg = obj(rec["message"]);
      const m = str(msg["model"]);
      if (m) model = m;
      const stopReason = str(msg["stop_reason"]);
      if (stopReason === "end_turn") terminalObserved = true;
      const parts = Array.isArray(msg["content"]) ? (msg["content"] as Json[]) : [];
      for (const part of parts) {
        const pt = str(part["type"]);
        if (pt === "thinking") {
          const t = str(part["thinking"])?.trim();
          if (t) {
            messageCount++;
            const b = bounded(t, LIMITS.message);
            events.push({
              key: `qodercn:history:${nativeSessionId}:thought:${uuid ?? idx++}:${idx++}`,
              kind: "reasoning",
              role: "assistant",
              text: b.text,
              ...(b.truncated ? { truncated: b.truncated } : {}),
              ...(ts ? { occurredAt: ts } : {}),
              source: "history",
              parserVersion: QODERCN_PARSER,
              availability: "recorded",
              partial: false
            });
          }
        } else if (pt === "text") {
          const t = str(part["text"]);
          if (t) {
            messageCount++;
            const b = bounded(t, LIMITS.message);
            events.push({
              key: `qodercn:history:${nativeSessionId}:msg:${uuid ?? idx++}:${idx++}`,
              kind: "message",
              role: "assistant",
              text: b.text,
              ...(b.truncated ? { truncated: b.truncated } : {}),
              ...(b.redactions ? { redactions: b.redactions } : {}),
              ...(ts ? { occurredAt: ts } : {}),
              source: "history",
              parserVersion: QODERCN_PARSER,
              availability: "recorded",
              partial: false
            });
          }
        } else if (pt === "tool_use") {
          const toolId = str(part["id"]) ?? String(idx++);
          const toolName = str(part["name"]) ?? "工具";
          const inp = bounded(stringifyInput(part["input"]), LIMITS.toolInput);
          messageCount++;
          events.push({
            key: `qodercn:history:${nativeSessionId}:tool:${toolId}`,
            kind: "tool",
            nativeItemId: toolId,
            tool: { name: isPlatformBrowserToolName(toolName) ? "platform_browser.browser" : isPlatformUiToolName(toolName) ? "platform_browser.platform_ui" : toolName, input: inp.text, status: "completed" },
            ...(inp.redactions ? { redactions: inp.redactions } : {}),
            ...(ts ? { occurredAt: ts } : {}),
            source: "history",
            parserVersion: QODERCN_PARSER,
            availability: "recorded",
            partial: false
          });
        }
      }
    }
  }

  return {
    events,
    ...(workspace ? { workspace } : {}),
    ...(model ? { model } : {}),
    ...(title ? { title } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    messageCount,
    fingerprint: `q${messageCount}:${lastLeaf}`,
    ...(lastClientMessageId ? { lastClientMessageId } : {}),
    clientMessageIds,
    terminalObserved
  };
}
