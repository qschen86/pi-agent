// 设置 → 设计 harness → 设计合同（Design Harness 升级 V2.0 · WP8 第一切片）
//
// 干什么：把每个应用的设计合同（生效 revision、草稿、校验结果、审计、token 差异）只读地呈现给人；
//        并允许人在设置页起草 / 批准生效 / 回退，写入平台数据目录的 revision 表。
// 不干什么：不直接改仓库文件（revision 是快照与批准记录，代码变更仍走 Git）；不绕过 approvedBy 与
//          expectedRevision；不把「没读到」当「没问题」（读不到就如实报 unavailable）。
//
// 一致性：写入路径复用 scripts/lib/design-revisions.mjs 的 draftFromCurrent / activateRevisionChecked /
// rollbackRevisionChecked，与命令行同一实现，避免设置页悄悄放宽规则。

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Context, Hono } from 'hono';

interface RevisionMeta {
  revision: string;
  status: 'draft' | 'active' | 'archived' | string;
  digest: string;
  createdAt: string;
  source: string;
  authority: string;
  parentRevision?: string | null;
  active: boolean;
  approvedAt?: string;
  approvedBy?: string;
}
interface Finding { severity: 'error' | 'warning' | 'info' | string; rule: string; message: string; path?: string }
interface Validation { ok: boolean; findings: Finding[]; checkedAt?: string }
interface RevisionsModule {
  listRevisions(storeRoot: string, appId: string): { appId: string; activeRevision: string | null; revisions: RevisionMeta[] };
  readAudit(storeRoot: string, appId: string): Array<Record<string, unknown>>;
  validateRevision(storeRoot: string, appId: string, revision: string): Validation;
  readRevision(storeRoot: string, appId: string, revision: string): { revision: string; appId: string; digest: string; assets: Record<string, string>; snapshot: Record<string, string>; authority: string; source: string; sourceRefs?: string[]; parentRevision?: string | null; status: string; active: boolean };
  diffRevisions(storeRoot: string, appId: string, from: string, to: string): unknown;
  draftFromCurrent(input: Record<string, unknown>): { revision: string; digest: string };
  activateRevisionChecked(input: Record<string, unknown>): { activeRevision: string; prevActive: string | null; audit: Record<string, unknown> };
  rollbackRevisionChecked(input: Record<string, unknown>): { activeRevision: string; prevActive: string | null; audit: Record<string, unknown> };
  draftFromText?(input: Record<string, unknown>): { revision: string; digest: string };
  acceptRevisionChanges?(input: Record<string, unknown>): { revision: string; digest: string };
  designMdChanges?(fromText: string, toText: string): { items: DesignChangeItem[]; bodyChanged: boolean };
}
export interface DesignChangeItem { path: string; change: 'added' | 'removed' | 'changed'; from?: unknown; value?: unknown }
interface GithubTarget {
  appId: string; name?: string; workspace: string; mode?: string; adapterId?: string; tokenAuthority?: string;
}

export interface DesignContractApp {
  appId: string;
  name: string;
  workspace: string;
  mode: string;
  adapterId: string;
  tokenAuthority: string;
  activeRevision: string | null;
  revisions: RevisionMeta[];
  health: 'ok' | 'attention' | 'unversioned' | 'unavailable' | 'error';
  validation: Validation | null;
  audit: Array<Record<string, unknown>>;
  error?: string;
}

export interface DesignContracts {
  generatedAt: string;
  available: boolean;
  reason?: string;
  storeRoot: string;
  apps: DesignContractApp[];
}

const REGISTRY = 'skills/platform/ui-design-refinement/targets.json';
const LIB = 'scripts/lib/design-revisions.mjs';
const MAX_AUDIT = 8;
const DESIGN_MD = '.design/DESIGN.md';
const MAX_DESIGN_MD_CHARS = 200_000;

const libCache = new Map<string, Promise<RevisionsModule>>();

