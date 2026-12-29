import {it,expect,afterEach,vi} from 'vitest';
import {mkdtempSync,mkdirSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createConnection} from 'node:net';
import {CapabilityGateway,GatewayStore,FileVault,RestAdapters,LocalDataRegistry,WorkspaceCli} from '@pi-agent/capability-gateway';
import {startCapabilityAccess} from '../src/capability-access.js';
import {readOnlyPermissionMode} from '../src/permissions.js';
import {RUNTIME_KINDS} from '../src/types.js';
import {RuntimeSessionManager} from '../src/manager.js';
import {FakeDriver,until,tick} from './fake-driver.js';
const cleanup:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
function setup(){const root=mkdtempSync(join(tmpdir(),'gateway-runtime-')),workspace=join(root,'work');mkdirSync(workspace);const store=new GatewayStore(join(root,'db.sqlite'));cleanup.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),new RestAdapters(vi.fn(async()=>new Response(JSON.stringify({login:'fixture',name:'fixture'}))) as unknown as typeof fetch));return {root,workspace,store,gateway};}
function rpc(path:string,req:unknown):Promise<any>{return new Promise((yes,no)=>{const s=createConnection(path);let buffer='';s.on('connect',()=>s.write(JSON.stringify(req)+'\n'));s.on('data',c=>{buffer+=c;if(buffer.includes('\n')){s.destroy();yes(JSON.parse(buffer.split('\n')[0]));}});s.on('error',no);});}
it('private socket binds host identity and disappears on disposal',async()=>{const t=setup();const conn=await t.gateway.connect({provider:'github',label:'fixture',token:'synthetic-only',resources:['repo:a/b']},'owner');t.gateway.grant({subject:'trusted',connectionId:conn.id,capabilities:['github.repo.read'],resources:['repo:a/b'],approval:'AUTO'},'owner');
 const access=await startCapabilityAccess(t.gateway,{sessionId:'trusted',turnId:'turn'});cleanup.push(()=>access.dispose());
 expect(await rpc(access.access.socketPath,{tool:'capability_search',params:{}})).toMatchObject({ok:true,result:[{connectionId:conn.id}]});
 expect(await rpc(access.access.socketPath,{tool:'capability_search',params:{sessionId:'other'}})).toMatchObject({ok:false});
 await access.dispose();expect(existsSync(access.access.socketPath)).toBe(false);
});
it.each([false,true])('manager only mounts the gateway for explicitly enabled sessions (%s)',async enabled=>{
 const t=setup(),driver=new FakeDriver('codex'),manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{codex:driver},skipRecovery:true});cleanup.push(async()=>{manager.shutdown();await tick(30);});manager.setCapabilityGateway(t.gateway);manager.updateSettings({workspaceRoots:[t.workspace]},'test');await manager.probe('codex');
 const result=await manager.create({runtimeKind:'codex',workspace:t.workspace,prompt:'hello',idempotencyKey:'gateway-enabled-'+enabled,confirmedProfileVersion:manager.profile('codex')!.checkedAt,capabilityGateway:enabled},'test');await until(()=>driver.turns.length===1);
 expect(!!driver.turns[0].args.capabilityGateway).toBe(enabled);expect(!!manager.store.binding(result.session.platformSessionId)!.capabilityGateway).toBe(enabled);driver.turns[0].finish({status:'completed'});await until(()=>manager.store.binding(result.session.platformSessionId)?.status==='idle');
});
it('read-only session cannot mount even if its opt-in bit is set',async()=>{
 const t=setup(),driver=new FakeDriver('codex'),manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{codex:driver},skipRecovery:true});cleanup.push(async()=>{manager.shutdown();await tick(30);});manager.setCapabilityGateway(t.gateway);manager.updateSettings({workspaceRoots:[t.workspace]},'test');await manager.probe('codex');
 await manager.create({runtimeKind:'codex',workspace:t.workspace,prompt:'hello',idempotencyKey:'read-only-gateway',confirmedProfileVersion:manager.profile('codex')!.checkedAt,permissionMode:'read-only',capabilityGateway:true},'test');await until(()=>driver.turns.length===1);expect(driver.turns[0].args.capabilityGateway).toBeUndefined();driver.turns[0].finish({status:'completed'});
});
it('continuation replaces the closed turn socket and observes grants added after creation',async()=>{
 const t=setup(),driver=new FakeDriver('codex'),manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{codex:driver},skipRecovery:true});cleanup.push(async()=>{manager.shutdown();await tick(30);});manager.setCapabilityGateway(t.gateway);manager.updateSettings({workspaceRoots:[t.workspace]},'test');await manager.probe('codex');
 const created=await manager.create({runtimeKind:'codex',workspace:t.workspace,prompt:'hello',idempotencyKey:'continuation-gateway',confirmedProfileVersion:manager.profile('codex')!.checkedAt,capabilityGateway:true},'test');await until(()=>driver.turns.length===1);
 const id=created.session.platformSessionId,first=driver.turns[0].args.capabilityGateway!;
 expect(await rpc(first.socketPath,{tool:'capability_search',params:{}})).toMatchObject({ok:true,result:[]});
 driver.turns[0].finish({status:'completed'});await until(()=>manager.store.binding(id)?.status==='idle');expect(existsSync(first.socketPath)).toBe(false);
 const conn=await t.gateway.connect({provider:'github',label:'fixture',token:'synthetic-only',resources:['repo:a/b']},'owner');const grant=t.gateway.grant({subject:id,connectionId:conn.id,capabilities:['github.repo.read'],resources:['repo:a/b'],approval:'AUTO'},'owner');
 await manager.sendTurn(id,{idempotencyKey:'continuation-second',prompt:'continue',expectedRevision:manager.store.binding(id)!.bindingRevision},'test');await until(()=>driver.turns.length===2);
 const second=driver.turns[1].args.capabilityGateway!;expect(second.socketPath).not.toBe(first.socketPath);expect(driver.turns[1].args.nativeSessionId).toBe(driver.turns[0].nativeId);
 expect(await rpc(second.socketPath,{tool:'capability_search',params:{}})).toMatchObject({ok:true,result:[{connectionId:conn.id}]});
 t.gateway.revoke(grant.id,'owner');expect(await rpc(second.socketPath,{tool:'capability_search',params:{}})).toMatchObject({ok:true,result:[]});
 await manager.interrupt(id,'test');await until(()=>!existsSync(second.socketPath));
});
it('external capability approval supports session-wide grant while gateway revocation still blocks execution',async()=>{
 const t=setup(),driver=new FakeDriver('codex'),manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{codex:driver},skipRecovery:true});cleanup.push(async()=>{manager.shutdown();await tick(30);});manager.setCapabilityGateway(t.gateway);manager.updateSettings({workspaceRoots:[t.workspace]},'test');await manager.probe('codex');
 const created=await manager.create({runtimeKind:'codex',workspace:t.workspace,prompt:'hello',idempotencyKey:'single-approval',confirmedProfileVersion:manager.profile('codex')!.checkedAt,capabilityGateway:true},'test');await until(()=>driver.turns.length===1);
 const id=created.session.platformSessionId,conn=await t.gateway.connect({provider:'github',label:'fixture',token:'synthetic-only',resources:['repo:a/b']},'owner');
 // 写能力默认关闭：先像用户那样显式打开，再针对它发一次会话级 Grant。
 t.gateway.setPolicy({connectionId:conn.id,capabilities:['github.repo.read','github.pr.create']},'owner');
 const grant=t.gateway.grant({subject:id,connectionId:conn.id,capabilities:['github.pr.create'],resources:['repo:a/b'],approval:'AUTO'},'owner');
 const first=rpc(driver.turns[0].args.capabilityGateway!.socketPath,{tool:'capability_invoke',params:{connectionId:conn.id,capabilityId:'github.pr.create',resource:'repo:a/b',input:{title:'test',head:'feature',base:'main'}}});await until(()=>manager.pendingApprovals().length===1);
 const approval=manager.pendingApprovals()[0];expect(approval.requiresExplicitApproval).toBeUndefined();expect(approval.action).toContain('feature');
 manager.decideApproval(id,approval.approvalId,{approve:true,paramsDigest:approval.paramsDigest,turnNo:approval.turnNo,scope:'session'},'test');
 expect(await first).toMatchObject({ok:true});
 expect(manager.store.binding(id)?.approvalGrant).toMatchObject({approvalId:approval.approvalId,grantedBy:'test'});
 // 后续同一会话外部能力调用自动放行
 expect(await rpc(driver.turns[0].args.capabilityGateway!.socketPath,{tool:'capability_invoke',params:{connectionId:conn.id,capabilityId:'github.pr.create',resource:'repo:a/b',input:{title:'second',head:'feature',base:'main'}}})).toMatchObject({ok:true});
 expect(manager.pendingApprovals()).toHaveLength(0);
 // 撤销会话授权后恢复询问；等待期间撤销网关授权仍拦截执行
 manager.revokeApprovalGrant(id,'test');
 const revoked=rpc(driver.turns[0].args.capabilityGateway!.socketPath,{tool:'capability_invoke',params:{connectionId:conn.id,capabilityId:'github.pr.create',resource:'repo:a/b',input:{title:'third',head:'feature',base:'main'}}});await until(()=>manager.pendingApprovals().length===1);
 const second=manager.pendingApprovals()[0];
 t.gateway.revoke(grant.id,'owner');
 manager.decideApproval(id,second.approvalId,{approve:true,paramsDigest:second.paramsDigest,turnNo:second.turnNo},'test');expect(await revoked).toMatchObject({ok:false,code:'POLICY_DENIED'});driver.turns[0].finish({status:'completed'});
});
it.each(['codex','antigravity'] as const)('%s sessions mount the same gateway access (antigravity included)',async kind=>{
 const t=setup(),driver=new FakeDriver(kind),manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{[kind]:driver} as never,skipRecovery:true});cleanup.push(async()=>{manager.shutdown();await tick(30);});manager.setCapabilityGateway(t.gateway);manager.updateSettings({workspaceRoots:[t.workspace]},'test');await manager.probe(kind);
 const created=await manager.create({runtimeKind:kind,workspace:t.workspace,prompt:'hello',idempotencyKey:'mcp-mount-'+kind,confirmedProfileVersion:manager.profile(kind)!.checkedAt,capabilityGateway:true},'test');await until(()=>driver.turns.length===1);
 const id=created.session.platformSessionId,mounted=driver.turns[0].args.capabilityGateway;
 expect(mounted?.bridgePath).toMatch(/capability-mcp\.mjs$/);
 expect(mounted?.socketPath).toBeTruthy();
 // HTTP 通道与 stdio 同一套身份：令牌可列出同样的三个工具、也能调。
 const {token,url}=mounted!.http!;
 const post=(body:unknown)=>fetch(url,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify(body)});
 const list=await post({jsonrpc:'2.0',id:1,method:'tools/list'});
 expect((await list.json() as any).result.tools).toHaveLength(3);
 const call=await post({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'capability_search',arguments:{}}});
 expect(JSON.parse(((await call.json() as any).result.content[0].text))).toEqual({ok:true,result:[]});
 driver.turns[0].finish({status:'completed'});await until(()=>manager.store.binding(id)?.status==='idle');
 // 回合结束后端点还活着（令牌要能继续放在子进程 env 里），但身份没了：调用被拒，不会拿上一轮回退。
 const idle=await post({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'capability_search',arguments:{}}});
 expect((await idle.json() as any).error).toMatchObject({code:-32002,message:'NO_ACTIVE_TURN'});
 // 下一回合换身份不换令牌：env 不用重发。
 await manager.sendTurn(id,{idempotencyKey:'mcp-mount-second',prompt:'again',expectedRevision:manager.store.binding(id)!.bindingRevision},'test');await until(()=>driver.turns.length===2);
 const second=driver.turns[1].args.capabilityGateway!;
 expect(second.http?.token).toBe(token);
 expect(second.http?.url).toBe(url);
 const resumed=await post({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'capability_search',arguments:{}}});
 expect(JSON.parse(((await resumed.json() as any).result.content[0].text))).toEqual({ok:true,result:[]});
 driver.turns[1].finish({status:'completed'});await until(()=>manager.store.binding(id)?.status==='idle');
 // 会话删除：端口关掉，令牌立即作废。
 manager.deletePlatformData(id,'test');
 await tick(120);
 await expect(post({jsonrpc:'2.0',id:5,method:'tools/list'})).rejects.toThrow();
});
it.each(RUNTIME_KINDS)('%s 显式只读档只挂本地查询，已有外部授权不能绕过只读边界',async kind=>{
 const t=setup(), driver=new FakeDriver(kind);
 const manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{[kind]:driver},skipRecovery:true});
 cleanup.push(async()=>{manager.shutdown();await tick(30);});
 const registry=new LocalDataRegistry(()=>true);
 const write=vi.fn();
 registry.register({app:'demo',name:'entries',fields:['id'],title:'本地数据',rows:()=>[{id:123,secret:'never'}],writes:{delete:{fields:[],run:write}},bulk:input=>({summary:input,operations:['update'],commit:write})});
 manager.setCapabilityGateway(t.gateway,registry);
 manager.updateSettings({workspaceRoots:[t.workspace]},'test');
 await manager.probe(kind);
 const created=await manager.create({runtimeKind:kind,workspace:t.workspace,permissionMode:readOnlyPermissionMode(kind),prompt:'hello',idempotencyKey:'read-only-local-'+kind,confirmedProfileVersion:manager.profile(kind)!.checkedAt},'test');
 await until(()=>driver.turns.length===1);
 const id=created.session.platformSessionId, access=driver.turns[0].args.capabilityGateway!;
 expect(access.localOnly).toBe(true);
 const conn=await t.gateway.connect({provider:'github',label:'fixture',token:'synthetic-only',resources:['repo:a/b']},'owner');
 t.gateway.grant({subject:id,connectionId:conn.id,capabilities:['github.repo.read'],resources:['repo:a/b'],approval:'AUTO'},'owner');
 const call=(tool:string,params:object)=>rpc(access.socketPath,{tool:'capability_'+tool,params});
 const local={capabilityId:'local.demo.entries',connectionId:'local',resource:'demo'};
 const search=await call('search',{});
 expect(search.result.map((x:{capability:string})=>x.capability)).toEqual([local.capabilityId]);
 expect(search.result[0].fields).toBeUndefined();
 expect((await call('describe',{capabilityId:local.capabilityId})).result.input.op).toEqual(['query','aggregate']);
 const result=await call('invoke',{...local,input:{op:'query'}});
 expect(result.result.result.items).toEqual([{id:123}]);
 expect(manager.pendingApprovals()).toEqual([]);
 expect(await call('invoke',{...local,input:{op:'delete',id:'123'}})).toMatchObject({ok:false,code:'POLICY_DENIED'});
 expect(await call('describe',{capabilityId:'github.repo.read'})).toMatchObject({ok:false,code:'POLICY_DENIED'});
 const external={connectionId:conn.id,capabilityId:'github.repo.read',resource:'repo:a/b'};
 expect(await call('invoke',external)).toMatchObject({ok:false});
 const {url,token}=access.http!;
 const http=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
  params:{name:'capability_invoke',arguments:{...local,input:{op:'delete',id:'123'}}}})});
 expect(await http.json()).toMatchObject({result:{isError:true}});
 expect(write).not.toHaveBeenCalled();
 driver.turns[0].finish({status:'completed'});
 await until(()=>manager.store.binding(id)?.status==='idle');
});

