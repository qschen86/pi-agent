import {expect,it} from 'vitest';
import {createConnection} from 'node:net';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {startPlatformBrowser,screenshotReportProblems} from '../src/platform-browser.js';

it('resets a real browser to about:blank without allowing other non-HTTP documents',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'browser-url-'));
 const tool=await startPlatformBrowser({sessionId:'url-reset',turnId:'t',workspace:dir,outputDir:dir,event:()=>{}});
 const call=(args:unknown)=>new Promise<any>((yes,no)=>{const s=createConnection(tool.access.socketPath);let data='';s.on('connect',()=>s.write(JSON.stringify(args)+'\n'));s.on('data',c=>data+=c);s.on('end',()=>yes(JSON.parse(data)));s.on('error',no);});
 try{
  // Exercise the existing socket API and real goto, not a newly exported validator.
  expect(await call({action:'open',url:'about:blank'})).toEqual({ok:true,url:'about:blank'});
  expect(await call({action:'inspect'})).toMatchObject({ok:true,url:'about:blank'});
  // Generate disposable credentials at runtime so the public source contains no password URL.
  const credentialUrl=new URL('http://localhost/');
  credentialUrl.username='fixture';credentialUrl.password=randomUUID();
  expect(credentialUrl.username).toBeTruthy();expect(credentialUrl.password).toBeTruthy();
  for(const url of ['about:srcdoc','about:blank?x=1','data:text/html,hello','javascript:void(0)','https://example.com/','http://localhost.example.com/',credentialUrl.href]){
   expect(await call({action:'open',url})).toMatchObject({ok:false});
  }
  expect(await call({action:'inspect'})).toMatchObject({ok:true,url:'about:blank'});
 }finally{await tool.dispose();rmSync(dir,{recursive:true,force:true});}
});

it('distinguishes rejected file previews and gives an HTTP recovery command without reading local files',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'browser-file-url-'));
 const tool=await startPlatformBrowser({sessionId:'url-file',turnId:'t',workspace:dir,outputDir:dir,event:()=>{}});
 const call=(args:unknown)=>new Promise<any>((yes,no)=>{const s=createConnection(tool.access.socketPath);let data='';s.on('connect',()=>s.write(JSON.stringify(args)+'\n'));s.on('data',c=>data+=c);s.on('end',()=>yes(JSON.parse(data)));s.on('error',no);});
 try{
  for(const url of ['file:///etc/hosts','file:///Users/example/Documents/private.txt','file:///repo/.pi-worktrees/rt-example/.ui-refinement-runs/ui-example/preview.html']){
   const result=await call({action:'open',url});
   expect(result.ok).toBe(false);
   expect(result.error).toContain('FILE_SCHEME_REJECTED');
   expect(result.error).toContain('http://127.0.0.1:<port>');
   expect(result.error).toContain('http://localhost:<port>');
   expect(result.error).toContain('console.example.com');
   expect(result.error).toContain('python3 -m http.server 8765 --bind 127.0.0.1 --directory .ui-refinement-runs');
   expect(result.error).toContain('http://127.0.0.1:8765/<run>/preview.html');
  }
 }finally{await tool.dispose();rmSync(dir,{recursive:true,force:true});}
});

it('allows worktree preview file:// only inside the session workspace .ui-refinement-runs directory',async()=>{
 const root=mkdtempSync(join(tmpdir(),'browser-worktree-'));
 const workspace=join(root,'.pi-worktrees','rt-example');
 const draft=join(workspace,'.ui-refinement-runs','ui-example');
 mkdirSync(draft,{recursive:true});
 const preview=join(draft,'preview.html'),outside=join(workspace,'secret.txt'),escape=join(draft,'escape.html');
 writeFileSync(preview,'<!doctype html><title>preview</title><body>worktree-preview-ok</body>');
 writeFileSync(outside,'secret');
 symlinkSync(outside,escape);
 const tool=await startPlatformBrowser({sessionId:'url-worktree-file',turnId:'t',workspace,outputDir:workspace,event:()=>{}});
 const call=(args:unknown)=>new Promise<any>((yes,no)=>{const s=createConnection(tool.access.socketPath);let data='';s.on('connect',()=>s.write(JSON.stringify(args)+'\n'));s.on('data',c=>data+=c);s.on('end',()=>yes(JSON.parse(data)));s.on('error',no);});
 try{
  expect(await call({action:'open',url:pathToFileURL(preview).href})).toMatchObject({ok:true});
  const inspected=await call({action:'inspect'});
  expect(inspected).toMatchObject({ok:true});
  expect(inspected.dom).toContain('worktree-preview-ok');
  for(const url of [pathToFileURL(outside).href,pathToFileURL(join(draft,'..','..','secret.txt')).href,pathToFileURL(escape).href,'file:///etc/hosts']){
   const result=await call({action:'open',url});
   expect(result.ok).toBe(false);
   expect(result.error).toContain('FILE_SCHEME_REJECTED');
  }
 }finally{await tool.dispose();rmSync(root,{recursive:true,force:true});}
});

