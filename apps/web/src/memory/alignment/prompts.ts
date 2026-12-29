/**
 * 记忆对齐交给 runtime 自己执行的提示词：平台不直接写任何 runtime 的记忆库，
 * 修正由该 runtime 的会话用它自己的方式完成（Claude 改记忆文件 / Pi 用记忆工具 / Codex 写手记并改记忆文件）。
 */
import { RUNTIME_LABEL, type AlignFinding, type AlignRuntime } from './types.js';

export const VERDICT_FILE = '.diagnostics/memory-align/verdicts.json';

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);
const truthLabel = (f: AlignFinding): string => {
  const t = f.truth!;
  if (t.source === 'platform') return `平台记忆「${f.platform?.find(p => p.topicId === t.topicId)?.topic ?? t.topicId ?? ''}」`;
  if (t.source === 'repo') return `仓库与线上现状核查${t.evidence ? `（${clip(t.evidence, 80)}）` : ''}`;
  return '用户在记忆 harness 里的裁决';
};

const HOW: Record<AlignRuntime, string[]> = {
  'claude-code': [
    '- 用编辑工具直接改上面列出的记忆文件：把冲突的句子改成和标准一致的说法，或者删掉这句；整篇都已过时就删掉文件，并同步删改同目录 MEMORY.md 里指向它的那一行。',
    '- 文件 frontmatter（name / description / metadata）保持合法；description 里有同样过时的说法一起改。'
  ],
  pi: [
    '- 用你自带的记忆工具处理：按上面的记忆编号把条目替换成和标准一致的说法；整条都已过时就删除这条。',
    '- 不要用 shell 或脚本直接改记忆数据库文件。'
  ],
  codex: [
    '- 在 ~/.codex/memories/extensions/ad_hoc/notes/ 下新建一个 Markdown 手记 platform-alignment-<今天日期>.md，逐条写「旧说法 → 正确说法」和一句原因，让以后的记忆整理照这个更正。',
    '- 同时直接改上面列出的 ~/.codex/memories 里的文件（MEMORY.md / memory_summary.md / 手记）：把冲突的句子改成和标准一致的说法，或者删掉这句。',
    '- 不要动 ~/.codex/memories 下的数据库文件和 .git 目录，也不要改 rollout_summaries。'
  ]
};

/** 一个 runtime 一个修正会话：这一批冲突一次改完。 */
export function fixPrompt(runtime: AlignRuntime, findings: readonly AlignFinding[], attempt: number): string {
  const lines: string[] = [
    `【记忆对齐 · 修正 ${RUNTIME_LABEL[runtime]} 的私有记忆】`,
    '平台记忆是组织级的标准，各 runtime 可以有自己的特色记忆，但不能和标准冲突，否则几个 runtime 做出来的东西会不一样。',
    `下面 ${findings.length} 处是你自己的私有记忆和标准说法相反，请以标准为准修正你自己的记忆${attempt > 1 ? '（上一次修正后核对时冲突还在，这是第 2 次，请确认真的改到了）' : ''}：`,
    ''
  ];
  findings.forEach((f, i) => {
    lines.push(`${i + 1}. 位置：${f.items[0]!.locator}`);
    for (const it of f.items) lines.push(`   你记的：「${clip(it.text, 240)}」`);
    lines.push(`   标准说法：「${clip(f.truth!.statement, 240)}」（来源：${truthLabel(f)}）`);
    if (f.reason) lines.push(`   冲突点：${clip(f.reason, 120)}`);
  });
  lines.push('', '怎么改：', ...HOW[runtime], '',
    '边界：',
    '- 只改上面列出的记忆，不改别的记忆；不改代码仓库、不提交、不部署，也不改平台记忆。',
    '- 和标准不冲突的特色记忆（工具用法、工程经验）保持原样。',
    '- 如果你确认某条标准说法本身是错的，不要改那条，在回复里写明理由，平台会交给用户裁决。',
    '',
    '改完回复：每条一行「第 N 条：改成了… / 删除了… / 没改（理由）」。不需要别的说明。');
  return lines.join('\n');
}

