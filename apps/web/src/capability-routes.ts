import type {Hono,Context} from 'hono';
import {CapabilityGateway,GatewayError} from '@pi-agent/capability-gateway';
import type {RuntimeSessionManager} from '@pi-agent/runtime-sessions';
import {defaultPermissionMode,readOnlyPermissionMode} from '@pi-agent/runtime-sessions';
export function mountCapabilityRoutes(app:Hono,gateway:()=>CapabilityGateway,runtime:RuntimeSessionManager|undefined,legacy:()=>unknown[],access:(c:Context,write:boolean)=>boolean=()=>true){
 const actor='platform-owner';
 const run=async(c:Context,work:()=>unknown|Promise<unknown>)=>{c.header('Cache-Control','private, no-store');if(!access(c,c.req.method!=='GET'))return c.json({ok:false,error:'当前入口未授权管理外部连接'},403);try{return c.json(await work() as never);}catch(e){return c.json({ok:false,code:e instanceof GatewayError?e.code:'INTERNAL_ERROR',error:e instanceof GatewayError?e.code:'外部连接服务暂不可用'},e instanceof GatewayError?400:500);}};
 app.get('/api/capabilities/connections',c=>run(c,async()=>{
  const fast=c.req.query('cli')==='0'||c.req.query('cli')==='cached';
  const snapshot=fast?gateway().cachedCliStatus():undefined;
  // 首屏快路径（?cli=0）只读本地库与已有 CLI 缓存，毫秒级返回；缓存未就绪或过期时在后台预热，由 /api/capabilities/cli 接棒。
  if(fast&&!snapshot!.fresh)void gateway().cliStatus({force:false}).catch(()=>{});
  return {
   connections:gateway().connections(),
   services:gateway().services(),
   connectors:gateway().services().map(s=>({id:s.id,name:s.name,installed:true})),
   policies:gateway().policies(),
   cli:fast?snapshot!.cli:await gateway().cliStatus(),
   ...(fast?{cliPending:!snapshot!.fresh}:{}),
   legacy:legacy(),
  };
 }));
 // 慢 CLI 探测（cf auth whoami 实测 10–12s）放后台：接口立即返回最近快照并标记 pending，由前端轮询接棒。
 app.get('/api/capabilities/cli',c=>run(c,async()=>{
  const g=gateway(),force=c.req.query('refresh')==='1';
  const snapshot=g.cachedCliStatus();
  if(!force&&snapshot.fresh)return {cli:snapshot.cli,pending:false};
  void g.cliStatus({force}).catch(()=>{});
  return {cli:snapshot.cli,pending:true};
 }));
 app.post('/api/capabilities/connections',c=>run(c,async()=>gateway().connect(await c.req.json(),actor)));
 app.post('/api/capabilities/connections/cli',c=>run(c,async()=>gateway().connectCli(await c.req.json(),actor)));
 app.post('/api/capabilities/connections/:id/refresh',c=>run(c,async()=>gateway().refreshCli(c.req.param('id'),actor)));
 // Google 授权（P1）：start 给出带 PKCE 的授权地址，回调里换 refresh token 再落库。
 // redirectUri 只接受本服务自己的回调路径，避免被当成开放跳板。
 // 本机的请求 URL 与用户看到的地址可能不同（隧道/反向代理不一定转发 Host），所以同源判定要收齐
 // 浏览器给的 Origin、转发头与 Host 三处；回调路径本身固定，不接受别的路径。
 const googleOrigins=(c:Context):Set<string>=>{
  const out=new Set<string>();
  const add=(value?:string)=>{if(!value)return;try{out.add(new URL(value).origin);}catch{}};
  add(new URL(c.req.url).origin);
  add(c.req.header('origin'));
  const proto=(c.req.header('x-forwarded-proto')??'https').split(',')[0]!.trim();
  for(const value of [c.req.header('x-forwarded-host'),c.req.header('host')]){
   const host=value?.split(',')[0]?.trim();if(host)add(`${proto}://${host}`);
  }
  return out;
 };
 const googleCallback=(c:Context)=>new URL('/api/capabilities/google/oauth/callback',c.req.header('origin')&&googleOrigins(c).has(c.req.header('origin')!)?new URL(c.req.header('origin')!).origin:new URL(c.req.url).origin).toString();
 app.post('/api/capabilities/connect/google/oauth/start',c=>run(c,async()=>{
  const raw=await c.req.json().catch(()=>({}));
  const redirectUri=typeof raw.redirectUri==='string'&&raw.redirectUri?raw.redirectUri:googleCallback(c);
  let parsed:URL;try{parsed=new URL(redirectUri);}catch{throw new GatewayError('INVALID_INPUT');}
  if(parsed.pathname!=='/api/capabilities/google/oauth/callback'||!googleOrigins(c).has(parsed.origin))throw new GatewayError('INVALID_INPUT');
  return gateway().startGoogleAuthorization({...raw,redirectUri});
 }));
 app.post('/api/capabilities/connect/google/oauth/complete',c=>run(c,async()=>gateway().completeGoogleAuthorization(await c.req.json(),actor)));
 // 浏览器从 Google 跳回来这里：成功与失败都回设置页，错误码放在查询串里，不落页面正文。
 app.get('/api/capabilities/google/oauth/callback',async c=>{
  c.header('Cache-Control','private, no-store');
  const code=c.req.query('code'),state=c.req.query('state'),error=c.req.query('error');
  const back=(query:string)=>c.redirect('/#/settings/connections?'+query,302);
  if(error||!code||!state){
   if(error)console.warn(`[google-oauth] consent returned error=${error}${c.req.query('error_description')?` detail=${c.req.query('error_description')}`:''}`);
   return back('google='+encodeURIComponent(error||'denied'));
  }
  try{await gateway().completeGoogleAuthorization({code,state},actor);return back('google=connected');}
  catch(e){
   const code=e instanceof GatewayError?e.code:'INTERNAL_ERROR';
   // 回调只能把错误码放查询串给页面，日志里必须留下同一份，否则线上失败无从定位。
   console.warn(`[google-oauth] callback failed code=${code}${e instanceof Error&&!('code' in e)?` detail=${e.message}`:''}`);
   return back('google='+encodeURIComponent(code));
  }
 });
 // 换连接方式：先建候选（pending，不可发现、不可执行），确认后原子切换。
 app.post('/api/capabilities/connections/:id/switch',c=>run(c,async()=>gateway().startSwitch({...await c.req.json(),connectionId:c.req.param('id')},actor)));
 app.post('/api/capabilities/connections/:id/switch/confirm',c=>run(c,async()=>gateway().confirmSwitch(await c.req.json(),actor)));
 app.get('/api/capabilities/connections/:id',c=>run(c,()=>gateway().detail(c.req.param('id'))));
 // 操作权限三态：只读默认开，写默认关，没开的能力对会话不可见。
 app.patch('/api/capabilities/connections/:id/policy',c=>run(c,async()=>gateway().setPolicy({...await c.req.json(),connectionId:c.req.param('id')},actor)));
 app.get('/api/capabilities/resources',c=>run(c,()=>{
  const cli=c.req.query('cli'),connectionId=c.req.query('connectionId');
  return gateway().availableResources(cli?{cli,...Object.fromEntries(['profile','region','kind'].flatMap(k=>{const v=c.req.query(k);return v===undefined?[]:[[k,v]];}))}:{connectionId});
 }));
 // 建连前用刚粘贴的 Key 列出它能看到的资源（目前只有 Bing 站点）；Key 走请求体，不进地址栏和日志。
 app.post('/api/capabilities/resources/preview',c=>run(c,async()=>gateway().previewResources(await c.req.json())));
 app.delete('/api/capabilities/connections/:id',c=>run(c,()=>{gateway().disconnect(c.req.param('id'),actor);return {ok:true};}));
 app.get('/api/capabilities/sessions',c=>run(c,()=>({sessions:(runtime?.store.allBindings()??[]).filter(b=>b.capabilityGateway&&!b.archived&&!b.evaluation&&!b.roomRef).map(b=>({id:b.platformSessionId,title:b.title}))})));
 app.get('/api/capabilities/catalog',c=>run(c,()=>({capabilities:gateway().catalog()})));
 // Availability is advisory UI data; invocation still enforces the gateway policy independently.
 app.get('/api/capabilities/availability',c=>run(c,()=>{
  const sessionId=c.req.query('sessionId');
  const binding=sessionId?runtime?.store.binding(sessionId):undefined;
  if(sessionId&&!binding)return {available:false,reason:'会话未接入平台连接，请新建会话使用',connections:[]};
  const kind=binding?.runtimeKind??c.req.query('runtimeKind');
  if(kind!=='codex'&&kind!=='pi')return {available:false,reason:'此运行时尚未接入平台连接，请选择 Codex 或 Pi',connections:[]};
  const permission=binding?.permissionMode??c.req.query('permissionMode')??defaultPermissionMode(kind);
  if(permission===readOnlyPermissionMode(kind)||permission==='plan')return {available:false,reason:'当前只读或计划模式未装配外部连接，请切换权限模式后使用',connections:[]};
  if(binding&&(!binding.capabilityGateway||binding.archived||binding.evaluation||binding.roomRef||binding.sourceMode!=='platform-managed'))return {available:false,reason:'此会话未启用平台连接，请新建会话使用',connections:[]};
  const visible=gateway().search({sessionId:binding?.platformSessionId??'connection-preview',turnId:'availability'});
  return {available:true,connections:gateway().connections().filter(x=>x.status==='connected').map(connection=>({
   ...connection,resources:connection.resources.filter(r=>visible.some(x=>x.connectionId===connection.id&&x.resources.includes(r))),
  }))};
 }));
 app.get('/api/capabilities/grants',c=>run(c,()=>({grants:gateway().grants()})));
 app.post('/api/capabilities/grants',c=>run(c,async()=>{
  const raw=await c.req.json();const b=typeof raw.subject==='string'?runtime?.store.binding(raw.subject):undefined;
  if(!b?.capabilityGateway||b.evaluation||b.roomRef||b.archived)throw new GatewayError('SESSION_NOT_ENABLED');
  return gateway().grant(raw,actor);
 }));
 app.delete('/api/capabilities/grants/:id',c=>run(c,()=>{gateway().revoke(c.req.param('id'),actor);return {ok:true};}));
 app.get('/api/capabilities/audit',c=>run(c,()=>({records:gateway().audits(c.req.query('connectionId'),c.req.query('sessionId'))})));
 app.get('/api/capabilities/approvals',c=>run(c,()=>({approvals:gateway().store.list('approval_requests')})));
 // Browser calls get an authenticated owner context, never a request-selected runtime identity.
 app.post('/api/capabilities/invoke',c=>run(c,async()=>gateway().invoke({sessionId:actor,turnId:crypto.randomUUID()},await c.req.json())));
}
