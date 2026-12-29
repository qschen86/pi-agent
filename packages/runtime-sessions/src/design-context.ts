import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { DESIGN_REGISTRY_FILE, readDesignRegistry, type AppDesignRegistration } from "./design-contract.js";

/**
 * 生效设计上下文（Design Harness 升级 V2.0 §5.4 / §6）：按 appId 解析「现在到底哪一版设计合同在生效」，
 * 只把入口、状态和索引放进派发提示词，正文让模型按需去读——预算 500–1000 tokens 量级，不贴全量资产。
 *
 * 读的是平台数据目录里的 revision 表（由 scripts/lib/design-revisions.mjs 写的）：index.json 是唯一指针，
 * 记录文件不可变，审计流水只追加。这里**只读**，绝不写；写路径在脚本侧，切换指针要批准与 expectedRevision。
 * 该模块不 import 脚本层代码（runtime 包不依赖仓库脚本），格式与 JS 侧同口径，有对拍测试锁住两边一致。
 */

/** 与 scripts/lib/design-revisions.mjs 一致的存储段（同样的目录名，同样的 index 字段）。 */
export const REVISION_STORE_SEGMENTS = ["ui-refinement", "design-revisions"] as const;
export const REVISION_INDEX_FILE = "index.json";
const MAX_COMPONENT_INDEX = 200;
/** 一次注入最多展开几个应用：注册表越长越要克制，其余只报个数。 */
export const MAX_CONTEXT_APPS = 4;
/** 应用段的字符预算；超过时精简每个应用的入口说明，保留全部目标与版本。 */
export const MAX_CONTEXT_SECTION_CHARS = 1400;

export type DesignRevisionState = "active" | "unversioned" | "stale";

export interface DesignRevisionRef {
  revision: string;
  /** 平台登记的总摘要；active 状态时已重算核对过。 */
  digest: string;
  approvedAt?: string;
  approvedBy?: string;
}

export interface EffectiveDesignContext {
  appId: string;
  name?: string;
  workspace: string;
  mode: AppDesignRegistration["mode"];
  adapterId: string;
  policyVersion: string;
  /** 生效 revision；unversioned / stale 时为空，且**不得**对外说成「已批准」。 */
  revision: DesignRevisionRef | null;
  state: DesignRevisionState;
  /** 当前生效合同的权威：CSS 仍是遗留权威（legacy-source），或 DESIGN.md 权威（design-md）。 */
  authority: "legacy-source" | "design-md";
  /** 相对仓库根的 token / 合同入口（只列真实存在的文件）。 */
  tokenEntries: string[];
  components: { entry: string; count: number };
  patterns: { entry: string; count: number };
  warnings: string[];
  /** 应用级指纹：appId + revision + state；用来判断「合同变了没有」。 */
  fingerprint: string;
}

export interface DesignContextResolution {
  contexts: EffectiveDesignContext[];
  /** 注册表 / 存储层面的问题（应用级问题在各 context.warnings 里）。 */
  warnings: string[];
  /** 整段指纹：任一应用 revision 或状态变化都会变。 */
  fingerprint: string;
  storeRoot: string;
  /** 一个应用都没展开时的原因（没有注册表 / 全部 off），用于提示词里说清状况。 */
  reason?: string;
}

/** 数据目录 → revision 表根目录；与 apps/web/src/data-layout.mjs 的 appRoot 同口径。 */
export function revisionStoreRoot(dataDir: string): string {
  let layout: "flat" | "apps" = "flat";
  try {
    if (readFileSync(join(dataDir, ".data-layout"), "utf8").trim() === "apps") layout = "apps";
  } catch { /* 没有布局标记就是 flat */ }
  return layout === "apps" ? join(dataDir, "apps", "shell", ...REVISION_STORE_SEGMENTS) : join(dataDir, ...REVISION_STORE_SEGMENTS);
}