/** runtime 之间事实冲突的核查会话：只读核查，结果写进工作目录的 verdicts.json。 */
export function verifyPrompt(findings: readonly AlignFinding[]): string {
  const lines: string[] = [
    '【记忆对齐 · 核查事实】',
    '两个 runtime 的私有记忆对同一件事说法相反，平台记忆里没有这条。请按当前仓库代码、文档和线上现状核查，判定哪边对。',
    ''
  ];
  findings.forEach((f, i) => {
    const [a, b] = f.items;
    lines.push(`${i + 1}. 编号 ${f.id}`);
    lines.push(`   A（${RUNTIME_LABEL[a!.runtime]}）：「${clip(a!.text, 240)}」`);
    lines.push(`   B（${RUNTIME_LABEL[b!.runtime]}）：「${clip(b!.text, 240)}」`);
    if (f.reason) lines.push(`   分歧：${clip(f.reason, 120)}`);
  });
  lines.push('',
    `把结论写进当前工作目录下的 ${VERDICT_FILE}（目录不存在就建），格式：`,
    '{"items":[{"id":"编号","correct":"a | b | neither | unsure","fact":"正确的说法，一句话","evidence":"依据：文件路径、命令或输出摘要"}]}',
    '- 两边都不对写 neither 并在 fact 里写正确说法；查不清写 unsure，不要猜。',
    '- 只读核查：不改代码、不提交、不部署，不改任何记忆（平台记忆和各 runtime 的私有记忆都不改）。',
    '写完回复一行「已核查 N 条」。');
  return lines.join('\n');
}

export interface VerifyVerdict { id: string; correct: 'a' | 'b' | 'neither' | 'unsure'; fact: string; evidence: string }

export function parseVerdicts(raw: unknown): VerifyVerdict[] {
  const items = (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const out: VerifyVerdict[] = [];
  for (const it of items as Array<Record<string, unknown>>) {
    if (!it || typeof it.id !== 'string') continue;
    const correct = ['a', 'b', 'neither', 'unsure'].includes(it.correct as string) ? it.correct as VerifyVerdict['correct'] : 'unsure';
    const fact = typeof it.fact === 'string' ? it.fact.trim().slice(0, 300) : '';
    const evidence = typeof it.evidence === 'string' ? it.evidence.trim().slice(0, 300) : '';
    // 两边都不对却没写正确说法：按「查不清」处理，不拿空话当标准（判 a / b 没写时用赢的那句）
    out.push({ id: it.id, correct: correct === 'neither' && !fact ? 'unsure' : correct, fact, evidence });
  }
  return out;
}

const INJECT_MAX_ITEMS = 8;
const INJECT_MAX_CHARS = 900;

/**
 * Codex 的保险：它的主记忆由后台合并生成，手记可能被合并覆盖。
 * 有还没核对通过的 Codex 冲突时，新会话首轮注入这一段，直到核对确认冲突消失。
 */
export function codexCorrectionText(findings: readonly AlignFinding[]): string | null {
  const open = findings.filter(f => f.truth && f.items.some(i => i.runtime === 'codex') && (f.status === 'open' || f.status === 'fixing' || f.status === 'failed'));
  if (!open.length) return null;
  const lines = ['【私有记忆更正】你的私有记忆（~/.codex/memories）里下面这些说法已被平台更正，正在同步；遇到时以箭头右边为准（不必复述）：'];
  let chars = lines[0]!.length;
  for (const f of open.slice(0, INJECT_MAX_ITEMS)) {
    const item = f.items.find(i => i.runtime === 'codex')!;
    const line = `- 「${clip(item.text, 80)}」→「${clip(f.truth!.statement, 120)}」`;
    if (chars + line.length > INJECT_MAX_CHARS) break;
    lines.push(line);
    chars += line.length;
  }
  return lines.length > 1 ? lines.join('\n') : null;
}