const REFERENCE_LIB = 'scripts/lib/design-reference.mjs';
export interface ReferenceChange { path: string; change: 'changed'; from: string; value: string; why: string }
interface ReferenceBase { revision: string; text: string; tokens: Record<string, unknown> }
export interface ReferenceModule {
  checkReferenceUrl(raw: unknown): string;
  captureReference(input: { url: string }): Promise<Record<string, unknown> & { finalUrl?: string; blockedHosts?: string[] }>;
  proposeFromPage(captured: unknown, baseTokens: unknown): { changes: ReferenceChange[]; notes: string[] };
  proposeFromApp(input: { repoRoot: string; fromAppId: string; baseTokens: unknown }): { changes: ReferenceChange[]; notes: string[] };
  activeBase(input: { storeRoot: string; appId: string }): ReferenceBase;
  draftFromReference(input: Record<string, unknown>): { revision: string; digest: string };
}
const referenceCache = new Map<string, Promise<ReferenceModule>>();

const EXPORT_LIB = 'scripts/lib/design-export.mjs';
export interface ExportModule {
  EXPORT_FORMATS: Record<string, { label: string; hint: string }>;
  exportSourceOf(input: { repoRoot: string; storeRoot: string; appId: string }): { text: string; base: string; source: string; revision: string | null };
  exportDesign(text: string, format: string, opts: { base: string; source: string }): Promise<{ format: string; version: string; files: Array<{ name: string; mime: string; content: string }>; notes: string[] }>;
}
const exportCache = new Map<string, Promise<ExportModule>>();
/** 导出库同样只从源码树导入；缺文件时明确不可用。 */
export function loadExportModule(root: string): Promise<ExportModule> {
  const file = join(root, EXPORT_LIB);
  if (!existsSync(file)) return Promise.reject(Object.assign(new Error(`找不到 ${EXPORT_LIB}（当前源码树不支持导出）`), { code: 'unavailable' }));
  let pending = exportCache.get(file);
  if (!pending) {
    pending = (import(pathToFileURL(file).href) as Promise<ExportModule>).catch((e) => { exportCache.delete(file); throw e; });
    exportCache.set(file, pending);
  }
  return pending;
}
/** 参考起草的库同样只从源码树导入；缺文件时明确不可用。 */
export function loadReferenceModule(root: string): Promise<ReferenceModule> {
  const file = join(root, REFERENCE_LIB);
  if (!existsSync(file)) return Promise.reject(Object.assign(new Error(`找不到 ${REFERENCE_LIB}（当前源码树不支持参考起草）`), { code: 'input' }));
  let pending = referenceCache.get(file);
  if (!pending) {
    pending = (import(pathToFileURL(file).href) as Promise<ReferenceModule>).catch((e) => { referenceCache.delete(file); throw e; });
    referenceCache.set(file, pending);
  }
  return pending;
}

/** 只在控制目录里导入 revision 表；缺文件时明确不可用，不降级成假数据。 */
/**
 * 生效版本切换后，仓库里这个应用的两份基线（棘轮存量、已弃用 token）还绑不绑得上新合同。
 * 内容摘要相同只换版本号的算绑得上；绑不上（needed=true）时页面自动开一个会话去重新绑定并登记部署。
 * 读不到基线脚本或状态时返回 needed=false 并带 reason，不影响批准本身。
 */
export interface BaselineRebind { needed: boolean; kinds: string[]; reason?: string }
export async function baselineRebindOf(root: string, storeRoot: string | undefined, appId: string): Promise<BaselineRebind> {
  const file = join(root, 'scripts/lib/design-baseline.mjs');
  if (!existsSync(file)) return { needed: false, kinds: [], reason: '当前源码树没有基线脚本' };
  try {
    const lib = await import(pathToFileURL(file).href) as { appOf(root: string, appId: string): unknown; appBaselineStatus(root: string, app: unknown, opts: { storeRoot?: string; kind: string }): { exists?: boolean; blocking?: boolean } };
    const app = lib.appOf(root, appId);
    const kinds = ['ratchet', 'deprecated'].filter((kind) => { const st = lib.appBaselineStatus(root, app, { ...(storeRoot ? { storeRoot } : {}), kind }); return !!st.exists && !!st.blocking; });
    return { needed: kinds.length > 0, kinds };
  } catch (e) { return { needed: false, kinds: [], reason: (e as Error).message.slice(0, 160) }; }
}

