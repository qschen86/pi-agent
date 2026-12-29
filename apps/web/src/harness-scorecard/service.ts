/**
 * harness 成绩单服务（docs/requirements/harness-scorecard）：
 * - 每晚北京时间 03:30 后：把水位之后的用户消息预筛 + 判类，漏网追加进 escapes/YYYY-MM.jsonl（北京月份，只追加）。
 *   首次运行回看 14 天；单晚花费上限 $0.1，用完停在批次边界，水位只推进到处理完的那条，剩下的下一晚接着来。
 * - 每周一北京时间 09:00 后：按上周一 00:00 至本周一 00:00（北京）出一份成绩单，发一条服务通知，并记进 scorecards.jsonl。
 * 蓝绿两个实例共用同一目录：调度只在线上槽位跑；通知 id 按周固定，重复发布会被通知库去重。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelInvocationPort } from "@pi-agent/model-port";
import { beijingDateKey, beijingDayStartMs, beijingParts } from "../platform-time.js";
import { dailyBeijingSchedule, registerPlatformScheduledTask } from "../platform-scheduled-tasks.js";
import type { SessionDigest } from "../memory/public/pipeline/types.js";
import { classifyEscapes, selectCandidates, type EscapeRecord } from "./escapes.js";
import { buildScorecard, renderScorecard, type Scorecard } from "./scorecard.js";
import { runSecurityProbe, summarizeChecks, type SecurityCheck } from "./security-probe.js";
import { readWindowCounts, type SourcePaths } from "./sources.js";

export const NIGHTLY_HOUR = 3, NIGHTLY_MINUTE = 30, WEEKLY_WEEKDAY = 1, WEEKLY_HOUR = 9;
export const DEFAULT_BUDGET_USD = 0.1, BACKFILL_DAYS = 14;
const DAY_MS = 86_400_000;

export interface NightlyRecord { at: string; since: string; candidates: number; processed: number; escapes: number; costUsd: number; stoppedForBudget?: boolean; error?: string }
export interface ScorecardState {
  /** 已识别到的用户消息时间（不含之后的）；没有就是还没跑过，首次回看 BACKFILL_DAYS 天 */
  watermark?: string;
  lastNightlyDate?: string;
  lastNightly?: NightlyRecord;
  /** 最近一次发出成绩单的那周（周一的北京日期） */
  lastWeekly?: string;
  /** 最近两周的合成验证。只记时间、计数和完成状态。 */
  securityChecks?: SecurityCheck[];
}

export interface HarnessScorecardDeps {
  dir: string;
  sources: SourcePaths;
  /** 读 since 之后有新消息的会话（默认实现见 main.ts：按事件文件修改时间缩小范围再走记忆采集） */
  capture: (since: string) => SessionDigest[];
  port?: ModelInvocationPort;
  securityProbe?: "proxy" | "full";
  checkPrivacyConfig?: () => void;
  notify: (n: { id: string; title: string; body: string }) => void;
  now?: () => Date;
  budgetUsd?: number;
  log?: (m: string) => void;
}

const monthOf = (iso: string): string => beijingDateKey(iso).slice(0, 7);
const addDays = (day: string, n: number): string => beijingDateKey(beijingDayStartMs(day) + n * DAY_MS);

/** 「上周」的北京日期范围：本周一往前 7 天到本周日。 */
export function lastWeekWindow(now: Date): { weekStart: string; weekEnd: string; from: number; to: number } {
  const p = beijingParts(now)!;
  const monday = addDays(beijingDateKey(now), -((p.weekday + 6) % 7));
  const weekStart = addDays(monday, -7);
  return { weekStart, weekEnd: addDays(monday, -1), from: beijingDayStartMs(weekStart), to: beijingDayStartMs(monday) };
}

export class HarnessScorecardService {
  private running: Promise<NightlyRecord> | null = null;
  private readonly now: () => Date;
  constructor(private readonly deps: HarnessScorecardDeps) { this.now = deps.now ?? (() => new Date()); }

  get escapesDir(): string { return join(this.deps.dir, "escapes"); }