it('问答自动接续后本地删除支持单次批准和拒绝',async()=>{
 const t=setup(), driver=new FakeDriver('codex');
 const manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{codex:driver},skipRecovery:true});
 cleanup.push(async()=>{manager.shutdown();await tick(30);});
 const registry=new LocalDataRegistry(()=>true), write=vi.fn(async()=>({}));
 registry.register({app:'demo',name:'entries',fields:['id'],title:'本地数据',rows:()=>[],writes:{delete:{fields:[],run:write}}});
 manager.setCapabilityGateway(t.gateway,registry);
 manager.updateSettings({workspaceRoots:[t.workspace]},'test');
 await manager.probe('codex');
 const old=await manager.create({runtimeKind:'codex',workspace:t.workspace,mode:'chat',permissionMode:'auto-review',prompt:'hello',idempotencyKey:'chat-before',confirmedProfileVersion:manager.profile('codex')!.checkedAt},'test');
 await until(()=>driver.turns.length===1);
 driver.turns[0].finish({status:'completed'});
 await until(()=>manager.store.binding(old.session.platformSessionId)?.status==='idle');
 const {session}=await manager.handoffSession(old.session.platformSessionId,{reason:'large-context',prompt:'继续',idempotencyKey:'chat-after'},'test');
 await until(()=>driver.turns.length===2);
 const access=driver.turns[1].args.capabilityGateway!;
 for(const approve of [true,false]){
  const result=rpc(access.socketPath,{tool:'capability_invoke',params:{capabilityId:'local.demo.entries',connectionId:'local',resource:'demo',input:{op:'delete',id:'123'}}});
  await until(()=>manager.pendingApprovals().length===1);
  const a=manager.pendingApprovals()[0]!;
  expect(a.requiresExplicitApproval).toBeUndefined();
  const decision={approve,paramsDigest:a.paramsDigest,turnNo:a.turnNo};
  manager.decideApproval(session.platformSessionId,a.approvalId,decision,'test');
  expect((await result).ok).toBe(approve);
  expect(write).toHaveBeenCalledTimes(1);
 }
 driver.turns[1].finish({status:'completed'});
 await until(()=>manager.store.binding(session.platformSessionId)?.status==='idle');
});

