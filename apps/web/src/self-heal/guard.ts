/**
 * 上线监护只使用线上链路的结构化证据。工具、部署、规则、测试的统计桶没有生产异常栈，
 * 仍走原来的夜检。分诊文字只用来提示修复会话复核，不能授权撤回。
 */
import type { Finding, FixGuard } from "./store.js";
import type { IntakeItem } from "./intake.js";

export const GUARD_MS = 24 * 3_600_000;
export const GUARD_GRACE_MS = 30 * 60_000;
/** 同一新指纹的最低次数，不跨指纹或 episode 相加。 */
export const GUARD_MIN_ERRORS = 3;
const LOOKBACK_MS = 14 * 86_400_000;

const sourceFile = (path: string) => /\.[cm]?[jt]sx?$/.test(path)
  && !/(^|\/)(?:test|tests|__tests__|docs|fixtures)\/|\.(?:test|spec)\./.test(path);

/** 仅供二次诊断提示，不能用作撤回依据。 */
const GENERIC = new Set(["index", "main", "service", "store", "routes", "route", "utils", "util", "types", "type", "test", "app", "server", "client", "config", "common", "shared", "helpers", "helper", "styles", "style", "constants", "readme", "changelog", "settings", "schema", "schemas"]);
export function moduleTokens(files: readonly string[]): string[] {
  const out = new Set<string>();
  for (const f of files.filter(sourceFile)) {
    const base = f.split("/").pop()!.replace(/\.[^.]+$/, "").toLowerCase();
    if (base.length >= 5 && !GENERIC.has(base)) out.add(base);
  }
  return [...out];
}

/** 用已有的链路修复任务核查因果，不另外开会话、不改变预算和分诊结论。 */
export function withGuardReview(item: IntakeItem, findings: readonly Finding[], nowMs: number, faultFrame?: string): IntakeItem {
  if (item.source !== "trace" || !item.impact?.firstSeen) return item;
  const first = Date.parse(item.impact.firstSeen);
  if (!Number.isFinite(first) || first > nowMs) return item;
  const terms = new Set([item.title, item.plan.rootCause, ...item.plan.proposal].join(" ").toLowerCase()
    .match(/[\w-]+(?:\.[\w-]+)*/g)?.map((word) => word.replace(/\.[cm]?[jt]sx?$/, "")));
  const keys = new Set([item.key, ...(item.members ?? [])]);
  const file = faultFrame?.replace(/:\d+$/, "");
  const refs: string[] = [];
  for (const f of findings) {
    const g = f.guard;
    if (g?.status !== "watching" || !g.head || f.result !== "fixed" || f.parentId
        || first < Date.parse(g.since) + GUARD_GRACE_MS || nowMs >= Date.parse(g.until)
        || keys.has(f.key) || f.members?.some((k) => keys.has(k))) continue;
    const token = file && g.files.includes(file) ? faultFrame : moduleTokens(g.files).find((t) => terms.has(t));
    if (token) refs.push(`${g.head.slice(0, 12)}（${token}）`);
  }
  if (!refs.length) return item;
  const check = `二次诊断：核对近期上线的 ${refs.slice(0, 3).join("、")} 与异常栈、复现结果及改动行，确认因果再修复。仅名称相关不得撤回。`;
  return { ...item, analysis: [...item.analysis, check], plan: { ...item.plan, proposal: [check, ...item.plan.proposal] } };
}

export interface GuardTrace {
  fingerprint: string;
  /** 分诊按真实事件栈顶生成，格式为仓库相对路径:行。 */
  faultFrame?: string;
  firstSeen?: string;
  lastSeen: string;
  occurrences: number;
  triage?: { verdict: string; confidence: string };
  status?: string;
}

export interface GuardInput {
  sinceMs: number;
  nowMs: number;
  files: readonly string[];
  ownKeys: readonly string[];
  traces?: readonly GuardTrace[];
  /** 同文件在多个监护窗口内有改动，不能把同一故障归给其中任何一次。 */
  others?: readonly FixGuard[];
}

export interface GuardHit { fingerprint: string; reason: string; count: number }

export function regressionSignals(input: GuardInput): GuardHit[] {
  const from = input.sinceMs + GUARD_GRACE_MS;
  if (!(input.nowMs >= from && input.nowMs < input.sinceMs + GUARD_MS)) return [];
  const files = new Set(input.files.filter(sourceFile));
  if (!files.size) return [];
  const excluded = new Set(input.ownKeys);
  const hits = new Map<string, GuardHit>();
  for (const t of input.traces ?? []) {
    const first = Date.parse(t.firstSeen ?? "");
    const last = Date.parse(t.lastSeen);
    // 同一指纹可能有旧 episode。上线前或宽限期内见过的指纹，不因另开一条而变新。
    if (first < from && last >= input.sinceMs - LOOKBACK_MS) excluded.add(t.fingerprint);
    if (!(first >= from && last >= first && last <= input.nowMs) || !t.fingerprint
        || !Number.isSafeInteger(t.occurrences) || t.occurrences < GUARD_MIN_ERRORS) continue;
    if (t.status !== "fix_proposed" || t.triage?.verdict !== "fix" || !["high", "medium"].includes(t.triage.confidence)) continue;
    const frame = /^([\w./-]+):[1-9]\d*$/.exec(t.faultFrame ?? "");
    if (!frame || !files.has(frame[1]!)) continue;
    if (input.others?.some(g => Date.parse(g.since) <= last && first < Date.parse(g.until) && g.files.includes(frame[1]!))) continue;
    hits.set(t.fingerprint, { fingerprint: t.fingerprint, count: t.occurrences, reason: `上线后新异常 ${t.fingerprint} 在 ${t.faultFrame} 出现 ${t.occurrences} 次，栈顶命中改动文件` });
  }
  for (const fp of excluded) hits.delete(fp);
  return [...hits.values()].sort((a, b) => b.count - a.count);
}
