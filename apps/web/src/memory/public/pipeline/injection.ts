import { join } from 'node:path';
import { DESIGN_UI_INTENT } from '../../../../../../packages/runtime-sessions/src/design-drift.js';
import { enforcementRule, modelRuleId, type ActiveRule } from '../../../../../../packages/runtime-sessions/src/memory-enforcement.js';
import { indexFileNames } from '../index-files.js';
import { isGoalModule, moduleById } from './modules.js';
import { skipsBody } from './handoff.js';
import { hasUsableRule } from './rule-draft.js';
import { BACKGROUND_SUB, PROGRESS_SUB, type Topic } from './types.js';

/** 常驻注入的字数预算，按桶分开计，互不挤占：个人偏好 / 项目目标 / 项目约定。 */
export const RESIDENT_BUDGET = { personal: 700, project: 1250, goal: 300 } as const;
export type ResidentBudget = { personal: number; project: number; goal: number };

/** 公共记忆的场景桶：always 始终常驻；ui / family / deploy 按首轮意图条件注入，未命中自动退回按需索引。 */
export type MemoryScene = 'always' | 'ui' | 'family' | 'deploy';

const FAMILY_TOPIC_RE = /(?:小朋友|小明|孩子|女儿|儿子|家人|家庭|小学|年级|芭蕾|画画|写字|语文|数学|英语|作业|考试|兴趣班|课外班|启蒙)/;
const WORK_ROLE_RE = /(?:产品经理|互联网|第一性原理|商业判断|工程|架构)/;
const UI_TOPIC_RE = /(?:视觉风格|设计表达|导航栏|底部导航|顶部导航|底栏|顶栏|标签页|液态玻璃|滚动收起|横向滚动|横向滑动|键盘弹起|关闭胶囊|二级.{0,6}页面|手机端界面|弹层|弹窗|卡片|字体|字号|圆角|配色|夜间模式|深色模式|排版|布局|样式|视觉|交互规范)/;
const DEPLOY_TOPIC_RE = /(?:部署上线|更新源|蓝绿|切槽|打包发布|备用域名|主域名|原生\s*App\s*发布|\bAPK\b)/i;

const FAMILY_PROMPT_RE = /(?:小朋友|小明|孩子|女儿|儿子|家庭|家人|小学|作业|芭蕾|画画|写字|学习|复习|背诗|识字|错题|单词|数学|语文|英语|启蒙|练字|闯关|小游戏)/;
const DEPLOY_PROMPT_RE = /(?:部署|上线|发布|更新源|域名|切槽|蓝绿|打包|构建产物|\bapk\b|android|release|deploy)/i;
const CHILD_LEARNING_PROJECTS = new Set(['pet-math-game', 'word-detective', 'wrong-book', 'challenge-island', 'ring-toss']);

/** 判定一条普通 A 层记忆所属的场景桶（强约束与项目目标始终常驻，不参与此分桶）。 */
export function memorySceneOf(t: Pick<Topic, 'sub' | 'module' | 'topic' | 'condition' | 'statement'>): MemoryScene {
  const text = `${t.topic} ${t.condition ?? ''} ${t.statement}`;
  if (t.sub === BACKGROUND_SUB && FAMILY_TOPIC_RE.test(text) && !WORK_ROLE_RE.test(text)) return 'family';
  if (t.sub === '审美' || t.module === 'ui' || UI_TOPIC_RE.test(text)) return 'ui';
  if (DEPLOY_TOPIC_RE.test(text) && !/(?:确认需求和方案|中文沟通|第一性原理)/.test(text)) return 'deploy';
  return 'always';
}

/** 按用户首轮原话与当前项目判定本轮命中的记忆场景集合（always 恒定命中）。 */
export function detectPromptScenes(prompt: string, project?: string | null): Set<MemoryScene> {
  const out = new Set<MemoryScene>(['always']);
  if (DESIGN_UI_INTENT.test(prompt)) out.add('ui');
  if (FAMILY_PROMPT_RE.test(prompt) || (project && CHILD_LEARNING_PROJECTS.has(project))) out.add('family');
  if (DEPLOY_PROMPT_RE.test(prompt)) out.add('deploy');
  return out;
}

