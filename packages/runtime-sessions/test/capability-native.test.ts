import {it,expect,vi} from 'vitest';
import {codexCapabilityMcp} from '../src/mcp-access.js';
import {existsSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {GatewayStore,CapabilityGateway,FileVault,LocalDataRegistry} from '@pi-agent/capability-gateway';
import {startCapabilityAccess} from '../src/capability-access.js';
it('stdio bridge preserves Chinese UTF-8 split across socket chunks',async()=>{
 const {createServer}=await import('node:net'),{spawn}=await import('node:child_process'),{fileURLToPath}=await import('node:url');
 const root=mkdtempSync(join(tmpdir(),'cg-utf8-')),socketPath=join(root,'g.sock');
 const payload=Buffer.from(JSON.stringify({ok:true,result:'中文能力资料'})+'\n'),split=payload.indexOf(Buffer.from('中'))+1;
 const server=createServer(socket=>socket.once('data',()=>{socket.write(payload.subarray(0,split));setTimeout(()=>socket.end(payload.subarray(split)),20);}));
 await new Promise<void>(resolve=>server.listen(socketPath,resolve));
 const child=spawn(process.execPath,[fileURLToPath(new URL('../../pi-runtime/src/capability-mcp.mjs',import.meta.url)),socketPath],{stdio:['pipe','pipe','pipe']});let output='';child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{output+=chunk;});
 try{
  const exited=new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
  child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'capability_search',arguments:{}}})+'\n');
  expect(await exited).toBe(0);expect(JSON.parse(JSON.parse(output).result.content[0].text)).toEqual({ok:true,result:'中文能力资料'});
 }finally{child.kill();await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(root,{recursive:true,force:true});}
},5000);
it('stdio bridge 把网关连接失败/坏格式归为明确的未确认结果，不抛出未处理异常',async()=>{
 const {createServer}=await import('node:net'),{spawn}=await import('node:child_process'),{fileURLToPath}=await import('node:url');
 const root=mkdtempSync(join(tmpdir(),'cg-errors-')),socketPath=join(root,'g.sock');
 let reply='close';
 const server=createServer(socket=>socket.once('data',()=>{if(reply==='close')socket.end();else socket.end(reply);}));
 await new Promise<void>(resolve=>server.listen(socketPath,resolve));
 const child=spawn(process.execPath,[fileURLToPath(new URL('../../pi-runtime/src/capability-mcp.mjs',import.meta.url)),socketPath],{stdio:['pipe','pipe','pipe']});let output='';child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{output+=chunk;});
 try{
  const request=async()=>{const lines=output.trim().split('\n').filter(Boolean).length;child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'capability_search',arguments:{}}})+'\n');for(let i=0;i<100;i++){const now=output.trim().split('\n').filter(Boolean);if(now.length>lines){const res=JSON.parse(now.at(-1)!);return {isError:res.result.isError,out:JSON.parse(res.result.content[0].text)};}await new Promise(r=>setTimeout(r,20));}throw new Error('bridge did not respond');};
  expect(await request()).toMatchObject({isError:true,out:{ok:false,code:'GATEWAY_CLOSED'}});
  reply='not json\n';
  expect(await request()).toMatchObject({isError:true,out:{ok:false,code:'PROTOCOL_ERROR'}});
  reply=JSON.stringify({ok:true,result:'正常'})+'\n';
  expect(await request()).toMatchObject({isError:false,out:{ok:true,result:'正常'}});
 }finally{child.kill();await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(root,{recursive:true,force:true});}
},10000);
it('回合关闭 socket 后，已经发出的网关调用不会被中止，仍能把迟到结果写回会话通知',async()=>{
 const {connect}=await import('node:net');
 const root=mkdtempSync(join(tmpdir(),'cg-late-'));
 const notices:{key:string;text:string}[]=[];
 const gateway={dispatch:async(context:any)=>{await new Promise(r=>setTimeout(r,40));expect(context.signal.aborted).toBe(false);context.notify?.({key:'capability-result:late',level:'warn',text:'迟到结果'});return {ok:true,result:'done'};}} as any;
 const tool=await startCapabilityAccess(gateway,{sessionId:'s',turnId:'t',notify:(n:any)=>notices.push(n)});
 try{
  const client=connect(tool.access.socketPath);await new Promise<void>((resolve,reject)=>{client.once('connect',()=>resolve());client.once('error',reject);});
  client.write(JSON.stringify({tool:'capability_search',params:{}})+'\n');
  await new Promise(r=>setTimeout(r,5));client.destroy();
  await tool.dispose();
  await new Promise(r=>setTimeout(r,80));
  expect(notices).toEqual([{key:'capability-result:late',level:'warn',text:'迟到结果'}]);
 }finally{rmSync(root,{recursive:true,force:true});}
},10000);
it.skipIf(!existsSync('/opt/homebrew/bin/pi')).each(['pi-native','pi-read-only'] as const)('real Pi %s exposes and invokes capability tools using a synthetic local provider',async(mode)=>{
 const {createServer}=await import('node:http');const {randomUUID}=await import('node:crypto');const {writeFileSync}=await import('node:fs');const {PiRuntimeSupervisor}=await import('../../pi-runtime/src/supervisor.js');
 const root=mkdtempSync(join(tmpdir(),'browser-pi-')),workspace=join(root,'work'),source=join(root,'source');mkdirSync(workspace);mkdirSync(source);
 let tools:string[]=[],toolResult='';
 const provider=createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);tools=(body.tools??[]).map((t:any)=>t.function.name);const result=body.messages.findLast((m:any)=>m.role==='tool');if(result)toolResult=JSON.stringify(result);
 const delta=result?{role:'assistant',content:'platform browser done'}:{role:'assistant',tool_calls:[{index:0,id:'platform_fixture',type:'function',function:{name:'capability_search',arguments:'{}'}}]};
 res.writeHead(200,{'content-type':'text/event-stream'});for(const [d,finish] of [[delta,null],[{},result?'stop':'tool_calls']])res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'probe',choices:[{index:0,delta:d,finish_reason:finish}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');});
 await new Promise<void>(yes=>provider.listen(0,'127.0.0.1',yes));
 writeFileSync(join(source,'settings.json'),'{}');writeFileSync(join(source,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:`http://127.0.0.1:${(provider.address() as {port:number}).port}/v1`,api:'openai-completions',apiKey:'synthetic-only',models:[{id:'probe',name:'probe',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:32000,maxTokens:1024}]}}}));
 const store=new GatewayStore(join(root,'gateway.sqlite'));const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')));const registry=new LocalDataRegistry(()=>true);
 registry.register({sensitive:false,app:'sample',name:'spending',title:'示例记录',fields:['id'],rows:()=>[]});
 const tool=await startCapabilityAccess(gateway,{sessionId:'pi',turnId:'t',localData:{registry,readOnly:mode==='pi-read-only',active:()=>true}}),runtime=new PiRuntimeSupervisor();let timer:NodeJS.Timeout|undefined;
 try{
  const done=new Promise<void>((yes,no)=>{timer=setTimeout(()=>no(new Error('Pi fixture timed out')),20000);runtime.on('event',(e:any)=>{if(e.type==='runtime_error')no(new Error(e.error));if(e.type==='message_end'&&JSON.stringify(e.message).includes('platform browser done'))yes();});});
  await runtime.start({version:1,binary:'/opt/homebrew/bin/pi',workspace,provider:'fixture',model:'probe',mode,sessionId:randomUUID(),sourceAgentDir:source,capabilityGateway:tool.access});
  runtime.send({type:'prompt',id:'fixture',message:'use platform browser fixture'});await done;expect(tools).toContain('capability_search');expect(toolResult).toContain('local.sample.spending');expect(toolResult).not.toContain('isError":true');
 }finally{clearTimeout(timer);await runtime.stop();await tool.dispose();store.close();provider.closeAllConnections();await new Promise<void>(yes=>provider.close(()=>yes()));rmSync(root,{recursive:true,force:true});}
},30000);
it.skipIf(!existsSync('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'))('real isolated Codex discovers and invokes the gateway MCP without a model call',async()=>{
 const {CodexAppServerClient,allowlistedEnv}=await import('../src/codex-client.js');const root=mkdtempSync(join(tmpdir(),'capability-codex-'));mkdirSync(join(root,'home'));
 const store=new GatewayStore(join(root,'gateway.sqlite')),gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')));
 const registry=new LocalDataRegistry(()=>true);
 registry.register({app:'sample',name:'spending',title:'示例记录',fields:['id'],rows:()=>[{id:1}]});
 let decide!:(approved:boolean)=>void, requested!:()=>void;
 const approvals:string[]=[];
 const waiting=new Promise<void>(resolve=>{requested=resolve;});
 const write=vi.fn(()=>({id:'2'}));
 const tool=await startCapabilityAccess(gateway,{sessionId:'codex-probe',turnId:'t',localData:{registry,readOnly:false,active:()=>true},
  approve:async req=>{
   approvals.push(req.localSession?.operation ?? 'other');
   if(req.localSession?.operation!=='create')return false;
   return new Promise<boolean>(resolve=>{decide=resolve;requested();});
  }},{deferApproval:true});
 const client=new CodexAppServerClient({binaryPath:'/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',cwd:root,env:allowlistedEnv({CODEX_HOME:join(root,'home')})});
 try{await client.start();const thread=await client.request('thread/start',{cwd:root,ephemeral:false,config:codexCapabilityMcp(tool.access)}) as {thread:{id:string}};
 const result=await client.request('mcpServer/tool/call',{threadId:thread.thread.id,server:'capability_gateway',tool:'capability_search',arguments:{}}) as {content:Array<{text:string}>;isError?:boolean};expect(result.isError).not.toBe(true);expect(JSON.parse(result.content[0].text)).toMatchObject({ok:true,result:[{capability:'local.sample.spending'}]});
 const description=await client.request('mcpServer/tool/call',{threadId:thread.thread.id,server:'capability_gateway',tool:'capability_describe',arguments:{capabilityId:'local.sample.spending'}}) as {content:Array<{text:string}>};
 expect(JSON.parse(description.content[0].text)).toMatchObject({ok:true});
 const read=await client.request('mcpServer/tool/call',{threadId:thread.thread.id,server:'capability_gateway',tool:'capability_invoke',arguments:{
   connectionId:'local',capabilityId:'local.sample.spending',resource:'sample',input:{op:'query'}
 }}) as {content:Array<{text:string}>};
 expect(JSON.parse(read.content[0].text)).toMatchObject({ok:true,result:{result:{items:[{id:1}]}}});
 expect(approvals).toEqual([]);
 registry.register({app:'sample',name:'private',title:'合成授权样例',fields:['id'],rows:()=>[],writes:{create:{fields:['amount'],run:write}}});
 // Real app-server and stdio bridge, only the host clock is simulated.
 const invoke=async(args:object)=>{
  const reply=await client.request('mcpServer/tool/call',{threadId:thread.thread.id,server:'capability_gateway',tool:'capability_invoke',arguments:args}) as {content:Array<{text:string}>};
  return JSON.parse(reply.content[0].text);
 };
 const {realTick}=await import('./fake-driver.js');
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 try {
  const call=invoke({connectionId:'local',capabilityId:'local.sample.private',resource:'sample',input:{op:'create',data:{amount:20}}});
  await waiting;
  await vi.advanceTimersByTimeAsync(35_000);
  const pending=await Promise.race([call,realTick(2000).then(()=>undefined)]);
  expect(pending).toMatchObject({pending:true});
  await vi.advanceTimersByTimeAsync(24*3600_000);
  expect(write).not.toHaveBeenCalled();
  decide(true);
  expect(await tool.continuation()).toContain(pending.receiptId);
  expect(await invoke({connectionId:'receipt',capabilityId:'result',resource:pending.receiptId})).toMatchObject({ok:true,result:{result:{items:[{ok:true,id:'2'}]}}});
  expect(write).toHaveBeenCalledTimes(1);
  expect(approvals).toEqual(['create']);
 } finally {decide?.(false);vi.useRealTimers();}
 await client.request('thread/archive',{threadId:thread.thread.id});
 await client.request('thread/unarchive',{threadId:thread.thread.id});
 await tool.dispose();
 store.put('connections',{id:'probe',provider:'github',label:'fixture',account:'fixture',credentialRef:'unused',resources:['repo:a/b'],status:'connected',verifiedAt:new Date().toISOString(),revision:1});
 gateway.grant({subject:'codex-next',connectionId:'probe',capabilities:['github.repo.read'],resources:['repo:a/b'],approval:'AUTO'},'owner');
 const next=await startCapabilityAccess(gateway,{sessionId:'codex-next',turnId:'t2'});
 try{
 await client.request('thread/resume',{threadId:thread.thread.id,cwd:root,excludeTurns:true,config:codexCapabilityMcp(next.access)});
 const resumed=await client.request('mcpServer/tool/call',{threadId:thread.thread.id,server:'capability_gateway',tool:'capability_search',arguments:{}}) as {content:Array<{text:string}>;isError?:boolean};expect(resumed.isError).not.toBe(true);expect(JSON.parse(resumed.content[0].text).result).toHaveLength(1);
 }finally{await next.dispose();}

 }finally{const exited=client.alive?new Promise<void>(resolve=>client.once('exit',()=>resolve())):Promise.resolve();client.stop();await exited;await tool.dispose();store.close();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:50});}
},30000);
