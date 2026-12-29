/**
 * 记忆对齐的快照读取：把平台条目和各 runtime 的私有记忆拆成「一句一条」。
 * 这里只做纯转换；读文件 / 调 pi-runtime 的部分由调用方注入（只读接口，见 packages/runtime-memory）。
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { MemoryEntry, MemorySnapshot } from '../../../../../packages/runtime-memory/src/index.js';
import type { NativeMemorySnapshot } from '../../../../../packages/runtime-memory/src/native/types.js';
import { activeRuleOf, isEnforced } from '../public/pipeline/injection.js';
import { PROGRESS_SUB, type Topic } from '../public/pipeline/types.js';
import type { AlignRuntime, PlatformStatement, RuntimeStatement } from './types.js';

export const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
/** 比对用的规范化：去空白差异，英文小写。 */
export const normalize = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

const MIN_CHARS = 8;
const MAX_CHARS = 400;
/** 明写着是用户说的 / 用户的偏好 */
export const USER_CUE = /用户(?:明确|亲口|要求|希望|偏好|说过?|强调|指出|不喜欢|喜欢|不要|坚持|确认|定的|拍板)|(?:the )?user (?:wants|prefers|asked|said|requires|insists|likes|dislikes)/i;

/** 一段 Markdown → 一句一条：去掉 frontmatter、代码块、标题，列表符号剥掉，太短的丢掉。 */
export function splitStatements(text: string): string[] {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const out: string[] = [];
  let fence = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence || !line || /^#{1,6}\s/.test(line) || /^\|?\s*:?-{3,}/.test(line)) continue;
    const text = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/^>\s*/, '').replace(/^\[[a-z-]+\]\s*/i, '')
      // 「**Why:**」「**How to apply:**」这类小标签：去掉标签留正文，只有标签的行丢掉
      .replace(/^\*{0,2}(?:why|how to apply|原因|怎么用)\s*[:：]\s*\*{0,2}\s*/i, '').replace(/\*\*/g, '').trim();
    if ([...text].length < MIN_CHARS) continue;
    out.push(text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text);
  }
  return out;
}

const make = (runtime: AlignRuntime, unit: string, text: string, extra: Omit<RuntimeStatement, 'runtime' | 'unit' | 'ref' | 'text' | 'hash'>): RuntimeStatement => {
  const h = sha(`${runtime}\u0000${unit}\u0000${normalize(text)}`);
  return { runtime, unit, ref: `${unit}#${h.slice(0, 10)}`, text, hash: h, ...extra };
};

/** 同一单元里重复的句子只留一句。 */
const dedupe = (list: RuntimeStatement[]): RuntimeStatement[] => { const seen = new Set<string>(); return list.filter(s => (seen.has(s.ref) ? false : (seen.add(s.ref), true))); };

/** Claude 项目记忆（一个项目目录一份快照）：只比主题文件，索引 MEMORY.md 不单独比。 */
export function claudeStatements(snap: NativeMemorySnapshot, dir: string, project: string | null): RuntimeStatement[] {
  if (snap.status !== 'ready') return [];
  const out: RuntimeStatement[] = [];
  for (const e of snap.entries) {
    if (e.state !== 'ok' || e.section !== 'topic') continue;
    const lines = [...(e.description ? [e.description] : []), ...splitStatements(e.content)];
    // 只认明写着「用户要求 / 用户说」的句子；feedback 类文件里也有大量模型自己的经验，不整篇算用户说的
    const rule = e.kind === 'feedback' || e.kind === 'user';
    for (const text of lines) out.push(make('claude-code', `${snap.scopeKey}/${e.path}`, text, { locator: join(dir, e.path), project, at: e.mtime, ...(USER_CUE.test(text) ? { userSaid: true } : {}), ...(rule ? { rule: true } : {}) }));
  }
  return dedupe(out);
}

