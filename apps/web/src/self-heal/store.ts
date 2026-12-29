/**
 * 自愈的持久层：<dataDir>/diagnostics/self-heal/state.json，原子写。
 * - settings：每个板块的分析模型 / 推理强度、被屏蔽的报错规则
 * - checks：每晚每个板块一次检查（分析结论 + 关联的 finding）
 * - findings：一条结论（一个根因）及它的结果状态、关联任务与状态变化历史
 *
 * 蓝绿两个 Web 进程可能同时在线：每次读写前按文件修改时间重读，写入走临时文件 + rename。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { HealDoctor } from "./doctors.js";
import type { BoardId } from "./boards.js";
import { BOARDS } from "./boards.js";
import { mergeIntake, type InboundItem, type IntakeItem, type ReplayEntry } from "./intake.js";
import type { Plan } from "./policy.js";
import type { UiContext, UiPreview, UiAcceptance } from "./ui-preview.js";
import type { RoiEntry } from "./roi.js";
import type { Lane } from "./autonomy.js";
import type { BudgetLedgerDay, BudgetSettings } from "./budget.js";
import type { DailyReport } from "./daily-report.js";

/** 结果状态：每次检查最终都要落到其中一个。 */
export type Result = "fixed" | "no-fix" | "awaiting-human" | "fixing" | "evaluating" | "failed";
export const RESULT_LABEL: Record<Result, string> = {
  fixed: "已修复", "no-fix": "不修复", "awaiting-human": "待人类审核", fixing: "修复中", evaluating: "评估中", failed: "处理失败"
};
/** 还在处理的状态：同一个问题再出现时不另起一条。 */
export const OPEN_RESULTS: ReadonlySet<Result> = new Set(["fixing", "evaluating", "awaiting-human"]);

/** 改动类别：none=不需要改；small=无感知小修；large=无感知大改；perceptible=用户可感知的功能改动。 */
export type FixClass = "none" | "small" | "large" | "perceptible";

export interface TaskRef {
  id: string;
  type: "note" | "session" | "commit" | "notice" | "evaluation";
  label: string;
  /** 会话 id / 待办 id / commit 等 */
  ref?: string;
  href?: string;
  at: string;
  status?: string;
  pausedMs?: number;
  /** 本次修复会话单独确认过的部署提交，只能随原提交接力。 */
  confirmedDeployHead?: string;
  /** 界面截图验收覆盖的证据和提交，仅同一次部署的接力可继承。 */
  uiReviewKey?: string;
}

/** 影响面：这条结论对应多少真实损耗（判断收益、ROI 排序、页面排序都用它，不再只写在分析文字里）。 */
export interface Impact {
  /** 窗口内出现次数 */
  occurrences: number;
  /** 浏览会话数（前端报错才有） */
  sessions?: number;
  /** 涉及几个 runtime（错误统计才有） */
  runtimeCount?: number;
  firstSeen?: string;
  lastSeen?: string;
}

