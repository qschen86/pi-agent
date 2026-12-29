/**
 * 宿主机本地环回 LLM HTTP Reverse Proxy（Phase 2 核心）：
 * - 仅监听 127.0.0.1；按每轮/每会话动态注册 routeToken（一次性假凭据）；
 * - 真实 Provider API Key 留在宿主机，Proxy 转发前注入（解决 ADR-0808 沙箱可见本轮密钥的问题）；
 * - 同时支持 OpenAI Chat Completions、OpenAI Responses API、Anthropic Messages API：
 *   - 出网请求：对 system / messages / tool_result / input / tool_use 全量脱敏；
 *   - 非流式回流：无感还原文本与 tool_use / function.arguments；
 *   - 流式 SSE 回流：多通道独立状态机滑动窗口还原 + tool_use JSON fragment 转义 + 结束前 flush。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import type { AnonymizeContext, PrivacyGuardEngine } from "./engine.js";
import type { StreamingDeanonymizer } from "./streaming.js";
import type { PrivacyProfile, PrivacySourceChannel } from "./types.js";
import { PrivacyTraceRecorder, bodySha, type PrivacyTraceOptions } from "./trace.js";

export type LlmWireProtocol = "openai" | "anthropic" | "auto";

export interface ProxyRouteConfig {
  /** 可选自定义 token；缺省由 Proxy 生成 32 字节随机 hex */
  routeToken?: string;
  sessionId: string;
  /** 本轮统计追踪键，如 `${sessionId}:turn:${turnNo}` */
  trackerKey?: string;
  /** 真实上游基础 URL（如 https://api.deepseek.com/v1 或 https://api.anthropic.com） */
  upstreamBaseUrl: string;
  protocol?: LlmWireProtocol;
  /** 宿主机代签的真实凭据；不传时透传客户端原认证头（如 OAuth） */
  upstreamAuth?: {
    headerName: string;
    headerValue: string;
  };
  /** 额外固定透传给上游的请求头 */
  extraUpstreamHeaders?: Record<string, string>;
  profile?: PrivacyProfile;
}

export interface RegisteredProxyRoute {
  routeToken: string;
  /** 带路由前缀的本地代理 BaseURL，直接写入 Pi models.json 或 ANTHROPIC_BASE_URL */
  proxyBaseUrl: string;
  /** 发给沙箱进程的占位 API Key（真实 Key 绝不进沙箱） */
  placeholderApiKey: string;
  /** 正文已过脱敏引擎且上游成功接收的模型请求数，排除探活、空正文和失败请求。 */
  getRequestCount(): number;
  /** 本地因无法脱敏而拒绝的请求次数。 */
  getRejectedCount(): number;
  dispose(): void;
}

interface InternalRoute extends ProxyRouteConfig {
  routeToken: string;
  upstreamUrl: URL;
  protocol: LlmWireProtocol;
  receivedCount: number;
  rejectedCount: number;
  requestCount: number;
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "accept-encoding"
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function readRequestBody(req: IncomingMessage, maxBytes = 20 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body exceeds proxy limit"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function roleToChannel(role: unknown): PrivacySourceChannel {
  if (role === "system" || role === "developer") return "system_prompt";
  if (role === "tool") return "tool_output";
  return "user_prompt";
}

function detectProtocol(declared: LlmWireProtocol, pathname: string, body: Record<string, unknown>): "anthropic" | "openai-responses" | "openai-chat" {
  if (pathname.endsWith("/responses") || ("input" in body && !("messages" in body))) {
    return "openai-responses";
  }
  if (declared === "anthropic" || pathname.endsWith("/messages")) {
    return "anthropic";
  }
  if (declared === "openai") return "openai-chat";
  if ("anthropic_version" in body || (Array.isArray(body.messages) && body.messages.some((m) => isRecord(m) && Array.isArray(m.content) && m.content.some((b) => isRecord(b) && (b.type === "tool_result" || b.type === "tool_use"))))) {
    return "anthropic";
  }
  return "openai-chat";
}

/** 脱敏 JSON 字符串形式的参数（优先解析 JSON 递归脱敏字符串字段，保住 JSON 合法性） */
async function anonymizeJsonStringField(
  raw: string,
  engine: PrivacyGuardEngine,
  ctx: AnonymizeContext
): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const r = await engine.anonymize(raw, ctx);
    return r.text;
  }
  // 合法 JSON 内部的脱敏异常必须交给上层拦截，不能改用原始转义串重试。
  const { value, changed } = await engine.anonymizeJsonValue(parsed, ctx);
  return changed ? JSON.stringify(value) : raw;
}

