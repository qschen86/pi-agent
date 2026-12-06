import {it,expect,afterEach,vi} from 'vitest';
import {mkdtempSync,mkdirSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createConnection} from 'node:net';
import {CapabilityGateway,GatewayStore,FileVault,RestAdapters} from '@pi-agent/capability-gateway';
import {startCapabilityAccess} from '../src/capability-access.js';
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
it('host single-operation approval cannot use a session-wide grant and revocation while waiting blocks execution',async()=>{
 const t=setup(),driver=new FakeDriver('codex'),manager=new RuntimeSessionManager({dataDir:join(t.root,'sessions'),drivers:{codex:driver},skipRecovery:true});cleanup.push(async()=>{manager.shutdown();await tick(30);});manager.setCapabilityGateway(t.gateway);manager.updateSettings({workspaceRoots:[t.workspace]},'test');await manager.probe('codex');
 const created=await manager.create({runtimeKind:'codex',workspace:t.workspace,prompt:'hello',idempotencyKey:'single-approval',confirmedProfileVersion:manager.profile('codex')!.checkedAt,capabilityGateway:true},'test');await until(()=>driver.turns.length===1);
 const id=created.session.platformSessionId,conn=await t.gateway.connect({provider:'github',label:'fixture',token:'synthetic-only',resources:['repo:a/b']},'owner');
 // 写能力默认关闭：先像用户那样显式打开，再针对它发一次会话级 Grant。
 t.gateway.setPolicy({connectionId:conn.id,capabilities:['github.repo.read','github.pr.create']},'owner');
 const grant=t.gateway.grant({subject:id,connectionId:conn.id,capabilities:['github.pr.create'],resources:['repo:a/b'],approval:'AUTO'},'owner');
 const result=rpc(driver.turns[0].args.capabilityGateway!.socketPath,{tool:'capability_invoke',params:{connectionId:conn.id,capabilityId:'github.pr.create',resource:'repo:a/b',input:{title:'test',head:'feature',base:'main'}}});await until(()=>manager.pendingApprovals().length===1);
 const approval=manager.pendingApprovals()[0];expect(approval.requiresExplicitApproval).toBe(true);expect(approval.action).toContain('feature');
 t.gateway.revoke(grant.id,'owner');
 expect(()=>manager.decideApproval(id,approval.approvalId,{approve:true,paramsDigest:approval.paramsDigest,turnNo:approval.turnNo,scope:'session'},'test')).toThrow();
 manager.decideApproval(id,approval.approvalId,{approve:true,paramsDigest:approval.paramsDigest,turnNo:approval.turnNo},'test');expect(await result).toMatchObject({ok:false,code:'POLICY_DENIED'});driver.turns[0].finish({status:'completed'});
});
it.each(['claude-code','codex','antigravity'] as const)('%s sessions mount the same gateway access (antigravity included)',async kind=>{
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
