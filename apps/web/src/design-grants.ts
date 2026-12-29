// 界面改动授权（docs/requirements/design-grant）：确认高保真稿 = 授权改界面代码，同时绑定应用的设计合同。
//
// 流程：
//   1. 会话时间线上的「原型质量验收」卡（高保真稿）点「确认这版，开始改代码」→ POST /api/runtime-sessions/:id/design-grants。
//      平台重算这份稿子的指纹，必须和检查时一致（稿子或合同变了就要等重新检查），只认登记过设计治理的应用。
//   2. 绑定合同：
//        - 方案没带合同改动：沿用生效版本（bound）；应用还没签发过 → 用当前工作区签发第 1 版（signed）。
//        - 方案带了合同改动（preview.json 里的 contractChanges）：把「底版 + 这些改动」算成目标 DESIGN.md 记下来（pending）。
//          合同只有在工作区和它一致时才能生效，所以等 AI 改完代码、会话空闲后再核对：
//            token、规范正文和元数据都与目标一致 → 起草当前工作区这一版并以「确认稿子的人」的名义生效（activated）；
//            改到了确认范围以外的 token、正文或元数据 → 起草一版进「等你拍板」，不自动生效（diverged）；
//            只改了一部分 → 继续等。
//   3. 会话「授权」弹层显示这条授权；合同在确认之后被别处换版，授权失效，要重新确认。
// 不干什么：不替人批准确认范围以外的合同改动；不动仓库文件；不信页面传来的工作区路径（取平台会话记录）。
// 存储：宿主数据目录 ui-refinement/design-grants.json（与 design-ai-jobs.json 同级），被检查的模型碰不到。
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Context, Hono } from 'hono';
import { resolveDesignContext, type SessionDesignGrant } from '@pi-agent/runtime-sessions';
import { sessionBusy, sessionRoot, type AiJobSession, type AiJobSessions } from './design-ai-jobs.js';
import { writeJsonAtomic } from './design-overview.js';
import { writeDesignFeedback } from "./design-outcomes.js";
import { CARD_SHOT_NAME, type PreviewMeta, type StoredCandidate, candidateConfirmInfo, isCandidateRunId, readCandidateSource, type PreviewContractChange } from './design-preview-checker.js';

export interface ApprovedFrame {
  screen: string; route?: string; viewport: string; theme: string; state: string;
  file?: string; digest?: string;
}
export const frameDigest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** 只记录宿主已经采集的图。缺图也保留目标，不能把没有检查过的状态从分母中删掉。 */
function bindFrames(dir: string, runId: string, direction: PreviewMeta["directions"][number],
  candidate: Partial<Pick<StoredCandidate, "shots" | "targets">>): ApprovedFrame[] {
  const prefix = `shots/${runId}/`;
  return (candidate.targets ?? []).filter((t) => t.direction === direction.id).map((t) => {
    const screen = direction.screens.find((s) => s.id === t.screen);
    const frame: ApprovedFrame = { screen: t.screen, viewport: t.viewport, theme: t.theme, state: screen?.state ?? "initial",
      ...(screen?.route ? { route: screen.route } : {}) };
    const shot = candidate.shots?.find((s) => s.direction === direction.id && s.screen === t.screen && s.viewport === t.viewport && s.theme === t.theme && s.state === "initial");
    if (shot?.file.startsWith(prefix) && CARD_SHOT_NAME.test(shot.file.slice(prefix.length))) {
      try { return { ...frame, file: shot.file, digest: frameDigest(join(dir, shot.file)) }; } catch { /* 图已清理 */ }
    }
    return frame;
  });
}

