// 界面改动授权核对（docs/requirements/design-grant 第二批）：观察期只记录，不续发、不拦。
//
// 两处核对，写同一本台账（宿主数据目录 ui-refinement/design-grant-audit.jsonl，与 design-grants.json 同级）：
//   1. 回合末（补救链结束后，由 runtime 管理器在后台调 auditTurn）：本链改了登记应用的界面文件时，按应用判
//        granted  有有效授权；
//        fix      没授权、也没有改视觉信号 → 按修复绑定当前生效合同（记下版本号）；
//        missing  没授权却出现改视觉信号；
//        stale    有授权但合同已换版，又出现改视觉信号（需要重新确认稿子）。
//      改视觉信号：新增界面文件；改了 token 定义（CSS 里 --xxx: 的声明、.design/DESIGN.md）；视觉基准首屏变了（本链的比对记录）。
//   2. 部署（watchDeployGrantAudit 轮询部署请求队列，每个请求只核对一次）：请求带来的界面改动按应用判
//      有有效授权 / 按修复绑定且绑的是当前生效合同 → 通过；否则记「缺授权」「绑定的合同不是当前生效版」；结果写台账并在发起会话里留一句。
// 不干什么：不拦回合、不拦部署、不给模型发补救；不改仓库文件；读不到的信号如实写「没查」而不是当作没变。
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectDesignChanges, readDesignRegistry, type DesignGrantAuditInput, type DesignGrantAuditResult, type DesignGrantVerdict } from '@pi-agent/runtime-sessions';
import { readCompares } from './design-baselines.js';
import { activeRevisionOf, sessionGrantViews } from './design-grants.js';

export const AUDIT_FILE = 'design-grant-audit.jsonl';
const MAX_LEDGER_BYTES = 2 * 1024 * 1024;
const GIT_TIMEOUT_MS = 8000;
const MAX_SIGNAL_FILES = 3;
const DESIGN_MD = '.design/DESIGN.md';
/** CSS 自定义属性声明（token 定义）：`--color-x: …`。只认声明，不认 var(--x) 的使用。 */
const TOKEN_DECL = /^[+-]\s*--[\w-]+\s*:/;

export const auditFileOf = (storeRoot: string): string => join(dirname(storeRoot), AUDIT_FILE);

export interface GrantAuditEntry {
  at: string;
  kind: 'turn' | 'deploy';
  sessionId: string;
  appId: string;
  verdict: DesignGrantVerdict;
  /** 当时的生效合同版本。 */
  revision: string | null;
  grantId?: string;
  signals: string[];
  files: number;
  turnNo?: number;
  since?: number;
  requestId?: string;
  sha?: string;
}

export function readAuditEntries(storeRoot: string): GrantAuditEntry[] {
  if (!storeRoot) return [];
  try {
    return readFileSync(auditFileOf(storeRoot), 'utf8').split('\n').filter(Boolean).flatMap((line) => {
      try { const v = JSON.parse(line) as GrantAuditEntry; return v && typeof v.appId === 'string' && typeof v.sessionId === 'string' ? [v] : []; } catch { return []; }
    });
  } catch { return []; }
}

export function appendAuditEntries(storeRoot: string, entries: readonly GrantAuditEntry[]): void {
  if (!storeRoot || !entries.length) return;
  const file = auditFileOf(storeRoot);
  mkdirSync(dirname(file), { recursive: true });
  try {
    // 台账只留最近的一半：观察期一周量很小，这只是防止无限增长
    if (statSync(file).size > MAX_LEDGER_BYTES) {
      const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
      writeFileSync(`${file}.tmp`, `${lines.slice(Math.floor(lines.length / 2)).join('\n')}\n`);
      renameSync(`${file}.tmp`, file);
    }
  } catch { /* 文件还不存在 */ }
  appendFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
}

