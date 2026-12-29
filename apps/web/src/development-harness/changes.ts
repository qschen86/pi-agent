/**
 * 研发记录（docs/requirements/development-harness §P1a）：把已有的真实记录拼成「每项改动走到哪一步」，不新增状态机。
 *
 * - 一项改动 = 一个独立 worktree 会话，且有改动证据（部署记录，或分支上有提交）。直接用会话 ID，不另造 change ID。
 * - 阶段全部由事件推出来：会话绑定（创建、回合、worktree）、部署历史（when-idle/history.log）、
 *   自愈结论与诊断 finding（来源与修好没有）、会话分支头（还没部署的提交）。
 * - 只读：不写任何记录，不改任何流程；算一次的输入都由调用方给（Web 接口用内存里的会话存储，基线脚本直接读文件）。
 */
import { summarizeUsage, type UsageRecord } from "@pi-agent/runtime-sessions";
import type { DeployHistoryEntry } from "../deploy-history.js";

/**
 * 一个会话的 token 总量（含缓存读取）。Codex 的 input 已含缓存读取、有 total；
 * Claude 的输入、缓存读、缓存写分开记，没有 total，按四项相加。没有记录返回 undefined（不当 0）。
 */
export function tokensOf(records: UsageRecord[] | undefined): number | undefined {
  if (!records?.length) return undefined;
  const t = summarizeUsage(records).totals;
  return t.total ?? (((t.input ?? 0) + (t.cachedInput ?? 0) + (t.cacheCreation ?? 0) + (t.output ?? 0)) || undefined);
}

/* ------------------------------ 输入 ------------------------------ */

export interface BindingLike {
  platformSessionId: string;
  runtimeKind?: string;
  title?: string;
  /** 会话存储里是 { at, source }；兼容纯字符串 */
  createdAt?: string | { at: string };
  status?: string;
  archived?: boolean;
  internal?: boolean;
  noteRef?: { noteId: string };
  recommendationRef?: { taskId?: string };
  worktree?: { branch: string; baseCommit: string; removedAt?: string };
  turns?: Array<{ status?: string; startedAt?: string; endedAt?: string }>;
}
export interface OperationLike { kind: string; idempotencyKey?: string; platformSessionId?: string; createdAt?: string }

/** 会话的来源：自愈 / 诊断由各自的记录反查；推荐任务、待办看会话绑定；其余算人工发起 */
export type ChangeSource = "human" | "note" | "recommendation" | "self-heal" | "diagnostics";
export interface SourceLink { source: "self-heal" | "diagnostics"; ref: string; title?: string; status?: string }

export interface ChangeInputs {
  bindings: BindingLike[];
  operations: OperationLike[];
  deploys: DeployHistoryEntry[];
  /** 会话的 token 总量（读不到返回 undefined，不当 0） */
  tokens?: (sessionId: string) => number | undefined;
  /** 会话 → 自愈 / 诊断来源（linksFromFindings 生成） */
  links?: Map<string, SourceLink>;
  /** 分支名 → 当前提交（一次 git for-each-ref 读出，只用于还没部署的会话） */
  branchHeads?: Map<string, string>;
  /** 部署队列里还在等的会话 */
  pending?: Set<string>;
  now?: Date;
}

/* ------------------------------ 轮次来源 ------------------------------ */

export type TurnOrigin = "human" | "deploy" | "conflict" | "enforcement" | "quota" | "auto";

/**
 * 一轮由谁发起：按操作的幂等键前缀认。人直接发的是随机 UUID；排队消息是 q-<哈希>；
 * 其余前缀都是平台发的（部署结果回传、冲突自动解决、强约束续发、额度恢复续跑……）。
 */
export function turnOrigin(key: string | undefined): TurnOrigin {
  const k = key ?? "";
  if (/^(deploy-when-idle|deploy-gate|self-heal-deploy)-/.test(k)) return "deploy";
  if (/^deploy-resolve-/.test(k)) return "conflict";
  if (/^(me|dl|ur|dp|dd)-/.test(k)) return "enforcement";
  if (/^(qr|qh)-/.test(k)) return "quota";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k) || /^q-[0-9a-f]{32}$/.test(k)) return "human";
  return "auto";
}

/* ------------------------------ 输出 ------------------------------ */

