import type {Capability,CapabilityTransport,Provider,ResourceKind,Risk,Service} from './contracts.js';
const str={type:'string',minLength:1,maxLength:10000};
function capability(provider:Provider,resource:string,action:string,title:string,risk:Risk='read',properties:Record<string,unknown>={},required:string[]=[],kind?:ResourceKind):Capability{
 const resourceKind:ResourceKind=kind??(provider==='github'?'repo':resource==='zone'||resource==='dns'?'zone':'account');
 const transport:CapabilityTransport=(provider==='google'||provider==='aliyun')?'cli':'rest';
 // The bridge spawns a process, so it gets a little more headroom than a plain HTTP read.
 return {id:`${provider}.${resource}.${action}`,provider,title,risk,resourceKind,timeoutMs:transport==='cli'?30000:20000,transport,inputSchema:{type:'object',additionalProperties:false,properties,required}};
}
const ALIYUN_CAPABILITIES:Capability[]=[
 capability('aliyun','region','read','查看阿里云地域','read',{},[],'region'),
 capability('aliyun','domain','read','查看域名状态与到期时间','read',{},[],'domain'),
 ...(['ecs','swas'] as const).flatMap(kind=>[
  capability('aliyun',kind,'list',`列出${kind==='ecs'?' ECS ':'轻量应用服务器'}实例与到期时间`,'read',{},[],'region'),
  capability('aliyun',kind,'read',`查看${kind==='ecs'?' ECS ':'轻量服务器'}实例`,'read',{},[],kind),
  ...(['start','stop','reboot'] as const).map(action=>capability('aliyun',kind,action,`${({start:'启动',stop:'停止',reboot:'重启'})[action]}${kind==='ecs'?' ECS ':'轻量服务器'}实例`,'write',{},[],kind)),
 ]),
];
export const CATALOG:Capability[]=[
 ...ALIYUN_CAPABILITIES,
 capability('github','repo','read','读取仓库'),capability('github','pr','read','读取拉取请求'),
 capability('github','issue','read','读取议题'),capability('github','workflow','read','读取工作流运行'),capability('github','release','read','读取发布'),
 capability('github','pr','create','创建拉取请求','write',{title:str,head:str,base:str,body:str,draft:{type:'boolean'}},['title','head','base']),
 capability('github','release','create','创建发布','write',{tag_name:str,name:str,body:str,draft:{type:'boolean'},prerelease:{type:'boolean'}},['tag_name']),
 capability('cloudflare','zone','read','读取域名区域'),capability('cloudflare','dns','read','读取 DNS 记录'),
 capability('cloudflare','workers','read','读取 Workers'),capability('cloudflare','pages','read','读取 Pages 项目'),
 capability('cloudflare','deployment','read','读取 Pages 部署','read',{project:{type:'string',pattern:'^[a-z0-9-]{1,58}$'}},['project']),
 capability('cloudflare','dns','update','修改 DNS 记录','write',{recordId:{type:'string',pattern:'^[a-f0-9]{32}$'},type:{type:'string',enum:['A','AAAA','CNAME','TXT','MX','NS','SRV','CAA']},name:{...str,maxLength:253},content:{...str,maxLength:4096},ttl:{type:'integer',minimum:1,maximum:86400},proxied:{type:'boolean'},priority:{type:'integer',minimum:0,maximum:65535}},['recordId','type','name','content']),
 capability('cloudflare','deployment','create','部署 Pages 已连接仓库的最新提交','write',{project:{type:'string',pattern:'^[a-z0-9-]{1,58}$'},branch:{type:'string',pattern:'^[A-Za-z0-9_./-]{1,200}$'}},['project','branch']),
 // Google: read-only first batch, executed through the official gwscli by fixed argv only.
 capability('google','calendar','events','读取日历事件','read',{timeMin:{type:'string',minLength:10,maxLength:40},timeMax:{type:'string',minLength:10,maxLength:40},maxResults:{type:'integer',minimum:1,maximum:50},q:{type:'string',minLength:1,maxLength:200},singleEvents:{type:'boolean'}},[],'calendar'),
 capability('google','calendar','event','读取单个日程','read',{eventId:str},['eventId'],'calendar'),
 capability('google','mailbox','threads','搜索邮件会话','read',{query:{type:'string',minLength:1,maxLength:200},maxResults:{type:'integer',minimum:1,maximum:50}},[],'mailbox')
];
// No generic execute, arbitrary URL, shell, Code Mode, or third-party MCP dispatch.
// 目录版本：增删或改变能力语义时 +1。连接建立时把版本写进 ConnectionPolicy，
// 新增能力因此不会自动出现在已授权连接里（P0-a）。
export const CATALOG_VERSION=1;
// A service is connectable only when it offers an auth-bearing entry: CLI login, MCP with auth, or an API token.
export const SERVICES:Service[]=[
 {id:'github',name:'GitHub',description:'仓库、Issue、PR 与发布',modes:[
  {kind:'cli',label:'GitHub CLI',available:true},
  {kind:'api',label:'访问令牌',available:true},
 ]},
 {id:'cloudflare',name:'Cloudflare',description:'域名、DNS、Workers 与 Pages',modes:[
  {kind:'cli',label:'Cloudflare CLI',available:true},
  {kind:'api',label:'访问令牌',available:true},
 ]},
 // Google is connected through the official CLI, which reaches Workspace over Google's MCP services.
 // The platform runs a fixed argv whitelist and never holds the Google token. Send is not enabled yet.
 {id:'google',name:'Google',description:'日历与邮件',modes:[
  {kind:'cli',label:'Google Workspace CLI',available:true},
  {kind:'mcp',label:'官方远端 MCP',available:false,note:'后续阶段'},
 ]},
 {id:'aliyun',name:'阿里云',description:'ECS、轻量服务器与域名',modes:[{kind:'cli',label:'阿里云 CLI',available:true}]},
];
export const CONNECTORS=SERVICES.map(s=>({id:s.id,name:s.name,installed:true,transport:(s.id==='google'||s.id==='aliyun'?'cli':'rest') as CapabilityTransport}));
export function serviceOf(provider:Provider):Service|undefined{return SERVICES.find(s=>s.id===provider);}
export function modeLabel(provider:Provider,mode:'cli'|'mcp'|'api'):string{return serviceOf(provider)?.modes.find(m=>m.kind===mode)?.label??mode;}