export interface Finding {
  doctors?: HealDoctor[];
  id: string;
  board: BoardId;
  source: "stats" | "trace" | "report" | "cache" | "metric" | "flaky" | "server" | "host" | "task" | "ui";
  /** 去重键：错误统计的指纹 / 链路 finding 的指纹（传输层报错是固定簇键 cluster:v1|transport|<类型>） */
  key: string;
  /** 用簇键合并时，这条结论背后的原始指纹（按路由 / 页面拆开的那些），定位信息靠它保留 */
  /** 经验升级提议：只交人审核，夜检不判收益、不自动开会话（见 error-stats/promote.ts） */
  proposalOnly?: boolean;
  /** 经验升级提议要升级成什么（rule / test / doc / tooling）；文档类的修复会话只许改文档 */
  promoteTo?: "rule" | "test" | "doc" | "tooling";
  members?: string[];
  /** 已并入另一条同类结论：只是子项，不再单独计入待处理，也不能单独决定 */
  parentId?: string;
  title: string;
  conclusion: string;
  /** 分析过程：默认折叠，点开才看 */
  analysis: string[];
  verdict: "do" | "skip" | "unsure";
  confidence: "high" | "medium" | "low";
  /** 影响面：人在页面上要能按「影响多大」排序，光有标题不够 */
  impact?: Impact;
  /** 修复方案：创建时落库，人批准时直接用（cache / flaky / 用户上报这类回不到上游捞方案） */
  plan?: Plan;
  uiContext?: UiContext;
  /** UI 巡检指出的问题清单（结构化）：点「不修复」时据此记界面裁定 */
  uiIssues?: UiIssueRecord[];
  uiPreview?: UiPreview;
  /** 运行中预算耗尽：停止确认前不续跑，预算恢复后在原会话接续。 */
  budgetPause?: { sessionId: string; at: string };
  uiAcceptance?: UiAcceptance;
  /** 分析账：收益档 / 投入档 / ROI。每晚名额按它排序，已分析的不重复花钱，频次翻倍或满 14 天才重算 */
  roi?: RoiEntry;
  fixClass: FixClass;
  result: Result;
  resultReason: string;
  noteId?: string;
  tasks: TaskRef[];
  history: Array<{ at: string; result: Result; reason: string }>;
  /** 自动修复连续失败次数（只数「修复没做成」这一类）：达到上限不再自动重试 */
  failedAttempts?: number;
  /** 因额度 / 服务暂时不可用没能开始的连续次数：不占上面的名额，每晚自动重试，上限更宽（见 failure.ts） */
  transientFailures?: number;
  /** 来源要求单独确认部署。排队、复发、重评时不可降级，批准修复也不代替确认部署。 */
  requireDeployConfirm?: boolean;
  /** 暂时性失败后重试用的修复模式（按原来的处置路径再开一次） */
  retryMode?: "gated" | "confirm";
  /** 最近一次启动修复 / 部署的来源：定时夜检统一并入当晚 1 条汇总，指标自愈或人工操作即时通知。 */
  notifyOrigin?: "nightly" | "metric" | "human";
  /** 修好没有：修复上线后进观察期，期内没再出现才算已验证；又出现记复发并在这条结论上重开（见 FixVerify） */
  verify?: FixVerify;
  /** 复发次数：修复上线后又出现了几回 */
  recurrences?: number;
  /** 部署失败后平台已经自动补救过几次（每条结论最多 MAX_DEPLOY_RETRIES 次，人点「确认部署」后清零） */
  deployRetries?: number;
  /** 部署消息发送前运行时不可执行，等待接力；跨重启保留已确认的部署意图。 */
  deployBlockedSession?: string;
  /** 自治处置：走哪个通道、AI 评审放行了什么（见 autonomy.ts） */
  autonomy?: Autonomy;
  /** 提交后被退回修复会话返工的记录（补测试 / 反向验证没证明）：每条结论最多 MAX_REWORKS 次 */
  reworks?: Array<{ at: string; head: string; reason: string }>;
  /** 自动上线后的兜底：24 小时内同一新异常的栈顶反复命中改动文件才自动撤回 */
  guard?: FixGuard;
  createdAt: string;
  updatedAt: string;
}

/** 旧版线路指标没保存来源限制，按指标的稳定键恢复，不从文案或审批历史猜测。 */
export function requiresDeployConfirm(f: Pick<Finding, "source" | "key" | "requireDeployConfirm">): boolean {
  return f.requireDeployConfirm === true || (f.source === "metric" && /^metric:remote-route:(?:speed|disconnect):/.test(f.key));
}

/** 自治处置的记录：通道、AI 评审结论与放行项。 */
export interface Autonomy {
  lane: Lane;
  reason: string;
  /** 谁放行的：AI 评审一致认可 / 人批准 */
  approvedBy?: "ai" | "human";
  /** 界面 / 流程类评审通过：可以改用户看得到的文件，可不带回归测试（截图验收代替） */
  allowVisible?: boolean;
  /** 大改评审通过：不卡文件数和核心路径 */
  allowLarge?: boolean;
  /** 界面方案 AI 评审：go 认可 / no 有赞有反交人 / revise 全票反对、已按意见改了方案等复审 */
  review?: "go" | "no" | "revise";
  /** 评审全票反对后按意见改过一版方案的时刻（每轮只改一次，改后还不过就放下） */
  revisedAt?: string;
  /** 界面方案评审没凑齐两份有效意见的次数（满 3 次放下） */
  reviewIncomplete?: number;
  /** 实际修复截图 AI 验收：go 自动上线 / no 交人 */
  acceptance?: "go" | "no";
  /** 自动或人工批准修复时冻结的方案与预览。 */
  approvedPlanKey?: string;
  /** 实际修复验收截图缺了已经自动补做过一次 */
  acceptanceRetried?: boolean;
  /** 这次上线没经人确认（自动上线后才有 24 小时兜底） */
  autoDeployed?: boolean;
}