export type GrantContractState = SessionDesignGrant['contract']['state'];
export interface GrantChangeItem { path: string; change: 'added' | 'removed' | 'changed'; from?: unknown; value?: unknown }
export interface DesignGrantRecord {
  id: string;
  sessionId: string;
  appId: string;
  appName?: string;
  runId: string;
  direction: string;
  directionName: string;
  candidateFingerprint: string;
  frames?: ApprovedFrame[];
  confirmedAt: string;
  /** 确认请求的登录身份（设备会话 id / local），只做审计。 */
  confirmedBy: string;
  status: 'active' | 'superseded';
  contract: {
    state: GrantContractState;
    /** 确认时的生效版本（pending / diverged 的底版）。 */
    base: string | null;
    /** bound / signed / activated：绑定的版本。 */
    revision: string | null;
    changes: GrantChangeItem[];
    /** pending：底版与目标 DESIGN.md（落地核对用，生效或作废后清掉）。 */
    baseDesignMd?: string;
    targetDesignMd?: string;
    /** diverged：起草进「等你拍板」的版本。 */
    draftRevision?: string;
    /** 最近一次核对的说明（还差几处 / 出错原因）。 */
    note?: string;
    updatedAt?: string;
  };
}

/** scripts/lib/design-revisions.mjs 里这里用到的部分。 */
export interface GrantRevisions {
  readRevision(storeRoot: string, appId: string, revision: string): { snapshot?: Record<string, string> };
  currentDesignMdOf(input: { repoRoot: string; appId: string }): string;
  applyTokenChanges(baseText: string, changes: Array<{ path: string; change: string; value?: unknown }>): string;
  designMdChanges(fromText: string, toText: string): { items: GrantChangeItem[]; bodyChanged: boolean; metadataChanged: boolean };
  draftFromCurrent(input: Record<string, unknown>): { revision: string; digest: string };
  activateRevisionChecked(input: Record<string, unknown>): { activeRevision: string };
}

const MAX_GRANTS = 120;
const SESSION_RE = /^[\w.:-]{1,120}$/;
const DIRECTION_RE = /^[\w-]{1,80}$/;
const DESIGN_MD = '.design/DESIGN.md';
const grantsFileOf = (storeRoot: string) => join(dirname(storeRoot), 'design-grants.json');
const inputError = (message: string, code = 'input') => Object.assign(new Error(message), { code });

let cache: { file: string; stamp: string; grants: DesignGrantRecord[] } | null = null;
export function readGrants(storeRoot: string): DesignGrantRecord[] {
  if (!storeRoot) return [];
  const file = grantsFileOf(storeRoot);
  try {
    const st = statSync(file), stamp = `${st.mtimeMs}:${st.size}`;
    if (cache?.file !== file || cache.stamp !== stamp) {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { grants?: unknown };
      cache = { file, stamp, grants: Array.isArray(raw.grants) ? raw.grants.filter((g): g is DesignGrantRecord => !!g && typeof g === 'object' && typeof (g as DesignGrantRecord).id === 'string') : [] };
    }
    return cache.grants.map((g) => ({ ...g, contract: { ...g.contract } }));
  } catch { return []; }
}
function writeGrants(storeRoot: string, grants: readonly DesignGrantRecord[]) {
  cache = null;
  writeJsonAtomic(grantsFileOf(storeRoot), { schemaVersion: 1, grants: [...grants].sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt)).slice(0, MAX_GRANTS) });
}

/** 平台 revision 表里某应用现在的生效版本（直接读 index.json，同步、便宜）。 */
export function activeRevisionOf(storeRoot: string, appId: string): string | null {
  try {
    const index = JSON.parse(readFileSync(join(storeRoot, 'index.json'), 'utf8')) as { apps?: Record<string, { activeRevision?: string | null }> };
    return index.apps?.[appId]?.activeRevision ?? null;
  } catch { return null; }
}

const revNo = (rev: string | null | undefined): string => { const n = Number(String(rev ?? '').replace(/^r/, '')); return n ? `第 ${n} 版` : '未签发'; };
const changeLine = (c: GrantChangeItem): string => `${c.path}${c.change === 'removed' ? ' 删除' : ` → ${typeof c.value === 'string' ? c.value : JSON.stringify(c.value)}`}`;
/** 合同改动用平台的口径：预览清单里的 set 就是新增或修改。 */
const toTokenChanges = (list: readonly PreviewContractChange[]) => list.map((c) => (c.change === 'removed' ? { path: c.path, change: 'removed' } : { path: c.path, change: 'changed', value: c.value }));

