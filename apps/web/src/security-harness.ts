import { readFile, realpath, stat } from "node:fs/promises";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, relative, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PrivacyProxyHealth } from "@pi-agent/runtime-sessions";
import type { ServiceNoticeInput } from "./service-notifications.js";
import { beijingDateKey } from "./platform-time.js";
import type { Context, Hono } from "hono";
import {
  ENTITY_CN_LABEL,
  PrivacyConfigError,
  PrivacyGuardEngine,
  type CustomLexiconEntry,
  type PrivacyConfig,
  type PrivacyProfile
} from "@pi-agent/privacy-guard";

export const SECURITY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

// 固定白名单文件列表：仅允许读取安全脱敏与开源发布门禁相关实现，不提供任意目录浏览。
export const SECURITY_FILES = [
  ["脱敏编排引擎", "packages/privacy-guard/src/engine.ts"],
  ["共享 L1 强校验与词库核心", "packages/privacy-guard/src/l1-core.mjs"],
  ["内置识别器与词库", "packages/privacy-guard/src/recognizers.ts"],
  ["算法校验器（身份证 / Luhn / 信用代码）", "packages/privacy-guard/src/validators.ts"],
  ["本地 LLM 代理（协议脱敏与密钥隔离）", "packages/privacy-guard/src/proxy.ts"],
  ["流式跨分片还原器", "packages/privacy-guard/src/streaming.ts"],
  ["宿主机私有 Vault", "packages/privacy-guard/src/vault.ts"],
  ["核心类型与实体定义", "packages/privacy-guard/src/types.ts"],
  ["Pi 代理环境变量注入", "packages/adapter-pi/src/pi-runtime-env.ts"],
  ["公开版安全扫描（密钥与敏感路径）", "apps/homebrew/src/release-safety.mjs"],
  ["开源发布导出与隐私门禁", "scripts/lib/public-export.mjs"],
  ["开源发布编排与语义隐私审计", "apps/web/src/open-source-release.ts"],
  ["安全 harness 接口", "apps/web/src/security-harness.ts"]
] as const;

const MAX_FILE_BYTES = 2 * 1024 * 2048;
const MAX_DRY_RUN_CHARS = 20_000;
const MAX_OSS_FINDINGS = 50;
const VALID_PROFILES = new Set<PrivacyProfile>(["strict", "balanced", "code", "off"]);

interface PublicExporterModule {
  SCAN_RULES: Array<{ id: string; label: string }>;
  SCAN_ALLOW: Record<string, string>;
  BINARY_REVIEWED: Record<string, string>;
  scanContents: (
    contents: Record<string, string>, allow: Record<string, string>,
    options: { lexicon: readonly CustomLexiconEntry[]; privacyL1: boolean; entropy: boolean; dataUris: boolean }
  ) => Array<{ file: string; rule: string }>;
  scanPublicSource: (
    repo: string,
    allow?: Record<string, string>,
    options?: { lexicon?: readonly CustomLexiconEntry[] }
  ) => {
    listing: { copy: string[]; stub: string[]; html: string[]; dropped: string[] };
    findings: Array<{ file: string; line: number; rule: string; label: string; text: string; fingerprint?: string }>;
    sharedLexiconCount?: number;
  };
}

export interface OpenSourceScanFinding {
  file: string;
  line: number;
  rule: string;
  label: string;
  preview: string;
  fingerprint?: string;
}

export interface OpenSourceScanResult {
  scannedAt: string;
  configRevision: string;
  passed: boolean;
  durationMs: number;
  sharedLexiconCount: number;
  totalFindings: number;
  truncated: boolean;
  counts: {
    copy: number;
    stub: number;
    html: number;
    dropped: number;
    totalScanned: number;
  };
  findings: OpenSourceScanFinding[];
}

