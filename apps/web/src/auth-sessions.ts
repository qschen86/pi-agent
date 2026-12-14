/**
 * 对外登录的服务端会话（V2.8 §8 公网启用条件）。
 *
 * 以前的凭据由密码派生、固定不变：cookie 有 Max-Age，但服务端无法让某一个登录过期或单独吊销。
 * 现在每次登录发一个随机 token，服务端只存它的哈希、签发时间、到期时间与吊销时间：
 *   - 绝对期限（默认 30 天）与闲置期限（默认 7 天）到了即失效
 *   - 可以单独吊销某个登录，不影响其他有效登录；改密码让全部登录失效
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { withAuthFileLock } from './auth-file-lock.js';

export interface AuthSessionRecord {
  id: string;
  tokenHash: string;
  /** 签发时的密码指纹：改密码后旧登录全部失效 */
  passwordTag: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  revokedAt?: string;
  revokeReason?: string;
  userAgent: string;
  kind?: "browser" | "device" | "acceptance";
  /** 手机 App 的稳定安装标识：同一台手机重新配对时复用同一条设备会话，不新增记录。 */
  deviceId?: string;
  /** 浏览器的稳定标识（来自 pi_agent_client Cookie）：同一浏览器再次登录复用它原来的会话。 */
  clientId?: string;
  /** 签发入口的主机名（不含端口）：同一台设备在主域与备用域各有一条登录，列表按设备合并显示。 */
  host?: string;
}

export type AuthFailureReason = "no-cookie" | "malformed" | "unknown" | "unknown-in-memory" | "revoked" | "password-changed" | "expired" | "idle";

export interface AuthSessionOptions { file?: string; ttlMs?: number; idleMs?: number; password: string }

export interface AuthSessionIssueOptions { deviceId?: string; clientId?: string; host?: string }

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
/** 手机安装标识：只接受安全字符，长度受限；不合法就当没带。 */
export const normalizeDeviceId = (raw: unknown): string | undefined =>
  typeof raw === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(raw) ? raw : undefined;
/** 浏览器标识与安装标识同一套字符规则：它只是随机串，不是凭据。 */
export const normalizeClientId = normalizeDeviceId;
/** 入口主机名：只留小写主机名，端口与协议都去掉。 */
const normalizeHost = (raw: unknown): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const host = raw.trim().toLowerCase().replace(/:\d+$/, "");
  return /^[a-z0-9.-]{3,253}$/.test(host) ? host : undefined;
};
const DEVICE_WINDOW_MS = 90 * 24 * 3600_000;
/** 旧设备会话超过这么久没再用过，才算被同一条重新配对取代（另一个入口还在用就保留）。 */
const SUPERSEDE_IDLE_MS = 24 * 3600_000;
/** 「Android: vivo V2502A」「Remote: vivo V2502A」都算同一台手机，重新配对时收掉旧的。 */
const phoneLabel = (userAgent: string): string | undefined => {
  const m = /^(?:Android|iOS|iPhone|iPad|Remote)\s*[:：]\s*(.+)$/i.exec((userAgent ?? "").trim());
  const label = m?.[1]?.trim().toLowerCase();
  return label ? label.slice(0, 80) : undefined;
};
/** 验收登录态：只给平台浏览器用的短期登录，绝对期限固定，不续期（见 issueAcceptance）。 */
export const ACCEPTANCE_TTL_MS = 60 * 60_000;

