/** MCP 桥接脚本的启动路径必须跨蓝绿槽稳定：Antigravity 的 MCP 参数一变，每回合顶部工具声明就变，Gemini 前缀缓存整体失效。 */
import {realpathSync, lstatSync} from 'node:fs';
import {join, sep} from 'node:path';
/** 仅当 current 确实指向当前槽时才换用 current 别名：上线后跨蓝绿槽路径稳定，而预发/门禁槽里 current 仍指旧槽，会继续执行本槽自己的新桥接脚本。 */
export function stableBridgePath(real:string,resolveAlias:(path:string)=>string|undefined=p=>{try{return lstatSync(p).isSymbolicLink()?realpathSync(p):undefined;}catch{return undefined;}}):string{
 const marker=sep+'slots'+sep,at=real.lastIndexOf(marker);if(at<0)return real;
 const rest=real.slice(at+marker.length),cut=rest.indexOf(sep);if(cut<=0)return real;
 const base=real.slice(0,at),slotRoot=join(base,'slots',rest.slice(0,cut)),alias=join(base,'current');
 const target=resolveAlias(alias);if(!target)return real;
 let realSlot=slotRoot;try{realSlot=realpathSync(slotRoot);}catch{/* 虚拟路径单测 */}
 return target===slotRoot||target===realSlot?join(alias,rest.slice(cut+1)):real;
}
