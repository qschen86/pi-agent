/**
 * 自愈夜检（docs/requirements/self-heal）：
 * 1. 联合分析：错误统计（工具 / 部署 / 记忆报错）+ 前后端链路分诊，各自把「结论候选」投给自愈（intake）；
 *    缓存监控和门禁 flaky 由自愈直接发问取候选；
 * 2. 按基础板块归类：每个板块一次检查，结论带结果状态（已修复 / 不修复 / 待人类审核 / 修复中 / 评估中 / 处理失败）；
 * 3. 按策略处置：有感知的改动出方案交给人；无感知小修直接开修复会话（修完自动部署）；无感知大改先多模型评估风险收益；
 * 4. 修复会话结束后对账（看会话分支上有没有提交、有没有合进 main），回写结果并发服务通知。
 * 报错来源不再建「平台 / debug」待办：人的决策（批准修复 / 不修复 / 以后忽略这类）只在自愈里做。
 * 时间一律按北京时间；每晚 03:00 定时，启动后如果今天那次还没跑过就补跑（DeepSeek 峰时顺延到波谷）。
 * 跑不跑只看「有没有未处理的新增」：新指纹 / 恶化（次数翻倍、新 runtime、新版本）/ 非「值得做」满 14 天复评。
 * 定时和手动同一套判据：待处理为空就跳过（不发通知，但留下跳过原因，页面上看得到）。
 */
import { randomUUID } from "node:crypto";
import type { ModelInvocationPort } from "@pi-agent/model-port";
import { isPeak, nextOffPeak } from "../deepseek-peak.js";
import { beijingDateKey, beijingRunToday, nextBeijingRunAt } from "../platform-time.js";
import { dailyBeijingSchedule, registerPlatformScheduledTask } from "../platform-scheduled-tasks.js";
import { catchUpWait } from "../diagnostics/scheduler.js";
import type { ErrorStatsService } from "../error-stats/service.js";
import type { Assessment } from "../error-stats/store.js";
import type { Triage } from "../diagnostics/findings.js";
import { BOARDS, boardById, boardOfFingerprint, boardOfTrace, type BoardId } from "./boards.js";
import { domainOf, domainTitle, DOMAIN_LABEL, type DomainId } from "./domain.js";
import { clusterTitle, incidentClusters, incidentKey, incidentTitle, isIncidentKey, isTransportType, transportClusterKey, transportTypeOfKey } from "./cluster.js";
import { statsItem, type IntakeItem, type IntakeQueue } from "./intake.js";
import { classify, evaluateRisk, type Plan } from "./policy.js";
import { fixPrompt } from "./prompt.js";
import { benefitOf, costTierOf, judgeLoss, LOSS_LABEL, roiOf, roiStale, roiText, ROI_MIN_BENEFIT, ROI_TOP_INPUT, type CostTier, type RoiEntry } from "./roi.js";
import { RESULT_LABEL, type Check, type Finding, type PendingSummary, type Result, type SelfHealStore, type SkipRecord } from "./store.js";

export const SCHEDULE_HOUR = 3, SCHEDULE_MINUTE = 0;
/** 一晚最多自动开几个修复会话（额度、门禁和部署队列都是共享的）。 */
export const MAX_AUTO_FIX_PER_RUN = 5;
/** 同一个问题连续自动修复失败几次后不再自动重试，交给人。 */
export const MAX_FAILED_ATTEMPTS = 2;
/** 修复会话超过这么久还没有结果，记为处理失败。 */
export const FIX_TIMEOUT_MS = 6 * 3_600_000;
/** 一轮夜检超过这么久还没结束就记失败，释放运行标记（否则之后每轮都被「还在跑」顶掉）。 */
export const RUN_TIMEOUT_MS = 60 * 60_000;
/** 一轮失败后多久自动重试一次（只重试一次，再失败就交给人）。 */
export const RUN_RETRY_DELAY_MS = 30 * 60_000;
/** 待处理判定的缓存时间：页面每次刷新都重算链路候选太重。 */
const PENDING_TTL_MS = 60_000;
const HOUR_MS = 3_600_000;

/** 排队等下一轮的原因前缀：这些不是「等人决定」，下一轮夜检要自动接上（名额用满 / 没排上分析）。 */
const QUEUE_PREFIX = "排队等下一轮：";
/** 一轮里给新候选取「判收益」的预算（已有分析账的直接参与排序，不占名额）。 */
interface RunBudget { analyses: number }
/** 需要开会话的请求：先收集，等全部算完 ROI 再按名额排名分配。 */
interface LaunchRequest { finding: Finding; plan: Plan; deploy: boolean; why: string; check: Check }

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
/** 等人决定的排在前面（1），已经处理完的排后面（0）。 */
const rankWaiting = (f: Finding) => (f.result === "awaiting-human" || f.result === "failed" ? 1 : 0);
const roiTally = (c: Check) => (c.roi ??= { judged: 0, fresh: 0, worthDoing: 0, dropped: 0, deferred: 0 });

export type RunTrigger = "schedule" | "catch-up" | "manual";

/** 一轮夜检的结果：失败也要回到调用方，调度器才知道要不要重试。 */
export interface RunOutcome { id: string; status: "ok" | "failed"; reason?: string }
/** 开跑 / 跳过（跳过一律带原因，且已经记进 state.skips）。 */
export type StartResult = { id: string; done: Promise<RunOutcome> } | { skipped: "already-running" | "nothing-pending"; detail: string; pending?: PendingSummary };

/** 链路分诊的一条 finding（diagnostics/findings.ts 的子集）。 */
export interface TraceFinding {
  id: string; fingerprint: string; component?: string; errorType?: string; summary?: string; noteId?: string;
  occurrences: number; lastSeen: string; triage?: Triage;
}

export interface LaunchInput { findingId: string; board: BoardId; title: string; prompt: string; noteId?: string }
/** 合并同类结论的结果（原来的条目沉为子项，只留一条等人决定）。 */
export interface MergeSummary { groups: Array<{ board: BoardId; key: string; title: string; rootId: string; count: number }>; absorbed: number }
export interface SessionOutcome {
  /** 会话还在跑（含排队中） */
  active: boolean;
  /** 修复分支上有没有提交（相对创建时的 base） */
  commits: boolean;
  /** 分支最新提交是否已进 main */
  merged: boolean;
  head?: string;
  lastTurn?: "completed" | "failed" | "cancelled" | string;
  /** 分支已不在（会话归档后被清理），无法核实 */
  gone?: boolean;
}

/** 门禁自动隔离的状态块（页面只读显示，不进处置队列）。 */
export interface FlakyStatus {
  quarantined: Array<{ file: string; expiresAt: string; since: string; count?: number; runs: number; red: number }>;
  released: Array<{ file: string; at: string; reason: string; suspectedRegression?: boolean }>;
  threshold: number;
  windowDays: number;
  max: number;
  ttlDays: number;
}

/** 一轮夜检的运行上下文：看门狗和定时逻辑都要能拿到同一份检查集合。 */
interface RunContext { id: string; trigger: RunTrigger; checks: Map<BoardId, Check>; timedOut: boolean }

export interface SelfHealDeps {
  store: SelfHealStore;
  errorStats: Pick<ErrorStatsService, "start" | "store" | "pendingPreview">;
  traceFindings: () => TraceFinding[];
  port?: ModelInvocationPort | undefined;
  /** 各来源投递的结论候选（错误统计 / 链路分诊在夜检里同步投递） */
  intake?: IntakeQueue;
  /** 缓存监控的未关闭告警（自愈发问） */
  cacheAlerts?: () => IntakeItem[];
  /** 门禁 flaky：状态块 + 需要修的候选（同一文件 14 天内被隔离 ≥2 次） */
  flaky?: () => { status: FlakyStatus; items: IntakeItem[] };
  /** 链路分诊的待处理候选数（水位之后的新证据包，只读） */
  triagePending?: () => Promise<number>;
  /** 测试注入：直接给定待处理判定 */
  pending?: () => Promise<PendingSummary>;
  /** 迁移旧待办：读旧数据（错误统计 / 链路结论 / 缓存告警 / debug 待办 id） */
  legacyDebug?: () => Promise<{ stats: LegacyStat[]; findings: LegacyFinding[]; cache: LegacyCacheAlert[]; noteIds: string[] }>;
  /** 迁移时删除「平台 / debug」待办（ConsoleService） */
  deleteNotes?: (ids: string[]) => number;
  /** 迁移前的 JSON 备份：给定名字，返回备份目录里的路径 */
  backup?: (name: string) => string | undefined;
  launchFix: (input: LaunchInput) => Promise<{ sessionId: string }>;
  inspectSession: (sessionId: string) => SessionOutcome | undefined;
  notify: (n: { id: string; title: string; body: string; at?: string }) => void;
  maxAutoFix?: number;
  /** 一轮夜检的总时长上限（看门狗） */
  runTimeoutMs?: number;
  now?: () => Date;
  log?: (m: string) => void;
}

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

export class SelfHealService {
  private running: Promise<unknown> | null = null;
  /** 真正在跑的那一轮：看门狗超时后 running 会释放，但它还在跑，不能重开一轮 */
  private inflight: Promise<unknown> | null = null;
  private pendingCache: PendingSummary | null = null;
  private readonly ownedRuns = new Set<string>();
  private readonly now: () => Date;
  readonly store: SelfHealStore;

  constructor(private readonly deps: SelfHealDeps) {
    this.store = deps.store;
    this.now = deps.now ?? (() => new Date());
  }

