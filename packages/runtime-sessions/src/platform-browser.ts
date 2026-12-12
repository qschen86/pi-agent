/** Host-owned browser lifecycle and screenshot receipts, shared by every runtime. */
import {createServer, type Socket} from 'node:net';
import {createHash, randomUUID} from 'node:crypto';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, realpathSync, copyFileSync, lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative, resolve, isAbsolute, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium, type Browser, type Locator, type Page} from 'playwright';
import {DEFAULT_WAIT_MS, buildLocator, diagnoseFailure, hasLocator, queryElements, validateLocateParams, waitMsOf} from './platform-browser-locate.js';
import type {DriverEvent} from './driver.js';
import {readChatGPTShare} from './chatgpt-share.js';
import {readPublicLink} from './public-link-reader.js';
import {stableBridgePath} from './stable-bridge-path.js';
/** 验收登录态：令牌只在宿主进程里流转，由本服务写进浏览器 Cookie，不经过模型；revoke 在浏览器关闭时调用。 */
export interface AcceptanceAuth {value:string;expiresAtMs:number;revoke():void}
export type AcceptanceAuthProvider=(sessionId:string)=>AcceptanceAuth;
const ACCEPTANCE_HOST='console.example.com',ACCEPTANCE_COOKIE='pi_agent_session',ACCEPTANCE_RENEW_BEFORE_MS=30*60_000;
export interface BrowserAccess {socketPath: string; pointerPath?: string; bridgePath: string; hookPath: string}
const rawBrowserBridgePath=fileURLToPath(new URL('../../pi-runtime/src/platform-browser-mcp.mjs',import.meta.url));
export const stableBrowserBridgePath=stableBridgePath;
export const browserBridgePath=stableBrowserBridgePath(rawBrowserBridgePath);
export const browserHookPath=fileURLToPath(new URL('../../pi-runtime/src/screenshot-policy-hook.mjs',import.meta.url));
export interface ScreenshotReceipt {receiptId:string;sessionId:string;turnId:string;path:string;sha256:string;url:string;width:number;height:number;theme:string;capturedAt:string}
export function verifyScreenshotReceipt(receipt:ScreenshotReceipt,sessionId:string,events:readonly {source:string;tool?:{name:string;input?:string;output?:string;status?:string}}[]):boolean {
 if(receipt.sessionId!==sessionId||!events.some(e=>e.source!=='platform'&&/platform_browser(?:__|\.)browser|^platform_browser$/.test(e.tool?.name??'')&&/completed|success/.test(e.tool?.status??'')&&/"action"\s*:\s*"screenshot"/.test(e.tool?.input??'')&&e.tool?.output?.includes(receipt.receiptId)))return false;
 try{return createHash('sha256').update(readFileSync(receipt.path)).digest('hex')===receipt.sha256;}catch{return false;}
}
export async function startPlatformBrowser(options:{sessionId:string;turnId:string;workspace:string;outputDir:string;event(e:DriverEvent):void;launch?:()=>Promise<Browser>;linkOnly?:boolean;acceptanceAuth?:AcceptanceAuthProvider}) {
 const tag=createHash('sha256').update(options.sessionId).digest('hex').slice(0,12);
 const dir=mkdtempSync(join(tmpdir(),`pb-${tag}-`)), socketPath=join(dir,'b.sock'), pointer=join(tmpdir(),`pb-${tag}.sock`);
 // Pin the guard bytes outside the agent workspace for this turn.
 for(const name of ['screenshot-policy-hook.mjs','screenshot-policy.mjs']){copyFileSync(fileURLToPath(new URL('../../pi-runtime/src/'+name,import.meta.url)),join(dir,name));chmodSync(join(dir,name),0o400);}
 let browser:Browser|undefined,page:Page|undefined,opening:Promise<Page>|undefined,closed=false,busy=false,theme='light';
 const sockets=new Set<Socket>(),receipts:ScreenshotReceipt[]=[];
 let acceptance:AcceptanceAuth|undefined;
 function revokeAcceptance(){const a=acceptance;acceptance=undefined;try{a?.revoke();}catch{}}
 async function closeBrowser(){page=undefined;const pending=opening;opening=undefined;await pending?.catch(()=>undefined);await browser?.close();browser=undefined;revokeAcceptance();}
 /** 打开备用域名前确保 Cookie 有效：没有或剩余不足 30 分钟就重新签发（旧的作废）；只给备用域名写，本机地址本来免登录。 */
 async function ensureAcceptanceCookie(current:Page,url:URL){
  if(!options.acceptanceAuth||url.hostname!==ACCEPTANCE_HOST)return;
  if(acceptance&&acceptance.expiresAtMs-Date.now()>ACCEPTANCE_RENEW_BEFORE_MS)return;
  const next=options.acceptanceAuth(options.sessionId);
  try{await current.context().addCookies([{name:ACCEPTANCE_COOKIE,value:next.value,domain:ACCEPTANCE_HOST,path:'/',httpOnly:true,secure:true,sameSite:'Lax',expires:Math.floor(next.expiresAtMs/1000)}]);}
  catch(error){try{next.revoke();}catch{}throw error;}
  const previous=acceptance;acceptance=next;try{previous?.revoke();}catch{}
 }
 async function getPage(){
  if(closed)throw new Error('Browser service closed');
  if(!page){theme='light';opening??=(async()=>{browser=await(options.launch?.()??chromium.launch({headless:true}));if(closed){await browser.close();throw new Error('Browser service closed');}const context=await browser.newContext({viewport:{width:390,height:844},colorScheme:'light',serviceWorkers:'block'});context.setDefaultTimeout(DEFAULT_WAIT_MS);return context.newPage();})();page=await opening;}
  return page;
 }
 function assertUrl(raw:string){
  // Only this exact empty document is allowed; other about:/data: documents stay blocked.
  if(raw==='about:blank')return;
  const allowed='open 允许 http://127.0.0.1:<port>、http://localhost:<port>、http://[::1]:<port>（均也支持 https）及 http(s)://console.example.com，以及 about:blank；不允许 URL 用户名/密码。';
  const recovery='预览请在 worktree 内运行：python3 -m http.server 8765 --bind 127.0.0.1 --directory .ui-refinement-runs；再 open http://127.0.0.1:8765/<run>/preview.html（把 <run> 换成产物目录名）。';
  let u:URL;try{u=new URL(raw);}catch{throw new Error('URL_REJECTED：地址格式无效。'+allowed+recovery);}
  if(u.protocol==='file:')throw new Error('FILE_SCHEME_REJECTED：不开放本地文件读取，请改用 HTTP 预览。'+allowed+recovery);
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||!['127.0.0.1','localhost','[::1]','console.example.com'].includes(u.hostname))throw new Error('URL_REJECTED：'+allowed+recovery);
 }
 async function execute(raw:Record<string,unknown>,signal:AbortSignal){
  if(typeof raw.action!=='string')throw new Error('action required');
  const p:Record<string,unknown>&{action:string}={...raw,action:BROWSER_ACTION_ALIASES[raw.action]??raw.action};
  if(p.action==='read_chatgpt_share')return readChatGPTShare(p.url,signal);
  if(p.action==='read_link')return readPublicLink(p.url,signal);
  if(options.linkOnly)throw new Error('此工具仅用于补读公开链接');
  if(p.action==='close'){await closeBrowser();return {ok:true};}
  touch();
  const current=await getPage();
  const interactive=['click','fill','select','press','upload'].includes(p.action);
  if(interactive||p.action==='query')validateLocateParams(p);
  const waitMs=waitMsOf(p);
  const selector=()=>buildLocator(current,p);
  const act=async(run:(l:Locator,o:{timeout:number})=>Promise<unknown>)=>{try{await run(selector(),{timeout:waitMs});}catch(e){if((e as Error).name==='TimeoutError')throw new Error(await diagnoseFailure(current,p,(e as Error).message));throw e;}};
  const value=()=>{if(typeof p.value!=='string'||p.value.length>10000)throw new Error('value required');return p.value;};
  switch(p.action){
   case 'open':assertUrl(String(p.url));await ensureAcceptanceCookie(current,new URL(String(p.url)));await current.unroute('**/*');await current.route('**/*',route=>{if(route.request().isNavigationRequest())try{assertUrl(route.request().url());}catch{return route.abort();}return route.continue();});await current.goto(String(p.url),{waitUntil:'domcontentloaded',timeout:20000});break;
   case 'inspect':return {ok:true,url:current.url(),dom:(await current.locator('body').ariaSnapshot()).slice(0,24000)};
   case 'query':if(!hasLocator(p))throw new Error('参数错误：query 需要 selector 或 role / text / label');return queryElements(current,p);
   case 'click':await act((l,o)=>l.click(o));break;
   case 'fill':{const v=value();await act((l,o)=>l.fill(v,o));break;}
   case 'select':{const v=value();await act((l,o)=>l.selectOption(v,o));break;}
   case 'press':{const v=value();await act((l,o)=>l.press(v,o));break;}
   case 'upload':{const path=realpathSync(resolve(options.workspace,String(p.path))),rel=relative(realpathSync(options.workspace),path);if(rel.startsWith('..')||isAbsolute(rel))throw new Error('Upload must be inside workspace');await act((l,o)=>l.setInputFiles(path,o));break;}
   case 'viewport':{const width=Number(p.width),height=Number(p.height);if(!Number.isInteger(width)||!Number.isInteger(height)||width<320||width>2560||height<320||height>2560)throw new Error('Invalid viewport');await current.setViewportSize({width,height});break;}
   case 'theme':if(p.theme!=='light'&&p.theme!=='dark')throw new Error('Invalid theme');theme=p.theme;await current.emulateMedia({colorScheme:p.theme});break;
   case 'screenshot':{
    assertUrl(current.url());
    const receiptId=randomUUID();mkdirSync(options.outputDir,{recursive:true,mode:0o700});
    const root=realpathSync(options.workspace),output=realpathSync(options.outputDir),rel=relative(root,output);
    if(rel.startsWith('..')||isAbsolute(rel))throw new Error('Screenshot output escaped workspace');
    const path=join(output,receiptId+'.png');
    const bytes=await current.screenshot({fullPage:p.fullPage===true,timeout:15000,animations:'disabled'});writeFileSync(path,bytes,{flag:'wx',mode:0o400});
    const size=current.viewportSize()!;
    const receipt:ScreenshotReceipt={receiptId,sessionId:options.sessionId,turnId:options.turnId,path,sha256:createHash('sha256').update(bytes).digest('hex'),url:current.url(),...size,theme,capturedAt:new Date().toISOString()};
    options.event({key:'platform-browser:'+receiptId,kind:'tool',source:'platform',parserVersion:'platform-browser@1',availability:'recorded',tool:{name:'platform_browser.receipt',status:'completed',output:JSON.stringify(receipt)}});receipts.push(receipt);return {ok:true,...receipt};
   }
   default:throw new Error(unsupportedActionMessage(String(raw.action)));
  }
  return {ok:true,url:current.url()};
 }
 const recordOutput=(line:string)=>{try{writeFileSync(`${socketPath}.log`,line+'\n',{flag:'a',mode:0o600});}catch{/* best-effort log for ACP runtimes */}};
 const server=createServer(socket=>{const cancellation=new AbortController();sockets.add(socket);socket.once('close',()=>{sockets.delete(socket);cancellation.abort();});socket.setTimeout(65000,()=>socket.destroy());let buffer='';socket.on('data',chunk=>{buffer+=chunk;if(buffer.length>128000){socket.destroy();return;}if(!buffer.includes('\n'))return;socket.removeAllListeners('data');if(busy||closed){const line=JSON.stringify({ok:false,error:'Browser busy or closed'});recordOutput(line);socket.end(line+'\n');return;}busy=true;let timer:NodeJS.Timeout;
  const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{void closeBrowser();reject(new Error('Browser action exceeded 60s'));},60000);});
  void Promise.race([Promise.resolve().then(()=>execute(JSON.parse(buffer.split('\n')[0]),cancellation.signal)),timeout]).then(result=>{const line=JSON.stringify(result);recordOutput(line);socket.end(line+'\n');},error=>{const line=JSON.stringify({ok:false,error:String(error.message)});recordOutput(line);socket.end(line+'\n');}).finally(()=>{clearTimeout(timer);busy=false;});
 });});
 try{await new Promise<void>((yes,no)=>{server.once('error',no);server.listen(socketPath,yes);});}catch(error){rmSync(dir,{recursive:true,force:true});throw error;}chmodSync(socketPath,0o600);
 // 在本轮 socket 监听就绪后再原子切换每会话指针，避免并发 MCP 桥接读到半截内容或连上未就绪的 socket。
 const pointerTmp=`${pointer}.${randomUUID().slice(0,8)}.tmp`;
 try{writeFileSync(pointerTmp,socketPath,{mode:0o600,flag:'wx'});renameSync(pointerTmp,pointer);}catch{try{rmSync(pointerTmp,{force:true});}catch{}}
 let idle:NodeJS.Timeout|undefined;
 function touch(){clearTimeout(idle);idle=setTimeout(()=>{void closeBrowser();},180000);idle.unref();}
 async function dispose(){if(closed)return;closed=true;clearTimeout(idle);for(const s of sockets)s.destroy();server.close();await closeBrowser();try{if(readFileSync(pointer,'utf8').trim()===socketPath)rmSync(pointer,{force:true});}catch{}rmSync(dir,{recursive:true,force:true});}
 return {access:{socketPath,pointerPath:pointer,bridgePath:stableBrowserBridgePath(rawBrowserBridgePath),hookPath:join(dir,'screenshot-policy-hook.mjs')} satisfies BrowserAccess,receipts,dispose};
}

