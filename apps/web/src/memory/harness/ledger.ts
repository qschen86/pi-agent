import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 记忆 harness 的轮次台账（需求见 docs/requirements/memory-harness）。
 *
 * 一行一个事实，只追加不改写；按北京时间的月份分文件：`memory-public/ledger/YYYY-MM.jsonl`。
 * 「每个回合一条记录」是读的时候按（会话, 轮次）合出来的，写的时候各观察点各写各的，互不等待：
 * - inject：这一轮把哪些记忆送到了模型面前（首轮 / 场景补载）；
 * - lookup：模型自己查了按需索引（目录 / 分类 / 详情 / 接口），读到哪些条目；
 * - check：回合结束的强约束检查，每条登记规则一个结果，以及平台随后做了什么（放行 / 打回 / 不再提醒）；
 * - turn：一轮结束（状态、谁发起的），保证每个回合在台账里至少有一行；
 * - mark：人标「判错了」（误报）或撤销，同一（会话, 轮次, 记忆）以最后一行为准；
 * - repeat：已经有这条记忆的会话里，用户又把它说了一遍。
 *
 * 台账只记不判：会话的注入文字和打回决定不读它，写失败只丢统计。
 */
export type LedgerLookupKind = 'map' | 'catalog' | 'details' | 'api';
export type CheckOutcome = 'pass' | 'fail' | 'skip' | 'na';
/** 检查之后平台做了什么：pass = 全部通过放行；feedback = 把问题发回模型；exhausted = 提醒次数用完，停下；observe = 仅观察期规则不通过（只记不拦）；block = 部署登记节点拒绝入队；none = 没有适用的规则 */
export type CheckAction = 'pass' | 'feedback' | 'exhausted' | 'none' | 'observe' | 'block';
export interface CheckResult { topicId: string; ruleId: string; by: 'code' | 'model'; o: CheckOutcome; note?: string; mode?: 'observe' | 'enforce' }
/** 这一轮是谁发起的：人发的，还是平台续发的（部署回传 / 冲突解决 / 强约束打回 / 额度恢复 / 其他自动） */
export type LedgerOrigin = 'human' | 'deploy' | 'conflict' | 'enforcement' | 'quota' | 'auto';

interface Base { at: string; s: string; /** 历史回填的行（不是当时写的） */ bf?: true }
export interface InjectLine extends Base { t: 'inject'; turn: number; rt: string; kind: 'first' | 'scene' | 'supplement' | 'reinject'; ids: string[]; onDemand?: number; rules?: string[] }
export interface LookupLine extends Base { t: 'lookup'; turn?: number; rt: string; kinds: LedgerLookupKind[]; ids?: string[]; query?: string }
export interface CheckLine extends Base { t: 'check'; turn: number; rt: string; /** 补救链起点的轮次 */ since: number; attempt: number; action: CheckAction; /** 检测节点：缺省为 turn-end（回合结束）；deploy-request = 部署登记节点 */ node?: 'turn-end' | 'deploy-request'; results: CheckResult[] }
export interface TurnLine extends Base { t: 'turn'; turn: number; rt: string; status: string; origin: LedgerOrigin }
export interface MarkLine extends Base { t: 'mark'; turn: number; topicId: string; fp: boolean }
export interface RepeatLine extends Base { t: 'repeat'; topicId: string; changeId: string; quote: string; /** 这条记忆当时是怎么到这个会话的：常驻注入 / 只有按需指针 */ delivered: 'resident' | 'on-demand'; /** 用户那句话的时间 */ saidAt: string }
export type LedgerLine = InjectLine | LookupLine | CheckLine | TurnLine | MarkLine | RepeatLine;
/** 去掉 at 之后的行（写入方不关心时间，由台账盖章）；对联合类型逐个成员去键 */
export type LedgerInput = LedgerLine extends infer L ? (L extends LedgerLine ? Omit<L, 'at'> & { at?: string } : never) : never;

const BEIJING_OFFSET_MS = 8 * 3600_000;
/** 北京时间的月份键：`2026-12` */
export const monthKeyOf = (ms: number): string => new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 7);
const MONTH_FILE = /^(\d{4}-\d{2})\.jsonl$/;
const FLUSH_MS = 400;
const TEXT_MAX = 240;
const clip = (s: string, n = TEXT_MAX): string => (Array.from(s).length > n ? `${Array.from(s).slice(0, n - 1).join('')}…` : s);

