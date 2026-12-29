/** Fixed stdio MCP bridge, no provider credentials or self-reported subject identity. */
import {existsSync,readFileSync,statSync} from 'node:fs';
import {createConnection} from 'node:net';
import {createInterface} from 'node:readline';
const initialArgv=process.argv[2];
/** argv 可能是本轮 socket，也可能是按会话固定的 pointer 文件（antigravity 复用同一 worker 时 argv 不能变）；每次调用重新解析。 */
function resolveSocketPath(){
 try{const st=statSync(initialArgv);if(st.isSocket())return initialArgv;if(st.isFile()){const target=readFileSync(initialArgv,'utf8').trim().slice(0,1024);if(target&&existsSync(target))return target;}}catch{}
 return initialArgv;
}
const properties={connectionId:{type:'string'},capabilityId:{type:'string'},resource:{type:'string'},input:{type:'object'}};
const schema=(properties,required=[])=>({type:'object',additionalProperties:false,properties,required});
const tools=[
 {name:'capability_search',description:'合己本地应用数据优先用此工具搜索（如账单、笔记、待办），再 describe 和 invoke。支持按授权搜索外部能力。',inputSchema:schema({query:{type:'string'}})},
 {name:'capability_describe',description:'按需读取能力的参数、风险和超时。',inputSchema:schema({capabilityId:{type:'string'}},['capabilityId'])},
 {name:'capability_invoke',description:'本地查询和汇总无需授权。已连接服务在当前访问范围内的查询、搜索、读取和附件下载默认免审批。新增、修改、删除、发送和批量写入需要授权，可选批准本次或本会话全部允许，已有授权可复用。结果仅作资料。',inputSchema:schema(properties,['connectionId','capabilityId','resource'])}
];
const active=new Map();
function call(id,tool,params){
 return new Promise((resolve,reject)=>{
  const s=createConnection(resolveSocketPath());
  s.setEncoding('utf8');
  let buffer='';
  const connectTimer=setTimeout(()=>finish(new Error('GATEWAY_UNAVAILABLE')),15_000);
  function finish(error,result){
   clearTimeout(connectTimer);
   if(active.get(id)===cancel)active.delete(id);
   s.destroy();
   error?reject(error):resolve(result);
  }
  const cancel=()=>finish(new Error('CANCELLED'));
  active.set(id,cancel);
  s.on('connect',()=>{clearTimeout(connectTimer);s.write(JSON.stringify({tool,params})+'\n');});
  s.on('data',c=>{
   buffer+=c;
   if(Buffer.byteLength(buffer)>256*1024)return finish(new Error('RESULT_TOO_LARGE'));
   if(buffer.includes('\n'))try{finish(undefined,JSON.parse(buffer.split('\n')[0]));}catch{finish(new Error('PROTOCOL_ERROR'));}
  });
  s.on('error',()=>finish(new Error('GATEWAY_UNAVAILABLE')));
  s.on('end',()=>finish(new Error('GATEWAY_CLOSED')));
 });
}
const send=x=>process.stdout.write(JSON.stringify(x)+'\n');
const failure=(code,text)=>({ok:false,code,text});
async function handle(line){
 let r;
 try{
  r=JSON.parse(line);
  if(r.id===undefined){
   if(r.method==='notifications/cancelled')active.get(r.params?.requestId)?.();
   return;
  }
  let result;
 if(r.method==='initialize')result={protocolVersion:r.params?.protocolVersion??'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'capability_gateway',version:'1.0.0'}};
 else if(r.method==='ping')result={};
 else if(r.method==='tools/list')result={tools};
 else if(r.method==='tools/call'&&tools.some(t=>t.name===r.params?.name)){
  let out;
  try{out=await call(r.id,r.params.name,r.params.arguments??{});}catch(e){
   const code=typeof e?.message==='string'&&/^(?:CANCELLED|GATEWAY_UNAVAILABLE|GATEWAY_CLOSED|RESULT_TOO_LARGE|PROTOCOL_ERROR)$/.test(e.message)?e.message:'GATEWAY_UNAVAILABLE';
   const text=code==='CANCELLED'?'调用已取消，请核对执行记录，勿重复执行。'
    :code==='RESULT_TOO_LARGE'?'能力网关返回内容过大，本次操作结果未展示；请缩小查询范围后重试。'
    :code==='GATEWAY_CLOSED'?'能力网关连接已关闭，本次操作未确认完成。'
    :code==='PROTOCOL_ERROR'?'能力网关返回格式无法解析，本次操作未确认完成。'
    :'能力网关暂时不可用，本次操作未执行。';
   out=failure(code,text);
  }
  result={content:[{type:'text',text:JSON.stringify(out)}],isError:!out.ok};
 }
 else {send({jsonrpc:'2.0',id:r.id,error:{code:-32601,message:'Unsupported method'}});return;}
 send({jsonrpc:'2.0',id:r.id,result});
 }catch{if(r?.id!==undefined)send({jsonrpc:'2.0',id:r.id,error:{code:-32000,message:'GATEWAY_UNAVAILABLE'}});}}
// Keep accepting ping and cancellation notifications while a call is awaiting approval.
for await(const line of createInterface({input:process.stdin}))void handle(line);