/** 还原 JSON 字符串形式的参数（优先解析 JSON 递归还原，保住引号/换行转义合法） */
function deanonymizeJsonStringField(
  raw: string,
  engine: PrivacyGuardEngine,
  ctx: { sessionId: string; trackerKey?: string }
): string {
  if (!raw || !raw.includes("⟪")) return raw;
  try {
    const parsed = JSON.parse(raw) as unknown;
    const restored = engine.deanonymizeJson(parsed, ctx);
    return JSON.stringify(restored);
  } catch {
    return engine.deanonymize(raw, { ...ctx, escapeMode: "json-string" });
  }
}

/** 出网请求体脱敏（兼容 OpenAI Chat / OpenAI Responses / Anthropic Messages） */
export async function anonymizeLlmRequestBody(
  body: Record<string, unknown>,
  protocol: "anthropic" | "openai-responses" | "openai-chat",
  engine: PrivacyGuardEngine,
  route: { sessionId: string; trackerKey?: string; profile?: PrivacyProfile },
  onTextChecked?: () => void
): Promise<Record<string, unknown>> {
  const baseCtx = { sessionId: route.sessionId, trackerKey: route.trackerKey, profile: route.profile, onTextChecked };
  const clone: Record<string, unknown> = structuredClone(body);

  const anonymizeContentBlocks = async (content: unknown, channel: PrivacySourceChannel): Promise<unknown> => {
    if (typeof content === "string") {
      return (await engine.anonymize(content, { ...baseCtx, channel })).text;
    }
    if (!Array.isArray(content)) return content;
    const next = [];
    for (const block of content) {
      if (typeof block === "string") {
        next.push((await engine.anonymize(block, { ...baseCtx, channel })).text);
        continue;
      }
      if (!isRecord(block)) {
        next.push(block);
        continue;
      }
      const b = { ...block };
      if ((b.type === "text" || b.type === "input_text" || b.type === "output_text") && typeof b.text === "string") {
        b.text = (await engine.anonymize(b.text, { ...baseCtx, channel })).text;
      } else if (b.type === "tool_result") {
        b.content = await anonymizeContentBlocks(b.content, "tool_output");
      } else if (b.type === "tool_use" && b.input !== undefined) {
        b.input = (await engine.anonymizeJsonValue(b.input, { ...baseCtx, channel: "tool_output" })).value;
      } else if (typeof b.text === "string") {
        b.text = (await engine.anonymize(b.text, { ...baseCtx, channel })).text;
      }
      next.push(b);
    }
    return next;
  };

  if (protocol === "anthropic") {
    if (clone.system !== undefined) {
      clone.system = await anonymizeContentBlocks(clone.system, "system_prompt");
    }
    if (Array.isArray(clone.messages)) {
      for (const msg of clone.messages) {
        if (!isRecord(msg)) continue;
        msg.content = await anonymizeContentBlocks(msg.content, roleToChannel(msg.role));
      }
    }
    return clone;
  }

  if (protocol === "openai-responses") {
    if (typeof clone.instructions === "string") {
      clone.instructions = (await engine.anonymize(clone.instructions, { ...baseCtx, channel: "system_prompt" })).text;
    }
    if (typeof clone.input === "string") {
      clone.input = (await engine.anonymize(clone.input, { ...baseCtx, channel: "user_prompt" })).text;
    } else if (Array.isArray(clone.input)) {
      for (const item of clone.input) {
        if (!isRecord(item)) continue;
        if (item.type === "function_call_output" && typeof item.output === "string") {
          item.output = (await engine.anonymize(item.output, { ...baseCtx, channel: "tool_output" })).text;
        } else if (item.type === "function_call" && typeof item.arguments === "string") {
          item.arguments = await anonymizeJsonStringField(item.arguments, engine, { ...baseCtx, channel: "tool_output" });
        } else if (item.content !== undefined) {
          item.content = await anonymizeContentBlocks(item.content, roleToChannel(item.role));
        }
      }
    }
    return clone;
  }

  // openai-chat
  if (Array.isArray(clone.messages)) {
    for (const msg of clone.messages) {
      if (!isRecord(msg)) continue;
      const ch = roleToChannel(msg.role);
      if (msg.content !== undefined) {
        msg.content = await anonymizeContentBlocks(msg.content, ch);
      }
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (isRecord(tc) && isRecord(tc.function) && typeof tc.function.arguments === "string") {
            tc.function.arguments = await anonymizeJsonStringField(tc.function.arguments, engine, { ...baseCtx, channel: "tool_output" });
          }
        }
      }
    }
  }
  return clone;
}

