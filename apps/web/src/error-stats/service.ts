/**
 * 每晚错误统计（docs/requirements/error-stats-nightly）：
 * 1. 增量入库：工具报错（Pi / Claude Code / Codex / Antigravity 四个 runtime 的会话事件）、部署失败、记忆强约束重试用尽；
 * 2. DeepSeek（推理 high）把文案不同的同一根因归并成一个指纹；
 * 3. 触发待办（平台 / debug，由人决定修不修）：
 *    - 工具 / 部署：近 30 天内同一指纹出现在 ≥2 个 runtime，且每个 runtime 至少 2 次（过滤偶发）；不要求日期连续；
 *    - 记忆强约束：任意 runtime 重试用尽 1 次就建（规则本身可能有问题）；
 *    - 门禁 flaky：同一个测试文件近 7 天「复跑才通过」≥3 次就建（规则触发，不调 AI；隔离由门禁自己自动做，这里只通知）；
 *    - 经验升级（P3）：同一指纹近 30 天出现在 ≥3 个不同日期，另评「要不要升级成规则 / 测试 / 文档 / 工具流程改造」，值得的投给自愈交人审核（见 promote.ts）；
 *      评多少条只看花费上限，按估算浪费的轮次从大到小评；升级上线后核对同类问题降没降，没降的换形式重评。
 * 每个指纹只建一次；待办完成 / 删除视为人的决定，之后只有新证据才再提醒。
 * 时间一律按北京时间（UTC+8）：独立调度每晚 23:50 跑；现在由报错夜检（03:00，见 self-heal/）发起，待办里的时间也是北京时间。
 */
import type { JointIssue } from "../diagnostics/joint-context.js";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { ModelInvocationPort } from "@pi-agent/model-port";
import { isPeak, nextOffPeak } from "../deepseek-peak.js";
import { beijingDateKey, beijingStamp, nextBeijingRunAt } from "../platform-time.js";
import { registerPlatformScheduledTask, dailyBeijingSchedule } from "../platform-scheduled-tasks.js";
import { catchUpWait } from "../diagnostics/scheduler.js";
import { auditCollect, collectDeploys, collectDesignGate, collectEnforcementExhausted, collectFlaky, collectToolFailures, createCollectStats, describeCollect, type CollectOptions } from "./collect.js";
import { GATE_FLAKY_MIN_7D, GATE_FLAKY_WINDOW_DAYS, readQuarantine, readRedList } from "./flaky.js";
import { runMerge } from "./merge.js";
import { assess, needsAssessment, worthDoing } from "./assess.js";
import { buildAssessmentContext } from "./context.js";
import { assessPromotion, MAX_PROMOTE_ASSESS_PER_RUN, MAX_PROMOTE_SUBMIT_PER_RUN, needsPromotion, promoteCandidate, promotionEffect, wastedTurns } from "./promote.js";
import { DESIGN_GATE_UNVERIFIED, RUNTIMES, type StatsRuntime } from "./normalize.js";
import { type Assessment, type ErrorStatsStore, WINDOW_DAYS, type FingerprintStat, type RunRecord, type RunTrigger } from "./store.js";
import { promoteItem, statsItem, type IntakeSink } from "../self-heal/intake.js";

/** 每个 runtime 至少出现几次，才算「出现在这个 runtime」。 */
export const MIN_PER_RUNTIME = 2;
export const MIN_RUNTIMES = 2;
export const ENTRY_HOST = "console.example.com";
export const SCHEDULE_HOUR = 23, SCHEDULE_MINUTE = 50;
/** 一晚最多新建几条待办（第一次回填可能一下冒出很多，分几晚出，按次数从多到少）。 */
export const MAX_NEW_TODOS_PER_RUN = 8;
/** 一晚最多让 DeepSeek 做几个「值不值得修」评估（每个约 $0.01–0.03），以及评估花费的上限（美元，和经验升级评估共用；经验升级评多少条只看这个花费上限）。 */
export const MAX_ASSESS_PER_RUN = 12;
export const ASSESS_BUDGET_USD = 0.5;
const DAY_MS = 86_400_000;
const RUNTIME_NAME: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", pi: "Pi", antigravity: "Antigravity", qodercn: "QoderCN", unknown: "未知" };

