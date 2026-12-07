/**
 * 宿主机加密 Session Token Vault：
 * - 按 sessionId 隔离，同会话内同一原值永远映射为同一稳定占位符（保护 Prompt Prefix Cache）；
 * - 使用 AES-256-GCM 静态加密落盘，目录 0700、文件 0600，绝不暴露给沙箱；
 * - 支持按轮次（turn）记录与汇总安全脱敏统计（TurnPrivacyStats），不含完整明文。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { maskPreview } from "./normalize.js";
import {
  ENTITY_CN_LABEL,
  ENTITY_SHORT_TAG,
  type PrivacyEntityType,
  type PrivacyProfile,
  type PrivacySourceChannel,
  type ProtectedItemSummary,
  type TurnPrivacyStats,
  type VaultEntry
} from "./types.js";

const VAULT_FILE_VERSION = 1;

interface PersistedVaultData {
  version: number;
  sessionId: string;
  updatedAt: string;
  counters: Record<string, number>;
  entries: VaultEntry[];
}

export interface TurnPrivacyTracker {
  recordProtected(entry: VaultEntry, channel: PrivacySourceChannel): void;
  recordRestored(count?: number): void;
  recordUnrestored(count?: number): void;
  markPresidioUsed(): void;
  snapshot(opts: { scope: "full-proxy" | "app-io"; profile: PrivacyProfile }): TurnPrivacyStats;
}

class InMemoryTurnTracker implements TurnPrivacyTracker {
  private readonly items = new Map<string, ProtectedItemSummary>();
  private protectedCount = 0;
  private restoredCount = 0;
  private unrestoredPlaceholders = 0;
  private presidioUsed = false;

  recordProtected(entry: VaultEntry, channel: PrivacySourceChannel): void {
    this.protectedCount += 1;
    const existing = this.items.get(entry.placeholder);
    if (existing) {
      existing.count += 1;
      if (!existing.channels.includes(channel)) existing.channels.push(channel);
      return;
    }
    this.items.set(entry.placeholder, {
      placeholder: entry.placeholder,
      entityType: entry.entityType,
      preview: entry.preview,
      ...(entry.label ? { label: entry.label } : {}),
      count: 1,
      channels: [channel]
    });
  }

  recordRestored(count = 1): void {
    this.restoredCount += count;
  }

  recordUnrestored(count = 1): void {
    this.unrestoredPlaceholders += count;
  }

  markPresidioUsed(): void {
    this.presidioUsed = true;
  }

  snapshot(opts: { scope: "full-proxy" | "app-io"; profile: PrivacyProfile }): TurnPrivacyStats {
    const byCatMap = new Map<PrivacyEntityType, number>();
    const items = [...this.items.values()];
    for (const item of items) {
      byCatMap.set(item.entityType, (byCatMap.get(item.entityType) ?? 0) + item.count);
    }
    const byCategory = [...byCatMap.entries()]
      .map(([entityType, count]) => ({
        entityType,
        label: ENTITY_CN_LABEL[entityType] ?? entityType,
        count
      }))
      .sort((a, b) => b.count - a.count);
    return {
      protectedCount: this.protectedCount,
      uniqueEntities: items.length,
      restoredCount: this.restoredCount,
      unrestoredPlaceholders: this.unrestoredPlaceholders,
      scope: opts.scope,
      engine: this.presidioUsed ? "node-l1+presidio" : "node-l1",
      profile: opts.profile,
      byCategory,
      items
    };
  }
}

export class SessionPrivacyVault {
  private readonly valueToPlaceholder = new Map<string, string>();
  private readonly placeholderToEntry = new Map<string, VaultEntry>();
  private readonly counters = new Map<string, number>();
  private dirty = false;

  constructor(
    readonly sessionId: string,
    private readonly persist?: (data: PersistedVaultData) => void,
    initial?: PersistedVaultData
  ) {
    if (initial) {
      for (const [k, v] of Object.entries(initial.counters ?? {})) this.counters.set(k, v);
      for (const entry of initial.entries ?? []) {
        this.valueToPlaceholder.set(entry.original, entry.placeholder);
        this.placeholderToEntry.set(entry.placeholder, { ...entry, channels: [...entry.channels] });
      }
    }
  }

  /** 为原文分配或复用稳定占位符 */
  getOrCreate(
    original: string,
    entityType: PrivacyEntityType,
    channel: PrivacySourceChannel,
    label?: string
  ): VaultEntry {
    const existingPlaceholder = this.valueToPlaceholder.get(original);
    if (existingPlaceholder) {
      const entry = this.placeholderToEntry.get(existingPlaceholder)!;
      entry.hitCount += 1;
      if (!entry.channels.includes(channel)) entry.channels.push(channel);
      if (!entry.label && label) entry.label = label;
      this.dirty = true;
      return entry;
    }
    const shortTag = ENTITY_SHORT_TAG[entityType] ?? "CUSTOM";
    const nextNo = (this.counters.get(shortTag) ?? 0) + 1;
    this.counters.set(shortTag, nextNo);
    const placeholder = `⟪PII:${shortTag}:${nextNo}⟫`;
    const entry: VaultEntry = {
      placeholder,
      original,
      entityType,
      preview: maskPreview(original, entityType),
      ...(label ? { label } : {}),
      createdAt: new Date().toISOString(),
      hitCount: 1,
      channels: [channel]
    };
    this.valueToPlaceholder.set(original, placeholder);
    this.placeholderToEntry.set(placeholder, entry);
    this.dirty = true;
    return entry;
  }

  lookup(placeholder: string): VaultEntry | undefined {
    return this.placeholderToEntry.get(placeholder);
  }

  hasEntries(): boolean {
    return this.placeholderToEntry.size > 0;
  }

  listEntries(): VaultEntry[] {
    return [...this.placeholderToEntry.values()].map((e) => ({ ...e, channels: [...e.channels] }));
  }

  flush(): void {
    if (!this.dirty || !this.persist) return;
    this.persist({
      version: VAULT_FILE_VERSION,
      sessionId: this.sessionId,
      updatedAt: new Date().toISOString(),
      counters: Object.fromEntries(this.counters.entries()),
      entries: this.listEntries()
    });
    this.dirty = false;
  }
}

