// 检查与上线记录 · 按会话（v4.32）
//
// 干什么：把散在各处的设计检查记录按「会话 → 轮次 → 上线」合在一起，回答「这个会话改界面时，
//        每一轮查了什么、结果怎样、最后上没上线」。页面上再按会话 / 按应用两种粒度看。
// 数据从哪来（都只读；读不到的那类当没有）：
//   - 轮前 / 回合结束：design-turns/<日期>.jsonl（会话管理器写的轮次日志：载入了哪版合同、每道设计检查的结论）
//   - Token：design-drift/<日期>.jsonl 的 hit（带会话 + 轮次 + 违规规则）
//   - 页面：design-polish/ledger.jsonl 里 source=turn-end 的行（带会话、没有轮次 → 按时间归到最近的一轮）
//   - 现代写法：design-mwg/<日期>.jsonl；AI 看图评审：design-review/reviews.jsonl；原型验收：design-candidates/events.jsonl
//   - 上线：部署守候目录的 history.log（每个请求的结果，带会话）、watcher.log（门禁拦截 / 自动补检，按提交号反查会话）、
//     两份绕过审计日志（按 head 反查会话）、requests/（还在排队的请求）
// 组件：目前没有自动检查，统一报「未覆盖」，不假装查过。
import { appendFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { appOfPath, appsInText, atMs, cached, jsonLines, str, tail, type ContractApp, type RegistryApp } from './design-overview.js';

export type CheckKey = 'token' | 'component' | 'page' | 'mwg' | 'review' | 'prototype';
export type CheckState = 'ok' | 'bad' | 'warn' | 'na' | 'skip';
export interface SessionCheck { key: CheckKey; state: CheckState; text: string; policy?: string; score?: number; count?: number }
export interface SessionTurn {
  turnNo: number;
  at: string;
  /** 平台自动发回修改的那一轮（上一轮检查没过）。 */
  rework: boolean;
  /** 轮前：载入完整规范（full）还是一行精简提醒（reminder），各应用当时生效的合同版本。 */
  before?: { mode: 'full' | 'reminder'; apps: Array<{ appId: string; revision: string | null }> };
  checks: SessionCheck[];
}
export interface SessionGate { label: string; state: 'ok' | 'bad' | 'warn'; text: string; at: string }
export interface SessionDeploy {
  /** live 已上线；blocked 被界面门禁拦下；failed 上线没成功（其他原因）；queued 排队中；none 没请求上线。 */
  state: 'live' | 'blocked' | 'failed' | 'queued' | 'none';
  at?: string;
  commit?: string;
  text?: string;
  gates: SessionGate[];
}
export type SessionResult = 'passed' | 'reworked' | 'blocked' | 'bypassed' | 'failed' | 'pending';
export interface DesignSessionRecord {
  sessionId: string;
  title: string;
  /** 最后一条记录的时间（列表按它倒序）。 */
  at: string;
  appIds: string[];
  /** 各应用在这个会话里用的合同版本（轮前日志里记的；没有就按当时生效的版本推算）。 */
  revisions: Record<string, string | null>;
  turns: SessionTurn[];
  deploy: SessionDeploy;
  result: SessionResult;
  /** 卡片上那一排速览：每类检查取最后一次的结论；bad 后又通过的写返工次数。 */
  summary: SessionCheck[];
  bypassed: boolean;
}

const DAY = 86_400_000;
const MAX_SESSIONS = 120;
const RULE_LABEL: Record<string, string> = { 'color-literal': '写死色值', 'font-size-px': '写死字号', 'radius-px': '写死圆角', 'z-index-literal': '写死层级', 'inline-style-literal': '脚本里写死样式', 'base-token-redefine': '重定义基础变量', 'deprecated-token': '用了已弃用的变量', 'baseline-unavailable': '基线不可用', 'tokens-not-linked': '没引用变量表' };
const GATE_KEY: Record<string, CheckKey> = { 'design-drift': 'token', 'design-polish': 'page', 'design-mwg': 'mwg', 'design-review': 'review', 'design-candidate': 'prototype' };
const POLICY: Partial<Record<CheckKey, string>> = { mwg: '只提醒', review: '只提醒', prototype: '只记录' };
const ORDER: CheckKey[] = ['token', 'component', 'page', 'mwg', 'review', 'prototype'];

/** 会话管理器的轮次日志写盘：按 UTC 日期分文件，一行一条。 */
export function appendDesignTurn(dir: string, row: unknown): void {
  try {
    const at = str((row as { at?: unknown })?.at) || new Date().toISOString();
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, `${at.slice(0, 10)}.jsonl`), `${JSON.stringify(row)}\n`);
  } catch { /* 记账失败不影响会话 */ }
}

