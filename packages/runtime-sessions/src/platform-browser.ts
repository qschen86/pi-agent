/** Host-owned browser lifecycle and screenshot receipts, shared by every runtime. */
import {createServer, type Socket} from 'node:net';
import {createHash, randomUUID} from 'node:crypto';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, realpathSync, copyFileSync, lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative, resolve, isAbsolute, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium, type Browser, type Locator, type Page} from 'playwright';
import {DEFAULT_WAIT_MS, buildLocator as baseBuildLocator, diagnoseFailure, hasLocator, queryElements, validateLocateParams, waitMsOf} from './platform-browser-locate.js';
import type {DriverEvent} from './driver.js';
import {readChatGPTShare} from './chatgpt-share.js';
import type {LinkProvider} from './link-download.js';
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
/** Explicit disambiguation preserves strict defaults and original locator order. */
function buildLocator(page:Page,p:Record<string,unknown>):Locator{
 if(p.exact!==undefined&&typeof p.exact!=='boolean')throw new Error('exact must be boolean');
 if(p.nth!==undefined&&(!Number.isInteger(p.nth)||Number(p.nth)<0))throw new Error('nth must be a non-negative integer');
 let loc=baseBuildLocator(page,p);
 const exact=p.exact===true;
 const match=(v:string)=>p.pattern===true?new RegExp(v,'i'):v;
 if(exact&&!p.selector&&p.role)loc=page.getByRole(p.role as Parameters<Page['getByRole']>[0],{...(p.name?{name:match(String(p.name))}:{}),exact});
 else if(exact&&!p.selector&&p.text)loc=page.getByText(match(String(p.text)),{exact});
 else if(exact&&!p.selector&&p.label)loc=page.getByLabel(match(String(p.label)),{exact});
 return p.nth===undefined?loc:loc.nth(Number(p.nth));
}
async function strictFailure(page:Page,p:Record<string,unknown>,message:string){
 const loc=buildLocator(page,p),matchCount=await loc.count();
 const candidates=await loc.evaluateAll(nodes=>(nodes as any[]).map((el:any,index:number)=>{
  const tag=el.tagName.toLowerCase();
  const role=el.getAttribute('role')||({button:'button',a:el.hasAttribute('href')?'link':null,input:'textbox',textarea:'textbox'} as Record<string,string|null>)[tag]||null;
  const labelled=(el.getAttribute('aria-labelledby')||'').split(/\s+/).map((id:string)=>el.ownerDocument.getElementById(id)?.textContent||'').join(' ').trim();
  const labels=Array.from(el.labels||[]).map((l:any)=>l.textContent||'').join(' ');
  const text=(el.textContent||'').replace(/\s+/g,' ').trim().slice(0,200);
  const accessibleName=(labelled||el.getAttribute('aria-label')||labels||text||el.getAttribute('title')||'').trim().slice(0,200);
  const parts:string[]=[];let node:any=el;
  while(node){const parent:any=node.parentElement;parts.unshift(node.tagName.toLowerCase()+':nth-child('+(parent?Array.from(parent.children).indexOf(node)+1:1)+')');node=parent;}
  return {index,tag,role,accessibleName,text,suggestedSelector:parts.join(' > ')};
 }));
 const described=await Promise.all(candidates.map(async c=>({...c,visible:await loc.nth(c.index).isVisible(),enabled:await loc.nth(c.index).isEnabled()})));
 const usable=described.filter(c=>c.visible&&c.enabled);
 return {code:'STRICT_MODE_VIOLATION',message,matchCount,candidates:described.sort((a,b)=>Number(b.visible)-Number(a.visible)||Number(b.enabled)-Number(a.enabled)||a.index-b.index).slice(0,10).map(c=>({...c,recommended:usable.length===1&&usable[0].index===c.index}))};
}
const HINTED_LOCATOR_ACTIONS=new Set(['click','press','dblclick']);
function locatorKeyOf(p:Record<string,unknown>):string|undefined{
 const selector=typeof p.selector==='string'&&p.selector?`selector:${p.selector}`:undefined;
 if(selector)return selector;
 const kw=`pattern:${p.pattern===true}`;
 if(typeof p.role==='string'&&p.role)return `role:${p.role}|name:${typeof p.name==='string'?p.name:''}|${kw}`;
 if(typeof p.text==='string'&&p.text)return `text:${p.text}|${kw}`;
 if(typeof p.label==='string'&&p.label)return `label:${p.label}|${kw}`;
 return undefined;
}
export interface ScreenshotReceipt {receiptId:string;sessionId:string;turnId:string;path:string;sha256:string;url:string;width:number;height:number;theme:string;capturedAt:string}
const DIRECT_BROWSER_TOOL=/platform_browser(?:__|\.)browser|^platform_browser$|^mcp_platform_browser(?:_[0-9a-f]+)?_browser$/;
function isNativePlatformBrowserScreenshotCall(tool:{name:string;input?:string;output?:string;status?:string}|undefined):boolean {
 if(!tool||!/completed|success/.test(tool.status??''))return false;
 if(DIRECT_BROWSER_TOOL.test(tool.name??''))return /"action"\s*:\s*"screenshot"/.test(tool.input??'');
 if(tool.name!=='call_mcp_tool')return false;
 try{
  const parsed=JSON.parse(tool.input??'');
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return false;
  const server=parsed.ServerName??parsed.serverName;
  const target=parsed.ToolName??parsed.toolName;
  const args=parsed.Arguments??parsed.arguments;
  return server==='platform_browser'&&target==='browser'&&!!args&&typeof args==='object'&&!Array.isArray(args)&&args.action==='screenshot';
 }catch{return false;}
}
export function verifyScreenshotReceipt(receipt:ScreenshotReceipt,sessionId:string,events:readonly {source:string;tool?:{name:string;input?:string;output?:string;status?:string}}[]):boolean {
 if(receipt.sessionId!==sessionId||!events.some(e=>e.source!=='platform'&&isNativePlatformBrowserScreenshotCall(e.tool)&&e.tool?.output?.includes(receipt.receiptId)))return false;
 try{return createHash('sha256').update(readFileSync(receipt.path)).digest('hex')===receipt.sha256;}catch{return false;}
}
export async function startPlatformBrowser(options:{sessionId:string;turnId:string;workspace:string;outputDir:string;event(e:DriverEvent):void;launch?:()=>Promise<Browser>;linkOnly?:boolean;linkProvider?:LinkProvider;renderCompound?:(input:unknown)=>unknown;platformUi?:(input:{action:string;catalogId?:unknown;messages?:unknown})=>unknown;acceptanceAuth?:AcceptanceAuthProvider;previewUrls?:string[];previewUrl?:string}) {
 const registeredPreviews=(options.previewUrls??[]).concat(options.previewUrl?[options.previewUrl]:[]).map(raw=>{try{const u=new URL(raw);return {origin:u.origin,path:u.pathname};}catch{return undefined;}}).filter((x):x is {origin:string;path:string}=>Boolean(x));
 const tag=createHash('sha256').update(options.sessionId).digest('hex').slice(0,12);
 const dir=mkdtempSync(join(tmpdir(),`pb-${tag}-`)), socketPath=join(dir,'b.sock'), pointer=join(tmpdir(),`pb-${tag}.sock`);
 // Pin the guard bytes outside the agent workspace for this turn.
 for(const name of ['screenshot-policy-hook.mjs','screenshot-policy.mjs']){copyFileSync(fileURLToPath(new URL('../../pi-runtime/src/'+name,import.meta.url)),join(dir,name));chmodSync(join(dir,name),0o400);}
 let browser:Browser|undefined,page:Page|undefined,opening:Promise<Page>|undefined,closed=false,busy=false,theme='light';
 const sockets=new Set<Socket>(),receipts:ScreenshotReceipt[]=[];
 const locatorFailures=new Map<string,number>();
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
 function isSessionPreviewFile(u:URL){
  if(u.host)return false;
  let root:string,draft:string,file:string;
  try{
   root=realpathSync(options.workspace);
   draft=realpathSync(join(root,'.ui-refinement-runs'));
   if(draft!==join(root,'.ui-refinement-runs'))return false;
   file=realpathSync(fileURLToPath(u));
  }catch{return false;}
  const rel=relative(draft,file);
  return Boolean(rel)&&!rel.startsWith('..')&&!isAbsolute(rel);
 }
 function assertUrl(raw:string){
  // Only this exact empty document is allowed; other about:/data: documents stay blocked.
  if(raw==='about:blank')return;
  const allowed='open 允许 http://127.0.0.1:<port>、http://localhost:<port>、http://[::1]:<port>（均也支持 https）及 http(s)://console.example.com，宿主登记的本会话预览地址条目、本会话工作区 .ui-refinement-runs/ 内的 file:// 预览文件及 about:blank；不允许 URL 用户名/密码。';
  const recovery='预览请在 worktree 内运行：python3 -m http.server 8765 --bind 127.0.0.1 --directory .ui-refinement-runs；再 open http://127.0.0.1:8765/<run>/preview.html（把 <run> 换成产物目录名）。';
  let u:URL;try{u=new URL(raw);}catch{throw new Error('URL_REJECTED：地址格式无效。'+allowed+recovery);}
  if(u.protocol==='file:'){
   if(isSessionPreviewFile(u))return;
   throw new Error('FILE_SCHEME_REJECTED：仅放行本会话工作区 .ui-refinement-runs/ 内的预览文件，其余本地文件仍需改用 HTTP 预览。'+allowed+recovery);
  }
  const registered=registeredPreviews.some(p=>p.origin===u.origin&&(u.pathname===p.path||u.pathname.startsWith(p.path.endsWith('/')?p.path:p.path+'/')));
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||(!registered&&!['127.0.0.1','localhost','[::1]','console.example.com'].includes(u.hostname)))throw new Error('URL_REJECTED：'+allowed+recovery);
 }
 async function execute(raw:Record<string,unknown>,signal:AbortSignal){
  if(raw.__tool==='platform_ui'){
   if(options.linkOnly)throw new Error('此工具仅用于补读公开链接');
   if(!options.platformUi||closed)throw new Error('UI publishing unavailable');
   if(Object.keys(raw).some(k=>!['__tool','action','catalogId','messages'].includes(k)))throw new Error('Invalid platform_ui request');
   if(raw.action!=='describe'&&raw.action!=='emit')throw new Error('Unsupported platform_ui action: expected describe or emit');
   return options.platformUi({action:raw.action,...(raw.catalogId!==undefined?{catalogId:raw.catalogId}:{}),...(raw.messages!==undefined?{messages:raw.messages}:{})});
  }
  if(typeof raw.action!=='string')throw new Error('action required');
  const p:Record<string,unknown>&{action:string}={...raw,action:BROWSER_ACTION_ALIASES[raw.action]??raw.action};
  if(p.action==='read_chatgpt_share')return readChatGPTShare(p.url,signal,options.linkProvider);
  if(p.action==='read_link')return readPublicLink(p.url,signal,options.linkProvider);
  if(options.linkOnly)throw new Error('此工具仅用于补读公开链接');
  if(p.action==='render_compound'){
   if(!options.renderCompound||closed)throw new Error('UI publishing unavailable');
   if(Object.keys(raw).some(k=>!['action','value'].includes(k))||typeof p.value!=='string'||p.value.length>16000)throw new Error('Invalid compound request');
   return options.renderCompound(JSON.parse(p.value));
  }
  if(p.action==='close'){await closeBrowser();return {ok:true};}
  touch();
  const current=await getPage();
  const interactive=['click','fill','select','press','upload'].includes(p.action);
  if(interactive||p.action==='query')validateLocateParams(p);
  const waitMs=waitMsOf(p);
  const selector=()=>buildLocator(current,p);
  const key=HINTED_LOCATOR_ACTIONS.has(p.action)?locatorKeyOf(p):undefined;
  const act=async(run:(l:Locator,o:{timeout:number})=>Promise<unknown>)=>{try{await run(selector(),{timeout:waitMs});if(key)locatorFailures.delete(key);}catch(e){if(['click','fill'].includes(p.action)&&/strict mode violation/.test((e as Error).message)){try{Object.assign(e as Error,await strictFailure(current,p,(e as Error).message));}catch{/* Preserve original failure if the page changed during diagnosis. */}throw e;}if((e as Error).name==='TimeoutError'){const message=await diagnoseFailure(current,p,(e as Error).message);if(!key)throw new Error(message);const count=(locatorFailures.get(key)??0)+1;locatorFailures.set(key,count);const hint=count>=2?`该定位器未命中，请先执行 action=query 确认目标（本次会话该定位器已失败 ${count} 次）`:'该定位器未命中，请先执行 action=query 确认目标';throw new Error(message+'\n'+hint);}throw e;}};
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
  void Promise.race([Promise.resolve().then(()=>execute(JSON.parse(buffer.split('\n')[0]),cancellation.signal)),timeout]).then(result=>{const line=JSON.stringify(result);recordOutput(line);socket.end(line+'\n');},error=>{const line=JSON.stringify({ok:false,error:String(error.message),...(error.code?{code:error.code}:{}),...(error.details?{details:error.details}:{}),...(error.code==='STRICT_MODE_VIOLATION'?{message:error.message,matchCount:error.matchCount,candidates:error.candidates}:{})});recordOutput(line);socket.end(line+'\n');}).finally(()=>{clearTimeout(timer);busy=false;});
 });});
 try{await new Promise<void>((yes,no)=>{server.once('error',no);server.listen(socketPath,yes);});}catch(error){rmSync(dir,{recursive:true,force:true});throw error;}chmodSync(socketPath,0o600);
 // 在本轮 socket 监听就绪后再原子切换每会话指针，避免并发 MCP 桥接读到半截内容或连上未就绪的 socket。
 const pointerTmp=`${pointer}.${randomUUID().slice(0,8)}.tmp`;
 try{writeFileSync(pointerTmp,socketPath,{mode:0o600,flag:'wx'});renameSync(pointerTmp,pointer);}catch{try{rmSync(pointerTmp,{force:true});}catch{}}
 let idle:NodeJS.Timeout|undefined;
 function touch(){clearTimeout(idle);idle=setTimeout(()=>{void closeBrowser();},180000);idle.unref();}
 async function dispose(){if(closed)return;closed=true;clearTimeout(idle);for(const s of sockets)s.destroy();server.close();await closeBrowser();try{if(readFileSync(pointer,'utf8').trim()===socketPath)rmSync(pointer,{force:true});}catch{}rmSync(dir,{recursive:true,force:true});}
 const registerPreviewUrl=(raw:string)=>{try{const u=new URL(raw);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&!registeredPreviews.some(p=>p.origin===u.origin&&p.path===u.pathname))registeredPreviews.push({origin:u.origin,path:u.pathname});}catch{/* invalid preview URL is ignored */}};
 return {access:{socketPath,pointerPath:pointer,bridgePath:stableBrowserBridgePath(rawBrowserBridgePath),hookPath:join(dir,'screenshot-policy-hook.mjs')} satisfies BrowserAccess,receipts,dispose,registerPreviewUrl};
}

