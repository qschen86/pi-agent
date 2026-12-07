import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Context, Hono } from 'hono';
import { resolveRepoRoot } from './repo-root.js';
import type { DesignDriftSummary } from '@pi-agent/runtime-sessions';

export const DESIGN_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
// Stable IDs, fixed paths: this endpoint is not a general filesystem browser.
// IDs 0..26 are kept stable for existing links and tests; newly surfaced assets append after 26.
export const DESIGN_FILES = [
  ['入口说明','docs/design/README.md'], ['五条设计原则','docs/design/ui-principles.md'],
  ['人工检查项','docs/design/platform-baseline.md'], ['全局导航','docs/design/patterns/global-navigation.md'],
  ['页内标签','docs/design/patterns/in-page-tabs.md'], ['输入弹层','docs/design/patterns/input-sheet.md'],
  ['会话消息与折叠','docs/design/patterns/message-and-collapse.md'], ['主样式表','apps/web/public/styles.css'],
  ['主应用风格说明','apps/web/.design/design-system.md'], ['主应用变量快照','apps/web/.design/design-tokens.css'],
  ['历史问题基线','apps/web/.design/ratchet-baseline.json'], ['界面打磨流程','skills/platform/ui-design-refinement/SKILL.md'],
  ['变量同步工具','skills/platform/ui-design-refinement/scripts/style.mjs'], ['棘轮检查工具','scripts/design-ratchet.mjs'],
  ['规则复核工具','scripts/design-review.mjs'], ['文档检查','scripts/test/design-docs.test.mjs'],
  ['检查调度','scripts/test-plan.mjs'], ['后台 UI 评审','apps/web/src/self-heal/ui-review.ts'],
  ['界面裁定与升格机制','docs/requirements/self-heal/ui-rulings.md'], ['错题本实际样式','apps/wrong-book/styles.css'],
  ['错题本风格说明','apps/wrong-book/.design/design-system.md'], ['继承一致性门禁','scripts/test/design-ratchet.test.mjs'],
  ['对比度检查','scripts/test/design-contrast.test.mjs'], ['存量迁移工具','scripts/design-migrate.mjs'],
  ['变更日志','docs/design/CHANGELOG.md'],
  ['组件目录','docs/design/components/README.md'], ['标准页面','docs/design/standard-pages.md'],
  // 27+: 组件目录四类明细、深度体检参考、统一应用注册表、其余子应用设计资产
  ['控件组件目录','docs/design/components/controls.md'], ['容器与列表组件','docs/design/components/surfaces.md'],
  ['导航类组件','docs/design/components/navigation.md'], ['反馈与状态组件','docs/design/components/feedback.md'],
  ['深度体检流程','skills/platform/ui-design-refinement/references/deep-inspection.md'],
  ['应用注册表','skills/platform/ui-design-refinement/targets.json'],
  ['错题本变量快照','apps/wrong-book/.design/design-tokens.css'],
  ['家庭保单风格说明','apps/policy-book/.design/design-system.md'], ['家庭保单变量快照','apps/policy-book/.design/design-tokens.css'], ['家庭保单实际样式','apps/policy-book/styles.css'],
  ['心愿挑战岛风格说明','apps/challenge-island/.design/design-system.md'], ['心愿挑战岛变量快照','apps/challenge-island/.design/design-tokens.css'], ['心愿挑战岛实际样式','apps/challenge-island/styles.css'],
  ['夜市套圈摊风格说明','apps/ring-toss/.design/design-system.md'], ['夜市套圈摊变量快照','apps/ring-toss/.design/design-tokens.css'], ['夜市套圈摊实际样式','apps/ring-toss/styles.css'],
  ['句子侦探社风格说明','apps/word-detective/.design/design-system.md'], ['句子侦探社变量快照','apps/word-detective/.design/design-tokens.css'], ['句子侦探社实际样式','apps/word-detective/styles.css'],
  ['算术宠物进化岛风格说明','apps/pet-math-game/.design/design-system.md'], ['算术宠物进化岛变量快照','apps/pet-math-game/.design/design-tokens.css'], ['算术宠物进化岛实际样式','apps/pet-math-game/styles.css'],
  ['股票策略风格说明','apps/position-guard/.design/design-system.md'], ['股票策略变量快照','apps/position-guard/.design/design-tokens.css'], ['股票策略实际样式','apps/position-guard/styles.css'],
] as const;