/** 一条授权给会话看的样子：有效性按「现在的生效版本」现算。 */
export function grantView(g: DesignGrantRecord, activeNow: string | null): SessionDesignGrant {
  const c = g.contract;
  const anchor = c.state === 'pending' || c.state === 'diverged' ? c.base : c.revision;
  const valid = activeNow === anchor;
  const status = !valid
    ? `合同已换成${revNo(activeNow)}，这个授权失效，要改界面需重新确认稿子`
    : c.state === 'bound' ? `按合同${revNo(c.revision)}改`
      : c.state === 'signed' ? `确认时签发了合同${revNo(c.revision)}`
        : c.state === 'activated' ? `改完后合同已自动生效为${revNo(c.revision)}`
          : c.state === 'diverged' ? `改完的结果超出确认的合同改动，${c.draftRevision ? `已起草${revNo(c.draftRevision)}` : '新版'}等你在设计 harness 拍板`
            : `合同改动 ${c.changes.length} 处待生效：改完代码、和确认的一致后自动生效${c.note ? `（${c.note}）` : ''}`;
  return {
    id: g.id, appId: g.appId, ...(g.appName ? { appName: g.appName } : {}), runId: g.runId, direction: g.direction, directionName: g.directionName,
    ...(g.frames?.length ? { screens: [...new Set(g.frames.map((s) => [s.screen, s.route, s.state].filter(Boolean).join(' · ')))] } : {}),
    confirmedAt: g.confirmedAt, contract: { state: c.state, revision: c.revision, changes: c.changes.length }, valid, status,
    ...(c.state === 'pending' && c.changes.length ? { changeLines: c.changes.slice(0, 8).map(changeLine) } : {}),
  };
}

/**
 * 问答阶段出稿（v4.37）：在问答会话里确认的高保真稿，「开始改」之后跟到能改文件的新会话——用户看来是同一个会话。
 * 新会话（handoff.reason = upgrade）第一次读授权时，把来源问答会话的有效授权改记到新会话名下（新会话已有同应用授权的不动）。幂等。
 */
export interface UpgradeAwareSessions { binding(id: string): { handoff?: { reason?: string; from?: { platformSessionId?: string } } } | undefined }
export function carryUpgradeGrants(storeRoot: string, sessionId: string, sessions: UpgradeAwareSessions | null | undefined): number {
  if (!storeRoot || !sessions) return 0;
  const handoff = sessions.binding(sessionId)?.handoff;
  const from = handoff?.reason === 'upgrade' ? handoff.from?.platformSessionId : undefined;
  if (!from || from === sessionId) return 0;
  const grants = readGrants(storeRoot);
  const own = new Set(grants.filter((g) => g.sessionId === sessionId && g.status === 'active').map((g) => g.appId));
  let moved = 0;
  const next = grants.map((g) => {
    if (g.sessionId !== from || g.status !== 'active' || own.has(g.appId)) return g;
    moved++;
    return { ...g, sessionId };
  });
  if (moved) writeGrants(storeRoot, next);
  return moved;
}

/** 会话的授权（每个应用只留最新一条有效的）。 */
export function sessionGrantViews(storeRoot: string, sessionId: string): SessionDesignGrant[] {
  if (!storeRoot) return [];
  return readGrants(storeRoot).filter((g) => g.sessionId === sessionId && g.status === 'active').map((g) => grantView(g, activeRevisionOf(storeRoot, g.appId)));
}

export interface ConfirmGrantInput { runId?: unknown; direction?: unknown; version?: unknown }
export interface ConfirmGrantOptions {
  candidatesDir: string;
  storeRoot: string;
  sessions: AiJobSessions;
  revisions: GrantRevisions;
  sessionId: string;
  input: ConfirmGrantInput;
  confirmedBy: string;
  now?: Date;
}