export type ChangeStage =
  | "developing" | "committed" | "queued"
  | "gate_failed" | "design_gate" | "conflict" | "rejected" | "cancelled" | "expired"
  | "delivered" | "observing" | "verified" | "recurred";

export const STAGE_LABEL: Record<ChangeStage, string> = {
  developing: "研发中", committed: "已提交，未部署", queued: "排队部署",
  gate_failed: "门禁没过", design_gate: "界面检查没过", conflict: "集成冲突", rejected: "部署被拒绝", cancelled: "部署已取消", expired: "部署请求过期",
  delivered: "已上线", observing: "已上线，观察中", verified: "已验证修好", recurred: "修复后复发"
};
/** 没上线、停在这些阶段的改动是「卡住」：要么等人处理，要么被放弃 */
export const STUCK_STAGES: ReadonlySet<ChangeStage> = new Set(["gate_failed", "design_gate", "conflict", "rejected", "cancelled", "expired"]);
const LIVE_STAGES: ReadonlySet<ChangeStage> = new Set(["delivered", "observing", "verified", "recurred"]);
/** 研发 harness 列表的阶段分组：进行中 / 卡住 / 已上线 / 已归档。会话归档了还没上线的，不算卡住也不算进行中，单独归「已归档」。 */
export type ChangePhase = "active" | "stuck" | "live" | "archived";
export function phaseOf(stage: ChangeStage, archived = false): ChangePhase {
  if (LIVE_STAGES.has(stage)) return "live";
  if (archived) return "archived";
  return STUCK_STAGES.has(stage) ? "stuck" : "active";
}
/** 卡住：停在卡住阶段，且会话没归档 */
export const isStuck = (c: { archived: boolean; stage: ChangeStage }): boolean => !c.archived && STUCK_STAGES.has(c.stage);
/** 研发 harness「现在卡着的」：没归档，且卡住、已提交没部署或在排队 */
export const needsAttention = (c: { archived: boolean; stage: ChangeStage }): boolean =>
  !c.archived && (STUCK_STAGES.has(c.stage) || c.stage === "committed" || c.stage === "queued");

export interface ChangeDeploy { at: string; atMs: number; outcome: string; sha: string; note: string; requestedAtMs?: number }

export interface ChangeRecord {
  id: string;
  title: string;
  runtime: string;
  source: ChangeSource;
  sourceRef?: string;
  createdAt: string;
  archived: boolean;
  stage: ChangeStage;
  /** 停在这一步的原因（原始记录摘出来的，不是猜的） */
  stageReason: string;
  stageAtMs: number;
  /** 没上线、会话已归档（放弃了）的改动 */
  abandoned: boolean;
  /** 平台内部会话（自愈的修复会话等）：不进会话列表，页面上要标出来，免得被当成已归档 */
  internal: boolean;
  deploys: ChangeDeploy[];
  deliveredAtMs?: number;
  deliveredSha?: string;
  /** 部署成功后 main 有没有快进到上线的提交（history 备注 main:moved / contained / unchanged 算同步了） */
  mainSynced?: boolean;
  /** 创建 → 第一次上线 */
  leadTimeMs?: number;
  /** 第一次请求部署 → 第一次上线（旧日志没有请求时间时没有） */
  requestToLiveMs?: number;
  /** 上线前 Agent 实际在跑的时长（回合起止时间求和） */
  agentBusyMs: number;
  turns: Record<TurnOrigin, number>;
  /** 人在首条消息之后又发了几轮（含上线之后的） */
  humanFollowUps: number;
  /** 上线前的返工：门禁没过、集成冲突、界面检查没过的次数 */
  rework: { gate: number; conflict: number; design: number };
  /** 集成冲突涉及的文件（history 备注「自动合并冲突：…」） */
  conflictFiles: string[];
  tokens?: number;
}

export interface ChangeSet {
  changes: ChangeRecord[];
  /** 没算进改动的 worktree 会话：已归档、没有部署记录也没有分支证据（多半是调查 / 讨论，没有代码） */
  excluded: { noEvidence: number; notWorktree: number };
  generatedAt: string;
}

/* ------------------------------ 拼装 ------------------------------ */

