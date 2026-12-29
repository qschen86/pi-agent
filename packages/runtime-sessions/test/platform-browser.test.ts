import {describe,it,expect} from 'vitest';
import {createConnection} from 'node:net';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {screenshotViolation} from '../../pi-runtime/src/screenshot-policy.mjs';
import {startPlatformBrowser,stableBrowserBridgePath,verifyScreenshotReceipt} from '../src/platform-browser.js';
import type {Browser} from 'playwright';
import type {DriverEvent} from '../src/driver.js';
describe('platform screenshot policy',()=>{
 it.each(['bash','Write','apply_patch','functions.exec','mcp__node_repl__js'])('blocks inline capture through %s',name=>expect(screenshotViolation(name,{command:'await page.screenshot({path:"x.png"})'})).toContain('SCREENSHOT_TOOL_REQUIRED'));
 it('allows only the exact platform-owned capture script (v4.26 design polish), for writing, patching and running',()=>{const dir=mkdtempSync(join(tmpdir(),'policy-'));const cap='await page.screenshot({path:"x.png"})';try{mkdirSync(join(dir,'scripts'),{recursive:true});writeFileSync(join(dir,'scripts/design-polish.mjs'),cap);writeFileSync(join(dir,'scripts/other.mjs'),cap);
  expect(screenshotViolation('Write',{file_path:join(dir,'scripts/design-polish.mjs'),content:cap},dir)).toBeUndefined();
  expect(screenshotViolation('Edit',{file_path:'scripts/design-polish.mjs',new_string:cap},dir)).toBeUndefined();
  expect(screenshotViolation('apply_patch',{command:`*** Begin Patch\n*** Update File: scripts/design-polish.mjs\n+${cap}\n*** End Patch`},dir)).toBeUndefined();
  expect(screenshotViolation('bash',{command:'node scripts/design-polish.mjs --root .'},dir)).toBeUndefined();
  expect(screenshotViolation('Write',{file_path:join(dir,'scripts/other.mjs'),content:cap},dir)).toContain('SCREENSHOT_TOOL_REQUIRED');
  expect(screenshotViolation('Write',{file_path:join(dir,'sub/scripts/design-polish.mjs'),content:cap},dir)).toContain('SCREENSHOT_TOOL_REQUIRED');
  expect(screenshotViolation('Write',{file_path:join(dir,'..','scripts/design-polish.mjs'),content:cap},dir)).toContain('SCREENSHOT_TOOL_REQUIRED');
  expect(screenshotViolation('apply_patch',{command:`*** Begin Patch\n*** Update File: scripts/design-polish.mjs\n+x\n*** Update File: scripts/other.mjs\n+${cap}\n*** End Patch`},dir)).toContain('SCREENSHOT_TOOL_REQUIRED');
  expect(screenshotViolation('bash',{command:'node scripts/other.mjs'},dir)).toContain('SCREENSHOT_TOOL_REQUIRED');
  expect(screenshotViolation('bash',{command:`cat > scripts/design-polish.mjs <<EOF\n${cap}\nEOF`},dir)).toContain('SCREENSHOT_TOOL_REQUIRED');
 }finally{rmSync(dir,{recursive:true,force:true});}});
 it('inspects renamed executable content and keeps test runners',()=>{const dir=mkdtempSync(join(tmpdir(),'policy-'));try{writeFileSync(join(dir,'ordinary.mjs'),'await page.screenshot({path:"x.png"})');expect(screenshotViolation('bash',{command:'node ordinary.mjs'},dir)).toBeTruthy();expect(screenshotViolation('bash',{command:'npx vitest run apps/web/test/app.test.ts'},dir)).toBeUndefined();expect(screenshotViolation('bash',{command:'npx vitest run; node ordinary.mjs'},dir)).toBeTruthy();expect(screenshotViolation('Write',{path:'scripts/a.mjs',content:'page.screenshot()'})).toBeTruthy();expect(screenshotViolation('Write',{path:'apps/web/test/a.test.ts',content:'page.screenshot()'})).toBeUndefined();}finally{rmSync(dir,{recursive:true,force:true});}});
});
it('records screenshots, verifies native tool association and detects altered bytes; closes all resources',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'browser-')),events:DriverEvent[]=[];let closed=0;
 const page={screenshot:async()=>Buffer.from('image'),viewportSize:()=>({width:390,height:844}),url:()=> 'http://localhost:8780/',};
 const browser={newContext:async()=>({setDefaultTimeout(){},newPage:async()=>page}),close:async()=>{closed++;}} as unknown as Browser;
 const service=await startPlatformBrowser({sessionId:'s1',turnId:'t1',workspace:dir,outputDir:dir,event:e=>events.push(e),launch:async()=>browser});
 try{
  const result=await new Promise<string>((yes,no)=>{const socket=createConnection(service.access.socketPath);let data='';socket.on('connect',()=>socket.write(JSON.stringify({action:'screenshot'})+'\n'));socket.on('data',c=>data+=c);socket.on('end',()=>yes(data));socket.on('error',no);});
  const receipt=JSON.parse(result);expect(receipt.ok).toBe(true);expect(receipt.sha256).toBe(createHash('sha256').update('image').digest('hex'));expect(events[0].source).toBe('platform');
  expect(verifyScreenshotReceipt(receipt,'s1',events)).toBe(false);
  const native={source:'stream',tool:{name:'platform_browser.browser',status:'completed',input:'{"action":"screenshot"}',output:result}};
  expect(verifyScreenshotReceipt(receipt,'s1',[...events,native])).toBe(true);
  expect(verifyScreenshotReceipt(receipt,'s2',[native])).toBe(false);
  // Simulate replacement rather than writing through read-only file permissions.
  rmSync(receipt.path);writeFileSync(receipt.path,'tampered');expect(verifyScreenshotReceipt(receipt,'s1',[native])).toBe(false);
 }finally{await service.dispose();expect(closed).toBe(1);rmSync(dir,{recursive:true,force:true});}
});
it('renders a real page through the platform tool, switches theme and viewport, then releases browser and socket',async()=>{
 const {createServer}=await import('node:http');
 const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<!doctype html><html><body><label>Name<input id="name"></label><button id="go">Continue</button></body></html>');});
 await new Promise<void>(yes=>server.listen(0,'127.0.0.1',yes));
 const dir=mkdtempSync(join(tmpdir(),'browser-real-')),events:DriverEvent[]=[];
 const tool=await startPlatformBrowser({sessionId:'real',turnId:'t',workspace:dir,outputDir:dir,event:e=>events.push(e)});
 const call=(args:unknown)=>new Promise<any>((yes,no)=>{const s=createConnection(tool.access.socketPath);let data='';s.on('connect',()=>s.write(JSON.stringify(args)+'\n'));s.on('data',c=>data+=c);s.on('end',()=>yes(JSON.parse(data)));s.on('error',no);});
 try{
  const address=server.address() as {port:number};expect((await call({action:'open',url:`http://127.0.0.1:${address.port}`})).ok).toBe(true);
  expect((await call({action:'inspect'})).dom).toContain('Continue');
  expect((await call({action:'fill',selector:'#name',value:'hello'})).ok).toBe(true);
  expect((await call({action:'viewport',width:320,height:568})).ok).toBe(true);
  expect((await call({action:'theme',theme:'dark'})).ok).toBe(true);
  const image=await call({action:'screenshot'});expect(image.ok).toBe(true);expect(image.width).toBe(320);expect(image.theme).toBe('dark');
  const bytes=(await import('node:fs')).readFileSync(image.path);expect(bytes.subarray(1,4).toString()).toBe('PNG');
  expect((await call({action:'open',url:'file:///etc/passwd'})).ok).toBe(false);
  expect((await call({action:'upload',selector:'#name',path:'/etc/hosts'})).ok).toBe(false);
 }finally{await tool.dispose();await new Promise<void>(yes=>server.close(()=>yes()));rmSync(dir,{recursive:true,force:true});}
});
it('rejects report images without host receipts and rejects inspect output masquerading as a screenshot',async()=>{
 const {screenshotReportProblems}=await import('../src/platform-browser.js');
 expect(screenshotReportProblems('截图 ![a](shots/a.png)','s','/work',[])).toEqual(['截图缺少平台工具来源或字节不匹配：/work/shots/a.png']);
 expect(screenshotReportProblems('普通照片 ![a](photo.png)','s','/work',[])).toEqual([]);
 const dir=mkdtempSync(join(tmpdir(),'receipt-'));try{const path=join(dir,'a.png');writeFileSync(path,'x');const receipt={receiptId:'r',sessionId:'s',turnId:'t',path,sha256:createHash('sha256').update('x').digest('hex'),url:'http://localhost',width:390,height:844,theme:'light',capturedAt:'now'};
 expect(verifyScreenshotReceipt(receipt,'s',[{source:'stream',tool:{name:'platform_browser.browser',input:'{"action":"inspect"}',status:'completed',output:JSON.stringify(receipt)}}])).toBe(false);
 // Antigravity 懒加载 call_mcp_tool：严格校验 ServerName=platform_browser、ToolName=browser 与 Arguments.action=screenshot
 expect(verifyScreenshotReceipt(receipt,'s',[{source:'stream',tool:{name:'call_mcp_tool',input:JSON.stringify({ServerName:'platform_browser',ToolName:'browser',Arguments:{action:'screenshot'}}),status:'completed',output:JSON.stringify(receipt)}}])).toBe(true);
 expect(verifyScreenshotReceipt(receipt,'s',[{source:'stream',tool:{name:'call_mcp_tool',input:JSON.stringify({ServerName:'other_server',ToolName:'browser',Arguments:{action:'screenshot'}}),status:'completed',output:JSON.stringify(receipt)}}])).toBe(false);
 expect(verifyScreenshotReceipt(receipt,'s',[{source:'stream',tool:{name:'call_mcp_tool',input:JSON.stringify({ServerName:'platform_browser',ToolName:'other',Arguments:{action:'screenshot'}}),status:'completed',output:JSON.stringify(receipt)}}])).toBe(false);
 expect(verifyScreenshotReceipt(receipt,'s',[{source:'stream',tool:{name:'call_mcp_tool',input:JSON.stringify({ServerName:'platform_browser',ToolName:'browser',Arguments:{action:'inspect'}}),status:'completed',output:JSON.stringify(receipt)}}])).toBe(false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('keeps a stable per-session pointerPath and slot alias so a long-lived MCP bridge routes across turns without config changes',async()=>{
 // 仅当 current 指向当前槽时才用 current 别名；预发/门禁槽（current 仍指另一槽）保留本槽路径以测本槽代码。
 expect(stableBrowserBridgePath('/u/.pi-agent-gui/slots/blue/packages/pi-runtime/src/platform-browser-mcp.mjs',p=>p==='/u/.pi-agent-gui/current'?'/u/.pi-agent-gui/slots/blue':undefined)).toBe('/u/.pi-agent-gui/current/packages/pi-runtime/src/platform-browser-mcp.mjs');
 expect(stableBrowserBridgePath('/u/.pi-agent-gui/slots/green/packages/pi-runtime/src/platform-browser-mcp.mjs',p=>p==='/u/.pi-agent-gui/current'?'/u/.pi-agent-gui/slots/green':undefined)).toBe('/u/.pi-agent-gui/current/packages/pi-runtime/src/platform-browser-mcp.mjs');
 expect(stableBrowserBridgePath('/u/.pi-agent-gui/slots/blue/packages/pi-runtime/src/platform-browser-mcp.mjs',p=>p==='/u/.pi-agent-gui/current'?'/u/.pi-agent-gui/slots/green':undefined)).toBe('/u/.pi-agent-gui/slots/blue/packages/pi-runtime/src/platform-browser-mcp.mjs');
 expect(stableBrowserBridgePath('/u/repo/packages/pi-runtime/src/platform-browser-mcp.mjs',()=>'/u/current')).toBe('/u/repo/packages/pi-runtime/src/platform-browser-mcp.mjs');
 const {spawn}=await import('node:child_process');
 const {createInterface}=await import('node:readline');
 const dir=mkdtempSync(join(tmpdir(),'browser-stable-')),events1:DriverEvent[]=[],events2:DriverEvent[]=[];
 const makeBrowser=(bytes:string)=>({newContext:async()=>({setDefaultTimeout(){},newPage:async()=>({screenshot:async()=>Buffer.from(bytes),viewportSize:()=>({width:390,height:844}),url:()=>'http://127.0.0.1:8780/'})}),close:async()=>{}}) as unknown as Browser;
 const s1=await startPlatformBrowser({sessionId:'stable-sess',turnId:'t1',workspace:dir,outputDir:dir,event:e=>events1.push(e),launch:async()=>makeBrowser('png-1')});
 const child=spawn(process.execPath,[s1.access.bridgePath,s1.access.pointerPath!],{stdio:['pipe','pipe','pipe']});
 const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
 const call=async(id:number)=>{child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'browser',arguments:{action:'screenshot'}}})+'\n');const next=await lines.next();expect(next.done).toBe(false);return JSON.parse(JSON.parse(String(next.value)).result.content[0].text);};
 try{
  const r1=await call(1);
  expect(r1.ok).toBe(true);expect(s1.receipts).toHaveLength(1);
  // Turn 2 starts before Turn 1 disposes (Antigravity continuation overlap); pointerPath stays identical.
  const s2=await startPlatformBrowser({sessionId:'stable-sess',turnId:'t2',workspace:dir,outputDir:dir,event:e=>events2.push(e),launch:async()=>makeBrowser('png-2')});
  try{
   expect(s2.access.pointerPath).toBe(s1.access.pointerPath);
   expect(s2.access.socketPath).not.toBe(s1.access.socketPath);
   await s1.dispose();
   const r2=await call(2);
   expect(r2.ok).toBe(true);expect(r2.turnId).toBe('t2');expect(s2.receipts).toHaveLength(1);expect(s2.receipts[0]!.receiptId).toBe(r2.receiptId);
  }finally{await s2.dispose();}
 }finally{child.kill();await s1.dispose();rmSync(dir,{recursive:true,force:true});}
});
describe('platform browser action diagnostics',()=>{
 it('maps input/keyboard aliases and lists supported actions for unknown ones',async()=>{
  const calls:string[]=[];
  const loc={fill:async(v:string)=>{calls.push('fill:'+v);},press:async(v:string)=>{calls.push('press:'+v);}};
  const page={locator:()=>loc,url:()=> 'http://localhost:8780/'};
  const browser={newContext:async()=>({setDefaultTimeout(){},newPage:async()=>page}),close:async()=>{}} as unknown as Browser;
  const dir=mkdtempSync(join(tmpdir(),'browser-alias-'));
  const tool=await startPlatformBrowser({sessionId:'a',turnId:'t',workspace:dir,outputDir:dir,event:()=>{},launch:async()=>browser});
  const call=(args:unknown)=>new Promise<any>((yes,no)=>{const s=createConnection(tool.access.socketPath);let d='';s.on('connect',()=>s.write(JSON.stringify(args)+'\n'));s.on('data',c=>d+=c);s.on('end',()=>yes(JSON.parse(d)));s.on('error',no);});
  try{
   expect((await call({action:'input',selector:'#a',value:'hi'})).ok).toBe(true);
   expect((await call({action:'keyboard',selector:'#a',value:'Enter'})).ok).toBe(true);
   expect(calls).toEqual(['fill:hi','press:Enter']);
   const bad=await call({action:'evaluate',value:'1'});
   expect(bad.ok).toBe(false);expect(bad.error).toContain('"evaluate"');expect(bad.error).toContain('press');expect(bad.error).toContain('inspect');
  }finally{await tool.dispose();rmSync(dir,{recursive:true,force:true});}
 });
});
it('gives structured diagnostics instead of a bare timeout, queries read-only, and rejects bad params fast',async()=>{
 const {createServer}=await import('node:http');
 const server=createServer((_req,res)=>{res.setHeader('content-type','text/html; charset=utf-8');res.end('<!doctype html><html><body><header><button aria-label="管理分类（3）">管理分类</button></header><div class="artifact-app-grid"><a data-app-id="communications" href="#">通讯</a></div><button style="display:none" id="h">Hidden</button></body></html>');});
 await new Promise<void>(yes=>server.listen(0,'127.0.0.1',yes));
 const dir=mkdtempSync(join(tmpdir(),'browser-diag-'));
 const tool=await startPlatformBrowser({sessionId:'diag',turnId:'t',workspace:dir,outputDir:dir,event:()=>{}});
 const call=(args:unknown)=>new Promise<any>((yes,no)=>{const s=createConnection(tool.access.socketPath);let data='';s.on('connect',()=>s.write(JSON.stringify(args)+'\n'));s.on('data',c=>data+=c);s.on('end',()=>yes(JSON.parse(data)));s.on('error',no);});
 try{
  await call({action:'open',url:`http://127.0.0.1:${(server.address() as {port:number}).port}`});
  // E1：selector 命中 0 个，返回含「管理分类」的候选按钮，而不是只有 Timeout
  let t=Date.now();const e1=await call({action:'click',selector:'header button:has-text("管理分类 设置")',waitMs:300});
  expect(e1.ok).toBe(false);expect(e1.error).toContain('0 个元素命中');expect(e1.error).toContain('管理分类');expect(e1.error).toContain('"tag":"button"');expect(Date.now()-t).toBeLessThan(5000);
  // 不存在的标签名：立即参数错误
  t=Date.now();const bad=await call({action:'click',selector:'banner button:has-text("x")'});
  expect(bad.ok).toBe(false);expect(bad.error).toContain('参数错误');expect(Date.now()-t).toBeLessThan(1000);
  // E4：query 只读，返回元素与可见性，不等待
  t=Date.now();const q=await call({action:'query',selector:'.artifact-app-grid [data-app-id="communications"]'});
  expect(q.ok).toBe(true);expect(q.count).toBe(1);expect(q.elements[0]).toMatchObject({tag:'a',visible:true,enabled:true,covered:false});expect(Date.now()-t).toBeLessThan(2000);
  expect((await call({action:'query',selector:'#h'})).elements[0].visible).toBe(false);
  // press 非键名：立即参数错误
  t=Date.now();const press=await call({action:'press',selector:'.artifact-app-grid',value:'700'});
  expect(press.ok).toBe(false);expect(press.error).toContain('参数错误');expect(Date.now()-t).toBeLessThan(1000);
  // role/name 与带动态数字的正则 aria-label
  expect((await call({action:'query',label:'管理分类（\\d+）',pattern:true})).count).toBe(1);
  expect((await call({action:'click',role:'button',name:'管理分类（\\d+）',pattern:true,waitMs:1000})).ok).toBe(true);
  expect((await call({action:'click',selector:'#h',waitMs:200})).error).toContain('"visible":false');
  expect((await call({action:'click',selector:'a',waitMs:99999})).error).toContain('参数错误');
 }finally{await tool.dispose();await new Promise<void>(yes=>server.close(()=>yes()));rmSync(dir,{recursive:true,force:true});}
});