const len = (s: string): number => Array.from(s).length;
/** 强约束且绑定了规则：会话回合结束时平台会检查（首轮注入时登记到会话）。没有规则的强约束只在文字里标注。
 * 规则 = DeepSeek 写的四要素（确认强约束时绑定），或有效的代码规则；代码规则非人工判定的还得和记忆语义一致（以前挂错的旧数据在重判前也不再触发检查）。 */
export const isEnforced = (t: Topic): boolean => t.constraint?.level === 'hard' && hasUsableRule(t.constraint, t.statement, t.constraint.by);
/** 处于观察期（只判定、只记账、不打回）的强约束条目 */
export const isObserved = (t: Topic): boolean => isEnforced(t) && t.constraint?.mode === 'observe';
/** 正式生效（会打回）的强约束条目 */
export const isBlockingEnforced = (t: Topic): boolean => isEnforced(t) && t.constraint?.mode !== 'observe';
export const topicLine = (t: Topic): string => `- ${isBlockingEnforced(t) ? '【强约束】' : ''}${t.condition ? `${t.condition}：` : ''}${t.statement}`;
/** 这条强约束的规则名：优先代码规则的名字，其次 DeepSeek 写的标题。 */
export const ruleTitleOfTopic = (t: Topic): string => {
  const c = t.constraint, code = c?.ruleId ? enforcementRule(c.ruleId) : undefined;
  return (code && (c!.by === 'human' || code.fits(t.statement)) ? code.title : c?.rule?.title) ?? code?.title ?? '校验规则';
};
const ruleNodeOfTopic = (t: Topic): 'turn-end' | 'deploy-request' => {
  const c = t.constraint, code = c?.ruleId ? enforcementRule(c.ruleId) : undefined;
  return (code && (c!.by === 'human' || code.fits(t.statement)) ? code.node : c?.rule?.node) ?? 'turn-end';
};
const enforcedLine = (t: Topic): string => `${topicLine(t)}（平台${ruleNodeOfTopic(t) === 'deploy-request' ? '部署登记时' : '每轮结束后'}会检查：${ruleTitleOfTopic(t)}）`;
/** 登记到会话的规则：能用代码规则的用代码（确定性），否则带上四要素交给判定模型；观察期规则带 mode:'observe'。 */
export const activeRuleOf = (t: Topic): ActiveRule => {
  const c = t.constraint!, code = c.ruleId ? enforcementRule(c.ruleId) : undefined;
  const useCode = !!code && (c.by === 'human' || code.fits(t.statement) || !c.rule);
  const mode = c.mode === 'observe' ? { mode: 'observe' as const } : {};
  const base = { topicId: t.id, statement: t.statement, topic: t.topic, ...mode };
  return useCode ? { ...base, ruleId: code!.id } : { ...base, ruleId: modelRuleId(t.id), title: c.rule!.title, spec: { node: c.rule!.node, scope: c.rule!.scope, criteria: c.rule!.criteria, feedback: c.rule!.feedback, ...(c.rule!.probes?.length ? { probes: c.rule!.probes } : {}), ...(c.rule!.trigger?.length ? { trigger: c.rule!.trigger } : {}) } };
};
/**
 * 回合结束时按最新规则检查（manager 的 RuleResolver）：这几条记忆现在的规则。
 * 还是带规则的强约束 → 现在的规则；已经不是（改成软约束 / 规则失效 / 降为素材 / 待确认）→ null，老会话也不再查；
 * 找不到这个编号（主题合并换了编号、已删除）→ 不给结论，照会话登记时的查，不因为编号变了漏检。
 * 记忆库读不到（topics 为空）→ 返回 null，全部照登记时的查。
 */
export function currentRulesOf(topics: readonly Topic[], topicIds: readonly string[]): Map<string, ActiveRule | null> | null {
  if (!topics.length) return null;
  const byId = new Map(topics.map(t => [t.id, t]));
  const out = new Map<string, ActiveRule | null>();
  for (const id of topicIds) {
    const t = byId.get(id);
    if (!t) continue;
    out.set(id, t.tier !== 'material' && !t.pending && t.sub !== PROGRESS_SUB && isEnforced(t) ? activeRuleOf(t) : null);
  }
  return out;
}
/** 按重要度排：分高的先占预算（被反复强调的比只说过一次的更该常驻），同分取新的。人定的条目分数钉在 A=6 / B=4，不会因为是“导入”就排在被反复强调的前面。 */
const rankDesc = (a: Topic, b: Topic): number => b.score - a.score || b.signals.lastAt.localeCompare(a.signals.lastAt) || a.id.localeCompare(b.id);