/** 自愈结论的会话任务、诊断 finding 的修复会话 → 会话来源 */
export function linksFromFindings(selfHeal: Array<{ id: string; title?: string; result?: string; tasks?: Array<{ type: string; ref?: string }>; uiPreview?: { sessionId?: string }; uiAcceptance?: { sessionId?: string; fixSessionId?: string } }>,
  diagnostics: Array<{ id: string; status?: string; summary?: string; triage?: { title?: string } | null; repairSessions?: Array<{ platformSessionId: string }> }>): Map<string, SourceLink> {
  const out = new Map<string, SourceLink>();
  for (const f of selfHeal) {
    const ids = [...(f.tasks ?? []).filter((t) => (t.type === "session" || t.type === "evaluation") && t.ref).map((t) => t.ref!), f.uiPreview?.sessionId, f.uiAcceptance?.sessionId, f.uiAcceptance?.fixSessionId].filter((x): x is string => !!x);
    for (const id of ids) out.set(id, { source: "self-heal", ref: f.id, ...(f.title ? { title: f.title } : {}), ...(f.result ? { status: f.result } : {}) });
  }
  for (const f of diagnostics) {
    for (const r of f.repairSessions ?? []) out.set(r.platformSessionId, { source: "diagnostics", ref: f.id, ...((f.triage?.title ?? f.summary) ? { title: f.triage?.title ?? f.summary } : {}), ...(f.status ? { status: f.status } : {}) });
  }
  return out;
}

/**
 * history 里一条部署结果 → 没上线时停在哪一步。
 * failed:integration 不全是冲突：界面检查门禁、发布门禁证据不足、设计 harness 变更日志也记成它，要按备注分。
 */
export function stageOfOutcome(outcome: string, note: string, failureStep?: string): ChangeStage {
  if (outcome === "ok" || outcome === "already-live") return "delivered";
  if (/^界面检查门禁/.test(note)) return "design_gate";
  if (failureStep === "merge" || (outcome === "failed:integration" && (!note.trim() || /^自动合并冲突/.test(note)))) return "conflict";
  if (outcome.startsWith("failed")) return "gate_failed";
  if (outcome === "rejected") return "rejected";
  if (outcome === "cancelled") return "cancelled";
  if (outcome === "expired") return "expired";
  return "gate_failed";
}

/**
 * 部署备注 → 给人看的原因。成功或门禁失败时备注常常只是「main 有没有跟上」的标记（main:unchanged、pi/x:contained），
 * 不是原因，换成说人话的一句；其余备注（冲突文件、界面检查、发布门禁）原样保留。
 */
export function deployReason(outcome: string, note: string, failureStep?: string): string {
  const n = note.trim();
  const step = failureStep?.trim();
  if (step) {
    const detail = n && !/^[\w./-]+:(moved|contained|unchanged|checked-out|diverged|failed)\b/.test(n) ? `：${n}` : "";
    const code = /^failed:(\d+)$/.exec(outcome)?.[1];
    return clip(`失败步骤：${step}${detail || (code ? `（退出码 ${code}）` : "")}`, 160);
  }
  if (n && !/^[\w./-]+:(moved|contained|unchanged|checked-out|diverged|failed)\b/.test(n)) return n;
  if (outcome === "ok" || outcome === "already-live") return "";
  const code = /^failed:(\d+)$/.exec(outcome)?.[1];
  if (code) return `部署门禁没过（退出码 ${code}），原因在部署日志和回传给会话的消息里`;
  return { cancelled: "部署请求被取消", expired: "部署请求过期", rejected: "部署请求被拒绝" }[outcome] ?? outcome;
}

const conflictFilesOf = (note: string): string[] => {
  const m = /^自动合并冲突：(.+)$/.exec(note.trim());
  return m ? m[1]!.split("、").map((s) => s.trim()).filter(Boolean) : [];
};
/** 请求 id 开头是 UTC 时间戳：20261125131927649-8c84811 */
export const requestTimeOf = (id: string | undefined): number | undefined => {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/.exec(id ?? "");
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : undefined;
};
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const timeOf = (v: string | { at: string } | undefined): number => Date.parse(typeof v === "string" ? v : v?.at ?? "");

