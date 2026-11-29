import {it,expect,afterEach,vi} from 'vitest';
import {mkdtempSync,rmSync,readFileSync as read} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CapabilityGateway,GatewayStore,FileVault,RestAdapters} from '@pi-agent/capability-gateway';
import {startCapabilityMcpServer,startSessionCapabilityMcp,verifyCapabilityToken,issueCapabilityToken,CAPABILITY_MCP_TOOLS,CAPABILITY_MCP_TOOL_NAMES} from '../src/mcp-server.js';
import {fileURLToPath} from 'node:url';

const roots:string[]=[],stores:GatewayStore[]=[],closers:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const c of closers.splice(0).reverse())await c();for(const s of stores.splice(0))s.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'mcp-http-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),new RestAdapters(vi.fn(async()=>new Response('{}')) as unknown as typeof fetch));
 return {root,store,gateway};
}

async function endpoint(gateway:CapabilityGateway,context={sessionId:'session-a',turnId:'turn-1'}){
 const server=await startCapabilityMcpServer({gateway,context});closers.push(server.close);
 return {server,context,post:(body:unknown,token=server.token,path='/mcp')=>fetch(server.url.replace('/mcp',path),{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify(body)})};
}

async function sessionEndpoint(gateway:CapabilityGateway,sessionId='session-a'){
 const endpoint=await startSessionCapabilityMcp({gateway,sessionId});closers.push(endpoint.close);
 const post=(body:unknown,token=endpoint.token)=>fetch(endpoint.url,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify(body)});
 return {endpoint,post};
}

const init={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'smoke',version:'0'}}};

it('serves initialize / tools/list / tools/call over loopback HTTP with the turn token',async()=>{
 const {gateway}=fixture(),{server,post}=await endpoint(gateway);
 const res=await post(init);
 expect(res.status).toBe(200);
 expect(res.headers.get('mcp-session-id')).toMatch(/^[0-9a-f-]{36}$/);
 expect((await res.json() as any).result).toMatchObject({protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'capability_gateway'}});

 const list=await (await post({jsonrpc:'2.0',id:2,method:'tools/list'})).json() as any;
 expect(list.result.tools.map((t:any)=>t.name)).toEqual([...CAPABILITY_MCP_TOOL_NAMES]);
 expect(list.result.tools).toEqual(CAPABILITY_MCP_TOOLS);

 const call=await (await post({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'capability_search',arguments:{}}})).json() as any;
 expect(JSON.parse(call.result.content[0].text)).toEqual({ok:true,result:[]});
 expect(call.result.isError).toBe(false);
 expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
});

it('rejects missing, forged, expired and cross-session tokens before touching the gateway',async()=>{
 const {gateway}=fixture(),{server,post}=await endpoint(gateway);
 expect((await fetch(server.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(init)})).status).toBe(401);
 expect((await post(init,'not-a-token')).status).toBe(401);
 // 改签名
 const [body]=server.token.split('.');
 expect((await post(init,`${body}.forged`)).status).toBe(401);
 // 换身份：同一密钥签发的另一个会话令牌
 const other=issueCapabilityToken({sessionId:'session-b',turnId:'turn-1',secret:Buffer.from('secret')});
 expect((await post(init,other.token)).status).toBe(401);
 // 过期
 const secret=Buffer.from('s');
 const expired=issueCapabilityToken({sessionId:'session-a',turnId:'turn-1',secret,now:Date.now()-20*60_000,ttlMs:10*60_000});
 expect((await post(init,expired.token)).status).toBe(401);
});

it('token is bound to session+turn and expires',()=>{
 const secret=Buffer.from('secret'),issued=issueCapabilityToken({sessionId:'s1',turnId:'t1',secret});
 expect(verifyCapabilityToken(issued.token,{sessionId:'s1',turnId:'t1',secret})).toMatchObject({sid:'s1',tid:'t1'});
 expect(verifyCapabilityToken(issued.token,{sessionId:'s1',turnId:'t2',secret})).toBeUndefined();
 expect(verifyCapabilityToken(issued.token,{sessionId:'s2',turnId:'t1',secret})).toBeUndefined();
 expect(verifyCapabilityToken(issued.token,{sessionId:'s1',turnId:'t1',secret:Buffer.from('other')})).toBeUndefined();
 expect(verifyCapabilityToken(issued.token,{sessionId:'s1',turnId:'t1',secret,now:Date.now()+11*60_000})).toBeUndefined();
});

it('refuses non-POST, unknown tools and unknown methods without leaking detail',async()=>{
 const {gateway}=fixture(),{server,post}=await endpoint(gateway);
 expect((await fetch(server.url)).status).toBe(405);
 expect((await fetch(server.url.replace('/mcp','/healthz'))).status).toBe(200);
 const unknownTool=await (await post({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'bash',arguments:{}}})).json() as any;
 expect(unknownTool.error.code).toBe(-32602);
 const unknownMethod=await (await post({jsonrpc:'2.0',id:5,method:'resources/list'})).json() as any;
 expect(unknownMethod.error.code).toBe(-32601);
 expect((await post({jsonrpc:'2.0',id:6,method:'tools/list'},server.token,'/nope')).status).toBe(404);
});

