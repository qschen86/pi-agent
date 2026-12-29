import type {ApprovalLevel} from '@pi-agent/domain';
export type Provider='github'|'cloudflare'|'google'|'aliyun'|'bing';
export type Risk='read'|'write'|'destructive';
/** How a service is connected. These are labels on a service, not separate product concepts. */
export type ServiceMode='cli'|'mcp'|'api';
/** CLIs whose own credential is imported into the vault (gh), or that hold it themselves and get a
 * platform-scoped token instead (cf). */
export type ImportCli='gh'|'cf';
/** Official CLIs that execute against their own token store; the platform never holds the token. */
export type BridgeCli='gwscli'|'aliyun';
export type CliName=ImportCli|BridgeCli;
/** rest = platform builds a fixed request; cli = platform runs a fixed argv and parses stdout JSON;
 * oauth = platform calls a provider REST API with a platform-held OAuth token (Google P1). */
export type CapabilityTransport='rest'|'cli'|'oauth';
export interface ServiceModeSpec {kind:ServiceMode;label:string;available:boolean;note?:string}
/** A service (GitHub, Cloudflare, Gmail…) plus the ways it can be authorized. */
export interface Service {id:Provider;name:string;description:string;modes:ServiceModeSpec[]}
export interface Connector {id:Provider;name:string;installed:boolean;transport:CapabilityTransport}
export type ResourceKind='repo'|'zone'|'account'|'calendar'|'mailbox'|'region'|'ecs'|'swas'|'domain'|'site';
export interface Capability {id:string;provider:Provider;title:string;risk:Risk;resourceKind:ResourceKind;inputSchema:Record<string,unknown>;timeoutMs:number;transport:CapabilityTransport;
 /** 只有列出的驱动能执行这项能力；缺省表示该服务的所有驱动都能执行。 */
 drivers?:DriverId[];
 /** 执行它必须先在授权时拿到的 OAuth scope（目前只有 Google）。分级授权的唯一依据。 */
 scopes?:GoogleScope[];}
/**
 * 连接的 6 态。只有 `connected` 能发起调用；`verifying`/`refreshing` 是过渡态，
 * `pending` 是不可发现、不可执行的候选，`needs_reauth` 是需要用户重新授权的失败态。
 */
export type ConnectionStatus='pending'|'verifying'|'connected'|'needs_reauth'|'refreshing'|'disconnected';
/** 真正干活的连接实现（REST / 导入型 CLI / 委托型 CLI / 平台 OAuth），是连接内部的技术细节，不是一级对象。 */
export type DriverId='manual-token'|'gh-rest'|'cf-rest'|'gwscli'|'aliyun-cli'|'google-oauth'|'bing-key';
/**
 * Google 的 scope 分级：只读、产草稿、发信。受限 scope（gmail.*）在公开发行前需要 Google 审核，
 * 自用则把账号加进 OAuth 客户端测试用户即可。授权时只申请用户明确选择的那几级。
 */
export type GoogleScope='gmail.readonly'|'gmail.compose'|'gmail.send';
export const GOOGLE_SCOPE_URLS:Record<GoogleScope,string>={
 'gmail.readonly':'https://www.googleapis.com/auth/gmail.readonly',
 'gmail.compose':'https://www.googleapis.com/auth/gmail.compose',
 'gmail.send':'https://www.googleapis.com/auth/gmail.send',
};
/** 凭据由谁保管：平台凭据库 / CLI 自己 / CLI 的本机配置。 */
export type AuthCustody='vault'|'delegated'|'cli-profile';
export interface Connection {
 id:string;provider:Provider;label:string;account:string;
 /** Absent for bridge CLIs: the credential lives in the CLI's own store, never in our vault. */credentialRef?:string;
 resources:string[];status:ConnectionStatus;verifiedAt:string;revision:number;
 /** Label only: cli / mcp / api. */mode:ServiceMode;source:{kind:'cli'|'token'|'mcp';label:string};
 cliName?:CliName;cliProfile?:string;expiresAt?:string;
 /** 平台为 cf 创建的 API Token ID，只用于刷新/撤销，不下发浏览器。 */cliTokenRef?:string;
 /** 驱动与 Auth：Connection : Driver : Auth 严格 1:1，authId 由两者派生，因此不可能被别的连接共用。 */
 driverId:DriverId;authId:string;
 /** 资源实例键 `service:account:tenant`：同一个键同时只允许一条有效连接。 */
 resourceKey:string;
 custody:AuthCustody;
 /** pending 的原因（候选待确认 / 存量冲突），只用于设置页说明。 */
 pendingReason?:string;
 pendingSince?:string;
 /** 需要重新授权 / 过期 / 断开等状态的原因（不含凭据），用于设置页与错误说明。 */
 statusReason?:string;
 /** 最近一次状态变化时间，便于设置页展示与排查。 */
 statusChangedAt?:string;
 /** 平台 OAuth 连接实际拿到的 scope；能力白名单不能超过它（分级授权）。 */
 oauthScopes?:GoogleScope[];
};
/**
 * Auth 是一条连接持有的凭据视图，不是一个可复用对象：id 由驱动 + 连接派生，
 * 换驱动就必须新建连接（和新的 Auth）。凭据本体仍在 vault / 本机 CLI / CLI 配置里。
 */
