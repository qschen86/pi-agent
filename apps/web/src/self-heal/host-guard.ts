/**
 * 第 1 层「主机进程自愈」运行时实现：
 * - 主进程守护（web-supervisor）：读取 com.pi-agent.web 监督进程标记、PID 存活、自动拉起事件日志与 health-guard 状态；
 * - 硬盘容量守护（disk-guard）：每 5 分钟检查主机磁盘水位，低于警戒水位时按 4 档白名单安全清理，恢复到安全水位即停手，
 *   清理后仍触达严重水位时发送告警并给出大目录占比。
 *   白名单清完仍不到安全水位 = 「已清完」：之后 6 小时内、硬盘没再少 1 GB 就不再重复清理（避免每 5 分钟挤几百 KB），
 *   释放不足 100 MB 不算「已清理」也不发通知，有可选项目才提醒查看清理建议。
 *
 * 硬红线：永不删除 `<guiRoot>/data`、`<guiRoot>/slots`、活跃/未归档会话的 worktree、以及有未提交或未合并改动的 worktree。
 */
import { WorkspaceCleanup } from "./workspace-cleanup.js";
import { DiskCleanup } from "./disk-cleanup.js";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { homedir, platform, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const GIB = 1024 ** 3;
export const MIB = 1024 ** 2;

export const HOST_GUARD_THRESHOLDS = {
  /** 警戒水位：可用 < 20 GB 或使用率 ≥ 88% 触发自动清理 */
  diskWarnFreeBytes: 20 * GIB,
  diskWarnUsedPercent: 88,
  /** 目标安全水位：恢复到可用 ≥ 25 GB 且使用率 < 85% 立即停手 */
  diskSafeFreeBytes: 25 * GIB,
  diskSafeUsedPercent: 85,
  /** 严重告警水位：清理后仍可用 < 10 GB 或使用率 ≥ 93% 告警 */
  diskCriticalFreeBytes: 10 * GIB,
  diskCriticalUsedPercent: 93,
  /** 主进程守护重启风暴：1 小时内自动拉起 ≥ 3 次 */
  supervisorStormWindowMs: 60 * 60_000,
  supervisorStormCount: 3,
  /** 服务通知同原因冷却：1 小时 */
  notifyCooldownMs: 60 * 60_000,
  /** 定期巡检周期：每 5 分钟 */
  pollIntervalMs: 5 * 60_000,
  maintenanceIntervalMs: 24 * 60 * 60_000,
  cacheGraceMs: 30 * 24 * 60 * 60_000,
  cacheLimitBytes: 1 * GIB,
  /** 清理留痕最多保留条数 */
  maxHistory: 30,
  /** 各档宽限时间 */
  verifyTempGraceMs: 60 * 60_000,
  tmpFileGraceMs: 24 * 60 * 60_000,
  /** 部署 / 门禁日志只在警戒水位时清理，保留最近 2 天（只认日志与记录文件名，不碰状态文件） */
  deployRecordGraceMs: 2 * 24 * 60 * 60_000,
  worktreeGraceMs: 24 * 60 * 60_000,
  worktreeCriticalGraceMs: 60 * 60_000,
  artifactGraceMs: 14 * 24 * 60 * 60_000,
  artifactCriticalGraceMs: 7 * 24 * 60 * 60_000,
  /** 单轮释放不到 100 MB 不算「已清理」：不记成清理、不发通知 */
  minMeaningfulFreedBytes: 100 * MIB,
  /** 白名单清完仍不安全后的退避：6 小时内、可用空间没再少 1 GB 就不重复清理 */
  exhaustedBackoffMs: 6 * 60 * 60_000,
  exhaustedRecheckDropBytes: 1 * GIB,
  /** 「白名单已清完、需手动处理」通知冷却：24 小时 */
  exhaustedNotifyCooldownMs: 24 * 60 * 60_000,
  /** 白名单外占用只列 ≥ 1 GB 的前 6 项 */
  manualUsageMinBytes: 1 * GIB,
  manualUsageTop: 6,
} as const;

export type HostGuardStatus = "ok" | "watch" | "alert" | "unknown";

export interface SupervisorEvent {
  at: string;
  event: "backend-exit" | "recovered" | "recover-failed" | string;
  slot?: string;
  port?: number;
  sha?: string;
  pid?: number | null;
  code?: number | null;
  signal?: string | null;
  reason?: string;
}

export interface SupervisorSnapshot {
  status: HostGuardStatus;
  installed: boolean;
  alive: boolean;
  pid: number | null;
  proxyPort: number | null;
  running: {
    slot: string;
    port: number;
    sha: string;
    pid: number | null;
    alive: boolean;
    dead: boolean;
  } | null;
  updatedAt: string | null;
  recoveries1h: number;
  recoveries24h: number;
  failures24h: number;
  healthGuard: {
    failures: number;
    attempts1h: number;
  };
  recentEvents: SupervisorEvent[];
  reason: string;
}

export interface DiskReading {
  freeBytes: number;
  usedBytes: number;
  totalBytes: number;
  usedPercent: number;
}

export type DiskCleanupTier = "temp" | "deploy-logs" | "worktrees" | "artifacts" | "caches" | "confirmed";

export interface DiskCleanupAction {
  tier: DiskCleanupTier;
  label: string;
  path: string;
  bytes: number;
}

export interface DiskSkippedItem {
  tier: DiskCleanupTier;
  label: string;
  reason: string;
}

export interface DiskUsageEntry {
  label: string;
  bytes: number;
  growthBytes?: number;
  count?: number;
  incomplete?: boolean;
}

export interface DiskGuardRun {
  id: string;
  at: string;
  trigger: "periodic" | "manual";
  before: DiskReading;
  after: DiskReading;
  status: "ok" | "cleaned" | "warn" | "critical";
  freedBytes: number;
  removedBytes?: number;
  actions: DiskCleanupAction[];
  skipped: DiskSkippedItem[];
  topUsage?: DiskUsageEntry[];
  /** 白名单外的大头（守护不会自动删，需要人手动处理） */
  manualUsage?: DiskUsageEntry[];
  /** 本轮因「白名单已清完」退避而没有执行清理 */
  backoff?: boolean;
  note: string;
}

export interface DiskExhaustedState {
  /** 最近一次清理跑完仍未回到安全水位的时间 */
  at: string;
  /** 当时的可用空间（之后再少 1 GB 才重新清理） */
  freeBytes: number;
  critical: boolean;
}

export interface DiskGuardSnapshot {
  status: HostGuardStatus;
  current: DiskReading | null;
  lastCheckAt: string | null;
  thresholds: {
    warnFreeBytes: number;
    warnUsedPercent: number;
    safeFreeBytes: number;
    safeUsedPercent: number;
    criticalFreeBytes: number;
    criticalUsedPercent: number;
  };
  latestRun: DiskGuardRun | null;
  history: DiskGuardRun[];
  /** 白名单已清完（非空时，下一次自动清理要等硬盘再少 1 GB 或 6 小时后） */
  exhausted: DiskExhaustedState | null;
  reason: string;
}

export interface HostGuardSnapshot {
  generatedAt: string;
  status: HostGuardStatus;
  supervisor: SupervisorSnapshot;
  disk: DiskGuardSnapshot;
}

export interface HostGuardNotify {
  id: string;
  title: string;
  body: string;
  href?: string;
}

interface PersistedState {
  schema: 1;
  lastMaintenanceAt?: string;
  lastUsage?: DiskUsageEntry[];
  hourlyUsage?: { at: string; freeBytes: number; entries: DiskUsageEntry[] }[];
  dailyUsage?: { at: string; freeBytes: number; entries: DiskUsageEntry[] }[];
  lastCheckAt: string | null;
  lastDisk: DiskReading | null;
  lastStatus: DiskGuardRun["status"] | null;
  history: DiskGuardRun[];
  notified: Record<string, string>;
  exhausted: DiskExhaustedState | null;
}

export interface HostGuardOptions {
  /** 持久化目录（一般为 <diagnosticsDir>/self-heal） */
  stateDir: string;
  /** 控制目录根（一般为 ~/.pi-agent-gui） */
  guiRoot?: string;
  /** 仓库根目录（.pi-worktrees 与 artifacts 所在） */
  repoRoot?: string;
  /** 当前进程的上线版本，须与成功切换标记一致 */
  deployedSha?: string;
  /** 临时目录（默认 /tmp） */
  tmpDir?: string;
  /** launchd LaunchAgents 目录（判断 com.pi-agent.web 是否安装） */
  launchAgentsDir?: string;
  /** 用户主目录：给出白名单外的大头占用（不传则不统计，避免测试扫真实主目录） */
  homeDir?: string;
  /** 返回受保护的工作区路径（活跃 / 未归档 / 排队会话），这些目录绝不清理 */
  protectedWorkspaces?: (exceptIdleOwner?: string) => string[];
  /** 只允许历史资源精简，不能据此删除工作目录。 */
  idleWorktree?: (name: string) => boolean;
  /** 判断 .pi-worktrees/<name> 的会话归属状态：active 保护，archived 已归档残留，orphan 不在会话账中 */
  worktreeSessionState?: (name: string) => "active" | "archived" | "orphan";
  /** 服务通知回调 */
  notify?: (n: HostGuardNotify) => void;
  log?: (message: string) => void;
  now?: () => Date;
  isPidAlive?: (pid: number) => boolean;
  readDisk?: () => Promise<DiskReading | null>;
  execAsync?: (file: string, args: string[], opts?: { timeoutMs?: number }) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  dirSizeBytes?: (path: string) => Promise<number>;
}

const clampPercent = (v: number): number => Math.min(100, Math.max(0, Math.round(v * 10) / 10));

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GB`;
  if (bytes >= MIB) return `${Math.round(bytes / MIB)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

export function isDiskWarning(disk: DiskReading): boolean {
  return disk.freeBytes < HOST_GUARD_THRESHOLDS.diskWarnFreeBytes
    || disk.usedPercent >= HOST_GUARD_THRESHOLDS.diskWarnUsedPercent;
}

export function isDiskSafe(disk: DiskReading): boolean {
  return disk.freeBytes >= HOST_GUARD_THRESHOLDS.diskSafeFreeBytes
    && disk.usedPercent < HOST_GUARD_THRESHOLDS.diskSafeUsedPercent;
}

// 使用率采样会四舍五入到 0.1%，安全线要求严格小于阈值。
export function diskGapBytes(disk: DiskReading): number {
  const target = Math.floor(disk.totalBytes * (100 - HOST_GUARD_THRESHOLDS.diskSafeUsedPercent + 0.05) / 100) + 1;
  return Math.max(0, Math.max(target, HOST_GUARD_THRESHOLDS.diskSafeFreeBytes) - disk.freeBytes);
}

export function isDiskCritical(disk: DiskReading): boolean {
  return disk.freeBytes < HOST_GUARD_THRESHOLDS.diskCriticalFreeBytes
    || disk.usedPercent >= HOST_GUARD_THRESHOLDS.diskCriticalUsedPercent;
}

export async function defaultReadDisk(): Promise<DiskReading | null> {
  for (const mount of platform() === "darwin" ? ["/System/Volumes/Data", "/"] : ["/"]) {
    try {
      const s = await statfs(mount);
      const totalBytes = s.blocks * s.bsize;
      if (!(totalBytes > 0)) continue;
      const freeBytes = Math.max(0, s.bavail * s.bsize);
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      return {
        freeBytes,
        usedBytes,
        totalBytes,
        usedPercent: clampPercent((usedBytes / totalBytes) * 100),
      };
    } catch { /* 试下一个挂载点 */ }
  }
  return null;
}

function defaultExecAsync(file: string, args: string[], opts?: { timeoutMs?: number }): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((res) => {
    execFile(file, args, { encoding: "utf8", timeout: opts?.timeoutMs ?? 15_000, maxBuffer: 4 << 20 }, (error, stdout, stderr) => {
      res({ ok: !error, stdout: stdout ?? "", stderr: stderr || (error && (error.code !== 1 || error.killed) ? error.message : "") });
    });
  });
}

function defaultPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM 表示进程存活只是无信号权限；ESRCH 表示进程不存在
    return (e as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

async function defaultDirSizeBytes(path: string, exec: NonNullable<HostGuardOptions["execAsync"]>): Promise<number> {
  try {
    const st = lstatSync(path);
    if (!st.isDirectory()) return st.size;
  } catch {
    return -1;
  }
  const r = await exec("/usr/bin/du", ["-sk", path], { timeoutMs: 90_000 });
  if (r.ok) {
    const kb = Number(/^(\d+)\s/.exec(r.stdout.trim())?.[1]);
    if (Number.isFinite(kb) && kb >= 0) return kb * 1024;
  }
  // 扫描失败不能把部分文件的大小记作全量，尤其不能用它计算次日增量。
  return -1;
}

function safeRealpath(p: string): string {
  try { return realpathSync(p); } catch { return resolve(p); }
}

function isSameOrChild(target: string, ancestor: string): boolean {
  const t = safeRealpath(target);
  const a = safeRealpath(ancestor);
  return t === a || t.startsWith(a + "/");
}

function isProtectedPath(candidate: string, protectedList: readonly string[]): boolean {
  const c = safeRealpath(candidate);
  return protectedList.some((raw) => {
    if (!raw) return false;
    const p = safeRealpath(raw);
    return c === p || c.startsWith(p + "/") || p.startsWith(c + "/");
  });
}

function readJsonSafe<T>(file: string): T | null {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function readJsonlSafe<T>(file: string, limit = 200): T[] {
  try {
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-limit);
    const out: T[] = [];
    for (const line of lines) {
      try { out.push(JSON.parse(line) as T); } catch { /* 跳过半行 */ }
    }
    return out;
  } catch {
    return [];
  }
}

export function readSupervisorSnapshot(opts: {
  guiRoot: string;
  launchAgentsDir?: string;
  now?: Date;
  isPidAlive?: (pid: number) => boolean;
}): SupervisorSnapshot {
  const now = opts.now ?? new Date();
  const aliveCheck = opts.isPidAlive ?? defaultPidAlive;
  const control = join(opts.guiRoot, "control");
  const plistPath = join(opts.launchAgentsDir ?? join(homedir(), "Library", "LaunchAgents"), "com.pi-agent.web.plist");
  let installed = false;
  try {
    if (existsSync(plistPath)) {
      const text = readFileSync(plistPath, "utf8");
      installed = text.includes("web-supervisor.mjs") || /<key>KeepAlive<\/key>\s*<true\s*\/>/i.test(text);
    }
  } catch { /* ignore */ }

  interface Marker {
    pid?: number;
    protocol?: number;
    proxyPort?: number;
    running?: { slot?: string; port?: number; sha?: string; pid?: number; dead?: boolean } | null;
    at?: string;
  }
  const marker = readJsonSafe<Marker>(join(control, "web-supervisor.json"));
  const events = readJsonlSafe<SupervisorEvent>(join(control, "supervisor-events.jsonl"));
  const guardState = readJsonSafe<{ failures?: number; attempts?: number[] }>(join(control, "guard-state.json"));

  const nowMs = now.getTime();
  const h1 = nowMs - HOST_GUARD_THRESHOLDS.supervisorStormWindowMs;
  const h24 = nowMs - 24 * 60 * 60_000;
  let recoveries1h = 0, recoveries24h = 0, failures24h = 0;
  for (const ev of events) {
    const t = Date.parse(ev.at);
    if (!Number.isFinite(t)) continue;
    if (t >= h24) {
      if (ev.event === "recovered") recoveries24h++;
      if (ev.event === "recover-failed") failures24h++;
    }
    if (t >= h1 && (ev.event === "recovered" || ev.event === "backend-exit")) recoveries1h++;
  }
  const recentEvents = [...events].reverse().slice(0, 10);
  const failures = Number.isInteger(guardState?.failures) ? Math.max(0, guardState!.failures!) : 0;
  const attempts1h = Array.isArray(guardState?.attempts)
    ? guardState!.attempts.filter((t) => typeof t === "number" && Number.isFinite(t) && nowMs - t < HOST_GUARD_THRESHOLDS.supervisorStormWindowMs).length
    : 0;

  const pid = typeof marker?.pid === "number" && Number.isInteger(marker.pid) && marker.pid > 0 ? marker.pid : null;
  const alive = pid !== null && aliveCheck(pid);
  const rawRunning = marker?.running ?? null;
  const runPid = typeof rawRunning?.pid === "number" && Number.isInteger(rawRunning.pid) && rawRunning.pid > 0 ? rawRunning.pid : null;
  const runAlive = runPid !== null && aliveCheck(runPid);
  const running = rawRunning && rawRunning.slot
    ? {
        slot: String(rawRunning.slot),
        port: Number(rawRunning.port || 0),
        sha: String(rawRunning.sha || ""),
        pid: runPid,
        alive: runAlive,
        dead: Boolean(rawRunning.dead) || (runPid !== null && !runAlive),
      }
    : null;

  let status: HostGuardStatus = "ok";
  let reason = "监督进程与在线槽位运行正常";
  if (!marker) {
    status = installed ? "alert" : "unknown";
    reason = installed ? "com.pi-agent.web 已安装但未读到监督进程状态文件" : "当前环境未以监督进程模式运行";
  } else if (!alive) {
    status = "alert";
    reason = `监督进程 PID ${pid} 未存活`;
  } else if (!running || running.dead) {
    status = "alert";
    reason = running ? `在线槽位 ${running.slot} 进程已退出，等待拉起` : "监督进程运行中，但当前没有活跃 Web 槽位";
  } else if (recoveries1h >= HOST_GUARD_THRESHOLDS.supervisorStormCount || attempts1h >= HOST_GUARD_THRESHOLDS.supervisorStormCount) {
    status = "alert";
    reason = `近 1 小时自动拉起 ${Math.max(recoveries1h, attempts1h)} 次（疑似重启风暴）`;
  } else if (failures > 0 || failures24h > 0 || recoveries24h > 0) {
    status = "watch";
    reason = failures > 0
      ? `健康守护连续失败 ${failures} 次，持续观察中`
      : `近 24 小时自动拉起 ${recoveries24h} 次${failures24h ? `、恢复失败 ${failures24h} 次` : ""}，当前已恢复`;
  } else {
    reason = `槽位 ${running.slot}（PID ${running.pid ?? "-"}）运行正常`;
  }

  return {
    status,
    installed,
    alive,
    pid,
    proxyPort: typeof marker?.proxyPort === "number" ? marker.proxyPort : null,
    running,
    updatedAt: typeof marker?.at === "string" ? marker.at : null,
    recoveries1h,
    recoveries24h,
    failures24h,
    healthGuard: { failures, attempts1h },
    recentEvents,
    reason,
  };
}

/**
 * 第 2 档只删「日志 / 记录」类文件，按文件名认：状态文件（队列、隔离名单、基线豁免、watcher.pid 等）与子目录一律不碰。
 */
const DEPLOY_RECORD_DIRS: ReadonlyArray<{ sub: string; label: string; match: RegExp }> = [
  { sub: "when-idle", label: "部署队列历史", match: /^(deploy|stage)-\d{8}/ },
  { sub: "test-gates", label: "门禁记录", match: /^[0-9a-f]{40,64}\.json$/ },
  { sub: "cutover-probes", label: "切换探针记录", match: /^\d{8}-\d{6}-/ },
];

export class HostGuardService {
  private readonly statePath: string;
  private readonly guiRoot: string;
  private readonly repoRoot: string | undefined;
  private readonly tmpDir: string;
  private readonly launchAgentsDir: string;
  private readonly now: () => Date;
  private readonly isPidAlive: (pid: number) => boolean;
  private readonly readDisk: () => Promise<DiskReading | null>;
  private readonly execAsync: NonNullable<HostGuardOptions["execAsync"]>;
  private readonly measure: (path: string) => Promise<number>;
  private readonly dirSizeBytes: (path: string) => Promise<number>;
  private inflight: Promise<HostGuardSnapshot> | null = null;
  private persisted: PersistedState;
  private readonly cleanup: DiskCleanup;
  private readonly workspace: WorkspaceCleanup;
  private applying = false;

  constructor(private readonly opts: HostGuardOptions) {
    this.statePath = join(opts.stateDir, "host-guard.json");
    this.guiRoot = opts.guiRoot ?? process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui");
    this.repoRoot = opts.repoRoot;
    this.tmpDir = opts.tmpDir ?? tmpdir();
    this.launchAgentsDir = opts.launchAgentsDir ?? join(homedir(), "Library", "LaunchAgents");
    this.now = opts.now ?? (() => new Date());
    this.isPidAlive = opts.isPidAlive ?? defaultPidAlive;
    this.readDisk = opts.readDisk ?? defaultReadDisk;
    this.execAsync = opts.execAsync ?? defaultExecAsync;
    this.measure = opts.dirSizeBytes ?? ((p: string) => defaultDirSizeBytes(p, this.execAsync));
    this.dirSizeBytes = async p => Math.max(0, await this.measure(p));
    this.workspace = new WorkspaceCleanup(opts, this.guiRoot, this.tmpDir, this.now, this.execAsync, this.measure);
    this.cleanup = new DiskCleanup(opts.homeDir, this.now, this.execAsync, path =>
      isProtectedPath(path, [process.cwd(), this.guiRoot, opts.stateDir, ...(this.repoRoot ? [this.repoRoot] : []),
        ...(opts.protectedWorkspaces?.() ?? [])]), this.workspace);
    this.persisted = this.load();
  }

  private load(): PersistedState {
    const raw = readJsonSafe<Partial<PersistedState>>(this.statePath);
    return {
      schema: 1,
      lastMaintenanceAt: raw?.lastMaintenanceAt,
      lastUsage: raw?.lastUsage,
      hourlyUsage: Array.isArray(raw?.hourlyUsage) ? raw.hourlyUsage.slice(-168) : [],
      dailyUsage: Array.isArray(raw?.dailyUsage) ? raw.dailyUsage.slice(-14) : [],
      lastCheckAt: typeof raw?.lastCheckAt === "string" ? raw.lastCheckAt : null,
      lastDisk: raw?.lastDisk && typeof raw.lastDisk.freeBytes === "number" ? raw.lastDisk : null,
      lastStatus: raw?.lastStatus ?? null,
      history: Array.isArray(raw?.history) ? raw.history.slice(-HOST_GUARD_THRESHOLDS.maxHistory) : [],
      notified: raw?.notified && typeof raw.notified === "object" ? { ...raw.notified } : {},
      exhausted: raw?.exhausted && typeof raw.exhausted.at === "string" && typeof raw.exhausted.freeBytes === "number"
        ? { at: raw.exhausted.at, freeBytes: raw.exhausted.freeBytes, critical: Boolean(raw.exhausted.critical) }
        : null,
    };
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.statePath), { recursive: true });
      const tmp = `${this.statePath}.tmp-${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify(this.persisted, null, 2)}\n`, "utf8");
      renameSync(tmp, this.statePath);
    } catch (e) {
      this.opts.log?.(`保存 host-guard 状态失败：${(e as Error).message}`);
    }
  }

  /** 只读快照：给 GET /api/self-heal 使用，不触发清理、不阻塞。 */
  snapshot(): HostGuardSnapshot {
    if (!this.inflight && !this.applying) this.persisted = this.load();
    const now = this.now();
    const supervisor = readSupervisorSnapshot({
      guiRoot: this.guiRoot,
      launchAgentsDir: this.launchAgentsDir,
      now,
      isPidAlive: this.isPidAlive,
    });
    const disk = this.buildDiskSnapshot(this.persisted.lastDisk);
    const status = combineStatus(supervisor.status, disk.status);
    return { generatedAt: now.toISOString(), status, supervisor, disk };
  }

  private buildDiskSnapshot(current: DiskReading | null): DiskGuardSnapshot {
    const latestRun = this.persisted.history.at(-1) ?? null;
    let status: HostGuardStatus = "unknown";
    let reason = "尚未采样主机硬盘水位";
    if (current) {
      if (isDiskCritical(current)) {
        status = "alert";
        reason = `可用 ${formatBytes(current.freeBytes)}（已用 ${current.usedPercent}%），低于严重水位（10 GB / 93%）`;
      } else if (isDiskWarning(current)) {
        status = "watch";
        reason = `可用 ${formatBytes(current.freeBytes)}（已用 ${current.usedPercent}%），已触发警戒水位（20 GB / 88%）`;
        if (this.persisted.exhausted) reason += "；已完成自动清理";
      } else {
        status = "ok";
        reason = `可用 ${formatBytes(current.freeBytes)} / 共 ${formatBytes(current.totalBytes)}（已用 ${current.usedPercent}%）`;
      }
    }
    return {
      status,
      current,
      lastCheckAt: this.persisted.lastCheckAt,
      thresholds: {
        warnFreeBytes: HOST_GUARD_THRESHOLDS.diskWarnFreeBytes,
        warnUsedPercent: HOST_GUARD_THRESHOLDS.diskWarnUsedPercent,
        safeFreeBytes: HOST_GUARD_THRESHOLDS.diskSafeFreeBytes,
        safeUsedPercent: HOST_GUARD_THRESHOLDS.diskSafeUsedPercent,
        criticalFreeBytes: HOST_GUARD_THRESHOLDS.diskCriticalFreeBytes,
        criticalUsedPercent: HOST_GUARD_THRESHOLDS.diskCriticalUsedPercent,
      },
      latestRun,
      history: [...this.persisted.history].reverse(),
      exhausted: this.persisted.exhausted,
      reason,
    };
  }

  private canNotify(key: string, now: Date, cooldownMs: number = HOST_GUARD_THRESHOLDS.notifyCooldownMs): boolean {
    if (!this.opts.notify) return false;
    const prev = Date.parse(this.persisted.notified[key] ?? "");
    return !(Number.isFinite(prev) && now.getTime() - prev < cooldownMs);
  }

  private maybeNotify(key: string, input: Omit<HostGuardNotify, "id">, now: Date, cooldownMs?: number): boolean {
    const notify = this.opts.notify;
    if (!notify || !this.canNotify(key, now, cooldownMs)) return false;
    this.persisted.notified[key] = now.toISOString();
    try {
      notify({
        id: `${key}:${now.toISOString().slice(0, 13)}`,
        href: "#/settings/selfheal/layers",
        ...input,
      });
      return true;
    } catch (e) {
      this.opts.log?.(`发送主机守护通知失败：${(e as Error).message}`);
      return false;
    }
  }

  private archiveQueue = Promise.resolve();
  private archiving = false;

  reclaimArchived(name: string) {
    const task = this.archiveQueue.then(async () => {
      if (this.inflight) await this.inflight.catch(() => undefined);
      if (this.applying) return false;
      this.archiving = true;
      try {
        const removed = await this.workspace.reclaimArchived(name);
        if (removed) this.opts.log?.("归档后已回收工作副本 " + name);
        return removed;
      } catch (e) {
        this.opts.log?.("保留归档副本 " + name + "：" + (e as Error).message);
        return false;
      } finally { this.archiving = false; }
    });
    this.archiveQueue = task.then(() => {});
    return task;
  }

  private recordHourly(now: Date, current: DiskReading, rows: DiskUsageEntry[]) {
    const history = this.persisted.hourlyUsage ?? [];
    const prev = history.at(-1);
    const entries: DiskUsageEntry[] = rows.map(({ growthBytes: _, ...row }) => {
      const old = prev?.entries.find(e => e.label === row.label);
      return old && !old.incomplete && !row.incomplete ? { ...row, growthBytes: row.bytes - old.bytes } : row;
    });
    this.persisted.hourlyUsage = [...history, { at: now.toISOString(), freeBytes: current.freeBytes, entries }].slice(-168);
    const fastest = [...entries].sort((a, b) => (b.growthBytes ?? 0) - (a.growthBytes ?? 0))[0];
    const hours = prev && (now.getTime() - Date.parse(prev.at)) / 3600000;
    if (hours && hours >= 1 && hours <= 2 && fastest?.growthBytes && fastest.growthBytes >= 2 * GIB * hours && !isDiskWarning(current)) {
      this.maybeNotify("host-guard:directory-growth", {
        title: "目录占用增长较快", href: "#/settings/selfheal/disk",
        body: `${fastest.label}在过去 ${hours.toFixed(1)} 小时增加了 ${formatBytes(fastest.growthBytes)}，硬盘剩余 ${formatBytes(current.freeBytes)}。`,
      }, now, 6 * 3600000);
    }
  }

  async scanDiskCleanup() {
    const [{ items, retained }, usage] = await Promise.all([this.cleanup.scan(), this.workspace.usage()]);
    const baseline = this.persisted.dailyUsage?.at(-1);
    for (const row of usage) {
      const prev = baseline?.entries.find(entry => entry.label === row.label);
      if (prev && !prev.incomplete && !row.incomplete) row.growthBytes = row.bytes - prev.bytes;
    }
    const current = await this.readDisk();
    return { current, gapBytes: current ? diskGapBytes(current) : null, items, retained, usage, baselineAt: baseline?.at };
  }

  async applyDiskCleanup(ids: string[]) {
    if (this.inflight || this.applying || this.archiving) return null;
    this.applying = true;
    try {
      const before = await this.readDisk();
      if (!before) return null;
      const result = await this.cleanup.apply(ids);
      if (!result) return null;
      const current = await this.readDisk();
      const freedBytes = current ? Math.max(0, current.freeBytes - before.freeBytes) : null;
      const { removed, skipped, failed } = result;
      const at = this.now().toISOString();
      const actions = removed.map(item => ({ tier: "confirmed" as const, label: item.name, path: item.path, bytes: item.bytes }));
      const run: DiskGuardRun = {
        id: "confirmed-" + at, at, trigger: "manual", before, after: current ?? before,
        status: isDiskCritical(current ?? before) ? "critical" : removed.length ? "cleaned" : isDiskWarning(current ?? before) ? "warn" : "ok",
        freedBytes: freedBytes ?? 0, removedBytes: actions.reduce((sum, a) => sum + a.bytes, 0), actions,
        skipped: [
          ...skipped.map(label => ({ tier: "confirmed" as const, label, reason: "项目有变化或无法确认闲置" })),
          ...failed.map(label => ({ tier: "confirmed" as const, label, reason: "未清理完成，可能已删除部分文件" })),
        ],
        note: `按确认清理 ${removed.length} 项，跳过 ${skipped.length} 项${failed.length ? "，未完成 " + failed.length + " 项" : ""}。${freedBytes === null ? "暂时无法读取剩余空间" : "可用空间增加 " + formatBytes(freedBytes)}`,
      };
      this.persisted = this.load();
      this.persisted.history = [...this.persisted.history, run].slice(-HOST_GUARD_THRESHOLDS.maxHistory);
      this.persisted.lastDisk = current;
      this.persisted.lastStatus = run.status;
      this.persisted.lastCheckAt = at;
      if (current && !isDiskWarning(current)) this.persisted.exhausted = null;
      this.save();
      return { current, gapBytes: current ? diskGapBytes(current) : null, freedBytes, removed: removed.length, skipped, failed };
    } finally { this.applying = false; }
  }

  /** 执行一轮主机进程 + 硬盘容量巡检（并发自动合并）。 */
  check(trigger: "periodic" | "manual" = "periodic"): Promise<HostGuardSnapshot> {
    if (this.applying || this.archiving) return Promise.resolve(this.snapshot());
    if (!this.inflight) {
      this.inflight = this.runCheck(trigger).finally(() => { this.inflight = null; });
    }
    return this.inflight;
  }

  private async runCheck(trigger: "periodic" | "manual"): Promise<HostGuardSnapshot> {
    this.persisted = this.load();
    const now = this.now();
    const nowMs = now.getTime();
    const supervisor = readSupervisorSnapshot({
      guiRoot: this.guiRoot,
      launchAgentsDir: this.launchAgentsDir,
      now,
      isPidAlive: this.isPidAlive,
    });

    if (supervisor.status === "alert") {
      this.maybeNotify("host-guard:supervisor-alert", {
        title: "主进程守护异常",
        body: `${supervisor.reason}。请前往「设置 → 自愈 → 六层与定时任务」查看主进程守护状态与恢复记录。`,
      }, now);
    }

    const before = await this.readDisk();
    if (!before) {
      this.persisted.lastCheckAt = now.toISOString();
      this.save();
      const disk = this.buildDiskSnapshot(this.persisted.lastDisk);
      return { generatedAt: now.toISOString(), status: combineStatus(supervisor.status, disk.status), supervisor, disk };
    }

    let current = before;
    const actions: DiskCleanupAction[] = [];
    const skipped: DiskSkippedItem[] = [];
    const warning = isDiskWarning(before);
    const prevExhausted = this.persisted.exhausted;
    // 白名单上一轮已清完：6 小时内、硬盘没再少 1 GB、也没新跌进严重水位，就不再重复清理（手动检查不受限）
    const backoff = warning && trigger === "periodic" && prevExhausted !== null
      && nowMs - Date.parse(prevExhausted.at) < HOST_GUARD_THRESHOLDS.exhaustedBackoffMs
      && prevExhausted.freeBytes - before.freeBytes < HOST_GUARD_THRESHOLDS.exhaustedRecheckDropBytes
      && !(isDiskCritical(before) && !prevExhausted.critical);
    const maintenance = !this.persisted.lastMaintenanceAt || nowMs - Date.parse(this.persisted.lastMaintenanceAt) >= HOST_GUARD_THRESHOLDS.maintenanceIntervalMs;
    const lastHour = this.persisted.hourlyUsage?.at(-1);
    const hourly = !lastHour || nowMs - Date.parse(lastHour.at) >= 3600000;
    if (hourly) {
      const slimmed = await this.workspace.slimIdle().catch(() => []);
      if (slimmed.length) {
        this.opts.log?.("已精简闲置副本 " + slimmed.join(", "));
        current = await this.readDisk() ?? current;
      }
    }
    const cleanupRan = (warning && !backoff) || maintenance;

    if (cleanupRan) {
      const protectedSet = this.protectedPaths();
      const refreshDisk = async (): Promise<boolean> => {
        const latest = await this.readDisk();
        if (latest) current = latest;
        return !maintenance && isDiskSafe(current);
      };

      // 第 1 档：临时残留（.pi-worktrees/verify-*、/tmp/pi-*）
      if (!(await this.cleanTempTier(nowMs, protectedSet, actions, skipped, refreshDisk))) {
        // 第 2 档：过期部署与门禁日志（保留最近 2 天）
        if (!(await this.cleanDeployRecordsTier(nowMs, actions, skipped, refreshDisk))) {
          // 第 3 档：已合并或已上线的闲置副本、过期依赖模板与反向验证目录
          if (!(await this.cleanWorkspaceTier(isDiskCritical(current), actions, skipped, refreshDisk))) {
            // 第 4 档：过期验收截图目录
            await this.cleanArtifactsTier(nowMs, isDiskCritical(current), actions, skipped, refreshDisk);
          }
        }
      }
      await this.cleanCachesTier(nowMs, protectedSet, actions, skipped);
      if (maintenance) this.persisted.lastMaintenanceAt = now.toISOString();
      const afterRead = await this.readDisk();
      if (afterRead) current = afterRead;
    }

    const actionBytes = actions.reduce((sum, a) => sum + a.bytes, 0);
    const deltaBytes = Math.max(0, current.freeBytes - before.freeBytes);
    const freedBytes = deltaBytes;
    const meaningful = freedBytes >= HOST_GUARD_THRESHOLDS.minMeaningfulFreedBytes;

    // 清理跑完仍不安全 → 记为「白名单已清完」；回到警戒线以下就清掉这个标记
    if (cleanupRan) {
      this.persisted.exhausted = isDiskSafe(current)
        ? null
        : { at: now.toISOString(), freeBytes: current.freeBytes, critical: isDiskCritical(current) };
    } else if (!isDiskWarning(current)) {
      this.persisted.exhausted = null;
    }
    const exhaustedNow = cleanupRan && this.persisted.exhausted !== null;

    let runStatus: DiskGuardRun["status"] = "ok";
    if (isDiskCritical(current)) {
      runStatus = "critical";
    } else if (actions.length > 0 && (meaningful || !isDiskWarning(current))) {
      runStatus = "cleaned";
    } else if (isDiskWarning(current)) {
      runStatus = "warn";
    }

    const smallText = actions.length && !meaningful ? `（顺手清了 ${actions.length} 项零碎记录，约 ${formatBytes(freedBytes)}）` : "";
    const note = runStatus === "critical"
      ? (actions.length
        ? `已按白名单清理 ${actions.length} 项（释放约 ${formatBytes(freedBytes)}），但可用空间仍仅 ${formatBytes(current.freeBytes)}（${current.usedPercent}%）`
        : `未找到更多可安全自动清理的目录，当前可用仅 ${formatBytes(current.freeBytes)}（${current.usedPercent}%）`)
      : runStatus === "cleaned"
        ? `已安全清理 ${actions.length} 项，释放约 ${formatBytes(freedBytes)}，可用空间 ${formatBytes(before.freeBytes)} → ${formatBytes(current.freeBytes)}（${current.usedPercent}%）${exhaustedNow ? "；白名单内能自动清的已清完，仍未回到安全水位" : ""}`
        : runStatus === "warn"
          ? `硬盘在警戒水位（可用 ${formatBytes(current.freeBytes)} / ${current.usedPercent}%），白名单内能自动清的已清完${smallText}${backoff ? "（硬盘再少 1 GB 或 6 小时后再自动清一次）" : ""}`
          : `硬盘水位正常：可用 ${formatBytes(current.freeBytes)} / 共 ${formatBytes(current.totalBytes)}（已用 ${current.usedPercent}%）`;

    const shouldRecord = maintenance || trigger === "manual" || (actions.length > 0 && meaningful) || runStatus !== this.persisted.lastStatus;
    const notifyCritical = runStatus === "critical" && this.canNotify("host-guard:disk-critical", now);
    const notifyExhausted = !notifyCritical && runStatus !== "critical" && exhaustedNow && isDiskWarning(current)
      && this.canNotify("host-guard:disk-exhausted", now, HOST_GUARD_THRESHOLDS.exhaustedNotifyCooldownMs);
    const notifyCleaned = !notifyExhausted && runStatus === "cleaned" && this.canNotify("host-guard:disk-cleaned", now);

    // 目录占用统计要跑 du，只在要留痕或要发通知时才算
    const needUsage = maintenance || trigger === "manual" || runStatus === "critical" || runStatus === "warn" || (exhaustedNow && isDiskWarning(current));
    const topUsage = needUsage && (shouldRecord || notifyCritical || notifyExhausted) ? await this.measureTopUsage() : undefined;
    const manualUsage = needUsage && (shouldRecord || notifyCritical || notifyExhausted) ? await this.measureManualUsage() : undefined;

    if (topUsage || manualUsage) {
      const previous = new Map((this.persisted.lastUsage ?? []).map((entry) => [entry.label, entry.bytes]));
      for (const entry of [...(topUsage ?? []), ...(manualUsage ?? [])]) {
        const old = previous.get(entry.label);
        if (old !== undefined && !entry.incomplete) entry.growthBytes = entry.bytes - old;
      }
      this.persisted.lastUsage = [...(topUsage ?? []), ...(manualUsage ?? [])].filter(e => !e.incomplete);
    }

    if (hourly) this.recordHourly(now, current, topUsage ?? await this.measureTopUsage());
    const previousDay = this.persisted.dailyUsage?.at(-1);
    if (maintenance && topUsage) {
      const history = this.persisted.dailyUsage ?? [];
      const entries = topUsage.filter(entry => entry.count !== undefined || entry.incomplete);
      this.persisted.dailyUsage = [...history, { at: now.toISOString(), freeBytes: current.freeBytes, entries }].slice(-14);
    }
    // 5 分钟采样复用上一次日检基线。至少观察一小时，忽略小幅波动，避免频繁跑 du。
    if (previousDay && !isDiskWarning(current)) {
      const days = (nowMs - Date.parse(previousDay.at)) / HOST_GUARD_THRESHOLDS.maintenanceIntervalMs;
      const drop = previousDay.freeBytes - current.freeBytes;
      if (days >= 1 / 24 && days <= 2 && drop >= 3 * GIB) {
        const loss = drop / days;
        const predicted = current.freeBytes - loss;
        if (predicted < HOST_GUARD_THRESHOLDS.diskWarnFreeBytes
          || predicted <= current.totalBytes * (1 - HOST_GUARD_THRESHOLDS.diskWarnUsedPercent / 100)) {
          this.maybeNotify("host-guard:disk-growth", {
            title: "硬盘空间下降较快", href: "#/settings/selfheal/disk",
            body: `过去 ${Math.round(days * 24)} 小时减少了 ${formatBytes(drop)}，剩余 ${formatBytes(current.freeBytes)}。按此速度一天内可能触发警戒。`,
          }, now, HOST_GUARD_THRESHOLDS.maintenanceIntervalMs);
        }
      }
    }

    if (shouldRecord) {
      const run: DiskGuardRun = {
        id: `disk-${now.toISOString().replace(/[:.]/g, "-")}`,
        at: now.toISOString(),
        trigger,
        before,
        after: current,
        status: runStatus,
        freedBytes,
        removedBytes: actionBytes,
        actions,
        skipped: skipped.slice(0, 20),
        ...(topUsage?.length ? { topUsage } : {}),
        ...(manualUsage?.length ? { manualUsage } : {}),
        ...(backoff ? { backoff: true } : {}),
        note,
      };
      this.persisted.history = [...this.persisted.history, run].slice(-HOST_GUARD_THRESHOLDS.maxHistory);
    }

    this.persisted.lastCheckAt = now.toISOString();
    this.persisted.lastDisk = current;
    this.persisted.lastStatus = runStatus;

    const topText = topUsage?.length
      ? `\n主要占用：${topUsage.slice(0, 5).map((u) => `${u.label} ${(u.incomplete ? "统计未完成" : formatBytes(u.bytes))}`).join("、")}`
      : "";
    if (notifyCritical || notifyExhausted) {
      const candidates = await this.cleanup.candidates().catch(() => []);
      const gap = formatBytes(diskGapBytes(current));
      const summary = `已用 ${current.usedPercent}%，剩余 ${formatBytes(current.freeBytes)}。距安全水位还差约 ${gap}。`;
      const detail = candidates.length
        ? `自动清理后还有 ${candidates.length} 项可选，占用约 ${formatBytes(candidates.reduce((sum, item) => sum + item.bytes, 0))}，需确认后清理。`
        : "已完成自动清理，暂无可确认清理的项目。";
      const href = "#/settings/selfheal/disk";
      if (notifyCritical) {
        this.maybeNotify("host-guard:disk-critical", {
          title: "硬盘可用空间严重不足", href, body: summary + detail + topText,
        }, now);
      } else if (candidates.length) {
        this.maybeNotify("host-guard:disk-exhausted", {
          title: "硬盘空间偏紧", href, body: summary + detail,
        }, now, HOST_GUARD_THRESHOLDS.exhaustedNotifyCooldownMs);
      }
    } else if (notifyCleaned) {
      const tierSummary = summarizeByTier(actions);
      this.maybeNotify("host-guard:disk-cleaned", {
        title: "硬盘容量守护已自动清理",
        body: `${note}${tierSummary ? `\n清理明细：${tierSummary}` : ""}`,
      }, now);
    }

    this.save();
    const disk = this.buildDiskSnapshot(current);
    return { generatedAt: now.toISOString(), status: combineStatus(supervisor.status, disk.status), supervisor, disk };
  }

  private protectedPaths(): string[] {
    const out = [process.cwd()];
    if (this.opts.protectedWorkspaces) {
      try {
        for (const p of this.opts.protectedWorkspaces()) {
          if (typeof p === "string" && p.trim()) out.push(p.trim());
        }
      } catch (e) {
        this.opts.log?.(`读取受保护会话工作区失败，跳过 worktree 清理：${(e as Error).message}`);
        // 宁可保守也不误删：把整个 .pi-worktrees 标为保护
        if (this.repoRoot) out.push(join(this.repoRoot, ".pi-worktrees"));
      }
    }
    return out;
  }

  /** 此档只处理可重建的 HTTP 下载缓存。 */
  private async cleanCachesTier(nowMs: number, protectedSet: readonly string[], actions: DiskCleanupAction[], skipped: DiskSkippedItem[]): Promise<void> {
    if (!this.opts.homeDir) return;
    for (const sub of ["Library/Caches/pip/http", "Library/Caches/pip/http-v2", ".cache/pip/http", ".cache/pip/http-v2"]) {
      const root = join(this.opts.homeDir, sub);
      if (!existsSync(root) || safeRealpath(root) !== resolve(root) || isProtectedPath(root, protectedSet)) continue;
      const files: Array<{ path: string; bytes: number; time: number }> = [];
      const walk = (dir: string): void => {
        for (const name of readdirSync(dir)) {
          const path = join(dir, name);
          const st = lstatSync(path);
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) walk(path);
          else if (st.isFile()) files.push({ path, bytes: st.size, time: Math.max(st.mtimeMs, st.atimeMs) });
        }
      };
      try { walk(root); } catch { continue; }
      // lsof exit 1 with no diagnostics means no open files. Any uncertainty protects the cache.
      const opened = await this.execAsync("/usr/sbin/lsof", ["-nP", "+D", root], { timeoutMs: 10_000 });
      if (opened.ok || opened.stdout.trim() || opened.stderr.trim()) {
        skipped.push({ tier: "caches", label: sub, reason: "缓存正在使用或无法确认占用状态" });
        continue;
      }
      let total = files.reduce((sum, f) => sum + f.bytes, 0);
      for (const file of files.sort((a, b) => a.time - b.time)) {
        // At least one day of grace even above the capacity limit.
        const age = nowMs - file.time;
        if (age < 24 * 60 * 60_000 || (age < HOST_GUARD_THRESHOLDS.cacheGraceMs && total <= HOST_GUARD_THRESHOLDS.cacheLimitBytes)) continue;
        try {
          const st = lstatSync(file.path);
          if (!st.isFile() || st.isSymbolicLink() || Math.max(st.mtimeMs, st.atimeMs) !== file.time) continue;
          rmSync(file.path);
          total -= file.bytes;
          actions.push({ tier: "caches", label: "过期 pip HTTP 下载缓存", path: file.path, bytes: file.bytes });
        } catch { /* Concurrent use or removal: leave it for the next sweep. */ }
      }
    }
  }

  private async cleanTempTier(
    nowMs: number,
    protectedSet: readonly string[],
    actions: DiskCleanupAction[],
    skipped: DiskSkippedItem[],
    refreshAndCheckSafe: () => Promise<boolean>,
  ): Promise<boolean> {
    // 1a. .pi-worktrees/verify-*
    if (this.repoRoot) {
      const wtDir = join(this.repoRoot, ".pi-worktrees");
      if (existsSync(wtDir)) {
        let entries: string[] = [];
        try { entries = readdirSync(wtDir).filter((n) => n.startsWith("verify-")).sort(); } catch { entries = []; }
        for (const name of entries) {
          const full = join(wtDir, name);
          if (!isSameOrChild(full, wtDir)) continue;
          if (isProtectedPath(full, protectedSet)) {
            skipped.push({ tier: "temp", label: `.pi-worktrees/${name}`, reason: "处于活跃工作区保护中" });
            continue;
          }
          let mtimeMs = nowMs;
          try { mtimeMs = lstatSync(full).mtimeMs; } catch { continue; }
          if (nowMs - mtimeMs < HOST_GUARD_THRESHOLDS.verifyTempGraceMs) {
            skipped.push({ tier: "temp", label: `.pi-worktrees/${name}`, reason: "在 1 小时宽限期内" });
            continue;
          }
          const bytes = await this.dirSizeBytes(full);
          const removed = await this.removeWorktreeOrDir(full);
          if (removed) {
            actions.push({ tier: "temp", label: `临时验收目录 ${name}`, path: full, bytes });
            if (await refreshAndCheckSafe()) return true;
          }
        }
      }
    }

    // 1b. <tmpDir>/pi-*
    if (this.tmpDir && existsSync(this.tmpDir)) {
      let entries: string[] = [];
      try { entries = readdirSync(this.tmpDir).filter((n) => /^pi-/.test(n)).sort(); } catch { entries = []; }
      for (const name of entries) {
        if (name.endsWith(".pid") || name.endsWith(".lock") || name.endsWith(".sock")) continue;
        const full = join(this.tmpDir, name);
        let st;
        try { st = lstatSync(full); } catch { continue; }
        if (st.isSymbolicLink()) continue;
        if (isProtectedPath(full, protectedSet)) continue;
        if (nowMs - st.mtimeMs < HOST_GUARD_THRESHOLDS.tmpFileGraceMs) continue;
        const bytes = await this.dirSizeBytes(full);
        try {
          rmSync(full, { recursive: true, force: true });
          actions.push({ tier: "temp", label: `临时文件 ${name}`, path: full, bytes });
          if (await refreshAndCheckSafe()) return true;
        } catch (e) {
          skipped.push({ tier: "temp", label: name, reason: `删除失败：${(e as Error).message}` });
        }
      }
    }
    return false;
  }

  private async cleanDeployRecordsTier(
    nowMs: number,
    actions: DiskCleanupAction[],
    skipped: DiskSkippedItem[],
    refreshAndCheckSafe: () => Promise<boolean>,
  ): Promise<boolean> {
    const graceMs = HOST_GUARD_THRESHOLDS.deployRecordGraceMs;
    for (const { sub, label, match } of DEPLOY_RECORD_DIRS) {
      const rootDir = join(this.guiRoot, sub);
      if (!existsSync(rootDir)) continue;
      let entries: string[] = [];
      try { entries = readdirSync(rootDir).filter((n) => match.test(n)).sort(); } catch { continue; }
      let removedCount = 0;
      let removedBytes = 0;
      for (const name of entries) {
        const full = join(rootDir, name);
        let st;
        try { st = lstatSync(full); } catch { continue; }
        if (!st.isFile()) continue;
        if (nowMs - st.mtimeMs < graceMs) continue;
        try {
          rmSync(full, { force: true });
          removedCount++;
          removedBytes += st.size;
        } catch (e) {
          skipped.push({ tier: "deploy-logs", label: `${sub}/${name}`, reason: `删除失败：${(e as Error).message}` });
        }
      }
      if (removedCount > 0) {
        actions.push({ tier: "deploy-logs", label: `${label}（${removedCount} 项）`, path: rootDir, bytes: removedBytes });
        if (await refreshAndCheckSafe()) return true;
      }
    }
    return false;
  }

  private async cleanWorkspaceTier(
    critical: boolean,
    actions: DiskCleanupAction[],
    skipped: DiskSkippedItem[],
    refreshAndCheckSafe: () => Promise<boolean>,
  ): Promise<boolean> {
    const grace = critical ? HOST_GUARD_THRESHOLDS.worktreeCriticalGraceMs : HOST_GUARD_THRESHOLDS.worktreeGraceMs;
    for await (const item of this.workspace.candidates(grace, skipped)) {
      const tier = item.kind === "worktree" ? "worktrees" : item.kind === "template" ? "caches" : "temp";
      const label = ({ worktree: "已合并副本", template: "旧依赖模板", reverse: "反向验证目录" })[item.kind] + " " + item.name;
      try {
        if (await this.workspace.remove(item, grace)) {
          actions.push({ tier, label, path: item.path, bytes: item.bytes });
          if (await refreshAndCheckSafe()) return true;
        } else skipped.push({ tier, label, reason: "状态已变化或正在使用" });
      } catch { skipped.push({ tier, label, reason: "移除失败" }); }
    }
    return false;
  }

  private async cleanArtifactsTier(
    nowMs: number,
    critical: boolean,
    actions: DiskCleanupAction[],
    skipped: DiskSkippedItem[],
    refreshAndCheckSafe: () => Promise<boolean>,
  ): Promise<boolean> {
    if (!this.repoRoot) return false;
    const graceMs = critical ? HOST_GUARD_THRESHOLDS.artifactCriticalGraceMs : HOST_GUARD_THRESHOLDS.artifactGraceMs;
    const targetDir = join(this.repoRoot, "artifacts", "acceptance");
    if (!existsSync(targetDir)) return false;
    let entries: string[] = [];
    try { entries = readdirSync(targetDir).sort(); } catch { return false; }
    let removedCount = 0;
    let removedBytes = 0;
    for (const name of entries) {
      if (name.startsWith(".")) continue;
      const full = join(targetDir, name);
      if (!isSameOrChild(full, targetDir)) continue;
      let st;
      try { st = lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (nowMs - st.mtimeMs < graceMs) continue;
      const bytes = await this.dirSizeBytes(full);
      try {
        rmSync(full, { recursive: true, force: true });
        removedCount++;
        removedBytes += bytes;
      } catch (e) {
        skipped.push({ tier: "artifacts", label: `artifacts/acceptance/${name}`, reason: `删除失败：${(e as Error).message}` });
      }
    }
    if (removedCount > 0) {
      actions.push({ tier: "artifacts", label: `过期验收截图（${removedCount} 项）`, path: targetDir, bytes: removedBytes });
      if (await refreshAndCheckSafe()) return true;
    }
    return false;
  }

  private async removeWorktreeOrDir(path: string): Promise<boolean> {
    if (this.repoRoot) {
      const r = await this.execAsync("git", ["-C", this.repoRoot, "worktree", "remove", "--force", path], { timeoutMs: 15_000 });
      if (r.ok && !existsSync(path)) return true;
    }
    try {
      rmSync(path, { recursive: true, force: true });
      if (this.repoRoot) await this.execAsync("git", ["-C", this.repoRoot, "worktree", "prune"], { timeoutMs: 5_000 });
      return !existsSync(path);
    } catch {
      return false;
    }
  }

  private async measureTopUsage(): Promise<DiskUsageEntry[]> {
    const candidates: Array<{ label: string; path: string }> = [
      ...(this.repoRoot ? [
        { label: "构建与验收产物 (artifacts)", path: join(this.repoRoot, "artifacts") },
      ] : []),
      { label: "平台业务数据 (data)", path: join(this.guiRoot, "data") },
      { label: "蓝绿部署槽位 (slots)", path: join(this.guiRoot, "slots") },
      { label: "部署队列记录 (when-idle)", path: join(this.guiRoot, "when-idle") },
      { label: "门禁记录 (test-gates)", path: join(this.guiRoot, "test-gates") },
    ];
    const out = await this.workspace.usage();
    for (const item of candidates) {
      if (!existsSync(item.path)) continue;
      const bytes = await this.measure(item.path).catch(() => -1);
      out.push(Number.isFinite(bytes) && bytes >= 0 ? { label: item.label, bytes } : { label: item.label, bytes: 0, incomplete: true });
    }
    return out.sort((a, b) => b.bytes - a.bytes);
  }

  /**
   * 白名单外的大头：主目录下各项（含 ~/Library/Application Support 下各应用、缓存、Android 等）。
   * 守护不会删这些，只列出来交给人判断；包含平台仓库 / 控制目录的上级目录不列（已在「主要占用」里）。
   */
  private async measureManualUsage(): Promise<DiskUsageEntry[]> {
    const home = this.opts.homeDir;
    if (!home || !existsSync(home)) return [];
    const platformRoots = [this.guiRoot, ...(this.repoRoot ? [this.repoRoot] : [])].map(safeRealpath);
    const isPlatformAncestor = (p: string): boolean => {
      const r = safeRealpath(p);
      return platformRoots.some((root) => root === r || root.startsWith(r + "/") || r.startsWith(root + "/"));
    };
    const listDirs = (dir: string, skip: ReadonlySet<string> = new Set()): string[] => {
      try {
        return readdirSync(dir)
          .filter((n) => !skip.has(n))
          .map((n) => join(dir, n))
          .filter((p) => {
            try { const st = lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; }
          });
      } catch {
        return [];
      }
    };
    const lib = join(home, "Library");
    const candidates = [
      ...listDirs(home, new Set(["Library", ".Trash", ".cache", ".android"])),
      ...listDirs(join(home, ".cache")),
      ...listDirs(join(home, ".android")),
      ...listDirs(join(lib, "Android")),
      ...listDirs(join(lib, "Caches")),
      ...listDirs(join(lib, "Application Support", "Google")),
      ...listDirs(join(lib, "Application Support"), new Set(["Google"])),
      ...["Containers", "Developer"].map((n) => join(lib, n)).filter((p) => existsSync(p)),
    ].filter((p) => !isPlatformAncestor(p));
    if (!candidates.length) return [];
    // 一次 du 全部候选；没权限的目录 du 会报错但其余行照常输出
    const r = await this.execAsync("/usr/bin/du", ["-sk", ...candidates], { timeoutMs: 120_000 });
    const out: DiskUsageEntry[] = [];
    for (const line of r.stdout.split("\n")) {
      const m = /^(\d+)\t(.+)$/.exec(line.trim());
      if (!m) continue;
      const bytes = Number(m[1]) * 1024;
      if (!(bytes >= HOST_GUARD_THRESHOLDS.manualUsageMinBytes)) continue;
      const p = m[2]!;
      out.push({ label: p.startsWith(home + "/") ? `~/${p.slice(home.length + 1)}` : p, bytes });
    }
    return out.sort((a, b) => b.bytes - a.bytes).slice(0, HOST_GUARD_THRESHOLDS.manualUsageTop);
  }
}