export type Trigger = "cross-runtime" | "memory-single" | "gate-flaky" | "design-gate-unverified";
/** 部署前界面检查近 7 天「没跑起来就放行」达到这个次数就触发：偶尔一次多半是抖动，连着两次说明检查器坏了。 */
export const DESIGN_GATE_UNVERIFIED_MIN_7D = 2;
/** recent7：门禁 flaky 与界面检查没跑起来要看近 7 天的次数（统计窗口是 30 天），其余类型不用。 */
export function triggerOf(s: FingerprintStat, recent7?: number): Trigger | null {
  if (s.kind === "flaky") return (recent7 ?? 0) >= GATE_FLAKY_MIN_7D ? "gate-flaky" : null;
  // 宿主上的检查器故障，没有 runtime 之分，不走「跨 runtime」规则
  if (s.fingerprint.startsWith(DESIGN_GATE_UNVERIFIED)) return (recent7 ?? 0) >= DESIGN_GATE_UNVERIFIED_MIN_7D ? "design-gate-unverified" : null;
  if (s.kind === "memory") return s.total >= 1 ? "memory-single" : null;
  const qualifying = RUNTIMES.filter((r) => (s.runtimes[r]?.count ?? 0) >= MIN_PER_RUNTIME);
  return qualifying.length >= MIN_RUNTIMES ? "cross-runtime" : null;
}

/** 这条升级提议什么时候投给人的。旧代次（没有 rev）评出「值得」的当晚就投了，只是当时没记时刻：按评估时刻算，不重复投。 */
const submittedAtOf = (a: Assessment): string | undefined => a.submittedAt ?? (a.rev === undefined && worthDoing(a) ? a.at : undefined);

const hash = (t: string) => createHash("sha1").update(t).digest("hex").slice(0, 12);
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

function titleOf(s: FingerprintStat, ruleTitle?: (id: string) => string | undefined): string {
  const [kind, ...rest] = s.fingerprint.split("|");
  if (kind === "memory" && rest[0] === "boundary-write") return "越界写入：worktree 会话改到了主检出目录或其他会话的 worktree";
  if (kind === "memory") { const id = rest[0] ?? ""; return `记忆强约束「${ruleTitle?.(id) ?? id}」重试用尽仍未通过`; }
  if (s.fingerprint.startsWith(DESIGN_GATE_UNVERIFIED)) return `部署前界面检查没跑起来：${rest.slice(1).join(" · ")}`.slice(0, 40);
  if (kind === "deploy") return `部署失败：${rest.slice(0, 3).join(" · ")}`.slice(0, 40);
  const [tool, ...more] = rest;
  return `${tool} 工具报错：${more.slice(-1)[0] ?? ""}`.slice(0, 40);
}

const VERDICT_LABEL = { do: "值得做", skip: "不建议做", unsure: "拿不准" } as const;
const CONF_LABEL = { high: "高", medium: "中", low: "低" } as const;

export interface ErrorStatsOptions {
  store: ErrorStatsStore;
  analyzeDiagnostics?: (run: RunRecord) => Promise<void>;
  jointIssues?: () => JointIssue[];
  jointEvidence?: () => string;
  /** 结论候选的投递口：自愈是唯一入口，这里不再建「平台 / debug」待办 */
  intake?: IntakeSink | undefined;
  /** <dataDir>/runtime：会话事件与审计 */
  runtimeDir: string;
  guiRoot?: string;
  port?: ModelInvocationPort | undefined;
  ruleTitle?: (ruleId: string) => string | undefined;
  /** 规则定义（评估「记忆强约束」类错误时作上下文） */
  ruleInfo?: (ruleId: string) => { title: string; scope: string; criteria: string; feedback: string } | undefined;
  /** 仓库根（评估时读代码历史）；不给就不带代码上下文 */
  repoRoot?: string;
  /** 单晚评估花费上限（美元） */
  assessBudgetUsd?: number;
  modelBudgetLeft?: () => number;
  /** 这个指纹的经验升级在自愈里的结果：已上线（记成「已修复」）就给出时刻，用来核对升级后同类问题降没降 */
  promotionOutcome?: (fingerprint: string) => { fixedAt: string } | undefined;
  now?: () => Date;
  log?: (m: string) => void;
  /** 采集账对不上时发服务通知（不依赖自愈，人能直接看到） */
  notify?: (n: { id: string; title: string; body: string; runId?: string }) => void;
  onFinished?: (run: RunRecord) => void;
  /** 自动发起的时刻（北京时间）；默认 23:50。报错夜检接管后传 03:00，页面说明和待办文案跟着变 */
  schedule?: { hour: number; minute: number };
}

