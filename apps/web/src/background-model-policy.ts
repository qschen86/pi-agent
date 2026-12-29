import { RUNTIME_KINDS, type RuntimeKind } from "@pi-agent/runtime-sessions";
import type { RoleModelConfig } from "@pi-agent/model-port";

export const modules = {
  session: "会话", notes: "笔记、待办与日程", memory: "记忆", diagnostics: "故障诊断", heal: "自愈",
  design: "设计评审", release: "版本与发布", artifacts: "产物", wrongBook: "练习册", policy: "文档", stock: "股票"
};
type Module = keyof typeof modules;
const groups = {
  session: { sessionTitle: "自动生成标题", quickReply: "推荐操作", turnDigest: "回复摘要", phasePlan: "生成阶段计划", phaseProgress: "更新阶段进度" },
  notes: { noteKind: "大类及时间识别", "note-topic": "笔记分类", "note-category": "待办分类", "note-event": "日程分类",
    noteDevelopment: "开发需求判定", noteIteration: "推荐任务整理", "note-iteration-review": "推荐任务审查", noteRanking: "推荐排序校准" },
  memory: {
    "memory-distill": "会话提炼", "memory-scope": "个人与项目归属复判", "memory-attach": "主题归并", "memory-statement": "主题陈述生成",
    "memory-topic-review": "主题复核", "memory-manual-group": "人工整理建议", "memory-manual-shorten": "陈述精简",
    "memory-ownership-audit": "领域归属审计", "memory-constraint": "强弱约束判断", "memory-rule-draft": "校验规则生成",
    "memory-rule-trigger": "触发条件生成", "memory-rule-judge": "强约束检查", "memory-soft-sample": "软约束抽检",
    "memory-align": "记忆一致性与冲突判断", "memory-align-missing": "遗漏记忆识别", correctMemory: "修正 Runtime 私有记忆", verifyFacts: "核查跨 Runtime 事实分歧"
  },
  diagnostics: { diagnosticTriage: "故障分诊", errorStatsMerge: "错误归并", errorStatsAssess: "错误评估", "error-stats-promote": "经验升级评估", harnessEscape: "研发机制漏网问题识别" },
  heal: { selfHealBenefit: "修复收益评估", selfHealClassify: "改动分类", selfHealTopic: "同类提议归并", selfHealRevise: "修复方案修订",
    selfHealUi: "界面巡检", selfHealReport: "日报改写", risk: "风险收益评审", "ui-flow": "界面与流程评审", diff: "实际代码改动评审",
    fix: "自动修复", "ui-preview": "界面预览", "ui-acceptance": "界面验收", relay: "部署接力", revert: "撤回修复" },
  design: { visualReviewer: "会话结束自动视觉评审", manualVisual: "手动视觉评审", "ui-preview-review": "设计稿视觉评审" },
  release: { runtimeUpdateAnalysis: "Runtime 更新分析", "open-source-release-v1": "开源发布分析", "open-source-privacy-audit-v1": "开源隐私审计",
    "heji-site-sync-v1": "官网更新判断", siteSync: "官网内容更新与同步", upgrade: "Runtime 自动升级" },
  artifacts: { artifactCategory: "自动打标签", challengePoem: "打卡小诗", challengeIcon: "目标图标生成", gameCompanion: "小马伙伴对话", "game-companion-memory": "小马伙伴记忆" },
  wrongBook: { wrongBookRead: "拍照识题", wrongBookQuiz: "自动出题", wrongBookVerify: "独立验题", wrongBookExplain: "题目讲解" },
  policy: { policyBookRead: "截图识别", "policy-book-read-pdf": "PDF 识别" }, stock: { ledgerChat: "记账助手" }
} satisfies Record<Module, Record<string, string>>;
export type Scene = { [K in Module]: keyof typeof groups[K] }[Module];
const execution = new Set<Scene>(["correctMemory", "verifyFacts", "fix", "ui-preview", "ui-acceptance", "relay", "revert", "siteSync", "upgrade"]);
const requiresImages = new Set<Scene>(["visualReviewer", "manualVisual", "ui-preview-review", "wrongBookRead", "policyBookRead"]);
export const scenes = (Object.keys(groups) as Module[]).flatMap(module =>
  Object.entries(groups[module]).map(([key, name]) => ({
    id: key as Scene, name, module, execution: execution.has(key as Scene), requiresImages: requiresImages.has(key as Scene),
    fixedRuntime: key === "correctMemory" || key === "upgrade", dual: ["risk", "ui-flow", "diff"].includes(key)
  })));