export interface OpenSourceHarnessSummary {
  available: boolean;
  sharedLexiconCount: number;
  ruleCount: number;
  binaryReviewedCount: number;
  allowCount: number;
  lastScan: OpenSourceScanResult | Pick<OpenSourceScanResult, "passed" | "totalFindings"> | null;
}

async function safeText(root: string, path: string): Promise<{ content: string; modifiedAt: string }> {
  const base = await realpath(root);
  const file = await realpath(join(base, path));
  const rel = relative(base, file);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) throw new Error("outside-root");
  const info = await stat(file);
  if (info.size > MAX_FILE_BYTES) throw new Error("too-large");
  return { content: await readFile(file, "utf8"), modifiedAt: info.mtime.toISOString() };
}

export async function loadPublicExporter(root = SECURITY_ROOT): Promise<{ base: string; exporter: PublicExporterModule } | null> {
  try {
    const base = await realpath(root);
    const exporterFile = join(base, "scripts", "lib", "public-export.mjs");
    if (!existsSync(exporterFile)) return null;
    const resolved = await realpath(exporterFile);
    const rel = relative(base, resolved);
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return null;
    const mod = (await import(pathToFileURL(resolved).href)) as Partial<PublicExporterModule>;
    if (typeof mod.scanPublicSource !== "function") return null;
    return { base, exporter: mod as PublicExporterModule };
  } catch {
    return null;
  }
}

export async function readSecurityFile(id: string, root = SECURITY_ROOT) {
  if (!/^(0|[1-9]\d?)$/.test(id)) return null;
  const row = SECURITY_FILES[Number(id)];
  if (!row) return null;
  try {
    const data = await safeText(root, row[1]);
    return {
      id,
      name: row[0],
      path: row[1],
      ...data,
      sha256: createHash("sha256").update(data.content).digest("hex")
    };
  } catch {
    return null;
  }
}

export async function runOpenSourcePrivacyScan(
  engine: PrivacyGuardEngine,
  root = SECURITY_ROOT,
  lexiconOverride?: CustomLexiconEntry[],
  now = new Date()
): Promise<OpenSourceScanResult | null> {
  const loaded = await loadPublicExporter(root);
  if (!loaded) return null;
  const health = engine.getConfigHealth();
  if (!health.ready) throw new PrivacyConfigError(health.status === "unreadable" ? "PRIVACY_CONFIG_UNREADABLE" : "PRIVACY_CONFIG_INVALID");
  const lexicon = Array.isArray(lexiconOverride) ? lexiconOverride : engine.getConfig().lexicon;
  const startedAt = Date.now();
  const { listing, findings, sharedLexiconCount } = loaded.exporter.scanPublicSource(loaded.base, undefined, { lexicon });
  const durationMs = Math.max(1, Date.now() - startedAt);
  const totalScanned = listing.copy.length + listing.stub.length + listing.html.length;
  return {
    scannedAt: now.toISOString(),
    configRevision: health.revision,
    passed: findings.length === 0,
    durationMs,
    sharedLexiconCount: sharedLexiconCount ?? lexicon.length,
    totalFindings: findings.length,
    truncated: findings.length > MAX_OSS_FINDINGS,
    counts: {
      copy: listing.copy.length,
      stub: listing.stub.length,
      html: listing.html.length,
      dropped: listing.dropped.length,
      totalScanned
    },
    findings: findings.slice(0, MAX_OSS_FINDINGS).map((f) => ({
      file: f.file,
      line: f.line,
      rule: f.rule,
      label: f.label,
      preview: f.text,
      ...(f.fingerprint ? { fingerprint: f.fingerprint } : {})
    }))
  };
}

export interface SecurityHarnessMountOptions {
  engine: PrivacyGuardEngine;
  allowed: (c: Context) => boolean;
  canEdit: (c: Context) => boolean;
  root?: string;
  proxyHealth?: () => PrivacyProxyHealth | undefined;
}

export interface PiRuntimePrivacyHealth {
  mode: "registered" | "builtin";
  ready: boolean;
  releaseName?: string;
  detail: string;
}

