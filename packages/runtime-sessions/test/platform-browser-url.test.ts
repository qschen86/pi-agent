import {expect,it} from 'vitest';
import {createConnection} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {startPlatformBrowser} from '../src/platform-browser.js';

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
