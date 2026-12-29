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
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {closeSync,existsSync,ftruncateSync,mkdirSync,openSync,readdirSync,readFileSync,readSync,renameSync,rmSync,statSync,unlinkSync,writeFileSync,writeSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {GatewayError,GOOGLE_SCOPE_URLS,type Connection,type GoogleScope,type VerifiedIdentity} from '../contracts.js';

const AUTH_ENDPOINT='https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT='https://oauth2.googleapis.com/token';
const REVOKE_ENDPOINT='https://oauth2.googleapis.com/revoke';
const USERINFO_ENDPOINT='https://www.googleapis.com/oauth2/v3/userinfo';
const GMAIL='https://gmail.googleapis.com/gmail/v1/users/me';
const STATE_TTL_MS=10*60_000;
/** 单次直接下载 / 单个分片的最大解码字节数（50 MB）；超过此大小自动拆分下载并支持断点续传。 */
export const DEFAULT_MAX_ATTACHMENT_BYTES=50*1024*1024;
/** 单个附件拆分下载允许的总大小硬上限（500 MB），防止恶意或异常上游耗尽磁盘。 */
export const DEFAULT_MAX_TOTAL_ATTACHMENT_BYTES=500*1024*1024;
/** 暂存附件目录里的临时文件过期清理周期（24 小时）。 */
export const DEFAULT_ATTACHMENT_TTL_MS=24*60*60*1000;
const CHECKPOINT_FLUSH_BYTES=256*1024;
const COPY_BUFFER_BYTES=1024*1024;
const MAX_JSON_ENVELOPE_BYTES=64*1024;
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
 /** 附件暂存目录；默认放在系统临时目录，不进凭据库与备份范围。 */
 attachmentDir?:string;
 /** 单次下载 / 单个分片的最大解码字节数，默认 50 MB；超过时自动拆分下载。 */
 maxAttachmentBytes?:number;
 /** 单个附件拆分下载允许的总大小上限，默认 500 MB。 */
 maxTotalAttachmentBytes?:number;
 /** 暂存附件过期清理周期，默认 24 小时。 */
 attachmentTtlMs?:number;
}
interface AttachmentDownloadMeta {
 downloadId:string;
 messageId:string;
 attachmentId:string;
 filename?:string;
 ext:string;
 totalSize?:number;
 downloadedBytes:number;
 upstreamComplete:boolean;
 rangeSupported?:boolean;
 sha256?:string;
 createdAt:number;
 updatedAt:number;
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
   if(typeof input['pageToken']==='string'&&input['pageToken'])query.set('pageToken',input['pageToken']);
   return call(`${GMAIL}/${input['view']==='messages'?'messages':'threads'}?${query}`,{method:'GET'});
  }
  if(action==='message'){
   const id=String(input['messageId']);
   if(!/^[A-Za-z0-9_-]{1,200}$/.test(id))throw new GatewayError('INVALID_INPUT');
   const format=input['format']==='metadata'?'metadata':'full';
   return call(`${GMAIL}/messages/${id}?format=${format}`,{method:'GET'});
  }
  if(action==='attachment'){
   return this.downloadAttachment(accessToken,input,signal);
  }
  if(action==='draft'||action==='send'){
   const raw=rawMessage(input);
   if(action==='draft')return call(`${GMAIL}/drafts`,{method:'POST',body:JSON.stringify({message:{raw}})});
   return call(`${GMAIL}/messages/send`,{method:'POST',body:JSON.stringify({raw})});
  }
  throw new GatewayError('UNKNOWN_CAPABILITY');
 }
 /**
  * 下载邮件附件到系统临时暂存目录，只返回元数据与本地路径（不把数 MB base64 塞进 JSON 通道）。
  * 复用现有 gmail.readonly scope；单次/单片默认上限 50 MB，超过 50 MB 自动拆分下载，
  * 并在流式落盘过程中持久化检查点，支持网络中断续传（上游支持 Range 时直走字节续传，否则平滑跳过已落盘前缀）与按 offset 分片续传。
  */
 private async downloadAttachment(accessToken:string,input:Record<string,unknown>,signal?:AbortSignal):Promise<Record<string,unknown>>{
  const messageId=typeof input['messageId']==='string'?input['messageId']:'';
  const attachmentId=typeof input['attachmentId']==='string'?input['attachmentId']:'';
  if(!/^[A-Za-z0-9_-]{1,200}$/.test(messageId)||!/^[A-Za-z0-9_=-]{1,1024}$/.test(attachmentId))throw new GatewayError('INVALID_INPUT');
  const {name,ext}=sanitizeAttachmentFilename(input['filename']);
  const maxChunkBytes=this.options.maxAttachmentBytes??DEFAULT_MAX_ATTACHMENT_BYTES;
  const maxTotalBytes=Math.max(maxChunkBytes,this.options.maxTotalAttachmentBytes??DEFAULT_MAX_TOTAL_ATTACHMENT_BYTES);
  const explicitDownloadId=input['downloadId'];
  if(explicitDownloadId!==undefined&&(typeof explicitDownloadId!=='string'||!/^[A-Za-z0-9_-]{8,120}$/.test(explicitDownloadId)))throw new GatewayError('INVALID_INPUT');
  const rawOffset=input['offset'];
  if(rawOffset!==undefined&&(typeof rawOffset!=='number'||!Number.isSafeInteger(rawOffset)||rawOffset<0))throw new GatewayError('INVALID_INPUT');
  const rawChunkSize=input['chunkSize'];
  if(rawChunkSize!==undefined&&(typeof rawChunkSize!=='number'||!Number.isSafeInteger(rawChunkSize)||rawChunkSize<1||rawChunkSize>maxChunkBytes))throw new GatewayError('INVALID_INPUT');
  const offset=rawOffset??0;
  const effectiveChunkSize=rawChunkSize??maxChunkBytes;
  const splitRequested=rawOffset!==undefined||rawChunkSize!==undefined||explicitDownloadId!==undefined;
  const downloadId=explicitDownloadId??deterministicDownloadId(messageId,attachmentId);
  const dir=this.options.attachmentDir??join(tmpdir(),'pi-capability-attachments');
  mkdirSync(dir,{recursive:true,mode:0o700});
  pruneExpiredAttachments(dir,this.now(),this.options.attachmentTtlMs??DEFAULT_ATTACHMENT_TTL_MS);

  const sourcePath=join(dir,`${downloadId}.source.part`);
  const metaPath=join(dir,`${downloadId}.meta.json`);
  const meta=loadDownloadMeta(metaPath,sourcePath,{
   downloadId,
   messageId,
   attachmentId,
   ...(name?{filename:name}:{}),
   ext,
   now:this.now(),
   strictOwner:explicitDownloadId!==undefined,
  });

  if(!meta.upstreamComplete){
   await this.fetchAttachmentToSource({accessToken,meta,sourcePath,metaPath,maxTotalBytes,signal});
  }

  const totalSize=meta.totalSize??meta.downloadedBytes;
  const totalSha256=meta.sha256??hashFileSha256(sourcePath);
  const finalName=name??meta.filename;
  const finalExt=name?ext:meta.ext;

  // <= 50 MB 且未显式请求分片：直接落盘为单个完整文件，保持原返回契约。
  if(totalSize<=maxChunkBytes&&!splitRequested){
   const finalPath=join(dir,`${randomUUID()}${finalExt}`);
   renameSync(sourcePath,finalPath);
   rmSync(metaPath,{force:true});
   return {
    messageId,
    attachmentId,
    ...(finalName?{filename:finalName}:{}),
    path:finalPath,
    size:totalSize,
    totalSize,
    sha256:totalSha256,
    encoding:'file',
    complete:true,
   };
  }

  // > 50 MB 或显式分片 / 续传：按 offset + chunkSize 切分出 <= 50 MB 的分片文件。
  if(totalSize===0?offset>0:offset>=totalSize)throw new GatewayError('INVALID_INPUT');
  const end=Math.min(totalSize,offset+effectiveChunkSize);
  const partSize=end-offset;
  const partIndex=Math.floor(offset/effectiveChunkSize);
  const totalParts=Math.max(1,Math.ceil(totalSize/effectiveChunkSize));
  const remainingBytes=totalSize-end;
  const complete=remainingBytes===0;
  const partPath=join(dir,`${downloadId}.part-${String(partIndex).padStart(4,'0')}${finalExt}`);
  const partSha256=sliceFileWithHash(sourcePath,partPath,offset,partSize);
  return {
   messageId,
   attachmentId,
   ...(finalName?{filename:finalName}:{}),
   downloadId,
   path:partPath,
   size:partSize,
   totalSize,
   offset,
   chunkSize:effectiveChunkSize,
   nextOffset:complete?null:end,
   remainingBytes,
   partIndex,
   totalParts,
   sha256:partSha256,
   totalSha256,
   encoding:'file',
   complete,
   resumable:true,
  };
 }
 /** 流式拉取上游附件并解码落盘到 sourcePath；中途中断会持久化检查点供断点续传，超上限或非法数据则立刻清理。 */
 private async fetchAttachmentToSource(params:{accessToken:string;meta:AttachmentDownloadMeta;sourcePath:string;metaPath:string;maxTotalBytes:number;signal?:AbortSignal}):Promise<void>{
  const {accessToken,meta,sourcePath,metaPath,maxTotalBytes,signal}=params;
  const resumeFrom=meta.downloadedBytes;
  const headers:Record<string,string>={authorization:`Bearer ${accessToken}`,accept:'application/json'};
  if(resumeFrom>0&&meta.rangeSupported===true)headers['range']=`bytes=${resumeFrom}-`;
  let response:Response;
  try{
   response=await this.fetchImpl()(`${GMAIL}/messages/${meta.messageId}/attachments/${encodeURIComponent(meta.attachmentId)}`,{
    method:'GET',
    headers,
    redirect:'error',
    signal:signal??AbortSignal.timeout(120000),
   });
  }catch{
   throw new GatewayError(signal?.aborted?'TIMEOUT':'UPSTREAM_UNAVAILABLE');
  }
  const cleanup=()=>{rmSync(sourcePath,{force:true});rmSync(metaPath,{force:true});};
  if(!response.ok){
   await response.body?.cancel().catch(()=>{});
   if(response.status===401)throw new GatewayError('AUTH_FAILED');
   if(response.status===403)throw new GatewayError('POLICY_DENIED');
   if(response.status===404){cleanup();throw new GatewayError('NOT_FOUND');}
   throw new GatewayError('UPSTREAM_UNAVAILABLE');
  }

  const contentType=(response.headers.get('content-type')??'application/json').toLowerCase();
  const isPartial=response.status===206;
  const isBinary=isPartial||(!contentType.includes('json')&&contentType.trim().length>0);
  const acceptRanges=(response.headers.get('accept-ranges')??'').toLowerCase().includes('bytes');
  if(isPartial||acceptRanges)meta.rangeSupported=true;
  else if(meta.rangeSupported===undefined)meta.rangeSupported=false;

  const declaredLength=Number(response.headers.get('content-length'));
  if(isPartial){
   const range=parseContentRange(response.headers.get('content-range'));
   if(!range||range.start!==resumeFrom){
    await response.body?.cancel().catch(()=>{});
    cleanup();
    throw new GatewayError('INVALID_UPSTREAM');
   }
   if(range.total!==undefined){
    if(range.total>maxTotalBytes){
     await response.body?.cancel().catch(()=>{});
     cleanup();
     throw new GatewayError('RESULT_TOO_LARGE');
    }
    meta.totalSize=range.total;
   }
  }else if(Number.isFinite(declaredLength)&&declaredLength>0){
   const maxRaw=isBinary?maxTotalBytes:Math.ceil(maxTotalBytes*4/3)+MAX_JSON_ENVELOPE_BYTES;
   if(declaredLength>maxRaw){
    await response.body?.cancel().catch(()=>{});
    cleanup();
    throw new GatewayError('RESULT_TOO_LARGE');
   }
  }

  let fd:number|undefined;
  let written=resumeFrom;
  let seenDecoded=isPartial?resumeFrom:0;
  let lastFlushed=written;
  const flushMeta=()=>{
   meta.downloadedBytes=written;
   meta.updatedAt=this.now();
   saveDownloadMeta(metaPath,meta);
  };
  const appendDecoded=(chunk:Buffer)=>{
   if(!chunk.byteLength)return;
   const nextSeen=seenDecoded+chunk.byteLength;
   if(nextSeen>maxTotalBytes)throw new GatewayError('RESULT_TOO_LARGE');
   if(nextSeen<=written){
    seenDecoded=nextSeen;
    return;
   }
   const toWrite=seenDecoded<written?chunk.subarray(written-seenDecoded):chunk;
   writeSync(fd!,toWrite,0,toWrite.byteLength,written);
   written+=toWrite.byteLength;
   seenDecoded=nextSeen;
   if(written-lastFlushed>=CHECKPOINT_FLUSH_BYTES){
    lastFlushed=written;
    flushMeta();
   }
  };

  try{
   fd=openSync(sourcePath,resumeFrom>0&&existsSync(sourcePath)?'r+':'w+',0o600);
   ftruncateSync(fd,resumeFrom);
   flushMeta();

   if(isBinary){
    await readResponseStream(response,chunk=>appendDecoded(Buffer.from(chunk.buffer,chunk.byteOffset,chunk.byteLength)),signal);
   }else{
    const decoder=new GmailAttachmentJsonDecoder(appendDecoded,maxTotalBytes);
    await readResponseStream(response,chunk=>decoder.push(chunk),signal);
    const envelope=decoder.finish();
    if(typeof envelope['size']==='number'&&envelope['size']>maxTotalBytes)throw new GatewayError('RESULT_TOO_LARGE');
   }
   closeSync(fd);
   fd=undefined;
   meta.downloadedBytes=written;
   meta.totalSize=written;
   meta.upstreamComplete=true;
   meta.sha256=hashFileSha256(sourcePath);
   meta.updatedAt=this.now();
   saveDownloadMeta(metaPath,meta);
  }catch(e){
   if(fd!==undefined){try{closeSync(fd);}catch{}}
   const err=e instanceof GatewayError?e:new GatewayError(signal?.aborted?'TIMEOUT':'UPSTREAM_UNAVAILABLE');
   if(err.code==='TIMEOUT'||err.code==='UPSTREAM_UNAVAILABLE'){
    // 可恢复的网络/超时中断：保留已落盘前缀与检查点，下次调用自动断点续传。
    if(written>0)flushMeta();
    else cleanup();
   }else{
    cleanup();
   }
   throw err;
  }
 }
 private async tokenRequest(body:URLSearchParams,signal?:AbortSignal):Promise<Record<string,unknown>>{
  const client=this.client();if(!client)throw new GatewayError('OAUTH_CLIENT_MISSING');
  let response:Response;
  try{response=await this.fetchImpl()(TOKEN_ENDPOINT,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body.toString(),signal:signal??AbortSignal.timeout(20000)});}
  catch{throw new GatewayError('UPSTREAM_UNAVAILABLE');}
  const payload=await response.json().catch(()=>({})) as Record<string,unknown>;
  if(!response.ok){
   // invalid_grant = refresh token 已被撤销或过期：必须重新授权，不能当作临时失败重试。
   if(payload['error']==='invalid_grant')throw new GatewayError('AUTH_FAILED','Google 拒绝了 refresh token（invalid_grant，授权已过期或被撤销）');
   if(response.status===400||response.status===401)throw new GatewayError('AUTH_FAILED',`Google OAuth 凭据无效（HTTP ${response.status}）`);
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
/** 仅提取安全的纯文件名与后缀，绝不允许路径穿越或控制字符影响暂存路径。 */
function sanitizeAttachmentFilename(raw:unknown):{name?:string;ext:string}{
 if(raw===undefined)return {ext:'.bin'};
 if(typeof raw!=='string'||!raw.trim()||raw.length>255||/[\x00-\x1f\x7f]/.test(raw))throw new GatewayError('INVALID_INPUT');
 const base=raw.split(/[\\/]/).pop()?.trim()??'';
 if(!base||base==='.'||base==='..')throw new GatewayError('INVALID_INPUT');
 const match=/(\.[A-Za-z0-9]{1,10})$/.exec(base);
 return {name:base,ext:match?match[1]!.toLowerCase():'.bin'};
}
function deterministicDownloadId(messageId:string,attachmentId:string):string{
 return 'dl_'+createHash('sha256').update(`${messageId}\0${attachmentId}`).digest('hex').slice(0,24);
}
function loadDownloadMeta(metaPath:string,sourcePath:string,seed:{downloadId:string;messageId:string;attachmentId:string;filename?:string;ext:string;now:number;strictOwner:boolean}):AttachmentDownloadMeta{
 if(existsSync(metaPath)){
  try{
   const parsed=JSON.parse(readFileSync(metaPath,'utf8')) as Partial<AttachmentDownloadMeta>;
   if(parsed.downloadId===seed.downloadId&&parsed.messageId===seed.messageId&&parsed.attachmentId===seed.attachmentId&&typeof parsed.downloadedBytes==='number'&&parsed.downloadedBytes>=0){
    const size=existsSync(sourcePath)?statSync(sourcePath).size:0;
    const validBytes=Math.min(parsed.downloadedBytes,size);
    const complete=parsed.upstreamComplete===true&&size===parsed.downloadedBytes;
    return {
     downloadId:seed.downloadId,
     messageId:seed.messageId,
     attachmentId:seed.attachmentId,
     filename:seed.filename??parsed.filename,
     ext:seed.filename?seed.ext:(typeof parsed.ext==='string'?parsed.ext:seed.ext),
     ...(typeof parsed.totalSize==='number'?{totalSize:parsed.totalSize}:{}),
     downloadedBytes:validBytes,
     upstreamComplete:complete,
     ...(typeof parsed.rangeSupported==='boolean'?{rangeSupported:parsed.rangeSupported}:{}),
     ...(complete&&typeof parsed.sha256==='string'?{sha256:parsed.sha256}:{}),
     createdAt:typeof parsed.createdAt==='number'?parsed.createdAt:seed.now,
     updatedAt:seed.now,
    };
   }
   // 显式传了不属于当前邮件/附件的 downloadId：拒绝复用。
   if(seed.strictOwner)throw new GatewayError('INVALID_INPUT');
  }catch(e){
   if(e instanceof GatewayError)throw e;
  }
 }
 return {
  downloadId:seed.downloadId,
  messageId:seed.messageId,
  attachmentId:seed.attachmentId,
  ...(seed.filename?{filename:seed.filename}:{}),
  ext:seed.ext,
  downloadedBytes:0,
  upstreamComplete:false,
  createdAt:seed.now,
  updatedAt:seed.now,
 };
}
function saveDownloadMeta(metaPath:string,meta:AttachmentDownloadMeta):void{
 const tmp=`${metaPath}.${randomUUID()}.tmp`;
 writeFileSync(tmp,JSON.stringify(meta),{mode:0o600});
 renameSync(tmp,metaPath);
}
function parseContentRange(header:string|null):{start:number;end:number;total?:number}|undefined{
 if(!header)return undefined;
 const m=/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
 if(!m)return undefined;
 const start=Number(m[1]),end=Number(m[2]),total=m[3]==='*'?undefined:Number(m[3]);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<start)return undefined;
 if(total!==undefined&&(!Number.isSafeInteger(total)||total<=end))return undefined;
 return {start,end,...(total!==undefined?{total}:{})};
}
async function readResponseStream(response:Response,onChunk:(chunk:Uint8Array)=>void,signal?:AbortSignal):Promise<void>{
 const reader=response.body?.getReader();
 if(!reader){
  const buf=new Uint8Array(await response.arrayBuffer());
  if(buf.byteLength)onChunk(buf);
  return;
 }
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   if(value?.byteLength)onChunk(value);
  }
 }catch(e){
  if(e instanceof GatewayError)throw e;
  throw new GatewayError(signal?.aborted?'TIMEOUT':'UPSTREAM_UNAVAILABLE');
 }finally{
  await reader.cancel().catch(()=>{});
 }
}
/**
 * 流式解析 Gmail attachments.get 返回的 `{"size":N,"data":"<base64url>"}`，
 * 边读边把 data 字段解码成原始字节流，不在内存中拼接整份大附件的 base64 字符串。
 */
