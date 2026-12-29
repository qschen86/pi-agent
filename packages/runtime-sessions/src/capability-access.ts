/** The host binds session+turn to a private socket. Model arguments cannot choose identity. */
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {capabilityTurn} from './capability-turn.js';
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
// localOnly also marks the host-bounded mailbox broker as safe under file read-only profiles.
export interface CapabilityAccess {localOnly?:true;socketPath:string;bridgePath:string;http?:CapabilityHttpAccess}
export async function startCapabilityAccess(
 gateway:CapabilityGateway, context:ExecutionContext, options:{http?:CapabilityHttpAccess|false;deferApproval?:boolean}={}
){
 const root=mkdtempSync(join(tmpdir(),'cg-'));
 // Keep per-turn files separate from the broker socket. Both transports share the same cleanup.
 const downloadDir=context.localData?.registry.hasEnabled('local.runtime-sessions.attachments') ? join(root,'files') : undefined;
 if(downloadDir) mkdirSync(downloadDir,{mode:0o700});
 const turn=capabilityTurn(gateway,context.localData && downloadDir
   ? {...context,localData:{...context.localData,downloadDir}} : context);
 // 收包有时限。合法请求交给宿主后由执行阶段独立计时，人工等待不占预算。
 const server=await serveJSON(join(root,'g.sock'),(req,signal)=>turn.dispatch(req,!!options.deferApproval,signal),{processingTimeoutMs:0});
 return {
  downloadDir,
  continuation:turn.continuation,
  dispatchHttp:(req:unknown,signal:AbortSignal)=>turn.dispatch(req,true,signal),
  access:{
   ...(context.externalReadOnly || context.mailboxReadOnly || context.localData?.readOnly || context.localData?.localOnly ? {localOnly:true as const} : {}),
   socketPath:server.socketPath,
   bridgePath:stableBridgePath(fileURLToPath(new URL('../../pi-runtime/src/capability-mcp.mjs',import.meta.url))),
   ...(options.http?{http:options.http}:{})
  } satisfies CapabilityAccess,
  dispose:async()=>{turn.close();await server.close();rmSync(root,{recursive:true,force:true});}
 };
}
