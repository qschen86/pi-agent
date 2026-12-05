/**
 * Bridge to an official CLI that owns its own OAuth tokens (`gwscli`, the Google Workspace CLI).
 *
 * The platform never reads, stores or refreshes the Google token: the CLI keeps it encrypted in its
 * own store. We only run a fixed argv whitelist per capability, bound time and output, and parse
 * stdout JSON. No shell, no user- or model-supplied flags, no arbitrary command surface.
 *
 * Read-only by design for now: `gmail send_message` is deliberately absent, so no capability can
 * send mail before the platform-side preview approval exists.
 */
import {execFile} from 'node:child_process';
import {accessSync,constants,existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {GatewayError,resourceId,type BridgeCli,type Provider} from './contracts.js';

const run=promisify(execFile) as (file:string,args:string[],options:{timeoutMs:number;maxBuffer:number;encoding:'utf8';env?:NodeJS.ProcessEnv;signal?:AbortSignal})=>Promise<{stdout:string}>;

export interface BridgeProbe {
 cli:BridgeCli;provider:Provider;label:string;
 detected:boolean;
 /** Derived from the primary calendar id (usually the account address); never a token. */
 account?:string;
 reason?:'not-installed'|'not-authorized'|'command-unavailable';
 hint:string;
}

export const BRIDGE_SPECS:{[K in Exclude<BridgeCli,'aliyun'>]:{provider:Provider;label:string;hint:string}}={
 gwscli:{
  provider:'google',
  label:'Google Workspace CLI',
  hint:'在终端执行 curl -fsSL https://dl.google.com/workspace-cli/install.sh | bash 安装，运行 gwscli auth setup --oauth_client_file=<client_secret.json>，再用 gwscli auth login --bundle=readonly 只授予只读权限。',
 },
};

type Builder=(target:string,input:Record<string,unknown>)=>string[];

/** `--name=value`, the CLI's documented flag form; values are always serialized here, never spliced. */
function flag(name:string,value:unknown):string|undefined{
 if(value===undefined||value===null||value==='')return undefined;
 if(typeof value==='boolean')return `--${name}=${value?'true':'false'}`;
 if(typeof value==='number')return Number.isFinite(value)?`--${name}=${value}`:undefined;
 if(typeof value==='string')return `--${name}=${value}`;
 return undefined;
}
const flags=(...pairs:Array<string|undefined>)=>pairs.filter((x):x is string=>!!x);

/**
 * capabilityId -> fixed argv. Every argument is produced here from a validated input; a caller can
 * never add a flag, a service or a command. `gwscli <service> <action>` is the documented shape and
 * `gwscli <service> <action> --help` is the authority on flag names — a mismatch exits 3, which maps
 * to CLI_COMMAND_UNAVAILABLE instead of silently reading something else.
 */
const COMMANDS:Record<string,{service:string;action:string;label:string;builder:Builder}> = {
 'google.calendar.events':{
  service:'calendar',action:'list_events',label:'读取日历事件',
  builder:(target,input)=>['calendar','list_events',...flags(
   flag('calendarId',target),
   flag('timeMin',input.timeMin),
   flag('timeMax',input.timeMax),
   flag('maxResults',input.maxResults),
   flag('q',input.q),
   flag('singleEvents',input.singleEvents),
  )],
 },
 'google.calendar.event':{
  service:'calendar',action:'get_event',label:'读取单个日程',
  builder:(target,input)=>['calendar','get_event',...flags(
   flag('calendarId',target),
   flag('eventId',input.eventId),
  )],
 },
 'google.mailbox.threads':{
  service:'gmail',action:'search_threads',label:'搜索邮件会话',
  builder:(_target,input)=>['gmail','search_threads',...flags(
   flag('query',input.query),
   flag('pageSize',input.maxResults),
  )],
 },
};

export function bridgeCommand(capabilityId:string){const spec=COMMANDS[capabilityId];return spec?`${spec.service} ${spec.action}`:undefined;}

type Runner=(file:string,args:string[],options:{timeoutMs:number;maxBuffer:number;signal?:AbortSignal})=>Promise<{stdout:string}>;

function codeOf(error:unknown):unknown{return (error as {code?:unknown})?.code;}

function missing(error:unknown):boolean{
 const code=codeOf(error);
 return code==='ENOENT'||code==='EACCES'||code==='ENOTDIR';
}

/** Exit codes are the CLI's own contract: 2 auth, 3 validation, 4 discovery, 5 internal. */
function failure(error:unknown):GatewayError{
 if((error as {name?:unknown})?.name==='AbortError')return new GatewayError('CANCELLED');
 if(missing(error))return new GatewayError('CLI_NOT_INSTALLED');
 if(codeOf(error)==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')return new GatewayError('RESULT_TOO_LARGE');
 const code=codeOf(error);
 if(code===2)return new GatewayError('CLI_NOT_AUTHORIZED');
 if(code===3)return new GatewayError('CLI_COMMAND_UNAVAILABLE');
 if(code===1)return new GatewayError('UPSTREAM_FAILED');
 if(code===4||code===5)return new GatewayError('UPSTREAM_FAILED');
 const signal=(error as {signal?:unknown})?.signal;
 if(signal||(error as {killed?:boolean})?.killed)return new GatewayError('TIMEOUT');
 return new GatewayError('UPSTREAM_FAILED');
}

function calendarItems(data:unknown):{id?:unknown;primary?:unknown}[]{
 if(Array.isArray(data))return data as {id?:unknown;primary?:unknown}[];
 if(!data||typeof data!=='object')return [];
 const record=data as Record<string,unknown>;
 for(const key of ['items','calendars','calendarList','results','data'])if(Array.isArray(record[key]))return record[key] as {id?:unknown;primary?:unknown}[];
 return typeof record.id==='string'?[record as {id?:unknown;primary?:unknown}]:[];
}

/** The primary calendar id for a personal account is the account address itself. */
function primaryCalendar(data:unknown):string|undefined{
 const items=calendarItems(data);
 const primary=items.find(item=>item.primary===true)??items[0];
 const id=primary?.id;
 if(typeof id!=='string'||!id.includes('@')||id.endsWith('group.v.calendar.google.com'))return undefined;
 return id;
}

export class WorkspaceCli {
 private cache?:{expires:number;value:Promise<BridgeProbe>};
 constructor(private options:{run?:Runner;home?:string;env?:NodeJS.ProcessEnv;timeoutMs?:number;probeTimeoutMs?:number;ttlMs?:number;now?:()=>number;maxBuffer?:number}={}){}

 supports(capabilityId:string):boolean{return capabilityId in COMMANDS;}

 probe():Promise<BridgeProbe>{
  const now=this.options.now??Date.now;
  if(this.cache&&this.cache.expires>now())return this.cache.value;
  const value=this.read();
  this.cache={expires:now()+(this.options.ttlMs??15000),value};
  value.catch(()=>{this.cache=undefined;});
  return value;
 }

 /** Drop the cached probe so the settings page can re-read the CLI on demand. */
 invalidate(){this.cache=undefined;}

 /**
  * 调用前重新读一次当前登录账号（主日历 ID 就是账号地址）。
  * 不复用缓存：换账号是宿主看不见的事件，只能每次现查。拿不到稳定身份则返回 undefined。
  */
 async identity(signal?:AbortSignal):Promise<string|undefined>{
  if(signal?.aborted)throw new GatewayError('CANCELLED');
  try{
   const data=this.parse((await this.exec(['calendar','list_calendars'],this.options.probeTimeoutMs??15000,signal)).stdout);
   return primaryCalendar(data);
  }catch(e){
   if(signal?.aborted||(e as {name?:unknown})?.name==='AbortError')throw new GatewayError('CANCELLED');
   return undefined;
  }
 }

 async run(capabilityId:string,resource:string,input:Record<string,unknown>,signal?:AbortSignal):Promise<unknown>{
  const spec=COMMANDS[capabilityId];
  if(!spec)throw new GatewayError('UNKNOWN_CAPABILITY');
  if(signal?.aborted)throw new GatewayError('CANCELLED');
  const target=resource.slice(resource.indexOf(':')+1);
  const argv=spec.builder(target,input);
  let stdout:string;
  try{({stdout}=await this.exec(argv,this.options.timeoutMs??25000,signal));}catch(e){throw failure(e);}
  return this.parse(stdout);
 }

 /** Read-only: what the CLI's own authorization can actually reach. Failures are simply omitted. */
 async listResources():Promise<string[]>{
  const out:string[]=[];
  try{
   const data=this.parse((await this.exec(['calendar','list_calendars'],this.options.timeoutMs??20000)).stdout);
   for(const item of calendarItems(data))if(typeof item.id==='string'){
    const value='calendar:'+item.id;
    try{resourceId('google',value);out.push(value);}catch{/* skip malformed id */}
   }
  }catch{/* no calendar scope or not authorized */}
  try{
   await this.exec(COMMANDS['google.mailbox.threads'].builder('me',{query:'in:inbox',maxResults:1}),this.options.timeoutMs??20000);
   out.push('mailbox:me');
  }catch{/* no mail scope: do not offer it */}
  return [...new Set(out)];
 }

 private async read():Promise<BridgeProbe>{
  const spec=BRIDGE_SPECS.gwscli;
  const base={cli:'gwscli' as const,provider:spec.provider,label:spec.label,hint:spec.hint};
  const timeout=this.options.probeTimeoutMs??15000;
  try{await this.exec(['version'],this.options.probeTimeoutMs??5000);}
  catch(e){return {...base,detected:false,reason:missing(e)?'not-installed':'command-unavailable'};}
  // Calendar read proves both identity and scope; a mail-only login still counts as signed in.
  try{
   const data=this.parse((await this.exec(['calendar','list_calendars'],timeout)).stdout);
   const account=primaryCalendar(data);
   return {...base,detected:true,...(account?{account}:{})};
  }catch(e){
   if(missing(e))return {...base,detected:false,reason:'not-installed'};
   if(codeOf(e)===3)return {...base,detected:false,reason:'command-unavailable'};
  }
  try{
   await this.exec(COMMANDS['google.mailbox.threads'].builder('me',{query:'in:inbox'}),timeout);
   return {...base,detected:true};
  }catch(e){
   return {...base,detected:false,reason:missing(e)?'not-installed':codeOf(e)===3?'command-unavailable':'not-authorized'};
  }
 }

 private parse(stdout:string):unknown{
  const trimmed=stdout.trim();
  if(!trimmed)throw new GatewayError('INVALID_UPSTREAM');
  let data:unknown;
  try{data=JSON.parse(trimmed);}catch{throw new GatewayError('INVALID_UPSTREAM');}
  if(data&&typeof data==='object'&&Object.keys(data as Record<string,unknown>).length===1&&'error' in data)throw new GatewayError('UPSTREAM_FAILED');
  return data;
 }

 private async exec(args:string[],timeoutMs:number,signal?:AbortSignal):Promise<{stdout:string}>{
  const env=this.options.env?{...process.env,...this.options.env}:undefined;
  const maxBuffer=this.options.maxBuffer??240*1024;
  const runner=this.options.run??(async (f,a,o)=>run(this.resolveExecutable(f),a,{timeoutMs:o.timeoutMs,maxBuffer:o.maxBuffer,encoding:'utf8',...(o.signal?{signal:o.signal}:{}),...(env?{env}:{})}));
  return runner('gwscli',args,{timeoutMs,maxBuffer,...(signal?{signal}:{})});
 }

 /** GUI 进程的 PATH 经常只有系统目录；按常见安装位置找到可执行文件，仍以 argv 调用。 */
 private resolveExecutable(file:string):string{
  const env=this.options.env??process.env,home=this.options.home??homedir();
  const dirs=[...(env['PATH']??'').split(':'),'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin',join(home,'.local/bin'),join(home,'bin'),join(home,'.npm-global/bin')].filter(Boolean);
  for(const dir of dirs){const candidate=join(dir,file);try{accessSync(candidate,constants.X_OK);if(existsSync(candidate))return candidate;}catch{/* try next */}}
  return file;
 }
}
