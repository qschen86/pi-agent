import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * 应用设计合同（Design Harness 升级 V2.0 · WP1）：把「是不是合己仓库」的固定目录判断，换成「这次改动命中了哪个已登记应用、
 * 该应用用哪个 adapter、治理模式是什么」。
 *   - 注册表仍复用 skills/platform/ui-design-refinement/targets.json（schemaVersion 3），旧字段全部保留，旧读取方不改也能跑；
 *   - 本模块只做**纯解析**：读注册表、路径安全校验、按 adapter 判定界面文件、把一轮改动按应用分组；
 *   - 不注入、不检查、不写任何文件；manager 与宿主检查器各自决定怎么用解析结果。
 * 目录与判定口径变化时，scripts/design-polish-gate.mjs / scripts/design-ratchet.mjs 的同口径函数要一起改（有对拍测试）。
 */

export type DesignMode = "off" | "advisory" | "enforced";
/** 合同来源（WP2 起会用到）：现有资产、生成、导入、提取、从父合同继承。 */
export type DesignSource = "existing" | "generated" | "imported" | "extracted" | "inherited";
/** 两级界面文件口径：drift 只看样式与外壳脚本，polish 还要看页面与组件。 */
export type DesignUiLevel = "drift" | "polish";

export interface DesignTargetProfile {
  route: string;
  viewports?: string[];
  themes?: string[];
  states?: string[];
}

/** 注册表里一条应用登记。workspace 是工作区内的受控相对路径，不接受绝对路径或 `..`。 */
export interface AppDesignRegistration {
  appId: string;
  name?: string;
  workspace: string;
  adapterId: string;
  mode: DesignMode;
  /** 注册表里登记的 mode；平台设置页改过严格度时 mode 是生效值，这里留原值方便显示「默认」。 */
  registryMode?: DesignMode;
  primaryCss?: string;
  themes?: string[];
  /** 显式登记的检查目标；省略表示「由 adapter 与应用预览自己枚举」，不要为了填表编路由。 */
  targets?: DesignTargetProfile[];
  policyVersion: string;
  tier?: string;
  source?: DesignSource;
}

export interface DesignRegistry {
  schemaVersion: number;
  policyVersion: string;
  file: string;
  apps: AppDesignRegistration[];
  /** 被跳过的登记与原因：缺字段、路径不合法、appId 重复等，读注册表的人应当把它们显示出来而不是假装没登记。 */
  warnings: string[];
}

export const DESIGN_REGISTRY_FILE = "skills/platform/ui-design-refinement/targets.json";
export const DESIGN_POLICY_VERSION = "v1";
export const DESIGN_MODES: readonly DesignMode[] = ["off", "advisory", "enforced"];
const DEFAULT_ADAPTER = "generic-web";

interface DesignAdapter {
  id: string;
  /** 相对应用工作区的路径。drift：样式表与外壳脚本（棘轮能扫的对象）。 */
  drift: RegExp;
  /** polish：再加页面、组件与模板文件（浏览器检查的对象）。 */
  polish: RegExp;
}

/**
 * adapter 决定「这个应用里哪些文件算界面文件」，不靠 workspace 的目录形态猜。
 *   - heji-web：主界面，UI 是 apps/web/public 下被直接托管的样式 / 脚本 / 页面；
 *   - static-site：单页静态应用，主样式表在工作区根（apps/<应用>/styles.css），页面与脚本同层；
 *   - generic-web：普通前端工程（React / Vue / 普通 HTML），UI 在任意子目录，排除测试与产物目录。
 */
const ADAPTERS: Record<string, DesignAdapter> = {
  "heji-web": {
    id: "heji-web",
    drift: /^public\/[^/]+\.(?:css|js)$/,
    polish: /^public\/[^/]+\.(?:css|js|html)$/,
  },
  "static-site": {
    id: "static-site",
    drift: /^[^/]+\.css$/,
    polish: /.+\.(?:css|js|mjs|html)$/,
  },
  "generic-web": {
    id: "generic-web",
    // drift 只认棘轮真正会扫的 .css：scss/less 还没有规则，登记成界面文件会是「看起来在管、其实没查」
    drift: /\.css$/,
    polish: /\.(?:css|scss|less|js|mjs|cjs|jsx|tsx|vue|svelte|html)$/,
  },
};

/** 测试、产物、数据与设计资产目录里的文件不算界面文件（与现有子应用口径一致）。 */
const IGNORED_SEGMENT = /(?:^|\/)(?:test|tests|__tests__|__snapshots__|fixtures|node_modules|dist|build|coverage|data|\.design|\.git|\.pi-agent|\.diagnostics)(?:\/|$)/;
/** 测试文件本身（App.test.tsx / a.spec.ts）也不算界面文件。 */
const TEST_FILE = /\.(?:test|spec)\.[^/]+$/;
/** 看起来就是界面文件的扩展名：用于发现「没登记的应用」，不直接当作界面文件通过计划。 */
const UI_EXT = /\.(?:css|scss|less|js|mjs|cjs|jsx|tsx|vue|svelte|html)$/;