interface StoredCandidateLite extends Partial<Pick<StoredCandidate, 'targets' | 'shots'>> { id: string; appId: string; scope: string; sourceFingerprint: string; root: string; session?: string; directionReviews?: import("./design-preview-review.js").DirectionReview[]; l2?: { status?: string; fidelityCheck?: { verdict?: string; evidence?: string; gaps?: string[] } } }

/** 确认一版高保真稿：校验 → 绑定合同 → 记下授权（同一会话同一应用的旧授权作废）。 */
export function confirmDesignGrant(opts: ConfirmGrantOptions): DesignGrantRecord {
  const runId = typeof opts.input.runId === 'string' ? opts.input.runId.trim() : '';
  const directionId = typeof opts.input.direction === 'string' ? opts.input.direction.trim() : '';
  if (!isCandidateRunId(runId)) throw inputError('稿子编号不对');
  if (!DIRECTION_RE.test(directionId)) throw inputError('请选择要确认的方案');
  if (!SESSION_RE.test(opts.sessionId)) throw inputError('会话号不对');
  const b = opts.sessions.binding(opts.sessionId);
  if (!b || b.archived) throw inputError('找不到这个会话（可能已归档）');
  let stored: StoredCandidateLite;
  try { stored = JSON.parse(readFileSync(join(opts.candidatesDir, 'candidates', `${runId}.json`), 'utf8')) as StoredCandidateLite; }
  catch { throw inputError('这份稿子还没经过平台检查，等检查结果出来再确认'); }
  if (stored.session && stored.session !== opts.sessionId) throw inputError('这份稿子不是这个会话出的，不能在这里确认');
  const roots = [sessionRoot(b), b.workspace];
  if (!roots.includes(stored.root)) throw inputError('稿子所在目录和会话的工作区对不上');
  const src = readCandidateSource(stored.root, runId, opts.storeRoot);
  if ('invalid' in src) throw inputError(`稿子读不了：${src.invalid}`);
  if (src.fingerprint !== stored.sourceFingerprint || (opts.input.version !== undefined && opts.input.version !== src.fingerprint.slice(0, 12))) throw inputError('稿子或设计合同在检查之后变了，等平台重新检查这一版后再确认', 'conflict');
  const info = candidateConfirmInfo(src.meta);
  if (info.fidelity !== 'hifi') throw inputError('这是示意图，只用来定结构；出高保真稿后才能确认改代码');
  // 高保真 = 最终稿：看图评审判定和真实页面对不上（占位图标、简化重画）的，不能拿来授权改代码
  const review = stored.directionReviews ? stored.directionReviews.find((r) => r.id === directionId)?.result : stored.l2;
  const fc = review?.status === 'ok' ? review.fidelityCheck : undefined;
  if (fc?.verdict === 'not-final') throw inputError(`视觉评审判定这版不是最终稿（${String(fc.gaps?.[0] ?? fc.evidence ?? '和真实页面对不上').slice(0, 80)}），按真实页面重出一版高保真稿再确认`);
  if (!src.reg) throw inputError(`应用 ${src.meta.appId} 还没登记设计治理，没有合同可绑定；先登记应用再确认`);
  const direction = src.meta.directions.find((d) => d.id === directionId);
  if (!direction) throw inputError('稿子里没有这个方案');
  const appId = src.reg.appId;
  // 只解析这一个应用（不给 appIds 只展开注册表前几个）；读不到就不确认，绝不当成「未签发」去签第 1 版
  const ctx = resolveDesignContext(src.appRoot, { storeRoot: opts.storeRoot, appIds: [appId] }).contexts.find((c) => c.appId === appId);
  if (!ctx) throw inputError(`读不到 ${appId} 的设计合同状态，先在设计 harness 看一下这个应用`);
  if (ctx.state === 'stale') throw inputError(`${appId} 的生效合同存档校验没通过，先在设计 harness 处理合同再确认`);
  if ((ctx.revision?.revision ?? null) !== activeRevisionOf(opts.storeRoot, appId)) throw inputError(`${appId} 的合同状态对不上（生效记录与解析结果不一致），先在设计 harness 看一下这个应用`);
  const active = ctx?.revision?.revision ?? null;
  const at = (opts.now ?? new Date()).toISOString();
  const approvedBy = `用户（会话内确认高保真稿 ${runId} 方案「${direction.name ?? direction.id}」）`;

  let contract: DesignGrantRecord['contract'];
  const requested = Array.isArray(direction.contractChanges) ? direction.contractChanges : [];
  let items: GrantChangeItem[] = [], baseText = '', targetText = '';
  if (requested.length) {
    baseText = active ? opts.revisions.readRevision(opts.storeRoot, appId, active).snapshot?.[DESIGN_MD] ?? '' : opts.revisions.currentDesignMdOf({ repoRoot: src.appRoot, appId });
    if (!baseText) throw inputError(`读不到 ${appId} 合同${active ? revNo(active) : '当前'}的 DESIGN.md，无法登记合同改动`);
    targetText = opts.revisions.applyTokenChanges(baseText, toTokenChanges(requested));
    items = opts.revisions.designMdChanges(baseText, targetText).items;
  }
  if (items.length) {
    contract = { state: 'pending', base: active, revision: null, changes: items, baseDesignMd: baseText, targetDesignMd: targetText, updatedAt: at };
  } else if (active) {
    contract = { state: 'bound', base: active, revision: active, changes: [] };
  } else {
    // 还没签发过：稿子没带合同改动，就用当前工作区签发第 1 版
    const draft = opts.revisions.draftFromCurrent({ repoRoot: src.appRoot, storeRoot: opts.storeRoot, appId, expectedRevision: null });
    opts.revisions.activateRevisionChecked({ repoRoot: src.appRoot, storeRoot: opts.storeRoot, appId, revision: draft.revision, expectedRevision: null, approvedBy, reason: '确认高保真稿时签发第 1 版' });
    contract = { state: 'signed', base: null, revision: draft.revision, changes: [] };
  }
  const record: DesignGrantRecord = {
    id: `dg${Date.now().toString(36)}${randomBytes(3).toString('hex')}`, sessionId: opts.sessionId, appId, ...(src.reg.name ? { appName: src.reg.name } : {}),
    frames: bindFrames(opts.candidatesDir, runId, direction, stored),
    runId, direction: directionId, directionName: String(direction.name ?? direction.id), candidateFingerprint: src.fingerprint,
    confirmedAt: at, confirmedBy: opts.confirmedBy, status: 'active', contract,
  };
  const grants = readGrants(opts.storeRoot).map((g) => (g.sessionId === opts.sessionId && g.appId === appId && g.status === 'active' ? { ...g, status: 'superseded' as const, contract: stripTexts(g.contract) } : g));
  writeGrants(opts.storeRoot, [record, ...grants]);
  writeDesignFeedback(opts.candidatesDir, { at, kind: 'confirm', session: opts.sessionId, runId, appId, direction: directionId, fingerprint: src.fingerprint.slice(0, 12) });
  return record;
}