export interface InjectionPreview {
  text: string; chars: number; estTokens: number;
  personal: Topic[]; project: Topic[]; goal: Topic[];
  /** 强约束且有检测规则的条目：不占字数预算、一律常驻注入，规则登记到会话（rules） */
  enforced: Topic[]; rules: ActiveRule[];
  /** 常驻候选（A 层）但这个桶的预算放不下，退到按需查阅的 */
  overflow: Topic[];
  /** 按需查阅里的条目（B 层 + 溢出的 A + 当前场景未命中的条件常驻 A） */
  onDemand: Topic[];
  /** 本次按场景过滤后生效的场景列表（仅传入 prompt/scenes/onlyScenes 时提供） */
  scenes?: MemoryScene[];
  /** 因场景未命中而退入按需索引的 A 层条数 */
  deferredCount?: number;
  /** true = 中途转场场景补载块（只含新增场景条目，不重复强约束与索引指针） */
  sceneSupplement?: boolean;
}

const pack = (list: readonly Topic[], budget: number): { kept: Topic[]; over: Topic[] } => {
  const kept: Topic[] = [], over: Topic[] = []; let used = 0;
  for (const t of list) { const n = len(topicLine(t)); if (used + n <= budget) { kept.push(t); used += n; } else over.push(t); }
  return { kept, over };
};

export const SUPPLEMENT_MAX_ITEMS = 3;
export const SUPPLEMENT_MAX_CHARS = 600;

export interface SupplementPreview {
  text: string; chars: number; estTokens: number;
  topics: Topic[]; topicIds: string[]; scenes: MemoryScene[];
}

export interface ReinjectionPreview {
  text: string; chars: number; estTokens: number;
  enforced: Topic[]; topics: Topic[]; count: number; topicIds: string[];
}

const SUPPLEMENT_CJK_STOPWORDS = new Set([
  '用户', '平台', '项目', '功能', '系统', '问题', '要求', '原则', '规范', '方式', '风格', '体验',
  '默认', '统一', '一致', '流程', '发布', '开发', '说明', '表达', '处理', '机制', '相关', '设计',
  '页面', '界面', '应用', '文件', '数据', '程序', '规则', '信息', '范围', '底线', '边界', '确认',
  '入口', '节奏', '内容', '标准', '状态', '显示', '支持', '需要', '不要', '不能', '必须', '尽量',
  '应该', '所有', '每次', '以后', '保持', '避免', '使用', '进行', '以及', '其他', '一般', '具体'
]);
const SUPPLEMENT_ASCII_STOPWORDS = new Set([
  'app', 'api', 'ui', 'web', 'src', 'md', 'ts', 'js', 'css', 'html', 'json', 'http', 'https', 'url', 'id', 'ok', 'pc', 'ai'
]);

const splitCjkTerms = (raw: string): string[] => {
  const out = new Set<string>();
  for (const part of raw.split(/[·•/／、，,；;：:（）()【】「」\s与和及或的]+/)) {
    const t = part.trim();
    if (!t || !/[\u4e00-\u9fff]/.test(t)) continue;
    const chars = Array.from(t);
    if (chars.length >= 2 && !SUPPLEMENT_CJK_STOPWORDS.has(t)) out.add(t);
    if (chars.length >= 4 && chars.length <= 8) {
      const head = chars.slice(0, 2).join(''), tail = chars.slice(-2).join('');
      if (!SUPPLEMENT_CJK_STOPWORDS.has(head)) out.add(head);
      if (!SUPPLEMENT_CJK_STOPWORDS.has(tail)) out.add(tail);
    }
  }
  return [...out];
};

const extractAsciiTerms = (raw: string): string[] => {
  const out = new Set<string>();
  for (const m of raw.match(/[A-Za-z][A-Za-z0-9_-]{1,}/g) ?? []) {
    const low = m.toLowerCase();
    if (low.length < 3 && low !== 'ui') continue;
    if (SUPPLEMENT_ASCII_STOPWORDS.has(low)) continue;
    out.add(low);
  }
  return [...out];
};

const hasAsciiWord = (textLower: string, wordLower: string): boolean => {
  const escaped = wordLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, 'i').test(textLower);
};

