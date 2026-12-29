#!/usr/bin/env node
/**
 * 宿主自动界面证据（改前 / 改后截图 + Markdown 对照表）。
 * 与 R1 规则共用 scripts/lib/ui-change.mjs 的改动认定口径；按应用登记表（targets.json）启动/复用预览，
 * 在 base（本分支与 main 的 merge-base，临时 worktree 检出）与当前版本各渲染一次：
 * 手机浅色 375、手机夜间 375、桌面 1280，PNG 落到 .pi-evidence/<session-id>/，并生成每行两张图的对照表。
 * dev server 起不来或页面需登录态时走 fallback：把改动文件的 diff 片段渲染成对照图，并写明「已用 fallback 证据，请勿重试启动预览」。
 * 平台自有脚本：在 packages/pi-runtime/src/screenshot-policy.mjs 的 PLATFORM_CAPTURE_ALLOW 里放行。
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { GLOBAL_SAMPLE_ROUTES, VERSIONED_HTML, mainRoutes, planPolishTargets, readAt, traceMainSourceRoutes, versionOnlyHtmlChange } from './design-polish-targets.mjs';
import { appDirOf, frontendFilesOf, isOnlyAssetVersionBump } from './lib/ui-change.mjs';
import { parseCommitPaths, parsePorcelainZ, unionChangedFiles } from './lib/workspace-changes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const HOST_ROOT = join(HERE, '..');
export const EVIDENCE_DIRNAME = '.pi-evidence';
export const PREVIEW_ENV = 'PI_PREVIEW_URL';
export const FALLBACK_NOTICE = '已用 fallback 证据，请勿重试启动预览';
export const HOST_TABLE_NOTE = '宿主已注入证据表时，最终回复必须原样保留该表的图片行（可加一两句说明），不得删图或改写成无图表格。';
export const HOST_EVIDENCE_LABEL = '界面改动截图证据';
export const VIEWPORTS = Object.freeze([
  Object.freeze({ id: 'mobile-light', label: '手机浅色 375', width: 375, height: 812, theme: 'light' }),
  Object.freeze({ id: 'mobile-dark', label: '手机夜间 375', width: 375, height: 812, theme: 'dark' }),
  Object.freeze({ id: 'desktop', label: '桌面 1280', width: 1280, height: 800, theme: 'light' }),
]);
const ROUTE_PLAN_TIMEOUT_MS = 10_000;
const THEME_KEY = 'pi-agent.theme.v1';
const SAFE_GIT = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const RUN_ID_RE = /^ui-[0-9]{8}-[0-9]{4}-[a-z0-9]{4}$/;

export const safeSessionId = (id) => String(id ?? 'session').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'session';
export const evidenceDir = (root, sessionId) => join(root, EVIDENCE_DIRNAME, safeSessionId(sessionId));

function newRunId() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `ui-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}-${randomBytes(2).toString('hex')}`;
}

const WEB_SHELL_SLUGS = new Set(['styles', 'app', 'index', 'navigation', 'theme', 'keyboard', 'phone-subpage', 'app-back', 'router-stack', 'route-loader']);

function loadRegisteredTargets(root, hostRoot = HOST_ROOT) {
  const registries = [root, hostRoot].filter((dir, i, all) => dir && all.indexOf(dir) === i);
  const targets = [];
  const seen = new Set();
  for (const base of registries) {
    try {
      const registry = JSON.parse(readFileSync(join(base, 'skills/platform/ui-design-refinement/targets.json'), 'utf8'));
      if (!Array.isArray(registry.targets)) continue;
      for (const t of registry.targets) {
        if (!t?.appId || seen.has(t.appId)) continue;
        seen.add(t.appId);
        targets.push(t);
      }
    } catch { /* 该目录没有登记表 */ }
  }
  return targets;
}