/** Codex 记忆：MEMORY.md 各组、记忆摘要、手记；原始会话摘要（rollout_summaries）不比。 */
export function codexStatements(snap: NativeMemorySnapshot, root: string): RuntimeStatement[] {
  if (snap.status !== 'ready') return [];
  const out: RuntimeStatement[] = [];
  for (const e of snap.entries) {
    if (e.state !== 'ok' || !(e.section === 'memory' || e.section === 'summary' || e.section === 'note')) continue;
    for (const text of splitStatements(e.content)) out.push(make('codex', e.id, text, { locator: join(root, e.path), project: null, at: e.mtime, ...(USER_CUE.test(text) ? { userSaid: true } : {}) }));
  }
  return dedupe(out);
}

/** Pi 工具坑里讲共用环境的（域名、部署脚本、目录、门禁）才比；其余工具坑是 Pi 自己的特色。 */
const SHARED_ENV = /harness\.fund|deploy-gui|deploy-when-idle|\.pi-worktrees|\.pi-agent-gui|AGENTS\.md|门禁|部署|域名|验收|worktree/i;
const PI_RULE_CATEGORIES = new Set(['preference', 'convention', 'correction']);

export function piStatements(snap: MemorySnapshot, scopeLabel: string): RuntimeStatement[] {
  const out: RuntimeStatement[] = [];
  for (const e of snap.entries) {
    if (!piComparable(e)) continue;
    const prov = e.provenance?.last ?? e.provenance?.first ?? null;
    const sessionId = prov?.platformSessionId ?? undefined;
    const text = e.content.replace(/^\[[a-z-]+\]\s*/i, '').replace(/\s+/g, ' ').trim();
    if ([...text].length < MIN_CHARS) continue;
    // target=user 是用户画像（事实），不算要求；偏好类和明写「用户要求」的才算
    const userSaid = e.category === 'preference' || USER_CUE.test(text);
    out.push(make('pi', `${scopeLabel}/${e.id}`, text.length > MAX_CHARS * 2 ? `${text.slice(0, MAX_CHARS * 2)}…` : text, {
      locator: `Pi 记忆编号 ${e.id}（${snap.project ? `项目库 ${snap.project}` : '全局库'}，target=${e.target}${e.category ? `，category=${e.category}` : ''}）`,
      project: e.project ?? snap.project ?? null, at: prov?.writtenAt ?? e.created ?? null,
      ...(sessionId ? { sessionId } : {}), ...(userSaid ? { userSaid: true } : {}), ...(e.category && PI_RULE_CATEGORIES.has(e.category) ? { rule: true } : {})
    }));
  }
  return dedupe(out);
}

export function piComparable(e: MemoryEntry): boolean {
  if (e.target === 'memory' || e.target === 'user') return true;
  if (e.target !== 'failure') return false;
  if (e.category && PI_RULE_CATEGORIES.has(e.category)) return true;
  return SHARED_ENV.test(e.content);
}

/** 平台条目：常驻 + 按需（素材、待裁决、进展不比）。 */
export function platformStatements(topics: readonly Topic[]): PlatformStatement[] {
  const out: PlatformStatement[] = [];
  for (const t of topics) {
    if (t.tier === 'material' || t.pending || t.sub === PROGRESS_SUB) continue;
    const ruleId = isEnforced(t) ? activeRuleOf(t).ruleId : undefined;
    const statement = t.statement;
    out.push({
      topicId: t.id, topic: t.topic, statement, domain: t.domain, project: t.project,
      saidAt: t.override?.statement ? t.override.at : (t.signals?.lastAt || t.asOf),
      ...(ruleId ? { ruleId } : {}),
      hash: sha(`platform\u0000${t.id}\u0000${normalize(`${t.condition ?? ''} ${statement}`)}`)
    });
  }
  return out;
}

/** Claude 项目目录键 → 平台项目名（键里带项目目录名，worktree 目录也归到原项目）；认不出返回 null。 */
export function claudeProjectOf(key: string, projects: readonly string[]): string | null {
  const lower = key.toLowerCase();
  let best: string | null = null;
  for (const p of projects) {
    const seg = p.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    if (!seg) continue;
    if (lower.endsWith(`-${seg}`) || lower.includes(`-${seg}--`)) if (!best || seg.length > best.length) best = p;
  }
  return best;
}