/**
 * 探测当前生效的 Pi runtime 是否支持本机隐私代理（避免旧版独立 release 静默绕过脱敏）。
 */
export function inspectPiRuntimePrivacySupport(
  registrationFile = process.env["PI_RUNTIME_REGISTRATION"] ?? join(homedir(), ".config/pi-runtime/connection.json")
): PiRuntimePrivacyHealth {
  if (!existsSync(registrationFile)) {
    return {
      mode: "builtin",
      ready: true,
      detail: "当前使用仓库内置 Pi runtime，已支持全链路隐私代理。"
    };
  }
  try {
    const raw = JSON.parse(readFileSync(registrationFile, "utf8")) as { executable?: unknown };
    if (typeof raw?.executable !== "string" || !isAbsolute(raw.executable)) {
      return {
        mode: "registered",
        ready: false,
        detail: "独立 Pi runtime 注册文件格式无效，无法确认隐私代理支持状态。"
      };
    }
    const execPath = realpathSync(raw.executable);
    const releaseDir = dirname(dirname(execPath));
    const releaseName = basename(releaseDir);
    const bundlePath = join(releaseDir, "runtime.mjs");
    if (!existsSync(bundlePath)) {
      return {
        mode: "registered",
        ready: false,
        releaseName,
        detail: `独立 Pi runtime（${releaseName}）缺少 runtime.mjs，无法确认隐私代理支持状态。`
      };
    }
    const bundleText = readFileSync(bundlePath, "utf8");
    const hasProxy = bundleText.includes("privacyProxy") && bundleText.includes("runtime_ready");
    if (hasProxy) {
      return {
        mode: "registered",
        ready: true,
        releaseName,
        detail: `独立 Pi runtime（${releaseName}）已支持全链路隐私代理与握手校验。`
      };
    }
    return {
      mode: "registered",
      ready: false,
      releaseName,
      detail: `独立 Pi runtime（${releaseName}）版本过旧，不支持本机隐私代理；请更新独立 runtime 否则 Pi 会话将被拦截。`
    };
  } catch {
    return {
      mode: "registered",
      ready: false,
      detail: "无法检查独立 Pi runtime 状态，请检查注册文件。"
    };
  }
}

/** 与自愈共用通知开关，重启、双槽和重复检查按北京日期去重。 */
export function privacyConfigNotice(engine: PrivacyGuardEngine, now = new Date()): ServiceNoticeInput | undefined {
  if (engine.getConfigHealth().ready) return;
  return {
    id: `privacy-config:${beijingDateKey(now)}`, app: "安全", scene: "self-heal", at: now.toISOString(),
    title: "脱敏配置异常",
    body: "无法加载隐私配置，自定义词库可能未生效。请在宿主机检查或从备份恢复 privacy-config.json，再刷新安全页。",
    href: "#/settings/securityharness/switches"
  };
}

function currentProxyHealth(read?: SecurityHarnessMountOptions["proxyHealth"]): PrivacyProxyHealth {
  return read?.() ?? { state: "unverified", verifiedRequests: 0, degradedTurns: 0 };
}

/** 两个配置入口共用字段白名单，新增配置项默认不向远程只读用户公开。 */
export function privacyConfigView(engine: PrivacyGuardEngine, canViewDetails: boolean) {
  const configHealth = engine.getConfigHealth();
  const config = engine.getConfig();
  const { enabled, defaultProfile, enablePrivateIp } = config;
  return {
    config: canViewDetails ? config : { enabled, defaultProfile, enablePrivateIp },
    lexiconCount: config.lexicon.length,
    allowlistCount: config.allowlist.length,
    configHealth,
    canViewDetails,
    editable: canViewDetails && configHealth.ready,
    engine: config.l2Presidio?.enabled ? ("node-l1+presidio" as const) : ("node-l1" as const)
  };
}