const stripTexts = (c: DesignGrantRecord['contract']): DesignGrantRecord['contract'] => { const { baseDesignMd: _b, targetDesignMd: _t, ...rest } = c; return rest; };

export interface GrantLanding { grant: DesignGrantRecord; event: 'activated' | 'diverged' }

/**
 * 待生效的合同改动：会话空闲后核对工作区。sessionId 给了只看这个会话。返回这次状态有变化的授权。
 * 只改一部分 → 继续等；碰了确认范围以外的 token、正文或元数据 → 起草进「等你拍板」；与目标一致 → 起草并生效。
 */
export function reconcileGrants(opts: { storeRoot: string; sessions: AiJobSessions; revisions: GrantRevisions; sessionId?: string; now?: Date }): GrantLanding[] {
  if (!opts.storeRoot) return [];
  const grants = readGrants(opts.storeRoot);
  const out: GrantLanding[] = [];
  let dirty = false;
  const at = (opts.now ?? new Date()).toISOString();
  for (const g of grants) {
    if (g.status !== 'active' || g.contract.state !== 'pending' || (opts.sessionId && g.sessionId !== opts.sessionId)) continue;
    const b = opts.sessions.binding(g.sessionId);
    if (!b || b.archived || sessionBusy(b as AiJobSession)) continue;
    const c = g.contract;
    if (activeRevisionOf(opts.storeRoot, g.appId) !== c.base) continue; // 合同被别处换版：授权已失效，不再自动生效
    const root = sessionRoot(b);
    let current: string;
    try { current = opts.revisions.currentDesignMdOf({ repoRoot: root, appId: g.appId }); }
    catch (e) { const note = `读不到工作区的风格：${(e as Error).message.slice(0, 160)}`; if (c.note !== note) { c.note = note; c.updatedAt = at; dirty = true; } continue; }
    const { items: remaining, bodyChanged, metadataChanged } = opts.revisions.designMdChanges(c.targetDesignMd ?? '', current);
    const approved = new Set(c.changes.map((i) => i.path));
    const outside = opts.revisions.designMdChanges(c.baseDesignMd ?? '', current).items.filter((i) => !approved.has(i.path));
    if (bodyChanged) outside.push({ path: '规范正文', change: 'changed' });
    if (metadataChanged) outside.push({ path: '规范元数据', change: 'changed' });
    try {
      if (!remaining.length && !outside.length) {
        const draft = opts.revisions.draftFromCurrent({ repoRoot: root, storeRoot: opts.storeRoot, appId: g.appId, parentRevision: c.base });
        opts.revisions.activateRevisionChecked({ repoRoot: root, storeRoot: opts.storeRoot, appId: g.appId, revision: draft.revision, expectedRevision: c.base, approvedBy: `用户（会话内确认高保真稿 ${g.runId} 方案「${g.directionName}」）`, reason: '改完代码后与确认的合同改动一致，自动生效' });
        g.contract = { ...stripTexts(c), state: 'activated', revision: draft.revision, note: '', updatedAt: at };
        out.push({ grant: g, event: 'activated' });
      } else if (outside.length) {
        const draft = opts.revisions.draftFromCurrent({ repoRoot: root, storeRoot: opts.storeRoot, appId: g.appId, parentRevision: c.base });
        g.contract = { ...stripTexts(c), state: 'diverged', draftRevision: draft.revision, note: `确认范围以外改了 ${outside.length} 处：${outside.slice(0, 3).map((i) => i.path).join('、')}`, updatedAt: at };
        out.push({ grant: g, event: 'diverged' });
      } else {
        const note = `还差 ${remaining.length} 处`;
        if (c.note !== note) { c.note = note; c.updatedAt = at; dirty = true; }
        continue;
      }
    } catch (e) {
      const note = `自动生效没成：${(e as Error).message.split('\n')[0]!.slice(0, 160)}`;
      if (c.note !== note) { c.note = note; c.updatedAt = at; dirty = true; }
      continue;
    }
    dirty = true;
  }
  if (dirty) writeGrants(opts.storeRoot, grants);
  return out;
}

