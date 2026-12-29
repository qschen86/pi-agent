/**
 * 连接驱动：真正干活的那一层（REST / 导入型 CLI / 委托型 CLI）。
 *
 * 这是薄封装：驱动不重新实现请求或 argv，只是把已有的 `RestAdapters` / `CliCredentials` /
 * `CloudflareCliTokens` / `WorkspaceCli` / `AliyunCli` 按统一形状接起来，好让网关只面对
 * 「验证 / 复校身份 / 执行 / 释放」四件事。CLI、MCP、API 都是驱动内部的技术，不是一级对象。
 */
import {prepareCall,RestAdapters,scrub} from '../adapters.js';
import {CliCredentials} from '../cli-credentials.js';
import {CloudflareCliTokens} from '../cf-token.js';
import {WorkspaceCli} from '../workspace-cli.js';
import {AliyunCli} from '../aliyun-cli.js';
import {FileVault} from '../vault.js';
import {GatewayError,text,type AuthCustody,type BoundConnectionContext,type CliName,type Connection,type DriverId,type Provider,type ServiceMode,type VerifiedIdentity} from '../contracts.js';
import {CUSTODY} from './derive.js';
import {GoogleOAuth,googleOAuthDriver} from './google-oauth.js';
import {BingWebmaster} from '../bing-webmaster.js';

export interface DriverDeps {
 adapters:RestAdapters;cli:CliCredentials;cf:CloudflareCliTokens;workspace:WorkspaceCli;aliyun:AliyunCli;vault:FileVault;googleOAuth:GoogleOAuth;bing:BingWebmaster;
}
export interface VerifyInput {connection:Connection;token?:string;signal?:AbortSignal}
export interface ConnectionDriver {
 readonly id:DriverId;readonly label:string;readonly providers:Provider[];readonly mode:ServiceMode;readonly custody:AuthCustody;
 /** 只读验证：证明凭据可用、账号是谁、每个资源可读。不写 vault、不改已存状态。 */
 verify(input:VerifyInput):Promise<VerifiedIdentity>;
 /** 调用前复校身份。返回 undefined = 拿不到稳定账号，调用方据此只放行只读。 */
 identity?(input:{connection:Connection;signal?:AbortSignal}):Promise<string|undefined>;
 /** 固定能力执行：URL / argv 只在驱动内部由能力与向量化输入生成。 */
 run(context:BoundConnectionContext,input:Record<string,unknown>):Promise<unknown>;
 /** 释放驱动在外部世界留下的东西（例如平台自建的 cf 令牌、Google refresh token）。
  * vault 里的平台凭据由网关删；驱动要用它就必须从 credential 参数拿，不能回头去读 vault。 */
 release?(connection:Connection,credential?:string):Promise<void>;
 listResources(input:{connection?:Connection;token?:string;profile?:string;signal?:AbortSignal}):Promise<string[]>;
}
const now=()=>new Date().toISOString();
const chunks=<T>(items:T[],size:number)=>Array.from({length:Math.ceil(items.length/size)},(_,i)=>items.slice(i*size,i*size+size));

/** 平台持有凭据的两条 REST 驱动：github（手填令牌 / 从 gh 导入）、cloudflare（API 令牌）。 */
function restDriver(deps:DriverDeps,id:DriverId,label:string,provider:Provider,mode:ServiceMode):ConnectionDriver{
 const tokenOf=async(input:VerifyInput)=>{
  const token=input.token??(input.connection.credentialRef?deps.vault.read(input.connection.credentialRef):undefined);
  if(!token)throw new GatewayError('NOT_A_TOKEN_CONNECTION');
  return token;
 };
 return {
  id,label,providers:[provider],mode,custody:CUSTODY[id],
  async verify(input){
   const token=await tokenOf(input);
   const account=await deps.adapters.verify(provider,token,input.connection.resources,input.signal);
   return {account,stable:true,verifiedAt:now(),...(input.connection.expiresAt?{expiresAt:input.connection.expiresAt}:{})};
  },
  async run(context,input){
   const token=await tokenOf({connection:context.connection});
   const call=prepareCall(context.capability,context.resource,input);
   return scrub(await deps.adapters.request(provider,token,call,context.signal),token);
  },
  async release(connection){if(provider==='cloudflare'&&connection.cliTokenRef)await deps.cf.revoke(connection.cliTokenRef).catch(()=>{});},
  async listResources(input){
   if(provider==='cloudflare')return input.connection?deps.cf.listResources():deps.adapters.listResources('cloudflare',await tokenOf({connection:input.connection!,token:input.token}));
   return deps.adapters.listResources(provider,await tokenOf({connection:input.connection!,token:input.token}),input.signal);
  },
 };
}