async function localApprovalFixture() {
 const t=setup(), driver=new FakeDriver('codex');
 const manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{codex:driver},skipRecovery:true});
 cleanup.push(async()=>{manager.shutdown();await tick(30);});
 let enabled=true;
 const registry=new LocalDataRegistry(()=>enabled), write=vi.fn(()=>({id:'fixture'}));
 for(const [app,name] of [['ledger','spending'],['ledger','accounts'],['other','spending']]) registry.register({app,name,title:name,fields:['id','amount'],rows:()=>[{id:'one',amount:20}],writes:{create:{fields:['amount'],run:write},update:{fields:['amount'],run:write},delete:{fields:[],run:write}},bulk:input=>({summary:input,operations:['update'],commit:write})});
 manager.setCapabilityGateway(t.gateway,registry);
 manager.updateSettings({workspaceRoots:[t.workspace],maxRunningPerProfile:2},'test');await manager.probe('codex');
 const create=async(key:string)=>{
  const before=driver.turns.length;
  const created=await manager.create({runtimeKind:'codex',workspace:t.workspace,prompt:'hello',idempotencyKey:key,confirmedProfileVersion:manager.profile('codex')!.checkedAt,capabilityGateway:true},'test');
  await until(()=>driver.turns.length===before+1);
  return created.session.platformSessionId;
 };
 const id=await create('local-read-session');
 const call=(input:object,name='spending',turn=driver.turns[0],app='ledger')=>rpc(turn.args.capabilityGateway!.socketPath,{tool:'capability_invoke',params:{connectionId:'local',resource:app,capabilityId:'local.'+app+'.'+name,input}});
 const pending=async()=>{await until(()=>manager.pendingApprovals().length===1);return manager.pendingApprovals()[0];};
 const decide=(a:ReturnType<typeof manager.pendingApprovals>[number],approve=true,scope:'once'|'session'='once')=>manager.decideApproval(a.platformSessionId,a.approvalId,{approve,scope,paramsDigest:a.paramsDigest,turnNo:a.turnNo},'test');
 return {...t,manager,driver,id,call,pending,decide,write,create,disable:()=>{enabled=false;}};
}

