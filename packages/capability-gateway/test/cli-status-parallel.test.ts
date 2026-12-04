import {it,expect,afterEach} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CapabilityGateway,GatewayStore,FileVault,RestAdapters} from '../src/index.js';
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