function combineStatus(a: HostGuardStatus, b: HostGuardStatus): HostGuardStatus {
  if (a === "alert" || b === "alert") return "alert";
  if (a === "watch" || b === "watch") return "watch";
  if (a === "ok" || b === "ok") return "ok";
  return "unknown";
}

const TIER_LABEL: Record<DiskCleanupTier, string> = {
  confirmed: "确认清理",
  caches: "过期下载缓存",
  temp: "临时残留",
  "deploy-logs": "过期部署/门禁记录",
  worktrees: "已合并旧 worktree",
  artifacts: "过期验收截图",
};

function summarizeByTier(actions: readonly DiskCleanupAction[]): string {
  const byTier = new Map<DiskCleanupTier, { count: number; bytes: number }>();
  for (const a of actions) {
    const cur = byTier.get(a.tier) ?? { count: 0, bytes: 0 };
    cur.count += 1;
    cur.bytes += a.bytes;
    byTier.set(a.tier, cur);
  }
  return [...byTier.entries()]
    .map(([tier, s]) => `${TIER_LABEL[tier]} ${s.count} 项（${formatBytes(s.bytes)}）`)
    .join("；");
}

/** 仅用于展示/日志的相对路径简写 */
export const shortWorktreeLabel = (p: string): string => basename(p);
