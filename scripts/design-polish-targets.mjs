// 回合检查与 attest 共用的目标规划及覆盖判定；只读源码与 git diff，不执行候选代码。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';

export const COVERAGE_VERSION = 2;

/* ------------------- 候选提交口径：三道门禁（界面检查 / attest / 发布证据）共用 ------------------- */

/** 入口 HTML 里的资源版本号由部署集成按各文件字节重算并补提交（宿主生成），不算界面改动。 */
export const VERSIONED_HTML = 'apps/web/public/index.html';
export const stripAssetVersions = (text) => String(text).replace(/((?:src|href)=["'][^"'?]+)\?v=[a-f0-9]+(?=["'])/g, '$1');
/** 两份入口 HTML 去掉资源版本号后相同 = 只改了版本号。任一份读不到时不算（照常当界面改动）。 */
export const versionOnlyHtmlChange = (before, after) => before !== undefined && after !== undefined && stripAssetVersions(before).trim() === stripAssetVersions(after).trim();

const gitIn = (repo, args, opts = {}) => spawnSync('git', ['-C', repo, '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
/** 在提交上读文件；rev 为空或 'WORKTREE' 时读工作区。读不到返回 undefined。 */
export function readAt(repo, rev, path) {
  if (!rev || rev === 'WORKTREE') { try { return readFileSync(join(repo, path), 'utf8'); } catch { return undefined; } }
  const r = gitIn(repo, ['show', `${rev}:${path}`]);
  return r.status === 0 ? r.stdout : undefined;
}
/** 改动清单里去掉「只改了资源版本号」的入口 HTML（与界面检查门禁同口径）。 */
export function dropVersionOnlyHtml(repo, base, rev, changed) {
  if (!changed.includes(VERSIONED_HTML)) return changed;
  return versionOnlyHtmlChange(readAt(repo, base, VERSIONED_HTML), readAt(repo, rev, VERSIONED_HTML)) ? changed.filter((p) => p !== VERSIONED_HTML) : changed;
}
/**
 * 把候选提交里规划要读的目录导出成只读快照（git archive → 临时目录）。
 * 部署守候进程在主检出目录里跑，工作区是旧 main；规划必须看候选里的源码，不能看运行目录。
 * 返回 { dir, cleanup }；提交里没有的目录跳过。
 */
export function snapshotAt(repo, rev, paths) {
  const dir = mkdtempSync(join(tmpdir(), 'polish-plan-'));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  const present = [...new Set(paths)].filter((p) => gitIn(repo, ['cat-file', '-e', `${rev}:${p}`]).status === 0);
  if (!present.length) return { dir, cleanup };
  const archive = spawnSync('git', ['-C', repo, '-c', 'core.hooksPath=/dev/null', 'archive', '--format=tar', rev, '--', ...present], { maxBuffer: 512 * 1024 * 1024 });
  if (archive.status !== 0) { cleanup(); throw new Error(`导不出 ${rev} 的源码快照：${String(archive.stderr ?? '').trim() || 'git archive 失败'}`); }
  const untar = spawnSync('tar', ['-x', '-C', dir], { input: archive.stdout, maxBuffer: 64 * 1024 * 1024 });
  if (untar.status !== 0) { cleanup(); throw new Error(`解不开 ${rev} 的源码快照：${String(untar.stderr ?? '').trim() || 'tar 失败'}`); }
  return { dir, cleanup };
}
const key = t => `${t.appId}:${t.route}`;
// 名字对不上路由的模块在这里登记自己实际渲染的页面；没登记的按 /<文件名> 前缀猜，猜不到就「无法定位」而永远拿不到通过记录。
// runtime.js / overlay-history.js / telemetry.js 是所有页面都会加载的会话层脚本，视觉产出集中在会话页（列表 + 详情），
// 以 /rt 为代理页面：它们改了就必须看一眼会话页，既不假装检查了 42 个页面，也不再落到「定位不到」的空档。
// notes-shared.js 同理：文件名对不上任何路由，但它画的记录卡片出现在待办页，取 /notes 当代理页面（下面还有 /notes/categories）。
// file-chips.js / diagram-preview.js / image-zoom.js 是全站加载的统一预览层脚本，主渲染与交互在会话页，取 /rt 当代理页面。
// android-shell.js：原生壳桥接 + 「迭代升级 → APP」的 Android 客户端更新卡片（版本、下载进度、安装按钮），取 /settings/upgrades（含 /app）当代理页面（2026-12-12 更新按钮改动被门禁拦下）。
// room.js（群聊列表行与群聊目录）、runtime-compare.js（对比组列表行）：模块名对不上路由，画的是会话列表里的群聊 / 对比行，取 /rt 当代理页面（2026-12-12 状态标签改动被门禁拦下）。
// runtime-directory.js（会话列表）、runtime-attachments.js（输入区附件）、notifications.js（会话页的通知铃）、
// host-stats.js（连接浮层里的主机状态）、session-persistence.js（会话时间线的本地缓存）画在会话页，取 /rt；artifact-collections.js 是产物页的分类 / 收藏，artifacts-eval.js 是产物页「评测产物」分类与评测详情，都取 /artifacts。
// seg-indicator.js 是全站分段控件的选中气泡 + 页内切换仲裁，最典型的形态是待办的类型切换 / 筛选胶囊，取 /notes 当代理页面（这条登记合并 main 时也出现在 v2.26.8 的 aliases 里；产物页那部分由 artifacts.js 自己的映射覆盖，不重复占预算）。
const aliases = { 'toast': '/rt', 'seg-indicator': '/notes', 'runtime-directory': '/rt', 'runtime-attachments': '/rt', 'notifications': '/rt', 'host-stats': '/rt', 'splash': '/rt', 'session-persistence': '/rt', 'artifact-collections': '/artifacts', 'artifacts-eval': '/artifacts', 'design-harness': '/settings/designharness', 'security-harness': '/settings/securityharness', 'dev-harness': '/settings/devharness', 'memory-harness': '/settings/memoryharness', 'runtime-new': '/rt/new', 'runtime-settings': '/runtimes', 'memory-public': '/memory', 'memory-architecture': '/memory/architecture', 'runtime': '/rt', 'runtime-chat': '/rt', 'overlay-history': '/rt', 'telemetry': '/rt', 'file-chips': '/rt', 'diagram-preview': '/rt', 'image-zoom': '/rt', 'notes-shared': '/notes', 'room': '/rt', 'runtime-compare': '/rt', 'android-shell': '/settings/upgrades' };
/** 仅在演示会话详情页才会被 route-loader 按需加载的脚本：直接指向演示夹具的首条会话详情路由。 */
// element-remodel.js 是全站加载的「元素改造」层，入口在会话列表（与待办卡片）；room-page.js 是群聊页按需加载的模块，只有群聊页（新建群）会加载它。
const DIRECT_DEMO_ROUTES = { 'runtime-transcript': '/rt/rt-0000000000000001', 'runtime-detail': '/rt/rt-0000000000000001', 'element-remodel': '/rt', 'room-page': '/rt/room/new' };
const GLOBAL_MAIN_SLUGS = new Set(['styles', 'app', 'index', 'navigation', 'theme', 'keyboard', 'phone-subpage', 'app-back', 'router-stack', 'route-loader']);
/** 全站公共文件（TOKENS / 全局选择器 / 全局外壳脚本）的抽样代表页：覆盖一级列表、筛选胶囊、设置分类、二级详情、卡片空态五类标准页型，避免 43 页必超预算导致门禁死锁。 */
export const GLOBAL_SAMPLE_ROUTES = ['/rt', '/notes', '/settings', '/settings/designharness', '/artifacts'];
export function mainRoutes(file, routes) {
  if (!/^apps\/web\/public\/[^/]+\.(css|js|html)$/.test(file)) return [];
  const slug = posix.basename(file).replace(/\.[^.]+$/, '');
  if (GLOBAL_MAIN_SLUGS.has(slug)) return [...new Set(routes)].sort();
  if (DIRECT_DEMO_ROUTES[slug]) return [DIRECT_DEMO_ROUTES[slug]];
  const prefix = aliases[slug] ?? `/${slug}`;
  return [...new Set(routes.filter(r => r === prefix || r.startsWith(`${prefix}/`)))].sort();
}
function isGlobalMainFile(file) {
  if (!/^apps\/web\/public\/[^/]+\.(css|js|html)$/.test(file)) return false;
  return GLOBAL_MAIN_SLUGS.has(posix.basename(file).replace(/\.[^.]+$/, ''));
}

const CSS_MODULE_ROUTES = [
  [/\.connections?-|\.connections-view\b/, ['/settings/enhancement', '/settings/connectionaudit']],
  [/\.settings-/, ['/settings']],
  [/\.notes?-/, ['/notes']],
  [/\.open-source-release/, ['/open-source-release']],
  [/\.rt-|\.room-|\.rtc-/, ['/rt']],
  [/\.artifact-/, ['/artifacts']],
  [/\.pm-|\.memory-/, ['/memory', '/settings/memory']],
  [/\.resource-/, ['/resources', '/settings/resources']],
  [/\.stats-|\.ds-/, ['/stats']],
  [/\.com-/, ['/communications']],
  [/\.ledger-/, ['/ledger']],
  [/\.position-guard-/, ['/position-guard']],
  [/\.web-x-/, ['/web-x']],
  [/\.sh-|\.self-heal-/, ['/settings/selfheal']],
  [/\.dh-|\.design-harness-/, ['/settings/designharness']],
  [/\.ru-/, ['/settings/upgrades']],
];

const SETTINGS_SECTION_PATTERNS = [
  [/connectionAudit|connectionaudit/i, ['/settings/connectionaudit']],
  [/\bconnection[A-Z]|connectionsState|connectionsSection|loadConnections|consumeGoogleResult|GOOGLE_SCOPE_OPTIONS|skillsSection|skillsHint|loadSkills|toggleSkill|\benhancement\b/, ['/settings/enhancement']],
  [/\breplySection\b|\bsessionCache/i, ['/settings/reply']],
  [/\bmemorySection\b/, ['/settings/memory']],
  [/\bnotificationsSection\b|\bnotices\b|\bpush\b/i, ['/settings/notifications']],
  [/\bpermissionsSection\b/, ['/settings/permissions']],
  [/\bremoteSection\b/, ['/settings/remote']],
  [/\bresourcesSection\b/, ['/settings/resources']],
  [/\bruntimesSection\b/, ['/settings/runtimes']],
  [/\bselfHeal|\bsh[A-Z]/, ['/settings/selfheal']],
  [/\bdesignHarness/, ['/settings/designharness']],
  [/dev[-_]?harness/i, ['/settings/devharness']],
  [/memory[-_]?harness/i, ['/settings/memoryharness']],
  [/\bruntimeUpdates|\bappVersion|\bversionSection|\binstallsSection/, ['/settings/upgrades']],
  [/\bapplicationSection|\bappsSection/, ['/settings/application']],
  [/\bsettingsHeader\b|\bmanagementTabs\b|\bhomeSection\b|\bsettingsNav\b|\bSECTIONS\b|\bSUBS\b|\brender\b/, ['/settings']],
];

function gitDiffHunks(root, file, base, src) {
  if (!root || !existsSync(join(root, file))) return null;
  // 给了候选提交（src.rev）就按「基线 → 候选」两个提交比，不看运行目录的工作区
  const gitRoot = src?.rev ? src.repo : root;
  const run = (...args) => spawnSync('git', ['-C', gitRoot, '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const ref = base || run('merge-base', src?.rev ?? 'HEAD', 'main').stdout.trim();
  if (!ref) return null;
  const diff = src?.rev ? run('diff', '--unified=0', ref, src.rev, '--', file) : run('diff', '--unified=0', ref, '--', file);
  if (diff.status !== 0 || !diff.stdout.trim()) return null;
  const hunks = [];
  let cur = null;
  for (const line of diff.stdout.split('\n')) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
    if (m) {
      cur = { start: Number(m[1]), count: m[2] === undefined ? 1 : Number(m[2]), header: m[3].trim(), added: [], removed: [] };
      hunks.push(cur);
    } else if (cur && line.startsWith('+') && !line.startsWith('+++')) cur.added.push(line.slice(1));
    else if (cur && line.startsWith('-') && !line.startsWith('---')) cur.removed.push(line.slice(1));
  }
  return hunks.length ? hunks : null;
}

function matchCssSelector(selectorText) {
  const clean = selectorText.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!clean || clean.startsWith('@')) return [];
  const parts = clean.split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out = [];
  for (const part of parts) {
    let hit = false;
    for (const [re, targets] of CSS_MODULE_ROUTES) {
      if (re.test(part)) { out.push(...targets); hit = true; }
    }
    // 任意一条逗号分隔的选择器没有归属到具体模块前缀，就视为全局样式改动，不收窄
    if (!hit) return null;
  }
  return out;
}

function enclosingCssSelector(lines, lineNo) {
  for (let i = Math.min(lineNo - 1, lines.length - 1); i >= 0; i--) {
    const t = lines[i].replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (!t || t === '}') continue;
    const brace = t.indexOf('{');
    if (brace >= 0) {
      const sel = t.slice(0, brace).trim();
      if (!sel.startsWith('@')) return sel;
    }
  }
  return '';
}

function scopeStylesRoutes(root, file, routes, base, src) {
  const hunks = gitDiffHunks(root, file, base, src);
  if (!hunks) return null;
  let text; try { text = readFileSync(join(root, file), 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  const tokA = lines.findIndex(l => /TOKENS:BEGIN/.test(l)) + 1;
  const tokB = lines.findIndex(l => /TOKENS:END/.test(l)) + 1;
  const matched = new Set();
  for (const hunk of hunks) {
    const end = hunk.start + Math.max(1, hunk.count) - 1;
    if (tokA > 0 && tokB >= tokA && hunk.start <= tokB && end >= tokA) return null;
    const selectors = new Set();
    for (let ln = hunk.start; ln <= Math.min(end, lines.length); ln++) {
      const t = lines[ln - 1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
      if (!t || t === '}' || t.startsWith('@')) continue;
      const brace = t.indexOf('{');
      const sel = brace >= 0 ? t.slice(0, brace).trim() : enclosingCssSelector(lines, ln);
      if (sel && !sel.startsWith('@')) selectors.add(sel);
    }
    for (const rem of hunk.removed) {
      const t = rem.replace(/\/\*[\s\S]*?\*\//g, '').trim();
      if (!t || t === '}' || t.startsWith('@')) continue;
      const brace = t.indexOf('{');
      if (brace >= 0) {
        const sel = t.slice(0, brace).trim();
        if (sel && !sel.startsWith('@')) selectors.add(sel);
      }
    }
    if (!selectors.size) continue;
    for (const sel of selectors) {
      const hit = matchCssSelector(sel);
      if (hit === null) return null;
      for (const r of hit) matched.add(r);
    }
  }
  const routeSet = new Set(routes);
  const valid = [...matched].filter(r => routeSet.has(r)).sort();
  return valid.length ? valid : null;
}

function enclosingJsSymbol(lines, lineNo) {
  for (let i = Math.min(lineNo - 1, lines.length - 1); i >= 0; i--) {
    const m = /^ {0,2}(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|^ {0,2}const\s+([A-Za-z_$][\w$]*)\s*=/.exec(lines[i]);
    if (m) return m[1] || m[2];
  }
  return '';
}

function scopeSettingsRoutes(root, file, routes, base, src) {
  const hunks = gitDiffHunks(root, file, base, src);
  if (!hunks) return null;
  let text; try { text = readFileSync(join(root, file), 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  const routeSet = new Set(routes);
  const matched = new Set();
  for (const hunk of hunks) {
    const owner = enclosingJsSymbol(lines, hunk.start) || hunk.header;
    const sample = [owner, ...hunk.added, ...hunk.removed].join('\n');
    let hunkHit = false;
    for (const m of sample.matchAll(/#(\/settings(?:\/[a-z][a-z0-9_-]*)?)/g)) {
      if (routeSet.has(m[1])) { matched.add(m[1]); hunkHit = true; }
    }
    for (const [re, targets] of SETTINGS_SECTION_PATTERNS) {
      if (re.test(sample)) {
        for (const r of targets) if (routeSet.has(r)) { matched.add(r); hunkHit = true; }
      }
    }
    // 任意一块无法归属到具体设置分区，放弃收窄，保守回到全部设置页
    if (!hunkHit) return null;
  }
  const valid = [...matched].sort();
  return valid.length ? valid : null;
}

function scopedMainRoutes(root, file, routes, base, src) {
  if (file === 'apps/web/public/styles.css') return scopeStylesRoutes(root, file, routes, base, src);
  if (file === 'apps/web/public/settings.js') return scopeSettingsRoutes(root, file, routes, base, src);
  return null;
}

// 静态页的本地依赖图：只有引用到了改动文件的页面才归入该文件；不访问网络。
function staticPages(root, appDir, file) {
  const pages = [];
  const visit = (rel, seen = new Set()) => {
    if (rel === file) return true;
    if (seen.has(rel) || !rel.startsWith(`${appDir}/`)) return false;
    seen.add(rel);
    let text; try { text = readFileSync(join(root, rel), 'utf8'); } catch { return false; }
    const refs = [...text.matchAll(/(?:src|href)\s*=\s*["']([^"'#?]+)|(?:import\s*(?:[^;]*?from\s*)?|url\(\s*)["']([^"'#?]+)["']/g)].map(m => m[1] || m[2]);
    return refs.some(ref => !/^(?:[a-z]+:|\/\/)/i.test(ref) && visit(ref.startsWith('/') ? posix.join(appDir, ref) : posix.normalize(posix.join(posix.dirname(rel), ref)), seen));
  };
  const walk = dir => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (e.name.startsWith('.') || ['node_modules', 'test', 'tests', 'dist', 'data'].includes(e.name)) continue;
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (e.isFile() && e.name.endsWith('.html') && visit(rel)) pages.push('/' + rel.slice(appDir.length + 1).replace(/index\.html$/, ''));
    }
  };
  try { walk(appDir); } catch { return []; }
  return pages;
}

/**
 * root：读源码的目录（工作区，或 snapshotAt 导出的候选快照）。
 * repo + rev：按候选提交规划时给（rev 不是 WORKTREE）：改动小节按「base → rev」两个提交比，不看 root 的 git 状态。
 */
export function planPolishTargets({ root, changed, routes, targets = [], maxRoutes = 3, subRoutes = {}, base, repo, rev }) {
  const src = rev && rev !== 'WORKTREE' && repo ? { repo, rev } : undefined;
  const files = [];
  for (const path of changed) {
    let required = [], reason, sampled = false;
    if (path.startsWith('apps/web/public/')) {
      const scoped = scopedMainRoutes(root, path, routes, base, src);
      let picked = scoped ?? mainRoutes(path, routes);
      if (!scoped && isGlobalMainFile(path)) {
        const routeSet = new Set(routes);
        const sample = GLOBAL_SAMPLE_ROUTES.filter(r => routeSet.has(r));
        if (picked.length > sample.length && sample.length >= 3) { picked = sample; sampled = true; }
      }
      required = picked.map(route => ({ appId: 'heji-web', route }));
    } else {
      const match = path.match(/^apps\/([a-z0-9-]+)\//), appId = match?.[1];
      if (appId && existsSync(join(root, `apps/${appId}/index.html`))) {
        const registered = targets.find(t => t.workspace === `apps/${appId}`);
        const pages = staticPages(root, `apps/${appId}`, path);
        required = pages.flatMap(page => (page === '/' && subRoutes[appId]?.some(r => r !== '/') ? subRoutes[appId].filter(r => r !== '/').map(r => `#${r}`) : [page]).map(route => ({ appId: registered?.appId ?? appId, route, ...(!registered ? { dir: `apps/${appId}` } : {}), themes: registered?.themes ?? ['light', 'dark'] })));
      }
    }
    if (!required.length) reason = '无法从源码定位到可检查的应用页面';
    else if (required.length > maxRoutes) reason = `需要检查 ${required.length} 个页面，超过本次 ${maxRoutes} 页预算，未获得完整覆盖`;
    files.push({ path, targets: required, ...(reason ? { reason } : {}), ...(sampled ? { sampled: true } : {}) });
  }
  // 按文件分配预算；某文件无法完整覆盖时整份保留为未检查，不静默截断。
  const selected = new Map();
  for (const file of files) {
    if (file.reason) continue;
    const missing = file.targets.filter(t => !selected.has(key(t)));
    if (selected.size + missing.length > maxRoutes) { file.reason = '本次检查页面预算不足，未获得完整覆盖'; continue; }
    for (const t of missing) selected.set(key(t), { ...t, requiredAssets: [] });
    for (const t of file.targets) {
      const asset = file.path.startsWith('apps/web/public/') ? '/' + file.path.slice('apps/web/public/'.length) : '/' + file.path.split('/').slice(2).join('/');
      const assets = selected.get(key(t)).requiredAssets;
      if (!assets.includes(asset)) assets.push(asset);
    }
  }
  return { files, targets: [...selected.values()] };
}

/* ------------------- 部署门禁的检查范围：合并后查一次，按改动范围分级 ------------------- */

/** 一次部署门禁最多查多少页（初定值，按 gate-runs.jsonl 的用时与漏检数据调）。 */
export const GATE_MAX_PAGES = 12;
/**
 * 部署门禁（scripts/design-ui-gate.mjs）的检查范围。和回合检查的 planPolishTargets 不同：这里从不因为「查不全」留下未检查的文件，
 * 查不全就少查、如实记范围，由门禁记成「部分验证」放行——只有查出来的问题才拦。
 *   full    文件自己对得上页面：这些页面查全（两端 × 明暗 × 首屏 + 三种接口状态）
 *   sample  全站公共文件、对不上任何页面的文件（unmapped）：抽样代表页只查首屏
 *   none    连代表页都没有（小应用没有入口页）：不查，reason 说明
 * 总页数超过 maxPages 时按文件轮流取（先 full 后 sample），保证每个文件先各查到一页；没排上的页数记在 dropped。
 * 返回 { files: [{ path, tier, targets, total, dropped, unmapped?, reason? }], targets: [{ appId, route, requiredAssets, initialOnly? }] }。
 */
export function planGateTargets({ root, changed, routes, targets = [], subRoutes = {}, base, repo, rev, maxPages = GATE_MAX_PAGES }) {
  const mapped = planPolishTargets({ root, changed, routes, targets, subRoutes, base, repo, rev, maxRoutes: Number.MAX_SAFE_INTEGER });
  const routeSet = new Set(routes);
  const sample = GLOBAL_SAMPLE_ROUTES.filter(r => routeSet.has(r));
  const files = mapped.files.map((f) => {
    if (f.targets.length) return { path: f.path, tier: f.sampled ? 'sample' : 'full', wanted: f.targets };
    if (f.path.startsWith('apps/web/public/')) {
      const pages = sample.length ? sample : [...routeSet].sort().slice(0, 3);
      if (pages.length) return { path: f.path, tier: 'sample', unmapped: true, wanted: pages.map(route => ({ appId: 'heji-web', route })) };
    } else {
      const appId = f.path.match(/^apps\/([a-z0-9-]+)\//)?.[1];
      if (appId && existsSync(join(root, `apps/${appId}/index.html`))) {
        const registered = targets.find(t => t.workspace === `apps/${appId}`);
        const first = subRoutes[appId]?.find(r => r !== '/');
        return { path: f.path, tier: 'sample', unmapped: true, wanted: [{ appId: registered?.appId ?? appId, route: first ? `#${first}` : '/', ...(!registered ? { dir: `apps/${appId}` } : {}), themes: registered?.themes ?? ['light', 'dark'] }] };
      }
    }
    return { path: f.path, tier: 'none', wanted: [], reason: f.reason ?? '无法从源码定位到可检查的应用页面' };
  });
  const selected = new Map();
  const order = [...files.filter(f => f.tier === 'full'), ...files.filter(f => f.tier === 'sample')];
  for (const f of files) f.targets = [];
  for (let round = 0, more = true; more; round++) {
    more = false;
    for (const f of order) {
      const t = f.wanted[round];
      if (!t) continue;
      more = true;
      if (!selected.has(key(t))) {
        if (selected.size >= maxPages) continue;
        selected.set(key(t), { ...t, requiredAssets: [], initialOnly: true });
      }
      const picked = selected.get(key(t));
      if (f.tier === 'full') picked.initialOnly = false;
      // 对不上页面的文件不要求代表页一定加载它：代表页只是「全站没被它弄坏」的抽样
      if (!f.unmapped) {
        const asset = f.path.startsWith('apps/web/public/') ? '/' + f.path.slice('apps/web/public/'.length) : '/' + f.path.split('/').slice(2).join('/');
        if (!picked.requiredAssets.includes(asset)) picked.requiredAssets.push(asset);
      }
      f.targets.push(t);
    }
  }
  const plan = [...selected.values()].map(({ initialOnly, ...t }) => (initialOnly ? { ...t, initialOnly: true } : t));
  return {
    files: files.map(({ wanted, ...f }) => ({ ...f, total: wanted.length, dropped: wanted.length - f.targets.length })),
    targets: plan,
  };
}

export function fileCoverage(file, results) {
  if (file.reason || !file.targets.length) return { status: 'skipped', reason: file.reason ?? '没有检查目标' };
  const found = file.targets.map(t => results.find(r => key(r) === key(t)));
  const failed = found.find(r => r?.status === 'failed');
  if (failed) return { status: 'failed', reason: failed.reason };
  if (found.some(r => !r || r.status !== 'passed')) return { status: 'skipped', reason: found.find(r => r?.status === 'skipped')?.reason ?? '目标页面未全部完成检查' };
  return { status: 'passed' };
}

/* --------------------------- 界面裁定：人判过「不用修」的先例 --------------------------- */
// 先例存在自愈的界面裁定里（source: 'polish'）：同一应用、同一页面、同一类问题、同一个元素才放行；
// scope 'global'（原因选「规范该调整」）放行所有页面上的同一类问题和同一个元素（元素必须有，不能空着放行整类）。
// 回合结束的自动检查与手动 attest 都在算覆盖结论之前调用它，部署门禁只读结论，不用改。

/** 元素归一：去空白与标点，大小写不敏感（与自愈 normalizeElement 同口径）。 */
export const normalizeRulingElement = (v) => String(v ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
/** 问题的「元素」：能定位就用定位（选择器 + 文本片段）；脚本报错这类没有位置的，用报错原文。 */
export const polishProblemElement = (p) => String(p?.where || p?.detail || '').slice(0, 200);

export function polishRulingFor(problem, rulings) {
  const element = normalizeRulingElement(polishProblemElement(problem));
  const appId = problem.appId ?? 'heji-web';
  return (rulings ?? []).find((r) => r?.source === 'polish' && r.principle === problem.kind && normalizeRulingElement(r.element) === element &&
    (r.scope === 'global' ? element.length > 0 : r.route === problem.route && (r.appId ?? 'heji-web') === appId));
}

/**
 * 按裁定放行：命中先例的问题移到 ruled（带 rulingId），不再算阻断；某页面的阻断问题全被放行时，
 * 这一页的结论从 failed 改回 passed（检查本身没跑完的仍是 skipped）。没有先例时原样返回。
 */
export function applyPolishRulings(run, rulings) {
  const problems = run?.problems ?? [];
  const kept = [], ruled = [];
  for (const p of problems) { const r = polishRulingFor(p, rulings); if (r) ruled.push({ ...p, rulingId: r.id }); else kept.push(p); }
  if (!ruled.length) return { ...run, ruled: [] };
  const coverage = (run.coverage ?? []).map((t) => {
    if (t.status !== 'failed') return t;
    const mine = (p) => (p.appId ?? 'heji-web') === t.appId && p.route === t.route;
    if (kept.some(mine) || !ruled.some(mine)) return t;
    return { ...t, status: t.reason ? 'skipped' : 'passed', ruled: ruled.filter(mine).length };
  });
  return { ...run, problems: kept, coverage, ruled };
}
