/** 官网同步的真实依赖：heji.pro、GitHub Release、维护仓 main 上的官网文案、平台代办会话。逻辑在 heji-site-sync.ts。 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { originOf, type RuntimeSessionManager } from '@pi-agent/runtime-sessions';
import type { ModelInvocationPort } from '@pi-agent/model-port';
import { cleanReleaseNotes, HejiSiteSync, newerVersion } from './heji-site-sync.js';
import { HejiSiteHistory } from './heji-site-history.js';
import { launchPrioritizedSession } from './self-heal/executor.js';
import type { ProviderBalance } from './runtime-routes.js';
import type { ServiceNoticeInput } from './service-notifications.js';

const exec = promisify(execFile);
const REPOSITORY = 'example-user/pi-agent';
const SITE_REPOSITORY = 'example-user/heji-site';
const SITE = 'https://heji.pro';
const ACTIVE = new Set(['creating', 'running', 'waiting-input', 'stopping']);
const FAILED = new Set(['failed', 'interrupted']);

export async function createHejiSiteSync(input: {
  backgroundModels?: import("./background-models.js").BackgroundModels;
  repo: string; stateFile: string; port: ModelInvocationPort; runtime: RuntimeSessionManager;
  balances: (providers: string[]) => Promise<ProviderBalance[]>;
  notify: (notice: ServiceNoticeInput) => unknown;
}): Promise<HejiSiteSync> {
  const { repo, runtime } = input;
  const gh = async (...args: string[]) => (await exec('gh', args, { cwd: repo, timeout: 20_000, maxBuffer: 8 * 1024 * 1024 })).stdout;
  const show = async (path: string) => (await exec('git', ['-C', repo, 'show', `refs/heads/main:${path}`], { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 })).stdout;
  return new HejiSiteSync({
    stateFile: input.stateFile,
    port: input.port,
    onlineVersion: async () => {
      const response = await fetch(`${SITE}/version.json`, { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(8_000) });
      if (!response.ok) throw Error(`官网 version.json 返回 ${response.status}`);
      const version = (await response.json() as { openSourceVersion?: unknown }).openSourceVersion;
      if (typeof version !== 'string') throw Error('官网 version.json 缺版本号');
      return version;
    },
    latestVersion: async () => JSON.parse(await gh('api', `repos/${REPOSITORY}/releases/latest`)).tag_name as string,
    releaseNotes: async (from, to) => {
      const releases = JSON.parse(await gh('api', `repos/${REPOSITORY}/releases?per_page=50`)) as Array<{ tag_name: string; body?: string; draft: boolean; prerelease: boolean }>;
      return releases
        .filter(r => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name))
        .map(r => ({ version: r.tag_name.slice(1), notes: cleanReleaseNotes(r.body ?? '') }))
        .filter(r => newerVersion(r.version, from) && !newerVersion(r.version, to))
        .sort((a, b) => (newerVersion(a.version, b.version) ? 1 : -1));
    },
    siteCopy: async () => {
      const [copy, unreleased] = await Promise.all([show('sites/heji/content/zh.json'), show('sites/heji/content/unreleased.json')]);
      const items = (JSON.parse(unreleased) as { items?: Array<{ feature?: string }> }).items ?? [];
      return { copy, unreleased: items.map(item => String(item.feature ?? '')).filter(Boolean) };
    },
    launch: ({ key, title, prompt, visible }) => launchPrioritizedSession({
      idempotencyKey: key, title, prompt, internal: !visible, label: '官网同步', actor: 'heji-site-sync',
      origin: originOf('harness.heji-site-sync')
    }, { runtime, backgroundModels: input.backgroundModels, scene: "siteSync", workspace: repo, balances: input.balances, log: message => console.warn(`[heji-site-sync] ${message}`) }),
    session: (id) => {
      const binding = runtime.store.binding(id);
      return binding ? { active: ACTIVE.has(String(binding.status)), archived: !!binding.archived, failed: FAILED.has(String(binding.status)) } : undefined;
    },
    notify: (key, title, body, href) => {
      try { input.notify({ id: `heji-site-sync:${key}`, app: '开源发布', scene: 'open-source-release', title, body, href, at: new Date().toISOString() }); }
      catch (error) { console.warn('[heji-site-sync] 通知未能记录：', error instanceof Error ? error.message : error); }
    },
    log: message => console.warn(`[heji-site-sync] ${message}`)
  });
}

/** 官网发布记录：公开仓 heji-site 的提交就是每次上线；更新日志取维护仓里发布时的源提交。逻辑在 heji-site-history.ts。 */
export function createHejiSiteHistory(repo: string): HejiSiteHistory {
  const gh = async (...args: string[]) => (await exec('gh', args, { cwd: repo, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 })).stdout;
  const raw = (sha: string, path: string) => ['api', `repos/${SITE_REPOSITORY}/contents/${path}?ref=${sha}`, '-H', 'Accept: application/vnd.github.raw'];
  return new HejiSiteHistory({
    commits: async () => (JSON.parse(await gh('api', `repos/${SITE_REPOSITORY}/commits?per_page=30`)) as Array<{
      sha: string; parents?: Array<{ sha: string }>; commit: { message: string; committer?: { date?: string }; author?: { date?: string } } }>)
      .map(item => ({ sha: item.sha, message: item.commit.message, at: item.commit.committer?.date ?? item.commit.author?.date ?? '',
        ...(item.parents?.[0]?.sha ? { parent: item.parents[0].sha } : {}) })),
    file: (sha, path) => gh(...raw(sha, path)),
    shots: async (sha) => {
      const tree = JSON.parse(await gh('api', `repos/${SITE_REPOSITORY}/git/trees/${sha}?recursive=1`)) as { tree: Array<{ path: string; type: string; sha: string }> };
      return Object.fromEntries(tree.tree.filter(item => item.type === 'blob' && item.path.startsWith('assets/shots/'))
        .map(item => [item.path.slice('assets/shots/'.length), item.sha]));
    },
    changelog: async (source) => {
      const ref = source && /^[0-9a-f]{7,40}$/.test(source) ? source : 'refs/heads/main';
      const { stdout } = await exec('git', ['-C', repo, 'show', `${ref}:sites/heji/content/changelog.json`], { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 });
      return JSON.parse(stdout) as Record<string, { zh?: string[]; en?: string[] }>;
    },
    shot: async (sha, name) => (await exec('gh', raw(sha, `assets/shots/${name}`), { cwd: repo, timeout: 20_000, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' })).stdout
  });
}