/** 异步跑 git（核对跑在网页服务里，不能用同步调用卡住事件循环）；失败返回 null。 */
const git = (root: string, args: string[]): Promise<string | null> => new Promise((resolve) => {
  execFile('git', ['-C', root, ...args], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
});
const existedAt = async (root: string, head: string, path: string): Promise<boolean> => !!head && (await git(root, ['cat-file', '-e', `${head}:${path}`])) !== null;

const shortList = (files: readonly string[]) => `${files.slice(0, MAX_SIGNAL_FILES).map((f) => f.split('/').pop()).join('、')}${files.length > MAX_SIGNAL_FILES ? ' 等' : ''}`;

/** 文件层面的改视觉信号：新增界面文件、改了 token 定义。base = 比较起点（提交）；head 省略 = 工作区。 */
export async function fileSignals(root: string, files: readonly string[], opts: { base: string; head?: string; existed?: readonly string[] }): Promise<{ added: string[]; tokens: string[] }> {
  const existed = new Set(opts.existed ?? []);
  const added: string[] = [], tokens: string[] = [];
  for (const f of files) {
    const now = opts.head ? await existedAt(root, opts.head, f) : existsSync(join(root, f));
    if (!now) continue;
    if (!existed.has(f) && !(await existedAt(root, opts.base, f))) { added.push(f); continue; }
    if (f.endsWith(DESIGN_MD)) { tokens.push(f); continue; }
    if (!f.endsWith('.css')) continue;
    const diff = await git(root, ['diff', '-U0', '--no-color', opts.base, ...(opts.head ? [opts.head] : []), '--', f]);
    if (diff && diff.split('\n').some((l) => !l.startsWith('+++') && !l.startsWith('---') && TOKEN_DECL.test(l))) tokens.push(f);
  }
  return { added, tokens };
}

/** 本链的视觉基准比对里首屏变了的页面（按应用）。只认「变了」且不是和上一次未判的同一画面（与 summarizeCompare 同口径）。 */
export function visualSignals(baselinesDir: string | null, sessionId: string, since: number, turnNo: number): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!baselinesDir) return out;
  for (const c of readCompares(baselinesDir)) {
    if (c.source !== 'turn-end' || c.session !== sessionId || c.turnNo === undefined || c.turnNo < since || c.turnNo > turnNo) continue;
    for (const i of c.items) {
      if (i.status !== 'changed' || i.repeat) continue;
      const pages = out.get(i.appId) ?? [];
      if (!pages.includes(i.route)) pages.push(i.route);
      out.set(i.appId, pages);
    }
  }
  return out;
}

function signalLines(s: { added: string[]; tokens: string[]; pages?: string[] }): string[] {
  return [
    ...(s.added.length ? [`新增 ${s.added.length} 个界面文件：${shortList(s.added)}`] : []),
    ...(s.tokens.length ? [`改了 token 定义：${shortList(s.tokens)}`] : []),
    ...(s.pages?.length ? [`首屏变了 ${s.pages.length} 页：${s.pages.slice(0, MAX_SIGNAL_FILES).join('、')}`] : []),
  ];
}

const appNames = (root: string): Map<string, string> => {
  try { return new Map((readDesignRegistry(root)?.apps ?? []).flatMap((a) => (a.name ? [[a.appId, a.name] as const] : []))); } catch { return new Map(); }
};

