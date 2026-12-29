/** Copied read-only alongside the Pi gate. */
import {createConnection} from 'node:net';
export default function install(pi:{registerTool(tool:unknown):void}){
 const path=process.env.PI_PLATFORM_BROWSER_SOCKET;if(!path)return;
 const ACTIONS=['open','inspect','click','fill','select','press','upload','query','viewport','theme','screenshot','close','render_compound','read_link','read_chatgpt_share'];
 const kind=Symbol.for('TypeBox.Kind');
 const sendSocket=(payload:unknown,signal?:AbortSignal)=>new Promise<string>((yes,no)=>{
  let buffer='';const s=createConnection(path);
  const finish=(error?:Error,text?:string)=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);s.destroy();if(error)no(error);else yes(text!);};
  const abort=()=>finish(new Error('Browser action cancelled'));
  const timer=setTimeout(()=>finish(new Error('Browser tool timed out')),65000);
  if(signal?.aborted){abort();return;}
  signal?.addEventListener('abort',abort,{once:true});
  s.on('connect',()=>s.write(JSON.stringify(payload)+'\n'));
  s.on('data',c=>{buffer+=c;if(buffer.length>4*1024*1024)finish(new Error('Response too large'));else if(buffer.includes('\n'))finish(undefined,buffer.split('\n')[0]);});
  s.on('error',e=>finish(e));
  s.on('end',()=>finish(new Error('Browser service disconnected')));
 });
 pi.registerTool({name:'platform_browser',label:'平台浏览器',description:'render_compound：value 传 JSON {surfaceId,values:{principal,rate,years}}，仅发布交互复利卡、不提交给 Agent。真实浏览器打开/检查/点击/输入/上传、切换尺寸与主题、截图。支持的 action：open,inspect,click,fill,select,press,upload,query,viewport,theme,screenshot,close,render_compound,read_link；fill/press/select 需 selector+value（或 role/text/label 定位），click 需定位；不支持 evaluate（任意脚本），请用 inspect。推荐先 action=query（只读，返回命中数与可见性）确认目标再 click；可用 role/name/text/label 定位（pattern=true 按正则），click/fill 可用 exact=true 精确匹配文本、nth 显式选择第 0 起的匹配项；严格冲突保留原错误并返回 code=STRICT_MODE_VIOLATION、message、matchCount、candidates（最多 10 条，含 index/tag/role/accessibleName/text/visible/enabled/recommended/suggestedSelector）；waitMs 调整定位等待（默认 4000ms）。截图返回 receiptId 与路径，必须原样引用。open 的 url 仅允许 http(s)://127.0.0.1:<port>、http(s)://localhost:<port>、http(s)://[::1]:<port>、http(s)://console.example.com、精确的 about:blank，以及本会话工作区 .ui-refinement-runs/ 内的 file:// 预览文件；禁止 URL 用户名/密码、data: 及其他 about: 地址。UI 预览优先使用生成器返回的本机 HTTP 地址，不要拼 file://；read_link 不受此 open 地址规则限制。自有工具读不到公开链接正文时，可用 action=read_link，url 传原链接。',parameters:{[kind]:'Object',type:'object',required:['action'],properties:Object.fromEntries(Object.entries({action:'action',url:'string',selector:'string',role:'string',name:'string',text:'string',label:'string',pattern:'boolean',exact:'boolean',nth:'integer',waitMs:'integer',value:'string',path:'string',width:'integer',height:'integer',theme:'string',fullPage:'boolean'}).map(([k,t])=>[k,{[kind]:t==='integer'?'Integer':t==='boolean'?'Boolean':'String',type:t==='action'?'string':t,...(t==='action'?{enum:ACTIONS}:{})}]))},execute:async(_id:string,params:unknown,signal?:AbortSignal)=>{
  const result=await sendSocket(params,signal);
  const out=JSON.parse(result);
  if(!out.ok){
    const diagnostics=out.diagnostics&&out.code?.startsWith('SHARE_')?'\n'+JSON.stringify({code:out.code,diagnostics:out.diagnostics}):'';
    throw new Error(out.error+diagnostics);
  }
  return {content:[{type:'text',text:result}]};
 }});
 pi.registerTool({name:'platform_ui',label:'平台交互卡片',description:'合己交互卡片工具（A2UI v1.0）：action=describe 查询支持的 Catalog 或指定 catalogId 的组件约束与示例；action=emit 传入 messages（1~N 条 A2UI v1.0 消息数组，支持 createSurface/updateComponents/updateDataModel/deleteSurface）原子落盘，不启动浏览器、不执行脚本。',parameters:{[kind]:'Object',type:'object',additionalProperties:false,required:['action'],properties:{action:{[kind]:'String',type:'string',enum:['describe','emit']},catalogId:{[kind]:'String',type:'string'},messages:{[kind]:'Array',type:'array',items:{[kind]:'Object',type:'object',additionalProperties:true}}}},execute:async(_id:string,params:unknown,signal?:AbortSignal)=>{
  const args=params&&typeof params==='object'&&!Array.isArray(params)?params:{};
  const result=await sendSocket({__tool:'platform_ui',...(args as Record<string,unknown>)},signal);
  const out=JSON.parse(result);if(!out.ok)throw new Error(out.error);return {content:[{type:'text',text:result}]};
 }});
}