  readState(): ScorecardState {
    try { return JSON.parse(readFileSync(join(this.deps.dir, "state.json"), "utf8")) as ScorecardState; } catch { return {}; }
  }
  private writeState(next: ScorecardState): void {
    mkdirSync(this.deps.dir, { recursive: true });
    const file = join(this.deps.dir, "state.json"), tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2)); renameSync(tmp, file);
  }

  /** [from, to) 之间的漏网记录（按北京月份读文件）。 */
  readEscapes(from: number, to: number): EscapeRecord[] {
    if (!existsSync(this.escapesDir)) return [];
    const months = new Set<string>();
    for (let t = from; t < to + DAY_MS; t += DAY_MS) months.add(monthOf(new Date(Math.min(t, to)).toISOString()));
    const out: EscapeRecord[] = [];
    for (const f of readdirSync(this.escapesDir).filter((x) => /^\d{4}-\d{2}\.jsonl$/.test(x) && months.has(x.slice(0, 7)))) {
      for (const line of readFileSync(join(this.escapesDir, f), "utf8").split("\n")) {
        if (!line.trim()) continue;
        try { const r = JSON.parse(line) as EscapeRecord; const ms = Date.parse(r.at); if (ms >= from && ms < to) out.push(r); } catch { /* 坏行跳过 */ }
      }
    }
    return out;
  }

  private append(records: readonly EscapeRecord[]): number {
    if (!records.length) return 0;
    mkdirSync(this.escapesDir, { recursive: true });
    const from = Math.min(...records.map((r) => Date.parse(r.at)));
    const known = new Set(this.readEscapes(from - DAY_MS, this.now().getTime() + 366 * DAY_MS).map((r) => r.id));
    let n = 0;
    for (const r of records) {
      if (known.has(r.id)) continue;
      known.add(r.id); n++;
      appendFileSync(join(this.escapesDir, `${monthOf(r.at)}.jsonl`), `${JSON.stringify(r)}\n`);
    }
    return n;
  }

  /** 识别水位之后的漏网。同一时间只跑一个。 */
  runNightly(): Promise<NightlyRecord> {
    if (this.running) return this.running;
    this.running = this.nightly().finally(() => { this.running = null; });
    return this.running;
  }

  private async nightly(): Promise<NightlyRecord> {
    const now = this.now(), until = now.toISOString();
    const state = this.readState();
    const since = state.watermark ?? new Date(now.getTime() - BACKFILL_DAYS * DAY_MS).toISOString();
    const rec: NightlyRecord = { at: until, since, candidates: 0, processed: 0, escapes: 0, costUsd: 0 };
    const day = beijingDateKey(now);
    const securityChecks = (state.securityChecks ?? []).filter(c => beijingDateKey(c.at) !== day).slice(-14);
    if (this.deps.securityProbe) {
      const probe = await runSecurityProbe(this.deps.securityProbe === "full");
      securityChecks.push({ at: until, ...probe });
    }
    let watermark = since;
    try {
      const candidates = selectCandidates(this.deps.capture(since), since, until);
      rec.candidates = candidates.length;
      if (!candidates.length) watermark = until;
      else if (!this.deps.port) rec.error = "没有可用的模型";
      else {
        const r = await classifyEscapes({ port: this.deps.port, candidates, budgetUsd: this.deps.budgetUsd ?? DEFAULT_BUDGET_USD, now: this.now });
        rec.processed = r.processed; rec.costUsd = Math.round(r.costUsd * 1e6) / 1e6; rec.escapes = this.append(r.records);
        if (r.stoppedForBudget) rec.stoppedForBudget = true;
        if (r.error) rec.error = r.error;
        // 全部处理完：推进到本次采集时刻；没处理完：推进到最后一条处理过的候选（之后的下一晚接着来）
        watermark = r.processed >= candidates.length ? until : r.processed > 0 ? candidates[r.processed - 1]!.at : since;
      }
    } catch (e) { rec.error = (e as Error).message.slice(0, 300); }
    this.writeState({ ...this.readState(), watermark, lastNightlyDate: day, lastNightly: rec, securityChecks });
    if (rec.error) this.deps.log?.(`漏网识别没跑完：${rec.error}`);
    return rec;
  }

  /** 按窗口出成绩单（不发通知）。 */
  scorecard(win: { weekStart: string; weekEnd: string; from: number; to: number }): Scorecard {
    const state = this.readState();
    return buildScorecard({
      security: summarizeChecks(state.securityChecks ?? [], win.from, win.to),
      previousSecurity: summarizeChecks(state.securityChecks ?? [], win.from - (win.to - win.from), win.from),
      ...win, escapes: this.readEscapes(win.from, win.to), window: readWindowCounts(this.deps.sources, win.from, win.to),
      pending: !state.watermark || Date.parse(state.watermark) < Math.min(win.to, this.now().getTime()), now: this.now()
    });
  }

  /** 每周一 09:00 后发上周的成绩单；这周发过就不再发。 */
  flushWeekly(): Scorecard | null {
    const now = this.now(), p = beijingParts(now);
    if (!p || p.weekday !== WEEKLY_WEEKDAY || p.hour < WEEKLY_HOUR) return null;
    const win = lastWeekWindow(now);
    const state = this.readState();
    if (state.lastWeekly === win.weekStart) return null;
    const card = this.scorecard(win);
    const { title, body } = renderScorecard(card);
    this.deps.notify({ id: `harness-scorecard:${win.weekStart}`, title, body });
    mkdirSync(this.deps.dir, { recursive: true });
    appendFileSync(join(this.deps.dir, "scorecards.jsonl"), `${JSON.stringify(card)}\n`);
    this.writeState({ ...this.readState(), lastWeekly: win.weekStart });
    return card;
  }

  /** 调度的一拍：到点先补当天的识别，再看要不要发周报。 */
  async tick(): Promise<void> {
    const now = this.now(), p = beijingParts(now);
    try { this.deps.checkPrivacyConfig?.(); } catch { this.deps.log?.("无法检查脱敏配置或发送告警"); }
    if (p && p.hour * 60 + p.minute >= NIGHTLY_HOUR * 60 + NIGHTLY_MINUTE && this.readState().lastNightlyDate !== beijingDateKey(now)) await this.runNightly();
    this.flushWeekly();
  }

  /** 接口用：状态 + 最近 7 天的滚动预览 + 上一份发出的成绩单。 */
  snapshot(): { state: ScorecardState; preview: Scorecard; last: Scorecard | null } {
    const now = this.now(), to = now.getTime(), from = to - 7 * DAY_MS;
    const preview = this.scorecard({ weekStart: beijingDateKey(from), weekEnd: beijingDateKey(to), from, to });
    let last: Scorecard | null = null;
    try {
      const lines = readFileSync(join(this.deps.dir, "scorecards.jsonl"), "utf8").trim().split("\n").filter(Boolean);
      if (lines.length) last = JSON.parse(lines.at(-1)!) as Scorecard;
    } catch { /* 还没发过 */ }
    if (last?.samples) last.samples = last.samples.filter(s => s.harness !== "security");
    return { state: this.readState(), preview, last };
  }
}

