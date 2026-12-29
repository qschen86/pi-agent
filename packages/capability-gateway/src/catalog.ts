import type {Capability,CapabilityTransport,Provider,ResourceKind,Risk,Service} from './contracts.js';
const str={type:'string',minLength:1,maxLength:10000};
/** 秒级 UTC 时刻（统计查询的时间窗）。 */
const utc={type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z$'};
interface CapabilityOptions {kind?:ResourceKind;drivers?:Capability['drivers'];scopes?:Capability['scopes'];transport?:CapabilityTransport;timeoutMs?:number}
function capability(provider:Provider,resource:string,action:string,title:string,risk:Risk='read',properties:Record<string,unknown>={},required:string[]=[],options:CapabilityOptions={}):Capability{
 const kind=options.kind;
 const resourceKind:ResourceKind=kind??(provider==='github'?'repo':resource==='zone'||resource==='dns'?'zone':'account');
 const transport:CapabilityTransport=options.transport??((provider==='google'||provider==='aliyun')?'cli':'rest');
 // The bridge spawns a process, so it gets a little more headroom than a plain HTTP read.
 return {id:`${provider}.${resource}.${action}`,provider,title,risk,resourceKind,timeoutMs:options.timeoutMs??(transport==='cli'?30000:20000),transport,inputSchema:{type:'object',additionalProperties:false,properties,required},...(options.drivers?{drivers:options.drivers}:{}),...(options.scopes?{scopes:options.scopes}:{})};
}
const ALIYUN_CAPABILITIES:Capability[]=[
 capability('aliyun','region','read','查看阿里云地域','read',{},[],{kind:'region'}),
 capability('aliyun','domain','read','查看域名状态与到期时间','read',{},[],{kind:'domain'}),
 ...(['ecs','swas'] as const).flatMap(kind=>[
  capability('aliyun',kind,'list',`列出${kind==='ecs'?' ECS ':'轻量应用服务器'}实例与到期时间`,'read',{},[],{kind:'region'}),
  capability('aliyun',kind,'read',`查看${kind==='ecs'?' ECS ':'轻量服务器'}实例`,'read',{},[],{kind}),
  ...(['start','stop','reboot'] as const).map(action=>capability('aliyun',kind,action,`${({start:'启动',stop:'停止',reboot:'重启'})[action]}${kind==='ecs'?' ECS ':'轻量服务器'}实例`,'write',{},[],{kind})),
 ]),
];
/** 只有平台 OAuth 驱动能执行的部分：读正文 / 读附件 / 产草稿 / 发信，各自绑定一个 scope。 */
const GOOGLE_OAUTH_CAPABILITIES:Capability[]=[
 capability('google','mailbox','message','读取单封邮件','read',{messageId:{type:'string',minLength:1,maxLength:200},format:{type:'string',enum:['full','metadata']}},[],{kind:'mailbox',transport:'oauth',drivers:['google-oauth'],scopes:['gmail.readonly']}),
 capability('google','mailbox','attachment','读取邮件附件','read',{messageId:{type:'string',minLength:1,maxLength:200},attachmentId:{type:'string',minLength:1,maxLength:1024},filename:{type:'string',minLength:1,maxLength:255},downloadId:{type:'string',minLength:1,maxLength:120},offset:{type:'integer',minimum:0},chunkSize:{type:'integer',minimum:1,maximum:50*1024*1024}},['messageId','attachmentId'],{kind:'mailbox',transport:'oauth',drivers:['google-oauth'],scopes:['gmail.readonly'],timeoutMs:120000}),
 capability('google','mailbox','draft','在草稿箱里起草一封邮件','write',{to:{...str,maxLength:254},subject:{...str,maxLength:500},body:{...str,maxLength:20000}},[],{kind:'mailbox',transport:'oauth',drivers:['google-oauth'],scopes:['gmail.compose']}),
 // 发信是不可撤回的对外动作：需要单独的 gmail.send scope，并且每次都要用户确认后果。
 capability('google','mailbox','send','以你的身份发出一封邮件','write',{to:{...str,maxLength:254},subject:{...str,maxLength:500},body:{...str,maxLength:20000}},[],{kind:'mailbox',transport:'oauth',drivers:['google-oauth'],scopes:['gmail.send']}),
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
 // 访问统计：只读、固定 GraphQL 查询（不开放任意查询）。时间窗由调用方给 UTC 起止，host 只收域名。
 capability('cloudflare','analytics','read','读取网站访客统计（Web Analytics）','read',{host:{type:'string',pattern:'^[a-z0-9.-]{1,253}$'},since:utc,until:utc},['host','since','until']),
 capability('cloudflare','traffic','read','读取域名请求统计','read',{since:utc,until:utc},['since','until'],{kind:'zone'}),
 // Bing 站长平台：只读每日搜索展示 / 点击，不收任何参数（站点就是授权时选的资源）。
 capability('bing','traffic','read','读取 Bing 搜索展示与点击','read',{},[],{kind:'site'}),
 capability('cloudflare','deployment','create','部署 Pages 已连接仓库的最新提交','write',{project:{type:'string',pattern:'^[a-z0-9-]{1,58}$'},branch:{type:'string',pattern:'^[A-Za-z0-9_./-]{1,200}$'}},['project','branch']),
 // Google 日历：只读，走官方 gwscli 的固定 argv（平台不持有 Google 令牌）。
 // CLI 的 list_events 没有「展开重复日程」这个开关，所以不给 singleEvents 字段——给了也只能静默丢掉。
 capability('google','calendar','events','读取日历事件','read',{timeMin:{type:'string',minLength:10,maxLength:40},timeMax:{type:'string',minLength:10,maxLength:40},maxResults:{type:'integer',minimum:1,maximum:50},q:{type:'string',minLength:1,maxLength:200}},[],{kind:'calendar',drivers:['gwscli']}),
 capability('google','calendar','event','读取单个日程','read',{eventId:str},['eventId'],{kind:'calendar',drivers:['gwscli']}),
 // Google 邮件：gwscli 只能搜索会话；正文/草稿/发信只能由平台 OAuth 驱动执行，并按 scope 分级授权。
 capability('google','mailbox','threads','搜索邮件会话','read',{view:{type:'string',enum:['threads','messages']},pageToken:{type:'string',minLength:1,maxLength:2048},query:{type:'string',minLength:1,maxLength:200},maxResults:{type:'integer',minimum:1,maximum:50}},[],{kind:'mailbox',scopes:['gmail.readonly']}),
 ...GOOGLE_OAUTH_CAPABILITIES
];
// No generic execute, arbitrary URL, shell, Code Mode, or third-party MCP dispatch.
// 目录版本：增删或改变能力语义时 +1。连接建立时把版本写进 ConnectionPolicy，
// 新增能力因此不会自动出现在已授权连接里（P0-a）。
export const CATALOG_VERSION=6;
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
 // Google 有两条驱动：官方 CLI（固定 argv、平台不持有令牌，只读日历与会话搜索）
 // 与平台 OAuth（平台持有 refresh token，按 scope 分级开通正文 / 草稿 / 发信）。
 {id:'google',name:'Google',description:'日历与邮件',modes:[
  {kind:'cli',label:'Google Workspace CLI',available:true},
  {kind:'api',label:'Google 授权',available:true},
  {kind:'mcp',label:'官方远端 MCP',available:false,note:'后续阶段'},
 ]},
 {id:'aliyun',name:'阿里云',description:'ECS、轻量服务器与域名',modes:[{kind:'cli',label:'阿里云 CLI',available:true}]},
 {id:'bing',name:'Bing 站长平台',description:'网站在 Bing 搜索里的展示与点击',modes:[{kind:'api',label:'API Key',available:true}]},
];
export const CONNECTORS=SERVICES.map(s=>({id:s.id,name:s.name,installed:true,transport:(s.id==='google'||s.id==='aliyun'?'cli':'rest') as CapabilityTransport}));
export function serviceOf(provider:Provider):Service|undefined{return SERVICES.find(s=>s.id===provider);}
export function modeLabel(provider:Provider,mode:'cli'|'mcp'|'api'):string{return serviceOf(provider)?.modes.find(m=>m.kind===mode)?.label??mode;}
