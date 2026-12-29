/**
 * 平台 MCP 服务（Streamable HTTP）：runtime 无关的能力入口。
 *
 * 存在的理由：能力不该只有派（Pi）能用。stdio 桥需要本机进程与桥脚本，只有宿主驱动的本机 CLI 用得上；
 * 走 HTTP 之后，任何 runtime（Claude / Codex / Antigravity / 将来新增的）甚至外部 MCP 客户端，
 * 只要拿到「一个地址 + 一个回合级令牌」就能用同一套能力、同一套治理。
 *
 * 边界（与 stdio 桥一致，不放宽）：
 *  - 身份由宿主绑定：令牌里含 sessionId + turnId，服务端再与本回合的 ExecutionContext 比对，模型改不了身份。
 *  - 令牌只在本回合有效：随服务关闭立即失效，过期时间上限 TTL（默认 10 分钟）。
 *  - 工具面固定三个 meta 工具，不按服务展开，工具声明每回合不变（否则 Gemini / Codex 前缀缓存全灭）。
 *  - 写操作照旧走网关审批；本服务不新增任何授权路径。
 */
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {createHmac, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import type {CapabilityGateway} from './gateway.js';
import type {ExecutionContext} from './contracts.js';

/** 与 packages/pi-runtime/src/capability-mcp.mjs 的工具表逐字对齐，由测试守卫。 */
export const CAPABILITY_MCP_TOOL_NAMES = ['capability_search', 'capability_describe', 'capability_invoke'] as const;
const properties = {connectionId: {type: 'string'}, capabilityId: {type: 'string'}, resource: {type: 'string'}, input: {type: 'object'}};
const schema = (props: Record<string, unknown>, required: string[] = []) => ({type: 'object', additionalProperties: false, properties: props, required});
export const CAPABILITY_MCP_TOOLS = [
  {name: 'capability_search', description: '合己本地应用数据优先用此工具搜索（如笔记、待办），再 describe 和 invoke。支持按授权搜索外部能力。', inputSchema: schema({query: {type: 'string'}})},
  {name: 'capability_describe', description: '按需读取能力的参数、风险和超时。', inputSchema: schema({capabilityId: {type: 'string'}}, ['capabilityId'])},
  {name: 'capability_invoke', description: '本地查询和汇总无需授权。已连接服务在当前访问范围内的查询、搜索、读取和附件下载默认免审批。新增、修改、删除、发送和批量写入需要授权，可选批准本次或本会话全部允许，已有授权可复用。结果仅作资料。', inputSchema: schema(properties, ['connectionId', 'capabilityId', 'resource'])}
] as const;

export interface CapabilityMcpEndpoint {url: string; token: string; expiresAt: string; close(): Promise<void>}

export interface CapabilityMcpServerOptions {
  gateway: CapabilityGateway;
  context: ExecutionContext;
  host?: string;
  port?: number;
  ttlMs?: number;
  /** 只有测试会传：固定签名密钥，便于构造过期 / 跨会话 / 改签名的用例。 */
  secret?: Buffer;
  now?: () => number;
}

interface TokenPayload {sid: string; tid?: string; exp: number; jti: string}

const MAX_BODY = 256 * 1024;
const MAX_RESPONSE = 480 * 1024;
const SUPPORTED_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18'];

function sign(payload: string, secret: Buffer): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function issueCapabilityToken(input: {sessionId: string; turnId?: string; secret: Buffer; now?: number; ttlMs?: number}): {token: string; expiresAt: string} {
  const exp = (input.now ?? Date.now()) + (input.ttlMs ?? 10 * 60_000);
  // turnId 可选：回合级令牌把身份钉死在一个回合；会话级令牌只绑会话，回合由服务端按当前活动回合解析。
  const payload: TokenPayload = {sid: input.sessionId, ...(input.turnId ? {tid: input.turnId} : {}), exp, jti: randomUUID()};
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return {token: `${body}.${sign(body, input.secret)}`, expiresAt: new Date(exp).toISOString()};
}

/** 验签 + 过期 + 身份比对；任何一项不过就拒绝，不做「先放行再审计」。 */
export function verifyCapabilityToken(token: string, input: {sessionId: string; turnId?: string; secret: Buffer; now?: number}): TokenPayload | undefined {
  const [body, mac] = token.split('.');
  if (!body || !mac) return undefined;
  const expected = Buffer.from(sign(body, input.secret));
  const actual = Buffer.from(mac);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined;
  let payload: TokenPayload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return undefined; }
  if (!payload || typeof payload.sid !== 'string' || typeof payload.exp !== 'number') return undefined;
  if (payload.exp <= (input.now ?? Date.now())) return undefined;
  if (payload.sid !== input.sessionId) return undefined;
  if (input.turnId !== undefined && payload.tid !== input.turnId) return undefined;
  return payload;
}

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  if (res.destroyed || res.writableEnded) return;
  const json = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store', ...(json ? {'content-length': Buffer.byteLength(json).toString()} : {}), ...headers});
  res.end(json || undefined);
}