export class ErrorStatsService {
  private running: Promise<unknown> | null = null;
  private now: () => Date;
  readonly store: ErrorStatsStore;
  private readonly schedule: { hour: number; minute: number };

  constructor(private options: ErrorStatsOptions) {
    this.store = options.store;
    this.schedule = options.schedule ?? { hour: SCHEDULE_HOUR, minute: SCHEDULE_MINUTE };
    this.now = options.now ?? (() => new Date());
    // 上次进程在跑到一半时退出：留着「运行中」的记录会让页面一直转圈，改记成「中断」
    let dirty = false;
    for (const r of this.store.state.runs) if (r.status === "running" || (!r.finishedAt && !r.status)) { r.status = "interrupted"; r.finishedAt = r.startedAt; dirty = true; }
    if (dirty) try { this.store.save(); } catch { /* 下次再存 */ }
  }

  private bindings(): { runtimeOf: (id: string) => StatsRuntime | "unknown"; titleOf: (id: string) => string | undefined } {
    const map = new Map<string, { runtime: StatsRuntime; title?: string }>();
    try {
      const file = join(this.options.runtimeDir, "bindings.json");
      if (existsSync(file)) for (const [id, b] of Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, { runtimeKind?: string; title?: string }>)) if (b.runtimeKind === "pi" || b.runtimeKind === "claude-code" || b.runtimeKind === "codex" || b.runtimeKind === "antigravity" || b.runtimeKind === "qodercn") map.set(id, { runtime: b.runtimeKind, ...(b.title ? { title: b.title } : {}) });
    } catch { /* 读不到就只靠日志里自带的 runtime */ }
    return { runtimeOf: (id) => map.get(id)?.runtime ?? "unknown", titleOf: (id) => map.get(id)?.title };
  }

  /**
   * 开始一次统计：立即返回运行 id，统计在后台跑（手动入口不用等）。
   * 定时 / 补跑：20 小时内已经完整跑过就跳过（两个进程同时在线、重启补跑都靠这个去重）；手动 force=true 不受限。
   */
  /** 这一轮的评估花费上限（自愈按当天剩余预算传进来；不传用 options.assessBudgetUsd） */
  private runBudgetUsd: number | undefined;
  private canSpend(run: RunRecord): boolean {
    return run.costUsd < (this.runBudgetUsd ?? Infinity) && (this.options.modelBudgetLeft?.() ?? Infinity) > 0;
  }

  start(trigger: RunTrigger = "schedule", force = false, opts: { assessBudgetUsd?: number } = {}): { id: string; done: Promise<RunRecord> } | { skipped: "already-running" | "done-recently" } {
    if (this.running) return { skipped: "already-running" };
    this.runBudgetUsd = opts.assessBudgetUsd;
    const last = [...this.store.state.runs].reverse().find((r) => r.status === "ok" || r.status === "failed");
    if (!force && last?.status === "ok" && this.now().getTime() - Date.parse(last.startedAt) < 20 * 3_600_000) return { skipped: "done-recently" };
    const now = this.now();
    const run: RunRecord = {
      id: randomUUID().slice(0, 8), trigger, status: "running", date: beijingDateKey(now), startedAt: now.toISOString(),
      added: 0, byKind: { tool: 0, deploy: 0, memory: 0, flaky: 0 }, merged: 0, costUsd: 0, created: [], createdTodos: [], deferred: 0
    };
    this.store.state.runs.push(run);
    try { this.store.save(); } catch { /* 记录丢了不影响统计 */ }
    const done = this.nightly(run);
    this.running = done.finally(() => { this.running = null; });
    return { id: run.id, done };
  }

  async runNightly(force = false, trigger: RunTrigger = "schedule"): Promise<RunRecord | { skipped: string }> {
    const r = this.start(trigger, force);
    return "skipped" in r ? { skipped: r.skipped } : r.done;
  }

  isRunning(): boolean { return this.running !== null; }

  /**
   * 待处理预演（只读、不调模型）：先在**状态的副本**上跑一次增量采集（游标、去重键都不落到真数据），
   * 再按与 applyIntake 一致的口径算「有多少道指纹需要（重新）评估」，顺便给出这段时间新出现多少条报错。
   * 没有这步预演，昨晚之后新出现的报错还只存于事件日志，闸门永远看不到。
   */
  async pendingPreview(now: Date = this.now()): Promise<{ assess: number; fresh: number }> {
    const store = this.store.fork();
    const co: CollectOptions = {
      store, runtimeDir: this.options.runtimeDir, guiRoot: this.options.guiRoot ?? process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui"),
      sinceMs: now.getTime() - WINDOW_DAYS * DAY_MS, runtimeOfSession: this.bindings().runtimeOf, stats: createCollectStats()
    };
    let fresh = 0;
    try {
      fresh += await collectToolFailures(co);
      fresh += await collectDeploys(co);
      fresh += await collectEnforcementExhausted(co);
      fresh += await collectFlaky(co);
      fresh += await collectDesignGate(co);
    } catch (e) { this.options.log?.(`待处理预演采集失败：${(e as Error).message}`); }
    const stats = store.stats();
    const recent = store.stats({ days: GATE_FLAKY_WINDOW_DAYS });
    let assess = 0;
    for (const s of stats.values()) {
      if (s.kind === "flaky") continue;
      if (!triggerOf(s, recent.get(s.fingerprint)?.total)) continue;
      if (needsAssessment(store.state.assessments[s.fingerprint], s.total, Object.keys(s.runtimes).length, now)) assess++;
    }
    for (const s of stats.values()) if (promoteCandidate(s) && needsPromotion(store.state.promotions?.[s.fingerprint], s.days ?? 0, now)) assess++;
    return { assess, fresh };
  }

  /** 最近一次成功跑完的开始时间（补跑判断用；失败、中断的不算）。 */
  lastFinishedAt(): number { const r = [...this.store.state.runs].reverse().find((x) => x.status === "ok"); return r ? Date.parse(r.startedAt) : 0; }

  /** 给「设置 · 错误统计」页：运行历史（新的在前）与当前状态。 */
  overview(limit = 30): Record<string, unknown> {
    const runs = [...this.store.state.runs].reverse().slice(0, limit);
    const now = this.now();
    return {
      running: this.running !== null, windowDays: WINDOW_DAYS, minRuntimes: MIN_RUNTIMES, minPerRuntime: MIN_PER_RUNTIME, maxNewTodosPerRun: MAX_NEW_TODOS_PER_RUN,
      scheduleHour: this.schedule.hour, scheduleMinute: this.schedule.minute, nextRunAt: nextBeijingRunAt(now, this.schedule.hour, this.schedule.minute).toISOString(),
      backfilledAt: this.store.state.backfilledAt ?? null, submitted: runs[0]?.submitted ?? 0, runs,
      flaky: ((guiRoot) => ({ ...readQuarantine(guiRoot, now.getTime()), redList: readRedList(guiRoot, now.getTime()), threshold: GATE_FLAKY_MIN_7D, windowDays: GATE_FLAKY_WINDOW_DAYS }))(this.options.guiRoot ?? process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui"))
    };
  }

  private async nightly(run: RunRecord): Promise<RunRecord> {
    const { store } = this;
    const now = new Date(run.startedAt);
    try {
      // 一路失败仍分析另一来源，失败状态保留，重启可重试。
      let diagnosticFailure = false;
      const bound = this.bindings();
      const coverage = createCollectStats();
      const co: CollectOptions = {
        store, runtimeDir: this.options.runtimeDir, guiRoot: this.options.guiRoot ?? process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui"),
        sinceMs: now.getTime() - WINDOW_DAYS * DAY_MS, runtimeOfSession: bound.runtimeOf, stats: coverage
      };
      let collectionError: unknown;
      try {
      run.byKind.tool = await collectToolFailures(co);
      run.byKind.deploy = await collectDeploys(co) + await collectDesignGate(co);
      run.byKind.memory = await collectEnforcementExhausted(co);
      run.byKind.flaky = await collectFlaky(co);
      run.added = run.byKind.tool + run.byKind.deploy + run.byKind.memory + run.byKind.flaky;
      if (!store.state.backfilledAt) store.state.backfilledAt = now.toISOString();
      store.prune(); store.save();
      } catch (e) { collectionError = e; }
      // 采集账：读到的东西必须都有归宿；账不平、认不出 runtime、解析失败都要说出来
      run.coverage = coverage;
      this.checkCoverage(run);
      try { await this.options.analyzeDiagnostics?.(run); }
      catch (e) { diagnosticFailure = true; run.note = `链路分诊失败：${(e as Error).message}`; }
      if (collectionError) throw collectionError;
      const merge = this.canSpend(run)
        ? await runMerge({ store, stats: store.stats(), port: this.options.port, now: this.now })
        : { ok: true as const, merged: 0, costUsd: 0 };
      run.costUsd += merge.costUsd;
      if (merge.ok) run.merged = merge.merged; else run.note = [run.note, `归并失败：${merge.error}`].filter(Boolean).join("；");
      store.save();
      await this.applyIntake(run);
      // 采集账结论放在最后追加：中间几路会覆盖 run.note，前面写了也会被冲掉
      if (run.coverageAlerts?.length) run.note = [run.note, `采集账有问题：${run.coverageAlerts.join("；")}`].filter(Boolean).join("；").slice(0, 500);
      run.status = diagnosticFailure ? "failed" : "ok";
      this.options.log?.(`错误统计（${run.trigger}）：入库 ${run.added} 条，投给自愈 ${run.submitted ?? 0} 条${merge.ok ? `，归并 ${merge.merged} 个指纹` : `（${run.note}）`}`);
    } catch (e) {
      run.status = "failed";
      run.note = [run.note, `失败：${(e as Error).message}`].filter(Boolean).join("；");
      this.options.log?.(`错误统计失败：${(e as Error).message}`);
    } finally {
      run.finishedAt = this.now().toISOString();
      try { this.options.onFinished?.(run); } catch (e) { this.options.log?.(`服务通知写入失败：${(e as Error).message}`); }
      try { store.save(); } catch { /* 下次重试 */ }
    }
    return run;
  }

  /** 覆盖自检：把这一轮的采集账算成结论，有问题就写进运行记录并发服务通知（不进自愈，人能直接看到）。 */
  private checkCoverage(run: RunRecord): void {
    const coverage = run.coverage;
    if (!coverage) return;
    const audit = auditCollect(coverage);
    run.coverageAlerts = audit.alerts;
    this.options.log?.(`采集账：${describeCollect(audit, coverage)}`);
    if (!audit.alerts.length) return;
    const body = `${audit.alerts.join("；")}。${describeCollect(audit, coverage)}`;
    try { this.options.notify?.({ id: `error-stats:coverage:${run.id}`, title: "报错采集对不上账", body: body.slice(0, 400), runId: run.id }); }
    catch (e) { this.options.log?.(`采集告警写入失败：${(e as Error).message}`); }
  }

  /**
   * 触发条件满足的错误先交给 DeepSeek 评估「值不值得做」，然后把结论候选投给自愈（唯一入口）。
   * 评估结论存起来：次数翻倍 / 新 runtime 加入 / 非「值得做」超过 14 天才重新评估。
   * 门禁 flaky 不在这里投：它由自愈按「同一文件反复被隔离」判定（见 self-heal/flaky.ts）。
   */
  private async applyIntake(run: RunRecord): Promise<number> {
    const { store, options } = this;
    const now = this.now();
    run.assessed = 0; run.worth = 0;
    const stats = store.stats();
    const recent = store.stats({ days: GATE_FLAKY_WINDOW_DAYS });
    const guiRoot = options.guiRoot ?? process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui");
    const budget = Math.min(options.assessBudgetUsd ?? ASSESS_BUDGET_USD, this.runBudgetUsd ?? Infinity);
    let spent = 0;
    const addNote = (text: string) => { const next = run.note ? `${run.note}；${clip(text, 160)}` : clip(text, 160); run.note = clip(next, 400); };
    /** 取这个错误的评估：够新就复用；需要就调一次模型（受单晚个数 / 花费上限限制）；拿不到返回 null。 */
    const evaluate = async (s: FingerprintStat): Promise<Assessment | null> => {
      const existing = store.state.assessments[s.fingerprint];
      const runtimes = Object.keys(s.runtimes).length;
      if (existing && !needsAssessment(existing, s.total, runtimes, now)) return existing;
      if (!options.port || run.assessed! >= MAX_ASSESS_PER_RUN || spent >= budget || !this.canSpend(run)) return existing ?? null;
      const context = buildAssessmentContext(s, { store, guiRoot, now, sessionTitle: this.bindings().titleOf, ...(options.repoRoot ? { repoRoot: options.repoRoot } : {}), ...(options.ruleInfo ? { ruleInfo: options.ruleInfo } : {}) });
      const evidence = options.jointEvidence?.();
      if (evidence) { context.text += `\n[J1] 另一来源的脱敏分析结论（关联是假设，须核实）：\n${evidence.slice(0, 6000)}`; context.ids.add("J1"); }
      const r = await assess({ port: options.port, context, total: s.total, runtimes, now: this.now, issues: options.jointIssues?.() ?? [] });
      spent += r.costUsd; run.costUsd = Math.round((run.costUsd + r.costUsd) * 1e6) / 1e6; run.assessed!++;
      if (!r.ok) { addNote(`评估失败：${r.error}`); return existing ?? null; }
      store.state.assessments[s.fingerprint] = r.value; store.save();
      if (worthDoing(r.value)) run.worth!++;
      return r.value;
    };
    const items: Array<ReturnType<typeof statsItem>> = [];
    // 先评最费的：按估算浪费的轮次从大到小（部署失败一次白费一轮，比工具报错贵得多），不再只看次数
    const pending = [...stats.values()].filter((s) => s.kind !== "flaky" && !!triggerOf(s, recent.get(s.fingerprint)?.total)).sort((a, b) => wastedTurns(b) - wastedTurns(a) || b.total - a.total);
    for (const s of pending) {
      if (items.length >= MAX_NEW_TODOS_PER_RUN) { run.deferred++; continue; }
      const a = await evaluate(s);
      if (!a) { run.deferred++; continue; }
      // 另一路来源已经覆盖这个根因、而那边已经没有对应条目：这一轮先不投
      if (a.coveredBy && !options.jointIssues?.().some((i) => i.noteId === a.coveredBy)) { run.deferred++; continue; }
      items.push(statsItem(s.fingerprint, a, triggerOf(s, recent.get(s.fingerprint)?.total) ?? undefined));
      store.save();
    }
    items.push(...await this.promotions(run, stats, () => spent < budget && this.canSpend(run), (usd) => { spent += usd; }, addNote));
    options.intake?.submit(items);
    run.submitted = (run.submitted ?? 0) + items.length; // 另一来源（链路分诊）也可能已经投过
    // 历史页只留摘要：标题 / 结论 / 把握 / 理由（处置与决定都在自愈里）
    run.assessments = [...(run.assessments ?? []), ...items.map((i) => ({ title: i.title, verdict: i.verdict, confidence: i.confidence, reason: i.reason }))];
    addNote(`投给自愈 ${items.length} 条`);
    return items.length;
  }

  /**
   * 经验升级（P3）：出现在 ≥3 个不同日期的指纹另评一次「要不要升级成规则 / 测试 / 文档 / 工具流程改造」。
   * - 排在普通评估之后，共用单晚花费上限；评多少条只看花费（另有防失控的条数上限），按估算浪费的轮次从大到小评。
   * - 评出「值得升级」的每晚最多投 MAX_PROMOTE_SUBMIT_PER_RUN 条给人，其余留着（没有 submittedAt），之后每晚按浪费从大到小补投；已经投过的不重复提。
   * - 已上线的升级先核对效果：没降下来的带着前后次数重评一次（换形式），重评出新提议照常投。
   */
  private async promotions(run: RunRecord, stats: Map<string, FingerprintStat>, canSpend: () => boolean, onSpend: (usd: number) => void, addNote: (t: string) => void): Promise<Array<ReturnType<typeof promoteItem>>> {
    const { store, options } = this;
    const now = this.now();
    this.checkPromotionEffects(now, addNote);
    if (!options.port) return [];
    const guiRoot = options.guiRoot ?? process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui");
    const byWaste = (a: FingerprintStat, b: FingerprintStat) => wastedTurns(b) - wastedTurns(a) || (b.days ?? 0) - (a.days ?? 0) || b.total - a.total;
    const pending = [...stats.values()]
      .filter((s) => promoteCandidate(s) && needsPromotion(store.state.promotions?.[s.fingerprint], s.days ?? 0, now))
      .sort(byWaste);
    let tried = 0;
    for (const s of pending) {
      if (tried >= MAX_PROMOTE_ASSESS_PER_RUN || !canSpend()) { run.deferred++; continue; }
      tried++;
      const prev = store.state.promotions?.[s.fingerprint];
      const failed = prev?.effect?.verdict === "not-reduced" && !prev.effect.reassessedAt ? prev : undefined;
      const context = buildAssessmentContext(s, { store, guiRoot, now, sessionTitle: this.bindings().titleOf, ...(options.repoRoot ? { repoRoot: options.repoRoot } : {}), ...(options.ruleInfo ? { ruleInfo: options.ruleInfo } : {}) });
      const r = await assessPromotion({ port: options.port, stat: s, context, now: this.now, ...(failed ? { prior: { title: failed.title, ...(failed.promoteTo ? { promoteTo: failed.promoteTo } : {}), effect: failed.effect! } } : {}) });
      onSpend(r.costUsd); run.costUsd = Math.round((run.costUsd + r.costUsd) * 1e6) / 1e6; run.assessed!++;
      if (!r.ok) {
        addNote(`经验升级评估失败：${r.error}`);
        // 重评没成功：记下已经试过，免得每晚带着同一个结果反复重评；30 天后的常规复评仍会再来
        if (failed) { failed.effect!.reassessedAt = now.toISOString(); store.save(); }
        continue;
      }
      // 重评过的把上一次的效果结论留在新评估上（标成已重评），历史页能看到「上次没拦住」
      (store.state.promotions ??= {})[s.fingerprint] = failed ? { ...r.value, effect: { ...failed.effect!, reassessedAt: now.toISOString() } } : r.value;
      store.save();
      // 不值得的留在历史页；值得的等下面统一排队投递
      if (!worthDoing(r.value)) { run.assessments = [...(run.assessments ?? []), { title: `经验升级：${r.value.title}`, verdict: r.value.verdict, confidence: r.value.confidence, reason: r.value.reason }]; continue; }
      run.worth!++;
    }
    // 投递：所有评出「值得」还没投过的（含前几晚留下的），按浪费从大到小，每晚最多 MAX_PROMOTE_SUBMIT_PER_RUN 条
    const waiting = Object.entries(store.state.promotions ?? {})
      .filter(([fp, a]) => worthDoing(a) && !submittedAtOf(a) && stats.has(fp))
      .map(([fp, a]) => ({ a, s: stats.get(fp)! }))
      .sort((x, y) => byWaste(x.s, y.s));
    const out: Array<ReturnType<typeof promoteItem>> = [];
    for (const { a, s } of waiting) {
      if (out.length >= MAX_PROMOTE_SUBMIT_PER_RUN) { run.deferred++; continue; }
      a.submittedAt = now.toISOString();
      out.push(promoteItem(s.fingerprint, a));
    }
    if (out.length) { store.save(); addNote(`经验升级提议 ${out.length} 条（${out.map((i) => i.title.replace(/^经验升级：/, "")).join("、").slice(0, 80)}）${waiting.length > out.length ? `，另有 ${waiting.length - out.length} 条排队` : ""}`); }
    return out;
  }

  /**
   * 升级上线后有没有用：已投给人、在自愈里记成「已修复」的升级，上线满一个观察窗口后比较前后次数，结果记在评估上。
   * 没降下来的由 needsPromotion 带着这个结果重评一次；降了的只记录。不调模型。
   */
  private checkPromotionEffects(now: Date, addNote: (t: string) => void): void {
    const { store, options } = this;
    if (!options.promotionOutcome) return;
    const failed: string[] = [];
    for (const [fp, a] of Object.entries(store.state.promotions ?? {})) {
      if (!submittedAtOf(a) || a.effect) continue;
      let outcome: { fixedAt: string } | undefined;
      try { outcome = options.promotionOutcome(fp); } catch { continue; }
      if (!outcome) continue;
      const effect = promotionEffect(store, fp, outcome.fixedAt, now);
      if (!effect) continue;
      a.effect = effect;
      if (effect.verdict === "not-reduced") failed.push(`${a.title}（上线前 ${effect.before} 次 → 上线后 ${effect.after} 次）`);
    }
    if (failed.length) addNote(`升级上线后没降下来 ${failed.length} 条，换形式重评：${failed.join("、").slice(0, 120)}`);
    store.save();
  }
}