export function loadRevisionsModule(root: string): Promise<RevisionsModule> {
  const file = join(root, LIB);
  if (!existsSync(file)) return Promise.reject(new Error(`找不到 ${LIB}（当前源码树没有设计治理脚本）`));
  let pending = libCache.get(file);
  if (!pending) {
    pending = (import(pathToFileURL(file).href) as Promise<RevisionsModule>).catch((e) => { libCache.delete(file); throw e; });
    libCache.set(file, pending);
  }
  return pending;
}

function readRegistry(root: string): GithubTarget[] {
  const file = join(root, REGISTRY);
  if (!existsSync(file)) throw new Error(`找不到应用注册表 ${REGISTRY}`);
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { targets?: GithubTarget[] };
  return Array.isArray(parsed.targets) ? parsed.targets : [];
}

function healthOf(active: string | null, validation: Validation | null): DesignContractApp['health'] {
  if (!active) return 'unversioned';
  if (!validation) return 'unavailable';
  return validation.findings.some((f) => f.severity === 'error' || f.severity === 'warning') ? 'attention' : 'ok';
}

/** 只读汇总：每个已登记应用的合同状态。单个应用读失败不影响其它应用。 */
export async function designContracts(root: string, storeRoot: string, now = new Date()): Promise<DesignContracts> {
  const base: DesignContracts = { generatedAt: now.toISOString(), available: true, storeRoot, apps: [] };
  if (!storeRoot) return { ...base, available: false, reason: '当前服务没有平台数据目录，读不到设计合同存储', apps: [] };
  let targets: GithubTarget[];
  try { targets = readRegistry(root); } catch (e) {
    return { ...base, available: false, reason: (e as Error).message, apps: [] };
  }
  let mod: RevisionsModule;
  try { mod = await loadRevisionsModule(root); } catch (e) {
    return { ...base, available: false, reason: (e as Error).message, apps: [] };
  }
  for (const t of targets) {
    const app: DesignContractApp = {
      appId: t.appId, name: t.name ?? t.appId, workspace: t.workspace,
      mode: 'enforced', adapterId: t.adapterId ?? 'generic-web', tokenAuthority: t.tokenAuthority ?? 'legacy-source',
      activeRevision: null, revisions: [], health: 'unversioned', validation: null, audit: [],
    };
    try {
      const list = mod.listRevisions(storeRoot, t.appId);
      app.activeRevision = list.activeRevision;
      app.revisions = [...list.revisions].sort((a, b) => b.revision.localeCompare(a.revision));
      app.audit = mod.readAudit(storeRoot, t.appId).slice(-MAX_AUDIT).reverse();
      if (list.activeRevision) app.validation = mod.validateRevision(storeRoot, t.appId, list.activeRevision);
      app.health = healthOf(list.activeRevision, app.validation);
    } catch (e) {
      app.health = 'error';
      app.error = (e as Error).message;
    }
    base.apps.push(app);
  }
  return base;
}

export interface DesignContractDetail {
  appId: string;
  revision: RevisionMeta;
  validation: Validation;
  assets: Array<{ path: string; sha256: string; bytes: number }>;
  diff: { from: string; to: string; payload: unknown } | null;
  /** 这一版的 DESIGN.md 原文（设置页编辑的起点）；没有就是 null。 */
  designMd: string | null;
  sourceRefs: string[];
  /** 与生效版本的可逐条接受差异（两版都带 DESIGN.md 时才有）。 */
  changes: { from: string; items: DesignChangeItem[]; bodyChanged: boolean } | null;
}