const normalizeUiRel = (file) => {
  const rel = String(file ?? '').replace(/^\.\//, '');
  return rel.startsWith('public/') ? `apps/web/${rel}` : rel;
};

const isWebShellFile = (rel) => {
  const m = /^apps\/web\/public\/([^/]+)\.(?:js|css|html)$/i.exec(rel);
  return !!m && WEB_SHELL_SLUGS.has(m[1]);
};

async function loadEnumerateRoutes(root, hostRoot = HOST_ROOT) {
  for (const base of [hostRoot, root].filter((dir, i, all) => dir && all.indexOf(dir) === i)) {
    const file = join(base, 'skills/platform/ui-design-refinement/scripts/lib/page-probe.mjs');
    if (!existsSync(file)) continue;
    try {
      const mod = await import(pathToFileURL(file).href);
      if (typeof mod.enumerateRoutes === 'function') return mod.enumerateRoutes;
    } catch { /* 退回静态路由表 */ }
  }
  return undefined;
}

export function evidenceUrl(previewUrl, appId, route) {
  if (!previewUrl) return undefined;
  if (!route || route === '/') return previewUrl;
  if (appId === 'heji-web') return `${previewUrl.replace(/#.*$/, '')}#${route.startsWith('/') ? route : `/${route}`}`;
  try { return new URL(route, previewUrl).href; } catch { return previewUrl; }
}

/**
 * 由本轮全部改动文件按纯源码反向引用链选出真正要截图的应用与具体路由：
 * - 先排除非视觉文件（i18n*.js / sw.js）与仅更新 ?v= 哈希的 index.html；
 * - 主应用按 index.html（route-modules / script / link）+ app.js 视图挂载 + 跨文件符号/CSS 选择器反向引用链定位具体路由，
 *   彻底去掉 GLOBAL_SAMPLE_ROUTES[0]（/rt）抽样盲兜底；
 * - 追到头未挂载到任何页面返回 { status: 'none', unmounted: true }；
 * - 影响全站公共壳或无法静态落到单一页面返回 { status: 'none', unmounted: false, needsPreview: true }，不强行截无关页。
 */
export async function resolveEvidencePlan({ root, files = [], hostRoot = HOST_ROOT, baseRef, target: explicitTarget } = {}) {
  let uiFiles = uiFilesOf(files).map(normalizeUiRel);
  if (!uiFiles.length) return { status: 'none', unmounted: true, files: [] };
  if (explicitTarget) {
    return {
      status: 'ok',
      target: explicitTarget,
      appId: explicitTarget.appId ?? uiFiles[0]?.match(/^apps\/([^/]+)/)?.[1] ?? 'custom',
      files: uiFiles,
      route: explicitTarget.start?.readyPath ?? '/',
    };
  }
  if (uiFiles.includes(VERSIONED_HTML)) {
    const base = baseRevision(root, baseRef);
    if (base && versionOnlyHtmlChange(readAt(root, base, VERSIONED_HTML), readAt(root, 'WORKTREE', VERSIONED_HTML))) {
      uiFiles = uiFiles.filter((f) => f !== VERSIONED_HTML);
      if (!uiFiles.length) {
        return { status: 'none', unmounted: true, appId: 'heji-web', files: [], reason: '入口页仅更新资源版本号，无界面视觉改动' };
      }
    }
  }
  const targets = loadRegisteredTargets(root, hostRoot);
  const webTarget = targets.find((t) => t.appId === 'heji-web' || t.workspace === 'apps/web');
  const buckets = new Map();
  const addBucket = (appId, target, file) => {
    const cur = buckets.get(appId) ?? { appId, target, files: [] };
    if (!cur.files.includes(file)) cur.files.push(file);
    buckets.set(appId, cur);
  };
  for (const rel of uiFiles) {
    const hit = targets.find((t) => typeof t.workspace === 'string' && (rel === t.workspace || rel.startsWith(`${t.workspace}/`)));
    if (hit) { addBucket(hit.appId, hit, rel); continue; }
    const dir = appDirOf(rel);
    const appId = dir ? dir.slice('apps/'.length) : 'custom';
    addBucket(appId, undefined, rel);
  }
  const webBucket = buckets.get('heji-web');
  const otherBuckets = [...buckets.values()].filter((b) => b.appId !== 'heji-web');
  const enumerateRoutes = await loadEnumerateRoutes(root, hostRoot);

  let webTrace;
  let webSpecificFiles = [];
  let webGlobalOrUnmappable = [];
  let webUnmountedOrIgnored = [];
  if (webBucket) {
    const webDir = existsSync(join(root, 'apps/web/public/app.js'))
      ? join(root, 'apps/web/public')
      : (existsSync(join(hostRoot, 'apps/web/public/app.js')) ? join(hostRoot, 'apps/web/public') : join(root, 'apps/web/public'));
    const routes = enumerateRoutes ? enumerateRoutes(webDir) : [...GLOBAL_SAMPLE_ROUTES];
    webTrace = traceMainSourceRoutes({ root, changed: webBucket.files, routes, base: baseRef });
    webSpecificFiles = webTrace.files.filter((f) => f.kind === 'specific' && f.routes.length > 0);
    webGlobalOrUnmappable = webTrace.files.filter((f) => f.kind === 'global' || f.kind === 'unmappable');
    webUnmountedOrIgnored = webTrace.files.filter((f) => f.kind === 'unmounted' || f.kind === 'ignored');
  }

  let chosen;
  if (otherBuckets.length > 0) {
    const bestOther = [...otherBuckets].sort((a, b) => b.files.length - a.files.length)[0];
    if (!webBucket || webSpecificFiles.length === 0) {
      chosen = bestOther;
    } else {
      chosen = webSpecificFiles.length > bestOther.files.length ? webBucket : bestOther;
    }
  } else {
    chosen = webBucket;
  }

  if (!chosen) return { status: 'none', unmounted: true, files: [] };
  if (chosen.appId === 'heji-web') {
    if (webSpecificFiles.length > 0) {
      const score = new Map();
      for (const f of webSpecificFiles) {
        f.routes.forEach((r, idx) => {
          score.set(r, (score.get(r) ?? 0) + Math.max(1, 10 - idx));
        });
      }
      const tracedRoutes = [...score.entries()].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0])).map(([r]) => r);
      return {
        status: 'ok',
        target: chosen.target ?? webTarget,
        appId: 'heji-web',
        files: chosen.files,
        route: tracedRoutes[0],
        tracedRoutes,
      };
    }
    if (webGlobalOrUnmappable.length > 0) {
      return {
        status: 'none',
        unmounted: false,
        needsPreview: true,
        target: chosen.target ?? webTarget,
        appId: 'heji-web',
        files: chosen.files,
        reason: webGlobalOrUnmappable[0].reason || '改动的前端文件无法映射到具体页面，不强行截取无关默认页',
      };
    }
    return {
      status: 'none',
      unmounted: true,
      target: chosen.target ?? webTarget,
      appId: 'heji-web',
      files: chosen.files,
      reason: webUnmountedOrIgnored[0]?.reason || '改动的前端代码经源码反向引用链追踪未挂载到任何页面，无需截对照图',
    };
  }

  const wsDir = chosen.target?.workspace ?? `apps/${chosen.appId}`;
  const hasEntryHtml = existsSync(join(root, wsDir, 'index.html'));
  const subRoutes = {};
  if (enumerateRoutes && existsSync(join(root, wsDir))) {
    subRoutes[chosen.appId] = enumerateRoutes(join(root, wsDir));
  }
  const appPlan = planPolishTargets({ root, changed: chosen.files, routes: [], targets, subRoutes, maxRoutes: Number.MAX_SAFE_INTEGER, base: baseRef });
  const mappedRoute = appPlan.files.flatMap((f) => f.targets)[0]?.route;
  if (hasEntryHtml && !mappedRoute) {
    return {
      status: 'none',
      unmounted: true,
      target: chosen.target,
      appId: chosen.appId,
      files: chosen.files,
      reason: '改动的前端文件未被应用内任何 HTML 入口引用，无需截对照图',
    };
  }
  const route = mappedRoute ?? chosen.target?.start?.readyPath ?? '/';
  return { status: 'ok', target: chosen.target, appId: chosen.appId, files: chosen.files, route };
}