export const BROWSER_ACTIONS=['open','inspect','click','fill','select','press','upload','query','viewport','theme','screenshot','close','read_link','read_chatgpt_share'] as const;
/** Playwright-style names models tend to guess; mapped onto the supported action with the same selector/value parameters. */
const BROWSER_ACTION_ALIASES:Record<string,string>={input:'fill',type:'fill',keyboard:'press',key:'press'};
export function unsupportedActionMessage(action:string):string{
 const hint=action==='evaluate'||action==='eval'?'；不支持执行任意脚本，请用 inspect 读取 DOM':'';
 return `Unsupported browser action: ${JSON.stringify(action)}。支持的 action：${BROWSER_ACTIONS.join(', ')}${hint}。fill/press/select 需要 selector 与 value，click 需要 selector；input/type 等同 fill，keyboard/key 等同 press`;
}

/** Only host receipts plus a successful native screenshot call authorize a reported image. */
export function screenshotReportProblems(text:string,sessionId:string,workspace:string,events:readonly {source:string;tool?:{name:string;input?:string;output?:string;status?:string}}[]):string[]{
 if(!/截图|screenshot|改前|改后/i.test(text))return [];
 const receipts:ScreenshotReceipt[]=[];
 for(const e of events)if(e.source==='platform'&&e.tool?.name==='platform_browser.receipt')try{receipts.push(JSON.parse(e.tool.output??''));}catch{/* invalid host receipt is never accepted */}
 const refs=[...text.matchAll(/!?\[[^\]]*\]\(<?([^)>]+\.(?:png|jpe?g|webp))>?\)/gi)].map(x=>resolve(workspace,x[1]));
 return [...new Set(refs)].filter(path=>!receipts.some(r=>r.path===path&&verifyScreenshotReceipt(r,sessionId,events))).map(path=>`截图缺少平台工具来源或字节不匹配：${path}`);
}
