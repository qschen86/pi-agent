/**
 * 记忆对齐的模型判定（DeepSeek flash，提示词版本 memory-align@1）：
 * 只判送进来的配对讲的是不是同一件事、说法是否相反；判定结果按配对内容指纹缓存，同一对不重判。
 */
import { invokeStructured, type ModelInvocationPort, type RoleModelConfig } from '@pi-agent/model-port';
import { deepSeekCostUsd, invocationCostUsd } from '../../deepseek-usage.js';
import { sha } from './sources.js';
import type { AlignEstimate, Basis, MissingVerdict, PairVerdict, Relation } from './types.js';
import { RUNTIME_LABEL, type PlatformStatement, type RuntimeStatement } from './types.js';
import type { MissingCandidate, PairPP, PairPR, PairRR } from './match.js';

export const ALIGN_VERSION = 'memory-align@1';
export const ALIGN_CONFIG: RoleModelConfig = {
  role: 'memoryCandidate', provider: 'deepseek', model: 'deepseek-flash', thinking: 'off',
  promptVersion: ALIGN_VERSION, schemaVersion: ALIGN_VERSION, timeoutMs: 90_000, maxAttempts: 2
};
export const MISSING_CONFIG: RoleModelConfig = { ...ALIGN_CONFIG, promptVersion: 'memory-align-missing@1', schemaVersion: 'memory-align-missing@1' };
export const BATCH = 20;

const RELATIONS: readonly Relation[] = ['consistent', 'conflict', 'unrelated', 'scope-differs', 'duplicate'];
const BASES: readonly Basis[] = ['preference', 'fact', 'unknown'];

export type AnyPair = { kind: 'pr'; p: PairPR } | { kind: 'rr'; p: PairRR } | { kind: 'pp'; p: PairPP };

/** 配对的缓存键：提示词版本 + 两边内容指纹（顺序无关）。 */
export function pairKey(pair: AnyPair): string {
  const [x, y] = pair.kind === 'pr' ? [pair.p.platform.hash, pair.p.item.hash] : [pair.p.a.hash, pair.p.b.hash];
  return sha(`${ALIGN_VERSION}\u0000${pair.kind}\u0000${[x, y].sort().join('\u0000')}`).slice(0, 32);
}
export const missingKey = (c: MissingCandidate): string => sha(`${MISSING_CONFIG.promptVersion}\u0000${c.item.hash}\u0000${c.near.map(n => n.hash).sort().join(',')}`).slice(0, 32);

const side = (s: PlatformStatement | RuntimeStatement): { who: string; text: string; project?: string } =>
  'topicId' in s ? { who: '平台记忆（组织标准）', text: s.statement, ...(s.project ? { project: s.project } : {}) } : { who: `${RUNTIME_LABEL[s.runtime]} 的私有记忆`, text: s.text, ...(s.project ? { project: s.project } : {}) };

const PAIR_SYSTEM = [
  '你在核对 AI 编程助手的记忆是否互相冲突。每组给两句记忆 a、b（可能来自平台组织记忆，或某个 runtime 的私有记忆）。',
  '对每组给 relation：',
  '- conflict：两句针对同一件事，按其中一句做就会违反另一句（做法、取值、域名、流程相反或不兼容）',
  '- consistent：讲同一件事，说法一致或一句是另一句的细化',
  '- duplicate：只用于两句都是平台记忆、要求本质相同（可合并）',
  '- scope-differs：看似相反，但适用范围不同（不同项目、不同 runtime、不同场景），可以同时成立',
  '- unrelated：讲的不是同一件事',
  '再给 basis：冲突点是用户的偏好 / 约定（preference）、代码 / 环境 / 流程的客观事实（fact），还是看不出（unknown）。',
  '拿不准是不是冲突就不要判 conflict。reason 用一句中文说清楚冲突点，不超过 60 字。',
  '只输出 JSON：{"items":[{"id":"…","relation":"…","basis":"…","reason":"…"}]}'
].join('\n');

const MISSING_SYSTEM = [
  '你在核对 runtime 私有记忆里有没有平台组织记忆漏掉的用户要求。每条给一句 runtime 记忆和几条最接近的平台记忆。',
  'userPreference：这句是否记录了用户本人明确提出、以后长期适用的偏好或要求（不是工具坑、任务进展、一次性的事、模型自己的经验）。',
  'covered：平台记忆里是否已经有同样意思的条目。',
  'reason 用一句中文说明，不超过 50 字。只输出 JSON：{"items":[{"id":"…","userPreference":true,"covered":false,"reason":"…"}]}'
].join('\n');

const tokensOf = (s: string): number => Math.ceil([...s].length * 1.2);