  isRunning(): boolean { return this.running !== null; }
  /** 这一轮联合分析是自愈发起的：错误统计自己的完成通知不再重复发。 */
  ownsRun(errorStatsRunId: string): boolean { return this.ownedRuns.has(errorStatsRunId); }
  lastRunAt(): number { this.store.refresh(); return Date.parse(this.store.state.lastRunAt ?? "") || 0; }

  /* ------------------------------ 触发与闸门 ------------------------------ */

  /**
   * 当前有没有「未处理的新增」：新指纹 / 恶化（次数翻倍、新 runtime）/ 非「值得做」满 14 天复评，
   * 加上链路分诊水位之后的候选、未关闭的缓存告警、反复隔离的 flaky。
   * 只读、不调模型；链路候选较重，结果缓存一分钟。
   */
  async pending(opts: { fresh?: boolean } = {}): Promise<PendingSummary> {
    const now = this.now();
    if (!opts.fresh && this.pendingCache && now.getTime() - Date.parse(this.pendingCache.at) < PENDING_TTL_MS) return this.pendingCache;
    let snapshot: PendingSummary;
    if (this.deps.pending) snapshot = await this.deps.pending();
    else {
      const preview = await this.deps.errorStats.pendingPreview?.(now).catch(() => null) ?? null;
      const triage = await this.triagePending();
      const cache = this.deps.cacheAlerts?.().length ?? 0;
      const flaky = this.deps.flaky?.().items.length ?? 0;
      const assess = preview?.assess ?? 0;
      snapshot = { at: now.toISOString(), total: assess + triage + cache + flaky, triage, assess, cache, flaky, errorsSinceLastRun: preview?.fresh ?? 0 };
    }
    this.pendingCache = snapshot;
    return snapshot;
  }

  private async triagePending(): Promise<number> {
    if (!this.deps.triagePending) return 0;
    try { return await this.deps.triagePending(); }
    catch (e) { this.deps.log?.(`链路待处理数没算出来：${(e as Error).message}`); return 0; }
  }

  /**
   * 开跑或跳过。判据只有一条：待处理集合是不是空的（定时 / 手动一致）。
   * force：手动「仍然重跑」，忽略待处理为空；但上一轮真在跑时不重复开。
   */
  async start(trigger: RunTrigger = "schedule", opts: { force?: boolean } = {}): Promise<StartResult> {
    if (this.running || this.inflight) {
      const detail = this.inflight && !this.running ? "上一轮夜检还没结束（已超时记失败，但进程还在跑）" : "上一轮夜检还在跑";
      this.store.recordSkip({ trigger, reason: "already-running", detail });
      return { skipped: "already-running", detail };
    }
    const snapshot = await this.pending({ fresh: true });
    this.store.setPending(snapshot);
    if (snapshot.total === 0 && !opts.force) {
      const detail = snapshot.errorsSinceLastRun
        ? `距上次检查没有需要重新分析的报错（这段时间出现过 ${snapshot.errorsSinceLastRun} 条，都已处理或还没到重新分析的条件）`
        : "距上次检查没有新增报错";
      this.store.recordSkip({ trigger, reason: "nothing-pending", detail });
      return { skipped: "nothing-pending", detail, pending: snapshot };
    }
    const id = randomUUID().slice(0, 8);
    const ctx: RunContext = { id, trigger, checks: new Map(), timedOut: false };
    this.deps.log?.(`自愈夜检开跑（${trigger}）：待处理 ${snapshot.total} 条（分诊 ${snapshot.triage} / 指纹 ${snapshot.assess} / 缓存 ${snapshot.cache} / flaky ${snapshot.flaky}）`);
    const work = this.nightly(id, trigger, ctx);
    this.inflight = work;
    void work.then(() => { if (this.inflight === work) this.inflight = null; }, () => { if (this.inflight === work) this.inflight = null; });
    const timeoutMs = this.deps.runTimeoutMs ?? RUN_TIMEOUT_MS;
    const done = new Promise<RunOutcome>((resolve) => {
      const timer = setTimeout(() => {
        ctx.timedOut = true;
        const reason = `夜检超过 ${Math.round(timeoutMs / 60_000)} 分钟没有结束，已记为失败`;
        this.markTimedOut(ctx, reason);
        resolve({ id, status: "failed", reason });
      }, Math.max(50, timeoutMs));
      timer.unref?.();
      work.then((r) => { clearTimeout(timer); resolve(r); }, (e) => {
        clearTimeout(timer);
        const reason = (e as Error).message || "未知错误";
        this.markTimedOut(ctx, `夜检异常：${reason}`);
        resolve({ id, status: "failed", reason });
      });
    });
    this.running = done.finally(() => { this.running = null; });
    return { id, done };
  }

  async runNightly(trigger: RunTrigger = "schedule", opts: { force?: boolean } = {}): Promise<RunOutcome | { skipped: string; detail?: string }> {
    const r = await this.start(trigger, opts);
    return "skipped" in r ? { skipped: r.skipped, detail: r.detail } : r.done;
  }

  /** 调度器层的跳过（不在服务、卡住等）也要留痕。 */
  recordSkip(trigger: RunTrigger, reason: SkipRecord["reason"], detail: string): void {
    this.store.recordSkip({ trigger, reason, detail });
  }

  /** 看门狗：把这一轮已建的检查记成失败（还没建就记一条空检查），并发通知。 */
  private markTimedOut(ctx: RunContext, reason: string): void {
    const at = this.now().toISOString();
    const failed = [...ctx.checks.values()];
    if (!failed.length) failed.push({ id: `${ctx.id}-run`, runId: ctx.id, board: "self-heal", trigger: ctx.trigger, startedAt: at, status: "failed", scanned: 0, ignored: 0, summary: reason, findingIds: [], costUsd: 0 });
    for (const c of failed) { c.status = "failed"; c.finishedAt = c.finishedAt ?? at; c.summary = reason; }
    this.store.mutate((s) => { s.checks.push(...failed); });
    this.deps.notify({ id: `self-heal:run:${ctx.id}:timeout`, title: "自愈夜检没有跑完", body: reason });
    this.deps.log?.(`自愈夜检没有跑完：${reason}`);
  }

  /* ------------------------------ 夜检 ------------------------------ */

