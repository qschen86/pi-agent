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

/** 非界面文件：测试 / 构建 / 服务脚本、Node 服务模块、纯翻译词典、service worker 与设计资产不算界面文件。 */
const isNonUiPolishPath = (path) => /(?:^|\/)(?:\.design|scripts|test|tests|__tests__|node_modules|dist|build|coverage|data)\//.test(path) || /^apps\/homebrew\/src\//.test(path) || /\.(?:test|spec)\.[cm]?[jt]s$/.test(path) || /(?:^|\/)(?:build|serve|vite\.config|vitest\.config|webpack\.config|rollup\.config)\.[cm]?js$/.test(path) || /(?:^|\/)(?:sw|register-sw)\.js$/.test(path) || /(?:^|\/)i18n(?:-[a-z][a-z0-9_-]*)?\.[cm]?js$/.test(path);
/** 与 packages/runtime-sessions/src/design-polish.ts 的 isPolishUiFile 同口径（有测试对拍）。 */
export const isPolishUiFile = (path) => path !== "apps/android/scripts/package-release.mjs" && !isNonUiPolishPath(path) && (/^apps\/web\/public\/[^/]+\.(?:css|js)$/.test(path) || /^apps\/[^/]+\/styles\.css$/.test(path) || /^apps\/web\/public\/[^/]+\.html$/.test(path) || /^apps\/(?!web\/)[^/]+\/.+\.(?:css|js|mjs|html)$/.test(path));

export const GATE_IGNORED = new Set();

/**
 * 注册表（按候选提交读）里登记为生成物的文件，全路径集合。脚本每天产出的数据文件（如 apps/position-guard/js/data.js）
 * 不是界面改动：不要求检查记录，也不进发布证据的指纹。读不到注册表就是空集（不放松其他判定）。
 */
export function generatedPathsAt(repo, rev) {
  const text = readAt(repo, rev, 'skills/platform/ui-design-refinement/targets.json');
  let targets = [];
  try { targets = text ? JSON.parse(text).targets ?? [] : []; } catch { targets = []; }
  return generatedPaths(Array.isArray(targets) ? targets : []);
}
/** 注册表条目 → 生成物全路径集合（workspace + 相对路径；只收受控相对路径）。 */
export function generatedPaths(targets) {
  const out = new Set();
  const safe = (p) => typeof p === 'string' && p.trim() && !p.startsWith('/') && !p.includes('\\') && p.split('/').every((s) => s && s !== '.' && s !== '..');
  for (const t of targets ?? []) {
    if (!t || !safe(t.workspace) || !Array.isArray(t.generated)) continue;
    for (const rel of t.generated) if (safe(rel)) out.add(`${t.workspace.replace(/\/+$/, '')}/${rel.trim()}`);
  }
  return out;
}

/** 候选相对基线的界面改动。部署守候在检查器不可用时也用它核实范围，读不全不能当作零改动。 */
export function changedUiFiles(repo, base, head) {
  const diff = gitIn(repo, ['diff', '--name-only', '--no-renames', '--diff-filter=d', '-z', base, head, '--']);
  if (diff.status !== 0) return undefined;
  const generated = generatedPathsAt(repo, head);
  const files = diff.stdout.split('\0').filter(p => p && isPolishUiFile(p) && !GATE_IGNORED.has(p) && !generated.has(p));
  const out = [];
  for (const path of dropVersionOnlyHtml(repo, base, head, files)) {
    const blob = gitIn(repo, ['rev-parse', '--verify', `${head}:${path}`]);
    if (blob.status !== 0) return undefined;
    out.push({ path, blob: blob.stdout.trim() });
  }
  return out;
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
// liquid-glass.js 是玻璃质感层，在 /settings/designharness 有可见入口；session-sync.js 是会话增量同步脚本，和 runtime.js 一样取 /rt。
// i18n.js / i18n-en.js 是翻译函数与纯词典，不直接渲染页面；保留 /rt 映射给按应用 adapter 触发的回合检查兜底。
const aliases = { 'i18n-en': '/rt', 'toast': '/rt', 'seg-indicator': '/notes', 'liquid-glass': '/settings/designharness', 'runtime-directory': '/rt', 'runtime-attachments': '/rt', 'notifications': '/rt', 'host-stats': '/rt', 'splash': '/rt', 'session-persistence': '/rt', 'session-sync': '/rt', 'i18n': '/rt', 'artifact-collections': '/artifacts', 'artifacts-eval': '/artifacts', 'design-harness': '/settings/designharness', 'security-harness': '/settings/securityharness', 'dev-harness': '/settings/devharness', 'memory-harness': '/settings/memoryharness', 'runtime-new': '/rt/new', 'runtime-settings': '/runtimes', 'memory-public': '/memory', 'memory-architecture': '/memory/architecture', 'runtime': '/rt', 'runtime-chat': '/rt', 'overlay-history': '/rt', 'telemetry': '/rt', 'file-chips': '/rt', 'diagram-preview': '/rt', 'image-zoom': '/rt', 'notes-shared': '/notes', 'room': '/rt', 'runtime-compare': '/rt', 'android-shell': '/settings/upgrades' };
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
      let sel = t.slice(0, brace).trim();
      if (!sel.startsWith('@')) {
        // 向上收集以逗号续行的多行选择器前缀
        for (let j = i - 1; j >= 0; j--) {
          const prev = lines[j].replace(/\/\*[\s\S]*?\*\//g, '').trim();
          if (!prev) continue;
          if (!prev.endsWith(',')) break;
          sel = `${prev} ${sel}`;
        }
        return sel;
      }
    }
  }
  return '';
}