/** 路由解析包含同步的源码扫描，独立线程超时后终止，避免占住 Web 事件循环。 */
function resolveEvidencePlanInWorker(options, timeoutMs) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./lib/ui-evidence-plan-worker.mjs', import.meta.url), {
      workerData: options,
      execArgv: [],
    });
    const deadline = setTimeout(() => {
      reject(new Error(`截图路由分析超时（${timeoutMs}ms）`));
      void worker.terminate().catch(() => {});
    }, timeoutMs);
    worker.once('message', (plan) => {
      clearTimeout(deadline);
      resolve(plan);
    });
    worker.once('error', (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    worker.once('exit', (code) => {
      clearTimeout(deadline);
      reject(new Error(`截图路由分析线程未返回结果（退出码 ${code}）`));
    });
  });
}

/** 由全部改动文件找出目标应用登记项（排除纯非视觉文件及多应用时主应用公共壳文件干扰）。 */
export function resolveTarget(root, files, hostRoot = HOST_ROOT) {
  const uiFiles = uiFilesOf(files).map(normalizeUiRel);
  if (!uiFiles.length) return undefined;
  const targets = loadRegisteredTargets(root, hostRoot);
  const byApp = new Map();
  for (const rel of uiFiles) {
    const hit = targets.find((t) => typeof t.workspace === 'string' && (rel === t.workspace || rel.startsWith(`${t.workspace}/`)));
    if (!hit) continue;
    const cur = byApp.get(hit.appId) ?? { target: hit, files: [] };
    if (!cur.files.includes(rel)) cur.files.push(rel);
    byApp.set(hit.appId, cur);
  }
  if (!byApp.size) return undefined;
  if (byApp.size === 1) return [...byApp.values()][0].target;
  const web = byApp.get('heji-web');
  const others = [...byApp.entries()].filter(([id]) => id !== 'heji-web').map(([, v]) => v);
  if (others.length) {
    const bestOther = [...others].sort((a, b) => b.files.length - a.files.length)[0];
    if (!web) return bestOther.target;
    const specificWeb = web.files.filter((f) => !isWebShellFile(f) && mainRoutes(f, GLOBAL_SAMPLE_ROUTES).length > 0);
    if (!specificWeb.length || specificWeb.length <= bestOther.files.length) return bestOther.target;
  }
  return [...byApp.values()].sort((a, b) => b.files.length - a.files.length)[0].target;
}