class GmailAttachmentJsonDecoder {
 private state:'scan'|'data'|'tail'='scan';
 private prefix='';
 private tail='';
 private carry='';
 private seenPadding=false;
 private readonly utf8=new TextDecoder('utf-8',{fatal:false});
 constructor(private readonly onBytes:(chunk:Buffer)=>void,private readonly maxBytes:number){}
 push(chunk:Uint8Array):void{
  const text=this.utf8.decode(chunk,{stream:true});
  if(text)this.consume(text);
 }
 finish():Record<string,unknown>{
  const rest=this.utf8.decode();
  if(rest)this.consume(rest);
  if(this.state!=='tail')throw new GatewayError('INVALID_UPSTREAM');
  let parsed:unknown;
  try{parsed=JSON.parse(this.prefix+'""'+this.tail);}catch{throw new GatewayError('INVALID_UPSTREAM');}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new GatewayError('INVALID_UPSTREAM');
  return parsed as Record<string,unknown>;
 }
 private consume(text:string):void{
  let cursor=text;
  while(cursor.length>0){
   if(this.state==='scan'){
    this.prefix+=cursor;
    const match=/"data"\s*:\s*"/.exec(this.prefix);
    if(match){
     const after=this.prefix.slice(match.index+match[0].length);
     // 保留 `"data":`（不含引号），收尾时与 `""` + tail 拼成合法的空 data JSON 进行信封校验。
     this.prefix=this.prefix.slice(0,match.index+match[0].length-1);
     this.state='data';
     cursor=after;
     continue;
    }
    if(this.prefix.length>MAX_JSON_ENVELOPE_BYTES)throw new GatewayError('INVALID_UPSTREAM');
    // 若在 data 之前已经声明了 size 且超过总上限，尽早拒绝。
    const sizeMatch=/"size"\s*:\s*(\d+)/.exec(this.prefix);
    if(sizeMatch&&Number(sizeMatch[1])>this.maxBytes)throw new GatewayError('RESULT_TOO_LARGE');
    return;
   }
   if(this.state==='data'){
    const quote=cursor.indexOf('"');
    const segment=quote===-1?cursor:cursor.slice(0,quote);
    this.decodeBase64Segment(segment);
    if(quote===-1)return;
    this.flushBase64Carry();
    this.state='tail';
    cursor=cursor.slice(quote+1);
    continue;
   }
   this.tail+=cursor;
   if(this.tail.length>MAX_JSON_ENVELOPE_BYTES)throw new GatewayError('INVALID_UPSTREAM');
   return;
  }
 }
 private decodeBase64Segment(segment:string):void{
  if(!segment)return;
  if(!/^[A-Za-z0-9_+/=-]*$/.test(segment))throw new GatewayError('INVALID_UPSTREAM');
  let cleaned='';
  for(let i=0;i<segment.length;i++){
   const ch=segment[i]!;
   if(ch==='='){this.seenPadding=true;continue;}
   if(this.seenPadding)throw new GatewayError('INVALID_UPSTREAM');
   cleaned+=ch==='+'?'-':ch==='/'?'_':ch;
  }
  if(!cleaned)return;
  const combined=this.carry+cleaned;
  const fullLen=combined.length-(combined.length%4);
  if(fullLen>0){
   this.onBytes(Buffer.from(combined.slice(0,fullLen),'base64url'));
  }
  this.carry=combined.slice(fullLen);
 }
 private flushBase64Carry():void{
  if(!this.carry)return;
  if(this.carry.length===1)throw new GatewayError('INVALID_UPSTREAM');
  this.onBytes(Buffer.from(this.carry,'base64url'));
  this.carry='';
 }
}
function hashFileSha256(filePath:string):string{
 const hash=createHash('sha256');
 const fd=openSync(filePath,'r');
 const buf=Buffer.allocUnsafe(COPY_BUFFER_BYTES);
 try{
  for(;;){
   const n=readSync(fd,buf,0,buf.byteLength,null);
   if(n<=0)break;
   hash.update(n===buf.byteLength?buf:buf.subarray(0,n));
  }
 }finally{
  closeSync(fd);
 }
 return hash.digest('hex');
}
function sliceFileWithHash(sourcePath:string,destPath:string,offset:number,length:number):string{
 const hash=createHash('sha256');
 const src=openSync(sourcePath,'r');
 const tmp=`${destPath}.${randomUUID()}.tmp`;
 const dst=openSync(tmp,'w',0o600);
 const buf=Buffer.allocUnsafe(Math.min(COPY_BUFFER_BYTES,Math.max(1,length)));
 let remaining=length;
 let pos=offset;
 try{
  while(remaining>0){
   const want=Math.min(buf.byteLength,remaining);
   const n=readSync(src,buf,0,want,pos);
   if(n<=0)throw new GatewayError('INVALID_UPSTREAM');
   const slice=n===buf.byteLength?buf:buf.subarray(0,n);
   writeSync(dst,slice,0,n);
   hash.update(slice);
   pos+=n;
   remaining-=n;
  }
 }catch(e){
  closeSync(dst);
  rmSync(tmp,{force:true});
  closeSync(src);
  throw e;
 }
 closeSync(dst);
 closeSync(src);
 renameSync(tmp,destPath);
 return hash.digest('hex');
}
function pruneExpiredAttachments(dir:string,nowMs:number,ttlMs:number):void{
 try{
  for(const entry of readdirSync(dir)){
   const file=join(dir,entry);
   const st=statSync(file);
   if(st.isFile()&&st.mtimeMs+ttlMs<=nowMs)unlinkSync(file);
  }
 }catch{}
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
