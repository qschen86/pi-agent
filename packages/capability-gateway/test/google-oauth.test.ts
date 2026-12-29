/**
 * P1：平台自持 Google OAuth 驱动。全部用假 fetch，不打真实 Google：
 * 关心的是 scope 分级、能力白名单、审批与撤销这几条边界，不是网络。
 */
import {afterEach,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtempSync,readdirSync,readFileSync,rmSync,statSync,utimesSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {CapabilityGateway,GatewayStore,FileVault,GoogleOAuth,CATALOG,DEFAULT_MAX_ATTACHMENT_BYTES,DEFAULT_MAX_TOTAL_ATTACHMENT_BYTES,type GoogleScope,LocalDataRegistry} from '../src/index.js';
const roots:string[]=[],stores:GatewayStore[]=[];
afterEach(()=>{for(const s of stores.splice(0))s.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
const token='1//refresh-token-do-not-log',access='ya29.access-do-not-log';

interface Call {url:string;method:string;body:string;auth:string}
function fixture(options:{maxAttachmentBytes?:number;maxTotalAttachmentBytes?:number;attachmentTtlMs?:number;now?:()=>number}={}){
 const root=mkdtempSync(join(tmpdir(),'google-oauth-'));roots.push(root);
 const attachmentDir=join(root,'attachments');
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const calls:Call[]=[];
 let tokenReplies:Array<Record<string,unknown>|(()=>Response)>=[];let refreshInvalid=false;
 let attachmentHandler:((url:string,init:RequestInit)=>Response|Promise<Response>)|undefined;
 const fetcher=vi.fn(async (input:unknown,init:RequestInit={})=>{
  const url=String(input),method=(init.method??'GET').toUpperCase();
  const body=typeof init.body==='string'?init.body:'';
  calls.push({url,method,body,auth:String((init.headers as Record<string,string>|undefined)?.['authorization']??'')});
  const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
  if(url==='https://oauth2.googleapis.com/token'){
   const reply=tokenReplies.shift();
   if(typeof reply==='function')return reply();
   if(refreshInvalid&&body.includes('grant_type=refresh_token'))return json({error:'invalid_grant'},400);
   return json(reply??{access_token:access,expires_in:3600,refresh_token:token,scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose'});
  }
  if(url==='https://oauth2.googleapis.com/revoke')return new Response('',{status:200});
  if(url==='https://www.googleapis.com/oauth2/v3/userinfo')return json({email:'me@example.com',email_verified:true});
  if(url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/threads'))return json({threads:[{id:'t1'}]});
  if(/\/messages\/[A-Za-z0-9_-]+\/attachments\/.+/.test(url)){
   if(attachmentHandler)return attachmentHandler(url,init);
   const sample=Buffer.from('%PDF-1.4\n示例报告正文\n','utf8');
   return json({size:sample.byteLength,data:sample.toString('base64url')});
  }
  if(/\/messages\/[A-Za-z0-9_-]+\?format=/.test(url))return json({id:url.split('/messages/')[1]!.split('?')[0],payload:{}});
  if(url.endsWith('/drafts'))return json({id:'draft-1'});
  if(url.endsWith('/messages/send'))return json({id:'msg-1',labelIds:['SENT']});
  return json({error:'unexpected'},404);
 });
 const oauth=new GoogleOAuth({fetcher:fetcher as unknown as typeof fetch,client:{id:'client-id.apps.googleusercontent.com',secret:'client-secret'},env:{},attachmentDir,...options});
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),undefined,undefined,undefined,undefined,undefined,undefined,oauth);
 return {root,attachmentDir,store,calls,gateway,fetcher,oauth,setTokenReplies:(r:typeof tokenReplies)=>{tokenReplies=r;},failRefresh:()=>{refreshInvalid=true;},setAttachmentHandler:(h:typeof attachmentHandler)=>{attachmentHandler=h;}};
}
const complete=async(t:ReturnType<typeof fixture>,scopes:GoogleScope[])=>{
 const start=t.gateway.startGoogleAuthorization({redirectUri:'https://example.test/api/capabilities/google/oauth/callback',scopes});
 const state=new URL(start.url).searchParams.get('state')!;
 return t.gateway.completeGoogleAuthorization({code:'auth-code',state},'owner');
};

it('authorization URL only asks for the selected scopes and carries PKCE + offline consent',()=>{
 const t=fixture();
 const {url,state}=t.gateway.startGoogleAuthorization({redirectUri:'https://example.test/cb',scopes:['gmail.readonly','gmail.compose']});
 const parsed=new URL(url);
 expect(parsed.origin+parsed.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
 // 身份那两级始终带上：userinfo 只认 openid / userinfo.email，否则拿不到账号邮箱、整条授权在验证阶段断掉。
 expect(parsed.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose openid https://www.googleapis.com/auth/userinfo.email');
 expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
 expect((parsed.searchParams.get('code_challenge')??'').length).toBeGreaterThan(20);
 expect(parsed.searchParams.get('access_type')).toBe('offline');
 expect(parsed.searchParams.get('prompt')).toBe('consent');
 expect(state).toMatch(/^[a-f0-9]{32}$/);
 // 不认识的 scope、缺 client 都必须拒绝，不能把奇怪 scope 塞进授权地址。
 expect(()=>t.gateway.startGoogleAuthorization({redirectUri:'https://example.test/cb',scopes:['gmail.modify' as GoogleScope]})).toThrow(/INVALID_INPUT/);
 const missing=new GoogleOAuth({fetcher:t.fetcher as unknown as typeof fetch,env:{}});
 const bare=new CapabilityGateway(t.store,new FileVault(join(t.root,'vault2')),undefined,undefined,undefined,undefined,undefined,undefined,missing);
 expect(()=>bare.startGoogleAuthorization({redirectUri:'https://example.test/cb',scopes:['gmail.readonly']})).toThrow(/OAUTH_CLIENT_MISSING/);
});

it('reads the platform client from a client_secret file so env vars are optional',async()=>{
 // Web 类型（key=web）与 Desktop（key=installed）都要能读；文件不存在时仍然算没配客户端。
 const dir=mkdtempSync(join(tmpdir(),'google-client-'));roots.push(dir);
 const web=join(dir,'web.json'),desktop=join(dir,'desktop.json');
 writeFileSync(web,JSON.stringify({web:{client_id:'web-id.apps.googleusercontent.com',client_secret:'web-secret',redirect_uris:['https://example.test/api/capabilities/google/oauth/callback']}}),{mode:0o600});
 writeFileSync(desktop,JSON.stringify({installed:{client_id:'desk-id.apps.googleusercontent.com',client_secret:'desk-secret'}}),{mode:0o600});
 expect(new GoogleOAuth({env:{GOOGLE_OAUTH_CLIENT_FILE:web}}).client()).toEqual({id:'web-id.apps.googleusercontent.com',secret:'web-secret'});
 expect(new GoogleOAuth({env:{GOOGLE_OAUTH_CLIENT_FILE:desktop}}).client()).toEqual({id:'desk-id.apps.googleusercontent.com',secret:'desk-secret'});
 expect(new GoogleOAuth({env:{GOOGLE_OAUTH_CLIENT_FILE:join(dir,'missing.json')}}).client()).toBeUndefined();
 // 环境变量优先于文件。
 expect(new GoogleOAuth({env:{GOOGLE_OAUTH_CLIENT_FILE:web,GOOGLE_OAUTH_CLIENT_ID:'env-id',GOOGLE_OAUTH_CLIENT_SECRET:'env-secret'}}).client()).toEqual({id:'env-id',secret:'env-secret'});
});

it('completes the code exchange, stores only the refresh token, and keeps the policy inside the granted scopes',async()=>{
 const t=fixture();
 const connection=await complete(t,['gmail.readonly']);
 expect(connection).toMatchObject({provider:'google',status:'connected',driverId:'google-oauth',custody:'vault',account:'me@example.com',oauthScopes:['gmail.readonly'],resources:['mailbox:me']});
 expect(connection.driver).toEqual({id:'google-oauth',label:'Google 授权（平台持有令牌）'});
 expect(connection.custodyLabel).toBe('平台凭据库');
 // 库里只有 refresh token；access token 不落盘。
 const stored=readdirSync(join(t.root,'vault'));
 expect(stored).toHaveLength(1);
 const raw=t.store.connection(connection.id)!;
 expect(t.gateway.detail(connection.id).auth).toMatchObject({scopes:['gmail.readonly'],custody:'vault'});
 expect(JSON.stringify(t.store.connection(connection.id))).not.toContain(access);
 expect(JSON.stringify(t.store.connection(connection.id))).not.toContain(token);
 // 只读能力进白名单；草稿/发信没有 scope 也没有授权，连白名单都进不去。
 const policy=t.gateway.policies().find(p=>p.connectionId===connection.id)!;
 expect(policy.allowedCapabilityIds).toContain('google.mailbox.threads');
 expect(policy.allowedCapabilityIds).toContain('google.mailbox.message');
 expect(policy.allowedCapabilityIds).toContain('google.mailbox.attachment');
 expect(policy.allowedCapabilityIds).not.toContain('google.mailbox.draft');
 expect(()=>t.gateway.setPolicy({connectionId:connection.id,capabilities:['google.mailbox.threads','google.mailbox.draft']},'owner')).toThrow(/INVALID_CAPABILITY/);
 expect(raw.oauthScopes).toEqual(['gmail.readonly']);
});

it('a compose-scoped connection can open drafts but never send, and drafts need a per-call approval',async()=>{
 const t=fixture();
 const connection=await complete(t,['gmail.readonly','gmail.compose']);
 t.gateway.setPolicy({connectionId:connection.id,capabilities:['google.mailbox.threads','google.mailbox.message','google.mailbox.draft']},'owner');
 const context={sessionId:'s1',turnId:'t1'};
 const write={connectionId:connection.id,capabilityId:'google.mailbox.draft',resource:'mailbox:me',input:{to:'a@example.com',subject:'周报',body:'正文'}};
 await expect(t.gateway.invoke(context,write)).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 expect(t.calls.some(c=>c.url.endsWith('/drafts'))).toBe(false);
 const approve=vi.fn(async()=>true);
 const result=await t.gateway.invoke({...context,approve},write);
 expect(result.result).toMatchObject({id:'draft-1'});
 const draftCall=t.calls.find(c=>c.url.endsWith('/drafts'))!;
 expect(draftCall.method).toBe('POST');
 const raw=JSON.parse(draftCall.body).message.raw as string;
 expect(Buffer.from(raw,'base64url').toString('utf8')).toContain('To: a@example.com');
 expect(draftCall.auth).toBe('Bearer '+access);
 // 没有 gmail.send scope：发信能力根本不属于这条连接。
 await expect(t.gateway.invoke({...context,approve},{...write,capabilityId:'google.mailbox.send'})).rejects.toMatchObject({code:'UNKNOWN_CAPABILITY'});
 expect(t.calls.some(c=>c.url.endsWith('/messages/send'))).toBe(false);
});

it('sending needs the gmail.send scope, an explicit policy opt-in, and a per-call approval with consequence text',async()=>{
 const t=fixture();
 t.setTokenReplies([{access_token:access,expires_in:3600,refresh_token:token,scope:['readonly','compose','send'].map(s=>`https://www.googleapis.com/auth/gmail.${s}`).join(' ')}]);
 const connection=await complete(t,['gmail.readonly','gmail.send']);
 expect(connection.oauthScopes).toEqual(['gmail.readonly','gmail.send']);
 t.gateway.setPolicy({connectionId:connection.id,capabilities:['google.mailbox.threads','google.mailbox.send']},'owner');
 const send={connectionId:connection.id,capabilityId:'google.mailbox.send',resource:'mailbox:me',input:{to:'b@example.com',subject:'开工',body:'正文'}};
 await expect(t.gateway.invoke({sessionId:'s1',turnId:'t1'},send)).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 const approve=vi.fn(async request=>{expect(request.params.consequence).toContain('以你的身份发出邮件');return true;});
 expect((await t.gateway.invoke({sessionId:'s1',turnId:'t1',approve},send)).result).toMatchObject({id:'msg-1'});
 expect(t.calls.find(c=>c.url.endsWith('/messages/send'))!.method).toBe('POST');
});

it('revokes the refresh token on disconnect and leaves no credential behind',async()=>{
 const t=fixture();
 const connection=await complete(t,['gmail.readonly']);
 t.gateway.disconnect(connection.id,'owner');
 expect(t.gateway.connections().find(c=>c.id===connection.id)?.status).toBe('disconnected');
 expect(readdirSync(join(t.root,'vault'))).toEqual([]);
 await vi.waitFor(()=>expect(t.calls.some(c=>c.url==='https://oauth2.googleapis.com/revoke'&&c.body.includes(encodeURIComponent(token)))).toBe(true));
});

it('a revoked refresh token fails the call and flips the connection to needs_reauth',async()=>{
 const t=fixture();
 const connection=await complete(t,['gmail.readonly']);
 // 换一条会拒绝刷新的连接：invalid_grant 必须当成需要重新授权，而不是临时失败。
 t.failRefresh();
 t.oauth.forget(t.store.connection(connection.id)!.credentialRef!);
 const executionId=await t.gateway.invoke({sessionId:'s1',turnId:'t1'},{connectionId:connection.id,capabilityId:'google.mailbox.threads',resource:'mailbox:me',input:{maxResults:1}}).then(v=>v, e=>e);
 expect(executionId.code).toBe('AUTH_FAILED');
 expect(t.gateway.connections().find(c=>c.id===connection.id)?.status).toBe('needs_reauth');
 expect(t.gateway.policies().find(p=>p.connectionId===connection.id)!.allowedCapabilityIds).toContain('google.mailbox.threads');
});

it('needs_reauth 的凭据失效不再伪装成 POLICY_DENIED：给出可操作提示并写入执行/审计记录',async()=>{
 const t=fixture(),connection=await complete(t,['gmail.readonly']);
 t.failRefresh();t.oauth.forget(t.store.connection(connection.id)!.credentialRef!);
 const notices:{code?:string;text:string}[]=[];
 const context={sessionId:'s1',turnId:'t1',notify:(n:{code?:string;text:string})=>notices.push(n)};
 const first=await t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.threads',resource:'mailbox:me',input:{maxResults:1}}).then(v=>v,e=>e);
 expect(first.code).toBe('AUTH_FAILED');
 expect(first.message).toContain('invalid_grant');
 const view=t.gateway.connections().find(c=>c.id===connection.id)!;
 expect(view).toMatchObject({status:'needs_reauth'});
 expect(view.statusReason).toContain('invalid_grant');
 expect(t.gateway.detail(connection.id).connection.statusReason).toContain('invalid_grant');
 // 搜索结果保留重新授权提示，不会让模型以为连接消失后去撞权限错误。
 const search=await t.gateway.dispatch({sessionId:'s1',turnId:'t2'},{tool:'capability_search',params:{query:'gmail'}});
 expect(search).toMatchObject({ok:true,result:expect.arrayContaining([expect.objectContaining({capability:'connection.needs_reauth',connectionId:connection.id,needsReauth:true,action:expect.stringContaining('重新授权')})])});
 expect(()=>t.gateway.describe({sessionId:'s1',turnId:'t2'},'google.mailbox.threads')).toThrow(/CONNECTION_NEEDS_REAUTH/);
 const denied=await t.gateway.dispatch({sessionId:'s1',turnId:'t2'}, {tool:'capability_invoke',params:{connectionId:connection.id,capabilityId:'google.mailbox.threads',resource:'mailbox:me',input:{maxResults:1}}});
 expect(denied).toMatchObject({ok:false,code:'CONNECTION_NEEDS_REAUTH'});
 if(!denied.ok){expect(denied.text).toContain('重新授权');expect(denied.text).toContain('不是能力权限不足');expect(denied.text).toContain('设置');}
 // 失败原因同时进入执行记录、审计与宿主会话流通知。
 const executions=t.store.list<Record<string,unknown>>('executions');
 expect(executions.find(e=>e.error==='AUTH_FAILED')).toMatchObject({state:'failed',error:'AUTH_FAILED',errorDetail:expect.stringContaining('invalid_grant')});
 expect(t.gateway.audits().find(a=>a.event==='invoke'&&a.outcome==='failed')).toMatchObject({code:'AUTH_FAILED',detail:expect.stringContaining('invalid_grant')});
 expect(t.gateway.audits().some(a=>a.event==='connection.needs_reauth'&&a.code==='AUTH_FAILED')).toBe(true);
 expect(notices.some(n=>n.code==='AUTH_FAILED'&&n.text.includes('重新授权')&&n.text.includes('invalid_grant'))).toBe(true);
 expect(JSON.stringify(notices)).not.toContain(token);
});

it('人工审批隔天仍可批准，旧限时参数无效，执行超时只在批准后启动一次',async()=>{
 const t=fixture(),connection=await complete(t,['gmail.readonly','gmail.compose']);
 t.gateway.setPolicy({connectionId:connection.id,capabilities:['google.mailbox.threads','google.mailbox.message','google.mailbox.draft']},'owner');
 const params={connectionId:connection.id,capabilityId:'google.mailbox.draft',resource:'mailbox:me',input:{to:'a@example.com',subject:'周报',body:'正文'}};
 let decide!:(ok:boolean)=>void;
 const decision=new Promise<boolean>(resolve=>{decide=resolve;});
 const context={sessionId:'s1',turnId:'t1',approvalTimeoutMs:25,approve:()=>decision};
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 const timeout=vi.spyOn(AbortSignal,'timeout');
 try {
  const result=t.gateway.dispatch(context,{tool:'capability_invoke',params});
  await vi.advanceTimersByTimeAsync(24*3600_000);
  expect(t.store.list('approval_requests')).toMatchObject([{state:'pending'}]);
  expect(timeout).not.toHaveBeenCalled();
  expect(t.calls.filter(c=>c.url.endsWith('/drafts'))).toHaveLength(0);
  decide(true);
  expect(await result).toMatchObject({ok:true});
  expect(timeout).toHaveBeenCalledWith(CATALOG.find(c=>c.id===params.capabilityId)!.timeoutMs);
  expect(t.calls.filter(c=>c.url.endsWith('/drafts'))).toHaveLength(1);
  expect(t.store.list('approval_requests')).toMatchObject([{state:'approved'}]);
 } finally {timeout.mockRestore();vi.useRealTimers();}
});

it('the delegated CLI connection cannot reach the OAuth-only capabilities',async()=>{
 // 目录里的邮件正文/附件/草稿/发信只属于 google-oauth 驱动；gwscli 连接即便有同名能力也不能执行。
 const oauthOnly=CATALOG.filter(c=>c.provider==='google'&&c.drivers?.includes('google-oauth'));
 expect(oauthOnly.map(c=>c.id)).toEqual(expect.arrayContaining(['google.mailbox.message','google.mailbox.attachment','google.mailbox.draft','google.mailbox.send']));
 expect(oauthOnly.every(c=>c.transport==='oauth'&&c.scopes&&c.scopes.length>0)).toBe(true);
 expect(CATALOG.find(c=>c.id==='google.mailbox.send')!.scopes).toEqual(['gmail.send']);
 const t=fixture();
 expect(t.gateway.policies()).toEqual([]);
});

it('re-authorizing an existing connection keeps its id, swaps the credential, and never widens the policy',async()=>{
 const t=fixture();
 const connection=await complete(t,['gmail.readonly']);
 const oldRef=t.store.connection(connection.id)!.credentialRef!;
 t.gateway.setPolicy({connectionId:connection.id,capabilities:['google.mailbox.threads','google.mailbox.message','google.mailbox.attachment']},'owner');
 // 第二次授权拿到更宽的 scope：只补上凭据，白名单保持原样（快照语义）。
 t.setTokenReplies([{access_token:access,expires_in:3600,refresh_token:'1//second-refresh-do-not-log',scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose'}]);
 const start=t.gateway.startGoogleAuthorization({redirectUri:'https://example.test/cb',scopes:['gmail.readonly','gmail.compose']});
 const state=new URL(start.url).searchParams.get('state')!;
 const again=await t.gateway.completeGoogleAuthorization({code:'auth-code',state,connectionId:connection.id},'owner');
 expect(again).toMatchObject({id:connection.id,status:'connected',revision:2,oauthScopes:['gmail.readonly','gmail.compose']});
 expect((again as {credentialRef?:string}).credentialRef).toBeUndefined();
 expect(JSON.stringify(t.gateway.detail(connection.id))).not.toContain('credentialRef');
 const stored=t.store.connection(connection.id)!;
 expect(stored.credentialRef).not.toBe(oldRef);
 expect(readdirSync(join(t.root,'vault'))).toHaveLength(1);
 expect(t.gateway.policies().find(p=>p.connectionId===connection.id)!.allowedCapabilityIds).toEqual(['google.mailbox.threads','google.mailbox.message','google.mailbox.attachment']);
 // 重新授权也可以只把 id 交给 start：回调是服务端处理的，id 必须随 state 回来。
 t.setTokenReplies([{access_token:access,expires_in:3600,refresh_token:'1//third-refresh-do-not-log',scope:'https://www.googleapis.com/auth/gmail.readonly'}]);
 const viaState=t.gateway.startGoogleAuthorization({redirectUri:'https://example.test/cb',scopes:['gmail.readonly'],connectionId:connection.id});
 const state2=new URL(viaState.url).searchParams.get('state')!;
 const third=await t.gateway.completeGoogleAuthorization({code:'auth-code',state:state2},'owner');
 expect(third).toMatchObject({id:connection.id,status:'connected',revision:3});
 expect(()=>t.gateway.startGoogleAuthorization({redirectUri:'https://example.test/cb',scopes:['gmail.readonly'],connectionId:'conn-missing'})).toThrow(/UNKNOWN_CONNECTION/);
 // 不是 OAuth 连接的 id 不能被这样覆盖。
 await expect((async()=>{const s2=t.gateway.startGoogleAuthorization({redirectUri:'https://example.test/cb',scopes:['gmail.readonly']});const st=new URL(s2.url).searchParams.get('state')!;return t.gateway.completeGoogleAuthorization({code:'c',state:st,connectionId:'conn-missing'},'owner');})()).rejects.toMatchObject({code:'UNKNOWN_CONNECTION'});
});

it('message search uses the existing readonly capability and preserves default thread search',async()=>{
 const t=fixture();
 t.fetcher.mockImplementationOnce(async(input:unknown)=>{
   expect(String(input)).toContain('/messages?');
   expect(new URL(String(input)).searchParams.get('q')).toBe('newer_than:1d');
   return new Response(JSON.stringify({messages:[{id:'m1'}],nextPageToken:'more'}),{status:200});
 });
 const result=await t.oauth.run('google.mailbox.threads',access,'mailbox:me',{view:'messages',query:'newer_than:1d',maxResults:25});
 expect(result).toEqual({messages:[{id:'m1'}],nextPageToken:'more'});
 t.fetcher.mockImplementationOnce(async(input:unknown)=>{
   const params=new URL(String(input)).searchParams;
   expect(params.get('pageToken')).toBe('next+page&maxResults=500');
   expect(params.get('maxResults')).toBe('25');
   return new Response(JSON.stringify({messages:[]}));
 });
 await t.oauth.run('google.mailbox.threads',access,'mailbox:me',{view:'messages',pageToken:'next+page&maxResults=500',maxResults:25});
 await t.oauth.run('google.mailbox.threads',access,'mailbox:me',{query:'newer_than:1d'});
 expect(t.calls.at(-1)?.url).toContain('/threads?');
});

it('downloads a Gmail attachment with gmail.readonly, stages decoded bytes to a 0600 file, and sanitizes filenames',async()=>{
 const t=fixture();
 const connection=await complete(t,['gmail.readonly']);
 const pdf=Buffer.from('%PDF-1.4\n2026年示例报告内容\n','utf8');
 t.setAttachmentHandler(()=>new Response(JSON.stringify({size:pdf.byteLength,data:pdf.toString('base64url')}),{status:200,headers:{'content-type':'application/json'}}));
 const invoked=await t.gateway.invoke({sessionId:'s1',turnId:'t1'},{
  connectionId:connection.id,
  capabilityId:'google.mailbox.attachment',
  resource:'mailbox:me',
  input:{messageId:'msg_123',attachmentId:'ANGjdJ8_att-01',filename:'../../unsafe/2026示例报告.PDF'},
 });
 expect(invoked.untrusted).toBe(true);
 const result=invoked.result as {messageId:string;attachmentId:string;filename:string;path:string;size:number;sha256:string;encoding:string};
 expect(result).toMatchObject({
  messageId:'msg_123',
  attachmentId:'ANGjdJ8_att-01',
  filename:'2026示例报告.PDF',
  size:pdf.byteLength,
  sha256:createHash('sha256').update(pdf).digest('hex'),
  encoding:'file',
 });
 expect(dirname(result.path)).toBe(t.attachmentDir);
 expect(result.path.endsWith('.pdf')).toBe(true);
 expect(readFileSync(result.path)).toEqual(pdf);
 expect(statSync(result.path).mode&0o777).toBe(0o600);
 const call=t.calls.find(c=>c.url.includes('/messages/msg_123/attachments/ANGjdJ8_att-01'))!;
 expect(call.method).toBe('GET');
 expect(call.auth).toBe('Bearer '+access);
});

it('enforces total attachment ceiling, rejects invalid identifiers, and leaves no partial file behind',async()=>{
 expect(DEFAULT_MAX_ATTACHMENT_BYTES).toBe(50*1024*1024);
 expect(DEFAULT_MAX_TOTAL_ATTACHMENT_BYTES).toBe(500*1024*1024);
 const t=fixture({maxAttachmentBytes:32,maxTotalAttachmentBytes:64});
 const connection=await complete(t,['gmail.readonly']);
 const context={sessionId:'s1',turnId:'t1'};
 // 超过总大小硬上限（64 字节）：拒绝且不留暂存文件。
 const tooBig=Buffer.alloc(65,0x61);
 t.setAttachmentHandler(()=>new Response(JSON.stringify({size:tooBig.byteLength,data:tooBig.toString('base64url')}),{status:200,headers:{'content-type':'application/json'}}));
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msg1',attachmentId:'att1'}})).rejects.toMatchObject({code:'RESULT_TOO_LARGE'});
 // Content-Length 超过总上限：直接拒绝。
 t.setAttachmentHandler(()=>new Response('x',{status:200,headers:{'content-length':String(1024*1024)}}));
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msg1',attachmentId:'att1'}})).rejects.toMatchObject({code:'RESULT_TOO_LARGE'});
 // 上游返回非法的 base64 数据或 404。
 t.setAttachmentHandler(()=>new Response(JSON.stringify({size:4,data:'***not-base64***'}),{status:200,headers:{'content-type':'application/json'}}));
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msg1',attachmentId:'att1'}})).rejects.toMatchObject({code:'INVALID_UPSTREAM'});
 t.setAttachmentHandler(()=>new Response(JSON.stringify({error:{code:404}}),{status:404,headers:{'content-type':'application/json'}}));
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msg1',attachmentId:'att1'}})).rejects.toMatchObject({code:'NOT_FOUND'});
 // 路径穿越与非法分片参数在校验阶段拦截。
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'../evil',attachmentId:'att1'}})).rejects.toMatchObject({code:'INVALID_INPUT'});
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msg1',attachmentId:'a/b'}})).rejects.toMatchObject({code:'INVALID_INPUT'});
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msg1',attachmentId:'att1',chunkSize:33}})).rejects.toMatchObject({code:'INVALID_INPUT'});
 expect(readdirSync(t.attachmentDir)).toEqual([]);
});

it('automatically splits attachments larger than maxAttachmentBytes and serves subsequent chunks from cache without re-fetching',async()=>{
 const t=fixture({maxAttachmentBytes:32,maxTotalAttachmentBytes:256});
 const connection=await complete(t,['gmail.readonly']);
 const context={sessionId:'s1',turnId:'t1'};
 // 80 字节 > 32 字节单片上限：按 32 + 32 + 16 自动拆成 3 片；并且模拟按极小块（3 字节）流式到达且 data 在 size 前。
 const original=Buffer.from(Array.from({length:80},(_,i)=>(i*7+13)%256));
 const jsonBody=`{"data":"${original.toString('base64url')}","size":${original.byteLength}}`;
 let upstreamHits=0;
 t.setAttachmentHandler(()=>{
  upstreamHits++;
  const stream=new ReadableStream<Uint8Array>({
   start(controller){
    const raw=Buffer.from(jsonBody,'utf8');
    for(let i=0;i<raw.byteLength;i+=3)controller.enqueue(raw.subarray(i,i+3));
    controller.close();
   },
  });
  return new Response(stream,{status:200,headers:{'content-type':'application/json'}});
 });

 const p0=(await t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msgBig',attachmentId:'attBig',filename:'2026示例报告.pdf'}})).result as Record<string,unknown>;
 expect(p0).toMatchObject({
  messageId:'msgBig',
  attachmentId:'attBig',
  filename:'2026示例报告.pdf',
  size:32,
  totalSize:80,
  offset:0,
  chunkSize:32,
  nextOffset:32,
  remainingBytes:48,
  partIndex:0,
  totalParts:3,
  complete:false,
  resumable:true,
  totalSha256:createHash('sha256').update(original).digest('hex'),
 });
 expect(upstreamHits).toBe(1);
 const downloadId=String(p0['downloadId']);
 // 不允许拿着别的附件的 downloadId 跨附件读取。
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msgOther',attachmentId:'attOther',downloadId,offset:0}})).rejects.toMatchObject({code:'INVALID_INPUT'});

 const p1=(await t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msgBig',attachmentId:'attBig',downloadId,offset:32}})).result as Record<string,unknown>;
 expect(p1).toMatchObject({size:32,offset:32,nextOffset:64,remainingBytes:16,partIndex:1,totalParts:3,complete:false});
 const p2=(await t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msgBig',attachmentId:'attBig',downloadId,offset:64}})).result as Record<string,unknown>;
 expect(p2).toMatchObject({size:16,offset:64,nextOffset:null,remainingBytes:0,partIndex:2,totalParts:3,complete:true});
 // 后续分片直接从本地暂存源切片，不重复拉取 Gmail 上游。
 expect(upstreamHits).toBe(1);
 // 拼接 3 个分片与原文件逐字节一致。
 const reassembled=Buffer.concat([
  readFileSync(String(p0['path'])),
  readFileSync(String(p1['path'])),
  readFileSync(String(p2['path'])),
 ]);
 expect(reassembled).toEqual(original);
});

it('resumes interrupted attachment downloads from checkpoint for both JSON streams and Range-capable binary streams',async()=>{
 const t=fixture({maxAttachmentBytes:128,maxTotalAttachmentBytes:256});
 const connection=await complete(t,['gmail.readonly']);
 const context={sessionId:'s1',turnId:'t1'};

 // 场景 A：Gmail JSON 流在中途断开，保留已解码前缀并在重试时平滑续传。
 const payloadA=Buffer.from('PDF-HEADER-'+'0123456789abcdef'.repeat(5),'utf8');
 const fullJson=Buffer.from(JSON.stringify({size:payloadA.byteLength,data:payloadA.toString('base64url')}),'utf8');
 let attemptA=0;
 t.setAttachmentHandler(()=>{
  attemptA++;
  if(attemptA===1){
   let sent=false;
   const stream=new ReadableStream<Uint8Array>({
    pull(controller){
     if(!sent){sent=true;controller.enqueue(fullJson.subarray(0,60));}
     else controller.error(new Error('ECONNRESET'));
    },
   });
   return new Response(stream,{status:200,headers:{'content-type':'application/json'}});
  }
  return new Response(fullJson,{status:200,headers:{'content-type':'application/json'}});
 });
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msgResumeJson',attachmentId:'attA',filename:'a.pdf'}})).rejects.toMatchObject({code:'UPSTREAM_UNAVAILABLE'});
 // 断点检查点与已落盘前缀保留在暂存目录中。
 const metaFileA=readdirSync(t.attachmentDir).find(f=>f.endsWith('.meta.json'))!;
 expect(metaFileA).toBeTruthy();
 expect(JSON.parse(readFileSync(join(t.attachmentDir,metaFileA),'utf8')).downloadedBytes).toBeGreaterThan(0);
 const resumedA=(await t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msgResumeJson',attachmentId:'attA',filename:'a.pdf'}})).result as {path:string;size:number;sha256:string;complete:boolean};
 expect(resumedA).toMatchObject({size:payloadA.byteLength,sha256:createHash('sha256').update(payloadA).digest('hex'),complete:true});
 expect(readFileSync(resumedA.path)).toEqual(payloadA);

 // 场景 B：支持 Range 的二进制流在中途断开，重试自动带 Range: bytes=<offset>- 走 206 断点续传。
 const payloadB=Buffer.from(Array.from({length:100},(_,i)=>(i*11+3)%256));
 const seenRanges:Array<string|null>=[];
 let attemptB=0;
 t.setAttachmentHandler((_url,init)=>{
  attemptB++;
  const h=init.headers as Record<string,string>|undefined;
  seenRanges.push(h?.['range']??null);
  if(attemptB===1){
   let sent=false;
   const stream=new ReadableStream<Uint8Array>({
    pull(controller){
     if(!sent){sent=true;controller.enqueue(payloadB.subarray(0,40));}
     else controller.error(new Error('network drop'));
    },
   });
   return new Response(stream,{status:200,headers:{'content-type':'application/pdf','accept-ranges':'bytes','content-length':String(payloadB.byteLength)}});
  }
  expect(h?.['range']).toBe('bytes=40-');
  return new Response(payloadB.subarray(40),{status:206,headers:{'content-type':'application/pdf','accept-ranges':'bytes','content-range':`bytes 40-99/${payloadB.byteLength}`}});
 });
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msgResumeBin',attachmentId:'attB',filename:'b.pdf'}})).rejects.toMatchObject({code:'UPSTREAM_UNAVAILABLE'});
 const resumedB=(await t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msgResumeBin',attachmentId:'attB',filename:'b.pdf'}})).result as {path:string;size:number;sha256:string;complete:boolean};
 expect(seenRanges).toEqual([null,'bytes=40-']);
 expect(resumedB).toMatchObject({size:payloadB.byteLength,sha256:createHash('sha256').update(payloadB).digest('hex'),complete:true});
 expect(readFileSync(resumedB.path)).toEqual(payloadB);
});

it('existing gmail.readonly policy snapshot keeps attachment blocked until setPolicy enables it without re-oauth, and mid-flight revoke cleans up the staged file',async()=>{
 let now=Date.parse('2026-12-21T08:00:00Z');
 const t=fixture({attachmentTtlMs:60_000,now:()=>now});
 const connection=await complete(t,['gmail.readonly']);
 const context={sessionId:'s1',turnId:'t1'};
 // 模拟升级前旧快照：没有 google.mailbox.attachment。
 const existing=t.store.policy(connection.id)!;
 t.store.put('connection_policies',{...existing,allowedCapabilityIds:['google.mailbox.threads','google.mailbox.message'],catalogVersion:4});
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msg1',attachmentId:'att1'}})).rejects.toMatchObject({code:'POLICY_DENIED'});
 // 复用现有 gmail.readonly 授权，无需重新 OAuth，仅更新策略即可开启附件读取。
 t.gateway.setPolicy({connectionId:connection.id,capabilities:['google.mailbox.threads','google.mailbox.message','google.mailbox.attachment']},'owner');
 const first=await t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msg1',attachmentId:'att1',filename:'report.pdf'}});
 const firstPath=(first.result as {path:string}).path;
 // 过期的暂存文件在下次下载时自动清理。
 utimesSync(firstPath,new Date(now-120_000),new Date(now-120_000));
 const second=await t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msg1',attachmentId:'att2'}});
 const secondPath=(second.result as {path:string}).path;
 expect(readdirSync(t.attachmentDir)).toEqual([secondPath.split('/').pop()]);
 // 下载途中连接被断开：返回 CONNECTION_DISCONNECTED 且刚刚写盘的暂存文件被立刻删除。
 t.setAttachmentHandler(()=>{
  t.gateway.disconnect(connection.id,'owner');
  const bytes=Buffer.from('secret-attachment');
  return new Response(JSON.stringify({size:bytes.byteLength,data:bytes.toString('base64url')}),{status:200,headers:{'content-type':'application/json'}});
 });
 await expect(t.gateway.invoke(context,{connectionId:connection.id,capabilityId:'google.mailbox.attachment',resource:'mailbox:me',input:{messageId:'msg1',attachmentId:'att3'}})).rejects.toMatchObject({code:'CONNECTION_DISCONNECTED'});
 expect(readdirSync(t.attachmentDir)).toEqual([secondPath.split('/').pop()]);
});

it('邮件日报进程可读大正文，普通会话和超限邮件仍受限，拒绝时保留错误码',async()=>{
 const t=fixture(),connection=await complete(t,['gmail.readonly']);
 const digest={sessionId:'platform:mail-digest',turnId:'test'};
 const request={connectionId:connection.id,capabilityId:'google.mailbox.message',resource:'mailbox:me',input:{format:'full',messageId:'large'}};
 const mail={id:'large',payload:{body:{data:'a'.repeat(1024*1024)}}};
 vi.spyOn(t.oauth,'run').mockResolvedValue(mail);
 await expect(t.gateway.invoke(digest,request)).resolves.toMatchObject({result:mail});
 await expect(t.gateway.invoke({...digest,sessionId:'s1'},request)).rejects.toMatchObject({code:'RESULT_TOO_LARGE'});
 await expect(t.gateway.invoke(digest,{...request,input:{...request.input,format:'metadata'}})).rejects.toMatchObject({code:'RESULT_TOO_LARGE'});
 mail.payload.body.data='b'.repeat(4*1024*1024);
 await expect(t.gateway.invoke(digest,request)).rejects.toMatchObject({code:'RESULT_TOO_LARGE'});
});


it('问答邮件搜索、正文与附件免审批，报告新增另行授权，回合失效拦截读取',async()=>{
 const t=fixture(),connection=await complete(t,['gmail.readonly','gmail.compose']);
 t.gateway.setPolicy({connectionId:connection.id,capabilities:['google.mailbox.threads','google.mailbox.message','google.mailbox.attachment','google.mailbox.draft']},'owner');
 const registry=new LocalDataRegistry(()=>true),save=vi.fn(()=>({id:'report-1'}));
 registry.register({app:'sample-book',name:'reports',title:'示例报告',sensitive:true,fields:['id','person'],rows:()=>[],writes:{create:{fields:['person'],run:save}}});
 let active=true;
 const approve=vi.fn(async()=>true);
 const context={sessionId:'chat-mail',turnId:'turn-1',localData:{registry,readOnly:false,localOnly:true,active:()=>active},mailboxReadOnly:{active:()=>active},approve};
 const call=(tool:string,params:object)=>t.gateway.dispatch(context,{tool:'capability_'+tool,params});
 const found=await call('search',{});
 expect(found).toMatchObject({ok:true,result:expect.arrayContaining([{connectionId:connection.id,account:connection.account,label:connection.label,capability:'google.mailbox.message',title:'读取单封邮件',risk:'read',resources:['mailbox:me']}])});
 expect(JSON.stringify(found)).not.toContain('google.mailbox.draft');
 expect(await call('describe',{capabilityId:'google.mailbox.attachment'})).toMatchObject({ok:true});
 for(const [capabilityId,input] of [
  ['google.mailbox.threads',{query:'体检'}],['google.mailbox.message',{messageId:'m1'}],
  ['google.mailbox.attachment',{messageId:'m1',attachmentId:'a1',filename:'report.pdf'}]
 ] as const){
  const params={connectionId:connection.id,capabilityId,resource:'mailbox:me',input};
  expect(await call('invoke',params)).toMatchObject({ok:true});
  expect(approve).not.toHaveBeenCalled();
 }
 expect(t.store.list('approval_requests')).toEqual([]);
 expect(t.gateway.audits().filter(a=>a.event==='invoke'&&a.outcome==='succeeded')).toHaveLength(3);
 const report={connectionId:'local',capabilityId:'local.sample-book.reports',resource:'sample-book',input:{op:'create',data:{person:'测试成员'}}};
 approve.mockResolvedValueOnce(false);
 expect(await call('invoke',report)).toMatchObject({ok:false,code:'APPROVAL_DENIED'});
 expect(save).not.toHaveBeenCalled();
 expect(await call('invoke',report)).toMatchObject({ok:true});
 expect(save).toHaveBeenCalledTimes(1);
 const draft={connectionId:connection.id,capabilityId:'google.mailbox.draft',resource:'mailbox:me',input:{}};
 expect(await call('invoke',draft)).toMatchObject({ok:false,code:'POLICY_DENIED'});
 await expect(t.gateway.invoke(context,draft)).rejects.toMatchObject({code:'POLICY_DENIED'});
 expect(approve).toHaveBeenCalledTimes(2);
 // 上游读取期间回合失效，不能回传正文，也不能再发起下一次读取。
 const message={...draft,capabilityId:'google.mailbox.message',input:{messageId:'m1'}};
 const run=vi.spyOn(t.oauth,'run').mockImplementationOnce(async()=>{active=false;return {id:'m1'};});
 expect(await call('invoke',message)).toMatchObject({ok:false,code:'POLICY_DENIED'});
 expect(await call('invoke',message)).toMatchObject({ok:false,code:'POLICY_DENIED'});
 expect(run).toHaveBeenCalledTimes(1);
});
