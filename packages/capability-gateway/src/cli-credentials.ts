/**
 * Reads credentials the user already authorized in a local CLI.
 * gh: `gh auth token` returns the token, so the platform can import it directly.
 * cf: the official CLI keeps its OAuth credential encrypted and offers no way to export it,
 * so this module only probes the login state; the platform mints its own scoped token instead
 * (see cf-token.ts) and never reads the CLI's credential file.
 * Fixed argv, never a shell, bounded time, read-only.
 */
import {execFile} from 'node:child_process';
import {accessSync,constants,existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {GatewayError,type ImportCli,type Provider} from './contracts.js';

const run=promisify(execFile) as (file:string,args:string[],options:{timeout:number;encoding:'utf8';env?:NodeJS.ProcessEnv})=>Promise<{stdout:string}>;

export const CLI_SPECS:{[K in ImportCli]:{provider:Provider;label:string;authHint:string}}={
 gh:{provider:'github',label:'GitHub CLI',authHint:'在终端执行 gh auth login 后即可导入'},
 cf:{provider:'cloudflare',label:'Cloudflare CLI',authHint:'在终端执行 cf auth login 后即可连接；平台会另建一个专属令牌，不会复制 cf 的登录凭据'},
};

export interface CliProbe {
 cli:ImportCli;provider:Provider;label:string;
 /** True only when the CLI is installed and currently authorized. */
 detected:boolean;
 expiresAt?:string;
 reason?:'not-installed'|'not-authorized'|'credential-expired';
 account?:string;
}

export interface CliCredential {token:string;expiresAt?:string}

type Runner=(file:string,args:string[],options:{timeoutMs:number})=>Promise<{stdout:string}>;

export class CliCredentials {
 private cache=new Map<ImportCli,{expires:number;value:Promise<CliProbe>}>();
 constructor(private options:{run?:Runner;home?:string;env?:NodeJS.ProcessEnv;timeoutMs?:number;refreshTimeoutMs?:number;ttlMs?:number;now?:()=>number}={}){}

 async probe(cli:ImportCli):Promise<CliProbe>{
  if(!(cli in CLI_SPECS))throw new GatewayError('UNKNOWN_CLI');
  const now=this.options.now??Date.now;
  const hit=this.cache.get(cli);
  if(hit&&hit.expires>now())return hit.value;
  const value=this.read(cli);
  this.cache.set(cli,{expires:now()+(this.options.ttlMs??15000),value});
  try{return await value;}catch(e){this.cache.delete(cli);throw e;}
 }

 /** 清掉 CLI 探测缓存，供手动「重新读取本机登录」时强制重测。 */
 invalidate(cli?:ImportCli){if(cli)this.cache.delete(cli);else this.cache.clear();}

 /** Usable credential or a typed error; never returns a stale token. */
 async credential(cli:ImportCli):Promise<CliCredential>{
  this.cache.delete(cli);
  // cf 不导出自己的登录令牌；平台用自己的令牌，见 cf-token.ts。
  if(cli==='cf')throw new GatewayError('CLI_TOKEN_UNAVAILABLE');
  const probe=await this.read(cli);
  if(probe.detected)return {token:(probe as CliProbe&{token:string}).token};
  throw new GatewayError(probe.reason==='not-installed'?'CLI_NOT_INSTALLED':probe.reason==='credential-expired'?'CLI_CREDENTIAL_EXPIRED':'CLI_NOT_AUTHORIZED');
 }

 private async read(cli:ImportCli):Promise<CliProbe&{token?:string}>{
  const spec=CLI_SPECS[cli],base={cli,provider:spec.provider,label:spec.label};
  if(cli==='cf')return this.readCf(base);
  try{
   const {stdout}=await this.exec('gh',['auth','token','--hostname','github.com'],this.options.timeoutMs??5000);
   const token=stdout.trim();
   return token?{...base,detected:true,token}:{...base,detected:false,reason:'not-authorized'};
  }catch(e){return {...base,detected:false,reason:missing(e)?'not-installed':'not-authorized'};}
 }

 /** cf auth whoami 只暴露登录状态与邮箱；令牌由平台自己创建，不在此读取。 */
 private async readCf(base:{cli:ImportCli;provider:Provider;label:string}):Promise<CliProbe>{
  let stdout:string;
  try{({stdout}=await this.exec('cf',['auth','whoami'],this.options.timeoutMs??10000,{CF_NO_UPDATE_NOTIFIER:'1',DO_NOT_TRACK:'1',NO_COLOR:'1'}));}
  catch(e){return {...base,detected:false,reason:missing(e)?'not-installed':'not-authorized'};}
  let parsed:{authenticated?:unknown;email?:unknown};
  try{parsed=JSON.parse(stdout.trim());}catch{return {...base,detected:false,reason:'not-authorized'};}
  if(parsed?.authenticated!==true)return {...base,detected:false,reason:'not-authorized'};
  return {...base,detected:true,...(typeof parsed.email==='string'?{account:parsed.email.slice(0,200)}:{})};
 }

 private async exec(file:string,args:string[],timeoutMs:number,extraEnv?:NodeJS.ProcessEnv):Promise<{stdout:string}>{
  const env=this.options.env||extraEnv?{...process.env,...(extraEnv??{}),...(this.options.env??{})}:undefined;
  const runner=this.options.run??(async (f,a,o)=>run(this.resolveExecutable(f),a,{timeout:o.timeoutMs,encoding:'utf8',...(env?{env}:{})}));
  return runner(file,args,{timeoutMs});
 }
 /** GUI 进程的 PATH 经常只有系统目录；按常见安装位置找到可执行文件，仍以 argv 调用。 */
 resolveExecutable(file:string):string{
  if(file.includes('/'))return file;
  const env=this.options.env??process.env,home=this.options.home??homedir();
  const dirs=[...(env['PATH']??'').split(':'),'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin',join(home,'.local/bin'),join(home,'.npm-global/bin'),join(home,'.bun/bin')].filter(Boolean);
  for(const dir of dirs){const candidate=join(dir,file);try{accessSync(candidate,constants.X_OK);if(existsSync(candidate))return candidate;}catch{/* try next */}}
  return file;
 }
}

function missing(error:unknown):boolean{
 const code=(error as {code?:unknown})?.code;
 return code==='ENOENT'||code==='EACCES'||code==='ENOTDIR';
}