interface IndexEntry { revision: string; status: string; digest?: string; approvedAt?: string; approvedBy?: string }
interface StoreIndex { schemaVersion: string; apps: Record<string, { activeRevision?: string | null; revisions?: IndexEntry[] }> }

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** 与 JS 侧 digestOfAssets 同口径：路径 + 内容摘要，按路径排序。 */
export function digestOfSnapshot(snapshot: Record<string, string>): string {
  const lines = Object.keys(snapshot).sort().map((path) => `${path}\0${sha256(snapshot[path] ?? "")}`);
  return sha256(lines.join("\n"));
}

const readJson = <T>(file: string): T | undefined => {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return undefined; }
};

const countDocs = (dir: string): number => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".md")).slice(0, MAX_COMPONENT_INDEX).length;
  } catch { return 0; }
};

const within = (root: string, relativePath: string): string | null => {
  const abs = resolve(root, relativePath);
  const base = resolve(root);
  return abs === base || abs.startsWith(base + sep) ? abs : null;
};

/** 单个应用的生效合同：读指针 → 读记录 → 重算摘要核对。任何一步不对都降级成 unversioned / stale，不猜。 */
function resolveApp(root: string, storeRoot: string, index: StoreIndex | undefined, app: AppDesignRegistration): EffectiveDesignContext {
  const warnings: string[] = [];
  const entry = index?.apps?.[app.appId];
  const pointer = entry?.activeRevision ?? null;
  let revision: DesignRevisionRef | null = null;
  let state: DesignRevisionState = "unversioned";
  let authority: "legacy-source" | "design-md" = app.tokenAuthority ?? "legacy-source";
  if (pointer) {
    const meta = entry?.revisions?.find((r) => r.revision === pointer);
    const dir = within(storeRoot, app.appId);
    const file = dir ? within(dir, `${pointer}.json`) : null;
    const record = file && existsSync(file) ? readJson<{ authority?: string; digest?: string; snapshot?: Record<string, string>; assets?: Record<string, string> }>(file) : undefined;
    if (!record || !file) {
      warnings.push(`生效指针指向 ${pointer}，但存档读不到——按未签发处理，不要声称按已批准合同执行`);
      state = "stale";
    } else {
      const snapshot = record.snapshot ?? {};
      const actual = digestOfSnapshot(snapshot);
      if (record.digest !== actual || record.digest !== meta?.digest) {
        warnings.push(`生效 revision ${pointer} 的存档摘要对不上（记录 ${String(record.digest).slice(0, 12)}，实算 ${actual.slice(0, 12)}）——按未签发处理`);
        state = "stale";
      } else {
        state = "active";
        revision = {
          revision: pointer,
          digest: actual,
          ...(meta?.approvedAt ? { approvedAt: meta.approvedAt } : {}),
          ...(meta?.approvedBy ? { approvedBy: meta.approvedBy } : {})
        };
        if (record.authority === "design-md" || record.authority === "legacy-source") authority = record.authority;
      }
    }
  }
  const designDir = join(app.workspace, ".design");
  const candidates = authority === "design-md"
    ? [join(designDir, "DESIGN.md"), join(designDir, "token-map.json")]
    : [join(designDir, "design-tokens.css"), ...(app.primaryCss ? [app.primaryCss] : []), join(designDir, "design-system.md")];
  const tokenEntries = candidates.filter((p) => within(root, p) && existsSync(join(root, p)));
  if (!tokenEntries.length) warnings.push(`找不到 token 入口（${candidates.join("、")}），变量表缺失时不得自造色值/字号`);
  const appComponents = join(designDir, "components");
  const appPatterns = join(designDir, "patterns");
  const componentsInApp = countDocs(join(root, appComponents));
  const patternsInApp = countDocs(join(root, appPatterns));
  const components = componentsInApp ? { entry: appComponents, count: componentsInApp } : { entry: "docs/design/components", count: countDocs(join(root, "docs/design/components")) };
  const patterns = patternsInApp ? { entry: appPatterns, count: patternsInApp } : { entry: "docs/design/patterns", count: countDocs(join(root, "docs/design/patterns")) };
  return {
    appId: app.appId,
    ...(app.name ? { name: app.name } : {}),
    workspace: app.workspace,
    mode: app.mode,
    adapterId: app.adapterId,
    policyVersion: app.policyVersion,
    revision,
    state,
    authority,
    tokenEntries,
    components,
    patterns,
    warnings,
    fingerprint: `${app.appId}@${pointer ?? "-"}:${state}`
  };
}

