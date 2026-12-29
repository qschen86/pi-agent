/**
 * 一处把「宿主绑定的能力访问」翻成各 runtime 原生的 MCP 接线。
 *
 * 四个 runtime、四种形状，只在这里出现：
 *  - claude-code：SDK `mcpServers` 映射，值是 {command,args}
 *  - codex：`mcp_servers.<name>` 配置覆盖键
 *  - antigravity：ACP `session/new` 的 `mcpServers` 数组，参数必须是按会话固定的 pointer
 *  - pi：不走 MCP，由 capability-extension 暴露同样三个工具（语义等价，这期不改）
 *
 * 新增 runtime 时只加一个导出函数，不要在驱动里手写键名 —— 否则一改就要改四遍。
 */
import {chmodSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CAPABILITY_MCP_TOOL_NAMES} from '@pi-agent/capability-gateway';
import type {CapabilityAccess} from './capability-access.js';

/** 服务名保持 `capability_gateway`：它决定模型看到的工具名与缓存指纹，改名等于换一套提示词。 */
export const CAPABILITY_MCP_SERVER = 'capability_gateway';

/**
 * Antigravity 复用与 platform_browser 相同的 pointer 手法：agy 在同一 worker 内 session/resume 时，
 * 同名 MCP 的 args 一旦变化就会额外注册一套工具，导致工具声明每回合变化、Gemini 前缀缓存归零，
 * 还会泄漏 MCP 子进程。所以 argv 固定成 pointer 文件，桥接每次调用时再解析本轮 socket。
 */
export function capabilityPointerPath(sessionId: string): string {
  return join(tmpdir(), `cg-${createHash('sha256').update(sessionId).digest('hex').slice(0, 12)}.sock`);
}

/** pointer 只存一个 socket 路径，不含凭据；失败即本轮不接线，不静默退化。 */
export function writeCapabilityPointer(pointerPath: string, socketPath: string): void {
  writeFileSync(pointerPath, socketPath + '\n', {mode: 0o600});
  chmodSync(pointerPath, 0o600);
}

export interface CapabilityStdioServer {name: string; command: string; args: string[]}

/** 固定 argv：桥接脚本 + 本轮 socket（或 pointer），不带任何调用方可控参数。 */
export function capabilityStdioServer(access: CapabilityAccess): CapabilityStdioServer {
  return {name: CAPABILITY_MCP_SERVER, command: process.execPath, args: [access.bridgePath, access.socketPath]};
}

export function claudeCapabilityMcp(access: CapabilityAccess): Record<string, {command: string; args: string[]}> {
  const {command, args} = capabilityStdioServer(access);
  return {[CAPABILITY_MCP_SERVER]: {command, args}};
}

// 只免去三个入口的原生确认。invoke 的读写分类、授权和撤销仍由宿主网关处理。
const codexGatewayPolicy = {enabled_tools: CAPABILITY_MCP_TOOL_NAMES, default_tools_approval_mode: 'approve'};

export function isCodexGatewayConfirmation(server: unknown, meta: unknown): boolean {
  if (server !== CAPABILITY_MCP_SERVER || !meta || typeof meta !== 'object') return false;
  const request = meta as Record<string, unknown>;
  return request['codex_approval_kind'] === 'mcp_tool_call' && CAPABILITY_MCP_TOOL_NAMES.some(name => request['tool_name'] === name);
}

export function codexCapabilityMcp(access: CapabilityAccess): Record<string, unknown> {
  const {command, args} = capabilityStdioServer(access);
  // Only guards one transport call. Human waits return a pending receipt
  // before this limit and stay with the host until the decision.
  return {[`mcp_servers.${CAPABILITY_MCP_SERVER}`]: {command, args, startup_timeout_sec: 15, tool_timeout_sec: 15 * 60, ...codexGatewayPolicy}};
}

/**
 * 传给 agy 的 MCP argv 只在这里拼：驱动下发与缓存监控的前缀指纹共用，监控比的就是实际下发的参数，不是另一份拷贝。
 */
export function antigravityBrowserMcpArgs(access: {bridgePath: string; pointerPath?: string; socketPath: string}): string[] {
  return [access.bridgePath, access.pointerPath ?? access.socketPath];
}

export function antigravityCapabilityMcpArgs(access: {bridgePath: string}, pointerPath: string): string[] {
  return [access.bridgePath, pointerPath];
}

export function antigravityCapabilityMcp(access: CapabilityAccess, platformSessionId: string): {name: string; command: string; args: string[]; env: string[]} {
  const {name, command} = capabilityStdioServer(access);
  const pointerPath = capabilityPointerPath(platformSessionId);
  writeCapabilityPointer(pointerPath, access.socketPath);
  return {name, command, args: antigravityCapabilityMcpArgs(access, pointerPath), env: []};
}

/** 新 runtime 或外部 MCP 客户端走 HTTP 通道时的唯一契约：一个地址、一个回合级令牌。 */
export const CAPABILITY_MCP_ENV = {url: 'PI_PLATFORM_MCP_URL', token: 'PI_PLATFORM_MCP_TOKEN', expiresAt: 'PI_PLATFORM_MCP_EXPIRES_AT'} as const;

export function capabilityHttpEnv(access: {http?: {url: string; token: string; expiresAt: string}}): Record<string, string> {
  if (!access.http) return {};
  const {url, token, expiresAt} = access.http;
  return {[CAPABILITY_MCP_ENV.url]: url, [CAPABILITY_MCP_ENV.token]: token, [CAPABILITY_MCP_ENV.expiresAt]: expiresAt};
}

/*
 * HTTP 通道的三种配置形状。默认不接线：stdio 桥在「回合级身份」这件事上更直接，也不用把令牌写进配置。
 * 这些形状给「只会说 HTTP 的 runtime」和外部 MCP 客户端用，逐字按各家的官方字段：
 *  - Claude Agent SDK：mcpServers 里的 {type:'http', url, headers}
 *  - Codex：`mcp_servers.<name>` 里的 {url, http_headers}
 *  - Antigravity（ACP）：mcpServers 数组里的 {type:'http', name, url, headers:[{name,value}]}
 * 令牌是回合级的，所以配置必须按回合下发；长生命周期进程读一次配置就复用的场景要等会话级端点，见需求文档。
 */
export function claudeCapabilityHttpMcp(access: CapabilityAccess): Record<string, unknown> {
  if (!access.http) return {};
  return {[CAPABILITY_MCP_SERVER]: {type: 'http', url: access.http.url, headers: {authorization: `Bearer ${access.http.token}`}}};
}

export function codexCapabilityHttpMcp(access: CapabilityAccess): Record<string, unknown> {
  if (!access.http) return {};
  return {[`mcp_servers.${CAPABILITY_MCP_SERVER}`]: {url: access.http.url, http_headers: {Authorization: `Bearer ${access.http.token}`}, ...codexGatewayPolicy}};
}

export function antigravityCapabilityHttpMcp(access: CapabilityAccess): {name: string; type: string; url: string; headers: {name: string; value: string}[]} | undefined {
  if (!access.http) return undefined;
  return {name: CAPABILITY_MCP_SERVER, type: 'http', url: access.http.url, headers: [{name: 'Authorization', value: `Bearer ${access.http.token}`}]};
}