export function buildChanges(input: ChangeInputs): ChangeSet {
  const now = input.now ?? new Date();
  const bySession = new Map<string, DeployHistoryEntry[]>();
  for (const d of input.deploys) {
    if (!d.sessionId) continue;
    const list = bySession.get(d.sessionId) ?? [];
    list.push(d);
    bySession.set(d.sessionId, list);
  }
  const opsBySession = new Map<string, OperationLike[]>();
  for (const o of input.operations) {
    if (o.kind !== "turn" || !o.platformSessionId) continue;
    const list = opsBySession.get(o.platformSessionId) ?? [];
    list.push(o);
    opsBySession.set(o.platformSessionId, list);
  }
  const changes: ChangeRecord[] = [];
  const excluded = { noEvidence: 0, notWorktree: 0 };
  for (const b of input.bindings) {
    const id = b.platformSessionId;
    const deploys = (bySession.get(id) ?? []).slice().sort((a, c) => a.atMs - c.atMs);
    if (!b.worktree && !deploys.length) { excluded.notWorktree++; continue; }
    const head = b.worktree ? input.branchHeads?.get(b.worktree.branch) : undefined;
    const hasCommits = !!head && !!b.worktree && head !== b.worktree.baseCommit;
    const archived = !!b.archived || !!b.worktree?.removedAt;
    if (!deploys.length && !hasCommits && archived) { excluded.noEvidence++; continue; }
    const createdMs = timeOf(b.createdAt) || (deploys[0]?.atMs ?? now.getTime());

    // 部署：第一次上线之前的失败都算返工
    const firstOk = deploys.findIndex((d) => d.state === "ok" || d.outcome === "already-live");
    const before = firstOk >= 0 ? deploys.slice(0, firstOk) : deploys;
    const rework = { gate: 0, conflict: 0, design: 0 };
    const conflictFiles = new Set<string>();
    for (const d of before) {
      const s = stageOfOutcome(d.outcome, d.note, d.failureStep);
      if (s === "conflict") { rework.conflict++; for (const f of conflictFilesOf(d.note)) conflictFiles.add(f); }
      else if (s === "design_gate") rework.design++;
      else if (s === "gate_failed") rework.gate++;
    }
    const delivered = firstOk >= 0 ? deploys[firstOk]! : undefined;
    const last = deploys.at(-1);

    // 阶段：上线了看修好没有；没上线看最后一次部署结果；没部署看分支和会话状态
    const link = input.links?.get(id);
    let stage: ChangeStage, stageReason: string, stageAtMs: number;
    if (delivered) {
      stage = "delivered"; stageReason = `第 ${firstOk + 1} 次部署上线（${delivered.deployedSha?.slice(0, 7) ?? delivered.sha}）`; stageAtMs = delivered.atMs;
      if (link?.source === "diagnostics" && link.status === "verified") { stage = "verified"; stageReason = "修复上线后观察期内没有再出现"; }
      else if (link?.source === "diagnostics" && link.status === "observing") { stage = "observing"; stageReason = "修复已上线，观察期内"; }
      else if (link?.source === "diagnostics" && /recur|reopen/.test(link.status ?? "")) { stage = "recurred"; stageReason = "修复上线后同一问题又出现了"; }
    } else if (input.pending?.has(id)) {
      stage = "queued"; stageReason = "部署请求在排队，等空闲时部署"; stageAtMs = last?.atMs ?? now.getTime();
    } else if (last) {
      stage = stageOfOutcome(last.outcome, last.note, last.failureStep);
      stageReason = clip(deployReason(last.outcome, last.note, last.failureStep), 160); stageAtMs = last.atMs;
    } else if (hasCommits) {
      stage = "committed"; stageReason = `分支 ${b.worktree!.branch} 有提交 ${head!.slice(0, 7)}，还没请求部署`; stageAtMs = Date.parse(b.turns?.at(-1)?.endedAt ?? "") || createdMs;
    } else {
      stage = "developing"; stageReason = "还没有提交"; stageAtMs = Date.parse(b.turns?.at(-1)?.startedAt ?? "") || createdMs;
    }

    // 轮次：谁发起的；上线前 Agent 实际在跑的时长
    const turns: Record<TurnOrigin, number> = { human: 0, deploy: 0, conflict: 0, enforcement: 0, quota: 0, auto: 0 };
    for (const o of opsBySession.get(id) ?? []) turns[turnOrigin(o.idempotencyKey)]++;
    const cutoff = delivered?.atMs ?? Infinity;
    let agentBusyMs = 0;
    for (const t of b.turns ?? []) {
      const s = Date.parse(t.startedAt ?? ""), e = Date.parse(t.endedAt ?? "");
      if (Number.isFinite(s) && Number.isFinite(e) && e > s && s < cutoff) agentBusyMs += Math.min(e, cutoff) - s;
    }
    const firstRequest = deploys.map((d) => requestTimeOf(d.requestId)).find((x): x is number => x !== undefined);
    const tokens = input.tokens?.(id);
    const source: ChangeSource = link?.source ?? (b.recommendationRef ? "recommendation" : b.noteRef ? "note" : "human");
    const sourceRef = link?.ref ?? b.recommendationRef?.taskId ?? b.noteRef?.noteId;
    changes.push({
      id, title: clip(b.title ?? link?.title ?? "", 80), runtime: b.runtimeKind ?? "unknown", source, ...(sourceRef ? { sourceRef } : {}),
      createdAt: new Date(createdMs).toISOString(), archived,
      stage, stageReason, stageAtMs, abandoned: archived && !LIVE_STAGES.has(stage), internal: !!b.internal,
      deploys: deploys.map((d) => ({ at: d.at, atMs: d.atMs, outcome: d.outcome, sha: d.sha, note: clip(deployReason(d.outcome, d.note, d.failureStep), 200), ...(requestTimeOf(d.requestId) !== undefined ? { requestedAtMs: requestTimeOf(d.requestId)! } : {}) })),
      ...(delivered ? { deliveredAtMs: delivered.atMs, deliveredSha: delivered.deployedSha ?? delivered.sha, leadTimeMs: Math.max(0, delivered.atMs - createdMs), mainSynced: /^main:(moved|contained|unchanged)/.test(delivered.note) } : {}),
      ...(delivered && firstRequest !== undefined && delivered.atMs >= firstRequest ? { requestToLiveMs: delivered.atMs - firstRequest } : {}),
      agentBusyMs, turns, humanFollowUps: turns.human, rework, conflictFiles: [...conflictFiles],
      ...(tokens !== undefined ? { tokens } : {})
    });
  }
  changes.sort((a, c) => c.stageAtMs - a.stageAtMs);
  return { changes, excluded, generatedAt: now.toISOString() };
}

