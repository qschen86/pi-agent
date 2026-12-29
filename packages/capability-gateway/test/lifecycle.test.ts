import {it,expect,afterEach,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {CapabilityGateway,GatewayError,GatewayStore,FileVault,RestAdapters,AliyunCli,CATALOG,type Capability} from '../src/index.js';
const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const roots:string[]=[],stores:GatewayStore[]=[];
afterEach(()=>{for(const s of stores.splice(0))s.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
const token='synthetic-private-token-do-not-log',resource='repo:owner/repo';
function open(){
 const root=mkdtempSync(join(tmpdir(),'lifecycle-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const fetcher=vi.fn(async(url:unknown)=>new Response(JSON.stringify(String(url).endsWith('/user')?{login:'fixture-owner'}:{name:'fixture'}),{headers:{'content-type':'application/json'}}));
 return {root,store,vault:new FileVault(join(root,'vault')),fetcher,gateway:new CapabilityGateway(store,new FileVault(join(root,'vault')),new RestAdapters(fetcher as unknown as typeof fetch))};
}
const writes=()=>CATALOG.filter(c=>c.provider==='github'&&c.risk!=='read').map(c=>c.id);
const reads=()=>CATALOG.filter(c=>c.provider==='github'&&c.risk==='read').map(c=>c.id);

it('a new connection starts read-only: write capabilities are invisible until the user opens them',async()=>{
 const t=open(),c=await t.gateway.connect({provider:'github',label:'A',token,resources:[resource]},'owner');
 const policy=t.store.policy(c.id)!;
 expect(policy.allowedCapabilityIds.sort()).toEqual(reads().sort());
 expect(t.gateway.search({sessionId:'s',turnId:'t'}).map(x=>x.capability)).not.toContain('github.pr.create');
 // 写能力即使被 Grant 显式点名也拿不到：Grant 只能在快照里选。
 expect(()=>t.gateway.grant({subject:'s',connectionId:c.id,capabilities:['github.pr.create'],resources:[resource]},'owner')).toThrow();
 const opened=t.gateway.setPolicy({connectionId:c.id,capabilities:[...reads(),'github.pr.create']},'owner');
 expect(opened.allowedCapabilityIds).toContain('github.pr.create');
 expect(t.gateway.search({sessionId:'s',turnId:'t'}).map(x=>x.capability)).toContain('github.pr.create');
 // 打开写权限不等于免审批：每次写调用仍然单独问一次。
 const write={connectionId:c.id,capabilityId:'github.pr.create',resource,input:{title:'A',head:'f',base:'main'}};
 await expect(t.gateway.invoke({sessionId:'s',turnId:'t'},write)).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 const n=t.fetcher.mock.calls.length;
 await expect(t.gateway.invoke({sessionId:'s',turnId:'t',approve:async()=>false},write)).rejects.toMatchObject({code:'APPROVAL_DENIED'});
 expect(t.fetcher.mock.calls.length).toBe(n);
 await t.gateway.invoke({sessionId:'s',turnId:'t',approve:async()=>true},write);
 // 只能在这条连接的能力里增减，不能凭空写进别的服务。
 expect(()=>t.gateway.setPolicy({connectionId:c.id,capabilities:['cloudflare.zone.read']},'owner')).toThrow();
});

it('refuses a second active connection for the same resource and points at switching instead',async()=>{
 const t=open(),c=await t.gateway.connect({provider:'github',label:'A',token,resources:[resource]},'owner');
 await expect(t.gateway.connect({provider:'github',label:'B',token:'another-synthetic-token-value',resources:[resource]},'owner')).rejects.toMatchObject({code:'RESOURCE_IN_USE'});
 expect(t.gateway.connections().filter(x=>x.status==='connected')).toHaveLength(1);
 // 断开后同一资源可以重新连。
 t.gateway.disconnect(c.id,'owner');
 const again=await t.gateway.connect({provider:'github',label:'B',token:'another-synthetic-token-value',resources:[resource]},'owner');
 expect(again.status).toBe('connected');
});

it('creates a candidate connection on switch, keeps the old one working, and only swaps on confirm',async()=>{
 const t=open(),old=await t.gateway.connect({provider:'github',label:'旧',token,resources:[resource]},'owner');
 t.gateway.grant({subject:'s',connectionId:old.id,capabilities:['github.repo.read'],resources:[resource]},'owner');
 const candidate=await t.gateway.startSwitch({connectionId:old.id,provider:'github',label:'新',token:'rotated-synthetic-token-value',resources:[resource]},'owner');
 expect(candidate).toMatchObject({status:'pending',pendingReason:'awaiting_confirmation',replaces:old.id});
 expect(candidate.id).not.toBe(old.id);
 // 候选不可发现、不可执行；旧连接不受影响。
 expect(t.gateway.search({sessionId:'s',turnId:'t'}).every(x=>x.connectionId!==candidate.id)).toBe(true);
 expect(t.store.connection(old.id)?.status).toBe('connected');
 const params={connectionId:old.id,capabilityId:'github.repo.read',resource,input:{}};
 expect((await t.gateway.invoke({sessionId:'s',turnId:'t'},params)).untrusted).toBe(true);
 const activated=t.gateway.confirmSwitch({candidateId:candidate.id},'owner');
 expect(activated).toMatchObject({id:candidate.id,status:'connected'});
 expect(t.store.connection(old.id)?.status).toBe('disconnected');
 expect(t.gateway.connections().filter(x=>x.status==='connected')).toHaveLength(1);
 // 旧连接的 Grant 随下线一并撤销：换驱动不该继承旧会话的授权。
 expect(t.gateway.grants().filter(g=>g.connectionId===old.id&&!g.revokedAt)).toEqual([]);
 expect(t.gateway.audits().map(x=>x.event)).toContain('connection.switch');
 // 候选只能确认一次。
 expect(()=>t.gateway.confirmSwitch({candidateId:candidate.id},'owner')).toThrow();
});

it('rejects switching a connection that is not currently connected',async()=>{
 const t=open(),c=await t.gateway.connect({provider:'github',label:'A',token,resources:[resource]},'owner');
 t.gateway.disconnect(c.id,'owner');
 await expect(t.gateway.startSwitch({connectionId:c.id,provider:'github',token:'rotated-synthetic-token-value',resources:[resource]},'owner')).rejects.toMatchObject({code:'NOT_CONNECTED'});
});

it('migrates v2 rows to v3, derives the driver and keeps one active connection per resource',async()=>{
 const root=mkdtempSync(join(tmpdir(),'migrate-'));roots.push(root);const file=join(root,'db.sqlite');
 const db=new DatabaseSync(file);
 db.exec("CREATE TABLE connections (id TEXT PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=2;");
 const row=(id:string,verifiedAt:string)=>({id,provider:'github',label:id,account:'owner',credentialRef:'00000000-0000-0000-0000-00000000000'+id.slice(-1),resources:[resource],status:'connected',verifiedAt,revision:1,mode:'cli',source:{kind:'cli',label:'GitHub CLI'},cliName:'gh'});
 db.prepare('INSERT INTO connections(id,data) VALUES (?,?)').run('old-a',JSON.stringify(row('old-a','2026-01-01T00:00:00.000Z')));
 db.prepare('INSERT INTO connections(id,data) VALUES (?,?)').run('old-b',JSON.stringify(row('old-b','2026-02-01T00:00:00.000Z')));
 db.close();
 const store=new GatewayStore(file);stores.push(store);
 const a=store.connection('old-a')!,b=store.connection('old-b')!;
 // 同 provider 的两条有效连接冲突：留最近验证的一条，另一条转候选等用户选择，凭据不动。
 expect([a.status,b.status].sort()).toEqual(['connected','pending']);
 expect([a,b].find(c=>c.status==='pending')?.pendingReason).toBe('duplicate_resource');
 expect([a,b].every(c=>c.driverId==='gh-rest'&&c.custody==='vault')).toBe(true);
 expect([a,b].every(c=>c.authId===`auth:gh-rest:${c.id}`)).toBe(true);
 // 唯一索引兜底：任何绕过网关的写入也不能让同一资源出现两条有效连接。
 expect(()=>store.db.prepare('INSERT INTO connections(id,data) VALUES (?,?)').run('dup',JSON.stringify({...b,id:'dup',status:'connected'}))).toThrow();
 // 迁移可重复执行，不会二次改动。
 const again=new GatewayStore(file);stores.push(again);
 expect(again.connection('old-a')?.status).toBe(a.status);
});

it('marks a write whose upstream answer never arrived as unknown instead of failed',async()=>{
 const t=open(),c=await t.gateway.connect({provider:'github',label:'A',token,resources:[resource]},'owner');
 t.gateway.setPolicy({connectionId:c.id,capabilities:[...reads(),'github.pr.create']},'owner');
 // 连接到一半网络断掉：平台不知道上游有没有执行，只能记 unknown，不能当失败重试。
 const broken=new CapabilityGateway(t.store,t.vault,new RestAdapters(vi.fn(async()=>{throw new Error('ECONNRESET');}) as unknown as typeof fetch));
 await expect(broken.invoke({sessionId:'s',turnId:'t',approve:async()=>true},{connectionId:c.id,capabilityId:'github.pr.create',resource,input:{title:'A',head:'f',base:'main'}})).rejects.toMatchObject({code:'UPSTREAM_UNAVAILABLE'});
 expect(t.store.list<{id:string;state:string;capabilityId:string}>('executions').find(x=>x.capabilityId==='github.pr.create')?.state).toBe('unknown');
 // 上游明确拒绝（401）就不是未知：连接该转为需要重新授权。
 const denied=new CapabilityGateway(t.store,t.vault,new RestAdapters(vi.fn(async()=>new Response('{}',{status:401})) as unknown as typeof fetch));
 await expect(denied.invoke({sessionId:'s',turnId:'t',approve:async()=>true},{connectionId:c.id,capabilityId:'github.pr.create',resource,input:{title:'A',head:'f',base:'main'}})).rejects.toMatchObject({code:'AUTH_FAILED'});
 expect(t.store.list<{id:string;state:string;capabilityId:string}>('executions').find(x=>x.state==='failed')?.capabilityId).toBe('github.pr.create');
});

it('starting a switch from a cli-profile connection keeps its profile without the caller repeating it',async()=>{
 const root=mkdtempSync(join(tmpdir(),'switch-profile-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const aliyun=new AliyunCli({run:async(_f,args)=>{
  const json=(data:unknown)=>({stdout:JSON.stringify(data)});
  if(args[0]==='configure')return {stdout:'Profile | Credential | Valid | Region | Language\nwork * | OAuth:MASKED | Valid | cn-shanghai | en'};
  if(args[0]==='sts')return json({AccountId:'12345'});
  if(args[1]==='DescribeRegions')return json({Regions:{Region:[{RegionId:'cn-shanghai'},{RegionId:'cn-hangzhou'}]}});
  if(args[1]==='ListRegions')return json({Regions:[]});
  return json({Instances:[],TotalCount:0});
 }});
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),undefined,undefined,undefined,undefined,undefined,aliyun);
 const first=await gateway.connectCli({provider:'aliyun',cli:'aliyun',profile:'work',resources:['region:cn-shanghai']},'owner');
 expect(first).toMatchObject({status:'connected',cliProfile:'work',driverId:'aliyun-cli'});
 // 只给新资源范围：cli 与 profile 从旧连接继承，否则候选连接根本建不起来（UNKNOWN_CLI）。
 const candidate=await gateway.startSwitch({connectionId:first.id,resources:['region:cn-shanghai','region:cn-hangzhou']},'owner');
 expect(candidate).toMatchObject({status:'pending',driverId:'aliyun-cli',cliProfile:'work',resources:['region:cn-shanghai','region:cn-hangzhou']});
 expect(gateway.confirmSwitch({candidateId:candidate.id},'owner')).toMatchObject({status:'connected',cliProfile:'work'});
});

it('walks connected → refreshing → needs_reauth when the CLI credential dies during a refresh',async()=>{
 const root=mkdtempSync(join(tmpdir(),'refresh-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const fetcher=vi.fn(async(url:unknown)=>new Response(JSON.stringify(String(url).endsWith('/user')?{login:'fixture-owner'}:{name:'fixture'}),{headers:{'content-type':'application/json'}}));
 const adapters=new RestAdapters(fetcher as unknown as typeof fetch);
 const okCli={credential:async()=>({token:'synthetic-cli-route-token'}),probe:async()=>({cli:'gh',provider:'github',label:'GitHub CLI',detected:true,account:'fixture-owner'})};
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),adapters,undefined,okCli as never);
 const c=await gateway.connectCli({provider:'github',cli:'gh',resources:[resource]},'owner');
 expect(c).toMatchObject({status:'connected',driverId:'gh-rest',cliName:'gh'});
 // CLI 自己把登录弄丢了：刷新不能只报错就完事，连接必须落到「需要重新授权」。
 (gateway as unknown as {cli:unknown}).cli={credential:async()=>{throw new GatewayError('CLI_NOT_AUTHORIZED');},probe:okCli.probe};
 await expect(gateway.refreshCli(c.id,'owner')).rejects.toMatchObject({code:'CLI_NOT_AUTHORIZED'});
 expect(store.connection(c.id)).toMatchObject({status:'needs_reauth'});
 expect(gateway.audits().map(x=>x.outcome)).toContain('CLI_NOT_AUTHORIZED');
 // 状态不回到 connected：调用直接被拒，而不是拿坏凭据去试。
 await expect(gateway.invoke({sessionId:'s',turnId:'t'},{connectionId:c.id,capabilityId:'github.repo.read',resource,input:{}})).rejects.toMatchObject({code:'CONNECTION_NEEDS_REAUTH'});
 // 用户重新登录后刷新即可恢复，版本号前进。
 (gateway as unknown as {cli:unknown}).cli=okCli;
 expect(await gateway.refreshCli(c.id,'owner')).toMatchObject({status:'connected'});
 expect(store.connection(c.id)!.status).toBe('connected');
 expect(store.connection(c.id)!.revision).toBeGreaterThan(1);
});

it('exposes the driver, custody and a credential-free auth view in the detail endpoint',async()=>{
 const t=open(),c=await t.gateway.connect({provider:'github',label:'A',token,resources:[resource]},'owner');
 const detail=t.gateway.detail(c.id);
 expect(detail).toMatchObject({connection:{driverId:'manual-token',driver:{id:'manual-token'},custodyLabel:'平台凭据库'},auth:{driverId:'manual-token',custody:'vault'}});
 expect(JSON.stringify(detail)).not.toContain('credentialRef');
 expect(JSON.stringify(detail)).not.toContain(token);
 expect(detail.policy.connectionId).toBe(c.id);
 // 视图里也没有凭据，只有展示用的驱动名。
 expect(JSON.stringify(t.gateway.connections())).not.toContain('credentialRef');
});

it('does not resurrect a capability that left the catalog, and keeps the snapshot version pinned',async()=>{
 const added:Capability={id:'github.repo.tags',provider:'github',title:'标签',risk:'read',resourceKind:'repo',inputSchema:{type:'object',additionalProperties:false,properties:{},required:[]},timeoutMs:20000,transport:'rest'};
 CATALOG.push(added);
 try{
  const t=open(),c=await t.gateway.connect({provider:'github',label:'A',token,resources:[resource]},'owner');
  expect(t.store.policy(c.id)?.allowedCapabilityIds).toContain('github.repo.tags');
  CATALOG.pop();
  // 目录移除后重新验证连接，会重写一次快照：移除的能力自然脱落，但不会回填成「全量」。
  await t.gateway.connect({provider:'github',label:'A',token,resources:[resource],connectionId:c.id},'owner');
  const next=t.store.policy(c.id)!;
  expect(next.allowedCapabilityIds).not.toContain('github.repo.tags');
  expect(next.allowedCapabilityIds.sort()).toEqual(reads().sort());
 }finally{if(CATALOG.some(x=>x.id===added.id))CATALOG.pop();}
});