/** 单个 revision 的详情：校验、资产清单，以及与当前生效版本的差异（token 级）。 */
export async function designContractDetail(root: string, storeRoot: string, appId: string, revision: string): Promise<DesignContractDetail> {
  if (!storeRoot) throw Object.assign(new Error('当前服务没有平台数据目录，读不到设计合同存储'), { code: 'input' });
  const mod = await loadRevisionsModule(root);
  const list = mod.listRevisions(storeRoot, appId);
  const meta = list.revisions.find((r) => r.revision === revision);
  if (!meta) throw Object.assign(new Error(`索引里没有 ${appId}/${revision}`), { code: 'input' });
  const record = mod.readRevision(storeRoot, appId, revision);
  const validation = mod.validateRevision(storeRoot, appId, revision);
  const assets = Object.entries(record.snapshot ?? {}).map(([path, text]) => ({ path, sha256: record.assets?.[path] ?? '', bytes: Buffer.byteLength(text, 'utf8') })).sort((a, b) => a.path.localeCompare(b.path));
  let diff: DesignContractDetail['diff'] = null;
  let changes: DesignContractDetail['changes'] = null;
  const designMd = record.snapshot?.[DESIGN_MD] ?? null;
  if (list.activeRevision && list.activeRevision !== revision) {
    diff = { from: list.activeRevision, to: revision, payload: mod.diffRevisions(storeRoot, appId, list.activeRevision, revision) };
    const activeMd = mod.readRevision(storeRoot, appId, list.activeRevision).snapshot?.[DESIGN_MD];
    if (activeMd && designMd && mod.designMdChanges) changes = { from: list.activeRevision, ...mod.designMdChanges(activeMd, designMd) };
  }
  return { appId, revision: meta, validation, assets, diff, designMd, sourceRefs: record.sourceRefs ?? [], changes };
}

type Json = Record<string, unknown>;
const errorStatus = (code: string | undefined): number => {
  if (code === 'input') return 400;
  if (code === 'busy') return 423;
  if (code === 'conflict') return 409;
  if (code === 'authority-mismatch' || code === 'target-only' || code === 'stale' || code === 'stale-workspace' || code === 'tampered') return 409;
  if (code === 'corrupt') return 500;
  return 500;
};

async function body(c: Context): Promise<Json> {
  try { const parsed = await c.req.json(); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Json : {}; }
  catch { return {}; }
}
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
function expected(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string' && /^r\d{4,}$/.test(value)) return value;
  return undefined;
}

