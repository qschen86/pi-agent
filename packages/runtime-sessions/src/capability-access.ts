/** The host binds session+turn to a private socket. Model arguments cannot choose identity. */
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {serveJSON} from '@pi-agent/broker-transport';
import {stableBridgePath} from './stable-bridge-path.js';
import type {CapabilityGateway,ExecutionContext} from '@pi-agent/capability-gateway';
/**
 * 两条通道，同一套治理：
 *  - stdio（本机 CLI 驱动用）：桥脚本连私有 unix socket，argv 固定。
 *  - HTTP（runtime 无关）：一个地址 + 一个令牌，任何 runtime 或外部 MCP 客户端都能挂。
 *    端点由宿主按会话建（manager 持有），回合身份由服务端按当前活动回合解析，所以令牌在会话内稳定，能放进子进程 env。
 */
export interface CapabilityHttpAccess {url:string;token:string;expiresAt:string}
export interface CapabilityAccess {socketPath:string;bridgePath:string;http?:CapabilityHttpAccess}
export async function startCapabilityAccess(gateway:CapabilityGateway,context:ExecutionContext,options:{http?:CapabilityHttpAccess|false}={}){
 const root=mkdtempSync(join(tmpdir(),'cg-')),abort=new AbortController();
 const server=await serveJSON(join(root,'g.sock'),(req,signal)=>gateway.dispatch({...context,signal:AbortSignal.any([abort.signal,signal])},req),{timeoutMs:15*60*1000});
 return {access:{socketPath:server.socketPath,bridgePath:stableBridgePath(fileURLToPath(new URL('../../pi-runtime/src/capability-mcp.mjs',import.meta.url))),...(options.http?{http:options.http}:{})} satisfies CapabilityAccess,dispose:async()=>{abort.abort();await server.close();rmSync(root,{recursive:true,force:true});}};
}
