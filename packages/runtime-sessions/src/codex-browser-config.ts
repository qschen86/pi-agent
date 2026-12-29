import type {CodexAppServerClient} from './codex-client.js';
import type {BrowserAccess} from './platform-browser.js';

type ListedHook={key:string;command?:string;eventName:string;currentHash:string;source:string;enabled:boolean;trustStatus?:string};
type HookList={data?:Array<{hooks?:ListedHook[];errors?:unknown[]}>};

/** 钩子命令：每一段单引号包起来（Codex 交给 shell 执行）。 */
export function codexHookCommand(...parts:string[]):string {
 return parts.map(x=>"'"+x.replaceAll("'", "'\"'\"'")+"'").join(' ');
}

/**
 * 平台自己的 PreToolUse 钩子（截图策略、问答出稿闸门）：只信任平台命令当次的原生哈希，不给用户 / 插件的钩子放行。
 * 返回可直接放进 thread/start、thread/resume 的 config（含 hooks.state 的可信哈希）。
 */
export async function codexPlatformHooksConfig(client:CodexAppServerClient,cwd:string,commands:string[],extra:Record<string,unknown>={},label='Codex platform hook'):Promise<Record<string,unknown>> {
 const config:Record<string,unknown>={...extra,'features.hooks':true,'hooks.PreToolUse':[{hooks:commands.map(command=>({type:'command',command,timeout:10}))}]};
 // Ephemeral preflight has no user input, model call or durable native-session binding.
 const probe=await client.request('thread/start',{cwd,ephemeral:true,config}) as {thread:{id:string}};
 try {
  const list=await client.request('hooks/list',{threadId:probe.thread.id}) as HookList;
  const hooks=list.data?.flatMap(x=>x.hooks??[])??[];
  const state:Record<string,{trusted_hash:string}>={};
  for(const command of commands){
   const hook=hooks.find(h=>h.command===command&&h.eventName==='preToolUse'&&h.source==='sessionFlags'&&h.enabled);
   if(!hook||!/^sha256:[a-f0-9]{64}$/.test(hook.currentHash)||list.data?.some(x=>x.errors?.length))throw new Error(`${label} qualification failed`);
   state[hook.key]={trusted_hash:hook.currentHash};
  }
  config['hooks.state']=state;
  return config;
 }finally{await client.request('thread/unsubscribe',{threadId:probe.thread.id},10000).catch(()=>{});}
}

/** 真会话上再核一遍：命令里带 needle 的平台钩子已启用且可信。 */
export async function codexPlatformHookTrusted(client:CodexAppServerClient,threadId:string,needle:string):Promise<boolean>{
 const list=await client.request('hooks/list',{threadId}) as HookList;
 return !!list.data?.some(x=>x.hooks?.some(h=>h.command?.includes(needle)&&h.eventName==='preToolUse'&&h.enabled&&h.trustStatus==='trusted'))&&!list.data.some(x=>x.errors?.length);
}

/** Trust only the platform command's exact native hash; never bypass trust for user/plugin hooks. */
export async function codexBrowserConfig(client:CodexAppServerClient,access:BrowserAccess,cwd:string,extraHooks:string[]=[]):Promise<Record<string,unknown>> {
 return codexPlatformHooksConfig(client,cwd,[codexHookCommand(process.execPath,access.hookPath),...extraHooks],
  {'mcp_servers.platform_browser':{command:process.execPath,args:[access.bridgePath,access.socketPath],startup_timeout_sec:15,tool_timeout_sec:70,default_tools_approval_mode:'approve'}},'Codex screenshot hook');
}
export async function verifyCodexBrowserHook(client:CodexAppServerClient,threadId:string,access:BrowserAccess):Promise<void>{
 if(!await codexPlatformHookTrusted(client,threadId,access.hookPath))throw new Error('Codex screenshot hook is not enabled and trusted; input not dispatched');
}