export interface Auth {id:string;driverId:DriverId;connectionId:string;custody:AuthCustody;credentialRef?:string;cliProfile?:string;tokenRef?:string;expiresAt?:string;scopes?:GoogleScope[]}
/** 一次验证的结论。`stable` 为 false 表示驱动拿不到可复校的账号（例如只要邮件权限的 Google 登录）。 */
export interface VerifiedIdentity {account:string;stable:boolean;verifiedAt:string;expiresAt?:string}
/** 主机构造的执行上下文，模型无法序列化构造它。 */
export interface BoundConnectionContext {connection:Connection;auth:Auth;capability:Capability;resource:string;signal?:AbortSignal}
/** What the settings page may show: never includes the credential ref. *//**
 * 连接级账户白名单（P0-a）：只保存明确的 Capability ID 与目标，并记下授权时的目录版本。
 * 之后新增到目录里的能力不会自动进入任何已有 policy —— 这就是快照的全部意义。
 */
export interface ConnectionPolicy {id:string;connectionId:string;allowedTargets:string[];allowedCapabilityIds:string[];catalogVersion:number;approvalPolicy:ApprovalLevel;revision:number;createdAt:string}
export type ConnectionView=Omit<Connection,'credentialRef'|'cliTokenRef'>&{expired:boolean;/** False when a delegated CLI signed in without exposing a stable account, so calls cannot be tied to an identity. */identityVerified:boolean;/** 展示用的驱动与托管信息，不含任何凭据。 */driver:{id:DriverId;label:string};custodyLabel:string}
/** Exact canonical IDs only, no implicit wildcards. */
export interface Grant {id:string;subject:string;connectionId:string;capabilities:string[];resources:string[];approval:ApprovalLevel;expiresAt?:string;revokedAt?:string}
export interface Binding {id:string;appId:string;connectionId:string;grantId:string}
export interface Execution {id:string;sessionId:string;turnId:string;connectionId:string;capabilityId:string;resource:string;/** `unknown` = 写操作已发出但没拿到结果（超时/中断），不能当成失败重试。 */state:'denied'|'pending'|'running'|'succeeded'|'failed'|'unknown';createdAt:string;/** 失败时的真实错误码（如 AUTH_FAILED / CONNECTION_NEEDS_REAUTH）。 */error?:string;/** 失败时的可读原因（已脱敏，不含凭据）。 */errorDetail?:string}
export interface ApprovalRequest {id:string;executionId:string;digest:string;state:'pending'|'approved'|'denied'|'expired';createdAt:string}
export interface AuditRecord {id:string;at:string;event:string;actor:string;connectionId?:string;capabilityId?:string;resource?:string;executionId?:string;outcome:string;/** 结构化失败原因（invoke / connection.needs_reauth 等）。 */code?:string;detail?:string}
/** This object is created by the host, never deserialized from model arguments. */
export interface LocalSessionAction { operation: "create" | "update" | "delete"; label: string }
export interface CapabilityNotice {key:string;text:string;level?:'info'|'warn'|'error';code?:string;executionId?:string}
export interface ExecutionContext {/** Host-only chat exception: all connected external read-only capabilities; never external writes. */externalReadOnly?:{active:()=>boolean};/** Legacy host-only chat exception: scoped mailbox reads; never external writes. */mailboxReadOnly?:{active:()=>boolean};localData?:import("./local-data.js").LocalAccess;sessionId:string;turnId:string;signal?:AbortSignal;/** 宿主把执行结果/失败原因同步到会话流的通道（异步迟到结果也必须可见）。 */notify?:(notice:CapabilityNotice)=>void;approve?:(request:{id:string;title:string;action:string;scope:string;params:unknown;localSession?:LocalSessionAction},signal?:AbortSignal)=>Promise<boolean>}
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
 // Bing 站点只记域名：Bing 里登记的原始地址（带不带 https / 斜杠）由驱动调用时按域名查回。
 bing:/^site:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
};
export function resourceId(provider:Provider,value:unknown):string{
 const raw=text(value);const pattern=RESOURCE_PATTERNS[provider];
 if(!pattern||!pattern.test(raw)||raw.includes('..'))throw new GatewayError('INVALID_RESOURCE');return raw;
}
