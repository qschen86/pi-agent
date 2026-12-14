/**
 * 增量读取三类报错来源（只读，不改源文件）：
 * - 会话事件 <dataDir>/runtime/events/<会话>.jsonl：`kind=tool` 且 `status=failed` 的事件；
 * - 部署日志 <guiRoot>/when-idle/history.log：失败的部署；
 * - 审计 <dataDir>/runtime/audit.jsonl：`memory-enforcement-exhausted`（强约束重试用尽），以及 `boundary-write`（worktree 会话改到了
 *   主检出目录或其他会话的 worktree；只收能基本认定是本会话的 solo，规则记为 `boundary-write`；早期记录带 followUp=true 的是反馈后那一轮，不收）；
 * - 门禁 <guiRoot>/test-gates/flaky-tests.jsonl：复跑才通过的测试文件；
 * - 部署前界面检查 <guiRoot>/data/apps/deploy-ops/diagnostics/design-polish/gate-runs.jsonl：检查器没跑起来、没验证就放行的那几次（记在部署类）。
 * 每个文件只读游标之后追加的部分；第一次（没有游标）只回填 sinceMs 之后有改动的文件。
 * 整份事件目录有几百 MB，所以按块读、行级先用字符串过滤再解析 JSON，并且每个文件之间让出事件循环。
 *
 * 采集账：每读到一行都要落到一个归宿（无关 / 解析不了 / 不是失败 / 认不出 runtime / 太早 / 噪音 / 重复 / 入库），
 * 账不平就说明有事件被悄悄丢掉（比如新来的 runtime 前缀认不出、日志格式变了）。
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { parseLocalStamp } from "../diagnostics/triage.js";
import { deployOccurrences, designGateOccurrences, flakyOccurrences, type GateResult, memoryFingerprint, NOISE_LABEL, noiseReason, PARSER_PREFIXES, runtimeOfParser, sampleOfTool, toolFingerprint, type Occurrence, type StatsRuntime } from "./normalize.js";
import type { ErrorStatsStore } from "./store.js";

const CHUNK = 1 << 20;
const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 从 offset 起读到最后一个换行；返回行和新的 offset（半行留到下次）。 */
async function readLines(file: string, offset: number, size: number, onLine: (line: string) => void): Promise<number> {
  const fh = await open(file, "r");
  try {
    let pos = offset, carry = "", consumed = 0;
    const decoder = new StringDecoder("utf8");
    const buf = Buffer.alloc(CHUNK);
    while (pos < size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, size - pos), pos);
      if (!bytesRead) break;
      pos += bytesRead;
      const parts = (carry + decoder.write(buf.subarray(0, bytesRead))).split("\n");
      carry = parts.pop() ?? "";
      for (const line of parts) { onLine(line); consumed += Buffer.byteLength(line) + 1; }
      await yieldLoop();
    }
    // carry 是没有换行结尾的半行：不消费，offset 停在它前面
    return offset + consumed;
  } finally { await fh.close(); }
}

export interface CollectOptions {
  store: ErrorStatsStore;
  runtimeDir: string;
  guiRoot: string;
  /** 回填 / 入库的最早时间（毫秒）；更早的事件忽略 */
  sinceMs: number;
  runtimeOfSession: (id: string) => StatsRuntime | "unknown";
  /** 采集账（每次采集都要记，否则「有没有漏」永远说不清） */
  stats: CollectStats;
}

export type CollectSource = "events" | "deploy" | "audit" | "flaky";

/**
 * 一个来源这一轮读到的东西都去哪儿了。
 * 不变式（unbalanced 检查）：lines = unrelated + malformed + notFailure + droppedUnknown + tooOld + noiseLines + duplicateLines + stored。
 * 一行只记一次归宿；added 是条数（一行可能拆成多条，比如合并冲突按文件拆）。
 */
export interface SourceTally {
  lines: number;
  /** 首层字符串过滤没通过（不是我们要的事件） */
  unrelated: number;
  /** 认得出是要的，但解析不了 / 结构对不上（日志格式变了会涨） */
  malformed: number;
  /** 解析成功但不是失败事件（部署成功、审计里别的事件、没有文件列表） */
  notFailure: number;
  /** 需要 runtime 却认不出，整行被丢掉（会丢数据，必须告警）；unknownParsers 记是哪些 parserVersion */
  droppedUnknown: number; unknownParsers: Record<string, number>;
  /** 比回填窗口还早 */
  tooOld: number;
  /** 被噪音规则排除的行数与按原因明细 */
  noiseLines: number; noise: Record<string, number>;
  /** 全部条目都已经计过（去重键命中） */
  duplicateLines: number; duplicateOccurrences: number;
  /** 至少入库一条的行数，以及实际入库条数 */
  stored: number; added: number;
  /** 入库了、但 runtime 认不出（部署 / 记忆）：会让「跨 runtime」判定变严 */
  unknownRecorded: number;
}

