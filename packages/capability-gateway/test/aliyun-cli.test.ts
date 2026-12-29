import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AliyunCli,CapabilityGateway,GatewayStore,FileVault,resourceId,aliyunProfile} from '../src/index.js';
const roots:string[]=[];const stores:GatewayStore[]=[];
afterEach(()=>{for(const s of stores.splice(0))s.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
const ecs='ecs:cn-shanghai:i-demo',swas='swas:cn-shanghai:abcdef1234';
function fixture(){
 const calls:string[][]=[];let identity='12345';let nextPage=false;
 const cli=new AliyunCli({run:async(_file,args)=>{
  calls.push(args);
  const json=(v:unknown)=>({stdout:JSON.stringify(v)});
  if(args[0]==='configure')return {stdout:'Profile | Credential | Valid | Region | Language\npi-agent * | OAuth:MASKED | Valid | cn-shanghai | en\nwork | OAuth:MASKED | Valid | cn-beijing | en\ndefault | | Invalid | | en'};
  if(args[0]==='sts')return json({AccountId:identity});
  if(args[1]==='DescribeRegions')return json({Regions:{Region:[{RegionId:'cn-shanghai',LocalName:'上海'},{RegionId:'cn-beijing',LocalName:'北京'}]}});
  if(args[1]==='ListRegions')return json({Regions:[{RegionId:'cn-shanghai',LocalName:'上海'}]});
  if(args[0]==='domain')return args[1]==='list'?json({domains:[{domain:'example.com',auto_renew:false}],total:1}):json({domain:'example.com',expires_at:'2027-03-28',auto_renew:false,registrant:'PRIVATE',access_token:'SECRET'});
  if(args[1]==='DescribeInstances')return json({Instances:{Instance:[{InstanceId:'i-demo',Status:'Running',ExpiredTime:'2027-11-02T16:00Z',UserData:'SECRET',Tags:{Tag:[{Key:'password',Value:'SECRET'}]}}]},...(nextPage&&!args.includes('--NextToken')?{NextToken:'next-page'}:{})});
  if(args[1]==='ListInstances')return json({Instances:[{InstanceId:'abcdef1234',Status:'Running'}],TotalCount:1});
  return json({RequestId:'request-1',access_token:'SECRET'});
 }});
 const root=mkdtempSync(join(tmpdir(),'aliyun-test-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),undefined,undefined,undefined,undefined,undefined,cli);
 return {cli,calls,gateway,store,root,setIdentity:(value:string)=>{identity=value;},paginate:()=>{nextPage=true;}};
}
it('discovers masked profiles, regions, paginated instances and domains without reading credentials',async()=>{
 const t=fixture();
 expect(await t.cli.probe()).toMatchObject({detected:true,profiles:[{name:'pi-agent',region:'cn-shanghai'},{name:'work',region:'cn-beijing'}]});
 expect(await t.cli.listResources('work','cn-shanghai')).toEqual(['region:cn-shanghai','region:cn-beijing',ecs,swas]);
 expect(await t.cli.domains('work')).toEqual(['domain:example.com']);
 t.paginate();const result=await t.cli.run('aliyun.ecs.list','region:cn-shanghai',{},'work');
 expect(result).toMatchObject({total:2});
 expect(t.calls.at(-1)).toContain('next-page');
 expect(JSON.stringify(result)).not.toMatch(/SECRET|UserData|Tags/);
 expect(JSON.stringify(t.calls)).not.toMatch(/configure","get|config.json/);
});
it('binds explicit profiles and resource kinds to fixed argv, sanitizes results and rejects injection',async()=>{
 const t=fixture();
 expect(()=>aliyunProfile('--endpoint=evil')).toThrow();
 for(const r of ['ecs:cn-shanghai:--force','region:../x','domain:example.com;rm','ecs:cn-shanghai:i-demo:extra'])expect(()=>resourceId('aliyun',r)).toThrow();
 await t.cli.run('aliyun.ecs.stop',ecs,{endpoint:'evil',ForceStop:true},'work');
 expect(t.calls.at(-1)).toEqual(['ecs','StopInstance','--InstanceId','i-demo','--StoppedMode','KeepCharging','--profile','work','--region','cn-shanghai']);
 await t.cli.run('aliyun.swas.reboot',swas,{},'work');
 expect(t.calls.at(-1)?.slice(0,4)).toEqual(['swas-open','RebootInstance','--InstanceId','abcdef1234']);
 await expect(t.cli.run('aliyun.ecs.stop','region:cn-shanghai',{},'work')).rejects.toMatchObject({code:'INVALID_RESOURCE'});
 await expect(t.cli.run('aliyun.ecs.read',swas,{},'work')).rejects.toMatchObject({code:'INVALID_RESOURCE'});
 await expect(t.cli.run('aliyun.ecs.delete',ecs,{},'work')).rejects.toMatchObject({code:'UNKNOWN_CAPABILITY'});
 expect(await t.cli.run('aliyun.domain.read','domain:example.com',{},'work')).toEqual({domain:'example.com',expires_at:'2027-03-28',auto_renew:false});
});
it('connects without a vault token, requires approval for management, and revokes immediately',async()=>{
 const t=fixture();
 const c=await t.gateway.connectCli({provider:'aliyun',cli:'aliyun',profile:'work',resources:[ecs,'region:cn-shanghai','domain:example.com']},'owner');
 expect(c).toMatchObject({cliProfile:'work',account:'12345',cliName:'aliyun',driverId:'aliyun-cli',custody:'cli-profile'});
 // 写操作默认关闭：要验证管理路径，先像用户那样在连接详情里打开。
 const all=t.gateway.catalog().filter(x=>x.provider==='aliyun').map(x=>x.id);
 t.gateway.setPolicy({connectionId:c.id,capabilities:all},'owner');
 expect(readdirSync(join(t.root,'vault'))).toEqual([]);
 expect(t.gateway.search({sessionId:'session',turnId:'turn'}).map(x=>x.capability)).toContain('aliyun.ecs.stop');
 const raw={connectionId:c.id,capabilityId:'aliyun.ecs.stop',resource:ecs};
 await expect(t.gateway.invoke({sessionId:'session',turnId:'t'},raw)).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 await expect(t.gateway.invoke({sessionId:'session',turnId:'t',approve:async()=>false},raw)).rejects.toMatchObject({code:'APPROVAL_DENIED'});
 expect(t.calls.filter(a=>a[1]==='StopInstance')).toHaveLength(0);
 const result=await t.gateway.invoke({sessionId:'session',turnId:'t',approve:async r=>{expect(r.action).toContain('work');expect(r.action).toContain('中断服务');return true;}},raw);
 expect(result.result).toMatchObject({action:'stop',instanceId:'i-demo'});
 expect(t.calls.filter(a=>a[1]==='StopInstance')).toHaveLength(1);
 expect(JSON.stringify(result)).not.toContain('SECRET');
 await expect(t.gateway.invoke({sessionId:'session',turnId:'t'}, {...raw,resource:swas})).rejects.toMatchObject({code:'INVALID_RESOURCE'});
 await expect(t.gateway.invoke({sessionId:'session',turnId:'t'}, {...raw,input:{profile:'other'}})).rejects.toMatchObject({code:'INVALID_INPUT'});
 t.gateway.disconnect(c.id,'owner');
 await expect(t.gateway.invoke({sessionId:'session',turnId:'t',approve:async()=>true},raw)).rejects.toMatchObject({code:'CONNECTION_DISCONNECTED'});
});
it('rechecks account and connection after approval, refuses a profile switched externally',async()=>{
 const t=fixture();const c=await t.gateway.connectCli({provider:'aliyun',cli:'aliyun',profile:'work',resources:[ecs]},'owner');
 t.gateway.setPolicy({connectionId:c.id,capabilities:t.gateway.catalog().filter(x=>x.provider==='aliyun').map(x=>x.id)},'owner');
 const raw={connectionId:c.id,capabilityId:'aliyun.ecs.start',resource:ecs};
 t.setIdentity('99999');
 await expect(t.gateway.invoke({sessionId:'s',turnId:'t',approve:async()=>true},raw)).rejects.toMatchObject({code:'CLI_ACCOUNT_CHANGED'});
 expect(t.calls.filter(a=>a[1]==='StartInstance')).toHaveLength(0);
 t.setIdentity('12345');
 await expect(t.gateway.invoke({sessionId:'s',turnId:'t',approve:async()=>{t.gateway.disconnect(c.id,'owner');return true;}},raw)).rejects.toMatchObject({code:'CONNECTION_CHANGED'});
 expect(t.calls.filter(a=>a[1]==='StartInstance')).toHaveLength(0);
});
it('allows regional inventory reads without granting any instance management',async()=>{
 const t=fixture();const c=await t.gateway.connectCli({provider:'aliyun',cli:'aliyun',resources:['region:cn-shanghai']},'owner');
 const caps=t.gateway.search({sessionId:'s',turnId:'t'}).map(x=>x.capability);
 expect(caps).toContain('aliyun.ecs.list');expect(caps).not.toContain('aliyun.ecs.start');
 await expect(t.gateway.invoke({sessionId:'s',turnId:'t'},{connectionId:c.id,capabilityId:'aliyun.ecs.start',resource:ecs})).rejects.toMatchObject({code:'POLICY_DENIED'});
 expect((await t.gateway.invoke({sessionId:'s',turnId:'t'},{connectionId:c.id,capabilityId:'aliyun.ecs.list',resource:'region:cn-shanghai'})).result).toMatchObject({total:1});
});
it('returns typed errors and never propagates private stderr; cancellation spawns nothing',async()=>{
 let count=0;
 const cli=new AliyunCli({run:async()=>{count++;throw Object.assign(new Error('private'),{stderr:'SECRET InvalidSecurityToken'});}});
 await expect(cli.identity('pi-agent')).rejects.toMatchObject({code:'CLI_NOT_AUTHORIZED',message:'CLI_NOT_AUTHORIZED'});
 await expect(cli.run('aliyun.ecs.stop',ecs,{},'work',AbortSignal.abort())).rejects.toMatchObject({code:'CANCELLED'});
 expect(count).toBe(1);
});

// 回归：阿里云 OAuth 令牌过期时，regions() / domain.read 并发跑两个 aliyun 进程会互相刷新并写坏 ~/.aliyun/config.json。
it('同一 profile 的 aliyun CLI 调用严格串行（最大并发为 1），不同 profile 互不阻塞',async()=>{
 const active=new Map<string,number>();
 const peak=new Map<string,number>();
 let totalActive=0,totalPeak=0;
 const cli=new AliyunCli({run:async(_file,args)=>{
  const p=args[args.indexOf('--profile')+1]??'default';
  const next=(active.get(p)??0)+1;
  active.set(p,next);
  peak.set(p,Math.max(peak.get(p)??0,next));
  totalActive++;totalPeak=Math.max(totalPeak,totalActive);
  await new Promise(r=>setTimeout(r,60));
  active.set(p,(active.get(p)??1)-1);
  totalActive--;
  if(args[1]==='DescribeRegions')return {stdout:JSON.stringify({Regions:{Region:[{RegionId:'cn-shanghai',LocalName:'上海'}]}})} ;
  return {stdout:JSON.stringify({Regions:[{RegionId:'cn-shanghai',LocalName:'上海'}]})};
 }});
 await Promise.all([cli.regions('pi-agent'),cli.regions('work')]);
 expect(peak.get('pi-agent')).toBe(1);
 expect(peak.get('work')).toBe(1);
 // 两个不同 profile 各自串行，但彼此之间可以并发。
 expect(totalPeak).toBe(2);
});