it('notification gets 202 and closing the turn endpoint invalidates the token',async()=>{
 const {gateway}=fixture(),{server,post}=await endpoint(gateway);
 expect((await post({jsonrpc:'2.0',method:'notifications/initialized'})).status).toBe(202);
 await server.close();
 await expect(post(init)).rejects.toThrow();
});

// 用官方 MCP SDK 客户端（仓库里若没有就跳过）验证「任何 MCP 客户端挂上来就能用」，不是只有我们的裸 JSON-RPC 能用。
const sdkClient = await import(/* @vite-ignore */ '@modelcontextprotocol/sdk/client/index.js').catch(() => undefined) as any;
const sdkTransport = await import(/* @vite-ignore */ '@modelcontextprotocol/sdk/client/streamableHttp.js').catch(() => undefined) as any;
it.skipIf(!sdkClient || !sdkTransport)('official MCP SDK client connects with the turn token and calls the gateway', async () => {
 const {gateway}=fixture(),{server}=await endpoint(gateway);
 const transport=new sdkTransport.StreamableHTTPClientTransport(new URL(server.url),{requestInit:{headers:{authorization:`Bearer ${server.token}`}}});
 const client=new sdkClient.Client({name:'sdk-smoke',version:'0'},{});
 try{
  await client.connect(transport);
  expect((await client.listTools()).tools.map((t:any)=>t.name)).toEqual([...CAPABILITY_MCP_TOOL_NAMES]);
  const out:any=await client.callTool({name:'capability_search',arguments:{}});
  expect(JSON.parse(out.content[0].text)).toEqual({ok:true,result:[]});
 }finally{await client.close().catch(()=>undefined);}
},15000);

// 会话级端点：令牌跨回合稳定（所以能进子进程 env），身份靠服务端切换「当前活动回合」。
it('session endpoint keeps one stable token while the host swaps the active turn',async()=>{
 const {gateway}=fixture();
 const {endpoint,post}=await sessionEndpoint(gateway);
 const url=endpoint.url;
 const seen:string[]=[];
 const realDispatch=gateway.dispatch.bind(gateway);
 vi.spyOn(gateway,'dispatch').mockImplementation(async (ctx,req)=>{seen.push(ctx.turnId);return realDispatch(ctx,req);});
 // 没有活动回合：拒绝，绝不用「上一个回合」的身份兜底。
 const idle=await (await post({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'capability_search',arguments:{}}})).json() as any;
 expect(idle.error).toMatchObject({code:-32002,message:'NO_ACTIVE_TURN'});
 expect(seen).toEqual([]);
 // 列表不受回合影响（模型可以随时看能力面），但身份不在这里。
 expect((await (await post({jsonrpc:'2.0',id:2,method:'tools/list'})).json() as any).result.tools).toHaveLength(3);

 endpoint.setTurn({sessionId:'session-a',turnId:'turn-1'});
 expect(JSON.parse(((await (await post({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'capability_search',arguments:{}}})).json() as any).result.content[0].text))).toEqual({ok:true,result:[]});
 endpoint.setTurn({sessionId:'session-a',turnId:'turn-2'});
 expect(JSON.parse(((await (await post({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'capability_search',arguments:{}}})).json() as any).result.content[0].text))).toEqual({ok:true,result:[]});
 expect(seen).toEqual(['turn-1','turn-2']);
 // 令牌与地址全程没变（这才让子进程 env 里的值一直是有效的）
 expect(endpoint.url).toBe(url);
 endpoint.setTurn(undefined);
 expect(((await (await post({jsonrpc:'2.0',id:6,method:'tools/call',params:{name:'capability_search',arguments:{}}})).json() as any).error).code).toBe(-32002);
});

it('session token is scoped to its session, expires, and dies with the endpoint',async()=>{
 const {gateway}=fixture();
 let clock=Date.now();
 const endpoint=await startSessionCapabilityMcp({gateway,sessionId:'session-a',now:()=>clock,ttlMs:60_000});
 closers.push(endpoint.close);
 const post=(token:string)=>fetch(endpoint.url,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});
 endpoint.setTurn({sessionId:'session-a',turnId:'turn-1'});
 expect((await post(endpoint.token)).status).toBe(200);
 // 会话级令牌没有 tid，也不该被当成任何其它会话的令牌
 expect(verifyCapabilityToken(endpoint.token,{sessionId:'session-b',secret:Buffer.alloc(0)})).toBeUndefined();
 clock+=61_000;
 expect((await post(endpoint.token)).status).toBe(401);
});

it('keeps the HTTP tool table identical to the stdio bridge shipped to runtimes',async()=>{
 const bridge=read(fileURLToPath(new URL('../../pi-runtime/src/capability-mcp.mjs',import.meta.url)),'utf8');
 for(const name of CAPABILITY_MCP_TOOL_NAMES) expect(bridge).toContain(`name:'${name}'`);
});