  private async nightly(runId: string, trigger: RunTrigger, ctx: RunContext): Promise<RunOutcome> {
    const { store } = this.deps;
    const startedAt = this.now();
    const sinceMs = this.lastRunAt() || startedAt.getTime() - 24 * HOUR_MS;
    const checks = ctx.checks;
    const checkOf = (board: BoardId): Check => {
      let c = checks.get(board);
      if (!c) {
        c = { id: `${runId}-${board}`, runId, board, trigger, startedAt: startedAt.toISOString(), status: "running", scanned: 0, ignored: 0, summary: "", findingIds: [], costUsd: 0 };
        checks.set(board, c);
      }
      return c;
    };
    let fixesStarted = 0;
    try {
      for (const b of BOARDS) if (b.collector) checkOf(b.id);
      // 生产方在联合分析里把候选投递进来；缓存监控和门禁 flaky 由自愈发问
      this.deps.intake?.drain();
      const analysis = this.deps.errorStats.start(trigger, true);
      if ("skipped" in analysis) throw new Error("上一轮联合分析还在跑，本轮先不重复分析");
      this.ownedRuns.add(analysis.id);
      const run = await analysis.done;
      const analysisNote = run.status === "failed" ? `联合分析没有完整跑完：${run.note ?? "未知原因"}` : "";
      const items: IntakeItem[] = [...(this.deps.intake?.drain() ?? []), ...(this.deps.cacheAlerts?.() ?? [])];
      const flaky = this.deps.flaky?.();
      if (flaky) items.push(...flaky.items);
      this.countScanned(sinceMs, checkOf);
      // 同一个去重键（簇键）一轮里可能有多条：原始指纹合并到一条候选上，否则成员会丢
      const groups = new Map<string, IntakeItem>();
      for (const item of items) {
        const dedupe = `${item.board}\u0001${item.key}`;
        const prev = groups.get(dedupe);
        if (!prev) { groups.set(dedupe, item); continue; }
        const members = [...new Set([...(prev.members ?? []), ...(item.members ?? [])])];
        groups.set(dedupe, {
          ...prev, ...(members.length ? { members } : {}),
          analysis: [...prev.analysis, `同一轮还有同类：${item.title}（${[...(item.members ?? [])].join("、") || item.key}）`]
        });
      }
      // 跨板块同源：一次部署切换的传输层报错不分板块、不分类型，按时间窗聚成一条候选
      const pooled = this.mergeIncidentItems([...groups.values()]);
      // 候选池按次数从高到低：先看影响大的，判收益的预算也只花在次数高的那些上
      const ordered = pooled.sort((a, b) =>
        (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0) || a.board.localeCompare(b.board) || a.key.localeCompare(b.key));
      const budget: RunBudget = { analyses: ROI_TOP_INPUT };
      const requests: LaunchRequest[] = [];
      let rank = 0;
      for (const item of ordered) {
        rank++;
        const check = checkOf(item.board);
        // 屏蔽规则按指纹写的也要能命中合并后的簇键
        const rule = store.ignoredBy(item.board, [item.key, ...(item.members ?? [])].join(" "), item.title);
        if (rule) { check.ignored++; continue; }
        const { finding, launch, created } = await this.handle(item, check, startedAt, budget, rank);
        if (launch) requests.push(launch);
        if (created) check.newItems = (check.newItems ?? 0) + 1; else check.absorbed = (check.absorbed ?? 0) + 1;
        // 跨板块同源时结论落在主板块上，检查记录要跟着结论走，不能挂到候选来的那个板块
        const owner = checkOf(finding.board);
        if (!owner.findingIds.includes(finding.id)) owner.findingIds.push(finding.id);
      }
      // 上游不再投递的旧结论（P3 已知取舍）也要进分析账：否则它们永远没有收益、排不进 ROI 榜，只能靠人一条条读
      await this.assessWaiting(startedAt, budget, checkOf);
      // 名额按分析账的 ROI 从高到低分配；可感知的已经在等人审核，不占名额
      const slots = this.deps.maxAutoFix ?? MAX_AUTO_FIX_PER_RUN;
      const ranked = requests
        .map((r) => ({ r, roi: r.finding.roi?.roi ?? r.finding.roi?.benefit ?? 0 }))
        .sort((a, b) => b.roi - a.roi || (b.r.finding.roi?.benefit ?? 0) - (a.r.finding.roi?.benefit ?? 0) || a.r.finding.id.localeCompare(b.r.finding.id));
      for (const [i, x] of ranked.entries()) {
        if (i >= slots) {
          roiTally(x.r.check).deferred++;
          this.store.setResult(x.r.finding, "awaiting-human", `${QUEUE_PREFIX}分析账 ROI ${x.roi} 排在第 ${i + 1} 位，今晚 ${slots} 个自动修复名额已用完，明晚接着排`);
          continue;
        }
        if (await this.launch(x.r.finding, x.r.plan, x.r.deploy, x.r.why)) fixesStarted++;
      }
      const finishedAt = this.now().toISOString();
      for (const c of checks.values()) {
        const findings = c.findingIds.map((id) => store.finding(id)).filter((f): f is Finding => !!f);
        const count = (r: Result) => findings.filter((f) => f.result === r).length;
        // 板块里所有还等着的结论（含往轮积压，不含已并入的同类子项）：一句话里既要说明这一轮，也要说明积压
        const backlog = store.state.findings.filter((f) => f.board === c.board && !f.parentId && (f.result === "awaiting-human" || f.result === "failed")).length;
        c.status = analysisNote ? "failed" : "ok"; c.finishedAt = finishedAt;
        // 口径：「新增待处理」是本轮真正要分析的，「已知重复」是被已有结论吸收的——
        // 不再把「这段时间出现 N 条报错」写成「检查了 N 条」，那会把旧账说成这一轮的工作量。
        const fresh = c.newItems ?? 0, absorbed = c.absorbed ?? 0;
        const r = c.roi;
        c.summary = [
          fresh || absorbed ? `本轮新增待处理 ${fresh + absorbed} 条：新建 ${fresh} 条结论${absorbed ? `，${absorbed} 条是已知同类（挂到已有结论）` : ""}` : "本轮没有新增待处理的报错",
          r && (r.judged || r.dropped || r.deferred) ? `分析账：看收益 ${r.judged} 条（新判 ${r.fresh}），值得做 ${r.worthDoing}，收益太小丢掉 ${r.dropped}${r.deferred ? `，排队等下一轮 ${r.deferred}` : ""}` : "",
          findings.length ? `结论结果：已修复 ${count("fixed")}，修复中 ${count("fixing") + count("evaluating")}，待人类审核 ${count("awaiting-human")}，不修复 ${count("no-fix")}，失败 ${count("failed")}` : "",
          c.scanned ? `这段时间该板块共出现 ${c.scanned} 条报错（含已知重复）` : "",
          backlog ? `已有 ${backlog} 条结论等你审核` : "",
          c.ignored ? `屏蔽 ${c.ignored} 条` : "", analysisNote
        ].filter(Boolean).join("；");
      }
      store.mutate((s) => {
        s.checks.push(...checks.values()); s.lastRunAt = startedAt.toISOString(); store.prune();
      });
      this.pendingCache = null; // 跑完了，待处理快照过期
      const merged = this.mergeClusters();
      if (merged.absorbed) this.deps.log?.(`自愈夜检：合并同类 ${merged.absorbed} 条（${merged.groups.map((g) => g.key).join("、")}）`);
      await this.reconcile();
      this.notifyRun(runId, checks, trigger);
      this.deps.log?.(`自愈夜检（${trigger}）：${[...checks.values()].map((c) => `${c.board} 新增${c.newItems ?? 0}/已知${c.absorbed ?? 0}`).join("，")}`);
      return { id: runId, status: "ok" };
    } catch (e) {
      const message = (e as Error).message;
      const finishedAt = this.now().toISOString();
      for (const c of checks.values()) { c.status = "failed"; c.finishedAt = finishedAt; c.summary = `夜检失败：${clip(message, 200)}`; }
      // 一行检查都没有（开跑就挂了）也要留一条，否则页面看不到这次失败
      if (!checks.size) checks.set("self-heal", { id: `${runId}-run`, runId, board: "self-heal", trigger, startedAt: startedAt.toISOString(), finishedAt, status: "failed", scanned: 0, ignored: 0, summary: `夜检失败：${clip(message, 200)}`, findingIds: [], costUsd: 0 });
      store.mutate((s) => { s.checks.push(...checks.values()); });
      this.pendingCache = null;
      this.deps.notify({ id: `self-heal:run:${runId}`, title: "自愈夜检失败", body: clip(message, 300) });
      this.deps.log?.(`自愈夜检失败：${message}`);
      return { id: runId, status: "failed", reason: message };
    }
  }

  /** 各板块「上次检查至今」覆盖的报错条数。 */
  private countScanned(sinceMs: number, checkOf: (board: BoardId) => Check): void {
    const from = beijingDateKey(sinceMs);
    for (const [date, day] of Object.entries(this.deps.errorStats.store.state.buckets)) {
      if (date < from) continue;
      for (const [key, b] of Object.entries(day)) if (b.last >= sinceMs) checkOf(boardOfFingerprint(key.split("\u0001")[1] ?? "")).scanned += b.n;
    }
    for (const f of this.deps.traceFindings()) if (Date.parse(f.lastSeen) >= sinceMs) checkOf(boardOfTrace(f.component, f.errorType, f.triage?.title)).scanned += f.occurrences;
  }

  /* ------------------------------ 单条结论的判定与处置 ------------------------------ */

  /**
   * 一条候选：先算分析账（收益 = 频次 × 单次损耗档），收益太小直接判不修，
   * 值得做的再判改动类别与投入，最后**不在这里开会话**——名额按 ROI 排序，统一在 nightly 里分配。
   */
  private async handle(item: IntakeItem, check: Check, now: Date, budget: RunBudget, rank: number, allowLaunch = true): Promise<{ finding: Finding; created: boolean; launch?: LaunchRequest; deferred?: boolean }> {
    const { store } = this.deps;
    const reused = store.reusable(item.board, item.key, now);
    if (reused) {
      store.touchImpact(reused, item.impact);
      // 簇键合并：同一现象的新指纹挂到已有结论上，不再另起一条
      if (store.addMembers(reused, item.members) && reused.analysis.length < 40) {
        reused.analysis.push(`又出现同类：${[...new Set(item.members ?? [])].join("、") || item.key}（簇键 ${item.key}）`);
      }
      // 老数据：启动失败当时记成了「等你审核」，没有失败次数。按失败补记一次，别让它永远等人。
      if (reused.result === "awaiting-human" && (reused.failedAttempts ?? 0) === 0 && reused.resultReason.startsWith("没能启动修复会话")) {
        reused.failedAttempts = 1;
        store.setResult(reused, "failed", reused.resultReason);
      }
      const queued = reused.result === "awaiting-human" && reused.resultReason.startsWith(QUEUE_PREFIX);
      const failed = reused.result === "failed";
      // 人明确说过「不修复」的不再自己翻案
      const humanDecided = reused.resultReason.startsWith("你决定不修复");
      // 修复中 / 评估中的不重新评估：否则 14 天前的老结论会在有会话跑着的时候被再开一个
      const inFlight = reused.result === "fixing" || reused.result === "evaluating";
      const stale = !humanDecided && !inFlight && roiStale(reused.roi, reused.impact, now);
      if (failed || queued || stale) {
        const attempts = reused.failedAttempts ?? 0;
        if (failed && attempts >= MAX_FAILED_ATTEMPTS) {
          store.setResult(reused, "awaiting-human", `之前已经失败 ${attempts} 次，不再自动重试`);
          store.mutate(() => undefined);
          return { finding: reused, created: false };
        }
        if (failed || queued) reused.analysis.push(`第 ${attempts + 1} 次尝试处理（上次：${clip(reused.resultReason, 80)}）`);
        if (stale) reused.analysis.push(failed || queued ? "重新算一次分析账" : "满 14 天或次数翻倍，重新看收益");
        store.setResult(reused, "evaluating", failed || queued ? `准备第 ${attempts + 1} 次处理` : "重新评估");
        const out = await this.dispose(reused, item, check, budget, rank, allowLaunch);
        store.mutate(() => undefined);
        return { finding: reused, created: false, ...out };
      }
      // 处理中 / 已分析过：只更新影响面和收益（频次变了要能排前一点），不重复花钱分析
      if (reused.roi) this.revalue(reused);
      store.mutate(() => undefined);
      return { finding: reused, created: false };
    }
    // 另一路来源已经覆盖这条根因：挂到那条结论下面，不另起一条
    if (item.coveredBy) {
      const covered = store.state.findings.find((f) => f.key === item.coveredBy);
      if (covered) {
        store.touchImpact(covered, item.impact);
        store.addTask(covered, { type: "notice", label: `另一来源也报了同一根因（${item.source}）` });
        store.setResult(covered, covered.result, covered.resultReason);
        return { finding: covered, created: false };
      }
    }
    const at = now.toISOString();
    const finding: Finding = {
      id: randomUUID().slice(0, 10), board: item.board, source: item.source, key: item.key, title: item.title,
      conclusion: item.reason, analysis: item.analysis, verdict: item.verdict, confidence: item.confidence, fixClass: "none",
      result: "no-fix", resultReason: "", tasks: [], history: [], createdAt: at, updatedAt: at, failedAttempts: 0,
      ...(item.plan.proposal.length || item.plan.acceptance.length ? { plan: item.plan } : {}),
      ...(item.members?.length ? { members: [...new Set(item.members)] } : {})
    };
    store.touchImpact(finding, item.impact);
    for (const ref of item.refs ?? []) store.addTask(finding, ref);
    const out = await this.dispose(finding, item, check, budget, rank, allowLaunch);
    store.mutate((s) => { s.findings.push(finding); });
    return { finding, created: true, ...out };
  }