const MAX_BYTES = 2 * 1024 * 1024;
const SHARED_TOKENS = new Set([
  '--ok', '--ok-soft', '--bad', '--bad-soft', '--warn', '--warn-soft',
  '--fs-sm', '--fs-base', '--fs-h2', '--fs-h1',
  '--sp-1', '--sp-2', '--sp-3', '--sp-4', '--sp-5', '--sp-6',
  '--z-content', '--z-nav', '--z-popover', '--z-modal', '--z-immersive',
  '--touch', '--ctl-h', '--ctl-h-sm'
]);
const DEPRECATED_TOKENS: Record<string, string> = {
  '--fs-md': '--fs-sm 或 --fs-base',
  '--fs-lg': '--fs-base 或 --fs-h2',
  '--r-ctl': '--r-sm 或 --r-md',
  '--r-lg': '--r-md 或 --r-xl',
  '--radius': '--r-sm 或 --r-md',
  '--z-float': '--z-content 或 --z-nav',
  '--z-overlay': '--z-popover 或 --z-modal',
  '--z-backdrop': '--z-modal',
  '--line': '--border',
};
const COMPONENT_FAMILIES = [
  ['controls', '控件', 'docs/design/components/controls.md'],
  ['surfaces', '容器与列表', 'docs/design/components/surfaces.md'],
  ['navigation', '导航', 'docs/design/components/navigation.md'],
  ['feedback', '反馈与状态', 'docs/design/components/feedback.md'],
] as const;

async function safeText(root: string, path: string) {
  const base = await realpath(root), file = await realpath(join(base, path));
  const rel = relative(base, file);
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) throw new Error('outside-root');
  if ((await stat(file)).size > MAX_BYTES) throw new Error('too-large');
  return { content: await readFile(file, 'utf8'), modifiedAt: (await stat(file)).mtime.toISOString() };
}

export async function readDesignFile(id: string, root = DESIGN_ROOT) {
  if (!/^(0|[1-9]\d?)$/.test(id)) return null;
  const row = DESIGN_FILES[Number(id)];
  if (!row) return null;
  try {
    const data = await safeText(root, row[1]);
    return { id, name: row[0], path: row[1], ...data, sha256: createHash('sha256').update(data.content).digest('hex') };
  } catch { return null; }
}

/** 提取 CSS 中的浅色与夜间 :root 自定义属性，供前端可视化色卡 / 字号 / 圆角 / 层级画廊使用。 */
export function parseTokenCss(rawCss: string): { light: Record<string, string>; dark: Record<string, string> } {
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const light: Record<string, string> = {};
  const dark: Record<string, string> = {};
  const parseDecls = (body: string, out: Record<string, string>) => {
    for (const m of body.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g)) {
      out[m[1]!] = m[2]!.trim().replace(/\s+/g, ' ');
    }
  };
  const scan = (src: string, inDarkMedia = false) => {
    let i = 0;
    while (i < src.length) {
      const open = src.indexOf('{', i);
      if (open < 0) break;
      const selector = src.slice(i, open).trim();
      let depth = 1, j = open + 1;
      while (j < src.length && depth > 0) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') depth--;
        j++;
      }
      const body = src.slice(open + 1, j - 1);
      i = j;
      if (selector.startsWith('@media')) {
        scan(body, inDarkMedia || /prefers-color-scheme\s*:\s*dark/i.test(selector));
        continue;
      }
      if (selector.startsWith('@')) continue;
      for (const s of selector.split(',').map(x => x.trim())) {
        if (/^:root(?:\[data-theme\s*=\s*["']?dark["']?\]|\.dark)$/.test(s) || (inDarkMedia && /^:root\b/.test(s) && !/data-theme\s*=\s*["']?light/.test(s))) {
          parseDecls(body, dark);
        } else if (s === ':root' || s === ':root[data-theme="light"]' || s === ":root[data-theme='light']") {
          if (!inDarkMedia) parseDecls(body, light);
        }
      }
    }
  };
  scan(css, false);
  return { light, dark };
}

function parseComponentTable(md: string) {
  const rows = md.split('\n').filter(l => /^\|/.test(l) && !/^\|\s*-+/.test(l) && !/^\|\s*组件\s*\|/.test(l));
  return rows.map(row => {
    const cells = row.split('|').slice(1, -1).map(c => c.trim());
    if (cells.length < 5) return null;
    return { name: cells[0]!, selector: cells[1]!, usage: cells[2]!, level: cells[3]!, example: cells[4]! };
  }).filter((x): x is NonNullable<typeof x> => x !== null);
}