it('session-wide approval covers local writes and batches across collections and turns, stays isolated per session, and revokes cleanly',async()=>{
 const t=await localApprovalFixture();
 const update={op:'update',id:'one',data:{amount:40}};
 const first=t.call(update), a=await t.pending();
 expect(a.requiresExplicitApproval).toBeUndefined();
 expect(a.scope).toBe('local:ledger.spending');
 t.decide(a,true,'session');expect(await first).toMatchObject({ok:true});
 expect(t.manager.store.binding(t.id)?.approvalGrant).toMatchObject({approvalId:a.approvalId,grantedBy:'test'});
 expect(await t.call({op:'aggregate',sum:'amount'})).toMatchObject({ok:true,result:{result:{items:[{count:1,sum:20}]}}});
 expect(await t.call({op:'query'},'accounts')).toMatchObject({ok:true});
 expect(await t.call(update,'accounts')).toMatchObject({ok:true});
 expect(await t.call({op:'batch',items:[{op:'create',data:{amount:30}},{op:'delete',id:'one'}]})).toMatchObject({ok:true});
 expect(await t.call({op:'bulk',amount:55})).toMatchObject({ok:true});
 expect(t.manager.pendingApprovals()).toHaveLength(0);
 t.driver.turns[0].finish({status:'completed'});await until(()=>t.manager.store.binding(t.id)?.status==='idle');
 await t.manager.sendTurn(t.id,{idempotencyKey:'next-read',prompt:'again',expectedRevision:t.manager.store.binding(t.id)!.bindingRevision},'test');await until(()=>t.driver.turns.length===2);
 expect(await t.call(update,'spending',t.driver.turns[1])).toMatchObject({ok:true});
 // Other sessions do not inherit the grant
 await t.create('another-session');
 const isolated=t.call(update,'spending',t.driver.turns[2]), isolatedApproval=await t.pending();
 t.decide(isolatedApproval,false);expect(await isolated).toMatchObject({ok:false});
 // Revoking restores human approval
 t.manager.revokeApprovalGrant(t.id,'test');
 expect(t.manager.store.binding(t.id)?.approvalGrant).toBeUndefined();
 const revoked=t.call(update,'spending',t.driver.turns[1]), revokedApproval=await t.pending();
 t.decide(revokedApproval,true,'session');expect(await revoked).toMatchObject({ok:true});
 // Disabling local data registry still blocks even with session grant
 t.disable();expect(await t.call({op:'query'},'spending',t.driver.turns[1])).toMatchObject({ok:false,code:'POLICY_DENIED'});
});

