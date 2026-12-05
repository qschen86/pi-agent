import type {ApprovalLevel} from '@pi-agent/domain';
export type Provider='github'|'cloudflare'|'google'|'aliyun';
export type Risk='read'|'write'|'destructive';
/** How a service is connected. These are labels on a service, not separate product concepts. */
export type ServiceMode='cli'|'mcp'|'api';
/** CLIs whose own credential is imported into the vault (gh), or that hold it themselves and get a
 * platform-scoped token instead (cf). */
export type ImportCli='gh'|'cf';
/** Official CLIs that execute against their own token store; the platform never holds the token. */
export type BridgeCli='gwscli'|'aliyun';
export type CliName=ImportCli|BridgeCli;
/** rest = platform builds a fixed request; cli = platform runs a fixed argv and parses stdout JSON. */
export type CapabilityTransport='rest'|'cli';
export interface ServiceModeSpec {kind:ServiceMode;label:string;available:boolean;note?:string}
/** A service (GitHub, Cloudflare, Gmail…) plus the ways it can be authorized. */
export interface Service {id:Provider;name:string;description:string;modes:ServiceModeSpec[]}
export interface Connector {id:Provider;name:string;installed:boolean;transport:CapabilityTransport}
export type ResourceKind='repo'|'zone'|'account'|'calendar'|'mailbox'|'region'|'ecs'|'swas'|'domain';
export interface Capability {id:string;provider:Provider;title:string;risk:Risk;resourceKind:ResourceKind;inputSchema:Record<string,unknown>;timeoutMs:number;transport:CapabilityTransport}
export interface Connection {id:string;provider:Provider;label:string;account:string;/** Absent for bridge CLIs: the credential lives in the CLI's own store, never in our vault. */credentialRef?:string;resources:string[];status:'connected'|'disconnected'|'invalid';verifiedAt:string;revision:number;/** Label only: cli / mcp / api. */mode:ServiceMode;source:{kind:'cli'|'token'|'mcp';label:string};cliName?:CliName;cliProfile?:string;expiresAt?:string;/** 平台为 cf 创建的 API Token ID，只用于刷新/撤销，不下发浏览器。 */cliTokenRef?:string}
/** What the settings page may show: never includes the credential ref. *//**
 * 连接级账户白名单（P0-a）：只保存明确的 Capability ID 与目标，并记下授权时的目录版本。
 * 之后新增到目录里的能力不会自动进入任何已有 policy —— 这就是快照的全部意义。
 */
export interface ConnectionPolicy {id:string;connectionId:string;allowedTargets:string[];allowedCapabilityIds:string[];catalogVersion:number;approvalPolicy:ApprovalLevel;revision:number;createdAt:string}
export type ConnectionView=Omit<Connection,'credentialRef'|'cliTokenRef'>&{expired:boolean;/** False when a delegated CLI signed in without exposing a stable account, so calls cannot be tied to an identity. */identityVerified:boolean}
/** Exact canonical IDs only, no implicit wildcards. */
export interface Grant {id:string;subject:string;connectionId:string;capabilities:string[];resources:string[];approval:ApprovalLevel;expiresAt?:string;revokedAt?:string}
export interface Binding {id:string;appId:string;connectionId:string;grantId:string}
export interface Execution {id:string;sessionId:string;turnId:string;connectionId:string;capabilityId:string;resource:string;state:'denied'|'pending'|'running'|'succeeded'|'failed';createdAt:string}
export interface ApprovalRequest {id:string;executionId:string;digest:string;state:'pending'|'approved'|'denied'|'expired';createdAt:string}
export interface AuditRecord {id:string;at:string;event:string;actor:string;connectionId?:string;capabilityId?:string;resource?:string;executionId?:string;outcome:string}
/** This object is created by the host, never deserialized from model arguments. */
export interface ExecutionContext {sessionId:string;turnId:string;signal?:AbortSignal;approve?:(request:{id:string;title:string;action:string;scope:string;params:unknown},signal?:AbortSignal)=>Promise<boolean>}
export class GatewayError extends Error {constructor(readonly code:string,message=code){super(message);}}
export function isExpired(connection:{expiresAt?:string},now=Date.now()):boolean{return !!connection.expiresAt&&Date.parse(connection.expiresAt)<=now;}
export function text(value:unknown,max=200):string{if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x1f]/.test(value))throw new GatewayError('INVALID_INPUT');return value.trim();}
export function onlyKeys(value:unknown,keys:string[]):asserts value is Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw new GatewayError('INVALID_INPUT');}
const RESOURCE_PATTERNS:Record<Provider,RegExp>={
 github:/^repo:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/,
 cloudflare:/^(zone|account):[a-f0-9]{32}$/,
 // Calendar IDs may contain @ # + . % and a group suffix; mailbox is the single delegated user.
 aliyun:/^(region:[a-z][a-z0-9]*(?:-[a-z0-9]+)+|(ecs|swas):[a-z][a-z0-9]*(?:-[a-z0-9]+)+:[A-Za-z0-9][A-Za-z0-9-]{0,99}|domain:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/,
 google:/^(calendar:(primary|[A-Za-z0-9._%+#@-]{1,200})|mailbox:me)$/,
};
export function resourceId(provider:Provider,value:unknown):string{
 const raw=text(value);const pattern=RESOURCE_PATTERNS[provider];
 if(!pattern||!pattern.test(raw)||raw.includes('..'))throw new GatewayError('INVALID_RESOURCE');return raw;
}