const fileIdOf = (path: string): string | null => {
  const i = DESIGN_FILES.findIndex(([, p]) => p === path);
  return i < 0 ? null : String(i);
};

export interface DesignBrandAsset {
  id: string;
  name: string;
  kind: 'logo' | 'icon' | 'runtime';
  src: string;
  filePath: string;
  surface: 'light' | 'dark' | 'auto';
  maskable?: boolean;
  usage: string;
}

export type TokenTier = 'core' | 'recipe' | 'deprecated' | 'internal';

export interface DesignAppAsset {
  appId: string;
  name: string;
  workspace: string;
  primaryCss: string;
  tier: string;
  themes: string[];
  tagline: string;
  systemFileId: string | null;
  tokensFileId: string | null;
  cssFileId: string | null;
  tokens: { light: Record<string, string>; dark: Record<string, string> };
  tokenMeta: Record<string, { role: 'platform' | 'inherited' | 'overridden' | 'custom'; tier: TokenTier; platformValue?: string; deprecatedReplace?: string }>;
  counts: { light: number; dark: number; inherited: number; overridden: number; custom: number; tiers?: { core: number; recipe: number; deprecated: number; internal: number } };
  brandAssets?: DesignBrandAsset[];
}

const RECIPE_TOKEN_RE = /^--(?:heji-|glass-|dock-hi)/;
const INTERNAL_TOKEN_RE = /^--(?:android-|safe-area-|kb-|bottomnav-|system-bar-|rt-|list-|deploy-|artifact-|ctx-|conn-|turn-|note-|room-|rail-w|page-w|page-subtabs|sheet-)/;

function classifyTokenTier(name: string, isMain: boolean): TokenTier {
  if (name in DEPRECATED_TOKENS) return 'deprecated';
  if (isMain && RECIPE_TOKEN_RE.test(name)) return 'recipe';
  if (INTERNAL_TOKEN_RE.test(name)) return 'internal';
  return 'core';
}

async function fileExistsInRoot(root: string, relPath: string): Promise<boolean> {
  try {
    const base = await realpath(root), file = await realpath(join(base, relPath));
    const rel = relative(base, file);
    if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return false;
    return (await stat(file)).isFile();
  } catch { return false; }
}

const HEJI_BRAND_SPECS: Array<Omit<DesignBrandAsset, 'src'> & { src: string }> = [
  { id: 'heji-logo-light', name: '合己主标 · 浅色底', kind: 'logo', src: '/icons/heji-logo-light.png', filePath: 'apps/web/public/icons/heji-logo-light.png', surface: 'light', usage: '浅色界面与浅底页面使用（类名 .rt-heji-logo-light，最小高度 28px）' },
  { id: 'heji-logo-dark', name: '合己主标 · 夜间底', kind: 'logo', src: '/icons/heji-logo-dark.png', filePath: 'apps/web/public/icons/heji-logo-dark.png', surface: 'dark', usage: '深色界面与深底页面使用（类名 .rt-heji-logo-dark，最小高度 28px）' },
  { id: 'app-icon', name: 'App Icon · 主图标', kind: 'icon', src: '/icons/app-icon.svg', filePath: 'apps/web/public/icons/app-icon.svg', surface: 'auto', usage: '桌面与 PWA 标准应用图标（矢量源）' },
  { id: 'app-icon-mark', name: 'App Icon · 纯图形标', kind: 'icon', src: '/icons/app-icon-mark.svg', filePath: 'apps/web/public/icons/app-icon-mark.svg', surface: 'auto', usage: '无外框纯图形标志，用于小尺寸徽章或嵌入容器' },
  { id: 'app-icon-maskable', name: 'App Icon · 可裁切版', kind: 'icon', src: '/icons/app-icon-maskable.svg', filePath: 'apps/web/public/icons/app-icon-maskable.svg', surface: 'auto', maskable: true, usage: 'Android / PWA 自适应图标，核心图形保持在 80% 安全圆内' },
  { id: 'favicon', name: 'Favicon', kind: 'icon', src: '/favicon.svg', filePath: 'apps/web/public/favicon.svg', surface: 'auto', usage: '浏览器标签页矢量图标' },
  { id: 'apple-touch-icon', name: 'iOS 主屏图标', kind: 'icon', src: '/apple-touch-icon.png', filePath: 'apps/web/public/apple-touch-icon.png', surface: 'auto', usage: 'iOS / iPadOS 添加到主屏幕（180×180）' },
];