/** 非流式 JSON 响应体反脱敏 */
export function deanonymizeLlmResponseBody(
  body: Record<string, unknown>,
  protocol: "anthropic" | "openai-responses" | "openai-chat",
  engine: PrivacyGuardEngine,
  ctx: { sessionId: string; trackerKey?: string }
): Record<string, unknown> {
  const clone: Record<string, unknown> = structuredClone(body);

  if (protocol === "anthropic") {
    if (Array.isArray(clone.content)) {
      for (const block of clone.content) {
        if (!isRecord(block)) continue;
        if (typeof block.text === "string") block.text = engine.deanonymize(block.text, ctx);
        if (typeof block.thinking === "string") block.thinking = engine.deanonymize(block.thinking, ctx);
        if (block.type === "tool_use" && block.input !== undefined) {
          block.input = engine.deanonymizeJson(block.input, ctx);
        }
      }
    }
    return clone;
  }

  if (protocol === "openai-responses") {
    if (typeof clone.output_text === "string") clone.output_text = engine.deanonymize(clone.output_text, ctx);
    if (Array.isArray(clone.output)) {
      for (const item of clone.output) {
        if (!isRecord(item)) continue;
        if (typeof item.arguments === "string") {
          item.arguments = deanonymizeJsonStringField(item.arguments, engine, ctx);
        }
        if (Array.isArray(item.content)) {
          for (const part of item.content) {
            if (isRecord(part) && typeof part.text === "string") {
              part.text = engine.deanonymize(part.text, ctx);
            }
          }
        }
      }
    }
    return clone;
  }

  // openai-chat
  if (Array.isArray(clone.choices)) {
    for (const choice of clone.choices) {
      if (!isRecord(choice) || !isRecord(choice.message)) continue;
      const msg = choice.message;
      if (typeof msg.content === "string") msg.content = engine.deanonymize(msg.content, ctx);
      if (typeof msg.reasoning_content === "string") msg.reasoning_content = engine.deanonymize(msg.reasoning_content, ctx);
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (isRecord(tc) && isRecord(tc.function) && typeof tc.function.arguments === "string") {
            tc.function.arguments = deanonymizeJsonStringField(tc.function.arguments, engine, ctx);
          }
        }
      }
    }
  }
  return clone;
}

/**
 * 流式 SSE 反脱敏转换器（按协议与多路 delta index 分别维护独立缓冲状态机）。
 */
export class LlmSseDeanonymizer {
  private lineBuffer = "";
  private currentEventType = "";
  private dataLines: string[] = [];
  private readonly streams = new Map<string, { decoder: StreamingDeanonymizer; kind: string; meta: Record<string, unknown> }>();

  constructor(
    private readonly protocol: "anthropic" | "openai-responses" | "openai-chat",
    private readonly engine: PrivacyGuardEngine,
    private readonly ctx: { sessionId: string; trackerKey?: string }
  ) {}

  private getStream(key: string, kind: string, escapeMode: "raw" | "json-string", meta: Record<string, unknown> = {}): StreamingDeanonymizer {
    let slot = this.streams.get(key);
    if (!slot) {
      slot = {
        decoder: this.engine.createStreamDeanonymizer({ ...this.ctx, escapeMode }),
        kind,
        meta
      };
      this.streams.set(key, slot);
    }
    return slot.decoder;
  }