  /**
   * 判定与处置（新建 / 重试 / 复评共用）。顺序按已经确认的口径：
   * 一、收益（频次 × 单次损耗档，已有分析账就复用）；二、收益太小 → 不修（可回收）；
   * 三、值得做 → 改动类别 → 投入档 → ROI；四、需要自动修的返回 launch 请求，由 nightly 按 ROI 排名分配名额。
   */
  private async dispose(finding: Finding, item: IntakeItem, check: Check, budget: RunBudget, rank: number, allowLaunch: boolean): Promise<{ launch?: LaunchRequest; deferred?: boolean }> {
    const { store } = this.deps;
    const tally = roiTally(check);
    // 一、收益
    if (roiStale(finding.roi, finding.impact, this.now())) {
      if (budget.analyses <= 0) {
        tally.deferred++;
        store.setResult(finding, "awaiting-human", `${QUEUE_PREFIX}按次数排在今晚第 ${rank} 位，没排上分析（每晚最多给 ${ROI_TOP_INPUT} 条新候选判收益），明晚接着排`);
        return { deferred: true };
      }
      budget.analyses--;
      const judged = await judgeLoss(this.deps.port, store.boardSettings(item.board), {
        title: finding.title, conclusion: finding.conclusion, analysis: finding.analysis, ...(finding.impact ? { impact: finding.impact } : {})
      }, this.now);
      check.costUsd = round6(check.costUsd + judged.costUsd);
      tally.judged++; tally.fresh++;
      if (!judged.ok) {
        // 判不出来不硬丢：照原判定继续，但把原因写进分析过程
        finding.analysis.push(`没能判收益（${clip(judged.error, 120)}），这条按原判定继续`);
      } else {
        const entry: RoiEntry = {
          lossTier: judged.value.lossTier, lossReason: judged.value.reason,
          occurrences: Math.max(1, finding.impact?.occurrences ?? 0), benefit: benefitOf(finding.impact, judged.value.lossTier),
          at: this.now().toISOString(), model: judged.model
        };
        finding.roi = entry;
        finding.analysis.push(`分析账：${roiText(entry)}（单次损耗${LOSS_LABEL[entry.lossTier]}：${entry.lossReason}）`);
      }
    } else {
      tally.judged++;
      if (finding.roi) this.revalue(finding);
    }
    // 二、收益太小：不修，但满 14 天或次数翻倍会自己回来。
    // 次数未知（用户上报这类）不按频次卡：没有频次就没法算收益，硬丢等于把线索丢了。
    const frequencyKnown = (finding.impact?.occurrences ?? 0) > 0;
    if (finding.roi && !frequencyKnown) finding.analysis.push("次数未知，收益按最少算（只参与排序，不因此判不值得做）");
    if (finding.roi && frequencyKnown && finding.roi.benefit < ROI_MIN_BENEFIT) {
      tally.dropped++;
      store.setResult(finding, "no-fix", `收益太小，不值得专门修：${roiText(finding.roi)}。满 14 天或次数翻倍会重新评估`);
      return {};
    }
    // 三、值得做：按 AI 的判定决定要不要出方案
    if (item.verdict === "skip") {
      store.setResult(finding, "no-fix", `AI 评估不需要修复：${clip(item.reason, 160)}`);
      return {};
    }
    if (item.verdict === "unsure" || item.confidence === "low") {
      store.setResult(finding, "awaiting-human", `AI 把握不足（${item.verdict === "unsure" ? "拿不准" : "把握低"}），交给你判断`);
      return {};
    }
    const cfg = store.boardSettings(item.board);
    const c = await classify(this.deps.port, cfg, item.plan, this.now);
    check.costUsd = round6(check.costUsd + c.costUsd);
    if (!c.ok) {
      store.setResult(finding, "awaiting-human", `没能判断改动类别（${clip(c.error, 120)}），交给你判断`);
      return {};
    }
    const v = c.value;
    finding.fixClass = v.perceptible ? "perceptible" : v.size;
    finding.analysis.push(`改动类别：${v.perceptible ? "涉及用户可感知的改动" : v.size === "small" ? "无感知小修" : "无感知大改"}（${v.reason}）${v.files.length ? `；预计涉及：${v.files.join("、")}` : ""}`);
    // 投入档：由改动面推，和收益一起算成 ROI
    const cost = costTierOf(v);
    this.setCost(finding, cost.costTier, cost.reason);
    tally.worthDoing++;
    if (v.perceptible) {
      store.setResult(finding, "awaiting-human", "涉及用户可感知的功能改动，方案已准备好，请审核");
      return {};
    }
    if (!boardById(item.board)?.autoFix) {
      store.setResult(finding, "awaiting-human", "这个板块不参与自动修复");
      return {};
    }
    if ((finding.failedAttempts ?? 0) >= MAX_FAILED_ATTEMPTS) {
      store.setResult(finding, "awaiting-human", `之前已经失败 ${finding.failedAttempts} 次，不再自动重试`);
      return {};
    }
    if (v.size === "small") {
      if (!allowLaunch) {
        store.setResult(finding, "awaiting-human", "需要开一个修复会话，这一轮不自动开（迁移 / 手动安排），交给你");
        return {};
      }
      return { launch: { finding, plan: item.plan, deploy: true, why: "小修，直接安排修复", check } };
    }
    store.setResult(finding, "evaluating", "改动较大，正在请多个模型分别评估风险和收益");
    const verdict = await evaluateRisk(this.deps.port, item.plan, this.now);
    check.costUsd = round6(check.costUsd + verdict.costUsd);
    store.addTask(finding, { type: "evaluation", label: verdict.go ? "多模型评估：风险收益合适" : "多模型评估：不建议直接做" });
    finding.analysis.push(`多模型风险收益评估：\n${verdict.summary}`);
    if (!verdict.go) {
      store.setResult(finding, "awaiting-human", `多模型评估认为风险收益不合适（或评估不完整），交给你决定：${clip(verdict.summary, 200)}`);
      return {};
    }
    if (!allowLaunch) {
      store.setResult(finding, "awaiting-human", "大改评估通过，这一轮不自动开修复会话（迁移 / 手动安排），交给你");
      return {};
    }
    return { launch: { finding, plan: item.plan, deploy: false, why: "大改，多模型评估通过后执行（修完等你确认部署）", check } };
  }

  /**
   * 等待中的结论（待审 / 失败）也补一次分析账：这类结论上游可能不再投递（P3），没有收益就没法排 ROI，人只能一条条读。
   * 顺手从链路数据补影响面（老结论大多没有次数）；收益太小的直接判不修（同一个「丢掉」口径）。
   */
  private async assessWaiting(now: Date, budget: RunBudget, checkOf: (board: BoardId) => Check): Promise<void> {
    const { store } = this.deps;
    const trace = this.deps.traceFindings();
    const waiting = store.state.findings
      .filter((f) => !f.parentId && (f.result === "awaiting-human" || f.result === "failed")
        && !f.resultReason.startsWith(QUEUE_PREFIX) && roiStale(f.roi, f.impact, now))
      .sort((a, b) => (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0));
    for (const f of waiting) {
      if (budget.analyses <= 0) return;
      if (!f.impact) {
        // 老结论没有影响面：用链路里同名指纹的次数补上（补完整条结论才排得动）
        const keys = [f.key, ...(f.members ?? [])];
        const hits = trace.filter((t) => keys.includes(t.fingerprint));
        if (hits.length) {
          const seen = hits.map((t) => t.lastSeen).sort();
          store.touchImpact(f, { occurrences: hits.reduce((n, t) => n + t.occurrences, 0), firstSeen: seen[0]!, lastSeen: seen.at(-1)! });
          f.analysis.push(`影响面从链路数据补齐：${hits.length} 个指纹共 ${hits.reduce((n, t) => n + t.occurrences, 0)} 次`);
        }
      }
      const check = checkOf(f.board);
      const tally = roiTally(check);
      budget.analyses--;
      const judged = await judgeLoss(this.deps.port, store.boardSettings(f.board), { title: f.title, conclusion: f.conclusion, analysis: f.analysis, ...(f.impact ? { impact: f.impact } : {}) }, this.now);
      check.costUsd = round6(check.costUsd + judged.costUsd);
      tally.judged++; tally.fresh++;
      if (!judged.ok) { f.analysis.push(`没能判收益（${clip(judged.error, 120)}）`); continue; }
      const entry: RoiEntry = {
        lossTier: judged.value.lossTier, lossReason: judged.value.reason,
        occurrences: Math.max(1, f.impact?.occurrences ?? 0), benefit: benefitOf(f.impact, judged.value.lossTier),
        at: this.now().toISOString(), model: judged.model
      };
      f.roi = entry;
      f.analysis.push(`分析账（等待中的结论也补算）：${roiText(entry)}（单次损耗${LOSS_LABEL[entry.lossTier]}：${entry.lossReason}）`);
      if ((f.impact?.occurrences ?? 0) > 0 && entry.benefit < ROI_MIN_BENEFIT) {
        tally.dropped++;
        store.setResult(f, "no-fix", `收益太小，不值得专门修：${roiText(entry)}。满 14 天或次数翻倍会重新评估`);
      }
    }
    if (waiting.length) store.mutate(() => undefined);
  }