/** 每晚北京时间 23:50（UTC 15:50，DeepSeek 波谷）；超过 26 小时没跑过就在启动 5 分钟后补一次（峰时推迟到波谷）。 */
export function startErrorStatsScheduler(options: {
  service: ErrorStatsService; isServing: () => Promise<boolean>; log?: (m: string) => void; now?: () => Date; catchUpDelayMs?: number;
  peak?: (at: Date) => boolean; offPeak?: (at: Date) => Date;
}): () => void {
  const now = options.now ?? (() => new Date());
  registerPlatformScheduledTask({
    id: "error-stats-nightly", app: "平台", scene: "自愈", name: "错误统计夜检",
    schedule: dailyBeijingSchedule(SCHEDULE_HOUR, SCHEDULE_MINUTE), source: "apps/web/src/error-stats/service.ts",
    description: "每晚统计工具、部署和记忆强约束的报错，评估后把结论投给自愈"
  });
  let timer: NodeJS.Timeout | undefined, catchUp: NodeJS.Timeout | undefined, stopped = false;
  const fire = async (trigger: RunTrigger) => {
    try {
      if (!(await options.isServing())) { options.log?.("错误统计：本进程不是当前在线槽位，跳过"); return; }
      await options.service.runNightly(false, trigger);
    } catch (e) { options.log?.(`错误统计失败：${(e as Error).message}`); }
  };
  const schedule = () => {
    if (stopped) return;
    const at = nextBeijingRunAt(now(), SCHEDULE_HOUR, SCHEDULE_MINUTE);
    timer = setTimeout(() => { void fire("schedule").finally(schedule); }, Math.max(1_000, at.getTime() - now().getTime()));
    timer.unref?.();
  };
  if (now().getTime() - options.service.lastFinishedAt() > 26 * 3_600_000) {
    const wait = catchUpWait(now(), options.catchUpDelayMs ?? 5 * 60_000, options.peak ?? isPeak, options.offPeak ?? nextOffPeak);
    catchUp = setTimeout(() => { void fire("catch-up"); }, Math.max(1_000, wait));
    catchUp.unref?.();
  }
  schedule();
  return () => { stopped = true; clearTimeout(timer); clearTimeout(catchUp); };
}
