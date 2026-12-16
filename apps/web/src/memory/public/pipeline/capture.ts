import { appData } from '../../../app-data.js';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildCatalog, canonicalProjectOf } from '../projects.js';
import { looksSensitive } from '../sensitive.js';
import { extractUserContent, resolveMessageOrigin, type MessageOrigin, type MessageSegment } from '@pi-agent/runtime-sessions';
import { readActorIndex, readActorIndexAsync } from './origin.js';
import type { CapturedMessage, MessageContext, SessionDigest, Shipped } from './types.js';

const SHIPPED_RE = /已上线：([0-9a-f]{7,40})（(.+?)）。/s;
/**
 * 「问询」平台记忆时，首条消息里带着一个引用块（格式见 memory-public.js 的 pmAskPrompt / runtime-chat.js 的 rtNoteQuoteOne）：
 * 那条记忆的一句话规则 + 「背景：」（依据原话、演变……）。这些是平台生成的内容、不是用户这次说的话——
 * 提炼和“记住”检测之前必须整块剥掉，否则问询一次某条记忆，就会被当成“又说了一遍”反过来强化它。
 */
const MEMORY_QUOTE_BLOCK = /引用平台记忆（编号 t-[\w-]+ · [^）\n]+）：\n\n(?:>[^\n]*(?:\n|$))+/g;
export const stripMemoryQuotes = (text: string): string => text.replace(MEMORY_QUOTE_BLOCK, '').replace(/^\s+/, '');
/** 引用只供解析指代，不作为新依据；不携带背景里的历史原话。 */
export function memoryQuoteContext(text: string): string | undefined {
  const quotes = [...text.matchAll(MEMORY_QUOTE_BLOCK)].map(m => {
    const [header, , ...lines] = m[0].split('\n');
    const background = lines.findIndex(l => /^>\s*背景：/.test(l));
    return [header, ...lines.slice(0, background < 0 ? lines.length : background)].join('\n').trim();
  });
  return quotes.length ? quotes.join('\n').slice(0, 1600) : undefined;
}
const CORRECTION = /不是必须|不(?:是)?必[须需]|没必要|无需|不用|不需要|不强制|不再|取消|去掉|删掉|删除|改成|改为|改一下|更正|纠正|不对|有误|应该是|应当是|以.+为准/;
const CONFIRM_PRINCIPLE = /(?:就按|按)(?:这些|这个|上述|上面|你说的|新的|这些新的|你总结的)(?:原则|规则|约定|方案|说的)?(?:来|执行|办|做)|确认(?:这些|新的|上述)(?:原则|规则|约定)/;
const QUESTION = /[?？]|(?:是否|为什么|为啥|能否|可否|要不要|是不是)|[吗么呢][。！!\s]*$/;
/** 仅当前引用后的明确纠正，或紧接着该纠正的人类确认；普通问询不触发。 */
export function memoryRevisionContext(text: string, previousHuman = ''): string | undefined {
  const own = stripMemoryQuotes(text).trim();
  if (classifyMessage(own) !== 'user' || !own) return;
  const direct = memoryQuoteContext(text);
  // 疑问中的假设不视为已作出的修订。
  const corrects = (s: string) => CORRECTION.test(s) && !QUESTION.test(s);
  if (direct && corrects(own)) return direct;
  const previous = stripMemoryQuotes(previousHuman).trim();
  if (!direct && CONFIRM_PRINCIPLE.test(own) && !QUESTION.test(own) && !/(?:不要|别|不用|不再)按/.test(own) && classifyMessage(previous) === 'user' && corrects(previous)) return memoryQuoteContext(previousHuman);
}
export type MessageClass = 'user' | 'shipped' | 'auto';
/**
 * 只看正文的旧口径（没有来源记录的历史消息、即时通道的二次过滤）：是不是平台的自动消息，
 * 由统一来源模块的历史兼容规则判断（V3.2：旧前缀只放在 message-origin.ts）；部署通知另外解析出上线记录。
 */
export function classifyMessage(text: string): MessageClass {
  const t = text.trimStart();
  if (t.startsWith('[pi-agent 自动部署通知]') && SHIPPED_RE.test(t)) return 'shipped';
  return resolveMessageOrigin({ kind: 'message', role: 'user', text: t })?.kind === 'harness' ? 'auto' : 'user';
}
export function parseShipped(text: string, at: string, sessionId: string): Shipped | null {
  const m = SHIPPED_RE.exec(text);
  return m ? { at, sha: m[1]!, title: m[2]!.trim(), sessionId } : null;
}