  /**
   * 跨板块同源归并（候选级）：同一次窗口里的传输层报错，不论哪个板块、哪种类型，合成一条候选。
   * 只并「有首末次时间 + 传输层类型」的候选；其余候选原样返回。
   */
  private mergeIncidentItems(items: IntakeItem[]): IntakeItem[] {
    const clusters = incidentClusters(items, (i) => ({
      board: i.board, type: transportTypeOfKey(i.key),
      ...(i.impact?.firstSeen ? { start: Date.parse(i.impact.firstSeen) } : {}),
      ...(i.impact?.lastSeen ? { end: Date.parse(i.impact.lastSeen) } : {})
    }));
    const used = new Set<IntakeItem>();
    const merged: IntakeItem[] = [];
    for (const c of clusters) {
      // 一个板块、一种类型的不算跨源（那是原来的簇键该管的）
      if (c.items.length < 2) continue;
      const boards = new Set(c.items.map((i) => i.board));
      const types = new Set(c.items.map((i) => transportTypeOfKey(i.key)));
      if (boards.size < 2 && types.size < 2) continue;
      c.items.forEach((i) => used.add(i));
      merged.push(this.incidentItem(c.items, c.at));
    }
    return [...items.filter((i) => !used.has(i)), ...merged];
  }

  private incidentItem(items: IntakeItem[], atMs: number): IntakeItem {
    const base = [...items].sort((a, b) => (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0))[0]!;
    const types = [...new Set(items.map((i) => transportTypeOfKey(i.key)).filter((t): t is NonNullable<typeof t> => !!t))];
    const byBoard = new Map<BoardId, number>();
    for (const i of items) byBoard.set(i.board, (byBoard.get(i.board) ?? 0) + (i.impact?.occurrences ?? 0));
    const title = incidentTitle(new Set(items.map((i) => i.board)).size, types.length, items.length);
    const impacts = items.map((i) => i.impact).filter((x): x is NonNullable<typeof x> => !!x);
    const first = impacts.map((x) => x.firstSeen).filter((x): x is string => !!x).sort()[0];
    const last = impacts.map((x) => x.lastSeen).filter((x): x is string => !!x).sort().at(-1);
    const when = new Date(atMs).toISOString().slice(5, 16).replace("T", " ");
    return {
      ...base,
      key: incidentKey(atMs),
      members: [...new Set(items.flatMap((i) => [i.key, ...(i.members ?? [])]))].slice(0, 200),
      title,
      impact: {
        occurrences: impacts.reduce((n, x) => n + x.occurrences, 0),
        ...(first ? { firstSeen: first } : {}), ...(last ? { lastSeen: last } : {})
      },
      reason: `${when} 前后 ${[...byBoard.keys()].map((b) => boardById(b)?.name ?? b).join("、")} 同时出现 ${types.join("、")}：一次部署切换就能同时解释这些报错`,
      plan: { ...base.plan, title },
      analysis: [
        `跨板块同源：一次窗口里 ${[...byBoard.entries()].map(([b, n]) => `${boardById(b)?.name ?? b} ${n} 次`).join("，")}；类型 ${types.join("、")}`,
        ...items.flatMap((i) => i.analysis.slice(0, 2).map((line) => `（${boardById(i.board)?.name ?? i.board}）${line}`)).slice(0, 8)
      ],
      ...(items.some((i) => i.refs?.length) ? { refs: [...new Map(items.flatMap((i) => i.refs ?? []).map((r) => [`${r.type}:${r.label}`, r])).values()] } : {})
    };
  }

  /** 频次变了：收益和 ROI 跟着重算（损耗档不重问模型，省一倍钱）。 */
  private revalue(f: Finding): void {
    if (!f.roi) return;
    const occurrences = Math.max(1, f.impact?.occurrences ?? 0);
    const benefit = occurrences * f.roi.lossTier;
    if (f.roi.occurrences === occurrences && f.roi.benefit === benefit) return;
    f.roi = { ...f.roi, occurrences, benefit, ...(f.roi.costTier !== undefined ? { roi: roiOf(benefit, f.roi.costTier) } : {}) };
  }

  private setCost(f: Finding, costTier: CostTier, costReason: string): void {
    if (!f.roi) return;
    f.roi = { ...f.roi, costTier, costReason, roi: roiOf(f.roi.benefit, costTier) };
    f.analysis.push(`分析账：${roiText(f.roi)}`);
  }

  /**
   * 开修复会话。启动失败记为「处理失败」（不是「等你审核」）：这样它会进入失败计数，
   * 下一轮夜检按上限重试，超过上限才真正交给人；否则一条启动失败就悄悄变成一个人工待办。
   */
  private async launch(finding: Finding, plan: Plan, deploy: boolean, why: string): Promise<boolean> {
    try {
      const { sessionId } = await this.deps.launchFix({ findingId: finding.id, board: finding.board, title: `自愈：${clip(plan.title, 30)}`, prompt: fixPrompt(finding, plan, deploy) });
      this.store.addTask(finding, { type: "session", label: deploy ? "修复会话（修完自动部署）" : "修复会话（修完等你确认部署）", ref: sessionId, href: `#/rt/${sessionId}`, status: "running" });
      this.store.setResult(finding, "fixing", `${why}；修复会话已开始`);
      finding.analysis.push(deploy ? "处置：无感知小修，自动开修复会话，通过门禁后自动部署。" : "处置：多模型评估通过，自动开修复会话，修完不自动部署，等你确认。");
      return true;
    } catch (e) {
      finding.failedAttempts = (finding.failedAttempts ?? 0) + 1;
      this.store.setResult(finding, "failed", `没能启动修复会话（第 ${finding.failedAttempts} 次）：${clip((e as Error).message, 160)}`);
      return false;
    }
  }

  /* ------------------------------ 对账 ------------------------------ */

  /** 修复中的结论：看会话结束了没有、结果如何。人的决定全在自愈里，不再跟待办对账。 */
  async reconcile(): Promise<number> {
    const { store } = this.deps;
    store.refresh();
    let changed = 0;
    const now = this.now();
    for (const f of store.state.findings) {
      if (f.result === "fixing") changed += this.reconcileFixing(f, now) ? 1 : 0;
      // 人批准后修完提交、又在会话里部署上线了：不能一直停在「等你确认部署」
      else if (f.result === "awaiting-human") changed += this.reconcileDeployed(f) ? 1 : 0;
    }
    if (changed) store.mutate(() => undefined);
    return changed;
  }

  /** 「修完等你确认部署」的结论：人去会话里部署、合进 main 之后，自动收尾成「已修复」。 */
  private reconcileDeployed(f: Finding): boolean {
    if (!f.resultReason.includes("等你确认部署")) return false;
    const task = [...f.tasks].reverse().find((t) => t.type === "session");
    if (!task?.ref || task.status !== "done" || task.label.includes("自动部署")) return false;
    const out = this.deps.inspectSession(task.ref);
    if (!out || out.active || !out.head || !out.merged) return false;
    this.store.addTask(f, { type: "commit", label: `提交 ${out.head.slice(0, 7)}（已合入 main，已上线）`, ref: out.head });
    this.store.setResult(f, "fixed", "修复已合入 main 并上线（部署后自动核对）");
    this.publishResult(f);
    return true;
  }

  private reconcileFixing(f: Finding, now: Date): boolean {
    const task = [...f.tasks].reverse().find((t) => t.type === "session");
    const out = task?.ref ? this.deps.inspectSession(task.ref) : undefined;
    const deploy = !!task?.label.includes("自动部署");
    const fail = (reason: string) => { f.failedAttempts = (f.failedAttempts ?? 0) + 1; this.store.setResult(f, "failed", reason); if (task) task.status = "failed"; this.publishResult(f); return true; };
    if (!out) return fail("修复会话已经不存在");
    if (out.active) {
      if (now.getTime() - Date.parse(task!.at) > FIX_TIMEOUT_MS) return fail("修复会话超过 6 小时还没有结果");
      return false;
    }
    if (task) task.status = "done";
    if (out.lastTurn === "failed") return fail("修复会话最后一轮失败");
    f.failedAttempts = 0; // 这一轮有结果了（下面几种都是终态）：失败计数归零
    if (out.gone) { this.store.setResult(f, "awaiting-human", "修复会话已归档，无法核实结果，请查看会话"); this.publishResult(f); return true; }
    if (out.commits && out.merged) {
      if (out.head) this.store.addTask(f, { type: "commit", label: `提交 ${out.head.slice(0, 7)}（已合入 main）`, ref: out.head });
      this.store.setResult(f, "fixed", "修复已提交并合入 main");
    } else if (out.commits) {
      if (out.head) this.store.addTask(f, { type: "commit", label: `提交 ${out.head.slice(0, 7)}（未合入 main）`, ref: out.head });
      this.store.setResult(f, "awaiting-human", deploy ? "修复已提交，但没有成功上线，请看会话里的部署结果" : "修复已完成并提交，等你确认部署");
    } else if (out.lastTurn === "cancelled") {
      this.store.setResult(f, "awaiting-human", "修复会话被中止，没有提交，请查看会话");
    } else {
      this.store.setResult(f, "no-fix", "修复会话核实后判断不需要改动（没有提交）");
    }
    this.publishResult(f);
    return true;
  }

  /* ------------------------------ 人的决定 ------------------------------ */

