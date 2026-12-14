/**
 * 自愈的统一入口（docs/requirements/self-heal）：
 * 报错来源不再各自建「平台 / debug」待办，而是把一条「结论候选」投给自愈，由自愈按板块归类、按策略处置，
 * 人的决策（批准修复 / 不修复 / 以后忽略这类）也只在自愈里做。
 *
 * 投递有两条路：进程内的生产方（错误统计、链路分诊）在夜检里同步投递到内存队列，缓存监控 / 门禁 flaky 由自愈发问时生成；
 * 独立进程的定时任务（每晚全部测试这类）通过 POST /api/self-heal/intake 落到自愈 state 里（InboundItem），夜检开始时一起取走。
 * 去重键沿用各来源自己的指纹，保证同一根因不会因为来源不同而开两条结论。
 */
import type { HealDoctor } from "./doctors.js";
import type { UiContext } from "./ui-preview.js";
import type { Assessment } from "../error-stats/store.js";
import { PROMOTE_LABEL, promoteKey, type PromoteTarget } from "../error-stats/promote.js";
import type { Impact, UiIssueRecord } from "./store.js";
import { boardOfFingerprint, type BoardId } from "./boards.js";
import type { Plan } from "./policy.js";
import type { TaskRef } from "./store.js";

/** 可重放账里的一条：夜检整轮成功前一直留着，失败了下一轮补投。 */
export interface ReplayEntry { at: string; item: IntakeItem }

export type IntakeSource = "stats" | "trace" | "report" | "cache" | "metric" | "flaky" | "server" | "host" | "task" | "ui";

/**
 * 独立进程投递的一条候选（落盘在自愈 state 的 inbound 里）。
 * 定时任务失败/没按时完成是「结果型」信号，没有报错指纹，去重键由任务自己给（任务 + 原因 + 日期）。
 */
export interface InboundItem {
  at: string;
  taskId: string;
  item: IntakeItem;
}

/** 一条结论候选：谁发现的、属于哪个板块、去重键、方案与证据。 */
export interface IntakeItem {
  doctors?: HealDoctor[];
  board: BoardId;
  source: IntakeSource;
  /** 去重键：错误统计指纹 / 链路 finding 指纹（传输层报错用固定簇键，见 cluster.ts）/ 缓存告警 dedupKey / 测试文件 */
  key: string;
  /** 用簇键合并时，这条候选背后的原始指纹（传输层报错按路由拆开的那些），用来保留定位信息 */
  members?: string[];
  title: string;
  /** 影响面（频次 / 会话数 / runtime 数）：结论要能按影响排序，不能只有标题 */
  impact?: Impact;
  verdict: "do" | "skip" | "unsure";
  confidence: "high" | "medium" | "low";
  reason: string;
  plan: Plan;
  uiContext?: UiContext;
  /** UI 巡检的问题清单（结构化，点「不修复」时据此记界面裁定） */
  uiIssues?: UiIssueRecord[];
  /** 分析过程：默认折叠，点开才看 */
  analysis: string[];
  /** 只读引用（证据包、测试文件、会话），不再指向待办 */
  refs?: Array<Omit<TaskRef, "id" | "at">>;
  /** 另一路来源已经覆盖这个根因时，填那条结论的去重键，不再另起一条 */
  coveredBy?: string;
  /** 允许自动开修复会话，但修完提交后必须等人类确认才部署（不走改动核对自动上线） */
  requireDeployConfirm?: boolean;
  /** 只出提议、交人审核：不判收益、不分类（经验升级提议走这条，Agent 不能自己改门禁）。只有把握高的文档类提议会自动开会话起草，见 promoteTo */
  proposalOnly?: boolean;
  /** 经验升级提议要升级成什么；文档类（doc）低风险可回退，把握高时自动开会话起草，提交后仍等人确认部署 */
  promoteTo?: PromoteTarget;
  /** 单次损耗档由来源直接给定（规则型来源，如每晚全部测试连红）：不再花钱让模型判 */
  presetLoss?: { lossTier: 0 | 1 | 2 | 3; reason: string };
}

export interface IntakeSink {
  submit(items: IntakeItem | IntakeItem[]): void;
}

export interface IntakeQueue extends IntakeSink {
  /** 取走并清空这一轮投递的条目（同一来源 + 去重键只留最后一条）。 */
  drain(): IntakeItem[];
  size(): number;
  /** 每次投递都同步通知一次：自愈用它把候选记进可重放账，进程中途挂掉也不丢。 */
  onSubmit(listener: (items: IntakeItem[]) => void): void;
}

