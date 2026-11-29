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
import { clusterTitle, transportClusterKey, transportTypeOfKey } from "./cluster.js";
import { statsItem, type IntakeItem, type IntakeQueue } from "./intake.js";
import { classify, evaluateRisk, type Plan } from "./policy.js";
import { fixPrompt } from "./prompt.js";
import { RESULT_LABEL, type Check, type Finding, type PendingSummary, type Result, type SelfHealStore, type SkipRecord } from "./store.js";

export const SCHEDULE_HOUR = 3, SCHEDULE_MINUTE = 0;
/** 一晚最多自动开几个修复会话（额度、门禁和部署队列都是共享的）。 */
export const MAX_AUTO_FIX_PER_RUN = 3;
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
      for (const item of groups.values()) {
        const check = checkOf(item.board);
        // 屏蔽规则按指纹写的也要能命中合并后的簇键
        const rule = store.ignoredBy(item.board, [item.key, ...(item.members ?? [])].join(" "), item.title);
        if (rule) { check.ignored++; continue; }
        const fixesLeft = (this.deps.maxAutoFix ?? MAX_AUTO_FIX_PER_RUN) - fixesStarted;
        const { finding, launched, created } = await this.handle(item, check, startedAt, fixesLeft > 0);
        if (launched) fixesStarted++;
        if (created) check.newItems = (check.newItems ?? 0) + 1; else check.absorbed = (check.absorbed ?? 0) + 1;
        if (!check.findingIds.includes(finding.id)) check.findingIds.push(finding.id);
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
        c.summary = [
          fresh || absorbed ? `本轮新增待处理 ${fresh + absorbed} 条：新建 ${fresh} 条结论${absorbed ? `，${absorbed} 条是已知同类（挂到已有结论）` : ""}` : "本轮没有新增待处理的报错",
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

  private async handle(item: IntakeItem, check: Check, now: Date, canLaunch: boolean): Promise<{ finding: Finding; launched: boolean; created: boolean }> {
    const { store } = this.deps;
    const reused = store.reusable(item.board, item.key, now);
    if (reused) {
      // 簇键合并：同一现象的新指纹挂到已有结论上，不再另起一条
      if (store.addMembers(reused, item.members) && reused.analysis.length < 40) {
        reused.analysis.push(`又出现同类：${[...new Set(item.members ?? [])].join("、") || item.key}（簇键 ${item.key}）`);
      }
      return { finding: reused, launched: false, created: false };
    }
    // 另一路来源已经覆盖这条根因：挂到那条结论下面，不另起一条
    if (item.coveredBy) {
      const covered = store.state.findings.find((f) => f.key === item.coveredBy);
      if (covered) {
        store.addTask(covered, { type: "notice", label: `另一来源也报了同一根因（${item.source}）` });
        store.setResult(covered, covered.result, covered.resultReason);
        return { finding: covered, launched: false, created: false };
      }
    }
    const at = now.toISOString();
    const finding: Finding = {
      id: randomUUID().slice(0, 10), board: item.board, source: item.source, key: item.key, title: item.title,
      conclusion: item.reason, analysis: item.analysis, verdict: item.verdict, confidence: item.confidence, fixClass: "none",
      result: "no-fix", resultReason: "", tasks: [], history: [], createdAt: at, updatedAt: at,
      ...(item.members?.length ? { members: [...new Set(item.members)] } : {})
    };
    for (const ref of item.refs ?? []) store.addTask(finding, ref);
    let launched = false;
    if (item.verdict === "skip") {
      store.setResult(finding, "no-fix", `AI 评估不需要修复：${clip(item.reason, 160)}`);
    } else if (item.verdict === "unsure" || item.confidence === "low") {
      store.setResult(finding, "awaiting-human", `AI 把握不足（${item.verdict === "unsure" ? "拿不准" : "把握低"}），交给你判断`);
    } else {
      const cfg = store.boardSettings(item.board);
      const c = await classify(this.deps.port, cfg, item.plan, this.now);
      check.costUsd = Math.round((check.costUsd + c.costUsd) * 1e6) / 1e6;
      if (!c.ok) {
        store.setResult(finding, "awaiting-human", `没能判断改动类别（${clip(c.error, 120)}），交给你判断`);
      } else {
        const v = c.value;
        finding.fixClass = v.perceptible ? "perceptible" : v.size;
        finding.analysis.push(`改动类别：${v.perceptible ? "涉及用户可感知的改动" : v.size === "small" ? "无感知小修" : "无感知大改"}（${v.reason}）${v.files.length ? `；预计涉及：${v.files.join("、")}` : ""}`);
        if (v.perceptible) {
          store.setResult(finding, "awaiting-human", "涉及用户可感知的功能改动，方案已准备好，请审核");
        } else if (!boardById(item.board)?.autoFix) {
          store.setResult(finding, "awaiting-human", "这个板块不参与自动修复");
        } else if (this.priorFailures(item.board, item.key) >= MAX_FAILED_ATTEMPTS) {
          store.setResult(finding, "awaiting-human", `之前已自动修复失败 ${MAX_FAILED_ATTEMPTS} 次，不再自动重试`);
        } else if (v.size === "small") {
          if (!canLaunch) store.setResult(finding, "awaiting-human", "今晚自动修复的名额已用完，请手动安排或等下一轮");
          else launched = await this.launch(finding, item.plan, true, "小修，直接安排修复");
        } else {
          store.setResult(finding, "evaluating", "改动较大，正在请多个模型分别评估风险和收益");
          const verdict = await evaluateRisk(this.deps.port, item.plan, this.now);
          check.costUsd = Math.round((check.costUsd + verdict.costUsd) * 1e6) / 1e6;
          store.addTask(finding, { type: "evaluation", label: verdict.go ? "多模型评估：风险收益合适" : "多模型评估：不建议直接做" });
          finding.analysis.push(`多模型风险收益评估：\n${verdict.summary}`);
          if (!verdict.go) store.setResult(finding, "awaiting-human", `多模型评估认为风险收益不合适（或评估不完整），交给你决定：${clip(verdict.summary, 200)}`);
          else if (!canLaunch) store.setResult(finding, "awaiting-human", "评估通过，但今晚自动修复的名额已用完");
          else launched = await this.launch(finding, item.plan, false, "大改，多模型评估通过后执行（修完等你确认部署）");
        }
      }
    }
    store.mutate((s) => { s.findings.push(finding); });
    return { finding, launched, created: true };
  }

  private priorFailures(board: BoardId, key: string): number {
    const cutoff = this.now().getTime() - 14 * 24 * HOUR_MS;
    return this.store.state.findings.filter((f) => f.board === board && f.key === key && f.result === "failed" && Date.parse(f.updatedAt) >= cutoff).length;
  }

  /** 开修复会话；失败时记为待人类审核并说明原因。 */
  private async launch(finding: Finding, plan: Plan, deploy: boolean, why: string): Promise<boolean> {
    try {
      const { sessionId } = await this.deps.launchFix({ findingId: finding.id, board: finding.board, title: `自愈：${clip(plan.title, 30)}`, prompt: fixPrompt(finding, plan, deploy) });
      this.store.addTask(finding, { type: "session", label: deploy ? "修复会话（修完自动部署）" : "修复会话（修完等你确认部署）", ref: sessionId, href: `#/rt/${sessionId}`, status: "running" });
      this.store.setResult(finding, "fixing", `${why}；修复会话已开始`);
      finding.analysis.push(deploy ? "处置：无感知小修，自动开修复会话，通过门禁后自动部署。" : "处置：多模型评估通过，自动开修复会话，修完不自动部署，等你确认。");
      return true;
    } catch (e) {
      this.store.setResult(finding, "awaiting-human", `没能启动修复会话：${clip((e as Error).message, 160)}`);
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
    for (const f of store.state.findings) if (f.result === "fixing") changed += this.reconcileFixing(f, now) ? 1 : 0;
    if (changed) store.mutate(() => undefined);
    return changed;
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
    this.store.addTask(f, { type: "notice", label: "你批准修复" });
    if (!await this.launch(f, plan, false, "你批准修复")) { this.store.mutate(() => undefined); throw new SelfHealError(f.resultReason, "LAUNCH_FAILED", 502); }
    this.store.mutate(() => undefined);
    return f;
  }

  /** 从结论里还原方案（人批准时用）：分析过程里存的是文字，这里优先取错误统计 / 链路分诊里的原始结构。
   * 簇键合并的结论用最近一次出现的原始指纹去查（members 里存着被并进来的那些指纹）。 */
  private planOf(f: Finding): Plan {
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
  mergeClusters(opts: { board?: BoardId } = {}): MergeSummary {
    const { store } = this.deps;
    store.refresh();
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
        findings: c.findingIds.map((fid) => findings.get(fid)).filter((f): f is Finding => !!f && !f.parentId)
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
      const { finding } = await this.handle(item, check, now, false);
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