const isSafeWorkspace = (value: unknown): value is string => {
  if (typeof value !== "string" || !value.trim()) return false;
  const v = value.trim();
  if (v.startsWith("/") || v.includes("\\") || /^[a-zA-Z]:/.test(v)) return false;
  return v.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
};

const modeOf = (raw: unknown): DesignMode | undefined => (typeof raw === "string" && (DESIGN_MODES as readonly string[]).includes(raw) ? (raw as DesignMode) : undefined);

const cache = new Map<string, { key: string; registry: DesignRegistry | null }>();

/**
 * 检查严格度（设置 → 设计 harness → 应用详情）：人在页面上调过的 mode 存在宿主数据目录
 * `ui-refinement/design-modes.json`（与设计合同存档同一父目录），覆盖注册表里登记的 mode；注册表文件本身不改。
 * 部署门禁（scripts/lib/design-evidence.mjs 的 readModeOverrides）读同一个文件、同一口径，有对拍测试。
 */
export const DESIGN_MODES_FILE = "design-modes.json";
/** revision 表根（…/ui-refinement/design-revisions）→ 严格度覆盖文件。 */
export const designModesFileOf = (revisionStoreRoot: string): string => join(dirname(revisionStoreRoot), DESIGN_MODES_FILE);
let modesFile: string | undefined;
let modesCache: { file: string; stamp: string; map: ReadonlyMap<string, DesignMode> } | undefined;
let merged = new WeakMap<DesignRegistry, { stamp: string; registry: DesignRegistry }>();
const NO_OVERRIDES: ReadonlyMap<string, DesignMode> = new Map();

/** 宿主装配时告诉本模块覆盖文件在哪；不设就只用注册表登记的 mode（测试、脚本、旧宿主）。 */
export function setDesignModeOverridesFile(file: string | undefined): void {
  modesFile = file;
  modesCache = undefined;
  merged = new WeakMap();
}

/** 读严格度覆盖：文件不存在、读坏或值不合法的条目一律忽略（回到注册表登记值），不因为覆盖文件坏了就关掉治理。 */
export function readDesignModeOverrides(file: string | undefined = modesFile): ReadonlyMap<string, DesignMode> {
  if (!file || !existsSync(file)) return NO_OVERRIDES;
  let stamp: string;
  try { const st = statSync(file); stamp = `${st.mtimeMs}:${st.size}`; } catch { return NO_OVERRIDES; }
  if (modesCache && modesCache.file === file && modesCache.stamp === stamp) return modesCache.map;
  const map = new Map<string, DesignMode>();
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { apps?: Record<string, { mode?: unknown } | undefined> };
    for (const [appId, v] of Object.entries(raw?.apps ?? {})) { const mode = modeOf(v?.mode); if (mode) map.set(appId, mode); }
  } catch { /* 坏文件当没有覆盖 */ }
  modesCache = { file, stamp, map };
  return map;
}

/**
 * 读工作区里的应用注册表，并叠加宿主的严格度覆盖。没有注册表返回 null（旧工作区走兼容判据）；
 * 缓存按 文件 mtime + size 失效。path 参数只为测试注入，正常调用传 workspace 根。
 */
export function readDesignRegistry(root: string, file = DESIGN_REGISTRY_FILE): DesignRegistry | null {
  const base = readRegistryFile(root, file);
  if (!base) return base;
  const overrides = readDesignModeOverrides();
  if (!overrides.size || !base.apps.some((a) => overrides.has(a.appId))) return base;
  const stamp = modesCache?.stamp ?? "";
  const hit = merged.get(base);
  if (hit && hit.stamp === stamp) return hit.registry;
  const registry: DesignRegistry = { ...base, apps: base.apps.map((a) => { const mode = overrides.get(a.appId); return mode && mode !== a.mode ? { ...a, mode, registryMode: a.mode } : a; }) };
  merged.set(base, { stamp, registry });
  return registry;
}