export async function securitySnapshot(
  engine: PrivacyGuardEngine,
  canViewDetails: boolean,
  root = SECURITY_ROOT,
  now = new Date(),
  lastScan: OpenSourceScanResult | null = null,
  proxyHealth?: () => PrivacyProxyHealth | undefined
) {
  const [files, loaded] = await Promise.all([
    Promise.all(
      SECURITY_FILES.map(async ([name, path], i) => {
        try {
          const { modifiedAt } = await safeText(root, path);
          return { id: String(i), name, path, available: true, modifiedAt };
        } catch {
          return { id: String(i), name, path, available: false, modifiedAt: null };
        }
      })
    ),
    loadPublicExporter(root)
  ]);

  const view = privacyConfigView(engine, canViewDetails);
  const scan = view.configHealth.ready && lastScan?.configRevision === view.configHealth.revision ? lastScan : null;
  const openSource: OpenSourceHarnessSummary = loaded
    ? {
        available: true,
        sharedLexiconCount: view.lexiconCount,
        ruleCount: (loaded.exporter.SCAN_RULES?.length ?? 0) + 6, // 固定规则 + 4 项强校验 PII + 高熵 + 图片/二进制
        binaryReviewedCount: Object.keys(loaded.exporter.BINARY_REVIEWED ?? {}).length,
        allowCount: Object.keys(loaded.exporter.SCAN_ALLOW ?? {}).length,
        lastScan: scan && !canViewDetails ? { passed: scan.passed, totalFindings: scan.totalFindings } : scan
      }
    : {
        available: false,
        sharedLexiconCount: view.lexiconCount,
        ruleCount: 0,
        binaryReviewedCount: 0,
        allowCount: 0,
        lastScan: null
      };

  return {
    generatedAt: now.toISOString(),
    ...view,
    proxyHealth: currentProxyHealth(proxyHealth),
    piRuntimeHealth: inspectPiRuntimePrivacySupport(),
    openSource,
    files
  };
}

interface DryRunBody {
  text?: unknown;
  profile?: unknown;
  enablePrivateIp?: unknown;
  lexicon?: unknown;
  allowlist?: unknown;
}

interface OpenSourceScanBody {
  lexicon?: unknown;
}

