// 设置 → 设计 harness 首页（v4.31 设计 harness 首页改版 · 第 1 批）
//
// 干什么：把散在各处的设计治理记录汇成「人要看的三件事」——现在好不好（7 天汇总）、什么等你拍板、
//        每个应用的风格版本——再给一条按时间倒序的检查与上线记录。
// 数据从哪来（只读，读不到的那一类就当没有，不让整页失败）：
//   - 检查：发布门禁证据台账 design-evidence/ledger.jsonl（回合结束自动检查写的 v2 证据，按「应用 + 候选指纹」算一次检查）
//   - 返工：design-drift/<日期>.jsonl 的 hit（回合内查出违规、已发回会话修）
//   - 拦下 / 绕过：部署守候目录 when-idle/watcher.log 里两道界面门禁的拦截行，以及两份绕过审计日志
//   - 批准：设计合同 revision 表的审计（activate / rollback）
//   - 视觉评审：design-review/reviews.jsonl
//   - 视觉基准：design-baselines/（和基准不同、还没人判的画面，按应用合成一件待办；判在「视觉基准」页做）
// 写什么（都在宿主数据目录 ui-refinement/ 下，不改仓库）：
//   - design-decisions.json：「不算问题」「知道了」这类人已经看过的待办
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Context, Hono } from 'hono';
import { pendingItems } from './design-baselines.js';
import type { DesignAiJobView } from './design-ai-jobs.js';
import { designSessions, type DesignSessionRecord } from './design-sessions.js';
import { ISSUE_VERDICTS, acceptPageIssues, judgeIssues, openIssues, pageKey, readIssueLedger, reviewQuality, type IssueLedger, type IssueVerdict, type ReviewIssue, type ReviewQuality } from './design-review-issues.js';

export type DesignMode = 'off' | 'advisory' | 'enforced';
export const MODE_LABEL: Record<DesignMode, string> = { enforced: '严格', advisory: '只提醒', off: '不检查' };

export type DesignEventKind = 'checked' | 'check-failed' | 'reworked' | 'blocked' | 'rechecked' | 'bypassed' | 'approved' | 'reviewed' | 'mode';
export interface DesignEvent { id: string; at: string; kind: DesignEventKind; appIds: string[]; title: string; detail?: string }
/** 评审卡里的一条问题。fresh = 最近一次评审才发现；regressed = 修好过又出现。 */
export interface DesignIssueView { id: string; message: string; where?: string; fix?: string; viewport?: string; theme?: string; seen: number; fresh?: boolean; regressed?: boolean; verdict?: 'fix' | 'later'; judgedAt?: string }
export interface DesignParkedPage { appId: string; route: string; issues: DesignIssueView[] }
export interface DesignDecision {
  id: string;
  kind: 'contract' | 'review' | 'bypass' | 'baseline';
  appId: string | null;
  at: string;
  title: string;
  detail: string;
  revision?: string;
  activeRevision?: string | null;
  source?: string;
  targetOnly?: boolean;
  reviewId?: string;
  route?: string;
  shots?: Array<{ name: string; viewport: string; theme: string }>;
  findings?: Array<{ severity: string; message: string; where?: string; fix?: string; viewport?: string; theme?: string }>;
  /** 有问题清单的评审卡：逐条列出等判定的问题（含已交给 AI 修的），和人说「先放着」的那些。 */
  issues?: DesignIssueView[];
  parked?: DesignIssueView[];
  /** 视觉评审：最近 7 天这一页有几次评审报了重要问题（评审结果有噪声，同一问题时有时无，按页面累计）。 */
  occurrences?: number;
  /** 交给 AI 的活（第 2 批）：落地会话 / 「让 AI 修」的会话现在怎样。 */
  aiJob?: { kind: 'land' | 'fix'; sessionId: string; createdAt: string; busy: boolean; gone: boolean; runtimeKind?: string; model?: string; revision?: string; draftRevision?: string; error?: string };
  /** 视觉评审：这次评审用的看图模型（评审记录里的 model），页面显示「谁评的」。 */
  reviewer?: string;
  /** 视觉基准待确认的截图（compareId + 文件名，走 /api/design-harness/baselines/compare/…）。 */
  baselineShots?: Array<{ compareId: string; name: string; route: string; viewport: string; theme: string }>;
}
export interface DesignOverviewApp {
  appId: string;
  name: string;
  workspace: string;
  icon: string | null;
  tagline: string;
  mode: DesignMode;
  registryMode: DesignMode;
  tokenAuthority: string;
  activeRevision: string | null;
  draftRevision: string | null;
  issues: number;
  lastCheck: { at: string; ok: boolean } | null;
}
export interface DesignOverview {
  generatedAt: string;
  days: number;
  status: { tone: 'ok' | 'warn' | 'bad'; title: string; detail: string };
  /** blocks 只算补检后仍没过的拦截（同一批文件反复重试算一次）；rechecks 是门禁第一次没过、合并后自动补检通过放行的次数。 */
  summary: { checks: number; reworks: number; blocks: number; rechecks: number; bypasses: number };
  decisions: DesignDecision[];
  /** 视觉评审准不准、吵不吵：人认可的问题占比、平均每次评审新报几条（读不到评审记录时没有这一项）。 */
  reviewQuality?: ReviewQuality;
  /** 问题全都「先放着」的页面（不算待办）；待办页底部收起展示，可以重新处理。 */
  parkedPages?: DesignParkedPage[];
  apps: DesignOverviewApp[];
  events: DesignEvent[];
  /** 哪几类记录这次没读到（如实告诉页面，不当成「没有」）。 */
  unavailable: string[];
}

export interface ContractApp {
  appId: string; name: string; tokenAuthority: string; activeRevision: string | null;
  revisions: Array<{ revision: string; status: string; createdAt: string; source: string; authority: string; approvedAt?: string }>;
  audit: Array<Record<string, unknown>>;
}
export interface DesignOverviewOptions {
  /** 仓库根：读应用注册表、各应用图标与风格说明。 */
  root: string;
  /** revision 表根（…/ui-refinement/design-revisions）；严格度与已读待办放在它的父目录。 */
  storeRoot: string;
  /** 宿主诊断目录（deploy-ops/diagnostics）。 */
  diagnosticsDir: string | null;
  /** 部署守候目录（<GUI 根>/when-idle）。 */
  whenIdleDir: string | null;
  /** 设计合同列表（designContracts），测试可注入。 */
  contracts: () => Promise<{ available: boolean; apps: ContractApp[] }>;
  /** 交给 AI 的活（design-ai-jobs.ts）；读汇总前先跑一次 reconcile（把空闲下来的落地会话自动起草）。 */
  aiJobs?: { reconcile?: () => Promise<void> | void; list: () => DesignAiJobView[] };
  /** 会话标题（运行时的会话登记）；读不到就用上线请求的提交说明或会话号。 */
  sessionTitle?: (sessionId: string) => string | undefined;
  now?: () => Date;
}