export function grantConfirmedText(g: DesignGrantRecord): string {
  const view = grantView(g, g.contract.state === 'pending' ? g.contract.base : g.contract.revision);
  return `已确认高保真稿 ${g.runId} 方案「${g.directionName}」：授权按这版改 ${g.appName ?? g.appId} 的界面。${view.status}。`;
}
export function grantLandingText(l: GrantLanding): string {
  const g = l.grant;
  return l.event === 'activated'
    ? `${g.appName ?? g.appId} 的合同改动已和确认的一致，自动生效为${revNo(g.contract.revision)}。`
    : `${g.appName ?? g.appId} 改完的结果超出确认的合同改动（${g.contract.note ?? ''}），已起草${revNo(g.contract.draftRevision)}，等你在设置 → 设计 harness 拍板。`;
}

export interface MountGrantOptions {
  candidatesDir: string | null;
  storeRoot: string;
  sessions: AiJobSessions | null;
  revisions: () => Promise<GrantRevisions | null>;
  actor: (c: Context) => string;
  notify?: (sessionId: string, key: string, text: string) => void;
}

/** POST /api/runtime-sessions/:id/design-grants：确认一版高保真稿。权限同设计 harness（平台控制权限）。 */
export function mountDesignGrants(app: Hono, allowed: (c: Context) => boolean, opts: MountGrantOptions): void {
  app.post('/api/runtime-sessions/:id/design-grants', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    if (!allowed(c)) return c.json({ error: '需要平台控制权限才能确认稿子', code: 'RT_FORBIDDEN' }, 403);
    if (!opts.candidatesDir || !opts.storeRoot || !opts.sessions) return c.json({ error: '当前服务没有平台数据目录或会话管理，记不下这次确认', code: 'unavailable' }, 503);
    let input: ConfirmGrantInput = {};
    try { const v = await c.req.json(); if (v && typeof v === 'object') input = v as ConfirmGrantInput; } catch { return c.json({ error: '请求体不是 JSON', code: 'input' }, 400); }
    const revisions = await opts.revisions().catch(() => null);
    if (!revisions) return c.json({ error: '当前源码树没有设计合同脚本，无法绑定合同', code: 'unavailable' }, 503);
    try {
      const grant = confirmDesignGrant({ candidatesDir: opts.candidatesDir, storeRoot: opts.storeRoot, sessions: opts.sessions, revisions, sessionId: c.req.param('id'), input, confirmedBy: opts.actor(c) });
      try { opts.notify?.(grant.sessionId, `${grant.id}-confirm`, grantConfirmedText(grant)); } catch { /* 时间线通知失败不影响授权 */ }
      return c.json({ ok: true, grant: grantView(grant, activeRevisionOf(opts.storeRoot, grant.appId)) });
    } catch (e) {
      const err = e as Error & { code?: string };
      const code = err.code === 'conflict' || err.name === 'RevisionConflictError' ? 'conflict' : err.code === 'input' || err.name === 'DesignRevisionError' ? 'input' : 'error';
      return c.json({ error: err.message, code }, code === 'conflict' ? 409 : code === 'input' ? 400 : 500);
    }
  });
}

