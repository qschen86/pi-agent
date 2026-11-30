/**
 * 自愈的持久层：<dataDir>/diagnostics/self-heal/state.json，原子写。
 * - settings：每个板块的分析模型 / 推理强度、被屏蔽的报错规则
 * - checks：每晚每个板块一次检查（分析结论 + 关联的 finding）
 * - findings：一条结论（一个根因）及它的结果状态、关联任务与状态变化历史
 *
 * 蓝绿两个 Web 进程可能同时在线：每次读写前按文件修改时间重读，写入走临时文件 + rename。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { BoardId } from "./boards.js";
import { BOARDS } from "./boards.js";
import type { Plan } from "./policy.js";
import type { RoiEntry } from "./roi.js";

/** 结果状态：每次检查最终都要落到其中一个。 */
export type Result = "fixed" | "no-fix" | "awaiting-human" | "fixing" | "evaluating" | "failed";
export const RESULT_LABEL: Record<Result, string> = {
  fixed: "已修复", "no-fix": "不修复", "awaiting-human": "待人类审核", fixing: "修复中", evaluating: "评估中", failed: "处理失败"
};
/** 还在处理的状态：同一个问题再出现时不另起一条。 */
export const OPEN_RESULTS: ReadonlySet<Result> = new Set(["fixing", "evaluating", "awaiting-human"]);

/** 改动类别：none=不需要改；small=无感知小修；large=无感知大改；perceptible=用户可感知的功能改动。 */
export type FixClass = "none" | "small" | "large" | "perceptible";

export interface TaskRef {
  id: string;
  type: "note" | "session" | "commit" | "notice" | "evaluation";
  label: string;
  /** 会话 id / 待办 id / commit 等 */
  ref?: string;
  href?: string;
  at: string;
  status?: string;
}

/** 影响面：这条结论对应多少真实损耗（判断收益、ROI 排序、页面排序都用它，不再只写在分析文字里）。 */
export interface Impact {
  /** 窗口内出现次数 */
  occurrences: number;
  /** 浏览会话数（前端报错才有） */
  sessions?: number;
  /** 涉及几个 runtime（错误统计才有） */
  runtimeCount?: number;
  firstSeen?: string;
  lastSeen?: string;
}

export interface Finding {
  id: string;
  board: BoardId;
  source: "stats" | "trace" | "report" | "cache" | "flaky";
  /** 去重键：错误统计的指纹 / 链路 finding 的指纹（传输层报错是固定簇键 cluster:v1|transport|<类型>） */
  key: string;
  /** 用簇键合并时，这条结论背后的原始指纹（按路由 / 页面拆开的那些），定位信息靠它保留 */
  members?: string[];
  /** 已并入另一条同类结论：只是子项，不再单独计入待处理，也不能单独决定 */
  parentId?: string;
  title: string;
  conclusion: string;
  /** 分析过程：默认折叠，点开才看 */
  analysis: string[];
  verdict: "do" | "skip" | "unsure";
  confidence: "high" | "medium" | "low";
  /** 影响面：人在页面上要能按「影响多大」排序，光有标题不够 */
  impact?: Impact;
  /** 修复方案：创建时落库，人批准时直接用（cache / flaky / 用户上报这类回不到上游捞方案） */
  plan?: Plan;
  /** 分析账：收益档 / 投入档 / ROI。每晚名额按它排序，已分析的不重复花钱，频次翻倍或满 14 天才重算 */
  roi?: RoiEntry;
  fixClass: FixClass;
  result: Result;
  resultReason: string;
  noteId?: string;
  tasks: TaskRef[];
  history: Array<{ at: string; result: Result; reason: string }>;
  /** 自动修复连续失败次数：达到上限不再自动重试 */
  failedAttempts?: number;
  createdAt: string;
  updatedAt: string;
}

