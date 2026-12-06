/**
 * 平台自持的 Google OAuth 驱动（P1）：授权码 + PKCE 拿到 refresh token，之后由平台换 access token。
 *
 * 三条边界：
 *   1. 只申请用户明确选择的那几级 scope（gmail.readonly / compose / send），能力白名单不得超过它；
 *   2. Google 的 `gmail.*` 是受限 scope：自用把账号加进 OAuth 客户端测试用户即可，公开发行要先过 Google 审核；
 *   3. refresh token 存平台凭据库（custody=vault），access token 只在内存里，不落库、不下发浏览器。
 *
 * 复用 `apps/web/src/google-calendar.ts` 已经验证过的 PKCE / 刷新结构，但两者互不知道：
 * 日历只读仍是"旧通路"，这里只做网关里的 Gmail 能力。
 */
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {GatewayError,GOOGLE_SCOPE_URLS,type Connection,type GoogleScope,type VerifiedIdentity} from '../contracts.js';

const AUTH_ENDPOINT='https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT='https://oauth2.googleapis.com/token';
const REVOKE_ENDPOINT='https://oauth2.googleapis.com/revoke';
const USERINFO_ENDPOINT='https://www.googleapis.com/oauth2/v3/userinfo';
const GMAIL='https://gmail.googleapis.com/gmail/v1/users/me';
const STATE_TTL_MS=10*60_000;
/**
 * 取账号邮箱要单独要这两级：userinfo 只认 openid / userinfo.email，
 * 只带 gmail.* 去调会 403，整条授权就在这里断掉。它们不是 Gmail 权限，不进入可选 scope。
 */
const IDENTITY_SCOPES=['openid','https://www.googleapis.com/auth/userinfo.email'];
/** access token 提前一分钟判过期，避免正好卡在边界上。 */
const TOKEN_SKEW_MS=60_000;

export interface GoogleOAuthTokens {refreshToken:string;accessToken:string;expiresAt:number;scopes:GoogleScope[]}
interface PendingAuthorization {redirectUri:string;codeVerifier:string;scopes:GoogleScope[];expiresAt:number;connectionId?:string}
export interface GoogleOAuthOptions {
 fetcher?:typeof fetch;
 env?:NodeJS.ProcessEnv;
 /** 测试用：固定 client，跳过 env 读取。 */
 client?:{id:string;secret:string};
 now?:()=>number;
}

const scopeOf=(raw:string):GoogleScope[]=>{
 const urls=new Set(raw.split(/\s+/).filter(Boolean));
 return (Object.keys(GOOGLE_SCOPE_URLS) as GoogleScope[]).filter(s=>urls.has(GOOGLE_SCOPE_URLS[s]));
};

/** 平台自用：把下载的 client_secret JSON 放到这个路径（0600）就不用改进程环境。 */
export const DEFAULT_CLIENT_FILE=join(homedir(),'.pi-agent-gui','secrets','google-oauth-client.json');
function defaultClientFile(){return DEFAULT_CLIENT_FILE;}
/** Web 类型的 JSON 根键是 web，Desktop 是 installed；两者字段名相同。 */
function readClientFile(path:string):{id:string;secret:string}|undefined{
 try{
  const raw=JSON.parse(readFileSync(path,'utf8')) as Record<string,{client_id?:unknown;client_secret?:unknown}|undefined>;
  const node=raw['web']??raw['installed'];
  const id=typeof node?.client_id==='string'?node.client_id.trim():'';
  const secret=typeof node?.client_secret==='string'?node.client_secret.trim():'';
  return id&&secret?{id,secret}:undefined;
 }catch{return undefined;}
}

