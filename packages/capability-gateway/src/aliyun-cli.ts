/** Official Aliyun CLI bridge. Credentials stay with aliyun; no shell or caller-supplied flags. */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {CliCredentials} from './cli-credentials.js';
import {GatewayError,resourceId,text} from './contracts.js';

export const ALIYUN_HINT='安装：brew install aliyun-cli；登录：aliyun configure --mode OAuth --profile pi-agent；域名查询需安装：aliyun plugin install --name aliyun-cli-domain。';
export interface AliyunProfile {name:string;region:string}
type Runner=(file:string,args:string[],options:{timeout:number;maxBuffer:number;encoding:'utf8';signal?:AbortSignal;env:NodeJS.ProcessEnv})=>Promise<{stdout:string}>;
const nativeRun=promisify(execFile) as Runner;
const regionPattern=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;
export function aliyunProfile(value:unknown):string {
 const name=text(value??'pi-agent',64);
 if(!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)||name.includes('..'))throw new GatewayError('INVALID_PROFILE');
 return name;
}
const FIELDS=['InstanceId','InstanceName','RegionId','ZoneId','Status','BusinessStatus','ExpiredTime','CreationTime','InstanceChargeType','ChargeType','InstanceType','Cpu','Memory','PublicIpAddress','PublicIpAddresses','PrivateIpAddress','PrivateIpAddresses'];
function instanceView(item:Record<string,unknown>){return Object.fromEntries(FIELDS.filter(k=>k in item).map(k=>[k,item[k]]));}
const domainView=(item:Record<string,unknown>)=>Object.fromEntries(['domain','status','audit_status','expires_at','expires_in_days','auto_renew','dns','registered_at','registrar'].filter(k=>k in item).map(k=>[k,item[k]]));
function items(data:any,product:'ecs'|'swas'):Record<string,unknown>[] {
 const rows=product==='ecs'?data.Instances?.Instance:data.Instances;
 if(!Array.isArray(rows))throw new GatewayError('INVALID_UPSTREAM');
 return rows;
}
export function aliyunCommand(id:string):string|undefined {
 const [,kind,action]=id.split('.');
 if(!id.startsWith('aliyun.'))return undefined;
 if(kind==='region')return 'ecs DescribeRegions / swas-open ListRegions';
 if(kind==='domain')return 'domain detail';
 if(kind==='ecs'||kind==='swas')return `${kind==='ecs'?'ecs':'swas-open'} ${action==='list'||action==='read'?(kind==='ecs'?'DescribeInstances':'ListInstances'):({start:'StartInstance',stop:'StopInstance',reboot:'RebootInstance'} as Record<string,string>)[action]??''}`;
 return undefined;
}
export class AliyunCli {
 private readonly profileQueues=new Map<string,Promise<void>>();
 constructor(private options:{run?:Runner;timeoutMs?:number}={}){}
 /** 同一 profile 串行调用 aliyun CLI，避免 OAuth 令牌过期时并发刷新互相写坏 ~/.aliyun/config.json。 */
 private async withProfileLock<T>(profile:string,work:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
  if(signal?.aborted)throw new GatewayError('CANCELLED');
  const prev=this.profileQueues.get(profile)??Promise.resolve();
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const tail=prev.catch(()=>{}).then(()=>gate);
  this.profileQueues.set(profile,tail);
  try{
   await prev.catch(()=>{});
   if(signal?.aborted)throw new GatewayError('CANCELLED');
   return await work();
  }finally{
   release();
   if(this.profileQueues.get(profile)===tail)this.profileQueues.delete(profile);
  }
 }
 private async exec(args:string[],signal?:AbortSignal):Promise<string>{
  if(signal?.aborted)throw new GatewayError('CANCELLED');
  try{
   const result=await (this.options.run??nativeRun)(new CliCredentials().resolveExecutable('aliyun'),args,{timeout:this.options.timeoutMs??15000,maxBuffer:240*1024,encoding:'utf8',signal,env:{...process.env,ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE:'1'}});
   return result.stdout;
  }catch(error){
   const e=error as {code?:string;name?:string;killed?:boolean;stderr?:string;stdout?:string};
   if(e.name==='AbortError')throw new GatewayError(signal?.aborted?'CANCELLED':'TIMEOUT');
   if(e.code==='ENOENT'||e.code==='EACCES')throw new GatewayError('CLI_NOT_INSTALLED');
   if(e.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')throw new GatewayError('RESULT_TOO_LARGE');
   if(e.killed)throw new GatewayError('TIMEOUT');
   const diagnostic=(e.stderr??'')+(e.stdout??'');
   if(/Domain.Cli.UseAliyunDomain|not a valid api|unknown.*command|plugin.*not.*install/i.test(diagnostic))throw new GatewayError('CLI_COMMAND_UNAVAILABLE');
   if(/InvalidAccessKey|InvalidSecurityToken|InvalidToken|TokenExpired|unknown profile|configure.*failed|not.*authorized|OAuth.*expired/i.test(diagnostic))throw new GatewayError('CLI_NOT_AUTHORIZED');
   if(/Forbidden|Unauthorized|NoPermission/i.test(diagnostic))throw new GatewayError('AUTH_FAILED');
   throw new GatewayError('UPSTREAM_FAILED');
  }
 }
 private async call(args:string[],profile:string,region='cn-hangzhou',signal?:AbortSignal):Promise<any>{
  if(!regionPattern.test(region))throw new GatewayError('INVALID_RESOURCE');
  const safeProfile=aliyunProfile(profile);
  const stdout=await this.withProfileLock(safeProfile,()=>this.exec([...args,'--profile',safeProfile,'--region',region],signal),signal);
  try{return JSON.parse(stdout);}catch{throw new GatewayError('INVALID_UPSTREAM');}
 }
 /** configure list is the CLI's masked table, never configure get or the credential file. */
 async profiles():Promise<AliyunProfile[]>{
  const table=await this.exec(['configure','list']);
  return table.split('\n').flatMap(line=>{
   const cols=line.split('|').map(x=>x.trim());
   if(cols.length<4||cols[0]==='Profile'||cols[2]!=='Valid')return [];
   const name=cols[0].replace(/\s*\*$/,'');
   try{return [{name:aliyunProfile(name),region:regionPattern.test(cols[3])?cols[3]:'cn-hangzhou'}];}catch{return [];}
  }).slice(0,20);
 }
 async probe(){
  const base={cli:'aliyun',provider:'aliyun',label:'阿里云 CLI',hint:ALIYUN_HINT};
  try{
   const profiles=await this.profiles();
   if(!profiles.length)return {...base,detected:false,reason:'not-authorized',profiles:[]};
   // The selected profile is verified again on connect; this is only a login hint.
   return {...base,detected:true,profiles,account:profiles.map(p=>p.name).join(' · ')};
  }catch(e){return {...base,detected:false,profiles:[],reason:e instanceof GatewayError&&e.code==='CLI_NOT_INSTALLED'?'not-installed':'not-authorized'};}
 }
 async identity(profile:string,signal?:AbortSignal):Promise<string>{
  const data=await this.call(['sts','GetCallerIdentity'],profile,'cn-hangzhou',signal);
  if(typeof data.AccountId!=='string'||!/^\d{1,32}$/.test(data.AccountId))throw new GatewayError('AUTH_FAILED');
  return data.AccountId;
 }
 async regions(profile:string,signal?:AbortSignal):Promise<{id:string;name:string;products:string[]}[]>{
  const [ecs,swas]=await Promise.all([this.call(['ecs','DescribeRegions'],profile,'cn-hangzhou',signal),this.call(['swas-open','ListRegions'],profile,'cn-hangzhou',signal)]);
  const all=new Map<string,{id:string;name:string;products:string[]}>();
  for(const [product,rows] of [['ecs',ecs.Regions?.Region],['swas',swas.Regions]] as const){
   if(!Array.isArray(rows))throw new GatewayError('INVALID_UPSTREAM');
   for(const row of rows)if(typeof row.RegionId==='string'&&regionPattern.test(row.RegionId)){
    const prior:{id:string;name:string;products:string[]}=all.get(row.RegionId)??{id:row.RegionId,name:typeof row.LocalName==='string'?row.LocalName:row.RegionId,products:[]};
    prior.products.push(product);all.set(row.RegionId,prior);
   }
  }
  return [...all.values()];
 }
 async listResources(profile:string,region?:string):Promise<string[]>{
  profile=aliyunProfile(profile);
  const profiles=await this.profiles();
  const selected=profiles.find(p=>p.name===profile);
  if(!selected)throw new GatewayError('CLI_NOT_AUTHORIZED');
  const regions=await this.regions(profile);
  const target=region??selected.region;
  if(!regions.some(r=>r.id===target))throw new GatewayError('INVALID_RESOURCE');
  const out=regions.map(r=>'region:'+r.id);
  // A resource read failure is surfaced; never label a partial inventory as complete.
  for(const product of regions.find(r=>r.id===target)!.products){
   const result=await this.run(`aliyun.${product}.list`,'region:'+target,{},profile) as {instances:Record<string,unknown>[]};
   for(const row of result.instances)out.push(`${product}:${target}:${row.InstanceId}`);
  }
  // Domain permission/plugin is optional for a compute-only account. Query separately in the UI.
  return [...new Set(out)];
 }
 async domains(profile:string):Promise<string[]>{
  const out:string[]=[];
  for(let page=1;page<=100;page++){
   const data=await this.call(['domain','list','--page',String(page),'--limit','100'],profile);
   if(!Array.isArray(data.domains)||!Number.isInteger(data.total))throw new GatewayError('INVALID_UPSTREAM');
   for(const row of data.domains)out.push(resourceId('aliyun','domain:'+row.domain));
   if(out.length>=data.total)return out;
  }
  throw new GatewayError('RESULT_TOO_LARGE');
 }
 async run(id:string,resource:string,input:Record<string,unknown>,profile:string,signal?:AbortSignal):Promise<unknown>{
  resourceId('aliyun',resource);profile=aliyunProfile(profile);
  const [,kind,action]=id.split('.');
  if(!id.startsWith('aliyun.')||!aliyunCommand(id))throw new GatewayError('UNKNOWN_CAPABILITY');
  if(kind==='domain'){
   if(action!=='read'||!resource.startsWith('domain:'))throw new GatewayError('INVALID_RESOURCE');
   const domain=resource.slice(7);
   const [detail,listing]=await Promise.all([this.call(['domain','detail','--domain',domain],profile,'cn-hangzhou',signal),this.call(['domain','list','--domain',domain,'--limit','100'],profile,'cn-hangzhou',signal)]);
   const summary=listing.domains?.find((d:Record<string,unknown>)=>d.domain===domain);
   return domainView({...detail,...(summary??{})});
  }
  if(kind==='region'){
   if(id!=='aliyun.region.read'||!resource.startsWith('region:'))throw new GatewayError('INVALID_RESOURCE');
   return (await this.regions(profile,signal)).filter(r=>r.id===resource.slice(7));
  }
  if(kind!=='ecs'&&kind!=='swas')throw new GatewayError('UNKNOWN_CAPABILITY');
  const list=action==='list';
  if(!resource.startsWith((list?'region':kind)+':'))throw new GatewayError('INVALID_RESOURCE');
  const [,region,instance]=resource.split(':');
  const product=kind==='ecs'?'ecs':'swas-open';
  if(list||action==='read'){
   const rows:Record<string,unknown>[]=[];let next='';
   for(let page=1;page<=100;page++){
    const args=[product,kind==='ecs'?'DescribeInstances':'ListInstances','--RegionId',region,...(instance?['--InstanceIds',JSON.stringify([instance])]:[]),...(kind==='ecs'?['--MaxResults','100',...(next?['--NextToken',next]:[])]:['--PageSize','100','--PageNumber',String(page)])];
    const data=await this.call(args,profile,region,signal);const batch=items(data,kind);rows.push(...batch.map(instanceView));
    if(kind==='ecs'){next=data.NextToken??'';if(!next) return {instances:rows,total:rows.length};}
    else if(rows.length>=data.TotalCount||!batch.length)return {instances:rows,total:rows.length};
   }
   throw new GatewayError('RESULT_TOO_LARGE');
  }
  const api=({start:'StartInstance',stop:'StopInstance',reboot:'RebootInstance'} as Record<string,string>)[action];
  if(!api||!instance)throw new GatewayError('UNKNOWN_CAPABILITY');
  // No force flag, economical mode, resizing, deletion or purchase. Exactly one instance; no retries.
  const result=await this.call([product,api,'--InstanceId',instance,...(kind==='ecs'&&action==='stop'?['--StoppedMode','KeepCharging']:[])],profile,region,signal);
  return {requestId:result.RequestId,instanceId:instance,region,action};
 }
}
