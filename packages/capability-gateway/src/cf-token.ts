/**
 * Cloudflare 官方 CLI（cf）不导出自有登录令牌：凭据保存在加密的 default.enc 里，
 * `cf auth` 也没有 token/config 取值子命令。所以导入 cf 连接时，平台用已登录的 cf
 * 创建一个专属自己的 API Token——按平台实际用到的能力限定权限、带过期时间——存进
 * 平台凭据库；之后一律走 REST，cf 的登录态不被复制、不被读取。
 * 参数固定、不经 shell、有超时与输出上限；失败收敛为 CLI_* 错误码，不回传 stderr 原文。
 */
import {execFile} from 'node:child_process';
import {tmpdir,userInfo} from 'node:os';
import {promisify} from 'node:util';
import {GatewayError} from './contracts.js';

const execute=promisify(execFile) as (file:string,args:string[],options:{timeout?:number;maxBuffer?:number;encoding:'utf8';env?:NodeJS.ProcessEnv;cwd?:string})=>Promise<{stdout:string}>;
const MAX_BYTES=240*1024;

/** 平台用到的 Cloudflare 能力 → 需要的最小权限组。写权限只在调用时由审批兜底。 */
const PERMISSION_GROUPS=[
 {name:'Zone Read',scope:'zone'},
 {name:'DNS Read',scope:'zone'},
 {name:'DNS Write',scope:'zone'},
 {name:'Workers Scripts Read',scope:'account'},
 {name:'Pages Read',scope:'account'},
 {name:'Pages Write',scope:'account'},
 // 账号级读 Web Analytics（真人访客），区域级读请求统计。
 {name:'Account Analytics Read',scope:'account'},
 {name:'Analytics Read',scope:'zone'}
] as const;

export interface CfLogin {authenticated:boolean;email?:string}
export interface PlatformToken {token:string;tokenId:string;expiresAt:string}
export type CfRunner=(file:string,args:string[],options:{timeoutMs:number})=>Promise<{stdout:string}>;

export interface CloudflareCliTokensOptions {
  run?:CfRunner;
  /** 可执行文件名，默认为官方的 cf。 */
  command?:string;
  home?:string;
  env?:NodeJS.ProcessEnv;
  timeoutMs?:number;
  /** 平台令牌有效期（天）。到期后需要重新导入，平台不会续期。 */
  validityDays?:number;
  now?:()=>number;
}

export class CloudflareCliTokens {
  private groups?:Map<string,string>;
  constructor(private readonly options:CloudflareCliTokensOptions={}){}

  /** 只读登录态：cf auth whoami 不会返回令牌。 */
  async login():Promise<CfLogin>{
   const data=await this.json(['auth','whoami'],{retry:true});
   if(!data||typeof data!=='object'||Array.isArray(data))throw new GatewayError('CLI_OUTPUT_INVALID');
   const view=data as {authenticated?:unknown;email?:unknown};
   if(view.authenticated!==true)return {authenticated:false};
   return {authenticated:true,...(typeof view.email==='string'?{email:view.email.slice(0,200)}:{})};
  }

  /** 连接可选的资源：账号与域名区域，供用户选择。 */
  async listResources():Promise<string[]>{
   const zones=await this.json(['zones','list'],{retry:true});
   if(!Array.isArray(zones))throw new GatewayError('CLI_OUTPUT_INVALID');
   const out:string[]=[];
   for(const zone of zones){
    const view=zone as {id?:unknown;account?:{id?:unknown}};
    if(isId(view.id))out.push('zone:'+view.id);
    if(isId(view.account?.id))out.push('account:'+view.account.id);
   }
   return [...new Set(out)];
  }

  /** 只给到资源范围内的账号级权限找一个账号 ID；domain 来自 zone 资源时由调用方提供。 */
  async accountOf(resources:string[]):Promise<string>{
   const own=resources.map(value=>/^account:([a-f0-9]{32})$/.exec(value)?.[1]).find(Boolean);
   if(own)return own;
   const listed=(await this.listResources()).map(value=>/^account:([a-f0-9]{32})$/.exec(value)?.[1]).find(Boolean);
   if(!listed)throw new GatewayError('CLI_NO_RESOURCES');
   return listed;
  }