it('本地查询和汇总不弹审批、不产生会话授权，随后的写入仍可拒绝',async()=>{
 const t=await localApprovalFixture();
 expect(await t.call({op:'query',where:{amount:20}})).toMatchObject({ok:true,result:{result:{items:[{id:'one'}]}}});
 expect(await t.call({op:'aggregate',sum:'amount'})).toMatchObject({ok:true,result:{result:{items:[{count:1,sum:20}]}}});
 expect(t.manager.pendingApprovals()).toHaveLength(0);
 expect(t.manager.store.binding(t.id)?.approvalGrant).toBeUndefined();
 const write=t.call({op:'delete',id:'one'});
 t.decide(await t.pending(),false);
 expect(await write).toMatchObject({ok:false,code:'APPROVAL_DENIED'});
 expect(t.write).not.toHaveBeenCalled();
 expect(await t.call({op:'query'})).toMatchObject({ok:true});
});

it('归档清除会话全部授权，普通单次批准不产生会话授权',async()=>{
 const t=await localApprovalFixture();
 const update={op:'update',id:'one',data:{amount:20}};
 const first=t.call(update);t.decide(await t.pending(),true,'once');expect(await first).toMatchObject({ok:true});
 expect(t.manager.store.binding(t.id)?.approvalGrant).toBeUndefined();
 const second=t.call(update);t.decide(await t.pending(),true,'session');expect(await second).toMatchObject({ok:true});
 expect(t.manager.store.binding(t.id)?.approvalGrant).toBeDefined();
 t.driver.turns[0].finish({status:'completed'});await until(()=>t.manager.store.binding(t.id)?.status==='idle');
 await t.manager.archive(t.id,true,'test');
 expect(t.manager.store.binding(t.id)?.approvalGrant).toBeUndefined();
});

it('混合批次按次审批时先批准第一项、拒绝第二项不执行任何一项',async()=>{
 const t=await localApprovalFixture();
 const input={op:'batch',items:[{op:'create',data:{amount:10}},{op:'delete',id:'one'}]};
 const result=t.call(input), a=await t.pending();
 t.decide(a,true,'once');
 const b=await t.pending();
 expect(t.write).not.toHaveBeenCalled();t.decide(b,false);
 expect(await result).toMatchObject({ok:false,code:'APPROVAL_DENIED'});
 expect(t.write).not.toHaveBeenCalled();
 const retry=t.call(input), c=await t.pending();
 t.decide(c,true,'session');
 expect(await retry).toMatchObject({ok:true});
 expect(await t.call(input)).toMatchObject({ok:true});
 expect(t.write).toHaveBeenCalledTimes(4);
});