export const BROWSER_ACTIONS=['open','inspect','click','fill','select','press','upload','query','viewport','theme','screenshot','close','render_compound','read_link','read_chatgpt_share'] as const;
/** Playwright-style names models tend to guess; mapped onto the supported action with the same selector/value parameters. */
const BROWSER_ACTION_ALIASES:Record<string,string>={input:'fill',type:'fill',keyboard:'press',key:'press'};
export function unsupportedActionMessage(action:string):string{
 const hint=action==='evaluate'||action==='eval'?'；不支持执行任意脚本，请用 inspect 读取 DOM':'';
 return `Unsupported browser action: ${JSON.stringify(action)}。支持的 action：${BROWSER_ACTIONS.join(', ')}${hint}。fill/press/select 需要 selector 与 value，click 需要 selector；input/type 等同 fill，keyboard/key 等同 press`;
}

export interface HostEvidenceReceipt {receiptId:string;sessionId:string;path:string;sha256:string;hostGenerated:true}
/** Host-generated UI evidence is accepted only under .pi-evidence/<sessionId>/ with a matching host receipt and sha256. */
export function verifyHostEvidenceReceipt(receipt:HostEvidenceReceipt,sessionId:string,workspace:string,events:readonly {source:string;tool?:{name:string;input?:string;output?:string;status?:string}}[]):boolean{
 if(!receipt||receipt.hostGenerated!==true||receipt.sessionId!==sessionId)return false;
 if(!events.some(e=>e.source==='platform'&&e.tool?.name==='ui_evidence.receipt'&&e.tool?.output?.includes(receipt.receiptId)))return false;
 const root=resolve(workspace),evidenceRoot=join(root,'.pi-evidence');
 const target=resolve(receipt.path);
 if(!target.startsWith(evidenceRoot+sep))return false;
 try{return createHash('sha256').update(readFileSync(target)).digest('hex')===receipt.sha256;}catch{return false;}
}
/** Only host receipts plus a successful native screenshot call authorize a reported image; host UI-evidence receipts are additive. */
export function screenshotReportProblems(text:string,sessionId:string,workspace:string,events:readonly {source:string;tool?:{name:string;input?:string;output?:string;status?:string}}[]):string[]{
 if(!/截图|screenshot|改前|改后/i.test(text))return [];
 const receipts:ScreenshotReceipt[]=[],hostReceipts:HostEvidenceReceipt[]=[];
 for(const e of events){
  if(e.source==='platform'&&e.tool?.name==='platform_browser.receipt')try{receipts.push(JSON.parse(e.tool.output??''));}catch{/* invalid host receipt is never accepted */}
  if(e.source==='platform'&&e.tool?.name==='ui_evidence.receipt')try{hostReceipts.push(JSON.parse(e.tool.output??''));}catch{/* invalid host receipt is never accepted */}
 }
 const refs=[...text.matchAll(/!?\[[^\]]*\]\(<?([^)>]+\.(?:png|jpe?g|webp))>?\)/gi)].map(x=>resolve(workspace,x[1]));
 return [...new Set(refs)].filter(path=>!receipts.some(r=>r.path===path&&verifyScreenshotReceipt(r,sessionId,events))&&!hostReceipts.some(r=>resolve(r.path)===path&&verifyHostEvidenceReceipt(r,sessionId,workspace,events))).map(path=>`截图缺少平台工具来源或字节不匹配：${path}`);
}