export interface CollectStats { events: SourceTally; deploy: SourceTally; audit: SourceTally; flaky: SourceTally }

export const emptyTally = (): SourceTally => ({
  lines: 0, unrelated: 0, malformed: 0, notFailure: 0, droppedUnknown: 0, unknownParsers: {}, tooOld: 0,
  noiseLines: 0, noise: {}, duplicateLines: 0, duplicateOccurrences: 0, stored: 0, added: 0, unknownRecorded: 0
});
export const createCollectStats = (): CollectStats => ({ events: emptyTally(), deploy: emptyTally(), audit: emptyTally(), flaky: emptyTally() });

/** 分类求和与 lines 对不上的项（空数组 = 账对得上）。 */
export function unbalanced(t: SourceTally): string[] {
  const sum = t.unrelated + t.malformed + t.notFailure + t.droppedUnknown + t.tooOld + t.noiseLines + t.duplicateLines + t.stored;
  return sum === t.lines ? [] : [`读到 ${t.lines} 行，各归宿合计 ${sum} 行，差 ${t.lines - sum} 行`];
}

export interface CollectAudit {
  /** 账不平的项：说明有事件被悄悄丢掉 */
  unbalanced: string[];
  /** 认不出 runtime 被丢掉的条数（工具事件） */
  droppedUnknown: number;
  /** 入库但 runtime 认不出的条数（部署 / 记忆） */
  unknownRecorded: number;
  /** 解析失败 / 结构对不上的行数 */
  malformed: number;
  /** 这轮一共读到多少行、入库多少条 */
  lines: number; added: number;
  /** 需要人看一眼的问题；空数组表示干净 */
  alerts: string[];
}

/** 汇总四个来源的采集账：账不平、丢掉的事件、解析失败、runtime 归属大面积缺失 → 都要说出来。 */
export function auditCollect(stats: CollectStats): CollectAudit {
  const tallies = Object.values(stats);
  const sum = (pick: (t: SourceTally) => number) => tallies.reduce((n, t) => n + pick(t), 0);
  const unbalancedAll = (Object.keys(stats) as CollectSource[]).flatMap((k) => unbalanced(stats[k]).map((m) => `${k}：${m}`));
  const droppedUnknown = sum((t) => t.droppedUnknown);
  const unknownRecorded = sum((t) => t.unknownRecorded);
  const malformed = sum((t) => t.malformed);
  const added = sum((t) => t.added);
  const lines = sum((t) => t.lines);
  const alerts: string[] = [];
  if (unbalancedAll.length) alerts.push(`采集账不平：${unbalancedAll.join("；")}`);
  if (droppedUnknown) {
    const parsers = Object.entries(stats.events.unknownParsers).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p, n]) => `${p} ×${n}`).join("、");
    alerts.push(`${droppedUnknown} 条工具报错认不出 runtime（${parsers || "没有 parserVersion"}；只认 ${PARSER_PREFIXES.map(([p]) => p).join(" / ")}），已被丢掉`);
  }
  if (malformed) alerts.push(`${malformed} 行日志解析不了或结构对不上（格式可能变了）`);
  if (added >= 20 && unknownRecorded * 2 > added) alerts.push(`${unknownRecorded}/${added} 条入库报错认不出所属会话的 runtime，跨 runtime 判定会失效`);
  return { unbalanced: unbalancedAll, droppedUnknown, unknownRecorded, malformed, lines, added, alerts };
}

/** 采集账的一句话（放运行记录 / 页面 / 通知里）。 */
export function describeCollect(a: CollectAudit, stats: CollectStats): string {
  const parts = (Object.keys(stats) as CollectSource[]).map((k) => {
    const t = stats[k];
    if (!t.lines) return "";
    const noise = Object.entries(t.noise).map(([r, n]) => `${NOISE_LABEL[r as keyof typeof NOISE_LABEL] ?? r} ${n}`).join("、");
    return `${k} 读到 ${t.lines} / 入库 ${t.added}${t.droppedUnknown ? ` / 丢了 ${t.droppedUnknown}（runtime 认不出）` : ""}${t.malformed ? ` / 解析失败 ${t.malformed}` : ""}${noise ? ` / 噪音 ${t.noiseLines}（${noise}）` : ""}`;
  }).filter(Boolean);
  return parts.length ? parts.join("；") : "这一轮没有读到新日志";
}