const DAY = 86_400_000;
const EVENT_DAYS = 30;
const MAX_EVENTS = 150;
const SUMMARY_DAYS = 7;
const RULE_LABEL: Record<string, string> = { 'color-literal': '写死色值', 'font-size-px': '写死字号', 'radius-px': '写死圆角', 'z-index-literal': '写死层级', 'inline-style-literal': '脚本里写死样式', 'base-token-redefine': '重定义基础变量', 'deprecated-token': '用了已弃用的变量', 'baseline-unavailable': '基线不可用' };
const SOURCE_TITLE: Record<string, string> = { edited: '在设置页编辑的风格稿', reference: '按参考起草的风格稿', existing: '当前代码整理出的新版本', generated: '新生成的风格稿', imported: '导入的风格稿', extracted: '从代码提取的风格稿', inherited: '继承来的风格稿' };

/* ------------------------------ 读文件（带缓存） ------------------------------ */

const fileCache = new Map<string, { stamp: string; value: unknown }>();
export function cached<T>(file: string, parse: (text: string) => T, fallback: T): T {
  let stamp: string;
  try { const st = statSync(file); stamp = `${st.mtimeMs}:${st.size}`; } catch { return fallback; }
  const hit = fileCache.get(file);
  if (hit && hit.stamp === stamp) return hit.value as T;
  let value: T;
  try { value = parse(readFileSync(file, 'utf8')); } catch { return fallback; }
  fileCache.set(file, { stamp, value });
  return value;
}
/** 大日志只读尾部，避免每次打开首页都把几 MB 的部署日志整个读进来。 */
export function tail(file: string, bytes = 1_500_000): string | null {
  let fd: number | undefined;
  try {
    const size = statSync(file).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fd = openSync(file, 'r');
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}
export const jsonLines = (text: string): Array<Record<string, unknown>> => {
  const out: Array<Record<string, unknown>> = [];
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { const v = JSON.parse(line); if (v && typeof v === 'object') out.push(v as Record<string, unknown>); } catch { /* 坏行跳过 */ } }
  return out;
};
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const atMs = (v: string): number => { const t = Date.parse(v); return Number.isFinite(t) ? t : 0; };

/* ------------------------------ 注册表与图标 ------------------------------ */

export interface RegistryApp { appId: string; name: string; workspace: string; mode: DesignMode; tokenAuthority: string }
export function readRegistryApps(root: string): RegistryApp[] {
  return cached(join(root, 'skills/platform/ui-design-refinement/targets.json'), (text) => {
    const raw = JSON.parse(text) as { targets?: Array<Record<string, unknown>> };
    return (raw.targets ?? []).filter((t) => typeof t?.appId === 'string' && typeof t.workspace === 'string').map((t) => ({
      appId: String(t.appId), name: str(t.name) || String(t.appId), workspace: String(t.workspace).replace(/\/+$/, ''),
      mode: 'enforced', tokenAuthority: str(t.tokenAuthority) || 'legacy-source',
    }));
  }, [] as RegistryApp[]);
}
/** 应用图标的网页地址：主应用用 /icons/，子应用挂在 /games/<id>/ 下（artifacts.ts）。没有就返回 null，页面用首字。 */
export function appIconOf(root: string, app: { appId: string; workspace: string }): string | null {
  if (app.workspace === 'apps/web') return '/icons/app-icon.svg';
  if (app.workspace !== `apps/${app.appId}`) return null;
  for (const name of ['icon.svg', 'icon-192.png', 'apple-touch-icon.png']) if (existsSync(join(root, app.workspace, name))) return `/games/${app.appId}/${name}`;
  return null;
}
function taglineOf(root: string, workspace: string): string {
  return cached(join(root, workspace, '.design', 'design-system.md'), (md) => /^-\s+\*\*一句话气质\*\*[：:]\s*(.+)$/m.exec(md)?.[1]?.trim() ?? '', '');
}
/** 路径属于哪个应用：最长 workspace 前缀命中。 */
export function appOfPath(apps: readonly RegistryApp[], path: string): string | null {
  let best: RegistryApp | undefined;
  for (const a of apps) if ((path === a.workspace || path.startsWith(`${a.workspace}/`)) && (!best || a.workspace.length > best.workspace.length)) best = a;
  return best?.appId ?? null;
}
export function appsInText(apps: readonly RegistryApp[], text: string): string[] {
  const found = new Set<string>();
  for (const a of apps) if (text.includes(`${a.appId}（`) || text.includes(`${a.appId}:`) || text.includes(`${a.appId} `)) found.add(a.appId);
  for (const m of text.matchAll(/apps\/[A-Za-z0-9._/-]+/g)) { const id = appOfPath(apps, m[0]); if (id) found.add(id); }
  return [...found];
}

/* ------------------------------ 宿主侧小文件：严格度、已读待办 ------------------------------ */

export const modesFileOf = (storeRoot: string) => join(dirname(storeRoot), 'design-modes.json');
const decisionsFileOf = (storeRoot: string) => join(dirname(storeRoot), 'design-decisions.json');