/** worktree 会话的工作目录是 <仓库>/.pi-worktrees/rt-xxx：项目取仓库名。 */
export function repoRootOf(workspace: string): string {
  const i = workspace.indexOf('/.pi-worktrees/');
  return (i >= 0 ? workspace.slice(0, i) : workspace).replace(/\/+$/, '');
}
/** 评估 / 验收 / 基线对照用的临时工作目录（-r1 之类的轮次目录）不是用户的真实项目。 */
const EXCLUDED_WORKSPACE = /\.evaluation-qualification|\/acceptance\/|\/tmp-|\/pi-agent-projects\/|-r\d+(\/|$)|\/pi-agent-eval-runs\//;

interface Binding { platformSessionId?: string; runtimeKind?: string; title?: string; workspace?: string; createdAt?: { at?: string }; turns?: Array<{ clientMessageId?: string; operationId?: string }> }

/** 上下文的长度上限：模型回复取结尾（结论 / 提问都在末尾），系统消息取开头。 */
export const CONTEXT_ASSISTANT_MAX = 500, CONTEXT_SYSTEM_MAX = 200;
const tail = (t: string, n: number): string => { const x = t.trim(); return x.length > n ? `…${x.slice(-n)}` : x; };
const head = (t: string, n: number): string => { const x = t.trim(); return x.length > n ? `${x.slice(0, n)}…` : x; };

/** 用户手动「加入记忆」过的消息：会话 id → 账本 key 集合。 */
export type ManualMarks = ReadonlyMap<string, ReadonlySet<string>>;
export interface CaptureOptions { dataDir: string; since?: string; sessionIds?: string[]; manualMarks?: ManualMarks }
export interface CaptureResult { sessions: SessionDigest[]; projects: string[]; stats: { sessions: number; userMessages: number; autoMessages: number; systemActorMessages: number; shipped: number; sensitiveDropped: number } }

interface CaptureContext {
  opts: CaptureOptions;
  only: Set<string> | null;
  actors: Map<string, string>;
  catalog: { names: string[] };
  eventsDir: string;
  stats: CaptureResult['stats'];
  out: SessionDigest[];
  roomSeen: Set<string>;
}

interface LedgerEvent {
  kind?: string; role?: string; source?: string; key?: string; text?: string; recordedAt?: string; turnNo?: number;
  origin?: MessageOrigin; segments?: MessageSegment[]; subagent?: string; remediation?: { afterTurnNo: number; rootTurnNo: number };
}

/** 逐行解析一个会话的事件账本；同步 / 异步采集共用同一套口径。 */
class SessionReader {
  private readonly messages: CapturedMessage[] = [];
  private readonly shipped: Shipped[] = [];
  private readonly seen = new Set<string>();
  // 用户消息的 key 是 user:<clientMessageId>；经 turn 记录找到 operationId，再到审计里查是谁发的
  private readonly actorOfMessage = new Map<string, string>();
  private lastAssistant = '';
  private lastSystem = '';
  private previousHuman = ''; // 指代只关联紧邻的上一条人类消息

  constructor(
    private readonly ctx: CaptureContext,
    private readonly b: Binding,
    private readonly sid: string,
    private readonly opts: CaptureOptions,
  ) {
    const { actors } = ctx;
    for (const t of b.turns ?? []) { const a = t.operationId ? actors.get(t.operationId) : undefined; if (t.clientMessageId && a) this.actorOfMessage.set(`user:${t.clientMessageId}`, a); }
  }