async function loadHejiBrandAssets(root: string): Promise<DesignBrandAsset[]> {
  const out: DesignBrandAsset[] = [];
  for (const spec of HEJI_BRAND_SPECS) {
    if (await fileExistsInRoot(root, spec.filePath)) out.push({ ...spec });
  }
  try {
    const logosDir = join(root, 'apps/web/public/logos');
    const entries = (await readdir(logosDir)).filter(f => f.endsWith('.svg')).sort();
    for (const file of entries) {
      const filePath = `apps/web/public/logos/${file}`;
      if (!(await fileExistsInRoot(root, filePath))) continue;
      const slug = file.replace(/\.svg$/i, '');
      out.push({
        id: `runtime-${slug}`,
        name: slug,
        kind: 'runtime',
        src: `/logos/${file}`,
        filePath,
        surface: 'auto',
        usage: '第三方模型 / 运行时识别图标',
      });
    }
  } catch { /* 无第三方图标目录时忽略 */ }
  return out;
}

export interface DesignComponentFamily {
  id: string;
  title: string;
  fileId: string | null;
  path: string;
  items: Array<{ name: string; selector: string; usage: string; level: string; example: string }>;
}

async function loadDesignAssets(root: string): Promise<{ apps: DesignAppAsset[]; components: DesignComponentFamily[] }> {
  const apps: DesignAppAsset[] = [];
  let targets: Array<{ appId: string; name: string; workspace: string; primaryCss?: string; tier?: string; themes?: string[] }> = [];
  try {
    const raw = await safeText(root, 'skills/platform/ui-design-refinement/targets.json');
    targets = JSON.parse(raw.content).targets ?? [];
  } catch { targets = []; }

  // 先提取主界面共享 token 值，用来标注子应用每个共享变量是「沿用平台」还是「本应用覆盖」。
  let platformTokens: Record<string, string> = {};
  const heji = targets.find(t => t.appId === 'heji-web');
  if (heji) {
    try {
      const snap = await safeText(root, `${heji.workspace}/.design/design-tokens.css`);
      platformTokens = parseTokenCss(snap.content).light;
    } catch { platformTokens = {}; }
  }

  for (const t of targets) {
    const tokensPath = `${t.workspace}/.design/design-tokens.css`;
    const systemPath = `${t.workspace}/.design/design-system.md`;
    const primaryCss = t.primaryCss ?? `${t.workspace}/styles.css`;
    let tokens = { light: {} as Record<string, string>, dark: {} as Record<string, string> };
    try {
      tokens = parseTokenCss((await safeText(root, tokensPath)).content);
    } catch {
      try { tokens = parseTokenCss((await safeText(root, primaryCss)).content); } catch { /* 暂无样式 */ }
    }
    let tagline = '';
    try {
      const md = (await safeText(root, systemPath)).content;
      tagline = /^-\s+\*\*一句话气质\*\*[：:]\s*(.+)$/m.exec(md)?.[1]?.trim() ?? '';
    } catch { tagline = ''; }

    const isMain = t.appId === 'heji-web';
    const tokenMeta: DesignAppAsset['tokenMeta'] = {};
    let inherited = 0, overridden = 0, custom = 0;
    const tiers = { core: 0, recipe: 0, deprecated: 0, internal: 0 };
    const allKeys = new Set([...Object.keys(tokens.light), ...Object.keys(tokens.dark)]);
    for (const k of allKeys) {
      const v = tokens.light[k];
      const tier = classifyTokenTier(k, isMain);
      const dep = DEPRECATED_TOKENS[k];
      if (k in tokens.light) tiers[tier]++;
      if (isMain) {
        tokenMeta[k] = { role: SHARED_TOKENS.has(k) ? 'platform' : 'custom', tier, ...(dep ? { deprecatedReplace: dep } : {}) };
        if (k in tokens.light) { if (SHARED_TOKENS.has(k)) inherited++; else custom++; }
      } else if (SHARED_TOKENS.has(k) && k in platformTokens && v !== undefined) {
        if (platformTokens[k] === v) {
          tokenMeta[k] = { role: 'inherited', tier, platformValue: platformTokens[k], ...(dep ? { deprecatedReplace: dep } : {}) };
          inherited++;
        } else {
          tokenMeta[k] = { role: 'overridden', tier, platformValue: platformTokens[k], ...(dep ? { deprecatedReplace: dep } : {}) };
          overridden++;
        }
      } else {
        tokenMeta[k] = { role: 'custom', tier, ...(dep ? { deprecatedReplace: dep } : {}) };
        if (k in tokens.light) custom++;
      }
    }
    const brandAssets = isMain ? await loadHejiBrandAssets(root) : undefined;
    apps.push({
      appId: t.appId,
      name: t.name,
      workspace: t.workspace,
      primaryCss,
      tier: t.tier ?? 'optional',
      themes: Array.isArray(t.themes) && t.themes.length ? t.themes : ['light'],
      tagline,
      systemFileId: fileIdOf(systemPath),
      tokensFileId: fileIdOf(tokensPath),
      cssFileId: fileIdOf(primaryCss),
      tokens,
      tokenMeta,
      counts: { light: Object.keys(tokens.light).length, dark: Object.keys(tokens.dark).length, inherited, overridden, custom, tiers },
      ...(brandAssets && brandAssets.length ? { brandAssets } : {}),
    });
  }

  const components: DesignComponentFamily[] = [];
  for (const [id, title, path] of COMPONENT_FAMILIES) {
    try {
      const md = (await safeText(root, path)).content;
      components.push({ id, title, fileId: fileIdOf(path), path, items: parseComponentTable(md) });
    } catch { /* 不可用跳过 */ }
  }
  return { apps, components };
}

