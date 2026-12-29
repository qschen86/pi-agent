import {it,expect,afterEach,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CapabilityGateway,GatewayStore,FileVault,RestAdapters,CATALOG,CATALOG_VERSION,prepareCall} from '../src/index.js';
const roots:string[]=[];const stores:GatewayStore[]=[];
afterEach(()=>{for(const s of stores.splice(0))s.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
const account='b'.repeat(32),zone='a'.repeat(32);
const cap=(id:string)=>CATALOG.find(c=>c.id===id)!;
const window={since:'2026-12-15T16:00:00Z',until:'2026-12-16T16:00:00Z'};

it('访问统计只发固定 GraphQL 查询：账号级读访客、区域级读请求，时间窗与域名进变量',()=>{
 const rum=prepareCall(cap('cloudflare.analytics.read'),'account:'+account,{host:'heji.pro',...window});
 expect(rum).toMatchObject({method:'POST',url:'https://api.cloudflare.com/client/v4/graphql',graphql:true});
 const body=rum.body as {query:string;variables:{account:string;filter:{AND:unknown[]}}};
 expect(body.query).toContain('rumPageloadEventsAdaptiveGroups');
 expect(body.variables.account).toBe(account);
 expect(body.variables.filter.AND).toEqual([{datetime_geq:window.since,datetime_lt:window.until},{requestHost_in:['heji.pro','www.heji.pro']}]);
 const traffic=prepareCall(cap('cloudflare.traffic.read'),'zone:'+zone,window);
 expect((traffic.body as {variables:unknown}).variables).toEqual({zone,...window});
 expect(cap('cloudflare.analytics.read')).toMatchObject({risk:'read',resourceKind:'account'});
 expect(cap('cloudflare.traffic.read')).toMatchObject({risk:'read',resourceKind:'zone'});
 // 资源种类不对就拒绝，不会拿区域 ID 去查账号数据。
 expect(()=>prepareCall(cap('cloudflare.analytics.read'),'zone:'+zone,{host:'heji.pro',...window})).toThrow();
});

it('GraphQL 返回 200 带 errors：权限不足收敛成 AUTH_FAILED，其余是 UPSTREAM_FAILED；成功返回 data',async()=>{
 const reply=(body:unknown)=>new RestAdapters((async()=>new Response(JSON.stringify(body))) as unknown as typeof fetch);
 const call=prepareCall(cap('cloudflare.traffic.read'),'zone:'+zone,window);
 await expect(reply({data:null,errors:[{message:'not authorized for that account'}]}).request('cloudflare','t'.repeat(30),call)).rejects.toMatchObject({code:'AUTH_FAILED'});
 await expect(reply({data:null,errors:[{message:'query complexity too high'}]}).request('cloudflare','t'.repeat(30),call)).rejects.toMatchObject({code:'UPSTREAM_FAILED'});
 expect(await reply({data:{viewer:{zones:[]}},errors:null}).request('cloudflare','t'.repeat(30),call)).toEqual({viewer:{zones:[]}});
});

it('平台任务按连接级授权调用新统计能力：存量连接要用户在连接里打开后才可用',async()=>{
 const root=mkdtempSync(join(tmpdir(),'capability-analytics-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const fetcher=vi.fn(async(url:unknown,init?:RequestInit)=>{
  if(String(url).endsWith('/graphql'))return new Response(JSON.stringify({data:{viewer:{echo:JSON.parse(String(init?.body)).variables}}}));
  return new Response(JSON.stringify({success:true,result:String(url).endsWith('/verify')?{id:'acct',status:'active'}:{name:'fixture'}}));
 });
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),new RestAdapters(fetcher as unknown as typeof fetch));
 const c=await gateway.connect({provider:'cloudflare',label:'cf',token:'synthetic-cloudflare-token-value',resources:['account:'+account,'zone:'+zone]},'owner');
 const context={sessionId:'platform:sample',turnId:'t'};
 const params={connectionId:c.id,capabilityId:'cloudflare.analytics.read',resource:'account:'+account,input:{host:'heji.pro',...window}};
 // 新连接的只读快照里就有统计能力；平台任务不需要单独的会话授权。
 const result=await gateway.invoke(context,params) as {result:{viewer:{echo:{account:string}}}};
 expect(result.result.viewer.echo.account).toBe(account);
 // 模拟升级前建立的连接：快照里没有统计能力，就算目录里有也拒绝。
 store.put('connection_policies',{...gateway.policies()[0],allowedCapabilityIds:['cloudflare.zone.read']});
 await expect(gateway.invoke(context,params)).rejects.toMatchObject({code:'POLICY_DENIED'});
 gateway.setPolicy({connectionId:c.id,capabilities:['cloudflare.analytics.read','cloudflare.traffic.read']},'owner');
 expect((await gateway.invoke(context,params)).untrusted).toBe(true);
 await expect(gateway.invoke(context,{...params,input:{host:'heji.pro',since:'yesterday',until:window.until}})).rejects.toMatchObject({code:'INVALID_INPUT'});
});

it('点「刷新连接」重新授权时补上目录新增的只读能力，写能力不跟着打开；不刷新就不扩权',async()=>{
 const root=mkdtempSync(join(tmpdir(),'capability-refresh-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const fetcher=vi.fn(async(url:unknown)=>new Response(JSON.stringify({success:true,result:String(url).endsWith('/verify')?{id:'acct',status:'active'}:{name:'fixture'}})));
 const run=vi.fn(async(_file:string,args:string[])=>{
  if(args[0]==='zones')return {stdout:JSON.stringify([{id:zone,account:{id:account}}])};
  if(args.includes('permission-groups'))return {stdout:JSON.stringify([{id:'c8fed203ed3043cba015a93ad1616f1f',name:'Zone Read'}])};
  if(args[2]==='create')return {stdout:JSON.stringify({id:'d'.repeat(32),value:'synthetic-platform-token-value'})};
  return {stdout:'{}'};
 });
 const {CloudflareCliTokens,CliCredentials}=await import('../src/index.js');
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),new RestAdapters(fetcher as unknown as typeof fetch),s=>s,new CliCredentials(),new CloudflareCliTokens({run,home:'/nonexistent'}));
 const c=await gateway.connectCli({provider:'cloudflare',cli:'cf',resources:['account:'+account,'zone:'+zone]},'owner');
 // 模拟升级前的快照：没有统计能力，目录版本是旧的。
 store.put('connection_policies',{...gateway.policies()[0],allowedCapabilityIds:['cloudflare.zone.read','cloudflare.dns.update'],catalogVersion:2});
 const before=gateway.policies()[0]!;
 expect(before.allowedCapabilityIds).not.toContain('cloudflare.analytics.read');
 await gateway.refreshCli(c.id,'owner');
 const after=gateway.policies()[0]!;
 expect(after.allowedCapabilityIds).toEqual(expect.arrayContaining(['cloudflare.analytics.read','cloudflare.traffic.read','cloudflare.dns.update']));
 // 写能力只保留用户原来开过的，不会因为刷新多开。
 expect(after.allowedCapabilityIds).not.toContain('cloudflare.deployment.create');
 expect(after.catalogVersion).toBe(CATALOG_VERSION);
});