export class AuthSessions {
  private records: Record<string, AuthSessionRecord> = {};
  private readonly ttlMs: number;
  private readonly idleMs: number;
  private readonly passwordTag: string;
  private dirty = false;
  private flushTimer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: AuthSessionOptions) {
    this.ttlMs = opts.ttlMs ?? 30 * 24 * 3600_000;
    this.idleMs = opts.idleMs ?? 7 * 24 * 3600_000;
    this.passwordTag = hash(`pi-agent-password-tag|${opts.password}`).slice(0, 16);
    if (opts.file && existsSync(opts.file)) {
      try { this.records = JSON.parse(readFileSync(opts.file, "utf8")) as Record<string, AuthSessionRecord>; } catch { this.records = {}; }
    }
  }

  get maxAgeSeconds(): number { return Math.floor(this.ttlMs / 1000); }

  issue(userAgent: string, kind: "browser" | "device" = "browser", opts: AuthSessionIssueOptions = {}): { token: string; record: AuthSessionRecord } {
    const host = normalizeHost(opts.host);
    const clientId = kind === 'browser' ? normalizeClientId(opts.clientId) : undefined;
    // 同一个浏览器再次登录（换了入口域名之外的任何重新登录）：复用原记录，只换令牌，不新增一条。
    const reused = clientId ? this.rotateBrowser(clientId, userAgent, host) ?? this.adoptBrowser(clientId, userAgent, host) : undefined;
    if (reused) return reused;
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    const deviceId = kind === 'device' ? normalizeDeviceId(opts.deviceId) : undefined;
    const record: AuthSessionRecord = {
      id: `ls-${randomUUID().slice(0, 12)}`, tokenHash: hash(token), passwordTag: this.passwordTag,
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + (kind === 'device' ? DEVICE_WINDOW_MS : this.ttlMs)).toISOString(), lastSeenAt: new Date(now).toISOString(),
      kind, userAgent: userAgent.slice(0, 160), ...(deviceId ? { deviceId } : {}), ...(clientId ? { clientId } : {}), ...(host ? { host } : {})
    };
    this.records[record.id] = record;
    if (kind === 'device') this.revokeSupersededDevices(record.id, now);
    this.prune();
    this.save(true);
    return { token, record };
  }

  /**
   * 验收专用登录：平台浏览器在备用域名上验收时用，令牌只在宿主进程内流转，模型拿不到。
   * 绝对期限 ACCEPTANCE_TTL_MS、不续期；不进登录列表；服务端另拒绝它访问 /api/auth/*（见 server.ts）。
   * `label` 只写会话标识，不写令牌。
   */
  issueAcceptance(label: string): { token: string; record: AuthSessionRecord } {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    const record: AuthSessionRecord = {
      id: `la-${randomUUID().slice(0, 12)}`, tokenHash: hash(token), passwordTag: this.passwordTag,
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + ACCEPTANCE_TTL_MS).toISOString(), lastSeenAt: new Date(now).toISOString(),
      kind: "acceptance", userAgent: `platform-acceptance ${label}`.slice(0, 160)
    };
    this.records[record.id] = record;
    this.prune();
    this.save(true);
    return { token, record };
  }

  /** 启动清扫：上个进程崩溃或重启时没来得及作废的验收登录一律作废（浏览器随进程一起没了）。 */
  revokeAllAcceptance(reason: string): number {
    if (this.opts.file) this.inspectFresh(undefined);
    let n = 0;
    for (const r of Object.values(this.records)) if (r.kind === "acceptance" && !r.revokedAt) { r.revokedAt = new Date().toISOString(); r.revokeReason = reason; n++; }
    if (n) this.save(true);
    return n;
  }

  /** 有效则返回记录并刷新最后使用时间；过期、闲置超时、吊销、改过密码都返回 undefined */
  check(token: string | undefined): AuthSessionRecord | undefined {
    const result = this.inspect(token);
    return result.ok ? result.record : undefined;
  }

  /** Device traffic must observe credentials issued/revoked in the other serving slot. */
  inspectFresh(token: string | undefined): ReturnType<AuthSessions['inspect']> {
    if (this.opts.file) {
      try {
        this.records = JSON.parse(readFileSync(this.opts.file, 'utf8')) as Record<string, AuthSessionRecord>;
      } catch { return { ok: false, reason: 'unknown' }; }
    }
    return this.inspect(token);
  }

  /** 同 check，但失败时说明原因（只用于诊断日志，不含 token） */
  inspect(token: string | undefined): { ok: true; record: AuthSessionRecord } | { ok: false; reason: AuthFailureReason; id?: string } {
    if (!token) return { ok: false, reason: "no-cookie" };
    if (token.length > 200) return { ok: false, reason: "malformed" };
    const h = hash(token);
    const r = Object.values(this.records).find((x) => x.tokenHash === h);
    if (!r) return { ok: false, reason: this.opts.file && this.knownOnDisk(h) ? "unknown-in-memory" : "unknown" };
    if (r.revokedAt) return { ok: false, reason: "revoked", id: r.id };
    if (r.passwordTag !== this.passwordTag) return { ok: false, reason: "password-changed", id: r.id };
    const now = Date.now();
    if (Date.parse(r.expiresAt) <= now) return { ok: false, reason: "expired", id: r.id };
    if (Date.parse(r.lastSeenAt) + (r.kind === 'device' ? DEVICE_WINDOW_MS : this.idleMs) <= now) return { ok: false, reason: "idle", id: r.id };
    // 最后使用时间每分钟最多落盘一次
    if (now - Date.parse(r.lastSeenAt) > 60_000) { r.lastSeenAt = new Date(now).toISOString(); this.save(false); }
    return { ok: true, record: r };
  }

  /** 内存里没有、磁盘上却有：说明另一个进程（如部署时的另一槽位）在本进程读盘后签发了它 */
  private knownOnDisk(tokenHash: string): boolean {
    try {
      const disk = JSON.parse(readFileSync(this.opts.file!, "utf8")) as Record<string, AuthSessionRecord>;
      return Object.values(disk).some((x) => x.tokenHash === tokenHash);
    } catch { return false; }
  }

  revoke(id: string, reason: string): boolean {
    if (this.opts.file) this.inspectFresh(undefined);
    const r = this.records[id];
    if (!r || r.revokedAt) return false;
    r.revokedAt = new Date().toISOString();
    r.revokeReason = reason;
    this.save(true);
    return true;
  }

  /** Explicit foreground renewal. Stable identity keeps push bindings and revocation intact. */
  renewDevice(id: string): AuthSessionRecord | undefined {
    const renew = () => {
      if (this.opts.file) this.records = JSON.parse(readFileSync(this.opts.file, 'utf8')) as Record<string, AuthSessionRecord>;
      const r = this.records[id], now = Date.now();
      if (!r || r.kind !== 'device' || r.revokedAt || r.passwordTag !== this.passwordTag ||
          Date.parse(r.expiresAt) <= now || Date.parse(r.lastSeenAt) + DEVICE_WINDOW_MS <= now) return undefined;
      r.expiresAt = new Date(now + DEVICE_WINDOW_MS).toISOString(); r.lastSeenAt = new Date(now).toISOString();
      if (this.opts.file) {
        const temp = `${this.opts.file}.renew-${process.pid}`;
        writeFileSync(temp, JSON.stringify(this.records, null, 1), {mode: 0o600}); renameSync(temp, this.opts.file);
      }
      return {...r};
    };
    return this.opts.file ? withAuthFileLock(this.opts.file, renew) : renew();
  }

  /**
   * 同一台手机再次配对：沿用原来的会话 id，只换新令牌并续期。
   * 这样「链接设备」列表和「登录管理」里始终只有一条记录，旧的配对令牌立即失效。
   */
  rotateDevice(id: string, userAgent?: string): { token: string; record: AuthSessionRecord } | undefined {
    const rotate = () => {
      if (this.opts.file) {
        try { this.records = JSON.parse(readFileSync(this.opts.file, "utf8")) as Record<string, AuthSessionRecord>; }
        catch { /* 读不到就按内存记录处理 */ }
      }
      const r = this.records[id], now = Date.now();
      if (!r || r.kind !== 'device' || r.revokedAt || r.passwordTag !== this.passwordTag ||
          Date.parse(r.expiresAt) <= now || Date.parse(r.lastSeenAt) + DEVICE_WINDOW_MS <= now) return undefined;
      const token = randomBytes(32).toString("base64url");
      r.tokenHash = hash(token);
      r.lastSeenAt = new Date(now).toISOString();
      r.expiresAt = new Date(now + DEVICE_WINDOW_MS).toISOString();
      if (userAgent) r.userAgent = userAgent.slice(0, 160);
      this.dirty = true;
      if (this.opts.file) {
        const tmp = `${this.opts.file}.rotate-${process.pid}`;
        writeFileSync(tmp, JSON.stringify(this.records, null, 1), { mode: 0o600 });
        renameSync(tmp, this.opts.file);
      }
      return { token, record: { ...r } };
    };
    return this.opts.file ? withAuthFileLock(this.opts.file, rotate) : rotate();
  }

  /** 同一浏览器再次登录：沿用原来的会话 id，只换令牌、更新最后使用时间与入口，不新增记录。 */
  rotateBrowser(clientId: string, userAgent?: string, host?: string): { token: string; record: AuthSessionRecord } | undefined {
    const wanted = normalizeClientId(clientId);
    if (!wanted) return undefined;
    return this.withBrowserLock((now) => {
      const r = Object.values(this.records).find((x) => x.kind === 'browser' && x.clientId === wanted && this.alive(x, now));
      return r ? this.rewrite(r, { userAgent, host, clientId: wanted }) : undefined;
    });
  }

  /**
   * 老记录（本次升级前签发的浏览器登录）没有客户端标识：同一个浏览器登录时认领最近在用的那条，
   * 不另开一条。这样升级后第一次登录就把原来的记录接过来，而不是又堆一条新的。
   */
  private adoptBrowser(clientId: string, userAgent?: string, host?: string): { token: string; record: AuthSessionRecord } | undefined {
    const wanted = normalizeClientId(clientId);
    if (!wanted || !userAgent) return undefined;
    return this.withBrowserLock((now) => {
      const ua = userAgent.slice(0, 160);
      const [r] = Object.values(this.records)
        .filter((x) => x.kind === 'browser' && !x.clientId && x.userAgent === ua && this.alive(x, now))
        .sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
      return r ? this.rewrite(r, { userAgent, host, clientId: wanted }) : undefined;
    });
  }

  /** 换令牌并落盘：复用的登录只换凭据，会话 id 不变（推送绑定、吊销记录都还能对上）。 */
  private rewrite(r: AuthSessionRecord, patch: { userAgent?: string; host?: string; clientId?: string }): { token: string; record: AuthSessionRecord } {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    r.tokenHash = hash(token);
    r.lastSeenAt = new Date(now).toISOString();
    r.expiresAt = new Date(now + this.ttlMs).toISOString();
    if (patch.userAgent) r.userAgent = patch.userAgent.slice(0, 160);
    if (patch.host) r.host = patch.host;
    if (patch.clientId) r.clientId = patch.clientId;
    this.dirty = true;
    if (this.opts.file) {
      const tmp = `${this.opts.file}.rewrite-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(this.records, null, 1), { mode: 0o600 });
      renameSync(tmp, this.opts.file);
    }
    return { token, record: { ...r } };
  }

  /** 读最新一份记录再改：部署时两个槽位各持一份，先读盘避免把对方刚签发的登录覆盖掉。 */
  private withBrowserLock<T>(run: (now: number) => T | undefined): T | undefined {
    const reload = () => {
      if (this.opts.file) {
        try { this.records = JSON.parse(readFileSync(this.opts.file, "utf8")) as Record<string, AuthSessionRecord>; }
        catch { /* 读不到就按内存记录处理 */ }
      }
      return run(Date.now());
    };
    return this.opts.file ? withAuthFileLock(this.opts.file, reload) : reload();
  }

  /**
   * 同一台手机重新配对后，把更早的、已经闲置的重复设备会话作废（保留刚签发的这条）。
   * 另一个入口还在用（24 小时内活跃）的不动，避免把并存的登录一起踢掉。
   */
  private revokeSupersededDevices(keepId: string, now: number): number {
    const keep = this.records[keepId];
    const label = keep?.kind === 'device' ? phoneLabel(keep.userAgent) : undefined;
    if (!label) return 0;
    let n = 0;
    for (const r of Object.values(this.records)) {
      if (r.id === keepId || r.kind !== 'device' || r.revokedAt) continue;
      if (phoneLabel(r.userAgent) !== label) continue;
      if (Date.parse(r.lastSeenAt) > now - SUPERSEDE_IDLE_MS) continue;
      r.revokedAt = new Date(now).toISOString(); r.revokeReason = '同一台手机重新配对'; n++;
    }
    return n;
  }

  /**
   * 启动清扫：历史上同一台手机堆下的多条设备登录只留最近活跃的一条。
   * 幂等，每次启动跑一遍，把之前重复配对留下的、再也不会被使用的记录收进历史。
   */
  sweepSupersededDevices(): number {
    if (this.opts.file) {
      try { this.records = JSON.parse(readFileSync(this.opts.file, "utf8")) as Record<string, AuthSessionRecord>; }
      catch { return 0; }
    }
    const now = Date.now();
    const groups = new Map<string, AuthSessionRecord[]>();
    for (const r of Object.values(this.records)) {
      if (r.kind !== 'device' || r.revokedAt) continue;
      const label = phoneLabel(r.userAgent);
      if (!label) continue;
      const list = groups.get(label);
      if (list) list.push(r); else groups.set(label, [r]);
    }
    let n = 0;
    for (const rows of groups.values()) {
      if (rows.length < 2) continue;
      rows.sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
      for (const r of rows.slice(1)) {
        if (Date.parse(r.lastSeenAt) > now - SUPERSEDE_IDLE_MS) continue;
        r.revokedAt = new Date(now).toISOString(); r.revokeReason = '同一台手机重新配对'; n++;
      }
    }
    if (n) this.save(true);
    return n;
  }

  /** 一条登录是否仍然有效（未吊销、密码未改、未过期、未闲置超时）。 */
  private alive(r: AuthSessionRecord | undefined, now = Date.now()): r is AuthSessionRecord {
    if (!r || r.revokedAt || r.passwordTag !== this.passwordTag) return false;
    if (Date.parse(r.expiresAt) <= now) return false;
    return Date.parse(r.lastSeenAt) + (r.kind === 'device' ? DEVICE_WINDOW_MS : this.idleMs) > now;
  }

  /** 按手机安装标识找还有效的设备会话（重新配对时复用，不重复造记录）。 */
  findActiveDevice(deviceId: string): ReturnType<AuthSessions['list']>[number] | undefined {
    const wanted = normalizeDeviceId(deviceId);
    if (!wanted) return undefined;
    return this.list().find((r) => r.kind === 'device' && r.active && r.deviceId === wanted);
  }

  /** Background delivery must validate a login without extending its idle lifetime. */
  isActive(id: string): boolean {
    let r = this.records[id];
    if (this.opts.file && existsSync(this.opts.file)) {
      try {
        const disk = JSON.parse(readFileSync(this.opts.file, "utf8")) as Record<string, AuthSessionRecord>;
        const saved = disk[id];
        if (!saved || saved.revokedAt) return false;
        r = r && Date.parse(r.lastSeenAt) > Date.parse(saved.lastSeenAt) ? r : saved;
      } catch { return false; }
    }
    const now = Date.now();
    return !!r && !r.revokedAt && r.passwordTag === this.passwordTag && Date.parse(r.expiresAt) > now && Date.parse(r.lastSeenAt) + (r.kind === 'device' ? DEVICE_WINDOW_MS : this.idleMs) > now;
  }

  revokeOthers(keepId: string): number {
    if (this.opts.file) this.inspectFresh(undefined);
    let n = 0;
    for (const r of Object.values(this.records)) if (r.id !== keepId && !r.revokedAt) { r.revokedAt = new Date().toISOString(); r.revokeReason = "在别处退出其他登录"; n++; }
    this.save(true);
    return n;
  }

  list(): Array<Omit<AuthSessionRecord, "tokenHash" | "passwordTag" | "clientId"> & { active: boolean }> {
    if (this.opts.file) this.inspectFresh(undefined);
    const now = Date.now();
    // 历史记录只保留最近 50 条。有效登录全量展示，避免漏掉当前登录或可退出的旧设备。
    let historyCount = 0;
    return Object.values(this.records).filter((r) => r.kind !== "acceptance")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ tokenHash: _t, passwordTag, clientId: _c, ...r }) => ({ ...r, active: this.alive({ ...r, passwordTag } as AuthSessionRecord, now) }))
      .filter(row => row.active || historyCount++ < 50);
  }

  /** 只留近 90 天的记录（含已吊销的，作审计） */
  private prune(): void {
    const cutoff = Date.now() - 90 * 24 * 3600_000;
    for (const [id, r] of Object.entries(this.records)) if (Date.parse(r.expiresAt) < cutoff) delete this.records[id];
  }

  private save(now: boolean): void {
    if (!this.opts.file) return;
    this.dirty = true;
    const write = () => {
      this.flushTimer = undefined;
      if (!this.dirty || !this.opts.file) return;
      this.dirty = false;
      withAuthFileLock(this.opts.file, () => {
        const disk = existsSync(this.opts.file!) ? JSON.parse(readFileSync(this.opts.file!, 'utf8')) as Record<string, AuthSessionRecord> : {};
        for (const [id, incoming] of Object.entries(this.records)) {
          const old = disk[id];
          // Revocations are monotonic; a stale slot must never resurrect one.
          disk[id] = old?.revokedAt ? old : { ...incoming, ...(old && Date.parse(old.lastSeenAt) > Date.parse(incoming.lastSeenAt) ? { lastSeenAt: old.lastSeenAt } : {}), ...(old?.kind === 'device' && Date.parse(old.expiresAt) > Date.parse(incoming.expiresAt) ? {expiresAt: old.expiresAt} : {}) };
        }
        this.records = disk;
        this.prune();
        const tmp = `${this.opts.file}.tmp-${process.pid}`;
        writeFileSync(tmp, JSON.stringify(this.records, null, 1), { mode: 0o600 });
        renameSync(tmp, this.opts.file!);
      });
    };
    if (now) { if (this.flushTimer) clearTimeout(this.flushTimer); write(); }
    else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        try { write(); }
        catch {
          // A last-seen update is best effort. Issue/revoke still fail synchronously.
          this.dirty = true;
          console.error('登录活动时间暂未保存，将在后续访问重试');
        }
      }, 5000);
      this.flushTimer.unref();
    }
  }
}
