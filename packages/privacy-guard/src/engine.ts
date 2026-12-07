/**
 * PrivacyGuardEngine：统一脱敏/还原编排门面。
 * 负责：全角归一化 → L1/L2 识别器执行 → 白名单过滤 → 冲突 Span 消解 → Session Vault 稳定映射 → 轮次统计。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { extractCodeRanges, normalizeFullWidth } from "./normalize.js";
import {
  BuiltInRuleRecognizer,
  findPlaceholderRanges,
  LexiconRecognizer,
  PresidioRemoteRecognizer
} from "./recognizers.js";
import { deanonymizeJsonValue, deanonymizeText, StreamingDeanonymizer } from "./streaming.js";
import {
  DEFAULT_PRIVACY_CONFIG,
  type CustomLexiconEntry,
  type PrivacyConfig,
  type PrivacyProfile,
  type PrivacyRecognizer,
  type PrivacySourceChannel,
  type RecognizerResult,
  type TurnPrivacyStats,
  type VaultEntry
} from "./types.js";
import { PrivacyVaultStore, type SessionPrivacyVault, type TurnPrivacyTracker } from "./vault.js";

export interface AnonymizeContext {
  sessionId: string;
  /** 可选轮次追踪键（如 `${sessionId}:turn:${turnNo}`），不传时默认用 sessionId */
  trackerKey?: string;
  channel: PrivacySourceChannel;
  profile?: PrivacyProfile;
}

export interface AnonymizeResult {
  text: string;
  changed: boolean;
  hits: Array<{ entry: VaultEntry; result: RecognizerResult }>;
}

export interface PrivacyGuardEngineOptions {
  config?: Partial<PrivacyConfig>;
  /** 宿主机私有 Vault 根目录；不传则仅内存 Vault */
  vaultRootDir?: string;
  /** 额外自定义识别器（如注入测试替身或自定义 L2） */
  extraRecognizers?: PrivacyRecognizer[];
  fetchImpl?: typeof fetch;
  onL2Degraded?: (reason: string) => void;
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function priorityScore(r: RecognizerResult): number {
  const sourceWeight = r.source === "l1-lexicon" ? 2.0 : r.source === "l1-rule" ? 1.0 : 0.0;
  return sourceWeight + r.score;
}

/** 冲突消解：优先自定义词库 > 高置信度 > 更长匹配 > 靠前位置，保证输出互不重叠 */
export function resolveOverlaps(
  candidates: readonly RecognizerResult[],
  blockedRanges: readonly { start: number; end: number }[]
): RecognizerResult[] {
  const sorted = [...candidates].sort((a, b) => {
    const pDiff = priorityScore(b) - priorityScore(a);
    if (Math.abs(pDiff) > 1e-6) return pDiff;
    const lenDiff = (b.end - b.start) - (a.end - a.start);
    if (lenDiff !== 0) return lenDiff;
    return a.start - b.start;
  });

  const chosen: RecognizerResult[] = [];
  for (const c of sorted) {
    if (c.end <= c.start) continue;
    if (blockedRanges.some((b) => overlaps(c, b))) continue;
    if (chosen.some((existing) => overlaps(c, existing))) continue;
    chosen.push(c);
  }
  return chosen.sort((a, b) => a.start - b.start);
}

export class PrivacyGuardEngine {
  private config: PrivacyConfig;
  private readonly recognizers: PrivacyRecognizer[];
  readonly vaultStore: PrivacyVaultStore;

  constructor(options: PrivacyGuardEngineOptions = {}) {
    this.config = mergePrivacyConfig(options.config);
    this.vaultStore = new PrivacyVaultStore({ rootDir: options.vaultRootDir });
    this.recognizers = [
      new LexiconRecognizer(),
      new BuiltInRuleRecognizer(),
      new PresidioRemoteRecognizer(options.fetchImpl, options.onL2Degraded),
      ...(options.extraRecognizers ?? [])
    ];
  }

  getConfig(): PrivacyConfig {
    return {
      ...this.config,
      lexicon: this.config.lexicon.map((e) => ({ ...e, ...(e.aliases ? { aliases: [...e.aliases] } : {}) })),
      allowlist: [...this.config.allowlist],
      ...(this.config.l2Presidio ? { l2Presidio: { ...this.config.l2Presidio } } : {})
    };
  }

  updateConfig(next: Partial<PrivacyConfig>): PrivacyConfig {
    this.config = mergePrivacyConfig({ ...this.config, ...next });
    return this.getConfig();
  }

  private effectiveProfile(requested?: PrivacyProfile): PrivacyProfile {
    if (!this.config.enabled) return "off";
    return requested ?? this.config.defaultProfile;
  }

  private allowlistSet(): Set<string> {
    return new Set(this.config.allowlist.map((s) => s.trim().toLowerCase()).filter(Boolean));
  }