/**
 * 稿件留在会话工作区，只有合同和应用资产可回退到宿主。宿主位置来自服务端安装路径，
 * 不读稿件携带的路径，不扫描工作区；存在本地注册表（即使为空或损坏）就不能跨项目补登记。
 * 与技能 scripts/lib/targets.mjs 的 designSourceRoot 保持一致。
 */
export function designSourceRoot(workspace: string, hostRoot?: string): string {
  return hostRoot && !existsSync(join(workspace, DESIGN_REGISTRY_FILE)) && existsSync(join(hostRoot, DESIGN_REGISTRY_FILE))
    ? hostRoot : workspace;
}

/** 仅用登记的名称、appId 或工作目录识别明确目标；不按注册表顺序猜应用。 */
export function designTargetAppIds(root: string, prompt: string): string[] {
  const mentions = (value: string): boolean => {
    let from = 0;
    while (from < prompt.length) {
      const at = prompt.indexOf(value, from);
      if (at < 0) return false;
      const before = prompt[at - 1] ?? "";
      const after = prompt[at + value.length] ?? "";
      if ((!/^[\w-]/.test(value) || !/[\w-]/.test(before))
        && (!/[\w-]$/.test(value) || !/[\w-]/.test(after))) return true;
      from = at + value.length;
    }
    return false;
  };
  return (readDesignRegistry(root)?.apps ?? [])
    .filter((app) => [app.appId, app.name, app.workspace].some((value) => value && mentions(value)))
    .map((app) => app.appId);
}

/** 解析生效设计上下文。appIds 给定时只解析这些应用（一轮改了哪几个就展开哪几个）；显式空数组表示只加载通用入口。未提供 appIds 的查询接口仍按注册表顺序取前 MAX_CONTEXT_APPS 个。 */
export function resolveDesignContext(root: string, opts: { storeRoot?: string; appIds?: readonly string[]; maxApps?: number } = {}): DesignContextResolution {
  const storeRoot = opts.storeRoot ?? "";
  const registry = readDesignRegistry(root);
  if (!registry) {
    return { contexts: [], warnings: [], fingerprint: "no-registry", storeRoot, reason: "这个工作区没有应用注册表，设计合同未启用" };
  }
  const governed = registry.apps.filter((a) => a.mode !== "off");
  const wanted = opts.appIds;
  const picked = (wanted ? governed.filter((a) => wanted.includes(a.appId)) : governed).slice(0, opts.maxApps ?? (wanted ? wanted.length : MAX_CONTEXT_APPS));
  const warnings = [...registry.warnings];
  if (wanted) {
    const known = new Set(governed.map((a) => a.appId));
    for (const appId of wanted) if (!known.has(appId)) warnings.push(`应用 ${appId} 没有在注册表里启用设计治理（未登记或 mode=off），本轮没有对应的生效合同`);
  }
  if (!storeRoot) warnings.push("宿主没有提供 revision 表位置：只能给规范入口，无法核对生效 revision");
  const index = storeRoot && existsSync(join(storeRoot, REVISION_INDEX_FILE)) ? readJson<StoreIndex>(join(storeRoot, REVISION_INDEX_FILE)) : undefined;
  const contexts = picked.map((app) => resolveApp(root, storeRoot, index, app));
  return {
    contexts,
    warnings,
    fingerprint: contexts.map((c) => c.fingerprint).join("|") || "empty",
    storeRoot,
    ...(governed.length ? {} : { reason: "注册表里所有应用都关掉了设计治理（mode=off）" })
  };
}

const shortDigest = (digest: string | undefined): string => (digest ? digest.slice(0, 12) : "未知");

