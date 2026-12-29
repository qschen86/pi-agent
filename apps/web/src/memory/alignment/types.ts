/**
 * 记忆对齐（docs/requirements/memory-alignment）的数据模型。
 * 平台记忆是标准答案；各 runtime 的私有记忆拆成一句一条，和平台、彼此比对，冲突交给该 runtime 自己的会话去改。
 */

export type AlignRuntime = 'claude-code' | 'codex' | 'pi';
export const ALIGN_RUNTIMES: readonly AlignRuntime[] = ['codex', 'pi'];
export const RUNTIME_LABEL: Record<AlignRuntime, string> = { 'claude-code': 'Claude', codex: 'Codex', pi: 'Pi' };

/** runtime 私有记忆里的一句话。 */
export interface RuntimeStatement {
  runtime: AlignRuntime;
  /** 所在的记忆单元：Claude「项目键/文件名」；Codex「MEMORY.md#组标题」等；Pi「库/编号」。冲突按单元归并，改了文字仍是同一条 */
  unit: string;
  /** 单元 + 这句话的指纹 */
  ref: string;
  /** 给修正会话看的位置说明：文件绝对路径 / Pi 记忆编号 */
  locator: string;
  project: string | null;
  text: string;
  /** runtime + ref + 文本 的指纹 */
  hash: string;
  /** 这条记忆最后更新的时间（文件修改时间 / Pi 写入时间） */
  at: string | null;
  /** 能追到的出处会话（Pi 的写入来源） */
  sessionId?: string;
  /** 明确写着是用户说的 / 用户偏好 */
  userSaid?: boolean;
  /** 记录的就是规矩 / 偏好（Claude feedback / user 类文件、Pi 偏好 / 约定 / 纠正类），不靠措辞判断也参与比对 */
  rule?: boolean;
}

/** 参与比对的平台条目。 */
export interface PlatformStatement {
  topicId: string;
  topic: string;
  statement: string;
  domain: 'personal' | 'project';
  project: string | null;
  /** 原话最后一次出现的时间（人工改过的取改的时间） */
  saidAt: string;
  ruleId?: string;
  hash: string;
}

/** 正确答案从哪里来。 */
export interface Truth {
  source: 'platform' | 'repo' | 'human';
  statement: string;
  topicId?: string;
  evidence?: string;
}

export type FindingKind = 'conflict' | 'user-newer' | 'platform-missing' | 'runtime-conflict' | 'platform-duplicate';
export type FindingStatus = 'open' | 'fixing' | 'resolved' | 'decide' | 'verify' | 'verifying' | 'dismissed' | 'failed';
export type Basis = 'preference' | 'fact' | 'unknown';

export interface FixAttempt { sessionId: string; runtime: AlignRuntime; at: string; purpose: 'fix' | 'verify' }

export interface AlignFinding {
  /** 稳定编号：按类型 + 条目位置算，文字改了仍是同一条 */
  id: string;
  kind: FindingKind;
  status: FindingStatus;
  by: 'rule' | 'model';
  ruleId?: string;
  /** 要改的 runtime 条目（runtime-conflict 时是两条） */
  items: RuntimeStatement[];
  /** 涉及的平台条目（冲突 / 改口 / 重复） */
  platform?: Array<{ topicId: string; topic: string; statement: string }>;
  truth?: Truth;
  /** 定过以哪边为准之后，只改这些单元（「runtime:单元」）；不设 = 改 items 里的全部 */
  fixUnits?: string[];
  basis?: Basis;
  reason: string;
  /** 给你的建议（runtime 之间偏好冲突：推荐较新的一句） */
  suggest?: 'a' | 'b' | 'platform' | 'runtime';
  firstSeenAt: string;
  lastSeenAt: string;
  /** 修正 / 核查会话记录（最多 2 次修正） */
  attempts: FixAttempt[];
  resolvedAt?: string;
  recurrences: number;
  decidedAt?: string;
  decision?: string;
}

/** 一次模型判定的结果（按配对内容指纹缓存）。 */
export type Relation = 'consistent' | 'conflict' | 'unrelated' | 'scope-differs' | 'duplicate';
export interface PairVerdict { relation: Relation; basis: Basis; reason: string; at: string }
export interface MissingVerdict { userPreference: boolean; covered: boolean; reason: string; at: string }

export interface AlignEstimate { pairs: number; calls: number; tokens: number; usd: number; sessions: number }

export interface AlignRun {
  at: string;
  durationMs: number;
  trigger: 'schedule' | 'manual';
  statements: Partial<Record<AlignRuntime, number>>;
  unavailable: string[];
  judged: number;
  calls: number;
  costUsd: number;
  deferred: number;
  found: number;
  resolved: number;
  recurred: number;
  sessions: number;
  /** 只出了预估（首次全量还没确认） */
  planned?: AlignEstimate;
  error: string | null;
}

export interface AlignState {
  version: 1;
  /** 首次全量扫描是否已确认并跑过 */
  bootstrapped: boolean;
  plan?: { token: string; estimate: AlignEstimate; at: string; expiresAt: string };
  pairs: Record<string, PairVerdict>;
  missing: Record<string, MissingVerdict>;
  findings: Record<string, AlignFinding>;
  /** 平台开的修正 / 核查会话（预算记账用，留 40 天） */
  sessions: Array<{ at: string; sessionId: string; runtime: AlignRuntime; purpose: 'fix' | 'verify' }>;
  runs: AlignRun[];
}

export const emptyAlignState = (): AlignState => ({ version: 1, bootstrapped: false, pairs: {}, missing: {}, findings: {}, sessions: [], runs: [] });

/** 修正最多试几次（含第一次） */
export const MAX_FIX_ATTEMPTS = 2;
/** 一个修正会话最多带几条 */
export const MAX_ITEMS_PER_SESSION = 30;
