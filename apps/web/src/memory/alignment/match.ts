/**
 * 记忆对齐的配对：只把讲同一件事的条目放在一起送模型，不做两两全比。
 * 中文按字二元组、英文按词切分，按逆文档频率加权算重叠度（不调模型、不花钱）。
 */
import type { PlatformStatement, RuntimeStatement } from './types.js';

/** 规矩类措辞：只比这类话；进展、流水、事实记录不比。 */
export const RULE_CUE = /必须|不要|不得|不能|别再|禁止|一律|统一|默认|优先|只用|只能|只在|只看|一定|务必|应该|应当|要求|记住|以后|每次|不再|改用|换成|红线|约定|规范|偏好|习惯|\b(?:must|never|always|should|don't|do not|prefer|only use|avoid|instead)\b/i;

export const isRuleLike = (s: Pick<RuntimeStatement, 'text' | 'userSaid' | 'rule'>): boolean => !!s.rule || !!s.userSaid || RULE_CUE.test(s.text);

/** 常见到没区分度的二元组（措辞、助词），不参与相似度。 */
const STOP = new Set(['用户', '不要', '必须', '一个', '时候', '如果', '需要', '可以', '这个', '进行', '使用', '已经', '没有', '就是', '以及', '或者', '因为', '所以', '时要', '的时', '要求', '应该', '不能', '不得', '一律', '统一', '默认', '优先', '我们', '他们', '之前', '之后', '然后', '直接', '自己', '这里', '那里', '这些', '所有', '每次', '以后', '记住', '明确']);

export function tokens(text: string): string[] {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9._/-]{2,}/g)) {
    const w = m[0].replace(/[._/-]+$/, '');
    if (w.length >= 3 && !/^\d+$/.test(w)) out.add(w);
  }
  for (const run of lower.match(/[一-鿿]+/g) ?? []) {
    if (run.length === 1) continue;
    for (let i = 0; i + 1 < run.length; i++) { const bg = run.slice(i, i + 2); if (!STOP.has(bg)) out.add(bg); }
  }
  return [...out];
}

/** 逆文档频率：在整批语料里越少见的词越有区分度。 */
export function idfOf(docs: readonly string[][]): Map<string, number> {
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d) df.set(t, (df.get(t) ?? 0) + 1);
  const n = docs.length || 1;
  const idf = new Map<string, number>();
  for (const [t, c] of df) idf.set(t, Math.log(1 + n / c));
  return idf;
}

export interface Vec { w: Map<string, number>; sum: number }

export function vecOf(toks: readonly string[], idf: Map<string, number>): Vec {
  const w = new Map<string, number>();
  let sum = 0;
  for (const t of toks) { const v = idf.get(t) ?? 0; if (v <= 0) continue; w.set(t, v); sum += v; }
  return { w, sum };
}

/** 短的一句里至少要有这么多个词才参与比对（太短的句子重叠度没有意义） */
export const MIN_TOKENS = 5;

/**
 * 两句讲的是不是同一件事：共有词的逆文档频率之和 ÷ 较短一句的总和（加权重叠系数）。
 * 不用余弦：runtime 记忆常是几百字的长段，余弦会被长句稀释；重叠系数看「短的那句有多少被另一句覆盖」。
 */
export function similarity(a: Vec, b: Vec): number {
  if (Math.min(a.w.size, b.w.size) < MIN_TOKENS) return 0;
  const min = Math.min(a.sum, b.sum);
  const [small, big] = a.w.size <= b.w.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [t, v] of small.w) if (big.w.has(t)) dot += v;
  return dot / min;
}

/** 平台 ↔ runtime 至少这么像才送模型。 */
export const PR_MIN = 0.35;
/** runtime ↔ runtime（没有平台条目可依）要更像才送。 */
export const RR_MIN = 0.45;
/** 平台条目之间疑似重复。 */
export const PP_MIN = 0.6;
/** 每句最多配几个对象。 */
const TOP_K = 2;