/** 历史严格度覆盖不再生效。 */
export function readModeOverrides(_storeRoot: string): Map<string, DesignMode> { return new Map(); }
export function writeJsonAtomic(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}
/** 兼容旧调用方，禁止重新写入严格度覆盖。 */
export function setAppMode(_opts: { root: string; storeRoot: string; appId: string; mode: DesignMode; now?: Date }): never {
  throw Object.assign(new Error('检查模式已固定为严格，不再支持调整'), { code: 'fixed_mode' });
}
/** 人判「不是问题」的评审结论：之后同一页面的视觉评审把它们当已知、不再报。 */
export interface AcceptedFinding { appId: string; route: string; message: string; at: string }
interface DecisionsFile { dismissed: Record<string, string>; accepted: AcceptedFinding[] }
function readDecisionsFile(storeRoot: string): DecisionsFile {
  if (!storeRoot) return { dismissed: {}, accepted: [] };
  try {
    const raw = JSON.parse(readFileSync(decisionsFileOf(storeRoot), 'utf8'));
    const dismissed = raw && typeof raw.dismissed === 'object' && raw.dismissed ? raw.dismissed as Record<string, string> : {};
    const accepted = Array.isArray(raw?.accepted) ? (raw.accepted as AcceptedFinding[]).filter((a) => a && typeof a.appId === 'string' && typeof a.route === 'string' && typeof a.message === 'string') : [];
    return { dismissed, accepted };
  } catch { return { dismissed: {}, accepted: [] }; }
}
function readDismissed(storeRoot: string): Record<string, string> { return readDecisionsFile(storeRoot).dismissed; }
/** 某个应用某些页面上人判过「不是问题」的结论（给视觉评审提示词用，每页最多 8 条）。 */
export function readAcceptedFindings(storeRoot: string, pages?: ReadonlyArray<{ appId: string; route: string }>): AcceptedFinding[] {
  const all = readDecisionsFile(storeRoot).accepted;
  const hit = pages ? all.filter((a) => pages.some((p) => p.appId === a.appId && p.route === a.route)) : all;
  const per = new Map<string, number>();
  return hit.filter((a) => { const k = `${a.appId}\0${a.route}`; const n = per.get(k) ?? 0; per.set(k, n + 1); return n < 8; });
}
/** 收起方式：later = 稍后再说（下次评审再报这一页就重新提醒）；not-issue = 不是问题（记下结论，之后评审不再报同一问题）。 */
export type DismissAs = 'later' | 'not-issue';
export function dismissDecision(storeRoot: string, id: string, now = new Date(), as: DismissAs = 'later', messages: readonly string[] = [], reviewDir?: string | null): void {
  if (!/^(review|bypass|contract):[\w:./@一-龥-]{1,200}$/.test(id)) throw Object.assign(new Error('这条待办不能在这里关掉'), { code: 'input' });
  const { dismissed, accepted } = readDecisionsFile(storeRoot);
  dismissed[id] = now.toISOString();
  if (as === 'not-issue') {
    const page = /^review:([\w.@-]+):(\/.*)$/.exec(id);
    if (!page) throw Object.assign(new Error('只有视觉评审的问题能标成「不是问题」'), { code: 'input' });
    const notes = messages.map((x) => String(x).replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean).slice(0, 5);
    for (const m of notes) accepted.unshift({ appId: page[1]!, route: page[2]!, message: m, at: now.toISOString() });
    // 页面问题清单里对应的问题一起标成「已接受」：之后不再作为已知问题带进评审，也不再出卡片
    if (reviewDir) { try { acceptPageIssues(reviewDir, page[1]!, page[2]!, notes, now); } catch { /* 清单标不上：结论已经记进 accepted，评审提示词照样带 */ } }
  }
  // 只留最近 500 条收起记录、200 条「不是问题」，避免文件一直长
  const kept = Object.fromEntries(Object.entries(dismissed).sort((a, b) => b[1].localeCompare(a[1])).slice(0, 500));
  writeJsonAtomic(decisionsFileOf(storeRoot), { schemaVersion: 2, dismissed: kept, accepted: accepted.slice(0, 200) });
}

/**
 * 逐条判定评审问题（评审降噪第 2 步）：先放着 / 不是问题 / 去修 / 撤回。
 * 「不是问题」同时把结论记进 accepted（评审提示词带上它，之后不再报同一个问题）。返回实际判了几条。
 */
export function judgeReviewIssues(storeRoot: string, reviewDir: string, input: { appId: string; route: string; ids: readonly string[]; verdict: IssueVerdict }, now = new Date()): number {
  const done = judgeIssues(reviewDir, input.appId, input.route, input.ids, input.verdict, now);
  if (done.length && input.verdict === 'not-issue') {
    const { dismissed, accepted } = readDecisionsFile(storeRoot);
    for (const i of done) accepted.unshift({ appId: input.appId, route: input.route, message: str(i.message).replace(/\s+/g, ' ').trim().slice(0, 200), at: now.toISOString() });
    writeJsonAtomic(decisionsFileOf(storeRoot), { schemaVersion: 2, dismissed, accepted: accepted.slice(0, 200) });
  }
  return done.length;
}

/* ------------------------------ 各类记录 ------------------------------ */

/** 证据台账 → 每个「应用 + 候选指纹」算一次检查；有一条 failed 就算查出问题。 */
function checkEvents(diag: string, apps: readonly RegistryApp[], since: number): DesignEvent[] {
  const rows = cached(join(diag, 'design-evidence', 'ledger.jsonl'), jsonLines, [] as Array<Record<string, unknown>>);
  const groups = new Map<string, { appId: string; at: string; failed: boolean; routes: Set<string>; targets: number; problem?: string }>();
  for (const r of rows) {
    const at = str(r.completedAt) || str(r.startedAt);
    if (atMs(at) < since) continue;
    const appId = str(r.appId), digest = str(r.candidateDigest);
    if (!appId || !digest) continue;
    const key = `${appId}\0${digest}`;
    const g = groups.get(key) ?? { appId, at, failed: false, routes: new Set<string>(), targets: 0 };
    if (at > g.at) g.at = at;
    const target = (r.target ?? {}) as Record<string, unknown>;
    if (str(target.route)) g.routes.add(str(target.route));
    g.targets++;
    if (r.status === 'failed') {
      g.failed = true;
      const block = (Array.isArray(r.findings) ? r.findings : []).find((f: Record<string, unknown>) => f?.severity === 'block') as Record<string, unknown> | undefined;
      if (block && !g.problem) g.problem = `${str(target.route) || '/'}：${str(block.detail)}`.slice(0, 120);
    }
    groups.set(key, g);
  }
  const name = (id: string) => apps.find((a) => a.appId === id)?.name ?? id;
  return [...groups.entries()].map(([key, g]) => ({
    id: `check:${key.replace('\0', ':').slice(0, 80)}`, at: g.at, kind: g.failed ? 'check-failed' : 'checked', appIds: [g.appId],
    title: g.failed ? `检查发现问题 · ${name(g.appId)}` : `检查通过 · ${name(g.appId)}`,
    detail: g.failed ? (g.problem ?? '有页面没通过，已发回会话修') : `${g.routes.size} 个页面 · ${g.targets} 项检查（手机 / 电脑 × 浅色 / 夜间等）`,
  }));
}