const byId = new Map(scenes.map(s => [s.id, s]));
// 同一角色的不同用途以版本号前的稳定标识区分，绝不根据用户文本猜测。
export function sceneOf(config: RoleModelConfig): Scene | undefined {
  for (const key of [config.promptVersion.split("@")[0], config.role]) if (byId.has(key as Scene)) return key as Scene;
  return undefined;
}

export interface Choice { runtime: RuntimeKind; model?: string; effort?: string }

export const originalPlan = { id: "original", name: "默认方案" } as const;
export interface ModelPlan {
  id: string;
  name: string;
  /** 旧版允许只改复审。保留原主评席位时，不把动态的 Pi 默认值固化为具体模型。 */
  order: Choice[] | "original";
  secondary?: Choice[];
}
export interface Policy {
  plans: ModelPlan[];
  /** 没有自定义关联的场景（含未来新增场景）使用各自的原策略。 */
  assignments: Partial<Record<Scene, string>>;
}

export function initialPolicy(): Policy {
  const order = (...kinds: RuntimeKind[]): Choice[] => kinds.map(runtime => ({ runtime }));
  return { plans: [
    { id: "light", name: "日常轻量", order: order("pi", "codex") },
    { id: "think", name: "深度分析", order: order("codex", "pi") },
    { id: "vision", name: "看图识别", order: order("codex") },
    { id: "review", name: "双模型评审", order: order("pi", "codex"), secondary: order("antigravity", "codex") },
    { id: "work", name: "后台执行", order: order("codex", "antigravity") }
  ], assignments: {} };
}

export function object(x: unknown): x is Record<string, unknown> { return !!x && typeof x === "object" && !Array.isArray(x); }
function validateList(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > RUNTIME_KINDS.length) throw Error("每条优先级至少需要一个运行时");
  const seen = new Set();
  for (const c of value) {
    if (!object(c) || Object.keys(c).some(k => !["runtime", "model", "effort"].includes(k)) ||
        !RUNTIME_KINDS.includes(c.runtime as RuntimeKind) || seen.has(c.runtime)) throw Error("Runtime 无效或重复");
    for (const key of ["model", "effort"]) {
      const x = c[key];
      if (x !== undefined && (typeof x !== "string" || !x.trim() || x !== x.trim() || x.length > 240 || /[\x00-\x1f]/.test(x))) throw Error("模型或推理强度无效");
    }
    seen.add(c.runtime);
  }
}

export function validatePolicy(value: unknown, existingDefaultId?: string): asserts value is Policy {
  if (!object(value) || !Array.isArray(value.plans) || !object(value.assignments) ||
      Object.keys(value).some(k => k !== "plans" && k !== "assignments")) throw Error("请提交配置方案和场景分配");
  const ids = new Set<string>([originalPlan.id]);
  const reviewOnly = new Set<string>();
  const names = new Set<string>();
  for (const p of value.plans) {
    if (!object(p) || Object.keys(p).some(k => !["id", "name", "order", "secondary"].includes(k)) ||
        typeof p.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(p.id) || ids.has(p.id)) {
      throw Error("配置方案标识无效或重复");
    }
    if (typeof p.name !== "string" || !p.name || p.name !== p.name.trim() || [...p.name].length > 40 ||
        /[\x00-\x1f]/.test(p.name) || names.has(p.name) ||
        (p.name === originalPlan.name && p.id !== existingDefaultId)) throw Error("配置方案名称无效或重复");
    ids.add(p.id);
    names.add(p.name);
    if (p.order !== "original") validateList(p.order);
    else reviewOnly.add(p.id);
    if (p.secondary !== undefined || p.order === "original") validateList(p.secondary);
  }
  for (const [id, planId] of Object.entries(value.assignments)) {
    const scene = byId.get(id as Scene);
    if (!scene) throw Error("场景不存在");
    if (typeof planId !== "string" || !ids.has(planId)) throw Error("场景关联的配置方案不存在");
    if (!scene.dual && reviewOnly.has(planId)) throw Error("只配置复审顺序的方案仅适用于双模型评审");
  }
}