  /** 待人类审核的结论：批准（开修复会话，修完等确认部署）或不修复。 */
  async decide(findingId: string, decision: "approve" | "reject"): Promise<Finding> {
    const f = this.store.finding(findingId);
    if (!f) throw new SelfHealError("没有这条结论", "FINDING_NOT_FOUND", 404);
    if (f.parentId) throw new SelfHealError("这条已并入同类结论，请在那条上一起决定", "FINDING_ABSORBED", 409);
    if (f.result !== "awaiting-human" && f.result !== "failed") throw new SelfHealError("这条结论已经在处理或已有结果，不需要再决定", "FINDING_NOT_PENDING", 409);
    if (decision === "reject") {
      this.store.setResult(f, "no-fix", "你决定不修复");
      this.store.mutate(() => undefined);
      return f;
    }
    const plan = this.planOf(f);
    f.failedAttempts = 0; // 人明确要再试一次：不受自动重试上限约束
    this.store.addTask(f, { type: "notice", label: "你批准修复" });
    if (!await this.launch(f, plan, false, "你批准修复")) { this.store.mutate(() => undefined); throw new SelfHealError(f.resultReason, "LAUNCH_FAILED", 502); }
    this.store.mutate(() => undefined);
    return f;
  }

  /** 从结论里还原方案（人批准时用）：分析过程里存的是文字，这里优先取错误统计 / 链路分诊里的原始结构。
   * 簇键合并的结论用最近一次出现的原始指纹去查（members 里存着被并进来的那些指纹）。 */
  private planOf(f: Finding): Plan {
    // 方案在创建时就落库了：cache / flaky / 用户上报这类回不到上游去捞，以前这里会退化成空方案
    if (f.plan?.proposal.length || f.plan?.acceptance.length) return f.plan;
    const a = f.source === "stats" ? this.deps.errorStats.store.state.assessments[f.key] : undefined;
    if (a) return { title: a.title, rootCause: a.rootCause, impact: a.impact, proposal: a.proposal, benefit: a.benefit, cost: a.cost, risk: a.risk, acceptance: a.acceptance };
    const keys = f.members?.length ? f.members : [f.key];
    const t = this.deps.traceFindings()
      .filter((x) => keys.includes(x.fingerprint) && x.triage)
      .sort((x, y) => y.lastSeen.localeCompare(x.lastSeen))[0]?.triage;
    if (t) return { title: t.title, rootCause: t.likelyCause, impact: t.impact, proposal: t.solution, benefit: t.benefit, cost: "未评估", risk: t.risk, acceptance: t.acceptance };
    return { title: f.title, rootCause: f.conclusion, impact: "", proposal: [], benefit: "", cost: "", risk: "", acceptance: [] };
  }

  /* ------------------------------ 合并同类结论 ------------------------------ */

  /**
   * 把同一根因被指纹拆开的待审结论合并成一条（方案 C）：一组只留一条等人决定，其余沉为子项，
   * 不再单独计入待处理、也不能单独决定。判定条件与簇键（cluster.ts）一致：只并「读取超时 / 网络断开 / 接口 5xx」
   * 这类传输层报错，其余报错本来就不是同一根因，不合并。
   */
  /** 子项的子项：挂在「已经被并走」的条目下面的那些，重新挂到真正的主条目上（页面上才看得到）。 */
  private adoptOrphans(): number {
    const { store } = this.deps;
    const byId = new Map(store.state.findings.map((f) => [f.id, f]));
    let moved = 0;
    for (const f of store.state.findings) {
      if (!f.parentId) continue;
      let parent = byId.get(f.parentId), hops = 0;
      while (parent?.parentId && hops++ < 8) parent = byId.get(parent.parentId);
      if (parent && parent.id !== f.parentId) { f.parentId = parent.id; moved++; }
    }
    return moved;
  }