/**
 * Bing 站长平台：平台持有用户生成的 API Key（凭据库）。资源是站点域名；
 * 验证时确认每个域名都是这把 Key 名下已验证的站点，调用时按域名查回 Bing 登记的原始地址。
 */
function bingDriver(deps:DriverDeps):ConnectionDriver{
 const keyOf=(input:{connection:Connection;token?:string})=>{
  const key=input.token??(input.connection.credentialRef?deps.vault.read(input.connection.credentialRef):undefined);
  if(!key)throw new GatewayError('NOT_A_TOKEN_CONNECTION');
  return key.trim();
 };
 const hostOf=(resource:string)=>resource.slice('site:'.length);
 return {
  id:'bing-key',label:'Bing API Key',providers:['bing'],mode:'api',custody:CUSTODY['bing-key'],
  async verify(input){
   const key=keyOf(input),sites=await deps.bing.sites(key,input.signal);
   for(const resource of input.connection.resources)if(!sites.some(s=>s.verified&&s.host===hostOf(resource)))throw new GatewayError('INVALID_RESOURCE');
   // Bing API 不暴露账号名：用站点域名当可读的账号标识。
   return {account:'Bing · '+input.connection.resources.map(hostOf).join('、').slice(0,60),stable:true,verifiedAt:now()};
  },
  async run(context){
   if(context.capability.id!=='bing.traffic.read')throw new GatewayError('UNKNOWN_CAPABILITY');
   const key=keyOf({connection:context.connection});
   return scrub(await deps.bing.traffic(key,hostOf(context.resource),context.signal),key);
  },
  async listResources(input){
   // 建连前（向导里刚粘贴 Key）没有连接，直接用传进来的 Key 列站点。
   const key=input.token?input.token.trim():input.connection?keyOf({connection:input.connection}):undefined;
   if(!key)throw new GatewayError('NOT_A_TOKEN_CONNECTION');
   const sites=await deps.bing.sites(key,input.signal);
   return [...new Set(sites.filter(s=>s.verified).map(s=>'site:'+s.host))];
  },
 };
}

/** 委托型 Google 驱动：令牌在 CLI 自己的库里，平台只跑固定 argv。 */
function googleDriver(deps:DriverDeps):ConnectionDriver{
 return {
  id:'gwscli',label:'Google Workspace CLI',providers:['google'],mode:'cli',custody:CUSTODY.gwscli,
  async verify({connection}){
   const probe=await deps.workspace.probe();
   if(!probe.detected)throw new GatewayError(probe.reason==='not-installed'?'CLI_NOT_INSTALLED':probe.reason==='command-unavailable'?'CLI_COMMAND_UNAVAILABLE':'CLI_NOT_AUTHORIZED');
   // 每个资源一次只读验证，四个并发；写能力不在连接阶段执行。
   for(const group of chunks(connection.resources,4))await Promise.all(group.map(async resource=>{
    try{
     await deps.workspace.run(resource.startsWith('mailbox:')?'google.mailbox.threads':'google.calendar.events',resource,resource.startsWith('mailbox:')?{query:'in:inbox',maxResults:1}:{maxResults:1});
    }catch{throw new GatewayError('AUTH_FAILED');}
   }));
   const account=text(probe.account??'Google 账号',100);
   return {account,stable:account.includes('@'),verifiedAt:now()};
  },
  identity:({signal})=>deps.workspace.identity(signal),
  run:(context,input)=>deps.workspace.run(context.capability.id,context.resource,input,context.signal),
  listResources:()=>deps.workspace.listResources(),
 };
}

/** 阿里云驱动：凭据在 CLI 的本机 profile 里，按 profile 区分租户。 */
function aliyunDriver(deps:DriverDeps):ConnectionDriver{
 const profileOf=(connection?:Connection)=>connection?.cliProfile??'pi-agent';
 return {
  id:'aliyun-cli',label:'阿里云 CLI',providers:['aliyun'],mode:'cli',custody:CUSTODY['aliyun-cli'],
  async verify({connection,signal}){
   const profile=profileOf(connection);
   const account=await deps.aliyun.identity(profile,signal);
   for(const group of chunks(connection.resources,4))await Promise.all(group.map(async resource=>{
    const kind=resource.split(':')[0];
    const result=await deps.aliyun.run(`aliyun.${kind}.read`,resource,{},profile,signal);
    if((Array.isArray(result)&&!result.length)||(result&&typeof result==='object'&&'instances' in result&&!(result as {instances:unknown[]}).instances.length))throw new GatewayError('INVALID_RESOURCE');
   }));
   return {account,stable:true,verifiedAt:now()};
  },
  identity:({connection,signal})=>deps.aliyun.identity(profileOf(connection),signal),
  run:(context,input)=>deps.aliyun.run(context.capability.id,context.resource,input,profileOf(context.connection),context.signal),
  listResources:async({connection,profile})=>deps.aliyun.listResources(connection?profileOf(connection):profile??'pi-agent'),
 };
}