/* ------------------------------ 基线 ------------------------------ */

export interface Distribution { n: number; median?: number; p75?: number; mean?: number }
export function distribution(values: number[]): Distribution {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0 };
  const q = (p: number) => v[Math.min(v.length - 1, Math.floor(p * (v.length - 1) + 0.5))]!;
  return { n: v.length, median: q(0.5), p75: q(0.75), mean: v.reduce((a, b) => a + b, 0) / v.length };
}

export interface GroupStats {
  key: string;
  changes: number;
  delivered: number;
  stuck: number;
  leadTimeMs: Distribution;
  requestToLiveMs: Distribution;
  agentBusyMs: Distribution;
  humanFollowUps: Distribution;
  /** 上线前至少返工一次的比例 */
  reworkShare: number;
  /** 平台替人发起的轮次占全部轮次的比例（部署回传、冲突解决、强约束续发、额度恢复、其他自动） */
  autoTurnShare: number;
  tokens: Distribution;
}

export interface Baseline {
  since: string;
  until: string;
  totals: GroupStats;
  stages: Record<string, number>;
  bySource: GroupStats[];
  byRuntime: GroupStats[];
  byWeek: GroupStats[];
  rework: { gateFailures: number; conflicts: number; designGate: number; changesWithGate: number; changesWithConflict: number; changesWithDesign: number };
  /** 集成冲突里最常出现的文件 */
  conflictHotspots: Array<{ file: string; count: number }>;
  /** 平台替人发起的轮次（部署结果回传、冲突自动解决、强约束续发、额度恢复） */
  platformTurns: Record<TurnOrigin, number>;
  mainNotSynced: number;
  excluded: ChangeSet["excluded"];
  notes: string[];
}

const BEIJING_MS = 8 * 3600_000;
export function beijingWeek(ms: number): string {
  const b = new Date(ms + BEIJING_MS);
  const back = (b.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate() - back)).toISOString().slice(0, 10);
}