function scanJsPreservingLines(raw, blankStrings) {
  let out = '';
  let i = 0;
  let prevNonSpace = '';
  const n = raw.length;
  const regexAllowedBefore = (ch, idx) => {
    if (!ch || '(=,[!&|?:;{}\n+*-~^<>'.includes(ch)) return true;
    // return /re/, case /re/, throw /re/
    const tail = raw.slice(Math.max(0, idx - 8), idx);
    return /\b(?:return|case|throw|typeof|void|in|of|else|do)\s*$/.test(tail);
  };
  while (i < n) {
    const ch = raw[i], next = raw[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && raw[i] !== '\n') { out += ' '; i++; }
    } else if (ch === '/' && next === '*') {
      out += '  '; i += 2;
      while (i < n && !(raw[i] === '*' && raw[i + 1] === '/')) {
        out += raw[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < n) { out += '  '; i += 2; }
    } else if (ch === '/' && regexAllowedBefore(prevNonSpace, i)) {
      // 正则字面量：尊重 [...] 字符类，避免里面的引号或斜杠把后续源码吃掉
      out += blankStrings ? ' ' : ch; i++;
      let inClass = false;
      while (i < n && raw[i] !== '\n') {
        const c = raw[i];
        out += blankStrings ? ' ' : c; i++;
        if (c === '\\' && i < n && raw[i] !== '\n') { out += blankStrings ? ' ' : raw[i]; i++; continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
      prevNonSpace = '/';
    } else if (ch === '\'' || ch === '"') {
      const q = ch;
      out += blankStrings ? ' ' : ch; i++;
      while (i < n && raw[i] !== '\n') {
        const c = raw[i];
        if (c === '\\' && i + 1 < n) {
          out += blankStrings ? (raw[i + 1] === '\n' ? '\n' : '  ') : (c + raw[i + 1]);
          i += 2; continue;
        }
        out += blankStrings ? ' ' : c; i++;
        if (c === q) break;
      }
      prevNonSpace = q;
    } else if (ch === '`') {
      out += blankStrings ? ' ' : ch; i++;
      while (i < n) {
        const c = raw[i];
        if (c === '\\' && i + 1 < n) {
          out += blankStrings ? (raw[i + 1] === '\n' ? '\n' : '  ') : (c + raw[i + 1]);
          i += 2; continue;
        }
        out += blankStrings ? (c === '\n' ? '\n' : ' ') : c; i++;
        if (c === '`') break;
      }
      prevNonSpace = '`';
    } else {
      out += ch;
      if (ch !== ' ' && ch !== '\t' && ch !== '\r') prevNonSpace = ch;
      i++;
    }
  }
  return out;
}

const stripJsCommentsPreserveLines = (raw) => scanJsPreservingLines(raw, false);
const stripJsCommentsAndStringsPreserveLines = (raw) => scanJsPreservingLines(raw, true);

const CORE_WEB_SHELL_SLUGS = new Set([
  'route-loader', 'router-stack', 'navigation', 'theme', 'keyboard',
  'phone-subpage', 'app-back', 'nav-mode', 'pwa', 'orientation', 'i18n',
]);
const NON_VISUAL_PUBLIC_FILE = /(?:^|\/)(?:i18n(?:-[a-z0-9-]+)?\.js|sw\.js)$/i;
const GLOBAL_SIDE_EFFECT_RE = /\b(?:document\.addEventListener|window\.addEventListener|addEventListener\(|MutationObserver|customElements\.define|document\.documentElement|document\.body)\b/;
const DYNAMIC_ROUTE_MODULES = new Set(['rt-compare', 'note-relations']);
const ROUTE_FAMILY_GLOBAL_THRESHOLD = 5;

function parseJsSymbols(noComments, codeOnly) {
  const codeLines = codeOnly.split('\n');
  const rawLines = noComments.split('\n');
  const isIife = /^\s*(?:"use strict";\s*)?(?:\(\s*(?:async\s+)?(?:\([^)]*\)\s*=>|function\b)|window\.[A-Za-z_$][\w$]*\s*=\s*\(\s*(?:async\s+)?(?:\([^)]*\)\s*=>|function\b))/m.test(noComments.slice(0, 600));
  const iifeWindowExport = /^\s*window\.([A-Za-z_$][\w$]*)\s*=\s*\(\s*(?:async\s+)?(?:\([^)]*\)\s*=>|function\b)/m.exec(noComments.slice(0, 600))?.[1] ?? null;
  // 收集顶层/IIFE 一级符号区间（列 0，或 IIFE 内 2 空格缩进）
  const decls = [];
  const exported = new Set();
  if (iifeWindowExport) exported.add(iifeWindowExport);
  for (let i = 0; i < codeLines.length; i++) {
    const line = codeLines[i];
    // 任何显式 window.X = ... 赋值都是对外导出符号
    for (const wm of line.matchAll(/\b(?:window|globalThis|self)\.([A-Za-z_$][\w$]*)\s*=/g)) {
      exported.add(wm[1]);
    }
    const indent = line.match(/^ */)?.[0].length ?? 0;
    const isTopLevel = indent === 0;
    const isIifeMember = isIife && indent === 2;
    if (!isTopLevel && !isIifeMember) continue;
    const m = /^ *(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|^ *(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=|^ *(?:window|globalThis|self)\.([A-Za-z_$][\w$]*)\s*=/.exec(line);
    if (!m) continue;
    const name = m[1] || m[2] || m[3];
    if (!name) continue;
    const isExported = Boolean(m[3]) || (!isIife && isTopLevel);
    if (isExported) exported.add(name);
    decls.push({ name, start: i + 1, end: codeLines.length, isExported, isTopLevel, indent });
  }
  // 识别 Object.assign(window, { foo, bar: ... }) 仅顶层键作为导出符号（忽略嵌套对象字段）
  for (const m of codeOnly.matchAll(/\bObject\.assign\(\s*(?:window|globalThis|self)\s*,\s*\{/g)) {
    const startIdx = (m.index ?? 0) + m[0].length;
    let depth = 0, topOnly = '';
    for (let k = startIdx; k < codeOnly.length; k++) {
      const c = codeOnly[k];
      if (c === '{' || c === '(' || c === '[') { depth++; continue; }
      if (c === '}' || c === ')' || c === ']') {
        if (depth === 0 && c === '}') break;
        depth--; continue;
      }
      if (depth === 0) topOnly += c;
    }
    for (const part of topOnly.split(',')) {
      const km = /^\s*([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(part);
      if (km) exported.add(km[1]);
    }
  }
  for (let i = 0; i < decls.length; i++) {
    const cur = decls[i];
    for (let j = i + 1; j < decls.length; j++) {
      if (decls[j].indent <= cur.indent) { cur.end = decls[j].start - 1; break; }
    }
  }
  const hasSideEffect = GLOBAL_SIDE_EFFECT_RE.test(noComments);
  return { decls, exported, isIife, iifeWindowExport, codeLines, rawLines, hasSideEffect };
}

function enclosingDeclAt(parsed, lineNo) {
  let best = null;
  for (const d of parsed.decls) {
    if (lineNo >= d.start && lineNo <= d.end) {
      if (!best || d.start >= best.start) best = d;
    }
  }
  return best;
}

/** 从文件内一组起始符号沿「谁调用了它」做文件内反向闭包，返回最终对外可见的导出符号集。 */
function expandIntraFileExports(parsed, seedNames) {
  const reached = new Set(seedNames);
  const declBodies = parsed.decls.map((d) => ({
    decl: d,
    body: parsed.codeLines.slice(d.start - 1, d.end).join('\n'),
  }));
  let changed = true;
  while (changed) {
    changed = false;
    for (const { decl, body } of declBodies) {
      if (reached.has(decl.name)) continue;
      for (const sym of reached) {
        if (sym.length < 3) continue;
        if (new RegExp(`\\b${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(body)) {
          reached.add(decl.name);
          changed = true;
          break;
        }
      }
    }
  }
  // 检查 window.X = ... 导出行或 IIFE 返回对象是否引用了 reached 里的符号
  const exportsHit = new Set();
  for (const name of reached) {
    if (parsed.exported.has(name)) exportsHit.add(name);
  }
  const fullCode = parsed.codeLines.join('\n');
  for (const expName of parsed.exported) {
    if (exportsHit.has(expName)) continue;
    const assignRe = new RegExp(`\\b(?:window|globalThis|self)\\.${expName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=([^;\\n]+)`, 'g');
    for (const m of fullCode.matchAll(assignRe)) {
      for (const sym of reached) {
        if (sym.length >= 3 && new RegExp(`\\b${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(m[1])) {
          exportsHit.add(expName);
          break;
        }
      }
    }
  }
  // 若整个文件是 window.foo = (() => { ... })()，内部任何改动且未另行归属到别的导出时，归属到 foo
  if (parsed.iifeWindowExport && !exportsHit.size && reached.size > 0) {
    exportsHit.add(parsed.iifeWindowExport);
  }
  return { reached, exportsHit };
}

function buildWebSourceGraph(webDir) {
  const indexPath = join(webDir, 'index.html');
  const modules = new Map();
  const fileToModule = new Map();
  const moduleDependents = new Map();
  const moduleSettingsRoutes = new Map();
  const moduleEagerCallers = new Map();
  const eagerScripts = new Set();
  const eagerStyles = new Set();
  const dynamicScripts = new Set();
  const jsFiles = new Map();
  const appViewSymbols = new Map();
  let indexHtml = '';
  try { indexHtml = readFileSync(indexPath, 'utf8'); } catch { /* 缺失 index.html */ }

  const addDep = (dep, dependent) => {
    const set = moduleDependents.get(dep) ?? new Set();
    set.add(dependent);
    moduleDependents.set(dep, set);
  };
  const normPublicAsset = (href) => {
    const clean = String(href ?? '').split(/[?#]/)[0].trim();
    if (!clean.startsWith('/') || clean.startsWith('//')) return null;
    const rel = `apps/web/public${clean}`;
    return NON_VISUAL_PUBLIC_FILE.test(rel) ? null : rel;
  };

  if (indexHtml) {
    const tplMatch = /<template\s+id=["']route-modules["'][^>]*>([\s\S]*?)<\/template>/i.exec(indexHtml);
    if (tplMatch) {
      for (const m of tplMatch[1].matchAll(/<script\b([^>]*)>/gi)) {
        const attrs = m[1];
        const mod = /\bdata-route-module=["']([^"']+)["']/i.exec(attrs)?.[1];
        const src = /\bsrc=["']([^"']+)["']/i.exec(attrs)?.[1];
        if (!mod || !src) continue;
        const file = normPublicAsset(src);
        if (!file) continue;
        const shared = /\bdata-route-kind=["']shared["']/i.test(attrs);
        const deps = (/\bdata-route-dependencies=["']([^"']+)["']/i.exec(attrs)?.[1] ?? '').split(/\s+/).filter(Boolean);
        const softDeps = (/\bdata-route-soft-dependencies=["']([^"']+)["']/i.exec(attrs)?.[1] ?? '').split(/\s+/).filter(Boolean);
        modules.set(mod, { name: mod, file, shared, deps, softDeps });
        fileToModule.set(file, mod);
        for (const dep of [...deps, ...softDeps]) addDep(dep, mod);
      }
    }
    const outside = indexHtml
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<template\s+id=["'](?:route-modules|i18n-dicts)["'][^>]*>[\s\S]*?<\/template>/gi, ' ');
    for (const m of outside.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
      const file = normPublicAsset(m[1]);
      if (file && file.endsWith('.js')) eagerScripts.add(file);
    }
    for (const m of outside.matchAll(/<link\b([^>]*)>/gi)) {
      const attrs = m[1];
      if (!/\brel=["']stylesheet["']/i.test(attrs)) continue;
      const href = /\bhref=["']([^"']+)["']/i.exec(attrs)?.[1];
      const file = normPublicAsset(href);
      if (file && file.endsWith('.css')) eagerStyles.add(file);
    }
  }

  const hasGraph = modules.size > 0 || eagerScripts.size > 0 || eagerStyles.size > 0;
  try {
    for (const entry of readdirSync(webDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      const rel = `apps/web/public/${entry.name}`;
      if (NON_VISUAL_PUBLIC_FILE.test(rel) || /\.(?:test|spec|min)\.js$/i.test(entry.name)) continue;
      let raw;
      try { raw = readFileSync(join(webDir, entry.name), 'utf8'); } catch { continue; }
      const noComments = stripJsCommentsPreserveLines(raw);
      const codeOnly = stripJsCommentsAndStringsPreserveLines(raw);
      const parsed = parseJsSymbols(noComments, codeOnly);
      jsFiles.set(rel, { raw, noComments, codeOnly, parsed });
    }
  } catch { /* 读目录失败 */ }

  // 扫描动态加载脚本与 piRouteModules.ensure / ensureSectionModule 调用
  const mountedJs = () => new Set([...fileToModule.keys(), ...eagerScripts, ...dynamicScripts]);
  for (const [rel, info] of jsFiles) {
    if (hasGraph && !fileToModule.has(rel) && !eagerScripts.has(rel)) continue;
    for (const m of info.noComments.matchAll(/["'](\/[a-z0-9][a-z0-9_.-]*\.js)(?:\?[^"']*)?["']/gi)) {
      const target = normPublicAsset(m[1]);
      if (target && jsFiles.has(target) && !fileToModule.has(target) && !eagerScripts.has(target)) {
        dynamicScripts.add(target);
      }
    }
  }
  const activeJs = mountedJs();
  for (const [rel, info] of jsFiles) {
    if (hasGraph && !activeJs.has(rel)) continue;
    const callerMod = fileToModule.get(rel);
    const lines = info.noComments.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const m of line.matchAll(/(?:piRouteModules\.ensure|ensureSectionModule)\(\s*["']([a-z0-9-]+)["']\s*\)/g)) {
        const targetMod = m[1];
        if (rel === 'apps/web/public/settings.js') {
          const set = moduleSettingsRoutes.get(targetMod) ?? new Set();
          if (line.includes('ensureSectionModule')) {
            set.add(`/settings/${targetMod.replace(/-/g, '')}`);
          } else {
            const owner = enclosingDeclAt(info.parsed, i + 1)?.name ?? '';
            const sample = `${owner}\n${line}`;
            let hit = false;
            for (const [re, targets] of SETTINGS_SECTION_PATTERNS) {
              if (re.test(sample)) { for (const r of targets) set.add(r); hit = true; }
            }
            if (!hit) set.add('/settings');
          }
          moduleSettingsRoutes.set(targetMod, set);
        } else if (callerMod && callerMod !== targetMod) {
          addDep(targetMod, callerMod);
        } else if (rel !== 'apps/web/public/app.js' && rel !== 'apps/web/public/route-loader.js') {
          const set = moduleEagerCallers.get(targetMod) ?? new Set();
          set.add(rel);
          moduleEagerCallers.set(targetMod, set);
        }
      }
    }
  }

  // 解析 app.js 中 ui.view === "<view>" 对应的直接渲染函数（例如 artifacts -> renderArtifacts）
  const appInfo = jsFiles.get('apps/web/public/app.js');
  if (appInfo) {
    for (const line of appInfo.noComments.split('\n')) {
      const vm = /ui\.view\s*===\s*["']([a-z0-9-]+)["']/.exec(line);
      if (!vm) continue;
      const view = vm[1];
      for (const fn of line.matchAll(/\b(render[A-Z][A-Za-z0-9_]*)\s*\(/g)) {
        if (fn[1] !== 'renderRouteFeature' && fn[1] !== 'renderMain') {
          appViewSymbols.set(fn[1], view);
        }
      }
    }
  }

  return {
    webDir, hasGraph, indexHtml, modules, fileToModule, moduleDependents,
    moduleSettingsRoutes, moduleEagerCallers, eagerScripts, eagerStyles,
    dynamicScripts, jsFiles, appViewSymbols,
  };
}

function viewToRoutes(view, routes) {
  const routeSet = new Set(routes);
  if (view === 'rt') return routeSet.has('/rt') ? ['/rt'] : [];
  if (view === 'rt-new') return routeSet.has('/rt/new') ? ['/rt/new'] : [];
  if (view === 'rt-room' || view === 'rt-room-new') return routeSet.has('/rt/room/new') ? ['/rt/room/new'] : ['/rt/room/new'];
  if (view === 'rt-compare') return routes.filter((r) => r.startsWith('/rt/compare/'));
  if (view === 'note-relations') return routes.filter((r) => r.startsWith('/notes/relations'));
  const direct = `/${view}`;
  if (routeSet.has(direct)) return [direct];
  return routes.filter((r) => r.startsWith(`${direct}/`)).sort().slice(0, 1);
}

function moduleToRoutes(modName, graph, routes) {
  const routeSet = new Set(routes);
  if (modName === 'rt-list') return routeSet.has('/rt') ? ['/rt'] : [];
  if (modName === 'rt-detail') return ['/rt/rt-0000000000000001'];
  if (modName === 'rt-new') return routeSet.has('/rt/new') ? ['/rt/new'] : ['/rt/new'];
  if (modName === 'room') return ['/rt/room/new'];
  if (modName === 'runtimes') return routeSet.has('/runtimes') ? ['/runtimes'] : [];
  if (modName === 'settings') return routeSet.has('/settings') ? ['/settings'] : [];
  if (DYNAMIC_ROUTE_MODULES.has(modName)) return viewToRoutes(modName, routes);
  // settings.js 通过 ensureSectionModule("design-harness") 挂的子模块 -> /settings/designharness
  const settingsHits = [...(graph.moduleSettingsRoutes.get(modName) ?? [])].filter((r) => routeSet.has(r));
  if (settingsHits.length) return settingsHits.sort();
  // 如 memory-architecture -> /memory/architecture
  const slashRoute = `/${modName.replace(/-/g, '/')}`;
  if (routeSet.has(slashRoute)) return [slashRoute];
  const direct = `/${modName}`;
  if (routeSet.has(direct)) return [direct];
  const prefixed = routes.filter((r) => r.startsWith(`${direct}/`)).sort();
  return prefixed.length ? [prefixed[0]] : [];
}

function routeFamily(route) {
  const parts = String(route).replace(/^#?\/+/, '').split('/').filter(Boolean);
  if (!parts.length) return '/';
  if (parts[0] === 'settings' && parts[1]) return `settings/${parts[1]}`;
  return parts[0];
}

function rankWeightedRoutes(weightMap) {
  return [...weightMap.entries()]
    .sort((a, b) => (b[1] - a[1]) || (a[0].length - b[0].length) || a[0].localeCompare(b[0]))
    .map(([r]) => r);
}

function resolveSharedModuleRoutes(modName, graph, routes) {
  const routeSet = new Set(routes);
  const directSlash = `/${modName.replace(/-/g, '/')}`;
  const weights = new Map();
  const addWeight = (r, w = 1) => weights.set(r, (weights.get(r) ?? 0) + w);
  if (routeSet.has(directSlash)) addWeight(directSlash, 4);

  const visited = new Set([modName]);
  const queue = [modName];
  let reachedAnyDependent = false;
  while (queue.length) {
    const cur = queue.shift();
    for (const sRoute of graph.moduleSettingsRoutes.get(cur) ?? []) {
      reachedAnyDependent = true;
      if (routeSet.has(sRoute)) addWeight(sRoute, 2);
    }
    for (const dep of graph.moduleDependents.get(cur) ?? []) {
      reachedAnyDependent = true;
      if (visited.has(dep)) continue;
      visited.add(dep);
      const info = graph.modules.get(dep);
      if (info && !info.shared) {
        for (const r of moduleToRoutes(dep, graph, routes)) addWeight(r, 2);
      } else {
        queue.push(dep);
      }
    }
    for (const eagerFile of graph.moduleEagerCallers.get(cur) ?? []) {
      reachedAnyDependent = true;
      const traced = traceEagerJsSymbols(eagerFile, null, graph, routes);
      for (const r of traced.routes) addWeight(r, 1);
    }
  }
  return { reachedAnyDependent, weights };
}

function scopeSettingsLines(info, lineNumbers, routes) {
  const routeSet = new Set(routes);
  const matched = new Set();
  for (const ln of lineNumbers) {
    const owner = enclosingDeclAt(info.parsed, ln)?.name ?? '';
    const line = info.noComments.split('\n')[ln - 1] ?? '';
    const sample = `${owner}\n${line}`;
    let hit = false;
    for (const m of sample.matchAll(/#(\/settings(?:\/[a-z][a-z0-9_-]*)?)/g)) {
      if (routeSet.has(m[1])) { matched.add(m[1]); hit = true; }
    }
    for (const m of sample.matchAll(/ensureSectionModule\(\s*["']([a-z0-9-]+)["']\s*\)/g)) {
      const r = `/settings/${m[1].replace(/-/g, '')}`;
      if (routeSet.has(r)) { matched.add(r); hit = true; }
    }
    for (const [re, targets] of SETTINGS_SECTION_PATTERNS) {
      if (re.test(sample)) {
        for (const r of targets) if (routeSet.has(r)) { matched.add(r); hit = true; }
      }
    }
    if (!hit && routeSet.has('/settings')) matched.add('/settings');
  }
  return [...matched].sort();
}

function traceEagerJsSymbols(startFile, seedSymbols, graph, routes) {
  const startInfo = graph.jsFiles.get(startFile);
  if (!startInfo) return { kind: 'unmounted', routes: [], reason: `找不到脚本 ${startFile}` };
  let exportsToTrace;
  if (seedSymbols === null) {
    exportsToTrace = new Set([...startInfo.parsed.exported].filter((s) => s.length >= 3));
  } else {
    const { exportsHit } = expandIntraFileExports(startInfo.parsed, seedSymbols);
    exportsToTrace = new Set([...exportsHit].filter((s) => s.length >= 3));
  }
  if (!exportsToTrace.size) {
    if (startInfo.parsed.hasSideEffect) {
      return { kind: 'global', routes: [], reason: `全站脚本 ${startFile} 含顶层副作用，无法映射到具体页面` };
    }
    return { kind: 'unmounted', routes: [], reason: `脚本 ${startFile} 改动代码未导出或未被任何页面引用` };
  }

  const mountedJs = new Set([...graph.fileToModule.keys(), ...graph.eagerScripts, ...graph.dynamicScripts]);
  const routeWeights = new Map();
  const addWeight = (r, w = 1) => routeWeights.set(r, (routeWeights.get(r) ?? 0) + w);
  const visitedNode = new Set();
  const queue = [{ file: startFile, symbols: [...exportsToTrace], depth: 0 }];
  let foundExternalRef = false;
  let hitGlobalShell = false;

  while (queue.length) {
    const { file, symbols, depth } = queue.shift();
    if (depth > 4) continue;
    const validSyms = symbols.filter((s) => s.length >= 3 && !visitedNode.has(`${file}:${s}`));
    if (!validSyms.length) continue;
    for (const s of validSyms) visitedNode.add(`${file}:${s}`);
    const symRe = new RegExp(`\\b(?:${validSyms.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`);

    for (const [otherFile, info] of graph.jsFiles) {
      if (otherFile === file) continue;
      if (graph.hasGraph && !mountedJs.has(otherFile)) continue;
      if (!symRe.test(info.codeOnly)) continue;
      foundExternalRef = true;

      // 找到所有命中行号
      const hitLines = [];
      for (let i = 0; i < info.parsed.codeLines.length; i++) {
        if (symRe.test(info.parsed.codeLines[i])) hitLines.push(i + 1);
      }
      if (!hitLines.length) continue;

      if (otherFile === 'apps/web/public/app.js') {
        let allViewScoped = true;
        const appLines = info.noComments.split('\n');
        for (const ln of hitLines) {
          const line = appLines[ln - 1] ?? '';
          const vm = /ui\.view\s*===\s*["']([a-z0-9-]+)["']/.exec(line);
          let view = vm?.[1];
          if (!view) {
            for (const s of validSyms) {
              if (graph.appViewSymbols.has(s) && new RegExp(`\\b${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(line)) {
                view = graph.appViewSymbols.get(s);
                break;
              }
            }
          }
          if (view) {
            for (const r of viewToRoutes(view, routes)) addWeight(r, 3);
          } else {
            allViewScoped = false;
          }
        }
        if (!allViewScoped) hitGlobalShell = true;
        continue;
      }

      const slug = posix.basename(otherFile).replace(/\.js$/, '');
      if (CORE_WEB_SHELL_SLUGS.has(slug)) {
        hitGlobalShell = true;
        continue;
      }

      if (graph.fileToModule.has(otherFile)) {
        const modName = graph.fileToModule.get(otherFile);
        const modInfo = graph.modules.get(modName);
        if (otherFile === 'apps/web/public/settings.js') {
          const scoped = scopeSettingsLines(info, hitLines, routes);
          for (const r of scoped) addWeight(r, hitLines.length * (depth === 0 ? 2 : 1));
        } else if (modInfo?.shared) {
          const resolved = resolveSharedModuleRoutes(modName, graph, routes);
          for (const [r, w] of resolved.weights) addWeight(r, Math.max(1, hitLines.length) * (depth === 0 ? 2 : 1) + w - 1);
        } else {
          for (const r of moduleToRoutes(modName, graph, routes)) addWeight(r, hitLines.length * (depth === 0 ? 2 : 1));
        }
        continue;
      }

      // 另一个常驻脚本：沿其内部调用链上推到导出符号后继续 BFS
      const enclosingNames = new Set();
      for (const ln of hitLines) {
        const d = enclosingDeclAt(info.parsed, ln);
        if (d) enclosingNames.add(d.name);
      }
      if (enclosingNames.size) {
        const { exportsHit } = expandIntraFileExports(info.parsed, enclosingNames);
        if (exportsHit.size) queue.push({ file: otherFile, symbols: [...exportsHit], depth: depth + 1 });
      }
    }
  }

  if (!foundExternalRef) {
    if (startInfo.parsed.hasSideEffect) {
      return { kind: 'global', routes: [], reason: `全站脚本 ${startFile} 含顶层副作用，无法映射到具体页面` };
    }
    return { kind: 'unmounted', routes: [], reason: `改动的符号（${[...exportsToTrace].slice(0, 3).join('、')}）未被任何已挂载页面引用` };
  }

  const ranked = rankWeightedRoutes(routeWeights);
  const families = new Set(ranked.map(routeFamily));
  if (hitGlobalShell || families.size >= ROUTE_FAMILY_GLOBAL_THRESHOLD) {
    return { kind: 'global', routes: [], reason: `改动的前端文件（${startFile}）属于全站公共壳/多页面共享模块，无法映射到具体页面` };
  }
  if (ranked.length > 0) return { kind: 'specific', routes: ranked };
  return { kind: 'unmappable', routes: [], reason: `改动的前端文件（${startFile}）无法映射到具体页面` };
}

function extractSelectorTokens(selector) {
  const clean = selector.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  const tokens = [];
  for (const m of clean.matchAll(/\.([A-Za-z_-][A-Za-z0-9_-]*)/g)) tokens.push({ kind: 'class', name: m[1] });
  for (const m of clean.matchAll(/#([A-Za-z_-][A-Za-z0-9_-]*)/g)) tokens.push({ kind: 'id', name: m[1] });
  for (const m of clean.matchAll(/\[(data-[A-Za-z0-9_-]+)/g)) tokens.push({ kind: 'data', name: m[1] });
  return tokens;
}

function lookupCssTokenRoutes(token, graph, routes, sharedRoutes) {
  const escaped = token.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 匹配独立类名/ID/data属性（避免 foo 误匹配 foobar）
  const exactRe = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`);
  // 支持模板字符串动态前缀（如 `dh-${x}`）
  const prefixMatch = /^([a-z][a-z0-9]*-)/i.exec(token.name);
  const dynPrefixRe = prefixMatch ? new RegExp(`(?:\`|["'])${prefixMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\$\\{|["']\\s*\\+)`) : null;

  const mountedJs = new Set([...graph.fileToModule.keys(), ...graph.eagerScripts, ...graph.dynamicScripts]);
  let hitIndexShell = false;
  let hitAnyRef = false;
  const routeWeights = new Map();
  const addWeight = (r, w = 1) => routeWeights.set(r, (routeWeights.get(r) ?? 0) + w);

  if (graph.indexHtml) {
    const shell = graph.indexHtml
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<template[\s\S]*?<\/template>/gi, ' ');
    if (exactRe.test(shell)) { hitIndexShell = true; hitAnyRef = true; }
  }

  for (const [rel, info] of graph.jsFiles) {
    if (graph.hasGraph && !mountedJs.has(rel)) continue;
    const matchedExact = exactRe.test(info.noComments);
    const matchedDyn = !matchedExact && dynPrefixRe ? dynPrefixRe.test(info.noComments) : false;
    if (!matchedExact && !matchedDyn) continue;
    hitAnyRef = true;

    const lines = info.noComments.split('\n');
    const hitLines = [];
    const re = matchedExact ? exactRe : dynPrefixRe;
    for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hitLines.push(i + 1);

    if (rel === 'apps/web/public/app.js') {
      hitIndexShell = true;
      continue;
    }
    const slug = posix.basename(rel).replace(/\.js$/, '');
    if (CORE_WEB_SHELL_SLUGS.has(slug)) {
      hitIndexShell = true;
      continue;
    }
    if (graph.fileToModule.has(rel)) {
      const modName = graph.fileToModule.get(rel);
      const modInfo = graph.modules.get(modName);
      if (rel === 'apps/web/public/settings.js') {
        for (const r of scopeSettingsLines(info, hitLines, routes)) addWeight(r, hitLines.length);
      } else if (modInfo?.shared) {
        if (!sharedRoutes.has(modName)) sharedRoutes.set(modName, resolveSharedModuleRoutes(modName, graph, routes).weights);
        for (const [r, w] of sharedRoutes.get(modName)) addWeight(r, hitLines.length + w);
      } else {
        for (const r of moduleToRoutes(modName, graph, routes)) addWeight(r, hitLines.length);
      }
      continue;
    }
    // 常驻脚本：从使用该 class/id 的函数沿符号引用链往上追
    const seedSyms = new Set();
    for (const ln of hitLines) {
      const d = enclosingDeclAt(info.parsed, ln);
      if (d) seedSyms.add(d.name);
    }
    const traced = traceEagerJsSymbols(rel, seedSyms.size ? seedSyms : null, graph, routes);
    if (traced.kind === 'specific') {
      for (const r of traced.routes) addWeight(r, hitLines.length);
    } else if (traced.kind === 'global') {
      hitIndexShell = true;
    }
  }

  if (!hitAnyRef) return { kind: 'unmounted', routes: [] };
  const ranked = rankWeightedRoutes(routeWeights);
  const families = new Set(ranked.map(routeFamily));
  if (hitIndexShell || families.size >= ROUTE_FAMILY_GLOBAL_THRESHOLD) {
    return { kind: 'global', routes: [] };
  }
  if (ranked.length > 0) return { kind: 'specific', routes: ranked };
  return { kind: 'unmappable', routes: [] };
}

function traceCssSelectors(selectors, graph, routes) {
  let hasGlobal = false;
  let hasUnmappable = false;
  const routeWeights = new Map();
  const tokenRoutes = new Map();
  const sharedRoutes = new Map();
  const addWeight = (r, w = 1) => routeWeights.set(r, (routeWeights.get(r) ?? 0) + w);

  for (const rawSel of selectors) {
    const clean = rawSel.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (!clean || clean.startsWith('@')) continue;
    for (const branch of clean.split(',').map((s) => s.trim()).filter(Boolean)) {
      const tokens = extractSelectorTokens(branch);
      if (!tokens.length) { hasGlobal = true; continue; }
      // 同一条复合/后代选择器（如 .notes-list .btn）取最窄约束：任一必需 token 未被引用则该选择器不生效，否则取最具体的页面集合
      let branchUnmounted = false;
      let narrowestRoutes = null;
      let branchUnmappable = false;
      for (const tok of tokens) {
        if (!tokenRoutes.has(tok.name)) tokenRoutes.set(tok.name, lookupCssTokenRoutes(tok, graph, routes, sharedRoutes));
        const res = tokenRoutes.get(tok.name);
        if (res.kind === 'unmounted') { branchUnmounted = true; break; }
        if (res.kind === 'specific') {
          if (!narrowestRoutes || res.routes.length < narrowestRoutes.length) narrowestRoutes = res.routes;
        } else if (res.kind === 'unmappable') {
          branchUnmappable = true;
        }
      }
      if (branchUnmounted) continue;
      if (narrowestRoutes && narrowestRoutes.length) {
        for (const r of narrowestRoutes) addWeight(r, 1);
      } else if (branchUnmappable) {
        hasUnmappable = true;
      } else {
        hasGlobal = true;
      }
    }
  }

  if (hasGlobal) return { kind: 'global', routes: [], reason: '改动的样式命中全站公共选择器，无法映射到具体页面' };
  const ranked = rankWeightedRoutes(routeWeights);
  const families = new Set(ranked.map(routeFamily));
  if (families.size >= ROUTE_FAMILY_GLOBAL_THRESHOLD) {
    return { kind: 'global', routes: [], reason: '改动的样式跨多个页面共享，无法映射到具体页面' };
  }
  if (ranked.length > 0) return { kind: 'specific', routes: ranked };
  if (hasUnmappable) return { kind: 'unmappable', routes: [], reason: '改动的样式无法映射到具体页面' };
  return { kind: 'unmounted', routes: [], reason: '改动的 CSS 选择器未被任何已挂载页面引用' };
}

function traceCssFile(root, file, graph, routes, base, src) {
  if (graph.hasGraph && !graph.eagerStyles.has(file)) {
    return { path: file, kind: 'unmounted', routes: [], reason: `样式文件 ${file} 未在 index.html 中挂载` };
  }
  const hunks = gitDiffHunks(root, file, base, src);
  let text = '';
  try { text = readFileSync(join(root, file), 'utf8'); } catch { return { path: file, kind: 'unmounted', routes: [] }; }
  const lines = text.split('\n');
  const selectors = new Set();
  if (hunks) {
    const tokA = lines.findIndex((l) => /TOKENS:BEGIN/.test(l)) + 1;
    const tokB = lines.findIndex((l) => /TOKENS:END/.test(l)) + 1;
    for (const hunk of hunks) {
      const end = hunk.start + Math.max(1, hunk.count) - 1;
      if (tokA > 0 && tokB >= tokA && hunk.start <= tokB && end >= tokA) {
        return { path: file, kind: 'global', routes: [], reason: '改动了全站设计 Token（TOKENS 区段），无法映射到具体页面' };
      }
      const removedTrimmed = new Set(hunk.removed.map((l) => l.trim()));
      const addedTrimmed = new Set(hunk.added.map((l) => l.trim()));
      for (let ln = hunk.start; ln <= Math.min(end, lines.length); ln++) {
        if (removedTrimmed.has(lines[ln - 1].trim())) continue;
        const t = lines[ln - 1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
        if (!t || t === '}' || t.startsWith('@')) continue;
        const sel = enclosingCssSelector(lines, ln);
        if (sel && !sel.startsWith('@')) selectors.add(sel);
      }
      for (const rem of hunk.removed) {
        if (addedTrimmed.has(rem.trim())) continue;
        const t = rem.replace(/\/\*[\s\S]*?\*\//g, '').trim();
        if (!t || t === '}' || t.startsWith('@')) continue;
        const brace = t.indexOf('{');
        if (brace >= 0) {
          const sel = t.slice(0, brace).trim();
          if (sel && !sel.startsWith('@')) selectors.add(sel);
        }
      }
    }
  } else {
    // 新增/无 diff 的样式表：扫描整份文件的顶层选择器
    for (let ln = 1; ln <= lines.length; ln++) {
      const t = lines[ln - 1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
      if (!t || t.startsWith('@')) continue;
      if (t.includes('{')) {
        const sel = enclosingCssSelector(lines, ln);
        if (sel && !sel.startsWith('@')) selectors.add(sel);
      }
    }
  }
  if (!selectors.size) {
    return { path: file, kind: 'ignored', routes: [], reason: '样式表仅含注释或空白改动' };
  }
  const traced = traceCssSelectors(selectors, graph, routes);
  return { path: file, ...traced };
}

function traceIndexHtmlFile(root, file, graph, routes, base, src, traceOne) {
  const gitRepo = src?.rev ? src.repo : root;
  const targetRev = src?.rev ?? 'WORKTREE';
  const ref = base || gitIn(gitRepo, ['merge-base', src?.rev ?? 'HEAD', 'main']).stdout.trim();
  if (ref && versionOnlyHtmlChange(readAt(gitRepo, ref, file), readAt(gitRepo, targetRev, file))) {
    return { path: file, kind: 'ignored', routes: [], reason: '入口页仅更新资源版本号，无界面视觉改动' };
  }
  const hunks = gitDiffHunks(root, file, base, src);
  if (!hunks) {
    return { path: file, kind: 'global', routes: [], reason: '入口页 index.html 改动影响全站公共壳，无法映射到具体页面' };
  }
  const changedLines = [];
  for (const h of hunks) {
    for (const l of [...h.added, ...h.removed]) {
      const t = l.replace(/<!--[\s\S]*?-->/g, '').trim();
      if (!t || /^<\/?template\b[^>]*>$/i.test(t)) continue;
      changedLines.push(t);
    }
  }
  if (!changedLines.length) {
    return { path: file, kind: 'ignored', routes: [], reason: '入口页仅含注释或空白改动' };
  }
  const referencedAssets = new Set();
  let onlyAssetTags = true;
  for (const line of changedLines) {
    const scriptM = /^<script\b[^>]*\bsrc=["']([^"'?#]+)(?:[?#][^"']*)?["'][^>]*>(?:<\/script>)?$/i.exec(line);
    const linkM = /^<link\b[^>]*\bhref=["']([^"'?#]+)(?:[?#][^"']*)?["'][^>]*>$/i.exec(line);
    const rawHref = scriptM?.[1] ?? (linkM && /\brel=["']stylesheet["']/i.test(line) ? linkM[1] : null);
    if (!rawHref || !rawHref.startsWith('/')) { onlyAssetTags = false; break; }
    const rel = `apps/web/public${rawHref}`;
    if (!NON_VISUAL_PUBLIC_FILE.test(rel)) referencedAssets.add(rel);
  }
  if (!onlyAssetTags) {
    return { path: file, kind: 'global', routes: [], reason: '入口页 index.html 改动了公共壳结构，无法映射到具体页面' };
  }
  if (!referencedAssets.size) {
    return { path: file, kind: 'ignored', routes: [], reason: '入口页仅改动非视觉资源标签' };
  }
  const routeWeights = new Map();
  let anyGlobal = false;
  let anyUnmappable = false;
  for (const asset of referencedAssets) {
    const sub = traceOne(asset, true);
    if (sub.kind === 'specific') {
      for (const r of sub.routes) routeWeights.set(r, (routeWeights.get(r) ?? 0) + 1);
    } else if (sub.kind === 'global') anyGlobal = true;
    else if (sub.kind === 'unmappable') anyUnmappable = true;
  }
  if (anyGlobal) return { path: file, kind: 'global', routes: [], reason: '入口页挂载的资源属于全站公共壳，无法映射到具体页面' };
  const ranked = rankWeightedRoutes(routeWeights);
  if (ranked.length) return { path: file, kind: 'specific', routes: ranked };
  if (anyUnmappable) return { path: file, kind: 'unmappable', routes: [], reason: '入口页挂载的资源无法映射到具体页面' };
  return { path: file, kind: 'unmounted', routes: [], reason: '入口页仅挂载了尚未被任何页面引用的脚本或样式' };
}

/**
 * 纯源码反向引用链定位（heji-web）：
 * 解析 index.html（route-modules 与常驻 script/link）、app.js 视图挂载、以及 JS/CSS 跨文件符号与选择器反向引用链，
 * 算出本次改动真正触达的具体页面路由；不依赖手写 aliases 兜底，也不把未知改动退回到 /rt。
 */
export function traceMainSourceRoutes({ root, changed = [], routes = [], base, repo, rev }) {
  const src = rev && rev !== 'WORKTREE' && repo ? { repo, rev } : undefined;
  const webDir = join(root, 'apps/web/public');
  const graph = buildWebSourceGraph(webDir);
  const cache = new Map();

  const traceOne = (file, fromIndex = false) => {
    const cacheKey = `${file}:${fromIndex ? 1 : 0}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    const done = (res) => { cache.set(cacheKey, res); return res; };
    if (!/^apps\/web\/public\/[^/]+\.(?:js|css|html)$/i.test(file) || NON_VISUAL_PUBLIC_FILE.test(file)) {
      return done({ path: file, kind: 'ignored', routes: [] });
    }
    if (file === VERSIONED_HTML) {
      return done(traceIndexHtmlFile(root, file, graph, routes, base, src, traceOne));
    }
    if (file.endsWith('.css')) {
      if (!graph.hasGraph) {
        const picked = isGlobalMainFile(file) ? [] : mainRoutes(file, routes);
        return done(picked.length ? { path: file, kind: 'specific', routes: picked } : { path: file, kind: 'unmappable', routes: [], reason: '无法映射到具体页面' });
      }
      return done(traceCssFile(root, file, graph, routes, base, src));
    }
    if (!graph.hasGraph) {
      // 极简测试夹具（无真实 index.html 依赖图）：按路由前缀精确匹配，不走全局抽样兜底
      const picked = isGlobalMainFile(file) ? [] : mainRoutes(file, routes);
      return done(picked.length ? { path: file, kind: 'specific', routes: picked } : { path: file, kind: 'unmappable', routes: [], reason: '无法映射到具体页面' });
    }
    const mounted = graph.fileToModule.has(file) || graph.eagerScripts.has(file) || graph.dynamicScripts.has(file);
    if (!mounted) {
      return done({ path: file, kind: 'unmounted', routes: [], reason: `脚本 ${file} 未在 index.html 或任何页面模块中挂载` });
    }
    // 1. 路由模块（<template id="route-modules">）
    if (graph.fileToModule.has(file)) {
      const modName = graph.fileToModule.get(file);
      const modInfo = graph.modules.get(modName);
      if (file === 'apps/web/public/settings.js') {
        const scoped = scopeSettingsRoutes(root, file, routes, base, src);
        if (scoped?.length) return done({ path: file, kind: 'specific', routes: scoped });
        const fallback = routes.includes('/settings') ? ['/settings'] : [];
        return done(fallback.length ? { path: file, kind: 'specific', routes: fallback } : { path: file, kind: 'unmappable', routes: [], reason: '无法映射到具体页面' });
      }
      if (!modInfo?.shared) {
        const modRoutes = moduleToRoutes(modName, graph, routes);
        return done(modRoutes.length
          ? { path: file, kind: 'specific', routes: modRoutes }
          : { path: file, kind: 'unmappable', routes: [], reason: `路由模块 ${modName} 仅对应动态参数路由，无法映射到固定页面` });
      }
      const { reachedAnyDependent, weights } = resolveSharedModuleRoutes(modName, graph, routes);
      if (!reachedAnyDependent && !weights.size) {
        return done({ path: file, kind: 'unmounted', routes: [], reason: `共享模块 ${modName} 未被任何页面依赖或按需加载` });
      }
      const ranked = rankWeightedRoutes(weights);
      const families = new Set(ranked.map(routeFamily));
      if (families.size >= ROUTE_FAMILY_GLOBAL_THRESHOLD) {
        return done({ path: file, kind: 'global', routes: [], reason: `共享模块 ${modName} 跨多个页面共享，无法映射到具体页面` });
      }
      return done(ranked.length
        ? { path: file, kind: 'specific', routes: ranked }
        : { path: file, kind: 'unmappable', routes: [], reason: `共享模块 ${modName} 无法映射到固定页面` });
    }
    // 2. 常驻脚本
    const slug = posix.basename(file).replace(/\.js$/, '');
    if (CORE_WEB_SHELL_SLUGS.has(slug) || slug === 'app') {
      return done({ path: file, kind: 'global', routes: [], reason: `全站公共壳脚本 ${file} 无法映射到具体页面` });
    }
    const info = graph.jsFiles.get(file);
    if (!info) return done({ path: file, kind: 'unmounted', routes: [], reason: `找不到脚本 ${file}` });
    const hunks = fromIndex ? null : gitDiffHunks(root, file, base, src);
    let seedSymbols = null;
    if (hunks) {
      const targetInfo = src?.rev ? (() => {
        const revRaw = readAt(src.repo, src.rev, file);
        if (!revRaw) return info;
        const nc = stripJsCommentsPreserveLines(revRaw);
        const co = stripJsCommentsAndStringsPreserveLines(revRaw);
        return { raw: revRaw, noComments: nc, codeOnly: co, parsed: parseJsSymbols(nc, co) };
      })() : info;
      const seeds = new Set();
      let hasTopLevelExecHunk = false;
      for (const h of hunks) {
        const end = h.start + Math.max(1, h.count) - 1;
        let hitDecl = false;
        for (let ln = h.start; ln <= Math.min(end, targetInfo.parsed.codeLines.length); ln++) {
          const d = enclosingDeclAt(targetInfo.parsed, ln);
          if (d) { seeds.add(d.name); hitDecl = true; }
        }
        // 只采集顶层 / IIFE 一级声明或显式 window.* 导出，不把函数体内的局部 const 当成顶层符号
        for (const textLine of [...h.added, ...h.removed]) {
          const dm = /^ {0,2}(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|^\s*(?:window|globalThis|self)\.([A-Za-z_$][\w$]*)\s*=/.exec(textLine);
          if (dm) { seeds.add(dm[1] || dm[2]); hitDecl = true; }
        }
        if (!hitDecl && h.added.some((l) => l.trim() && !l.trim().startsWith('//') && !l.trim().startsWith('*'))) {
          hasTopLevelExecHunk = true;
        }
      }
      if (seeds.size) seedSymbols = seeds;
      else if (hasTopLevelExecHunk && targetInfo.parsed.hasSideEffect) {
        return done({ path: file, kind: 'global', routes: [], reason: `全站脚本 ${file} 改动了顶层执行逻辑，无法映射到具体页面` });
      }
      if (targetInfo !== info) graph.jsFiles.set(file, targetInfo);
    }
    const traced = traceEagerJsSymbols(file, seedSymbols, graph, routes);
    return done({ path: file, ...traced });
  };

  return { files: changed.map((f) => traceOne(f, false)) };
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

// 源码目录与浏览器里的挂载点不同。与 start-target 的隔离预览一致，不用文件名后缀猜测资源。
const STATIC_MOUNTS = new Map([
  ['apps/mobile-web', { source: 'src/', prefix: '/connect/' }],
  ['apps/homebrew', { source: 'web/', prefix: '/' }],
]);
function assetUrl(path) {
  if (path.startsWith('apps/web/public/')) return '/' + path.slice('apps/web/public/'.length);
  if (path === 'apps/homebrew/web/setup.html') return '/setup';
  const [, app, ...parts] = path.split('/');
  const rel = parts.join('/');
  const mount = STATIC_MOUNTS.get('apps/' + app);
  return mount && rel.startsWith(mount.source) ? mount.prefix + rel.slice(mount.source.length) : '/' + rel;
}

/** 应用的页面入口：根 index.html 是标准入口，也支持入口放在 src/index.html / public/index.html 的工程。 */
function appEntryRoutes(root, appDir) {
  return ['index.html', 'src/index.html', 'public/index.html']
    .filter(rel => existsSync(join(root, appDir, rel)))
    .map(rel => assetUrl(appDir + '/' + rel).replace(/index\.html$/, ''));
}

// 静态页的本地依赖图：只有引用到了改动文件的页面才归入该文件；不访问网络。
function staticPages(root, appDir, file) {
  const pages = [];
  const mount = STATIC_MOUNTS.get(appDir);
  const visit = (rel, seen = new Set()) => {
    if (rel === file) return true;
    if (seen.has(rel) || !rel.startsWith(`${appDir}/`)) return false;
    seen.add(rel);
    let text; try { text = readFileSync(join(root, rel), 'utf8'); } catch { return false; }
    const refs = [...text.matchAll(/(?:src|href)\s*=\s*["']([^"'#?]+)|(?:import\s*(?:[^;]*?from\s*)?|url\(\s*)["']([^"'#?]+)["']/g)].map(m => m[1] || m[2]);
    const candidates = (ref) => {
      if (!ref.startsWith('/')) return [posix.join(posix.dirname(rel), ref)];
      if (mount) return ref.startsWith(mount.prefix) ? [posix.join(appDir, mount.source, ref.slice(mount.prefix.length))] : [];
      return [posix.join(appDir, ref), posix.join(posix.dirname(rel), ref.slice(1))];
    };
    return refs.some(ref => !/^(?:[a-z]+:|\/\/)/i.test(ref) && candidates(ref).some(c => visit(c, seen)));
  };
  const walk = dir => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (e.name.startsWith('.') || ['node_modules', 'test', 'tests', 'dist', 'data'].includes(e.name)) continue;
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (e.isFile() && e.name.endsWith('.html') && visit(rel)) pages.push(assetUrl(rel).replace(/index\.html$/, ''));
    }
  };
  try { walk(mount ? posix.join(appDir, mount.source.slice(0, -1)) : appDir); } catch { return []; }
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
      const appDir = appId && `apps/${appId}`;
      if (appDir && existsSync(join(root, appDir))) {
        const registered = targets.find(t => t.workspace === appDir);
        const pages = staticPages(root, appDir, path);
        // 根 index.html 的应用沿用原口径：没被任何页面引用的新文件保持未挂载，绝不兜底首页；
        // 入口不在根 index.html 的工程（src/index.html、public/index.html 或自定义页面）才用入口页兜底。
        const pageList = pages.length || STATIC_MOUNTS.has(appDir) || existsSync(join(root, appDir, 'index.html')) ? pages : appEntryRoutes(root, appDir);
        required = pageList.flatMap(page => (page === '/' && subRoutes[appId]?.some(r => r !== '/') ? subRoutes[appId].filter(r => r !== '/').map(r => `#${r}`) : [page]).map(route => ({ appId: registered?.appId ?? appId, route, ...(!registered ? { dir: appDir } : {}), themes: registered?.themes ?? ['light', 'dark'] })));
      }
    }
    if (!required.length) reason = path === 'apps/mobile-web/src/guard.js' ? '仅在配对后的工作台注入，连接页未覆盖该脚本' : '无法从源码定位到可检查的应用页面';
    else if (required.length > maxRoutes) reason = `需要检查 ${required.length} 个页面，超过本次 ${maxRoutes} 页预算，未获得完整覆盖`;
    files.push({ path, targets: required, ...(reason ? { reason } : {}), ...(sampled ? { sampled: true } : {}) });
  }
  // 预算冲突时优先具体业务页，其次是影响范围小的文件。保持回执文件顺序，未完整检查的文件整份补查。
  const selected = new Map();
  const eligible = files.filter(f => !f.reason);
  if (new Set(eligible.flatMap(f => f.targets.map(key))).size > maxRoutes) {
    eligible.sort((a, b) => Number(!!a.sampled) - Number(!!b.sampled) || a.targets.length - b.targets.length);
  }
  for (const file of eligible) {
    const missing = file.targets.filter(t => !selected.has(key(t)));
    if (selected.size + missing.length > maxRoutes) { file.reason = '本次检查页面预算不足，未获得完整覆盖'; continue; }
    for (const t of missing) selected.set(key(t), { ...t, requiredAssets: [] });
    for (const t of file.targets) {
      const asset = assetUrl(file.path);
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
export function planGateTargets({ root, changed, routes, targets = [], subRoutes = {}, base, repo, rev, maxPages = GATE_MAX_PAGES, previousTargets = new Map() }) {
  const mapped = planPolishTargets({ root, changed, routes, targets, subRoutes, base, repo, rev, maxRoutes: Number.MAX_SAFE_INTEGER });
  const routeSet = new Set(routes);
  const sample = GLOBAL_SAMPLE_ROUTES.filter(r => routeSet.has(r));
  const files = mapped.files.map((f) => {
    if (f.targets.length) {
      // 上次受页数限制，接着上次末页查，避免小预算在前两组来回跳。旧结果只决定顺序，不合并成全量。
      const last = previousTargets.get(f.path)?.at(-1);
      const offset = last ? f.targets.findIndex(t => key(t) === key(last)) + 1 : 0;
      const wanted = f.targets.slice(offset).concat(f.targets.slice(0, offset));
      return { path: f.path, tier: f.sampled ? 'sample' : 'full', wanted };
    }
    if (f.path.startsWith('apps/web/public/')) {
      const pages = sample.length ? sample : [...routeSet].sort().slice(0, 3);
      if (pages.length) return { path: f.path, tier: 'sample', unmapped: true, wanted: pages.map(route => ({ appId: 'heji-web', route })) };
    } else {
      const appId = f.path.match(/^apps\/([a-z0-9-]+)\//)?.[1];
      const appDir = appId && `apps/${appId}`;
      const entries = appDir ? appEntryRoutes(root, appDir) : [];
      if (entries.length) {
        const registered = targets.find(t => t.workspace === appDir);
        const first = entries[0] === '/' && subRoutes[appId]?.find(r => r !== '/');
        return { path: f.path, tier: 'sample', unmapped: true, wanted: [{ appId: registered?.appId ?? appId, route: first ? `#${first}` : entries[0], ...(!registered ? { dir: appDir } : {}), themes: registered?.themes ?? ['light', 'dark'] }] };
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
        const asset = assetUrl(f.path);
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

/** 已到页面不代表所有接口状态都检查过。明确不适用可复用，缺回执则仍需补查。 */
export function missingStateReceipts(page) {
  if (page.initialOnly) return 0;
  const receipts = new Set((page.states ?? []).filter(s =>
    ['passed', 'not_applicable', 'not_run'].includes(s.status) || (s.status === 'failed' && page.ruled)
  ).map(s => JSON.stringify([s.viewport, s.theme, s.state])));
  let missing = 0;
  for (const viewport of ['phone', 'pc']) for (const theme of page.themes ?? ['light', 'dark']) {
    for (const state of ['loading', 'empty', 'error']) {
      if (!receipts.has(JSON.stringify([viewport, theme, state]))) missing++;
    }
  }
  return missing;
}

export function fileCoverage(file, results) {
  if (file.reason || !file.targets.length) return { status: 'skipped', reason: file.reason ?? '没有检查目标' };
  const found = file.targets.map(t => {
    const page = results.find(r => key(r) === key(t));
    // 该页所有组合均已探测，仅缺少其他文件。登录页、路由错误或检查中断时没有 checkedAssets。
    if (page?.status === 'skipped' && page.checkedAssets?.includes(assetUrl(file.path))) return { ...page, status: 'passed' };
    return page;
  });
  const failed = found.find(r => r?.status === 'failed');
  if (failed) return { status: 'failed', reason: failed.reason };
  if (found.some(r => !r || r.status !== 'passed')) return { status: 'skipped', reason: found.find(r => r?.status === 'skipped')?.reason ?? '目标页面未全部完成检查' };
  const incomplete = found.some(r => missingStateReceipts(r) || r.states?.some(s => s.status === 'not_run') || r.journeys?.some(s => ['not_run', 'failed'].includes(s.status)));
  const sampled = file.sampled || file.tier === 'sample' || found.some(r => r.initialOnly || r.states?.some(s => s.status === 'not_applicable'));
  return { status: 'passed', scope: sampled || file.dropped || incomplete ? 'sample' : 'full', ...(file.dropped || incomplete ? { incomplete: true } : {}) };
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