export interface VaultStoreOptions {
  /** 宿主机私有落盘目录；不传时为纯内存 Vault（适用于测试或无状态调用） */
  rootDir?: string;
}

function safeFileId(sessionId: string): string {
  return createHash("sha256").update(sessionId, "utf8").digest("hex").slice(0, 32);
}

/** 宿主机加密 Vault 管理器 */
export class PrivacyVaultStore {
  private readonly sessions = new Map<string, SessionPrivacyVault>();
  private readonly trackers = new Map<string, InMemoryTurnTracker>();
  private masterKey?: Buffer;

  constructor(private readonly options: VaultStoreOptions = {}) {
    if (options.rootDir) {
      mkdirSync(options.rootDir, { recursive: true, mode: 0o700 });
      if (lstatSync(options.rootDir).isSymbolicLink()) {
        throw new Error("PRIVACY_VAULT_UNSAFE: vault root must not be a symlink");
      }
      chmodSync(options.rootDir, 0o700);
      this.masterKey = this.loadOrCreateMasterKey(options.rootDir);
    }
  }

  private loadOrCreateMasterKey(rootDir: string): Buffer {
    const keyPath = join(rootDir, "master.key");
    if (existsSync(keyPath)) {
      const st = lstatSync(keyPath);
      if (!st.isFile() || st.isSymbolicLink() || (st.mode & 0o077) !== 0) {
        throw new Error("PRIVACY_VAULT_UNSAFE: master.key permissions or file type invalid");
      }
      const hex = readFileSync(keyPath, "utf8").trim();
      const buf = Buffer.from(hex, "hex");
      if (buf.length !== 32) throw new Error("PRIVACY_VAULT_CORRUPT: invalid master.key length");
      return buf;
    }
    const key = randomBytes(32);
    const tmp = `${keyPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, key.toString("hex"), { mode: 0o600, flag: "wx" });
      renameSync(tmp, keyPath);
    } finally {
      rmSync(tmp, { force: true });
    }
    return key;
  }

  private encrypt(payload: PersistedVaultData): Buffer {
    if (!this.masterKey) throw new Error("Master key unavailable");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.masterKey, iv);
    const plain = Buffer.from(JSON.stringify(payload), "utf8");
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    // 文件格式: [1B version][12B iv][16B authTag][N bytes ciphertext]
    return Buffer.concat([Buffer.from([VAULT_FILE_VERSION]), iv, tag, encrypted]);
  }

  private decrypt(buf: Buffer): PersistedVaultData {
    if (!this.masterKey) throw new Error("Master key unavailable");
    if (buf.length < 1 + 12 + 16 || buf[0] !== VAULT_FILE_VERSION) {
      throw new Error("PRIVACY_VAULT_CORRUPT: unsupported vault format");
    }
    const iv = buf.subarray(1, 13);
    const tag = buf.subarray(13, 29);
    const ciphertext = buf.subarray(29);
    const decipher = createDecipheriv("aes-256-gcm", this.masterKey, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    return JSON.parse(plain) as PersistedVaultData;
  }

  private filePath(sessionId: string): string | undefined {
    if (!this.options.rootDir) return undefined;
    return join(this.options.rootDir, `${safeFileId(sessionId)}.enc`);
  }

  getSessionVault(sessionId: string): SessionPrivacyVault {
    const cached = this.sessions.get(sessionId);
    if (cached) return cached;

    const path = this.filePath(sessionId);
    let initial: PersistedVaultData | undefined;
    if (path && existsSync(path)) {
      const st = lstatSync(path);
      if (!st.isFile() || st.isSymbolicLink() || (st.mode & 0o077) !== 0) {
        throw new Error("PRIVACY_VAULT_UNSAFE: session vault file invalid");
      }
      try {
        initial = this.decrypt(readFileSync(path));
      } catch {
        // 损坏文件不崩溃整轮，按新 Vault 重建（旧加密块不会外泄）
        initial = undefined;
      }
    }

    const persist = path
      ? (data: PersistedVaultData) => {
          const tmp = `${path}.${randomUUID()}.tmp`;
          try {
            writeFileSync(tmp, this.encrypt(data), { mode: 0o600, flag: "wx" });
            renameSync(tmp, path);
          } finally {
            rmSync(tmp, { force: true });
          }
        }
      : undefined;

    const vault = new SessionPrivacyVault(sessionId, persist, initial);
    this.sessions.set(sessionId, vault);
    return vault;
  }

  /** 获取或创建指定 sessionId + turnKey 的轮次统计追踪器 */
  getTurnTracker(trackerKey: string): TurnPrivacyTracker {
    let tracker = this.trackers.get(trackerKey);
    if (!tracker) {
      tracker = new InMemoryTurnTracker();
      this.trackers.set(trackerKey, tracker);
    }
    return tracker;
  }

  /** 消费并移除本轮统计追踪器 */
  consumeTurnStats(
    trackerKey: string,
    opts: { scope: "full-proxy" | "app-io"; profile: PrivacyProfile }
  ): TurnPrivacyStats | undefined {
    const tracker = this.trackers.get(trackerKey);
    if (!tracker) return undefined;
    this.trackers.delete(trackerKey);
    const stats = tracker.snapshot(opts);
    return stats.protectedCount > 0 || stats.restoredCount > 0 ? stats : undefined;
  }

  deleteSession(sessionId: string): void {
    this.sessions.delete(sessionId);
    const path = this.filePath(sessionId);
    if (path) rmSync(path, { force: true });
  }

  /** 清理超过 maxAgeMs 未更新的加密 Vault 文件 */
  pruneExpired(maxAgeMs: number, nowMs = Date.now()): number {
    if (!this.options.rootDir || !existsSync(this.options.rootDir)) return 0;
    let removed = 0;
    for (const name of readdirSync(this.options.rootDir)) {
      if (!name.endsWith(".enc")) continue;
      const full = join(this.options.rootDir, name);
      try {
        const st = statSync(full);
        if (nowMs - st.mtimeMs > maxAgeMs) {
          rmSync(full, { force: true });
          removed += 1;
        }
      } catch {
        /* 忽略并发删除 */
      }
    }
    return removed;
  }
}