/** 会话有动静就看一眼待生效的合同改动（防抖）。返回停止函数。 */
export function watchDesignGrants(runtime: { on(event: 'session', fn: (e: { platformSessionId: string }) => void): unknown; off?(event: 'session', fn: (e: { platformSessionId: string }) => void): unknown }, opts: { storeRoot: string; sessions: AiJobSessions; revisions: () => Promise<GrantRevisions | null>; onLanding?: (l: GrantLanding) => void; delayMs?: number }): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const onSession = ({ platformSessionId: id }: { platformSessionId: string }) => {
    if (!id || timers.has(id)) return;
    if (!readGrants(opts.storeRoot).some((g) => g.sessionId === id && g.status === 'active' && g.contract.state === 'pending')) return;
    const t = setTimeout(() => {
      timers.delete(id);
      void opts.revisions().then((revisions) => {
        if (!revisions) return;
        for (const l of reconcileGrants({ storeRoot: opts.storeRoot, sessions: opts.sessions, revisions, sessionId: id })) { try { opts.onLanding?.(l); } catch { /* 通知失败不影响结果 */ } }
      }).catch(() => { /* 下次再看 */ });
    }, opts.delayMs ?? 1500);
    t.unref?.();
    timers.set(id, t);
  };
  runtime.on('session', onSession);
  return () => { for (const t of timers.values()) clearTimeout(t); timers.clear(); runtime.off?.('session', onSession); };
}