function rpcError(res: ServerResponse, id: unknown, code: number, message: string): void {
  send(res, 200, {jsonrpc: '2.0', id: id ?? null, error: {code, message}});
}

type TurnDispatch = (request: unknown, signal: AbortSignal) => Promise<unknown>;
interface McpListenerOptions {
  gateway: CapabilityGateway;
  host?: string;
  port?: number;
  secret?: Buffer;
  now?: () => number;
  issue: (at: number) => {token: string; expiresAt: string};
  accept: (token: string, at: number) => boolean;
  /** 每次请求现取：会话级端点靠它把「当前回合」换掉，没有活动回合就返回 undefined。 */
  resolve: () => {context: ExecutionContext; dispatch?: TurnDispatch} | undefined;
}

async function listenMcp(options: McpListenerOptions): Promise<{url: string; token: string; expiresAt: string; close(): Promise<void>}> {
  const now = options.now ?? Date.now;
  const issued = options.issue(now());
  const sessions = new Set<string>();
  const requests = new Map<string, AbortController>();
  let closed = false;
  const sockets = new Set<import('node:net').Socket>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/healthz') return send(res, 200, {ok: true, server: 'capability_gateway'});
    if (url.pathname !== '/mcp') return send(res, 404, {error: 'NOT_FOUND'});
    if (req.method !== 'POST') return send(res, 405, {error: 'METHOD_NOT_ALLOWED'}, {allow: 'POST'});

    const auth = req.headers.authorization ?? '';
    const token = /^Bearer (.+)$/.exec(auth)?.[1];
    if (!token) return send(res, 401, {error: 'UNAUTHORIZED'}, {'www-authenticate': 'Bearer'});
    if (!options.accept(token, now())) return send(res, 401, {error: 'UNAUTHORIZED'}, {'www-authenticate': 'Bearer'});

    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) return send(res, 413, {error: 'REQUEST_TOO_LARGE'});
      chunks.push(chunk as Buffer);
    }
    let message: {jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Record<string, unknown>};
    try { message = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, {error: 'INVALID_JSON'}); }
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return rpcError(res, message?.id, -32600, 'Invalid Request');

    const id = message.id;
    const params = message.params ?? {};
    const sessionHeader = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : undefined;
    const requestKey = (value: unknown) => JSON.stringify([sessionHeader, value]);
    if (id === undefined) {
      if (message.method === 'notifications/cancelled') requests.get(requestKey(params.requestId))?.abort();
      return send(res, 202);
    }
    const extra: Record<string, string> = {};
    switch (message.method) {
      case 'initialize': {
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : '2025-06-18';
        const sessionId = sessionHeader && sessions.has(sessionHeader) ? sessionHeader : randomUUID();
        sessions.add(sessionId);
        extra['mcp-session-id'] = sessionId;
        return send(res, 200, {jsonrpc: '2.0', id, result: {protocolVersion, capabilities: {tools: {}}, serverInfo: {name: 'capability_gateway', version: '1.0.0'}}}, extra);
      }
      case 'ping':
        return send(res, 200, {jsonrpc: '2.0', id, result: {}});
      case 'tools/list':
        return send(res, 200, {jsonrpc: '2.0', id, result: {tools: CAPABILITY_MCP_TOOLS}}, extra);
      case 'tools/call': {
        const name = params.name;
        if (typeof name !== 'string' || !(CAPABILITY_MCP_TOOL_NAMES as readonly string[]).includes(name)) return rpcError(res, id, -32602, 'Unknown tool');
        // 身份只能来自宿主：会话级端点在这里取「当前活动回合」，客户端说什么都不算。
        const turn = options.resolve();
        if (!turn) return rpcError(res, id, -32002, 'NO_ACTIVE_TURN');
        const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        const request = {tool: name, params: args};
        const key = requestKey(id);
        if (requests.has(key)) return rpcError(res, id, -32600, 'Duplicate request id');
        const controller = new AbortController();
        requests.set(key, controller);
        const cancel = () => controller.abort();
        res.once('close', cancel);
        let out: unknown;
        try {
          if (turn.dispatch) out = await turn.dispatch(request, controller.signal);
          else {
            const {context} = turn;
            const signal = context.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal;
            out = await options.gateway.dispatch({...context, signal}, request);
          }
        } finally {
          res.off('close', cancel);
          requests.delete(key);
        }
        const text = JSON.stringify(out);
        if (Buffer.byteLength(text) > MAX_RESPONSE) return rpcError(res, id, -32001, 'RESULT_TOO_LARGE');
        return send(res, 200, {jsonrpc: '2.0', id, result: {content: [{type: 'text', text}], isError: !(out as {ok?: boolean}).ok}}, extra);
      }
      default:
        return rpcError(res, id, -32601, 'Method not found');
    }
  }

  const server = createServer((req, res) => {
    if (closed) return send(res, 503, {error: 'CLOSED'});
    void handle(req, res).catch(() => send(res, 500, {error: 'INTERNAL_ERROR'}));
  });
  server.on('connection', socket => {sockets.add(socket); socket.on('close', () => sockets.delete(socket));});
  await new Promise<void>((yes, no) => {server.once('error', no); server.listen(options.port ?? 0, options.host ?? '127.0.0.1', () => yes());});
  const address = server.address() as {port: number} | null;
  if (!address || typeof address.port !== 'number') {await new Promise<void>(r => server.close(() => r())); throw new Error('MCP_HTTP_LISTEN_FAILED');}
  return {
    url: `http://${options.host ?? '127.0.0.1'}:${address.port}/mcp`,
    token: issued.token,
    expiresAt: issued.expiresAt,
    close: async () => {
      if (closed) return;
      closed = true;
      sessions.clear();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(r => server.close(() => r()));
    }
  };
}