  private formatSseFrame(eventName: string | undefined, payload: string): string {
    return `${eventName ? `event: ${eventName}\n` : ""}data: ${payload}\n\n`;
  }

  private flushAnthropicIndex(index: number): string {
    let out = "";
    for (const [key, slot] of [...this.streams.entries()]) {
      if (slot.meta.index !== index) continue;
      const tail = slot.decoder.flush();
      this.streams.delete(key);
      if (!tail) continue;
      if (slot.kind === "text") {
        out += this.formatSseFrame("content_block_delta", JSON.stringify({ type: "content_block_delta", index, delta: { type: "text_delta", text: tail } }));
      } else if (slot.kind === "thinking") {
        out += this.formatSseFrame("content_block_delta", JSON.stringify({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: tail } }));
      } else if (slot.kind === "input_json") {
        out += this.formatSseFrame("content_block_delta", JSON.stringify({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: tail } }));
      }
    }
    return out;
  }

  private flushAllOpenAiChat(templateChunk?: Record<string, unknown>): string {
    let out = "";
    const base = {
      id: templateChunk?.id ?? "chatcmpl-privacy-flush",
      object: templateChunk?.object ?? "chat.completion.chunk",
      created: templateChunk?.created ?? Math.floor(Date.now() / 1000),
      model: templateChunk?.model ?? ""
    };
    for (const [key, slot] of [...this.streams.entries()]) {
      const tail = slot.decoder.flush();
      this.streams.delete(key);
      if (!tail) continue;
      const choiceIndex = Number(slot.meta.choiceIndex ?? 0);
      if (slot.kind === "content") {
        out += this.formatSseFrame(undefined, JSON.stringify({ ...base, choices: [{ index: choiceIndex, delta: { content: tail }, finish_reason: null }] }));
      } else if (slot.kind === "reasoning") {
        out += this.formatSseFrame(undefined, JSON.stringify({ ...base, choices: [{ index: choiceIndex, delta: { reasoning_content: tail }, finish_reason: null }] }));
      } else if (slot.kind === "tool_args") {
        const toolIndex = Number(slot.meta.toolIndex ?? 0);
        out += this.formatSseFrame(undefined, JSON.stringify({
          ...base,
          choices: [{ index: choiceIndex, delta: { tool_calls: [{ index: toolIndex, function: { arguments: tail } }] }, finish_reason: null }]
        }));
      }
    }
    return out;
  }

  private flushAllRemaining(): string {
    if (this.protocol === "openai-chat") return this.flushAllOpenAiChat();
    let out = "";
    for (const [key, slot] of [...this.streams.entries()]) {
      const tail = slot.decoder.flush();
      this.streams.delete(key);
      if (!tail) continue;
      if (this.protocol === "anthropic") {
        const index = Number(slot.meta.index ?? 0);
        if (slot.kind === "text") {
          out += this.formatSseFrame("content_block_delta", JSON.stringify({ type: "content_block_delta", index, delta: { type: "text_delta", text: tail } }));
        } else if (slot.kind === "thinking") {
          out += this.formatSseFrame("content_block_delta", JSON.stringify({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: tail } }));
        } else if (slot.kind === "input_json") {
          out += this.formatSseFrame("content_block_delta", JSON.stringify({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: tail } }));
        }
      } else if (this.protocol === "openai-responses") {
        if (slot.kind === "output_text") {
          out += this.formatSseFrame("response.output_text.delta", JSON.stringify({ type: "response.output_text.delta", ...slot.meta, delta: tail }));
        } else if (slot.kind === "fn_args") {
          out += this.formatSseFrame("response.function_call_arguments.delta", JSON.stringify({ type: "response.function_call_arguments.delta", ...slot.meta, delta: tail }));
        }
      }
    }
    return out;
  }

  private processEvent(eventName: string, rawData: string): string {
    const trimmed = rawData.trim();
    if (!trimmed) return "";
    if (trimmed === "[DONE]") {
      return this.flushAllRemaining() + this.formatSseFrame(eventName || undefined, "[DONE]");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return this.formatSseFrame(eventName || undefined, rawData);
    }
    if (!isRecord(parsed)) return this.formatSseFrame(eventName || undefined, rawData);

    if (this.protocol === "anthropic") {
      const type = String(parsed.type ?? eventName ?? "");
      if (type === "content_block_delta" && isRecord(parsed.delta)) {
        const idx = Number(parsed.index ?? 0);
        const delta = parsed.delta;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          delta.text = this.getStream(`a:text:${idx}`, "text", "raw", { index: idx }).push(delta.text);
        } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          delta.thinking = this.getStream(`a:thinking:${idx}`, "thinking", "raw", { index: idx }).push(delta.thinking);
        } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          delta.partial_json = this.getStream(`a:json:${idx}`, "input_json", "json-string", { index: idx }).push(delta.partial_json);
        }
        return this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
      }
      if (type === "content_block_stop") {
        const idx = Number(parsed.index ?? 0);
        const flushed = this.flushAnthropicIndex(idx);
        return flushed + this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
      }
      if (type === "message_stop") {
        return this.flushAllRemaining() + this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
      }
      return this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
    }

    if (this.protocol === "openai-responses") {
      const type = String(parsed.type ?? eventName ?? "");
      if (type === "response.output_text.delta" && typeof parsed.delta === "string") {
        const key = `r:text:${String(parsed.item_id ?? "")}:${String(parsed.content_index ?? 0)}`;
        parsed.delta = this.getStream(key, "output_text", "raw", { item_id: parsed.item_id, output_index: parsed.output_index, content_index: parsed.content_index }).push(parsed.delta);
        return this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
      }
      if (type === "response.function_call_arguments.delta" && typeof parsed.delta === "string") {
        const key = `r:args:${String(parsed.item_id ?? "")}:${String(parsed.output_index ?? 0)}`;
        parsed.delta = this.getStream(key, "fn_args", "json-string", { item_id: parsed.item_id, output_index: parsed.output_index }).push(parsed.delta);
        return this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
      }
      if (type === "response.output_text.done" && typeof parsed.text === "string") {
        const flushed = this.flushAllRemaining();
        parsed.text = this.engine.deanonymize(parsed.text, this.ctx);
        return flushed + this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
      }
      if (type === "response.function_call_arguments.done" && typeof parsed.arguments === "string") {
        const flushed = this.flushAllRemaining();
        parsed.arguments = deanonymizeJsonStringField(parsed.arguments, this.engine, this.ctx);
        return flushed + this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
      }
      if (type === "response.completed" && isRecord(parsed.response)) {
        const flushed = this.flushAllRemaining();
        parsed.response = deanonymizeLlmResponseBody(parsed.response, "openai-responses", this.engine, this.ctx);
        return flushed + this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
      }
      return this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
    }

    // openai-chat
    let preFlush = "";
    if (Array.isArray(parsed.choices)) {
      let hasFinish = false;
      for (const choice of parsed.choices) {
        if (!isRecord(choice)) continue;
        const cIdx = Number(choice.index ?? 0);
        if (isRecord(choice.delta)) {
          const delta = choice.delta;
          if (typeof delta.content === "string") {
            delta.content = this.getStream(`o:c:${cIdx}`, "content", "raw", { choiceIndex: cIdx }).push(delta.content);
          }
          if (typeof delta.reasoning_content === "string") {
            delta.reasoning_content = this.getStream(`o:r:${cIdx}`, "reasoning", "raw", { choiceIndex: cIdx }).push(delta.reasoning_content);
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              if (!isRecord(tc) || !isRecord(tc.function) || typeof tc.function.arguments !== "string") continue;
              const tIdx = Number(tc.index ?? 0);
              tc.function.arguments = this.getStream(`o:t:${cIdx}:${tIdx}`, "tool_args", "json-string", { choiceIndex: cIdx, toolIndex: tIdx }).push(tc.function.arguments);
            }
          }
        }
        if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
          hasFinish = true;
        }
      }
      if (hasFinish) {
        preFlush = this.flushAllOpenAiChat(parsed);
      }
    }
    return preFlush + this.formatSseFrame(eventName || undefined, JSON.stringify(parsed));
  }

  push(chunk: string): string {
    this.lineBuffer += chunk;
    let out = "";
    let nlIdx: number;
    while ((nlIdx = this.lineBuffer.indexOf("\n")) >= 0) {
      const rawLine = this.lineBuffer.slice(0, nlIdx).replace(/\r$/, "");
      this.lineBuffer = this.lineBuffer.slice(nlIdx + 1);
      if (rawLine === "") {
        if (this.dataLines.length > 0) {
          out += this.processEvent(this.currentEventType, this.dataLines.join("\n"));
          this.currentEventType = "";
          this.dataLines = [];
        }
        continue;
      }
      if (rawLine.startsWith(":")) {
        // SSE 注释/保活心跳原样透传
        out += `${rawLine}\n`;
        continue;
      }
      if (rawLine.startsWith("event:")) {
        this.currentEventType = rawLine.slice(6).trim();
      } else if (rawLine.startsWith("data:")) {
        this.dataLines.push(rawLine.slice(5).replace(/^ /, ""));
      }
    }
    return out;
  }

  finish(): string {
    let out = "";
    if (this.lineBuffer.trim()) {
      out += this.push("\n\n");
    } else if (this.dataLines.length > 0) {
      out += this.processEvent(this.currentEventType, this.dataLines.join("\n"));
      this.currentEventType = "";
      this.dataLines = [];
    }
    out += this.flushAllRemaining();
    return out;
  }
}