function groupStats(key: string, list: ChangeRecord[]): GroupStats {
  const delivered = list.filter((c) => c.deliveredAtMs !== undefined);
  return {
    key, changes: list.length, delivered: delivered.length, stuck: list.filter(isStuck).length,
    leadTimeMs: distribution(delivered.map((c) => c.leadTimeMs!)),
    requestToLiveMs: distribution(delivered.flatMap((c) => c.requestToLiveMs !== undefined ? [c.requestToLiveMs] : [])),
    agentBusyMs: distribution(delivered.map((c) => c.agentBusyMs)),
    humanFollowUps: distribution(delivered.map((c) => c.humanFollowUps)),
    reworkShare: delivered.length ? delivered.filter((c) => c.rework.gate + c.rework.conflict + c.rework.design > 0).length / delivered.length : 0,
    autoTurnShare: (() => { let all = 0, human = 0; for (const c of list) { for (const v of Object.values(c.turns)) all += v; human += c.turns.human; } return all ? (all - human) / all : 0; })(),
    tokens: distribution(delivered.flatMap((c) => c.tokens !== undefined ? [c.tokens] : []))
  };
}

export function baseline(set: ChangeSet, opts: { sinceMs?: number; untilMs?: number } = {}): Baseline {
  const sinceMs = opts.sinceMs ?? 0, untilMs = opts.untilMs ?? Date.parse(set.generatedAt);
  const list = set.changes.filter((c) => { const t = Date.parse(c.createdAt); return t >= sinceMs && t <= untilMs; });
  const groupBy = (keyOf: (c: ChangeRecord) => string) => {
    const m = new Map<string, ChangeRecord[]>();
    for (const c of list) { const k = keyOf(c); m.set(k, [...(m.get(k) ?? []), c]); }
    return [...m.entries()].map(([k, v]) => groupStats(k, v));
  };
  const stages: Record<string, number> = {};
  for (const c of list) stages[c.stage] = (stages[c.stage] ?? 0) + 1;
  const hot = new Map<string, number>();
  for (const c of list) for (const f of c.conflictFiles) hot.set(f, (hot.get(f) ?? 0) + 1);
  const platformTurns: Record<TurnOrigin, number> = { human: 0, deploy: 0, conflict: 0, enforcement: 0, quota: 0, auto: 0 };
  for (const c of list) for (const [k, v] of Object.entries(c.turns)) platformTurns[k as TurnOrigin] += v;
  const sum = (f: (c: ChangeRecord) => number) => list.reduce((a, c) => a + f(c), 0);
  return {
    since: new Date(sinceMs || Math.min(...list.map((c) => Date.parse(c.createdAt)), untilMs)).toISOString(), until: new Date(untilMs).toISOString(),
    totals: groupStats("全部", list), stages,
    bySource: groupBy((c) => c.source).sort((a, b) => b.changes - a.changes),
    byRuntime: groupBy((c) => c.runtime).sort((a, b) => b.changes - a.changes),
    byWeek: groupBy((c) => beijingWeek(Date.parse(c.createdAt))).sort((a, b) => a.key.localeCompare(b.key)),
    rework: {
      gateFailures: sum((c) => c.rework.gate), conflicts: sum((c) => c.rework.conflict), designGate: sum((c) => c.rework.design),
      changesWithGate: list.filter((c) => c.rework.gate > 0).length, changesWithConflict: list.filter((c) => c.rework.conflict > 0).length, changesWithDesign: list.filter((c) => c.rework.design > 0).length
    },
    conflictHotspots: [...hot.entries()].map(([file, count]) => ({ file, count })).sort((a, b) => b.count - a.count).slice(0, 10),
    platformTurns, mainNotSynced: list.filter((c) => c.mainSynced === false).length, excluded: set.excluded,
    notes: [
      "交付周期 = 会话创建 → 第一次上线，包含人不在的等待时间；Agent 执行时长只算回合起止时间。",
      "人工介入 = 人在首条消息之后又发的轮次（含排队消息），平台自动发的部署回传、冲突解决、强约束续发、额度恢复不算。",
      "返工 = 第一次上线之前，门禁没过、集成冲突、界面检查没过的次数。",
      "Token = 会话全部用量，含缓存读取（长会话每轮都会重读上下文，所以数字远大于实际写出的内容）。",
      "部署历史从 2026-10-08 开始记录；更早创建的会话没有完整部署记录。请求时间只有较新的日志才有。",
      "已归档、既没有部署记录也没有分支证据的 worktree 会话不算改动（多半是调查或讨论）。",
      "卡住 = 停在门禁没过、界面检查没过、集成冲突等阶段且会话没归档；归档了还没上线的算「已归档」（放弃了），不算卡住。"
    ]
  };
}