  mergeClusters(opts: { board?: BoardId } = {}): MergeSummary {
    const { store } = this.deps;
    store.refresh();
    // 以前几轮并出来的旧账里可能有子项挂在子项下面（并的时候还没收养），顺手扶正
    if (this.adoptOrphans()) store.save();
    const typeOf = new Map<string, string | undefined>();
    for (const t of this.deps.traceFindings()) typeOf.set(t.fingerprint, t.errorType);
    const groups = new Map<string, Finding[]>();
    for (const f of store.state.findings) {
      if (f.parentId || (f.result !== "awaiting-human" && f.result !== "failed")) continue;
      if (opts.board && f.board !== opts.board) continue;
      const direct = transportTypeOfKey(f.key);
      const key = direct ? f.key : transportClusterKey((f.members ?? [f.key]).map((m) => typeOf.get(m)).find(Boolean));
      if (!key) continue;
      const id = `${f.board}\u0001${key}`;
      groups.set(id, [...(groups.get(id) ?? []), f]);
    }
    const summary: MergeSummary = { groups: [], absorbed: 0 };
    const at = this.now().toISOString();
    // 合并后频次变了：收益 = 频次 × 损耗档，沿用原来判的损耗档重算，别出现「标题说 19 次、账上按 11 次算」
    const refreshBenefit = (root: Finding, total: number) => {
      const ris = root.roi;
      if (!ris || total <= 0 || ris.occurrences === total) return;
      const benefit = Math.max(1, total) * ris.lossTier;
      root.roi = { ...ris, occurrences: total, benefit, ...(ris.costTier !== undefined ? { roi: roiOf(benefit, ris.costTier) } : {}) };
    };
    // 第二遍：跨板块同源（一次部署窗口里的传输层报错）按时间窗再聚一层，不限板块、不限类型
    const windowOf = new Map<string, number>();
    for (const t of this.deps.traceFindings()) windowOf.set(t.fingerprint, Date.parse(t.lastSeen));
    const waiting = store.state.findings.filter((f) => !f.parentId && (f.result === "awaiting-human" || f.result === "failed")
      && (!opts.board || f.board === opts.board));
    // 只有传输层结论参与跨板块同源：它们是「一次部署切换打在所有页面上」的产物
    const span = (f: Finding) => {
      const keys = [f.key, ...(f.members ?? [])];
      const types = keys.map((k) => transportTypeOfKey(k) ?? typeOf.get(k)).filter((t): t is string => !!t && isTransportType(t));
      const lastAt = keys.map((k) => windowOf.get(k)).filter((n): n is number => typeof n === "number" && Number.isFinite(n));
      const impactLast = f.impact?.lastSeen ? Date.parse(f.impact.lastSeen) : NaN;
      const end = [...lastAt, impactLast].filter((n) => Number.isFinite(n));
      const impactFirst = f.impact?.firstSeen ? Date.parse(f.impact.firstSeen) : NaN;
      return {
        board: f.board, type: isIncidentKey(f.key) ? types[0] : types[0],
        // 没有首见时间就拿最近出现的时间当窗口点（同一批报错都在最近一次部署之后）
        ...(Number.isFinite(impactFirst) ? { start: impactFirst } : end.length ? { start: Math.min(...end) } : {}),
        ...(end.length ? { end: Math.max(...end) } : {})
      };
    };
    for (const c of incidentClusters(waiting, span)) {
      const list = c.items.filter((f) => !f.parentId);
      if (list.length < 2) continue;
      const boards = new Set(list.map((f) => f.board));
      if (boards.size < 2) continue;
      const root = [...list].sort((a, b) => (b.members?.length ?? 0) - (a.members?.length ?? 0) || b.updatedAt.localeCompare(a.updatedAt))[0]!;
      const others = list.filter((f) => f.id !== root.id);
      const types = [...new Set(list.map((f) => transportTypeOfKey(f.key)).filter(Boolean))];
      root.key = incidentKey(c.at);
      root.members = [...new Set([...list.flatMap((f) => (f.members?.length ? f.members : [f.key])), ...types.map((t) => `cluster:v1|transport|${t}`)])].slice(0, 200);
      root.title = incidentTitle(boards.size, types.length, list.length);
      root.analysis.push(`跨板块同源 ${others.length} 条已并入（${[...boards].join("、")}）：${others.map((f) => `${f.board}·${f.title}`).join("；")}`);
      root.history.push({ at, result: root.result, reason: `跨板块同源 ${others.length} 条已并入这条` });
      root.updatedAt = at;
      refreshBenefit(root, list.reduce((n, f) => n + (f.impact?.occurrences ?? 0), 0));
      for (const f of others) {
        f.parentId = root.id;
        // 它自己原来并着别的条目：一并挂到新的主条目下，否则那些条目挂在「子项」下面，页面上就成了孤儿
        for (const g of store.state.findings) if (g.parentId === f.id) g.parentId = root.id;
        store.setResult(f, "no-fix", `已并入同一次事故的结论「${root.title}」，在那边一起决定`);
      }
      summary.groups.push({ board: root.board, key: root.key, title: root.title, rootId: root.id, count: list.length });
      summary.absorbed += others.length;
    }
    for (const [id, list] of groups) {
      if (list.length < 2) continue;
      const key = id.slice(id.indexOf("\u0001") + 1);
      // 已经是簇键的那条优先当主条目，其次成员最多的，再次最近的
      const rank = (f: Finding) => (transportTypeOfKey(f.key) === key ? 1000 + (f.members?.length ?? 0) : (f.members?.length ?? 0));
      const root = [...list].sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt))[0]!;
      const others = list.filter((f) => f.id !== root.id);
      // 主条目自己的原始指纹也要留着（它原本是按指纹一条的）
      const own = root.members?.length ? root.members : [root.key];
      root.key = key;
      root.members = [...new Set([...own, ...others.flatMap((f) => (f.members?.length ? f.members : [f.key]))])].slice(0, 200);
      root.title = clusterTitle(root.title, list.length);
      root.analysis.push(`合并同类 ${others.length} 条（簇键 ${key}）：${others.map((f) => f.title).join("；")}`);
      root.history.push({ at, result: root.result, reason: `同类 ${others.length} 条已并入这条` });
      root.updatedAt = at;
      for (const f of others) {
        f.parentId = root.id;
        store.setResult(f, "no-fix", `已并入同类结论「${root.title}」，在那边一起决定`);
      }
      summary.groups.push({ board: root.board, key, title: root.title, rootId: root.id, count: list.length });
      summary.absorbed += others.length;
    }
    // 第三遍：领域归并——「拿不准」的那批按同一用户现象收成一张卡（传输层的事故簇键管不到它们）
    const typeOfKey = new Map<string, string | undefined>(typeOf);
    const domainText = (f: Finding) => [f.title, f.conclusion, ...(f.members ?? []).map((m) => this.deps.traceFindings().find((t) => t.fingerprint === m)?.summary ?? "")].join("\n");
    const byDomain = new Map<DomainId, Finding[]>();
    for (const f of store.state.findings) {
      if (f.parentId || (f.result !== "awaiting-human" && f.result !== "failed")) continue;
      if (opts.board && f.board !== opts.board) continue;
      const errType = [f.key, ...(f.members ?? [])].map((k) => typeOfKey.get(k)).find(Boolean);
      const domain = domainOf({ ...(errType ? { errorType: errType } : {}), title: f.title, text: domainText(f) });
      if (!domain) continue;
      byDomain.set(domain, [...(byDomain.get(domain) ?? []), f]);
    }
    for (const [domain, list] of byDomain) {
      if (list.length < 2) continue;
      // 主条目：已经有方案（可感知的）优先，其次成员多的、影响大的，最后最近的
      const rank = (f: Finding) => (f.plan?.proposal.length ? 1000 : 0) + (f.members?.length ?? 0) * 10 + Math.min(99, f.impact?.occurrences ?? 0) / 100;
      const sorted = [...list].sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt));
      const root = sorted[0]!;
      const others = sorted.slice(1);
      const total = list.reduce((n, f) => n + (f.impact?.occurrences ?? 0), 0);
      root.members = [...new Set([...list.flatMap((f) => (f.members?.length ? f.members : [f.key])), ...sorted.map((f) => f.key)])].slice(0, 200);
      if (!root.plan?.proposal.length) root.title = domainTitle(domain, list.length, total);
      root.analysis.push(`领域归并（${DOMAIN_LABEL[domain]}）${others.length} 条：${others.map((f) => `${f.board}·${f.title}`).join("；")}`);
      root.history.push({ at, result: root.result, reason: `同领域 ${others.length} 条已并入这条，一起决定` });
      root.updatedAt = at;
      refreshBenefit(root, total);
      for (const f of others) {
        f.parentId = root.id;
        for (const g of store.state.findings) if (g.parentId === f.id) g.parentId = root.id;
        store.setResult(f, "no-fix", `已并入同领域结论「${root.title}」，在那边一起决定`);
      }
      summary.groups.push({ board: root.board, key: `domain:${domain}`, title: root.title, rootId: root.id, count: list.length });
      summary.absorbed += others.length;
    }
    if (summary.groups.length) store.mutate(() => undefined);
    return summary;
  }

  /* ------------------------------ 通知 ------------------------------ */

  private publishResult(f: Finding): void {
    const board = boardById(f.board)?.name ?? f.board;
    this.deps.notify({ id: `self-heal:${f.id}:${f.result}`, title: `自愈 · ${board} · ${RESULT_LABEL[f.result]}`, body: `${f.title}\n${f.resultReason}` });
  }

  private notifyRun(runId: string, checks: Map<BoardId, Check>, trigger: RunTrigger): void {
    const findings = [...checks.values()].flatMap((c) => c.findingIds).map((id) => this.store.finding(id)).filter((f): f is Finding => !!f);
    const need = findings.filter((f) => f.result === "awaiting-human");
    const backlog = this.store.state.findings.filter((f) => !f.parentId && f.result === "awaiting-human").length;
    const fresh = [...checks.values()].reduce((n, c) => n + (c.newItems ?? 0), 0);
    const absorbed = [...checks.values()].reduce((n, c) => n + (c.absorbed ?? 0), 0);
    this.deps.notify({
      id: `self-heal:run:${runId}`, title: need.length ? `自愈夜检完成，${need.length} 条需要你审核` : "自愈夜检完成",
      body: `${trigger === "manual" ? "手动" : "夜间"}这一轮：新增待处理 ${fresh + absorbed} 条（新建 ${fresh} 条结论${absorbed ? `，${absorbed} 条已知同类已挂到已有结论` : ""}）；已修复 ${findings.filter((f) => f.result === "fixed").length}，修复中 ${findings.filter((f) => f.result === "fixing").length}，待人类审核 ${need.length}${backlog > need.length ? `（累计 ${backlog} 条）` : ""}。${need.length ? `\n待审核：${need.slice(0, 5).map((f) => f.title).join("；")}` : ""}`
    });
    for (const f of need) this.publishResult(f);
  }

  /* ------------------------------ 给页面 ------------------------------ */

  overview(): Record<string, unknown> {
    const now = this.now();
    const summaries = this.store.boardSummaries();
    this.store.refresh();
    return {
      running: this.running !== null, stalled: !!(this.inflight && !this.running),
      scheduleHour: SCHEDULE_HOUR, scheduleMinute: SCHEDULE_MINUTE, nextRunAt: nextBeijingRunAt(now, SCHEDULE_HOUR, SCHEDULE_MINUTE).toISOString(),
      /** 今天该跑的那次（北京时间 03:00）：过了还没跑就拿它判断补跑 */
      todayDueAt: beijingRunToday(now, SCHEDULE_HOUR, SCHEDULE_MINUTE).toISOString(),
      maxAutoFixPerRun: this.deps.maxAutoFix ?? MAX_AUTO_FIX_PER_RUN, lastRunAt: this.store.state.lastRunAt ?? null,
      /** 最近一次「跑 / 不跑」的判定（页面显示“现在有没有要分析的”） */
      pending: this.store.state.lastPending ?? null,
      /** 最近一次没跑的原因（不发通知，但页面要说清） */
      lastSkip: this.store.lastSkip() ?? null,
      backlog: this.store.state.findings.filter((f) => !f.parentId && (f.result === "awaiting-human" || f.result === "failed")).length,
      migratedAt: this.store.state.migratedAt ?? null,
      boards: BOARDS.map((b) => {
        const s = summaries.find((x) => x.board === b.id)!;
        return { ...b, settings: this.store.state.settings.boards[b.id] ?? {}, lastCheck: s.lastCheck ?? null, open: s.open, total: s.total };
      })
    };
  }

  boardDetail(id: BoardId, limit = 30): Record<string, unknown> {
    this.store.refresh();
    const def = boardById(id)!;
    const checks = this.store.state.checks.filter((c) => c.board === id).slice(-limit).reverse();
    const findings = new Map(this.store.state.findings.map((f) => [f.id, f]));
    const children = new Map<string, Finding[]>();
    for (const f of this.store.state.findings) if (f.parentId) children.set(f.parentId, [...(children.get(f.parentId) ?? []), f]);
    const flaky = this.deps.flaky;
    return {
      board: def, settings: this.store.state.settings.boards[id] ?? {}, ignore: this.store.state.settings.ignore.filter((r) => r.board === id),
      // 已并入的同类结论只作为子项挂在主条目下，不再单独列一遍
      checks: checks.map((c) => ({
        ...c,
        // 待处理的按分析账 ROI 从高到低排（人先看性价比高的那条），其余按最近更新
        findings: c.findingIds.map((fid) => findings.get(fid)).filter((f): f is Finding => !!f && !f.parentId)
          .sort((a, b) => rankWaiting(b) - rankWaiting(a) || (b.roi?.roi ?? -1) - (a.roi?.roi ?? -1) || b.updatedAt.localeCompare(a.updatedAt))
          .map((f) => ({ ...f, children: (children.get(f.id) ?? []).map((x) => ({ id: x.id, title: x.title, key: x.key, result: x.result, updatedAt: x.updatedAt })) }))
      })),
      // 门禁自动隔离：只读状态块（同一文件反复被隔离才有结论，见 flakyRules）
      ...(flaky && id === "ci-deploy" ? { flaky: flaky().status } : {})
    };
  }

  /* ------------------------------ 迁移旧的 debug 待办 ------------------------------ */

  /** 一次性迁移入口：读旧数据 → 转结论 → 删旧待办（先备份 JSON）。已迁移过就拒绝重复执行。 */
  async migrateDebug(): Promise<{ findings: number; deleted: number; backup: string[]; merged: MergeSummary }> {
    if (this.store.state.migratedAt) throw new SelfHealError("已经迁移过了，不需要重复执行", "MIGRATION_DONE", 409);
    const legacy = await this.deps.legacyDebug?.();
    if (!legacy) throw new SelfHealError("没有接上旧待办的读取", "MIGRATION_OFF", 404);
    return this.migrateDebugNotes(legacy);
  }


  /**
   * 一次性迁移：把旧「平台 / debug」待办里还有用的线索变成自愈结论，然后删掉那些待办。
   * 只迁「值得修 / 建议修复 / 拿不准」的，已处理或已判不修的跳过；迁移不自动开修复会话，全部交给人。
   */
  async migrateDebugNotes(legacy: { stats: LegacyStat[]; findings: LegacyFinding[]; cache: LegacyCacheAlert[]; noteIds: string[] }): Promise<{ findings: number; deleted: number; backup: string[]; merged: MergeSummary }> {
    if (this.store.state.migratedAt) throw new SelfHealError("已经迁移过了，不需要重复执行", "MIGRATION_DONE", 409);
    const backup = (["notes", "note-categories", "error-stats-state", "diagnostics-findings", "cache-alerts-index"] as const)
      .map((n) => this.deps.backup?.(n)).filter((p): p is string => !!p);
    const now = this.now();
    const items: IntakeItem[] = [];
    for (const s of legacy.stats) {
      const a = s.assessment;
      if (!a || a.verdict === "skip") continue;
      items.push(statsItem(s.fingerprint, a, s.rule));
    }
    for (const f of legacy.findings) {
      if (!f.triage || !["fix_proposed", "uncertain", "triage_failed"].includes(f.status)) continue;
      const t = f.triage;
      items.push({
        board: boardOfTrace(f.component, f.errorType, t.title), source: "trace", key: f.fingerprint,
        title: t.title.slice(0, 60), verdict: t.verdict === "fix" ? (t.confidence === "low" ? "unsure" : "do") : t.verdict === "no_fix" ? "skip" : "unsure",
        confidence: t.confidence, reason: t.likelyCause,
        plan: { title: t.title, rootCause: t.likelyCause, impact: t.impact, proposal: t.solution, benefit: t.benefit, cost: "未评估", risk: t.risk, acceptance: t.acceptance },
        analysis: [`链路指纹：${f.fingerprint}`, `现象：${t.symptom}`, `可能原因：${t.likelyCause}`, `影响：${t.impact}`, ...(t.solution.length ? [`方案：${t.solution.join("；")}`] : []), ...(f.firstSeen ? [`最近 7 天 ${f.occurrences} 次 / ${f.sessions} 个浏览会话`] : []), "来源：从旧的「平台 / debug」待办迁入"]
      });
    }
    for (const c of legacy.cache) {
      items.push({
        board: "runtime", source: "cache", key: `cache:${c.dedupKey}`, title: c.title, verdict: "do", confidence: "high", reason: c.reason,
        plan: { title: c.title, rootCause: c.reason, impact: "上下文缓存命中率下降，同样的对话更贵更慢", proposal: [], benefit: "恢复缓存命中率", cost: "未评估", risk: "", acceptance: [] },
        analysis: [...c.analysis, "来源：从旧的「平台 / debug」待办迁入"]
      });
    }
    const byBoard = new Map<BoardId, Check>();
    const created: Finding[] = [];
    for (const item of items) {
      if (this.store.reusable(item.board, item.key, now)) continue;
      const check = byBoard.get(item.board) ?? {
        id: `migrate-${item.board}`, runId: "migrate", board: item.board, trigger: "manual" as const, startedAt: now.toISOString(),
        status: "running" as const, scanned: 0, ignored: 0, summary: "", findingIds: [], costUsd: 0
      };
      byBoard.set(item.board, check);
      const { finding } = await this.handle(item, check, now, { analyses: ROI_TOP_INPUT }, 0, false);
      if (!check.findingIds.includes(finding.id)) check.findingIds.push(finding.id);
      created.push(finding);
    }
    const finishedAt = now.toISOString();
    for (const c of byBoard.values()) {
      c.status = "ok"; c.finishedAt = finishedAt;
      c.summary = `从旧的「平台 / debug」待办迁入 ${c.findingIds.length} 条结论，等你决定`;
    }
    this.store.mutate((s) => { s.checks.push(...byBoard.values()); s.migratedAt = finishedAt; });
    // 旧待办本来就是按指纹一条条攒下来的：迁完立即按簇键合并同类，别让人一次面对几十条重复结论
    const merged = this.mergeClusters();
    const deleted = this.deps.deleteNotes?.(legacy.noteIds) ?? 0;
    this.deps.log?.(`自愈迁移：旧待办 ${legacy.noteIds.length} 条 → 结论 ${created.length} 条，合并同类 ${merged.absorbed} 条，已删待办 ${deleted} 条，备份 ${backup.length} 个文件`);
    return { findings: created.length, deleted, backup, merged };
  }
}