export async function collectToolFailures(o: CollectOptions): Promise<number> {
  const dir = join(o.runtimeDir, "events");
  if (!existsSync(dir)) return 0;
  const t = o.stats.events;
  let added = 0;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".jsonl")) continue;
    const file = join(dir, name), sid = name.slice(0, -6);
    let st; try { st = statSync(file); } catch { continue; }
    const cur = o.store.state.cursors.events[sid];
    if (!cur && st.mtimeMs < o.sinceMs) { o.store.state.cursors.events[sid] = { offset: st.size, size: st.size }; continue; }
    const from = cur && st.size >= cur.offset ? cur.offset : 0;
    if (cur && st.size === cur.size && from === cur.offset) continue;
    const next = await readLines(file, from, st.size, (line) => {
      t.lines++;
      if (!line.includes('"status":"failed"')) { t.unrelated++; return; }
      let e: { kind?: string; key?: string; parserVersion?: string; occurredAt?: string; recordedAt?: string; tool?: { name: string; input?: string; output?: string; exitCode?: unknown } };
      try { e = JSON.parse(line); } catch { t.malformed++; return; }
      // 会话轮次失败（kind=turn-status）也是 status=failed，但它不是工具报错，不算解析失败
      if (e.kind !== "tool") { t.notFailure++; return; }
      if (!e.tool || (e.tool as { status?: string }).status !== "failed") { t.malformed++; return; }
      const at = Date.parse(e.occurredAt ?? e.recordedAt ?? "");
      if (!Number.isFinite(at)) { t.malformed++; return; }
      if (at < o.sinceMs) { t.tooOld++; return; }
      const runtime = runtimeOfParser(e.parserVersion);
      // 认不出 runtime 就没法判「跨 runtime 复发」，只能丢；但必须记账并告警，否则新 runtime 上线会静默漏采
      if (runtime === "unknown") {
        t.droppedUnknown++;
        const parser = String(e.parserVersion ?? "(没有 parserVersion)").slice(0, 40);
        t.unknownParsers[parser] = (t.unknownParsers[parser] ?? 0) + 1;
        return;
      }
      const noise = noiseReason(e.tool);
      if (noise) { t.noise[noise] = (t.noise[noise] ?? 0) + 1; t.noiseLines++; return; }
      const occ: Occurrence = { kind: "tool", runtime, fingerprint: toolFingerprint(e.tool), at, sessionId: sid, sample: sampleOfTool(e.tool), key: `tool:${sid}:${e.key ?? at}` };
      if (o.store.add(occ)) { added++; t.added++; t.stored++; } else { t.duplicateLines++; t.duplicateOccurrences++; }
    });
    o.store.state.cursors.events[sid] = { offset: next, size: st.size };
  }
  return added;
}

/**
 * 按部署记录找到当时门禁落盘的失败结果。
 * 门禁文件名里的 sha 是「叠加集成后」的提交（请求被合进暂存栈后会换一个新 sha），不一定等于请求的 sha；
 * 所以：请求之后 15 分钟内起的、记录时间之前结束的失败门禁里，sha 相同的优先，否则取离请求最近的一份。
 * 日志本身没有被清理（stage 日志保留至今），找不到只会是这段时间里没有失败的门禁。
 */
export function gateResultFinder(dir: string): (e: { sha: string; requestId?: string; atMs: number }) => GateResult | null {
  let names: string[] | null = null;
  const cache = new Map<string, GateResult>();
  const stampMs = (ts: string) => Date.UTC(+ts.slice(0, 4), +ts.slice(4, 6) - 1, +ts.slice(6, 8), +ts.slice(8, 10), +ts.slice(10, 12), +ts.slice(12, 14));
  return (e) => {
    try {
      names ??= readdirSync(dir).filter((n) => n.startsWith("stage-") && n.endsWith(".log.gate.json")).sort();
      const reqTs = /^(\d{14})/.exec(e.requestId ?? "")?.[1];
      if (!reqTs) return null;
      let best: { g: GateResult; sameSha: boolean; dist: number } | null = null;
      for (const n of names) {
        const m = /^stage-(\d{14})-([0-9a-f]+)\.log\.gate\.json$/.exec(n);
        if (!m || m[1]! < reqTs) continue;
        const dist = stampMs(m[1]!) - stampMs(reqTs);
        if (dist > 15 * 60_000) break; // names 已按时间排序
        const g = cache.get(n) ?? (JSON.parse(readFileSync(join(dir, n), "utf8")) as GateResult);
        cache.set(n, g);
        const at = Date.parse(g.at ?? "");
        if (!Number.isFinite(at) || at > e.atMs + 120_000 || g.status !== "failed") continue;
        const sameSha = m[2] === e.sha;
        if (!best || (sameSha && !best.sameSha) || (sameSha === best.sameSha && dist < best.dist)) best = { g, sameSha, dist };
      }
      return best?.g ?? null;
    } catch { return null; }
  };
}