export interface Check {
  id: string;
  runId: string;
  board: BoardId;
  trigger: "schedule" | "catch-up" | "manual";
  startedAt: string;
  finishedAt?: string;
  status: "running" | "ok" | "failed";
  /** 本次检查覆盖的报错条数（上次检查至今，含已知重复） */
  scanned: number;
  /** 被屏蔽规则过滤掉的结论数 */
  ignored: number;
  summary: string;
  findingIds: string[];
  costUsd: number;
  /** 分析账：本轮判了几条收益（新判 / 复用）、几条值得做、几条因收益太小丢掉、几条排队等名额 */
  roi?: { judged: number; fresh: number; worthDoing: number; dropped: number; deferred: number };
  /** 本轮新建的结论条数 */
  newItems?: number;
  /** 被已有结论吸收的条数（已知同类的重复报错） */
  absorbed?: number;
}

/** 最近一次「这轮要不要跑」的判定：没跑的时候页面要能看到原因和依据。 */
export interface PendingSummary {
  at: string;
  /** 四类合计：只有它大于 0 才开跑 */
  total: number;
  /** 链路分诊候选（水位之后的新证据包） */
  triage: number;
  /** 需要（重新）评估的指纹：新指纹 / 次数翻倍 / 新 runtime / 非「值得做」满 14 天复评 */
  assess: number;
  cache: number;
  flaky: number;
  /** 上次检查之后新出现多少条报错（预演采集得到的真实条数，只用于文案） */
  errorsSinceLastRun: number;
}

/** 一次没跑成的记录：为什么跳过。 */
export interface SkipRecord {
  at: string;
  trigger: "schedule" | "catch-up" | "manual";
  reason: "nothing-pending" | "already-running" | "not-serving" | "stalled";
  detail: string;
}

export interface IgnoreRule { id: string; board: BoardId; match: string; reason: string; createdAt: string }
export interface BoardSettings { model?: string; effort?: string }
export interface Settings { boards: Partial<Record<BoardId, BoardSettings>>; ignore: IgnoreRule[] }

export interface State {
  version: 1; settings: Settings; checks: Check[]; findings: Finding[]; lastRunAt?: string;
  /** 旧 debug 待办迁移完成时刻 */ migratedAt?: string;
  /** 最近几次「没跑」的原因（只留最近 20 条） */ skips?: SkipRecord[];
  /** 最近一次待处理判定快照（页面显示「这次要不要跑」） */ lastPending?: PendingSummary;
}

const KEEP_CHECK_DAYS = 90;
const DAY_MS = 86_400_000;
const KEEP_SKIPS = 20;
const empty = (): State => ({ version: 1, settings: { boards: {}, ignore: [] }, checks: [], findings: [] });

export class SelfHealStore {
  readonly file: string;
  private mtime = 0;
  state: State;
  private now: () => Date;

  constructor(options: { dir: string; now?: () => Date }) {
    this.file = join(options.dir, "self-heal", "state.json");
    this.now = options.now ?? (() => new Date());
    this.state = this.load();
  }

  private load(): State {
    try {
      if (!existsSync(this.file)) return empty();
      this.mtime = statSync(this.file).mtimeMs;
      const s = JSON.parse(readFileSync(this.file, "utf8")) as State;
      if (!s || s.version !== 1) return empty();
      return { ...empty(), ...s, settings: { boards: s.settings?.boards ?? {}, ignore: s.settings?.ignore ?? [] } };
    } catch { return empty(); }
  }