/** 判定前估算：调用数、token、美元（首次全量扫描要先给人看）。 */
export function estimate(pairs: readonly AnyPair[], missing: readonly MissingCandidate[], now: Date, sessions = 0): AlignEstimate {
  const pairChars = pairs.reduce((n, x) => n + (x.kind === 'pr' ? x.p.platform.statement.length + x.p.item.text.length : x.kind === 'rr' ? x.p.a.text.length + x.p.b.text.length : x.p.a.statement.length + x.p.b.statement.length) + 80, 0);
  const missChars = missing.reduce((n, m) => n + m.item.text.length + m.near.reduce((k, p) => k + p.statement.length, 0) + 60, 0);
  const calls = Math.ceil(pairs.length / BATCH) + Math.ceil(missing.length / BATCH);
  const input = tokensOf('x'.repeat(pairChars + missChars)) + calls * 500;
  const output = pairs.length * 45 + missing.length * 35;
  const usd = Math.round(deepSeekCostUsd('deepseek-flash', { input, output }, now) * 1e4) / 1e4;
  return { pairs: pairs.length + missing.length, calls, tokens: input + output, usd, sessions };
}

export interface JudgeResult<T> { verdicts: Map<string, T>; calls: number; costUsd: number; failures: number }


/** 判一批配对：返回成功判出的（失败的不缓存，下次再判）。 */
export async function judgePairs(port: ModelInvocationPort, pairs: readonly AnyPair[], now: () => Date, opts: { maxCalls?: number; leftUsd?: () => number } = {}): Promise<JudgeResult<PairVerdict>> {
  const verdicts = new Map<string, PairVerdict>();
  let calls = 0, costUsd = 0, failures = 0;
  for (let i = 0; i < pairs.length; i += BATCH) {
    if (calls >= (opts.maxCalls ?? Infinity) || costUsd >= (opts.leftUsd?.() ?? Infinity)) break;
    const batch = pairs.slice(i, i + BATCH);
    const ids = new Map(batch.map(p => [pairKey(p).slice(0, 12), pairKey(p)]));
    const payload = batch.map(p => {
      const [a, b] = p.kind === 'pr' ? [p.p.platform, p.p.item] : [p.p.a, p.p.b];
      return { id: pairKey(p).slice(0, 12), a: side(a), b: side(b) };
    });
    calls++;
    const r = await invokeStructured<{ items: Array<{ id?: unknown; relation?: unknown; basis?: unknown; reason?: unknown }> }>(
      port, ALIGN_CONFIG, { system: PAIR_SYSTEM, prompt: JSON.stringify({ pairs: payload }) },
      v => (Array.isArray((v as { items?: unknown } | null)?.items) ? [] : ['items must be an array']), now
    );
    costUsd += invocationCostUsd(r, 'deepseek-flash', now());
    if (!r.ok || !r.value) { failures++; continue; }
    const at = now().toISOString();
    for (const raw of r.value.items) {
      const key = typeof raw?.id === 'string' ? ids.get(raw.id) : undefined;
      if (!key || verdicts.has(key)) continue;
      const relation = RELATIONS.includes(raw.relation as Relation) ? raw.relation as Relation : 'unrelated';
      const basis = BASES.includes(raw.basis as Basis) ? raw.basis as Basis : 'unknown';
      verdicts.set(key, { relation, basis, reason: typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 120) : '', at });
    }
  }
  return { verdicts, calls, costUsd, failures };
}

export async function judgeMissing(port: ModelInvocationPort, list: readonly MissingCandidate[], now: () => Date, opts: { maxCalls?: number; leftUsd?: () => number } = {}): Promise<JudgeResult<MissingVerdict>> {
  const verdicts = new Map<string, MissingVerdict>();
  let calls = 0, costUsd = 0, failures = 0;
  for (let i = 0; i < list.length; i += BATCH) {
    if (calls >= (opts.maxCalls ?? Infinity) || costUsd >= (opts.leftUsd?.() ?? Infinity)) break;
    const batch = list.slice(i, i + BATCH);
    const ids = new Map(batch.map(c => [missingKey(c).slice(0, 12), missingKey(c)]));
    const payload = batch.map(c => ({ id: missingKey(c).slice(0, 12), runtime: RUNTIME_LABEL[c.item.runtime], text: c.item.text, platform: c.near.map(n => n.statement) }));
    calls++;
    const r = await invokeStructured<{ items: Array<{ id?: unknown; userPreference?: unknown; covered?: unknown; reason?: unknown }> }>(
      port, MISSING_CONFIG, { system: MISSING_SYSTEM, prompt: JSON.stringify({ items: payload }) },
      v => (Array.isArray((v as { items?: unknown } | null)?.items) ? [] : ['items must be an array']), now
    );
    costUsd += invocationCostUsd(r, 'deepseek-flash', now());
    if (!r.ok || !r.value) { failures++; continue; }
    const at = now().toISOString();
    for (const raw of r.value.items) {
      const key = typeof raw?.id === 'string' ? ids.get(raw.id) : undefined;
      if (!key || verdicts.has(key)) continue;
      verdicts.set(key, { userPreference: raw.userPreference === true, covered: raw.covered === true, reason: typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 120) : '', at });
    }
  }
  return { verdicts, calls, costUsd, failures };
}