/** 自动上线后的兜底监护。 */
export interface FixGuard {
  status: "watching" | "cleared" | "reverting" | "reverted" | "revert-failed";
  since: string;
  until: string;
  base?: string;
  head?: string;
  files: string[];
  /** 撤回正在处理的链路指纹，避免对同一故障并行开修复。 */
  fingerprints?: string[];
  /** 触发撤回的依据（给人看） */
  reason?: string;
  at?: string;
}

/** 修复上线后观察多久没再出现才算「已验证」。 */
export const OBSERVE_MS = 7 * 86_400_000;
/**
 * 修复上线之后的验证状态：
 * observing 观察中（since 起 OBSERVE_MS 内）→ verified 已验证（期内没再出现）/ recurred 复发（期内又出现，结论重开）。
 */
export interface FixVerify {
  status: "observing" | "verified" | "recurred";
  /** 这次修复记为已修复（合入 main 并上线）的时间 */
  since: string;
  /** 观察到什么时候 */
  until: string;
  /** 修复上线时的出现次数：没有「最近出现时间」的来源靠它判断有没有新增 */
  baseline?: number;
  /** 上线的修复提交 */
  commit?: string;
  verifiedAt?: string;
  recurredAt?: string;
  /** 判定依据（一句话，给人看） */
  basis?: string;
}

export interface Check {
  doctors?: HealDoctor[];
  id: string;
  runId: string;
  board: BoardId;
  trigger: "schedule" | "catch-up" | "manual" | "metric";
  startedAt: string;
  finishedAt?: string;
  status: "running" | "ok" | "failed";
  /** 本次检查覆盖的报错条数（上次检查至今，含已知重复） */
  scanned: number;
  /** 本轮 UI 自愈实际核对的页面数（仅 design 板块有；与报错条数分开统计） */
  uiScanned?: number;
  /** 被屏蔽规则过滤掉的结论数 */
  ignored: number;
  summary: string;
  findingIds: string[];
  costUsd: number;
  /** 分析账：本轮判了几条收益（新判 / 复用）、几条值得做、几条因收益太小丢掉、几条排队等名额 */
  roi?: { judged: number; fresh: number; worthDoing: number; dropped: number; deferred: number };
  /** 本轮新建的结论条数 */
  newItems?: number;
  /** 被已有结论吸收的条数（已知同类的重复报错） */
  absorbed?: number;
}

/** 最近一次「这轮要不要跑」的判定：没跑的时候页面要能看到原因和依据。 */
export interface PendingSummary {
  at: string;
  /** 四类合计：只有它大于 0 才开跑 */
  total: number;
  /** 链路分诊候选（水位之后的新证据包） */
  triage: number;
  /** 需要（重新）评估的指纹：新指纹 / 次数翻倍 / 新 runtime / 非「值得做」满 14 天复评 */
  assess: number;
  cache: number;
  /** 指标自愈候选（CI 部署成功率 / 次均成功耗时等越线且无活跃结论的项） */
  metrics?: number;
  flaky: number;
  /** 每晚全部测试里连红够晚数、还没有结论在处理的测试文件数 */
  tests?: number;
  /** 独立进程进接投递的候选（每晚全部测试这类定时任务） */
  inbound?: number;
  /** 服务端事件采集里还没有结论的候选（已有结论的同类不重复算，否则每晚都有「新东西」） */
  server?: number;
  /** 高访问量页面里有界面升级、还没核对的页数（只数 git 改动，不调模型） */
  ui?: number;
  /** 上一轮夜检没处理完、留在可重放账里的候选 */
  replay?: number;
  /** 上次检查之后新出现多少条报错（预演采集得到的真实条数，只用于文案） */
  errorsSinceLastRun: number;
}

/** 一次没跑成的记录：为什么跳过。 */
export interface SkipRecord {
  at: string;
  trigger: "schedule" | "catch-up" | "manual" | "metric";
  reason: "nothing-pending" | "already-running" | "not-serving" | "stalled";
  detail: string;
}