it('普通问答没有本地集合时仍挂载邮件网关并注入业务授权路径',async()=>{
 const t=setup(),driver=new FakeDriver('codex'),manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{codex:driver},skipRecovery:true});
 cleanup.push(async()=>{manager.shutdown();await tick(30);});
 manager.setCapabilityGateway(t.gateway);
 manager.updateSettings({workspaceRoots:[t.workspace]},'test');await manager.probe('codex');
 const created=await manager.create({runtimeKind:'codex',workspace:t.workspace,mode:'chat',prompt:'从邮箱导入示例报告',idempotencyKey:'chat-mailbox',confirmedProfileVersion:manager.profile('codex')!.checkedAt},'test');
 await until(()=>driver.turns.length===1);
 expect(driver.turns[0].args.capabilityGateway).toMatchObject({localOnly:true});
 expect([driver.turns[0].args.roleInstructions,driver.turns[0].args.prompt].join('\n')).toContain('google.mailbox.attachment');
 driver.turns[0].finish({status:'completed'});await until(()=>manager.store.binding(created.session.platformSessionId)?.status==='idle');
});

it.each(RUNTIME_KINDS.flatMap(kind=>[true,false].map(chat=>({kind,chat}))))('$kind 问答=$chat 首次和后续邮件搜索免审批且不产生会话授权',async({kind,chat})=>{
 const t=setup(),driver=new FakeDriver(kind);
 const workspaceCli=new WorkspaceCli({run:async(_file,args)=>({stdout:args[0]==='version'?'1.0.0':args[1]==='list_calendars'?JSON.stringify({items:[{id:'user@example.com',primary:true}]}):JSON.stringify({threads:[{id:'t1'}]})})});
 const gateway=new CapabilityGateway(t.store,new FileVault(join(t.root,'vault-mail')),new RestAdapters(),s=>s,undefined,undefined,workspaceCli);
 const conn=await gateway.connectCli({provider:'google',cli:'gwscli',resources:['mailbox:me']},'owner');
 const manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions-mail'),drivers:{[kind]:driver},skipRecovery:true});
 cleanup.push(async()=>{manager.shutdown();await tick(30);});
 manager.setCapabilityGateway(gateway);
 manager.updateSettings({workspaceRoots:[t.workspace]},'test');await manager.probe(kind);
 const created=await manager.create({runtimeKind:kind,workspace:t.workspace,mode:chat?'chat':undefined,capabilityGateway:true,prompt:'帮我搜一下邮箱',idempotencyKey:'chat-mailbox-grant',confirmedProfileVersion:manager.profile(kind)!.checkedAt},'test');
 await until(()=>driver.turns.length===1);
 const id=created.session.platformSessionId, socketPath=driver.turns[0].args.capabilityGateway!.socketPath;
 const search=(query:string)=>rpc(socketPath,{tool:'capability_invoke',params:{connectionId:conn.id,capabilityId:'google.mailbox.threads',resource:'mailbox:me',input:{query,maxResults:5}}});
 let first:unknown;
 const pending=search('体检').then(result=>{first=result;});
 await until(()=>!!first||manager.pendingApprovals().length>0);
 expect(manager.pendingApprovals()).toEqual([]);
 await pending;
 expect(first).toMatchObject({ok:true});
 expect(await search('账单')).toMatchObject({ok:true});
 expect(manager.store.binding(id)?.approvalGrant).toBeUndefined();
 expect(t.store.list('approval_requests')).toEqual([]);
 expect([driver.turns[0].args.roleInstructions,driver.turns[0].args.prompt].join('\n')).toContain('外部只读能力默认免审批');
 driver.turns[0].finish({status:'completed'});await until(()=>manager.store.binding(id)?.status==='idle');
});

async function longApproval(kind: typeof RUNTIME_KINDS[number]) {
 const t=setup(), driver=new FakeDriver(kind);
 const manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{[kind]:driver},skipRecovery:true});
 cleanup.push(async()=>{vi.useRealTimers();manager.shutdown();await tick(30);});
 const registry=new LocalDataRegistry(()=>true);
 const write=vi.fn<()=>{receipt:string}|Promise<{receipt:string}>>(()=>({receipt:'done'}));
 registry.register({app:'demo',name:'entries',fields:['id'],title:'本地数据',rows:()=>[],writes:{delete:{fields:[],run:write}}});
 manager.setCapabilityGateway(t.gateway,registry);
 manager.updateSettings({workspaceRoots:[t.workspace]},'test');
 await manager.probe(kind);
 const created=await manager.create({runtimeKind:kind,workspace:t.workspace,prompt:'hello',idempotencyKey:'long-approval-'+kind,confirmedProfileVersion:manager.profile(kind)!.checkedAt,capabilityGateway:true},'test');
 await until(()=>driver.turns.length===1);
 const id=created.session.platformSessionId, access=driver.turns[0].args.capabilityGateway!;
 const params={connectionId:'local',capabilityId:'local.demo.entries',resource:'demo',input:{op:'delete',id:'123'}};
 const invoke=(p:unknown=params)=>rpc(access.socketPath,{tool:'capability_invoke',params:p});
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 return {manager,driver,id,access,params,invoke,write,gateway:t.gateway};
}