/** 回合末核对：按应用判一次，写台账，返回给 runtime 管理器在时间线说一句。 */
export async function auditTurn(opts: { storeRoot: string; baselinesDir: string | null; input: DesignGrantAuditInput; now?: Date }): Promise<DesignGrantAuditResult[]> {
  const { input, storeRoot } = opts;
  const at = (opts.now ?? new Date()).toISOString();
  const grants = sessionGrantViews(storeRoot, input.platformSessionId);
  const pages = visualSignals(opts.baselinesDir, input.platformSessionId, input.since, input.turnNo);
  const names = appNames(input.root);
  const results: DesignGrantAuditResult[] = [];
  for (const app of input.apps) {
    const revision = activeRevisionOf(storeRoot, app.appId);
    const grant = grants.find((g) => g.appId === app.appId);
    const appName = grant?.appName ?? names.get(app.appId);
    const base = { appId: app.appId, ...(appName ? { appName } : {}), revision, files: app.files.length };
    if (grant?.valid) { results.push({ ...base, verdict: 'granted', grantId: grant.id, signals: [] }); continue; }
    const signals = signalLines({ ...(await fileSignals(input.root, app.files, { base: input.baseHead, existed: input.existedAtBase })), pages: pages.get(app.appId) ?? [] });
    const verdict: DesignGrantVerdict = !signals.length ? 'fix' : grant ? 'stale' : 'missing';
    results.push({ ...base, verdict, signals, ...(grant ? { grantId: grant.id } : {}) });
  }
  appendAuditEntries(storeRoot, results.map((r) => ({
    at, kind: 'turn' as const, sessionId: input.platformSessionId, appId: r.appId, verdict: r.verdict, revision: r.revision,
    ...(r.grantId ? { grantId: r.grantId } : {}), signals: r.signals, files: r.files, turnNo: input.turnNo, since: input.since,
  })));
  return results;
}

/* ===== 部署核对 ===== */

export type DeployGrantVerdict = 'granted' | 'fix' | 'missing' | 'stale';
export interface DeployGrantResult { appId: string; appName?: string; verdict: DeployGrantVerdict; revision: string | null; reason: string; files: number }

/** 部署请求里本工具用到的字段（scripts/deploy-when-idle.mjs 的请求文件）。 */
export interface DeployRequestLike { id: string; sha: string; repo?: string; notifySession?: string | null; ffFrom?: string; liveAtRequest?: string | null; action?: string }

const revNo = (rev: string | null | undefined): string => { const n = Number(String(rev ?? '').replace(/^r/, '')); return n ? `第 ${n} 版` : '未签发'; };

/**
 * 部署核对：请求带来的界面改动（起点 = 登记时的 main，没有就用登记时的线上版本）按应用判。
 * 有有效授权 → granted；该会话回合末记过「按修复绑定」且绑的就是现在的生效版、又没有记过缺授权 → fix；
 * 授权失效或修复绑的不是现在的生效版 → stale；其余（含回合末记过缺授权、根本没有记录）→ missing。
 */