  handle(line: string): void {
    if (!line.trim()) return;
    let e: LedgerEvent;
    try { e = JSON.parse(line); } catch { return; }
    if (e.kind === 'message' && e.role === 'assistant' && typeof e.text === 'string' && e.text.trim()) { this.lastAssistant = e.text; return; }
    const isPlatformUser = e.kind === 'message' && e.role === 'user' && e.source === 'platform';
    const isPlatformNotice = e.kind === 'notice' && e.source === 'platform';
    if ((!isPlatformUser && !isPlatformNotice) || typeof e.text !== 'string' || !e.text.trim()) return;
    if (e.key) { if (this.seen.has(e.key)) return; this.seen.add(e.key); }
    const rawText = e.text;
    e.text = stripMemoryQuotes(e.text);
    const at = e.recordedAt ?? '';
    if (this.opts.since && at < this.opts.since) return;
    if (e.text.trimStart().startsWith('[pi-agent 自动部署通知]') && SHIPPED_RE.test(e.text)) { const s = parseShipped(e.text, at, this.sid); if (s) { this.shipped.push(s); this.ctx.stats.shipped++; } this.lastSystem = e.text; return; }
    if (isPlatformNotice) return;
    // 谁说的（V3.2）：有来源记录看来源（混合消息只取用户段）；旧数据按审计里的发送者 + 旧前缀补算。
    // 旧数据里 local / public 的消息虽然记为「未验证」，仍按迁移前的口径当用户的话：会话有新消息时会整段重新提炼，
    // 如果改口径，已有记忆会被成批撤掉（方案 §8「不做无依据的批量删除」）。新消息一律有来源，不受影响。
    const legacyActor = e.key ? this.actorOfMessage.get(e.key) : undefined;
    const origin = resolveMessageOrigin({ kind: 'message', role: 'user', text: rawText, ...(e.origin ? { origin: e.origin } : {}), ...(e.subagent ? { subagent: e.subagent } : {}), ...(e.remediation ? { remediation: e.remediation } : {}) }, { ...(legacyActor ? { legacyActor } : {}) });
    const own = extractUserContent({ kind: 'message', role: 'user', text: rawText, ...(e.origin ? { origin: e.origin } : {}), ...(e.segments ? { segments: e.segments } : {}) }, { hints: { ...(legacyActor ? { legacyActor } : {}) } });
    if (!own.trim()) { if (origin?.kind === 'harness' && legacyActor && origin.channel === 'legacy' && origin.verified) this.ctx.stats.systemActorMessages++; else this.ctx.stats.autoMessages++; this.lastSystem = e.text; return; }
    // 群聊同一条人类消息会投递给每个成员：只算一次证据
    const roomMessage = e.segments?.find(x => x.origin.kind === 'user' && x.origin.producer === 'user.room')?.origin.causedBy;
    if (roomMessage) { if (this.ctx.roomSeen.has(roomMessage)) return; this.ctx.roomSeen.add(roomMessage); }
    e.text = stripMemoryQuotes(own);
    const revision = memoryRevisionContext(own, this.previousHuman);
    this.previousHuman = own;
    if (!e.text.trim()) return;                       // 只有引用，不构成依据，也不延续前一次纠正
    if (looksSensitive(e.text) || (revision && looksSensitive(revision))) { this.ctx.stats.sensitiveDropped++; this.previousHuman = ''; this.lastAssistant = ''; this.lastSystem = ''; return; }
    const context: MessageContext = {};
    if (revision) context.memory = revision;
    if (this.lastAssistant && !looksSensitive(this.lastAssistant)) context.assistant = tail(this.lastAssistant, CONTEXT_ASSISTANT_MAX);
    if (this.lastSystem && !looksSensitive(this.lastSystem)) context.system = head(this.lastSystem, CONTEXT_SYSTEM_MAX);
    this.lastAssistant = ''; this.lastSystem = '';
    this.messages.push({ at, text: e.text.trim(), ...(e.key ? { key: e.key } : {}), ...(e.key && this.opts.manualMarks?.get(this.sid)?.has(e.key) ? { manual: true } : {}), ...(revision ? { memoryRevision: true } : {}), ...(e.turnNo != null ? { turnNo: e.turnNo } : {}), ...(context.assistant || context.system || context.memory ? { context } : {}) });
    this.ctx.stats.userMessages++;
  }

  finish(): void {
    if (!this.messages.length && !this.shipped.length) return;
    const { b, sid } = this;
    const ctx = this.ctx;
    const project = canonicalProjectOf({ workspace: repoRootOf(b.workspace!) });
    const known = project && ctx.catalog.names.includes(project) ? project : null;
    ctx.stats.sessions++;
    ctx.out.push({ sessionId: sid, runtime: b.runtimeKind ?? '?', project: known, title: b.title ?? '', startedAt: b.createdAt?.at ?? this.messages[0]?.at ?? '', messages: this.messages, shipped: this.shipped });
  }
}