  /** 同步分析（只运行 L1 识别器，适用于低延迟确定性路径） */
  analyzeSync(text: string, profile?: PrivacyProfile): RecognizerResult[] {
    const effective = this.effectiveProfile(profile);
    if (!text || effective === "off") return [];
    const normalizedText = normalizeFullWidth(text);
    const codeRanges = effective === "code" ? extractCodeRanges(normalizedText) : [];
    const blocked = findPlaceholderRanges(normalizedText);
    const input = { rawText: text, normalizedText, profile: effective, codeRanges, config: this.config };
    const allow = this.allowlistSet();

    const rawResults: RecognizerResult[] = [];
    for (const rec of this.recognizers) {
      if (rec.tier !== "l1") continue;
      const out = rec.analyze(input);
      if (Array.isArray(out)) rawResults.push(...out);
    }

    const filtered = rawResults.filter((r) => {
      const value = text.slice(r.start, r.end).trim().toLowerCase();
      return value.length > 0 && !allow.has(value);
    });
    return resolveOverlaps(filtered, blocked);
  }

  /** 异步分析（运行 L1 + 已启用的 L2 Presidio 识别器） */
  async analyze(text: string, profile?: PrivacyProfile): Promise<RecognizerResult[]> {
    const effective = this.effectiveProfile(profile);
    if (!text || effective === "off") return [];
    const normalizedText = normalizeFullWidth(text);
    const codeRanges = effective === "code" ? extractCodeRanges(normalizedText) : [];
    const blocked = findPlaceholderRanges(normalizedText);
    const input = { rawText: text, normalizedText, profile: effective, codeRanges, config: this.config };
    const allow = this.allowlistSet();

    const batches = await Promise.all(
      this.recognizers.map(async (rec) => {
        if (rec.tier === "l2" && !this.config.l2Presidio?.enabled) return [];
        return await rec.analyze(input);
      })
    );
    const rawResults = batches.flat();
    const filtered = rawResults.filter((r) => {
      const value = text.slice(r.start, r.end).trim().toLowerCase();
      return value.length > 0 && !allow.has(value);
    });
    return resolveOverlaps(filtered, blocked);
  }

  private applyResults(
    text: string,
    results: readonly RecognizerResult[],
    ctx: AnonymizeContext
  ): AnonymizeResult {
    if (!results.length) return { text, changed: false, hits: [] };
    const vault = this.vaultStore.getSessionVault(ctx.sessionId);
    const tracker = this.vaultStore.getTurnTracker(ctx.trackerKey ?? ctx.sessionId);

    // 按原文顺序注册，保证编号从左到右自然递增（⟪PII:PHONE:1⟫, ⟪PII:PHONE:2⟫）
    const hits: Array<{ entry: VaultEntry; result: RecognizerResult }> = [];
    for (const r of results) {
      const original = text.slice(r.start, r.end);
      const entry = vault.getOrCreate(original, r.entityType, ctx.channel, r.label);
      tracker.recordProtected(entry, ctx.channel);
      if (r.source === "l2-presidio") tracker.markPresidioUsed();
      hits.push({ entry, result: r });
    }

    // 倒序拼接，避免前面替换改变后面 span 偏移量
    let out = text;
    for (let i = hits.length - 1; i >= 0; i--) {
      const { entry, result } = hits[i];
      out = out.slice(0, result.start) + entry.placeholder + out.slice(result.end);
    }

    vault.flush();
    return { text: out, changed: out !== text, hits };
  }

  anonymizeSync(text: string, ctx: AnonymizeContext): AnonymizeResult {
    const results = this.analyzeSync(text, ctx.profile);
    return this.applyResults(text, results, ctx);
  }

  async anonymize(text: string, ctx: AnonymizeContext): Promise<AnonymizeResult> {
    const results = await this.analyze(text, ctx.profile);
    return this.applyResults(text, results, ctx);
  }

  /** 递归脱敏结构化 JSON（如 tool_use.input 或 function.arguments 解析后的对象） */
  async anonymizeJsonValue<T>(value: T, ctx: AnonymizeContext): Promise<{ value: T; changed: boolean }> {
    let changed = false;
    const walk = async (node: unknown): Promise<unknown> => {
      if (typeof node === "string") {
        const res = await this.anonymize(node, ctx);
        if (res.changed) changed = true;
        return res.text;
      }
      if (Array.isArray(node)) {
        const out = [];
        for (const item of node) out.push(await walk(item));
        return out;
      }
      if (node && typeof node === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          out[k] = await walk(v);
        }
        return out;
      }
      return node;
    };
    return { value: (await walk(value)) as T, changed };
  }