/**
 * 按需条目主动补载（第二步 2A，纯函数、不调模型）：
 * 拿本轮用户消息确定性匹配尚未送过的条目（场景桶 ui/family/deploy + 模块 hints + 主题词 + 适用条件 + 领域英文词），
 * 每条每会话只送一次（由 excludeIds 排除），每轮最多 maxItems 条且总字数不超过 maxChars。
 */
export function buildSupplement(
  all: readonly Topic[],
  project: string | null,
  opts: {
    prompt: string;
    excludeIds?: ReadonlySet<string> | readonly string[];
    extraScenes?: readonly Exclude<MemoryScene, 'always'>[];
    maxItems?: number;
    maxChars?: number;
  }
): SupplementPreview {
  const prompt = opts.prompt.trim();
  const extraScenes = opts.extraScenes ?? [];
  if (!prompt && !extraScenes.length) return { text: '', chars: 0, estTokens: 0, topics: [], topicIds: [], scenes: [] };
  const excluded = opts.excludeIds instanceof Set ? opts.excludeIds : new Set(opts.excludeIds ?? []);
  const maxItems = Math.max(1, opts.maxItems ?? SUPPLEMENT_MAX_ITEMS);
  const maxChars = Math.max(120, opts.maxChars ?? SUPPLEMENT_MAX_CHARS);
  const activeScenes = detectPromptScenes(prompt, project);
  for (const s of extraScenes) activeScenes.add(s);
  const promptLower = prompt.toLowerCase();

  const visible = all.filter(t => t.tier !== 'material' && !t.pending && t.sub !== PROGRESS_SUB
    && !isBlockingEnforced(t) && !skipsBody(t) && !excluded.has(t.id)
    && (t.domain === 'personal' || (project !== null && t.project === project)));

  const scored: Array<{ topic: Topic; matchScore: number }> = [];
  for (const t of visible) {
    let s = 0;
    const scene = memorySceneOf(t);
    if (scene !== 'always' && activeScenes.has(scene)) s += t.tier === 'A' ? 6 : 4;
    if (t.domain === 'project' && t.module && t.module !== 'cross' && !isGoalModule(t.module)) {
      const mod = moduleById(t.module);
      if (mod?.hints.some(h => promptLower.includes(h.toLowerCase()))) s += 4;
    }
    const topicName = t.topic.trim();
    if (topicName.length >= 2 && promptLower.includes(topicName.toLowerCase())) {
      s += 6;
    } else {
      let topicHits = 0;
      for (const term of splitCjkTerms(topicName)) {
        if (promptLower.includes(term.toLowerCase())) topicHits += 4;
      }
      s += Math.min(8, topicHits);
    }
    if (t.condition) {
      let condHits = 0;
      for (const term of splitCjkTerms(t.condition)) {
        if (promptLower.includes(term.toLowerCase())) condHits += 5;
      }
      s += Math.min(10, condHits);
    }
    let asciiHits = 0;
    for (const word of extractAsciiTerms(`${t.topic} ${t.condition ?? ''} ${t.statement}`)) {
      if (hasAsciiWord(promptLower, word)) asciiHits += 4;
    }
    s += Math.min(8, asciiHits);
    if (s >= 4) scored.push({ topic: t, matchScore: s });
  }

  scored.sort((a, b) =>
    b.matchScore - a.matchScore
    || (a.topic.tier === b.topic.tier ? 0 : a.topic.tier === 'A' ? -1 : 1)
    || rankDesc(a.topic, b.topic)
  );

  const header = '【平台公共记忆】本轮相关长期要求（按需补载，与本轮明确要求冲突时以本轮为准，不必复述）：';
  const kept: Topic[] = [];
  const lines = [header];
  let used = len(header);
  for (const { topic: t } of scored) {
    if (kept.length >= maxItems) break;
    const line = topicLine(t);
    const nextUsed = used + 1 + len(line);
    if (nextUsed > maxChars) continue;
    kept.push(t);
    lines.push(line);
    used = nextUsed;
  }
  if (!kept.length) return { text: '', chars: 0, estTokens: 0, topics: [], topicIds: [], scenes: [...activeScenes] };
  const text = lines.join('\n'), chars = len(text);
  return { text, chars, estTokens: Math.round(chars * 1.4), topics: kept, topicIds: kept.map(t => t.id), scenes: [...activeScenes] };
}