export async function auditDeployRequest(opts: { storeRoot: string; request: DeployRequestLike; now?: Date }): Promise<DeployGrantResult[] | null> {
  const q = opts.request, sid = q.notifySession, repo = q.repo, from = q.ffFrom || q.liveAtRequest;
  if (!sid || !repo || !from || q.action === 'rollback') return null;
  const listed = await git(repo, ['diff', '--name-only', '--no-renames', from, q.sha, '--']);
  if (listed === null) return null;
  const changes = collectDesignChanges(repo, listed.split('\n').filter(Boolean), 'polish');
  if (!changes.apps.length) return [];
  const grants = sessionGrantViews(opts.storeRoot, sid);
  const ledger = readAuditEntries(opts.storeRoot).filter((e) => e.sessionId === sid);
  // 已经随更早的部署进了起点（main）的改动，它们的回合记录不算进这次：取「sha 已是起点祖先」的那些部署核对里最晚的时间做分界
  const merged = new Set<string>();
  for (const sha of new Set(ledger.flatMap((e) => (e.kind === 'deploy' && e.sha && e.sha !== q.sha ? [e.sha] : [])))) if ((await git(repo, ['merge-base', '--is-ancestor', sha, from])) !== null) merged.add(sha);
  const cutoffOf = (appId: string) => ledger.filter((e) => e.kind === 'deploy' && e.appId === appId && e.sha && merged.has(e.sha)).reduce((m, e) => (e.at > m ? e.at : m), '');
  const names = appNames(repo);
  const results: DeployGrantResult[] = changes.apps.map((app) => {
    const revision = activeRevisionOf(opts.storeRoot, app.appId);
    const grant = grants.find((g) => g.appId === app.appId);
    const appName = grant?.appName ?? names.get(app.appId);
    const base = { appId: app.appId, ...(appName ? { appName } : {}), revision, files: app.files.length };
    if (grant?.valid) return { ...base, verdict: 'granted', reason: `有授权（合同${revNo(revision)}）` };
    const cutoff = cutoffOf(app.appId);
    const mine = ledger.filter((e) => e.kind === 'turn' && e.appId === app.appId && e.at > cutoff);
    const missing = mine.filter((e) => e.verdict === 'missing' || e.verdict === 'stale');
    if (missing.length) return { ...base, verdict: 'missing', reason: `回合末记过 ${missing.length} 次没授权改视觉` };
    if (grant) return { ...base, verdict: 'stale', reason: `授权已失效（合同已换成${revNo(revision)}）` };
    const fixes = mine.filter((e) => e.verdict === 'fix');
    if (!fixes.length) return { ...base, verdict: 'missing', reason: '没有授权，也没有回合末的修复记录' };
    const off = fixes.filter((e) => e.revision !== revision);
    if (off.length) return { ...base, verdict: 'stale', reason: `修复绑的是合同${revNo(off.at(-1)!.revision)}，现在生效的是${revNo(revision)}` };
    return { ...base, verdict: 'fix', reason: `按修复绑定合同${revNo(revision)}` };
  });
  const at = (opts.now ?? new Date()).toISOString();
  appendAuditEntries(opts.storeRoot, results.map((r) => ({ at, kind: 'deploy' as const, sessionId: sid, appId: r.appId, verdict: r.verdict, revision: r.revision, signals: [r.reason], files: r.files, requestId: q.id, sha: q.sha })));
  return results;
}

export function deployAuditText(results: readonly DeployGrantResult[]): string {
  const bad = results.filter((r) => r.verdict === 'missing' || r.verdict === 'stale');
  const head = bad.length ? `部署授权核对：${bad.length} 个应用的界面改动缺授权或绑错合同（观察期，只记录不拦）` : '部署授权核对通过（观察期，只记录）';
  return `${head}：${results.map((r) => `${r.appName || r.appId} ${r.reason}`).join('；')}`;
}

/**
 * 轮询部署请求队列，每个带发起会话的请求只核对一次（台账里有这个请求 id 就跳过）。
 * 网页服务侧跑，不进守候进程（控制面副本不用重装）；请求很快被处理掉的话可能漏掉，台账如实没有记录。
 */
export function watchDeployGrantAudit(opts: { storeRoot: string; readRequests: () => DeployRequestLike[]; notify: (sessionId: string, key: string, text: string) => void; intervalMs?: number; /** 测试用：每轮扫完回调。 */ onTick?: () => void }): () => void {
  const seen = new Set(readAuditEntries(opts.storeRoot).flatMap((e) => (e.requestId ? [e.requestId] : [])));
  let running = false, stopped = false;
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      let reqs: DeployRequestLike[];
      try { reqs = opts.readRequests(); } catch { return; }
      for (const q of reqs) {
        if (stopped) return;
        if (!q?.id || seen.has(q.id) || !q.notifySession) continue;
        seen.add(q.id);
        try {
          const results = await auditDeployRequest({ storeRoot: opts.storeRoot, request: q });
          if (results?.length) opts.notify(q.notifySession, `design-grant-deploy-${q.id}`, deployAuditText(results));
        } catch { /* 只是不记录 */ }
      }
    } finally { running = false; opts.onTick?.(); }
  };
  void tick();
  const timer = setInterval(() => { void tick(); }, opts.intervalMs ?? 20_000);
  timer.unref?.();
  return () => { stopped = true; clearInterval(timer); };
}