  deanonymize(
    text: string,
    ctx: { sessionId: string; trackerKey?: string; escapeMode?: "raw" | "json-string" }
  ): string {
    const vault = this.vaultStore.getSessionVault(ctx.sessionId);
    if (!vault.hasEntries()) return text;
    const tracker = this.vaultStore.getTurnTracker(ctx.trackerKey ?? ctx.sessionId);
    return deanonymizeText(text, vault, { tracker, escapeMode: ctx.escapeMode }).text;
  }

  deanonymizeJson<T>(
    value: T,
    ctx: { sessionId: string; trackerKey?: string }
  ): T {
    const vault = this.vaultStore.getSessionVault(ctx.sessionId);
    if (!vault.hasEntries()) return value;
    const tracker = this.vaultStore.getTurnTracker(ctx.trackerKey ?? ctx.sessionId);
    return deanonymizeJsonValue(value, vault, tracker).value;
  }

  createStreamDeanonymizer(ctx: {
    sessionId: string;
    trackerKey?: string;
    escapeMode?: "raw" | "json-string";
  }): StreamingDeanonymizer {
    const vault: SessionPrivacyVault = this.vaultStore.getSessionVault(ctx.sessionId);
    const tracker: TurnPrivacyTracker = this.vaultStore.getTurnTracker(ctx.trackerKey ?? ctx.sessionId);
    return new StreamingDeanonymizer(vault, { tracker, escapeMode: ctx.escapeMode });
  }

  consumeTurnStats(
    trackerKey: string,
    opts: { scope: "full-proxy" | "app-io"; profile?: PrivacyProfile }
  ): TurnPrivacyStats | undefined {
    return this.vaultStore.consumeTurnStats(trackerKey, {
      scope: opts.scope,
      profile: this.effectiveProfile(opts.profile)
    });
  }
}

export function mergePrivacyConfig(input?: Partial<PrivacyConfig>): PrivacyConfig {
  const lexicon: CustomLexiconEntry[] = Array.isArray(input?.lexicon)
    ? input.lexicon
        .filter((e): e is CustomLexiconEntry => !!e && typeof e.value === "string" && e.value.trim().length >= 2)
        .map((e) => ({
          id: typeof e.id === "string" && e.id.trim() ? e.id.trim() : randomUUID(),
          value: e.value.trim(),
          ...(Array.isArray(e.aliases) ? { aliases: e.aliases.map((a) => String(a).trim()).filter((a) => a.length >= 2) } : {}),
          ...(e.entityType ? { entityType: e.entityType } : {}),
          ...(typeof e.label === "string" && e.label.trim() ? { label: e.label.trim() } : {}),
          ...(e.caseSensitive !== undefined ? { caseSensitive: Boolean(e.caseSensitive) } : {})
        }))
    : [];
  const allowlist = Array.isArray(input?.allowlist)
    ? [...new Set(input.allowlist.map((s) => String(s).trim()).filter(Boolean))]
    : [];
  const profile = input?.defaultProfile;
  const defaultProfile: PrivacyProfile =
    profile === "strict" || profile === "balanced" || profile === "code" || profile === "off"
      ? profile
      : DEFAULT_PRIVACY_CONFIG.defaultProfile;
  return {
    enabled: input?.enabled !== undefined ? Boolean(input.enabled) : DEFAULT_PRIVACY_CONFIG.enabled,
    defaultProfile,
    lexicon,
    allowlist,
    enablePrivateIp: Boolean(input?.enablePrivateIp),
    l2Presidio: {
      enabled: Boolean(input?.l2Presidio?.enabled),
      ...(input?.l2Presidio?.endpoint ? { endpoint: String(input.l2Presidio.endpoint) } : {}),
      ...(typeof input?.l2Presidio?.timeoutMs === "number" ? { timeoutMs: input.l2Presidio.timeoutMs } : {}),
      ...(input?.l2Presidio?.language ? { language: String(input.l2Presidio.language) } : {}),
      ...(typeof input?.l2Presidio?.minScore === "number" ? { minScore: input.l2Presidio.minScore } : {})
    }
  };
}

/** 从宿主机私有配置文件加载隐私配置（0600 权限，缺省返回默认配置） */
export function loadPrivacyConfigFile(filePath: string): PrivacyConfig {
  if (!existsSync(filePath)) return mergePrivacyConfig();
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PrivacyConfig>;
    return mergePrivacyConfig(parsed);
  } catch {
    return mergePrivacyConfig();
  }
}

/** 原子写入宿主机隐私配置文件（0600 权限） */
export function savePrivacyConfigFile(filePath: string, config: Partial<PrivacyConfig>): PrivacyConfig {
  const merged = mergePrivacyConfig(config);
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(merged, null, 2), { mode: 0o600, flag: "wx" });
    renameSync(tmp, filePath);
  } finally {
    rmSync(tmp, { force: true });
  }
  return merged;
}