export class MemoryLedger {
  readonly dir: string;
  private pending: LedgerLine[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** 文件 → 解析结果，按（大小, 修改时间）判断要不要重读：台账文件会长到几 MB，不能每次查询都重新解析 */
  private readonly cache = new Map<string, { size: number; mtimeMs: number; lines: LedgerLine[] }>();

  constructor(root: string, private readonly now: () => Date = () => new Date()) { this.dir = join(root, 'ledger'); }

  /** 记一行。永不抛错：台账写不了只丢统计，不影响会话。 */
  append(line: LedgerInput): void {
    try {
      const full = { ...line, at: line.at ?? this.now().toISOString() } as LedgerLine;
      if (full.t === 'repeat') full.quote = clip(full.quote);
      if (full.t === 'lookup' && full.query) full.query = clip(full.query, 120);
      if (full.t === 'check') full.results = full.results.map(r => (r.note ? { ...r, note: clip(r.note) } : r));
      this.pending.push(full);
      if (!this.timer) { this.timer = setTimeout(() => this.flush(), FLUSH_MS); this.timer.unref?.(); }
    } catch { /* 同上 */ }
  }

  /** 把攒着的行落盘（按各自时间归到对应月份的文件）。 */
  flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    const lines = this.pending; this.pending = [];
    if (!lines.length) return;
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const byMonth = new Map<string, string[]>();
      for (const l of lines) {
        const ms = Date.parse(l.at), key = monthKeyOf(Number.isFinite(ms) ? ms : this.now().getTime());
        (byMonth.get(key) ?? byMonth.set(key, []).get(key)!).push(JSON.stringify(l));
      }
      for (const [key, rows] of byMonth) appendFileSync(join(this.dir, `${key}.jsonl`), `${rows.join('\n')}\n`, { mode: 0o600 });
    } catch { /* 写不了就丢这一批统计 */ }
  }

  /** 读一段时间里的行（含还没落盘的），按时间升序。不给范围就是全部。 */
  read(range: { sinceMs?: number; untilMs?: number } = {}): LedgerLine[] {
    this.flush();
    const since = range.sinceMs ?? -Infinity, until = range.untilMs ?? Infinity;
    let files: string[] = [];
    try { files = readdirSync(this.dir).filter(f => MONTH_FILE.test(f)).sort(); } catch { return []; }
    const lo = Number.isFinite(since) ? monthKeyOf(since) : '', hi = Number.isFinite(until) ? monthKeyOf(until) : '9999-99';
    const out: LedgerLine[] = [];
    for (const f of files) {
      const key = MONTH_FILE.exec(f)![1]!;
      if (key < lo || key > hi) continue;
      for (const l of this.readFile(join(this.dir, f))) {
        const ms = Date.parse(l.at);
        if (ms >= since && ms <= until) out.push(l);
      }
    }
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }

  /** 台账里最早一行的时间（没有记录返回 null）；页面用来说明「数据从哪天开始」。 */
  since(): string | null {
    this.flush();
    try {
      const first = readdirSync(this.dir).filter(f => MONTH_FILE.test(f)).sort()[0];
      if (!first) return null;
      return this.readFile(join(this.dir, first)).reduce<string | null>((min, l) => (min === null || l.at < min ? l.at : min), null);
    } catch { return null; }
  }

  private readFile(path: string): LedgerLine[] {
    try {
      if (!existsSync(path)) return [];
      const st = statSync(path), hit = this.cache.get(path);
      if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.lines;
      const lines: LedgerLine[] = [];
      for (const row of readFileSync(path, 'utf8').split('\n')) {
        if (!row) continue;
        try { const l = JSON.parse(row) as LedgerLine; if (l && typeof l.t === 'string' && typeof l.at === 'string' && typeof l.s === 'string') lines.push(l); } catch { /* 半行（写到一半断电）跳过 */ }
      }
      this.cache.set(path, { size: st.size, mtimeMs: st.mtimeMs, lines });
      return lines;
    } catch { return []; }
  }
}