/* ------------------------------ 报告 ------------------------------ */

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  const m = ms / 60_000;
  if (m < 1) return `${Math.round(ms / 1000)} 秒`;
  if (m < 90) return `${Math.round(m)} 分钟`;
  const h = m / 60;
  return h < 48 ? `${h.toFixed(1)} 小时` : `${(h / 24).toFixed(1)} 天`;
}
const pct = (x: number) => `${Math.round(x * 100)}%`;
const num = (x: number | undefined, digits = 1) => x === undefined ? "—" : Number.isInteger(x) ? String(x) : x.toFixed(digits);
const tok = (x: number | undefined) => x === undefined ? "—" : x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${Math.round(x / 1e3)}K` : String(Math.round(x));

function row(g: GroupStats): string {
  return `| ${g.key} | ${g.changes} | ${g.delivered} | ${g.stuck} | ${formatDuration(g.leadTimeMs.median)} / ${formatDuration(g.leadTimeMs.p75)} | ${formatDuration(g.requestToLiveMs.median)} | ${formatDuration(g.agentBusyMs.median)} | ${num(g.humanFollowUps.median)} / ${num(g.humanFollowUps.mean)} | ${pct(g.reworkShare)} | ${tok(g.tokens.median)} |`;
}
const HEADER = "| 分组 | 改动 | 已上线 | 卡住 | 交付周期 中位 / P75 | 请求→上线 中位 | Agent 执行 中位 | 人工介入 中位 / 平均 | 上线前返工比例 | Token 中位 |\n| --- | ---: | ---: | ---: | --- | --- | --- | --- | ---: | ---: |";

export function renderBaselineMarkdown(b: Baseline): string {
  const lines = [
    `# 研发基线（${b.since.slice(0, 10)} – ${b.until.slice(0, 10)}）`, "",
    "由 `npx tsx scripts/development-baseline.ts` 从真实记录生成（会话绑定、轮次操作、部署历史、自愈 / 诊断记录、用量），只读，不含会话内容。口径见文末。", "",
    "## 总览", "", HEADER, row(b.totals), "",
    "## 阶段分布", "", "| 阶段 | 改动数 |", "| --- | ---: |",
    ...Object.entries(b.stages).sort((x, y) => y[1] - x[1]).map(([k, v]) => `| ${STAGE_LABEL[k as ChangeStage] ?? k} | ${v} |`), "",
    "## 返工", "",
    `- 门禁没过：${b.rework.gateFailures} 次，涉及 ${b.rework.changesWithGate} 项改动`,
    `- 集成冲突：${b.rework.conflicts} 次，涉及 ${b.rework.changesWithConflict} 项改动`,
    `- 界面检查没过：${b.rework.designGate} 次，涉及 ${b.rework.changesWithDesign} 项改动`,
    `- 上线后 main 没能同步：${b.mainNotSynced} 项`, "",
    "集成冲突最常出现的文件：", "", "| 文件 | 次数 |", "| --- | ---: |",
    ...b.conflictHotspots.map((h) => `| \`${h.file}\` | ${h.count} |`), "",
    "## 轮次由谁发起", "", "| 发起方 | 轮次 |", "| --- | ---: |",
    ...([["human", "人（首条之后）"], ["deploy", "部署结果回传 / 自动重试"], ["conflict", "冲突自动解决"], ["enforcement", "强约束 / 交付物续发"], ["quota", "额度恢复续跑"], ["auto", "其他自动"]] as const).map(([k, label]) => `| ${label} | ${b.platformTurns[k]} |`), "",
    "## 按来源", "", HEADER, ...b.bySource.map(row), "",
    "## 按 Runtime", "", HEADER, ...b.byRuntime.map(row), "",
    "## 按周（按创建时间，北京时间周一起）", "", HEADER, ...b.byWeek.map(row), "",
    "## 口径", "", ...b.notes.map((n) => `- ${n}`),
    `- 没算进改动的会话：非 worktree 且没有部署记录 ${b.excluded.notWorktree} 个；已归档且没有改动证据 ${b.excluded.noEvidence} 个。`, ""
  ];
  return lines.join("\n");
}
