// 回合检查与 attest 共用的目标规划及覆盖判定；只读源码，不执行候选代码。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

export const COVERAGE_VERSION = 2;
const key = t => `${t.appId}:${t.route}`;
const aliases = { 'design-harness': '/settings/designharness', 'runtime-new': '/rt/new', 'runtime-settings': '/runtimes' };
export function mainRoutes(file, routes) {
  if (!/^apps\/web\/public\/[^/]+\.(css|js|html)$/.test(file)) return [];
  const slug = posix.basename(file).replace(/\.[^.]+$/, '');
  if (['styles', 'app', 'index', 'navigation', 'theme', 'keyboard', 'phone-subpage', 'app-back', 'router-stack', 'route-loader'].includes(slug)) return [...new Set(routes)].sort();
  const prefix = aliases[slug] ?? `/${slug}`;
  return [...new Set(routes.filter(r => r === prefix || r.startsWith(`${prefix}/`)))].sort();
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

export function planPolishTargets({ root, changed, routes, targets = [], maxRoutes = 3, subRoutes = {} }) {
  const files = [];
  for (const path of changed) {
    let required = [], reason;
    if (path.startsWith('apps/web/public/')) {
      required = mainRoutes(path, routes).map(route => ({ appId: 'heji-web', route }));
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
    files.push({ path, targets: required, ...(reason ? { reason } : {}) });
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

export function fileCoverage(file, results) {
  if (file.reason || !file.targets.length) return { status: 'skipped', reason: file.reason ?? '没有检查目标' };
  const found = file.targets.map(t => results.find(r => key(r) === key(t)));
  const failed = found.find(r => r?.status === 'failed');
  if (failed) return { status: 'failed', reason: failed.reason };
  if (found.some(r => !r || r.status !== 'passed')) return { status: 'skipped', reason: found.find(r => r?.status === 'skipped')?.reason ?? '目标页面未全部完成检查' };
  return { status: 'passed' };
}