  /** 用已登录的 cf 建一个平台专属令牌：只覆盖给定的账号与域名区域。 */
  async create(input:{accountId:string;zones:string[];name:string}):Promise<PlatformToken>{
   if(!isId(input.accountId))throw new GatewayError('INVALID_RESOURCE');
   const zones=[...new Set(input.zones.filter(isId))];
   if(!zones.length&&!isId(input.accountId))throw new GatewayError('INVALID_RESOURCE');
   const groups=await this.permissionGroups();
   const policies=[
    ...PERMISSION_GROUPS.filter(group=>group.scope==='account').flatMap(group=>{
     const id=groups.get(group.name);return id?[{effect:'allow',permission_groups:[{id}],resources:{[`com.cloudflare.api.account.${input.accountId}`]:'*'}}]:[];
    }),
    ...(zones.length?PERMISSION_GROUPS.filter(group=>group.scope==='zone').flatMap(group=>{
     const id=groups.get(group.name);return id?[{effect:'allow',permission_groups:[{id}],resources:Object.fromEntries(zones.map(zone=>[`com.cloudflare.api.account.zone.${zone}`,'*']))}]:[];
    }):[])
   ];
   if(!policies.length)throw new GatewayError('CLI_UNSUPPORTED');
   const expiresOn=this.expiryDate();
   const created=await this.json(['accounts','tokens','create','--name',input.name.slice(0,60),'--policies',JSON.stringify(policies),'--expires-on',expiresOn]);
   const view=created as {id?:unknown;value?:unknown}|null;
   if(!view||!isId(view.id)||typeof view.value!=='string'||view.value.length<20)throw new GatewayError('CLI_OUTPUT_INVALID');
   return {token:view.value,tokenId:view.id,expiresAt:expiresOn};
  }

  /** 撤销平台自己建的令牌（刷新或断开时用）。 */
  async revoke(tokenId:string):Promise<void>{
   if(!isId(tokenId))throw new GatewayError('INVALID_INPUT');
   await this.json(['accounts','tokens','delete',tokenId,'--force']);
  }

  /** Cloudflare 只接受 "2005-12-30T01:02:03Z" 这种秒级 ISO，不接受纯日期。 */
  private expiryDate():string{
   const now=this.options.now??Date.now;
   const days=this.options.validityDays??90;
   return new Date(now()+days*86_400_000).toISOString().slice(0,19)+'Z';
  }

  private async permissionGroups():Promise<Map<string,string>>{
   if(this.groups)return this.groups;
   const list=await this.json(['accounts','tokens','permission-groups','list'],{retry:true});
   const groups=new Map<string,string>();
   for(const group of Array.isArray(list)?list:[]){
    const view=group as {id?:unknown;name?:unknown};
    if(isId(view.id)&&typeof view.name==='string'&&PERMISSION_GROUPS.some(x=>x.name===view.name))groups.set(view.name,view.id);
   }
   // 权限组是 Cloudflare 全局常量，进程内缓存，不用每次连接都再拉一遍（这个查词实测要 2–12s）。
   if(groups.size)this.groups=groups;
   return groups;
  }

  /**
   * 跑一条 cf 子命令并解 JSON。cf 自己会回包小网络错误（`APIError fetch failed`），
   * 所以只读命令允许重试一次；create / delete 不重试，避免失败重放造成多建一个令牌。
   */
  private async json(args:string[],options:{retry?:boolean}={}):Promise<unknown>{
   const env:{[key:string]:string|undefined}={...process.env,CF_NO_UPDATE_NOTIFIER:'1',DO_NOT_TRACK:'1',NO_COLOR:'1'};
   // 沙箱会改写 $HOME；cf 的登录态在账户家目录里，所以显式指定。
   if(!this.options.home&&userInfo().homedir)env['HOME']=userInfo().homedir;
   const attempts=options.retry?2:1;
   let stdout='';
   for(let attempt=1;attempt<=attempts;attempt++)try{
    const result=await (this.options.run??((file,argv,options)=>execute(file,argv,{timeout:options.timeoutMs,maxBuffer:MAX_BYTES,encoding:'utf8',env,cwd:tmpdir()})))(this.options.command??'cf',[...args,'-q'],{timeoutMs:this.options.timeoutMs??20000});
    stdout=result.stdout;break;
   }catch(error){
    const code=(error as {code?:unknown}).code;
    if(code==='ENOENT'||code==='EACCES')throw new GatewayError('CLI_UNAVAILABLE');
    if((error as {killed?:unknown}).killed||code==='ETIMEDOUT')throw new GatewayError('CLI_TIMEOUT');
    if(attempt<attempts)continue;
    throw new GatewayError('CLI_NOT_SIGNED_IN');
   }
   const body=stdout.trim();
   if(!body)throw new GatewayError('CLI_OUTPUT_INVALID');
   try{return JSON.parse(body);}catch{throw new GatewayError('CLI_OUTPUT_INVALID');}
  }
}

function isId(value:unknown):value is string{return typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);}