/** 内存队列：只在一轮夜检内有效，夜检结束后清空。 */
export function createIntakeQueue(): IntakeQueue {
  const buffer = new Map<string, IntakeItem>();
  const listeners: Array<(items: IntakeItem[]) => void> = [];
  const id = (i: IntakeItem) => `${i.source}\u0001${i.key}`;
  return {
    submit(items) {
      const batch = Array.isArray(items) ? items : [items];
      for (const l of listeners) { try { l(batch); } catch { /* 记账失败不能影响投递本身 */ } }
      for (const item of batch) {
        const key = id(item);
        const prev = buffer.get(key);
        if (!prev) { buffer.set(key, item); continue; }
        // 簇键候选：同一个键只留一条，但成员（原始指纹）要并起来，否则成员会丢；
        // 其他来源沿用原语义（同一个键后到覆盖）。
        const members = [...new Set([...(prev.members ?? []), ...(item.members ?? [])])];
        buffer.set(key, members.length ? { ...item, members } : item);
      }
    },
    drain() {
      const out = [...buffer.values()];
      buffer.clear();
      return out;
    },
    size: () => buffer.size,
    onSubmit(listener) { listeners.push(listener); }
  };
}

/** 掉一条投递（生产方用不到模型 / 被屏蔽时），只是语义更清楚的别名。 */
export const toItems = (item: IntakeItem | undefined): IntakeItem[] => (item ? [item] : []);

/** 错误统计的评估 → 自愈候选（夜检投递和旧待办迁移共用）。 */
export function statsItem(fingerprint: string, a: Assessment, rule?: string): IntakeItem {
  return {
    doctors: [{ stage: "analysis", name: "报错分析医生", runtime: "model-port", ...(a.model ? { model: a.model } : {}), status: "ok", startedAt: a.at }],
    board: boardOfFingerprint(fingerprint), source: "stats", key: fingerprint,
    title: a.title.slice(0, 60), impact: { occurrences: a.total, runtimeCount: a.runtimes }, verdict: a.verdict, confidence: a.confidence, reason: a.reason,
    plan: { title: a.title, rootCause: a.rootCause, impact: a.impact, proposal: a.proposal, benefit: a.benefit, cost: a.cost, risk: a.risk, acceptance: a.acceptance },
    analysis: [
      `指纹：${fingerprint}${rule ? `（${rule}）` : ""}`,
      `AI 评估：${a.verdict === "do" ? "值得修" : a.verdict === "skip" ? "不需要修" : "拿不准"}（把握 ${a.confidence}）— ${a.reason}`,
      `根因（假设）：${a.rootCause}`, `影响：${a.impact}`,
      ...(a.proposal.length ? [`方案：${a.proposal.join("；")}`] : []),
      ...(a.benefit ? [`收益：${a.benefit}`] : []), `成本：${a.cost}`, ...(a.risk ? [`风险：${a.risk}`] : []),
      `评估模型：${a.model ?? "deepseek-flash"}，当时 ${a.total} 次 / ${a.runtimes} 个 runtime`
    ],
    ...(a.coveredBy ? { coveredBy: a.coveredBy } : {})
  };
}

/** 经验升级提议 → 自愈候选：交人审核（proposalOnly），批准后开会话也要人确认部署；把握高的文档类由自愈自动开会话起草。 */
export function promoteItem(fingerprint: string, a: Assessment): IntakeItem {
  const target = a.promoteTo ? PROMOTE_LABEL[a.promoteTo] : "硬约束";
  const guard = "只新增或收紧：没有放宽、跳过、隔离、豁免或删除任何已有的门禁、测试、规则和基线";
  const acceptance = a.acceptance.some((x) => /放宽|跳过|删除/.test(x)) ? a.acceptance : [...a.acceptance, guard];
  return {
    doctors: [{ stage: "analysis", name: "经验升级评审", runtime: "model-port", ...(a.model ? { model: a.model } : {}), status: "ok", startedAt: a.at }],
    board: boardOfFingerprint(fingerprint), source: "stats", key: promoteKey(fingerprint),
    title: `经验升级：${a.title}`.slice(0, 60), impact: { occurrences: a.total, runtimeCount: a.runtimes }, verdict: a.verdict, confidence: a.confidence, reason: a.reason,
    plan: { title: a.title, rootCause: a.rootCause, impact: a.impact, proposal: a.proposal, benefit: a.benefit, cost: a.cost, risk: a.risk, acceptance },
    analysis: [
      `指纹：${fingerprint}（近 30 天出现在 ${a.days ?? 0} 个不同日期，${a.total} 次 / ${a.runtimes} 个 runtime）`,
      `AI 评审：建议升级成${target}（把握 ${a.confidence}）— ${a.reason}`,
      `反复出现的根因（假设）：${a.rootCause}`, `代价：${a.impact}`,
      ...(a.proposal.length ? [`升级方案：${a.proposal.join("；")}`] : []),
      ...(a.benefit ? [`收益：${a.benefit}`] : []), `成本：${a.cost}`, ...(a.risk ? [`误伤风险：${a.risk}`] : []),
      a.promoteTo === "doc" && a.confidence === "high"
        ? "这是文档类经验升级提议：只改文档、可回退，平台会自动开会话起草；提交后要你确认才部署"
        : "这是经验升级提议：只交你审核，不会自动修改；批准后开的修复会话也要你确认才部署"
    ],
    proposalOnly: true, requireDeployConfirm: true, ...(a.promoteTo ? { promoteTo: a.promoteTo } : {})
  };
}
