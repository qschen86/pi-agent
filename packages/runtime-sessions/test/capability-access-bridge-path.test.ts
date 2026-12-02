import {it,expect,vi} from 'vitest';
import {startCapabilityAccess} from '../src/capability-access.js';

// 能力网关的桥接脚本路径必须经过 stableBridgePath：否则蓝绿切槽会改 Antigravity 的 MCP argv，Gemini 前缀缓存归零（2026-12-01 复发）。
vi.mock('../src/stable-bridge-path.js',()=>({stableBridgePath:(p:string)=>`/stable-alias${p.slice(p.lastIndexOf('/packages/'))}`}));

it('capability bridgePath goes through stableBridgePath',async()=>{
 const gateway={dispatch:async()=>({ok:true})} as never;
 const {access,dispose}=await startCapabilityAccess(gateway,{sessionId:'rt-cg',turnId:'t1'} as never);
 try{expect(access.bridgePath).toBe('/stable-alias/packages/pi-runtime/src/capability-mcp.mjs');}finally{await dispose();}
});