it('appends a query hint and per-locator failure count to click/press timeout receipts without changing success or navigation receipts',async()=>{
 const {createServer}=await import('node:http');
 const server=createServer((_req,res)=>{res.setHeader('content-type','text/html; charset=utf-8');res.end('<!doctype html><html><body><button id="go">Continue</button></body></html>');});
 await new Promise<void>(yes=>server.listen(0,'127.0.0.1',yes));
 const dir=mkdtempSync(join(tmpdir(),'browser-hint-'));
 const tool=await startPlatformBrowser({sessionId:'hint',turnId:'t',workspace:dir,outputDir:dir,event:()=>{}});
 const rawCall=(args:unknown)=>new Promise<string>((yes,no)=>{const s=createConnection(tool.access.socketPath);let data='';s.on('connect',()=>s.write(JSON.stringify(args)+'\n'));s.on('data',c=>data+=c);s.on('end',()=>yes(data));s.on('error',no);});
 const call=async(args:unknown)=>JSON.parse((await rawCall(args)).trim());
 const url=`http://127.0.0.1:${(server.address() as {port:number}).port}`,pageUrl=url+'/';
 try{
  expect((await rawCall({action:'open',url})).trim()).toBe(JSON.stringify({ok:true,url:pageUrl}));
  const missing={action:'click',selector:'button:has-text("Continue 缺失")',waitMs:100};
  const first=await call(missing);
  expect(first.ok).toBe(false);expect(first.error).toContain('click 失败：locator.click: Timeout');expect(first.error).toContain('0 个元素命中');
  expect(first.error).toContain('"candidates":[{"tag":"button"');expect(first.error).toContain('建议：先用 action=query 确认目标');
  expect(first.error).toContain('该定位器未命中，请先执行 action=query 确认目标');expect(first.error).not.toContain('本次会话该定位器已失败');
  const second=await call(missing);
  expect(second.error).toContain('该定位器未命中，请先执行 action=query 确认目标（本次会话该定位器已失败 2 次）');
  const third=await call(missing);
  expect(third.error).toContain('本次会话该定位器已失败 3 次');
  const missingPress={action:'press',selector:'#nope',value:'Enter',waitMs:100};
  const pressFirst=await call(missingPress);
  expect(pressFirst.ok).toBe(false);expect(pressFirst.error).toContain('该定位器未命中，请先执行 action=query 确认目标');expect(pressFirst.error).not.toContain('已失败');
  expect((await call(missingPress)).error).toContain('本次会话该定位器已失败 2 次');
  const fillFail=await call({action:'fill',selector:'#nope',value:'x',waitMs:100});
  expect(fillFail.ok).toBe(false);expect(fillFail.error).not.toContain('该定位器未命中');
  const queried=await call({action:'query',selector:'#go'});
  expect(queried.ok).toBe(true);expect(queried.count).toBe(1);
  const clicked=await rawCall({action:'click',selector:'#go'});
  expect(clicked.trim()).toBe(JSON.stringify({ok:true,url:pageUrl}));expect(clicked).not.toContain('action=query');
  expect((await rawCall({action:'query',selector:'#go'})).trim()).not.toContain('该定位器未命中');
 }finally{await tool.dispose();await new Promise<void>(yes=>server.close(()=>yes()));rmSync(dir,{recursive:true,force:true});}
});
it('验收登录：只在打开备用域名时写 Cookie，临近到期才重新签发，浏览器关闭即作废；没有 provider 时不写',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'browser-accept-'));
 const cookies:any[]=[],gotos:string[]=[];let closed=0,now=Date.now();
 const page={unroute:async()=>{},route:async()=>{},goto:async(u:string)=>{gotos.push(u);},url:()=>'https://console.example.com/',context:()=>({addCookies:async(c:any[])=>{cookies.push(...c);}})};
 const browser={newContext:async()=>({setDefaultTimeout(){},newPage:async()=>page}),close:async()=>{closed++;}} as unknown as Browser;
 const issued:Array<{value:string;revoked:boolean;expiresAtMs:number}>=[];
 const acceptanceAuth=(sessionId:string)=>{expect(sessionId).toBe('acc');const a={value:'tok'+issued.length,revoked:false,expiresAtMs:now+60*60_000};issued.push(a);return {value:a.value,expiresAtMs:a.expiresAtMs,revoke:()=>{a.revoked=true;}};};
 const service=await startPlatformBrowser({sessionId:'acc',turnId:'t',workspace:dir,outputDir:dir,event:()=>{},launch:async()=>browser,acceptanceAuth});
 const call=(args:unknown)=>new Promise<any>((yes,no)=>{const s=createConnection(service.access.socketPath);let data='';s.on('connect',()=>s.write(JSON.stringify(args)+'\n'));s.on('data',c=>data+=c);s.on('end',()=>yes(JSON.parse(data.split('\n')[0])));s.on('error',no);});
 try{
  expect((await call({action:'open',url:'http://127.0.0.1:8780/'})).ok).toBe(true);
  expect(issued).toHaveLength(0);
  expect((await call({action:'open',url:'https://console.example.com/'})).ok).toBe(true);
  expect(cookies).toHaveLength(1);
  expect(cookies[0]).toMatchObject({name:'pi_agent_session',value:'tok0',domain:'console.example.com',httpOnly:true,secure:true,path:'/'});
  expect((await call({action:'open',url:'https://console.example.com/#/notes'})).ok).toBe(true);
  expect(issued).toHaveLength(1);
  const realNow=Date.now;Date.now=()=>realNow()+40*60_000;
  try{expect((await call({action:'open',url:'https://console.example.com/'})).ok).toBe(true);}finally{Date.now=realNow;}
  expect(issued.map(a=>a.revoked)).toEqual([true,false]);
  expect(cookies[1].value).toBe('tok1');
  expect((await call({action:'close'})).ok).toBe(true);
  expect(issued.map(a=>a.revoked)).toEqual([true,true]);
 }finally{await service.dispose();rmSync(dir,{recursive:true,force:true});}
 const plain=await startPlatformBrowser({sessionId:'plain',turnId:'t',workspace:dir,outputDir:mkdtempSync(join(tmpdir(),'browser-accept2-')),event:()=>{},launch:async()=>browser});
 try{const before=cookies.length;await new Promise<void>((yes,no)=>{const s=createConnection(plain.access.socketPath);s.on('connect',()=>s.write(JSON.stringify({action:'open',url:'https://console.example.com/'})+'\n'));s.on('data',()=>{});s.on('end',()=>yes());s.on('error',no);});expect(cookies.length).toBe(before);}finally{await plain.dispose();}
});