it('host-registered session preview entry allows only its URL/path without loosening existing whitelist rules',async()=>{
 const {createServer}=await import('node:http');
 const {resolve}=await import('node:path');
 const {writeFileSync,mkdirSync}=await import('node:fs');
 const {createHash}=await import('node:crypto');
 const server=createServer((_req,res)=>{res.writeHead(200,{'content-type':'text/html; charset=utf-8'});res.end('<html><title>preview</title><body>ok</body></html>');});
 await new Promise<void>((yes)=>server.listen(0,'127.0.0.1',()=>yes()));
 const port=(server.address() as {port:number}).port;
 const dir=mkdtempSync(join(tmpdir(),'browser-preview-'));
 const previewUrl=`http://preview.localhost:${port}/preview/`;
 const call=(tool:any,args:unknown)=>new Promise<any>((yes,no)=>{const s=createConnection(tool.access.socketPath);let data='';s.on('connect',()=>s.write(JSON.stringify(args)+'\n'));s.on('data',c=>data+=c);s.on('end',()=>yes(JSON.parse(data)));s.on('error',no);});
 try{
  const before=await startPlatformBrowser({sessionId:'preview-before',turnId:'t',workspace:dir,outputDir:dir,event:()=>{}});
  try{
   const rejected=await call(before,{action:'open',url:previewUrl});
   expect(rejected).toMatchObject({ok:false});
   expect(rejected.error).toContain('URL_REJECTED');
   expect(await call(before,{action:'open',url:'https://example.com/'})).toMatchObject({ok:false});
   expect((await call(before,{action:'open',url:'file:///etc/hosts'})).error).toContain('FILE_SCHEME_REJECTED');
  }finally{await before.dispose();}
  const tool=await startPlatformBrowser({sessionId:'preview-entry',turnId:'t',workspace:dir,outputDir:dir,event:()=>{},previewUrl});
  try{
   expect(await call(tool,{action:'open',url:previewUrl})).toMatchObject({ok:true});
   const outside=await call(tool,{action:'open',url:`http://preview.localhost:${port}/other/`});
   expect(outside).toMatchObject({ok:false});
   expect(outside.error).toContain('URL_REJECTED');
   // 动态登记宿主分配的预览地址（只新增条目，既有拒绝规则不变）
   const tool2=await startPlatformBrowser({sessionId:'preview-dynamic',turnId:'t',workspace:dir,outputDir:dir,event:()=>{}});
   try{
    expect(await call(tool2,{action:'open',url:previewUrl})).toMatchObject({ok:false});
    tool2.registerPreviewUrl(previewUrl);
    expect(await call(tool2,{action:'open',url:previewUrl})).toMatchObject({ok:true});
    expect(await call(tool2,{action:'open',url:'https://example.com/'})).toMatchObject({ok:false});
   }finally{await tool2.dispose();}
  }finally{await tool.dispose();}

  // Host UI evidence receipt: only .pi-evidence/<session> with matching sha256 and host event is accepted.
  const evidenceRoot=join(dir,'.pi-evidence','evidence-session'); mkdirSync(evidenceRoot,{recursive:true});
  const image=join(evidenceRoot,'shot.png'); writeFileSync(image,'host-png');
  const sha256=createHash('sha256').update('host-png').digest('hex');
  const receipt={receiptId:'receipt-1',sessionId:'evidence-session',path:resolve(image),sha256,hostGenerated:true as const};
  const event={source:'platform',tool:{name:'ui_evidence.receipt',status:'completed',output:JSON.stringify(receipt)}};
  const text='改前/改后\n| 维度 | 改前 | 改后 |\n| --- | --- | --- |\n| 手机 | ![改前](.pi-evidence/evidence-session/shot.png) | ![改后](.pi-evidence/evidence-session/shot.png) |';
  expect(screenshotReportProblems(text,'evidence-session',dir,[event])).toEqual([]);
  expect(screenshotReportProblems(text,'other-session',dir,[event])).toHaveLength(1);
  expect(screenshotReportProblems(text,'evidence-session',dir,[])).toHaveLength(1);
  const fakeHost={...event,source:'stream'};
  expect(screenshotReportProblems(text,'evidence-session',dir,[fakeHost])).toHaveLength(1);
  writeFileSync(image,'tampered');
  expect(screenshotReportProblems(text,'evidence-session',dir,[event])).toHaveLength(1);
  const outsideImage=join(dir,'outside.png'); writeFileSync(outsideImage,'outside');
  const outsideReceipt={...receipt,path:resolve(outsideImage),sha256:createHash('sha256').update('outside').digest('hex')};
  const outsideEvent={source:'platform',tool:{name:'ui_evidence.receipt',status:'completed',output:JSON.stringify(outsideReceipt)}};
  const outsideText='改前/改后 ![改前](outside.png)';
  expect(screenshotReportProblems(outsideText,'evidence-session',dir,[outsideEvent])).toHaveLength(1);
 }finally{server.close();rmSync(dir,{recursive:true,force:true});}
},30000);