/** 回合内棘轮查出违规并发回会话：每条 hit 是一次自动返工。 */
function reworkEvents(diag: string, apps: readonly RegistryApp[], since: number, now: number): DesignEvent[] {
  const dir = join(diag, 'design-drift');
  const out: DesignEvent[] = [];
  for (let d = 0; d <= Math.ceil((now - since) / DAY); d++) {
    const day = new Date(now - d * DAY).toISOString().slice(0, 10);
    const rows = cached(join(dir, `${day}.jsonl`), jsonLines, [] as Array<Record<string, unknown>>);
    for (const [i, r] of rows.entries()) {
      if (r.kind !== 'hit' || atMs(str(r.ts)) < since) continue;
      const files = (Array.isArray(r.files) ? r.files : []) as Array<{ file?: string }>;
      const appIds = [...new Set(files.map((f) => appOfPath(apps, str(f.file))).filter((x): x is string => !!x))];
      const rules = (Array.isArray(r.rules) ? r.rules : []) as Array<{ rule?: string; count?: number }>;
      const what = rules.map((x) => `${RULE_LABEL[str(x.rule)] ?? str(x.rule)} ${Number(x.count) || 1} 处`).join('、') || '写法不合规';
      const names = appIds.map((id) => apps.find((a) => a.appId === id)?.name ?? id).join('、');
      out.push({ id: `rework:${day}:${i}`, at: str(r.ts), kind: 'reworked', appIds, title: `自动返工${names ? ` · ${names}` : ''}`, detail: `${what}，已发回 AI 修改` });
    }
  }
  return out;
}

const WATCH_LINE = /^\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\] (?:([0-9a-f]{7,40}) 叠加失败（)?(界面检查门禁|发布门禁证据不足)[：:]?(.*)$/;
/**
 * 部署守候日志里两道界面门禁的拦截。日志时间是本机时间。
 * 守候进程会反复重试同一个请求（每次线上换版都会再叠加一次）：同一道门禁、同样的文件与原因，
 * 12 小时内的连续拦截算一次（记最后一次的时间和重试次数）。覆盖数（x/y）随合并变化，不算不同原因。
 */