export async function collectDeploys(o: CollectOptions): Promise<number> {
  const file = join(o.guiRoot, "when-idle", "history.log");
  if (!existsSync(file)) return 0;
  const st = statSync(file);
  const cur = o.store.state.cursors.deploy;
  const from = st.size >= cur.offset ? cur.offset : 0;
  if (from === st.size) return 0;
  const t = o.stats.deploy;
  let added = 0, index = 0;
  const gateOf = gateResultFinder(join(o.guiRoot, "when-idle"));
  const next = await readLines(file, from, st.size, (line) => {
    t.lines++;
    const occs = deployOccurrences(line, index++, o.runtimeOfSession, parseLocalStamp, gateOf);
    if (!occs.length) { if (/\tfailed/.test(line)) t.malformed++; else t.notFailure++; return; }
    let stored = false, duplicate = false, old = 0;
    for (const occ of occs) {
      if (occ.at < o.sinceMs) { old++; continue; }
      if (occ.runtime === "unknown") t.unknownRecorded++;
      if (o.store.add(occ)) { added++; t.added++; stored = true; } else duplicate = true;
    }
    if (stored) t.stored++;
    else if (old === occs.length) t.tooOld++;
    else if (duplicate) t.duplicateLines++;
    else t.notFailure++;
  });
  cur.offset = next;
  return added;
}

/** 强约束用尽重试那回合的「哪里没通过」原文，取自会话时间线里的 enforcement 通知；找不到就空。 */
function exhaustedProblem(runtimeDir: string, sessionId: string, turnNo: number): string {
  try {
    const text = readFileSync(join(runtimeDir, "events", `${sessionId}.jsonl`), "utf8");
    const marker = `"key":"memory-enforce:${turnNo}"`;
    for (const line of text.split("\n")) {
      if (!line.includes(marker) || !line.includes('"phase":"exhausted"')) continue;
      const e = JSON.parse(line) as { text?: string };
      return String(e.text ?? "").replace(/\s+/g, " ").slice(0, 260);
    }
  } catch { /* 会话文件没了就只记规则 */ }
  return "";
}

/** 越界写入在错误统计里的规则 ID（不是记忆条目里的规则，标题见 service.ts）。 */
export const BOUNDARY_RULE = "boundary-write";