it.each(['codex','antigravity','qodercn'] as const)('%s 人工等待跨天，原生调用先返回，审批后同会话取结果且不重复写',async kind=>{
 const {manager,driver,id,invoke,write}=await longApproval(kind);
 let response:any;
 const first=invoke().then(out=>response=out);
 await until(()=>manager.pendingApprovals().length===1);
 const [approval]=manager.pendingApprovals();
 await vi.advanceTimersByTimeAsync(45_000);
 await tick(5);
 expect(response).toMatchObject({pending:true});
 await first;
 driver.turns[0].finish({status:'completed'});
 await vi.advanceTimersByTimeAsync(24*3600_000);
 expect(manager.pendingApprovals()).toEqual([approval]);
 expect(manager.store.binding(id)?.status).toBe('waiting-input');
 expect(write).not.toHaveBeenCalled();
 expect(await invoke()).toEqual(response);
 manager.decideApproval(id,approval.approvalId,{approve:true,paramsDigest:approval.paramsDigest,turnNo:1},'owner');
 await until(()=>driver.turns.length===2);
 expect(driver.turns[1].nativeId).toBe(driver.turns[0].nativeId);
 expect(driver.turns[1].args.prompt).toContain(response.receiptId);
 const receipt=await invoke({connectionId:'receipt',capabilityId:'result',resource:response.receiptId});
 expect(receipt).toMatchObject({ok:true,result:{result:{succeeded:1}}});
 expect(await invoke()).toEqual(receipt);
 expect(write).toHaveBeenCalledTimes(1);
 expect(manager.pendingApprovals()).toHaveLength(0);
 driver.turns[1].finish({status:'completed'});
 await until(()=>manager.store.binding(id)?.status==='idle');
 expect(driver.turns).toHaveLength(2);
});

it('Pi 扩展通过真实 socket 跨天等待，批准后仍收到原调用结果',async()=>{
 const {manager,driver,id,access,params,write}=await longApproval('pi');
 const {default:install}=await import('../../pi-runtime/src/capability-extension.js');
 vi.stubEnv('PI_CAPABILITY_SOCKET',access.socketPath);
 let tool:any;
 try {install({registerTool:(t:any)=>{if(t.name==='capability_invoke')tool=t;}});} finally {vi.unstubAllEnvs();}
 let result:any;
 const call=tool.execute('call1',params).then((out:unknown)=>result=out,(err:Error)=>result=err.message);
 await until(()=>manager.pendingApprovals().length===1);
 const [approval]=manager.pendingApprovals();
 await vi.advanceTimersByTimeAsync(24*3600_000);
 expect(result).toBeUndefined();
 expect(write).not.toHaveBeenCalled();
 manager.decideApproval(id,approval.approvalId,{approve:true,paramsDigest:approval.paramsDigest,turnNo:1},'owner');
 await call;
 expect(JSON.parse(result.content[0].text)).toMatchObject({ok:true});
 expect(write).toHaveBeenCalledTimes(1);
 driver.turns[0].finish({status:'completed'});
 await until(()=>manager.store.binding(id)?.status==='idle');
});

it.each(['deny','interrupt'] as const)('长等待后 %s 不执行、不可再批准',async action=>{
 const {manager,driver,id,invoke,write}=await longApproval('antigravity');
 const call=invoke();
 await until(()=>manager.pendingApprovals().length===1);
 const [approval]=manager.pendingApprovals();
 await vi.advanceTimersByTimeAsync(45_000);
 const pending=await call;
 driver.turns[0].finish({status:'completed'});
 await vi.advanceTimersByTimeAsync(24*3600_000);
 const body={paramsDigest:approval.paramsDigest,turnNo:1};
 if(action==='deny'){
  manager.decideApproval(id,approval.approvalId,{...body,approve:false},'owner');
  await until(()=>driver.turns.length===2);
  expect(await invoke({connectionId:'receipt',capabilityId:'result',resource:pending.receiptId})).toMatchObject({ok:false,code:'APPROVAL_DENIED'});
  driver.turns[1].finish({status:'completed'});
 }else{
  await manager.interrupt(id,'owner');
  await until(()=>manager.store.binding(id)?.turns[0].status==='cancelled');
  expect(driver.turns).toHaveLength(1);
 }
 expect(manager.pendingApprovals()).toHaveLength(0);
 expect(()=>manager.decideApproval(id,approval.approvalId,{...body,approve:true},'owner')).toThrow();
 expect(write).not.toHaveBeenCalled();
});