export function mountDesignContracts(
  app: Hono,
  allowed: (c: Context) => boolean,
  options: { root: string; storeRoot: string; onDraft?: (appId: string, revision: string) => void; capture?: (url: string) => Promise<Record<string, unknown>> },
) {
  let referenceBusy = false;
  // 出了新版本就后台排队截效果图；截图失败不影响起草结果。
  const drafted = (appId: string, revision: unknown) => { if (typeof revision === 'string') { try { options.onDraft?.(appId, revision); } catch { /* 只是效果图 */ } } };
  const guard = (c: Context) => {
    c.header('Cache-Control', 'private, no-store');
    return allowed(c) ? null : c.json({ error: '需要平台控制权限才能查看或修改设计合同', code: 'RT_FORBIDDEN' }, 403);
  };

  app.get('/api/design-harness/contracts', async (c) => {
    const denied = guard(c); if (denied) return denied;
    return c.json(await designContracts(options.root, options.storeRoot));
  });

  // 导出给其他工具（Tailwind v3 / v4 / DTCG）：有生效合同用生效版存档，没有用当前代码；只读，不写仓库也不改合同。
  // 单独的前缀：/contracts/:appId/:revision 会把 /contracts/x/export 当成版本号。
  app.get('/api/design-harness/contract-export/:appId', async (c) => {
    const denied = guard(c); if (denied) return denied;
    const appId = c.req.param('appId');
    const format = c.req.query('format') ?? '';
    try {
      const mod = await loadExportModule(options.root);
      if (!(format in mod.EXPORT_FORMATS)) return c.json({ error: `不支持的导出格式：${format || '（空）'}（可选：${Object.keys(mod.EXPORT_FORMATS).join(' / ')}）`, code: 'input' }, 400);
      const src = mod.exportSourceOf({ repoRoot: options.root, storeRoot: options.storeRoot, appId });
      const out = await mod.exportDesign(src.text, format, { base: src.base, source: src.source });
      // ?download=1&file=<文件名>：直接回这个文件（附件），页面上用普通链接下载，手机 PWA 也稳。
      if (c.req.query('download')) {
        const file = out.files.find((f) => f.name === c.req.query('file'));
        if (!file) return c.json({ error: `这次导出里没有文件 ${c.req.query('file') ?? '（空）'}（可能生效版本刚变了，刷新后再下）`, code: 'input' }, 404);
        c.header('Content-Type', `${file.mime}; charset=utf-8`);
        c.header('Content-Disposition', `attachment; filename="${file.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
        return c.body(file.content);
      }
      return c.json({ appId, format, label: mod.EXPORT_FORMATS[format]!.label, source: src.source, revision: src.revision, version: out.version, notes: out.notes, files: out.files });
    } catch (e) {
      const err = e as Error & { code?: string };
      const status = err.code === 'unavailable' ? 503 : err.code === 'emit' ? 422 : errorStatus(err.code);
      return c.json({ error: err.message, code: err.code ?? 'export-error' }, status as 400);
    }
  });

  app.get('/api/design-harness/contracts/:appId/:revision', async (c) => {
    const denied = guard(c); if (denied) return denied;
    try {
      return c.json(await designContractDetail(options.root, options.storeRoot, c.req.param('appId'), c.req.param('revision')));
    } catch (e) {
      const err = e as Error & { code?: string };
      return c.json({ error: err.message, code: err.code ?? 'contract-error' }, errorStatus(err.code) as 400);
    }
  });

  // 起草：只写平台数据目录，不激活；expectedRevision 必须显式给出（null = 当前还没有生效版本）。
  app.post('/api/design-harness/contracts/:appId/draft', async (c) => {
    const denied = guard(c); if (denied) return denied;
    const data = await body(c);
    if (!('expectedRevision' in data)) return c.json({ error: '必须带 expectedRevision（当前生效版本，或 null）', code: 'input' }, 400);
    const want = expected(data.expectedRevision);
    if (want === undefined) return c.json({ error: 'expectedRevision 必须是 r0001 形式或 null', code: 'input' }, 400);
    try {
      const mod = await loadRevisionsModule(options.root);
      const result = mod.draftFromCurrent({ repoRoot: options.root, storeRoot: options.storeRoot, appId: c.req.param('appId'), expectedRevision: want });
      drafted(c.req.param('appId'), result.revision);
      return c.json({ ok: true, ...result });
    } catch (e) {
      const err = e as Error & { code?: string };
      return c.json({ error: err.message, code: err.code ?? 'contract-error' }, errorStatus(err.code) as 400);
    }
  });

  // 批准生效 / 回退：人必须填批准人；reason 由 lib 决定是否必填。冲突返回 409，不做静默覆盖。
  const switchRoute = (action: 'activate' | 'rollback') => async (c: Context) => {
    const denied = guard(c); if (denied) return denied;
    const data = await body(c);
    const approvedBy = text(data.approvedBy);
    if (!approvedBy) return c.json({ error: '必须填谁批准了这次' + (action === 'activate' ? '生效' : '回退'), code: 'input' }, 400);
    if (!('expectedRevision' in data)) return c.json({ error: '必须带 expectedRevision（当前生效版本，或 null）', code: 'input' }, 400);
    const want = expected(data.expectedRevision);
    if (want === undefined) return c.json({ error: 'expectedRevision 必须是 r0001 形式或 null', code: 'input' }, 400);
    const appId = c.req.param('appId');
    const reason = text(data.reason);
    try {
      const mod = await loadRevisionsModule(options.root);
      const result = action === 'activate'
        ? mod.activateRevisionChecked({ repoRoot: options.root, storeRoot: options.storeRoot, appId, revision: text(data.revision), expectedRevision: want, approvedBy, reason })
        : mod.rollbackRevisionChecked({ repoRoot: options.root, storeRoot: options.storeRoot, appId, targetRevision: text(data.targetRevision), expectedRevision: want, approvedBy, reason });
      // 生效版本变了：顺带告诉页面仓库里的基线还绑不绑得上（绑不上页面会自动开会话去重新绑定）
      return c.json({ ok: true, ...result, baselineRebind: await baselineRebindOf(options.root, options.storeRoot, String(appId)) });
    } catch (e) {
      const err = e as Error & { code?: string };
      return c.json({ error: err.message, code: err.code ?? 'contract-error' }, errorStatus(err.code) as 400);
    }
  };
  // 编辑：在某一版的 DESIGN.md 上改完存成草稿（source=edited）。过校验才存；legacy-source 应用的编辑稿只是目标，不能直接生效。
  app.post('/api/design-harness/contracts/:appId/edit', async (c) => {
    const denied = guard(c); if (denied) return denied;
    const data = await body(c);
    if (!('expectedRevision' in data)) return c.json({ error: '必须带 expectedRevision（当前生效版本，或 null）', code: 'input' }, 400);
    const want = expected(data.expectedRevision);
    if (want === undefined) return c.json({ error: 'expectedRevision 必须是 r0001 形式或 null', code: 'input' }, 400);
    if (typeof data.designMd !== 'string' || !data.designMd.trim()) return c.json({ error: 'DESIGN.md 不能是空的', code: 'input' }, 400);
    if (data.designMd.length > MAX_DESIGN_MD_CHARS) return c.json({ error: `DESIGN.md 太长（上限 ${MAX_DESIGN_MD_CHARS} 字）`, code: 'input' }, 400);
    const base = data.baseRevision === undefined || data.baseRevision === null ? null : expected(data.baseRevision);
    if (base === undefined) return c.json({ error: 'baseRevision 必须是 r0001 形式', code: 'input' }, 400);
    try {
      const mod = await loadRevisionsModule(options.root);
      if (!mod.draftFromText) throw Object.assign(new Error('当前源码树的 revision 表不支持编辑'), { code: 'input' });
      const result = mod.draftFromText({ repoRoot: options.root, storeRoot: options.storeRoot, appId: c.req.param('appId'), designMd: data.designMd, baseRevision: base, expectedRevision: want, sourceRefs: [base ? `设置页编辑（基于 ${base}）` : '设置页编辑'] });
      drafted(c.req.param('appId'), result.revision);
      return c.json({ ok: true, revision: result.revision, digest: result.digest });
    } catch (e) {
      const err = e as Error & { code?: string };
      return c.json({ error: err.message, code: err.code ?? 'contract-error' }, errorStatus(err.code) as 400);
    }
  });

  // 逐条接受：以生效版为底，只搬选中的差异，存成新草稿。
  app.post('/api/design-harness/contracts/:appId/accept', async (c) => {
    const denied = guard(c); if (denied) return denied;
    const data = await body(c);
    const want = expected(data.expectedRevision);
    if (!want) return c.json({ error: '必须带 expectedRevision（当前生效版本）', code: 'input' }, 400);
    const from = expected(data.fromRevision);
    if (!from) return c.json({ error: 'fromRevision 必须是 r0001 形式', code: 'input' }, 400);
    if (!Array.isArray(data.accept) || data.accept.some((p) => typeof p !== 'string') || data.accept.length > 500) return c.json({ error: 'accept 必须是差异路径数组', code: 'input' }, 400);
    try {
      const mod = await loadRevisionsModule(options.root);
      if (!mod.acceptRevisionChanges) throw Object.assign(new Error('当前源码树的 revision 表不支持逐条接受'), { code: 'input' });
      const result = mod.acceptRevisionChanges({ repoRoot: options.root, storeRoot: options.storeRoot, appId: c.req.param('appId'), fromRevision: from, accept: data.accept, body: data.body === true, expectedRevision: want });
      drafted(c.req.param('appId'), result.revision);
      return c.json({ ok: true, revision: result.revision, digest: result.digest });
    } catch (e) {
      const err = e as Error & { code?: string };
      return c.json({ error: err.message, code: err.code ?? 'contract-error' }, errorStatus(err.code) as 400);
    }
  });

  // 参考别处起草目标稿：公开网址（无头浏览器读页面样式）或仓库里另一个应用的现有 token；只覆盖生效版已有的同名 token。
  // 同一时间只读一个网址；网址只收公网 http(s)，内网 / 本机地址由库里的 hostGuard 拦（含跳转与子请求）。
  app.post('/api/design-harness/contracts/:appId/reference', async (c) => {
    const denied = guard(c); if (denied) return denied;
    const data = await body(c);
    const want = expected(data.expectedRevision);
    if (!want) return c.json({ error: '必须带 expectedRevision（当前生效版本）', code: 'input' }, 400);
    const appId = c.req.param('appId');
    const fromApp = text(data.fromApp);
    const rawUrl = text(data.url);
    if (!fromApp === !rawUrl) return c.json({ error: '参考网址和参考应用二选一', code: 'input' }, 400);
    if (fromApp && fromApp === appId) return c.json({ error: '不能参考自己', code: 'input' }, 400);
    if (rawUrl && referenceBusy) return c.json({ error: '正在读取另一个参考网址，等它结束再试', code: 'busy' }, 423);
    try {
      const ref = await loadReferenceModule(options.root);
      const base = ref.activeBase({ storeRoot: options.storeRoot, appId });
      if (base.revision !== want) return c.json({ error: `生效版本已变化（期望 ${want}，实际 ${base.revision}），刷新后再试`, code: 'conflict' }, 409);
      let proposal: { changes: ReferenceChange[]; notes: string[] };
      let sourceRef: string;
      if (rawUrl) {
        const url = ref.checkReferenceUrl(rawUrl);
        referenceBusy = true;
        let captured: Record<string, unknown> & { finalUrl?: string; blockedHosts?: string[] };
        try { captured = options.capture ? await options.capture(url) : await ref.captureReference({ url }); } finally { referenceBusy = false; }
        proposal = ref.proposeFromPage(captured, base.tokens);
        if (captured.blockedHosts?.length) proposal.notes.push(`页面里有 ${captured.blockedHosts.length} 个内网 / 本机地址的请求被拦截，没读进来`);
        sourceRef = `参考网址 ${captured.finalUrl && captured.finalUrl !== url ? `${url} → ${captured.finalUrl}` : url}`;
      } else {
        proposal = ref.proposeFromApp({ repoRoot: options.root, fromAppId: fromApp!, baseTokens: base.tokens });
        sourceRef = `参考应用 ${fromApp}`;
      }
      if (!proposal.changes.length) return c.json({ error: proposal.notes.join('；') || '没有可存的改动', code: 'input', notes: proposal.notes }, 400);
      const result = ref.draftFromReference({ repoRoot: options.root, storeRoot: options.storeRoot, appId, base, changes: proposal.changes, sourceRef, expectedRevision: want });
      drafted(appId, result.revision);
      return c.json({ ok: true, revision: result.revision, digest: result.digest, changes: proposal.changes, notes: proposal.notes });
    } catch (e) {
      const err = e as Error & { code?: string };
      return c.json({ error: err.message, code: err.code ?? 'contract-error' }, errorStatus(err.code) as 400);
    }
  });

  app.post('/api/design-harness/contracts/:appId/activate', switchRoute('activate'));
  app.post('/api/design-harness/contracts/:appId/rollback', switchRoute('rollback'));
}