/** 默认采集：只读事件文件在 since 之后改过的会话，避免每晚把全部会话账本读一遍。 */
export function changedSessionIds(eventsDir: string, since: string): string[] {
  const after = Date.parse(since) - 60_000;
  let files: string[] = [];
  try { files = readdirSync(eventsDir).filter((f) => f.endsWith(".jsonl")); } catch { return []; }
  const out: string[] = [];
  for (const f of files) { try { if (statSync(join(eventsDir, f)).mtimeMs >= after) out.push(f.slice(0, -6)); } catch { /* 文件刚被删 */ } }
  return out;
}

export function startHarnessScorecardScheduler(options: { service: HarnessScorecardService; isServing: () => Promise<boolean>; intervalMs?: number; firstDelayMs?: number; log?: (m: string) => void }): () => void {
  registerPlatformScheduledTask({
    id: "harness-scorecard", app: "平台", scene: "自愈", name: "harness 成绩单",
    schedule: dailyBeijingSchedule(NIGHTLY_HOUR, NIGHTLY_MINUTE), source: "apps/web/src/harness-scorecard/service.ts", billing: "deepseek",
    description: "每晚识别各 harness 的漏网并用合成样本验证安全防护，每周一 9 点发上周成绩单"
  });
  let stopped = false, busy = false;
  const fire = async () => {
    if (stopped || busy) return;
    busy = true;
    try { if (await options.isServing()) await options.service.tick(); }
    catch (e) { options.log?.(`harness 成绩单失败：${(e as Error).message}`); }
    finally { busy = false; }
  };
  const first = setTimeout(() => { void fire(); }, options.firstDelayMs ?? 2 * 60_000);
  const timer = setInterval(() => { void fire(); }, options.intervalMs ?? 10 * 60_000);
  first.unref?.(); timer.unref?.();
  return () => { stopped = true; clearTimeout(first); clearInterval(timer); };
}