const short = (sha: string) => sha.slice(0, 7);
const localAt = (y: string, mo: string, d: string, h: string, mi: string, s: string) => new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
function daily(dir: string, since: number, now: number): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (let d = Math.ceil((now - since) / DAY) + 1; d >= 0; d--) out.push(...cached(join(dir, `${new Date(now - d * DAY).toISOString().slice(0, 10)}.jsonl`), jsonLines, [] as Array<Record<string, unknown>>));
  return out;
}

interface TurnAcc { turnNo: number; at: string; rework: boolean; before?: SessionTurn['before']; checks: Map<CheckKey, SessionCheck> }
interface SessionAcc { id: string; at: string; first: string; apps: Set<string>; revisions: Map<string, string | null>; turns: Map<number, TurnAcc>; loose: Array<{ at: string; check: SessionCheck }>; gates: SessionGate[]; bypassed: boolean; subject?: string; design: boolean }

export interface DesignSessionsInput {
  diag: string | null;
  idle: string | null;
  registry: readonly RegistryApp[];
  contracts: readonly ContractApp[];
  since: number;
  now: number;
  title?: (sessionId: string) => string | undefined;
}

export function designSessions(input: DesignSessionsInput): DesignSessionRecord[] {
  const { diag, idle, registry, since, now } = input;
  const sessions = new Map<string, SessionAcc>();
  const sess = (id: string, at: string): SessionAcc => {
    let s = sessions.get(id);
    if (!s) { s = { id, at, first: at, apps: new Set(), revisions: new Map(), turns: new Map(), loose: [], gates: [], bypassed: false, design: false }; sessions.set(id, s); }
    if (at > s.at) s.at = at;
    if (at && (!s.first || at < s.first)) s.first = at;
    return s;
  };
  const turn = (s: SessionAcc, turnNo: number, at: string): TurnAcc => {
    let t = s.turns.get(turnNo);
    if (!t) { t = { turnNo, at, rework: false, checks: new Map() }; s.turns.set(turnNo, t); }
    if (at > t.at) t.at = at;
    return t;
  };
  /** 同一轮同一类检查：轮次日志（权威）覆盖从其他记录推出来的；bad 不被后到的推断 ok 冲掉。 */
  const put = (t: TurnAcc, c: SessionCheck, authoritative = false) => {
    const prev = t.checks.get(c.key);
    if (prev && !authoritative && (prev.state === 'bad' || prev.state === 'warn') && c.state === 'ok') return;
    t.checks.set(c.key, prev && !authoritative ? { ...prev, ...c, text: c.text || prev.text } : c);
  };
  const ok = (id: string) => /^[\w-]{4,80}$/.test(id);

  if (diag) {
    // Token：棘轮命中（回合内查出违规并发回）
    for (const r of daily(join(diag, 'design-drift'), since, now)) {
      const id = str(r.session), at = str(r.ts), turnNo = Number(r.turnNo);
      if (r.kind !== 'hit' || !ok(id) || atMs(at) < since || !Number.isFinite(turnNo)) continue;
      const s = sess(id, at); s.design = true;
      const t = turn(s, turnNo, at);
      if (Number(r.attempt) > 0) t.rework = true;
      const files = (Array.isArray(r.files) ? r.files : []) as Array<{ file?: string }>;
      for (const f of files) { const app = appOfPath(registry, str(f.file)); if (app) s.apps.add(app); }
      const rules = (Array.isArray(r.rules) ? r.rules : []) as Array<{ rule?: string; count?: number }>;
      const n = rules.reduce((a, x) => a + (Number(x.count) || 1), 0);
      const what = rules.map((x) => `${RULE_LABEL[str(x.rule)] ?? str(x.rule)} ${Number(x.count) || 1} 处`).join('、') || '写法不合规';
      put(t, { key: 'token', state: 'bad', text: `${what} · 已发回修改`, count: n });
    }
    // 现代写法
    for (const r of daily(join(diag, 'design-mwg'), since, now)) {
      const id = str(r.session), at = str(r.at), turnNo = Number(r.turnNo);
      if (!ok(id) || atMs(at) < since || !Number.isFinite(turnNo)) continue;
      const s = sess(id, at); s.design = true;
      const t = turn(s, turnNo, at);
      const found = Number(r.found) || 0;
      put(t, found ? { key: 'mwg', state: 'warn', text: `${found} 处过时写法`, policy: '只提醒', count: found } : { key: 'mwg', state: 'ok', text: '没有新增过时写法', policy: '只提醒', count: 0 });
      // 现代写法和 Token 检查同在回合结束跑：这一轮没有 Token 命中就算 Token 通过
      if (!t.checks.has('token')) put(t, { key: 'token', state: 'ok', text: '没有新增违规' });
    }
    // AI 看图评审（应用页面）
    for (const r of cached(join(diag, 'design-review', 'reviews.jsonl'), (x) => jsonLines(x).slice(-400), [] as Array<Record<string, unknown>>)) {
      const id = str(r.session), at = str(r.at), turnNo = Number(r.turnNo);
      if (!ok(id) || atMs(at) < since || !Number.isFinite(turnNo)) continue;
      const s = sess(id, at); s.design = true;
      for (const a of (Array.isArray(r.apps) ? r.apps : []).map(String)) s.apps.add(a);
      const t = turn(s, turnNo, at);
      if (r.status !== 'ok') { put(t, { key: 'review', state: 'skip', text: '没能完成', policy: '只提醒' }); continue; }
      const findings = (Array.isArray(r.findings) ? r.findings : []) as Array<{ severity?: string }>;
      const major = findings.filter((f) => f.severity === 'major').length;
      const routes = (Array.isArray(r.routes) ? r.routes : []).length;
      // 带 known 的是按「页面问题清单」评审的记录：findings 只有这次新发现的，已知问题另算
      const known = r.known && typeof r.known === 'object' ? r.known as { open?: number; gone?: number } : undefined;
      const knownOpen = known ? Math.max(0, (Number(known.open) || 0) - major) : 0;
      const text = known
        ? (major ? `${routes} 页 · 新发现 ${major} 个重要问题` : `${routes} 页 · 没有新问题`) + (knownOpen ? `，${knownOpen} 个已知问题还在` : '') + (Number(known.gone) > 0 ? `，确认修好 ${Number(known.gone)} 个` : '')
        : major ? `${routes} 页 · ${major} 个重要问题` : findings.length ? `${routes} 页 · ${findings.length} 条小建议` : `${routes} 页 · 没发现明显问题`;
      put(t, { key: 'review', state: major ? 'warn' : 'ok', text, policy: '只提醒', count: major });
    }
    // 原型验收（L0 规范 + L1 浏览器 + L2 看图评分，观察期只记录）
    for (const r of cached(join(diag, 'design-candidates', 'events.jsonl'), (x) => jsonLines(x).slice(-600), [] as Array<Record<string, unknown>>)) {
      const id = str(r.session), at = str(r.at), turnNo = Number(r.turnNo);
      if (!ok(id) || atMs(at) < since || !Number.isFinite(turnNo)) continue;
      const s = sess(id, at); s.design = true;
      if (str(r.appId)) s.apps.add(str(r.appId));
      const t = turn(s, turnNo, at);
      const l2 = (r.l2 ?? {}) as Record<string, unknown>;
      const score = Number(l2.weightedScore);
      const accepted = r.state === 'accepted';
      put(t, { key: 'prototype', state: accepted ? 'ok' : 'warn', text: `${Number(r.screens) || 0} 屏${Number.isFinite(score) ? ` · ${score} 分` : ''} · ${accepted ? '评审通过' : '待复核'}`, policy: '只记录', ...(Number.isFinite(score) ? { score } : {}) });
    }
    // 轮次日志：轮前 + 每道检查的权威结论（最后读，覆盖上面从各处推出来的结论）
    for (const r of daily(join(diag, 'design-turns'), since, now)) {
      const id = str(r.session), at = str(r.at), turnNo = Number(r.turnNo);
      if (!ok(id) || atMs(at) < since || !Number.isFinite(turnNo)) continue;
      const s = sess(id, at); s.design = true;
      const t = turn(s, turnNo, at);
      if (r.kind === 'context') {
        const apps = (Array.isArray(r.apps) ? r.apps : []).map((a: Record<string, unknown>) => ({ appId: str(a?.appId), revision: str(a?.revision) || null })).filter((a) => a.appId);
        t.before = { mode: r.mode === 'reminder' ? 'reminder' : 'full', apps };
        for (const a of apps) if (!s.revisions.has(a.appId)) s.revisions.set(a.appId, a.revision);
      } else if (r.kind === 'gate') {
        const key = GATE_KEY[str(r.id)];
        if (!key) continue;
        const state = str(r.state);
        const st: CheckState = state === 'passed' ? 'ok' : state === 'failed' ? 'bad' : state === 'advisory' ? 'warn' : 'skip';
        // 「只提醒 / 只记录」单独作为策略显示，从一句话结论里去掉，免得重复
        const summary = str(r.summary).replace(/[，,]\s*只(?:提醒|记录)/g, '').replace(/（只(?:提醒|记录)）|\(只(?:提醒|记录)\)/g, '').trim();
        const prev = t.checks.get(key);
        // 结论相同时保留各处记录里更具体的说明（例如违规规则、页面数），日志的一句话只在结论不同时用
        const text = prev && prev.state === st && prev.text ? prev.text : summary || (st === 'ok' ? '通过' : st === 'skip' ? '没能运行' : prev?.text || '');
        const major = key === 'review' ? Number(/重要 (\d+)/.exec(summary)?.[1]) : NaN;
        put(t, { ...(prev ?? {}), key, state: st, text, ...(POLICY[key] ? { policy: POLICY[key] } : {}), ...(Number.isFinite(major) ? { count: major } : {}) }, true);
        if (Number(r.attempts) > 0) t.rework = true;
      }
    }
    // 页面检查：只有会话、没有轮次 → 先收着，后面按时间归到最近的一轮
    const pages = new Map<string, { id: string; at: string; routes: Set<string>; apps: Set<string>; skipped: number; passed: number }>();
    for (const r of cached(join(diag, 'design-polish', 'ledger.jsonl'), (x) => jsonLines(x).slice(-6000), [] as Array<Record<string, unknown>>)) {
      const id = str(r.session), at = str(r.at);
      if (r.source !== 'turn-end' || !ok(id) || atMs(at) < since) continue;
      const key = `${id}\0${at.slice(0, 16)}`;
      const g = pages.get(key) ?? { id, at, routes: new Set<string>(), apps: new Set<string>(), skipped: 0, passed: 0 };
      if (at > g.at) g.at = at;
      for (const tg of (Array.isArray(r.targets) ? r.targets : []) as Array<{ appId?: string; route?: string }>) { if (str(tg.route)) g.routes.add(`${str(tg.appId)}${str(tg.route)}`); if (str(tg.appId)) g.apps.add(str(tg.appId)); }
      if (r.status === 'passed') g.passed++; else g.skipped++;
      pages.set(key, g);
    }
    for (const g of pages.values()) {
      const s = sess(g.id, g.at); s.design = true;
      for (const a of g.apps) s.apps.add(a);
      const check: SessionCheck = g.passed ? { key: 'page', state: 'ok', text: `${g.routes.size} 个页面 · 手机 / 电脑 × 浅色 / 夜间`, count: g.routes.size } : { key: 'page', state: 'skip', text: '没找到可检查的页面' };
      s.loose.push({ at: g.at, check });
    }
  }

  // ---- 上线 ----
  const shaSession = new Map<string, string>();
  const stagedReq = new Map<string, string[]>();
  const deploys = new Map<string, Array<{ at: string; outcome: string; sha: string; live: string; subject: string }>>();
  const queued = new Set<string>();
  if (idle) {
    const hist = tail(join(idle, 'history.log'), 600_000) ?? '';
    for (const line of hist.split('\n')) {
      const c = line.split('\t');
      const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(c[0] ?? '');
      if (!m || c.length < 4 || !ok(c[3] ?? '')) continue;
      shaSession.set(short(c[1]!), c[3]!);
      const at = localAt(m[1]!, m[2]!, m[3]!, m[4]!, m[5]!, m[6]!);
      if (at.getTime() < since) continue;
      const list = deploys.get(c[3]!) ?? [];
      list.push({ at: at.toISOString(), outcome: c[2] ?? '', sha: short(c[1]!), live: short(c[9] ?? ''), subject: (c[4] ?? '').startsWith('main:') ? c[5] ?? '' : '' });
      deploys.set(c[3]!, list);
    }
    try {
      for (const f of readdirSync(join(idle, 'requests'))) {
        if (!f.endsWith('.json')) continue;
        const r = cached(join(idle, 'requests', f), (t) => JSON.parse(t) as Record<string, unknown>, {} as Record<string, unknown>);
        const id = str(r.notifySession), sha = str(r.sha);
        if (ok(id) && sha) { shaSession.set(short(sha), id); queued.add(id); }
      }
    } catch { /* 没有排队的请求 */ }

    const text = tail(join(idle, 'watcher.log')) ?? '';
    const LINE = /^\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\] (.*)$/;
    const GATE = /^(?:([0-9a-f]{7,40}) 叠加失败（)?(界面检查门禁|发布门禁证据不足|设计 harness 变更日志缺记录)[：:]?(.*)$/;
    const parsed: Array<{ at: Date; msg: string }> = [];
    for (const line of text.split('\n')) {
      const m = LINE.exec(line);
      if (m) parsed.push({ at: localAt(m[1]!, m[2]!, m[3]!, m[4]!, m[5]!, m[6]!), msg: m[7]! });
    }
    for (const p of parsed) {
      const st = /^开始预发 ([0-9a-f]{7,40})（请求 ([0-9a-f]{7,40})/.exec(p.msg);
      if (st) { const list = stagedReq.get(short(st[1]!)) ?? []; list.push(short(st[2]!)); stagedReq.set(short(st[1]!), list); }
    }
    const gateLabel = (g: string) => (g === '界面检查门禁' ? '界面检查' : g === '发布门禁证据不足' ? '检查记录' : '变更日志');
    const seen = new Set<string>();
    for (const [i, p] of parsed.entries()) {
      if (p.at.getTime() < since) continue;
      const g = GATE.exec(p.msg);
      if (g) {
        let sha = g[1] ? short(g[1]) : '';
        // 没带提交号的拦截行：同一秒紧跟着的「<提交> 叠加失败（同一道门禁」就是它
        if (!sha) for (let j = i + 1; j < parsed.length && parsed[j]!.at.getTime() === p.at.getTime(); j++) { const n = GATE.exec(parsed[j]!.msg); if (n?.[1] && n[2] === g[2]) { sha = short(n[1]); break; } }
        const id = sha ? shaSession.get(sha) : undefined;
        if (!id) continue;
        const key = `${id}\0${g[2]}\0${Math.floor(p.at.getTime() / (12 * 3_600_000))}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const rest = g[3] ?? '';
        const files = /(\d+) 个界面文件/.exec(rest)?.[1];
        const detail = g[2] === '界面检查门禁' ? `${files ?? '有'} 个界面文件没通过检查` : g[2] === '发布门禁证据不足' ? '检查记录不全' : '变更日志缺记录';
        const s = sess(id, p.at.toISOString()); s.design = true;
        for (const a of appsInText(registry, rest)) s.apps.add(a);
        s.gates.push({ label: gateLabel(g[2]!), state: 'bad', text: detail, at: p.at.toISOString() });
        continue;
      }
      const rc = /^([0-9a-f]{7,40}) 自动补检通过(.*)$/.exec(p.msg);
      if (rc) {
        for (const req of stagedReq.get(short(rc[1]!)) ?? []) {
          const id = shaSession.get(req);
          if (!id || !sessions.has(id)) continue;
          sessions.get(id)!.gates.push({ label: '检查记录', state: 'ok', text: `补检后放行${rc[2]?.trim() ?? ''}`, at: p.at.toISOString() });
        }
      }
    }
    for (const name of ['design-polish-bypass.log', 'design-evidence-bypass.log']) {
      const byHead = new Map<string, Record<string, unknown>>();
      for (const r of cached(join(idle, name), jsonLines, [] as Array<Record<string, unknown>>)) byHead.set(str(r.head) || str(r.at), r);
      for (const r of byHead.values()) {
        const at = str(r.at), id = shaSession.get(short(str(r.head)));
        if (!id || atMs(at) < since) continue;
        const s = sess(id, at); s.design = true; s.bypassed = true;
        s.gates.push({ label: '紧急绕过', state: 'bad', text: `原因：${str(r.reason).slice(0, 120) || '没写'}`, at });
      }
    }
  }

  // ---- 合起来 ----
  const revisionAt = (appId: string, at: string): string | null => {
    const c = input.contracts.find((x) => x.appId === appId);
    if (!c) return null;
    let rev: string | null = null, best = '';
    for (const a of c.audit ?? []) {
      const t = str(a.at), action = str(a.action);
      if ((action === 'activate' || action === 'rollback') && t <= at && t >= best) { best = t; rev = str(a.revision) || rev; }
    }
    return rev ?? c.activeRevision ?? null;
  };
  const out: DesignSessionRecord[] = [];
  for (const s of sessions.values()) {
    if (!s.design) continue;
    const ds = deploys.get(s.id) ?? [];
    for (const d of ds) if (d.at > s.at) s.at = d.at;
    // 页面检查归到时间最近的一轮（没有轮次就单独成一轮，显示「回合结束」）
    for (const l of s.loose) {
      let best: TurnAcc | undefined, gap = Infinity;
      for (const t of s.turns.values()) { const g = Math.abs(atMs(t.at) - atMs(l.at)); if (g < gap) { gap = g; best = t; } }
      const t = best ?? turn(s, 0, l.at);
      put(t, l.check);
      if (!t.checks.has('token') && l.check.state === 'ok') put(t, { key: 'token', state: 'ok', text: '没有新增违规' });
    }
    if (!s.apps.size) for (const t of s.turns.values()) for (const a of t.before?.apps ?? []) s.apps.add(a.appId);
    const appIds = [...s.apps].filter((a) => registry.some((r) => r.appId === a));
    const revisions: Record<string, string | null> = {};
    for (const a of appIds) revisions[a] = s.revisions.has(a) ? s.revisions.get(a)! : revisionAt(a, s.first);

    const turns: SessionTurn[] = [...s.turns.values()].sort((a, b) => a.turnNo - b.turnNo).map((t) => {
      const checks = ORDER.filter((k) => t.checks.has(k)).map((k) => t.checks.get(k)!);
      // 组件没有自动检查：改了代码的轮次（有 Token / 页面检查）如实标「未覆盖」，只出原型稿的轮次不标
      if ((t.checks.has('token') || t.checks.has('page')) && !t.checks.has('component')) checks.push({ key: 'component', state: 'na', text: '未覆盖' });
      if (t.checks.has('page') && !t.checks.has('token')) checks.unshift({ key: 'token', state: 'ok', text: '没有新增违规' });
      return { turnNo: t.turnNo, at: t.at, rework: t.rework, ...(t.before ? { before: t.before } : {}), checks: checks.sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key)) };
    });

    // 上线：最后一次上线之后又被拦 → 拦下；否则看最后一个请求的结果
    const gates = s.gates.sort((a, b) => atMs(a.at) - atMs(b.at));
    const lastLive = [...ds].reverse().find((d) => d.outcome === 'ok' || d.outcome === 'already-live');
    // 被拦之后又补检通过的，不再算拦下（后面看请求最后的结果）
    const lastOk = [...gates].reverse().find((g) => g.state === 'ok');
    const blocked = [...gates].reverse().find((g) => g.state === 'bad' && g.label !== '紧急绕过');
    const lastBlock = blocked && (!lastOk || lastOk.at < blocked.at) ? blocked : undefined;
    const last = ds.at(-1);
    let deploy: SessionDeploy;
    if (lastBlock && (!lastLive || lastBlock.at > lastLive.at)) deploy = { state: 'blocked', at: lastBlock.at, text: `${lastBlock.label}：${lastBlock.text}`, gates };
    else if (lastLive) deploy = { state: 'live', at: lastLive.at, commit: lastLive.sha, gates: gates.length ? gates : [{ label: '界面门禁', state: 'ok', text: '通过', at: lastLive.at }] };
    else if (queued.has(s.id)) deploy = { state: 'queued', text: '排队上线中', gates };
    else if (last && /^(failed|rejected)/.test(last.outcome)) deploy = { state: 'failed', at: last.at, text: '上线没成功（不是界面检查的原因）', gates };
    else deploy = { state: 'none', gates };

    // 速览：每类取最后一次结论；中途没过、后来通过的记返工次数
    const summary: SessionCheck[] = [];
    for (const k of ORDER) {
      const all = turns.flatMap((t) => t.checks.filter((c) => c.key === k));
      if (!all.length) continue;
      const lastC = all.at(-1)!;
      const bads = all.filter((c) => c.state === 'bad').length;
      summary.push(lastC.state === 'ok' && bads ? { ...lastC, text: `返工 ${bads} 次`, count: bads } : lastC);
    }
    if (!summary.length && !gates.length) continue;

    const anyBad = turns.some((t) => t.checks.some((c) => c.state === 'bad'));
    const lastBad = summary.some((c) => c.state === 'bad');
    const result: SessionResult = s.bypassed ? 'bypassed' : deploy.state === 'blocked' ? 'blocked' : deploy.state === 'live' ? (anyBad || turns.some((t) => t.rework) ? 'reworked' : 'passed') : lastBad ? 'failed' : 'pending';
    out.push({ sessionId: s.id, title: input.title?.(s.id) || [...ds].reverse().find((d) => d.subject)?.subject || s.id, at: s.at, appIds, revisions, turns, deploy, result, summary, bypassed: s.bypassed });
  }
  return out.sort((a, b) => atMs(b.at) - atMs(a.at)).slice(0, MAX_SESSIONS);
}
