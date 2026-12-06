import { readFile, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Context, Hono } from 'hono';
import { resolveRepoRoot } from './repo-root.js';
import type { DesignDriftSummary } from '@pi-agent/runtime-sessions';

export const DESIGN_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
// Stable IDs, fixed paths: this endpoint is not a general filesystem browser.
export const DESIGN_FILES = [
  ['入口说明','docs/design/README.md'], ['五条设计原则','docs/design/ui-principles.md'],
  ['人工检查项','docs/design/platform-baseline.md'], ['全局导航','docs/design/patterns/global-navigation.md'],
  ['页内标签','docs/design/patterns/in-page-tabs.md'], ['输入弹层','docs/design/patterns/input-sheet.md'],
  ['会话消息与折叠','docs/design/patterns/message-and-collapse.md'], ['主样式表','apps/web/public/styles.css'],
  ['应用风格说明','apps/web/.design/design-system.md'], ['变量快照','apps/web/.design/design-tokens.css'],
  ['历史问题基线','apps/web/.design/ratchet-baseline.json'], ['界面打磨流程','skills/platform/ui-design-refinement/SKILL.md'],
  ['变量同步工具','skills/platform/ui-design-refinement/scripts/style.mjs'], ['棘轮检查工具','scripts/design-ratchet.mjs'],
  ['规则复核工具','scripts/design-review.mjs'], ['文档检查','scripts/test/design-docs.test.mjs'],
  ['检查调度','scripts/test-plan.mjs'], ['后台 UI 评审','apps/web/src/self-heal/ui-review.ts'],
  ['界面裁定与升格机制','docs/requirements/self-heal/ui-rulings.md'], ['错题本实际样式','apps/wrong-book/styles.css'],
  ['错题本风格说明','apps/wrong-book/.design/design-system.md'], ['继承一致性门禁','scripts/test/design-ratchet.test.mjs'],
  ['对比度检查','scripts/test/design-contrast.test.mjs'], ['存量迁移工具','scripts/design-migrate.mjs'],
  ['变更日志','docs/design/CHANGELOG.md'],
  ['组件目录','docs/design/components/README.md'], ['标准页面','docs/design/standard-pages.md'],
] as const;
const MAX_BYTES = 2 * 1024 * 1024;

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
  return { generatedAt: now.toISOString(), source: 'serving-source', workspace: resolveRepoRoot(root), files, changelog, drift };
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