export const uiFilesOf = (files) => frontendFilesOf(files ?? []);
export const isUiChange = (files, toolCalls = []) => {
  const ui = uiFilesOf(files);
  return ui.length > 0 && !isOnlyAssetVersionBump(ui, toolCalls);
};

export function tableFromRows(rows) {
  const header = rows[0] ?? ['维度', '改前', '改后'];
  const lines = [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`];
  for (const row of rows.slice(1)) lines.push(`| ${row.join(' | ')} |`);
  return lines.join('\n');
}

export function markdownTable(rows) {
  return tableFromRows([['维度', '改前', '改后'], ...rows]);
}

export function buildInjection({ table, previewUrl, mode = 'screenshots', files = [], reason, appId, route }) {
  const lines = [mode === 'fallback'
    ? `【宿主界面改动截图证据（fallback）】${FALLBACK_NOTICE}`
    : '【宿主界面改动截图证据（自动生成）】'];
  if (appId || (route && route !== '/')) lines.push(`目标页面：${appId ?? 'app'}${route ? ` · ${route}` : ''}`);
  if (previewUrl) lines.push(`本会话预览地址：${previewUrl}`);
  lines.push(`环境变量 ${PREVIEW_ENV}${previewUrl ? `=${previewUrl}` : ' 不可用'}；Agent 不再手工启动 dev server 或猜测端口。`);
  if (files.length) lines.push(`改动的前端文件：${files.slice(0, 8).join('、')}`);
  if (mode === 'fallback') lines.push(`${FALLBACK_NOTICE}${reason ? `（原因：${reason}）` : ''}。不要再次启动预览服务或重试同一预览地址，直接引用下面的对照表。`);
  else lines.push('宿主已自动渲染改前 / 改后截图并生成对照表，请直接引用。');
  lines.push(HOST_TABLE_NOTE);
  lines.push(table);
  return lines.join('\n');
}

export function hostEvidenceImageRefs(text) {
  return [...String(text ?? '').matchAll(/!?\[[^\]]*\]\(<?([^)\s]+\.(?:png|jpe?g|webp))>?\)/gi)].map((m) => m[1]);
}

const run = (cmd, args, opts = {}) => new Promise((resolvePromise) => {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('error', (e) => resolvePromise({ code: -1, out, err: String(e) }));
  child.on('close', (code) => resolvePromise({ code, out, err }));
});

const git = (root, args) => execFileSync('git', [...SAFE_GIT, '-C', root, ...args], {
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
});

/** 与 R1 相同口径的工作区改动：未提交路径 +（相对 base 的）本分支提交路径取并集。 */
export function workspaceChangedFiles(root, baseRef) {
  let dirty = [];
  try { dirty = parsePorcelainZ(git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])); } catch { /* 非 git 仓库 */ }
  let committed = [];
  const base = baseRevision(root, baseRef);
  if (base) {
    try {
      const head = git(root, ['rev-parse', 'HEAD']).trim();
      if (head && head !== base) committed = parseCommitPaths(git(root, ['log', '--first-parent', '--no-merges', '--name-only', '--pretty=format:', `${base}..${head}`]));
    } catch { /* 取不到提交 */ }
  }
  return unionChangedFiles(dirty, committed);
}

export function baseRevision(root, baseRef) {
  const candidates = baseRef ? [baseRef] : ['main', 'refs/heads/main', 'origin/main', 'master', 'refs/heads/master'];
  for (const ref of candidates) {
    try {
      const out = git(root, ['merge-base', 'HEAD', ref]).trim();
      if (/^[0-9a-f]{7,40}$/i.test(out)) return out;
    } catch { /* 试试下一个 */ }
  }
  return undefined;
}

export function prepareBaseWorktree(root, baseRef) {
  const base = baseRevision(root, baseRef);
  if (!base) throw new Error('找不到本分支与 main 的 merge-base');
  const dir = mkdtempSync(join(tmpdir(), 'ui-evidence-base-'));
  try {
    git(root, ['worktree', 'add', '--detach', dir, base]);
  } catch (error) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* 清理 */ }
    throw new Error(`检出 base 版本失败：${String(error.message ?? error).slice(0, 160)}`);
  }
  // 命令型 dev server 需要仓库根依赖：软链当前仓库的 node_modules（不复制、不改 base 内容）
  const nm = join(root, 'node_modules');
  const baseNm = join(dir, 'node_modules');
  if (existsSync(nm) && !existsSync(baseNm)) { try { symlinkSync(nm, baseNm, 'dir'); } catch { /* 可选 */ } }
  return {
    dir, base,
    cleanup: () => {
      try { git(root, ['worktree', 'remove', '--force', dir]); } catch { /* 已清理 */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录 */ }
    },
  };
}

const startTargetScript = (hostRoot) => join(hostRoot, 'skills/platform/ui-design-refinement/scripts/start-target.mjs');

/** 启动（复用）应用预览服务；返回 { url, runId, runsDir, hostRoot, appId, root } 或抛错。 */
export async function startPreview({ root, appId, hostRoot = HOST_ROOT, runsDir, target, runId = newRunId(), timeoutMs } = {}) {
  const dir = runsDir ?? process.env.UI_REFINE_RUNS_DIR ?? mkdtempSync(join(tmpdir(), 'ui-evidence-runs-'));
  const cmdArgs = [startTargetScript(hostRoot), '--app', appId, '--run', runId, '--cwd', root, '--runs-dir', dir];
  const r = timeoutMs ? await Promise.race([run(process.execPath, cmdArgs), new Promise((res) => setTimeout(() => res({ code: 124, out: '', err: '预览启动超时' }), timeoutMs).unref())]) : await run(process.execPath, cmdArgs);
  if (r.code !== 0) throw new Error(`预览起不来：${(r.err || r.out).trim().split('\n').slice(-2).join(' ').slice(0, 200)}`);
  let url;
  try { url = JSON.parse(r.out).url; } catch { throw new Error('预览启动输出无法解析'); }
  if (!url) throw new Error('预览启动输出缺少地址');
  return { url, runId, runsDir: dir, hostRoot, appId, root, target };
}

export async function stopPreview(preview) {
  if (!preview?.runId || !preview?.root) return;
  await run(process.execPath, [startTargetScript(preview.hostRoot ?? HOST_ROOT), '--stop', '--run', preview.runId, '--cwd', preview.root, '--runs-dir', preview.runsDir]);
}

async function previewAlive(url) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); return r.status < 500; } catch { return false; }
}

async function captureWithPlaywright({ url, outFile, viewport, theme, which }) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, colorScheme: theme, deviceScaleFactor: 1, serviceWorkers: 'block' });
    await context.addInitScript(([k, v]) => { try { localStorage.setItem(k, v); } catch { /* 无存储 */ } }, [THEME_KEY, theme]);
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: 'load', timeout: 20_000 });
    if (!response || !response.ok()) throw new Error(`页面 HTTP ${response?.status() ?? '无响应'}`);
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    if (await page.locator('input[type="password"]:visible').count()) throw new Error('页面需要登录态');
    await page.waitForTimeout(300);
    await page.screenshot({ path: outFile, fullPage: false });
    await context.close();
  } finally { await browser.close(); }
}

async function renderFallbackImages({ outDir, rows, workspace, viewports, reason }) {
  const rendered = [];
  const { chromium } = await import('playwright').catch(() => ({}));
  let browser;
  try { browser = chromium ? await chromium.launch({ headless: true }) : undefined; } catch { browser = undefined; }
  try {
    for (const vp of viewports) {
      for (const which of ['before', 'after']) {
        const file = join(outDir, `fallback-${vp.id}-${which}.png`);
        const snippets = rows.map((r) => `${r.file}\n${which === 'before' ? r.before : r.after}`).join('\n\n');
        const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:${vp.theme === 'dark' ? '#111' : '#fff'};color:${vp.theme === 'dark' ? '#eee' : '#111'};font:13px/1.45 ui-monospace,monospace"><div style="padding:12px"><div style="font-weight:700;margin-bottom:8px">${which === 'before' ? '改前' : '改后'}（fallback：${reason ?? '预览不可用'}）</div><pre style="white-space:pre-wrap;word-break:break-all">${snippets.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</pre></div></body>`;
        let wrote = false;
        if (browser) {
          try {
            const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
            await page.setContent(html, { waitUntil: 'load' });
            await page.screenshot({ path: file });
            await page.close();
            wrote = true;
          } catch { /* 用占位图 */ }
        }
        if (!wrote) writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
        rendered.push({ file, rel: relative(workspace, file).split('\\').join('/'), viewport: vp.id, which });
      }
    }
  } finally { try { await browser?.close(); } catch { /* 关闭 */ } }
  return rendered;
}