/* ------------------------------ 旧数据的形状（迁移用） ------------------------------ */

export interface LegacyStat { fingerprint: string; rule?: string; assessment?: Assessment }
export interface LegacyFinding {
  fingerprint: string; component?: string; errorType?: string; status: string; occurrences: number; sessions: number; firstSeen?: string;
  noteId?: string; triage?: Triage;
}
export interface LegacyCacheAlert { dedupKey: string; title: string; reason: string; analysis: string[] }

export class SelfHealError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}

/**
 * 定时与补跑：
 * - 每天北京时间 03:00 定时一次；
 * - 进程启动时如果「今天 03:00 那次还没跑过」就在 5 分钟后补一次（峰时顺延到波谷）——不拿「距上次多少小时」猜；
 * - 不在当前在线槽位时不放弃：每 2 分钟再看一次，最多 30 分钟；
 * - 一轮失败 30 分钟后自动重试一次，再失败就交给人；
 * - 跳过 / 不在服务都记进 state.skips（不发通知，但页面看得到）。
 */
export function startSelfHealScheduler(options: {
  service: SelfHealService; isServing: () => Promise<boolean>; log?: (m: string) => void; now?: () => Date; catchUpDelayMs?: number;
  peak?: (at: Date) => boolean; offPeak?: (at: Date) => Date; reconcileEveryMs?: number;
  /** 失败后重试间隔（只重试一次）；测试用 */ retryDelayMs?: number;
  /** 不在线时的重看间隔与最多重看次数 */ servingRetryEveryMs?: number; servingRetryMax?: number;
}): () => void {
  const now = options.now ?? (() => new Date());
  registerPlatformScheduledTask({
    id: "self-heal-nightly", schedule: dailyBeijingSchedule(SCHEDULE_HOUR, SCHEDULE_MINUTE), app: "平台", scene: "自愈", name: "自愈夜检", billing: "deepseek",
    description: "每天北京时间 03:00 汇总上次检查至今的报错，按基础板块分析：无感知小修直接安排修复，大改先多模型评估风险收益，有感知的改动出方案通知你审核；结果和历史在设置的自愈里。",
    source: "apps/web/src/self-heal/service.ts"
  });
  const retryDelay = options.retryDelayMs ?? RUN_RETRY_DELAY_MS;
  const servingEvery = options.servingRetryEveryMs ?? 2 * 60_000;
  const servingMax = options.servingRetryMax ?? 15;
  let timer: NodeJS.Timeout | undefined, catchUp: NodeJS.Timeout | undefined, reconcile: NodeJS.Timeout | undefined, retry: NodeJS.Timeout | undefined, serving: NodeJS.Timeout | undefined, stopped = false;

  const fire = async (trigger: RunTrigger, state: { servingRetries: number; retried: boolean } = { servingRetries: 0, retried: false }): Promise<void> => {
    if (stopped) return;
    let servingOk = false;
    try { servingOk = await options.isServing(); } catch { servingOk = false; }
    if (!servingOk) {
      // 蓝绿切换窗口里两边都可能还不是 ready：不直接放弃，等一会再看
      if (state.servingRetries < servingMax) {
        options.log?.(`自愈夜检：本进程还不是当前在线槽位，${Math.round(servingEvery / 60_000)} 分钟后再看（第 ${state.servingRetries + 1} 次）`);
        serving = setTimeout(() => { void fire(trigger, { ...state, servingRetries: state.servingRetries + 1 }); }, servingEvery);
        serving.unref?.();
        return;
      }
      const detail = `上线切换后本进程一直不是当前在线槽位（等了 ${Math.round((servingEvery * servingMax) / 60_000)} 分钟），这一轮没有跑`;
      options.service.recordSkip(trigger, "not-serving", detail);
      options.log?.(`自愈夜检：${detail}`);
      return;
    }
    try {
      const r = await options.service.runNightly(trigger);
      if ("status" in r && r.status === "failed" && !state.retried) {
        options.log?.(`自愈夜检失败，${Math.round(retryDelay / 60_000)} 分钟后重试一次：${r.reason ?? "未知原因"}`);
        retry = setTimeout(() => { void fire("catch-up", { servingRetries: 0, retried: true }); }, retryDelay);
        retry.unref?.();
      }
    } catch (e) { options.log?.(`自愈夜检失败：${(e as Error).message}`); }
  };
  const schedule = () => {
    if (stopped) return;
    const at = nextBeijingRunAt(now(), SCHEDULE_HOUR, SCHEDULE_MINUTE);
    timer = setTimeout(() => { void fire("schedule").finally(schedule); }, Math.max(1_000, at.getTime() - now().getTime()));
    timer.unref?.();
  };
  // 补跑：只看「今天 03:00 那次跑了没有」。定在 26 小时会让漏一次变成空两天。
  const due = beijingRunToday(now(), SCHEDULE_HOUR, SCHEDULE_MINUTE);
  if (now().getTime() > due.getTime() && options.service.lastRunAt() < due.getTime()) {
    const wait = catchUpWait(now(), options.catchUpDelayMs ?? 5 * 60_000, options.peak ?? isPeak, options.offPeak ?? nextOffPeak);
    catchUp = setTimeout(() => { void fire("catch-up"); }, Math.max(1_000, wait));
    catchUp.unref?.();
  }
  // 修复会话在夜检之外结束（部署要排队，可能几小时后）：定期对账，结果状态才不会停在「修复中」
  reconcile = setInterval(() => {
    void (async () => { if (await options.isServing()) await options.service.reconcile(); })().catch((e) => options.log?.(`自愈对账失败：${(e as Error).message}`));
  }, options.reconcileEveryMs ?? 5 * 60_000);
  reconcile.unref?.();
  schedule();
  return () => { stopped = true; clearTimeout(timer); clearTimeout(catchUp); clearTimeout(retry); clearTimeout(serving); clearInterval(reconcile); };
}