const RETRY_WINDOW = 12 * 3_600_000;
function blockEvents(whenIdle: string, apps: readonly RegistryApp[], since: number): DesignEvent[] {
  const text = tail(join(whenIdle, 'watcher.log'));
  if (text === null) return [];
  const seen = new Set<string>();
  const out: DesignEvent[] = [];
  const open = new Map<string, { event: DesignEvent; last: number; times: number }>();
  for (const line of text.split('\n')) {
    const m = WATCH_LINE.exec(line);
    if (!m) continue;
    const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
    if (at.getTime() < since) continue;
    const gate = m[8]!, rest = m[9] ?? '';
    const key = `${at.getTime()}:${gate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const appIds = appsInText(apps, rest);
    const names = appIds.map((id) => apps.find((a) => a.appId === id)?.name ?? id).join('、');
    const files = /(\d+) 个界面文件/.exec(rest)?.[1];
    const detail = gate === '界面检查门禁' ? `${files ?? '有'} 个界面文件改了却没通过检查` : '改动没有完整的检查记录';
    // 「<提交> 叠加失败（…）」是同一条原因套了一层：去掉外壳再比
    const reason = (m[7] ? rest.replace(/）(?:，先跳过.*)?$/, '') : rest).replace(/覆盖 \d+\/\d+/g, '覆盖 x/y').replace(/（同一次上线[^）]*）/g, '').split('。怎么办')[0]!.split('。让会话')[0]!.trim();
    const group = `${gate}\0${appIds.join(',')}\0${reason}`;
    const prev = open.get(group);
    if (prev && at.getTime() - prev.last <= RETRY_WINDOW) {
      prev.last = at.getTime(); prev.times++;
      prev.event.at = at.toISOString();
      prev.event.detail = `${detail}（同一次上线重试 ${prev.times} 次都被拦下）`;
      continue;
    }
    const event: DesignEvent = { id: `block:${at.getTime()}:${gate === '界面检查门禁' ? 'polish' : 'evidence'}`, at: at.toISOString(), kind: 'blocked', appIds, title: `拦下上线${names ? ` · ${names}` : ''}`, detail };
    open.set(group, { event, last: at.getTime(), times: 1 });
    out.push(event);
  }
  return out;
}

/** 门禁第一次没过、守候进程合并后自动补检通过放行（design-recheck.json，按候选内容只记一次）。没过的会在守候日志里记成拦截。 */
function recheckEvents(whenIdle: string, since: number): DesignEvent[] {
  const memo = cached(join(whenIdle, 'design-recheck.json'), (t) => { const v = JSON.parse(t); return v && typeof v === 'object' ? v as Record<string, { at?: unknown; ok?: unknown; detail?: unknown }> : {}; }, {} as Record<string, { at?: unknown; ok?: unknown; detail?: unknown }>);
  const out: DesignEvent[] = [];
  for (const [tree, r] of Object.entries(memo)) {
    const at = str(r?.at);
    if (r?.ok !== true || atMs(at) < since) continue;
    out.push({ id: `recheck:${tree.slice(0, 12)}`, at, kind: 'rechecked', appIds: [], title: '补检后放行', detail: `门禁第一次没过（多半是检查记录不全），合并后自动补检通过：${str(r.detail).replace(/^自动补检通过/, '').replace(/^[（(]|[）)]$/g, '') || '已补齐'}` });
  }
  return out;
}

function bypassEvents(whenIdle: string, apps: readonly RegistryApp[], since: number): DesignEvent[] {
  const out: DesignEvent[] = [];
  for (const name of ['design-polish-bypass.log', 'design-evidence-bypass.log']) {
    const rows = cached(join(whenIdle, name), jsonLines, [] as Array<Record<string, unknown>>);
    // 同一个候选（head）重试时会反复写审计：只算最后一次
    const byHead = new Map<string, Record<string, unknown>>();
    for (const r of rows) byHead.set(str(r.head) || str(r.at), r);
    for (const r of byHead.values()) {
      const at = str(r.at);
      if (atMs(at) < since) continue;
      const files = (Array.isArray(r.files) ? r.files : []).map(String);
      const appIds = [...new Set([...files.map((f) => appOfPath(apps, f.split('（')[0]!)).filter((x): x is string => !!x), ...appsInText(apps, files.join(' '))])];
      const names = appIds.map((id) => apps.find((a) => a.appId === id)?.name ?? id).join('、');
      out.push({ id: `bypass:${at}`, at, kind: 'bypassed', appIds, title: `紧急绕过检查${names ? ` · ${names}` : ''}`, detail: `原因：${str(r.reason).slice(0, 160) || '没写'}` });
    }
  }
  return out;
}

function approvalEvents(contracts: readonly ContractApp[], since: number): DesignEvent[] {
  const out: DesignEvent[] = [];
  for (const app of contracts) for (const a of app.audit ?? []) {
    const at = str(a.at), action = str(a.action), rev = str(a.revision);
    if (atMs(at) < since || (action !== 'activate' && action !== 'rollback')) continue;
    const no = Number(rev.slice(1)) || rev;
    out.push({ id: `approve:${app.appId}:${rev}:${at}`, at, kind: 'approved', appIds: [app.appId], title: action === 'activate' ? `批准了${app.name}风格第 ${no} 版` : `${app.name}退回到风格第 ${no} 版`, detail: str(a.reason) || (str(a.approvedBy) ? `批准人：${str(a.approvedBy)}` : '') });
  }
  return out;
}

interface ReviewRow { id: string; at: string; status: string; apps: string[]; routes: string[]; shots?: Array<{ name: string; appId: string; route: string; viewport: string; theme: string }>; findings?: Array<{ severity: string; appId?: string; route?: string; message?: string; where?: string; fix?: string; viewport?: string; theme?: string }>; model?: string }
function readReviews(diag: string): ReviewRow[] {
  return cached(join(diag, 'design-review', 'reviews.jsonl'), (t) => jsonLines(t).slice(-300) as unknown as ReviewRow[], [] as ReviewRow[]);
}
function reviewEvents(reviews: readonly ReviewRow[], apps: readonly RegistryApp[], since: number): DesignEvent[] {
  return reviews.filter((r) => r.status === 'ok' && atMs(r.at) >= since).map((r) => {
    const major = (r.findings ?? []).filter((f) => f.severity === 'major').length;
    const names = (r.apps ?? []).map((id) => apps.find((a) => a.appId === id)?.name ?? id).join('、');
    return { id: `review:${r.id}`, at: r.at, kind: 'reviewed' as const, appIds: r.apps ?? [], title: `视觉评审${names ? ` · ${names}` : ''}`, detail: `${(r.routes ?? []).join('、') || '页面'}：${major ? `${major} 个重要问题` : (r.findings ?? []).length ? `${(r.findings ?? []).length} 条小建议` : '没发现明显问题'}` };
  });
}

/* ------------------------------ 等你拍板 ------------------------------ */

const jobBrief = (j: DesignAiJobView): NonNullable<DesignDecision['aiJob']> => ({
  kind: j.kind, sessionId: j.sessionId, createdAt: j.createdAt, busy: j.busy, gone: j.gone,
  ...(j.runtimeKind ? { runtimeKind: j.runtimeKind } : {}), ...(j.model ? { model: j.model } : {}),
  ...(j.revision ? { revision: j.revision } : {}), ...(j.draftRevision ? { draftRevision: j.draftRevision } : {}), ...(j.error ? { error: j.error } : {}),
});

function contractDecisions(contracts: readonly ContractApp[], dismissed: Record<string, string>, jobs: readonly DesignAiJobView[] = []): DesignDecision[] {
  const out: DesignDecision[] = [];
  for (const app of contracts) {
    const active = app.revisions.find((r) => r.revision === app.activeRevision);
    const after = active ? Math.max(atMs(active.createdAt), atMs(active.approvedAt ?? '')) : 0;
    const draft = app.revisions.filter((r) => r.status === 'draft' && atMs(r.createdAt) > after).sort((a, b) => b.revision.localeCompare(a.revision))[0];
    // 「先不改」只收起这一版草稿；之后再起草新的一版，照样会出现在等你拍板里
    if (!draft || dismissed[`contract:${app.appId}:${draft.revision}`]) continue;
    const targetOnly = (draft.source === 'edited' || draft.source === 'reference') && draft.authority !== 'design-md';
    const no = Number(draft.revision.slice(1)) || draft.revision;
    // 这一版是 AI 落地后平台自动起草的，或者是正交给 AI 落地的目标稿
    const landed = jobs.find((j) => j.kind === 'land' && j.appId === app.appId && j.draftRevision === draft.revision);
    const landing = landed ?? jobs.find((j) => j.kind === 'land' && j.appId === app.appId && j.revision === draft.revision);
    const fromNo = landed?.revision ? Number(landed.revision.slice(1)) || landed.revision : '';
    out.push({
      id: `contract:${app.appId}:${draft.revision}`, kind: 'contract', appId: app.appId, at: draft.createdAt, revision: draft.revision, activeRevision: app.activeRevision, source: draft.source, targetOnly,
      title: landed ? 'AI 改好代码后自动起草的新版本' : SOURCE_TITLE[draft.source] ?? '新的风格稿',
      detail: landed ? `AI 在独立工作区按第 ${fromNo} 版改完了代码，平台自动起草成第 ${no} 版。看过对比后批准；代码要等那个会话上线才会生效。`
        : targetOnly ? (landing && !landing.gone ? (landing.busy ? `第 ${no} 版正交给 AI 在独立工作区改代码，改完平台会自动起草下一版。` : `第 ${no} 版交给 AI 了，但它这轮结束时风格还没变化：打开会话看看它卡在哪。`) : `第 ${no} 版是目标稿：批准后交给 AI 改代码，改完平台自动检查。`)
          : app.activeRevision ? `第 ${no} 版和现在生效的版本有差异，看过对比后再决定。` : `第 ${no} 版是这个应用的第一版风格，批准后开始按它检查。`,
      ...(landing ? { aiJob: jobBrief(landing) } : {}),
    });
  }
  return out;
}

/** 评审记录 id 的形状（如 20261210090857-dee240）：用来认出旧版按「某一次评审」收起的记录。 */
const REVIEW_ID = /^\d{14}-[0-9a-f]{6}$/;
/**
 * 视觉评审 → 等你拍板。按「应用 + 页面」合成一张卡：
 * - 看图模型的结论有噪声，同一个问题时有时无，不能因为最新一次没报就当修好：这一页最后一次报重要问题之后，
 *   又连续评审了两次都没报，才算好了；
 * - 卡片带「已出现 N 次」= 最近 7 天这一页有几次评审报了重要问题；
 * - 收起（稍后再说 / 不是问题）都记收起时间：之后又有评审报这一页的重要问题，卡片重新出现。
 *   旧版按某一次评审收起的记录（review:<评审 id>:<应用>:<页面>）同样当「稍后再说」处理。
 *
 * 评审降噪后（ui-visual-review@3），评审过的页面有一份问题清单（design-review/issues.json）：这些页面的卡片直接读清单——
 * 还有没解决的重要问题就出卡；问题由评审逐条确认「没了」才消失，截图没变、沿用上次结论的轮次不影响它；
 * 收起之后，评审又确认问题还在或报了新问题，卡片重新出现。还没按新口径评审过的页面继续按上面的旧规则从评审记录里算。
 */
function issueView(i: ReviewIssue, pageReviewId?: string): DesignIssueView {
  return {
    id: i.id, message: str(i.message), ...(str(i.where) ? { where: str(i.where) } : {}), ...(str(i.fix) ? { fix: str(i.fix) } : {}), ...(str(i.viewport) ? { viewport: str(i.viewport) } : {}), ...(str(i.theme) ? { theme: str(i.theme) } : {}),
    seen: i.seen, ...(i.reopenedAt && i.reopenedAt === i.lastAt ? { regressed: true } : i.seen === 1 && i.reviewId === pageReviewId ? { fresh: true } : {}),
    ...(i.verdict ? { verdict: i.verdict } : {}), ...(i.judgedAt ? { judgedAt: i.judgedAt } : {}),
  };
}

/** 问题全都「先放着」的页面：不出待办卡，但要留个地方能重新处理。 */
function parkedOnlyPages(ledger: IssueLedger): DesignParkedPage[] {
  const out: DesignParkedPage[] = [];
  for (const page of Object.values(ledger.pages)) {
    const all = openIssues(page);
    if (!all.length || all.some((i) => i.verdict !== 'later')) continue;
    out.push({ appId: page.appId, route: page.route, issues: all.sort((a, b) => str(b.judgedAt).localeCompare(str(a.judgedAt))).map((i) => issueView(i, page.reviewId)) });
  }
  return out.sort((a, b) => str(b.issues[0]?.judgedAt).localeCompare(str(a.issues[0]?.judgedAt)));
}

function reviewDecisions(reviews: readonly ReviewRow[], dismissed: Record<string, string>, since: number, jobs: readonly DesignAiJobView[] = [], ledger: IssueLedger = { version: 1, pages: {} }): DesignDecision[] {
  const pages = new Map<string, Array<{ r: ReviewRow; major: NonNullable<ReviewRow['findings']> }>>();
  for (const r of [...reviews].sort((a, b) => atMs(a.at) - atMs(b.at))) {
    if (r.status !== 'ok' || atMs(r.at) < since) continue;
    for (const appId of r.apps ?? []) for (const route of r.routes ?? []) {
      if (ledger.pages[pageKey(appId, route)]) continue; // 有清单的页面走下面的清单口径
      const key = `${appId}\0${route}`;
      const major = (r.findings ?? []).filter((f) => f.severity === 'major' && (!f.appId || f.appId === appId) && (!f.route || f.route === route));
      pages.set(key, [...(pages.get(key) ?? []), { r, major }]);
    }
  }
  // 每页最近一次收起时间：新 id（review:<应用>:<页面>）与旧 id（review:<评审 id>:<应用>:<页面>）都算
  const laterOf = new Map<string, number>();
  for (const [id, at] of Object.entries(dismissed)) {
    const m = /^review:(.+)$/.exec(id); if (!m) continue;
    const parts = m[1]!.split(':');
    const [appId, ...route] = REVIEW_ID.test(parts[0]!) ? parts.slice(1) : parts;
    if (!appId || !route.length) continue;
    const key = `${appId}\0${route.join(':')}`;
    laterOf.set(key, Math.max(laterOf.get(key) ?? 0, atMs(at)));
  }
  const out: DesignDecision[] = [];
  for (const [key, rows] of pages) {
    const [appId, route] = key.split('\0') as [string, string];
    const hits = rows.filter((x) => x.major.length);
    const last = hits.at(-1);
    if (!last) continue;
    if (rows.slice(rows.indexOf(last) + 1).length >= 2) continue; // 之后连续两次评审都没再报：算好了
    if (atMs(last.r.at) <= (laterOf.get(key) ?? 0)) continue; // 收起之后没有新的报告
    const r = last.r, major = last.major;
    const fix = jobs.find((j) => j.kind === 'fix' && j.appId === appId && j.route === route);
    out.push({
      id: `review:${appId}:${route}`, kind: 'review', appId, at: r.at, reviewId: r.id, route,
      title: major.map((f) => str(f.message).split(/[。；]/)[0]).filter(Boolean).slice(0, 2).join('；') || `${major.length} 个重要问题`,
      detail: `${route} · 视觉评审发现 ${major.length} 个重要问题${hits.length > 1 ? `（最近 ${SUMMARY_DAYS} 天已出现 ${hits.length} 次）` : ''}`,
      occurrences: hits.length, ...(str(r.model) ? { reviewer: str(r.model) } : {}),
      shots: (r.shots ?? []).filter((s) => s.appId === appId && s.route === route).slice(0, 4).map((s) => ({ name: s.name, viewport: s.viewport, theme: s.theme })),
      findings: major.slice(0, 5).map((f) => ({ severity: f.severity, message: str(f.message), ...(str(f.where) ? { where: str(f.where) } : {}), ...(str(f.fix) ? { fix: str(f.fix) } : {}), ...(str(f.viewport) ? { viewport: str(f.viewport) } : {}), ...(str(f.theme) ? { theme: str(f.theme) } : {}) })),
      ...(fix ? { aiJob: jobBrief(fix) } : {}),
    });
  }
  for (const page of Object.values(ledger.pages)) {
    const all = openIssues(page).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
    // 「先放着」的不算待办：只收在卡片底部；全都放着了就不出卡
    const open = all.filter((i) => i.verdict !== 'later'), parked = all.filter((i) => i.verdict === 'later');
    if (!open.length) continue;
    const { appId, route } = page;
    const latest = open[0]!.lastAt;
    if (atMs(latest) <= (laterOf.get(`${appId}\0${route}`) ?? 0)) continue; // 整页收起之后评审没有再确认或新报
    const occurrences = Math.max(...open.map((i) => i.seen));
    const shotReview = reviews.find((r) => r.id === page.reviewId);
    // 谁评的：优先这一页清单对应的那次评审，旧清单对不上时取最近一次评过这一页的
    const reviewer = str(shotReview?.model) || str([...reviews].sort((a, b) => atMs(a.at) - atMs(b.at)).filter((r) => r.status === 'ok' && r.apps?.includes(appId) && r.routes?.includes(route)).at(-1)?.model);
    const fix = jobs.find((j) => j.kind === 'fix' && j.appId === appId && j.route === route);
    const view = (i: ReviewIssue): DesignIssueView => issueView(i, page.reviewId);
    out.push({
      id: `review:${appId}:${route}`, kind: 'review', appId, at: latest, ...(page.reviewId ? { reviewId: page.reviewId } : {}), route,
      title: open.map((i) => str(i.message).split(/[。；]/)[0]).filter(Boolean).slice(0, 2).join('；') || `${open.length} 个重要问题`,
      detail: `${route} · 视觉评审有 ${open.length} 个重要问题还没解决${occurrences > 1 ? `（最多的已被看到 ${occurrences} 次）` : ''}`,
      occurrences, ...(reviewer ? { reviewer } : {}),
      shots: (shotReview?.shots ?? []).filter((s) => s.appId === appId && s.route === route).slice(0, 4).map((s) => ({ name: s.name, viewport: s.viewport, theme: s.theme })),
      findings: open.slice(0, 5).map((i) => ({ severity: 'major', message: str(i.message), ...(str(i.where) ? { where: str(i.where) } : {}), ...(str(i.fix) ? { fix: str(i.fix) } : {}), ...(str(i.viewport) ? { viewport: str(i.viewport) } : {}), ...(str(i.theme) ? { theme: str(i.theme) } : {}) })),
      issues: open.map(view), ...(parked.length ? { parked: parked.map(view) } : {}),
      ...(fix ? { aiJob: jobBrief(fix) } : {}),
    });
  }
  return out.sort((a, b) => atMs(b.at) - atMs(a.at));
}

function baselineDecisions(diag: string): DesignDecision[] {
  let pending: ReturnType<typeof pendingItems> = [];
  try { pending = pendingItems(join(diag, 'design-baselines')); } catch { return []; }
  const byApp = new Map<string, typeof pending>();
  for (const p of pending) byApp.set(p.appId, [...(byApp.get(p.appId) ?? []), p]);
  return [...byApp].map(([appId, items]) => {
    const changed = items.filter((p) => p.status === 'changed').length, added = items.length - changed;
    const pages = [...new Set(items.map((p) => p.route))];
    const latest = items.reduce((a, b) => (atMs(b.at) > atMs(a.at) ? b : a));
    return {
      id: `baseline:${appId}`, kind: 'baseline' as const, appId, at: latest.at,
      title: [changed ? `${changed} 张画面和基准不同` : '', added ? `${added} 张新画面还没有基准` : ''].filter(Boolean).join('，'),
      detail: `${pages.slice(0, 3).join('、')}${pages.length > 3 ? ` 等 ${pages.length} 个页面` : ''} · 是想要的改动就接受为新基准，不是就保留原基准`,
      baselineShots: items.slice(0, 4).map((p) => ({ compareId: p.compareId, name: p.diff ?? p.shot!, route: p.route, viewport: p.viewport, theme: p.theme })),
    };
  });
}

/* ------------------------------ 汇总 ------------------------------ */

export async function designOverview(opts: DesignOverviewOptions): Promise<DesignOverview> {
  const now = (opts.now ?? (() => new Date()))();
  const nowMs = now.getTime();
  const sinceEvents = nowMs - EVENT_DAYS * DAY, sinceSummary = nowMs - SUMMARY_DAYS * DAY;
  const registry = readRegistryApps(opts.root);
  const dismissed = readDismissed(opts.storeRoot);
  const unavailable: string[] = [];
  // 先把空闲下来的落地会话自动起草（起草出的新版本这次就能出现在等你拍板里）
  try { await opts.aiJobs?.reconcile?.(); } catch { /* 起草失败记在登记上 */ }
  let jobs: DesignAiJobView[] = [];
  try { jobs = opts.aiJobs?.list() ?? []; } catch { /* 读不到就当没有交给 AI 的活 */ }
  let contracts: ContractApp[] = [];
  try { const c = await opts.contracts(); if (c.available) contracts = c.apps; else unavailable.push('设计合同'); } catch { unavailable.push('设计合同'); }
  const diag = opts.diagnosticsDir, idle = opts.whenIdleDir;
  if (!diag) unavailable.push('检查记录');
  if (!idle) unavailable.push('上线记录');
  const reviews = diag ? readReviews(diag) : [];
  const events = [
    ...(diag ? checkEvents(diag, registry, sinceEvents) : []),
    ...(diag ? reworkEvents(diag, registry, sinceEvents, nowMs) : []),
    ...(idle ? blockEvents(idle, registry, sinceEvents) : []),
    ...(idle ? recheckEvents(idle, sinceEvents) : []),
    ...(idle ? bypassEvents(idle, registry, sinceEvents) : []),
    ...approvalEvents(contracts, sinceEvents),
    ...reviewEvents(reviews, registry, sinceEvents),
  ].filter((e) => e.at).sort((a, b) => atMs(b.at) - atMs(a.at));

  const recent = events.filter((e) => atMs(e.at) >= sinceSummary);
  const summary = {
    checks: recent.filter((e) => e.kind === 'checked' || e.kind === 'check-failed').length,
    reworks: recent.filter((e) => e.kind === 'reworked').length,
    blocks: recent.filter((e) => e.kind === 'blocked').length,
    rechecks: recent.filter((e) => e.kind === 'rechecked').length,
    bypasses: recent.filter((e) => e.kind === 'bypassed').length,
  };
  const bypassDecisions: DesignDecision[] = recent.filter((e) => e.kind === 'bypassed' && !dismissed[e.id]).map((e) => ({ id: e.id, kind: 'bypass', appId: e.appIds[0] ?? null, at: e.at, title: e.title, detail: e.detail ?? '' }));
  const ledger = diag ? readIssueLedger(join(diag, 'design-review')) : undefined;
  const decisions = [...bypassDecisions, ...contractDecisions(contracts, dismissed, jobs), ...reviewDecisions(reviews, dismissed, sinceSummary, jobs, ledger), ...(diag ? baselineDecisions(diag) : [])];
  const parkedPages = ledger ? parkedOnlyPages(ledger) : [];

  let quality: ReviewQuality | undefined;
  if (diag) { try { quality = reviewQuality(join(diag, 'design-review'), reviews as never, sinceSummary); } catch { /* 算不出就不给这一项 */ } }

  const apps: DesignOverviewApp[] = registry.map((a) => {
    const c = contracts.find((x) => x.appId === a.appId);
    const last = events.find((e) => (e.kind === 'checked' || e.kind === 'check-failed') && e.appIds.includes(a.appId));
    return {
      appId: a.appId, name: a.name, workspace: a.workspace, icon: appIconOf(opts.root, a), tagline: taglineOf(opts.root, a.workspace),
      mode: 'enforced', registryMode: 'enforced', tokenAuthority: c?.tokenAuthority ?? a.tokenAuthority,
      activeRevision: c?.activeRevision ?? null,
      draftRevision: decisions.find((d) => d.kind === 'contract' && d.appId === a.appId)?.revision ?? null,
      issues: decisions.filter((d) => d.kind === 'review' && d.appId === a.appId).length,
      lastCheck: last ? { at: last.at, ok: last.kind === 'checked' } : null,
    };
  });

  const bypassCount = bypassDecisions.length, others = decisions.length - bypassCount;
  const status: DesignOverview['status'] = bypassCount
    ? { tone: 'bad', title: `有 ${bypassCount} 次紧急绕过检查上线`, detail: '这些改动没等自动检查通过就上线了。看一下原因，确认没问题后点「知道了」。' }
    : others
      ? { tone: 'warn', title: `有 ${others} 件事等你拍板`, detail: '其余的检查、返工和拦截，平台都在后台处理了。' }
      : { tone: 'ok', title: '一切正常', detail: summary.checks ? `最近 ${SUMMARY_DAYS} 天的界面改动都经过了自动检查，没过的已经自动返工或拦下。` : `最近 ${SUMMARY_DAYS} 天没有界面改动。` };

  return { generatedAt: now.toISOString(), days: SUMMARY_DAYS, status, summary, decisions, ...(quality ? { reviewQuality: quality } : {}), ...(parkedPages.length ? { parkedPages } : {}), apps, events: events.slice(0, MAX_EVENTS), unavailable };
}

/** 检查与上线记录 · 按会话（v4.32）：最近 30 天改过界面的会话，按轮次列出轮前 / 轮后检查和上线结果。单独一个接口，首页不背这份数据。 */
export async function designSessionsOverview(opts: DesignOverviewOptions): Promise<{ generatedAt: string; days: number; sessions: DesignSessionRecord[]; unavailable: string[] }> {
  const now = (opts.now ?? (() => new Date()))();
  const unavailable: string[] = [];
  let contracts: ContractApp[] = [];
  try { const c = await opts.contracts(); if (c.available) contracts = c.apps; else unavailable.push('设计合同'); } catch { unavailable.push('设计合同'); }
  if (!opts.diagnosticsDir) unavailable.push('检查记录');
  if (!opts.whenIdleDir) unavailable.push('上线记录');
  const sessions = designSessions({ diag: opts.diagnosticsDir, idle: opts.whenIdleDir, registry: readRegistryApps(opts.root), contracts, since: now.getTime() - EVENT_DAYS * DAY, now: now.getTime(), ...(opts.sessionTitle ? { title: opts.sessionTitle } : {}) });
  return { generatedAt: now.toISOString(), days: EVENT_DAYS, sessions, unavailable };
}

/* ------------------------------ 路由 ------------------------------ */

async function body(c: Context): Promise<Record<string, unknown>> {
  try { const v = await c.req.json(); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}; } catch { return {}; }
}
export function mountDesignOverview(app: Hono, allowed: (c: Context) => boolean, opts: DesignOverviewOptions) {
  const guard = (c: Context) => {
    c.header('Cache-Control', 'private, no-store');
    return allowed(c) ? null : c.json({ error: '需要平台控制权限才能查看或修改设计治理', code: 'RT_FORBIDDEN' }, 403);
  };
  app.get('/api/design-harness/overview', async (c) => {
    const denied = guard(c); if (denied) return denied;
    return c.json(await designOverview(opts));
  });
  app.get('/api/design-harness/sessions', async (c) => {
    const denied = guard(c); if (denied) return denied;
    try { return c.json(await designSessionsOverview(opts)); }
    catch { return c.json({ error: '暂时汇总不了按会话的记录', code: 'unavailable' }, 503); }
  });
  app.post('/api/design-harness/review-issues/judge', async (c) => {
    const denied = guard(c); if (denied) return denied;
    if (!opts.storeRoot || !opts.diagnosticsDir) return c.json({ error: '当前服务没有平台数据目录', code: 'unavailable' }, 503);
    const data = await body(c);
    const appId = str(data.appId), route = str(data.route), verdict = str(data.verdict) as IssueVerdict;
    const ids = Array.isArray(data.ids) ? data.ids.map(str).filter((x) => /^P\d{1,6}$/.test(x)).slice(0, 50) : [];
    if (!/^[\w.@-]{1,80}$/.test(appId) || !/^[#/][^\s]{0,200}$/.test(route) || !ids.length || !ISSUE_VERDICTS.includes(verdict)) return c.json({ error: '判定参数不对', code: 'input' }, 400);
    const done = judgeReviewIssues(opts.storeRoot, join(opts.diagnosticsDir, 'design-review'), { appId, route, ids, verdict });
    return done ? c.json({ ok: true, judged: done }) : c.json({ error: '没有找到还没解决的这条问题，可能已经修好或判过了', code: 'not-found' }, 404);
  });
  app.post('/api/design-harness/decisions/dismiss', async (c) => {
    const denied = guard(c); if (denied) return denied;
    if (!opts.storeRoot) return c.json({ error: '当前服务没有平台数据目录', code: 'unavailable' }, 503);
    const data = await body(c);
    const id = str(data.id);
    const as: DismissAs = data.as === 'not-issue' ? 'not-issue' : 'later';
    const messages = Array.isArray(data.messages) ? data.messages.map(str) : [];
    try { dismissDecision(opts.storeRoot, id, new Date(), as, messages, opts.diagnosticsDir ? join(opts.diagnosticsDir, 'design-review') : null); return c.json({ ok: true }); }
    catch (e) { return c.json({ error: (e as Error).message, code: 'input' }, 400); }
  });
  app.put('/api/design-harness/apps/:appId/mode', async (c) => {
    const denied = guard(c); if (denied) return denied;
    return c.json({ error: '检查模式已固定为严格，不再支持调整', code: 'fixed_mode' }, 410);
  });
}