it('批准后执行卡住仍受执行超时保护，回执不重发写入',async()=>{
 const {manager,driver,id,invoke,write}=await longApproval('codex');
 write.mockImplementationOnce(()=>new Promise(()=>{}));
 const call=invoke();
 await until(()=>manager.pendingApprovals().length===1);
 const [approval]=manager.pendingApprovals();
 await vi.advanceTimersByTimeAsync(24*3600_000);
 const pending=await call;
 driver.turns[0].finish({status:'completed'});
 await tick();
 manager.decideApproval(id,approval.approvalId,{approve:true,paramsDigest:approval.paramsDigest,turnNo:1},'owner');
 await vi.advanceTimersByTimeAsync(15*60_000-1);
 expect(write).toHaveBeenCalledTimes(1);
 expect(driver.turns).toHaveLength(1);
 await vi.advanceTimersByTimeAsync(1);
 expect(driver.turns).toHaveLength(2);
 expect(await invoke({connectionId:'receipt',capabilityId:'result',resource:pending.receiptId})).toMatchObject({ok:false,code:'GATEWAY_TIMEOUT'});
 expect(await invoke()).toMatchObject({ok:false,code:'GATEWAY_TIMEOUT'});
 expect(write).toHaveBeenCalledTimes(1);
 driver.turns[1].finish({status:'completed'});
});

it('MCP 原生取消通知能撤回未决审批，等待期间 ping 仍有响应',async()=>{
 const {spawn}=await import('node:child_process');
 const {manager,driver,access,params,write}=await longApproval('codex');
 vi.useRealTimers();
 const child=spawn(process.execPath,[access.bridgePath,access.socketPath],{stdio:['pipe','pipe','pipe']});
 try{
  let output='';
  child.stdout.setEncoding('utf8').on('data',chunk=>{output+=chunk;});
  const send=(message:object)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
  send({id:1,method:'tools/call',params:{name:'capability_invoke',arguments:params}});
  await until(()=>manager.pendingApprovals().length===1);
  send({id:2,method:'ping'});
  await until(()=>output.includes('"id":2'));
  send({method:'notifications/cancelled',params:{requestId:1}});
  await until(()=>manager.pendingApprovals().length===0);
  expect(manager.store.allApprovals()[0].state).toBe('invalidated');
  expect(write).not.toHaveBeenCalled();
  driver.turns[0].finish({status:'completed'});
 } finally {child.kill();}
});

it('HTTP 主动取消撤回原审批，长等待回执在同一回合的 stdio 通道也只能读取一次执行的结果',async()=>{
 const {manager,driver,id,access,params,invoke,write}=await longApproval('qodercn');
 const {url,token}=access.http!;
 const send=(body:object)=>fetch(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',...body})});
 const call=async(id:number)=>{
  const response=await send({id,method:'tools/call',params:{name:'capability_invoke',arguments:params}});
  return JSON.parse((await response.json() as any).result.content[0].text);
 };
 const cancelled=call(1);
 await until(()=>manager.pendingApprovals().length===1);
 expect((await send({method:'notifications/cancelled',params:{requestId:1}})).status).toBe(202);
 expect(await cancelled).toMatchObject({ok:false});
 expect(manager.pendingApprovals()).toHaveLength(0);
 const next=call(2);
 await until(()=>manager.pendingApprovals().length===1);
 await vi.advanceTimersByTimeAsync(35_000);
 const pending=await next;
 expect(pending).toMatchObject({pending:true});
 expect(write).not.toHaveBeenCalled();
 const [approval]=manager.pendingApprovals();
 manager.decideApproval(id,approval.approvalId,{approve:true,paramsDigest:approval.paramsDigest,turnNo:1},'owner');
 await tick();
 expect(await invoke({connectionId:'receipt',capabilityId:'result',resource:pending.receiptId})).toMatchObject({ok:true,result:{result:{succeeded:1}}});
 expect(await call(3)).toMatchObject({ok:true,result:{result:{succeeded:1}}});
 expect(write).toHaveBeenCalledTimes(1);
 driver.turns[0].finish({status:'completed'});
 await until(()=>manager.store.binding(id)?.status==='idle');
 expect(driver.turns).toHaveLength(1);
});

it('Antigravity 外部授权超过原 150 秒上限仍有效，等待期间撤权后不能派发',async()=>{
 const {gateway,manager,driver,id,invoke}=await longApproval('antigravity');
 const conn=await gateway.connect({provider:'github',label:'fixture',token:'synthetic-only',resources:['repo:a/b']},'owner');
 gateway.setPolicy({connectionId:conn.id,capabilities:['github.pr.create']},'owner');
 const grant=gateway.grant({subject:id,connectionId:conn.id,capabilities:['github.pr.create'],resources:['repo:a/b'],approval:'REVIEW'},'owner');
 const call=invoke({connectionId:conn.id,capabilityId:'github.pr.create',resource:'repo:a/b',input:{title:'A',head:'feature',base:'main'}});
 await until(()=>manager.pendingApprovals().length===1);
 const [approval]=manager.pendingApprovals();
 await vi.advanceTimersByTimeAsync(24*3600_000);
 expect(manager.pendingApprovals()).toEqual([approval]);
 const pending=await call;
 gateway.revoke(grant.id,'owner');
 manager.decideApproval(id,approval.approvalId,{approve:true,paramsDigest:approval.paramsDigest,turnNo:1},'owner');
 await tick();
 expect(await invoke({connectionId:'receipt',capabilityId:'result',resource:pending.receiptId})).toMatchObject({ok:false,code:'POLICY_DENIED'});
 driver.turns[0].finish({status:'completed'});
});
