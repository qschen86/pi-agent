/** Platform-owned stdio bridge; no browser or arbitrary code runs in the agent process. */
import {existsSync, readFileSync, statSync} from 'node:fs';
import {createConnection} from 'node:net';
import {dirname, join} from 'node:path';
import {createInterface} from 'node:readline';
const initialSocketPath=process.argv[2];
const linkOnly=process.argv.includes('--link-only')||process.argv.includes('--share-only');
const linkDescription='仅在 runtime 自有工具未能读取公开链接正文时补读，action 传 read_link，url 传原链接。';
const linkParameters={type:'object',required:['action','url'],additionalProperties:false,properties:{action:{type:'string',enum:['read_link','read_chatgpt_share']},url:{type:'string'}}};
const parameters={type:'object',required:['action'],additionalProperties:false,properties:{action:{type:'string',enum:['open','inspect','click','fill','select','press','upload','query','viewport','theme','screenshot','close','render_compound','read_link','read_chatgpt_share']},url:{type:'string'},selector:{type:'string'},role:{type:'string'},name:{type:'string'},text:{type:'string'},label:{type:'string'},pattern:{type:'boolean'},exact:{type:'boolean'},nth:{type:'integer',minimum:0},waitMs:{type:'integer',minimum:100,maximum:30000},value:{type:'string'},path:{type:'string'},width:{type:'integer',minimum:320,maximum:2560},height:{type:'integer',minimum:320,maximum:2560},theme:{type:'string',enum:['light','dark']},fullPage:{type:'boolean'}}};
const uiDescription='合己交互卡片工具（A2UI v1.0）：action=describe 查询支持的 Catalog 清单或指定 catalogId 的组件约束与最小示例；action=emit 传入 messages（1~N 条 A2UI v1.0 消息数组，支持 createSurface / updateComponents / updateDataModel / deleteSurface），由宿主整批校验并原子落盘，不启动浏览器、不执行脚本。';
const uiParameters={type:'object',required:['action'],additionalProperties:false,properties:{action:{type:'string',enum:['describe','emit']},catalogId:{type:'string'},messages:{type:'array',items:{type:'object'}}}};
function resolveSocketPath(){
 try{
  const st=statSync(initialSocketPath);
  if(st.isSocket())return initialSocketPath;
  if(st.isFile()){const target=readFileSync(initialSocketPath,'utf8').trim();if(target&&existsSync(target))return target;}
 }catch{}
 const m=/pb-([0-9a-f]{12})-[^/]+$/.exec(dirname(initialSocketPath));
 if(m){try{const next=readFileSync(join(dirname(dirname(initialSocketPath)),`pb-${m[1]}.sock`),'utf8').trim();if(next&&existsSync(next))return next;}catch{}}
 return initialSocketPath;
}
function call(params){return new Promise((resolve,reject)=>{const s=createConnection(resolveSocketPath());let b='';const timer=setTimeout(()=>{s.destroy();reject(new Error('Platform browser timed out'));},65000);const done=()=>clearTimeout(timer);s.on('connect',()=>s.write(JSON.stringify(params)+'\n'));s.on('data',c=>{b+=c;if(b.length>4*1024*1024){s.destroy(new Error('Response too large'));return;}if(b.includes('\n')){done();s.destroy();try{resolve(JSON.parse(b.split('\n')[0]));}catch(e){reject(e);}}});s.on('error',e=>{done();reject(e);});s.on('end',()=>{done();reject(new Error('Platform browser disconnected'));});});}
const send=x=>process.stdout.write(JSON.stringify(x)+'\n');
for await(const line of createInterface({input:process.stdin})) {let r;try{r=JSON.parse(line);if(r.id===undefined)continue;let result;
 if(r.method==='initialize')result={protocolVersion:r.params?.protocolVersion??'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'platform_browser',version:'1.0.0'}};
 else if(r.method==='ping')result={};
 else if(r.method==='tools/list'){
  const tools=[{name:'browser',description:linkOnly?linkDescription:'平台浏览器：render_compound 的 value 传 JSON {surfaceId,values:{principal,rate,years}}，发布复利卡；打开页面、检查 DOM、点击/输入/上传、切换尺寸和主题、真实截图。截图返回可校验 receiptId。截图需使用本工具。open 的 url 仅允许 http(s)://127.0.0.1:<port>、http(s)://localhost:<port>、http(s)://[::1]:<port>、http(s)://console.example.com、精确的 about:blank，以及本会话工作区 .ui-refinement-runs/ 内的 file:// 预览文件；禁止 URL 用户名/密码、data: 及其他 about: 地址。UI 预览优先使用生成器返回的本机 HTTP 地址，不要拼 file://；read_link 不受此 open 地址规则限制。fill/press/select 需 selector+value（或 role/text/label 定位），click 需定位；不支持 evaluate（任意脚本），请用 inspect。推荐流程：先 action=query（只读，返回命中数与可见性）确认目标，再 click/fill；selector 之外可用 role(+name)/text/label 定位，pattern=true 按正则匹配含动态数字的文案；click/fill 可用 exact=true 精确匹配文本、nth 显式选择第 0 起的匹配项；严格冲突保留原错误并返回 code=STRICT_MODE_VIOLATION、message、matchCount、candidates（最多 10 条，含 index/tag/role/accessibleName/text/visible/enabled/recommended/suggestedSelector）；waitMs 调整定位等待（默认 4000ms）；失败会返回命中数与候选。'+linkDescription,inputSchema:linkOnly?linkParameters:parameters}];
  if(!linkOnly)tools.push({name:'platform_ui',description:uiDescription,inputSchema:uiParameters});
  result={tools};
 }
 else if(r.method==='tools/call'&&r.params?.name==='browser'){const out=await call(r.params.arguments);result={content:[{type:'text',text:JSON.stringify(out)}],isError:!out.ok};}
 else if(r.method==='tools/call'&&!linkOnly&&r.params?.name==='platform_ui'){const args=r.params.arguments&&typeof r.params.arguments==='object'&&!Array.isArray(r.params.arguments)?r.params.arguments:{};const out=await call({__tool:'platform_ui',...args});result={content:[{type:'text',text:JSON.stringify(out)}],isError:!out.ok};}
 else {send({jsonrpc:'2.0',id:r.id,error:{code:-32601,message:'Unsupported method'}});continue;}
 send({jsonrpc:'2.0',id:r.id,result});
 }catch(e){if(r?.id!==undefined)send({jsonrpc:'2.0',id:r.id,error:{code:-32000,message:e.message}});}}