export interface IgnoreRule { id: string; board: BoardId; match: string; reason: string; createdAt: string }
export interface BoardSettings { model?: string; effort?: string }
/** UI 结论里的一处问题（结构化保留：「不修复」时按它沉淀裁定，不靠解析文字） */
/** foundAt：从同页旧卡带进来的问题记下当时是哪晚发现的；这张卡自己巡检出的不写（按卡片创建时间算）。 */
export interface UiIssueRecord { principle: string; element: string; problem: string; suggestion: string; foundAt?: string }
/** 点「不修复」时选的原因：有意为之 / 影响太小 / 规范该调整（全站放行）/ 其他 */
export type UiRulingReason = "intentional" | "minor" | "rule-change" | "other";
export const UI_RULING_REASON_LABEL: Record<UiRulingReason, string> = { intentional: "有意为之", minor: "影响太小", "rule-change": "规范该调整", other: "其他" };
/** 界面裁定：用户判过「这类问题可以接受」。夜检评审时作为先例喂给模型，命中的问题直接放行，不再出方案。 */
export interface UiRuling {
  id: string;
  route: string;
  routeName: string;
  /** page = 只在这个页面放行；global = 全站放行（原因选了「规范该调整」） */
  scope: "page" | "global";
  principle: string;
  element: string;
  problem: string;
  reason?: UiRulingReason;
  note?: string;
  findingId: string;
  createdAt: string;
  /** 被这条裁定放行的次数（夜检评审 / 界面检查） */
  hits?: number;
  /**
   * 来源：不写 = 夜检 AI 评审的「不修复」；polish = 部署前界面检查（L1）里人判的「不用修」。
   * polish 的 principle 存问题类型（h-scroll / text-clipped …），element 存定位（选择器 + 文本片段，或报错原文），
   * 只给界面检查用，不进夜检评审提示词。
   */
  source?: "polish";
  /** polish 裁定所属应用（heji-web 或 apps/ 下的小应用）；同一路由在不同应用里不是同一页。 */
  appId?: string;
}
export const UI_RULINGS_MAX = 200;
export interface Settings { boards: Partial<Record<BoardId, BoardSettings>>; ignore: IgnoreRule[]; uiRulings?: UiRuling[]; /** 每日预算（缺省按 DEFAULT_BUDGET） */ budget?: Partial<BudgetSettings> }

/** 每晚全部测试（nightly-regression.json）的只读状态摘要。 */
export interface NightlyRegressionStatus {
  fastLaneWeeklyReport?: { week: string; at: string; text: string };
  state?: string;
  sha?: string;
  startedAt?: string;
  finishedAt?: string;
  summary?: string;
  lastRunDate?: string;
  lastAttemptDate?: string;
  attemptsToday?: number;
  nextAttemptAt?: string | null;
}

/**
 * 待发出的定时自愈汇总：
 * 每晚夜检跑完后先挂起，等当晚自动修复会话全部收尾且当天全部测试跑完（或到兜底截止时间），
 * 再合并为一条通知发出，避免把夜检、待审、单条修复结果、全量测试拆成一串通知。
 */
/** 每周一次的「待你决定」汇总：记下上次发出的北京日期，一周只发一条 */
export interface WeeklyDecisionDigest { date: string; total: number }

export interface PendingDigest {
  runId: string;
  /** 北京时间日期 YYYY-MM-DD */
  date: string;
  trigger: "schedule" | "catch-up" | "manual";
  createdAt: string;
  /** 最晚兜底发出的时间（ISO）：定时为当天北京时间 08:00（至少留 4 小时），手动为创建后 4 小时 */
  deadlineAt: string;
  /** 定时 / 补跑且本机启用了每晚全部测试时等待其完成；手动夜检不卡在全量测试 */
  waitRegression: boolean;
  fresh: number;
  absorbed: number;
  findingIds: string[];
  /** 本轮正在修复 / 评估中、需要等跑完的结论 id */
  trackedFindingIds: string[];
  /** 夜检末尾顺带对账出的变化（不再单独一条条发） */
  reconciledNotes: string[];
  /** 夜检期间报错采集对不上账的告警（并入当晚汇总，不再单独发 error-analysis） */
  coverageAlerts: string[];
}