export async function collectEnforcementExhausted(o: CollectOptions): Promise<number> {
  const file = join(o.runtimeDir, "audit.jsonl");
  if (!existsSync(file)) return 0;
  const st = statSync(file);
  const cur = o.store.state.cursors.audit;
  const from = st.size >= cur.offset ? cur.offset : 0;
  if (from === st.size) return 0;
  const t = o.stats.audit;
  let added = 0;
  const next = await readLines(file, from, st.size, (line) => {
    t.lines++;
    if (!line.includes("memory-enforcement-exhausted") && !line.includes('"boundary-write"')) { t.unrelated++; return; }
    let e: { at?: string; type?: string; platformSessionId?: string; turnNo?: number; rules?: string[]; confidence?: string; followUp?: boolean; trees?: Array<{ path?: string; main?: boolean; files?: string[] }> };
    try { e = JSON.parse(line); } catch { t.malformed++; return; }
    const at = Date.parse(e.at ?? "");
    if (e.type === "boundary-write") {
      if (e.confidence !== "solo" || e.followUp) { t.notFailure++; return; }
      if (!Number.isFinite(at)) { t.malformed++; return; }
      if (at < o.sinceMs) { t.tooOld++; return; }
      if (!e.platformSessionId) { t.malformed++; return; }
      const runtime = o.runtimeOfSession(e.platformSessionId);
      const where = (e.trees ?? []).slice(0, 2).map((x) => `${x.main ? "主检出目录" : "worktree"} ${x.path ?? "?"}：${(x.files ?? []).slice(0, 3).join("、")}`).join("；");
      const occ: Occurrence = { kind: "memory", runtime, fingerprint: memoryFingerprint(BOUNDARY_RULE), at, sessionId: e.platformSessionId, sample: `越界写入｜第 ${e.turnNo ?? "?"} 回合｜${where}`.slice(0, 260), key: `memory:${e.at}|${e.platformSessionId}|${BOUNDARY_RULE}` };
      if (runtime === "unknown") t.unknownRecorded++;
      if (o.store.add(occ)) { added++; t.added++; t.stored++; } else { t.duplicateOccurrences++; t.duplicateLines++; }
      return;
    }
    if (e.type !== "memory-enforcement-exhausted") { t.notFailure++; return; }
    if (!Number.isFinite(at)) { t.malformed++; return; }
    if (at < o.sinceMs) { t.tooOld++; return; }
    if (!e.platformSessionId) { t.malformed++; return; }
    const runtime = o.runtimeOfSession(e.platformSessionId);
    const problem = exhaustedProblem(o.runtimeDir, e.platformSessionId, e.turnNo ?? 0);
    const rules = e.rules ?? [];
    if (!rules.length) { t.notFailure++; return; }
    let stored = false, duplicate = false;
    for (const rule of rules) {
      const occ: Occurrence = { kind: "memory", runtime, fingerprint: memoryFingerprint(rule), at, sessionId: e.platformSessionId, sample: problem || `规则 ${rule}｜第 ${e.turnNo ?? "?"} 回合`, key: `memory:${e.at}|${e.platformSessionId}|${rule}` };
      if (runtime === "unknown") t.unknownRecorded++;
      if (o.store.add(occ)) { added++; t.added++; stored = true; } else { duplicate = true; t.duplicateOccurrences++; }
    }
    if (stored) t.stored++;
    else if (duplicate) t.duplicateLines++;
    else t.notFailure++;
  });
  cur.offset = next;
  return added;
}

/** 部署前界面检查的运行记录在哪（守候进程与线上检查脚本都往这里写）。 */
export const designGateRunsFile = (guiRoot: string) => join(guiRoot, "data", "apps", "deploy-ops", "diagnostics", "design-polish", "gate-runs.jsonl");
/**
 * 部署前界面检查「没跑起来就放行」的记录：检查器自己坏了不拦上线，所以要在这里数出来（账记在部署日志那一栏）。
 * 运行记录超过上限会被截短重写，文件变小就从头再读，靠去重键不重复入库。
 */
export async function collectDesignGate(o: CollectOptions): Promise<number> {
  const file = designGateRunsFile(o.guiRoot);
  if (!existsSync(file)) return 0;
  const st = statSync(file);
  const cur = (o.store.state.cursors.designGate ??= { offset: 0 });
  const from = st.size >= cur.offset ? cur.offset : 0;
  if (from === st.size) return 0;
  const t = o.stats.deploy;
  let added = 0;
  const next = await readLines(file, from, st.size, (line) => {
    t.lines++;
    const occs = designGateOccurrences(line);
    if (!occs) { t.malformed++; return; }
    if (!occs.length) { t.notFailure++; return; }
    const occ = occs[0]!;
    if (occ.at < o.sinceMs) { t.tooOld++; return; }
    if (o.store.add(occ)) { added++; t.added++; t.stored++; } else t.duplicateLines++;
  });
  cur.offset = next;
  return added;
}

export async function collectFlaky(o: CollectOptions): Promise<number> {
  const file = join(o.guiRoot, "test-gates", "flaky-tests.jsonl");
  if (!existsSync(file)) return 0;
  const st = statSync(file);
  const cur = (o.store.state.cursors.flaky ??= { offset: 0 });
  const from = st.size >= cur.offset ? cur.offset : 0;
  if (from === st.size) return 0;
  const t = o.stats.flaky;
  let added = 0;
  const next = await readLines(file, from, st.size, (line) => {
    t.lines++;
    const occs = flakyOccurrences(line);
    if (!occs.length) { t.malformed++; return; }
    let stored = false, duplicate = false, old = 0;
    for (const occ of occs) {
      if (occ.at < o.sinceMs) { old++; continue; }
      if (o.store.add(occ)) { added++; t.added++; stored = true; } else duplicate = true;
    }
    if (stored) t.stored++;
    else if (old === occs.length) t.tooOld++;
    else if (duplicate) t.duplicateLines++;
    else t.notFailure++;
  });
  cur.offset = next;
  return added;
}