  /** 另一个进程改过文件才重读。 */
  refresh(): void {
    try { if (existsSync(this.file) && statSync(this.file).mtimeMs !== this.mtime) this.state = this.load(); } catch { /* 读不到就沿用内存 */ }
  }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state));
    renameSync(tmp, this.file);
    try { this.mtime = statSync(this.file).mtimeMs; } catch { /* 下次重读 */ }
  }

  /** 先重读再改再存。 */
  mutate<T>(fn: (state: State) => T): T {
    this.refresh();
    const out = fn(this.state);
    this.save();
    return out;
  }

  /* ------------------------------ 设置 ------------------------------ */

  boardSettings(board: BoardId): BoardSettings { this.refresh(); return this.state.settings.boards[board] ?? {}; }

  setBoardSettings(board: BoardId, patch: BoardSettings): BoardSettings {
    return this.mutate((s) => {
      const next: BoardSettings = { ...s.settings.boards[board] };
      for (const key of ["model", "effort"] as const) {
        if (key in patch) { const v = patch[key]; if (v) next[key] = v; else delete next[key]; }
      }
      if (Object.keys(next).length) s.settings.boards[board] = next; else delete s.settings.boards[board];
      return next;
    });
  }

  addIgnore(board: BoardId, match: string, reason: string): IgnoreRule {
    return this.mutate((s) => {
      const existing = s.settings.ignore.find((r) => r.board === board && r.match === match);
      if (existing) return existing;
      const rule: IgnoreRule = { id: randomUUID().slice(0, 8), board, match, reason, createdAt: this.now().toISOString() };
      s.settings.ignore.push(rule);
      return rule;
    });
  }

  removeIgnore(id: string): boolean {
    return this.mutate((s) => { const n = s.settings.ignore.length; s.settings.ignore = s.settings.ignore.filter((r) => r.id !== id); return s.settings.ignore.length < n; });
  }

  /** 这条结论命中了哪条屏蔽规则（按去重键或标题包含匹配）。 */
  ignoredBy(board: BoardId, key: string, title: string): IgnoreRule | undefined {
    this.refresh();
    return this.state.settings.ignore.find((r) => r.board === board && (key.includes(r.match) || title.includes(r.match)));
  }

  /* ------------------------------ 触发与闸门 ------------------------------ */

  /** 记一次「没跑」：跳过也必须留痕，页面上要能说清为什么。 */
  recordSkip(skip: Omit<SkipRecord, "at"> & { at?: string }): SkipRecord {
    const rec: SkipRecord = { at: skip.at ?? this.now().toISOString(), trigger: skip.trigger, reason: skip.reason, detail: skip.detail };
    return this.mutate((s) => {
      s.skips = [...(s.skips ?? []), rec].slice(-KEEP_SKIPS);
      return rec;
    });
  }

  /** 最近一次跳过（比最近一次运行还新的时候页面才提示）。 */
  lastSkip(): SkipRecord | undefined {
    this.refresh();
    return this.state.skips?.at(-1);
  }

  setPending(p: PendingSummary): void {
    this.mutate((s) => { s.lastPending = p; });
  }

  /* ------------------------------ 检查 / 结论 ------------------------------ */

  finding(id: string): Finding | undefined { this.refresh(); return this.state.findings.find((f) => f.id === id); }

  /**
   * 同一个问题还在处理中（或近期刚判过不修 / 刚失败过）就复用，不另起一条。已并入别人的子项不再复用。
   * 「失败」也算复用：以前失败不在复用范围，同一个问题每晚新建一条，待处理里越积越多。
   */
  /**
   * 能接住这条候选的结论：板块 + 去重键完全相同；或者这条键已经是别人的成员（跨板块同源的事故结论
   * 把各板块的簇键都记在 members 里，后来的报错要挂回同一条，不能再另起一条）。
   */
  reusable(board: BoardId, key: string, now: Date): Finding | undefined {
    this.refresh();
    const recent = (f: Finding) => now.getTime() - Date.parse(f.updatedAt) < 14 * DAY_MS;
    const open = (f: Finding) => OPEN_RESULTS.has(f.result) || ((f.result === "no-fix" || f.result === "failed") && recent(f));
    const list = this.state.findings;
    return [...list].reverse().find((f) => !f.parentId && open(f) && f.board === board && f.key === key)
      ?? [...list].reverse().find((f) => !f.parentId && open(f) && (f.members ?? []).includes(key));
  }

  /** 影响面：次数 / 会话数取本轮算出来的最新值（频次会变，ROI 要每天重算），首末次取极值。 */
  touchImpact(f: Finding, impact: Impact | undefined): boolean {
    if (!impact) return false;
    const cur = f.impact;
    const earliest = (a?: string, b?: string) => (!a ? b : !b ? a : a <= b ? a : b);
    const latest = (a?: string, b?: string) => (!a ? b : !b ? a : a >= b ? a : b);
    const next: Impact = {
      occurrences: impact.occurrences > 0 ? impact.occurrences : cur?.occurrences ?? 0,
      ...(impact.sessions ?? cur?.sessions) !== undefined ? { sessions: Math.max(impact.sessions ?? 0, cur?.sessions ?? 0) } : {},
      ...(impact.runtimeCount ?? cur?.runtimeCount) !== undefined ? { runtimeCount: impact.runtimeCount ?? cur?.runtimeCount } : {},
      ...(earliest(impact.firstSeen, cur?.firstSeen) ? { firstSeen: earliest(impact.firstSeen, cur?.firstSeen) } : {}),
      ...(latest(impact.lastSeen, cur?.lastSeen) ? { lastSeen: latest(impact.lastSeen, cur?.lastSeen) } : {})
    };
    const changed = JSON.stringify(cur ?? null) !== JSON.stringify(next);
    f.impact = next;
    return changed;
  }

  /** 记下这一轮又出现了哪些原始指纹（簇键合并用）：去重追加，不刷状态。 */
  addMembers(f: Finding, members: string[] | undefined): boolean {
    if (!members?.length) return false;
    const cur = (f.members ??= []);
    let added = false;
    for (const m of members) if (m && !cur.includes(m)) { cur.push(m); added = true; }
    if (cur.length > 200) cur.splice(0, cur.length - 200);
    if (added) f.updatedAt = this.now().toISOString();
    return added;
  }

  /** 状态变化：写入历史；相同状态只更新原因。 */
  setResult(f: Finding, result: Result, reason: string): void {
    const at = this.now().toISOString();
    if (f.result !== result || f.resultReason !== reason) f.history.push({ at, result, reason });
    f.result = result; f.resultReason = reason; f.updatedAt = at;
  }

  addTask(f: Finding, task: Omit<TaskRef, "id" | "at"> & { at?: string }): TaskRef {
    const t: TaskRef = { id: randomUUID().slice(0, 8), at: task.at ?? this.now().toISOString(), ...task };
    f.tasks.push(t); f.updatedAt = t.at;
    return t;
  }

  /** 每个板块最近一次检查与待处理数（板块卡片用）。 */
  boardSummaries(): Array<{ board: BoardId; lastCheck?: Check; open: number; total: number }> {
    this.refresh();
    return BOARDS.map((b) => {
      const checks = this.state.checks.filter((c) => c.board === b.id);
      const findings = this.state.findings.filter((f) => f.board === b.id);
      const lastCheck = checks.reduce<Check | undefined>((a, c) => (!a || c.startedAt >= a.startedAt ? c : a), undefined);
      return { board: b.id, ...(lastCheck ? { lastCheck } : {}), open: findings.filter((f) => !f.parentId && (f.result === "awaiting-human" || f.result === "failed")).length, total: findings.length };
    });
  }

  prune(): void {
    const cutoff = this.now().getTime() - KEEP_CHECK_DAYS * DAY_MS;
    this.state.checks = this.state.checks.filter((c) => Date.parse(c.startedAt) >= cutoff);
    const referenced = new Set(this.state.checks.flatMap((c) => c.findingIds));
    this.state.findings = this.state.findings.filter((f) => OPEN_RESULTS.has(f.result) || referenced.has(f.id) || Date.parse(f.updatedAt) >= cutoff);
  }
}
