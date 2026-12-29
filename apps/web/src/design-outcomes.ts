// 设计反馈只留结构化判定和会话轮次。保留原话的位置，不复制消息、截图和自由文本到跨会话提示词。
import { appendFileSync, mkdirSync } from "node:fs";
import { cached, jsonLines } from "./design-log.js";
import { join } from "node:path";
import type { PlatformDesignCandidate } from "@pi-agent/runtime-sessions";
import type { ReviewQuality } from "./design-review-issues.js";

const patterns = [
  [/减少层级|少一层|不要套卡|不要嵌套/, "减少嵌套层级"],
  [/低频.{0,6}(?:隐藏|收起)|按需展示|默认收起/, "低频信息默认收起"],
  [/突出主操作|突出主信息|主次分明/, "突出主信息与主操作"],
  [/轻量加载|加载.{0,6}不(?:占|增)/, "加载提示不额外占位"],
  [/扁平标签|标签.{0,6}扁平/, "页内标签保持扁平"],
  [/单行横滑|一行横滑|不换行/, "长内容单行横滑"],
] as const;
type Kind = "confirm" | "reject" | "amend" | "prefer" | "missed" | "incident";
interface Feedback {
  at: string; kind: Kind; session: string; runId: string; appId: string; fingerprint: string;
  direction: string; turnNo?: number; item?: number; topics?: number[];
}
const file = (dir: string) => join(dir, "feedback.jsonl");
export function writeDesignFeedback(dir: string, row: Feedback) {
  try { mkdirSync(dir, { recursive: true }); appendFileSync(file(dir), JSON.stringify(row) + "\n"); }
  catch { /* 统计不可用不能阻止派发、授权 */ }
}

export interface FeedbackTurn { session: string; turnNo: number; prompt: string; candidates: PlatformDesignCandidate[] }

/** 只认本会话已有的明确对象。不选 A 不能推断为否决 A，普通聊天也不推断为设计偏好。 */
export function recordDesignOpinions(dir: string, turn: FeedbackTurn, now = new Date()) {
  const text = turn.prompt.trim().slice(0, 20000);
  const annotation = text.startsWith("【设计稿标注】");
  const run = text.split("\n", 1)[0]?.match(/ui-\d{8}-\d{4}-[a-z0-9]{4}/)?.[0];
  const c = turn.candidates.find((v) => v.runId === run);
  if (!c || !run) return;
  const record = (direction: string, detail: string, item?: number) => {
    if (!c.directions?.some((d) => d.id === direction)) return;
    const kind: Kind | undefined = /^(?:否决|放弃|不要这个方案)/.test(detail) ? "reject"
      : /^漏报[：:]/.test(detail) ? "missed" : /^上线后问题[：:]/.test(detail) ? "incident"
      : /^(?:偏好|我喜欢|保留|喜欢)/.test(detail) ? "prefer" : annotation || /^修改/.test(detail) ? "amend" : undefined;
    if (!kind) return;
    const topics = patterns.flatMap(([re], i) => re.test(detail) ? [i] : []);
    writeDesignFeedback(dir, { at: now.toISOString(), session: turn.session, turnNo: turn.turnNo, runId: run,
      appId: c.appId, direction, fingerprint: c.version, kind, topics, ...(item ? { item } : {}) });
  };
  if (!annotation) {
    const m = /^ui-\d{8}-\d{4}-[a-z0-9]{4}\s+(否决|放弃|修改|偏好|喜欢|漏报|上线后问题)方案\s*([\w-]+)(?:[：:，,\s]+(.*))?$/.exec(text);
    if (m) record(m[2]!, m[1] + "：" + (m[3] ?? ""));
    return;
  }
  let direction = "", item = 0;
  for (const line of text.split("\n")) {
    const view = /^画面 \d+.*?：方案 ([\w-]+) /.exec(line);
    if (view) { direction = view[1]!; item = 0; }
    const index = /^(\d+)\. /.exec(line);
    if (index) item = Number(index[1]);
    if (item && line.startsWith("   问题：")) { record(direction, line.slice(6).trim(), item); item = 0; }
  }
}

interface Draft { at: string; appId: string; session: string; requirementKey?: string; runId: string; fingerprint: string; fidelity?: string; state: string }
interface Comparison {
  at: string; grant: string; valid: boolean; appId: string; session: string; turnNo?: number; runId: string; direction: string;
  items: Array<{ status: string; screen: string; route?: string; viewport: string; theme: string; state: string; ratio?: number }>;
}
interface Gate { at: string; claim?: string; status: string }
function rows<T extends { at: string }>(path: string, since: number): T[] {
  return cached(path, jsonLines, [], "outcomes").filter((r) => typeof r.at === "string" && Date.parse(r.at) >= since) as T[];
}
function decisions(dir: string, since: number) {
  const all = rows<Feedback>(file(dir), since);
  return [...new Map(all.map((r) => [JSON.stringify([r.session, r.turnNo, r.runId, r.fingerprint, r.direction, r.kind, r.item]), r])).values()];
}

