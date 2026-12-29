import {it,expect} from 'vitest';
import {chromium} from 'playwright';
import {createConnection} from 'node:net';
import {startPlatformBrowser} from '../src/platform-browser.js';
it('preserves strict errors without actions, describes all candidates and replays click/fill explicitly',async()=>{
 const browser=await chromium.launch({headless:true});
 const context=await browser.newContext(),page=await context.newPage();
 await page.setContent(`<button onclick="window.clicks++">Save</button><section hidden><a href="#" onclick="window.clicks++">Save</a><input aria-label="Name"></section><input aria-label="Name"><button>Save more</button><script>window.clicks=0;window.fills=0;document.addEventListener('input',()=>window.fills++)</script>`);
 const service=await startPlatformBrowser({sessionId:'strict-fixture',turnId:'t',workspace:process.cwd(),outputDir:process.cwd(),event(){},launch:async()=>({newContext:async()=>({setDefaultTimeout(){},newPage:async()=>page}),close:()=>browser.close()}) as any});
 const call=(args:Record<string,unknown>):Promise<any>=>new Promise((resolve,reject)=>{const socket=createConnection(service.access.socketPath);let data='';socket.on('connect',()=>socket.write(JSON.stringify(args)+'\n'));socket.on('data',c=>data+=c);socket.on('end',()=>resolve(JSON.parse(data)));socket.on('error',reject);});
 try{
  for(const action of ['click','fill']){
   const params=action==='click'?{selector:'button, a',action}:{selector:'input',action,value:'Hello'};
   const failure=await call(params);
   expect(failure.ok).toBe(false);expect(failure.error).toContain('strict mode violation');
   expect(failure.code).toBe('STRICT_MODE_VIOLATION');expect(failure.message).toBe(failure.error);
   expect(failure.matchCount).toBe(action==='click'?3:2);
   expect(failure.candidates).toHaveLength(failure.matchCount);
   expect(failure.candidates.filter((c:any)=>!c.visible)).toHaveLength(1);
   expect(failure.candidates.every((c:any)=>c.enabled)).toBe(true);
   const recommended=failure.candidates.filter((c:any)=>c.recommended);
   expect(recommended).toHaveLength(action==='click'?0:1);
   expect(await page.evaluate(()=>[(globalThis as any).clicks,(globalThis as any).fills])).toEqual([0,0]);
  }
  const fill=await call({action:'fill',selector:'input',value:'Hello'});
  const candidate=fill.candidates.find((c:any)=>c.recommended);
  expect(candidate.accessibleName).toBe('Name');expect(candidate.role).toBe('textbox');
  expect((await call({action:'fill',selector:candidate.suggestedSelector,value:'Hello'})).ok).toBe(true);
  expect((await call({action:'click',selector:'button, a',nth:0})).ok).toBe(true);
  expect(await page.evaluate(()=>[(globalThis as any).clicks,(globalThis as any).fills])).toEqual([1,1]);
  expect((await call({action:'click',text:'Save',exact:true})).ok).toBe(false); // hidden link still matches
  expect((await call({action:'click',role:'button',name:'Save',exact:true})).ok).toBe(true);
  expect((await call({action:'fill',label:'Name',nth:1,value:'Next'})).ok).toBe(true);
  expect((await call({action:'click',selector:'button',nth:-1})).error).toContain('non-negative');
  await page.setContent('<button disabled>Run</button><button>Run</button>'+ '<button hidden>Run</button>'.repeat(11));
  const capped=await call({action:'click',selector:'button'});
  expect(capped.matchCount).toBe(13);expect(capped.candidates).toHaveLength(10);
  expect(capped.candidates[0]).toMatchObject({index:1,visible:true,enabled:true,recommended:true});
  expect(capped.candidates[1]).toMatchObject({index:0,visible:true,enabled:false,recommended:false});
  expect((await call({action:'click',selector:capped.candidates[0].suggestedSelector})).ok).toBe(true);
 }finally{await service.dispose();}
},30000);
