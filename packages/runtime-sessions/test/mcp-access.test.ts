import {it,expect,afterEach} from 'vitest';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {
  CAPABILITY_MCP_SERVER, capabilityPointerPath, capabilityStdioServer, claudeCapabilityMcp, codexCapabilityMcp,
  antigravityCapabilityMcp, capabilityHttpEnv,
  claudeCapabilityHttpMcp, codexCapabilityHttpMcp, antigravityCapabilityHttpMcp
} from '../src/mcp-access.js';
import type {CapabilityAccess} from '../src/capability-access.js';

const roots:string[]=[];
afterEach(()=>{for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
const rootDir=()=>{const r=mkdtempSync(join(tmpdir(),'mcp-access-'));roots.push(r);return r;};
const access=(over:{socketPath?:string;http?:CapabilityAccess['http']}={}):CapabilityAccess=>({socketPath:over.socketPath??'/run/turn.sock',bridgePath:'/host/capability-mcp.mjs',...(over.http?{http:over.http}:{})});

it('claude-code gets an mcpServers map with fixed argv',()=>{
 expect(claudeCapabilityMcp(access())).toEqual({[CAPABILITY_MCP_SERVER]:{command:process.execPath,args:['/host/capability-mcp.mjs','/run/turn.sock']}});
 expect(CAPABILITY_MCP_SERVER).toBe('capability_gateway');
});

const gatewayApproval = {
 default_tools_approval_mode: 'approve',
 enabled_tools: ['capability_search', 'capability_describe', 'capability_invoke']
};
it('codex gets config override keys with the same command and bounded timeouts',()=>{
 expect(codexCapabilityMcp(access())).toEqual({'mcp_servers.capability_gateway':{command:process.execPath,args:['/host/capability-mcp.mjs','/run/turn.sock'],startup_timeout_sec:15,tool_timeout_sec:900,...gatewayApproval}});
});

it('antigravity gets a session-stable pointer so tool declarations never change across turns',()=>{
 const session='platform-session-1',first=antigravityCapabilityMcp(access({socketPath:'/run/turn1.sock'}),session);
 const pointer=capabilityPointerPath(session);
 expect(first).toEqual({name:'capability_gateway',command:process.execPath,args:['/host/capability-mcp.mjs',pointer],env:[]});
 expect(readFileSync(pointer,'utf8').trim()).toBe('/run/turn1.sock');
 expect(statSync(pointer).mode & 0o777).toBe(0o600);
 const second=antigravityCapabilityMcp(access({socketPath:'/run/turn2.sock'}),session);
 // 第二轮 args 一模一样（缓存前缀稳定），只有 pointer 里的内容换成本轮 socket。
 expect(second).toEqual(first);
 expect(readFileSync(pointer,'utf8').trim()).toBe('/run/turn2.sock');
 expect(capabilityPointerPath('another-session')).not.toBe(pointer);
});

it('stdio bridge resolves the pointer file at call time instead of at spawn time',async()=>{
 const root=rootDir(),socketPath=join(root,'g.sock');
 const server=createServer(s=>s.once('data',()=>s.end(JSON.stringify({ok:true,result:[{connectionId:'c1'}]})+'\n')));
 await new Promise<void>(yes=>server.listen(socketPath,()=>yes()));
 const bridge=fileURLToPath(new URL('../../pi-runtime/src/capability-mcp.mjs',import.meta.url));
 const pointer=antigravityCapabilityMcp({socketPath,bridgePath:bridge},'pointer-session').args[1];
 // agy 复用同一个 MCP 子进程：spawn 时只有 pointer，调用时才解析出本轮 socket。
 const child=spawn(process.execPath,[bridge,pointer],{stdio:['pipe','pipe','pipe']});
 let output='';child.stdout.setEncoding('utf8');child.stdout.on('data',c=>{output+=c;});
 try{
  const exited=new Promise<number|null>((yes,no)=>{child.once('error',no);child.once('exit',yes);});
  child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'capability_search',arguments:{}}})+'\n');
  expect(await exited).toBe(0);
  expect(JSON.parse(JSON.parse(output).result.content[0].text)).toEqual({ok:true,result:[{connectionId:'c1'}]});
 }finally{child.kill();await new Promise<void>(yes=>server.close(()=>yes()));}
},5000);

it('http channel is advertised to new runtimes as url + turn token env only',()=>{
 expect(capabilityHttpEnv(access())).toEqual({});
 expect(capabilityHttpEnv(access({http:{url:'http://127.0.0.1:1234/mcp',token:'t',expiresAt:'2026-11-29T00:00:00.000Z'}}))).toEqual({
  PI_PLATFORM_MCP_URL:'http://127.0.0.1:1234/mcp',
  PI_PLATFORM_MCP_TOKEN:'t',
  PI_PLATFORM_MCP_EXPIRES_AT:'2026-11-29T00:00:00.000Z'
 });
});

it('degrades to no server at all when the turn has no http endpoint',()=>{
 expect(claudeCapabilityHttpMcp(access())).toEqual({});
 expect(codexCapabilityHttpMcp(access())).toEqual({});
 expect(antigravityCapabilityHttpMcp(access())).toBeUndefined();
});

it('http config shapes match what the three real clients accept',()=>{
 const a=access({http:{url:'http://127.0.0.1:1234/mcp',token:'t',expiresAt:'2026-11-29T00:00:00.000Z'}});
 // 形状来自 2026-11-29 真机验证：Claude 2.1.329 / Codex CLI / agy acp 都能连上。
 expect(claudeCapabilityHttpMcp(a)).toEqual({capability_gateway:{type:'http',url:'http://127.0.0.1:1234/mcp',headers:{authorization:'Bearer t'}}});
 expect(codexCapabilityHttpMcp(a)).toEqual({'mcp_servers.capability_gateway':{url:'http://127.0.0.1:1234/mcp',http_headers:{Authorization:'Bearer t'},...gatewayApproval}});
 expect(antigravityCapabilityHttpMcp(a)).toEqual({name:'capability_gateway',type:'http',url:'http://127.0.0.1:1234/mcp',headers:[{name:'Authorization',value:'Bearer t'}]});
});

it('bridge argv never accepts caller-supplied paths',()=>{
 const server=capabilityStdioServer(access());
 expect(server.args).toHaveLength(2);
 expect(server.args[1]).toBe('/run/turn.sock');
});
