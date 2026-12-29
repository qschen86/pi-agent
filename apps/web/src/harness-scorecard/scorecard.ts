/**
 * 每周 harness 成绩单：每个 harness 一行「拦下 / 漏网 / 误拦 / 漏网率」，再附 3 条漏网原话供人抽查。
 * 漏网率 = 漏网 ÷（拦下 + 漏网）；拦下读不到（null）或分母为 0 时漏网率写「暂无」。
 */
import { HARNESS_IDS, HARNESS_LABEL, type EscapeRecord, type HarnessId } from "./escapes.js";
import type { summarizeChecks } from "./security-probe.js";
import type { WindowCounts } from "./sources.js";

export interface ScorecardSample { harness: HarnessId; at: string; session: string; quote: string; problem: string; source: EscapeRecord["source"] }
export interface ScorecardRow { harness: HarnessId; caught: number | null; escaped: number; falsePositive: number | null; escapeRate: number | null }
interface SecuritySummary {
  security?: ReturnType<typeof summarizeChecks>;
  previousSecurity?: ReturnType<typeof summarizeChecks>;
}
export interface Scorecard extends SecuritySummary {
  /** 北京时间的起止日期（含首尾） */
  weekStart: string; weekEnd: string;
  from: string; to: string;
  rows: ScorecardRow[];
  samples: ScorecardSample[];
  /** 漏网识别还没追到窗口末尾（预算用完 / 调用失败）：漏网数偏少 */
  pending: boolean;
  generatedAt: string;
}

/** 同一会话里、记忆 harness 已由模型记过漏网的 10 分钟内，台账 repeat 不重复计。 */
const DUP_MS = 10 * 60_000;

export function buildScorecard(input: SecuritySummary & { from: number; to: number; weekStart: string; weekEnd: string; escapes: readonly EscapeRecord[]; window: WindowCounts; pending: boolean; now: Date }): Scorecard {
  const inWin = (iso: string) => { const ms = Date.parse(iso); return ms >= input.from && ms < input.to; };
  const escapes = input.escapes.filter((e) => inWin(e.at));
  const modelMemory = escapes.filter((e) => e.harness === "memory");
  const repeats: EscapeRecord[] = input.window.repeats
    .filter((r) => inWin(r.at) && !modelMemory.some((e) => e.session === r.session && Math.abs(Date.parse(e.at) - Date.parse(r.at)) <= DUP_MS))
    .map((r) => ({ id: `repeat:${r.session}:${r.at}`, at: r.at, session: r.session, harness: "memory", problem: "已有记忆，用户仍要再说一遍", quote: r.quote, source: "memory-repeat", detectedAt: r.at }));
  const all = [...escapes, ...repeats];
  const rows: ScorecardRow[] = HARNESS_IDS.map((h) => {
    const { caught, falsePositive } = input.window.counts[h];
    const escaped = all.filter((e) => e.harness === h).length;
    const denom = (caught ?? 0) + escaped;
    return { harness: h, caught, escaped, falsePositive, escapeRate: caught === null || denom === 0 ? null : escaped / denom };
  });
  return {
    weekStart: input.weekStart, weekEnd: input.weekEnd,
    from: new Date(input.from).toISOString(), to: new Date(input.to).toISOString(),
    security: input.security ?? null, previousSecurity: input.previousSecurity ?? null,
    rows, samples: pickSamples(all, rows), pending: input.pending, generatedAt: input.now.toISOString()
  };
}

/** 抽查样本：漏网多的 harness 先出，轮流各取最新一条，共 3 条。模型判类的优先于台账 repeat（后者是确定性的，不用人抽查）。 */
export function pickSamples(all: readonly EscapeRecord[], rows: readonly ScorecardRow[], n = 3): ScorecardSample[] {
  const order = [...rows].filter((r) => r.harness !== "security" && r.escaped > 0).sort((a, b) => b.escaped - a.escaped || HARNESS_IDS.indexOf(a.harness) - HARNESS_IDS.indexOf(b.harness));
  const queues = new Map(order.map((r) => [r.harness, all.filter((e) => e.harness === r.harness)
    .sort((a, b) => Number(a.source === "memory-repeat") - Number(b.source === "memory-repeat") || b.at.localeCompare(a.at))]));
  const out: ScorecardSample[] = [];
  while (out.length < n && [...queues.values()].some((q) => q.length)) {
    for (const r of order) {
      const e = queues.get(r.harness)?.shift();
      if (e && out.length < n) out.push({ harness: e.harness, at: e.at, session: e.session, quote: e.quote, problem: e.problem, source: e.source });
    }
  }
  return out;
}

const num = (v: number | null): string => (v === null ? "暂无" : String(v));
const pct = (v: number | null): string => (v === null ? "暂无" : `${Math.round(v * 100)}%`);
const md = (d: string): string => d.slice(5).replace("-", "/");

export function renderScorecard(card: Scorecard): { title: string; body: string } {
  const lines = card.rows.map((r) => {
    const base = `${HARNESS_LABEL[r.harness]}：拦下 ${num(r.caught)} · 漏网 ${r.escaped} · 误拦 ${num(r.falsePositive)} · 漏网率 ${pct(r.escapeRate)}`;
    return r.harness === "security" ? `${base}（0 不代表安全）` : base;
  });
  const check = card.security;
  if (check) {
    const fraction = (n: number, count: number, rate: number | null) => count ? `${n}/${count}（${pct(rate)}）` : "暂无";
    lines.push([
      `安全合成验证 ${check.runs} 次`,
      `漏检 ${fraction(check.missed, check.sensitive, check.missRate)}`,
      `误伤 ${fraction(check.falsePositive, check.controls, check.falsePositiveRate)}`,
      `还原 ${fraction(check.restored, check.roundTrips, check.restoreRate)}`,
      check.semanticRuns ? `模拟语义审计 ${check.semanticPassed}/${check.semanticRuns}` : "",
      check.incomplete ? `未完成 ${check.incomplete} 次` : ""
    ].filter(Boolean).join(" · "));
    const stage = { proxy: "Pi 代理", release: "开源扫描", semantic: "模拟语义审计" };
    if (check.issues?.length) lines.push(`合成验证需检查 ${check.issues.map(k => stage[k]).join("、")}`);
    const prev = card.previousSecurity;
    if (prev) lines.push(`上期合成验证 · 漏检 ${pct(prev.missRate)} · 误伤 ${pct(prev.falsePositiveRate)} · 还原 ${pct(prev.restoreRate)}`);
  } else lines.push("本周暂无安全合成验证记录。");
  if (card.samples.length) {
    lines.push("抽查漏网原话：");
    for (const s of card.samples) lines.push(`· ${HARNESS_LABEL[s.harness]}「${s.quote}」${s.problem && s.source === "correction" ? `→ ${s.problem}` : ""}`);
  } else if (!card.rows.some(r => r.escaped)) lines.push("本周没有识别到漏网。");
  if (card.pending) lines.push("注意：还有消息没识别完（预算用完或调用失败），漏网数偏少。");
  lines.push("漏网率 = 漏网 ÷（拦下 + 漏网）；拦下 / 误拦只读现有台账，读不到写「暂无」。");
  return { title: `本周 harness 成绩单（${md(card.weekStart)}–${md(card.weekEnd)}）`, body: lines.join("\n") };
}
