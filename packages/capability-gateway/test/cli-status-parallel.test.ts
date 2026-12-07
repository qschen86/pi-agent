import {it,expect,afterEach} from 'vitest';
import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CapabilityGateway,GatewayStore,FileVault,RestAdapters,CliCredentials,WorkspaceCli,CloudflareCliTokens} from '../src/index.js';
const roots:string[]=[];const stores:GatewayStore[]=[];
afterEach(()=>{for(const s of stores.splice(0))s.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
const wait=(ms:number)=>new Promise(r=>setTimeout(r,ms));

// 回归：/api/capabilities/connections 曾因各 CLI 探测 + 账号校验串行执行，耗时逐个累加（线上最长 23 秒）。
it('cliStatus 并行探测各 CLI：总耗时取最慢一个而不是累加，结果顺序不变',async()=>{
 const root=mkdtempSync(join(tmpdir(),'cli-status-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const cli={
  probe:async(name:string)=>{await wait(200);return {cli:name,provider:name==='gh'?'github':'cloudflare',label:name,detected:true};},
  credential:async()=>({token:'synthetic'}),
 };
 const workspace={probe:async()=>{await wait(200);return {cli:'gwscli',label:'Google Workspace CLI',hint:'',detected:false,reason:'not-installed'};}};
 const adapters=new RestAdapters((async()=>{await wait(200);return new Response(JSON.stringify({login:'owner',name:'owner'}));}) as unknown as typeof fetch);
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),adapters,undefined,cli as never,undefined,workspace as never,{probe:async()=>{await wait(200);return {cli:'aliyun',detected:false};}} as never);
 const started=Date.now();
 const list=await gateway.cliStatus();
 const elapsed=Date.now()-started;
 expect(list.map(x=>x.cli)).toEqual(['gh','cf','gwscli','aliyun']);
 expect(list[0]).toMatchObject({detected:true,account:'owner'});
 // 串行至少 200×3 + 200 = 800ms；并行约 400ms。
 expect(elapsed).toBeLessThan(650);
});

it('cliStatus 支持非阻塞缓存快照、在飞合并与强制刷新',async()=>{
 const root=mkdtempSync(join(tmpdir(),'cli-cache-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 let calls=0;
 const cli={
  probe:async(name:string)=>{if(name==='cf')calls++;await wait(120);return {cli:name,provider:name==='gh'?'github':'cloudflare',label:name,detected:name==='cf',account:name==='cf'?`user-${calls}@example.com`:undefined};},
  credential:async()=>({token:'synthetic'}),
  invalidate:()=>{},
 };
 const workspace={probe:async()=>({cli:'gwscli',label:'Google Workspace CLI',hint:'',detected:false,reason:'not-installed'}),invalidate:()=>{}};
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),new RestAdapters(),undefined,cli as never,undefined,workspace as never,{probe:async()=>({cli:'aliyun',detected:false})} as never);

 // 冷启动：cachedCliStatus 立即可读且标记未就绪，绝不阻塞。
 expect(gateway.cachedCliStatus()).toEqual({cli:[],fresh:false});

 // 并发两次 cliStatus 合并成一次真实探测。
 const [first,second]=await Promise.all([gateway.cliStatus(),gateway.cliStatus()]);
 expect(calls).toBe(1);
 expect(first).toEqual(second);
 expect(gateway.cachedCliStatus()).toMatchObject({fresh:true});
 expect(gateway.cachedCliStatus().cli.find(x=>x.cli==='cf')).toMatchObject({detected:true,account:'user-1@example.com'});

 // 缓存新鲜期内再次调用不重跑 CLI。
 await gateway.cliStatus();
 expect(calls).toBe(1);

 // force=true 强制重新探测并更新缓存。
 const refreshed=await gateway.cliStatus({force:true});
 expect(calls).toBe(2);
 expect(refreshed.find(x=>x.cli==='cf')).toMatchObject({account:'user-2@example.com'});
});

// 回归：execFile 曾误传 timeoutMs（Node 只认 timeout），导致外网卡住的 CLI 子进程永不超时。
it('CliCredentials / WorkspaceCli / CloudflareCliTokens 真正把超时传给 execFile 并在限定时间内终止挂起进程',async()=>{
 const bin=mkdtempSync(join(tmpdir(),'cli-timeout-'));roots.push(bin);
 for(const name of ['cf','gwscli']){
  const script=join(bin,name);
  writeFileSync(script,'#!/bin/sh\nexec sleep 10\n');
  chmodSync(script,0o755);
 }
 const started=Date.now();
 const [cfProbe,gwsProbe,cfTokenErr]=await Promise.all([
  new CliCredentials({env:{PATH:bin},timeoutMs:150}).probe('cf'),
  new WorkspaceCli({env:{PATH:bin},probeTimeoutMs:150}).probe(),
  new CloudflareCliTokens({command:join(bin,'cf'),timeoutMs:150}).listResources().then(()=>null,e=>e),
 ]);
 const elapsed=Date.now()-started;
 expect(cfProbe.detected).toBe(false);
 expect(gwsProbe.detected).toBe(false);
 expect((cfTokenErr as {code?:string})?.code).toBe('CLI_TIMEOUT');
 // 若 timeout 参数仍未生效，3 个 sleep 10 都会拖满 10 秒。
 expect(elapsed).toBeLessThan(3000);
});