export interface State {
  version: 1; settings: Settings; checks: Check[]; findings: Finding[]; lastRunAt?: string;
  /** 旧 debug 待办迁移完成时刻 */ migratedAt?: string;
  /** 最近几次「没跑」的原因（只留最近 20 条） */ skips?: SkipRecord[];
  /** 最近一次待处理判定快照（页面显示「这次要不要跑」） */ lastPending?: PendingSummary;
  /** 独立进程投递的候选：夜检开始取走，本轮成功后才清（失败下一轮重来） */
  inbound?: InboundItem[];
  /** 进程内来源（错误统计 / 链路分诊）投递的候选的可重放账：每次投递即落盘，整轮夜检成功后才清，中途失败下一轮补投 */
  replay?: ReplayEntry[];
  /** 待发出的每晚（或手动）自愈汇总通知：等修复会话与每晚全部测试收尾后合并为 1 条发出 */
  pendingDigest?: PendingDigest;
  weeklyDecisionDigest?: WeeklyDecisionDigest;
  /** 最近一次已发出「每晚定时自愈汇总」的北京时间日期 YYYY-MM-DD，用于去重 */
  lastDigestDate?: string;
  /** 每晚夜检收尾的摘要（全部测试结果、采集告警）：不再单独发通知，并进第二天早上的日报 */
  lastNightly?: { date: string; at: string; tests?: string; coverageAlerts?: string[] };
  /** 每日预算：夜检之外的零散花费与「预算用完排到明天」的计数（按北京日期） */
  budgetLedger?: BudgetLedgerDay[];
  /** 发出过的日报（最近 30 份） */
  dailyReports?: DailyReport[];
  /** 自治规则（2026-12-15）上线后第一晚把旧积压按新规则重新处理过的时刻 */
  autonomyMigratedAt?: string;
  /** 2026-12-18 规则（全票反对退回重做、平台自己的活不交人、红线认否定）上线后把「等你决定」积压全部重新处理过的时刻（不设每晚条数上限） */
  autonomyMigratedV2At?: string;
  /** 最近一次日报的北京日期：一天只发一份 */
  lastDailyReportDate?: string;
}

const KEEP_CHECK_DAYS = 90;
const DAY_MS = 86_400_000;
const KEEP_SKIPS = 20;
/** 外部投递最多留多久 / 多少条：任务挂了没人取也不能无限长。 */
const KEEP_INBOUND_DAYS = 7;
const MAX_INBOUND = 30;
/** 可重放账的上限：夜检连着失败也不能无限长；链路候选一晚上最多几十条 */
const KEEP_REPLAY_DAYS = 7;
const MAX_REPLAY = 200;
const replayId = (i: IntakeItem) => `${i.source}\u0001${i.board}\u0001${i.key}`;
/** 元素描述只比较文字：去空白与标点，大小写不敏感。 */
export const normalizeElement = (v: string): string => v.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
const empty = (): State => ({ version: 1, settings: { boards: {}, ignore: [] }, checks: [], findings: [] });

export class SelfHealStore {
  readonly file: string;
  private mtime = 0;
  state: State;
  private now: () => Date;

  constructor(options: { dir: string; now?: () => Date }) {
    this.file = join(options.dir, "self-heal", "state.json");
    this.now = options.now ?? (() => new Date());
    this.state = this.load();
  }

  private load(): State {
    try {
      if (!existsSync(this.file)) return empty();
      this.mtime = statSync(this.file).mtimeMs;
      const s = JSON.parse(readFileSync(this.file, "utf8")) as State;
      if (!s || s.version !== 1) return empty();
      for (const f of s.findings ?? []) if (requiresDeployConfirm(f)) f.requireDeployConfirm = true;
      return { ...empty(), ...s, settings: { boards: s.settings?.boards ?? {}, ignore: s.settings?.ignore ?? [], uiRulings: s.settings?.uiRulings ?? [], ...(s.settings?.budget ? { budget: s.settings.budget } : {}) } };
    } catch { return empty(); }
  }