/**
 * 上下文压缩后重注入（第二步 2A，纯函数）：
 * 重新送出当前生效的强约束段 + 本会话此前已命中的条目（不重复，不附按需索引指针），标明是重注入。
 */
export function buildReinjection(
  all: readonly Topic[],
  project: string | null,
  opts: { topicIds?: readonly string[] } = {}
): ReinjectionPreview {
  const visible = all.filter(t => t.tier !== 'material' && !t.pending && t.sub !== PROGRESS_SUB
    && (t.domain === 'personal' || (project !== null && t.project === project)));
  // 指针态 / rule-only 的条目不重注入正文（规则仍按会话登记时的检查）
  const enforced = visible.filter(t => isBlockingEnforced(t) && !skipsBody(t)).sort(rankDesc);
  const wanted = new Set(opts.topicIds ?? []);
  const topics = visible.filter(t => !isBlockingEnforced(t) && !skipsBody(t) && wanted.has(t.id)).sort(rankDesc);
  if (!enforced.length && !topics.length) return { text: '', chars: 0, estTokens: 0, enforced: [], topics: [], count: 0, topicIds: [] };
  const lines: string[] = ['【平台公共记忆（压缩后重注入）】上下文已压缩，重新载入强约束与本会话已命中的长期要求（与本轮明确要求冲突时以本轮为准，不必复述）：'];
  if (enforced.length) lines.push('强约束（每轮结束后平台会自动检查，没做到会被要求补齐重做）：', ...enforced.map(enforcedLine));
  if (topics.length) lines.push('本会话已命中的长期要求：', ...topics.map(topicLine));
  const text = lines.join('\n'), chars = len(text);
  const topicIds = [...new Set([...enforced, ...topics].map(t => t.id))];
  return { text, chars, estTokens: Math.round(chars * 1.4), enforced, topics, count: enforced.length + topics.length, topicIds };
}

const SCENE_LABEL: Record<Exclude<MemoryScene, 'always'>, string> = { ui: '界面/样式', family: '家庭/学习', deploy: '部署/发布' };

/**
 * 某个项目的新会话首轮要注入什么（只读纯函数）：个人偏好 + 该项目目标 + 该项目的 A 层主题。
 * - 不传 prompt/scenes/onlyScenes：返回全量常驻预览（设置页预览与旧调用兼容）；
 * - 传入 prompt 或 scenes：强约束与项目目标始终常驻，普通 A 层按场景条件过滤，未命中的退入 onDemand；
 * - 传入 onlyScenes：生成中途转场场景补载块（例如首轮排障、后续改界面时补载 ui 记忆），不重复强约束与索引指针。
 */