/** 平台自持 OAuth 驱动：refresh token 在平台凭据库，scope 分级由 catalog 的 scopes 字段决定。 */
function googleOAuthConnectionDriver(deps:DriverDeps):ConnectionDriver{
 const core=googleOAuthDriver({oauth:deps.googleOAuth,vault:deps.vault});
 return {
  id:'google-oauth',label:'Google 授权（平台持有令牌）',providers:['google'],mode:'api',custody:CUSTODY['google-oauth'],
  async verify(input){
   const token=input.token??(input.connection.credentialRef?deps.vault.read(input.connection.credentialRef):undefined);
   if(!token)throw new GatewayError('NOT_A_TOKEN_CONNECTION');
   const access=await deps.googleOAuth.accessToken(input.connection.credentialRef??input.connection.id,token);
   const account=await deps.googleOAuth.userinfo(access);
   // 只读连接顺手做一次真实邮件列表读取；只有 compose/send 的连接没这个 scope，不能拿它当失败。
   const canRead=(input.connection.oauthScopes??[]).includes('gmail.readonly');
   for(const group of chunks(input.connection.resources,4))await Promise.all(group.map(async resource=>{
    if(!resource.startsWith('mailbox:'))throw new GatewayError('INVALID_RESOURCE');
    if(!canRead)return;
    try{await deps.googleOAuth.run('google.mailbox.threads',access,resource,{maxResults:1});}
    catch{throw new GatewayError('AUTH_FAILED');}
   }));
   return {account,stable:true,verifiedAt:now()};
  },
  identity:input=>core.identity(input),
  run:(context,input)=>core.run(context,input),
  // 断开时同时向 Google 撤销 refresh token：平台不留一颗还能用的令牌。
  release:(connection,credential)=>core.release(connection,credential),
  // 平台 OAuth 连接只能看到自己的邮箱；日历仍走 gwscli 那条只读通路。
  listResources:async()=>['mailbox:me'],
 };
}

export function buildDrivers(deps:DriverDeps):ConnectionDriver[]{
 return [
  restDriver(deps,'manual-token','访问令牌','github','api'),
  restDriver(deps,'gh-rest','GitHub CLI 导入的令牌','github','cli'),
  restDriver(deps,'cf-rest','Cloudflare API 令牌','cloudflare','api'),
  googleDriver(deps),
  googleOAuthConnectionDriver(deps),
  aliyunDriver(deps),
  bingDriver(deps),
 ];
}
/** 驱动注册表：按 id 或按「服务 + 连接方式 + 导入的 CLI」查。 */
export class DriverRegistry {
 private readonly byId:Map<DriverId,ConnectionDriver>;
 constructor(readonly drivers:ConnectionDriver[]){this.byId=new Map(drivers.map(d=>[d.id,d]));}
 get(id:DriverId):ConnectionDriver{const d=this.byId.get(id);if(!d)throw new GatewayError('UNKNOWN_DRIVER');return d;}
 of(connection:Connection):ConnectionDriver{return this.get(connection.driverId);}
 for(provider:Provider,mode:ServiceMode,cli?:CliName):ConnectionDriver{
  if(provider==='github')return this.get(cli==='gh'?'gh-rest':'manual-token');
  if(provider==='cloudflare')return this.get('cf-rest');
  if(provider==='google')return this.get(mode==='cli'||cli==='gwscli'?'gwscli':'google-oauth');
  if(provider==='aliyun')return this.get('aliyun-cli');
  if(provider==='bing')return this.get('bing-key');
  throw new GatewayError('INVALID_PROVIDER');
 }
 /** 展示用：驱动名与托管方，不含任何凭据。 */
 describe(connection:Connection){const d=this.of(connection);return {driver:{id:d.id,label:d.label},custodyLabel:d.custody==='vault'?'平台凭据库':d.custody==='delegated'?'本机 CLI 持有':'本机 CLI 配置'};}
}