export interface LocalPrivacyProxyOptions {
  engine: PrivacyGuardEngine;
  /** 仅允许环回绑定，默认 127.0.0.1 */
  host?: string;
  port?: number;
  fetchImpl?: typeof fetch;
  /** 请求体差异追踪（默认关闭；也可用环境变量 PI_AGENT_PRIVACY_TRACE_FILE 打开） */
  trace?: PrivacyTraceOptions;
}

/** 宿主机本地 LLM Privacy Proxy */
export class LocalPrivacyProxy {
  private server?: Server;
  private listenPort = 0;
  private readonly host: string;
  private readonly routes = new Map<string, InternalRoute>();
  private readonly fetchImpl: typeof fetch;
  private readonly trace: PrivacyTraceRecorder;

  constructor(private readonly options: LocalPrivacyProxyOptions) {
    this.host = options.host ?? "127.0.0.1";
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.trace = new PrivacyTraceRecorder(options.trace);
  }

  get port(): number {
    return this.listenPort;
  }

  get baseUrl(): string {
    if (!this.listenPort) throw new Error("LocalPrivacyProxy is not started");
    return `http://${this.host}:${this.listenPort}`;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(502, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: `Privacy proxy error: ${(err as Error).message}` } }));
        } else if (!res.writableEnded) {
          res.end();
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.options.port ?? 0, this.host, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const addr = server.address() as AddressInfo;
    this.listenPort = addr.port;
    this.server = server;
  }

  async close(): Promise<void> {
    this.routes.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = undefined;
    this.listenPort = 0;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  registerRoute(config: ProxyRouteConfig): RegisteredProxyRoute {
    const proxyBase = this.baseUrl;
    const upstreamUrl = new URL(config.upstreamBaseUrl);
    if (upstreamUrl.protocol !== "http:" && upstreamUrl.protocol !== "https:") {
      throw new Error(`Unsupported upstream protocol: ${upstreamUrl.protocol}`);
    }
    const routeToken = config.routeToken ?? randomBytes(16).toString("hex");
    const internal: InternalRoute = {
      ...config,
      routeToken,
      upstreamUrl,
      protocol: config.protocol ?? "auto",
      receivedCount: 0,
      rejectedCount: 0,
      requestCount: 0
    };
    this.routes.set(routeToken, internal);
    return {
      routeToken,
      proxyBaseUrl: `${proxyBase}/r/${routeToken}`,
      placeholderApiKey: `pi-privacy-proxy-${routeToken.slice(0, 12)}`,
      getRequestCount: () => internal.requestCount,
      getRejectedCount: () => internal.rejectedCount,
      dispose: () => {
        this.routes.delete(routeToken);
      }
    };
  }

  private resolveRoute(req: IncomingMessage): { route: InternalRoute; forwardPath: string } | undefined {
    const rawUrl = req.url ?? "/";
    const url = new URL(rawUrl, "http://127.0.0.1");
    // 方式 1（优先）：路径前缀 /r/<routeToken>/...
    const prefixMatch = /^\/r\/([A-Za-z0-9_-]+)(\/.*)?$/.exec(url.pathname);
    if (prefixMatch) {
      const token = prefixMatch[1];
      const route = this.routes.get(token);
      if (route) {
        return { route, forwardPath: `${prefixMatch[2] || "/"}${url.search}` };
      }
      return undefined;
    }
    // 方式 2：从 Authorization Bearer 或 x-api-key 头匹配
    const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : "";
    const bearer = /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim();
    const apiKey = typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"].trim() : undefined;
    for (const candidate of [bearer, apiKey]) {
      if (candidate && this.routes.has(candidate)) {
        return { route: this.routes.get(candidate)!, forwardPath: rawUrl };
      }
    }
    return undefined;
  }

  private buildUpstreamTarget(base: URL, forwardPath: string): string {
    const basePath = base.pathname.replace(/\/+$/, "");
    const cleanForward = forwardPath.startsWith("/") ? forwardPath : `/${forwardPath}`;
    // 防止 baseUrl 已带 /v1 且 forwardPath 也带 /v1 导致双 /v1/v1
    const dedupForward = basePath.endsWith("/v1") && cleanForward.startsWith("/v1/")
      ? cleanForward.slice(3)
      : cleanForward;
    return `${base.origin}${basePath}${dedupForward}`;
  }

  /** 请求体没能脱敏时的拒绝响应：按协议给出客户端认得的错误格式；用 400 免得客户端反复重试。不回显任何请求内容。 */
  private rejectUnsanitized(res: ServerResponse, protocol: LlmWireProtocol, message: string): void {
    const body = protocol === "anthropic"
      ? { type: "error", error: { type: "invalid_request_error", message } }
      : { error: { type: "invalid_request_error", code: "privacy_guard_unsanitized", message } };
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const resolved = this.resolveRoute(req);
    if (!resolved) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid or expired privacy proxy route" } }));
      return;
    }
    const { route, forwardPath } = resolved;
    const requestIndex = ++route.receivedCount;
    const targetUrl = this.buildUpstreamTarget(route.upstreamUrl, forwardPath);
    const method = (req.method ?? "POST").toUpperCase();
    const bodyBuf = method === "GET" || method === "HEAD" ? undefined : await readRequestBody(req);

    // 构造发往上游的请求头：宿主机注入真实凭据，不让沙箱看到真 Key
    const headers = new Headers();
    for (const [key, val] of Object.entries(req.headers)) {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || val === undefined) continue;
      // 如果宿主机配置了代签凭据，剔除客户端带过来的占位鉴权头
      if (route.upstreamAuth && (lower === "authorization" || lower === "x-api-key" || lower === route.upstreamAuth.headerName.toLowerCase())) {
        continue;
      }
      headers.set(key, Array.isArray(val) ? val.join(", ") : val);
    }
    headers.set("accept-encoding", "identity");
    if (route.upstreamAuth) {
      headers.set(route.upstreamAuth.headerName, route.upstreamAuth.headerValue);
    }
    if (route.extraUpstreamHeaders) {
      for (const [k, v] of Object.entries(route.extraUpstreamHeaders)) headers.set(k, v);
    }

    let outgoingBody: Buffer | undefined = bodyBuf;
    let checkedText = false;
    let detectedProtocol: "anthropic" | "openai-responses" | "openai-chat" =
      route.protocol === "anthropic" ? "anthropic" : "openai-chat";

    // 有请求体就必须先脱敏成功才能出网：非 JSON、解析失败、脱敏抛错都拒绝，绝不把原文转发给上游（失败关闭）。
    if (bodyBuf && bodyBuf.length > 0) {
      const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
      const encoding = String(req.headers["content-encoding"] ?? "identity").toLowerCase();
      let parsed: unknown;
      try {
        parsed = contentType.includes("application/json") && encoding === "identity" ? JSON.parse(bodyBuf.toString("utf8")) : undefined;
      } catch {
        parsed = undefined;
      }
      if (!isRecord(parsed)) {
        route.rejectedCount++;
        this.rejectUnsanitized(res, route.protocol, "隐私代理只转发能脱敏的 JSON 请求体，这个请求无法解析，已拦下未发出");
        return;
      }
      let sanitized: Record<string, unknown>;
      try {
        detectedProtocol = detectProtocol(route.protocol, new URL(targetUrl).pathname, parsed);
        const engine = this.options.engine;
        // 已分配代理的回合不能在总开关被关闭后把原文直发上游。
        if (!engine.isProtectionEnabled(route.profile)) throw new Error("Privacy guard disabled");
        sanitized = await anonymizeLlmRequestBody(parsed, detectedProtocol, engine, route, () => { checkedText = true; });
        if (!engine.isProtectionEnabled(route.profile)) throw new Error("Privacy guard disabled");
        outgoingBody = Buffer.from(JSON.stringify(sanitized), "utf8");
      } catch {
        route.rejectedCount++;
        this.rejectUnsanitized(res, route.protocol, "隐私代理脱敏失败，请求已拦下未发出");
        return;
      }
      if (this.trace.active()) {
        this.trace.record({
          sessionId: route.sessionId,
          ...(route.trackerKey ? { trackerKey: route.trackerKey } : {}),
          requestIndex,
          path: new URL(targetUrl).pathname,
          protocol: detectedProtocol,
          incomingBodySha: bodySha(bodyBuf),
          outgoingBodySha: bodySha(outgoingBody),
          body: sanitized
        });
      }
    }

    const controller = new AbortController();
    req.once("close", () => {
      if (!res.writableEnded) controller.abort();
    });

    const upstreamRes = await this.fetchImpl(targetUrl, {
      method,
      headers,
      ...(outgoingBody ? { body: new Uint8Array(outgoingBody) } : {}),
      signal: controller.signal
    });
    if (method === "POST" && checkedText && upstreamRes.ok && /\/(chat\/completions|responses|messages)\/?$/.test(new URL(targetUrl).pathname)) {
      route.requestCount++;
    }

    const resHeaders: Record<string, string> = {};
    upstreamRes.headers.forEach((v, k) => {
      const lower = k.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || lower === "content-encoding") return;
      resHeaders[k] = v;
    });

    const respType = (upstreamRes.headers.get("content-type") ?? "").toLowerCase();
    const ctx = { sessionId: route.sessionId, trackerKey: route.trackerKey };

    // 1. 流式 SSE 响应：按帧增量反脱敏
    if (respType.includes("text/event-stream") && upstreamRes.body) {
      resHeaders["cache-control"] = "no-cache";
      res.writeHead(upstreamRes.status, resHeaders);
      const sse = new LlmSseDeanonymizer(detectedProtocol, this.options.engine, ctx);
      const decoder = new TextDecoder("utf-8");
      const reader = upstreamRes.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const text = decoder.decode(value, { stream: true });
          const out = sse.push(text);
          if (out) res.write(out);
        }
        const rem = decoder.decode();
        if (rem) {
          const out = sse.push(rem);
          if (out) res.write(out);
        }
        const flushed = sse.finish();
        if (flushed) res.write(flushed);
      } finally {
        reader.releaseLock();
        if (!res.writableEnded) res.end();
      }
      return;
    }

    // 2. 非流式 JSON 响应：结构化反脱敏
    const rawRespBuf = Buffer.from(await upstreamRes.arrayBuffer());
    if (upstreamRes.ok && respType.includes("application/json")) {
      try {
        const parsed = JSON.parse(rawRespBuf.toString("utf8")) as unknown;
        if (isRecord(parsed)) {
          const restored = deanonymizeLlmResponseBody(parsed, detectedProtocol, this.options.engine, ctx);
          const outBuf = Buffer.from(JSON.stringify(restored), "utf8");
          resHeaders["content-length"] = String(outBuf.length);
          res.writeHead(upstreamRes.status, resHeaders);
          res.end(outBuf);
          return;
        }
      } catch {
        // 降级原样返回
      }
    }

    resHeaders["content-length"] = String(rawRespBuf.length);
    res.writeHead(upstreamRes.status, resHeaders);
    res.end(rawRespBuf);
  }
}
