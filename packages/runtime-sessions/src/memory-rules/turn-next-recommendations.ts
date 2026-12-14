import type { EnforcementRule, RuleVerdict, TurnEvidence } from "../memory-enforcement.js";

interface DeploySnapshot {
  queued?: Array<{ id?: string; sha?: string; requestedAt?: string }>;
  latest?: { sha?: string; outcome?: string; at?: string } | null;
}

interface DeployRequestFact {
  before?: DeploySnapshot | null;
  after?: DeploySnapshot | null;
  changed?: boolean;
  recentNotice?: "ok" | "failed" | null;
}

const SECTION_HEADING = /^(?:#{1,6}\s*|\*\*\s*)?(?:推荐下一步|推荐选项|下一步推荐|下一步建议|可选下一步)(?:\s*\*\*|[:：])?\s*$/;
const NEXT_HEADING = /^(?:#{1,6}\s+|\*\*[^*\n]+\*\*\s*$|---+\s*$)/;
const LIST_ITEM = /^(?:(\d+)[.、)]\s+|[-*]\s+)(.+)$/;

/** 提取回复末尾「推荐下一步 / 推荐选项」区块中的顶层列表项；没找到返回 null。 */
export function extractRecommendationItems(text: string): string[] | null {
  const lines = text.split(/\r?\n/);
  let start = -1;
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (/^(```|~~~)/.test(t)) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (SECTION_HEADING.test(t)) start = i;
  }
  if (start < 0) return null;
  const items: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (NEXT_HEADING.test(trimmed)) break;
    // 缩进子项不算顶层推荐条数
    if (/^\s{2,}/.test(raw)) continue;
    const m = LIST_ITEM.exec(trimmed);
    if (m) items.push(m[2]!.trim());
    else if (items.length > 0) break;
  }
  return items.length ? items : null;
}

function deployOutcomeOf(ev: TurnEvidence): "ok" | "failed" | null {
  const raw = ev.facts?.["deploy-request"];
  if (!raw || typeof raw !== "object") return null;
  const f = raw as DeployRequestFact;
  if (f.recentNotice === "ok" || f.recentNotice === "failed") return f.recentNotice;
  if (f.changed === true) {
    const bLatest = f.before?.latest ?? null;
    const aLatest = f.after?.latest ?? null;
    if (aLatest && JSON.stringify(bLatest) !== JSON.stringify(aLatest)) {
      if (aLatest.outcome === "ok") return "ok";
      if (aLatest.outcome === "failed") return "failed";
    }
  }
  return null;
}

export const rule: EnforcementRule = {
  id: "turn-next-recommendations",
  title: "推荐选项：最多 3 条且按部署结果优先推荐",
  description:
    "适合记录「每轮结束后给出的推荐选项最多 3 条，且部署成功时第一条推荐归档会话、部署失败时第一条推荐重新部署」这类要求。不涉及推荐选项条数或部署后首条排序的记忆不要挂。",
  node: "turn-end",
  probes: ["deploy-request"],
  scope:
    [
      "什么时候查：最终回复末尾包含「推荐下一步 / 推荐选项」列表区块时检查",
      "查哪两处：",
      "· 推荐选项区块的顶层条数是否不超过 3 条",
      "· 当 facts.deploy-request 明确显示本会话刚经历部署成功或部署失败时，第一条推荐是否对应「归档会话」或「重新部署」",
      "不算违规：没有「推荐下一步 / 推荐选项」区块的简短确认（如 DONE）、未读取到明确部署结果时的普通排序、正文里的普通分点说明"
    ].join("\n"),
  criteria:
    [
      "通过：",
      "· 推荐选项区块顶层条目数 ≤ 3 条",
      "· 若 facts.deploy-request 明确指示部署成功，第 1 条推荐包含「归档」",
      "· 若 facts.deploy-request 明确指示部署失败，第 1 条推荐包含「重新部署」或「重试部署」"
    ].join("\n"),
  feedback:
    [
      "1. 将末尾「推荐下一步 / 推荐选项」精简至最多 3 条，按优先级取前 3",
      "2. 若本轮承接的是部署成功结果，将第 1 条设为「归档会话」；若为部署失败结果，将第 1 条设为「重新部署」",
      "3. 固定操作保持稳定统一的称呼"
    ].join("\n"),
  fits: (statement) =>
    /推荐选项[\s\S]{0,60}(?:最多\s*3|归档|重新部署)|部署成功[\s\S]{0,30}归档[\s\S]{0,30}部署失败[\s\S]{0,30}重新部署/.test(statement),
  applies(ev) {
    return extractRecommendationItems(ev.assistantText) !== null;
  },
  check(ev): RuleVerdict {
    const items = extractRecommendationItems(ev.assistantText);
    if (!items) return { pass: true };
    const problems: string[] = [];
    if (items.length > 3) {
      problems.push(`末尾推荐选项给出了 ${items.length} 条，超过了最多 3 条的上限。`);
    }
    const outcome = deployOutcomeOf(ev);
    const first = items[0] ?? "";
    if (outcome === "ok" && !/归档/.test(first)) {
      problems.push(`本会话刚部署成功，推荐选项第 1 条为「${first.slice(0, 40)}」，未优先推荐「归档会话」。`);
    } else if (outcome === "failed" && !/(?:重新部署|重试部署|再次部署)/.test(first)) {
      problems.push(`本会话刚部署失败，推荐选项第 1 条为「${first.slice(0, 40)}」，未优先推荐「重新部署」。`);
    }
    if (!problems.length) return { pass: true };
    return {
      pass: false,
      problem: problems.join("\n"),
      fix: [
        "1. 将末尾「推荐下一步 / 推荐选项」控制在 1–3 条，按优先级取前 3；",
        ...(outcome === "ok" ? ["2. 部署成功时将第 1 条推荐设为「归档会话」；"] : []),
        ...(outcome === "failed" ? ["2. 部署失败时将第 1 条推荐设为「重新部署」；"] : []),
        "3. 固定操作保持统一名称，不要在同场景换多种叫法。"
      ].join("\n")
    };
  }
};
