import { userVisiblePrompt } from "./platform-skills.js";
import { extractUserContent } from "./message-origin.js";
import { PHASE_PLAN_POLICY_VERSION, isTerminalPhaseStatus, settleUndeployablePhases, rollupParentStatuses, type PhaseItem, type SessionPhasePlan } from "./phase-plan.js";
import type { ProjectedEvent, SessionBinding } from "./types.js";

type Row = { title: string; original: string };
const clean = (s: string) => s.replace(/\*\*|`/g, "").trim();
const cells = (s: string) => s.trim().slice(1, -1).split("|").map(clean);
const code = (title: string) => /^P\d+(?:\.\d+)*(?![\d.])/i.exec(title)?.[0]?.toUpperCase();

// Only unambiguous delivery lists. Do not treat comparison tables, code examples or
// arbitrary numbered instructions as a scope approved by the user.
function deliveryRows(text: string, ids: Set<string>, allowNumbered: boolean): Row[] | undefined {
  const groups: Row[][] = [];
  const lines = text.split(/\r?\n/);
  let fence = "";
  let ordered: Row[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const mark = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) { if (!fence) fence = mark; else if (mark === fence) fence = ""; continue; }
    if (fence) continue;
    if (/^\|.*\|$/.test(line) && /^\s*\|[ :|-]+\|\s*$/.test(lines[i+1] ?? "")) {
      const [key, detail] = cells(line);
      if (!/^(阶段|优先级|切片|工作|任务|剩余工作|剩余项|交付项|批次)$/.test(key ?? "")) continue;
      const numbered = /^(阶段|优先级|切片|批次)$/.test(key!);
      const rows: Row[] = [];
      i++;
      while (/^\s*\|.*\|\s*$/.test(lines[i+1] ?? "")) {
        const original = lines[++i]!;
        const [a,b] = cells(original);
        if (!a || !b) return;
        const title = numbered && !/状态|进度/.test(detail ?? "") ? a + " " + b : a;
        rows.push({ title, original });
      }
      groups.push(rows);
      continue;
    }
    const slice = /^(?:\d+[.、)]\s*|[-*]\s*|#{1,4}\s*)?((?:切片\s*\d+|第[一二三四五六七八\d]+阶段|P\d+(?:\.\d+)*)(?:\s*[·：:—-]\s*|\s+)[^：:\n]+)/i.exec(clean(line));
    if (!slice && allowNumbered) {
      const m = /^(\d+)[.、)）]\s*(.+)$/.exec(clean(line));
      if (m) {
        if (m[1] === "1") { ordered = []; groups.push(ordered); }
        if (Number(m[1]) === ordered.length + 1) ordered.push({ title: m[2]!.split(/[：:]/)[0]!.trim(), original: lines[i]! });
      }
    }
    if (slice) {
      const group = groups.at(-1);
      const row = { title: slice[1]!.trim(), original: lines[i]! };
      if (group && !group[0]?.original.trim().startsWith("|")) group.push(row);
      else groups.push([row]);
    }
  }
  const candidates = groups.filter(g => g.length >= 2 && (!ids.size || !g.some(r => code(r.title)) || g.every(r => ids.has(code(r.title)!))));
  const rows = candidates[0];
  if (candidates.length !== 1 || !rows || rows.length > 8 || new Set(rows.map(r => r.title)).size !== rows.length) return;
  if (rows.some(r => !r.title || r.title.length > 96 || r.original.length > 2000 || /方案\s*[AB]|二选一|任选/.test(r.title))) return;
  return rows;
}

export function confirmedRows(user: string, previous: string): Row[] | undefined {
  const intent = user.replace(/(?:先不|暂不|不要)(?:提交|部署|发布|上线)(?:[、和或](?:提交|部署|发布|上线))?/g, "");
  if (!user || user.length > 2000 || /[?？]|只做|只改|只实施|仅做|先不|暂缓|暂不|不做|不要|取消|跳过|不同意|不确认|改为|改成|二选一|不按|别按/.test(intent)) return;
  if (!/按(?:照)?(?:原)?计划(?:继续|推进|执行|实施)|(?:顺序|依次|优先级|全部|分阶段|分批).{0,12}(?:推进|做|开始改|实施|执行)|^(?:好[的，, ]*)?开始改[。！! ]*$|确认按.{0,60}(?:推进|实施|执行)/.test(user)) return;
  const ids = new Set(user.match(/P\d+(?:\.\d+)*/gi)?.map(s => s.toUpperCase()));
  const allowNumbered = !!previous && /阶段|切片|分批|独立交付/.test(previous) && /按.{0,50}(?:计划|顺序)|依次|全做|分批|分阶段/.test(user);
  return deliveryRows(previous || user, ids, allowNumbered);
}

export function previousProposal(events: readonly ProjectedEvent[], before = Infinity): string {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.kind !== "message" || e.partial || e.subagent || (e.turnNo ?? 0) >= before) continue;
    if (e.role === "assistant" && e.text?.trim()) return e.text;
    if (e.role === "user") break;
  }
  return "";
}

/** Run synchronously with turn publication, including an upgrade's first user segment. */
export function captureConfirmedPlan(plan: SessionPhasePlan | undefined, goal: string, turnNo: number, user: string, previous: string): SessionPhasePlan | undefined {
  const rows = confirmedRows(user, previous);
  if (!rows) return plan;
  const now = new Date().toISOString();
  const items = (prefix: string): PhaseItem[] => rows.map((r,i) => ({
    id: prefix + (i+1), title: r.title, confirmedScope: r.original, status: "pending", sourceTurnNo: turnNo
  }));
  if (!plan) return { version: 1, confirmation: user, goal: goal.slice(0,60), phases: items("p"), sourceTurnNo: turnNo, createdAt: now, updatedAt: now, policyVersion: PHASE_PLAN_POLICY_VERSION };
  const parentCode = code(rows[0]!.title)?.match(/^(P\d+)\.\d+$/)?.[1];
  if (!parentCode || !rows.every(r => code(r.title)?.startsWith(parentCode + "."))) return plan;
  const parents = plan.phases.filter(p => code(p.title) === parentCode);
  const parent = parents[0];
  if (!parent || parents.length !== 1 || parent.children?.length || parent.manualLock || isTerminalPhaseStatus(parent.status)) return plan;
  const phases = plan.phases.map(p => p !== parent ? p : { ...p, childConfirmation: user, children: items(parent.id + "_"), updatedTurnNo: turnNo });
  return { ...plan, phases: rollupParentStatuses(phases), updatedAt: now, version: plan.version+1 };
}

/** Historical corrections require the complete ordered set of matching source IDs. */
export function restoreConfirmedTitles(plan: SessionPhasePlan, events: readonly ProjectedEvent[]): SessionPhasePlan {
  const next = structuredClone(plan);
  let changed = false;
  for (const group of [next.phases, ...next.phases.flatMap(p => p.children ? [p.children] : [])]) {
    const turn = group[0]?.sourceTurnNo;
    if (!turn || group.length < 2 || group.some(p => p.sourceTurnNo !== turn || p.confirmedScope || !code(p.title))) continue;
    const message = events.find(e => e.turnNo === turn && e.kind === "message" && e.role === "user" && e.source === "platform");
    if (!message) continue;
    const user = userVisiblePrompt(extractUserContent(message, { requireVerified: true }));
    const rows = confirmedRows(user, previousProposal(events, turn));
    if (!rows || rows.length !== group.length || new Set(rows.map(r => code(r.title))).size !== rows.length ||
      rows.some((r,i) => code(r.title) !== code(group[i]!.title))) continue;
    const parent = next.phases.find(p => p.children === group);
    group.forEach((p,i) => {
      if (p.manualLock || p.manualEditTurnNo !== undefined || p.evidence === "用户手动添加") return;
      if (parent) parent.childConfirmation = user;
      else next.confirmation = user;
      p.title = rows[i]!.title;
      p.confirmedScope = rows[i]!.original;
      changed = true;
    });
  }
  return changed ? { ...next, version: plan.version+1, updatedAt: new Date().toISOString() } : plan;
}

/** An archived worktree may be gone. Only trust the last request's verified result,
 * never an assistant's claim, a copied notice or a report followed by new work. */
export function repairHistoricalPlan(b: SessionBinding, plan: SessionPhasePlan, events: readonly ProjectedEvent[]): SessionPhasePlan {
  let next = restoreConfirmedTitles(plan, events);
  const turn = b.turns.at(-1);
  const round = b.deployRounds?.at(-1);
  if (b.archived && round && turn?.status === "completed" && turn.turnNo === plan.lastEvaluatedTurnNo
    && turn.origin?.producer === "harness.deploy-result" && turn.origin.verified && turn.origin.causedBy === "deploy:" + round.requestId
    && events.some(e => e.kind === "message" && e.role === "user" && e.key === "user:" + turn.clientMessageId && e.turnNo === turn.turnNo && e.source === "platform"
      && e.origin?.verified && e.origin.producer === turn.origin?.producer && e.origin.causedBy === turn.origin.causedBy
      && /^\[pi-agent 自动部署通知\] 已上线：[a-f0-9]{7,40}\b/i.test(e.text ?? ""))) {
    next = settleUndeployablePhases(next, { turnNo: turn.turnNo, evidence: "平台部署已上线" }).plan;
  }
  return next === plan ? plan : { ...next, policyVersion: PHASE_PLAN_POLICY_VERSION };
}