  /** 另一个进程改过文件才重读。 */
  refresh(): void {
    try { if (existsSync(this.file) && statSync(this.file).mtimeMs !== this.mtime) this.state = this.load(); } catch { /* 读不到就沿用内存 */ }
  }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state));
    renameSync(tmp, this.file);
    try { this.mtime = statSync(this.file).mtimeMs; } catch { /* 下次重读 */ }
  }

  /** 先重读再改再存。 */
  mutate<T>(fn: (state: State) => T): T {
    this.refresh();
    const out = fn(this.state);
    this.save();
    return out;
  }

  /* ------------------------------ 设置 ------------------------------ */

  boardSettings(board: BoardId): BoardSettings { this.refresh(); return this.state.settings.boards[board] ?? {}; }

  setBoardSettings(board: BoardId, patch: BoardSettings): BoardSettings {
    return this.mutate((s) => {
      const next: BoardSettings = { ...s.settings.boards[board] };
      for (const key of ["model", "effort"] as const) {
        if (key in patch) { const v = patch[key]; if (v) next[key] = v; else delete next[key]; }
      }
      if (Object.keys(next).length) s.settings.boards[board] = next; else delete s.settings.boards[board];
      return next;
    });
  }

  addIgnore(board: BoardId, match: string, reason: string): IgnoreRule {
    return this.mutate((s) => {
      const existing = s.settings.ignore.find((r) => r.board === board && r.match === match);
      if (existing) return existing;
      const rule: IgnoreRule = { id: randomUUID().slice(0, 8), board, match, reason, createdAt: this.now().toISOString() };
      s.settings.ignore.push(rule);
      return rule;
    });
  }

  removeIgnore(id: string): boolean {
    return this.mutate((s) => { const n = s.settings.ignore.length; s.settings.ignore = s.settings.ignore.filter((r) => r.id !== id); return s.settings.ignore.length < n; });
  }

  /* ------------------------------ 界面裁定 ------------------------------ */

  uiRulings(): UiRuling[] { this.refresh(); return [...(this.state.settings.uiRulings ?? [])]; }

  /** 记界面裁定：同页面 + 同原则 + 同元素只留一条（后一次覆盖原因）；总数超限丢最旧的。 */
  addUiRulings(entries: Array<Omit<UiRuling, "id" | "createdAt" | "hits">>): UiRuling[] {
    return this.mutate((s) => {
      const list = (s.settings.uiRulings ??= []);
      const out: UiRuling[] = [];
      for (const e of entries) {
        const same = list.find((r) => (r.source ?? "") === (e.source ?? "") && (r.appId ?? "") === (e.appId ?? "") && r.route === e.route && r.principle === e.principle && normalizeElement(r.element) === normalizeElement(e.element));
        if (same) { Object.assign(same, e, { createdAt: this.now().toISOString() }); out.push(same); continue; }
        const rule: UiRuling = { ...e, id: randomUUID().slice(0, 8), createdAt: this.now().toISOString() };
        list.push(rule); out.push(rule);
      }
      if (list.length > UI_RULINGS_MAX) list.splice(0, list.length - UI_RULINGS_MAX);
      return out;
    });
  }

  removeUiRuling(id: string): boolean {
    return this.mutate((s) => { const n = s.settings.uiRulings?.length ?? 0; s.settings.uiRulings = (s.settings.uiRulings ?? []).filter((r) => r.id !== id); return s.settings.uiRulings.length < n; });
  }

  /** 评审放行了几处：给对应裁定记命中次数。 */
  hitUiRulings(ids: string[]): void {
    if (!ids.length) return;
    this.mutate((s) => { for (const r of s.settings.uiRulings ?? []) if (ids.includes(r.id)) r.hits = (r.hits ?? 0) + 1; });
  }

  /** 这条结论命中了哪条屏蔽规则（按去重键或标题包含匹配）。 */
  ignoredBy(board: BoardId, key: string, title: string): IgnoreRule | undefined {
    this.refresh();
    return this.state.settings.ignore.find((r) => r.board === board && (key.includes(r.match) || title.includes(r.match)));
  }

  /* ------------------------------ 触发与闸门 ------------------------------ */

  /** 记一次「没跑」：跳过也必须留痕，页面上要能说清为什么。 */
  recordSkip(skip: Omit<SkipRecord, "at"> & { at?: string }): SkipRecord {
    const rec: SkipRecord = { at: skip.at ?? this.now().toISOString(), trigger: skip.trigger, reason: skip.reason, detail: skip.detail };
    return this.mutate((s) => {
      s.skips = [...(s.skips ?? []), rec].slice(-KEEP_SKIPS);
      return rec;
    });
  }

  /** 最近一次跳过（比最近一次运行还新的时候页面才提示）。 */
  lastSkip(): SkipRecord | undefined {
    this.refresh();
    return this.state.skips?.at(-1);
  }

  setPending(p: PendingSummary): void {
    this.mutate((s) => { s.lastPending = p; });
  }

  /* ------------------------------ 外部投递 ------------------------------ */

  /** 独立进程投递一条候选：同一任务同一去重键覆盖成最新一条，最多留 7 天 / 30 条。 */
  addInbound(entry: InboundItem): InboundItem {
    return this.mutate((s) => {
      const cutoff = this.now().getTime() - KEEP_INBOUND_DAYS * DAY_MS;
      const valid = (s.inbound ?? []).filter((e) => Date.parse(e.at) >= cutoff);
      const prev = valid.find((e) => e.taskId === entry.taskId && e.item.key === entry.item.key);
      if (prev) entry = { ...entry, item: mergeIntake(prev.item, entry.item) };
      s.inbound = [...valid.filter((e) => e !== prev), entry].slice(-MAX_INBOUND);
      return entry;
    });
  }

  /** 还没处理的投递（只读；夜检成功后才清，本轮失败要能下一轮重来）。 */
  inboundItems(): InboundItem[] {
    this.refresh();
    return [...(this.state.inbound ?? [])];
  }

  /** 清掉这些投递（按任务 + 去重键）。 */
  clearInbound(entries: InboundItem[]): void {
    if (!entries.length) return;
    const keys = new Set(entries.map((e) => `${e.taskId}\u0001${e.item.key}`));
    this.mutate((s) => { s.inbound = (s.inbound ?? []).filter((e) => !keys.has(`${e.taskId}\u0001${e.item.key}`)); });
  }

  /* ------------------------------ 可重放账 ------------------------------ */

  /** 记一批候选（同一来源 + 板块 + 去重键后到覆盖，簇键候选的成员并起来）。 */
  stashReplay(items: IntakeItem[]): void {
    if (!items.length) return;
    this.mutate((s) => {
      const at = this.now().toISOString();
      const cutoff = this.now().getTime() - KEEP_REPLAY_DAYS * DAY_MS;
      const map = new Map<string, ReplayEntry>();
      for (const e of s.replay ?? []) if (Date.parse(e.at) >= cutoff) map.set(replayId(e.item), e);
      for (const item of items) {
        const prev = map.get(replayId(item));
        map.set(replayId(item), { at, item: mergeIntake(prev?.item, item) });
      }
      s.replay = [...map.values()].slice(-MAX_REPLAY);
    });
  }

  /** 还没处理完的候选（只读）。 */
  replayItems(): ReplayEntry[] {
    this.refresh();
    return [...(this.state.replay ?? [])];
  }

  /** 这些候选已经处理完，从账上划掉；账上同一键后来又被覆盖成更新的一条（时间更晚）的不动。 */
  clearReplay(entries: ReplayEntry[]): void {
    if (!entries.length) return;
    const at = new Map(entries.map((e) => [replayId(e.item), e.at]));
    this.mutate((s) => { s.replay = (s.replay ?? []).filter((e) => { const seen = at.get(replayId(e.item)); return !(seen !== undefined && e.at <= seen); }); });
  }

  /* ------------------------------ 检查 / 结论 ------------------------------ */

  finding(id: string): Finding | undefined { this.refresh(); return this.state.findings.find((f) => f.id === id); }

  /**
   * 同一个问题还在处理中（或近期刚判过不修 / 刚失败过）就复用，不另起一条。已并入别人的子项不再复用。
   * 「失败」也算复用：以前失败不在复用范围，同一个问题每晚新建一条，待处理里越积越多。
   */
  /**
   * 能接住这条候选的结论：板块 + 去重键完全相同；或者这条键已经是别人的成员（跨板块同源的事故结论
   * 把各板块的簇键都记在 members 里，后来的报错要挂回同一条，不能再另起一条）。
   */
  reusable(board: BoardId, key: string, now: Date, aliases?: readonly string[]): Finding | undefined {
    this.refresh();
    const recent = (f: Finding) => now.getTime() - Date.parse(f.updatedAt) < 14 * DAY_MS;
    const open = (f: Finding) => OPEN_RESULTS.has(f.result) || ((f.result === "no-fix" || f.result === "failed") && recent(f));
    const list = this.state.findings;
    if (aliases?.length) {
      // 跨版本聚合时可能有多个旧结论。先尊重人工决定，避免被更新的一条低收益记录盖住。
      const keys = new Set([key, ...aliases]);
      const matches = [...list].reverse().filter(f => !f.parentId && f.board === board && open(f) && (keys.has(f.key) || f.members?.includes(key)));
      return matches.find(f => f.result === "no-fix" && f.resultReason.startsWith("你决定不修复"))
        ?? matches.find(f => OPEN_RESULTS.has(f.result)) ?? matches[0];
    }
    return [...list].reverse().find((f) => !f.parentId && open(f) && f.board === board && f.key === key)
      ?? [...list].reverse().find((f) => !f.parentId && open(f) && (f.members ?? []).includes(key));
  }

  /** 影响面：次数 / 会话数取本轮算出来的最新值（频次会变，ROI 要每天重算），首末次取极值。 */
  touchImpact(f: Finding, impact: Impact | undefined): boolean {
    if (!impact) return false;
    const cur = f.impact;
    const earliest = (a?: string, b?: string) => (!a ? b : !b ? a : a <= b ? a : b);
    const latest = (a?: string, b?: string) => (!a ? b : !b ? a : a >= b ? a : b);
    const next: Impact = {
      occurrences: impact.occurrences > 0 ? impact.occurrences : cur?.occurrences ?? 0,
      ...(impact.sessions ?? cur?.sessions) !== undefined ? { sessions: Math.max(impact.sessions ?? 0, cur?.sessions ?? 0) } : {},
      ...(impact.runtimeCount ?? cur?.runtimeCount) !== undefined ? { runtimeCount: impact.runtimeCount ?? cur?.runtimeCount } : {},
      ...(earliest(impact.firstSeen, cur?.firstSeen) ? { firstSeen: earliest(impact.firstSeen, cur?.firstSeen) } : {}),
      ...(latest(impact.lastSeen, cur?.lastSeen) ? { lastSeen: latest(impact.lastSeen, cur?.lastSeen) } : {})
    };
    const changed = JSON.stringify(cur ?? null) !== JSON.stringify(next);
    f.impact = next;
    return changed;
  }

  /** 记下这一轮又出现了哪些原始指纹（簇键合并用）：去重追加，不刷状态。 */
  addMembers(f: Finding, members: string[] | undefined): boolean {
    if (!members?.length) return false;
    const cur = (f.members ??= []);
    let added = false;
    for (const m of members) if (m && !cur.includes(m)) { cur.push(m); added = true; }
    if (cur.length > 200) cur.splice(0, cur.length - 200);
    if (added) f.updatedAt = this.now().toISOString();
    return added;
  }

  /** 状态变化：写入历史；相同状态只更新原因。 */
  setResult(f: Finding, result: Result, reason: string): void {
    const at = this.now().toISOString();
    if (f.result !== result || f.resultReason !== reason) f.history.push({ at, result, reason });
    // 进入「已修复」的那一刻开始观察：之后同一问题没再出现才算已验证，又出现就是复发
    if (result === "fixed" && f.result !== "fixed") {
      const commit = [...f.tasks].reverse().find((t) => t.type === "commit")?.ref;
      f.verify = {
        status: "observing", since: at, until: new Date(Date.parse(at) + OBSERVE_MS).toISOString(),
        ...(f.impact?.occurrences !== undefined ? { baseline: f.impact.occurrences } : {}),
        ...(commit ? { commit } : {})
      };
    }
    f.result = result; f.resultReason = reason; f.updatedAt = at;
  }

  /** 同一问题有没有「修复已上线、还在观察期」的结论：有就不另起一条（没新增 → 挂在它下面；有新增 → 记复发重开）。 */
  watching(board: BoardId, key: string, aliases?: readonly string[]): Finding | undefined {
    this.refresh();
    const list = this.state.findings;
    const on = (f: Finding) => !f.parentId && f.result === "fixed" && f.verify?.status === "observing" && f.board === board;
    return [...list].reverse().find((f) => on(f) && f.key === key)
      ?? [...list].reverse().find((f) => on(f) && (f.members ?? []).includes(key))
      ?? (aliases?.length ? [...list].reverse().find(f => on(f) && aliases.includes(f.key)) : undefined);
  }

  addTask(f: Finding, task: Omit<TaskRef, "id" | "at"> & { at?: string }): TaskRef {
    const t: TaskRef = { id: randomUUID().slice(0, 8), at: task.at ?? this.now().toISOString(), ...task };
    f.tasks.push(t); f.updatedAt = t.at;
    return t;
  }

  /** 每个板块最近一次检查与待处理数（板块卡片用）。 */
  boardSummaries(): Array<{ board: BoardId; lastCheck?: Check; open: number; total: number }> {
    this.refresh();
    return BOARDS.map((b) => {
      const checks = this.state.checks.filter((c) => c.board === b.id);
      const findings = this.state.findings.filter((f) => f.board === b.id);
      const lastCheck = checks.reduce<Check | undefined>((a, c) => (!a || c.startedAt >= a.startedAt ? c : a), undefined);
      return { board: b.id, ...(lastCheck ? { lastCheck } : {}), open: findings.filter((f) => !f.parentId && (f.result === "awaiting-human" || f.result === "failed")).length, total: findings.length };
    });
  }

  prune(): void {
    const cutoff = this.now().getTime() - KEEP_CHECK_DAYS * DAY_MS;
    this.state.checks = this.state.checks.filter((c) => Date.parse(c.startedAt) >= cutoff);
    const referenced = new Set(this.state.checks.flatMap((c) => c.findingIds));
    this.state.findings = this.state.findings.filter((f) => OPEN_RESULTS.has(f.result) || referenced.has(f.id) || Date.parse(f.updatedAt) >= cutoff);
  }
}