export interface PairPR { platform: PlatformStatement; item: RuntimeStatement; sim: number }
export interface PairRR { a: RuntimeStatement; b: RuntimeStatement; sim: number }
export interface PairPP { a: PlatformStatement; b: PlatformStatement; sim: number }
export interface MissingCandidate { item: RuntimeStatement; near: PlatformStatement[] }

export interface Candidates { pr: PairPR[]; rr: PairRR[]; pp: PairPP[]; missing: MissingCandidate[] }

/** 项目条目只和同项目（或没标项目）的 runtime 记忆比；个人偏好和谁都比。 */
const inScope = (p: PlatformStatement, r: RuntimeStatement): boolean => p.domain === 'personal' || !p.project || !r.project || p.project === r.project;

export function candidates(platform: readonly PlatformStatement[], runtime: readonly RuntimeStatement[]): Candidates {
  const items = runtime.filter(isRuleLike);
  const pToks = platform.map(p => tokens(p.statement));
  const rToks = items.map(r => tokens(r.text));
  const idf = idfOf([...pToks, ...rToks]);
  const pv = pToks.map(t => vecOf(t, idf));
  const rv = rToks.map(t => vecOf(t, idf));

  // 平台 ↔ runtime
  const pr: PairPR[] = [];
  const bestP = new Map<number, Array<{ i: number; sim: number }>>();
  items.forEach((r, ri) => {
    const scored = platform.map((p, pi) => ({ i: pi, sim: inScope(p, r) ? similarity(pv[pi]!, rv[ri]!) : 0 })).sort((a, b) => b.sim - a.sim);
    bestP.set(ri, scored.slice(0, 3));
    for (const s of scored.slice(0, TOP_K)) if (s.sim >= PR_MIN) pr.push({ platform: platform[s.i]!, item: r, sim: s.sim });
  });

  // 平台漏了：明写是用户说的、平台没有相近条目的
  const missing: MissingCandidate[] = [];
  items.forEach((r, ri) => {
    const near = bestP.get(ri) ?? [];
    if (r.userSaid && !(near[0] && near[0].sim >= PR_MIN)) missing.push({ item: r, near: near.filter(n => n.sim > 0).map(n => platform[n.i]!) });
  });

  // runtime ↔ runtime：倒排索引找候选，只配不同 runtime 的；两边都已和同一条平台条目配上的，由平台来裁，不另配
  const index = new Map<string, number[]>();
  rToks.forEach((ts, i) => { for (const t of ts) (index.get(t) ?? index.set(t, []).get(t)!).push(i); });
  const maxDf = Math.max(8, Math.floor(items.length * 0.05));
  const covered = (i: number): Set<string> => new Set((bestP.get(i) ?? []).filter(s => s.sim >= PR_MIN).map(s => platform[s.i]!.topicId));
  const rr: PairRR[] = [];
  const seen = new Set<string>();
  items.forEach((a, ai) => {
    const hits = new Map<number, number>();
    for (const t of rToks[ai]!) { const list = index.get(t)!; if (list.length > maxDf) continue; for (const bi of list) if (bi !== ai && items[bi]!.runtime !== a.runtime) hits.set(bi, (hits.get(bi) ?? 0) + 1); }
    const scored = [...hits.keys()].map(bi => ({ bi, sim: similarity(rv[ai]!, rv[bi]!) })).filter(s => s.sim >= RR_MIN).sort((x, y) => y.sim - x.sim).slice(0, TOP_K);
    const ca = covered(ai);
    for (const s of scored) {
      const key = ai < s.bi ? `${ai}:${s.bi}` : `${s.bi}:${ai}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const cb = covered(s.bi);
      if ([...ca].some(id => cb.has(id))) continue;
      rr.push({ a, b: items[s.bi]!, sim: s.sim });
    }
  });

  // 平台条目之间
  const pp: PairPP[] = [];
  for (let i = 0; i < platform.length; i++) for (let j = i + 1; j < platform.length; j++) {
    const sim = similarity(pv[i]!, pv[j]!);
    if (sim >= PP_MIN) pp.push({ a: platform[i]!, b: platform[j]!, sim });
  }
  return { pr, rr, pp, missing };
}