export class GoogleOAuth {
 private readonly pending=new Map<string,PendingAuthorization>();
 /** credentialRef → 缓存中的 access token（只存内存）。 */
 private readonly access=new Map<string,{token:string;expiresAt:number}>();
 private readonly flights=new Map<string,Promise<string>>();
 constructor(private readonly options:GoogleOAuthOptions={}){}
 private now(){return this.options.now?.()??Date.now();}
 private fetchImpl(){return this.options.fetcher??fetch;}
 private env(){return this.options.env??process.env;}
 client():{id:string;secret:string}|undefined{
  if(this.options.client)return this.options.client;
  const env=this.env();
  // 平台 OAuth 客户端优先用 GOOGLE_OAUTH_*；没有时兼容已配置的日历客户端（同一 Google Cloud 项目）。
  const id=(env['GOOGLE_OAUTH_CLIENT_ID']??env['GOOGLE_CALENDAR_CLIENT_ID']??'').trim();
  const secret=(env['GOOGLE_OAUTH_CLIENT_SECRET']??env['GOOGLE_CALENDAR_CLIENT_SECRET']??'').trim();
  if(id&&secret)return {id,secret};
  // 也可以直接指向下载的 client_secret JSON（Web 类型是 key=web，Desktop 是 key=installed）。
  // 测试会注入自己的 env，只有跑在真实进程环境里时才回落到默认路径，不让测试读到本机的凭据。
  const file=(env['GOOGLE_OAUTH_CLIENT_FILE']??(this.options.env?'':defaultClientFile())).trim();
  return file?readClientFile(file):undefined;
 }
 /** 授权地址：只包含用户选中的 scope，PKCE + state 都在本进程内校验。 */
 authorizationUrl(input:{redirectUri:string;scopes:GoogleScope[];connectionId?:string}):{url:string;state:string}{
  const client=this.client();if(!client)throw new GatewayError('OAUTH_CLIENT_MISSING');
  const scopes=[...new Set(input.scopes)];if(!scopes.length)throw new GatewayError('INVALID_INPUT');
  const state=randomBytes(16).toString('hex'),codeVerifier=randomBytes(32).toString('base64url');
  const challenge=createHash('sha256').update(codeVerifier).digest('base64url');
  this.pending.set(state,{redirectUri:input.redirectUri,codeVerifier,scopes,expiresAt:this.now()+STATE_TTL_MS,...(input.connectionId?{connectionId:input.connectionId}:{})});
  const url=new URL(AUTH_ENDPOINT);
  url.searchParams.set('client_id',client.id);
  url.searchParams.set('redirect_uri',input.redirectUri);
  url.searchParams.set('response_type','code');
  url.searchParams.set('scope',[...scopes.map(s=>GOOGLE_SCOPE_URLS[s]),...IDENTITY_SCOPES].join(' '));
  url.searchParams.set('state',state);
  url.searchParams.set('code_challenge',challenge);
  url.searchParams.set('code_challenge_method','S256');
  // 离线访问 + 强制同意，否则第二次授权拿不到 refresh token。
  url.searchParams.set('access_type','offline');
  url.searchParams.set('prompt','consent');
  url.searchParams.set('include_granted_scopes','true');
  return {url:url.toString(),state};
 }
 /** 回调：state 一次性、十分钟过期；只有真正换到 refresh token 才算成功。 */
 async exchange(input:{code:string;state:string}):Promise<GoogleOAuthTokens&{account:string;connectionId?:string}>{
  const client=this.client();if(!client)throw new GatewayError('OAUTH_CLIENT_MISSING');
  const pending=this.pending.get(input.state);this.pending.delete(input.state);
  if(!pending)throw new GatewayError('OAUTH_STATE_INVALID');
  if(pending.expiresAt<=this.now())throw new GatewayError('OAUTH_STATE_EXPIRED');
  const body=new URLSearchParams({code:input.code,client_id:client.id,client_secret:client.secret,redirect_uri:pending.redirectUri,grant_type:'authorization_code',code_verifier:pending.codeVerifier});
  const payload=await this.tokenRequest(body);
  const refresh=payload['refresh_token'],access=payload['access_token'],expiresIn=payload['expires_in'],scope=payload['scope'];
  if(typeof refresh!=='string'||!refresh||typeof access!=='string'||!access)throw new GatewayError('OAUTH_NO_REFRESH_TOKEN');
  const granted=typeof scope==='string'?scopeOf(scope):pending.scopes;
  // 没拿到的 scope 不能算授权：只认 Google 回执里实际给出的那几级。
  const scopes=pending.scopes.filter(s=>granted.includes(s));
  if(!scopes.length)throw new GatewayError('OAUTH_SCOPE_MISSING');
  const account=await this.userinfo(access);
  // 重新授权时把要替换的连接 id 从 state 里带回来：回调是服务端处理，没有别的途径知道它。
  return {refreshToken:refresh,accessToken:access,expiresAt:this.now()+(typeof expiresIn==='number'?expiresIn:3600)*1000,scopes,account,...(pending.connectionId?{connectionId:pending.connectionId}:{})};
 }
 /** access token：内存命中就用，否则用 refresh token 换；并发只发一次。 */
 async accessToken(credentialRef:string,refreshToken:string,signal?:AbortSignal):Promise<string>{
  const cached=this.access.get(credentialRef);
  if(cached&&cached.expiresAt-TOKEN_SKEW_MS>this.now())return cached.token;
  const inflight=this.flights.get(credentialRef);
  if(inflight)return inflight;
  const flight=(async()=>{
   const payload=await this.tokenRequest(new URLSearchParams({client_id:this.client()!.id,client_secret:this.client()!.secret,refresh_token:refreshToken,grant_type:'refresh_token'}),signal);
   const access=payload['access_token'],expiresIn=payload['expires_in'];
   if(typeof access!=='string'||!access)throw new GatewayError('AUTH_FAILED');
   this.access.set(credentialRef,{token:access,expiresAt:this.now()+(typeof expiresIn==='number'?expiresIn:3600)*1000});
   return access;
  })();
  this.flights.set(credentialRef,flight);
  try{return await flight;}finally{this.flights.delete(credentialRef);}
 }
 /** 撤销后不再复用内存里的 access token。 */
 forget(credentialRef:string){this.access.delete(credentialRef);}
 async revoke(refreshToken:string):Promise<void>{
  try{await this.fetchImpl()(REVOKE_ENDPOINT,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:refreshToken}).toString(),signal:AbortSignal.timeout(10000)});}catch{}
 }
 async userinfo(accessToken:string):Promise<string>{
  const response=await this.fetchImpl()(USERINFO_ENDPOINT,{headers:{authorization:`Bearer ${accessToken}`},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new GatewayError(response.status===401||response.status===403?'AUTH_FAILED':'UPSTREAM_UNAVAILABLE');
  const body=await response.json() as {email?:unknown;email_verified?:unknown};
  if(typeof body.email!=='string'||!body.email.includes('@'))throw new GatewayError('AUTH_FAILED');
  return body.email.toLowerCase();
 }
 /** 固定能力 → 固定请求。URL 与请求体只在这里由能力与向量化输入生成。 */
 async run(capabilityId:string,accessToken:string,resource:string,input:Record<string,unknown>,signal?:AbortSignal):Promise<unknown>{
  if(resource!=='mailbox:me')throw new GatewayError('INVALID_RESOURCE');
  const action=capabilityId.split('.')[2];
  const call=async(url:string,init:RequestInit)=>{
   const response=await this.fetchImpl()(url,{...init,headers:{authorization:`Bearer ${accessToken}`,'content-type':'application/json',accept:'application/json',...(init.headers??{})},signal:signal??AbortSignal.timeout(30000)});
   if(response.status===401)throw new GatewayError('AUTH_FAILED');
   if(response.status===403)throw new GatewayError('POLICY_DENIED');
   if(!response.ok)throw new GatewayError(response.status===404?'NOT_FOUND':'UPSTREAM_UNAVAILABLE');
   return response.status===204?{}:await response.json();
  };
  if(action==='threads'){
   const query=new URLSearchParams({maxResults:String(Math.min(Number(input['maxResults']??10),25))});
   if(typeof input['query']==='string'&&input['query'])query.set('q',input['query']);
   return call(`${GMAIL}/threads?${query}`,{method:'GET'});
  }
  if(action==='message'){
   const id=String(input['messageId']);
   if(!/^[A-Za-z0-9_-]{1,200}$/.test(id))throw new GatewayError('INVALID_INPUT');
   const format=input['format']==='metadata'?'metadata':'full';
   return call(`${GMAIL}/messages/${id}?format=${format}`,{method:'GET'});
  }
  if(action==='draft'||action==='send'){
   const raw=rawMessage(input);
   if(action==='draft')return call(`${GMAIL}/drafts`,{method:'POST',body:JSON.stringify({message:{raw}})});
   return call(`${GMAIL}/messages/send`,{method:'POST',body:JSON.stringify({raw})});
  }
  throw new GatewayError('UNKNOWN_CAPABILITY');
 }
 private async tokenRequest(body:URLSearchParams,signal?:AbortSignal):Promise<Record<string,unknown>>{
  const client=this.client();if(!client)throw new GatewayError('OAUTH_CLIENT_MISSING');
  let response:Response;
  try{response=await this.fetchImpl()(TOKEN_ENDPOINT,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body.toString(),signal:signal??AbortSignal.timeout(20000)});}
  catch{throw new GatewayError('UPSTREAM_UNAVAILABLE');}
  const payload=await response.json().catch(()=>({})) as Record<string,unknown>;
  if(!response.ok){
   // invalid_grant = refresh token 已被撤销或过期：必须重新授权，不能当作临时失败重试。
   if(payload['error']==='invalid_grant')throw new GatewayError('AUTH_FAILED');
   if(response.status===400||response.status===401)throw new GatewayError('AUTH_FAILED');
   throw new GatewayError('UPSTREAM_UNAVAILABLE');
  }
  return payload;
 }
}
/** RFC822 最小可用邮件：只允许纯文本正文，拒绝换行注入到头部。 */
function rawMessage(input:Record<string,unknown>):string{
 const to=String(input['to']??''),subject=String(input['subject']??''),body=String(input['body']??'');
 if(/[\r\n]/.test(to)||/[\r\n]/.test(subject))throw new GatewayError('INVALID_INPUT');
 if(!/^[^@\s]+@[^@\s]+$/.test(to))throw new GatewayError('INVALID_INPUT');
 const message=[`To: ${to}`,`Subject: ${subject}`,'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','',body].join('\r\n');
 return Buffer.from(message,'utf8').toString('base64url');
}
/** 驱动侧视图：把 OAuth 细节包成网关只认识的「验证 / 复校身份 / 执行 / 释放」四件事。 */
export function googleOAuthDriver(deps:{oauth:GoogleOAuth;vault:{read(ref:string):string}}){
 const refreshOf=(connection:Connection)=>{
  if(!connection.credentialRef)throw new GatewayError('NOT_A_TOKEN_CONNECTION');
  const token=deps.vault.read(connection.credentialRef);
  if(typeof token!=='string'||!token)throw new GatewayError('NOT_A_TOKEN_CONNECTION');
  return {ref:connection.credentialRef,token};
 };
 return {
  verify:async(input:{connection:Connection;token?:string}):Promise<VerifiedIdentity>=>{
   const token=input.token??refreshOf(input.connection).token;
   // 缓存键统一用凭据引用：验证、复校、执行必须共用同一份 access token。
   const access=await deps.oauth.accessToken(input.connection.credentialRef??input.connection.id,token);
   const account=await deps.oauth.userinfo(access);
   return {account,stable:true,verifiedAt:new Date().toISOString()};
  },
  identity:async(input:{connection:Connection;signal?:AbortSignal}):Promise<string|undefined>=>{
   const {ref,token}=refreshOf(input.connection);
   const access=await deps.oauth.accessToken(ref,token,input.signal);
   return deps.oauth.userinfo(access);
  },
  run:async(context:{connection:Connection;capability:{id:string};resource:string;signal?:AbortSignal},input:Record<string,unknown>)=>{
   const {ref,token}=refreshOf(context.connection);
   const access=await deps.oauth.accessToken(ref,token,context.signal);
   return deps.oauth.run(context.capability.id,access,context.resource,input,context.signal);
  },
  release:async(connection:Connection,credential?:string)=>{
   if(!connection.credentialRef)return;
   const token=credential??deps.vault.read(connection.credentialRef);
   deps.oauth.forget(connection.credentialRef);
   await deps.oauth.revoke(token);
  },
 };
}
