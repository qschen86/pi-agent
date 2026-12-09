/**
 * Privacy Proxy 请求体差异追踪（默认关闭，只记哈希与位置，绝不记原文）：
 * 用途：排查「跨回合 prompt cache 整段失效」这类问题——把同一会话相邻两次出网请求的
 * tools / system / messages 逐条哈希，直接指出从哪一条开始不一样，以及 cache_control 断点位置。
 * 开关：构造参数 `trace` 或环境变量 PI_AGENT_PRIVACY_TRACE_FILE（JSONL 追加写入）。
 */
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

/** 单条消息的指纹：只保留角色、块数、块内 cache_control 位置与哈希（哈希不含 cache_control，断点挪位不算内容变化） */
export interface PrivacyTraceMessage {
  i: number;
  role: string;
  sha: string;
  blocks: number;
  cacheControl: number[];
}

export interface PrivacyTraceBlockSummary {
  count: number;
  sha: string;
  cacheControl: number[];
}

export interface PrivacyTraceRecord {
  at: string;
  sessionId: string;
  trackerKey?: string;
  requestIndex: number;
  path: string;
  protocol: string;
  /** 脱敏前的请求体哈希（同内容两次请求应一致） */
  incomingBodySha: string;
  /** 实际发给上游的请求体哈希 */
  outgoingBodySha: string;
  tools?: PrivacyTraceBlockSummary;
  system?: PrivacyTraceBlockSummary;
  messages?: {
    count: number;
    /** 默认只保留前 maxMessages 条的逐条指纹 */
    items: PrivacyTraceMessage[];
    truncated: boolean;
  };
  /** 与同 sessionId 上一次被追踪请求相比：tools / system 是否有变化 */
  toolsChanged?: boolean;
  systemChanged?: boolean;
  /** 与上一次相比第一条不一致的消息下标；-1 表示消息前缀完全一致 */
  firstMismatchIndex?: number;
  /** 相邻两次请求一致的 messages 条数（用于确认「差异点之前是否全命中」） */
  commonMessagePrefix?: number;
}

export interface PrivacyTraceOptions {
  /** JSONL 输出路径；不传时读环境变量 PI_AGENT_PRIVACY_TRACE_FILE */
  file?: string;
  /** 额外接收器（测试或外部采集） */
  sink?: (record: PrivacyTraceRecord) => void;
  /** 每请求保留的 messages 条数上限，默认 256（超出部分只计数量） */
  maxMessages?: number;
  /**
   * 运行时开关文件（touch 后不必重启服务就能开追踪）：
   * 默认 $PI_AGENT_WEB_DATA/apps/shell/privacy-trace.on，输出到同目录 privacy-trace.jsonl。
   * 传空字符串可关闭该文件开关。
   */
  sentinelFile?: string;
}

const sha12 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12);

/**
 * 内容哈希：先去掉所有 cache_control 再算。
 * 缓存断点每次请求都会往后挪（上一次打在 messages[4] 上，这次打在 messages[6] 上），它本身不影响缓存前缀；
 * 把它算进哈希，断点一挪就会被误报成「这条消息变了」。断点位置另外记在 cacheControl 里。
 */
function stripCacheControl(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripCacheControl);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === "cache_control") continue;
    out[k] = stripCacheControl(v);
  }
  return out;
}
const contentSha = (value: unknown): string => sha12(JSON.stringify(stripCacheControl(value)));

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function cacheControlIndexes(blocks: unknown): number[] {
  if (!Array.isArray(blocks)) return [];
  const out: number[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (isRecord(b) && b["cache_control"] !== undefined) out.push(i);
  }
  return out;
}

/** 摘要一组块（tools / system）：块数、整体哈希、cache_control 所在块下标 */
export function summarizeBlocks(blocks: unknown): PrivacyTraceBlockSummary | undefined {
  if (blocks === undefined || blocks === null) return undefined;
  const list = Array.isArray(blocks) ? blocks : [blocks];
  return { count: list.length, sha: contentSha(blocks), cacheControl: cacheControlIndexes(list) };
}

/** 逐条消息指纹（只含哈希与位置，不含文本） */
export function summarizeMessages(messages: unknown, maxMessages: number): PrivacyTraceRecord["messages"] | undefined {
  if (!Array.isArray(messages)) return undefined;
  const limit = Math.max(0, maxMessages);
  const items: PrivacyTraceMessage[] = [];
  for (let i = 0; i < Math.min(messages.length, limit); i++) {
    const msg = messages[i];
    const content = isRecord(msg) ? msg["content"] : undefined;
    items.push({
      i,
      role: isRecord(msg) && typeof msg["role"] === "string" ? msg["role"] : "",
      sha: contentSha(msg),
      blocks: Array.isArray(content) ? content.length : content === undefined ? 0 : 1,
      cacheControl: cacheControlIndexes(content)
    });
  }
  return { count: messages.length, items, truncated: messages.length > limit };
}

