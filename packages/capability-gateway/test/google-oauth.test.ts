/**
 * P1：平台自持 Google OAuth 驱动。全部用假 fetch，不打真实 Google：
 * 关心的是 scope 分级、能力白名单、审批与撤销这几条边界，不是网络。
 */
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CapabilityGateway,GatewayStore,FileVault,GoogleOAuth,CATALOG,type GoogleScope} from '../src/index.js';
const roots:string[]=[],stores:GatewayStore[]=[];
afterEach(()=>{for(const s of stores.splice(0))s.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
const token='1//refresh-token-do-not-log',access='ya29.access-do-not-log';

interface Call {url:string;method:string;body:string;auth:string}
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'google-oauth-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const calls:Call[]=[];
 let tokenReplies:Array<Record<string,unknown>|(()=>Response)>=[];let refreshInvalid=false;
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
  if(/\/messages\/[A-Za-z0-9_-]+\?format=/.test(url))return json({id:url.split('/messages/')[1]!.split('?')[0],payload:{}});
  if(url.endsWith('/drafts'))return json({id:'draft-1'});
  if(url.endsWith('/messages/send'))return json({id:'msg-1',labelIds:['SENT']});
  return json({error:'unexpected'},404);
 });
 const oauth=new GoogleOAuth({fetcher:fetcher as unknown as typeof fetch,client:{id:'client-id.apps.googleusercontent.com',secret:'client-secret'},env:{}});
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),undefined,undefined,undefined,undefined,undefined,undefined,oauth);
 return {root,store,calls,gateway,fetcher,oauth,setTokenReplies:(r:typeof tokenReplies)=>{tokenReplies=r;},failRefresh:()=>{refreshInvalid=true;}};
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

it('the delegated CLI connection cannot reach the OAuth-only capabilities',async()=>{
 // 目录里的邮件正文/草稿/发信只属于 google-oauth 驱动；gwscli 连接即便有同名能力也不能执行。
 const oauthOnly=CATALOG.filter(c=>c.provider==='google'&&c.drivers?.includes('google-oauth'));
 expect(oauthOnly.map(c=>c.id)).toEqual(expect.arrayContaining(['google.mailbox.message','google.mailbox.draft','google.mailbox.send']));
 expect(oauthOnly.every(c=>c.transport==='oauth'&&c.scopes&&c.scopes.length>0)).toBe(true);
 expect(CATALOG.find(c=>c.id==='google.mailbox.send')!.scopes).toEqual(['gmail.send']);
 const t=fixture();
 expect(t.gateway.policies()).toEqual([]);
});

it('re-authorizing an existing connection keeps its id, swaps the credential, and never widens the policy',async()=>{
 const t=fixture();
 const connection=await complete(t,['gmail.readonly']);
 const oldRef=t.store.connection(connection.id)!.credentialRef!;
 t.gateway.setPolicy({connectionId:connection.id,capabilities:['google.mailbox.threads','google.mailbox.message']},'owner');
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
 expect(t.gateway.policies().find(p=>p.connectionId===connection.id)!.allowedCapabilityIds).toEqual(['google.mailbox.threads','google.mailbox.message']);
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