export function planIdFor(policy: Policy, id: Scene) {
  return policy.assignments[id] ?? originalPlan.id;
}

export function planFor(policy: Policy, id: Scene) {
  const planId = planIdFor(policy, id);
  if (planId === originalPlan.id) return;
  const plan = policy.plans.find(p => p.id === planId);
  if (!plan) throw Error("场景关联的配置方案不存在");
  return plan;
}

// 旧格式仅在读盘时使用。按最终生效的两条队列合并，同一模型不同推理强度不能合并。
interface LegacyPolicy {
  global?: Choice[];
  modules?: Partial<Record<Module, Choice[]>>;
  scenes?: Partial<Record<Scene, Choice[]>>;
  secondary?: Partial<Record<Scene, Choice[]>>;
}
function validateLegacy(value: unknown): asserts value is LegacyPolicy {
  if (!object(value)) throw Error("后台模型配置格式错误");
  for (const [scope, entries] of Object.entries(value)) {
    if (scope === "global") { validateList(entries); continue; }
    if (!["modules", "scenes", "secondary"].includes(scope) || !object(entries)) throw Error("未知配置范围");
    for (const [id, list] of Object.entries(entries)) {
      const scene = byId.get(id as Scene);
      if (scope === "modules" ? !Object.hasOwn(modules, id) : !scene || (scope === "secondary" && !scene.dual)) throw Error("模块、场景或评审席位无效");
      validateList(list);
    }
  }
}

export function readPolicy(saved: unknown): { revision: number; policy: Policy } {
  if (!object(saved) || typeof saved.revision !== "number" || !Number.isSafeInteger(saved.revision) || saved.revision < 0) {
    throw Error("配置版本无效");
  }
  const { revision, policy } = saved;
  if (saved.version === 2) {
    // 旧版允许自定义方案叫「默认方案」。保留用户的名称和关联，不能因此停掉全部后台调用。
    const previous = object(policy) && Array.isArray(policy.plans)
      ? policy.plans.find(p => object(p) && p.name === originalPlan.name) : undefined;
    validatePolicy(policy, previous?.id);
    return { revision, policy };
  }
  if (saved.version !== undefined) throw Error("无法识别配置版本");
  validateLegacy(policy);
  const migrated: Policy = { plans: [], assignments: {} };
  const seen = new Map<string, string>();
  const keyOf = (choices?: Choice[]) => choices?.map(c => [c.runtime, c.model, c.effort]);
  for (const { id, module, name } of scenes) {
    const order = policy.scenes?.[id] ?? policy.modules?.[module] ?? policy.global;
    const secondary = policy.secondary?.[id];
    if (!order && !secondary) continue;
    const signature = JSON.stringify([keyOf(order), keyOf(secondary)]);
    let planId = seen.get(signature);
    if (!planId) {
      const number = seen.size + 1;
      planId = "migrated-" + number;
      const label = secondary || policy.scenes?.[id] ? name : policy.modules?.[module] ? modules[module] : "通用";
      migrated.plans.push({ id: planId, name: `原配置 ${number} · ${label}`, order: order ?? "original", ...(secondary ? { secondary } : {}) });
      seen.set(signature, planId);
    }
    migrated.assignments[id] = planId;
  }
  return { revision, policy: migrated.plans.length ? migrated : initialPolicy() };
}