/** 从 Anthropic / OpenAI 三种协议请求体里取出一致的比较视图 */
export function traceViewOf(body: Record<string, unknown>): {
  tools?: PrivacyTraceBlockSummary;
  system?: PrivacyTraceBlockSummary;
  messages?: unknown;
} {
  return {
    tools: summarizeBlocks(body["tools"]),
    system: summarizeBlocks(body["system"] ?? body["instructions"]),
    messages: Array.isArray(body["messages"]) ? body["messages"] : Array.isArray(body["input"]) ? body["input"] : undefined
  };
}

export class PrivacyTraceRecorder {
  private readonly file?: string;
  private readonly sink?: (record: PrivacyTraceRecord) => void;
  private readonly maxMessages: number;
  private readonly sentinelFile?: string;
  private readonly sentinelOutput?: string;
  private readonly lastBySession = new Map<string, { toolsSha?: string; systemSha?: string; messageShas: string[] }>();

  constructor(options: PrivacyTraceOptions = {}) {
    const envFile = process.env["PI_AGENT_PRIVACY_TRACE_FILE"]?.trim();
    this.file = options.file ?? (envFile ? envFile : undefined);
    this.sink = options.sink;
    this.maxMessages = options.maxMessages ?? 256;
    const dataDir = process.env["PI_AGENT_WEB_DATA"]?.trim();
    this.sentinelFile = options.sentinelFile !== undefined
      ? options.sentinelFile || undefined
      : dataDir ? join(dataDir, "apps", "shell", "privacy-trace.on") : undefined;
    this.sentinelOutput = this.sentinelFile ? join(dirname(this.sentinelFile), "privacy-trace.jsonl") : undefined;
  }

  get enabled(): boolean {
    return Boolean(this.file || this.sink);
  }

  /** 每次请求前调用：显式开启，或运行时开关文件存在 */
  active(): boolean {
    if (this.enabled) return true;
    if (!this.sentinelFile) return false;
    try {
      return existsSync(this.sentinelFile);
    } catch {
      return false;
    }
  }

  record(input: {
    sessionId: string;
    trackerKey?: string;
    requestIndex: number;
    path: string;
    protocol: string;
    incomingBodySha: string;
    outgoingBodySha: string;
    body: Record<string, unknown>;
  }): PrivacyTraceRecord {
    const view = traceViewOf(input.body);
    const messages = summarizeMessages(view.messages, this.maxMessages);
    const prev = this.lastBySession.get(input.sessionId);
    const messageShas = messages ? messages.items.map((m) => m.sha) : [];
    let firstMismatchIndex: number | undefined;
    let commonMessagePrefix: number | undefined;
    if (prev) {
      const n = Math.min(prev.messageShas.length, messageShas.length);
      let common = 0;
      while (common < n && prev.messageShas[common] === messageShas[common]) common += 1;
      commonMessagePrefix = common;
      firstMismatchIndex = common < messageShas.length || common < prev.messageShas.length ? common : -1;
    }
    const record: PrivacyTraceRecord = {
      at: new Date().toISOString(),
      sessionId: input.sessionId,
      ...(input.trackerKey ? { trackerKey: input.trackerKey } : {}),
      requestIndex: input.requestIndex,
      path: input.path,
      protocol: input.protocol,
      incomingBodySha: input.incomingBodySha,
      outgoingBodySha: input.outgoingBodySha,
      ...(view.tools ? { tools: view.tools } : {}),
      ...(view.system ? { system: view.system } : {}),
      ...(messages ? { messages } : {}),
      ...(prev ? {
        toolsChanged: prev.toolsSha !== view.tools?.sha,
        systemChanged: prev.systemSha !== view.system?.sha,
        firstMismatchIndex,
        commonMessagePrefix
      } : {})
    };
    this.lastBySession.set(input.sessionId, {
      ...(view.tools?.sha ? { toolsSha: view.tools.sha } : {}),
      ...(view.system?.sha ? { systemSha: view.system.sha } : {}),
      messageShas
    });
    this.write(record);
    return record;
  }

  private write(record: PrivacyTraceRecord): void {
    try {
      this.sink?.(record);
    } catch {
      /* 追踪失败不影响转发 */
    }
    if (!this.file && !this.sentinelOutput) return;
    const target = this.file ?? this.sentinelOutput!;
    try {
      mkdirSync(dirname(target), { recursive: true });
      appendFileSync(target, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    } catch {
      /* 盘写失败不影响转发 */
    }
  }
}

/** 请求体哈希（用于判断「同一份内容」是否被重复发送） */
export function bodySha(body: Buffer | string | undefined): string {
  if (body === undefined) return "";
  return sha12(typeof body === "string" ? body : body.toString("utf8"));
}