const buildContext = (opts: CaptureOptions, bindings: Binding[], actors: Map<string, string>, eventsDir: string): CaptureContext => ({
  opts,
  only: opts.sessionIds ? new Set(opts.sessionIds) : null,
  actors,
  catalog: buildCatalog(bindings.map(b => ({ workspace: repoRootOf(b.workspace!) }))),
  eventsDir,
  stats: { sessions: 0, userMessages: 0, autoMessages: 0, systemActorMessages: 0, shipped: 0, sensitiveDropped: 0 },
  out: [],
  roomSeen: new Set<string>(),
});

const finishCapture = (ctx: CaptureContext): CaptureResult => {
  ctx.out.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return { sessions: ctx.out, projects: ctx.catalog.names, stats: ctx.stats };
};

/** 读平台事件账本，产出每个会话的用户原话与部署通知。纯读，不写任何文件。 */
export function captureSessions(opts: CaptureOptions): CaptureResult {
  const raw = JSON.parse(readFileSync(appData(opts.dataDir, 'memory').foreign('runtime-sessions', 'runtime', 'bindings.json'), 'utf8')) as unknown;
  const list = (Array.isArray(raw) ? raw : Object.values((raw as { bindings?: object }).bindings ?? (raw as object))) as Binding[];
  const bindings = list.filter(b => b?.platformSessionId && b.workspace && !EXCLUDED_WORKSPACE.test(b.workspace));
  const actors = readActorIndex(appData(opts.dataDir, 'memory').foreign('runtime-sessions', 'runtime', 'audit.jsonl'));
  const eventsDir = appData(opts.dataDir, 'memory').foreign('runtime-sessions', 'runtime', 'events');
  const ctx = buildContext(opts, bindings, actors, eventsDir);
  for (const b of bindings) {
    const sid = b.platformSessionId!;
    if (ctx.only && !ctx.only.has(sid)) continue;
    const file = join(eventsDir, `${sid}.jsonl`);
    if (!existsSync(file)) continue;
    const reader = new SessionReader(ctx, b, sid, opts);
    for (const line of readFileSync(file, 'utf8').split('\n')) reader.handle(line);
    reader.finish();
  }
  return finishCapture(ctx);
}

const CAPTURE_YIELD_MS = 8;
const yieldToLoop = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * 异步版采集：账本可达 1 GB 以上，在线服务里同步读会卡住整个事件循环几十秒；
 * 这里分批读、解析期间让出事件循环，口径与 captureSessions 完全一致。
 */
export async function captureSessionsAsync(opts: CaptureOptions): Promise<CaptureResult> {
  const raw = JSON.parse(await readFile(appData(opts.dataDir, 'memory').foreign('runtime-sessions', 'runtime', 'bindings.json'), 'utf8')) as unknown;
  const list = (Array.isArray(raw) ? raw : Object.values((raw as { bindings?: object }).bindings ?? (raw as object))) as Binding[];
  const bindings = list.filter(b => b?.platformSessionId && b.workspace && !EXCLUDED_WORKSPACE.test(b.workspace));
  const actors = await readActorIndexAsync(appData(opts.dataDir, 'memory').foreign('runtime-sessions', 'runtime', 'audit.jsonl'));
  const eventsDir = appData(opts.dataDir, 'memory').foreign('runtime-sessions', 'runtime', 'events');
  const ctx = buildContext(opts, bindings, actors, eventsDir);
  await yieldToLoop();
  for (const b of bindings) {
    const sid = b.platformSessionId!;
    if (ctx.only && !ctx.only.has(sid)) continue;
    const file = join(eventsDir, `${sid}.jsonl`);
    if (!existsSync(file)) continue;
    const reader = new SessionReader(ctx, b, sid, opts);
    const text = await readFile(file, 'utf8');
    let lastYield = Date.now(), n = 0;
    for (const line of text.split('\n')) {
      reader.handle(line);
      if ((++n & 255) === 0 && Date.now() - lastYield >= CAPTURE_YIELD_MS) {
        await yieldToLoop();
        lastYield = Date.now();
      }
    }
    reader.finish();
    await yieldToLoop();
  }
  return finishCapture(ctx);
}