function fileSnippets(root, baseRoot, files) {
  const out = [];
  for (const file of files.slice(0, 6)) {
    const read = (base) => {
      try { return readFileSync(join(base, file), 'utf8'); } catch { return ''; }
    };
    const after = read(root), before = baseRoot ? read(baseRoot) : '';
    const clip = (s) => s.length > 4000 ? `${s.slice(0, 4000)}\n…（已截断）` : s;
    out.push({ file, before: clip(before) || '（无改前版本 / 新文件）', after: clip(after) || '（文件已删除）' });
  }
  return out;
}

/**
 * 生成一次界面证据。changedFiles 为空或没有前端文件时返回 { status: 'none' }。
 * 任意预览/渲染失败都落到 fallback 证据（不抛出），并带明确说明避免 Agent 反复重试。
 */
export async function generateUiEvidence(options) {
  const {
    root, sessionId, changedFiles = [], hostRoot = HOST_ROOT, baseRef,
    preview: existingPreview, keepPreview = false, previewDisabled = false,
    providePreviewOnNone = false,
    capture = captureWithPlaywright, routePlanTimeoutMs = ROUTE_PLAN_TIMEOUT_MS,
  } = options ?? {};
  const rawUiFiles = uiFilesOf(changedFiles);
  if (!rawUiFiles.length) return { status: 'none', unmounted: true, files: [] };
  const planOptions = { root, files: rawUiFiles, hostRoot, baseRef };
  const plan = options.target
    ? await resolveEvidencePlan({ ...planOptions, target: options.target })
    : await resolveEvidencePlanInWorker(planOptions, routePlanTimeoutMs);
  if (plan.status === 'none') {
    let preview, previewStarted = false;
    if (!plan.unmounted && plan.needsPreview && providePreviewOnNone && !previewDisabled && plan.target?.start) {
      try {
        let candidate = existingPreview;
        if (candidate && ((candidate.appId && candidate.appId !== plan.appId) || !(await previewAlive(candidate.url)))) candidate = undefined;
        if (!candidate) { candidate = await startPreview({ root, appId: plan.appId, target: plan.target, hostRoot }); previewStarted = true; }
        preview = candidate;
      } catch { /* 预览起不来也不强造无关图 */ }
    }
    return {
      status: 'none',
      ...(plan.unmounted !== undefined ? { unmounted: plan.unmounted } : {}),
      files: plan.files ?? [],
      ...(plan.appId ? { appId: plan.appId } : {}),
      ...(plan.reason ? { reason: plan.reason } : {}),
      ...(preview ? { preview, previewUrl: preview.url, ...(previewStarted ? { previewStarted: true } : {}) } : {}),
    };
  }
  const files = plan.files;
  const target = plan.target;
  const appId = plan.appId;
  const route = plan.route;
  const outDir = options.outDir ?? evidenceDir(root, sessionId);
  const relOf = (file) => relative(root, file).split('\\').join('/');
  const buildResult = (mode, rendered, previewUrl, reason, markdown) => {
    const injection = buildInjection({ table: markdown, previewUrl, mode, files, appId, route, ...(reason ? { reason } : {}) });
    const base = {
      status: 'ok', mode, files, appId, ...(route ? { route } : {}), dir: outDir, shots: rendered,
      images: rendered.map((r) => r.rel), table: markdown, markdown, injection,
      ...(previewUrl ? { previewUrl } : {}), ...(reason ? { reason } : {}),
      ...(mode === 'fallback' ? { fallback: true, fallbackNotice: FALLBACK_NOTICE } : {}),
    };
    try { writeFileSync(join(outDir, 'table.md'), `${injection}\n`); } catch { /* 目录或写入失败不影响返回 */ }
    return base;
  };
  const fallback = async (reason, baseRoot) => {
    mkdirSync(outDir, { recursive: true });
    const snippets = fileSnippets(root, baseRoot, files);
    const rendered = await renderFallbackImages({ outDir, rows: snippets, workspace: root, viewports: VIEWPORTS, reason });
    const rows = VIEWPORTS.map((vp) => {
      const before = rendered.find((r) => r.viewport === vp.id && r.which === 'before');
      const after = rendered.find((r) => r.viewport === vp.id && r.which === 'after');
      return [vp.label, `![改前](${before.rel})`, `![改后](${after.rel})`];
    });
    return buildResult('fallback', rendered, undefined, reason, markdownTable(rows));
  };

  let baseWorktree, currentPreview, basePreview, startedCurrent = false, built;
  try {
    mkdirSync(outDir, { recursive: true });
    if (previewDisabled) { built = await fallback('宿主已用 fallback 证据，本会话不再尝试启动预览', undefined); return built; }
    if (!target || !target.start) { built = await fallback(`应用 ${appId} 未在登记表里配置预览`, undefined); return built; }
    // 当前版本预览：只复用同一应用且仍存活的预览，避免串用到其他应用
    let preview = existingPreview;
    if (preview && ((preview.appId && preview.appId !== appId) || !(await previewAlive(preview.url)))) preview = undefined;
    if (!preview) { preview = await startPreview({ root, appId, target, hostRoot }); startedCurrent = true; }
    currentPreview = preview;
    // base 版本：merge-base 在临时 worktree 检出
    try { baseWorktree = prepareBaseWorktree(root, baseRef); } catch (error) { built = await fallback(String(error.message ?? error).slice(0, 160), undefined); return built; }
    const baseTarget = { ...target, start: { ...target.start } };
    const baseStarted = await startPreview({ root: baseWorktree.dir, appId, target: baseTarget, hostRoot, runsDir: process.env.UI_REFINE_RUNS_DIR ?? mkdtempSync(join(tmpdir(), 'ui-evidence-base-runs-')), runId: newRunId() });
    const baseUrl = evidenceUrl(baseStarted.url, appId, route);
    const afterUrl = evidenceUrl(preview.url, appId, route);
    basePreview = baseStarted;
    const rendered = [];
    for (const vp of VIEWPORTS) {
      for (const [which, url] of [['before', baseUrl], ['after', afterUrl]]) {
        const file = join(outDir, `${vp.id}-${which}.png`);
        try {
          await capture({ url, outFile: file, viewport: vp, theme: vp.theme, which, workspace: root });
          if (!existsSync(file)) throw new Error('截图没有生成');
          rendered.push({ file, rel: relOf(file), viewport: vp.id, label: vp.label, which, url, theme: vp.theme, width: vp.width, height: vp.height });
        } catch (error) {
          built = await fallback(`渲染失败：${String(error.message ?? error).slice(0, 120)}`, baseWorktree.dir); return built;
        }
      }
    }
    const rows = VIEWPORTS.map((vp) => {
      const before = rendered.find((r) => r.viewport === vp.id && r.which === 'before');
      const after = rendered.find((r) => r.viewport === vp.id && r.which === 'after');
      return [vp.label, `![改前](${before.rel})`, `![改后](${after.rel})`];
    });
    const result = buildResult('screenshots', rendered, afterUrl, undefined, markdownTable(rows));
    built = { ...result, preview, ...(startedCurrent ? { previewStarted: true } : {}) };
    return built;
  } catch (error) {
    built = await fallback(String(error.message ?? error).slice(0, 160), baseWorktree?.dir);
    return built;
  } finally {
    if (basePreview) await stopPreview(basePreview).catch(() => {});
    if (baseWorktree) { try { baseWorktree.cleanup(); } catch { /* 清理 */ } }
    if (currentPreview && startedCurrent && (!keepPreview || built?.mode === 'fallback')) await stopPreview(currentPreview).catch(() => {});
  }
}

export const runUiEvidence = generateUiEvidence;

/** 供平台浏览器附加条目：把宿主分配的会话预览地址记进平台白名单（仅新增，不改既有规则）。 */
export const allowedPreviewUrl = (raw) => {
  try {
    const u = new URL(String(raw));
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch { return false; }
};

function main(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { args._.push(a); continue; }
    const k = a.slice(2); const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[k] = true; else { args[k] = next; i++; }
  }
  const root = resolve(args.root ?? process.cwd());
  const changedFiles = typeof args.files === 'string' ? args.files.split(',') : workspaceChangedFiles(root, typeof args.base === 'string' ? args.base : undefined);
  generateUiEvidence({ root, sessionId: args.session ?? 'cli', changedFiles, baseRef: typeof args.base === 'string' ? args.base : undefined })
    .then((result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`))
    .catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1); });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