export function buildInjection(
  all: readonly Topic[],
  project: string | null,
  opts: { budget?: ResidentBudget; indexDir?: string; baseUrl?: string; prompt?: string; scenes?: Iterable<MemoryScene>; onlyScenes?: readonly Exclude<MemoryScene, 'always'>[] } = {}
): InjectionPreview {
  const budget = opts.budget ?? RESIDENT_BUDGET;
  const visible = all.filter(t => t.tier !== 'material' && !t.pending && t.sub !== PROGRESS_SUB && (t.domain === 'personal' || (project !== null && t.project === project)));
  // 正式生效的强约束：与常驻 / 按需无关，一律常驻（模型要事先知道会被检查），也不占各桶预算；
  // 观察期（mode === 'observe'）留在普通 A/B 位置不写「会打回」，但规则照常登记到 rules 里做只记不拦检查。
  // 第三步 3C：指针态（已移交）与 rule-only 的条目不注入正文，但强约束规则照常登记（allEnforced / observed 进 rules）
  const allEnforced = visible.filter(isBlockingEnforced).sort(rankDesc);
  const enforced = allEnforced.filter(t => !skipsBody(t));
  const observed = visible.filter(isObserved).sort(rankDesc);
  const plain = visible.filter(t => !isBlockingEnforced(t) && !skipsBody(t));
  const a = plain.filter(t => t.tier === 'A').sort(rankDesc);

  // 中途转场场景补载：只取指定场景的普通 A 层条目
  if (opts.onlyScenes?.length) {
    const wanted = new Set<MemoryScene>(opts.onlyScenes);
    const matched = a.filter(t => !isGoalModule(t.module ?? null) && wanted.has(memorySceneOf(t)));
    const p = pack(matched.filter(t => t.domain === 'personal'), budget.personal);
    const j = pack(matched.filter(t => t.domain === 'project'), budget.project);
    if (!p.kept.length && !j.kept.length) {
      return { text: '', chars: 0, estTokens: 0, personal: [], project: [], goal: [], enforced: [], rules: [], overflow: [], onDemand: [], scenes: [...opts.onlyScenes], sceneSupplement: true };
    }
    const label = opts.onlyScenes.map(s => SCENE_LABEL[s]).join(' / ');
    const lines: string[] = [`【平台公共记忆】本轮涉及${label}任务，补充载入相关长期偏好（与本轮明确要求冲突时以本轮为准，不必复述）：`];
    if (p.kept.length) lines.push('个人偏好：', ...p.kept.map(topicLine));
    if (j.kept.length && project) lines.push(`项目「${project}」：`, ...j.kept.map(topicLine));
    const text = lines.join('\n'), chars = len(text);
    return { text, chars, estTokens: Math.round(chars * 1.4), personal: p.kept, project: j.kept, goal: [], enforced: [], rules: [], overflow: [...p.over, ...j.over], onDemand: [], scenes: [...opts.onlyScenes], sceneSupplement: true };
  }

  const filterScenes = opts.scenes ? new Set(opts.scenes) : opts.prompt !== undefined ? detectPromptScenes(opts.prompt, project) : null;
  const personalAll = a.filter(t => t.domain === 'personal');
  const goalA = a.filter(t => t.domain === 'project' && isGoalModule(t.module ?? null));
  const projectAll = a.filter(t => t.domain === 'project' && !isGoalModule(t.module ?? null));
  const personalA = filterScenes ? personalAll.filter(t => filterScenes.has(memorySceneOf(t))) : personalAll;
  const projectA = filterScenes ? projectAll.filter(t => filterScenes.has(memorySceneOf(t))) : projectAll;
  const deferred = filterScenes ? [...personalAll.filter(t => !filterScenes.has(memorySceneOf(t))), ...projectAll.filter(t => !filterScenes.has(memorySceneOf(t)))] : [];

  const p = pack(personalA, budget.personal), g = pack(goalA, budget.goal), j = pack(projectA, budget.project);
  const overflow = [...p.over, ...g.over, ...j.over];
  const onDemand = [...plain.filter(t => t.tier === 'B').sort(rankDesc), ...deferred, ...overflow];
  const lines: string[] = ['【平台公共记忆】以下是用户在 pi-agent 平台上长期要求的做法（由会话原话提炼，可追溯到会话）；与本轮明确要求冲突时以本轮为准；与你自己的私有记忆（runtime 记忆）冲突时，以这里的平台公共记忆为准；不必复述：'];
  if (enforced.length) lines.push('强约束（每轮结束后平台会自动检查，没做到会被要求补齐重做）：', ...enforced.map(enforcedLine));
  if (p.kept.length) lines.push('个人偏好：', ...p.kept.map(topicLine));
  if (g.kept.length && project) lines.push(`项目「${project}」的目标（判断新需求是否符合大目标）：`, ...g.kept.map(topicLine));
  if (j.kept.length && project) lines.push(`项目「${project}」：`, ...j.kept.map(topicLine));
  if (onDemand.length) {
    const names = indexFileNames(project), dir = opts.indexDir ?? '~/.pi-agent-gui/data/memory-public/index', stem = names.map.replace(/\.md$/, '');
    const base = (opts.baseUrl ?? 'http://127.0.0.1:8780').replace(/\/+$/, ''), q = project ? `?project=${encodeURIComponent(project)}&q=关键词` : '?q=关键词';
    lines.push(`按需查阅（另有 ${onDemand.length} 条未列在上面）：先读 ${join(dir, names.map)}（目录，很短），再在同目录 grep -n "#模块或关键词" ${stem}.catalog.md 找条目、grep -n -A8 "### 编号" ${stem}.details.md 看详情；读不到文件就 curl -s '${base}/api/memory/public/index${q}'`);
  }
  const text = lines.join('\n'), chars = len(text);
  const rules: ActiveRule[] = [...allEnforced, ...observed].map(activeRuleOf);
  return {
    text, chars, estTokens: Math.round(chars * 1.4), personal: p.kept, project: j.kept, goal: g.kept, enforced, rules, overflow, onDemand,
    ...(filterScenes ? { scenes: [...filterScenes], deferredCount: deferred.length } : {})
  };
}