export function mountSecurityHarness(app: Hono, options: SecurityHarnessMountOptions): void {
  const root = options.root ?? SECURITY_ROOT;
  let lastOpenSourceScan: OpenSourceScanResult | null = null;
  const guard = (c: Context, requireControl = false) => {
    c.header("Cache-Control", "private, no-store");
    if (!options.allowed(c)) return c.json({ error: "对外入口未开放查看权限", code: "PRIVACY_FORBIDDEN" }, 403);
    if (requireControl && !options.canEdit(c)) {
      return c.json({ error: "此操作需要控制权限", code: "PRIVACY_FORBIDDEN" }, 403);
    }
    return null;
  };

  app.get("/api/security-harness", async (c) => {
    const denied = guard(c);
    if (denied) return denied;
    const snap = await securitySnapshot(options.engine, options.canEdit(c), root, new Date(), lastOpenSourceScan, options.proxyHealth);
    // 读取源码和导出器期间，远程权限可能已经被收回。
    return guard(c, snap.canViewDetails) ?? c.json(snap);
  });

  // 可见页面复核状态和权限，避免重复读取源码、载入导出器或传输词库。
  app.get("/api/security-harness/health", (c) => {
    const denied = guard(c);
    if (denied) return denied;
    return c.json({
      canViewDetails: options.canEdit(c),
      configHealth: options.engine.getConfigHealth(),
      proxyHealth: currentProxyHealth(options.proxyHealth)
    });
  });

  app.post("/api/security-harness/dry-run", async (c) => {
    const denied = guard(c, true);
    if (denied) return denied;
    let body: DryRunBody;
    try {
      body = (await c.req.json()) as DryRunBody;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("请求必须是对象");
    } catch {
      return c.json({ error: "无效的试测参数" }, 400);
    }
    const text = typeof body.text === "string" ? body.text : "";
    if (!text.trim()) return c.json({ error: "请输入需要试测的文本" }, 400);
    if (text.length > MAX_DRY_RUN_CHARS) {
      return c.json({ error: `试测文本不能超过 ${MAX_DRY_RUN_CHARS} 个字符` }, 400);
    }

    const revoked = guard(c, true);
    if (revoked) return revoked;
    const base = options.engine.getConfig();
    const profile: PrivacyProfile =
      typeof body.profile === "string" && VALID_PROFILES.has(body.profile as PrivacyProfile)
        ? (body.profile as PrivacyProfile)
        : base.defaultProfile;
    const draftConfig: PrivacyConfig = {
      ...base,
      enabled: true,
      defaultProfile: profile,
      enablePrivateIp: typeof body.enablePrivateIp === "boolean" ? body.enablePrivateIp : base.enablePrivateIp,
      lexicon: Array.isArray(body.lexicon) ? (body.lexicon as CustomLexiconEntry[]) : base.lexicon,
      allowlist: Array.isArray(body.allowlist) ? body.allowlist.map((s) => String(s)) : base.allowlist
    };

    // 纯内存临时引擎：不落盘 Vault，不影响真实会话映射。
    const ephemeral = new PrivacyGuardEngine({ config: draftConfig });
    const sessionId = "security-harness-dry-run";
    const masked = ephemeral.anonymizeSync(text, { sessionId, channel: "user_prompt", profile });
    const restored = ephemeral.deanonymize(masked.text, { sessionId });

    return c.json({
      profile,
      engine: draftConfig.l2Presidio?.enabled ? "node-l1+presidio" : "node-l1",
      changed: masked.changed,
      anonymized: masked.text,
      restored,
      roundTripExact: restored === text,
      hits: masked.hits.map(({ entry, result }) => ({
        placeholder: entry.placeholder,
        entityType: entry.entityType,
        entityLabel: ENTITY_CN_LABEL[entry.entityType] || entry.entityType,
        preview: entry.preview,
        source: result.source,
        ...(result.ruleId ? { ruleId: result.ruleId } : {}),
        ...(entry.label ? { label: entry.label } : {})
      }))
    });
  });

  app.post("/api/security-harness/open-source-scan", async (c) => {
    const denied = guard(c, true);
    if (denied) return denied;
    let body: OpenSourceScanBody = {};
    try {
      const raw = await c.req.text();
      if (raw.trim()) {
        const parsed = JSON.parse(raw) as OpenSourceScanBody;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("请求必须是对象");
        body = parsed;
      }
    } catch {
      return c.json({ error: "无效的开源预检参数" }, 400);
    }
    const beforeScan = guard(c, true);
    if (beforeScan) return beforeScan;
    const draftLexicon = Array.isArray(body.lexicon) ? (body.lexicon as CustomLexiconEntry[]) : undefined;
    try {
      const result = await runOpenSourcePrivacyScan(options.engine, root, draftLexicon);
      const revoked = guard(c, true);
      if (revoked) return revoked;
      if (!result) {
        return c.json({ error: "当前实例不包含维护者开源导出脚本，无法执行仓库预检", code: "OSS_SCAN_UNAVAILABLE" }, 400);
      }
      if (!draftLexicon) lastOpenSourceScan = result;
      return c.json(result);
    } catch (e) {
      if (e instanceof PrivacyConfigError) return c.json({ error: e.message, code: e.code }, 409);
      return c.json({ error: "开源预检失败，请检查导出环境后重试" }, 500);
    }
  });

  app.get("/api/security-harness/files/:id", async (c) => {
    const denied = guard(c);
    if (denied) return denied;
    const file = await readSecurityFile(c.req.param("id"), root);
    return file ? c.json(file) : c.json({ error: "该文件当前不可用", code: "NOT_FOUND" }, 404);
  });
}