function readRegistryFile(root: string, file: string): DesignRegistry | null {
  const abs = join(root, file);
  if (!existsSync(abs)) return null;
  let stamp: string;
  try {
    const st = statSync(abs);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch { return null; }
  const hit = cache.get(abs);
  if (hit && hit.key === stamp) return hit.registry;
  let registry: DesignRegistry | null = null;
  let policyVersion = DESIGN_POLICY_VERSION;
  try {
    const raw = JSON.parse(readFileSync(abs, "utf8")) as { schemaVersion?: unknown; policyVersion?: unknown; targets?: unknown };
    const list = Array.isArray(raw.targets) ? raw.targets : [];
    const schemaVersion = typeof raw.schemaVersion === "number" ? raw.schemaVersion : 2;
    if (typeof raw.policyVersion === "string" && raw.policyVersion.trim()) policyVersion = raw.policyVersion.trim();
    const warnings: string[] = [];
    const apps: AppDesignRegistration[] = [];
    const seen = new Set<string>();
    for (const [i, item] of list.entries()) {
      const t = (item ?? {}) as Record<string, unknown>;
      const appId = typeof t.appId === "string" ? t.appId.trim() : "";
      if (!appId) { warnings.push(`第 ${i + 1} 条登记缺 appId，已跳过`); continue; }
      if (seen.has(appId)) { warnings.push(`appId ${appId} 重复登记，保留第一条`); continue; }
      if (!isSafeWorkspace(t.workspace)) { warnings.push(`${appId} 的 workspace 不是受控相对路径（${String(t.workspace)}），已跳过`); continue; }
      const mode = modeOf(t.mode);
      if (t.mode !== undefined && !mode) warnings.push(`${appId} 的 mode（${String(t.mode)}）不合法，按 advisory 处理`);
      const adapterId = typeof t.adapterId === "string" && t.adapterId.trim() ? t.adapterId.trim() : DEFAULT_ADAPTER;
      if (!(adapterId in ADAPTERS)) warnings.push(`${appId} 的 adapterId（${adapterId}）没有内置 adapter，按 ${DEFAULT_ADAPTER} 处理`);
      seen.add(appId);
      apps.push({
        appId,
        ...(typeof t.name === "string" ? { name: t.name } : {}),
        workspace: t.workspace.trim(),
        adapterId,
        mode: mode ?? "advisory",
        ...(typeof t.primaryCss === "string" ? { primaryCss: t.primaryCss } : {}),
        ...(Array.isArray(t.themes) ? { themes: t.themes.filter((x): x is string => typeof x === "string") } : {}),
        ...(Array.isArray(t.targets) ? { targets: t.targets as DesignTargetProfile[] } : {}),
        policyVersion: typeof t.policyVersion === "string" && t.policyVersion.trim() ? t.policyVersion.trim() : policyVersion,
        ...(typeof t.tier === "string" ? { tier: t.tier } : {}),
        ...(typeof t.source === "string" ? { source: t.source as DesignSource } : {}),
      });
    }
    registry = { schemaVersion, policyVersion, file, apps, warnings };
  } catch (e) {
    registry = { schemaVersion: 0, policyVersion, file, apps: [], warnings: [`注册表读不了：${(e as Error).message}`] };
  }
  cache.set(abs, { key: stamp, registry });
  return registry;
}

/** 测试与热更新用：丢掉某个工作区的注册表缓存。 */
export function forgetDesignRegistry(root: string, file = DESIGN_REGISTRY_FILE): void {
  cache.delete(join(root, file));
}

const adapterOf = (app: AppDesignRegistration): DesignAdapter => ADAPTERS[app.adapterId] ?? ADAPTERS[DEFAULT_ADAPTER]!;

/** 登记应用里，相对工作区路径是否界面文件；测试目录、产物目录一律不算。 */
export function isRegisteredUiFile(app: AppDesignRegistration, relativePath: string, level: DesignUiLevel = "drift"): boolean {
  if (!relativePath || IGNORED_SEGMENT.test(relativePath) || TEST_FILE.test(relativePath)) return false;
  return adapterOf(app)[level].test(relativePath);
}

/** 取最长 workspace 前缀的那条登记（避免 apps/web 与 apps/web/sub 这类父子登记串应用）。 */
export function designAppOf(registry: DesignRegistry, relativePath: string): AppDesignRegistration | undefined {
  let best: AppDesignRegistration | undefined;
  for (const app of registry.apps) {
    if (relativePath === app.workspace || relativePath.startsWith(`${app.workspace}/`)) {
      if (!best || app.workspace.length > best.workspace.length) best = app;
    }
  }
  return best;
}

/** 相对应用工作区的路径（不在该工作区内返回 null）。 */
export function relativeInApp(app: AppDesignRegistration, relativePath: string): string | null {
  if (relativePath === app.workspace) return "";
  return relativePath.startsWith(`${app.workspace}/`) ? relativePath.slice(app.workspace.length + 1) : null;
}

export interface DesignChangeGroup {
  appId: string;
  workspace: string;
  adapterId: string;
  mode: DesignMode;
  files: string[];
}

export interface DesignChangeSet {
  /** 是否读到注册表。false = 旧工作区，uiFiles 由调用方传入的兼容判据得出。 */
  registered: boolean;
  /** 命中且需要治理的应用（mode=off 的不在这里）。 */
  apps: DesignChangeGroup[];
  /** 命中登记应用但该应用关掉了设计治理。 */
  off: DesignChangeGroup[];
  /** 需要治理的界面文件（各应用合并去重）。 */
  uiFiles: string[];
  /** 看起来是界面文件、但不在任何登记工作区里的路径：不静默判成「非 UI」。 */
  ambiguous: string[];
  warnings: string[];
}

export interface CollectOptions {
  /** 没有注册表时使用的旧判据（drift → isDesignUiFile，polish → isPolishUiFile），保持旧工作区行为不变。 */
  legacy?: (path: string) => boolean;
}

/** 未登记路径是不是「像某个前端应用」：同一祖先目录里有 index.html 或 .design/（只看路径自身的祖先，不扫全仓）。 */
function looksLikeUnregisteredApp(root: string, path: string): boolean {
  let dir = dirname(path);
  while (dir && dir !== "." && dir !== "/" && dir !== "./") {
    if (existsSync(join(root, dir, "index.html")) || existsSync(join(root, dir, ".design"))) return true;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return false;
}

/**
 * 把一轮改过的文件按应用分组。只做分类，不上报、不检查。
 * 命中登记工作区但 adapter 判不出的文件（如 apps/web/src/server.ts）不算界面文件，也不进 ambiguous；
 * 完全不在登记工作区里、但看起来属于某个前端应用（祖先目录有 index.html 或 .design/）的界面文件才进 ambiguous，
 * 交给调用方提示登记。scripts/、packages/ 等平台代码不因为扩展名像界面就被点名为未登记应用。
 */
export function collectDesignChanges(root: string, paths: readonly string[], level: DesignUiLevel = "drift", opts: CollectOptions = {}): DesignChangeSet {
  const registry = readDesignRegistry(root);
  if (!registry) {
    const uiFiles = [...new Set(paths.filter((p) => (opts.legacy ? opts.legacy(p) : false)))];
    return { registered: false, apps: [], off: [], uiFiles, ambiguous: [], warnings: [] };
  }
  const groups = new Map<string, DesignChangeGroup>();
  const offGroups = new Map<string, DesignChangeGroup>();
  const ambiguous: string[] = [];
  const uiFiles = new Set<string>();
  for (const path of paths) {
    const app = designAppOf(registry, path);
    if (app) {
      const rel = relativeInApp(app, path) ?? "";
      if (!isRegisteredUiFile(app, rel, level)) continue;
      const bucket = app.mode === "off" ? offGroups : groups;
      const got = bucket.get(app.appId) ?? { appId: app.appId, workspace: app.workspace, adapterId: app.adapterId, mode: app.mode, files: [] };
      if (!got.files.includes(path)) got.files.push(path);
      bucket.set(app.appId, got);
      if (app.mode !== "off") uiFiles.add(path);
      continue;
    }
    if (UI_EXT.test(path) && !IGNORED_SEGMENT.test(path) && looksLikeUnregisteredApp(root, path)) ambiguous.push(path);
  }
  return {
    registered: true,
    apps: [...groups.values()].sort((a, b) => a.appId.localeCompare(b.appId)).map((a) => ({ ...a, files: [...a.files].sort() })),
    off: [...offGroups.values()].sort((a, b) => a.appId.localeCompare(b.appId)).map((a) => ({ ...a, files: [...a.files].sort() })),
    uiFiles: [...uiFiles].sort(),
    ambiguous: ambiguous.sort(),
    warnings: registry.warnings,
  };
}

/** 工作区是否启用设计治理：有注册表就看有没有应用开着（off 不算）；没有注册表返回 false，交给调用方的旧判据。 */
export function registryGovernsDesign(root: string): boolean {
  const registry = readDesignRegistry(root);
  return !!registry && registry.apps.some((a) => a.mode !== "off");
}

/** 有注册表就以注册表为准（包括「全部 off」这种明确关掉的意图），没有注册表返回 undefined 表示交给旧判据。 */
export function registryDesignEnabled(root: string): boolean | undefined {
  const registry = readDesignRegistry(root);
  return registry ? registry.apps.some((a) => a.mode !== "off") : undefined;
}

/** 把一轮改动整理成给人看的「哪个应用改了什么」（用于时间线提示与审计，不参与判定）。 */
export function designChangeSummary(set: DesignChangeSet): string {
  return set.apps.map((a) => `${a.appId}（${a.files.length} 个界面文件）`).join("、");
}