type ChangelogModule = { parseChangelog(text: string): { version: string; date: string; title: string; files: string[]; why: string; source: string }[]; currentVersion(text: string): string | null };
async function tool<T>(root: string, path: string): Promise<T> {
  await safeText(root, path); // Reject symlinks escaping the serving source tree.
  return import(pathToFileURL(join(root, path)).href) as Promise<T>;
}

export async function designSnapshot(root = DESIGN_ROOT, now = new Date(), drift: DesignDriftSummary | null = null) {
  const files = await Promise.all(DESIGN_FILES.map(async ([name, path], i) => {
    try { const { modifiedAt } = await safeText(root, path); return { id: String(i), name, path, available: true, modifiedAt }; }
    catch { return { id: String(i), name, path, available: false, modifiedAt: null }; }
  }));
  const changelog = await (async () => {
    try {
      const m = await tool<ChangelogModule>(root, 'scripts/design-changelog.mjs');
      const { content } = await safeText(root, 'docs/design/CHANGELOG.md');
      const entries = m.parseChangelog(content).slice(0, 100).map(e => ({
        ...e, files: e.files.map(path => { const id = DESIGN_FILES.findIndex(([, p]) => p === path); return { path, id: id < 0 ? null : String(id), name: id < 0 ? null : DESIGN_FILES[id][0] }; }),
      }));
      return { status: entries.length ? 'ok' : 'unavailable', version: m.currentVersion(content), entries };
    } catch { return { status: 'unavailable', version: null, entries: [] }; }
  })();
  const assets = await loadDesignAssets(root);
  return { generatedAt: now.toISOString(), source: 'serving-source', workspace: resolveRepoRoot(root), files, changelog, drift, assets };
}

export function mountDesignHarness(app: Hono, allowed: (c: Context)=>boolean, root = DESIGN_ROOT, drift?: () => Promise<DesignDriftSummary | null>) {
  const guard = (c: Context) => {
    c.header('Cache-Control', 'private, no-store');
    return allowed(c) ? null : c.json({ error: '需要平台控制权限才能查看设计规范与源码', code: 'RT_FORBIDDEN' }, 403);
  };
  let cached: Awaited<ReturnType<typeof designSnapshot>> | undefined;
  let pending: Promise<Awaited<ReturnType<typeof designSnapshot>>> | undefined;
  app.get('/api/design-harness', async c => {
    const denied = guard(c); if (denied) return denied;
    if (!cached || Date.now()-Date.parse(cached.generatedAt) > 10_000) {
      pending ??= (async () => { let stats: DesignDriftSummary | null = null; try { stats = (await drift?.()) ?? null; } catch { stats = null; } return designSnapshot(root, new Date(), stats); })().then(v => cached=v).finally(()=>{pending=undefined;});
      await pending;
    }
    return c.json(cached!);
  });
  app.get('/api/design-harness/files/:id', async c => {
    const denied = guard(c); if (denied) return denied;
    const file = await readDesignFile(c.req.param('id'), root);
    return file ? c.json(file) : c.json({ error: '该文件当前不可用', code: 'NOT_FOUND' }, 404);
  });
}