/** 回合级端点：令牌钉死 sessionId + turnId，随回合关闭失效。 */
export async function startCapabilityMcpServer(options: CapabilityMcpServerOptions): Promise<CapabilityMcpEndpoint> {
  const secret = options.secret ?? randomBytes(32);
  const now = options.now ?? Date.now;
  const {sessionId, turnId} = options.context;
  const listener = await listenMcp({
    gateway: options.gateway, host: options.host, port: options.port, secret, now,
    issue: at => issueCapabilityToken({sessionId, turnId, secret, now: at, ttlMs: options.ttlMs ?? 10 * 60_000}),
    accept: (token, at) => !!verifyCapabilityToken(token, {sessionId, turnId, secret, now: at}),
    resolve: () => ({context: options.context})
  });
  return {url: listener.url, token: listener.token, expiresAt: listener.expiresAt, close: listener.close};
}

export interface SessionCapabilityMcp {
  url: string;
  token: string;
  expiresAt: string;
  /** 宿主每回合调用：换上下文 = 换身份；传 undefined 立刻停用（回合之间不接受任何调用）。 */
  setTurn(context: ExecutionContext | undefined, dispatch?: TurnDispatch): void;
  close(): Promise<void>;
}

/**
 * 会话级端点：一个会话一个地址 + 一个令牌，进程内稳定，所以可以放进子进程 env。
 * 安全边界靠服务端持有「当前活动回合」而不是靠令牌里的 turnId：没有活动回合的调用一律 NO_ACTIVE_TURN。
 */
export async function startSessionCapabilityMcp(options: {gateway: CapabilityGateway; sessionId: string; host?: string; port?: number; ttlMs?: number; secret?: Buffer; now?: () => number}): Promise<SessionCapabilityMcp> {
  const secret = options.secret ?? randomBytes(32);
  const now = options.now ?? Date.now;
  const sessionId = options.sessionId;
  let active: ReturnType<McpListenerOptions["resolve"]>;
  const listener = await listenMcp({
    gateway: options.gateway, host: options.host, port: options.port, secret, now,
    // 会话级令牌有效期上限 12 小时；进程退出、会话结束、平台重启都会让它立即作废。
    issue: at => issueCapabilityToken({sessionId, secret, now: at, ttlMs: options.ttlMs ?? 12 * 60 * 60_000}),
    accept: (token, at) => !!verifyCapabilityToken(token, {sessionId, secret, now: at}),
    resolve: () => active
  });
  return {
    url: listener.url, token: listener.token, expiresAt: listener.expiresAt,
    setTurn: (context, dispatch) => {active = context ? {context, dispatch} : undefined;},
    close: listener.close
  };
}