/** 一个应用一行：状态必须说清（生效 / 未签发 / 存档不对），token 入口给相对路径。 */
export function designContextAppLine(context: EffectiveDesignContext): string {
  const head = `${context.appId}${context.name ? `（${context.name}）` : ""} · ${context.mode}`;
  const tokens = context.tokenEntries.length ? context.tokenEntries.join("、") : "（未找到 token 入口）";
  const index = `组件 ${context.components.entry}（${context.components.count} 个）、模式 ${context.patterns.entry}（${context.patterns.count} 个）`;
  const state = context.state === "active" && context.revision
    ? `生效 ${context.revision.revision}（摘要 ${shortDigest(context.revision.digest)}${context.revision.approvedAt ? `，${context.revision.approvedAt.slice(0, 10)} 由 ${context.revision.approvedBy ?? "未记录"} 批准` : ""}）；权威 ${context.authority}`
    : context.state === "stale"
      ? "生效 revision 的存档校验不通过（按未签发处理，不得声称按已批准合同执行）"
      : "尚未签发 revision（平台没有生效记录，按工作区现有快照执行，不得声称「已批准」）";
  // DESIGN.md 权威：规范改在 DESIGN.md，CSS 变量是生成物；不说清楚，模型会顺手去改生成的 CSS
  const generated = context.authority === "design-md"
    ? ` token 要改就改 DESIGN.md 再运行 node scripts/design-md.mjs generate --app ${context.appId} --write，不要手改 .design/design-tokens.css（生成物）。`
    : "";
  return `- ${head}：${state}。token 入口 ${tokens}；${index}。${generated}`;
}

/** 注入用的应用段：应用逐行 + 预算截断 + 应用级告警。返回空串表示没有可展开的应用。 */
export function renderDesignAppSection(resolution: DesignContextResolution): string {
  if (!resolution.contexts.length) return "";
  const lines: string[] = ["设计合同（生效版本以平台记录为准，不要自己假设哪一版在生效）："];
  for (const context of resolution.contexts) {
    lines.push(designContextAppLine(context));
    for (const warning of context.warnings) lines.push(`  · ${warning}`);
  }
  for (const warning of resolution.warnings) lines.push(`- ${warning}`);
  const text = lines.join("\n");
  if (text.length <= MAX_CONTEXT_SECTION_CHARS) return text;
  return [
    lines[0],
    ...resolution.contexts.map((c) => `- ${c.appId}${c.name ? `（${c.name}）` : ""}：${c.state === "active" && c.revision ? `生效 ${c.revision.revision}` : c.state === "stale" ? "存档校验不通过，按未签发处理" : "尚未签发 revision"}；token 入口 ${c.tokenEntries[0] ?? "未找到"}。${c.warnings.length ? `告警：${c.warnings.join("；")}` : ""}`),
    ...resolution.warnings.map((w) => `- ${w}`),
    "（已按预算精简入口说明，保留全部目标；完整状态用 node scripts/design-revisions.mjs list --app <appId> 查）"
  ].join("\n");
}

/** 契约变化提示：同一会话里 revision 变了（重新签发 / 回退）就提醒一句，避免模型沿用旧版本。 */
export function renderDesignRevisionChange(previous: DesignContextResolution | undefined, next: DesignContextResolution): string | undefined {
  if (!previous) return undefined;
  const before = new Map(previous.contexts.map((c) => [c.appId, c]));
  const changed: string[] = [];
  for (const context of next.contexts) {
    const old = before.get(context.appId);
    if (!old || old.fingerprint === context.fingerprint) continue;
    const from = old.revision?.revision ?? (old.state === "stale" ? "存档异常" : "未签发");
    const to = context.revision?.revision ?? (context.state === "stale" ? "存档异常" : "未签发");
    changed.push(`${context.appId} ${from} → ${to}`);
  }
  if (!changed.length) return undefined;
  return `【平台设计规范】设计合同已更新：${changed.join("；")}。按新版本的 token 入口重读，不要沿用上一轮的变量名或取值。`;
}

/** 上下文用到的 token「权威」是否已签发：发布门禁与自查共用这个判断，避免各处自己猜。 */
export function designRevisionSigned(context: EffectiveDesignContext | undefined): boolean {
  return context?.state === "active" && !!context.revision;
}