/** 固定词表 + 至少两份不同需求明确表达喜欢并确认该方向。未选中的方向不贡献偏好。 */
export function designGuidance(dir: string, appIds: readonly string[], now = Date.now()): string[] {
  if (!appIds.length) return [];
  const since = now - 90 * 86400000;
  const feedback = decisions(dir, since);
  if (!feedback.some((r) => r.kind === "prefer")) return [];
  const drafts = rows<Draft>(join(dir, "events.jsonl"), since);
  return appIds.flatMap((app) => {
    if (!/^[\w.-]{1,80}$/.test(app)) return [];
    const votes = new Map<number, Set<string>>();
    for (const r of feedback.filter((x) => x.appId === app && x.kind === "prefer")) {
      const match = (x: Feedback) => x.appId === app && x.session === r.session && x.runId === r.runId && x.direction === r.direction && x.fingerprint === r.fingerprint;
      if (!feedback.some((x) => match(x) && x.kind === "confirm") || feedback.some((x) => match(x) && x.kind === "reject")) continue;
      const key = drafts.find((d) => d.session === r.session && d.runId === r.runId && d.appId === app && d.fingerprint?.startsWith(r.fingerprint))?.requirementKey;
      if (!key) continue;
      for (const topic of r.topics ?? []) {
        const set = votes.get(topic) ?? new Set<string>();
        set.add(key); votes.set(topic, set);
      }
    }
    return patterns.flatMap(([, label], i) => (votes.get(i)?.size ?? 0) >= 2 ? [`${app} 的历史偏好（仅供参考，以本轮要求和合同为准）：${label}`] : []);
  }).slice(0, 3);
}

const rate = (n: number, total: number) => total ? n / total : null;
export function designOutcomes(diag: string, since: number, review?: ReviewQuality, activeGrants?: ReadonlySet<string>) {
  const dir = join(diag, "design-candidates");
  const feedback = decisions(dir, since);
  const drafts = rows<Draft>(join(dir, "events.jsonl"), since);
  const groups = new Map<string, Draft[]>();
  for (const d of drafts) {
    if (!d.session || !d.requirementKey || !d.fingerprint) continue;
    const key = JSON.stringify([d.session, d.appId, d.requirementKey]);
    const group = groups.get(key) ?? [];
    if (!group.some((p) => p.fingerprint === d.fingerprint)) group.push(d);
    groups.set(key, group);
  }
  let confirmed = 0, first = 0, rounds = 0, reworks = 0, recovered = 0, decided = 0;
  for (const group of groups.values()) {
    const related = (r: Feedback, d: Draft) => r.session === d.session && r.appId === d.appId && r.runId === d.runId && d.fingerprint?.startsWith(r.fingerprint);
    const hifi = group.filter((d) => d.fidelity === "hifi");
    const accepted = hifi.find((d) => feedback.some((r) => r.kind === "confirm" && related(r, d)));
    const revised = feedback.some((r) => ["reject", "amend"].includes(r.kind) && hifi[0] && related(r, hifi[0]));
    if (accepted || revised) decided++;
    if (accepted) {
      confirmed++; rounds += group.indexOf(accepted) + 1;
      const direction = feedback.find((r) => r.kind === "confirm" && related(r, accepted))!.direction;
      if (accepted === hifi[0] && !feedback.some((r) => ["reject", "amend"].includes(r.kind) && r.direction === direction && related(r, accepted))) first++;
    }
    for (const level of ["sketch", "hifi"]) {
      const versions = group.filter((d) => d.fidelity === level);
      if (versions.length < 2 || versions[0]!.state !== "needs-review") continue;
      reworks++;
      if (versions.at(-1)?.state === "accepted") recovered++;
    }
  }
  const compared = rows<Comparison>(join(dir, "fidelity.jsonl"), since);
  const latest = [...new Map(compared.map((r) => [r.grant, r])).values()].filter((r) => r.valid && Array.isArray(r.items));
  const frames = latest.flatMap((r) => r.items);
  // 过去的对照保留在历史分母。只把仍有效的授权差异交给管理首页，既不暴露文件路径，也不把缺图当成设计问题。
  const pendingComparisons = latest.filter((r) => activeGrants?.has(r.grant)).flatMap((r) =>
    r.items.filter((f) => f.status === "different").map((f) => ({
      at: r.at, grant: r.grant, session: r.session, turnNo: r.turnNo, appId: r.appId, runId: r.runId, direction: r.direction,
      screen: f.screen, route: f.route, viewport: f.viewport, theme: f.theme, state: f.state, ratio: f.ratio,
    })));
  const same = frames.filter((f) => f.status === "same").length, different = frames.filter((f) => f.status === "different").length;
  const gates = rows<Gate>(join(diag, "design-polish", "gate-runs.jsonl"), since);
  const count = (kind: Kind) => feedback.filter((r) => r.kind === kind).length;
  const missed = count("missed");
  return {
    pendingComparisons,
    choices: { confirmed, decided, first, firstRate: rate(first, decided), meanDrafts: rate(rounds, confirmed), rejected: count("reject"), amendments: count("amend") },
    rework: { reworks, recovered, rate: rate(recovered, reworks) },
    implementation: { same, different, missing: frames.length - same - different, rate: rate(same, same + different) },
    review: { judged: review?.judged ?? 0, falsePositives: review ? review.judged - review.agreed : null,
      falsePositiveRate: review?.rate == null ? null : 1 - review.rate, reportedMisses: missed,
      reportedMissRate: review && missed ? rate(missed, missed + review.agreed) : null },
    reportedAfterRelease: count("incident") || null,
    coverage: { runs: gates.length, verified: gates.filter((g) => g.claim === "verified").length, partial: gates.filter((g) => g.claim === "partial").length,
      unverified: gates.filter((g) => g.claim === "unverified").length, blocked: gates.filter((g) => g.status === "block").length },
  };
}
