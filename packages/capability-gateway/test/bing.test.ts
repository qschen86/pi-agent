import {it,expect,afterEach,vi} from 'vitest';
import {mkdtempSync,readdirSync,readFileSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {BingWebmaster,CapabilityGateway,CATALOG,FileVault,GatewayStore,RestAdapters,bingDate,prepareCall,siteHost} from '../src/index.js';
const roots:string[]=[];const stores:GatewayStore[]=[];
afterEach(()=>{for(const s of stores.splice(0))s.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
const KEY='bingtestkey000000000000000000000';
const SITES={d:[{Url:'https://heji.pro/',IsVerified:true},{Url:'http://other.example/',IsVerified:false}]};
const STATS={d:[
 {__type:'RankAndTrafficStats:#Microsoft.Bing.Webmaster.Api',Clicks:3,Date:'/Date(1734336000000-0800)/',Impressions:120},
 {Clicks:1,Date:'/Date(1734249600000-0800)/',Impressions:80},
]};
/** 假的 Bing：只认 ssl.bing.com 的两个方法，Key 不对回 400 InvalidApiKey（Bing 的真实行为）。 */
function fakeBing(){
 const urls:string[]=[];
 const fetcher=vi.fn(async(input:unknown)=>{
  const url=new URL(String(input));urls.push(url.toString());
  if(url.origin!=='https://ssl.bing.com')return new Response('{}',{status:404});
  if(url.searchParams.get('apikey')!==KEY)return new Response(JSON.stringify({ErrorCode:3,Message:'ERROR!!! InvalidApiKey'}),{status:400});
  if(url.pathname.endsWith('/GetUserSites'))return new Response(JSON.stringify(SITES));
  if(url.pathname.endsWith('/GetRankAndTrafficStats'))return new Response(JSON.stringify(url.searchParams.get('siteUrl')==='https://heji.pro/'?STATS:{d:[]}));
  return new Response('{}',{status:404});
 });
 return {bing:new BingWebmaster(fetcher as unknown as typeof fetch),urls,fetcher};
}
function gatewayWith(bing:BingWebmaster){
 const root=mkdtempSync(join(tmpdir(),'capability-bing-'));roots.push(root);
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')),new RestAdapters(vi.fn() as unknown as typeof fetch),s=>s,undefined,undefined,undefined,undefined,undefined,bing);
 return {root,gateway};
}
/** 目录下哪些文件里出现了明文 Key。凭据库按 0600 存原文（和 GitHub、Cloudflare 的 Token 一样），其余文件一处都不该有。 */
function filesContaining(root:string,needle:string):string[]{
 const hits:string[]=[];
 const walk=(dir:string)=>{for(const name of readdirSync(dir)){const path=join(dir,name);if(statSync(path).isDirectory())walk(path);else if(readFileSync(path).includes(needle))hits.push(path);}};
 walk(root);return hits;
}

it('Bing 日期按它给的时区换成当地日期；站点地址归到域名上比',()=>{
 expect(bingDate('/Date(1734336000000-0800)/')).toBe('2024-12-16');
 expect(bingDate('/Date(1316156400000-0700)/')).toBe('2011-09-16');
 expect(()=>bingDate('2024-12-16')).toThrow();
 expect(siteHost('https://heji.pro/')).toBe('heji.pro');
 expect(siteHost('http://www.Heji.pro/en/')).toBe('heji.pro');
 expect(siteHost('heji.pro')).toBe('heji.pro');
});

it('读数用 Bing 登记的站点原始地址，Key 只在请求地址里；Key 无效收敛成 AUTH_FAILED',async()=>{
 const {bing,urls}=fakeBing();
 const result=await bing.traffic(KEY,'heji.pro');
 expect(result).toEqual({site:'heji.pro',days:[{date:'2024-12-15',impressions:80,clicks:1},{date:'2024-12-16',impressions:120,clicks:3}]});
 expect(new URL(urls.at(-1)!).searchParams.get('siteUrl')).toBe('https://heji.pro/');
 expect(JSON.stringify(result)).not.toContain(KEY);
 await expect(bing.traffic('f'.repeat(32),'heji.pro')).rejects.toMatchObject({code:'AUTH_FAILED'});
 // 没验证过的站点不读
 await expect(bing.traffic(KEY,'other.example')).rejects.toMatchObject({code:'AUTH_FAILED'});
});

it('能力目录：Bing 只有一条只读能力，资源只收域名；审批里看到的调用描述不含 Key',()=>{
 const caps=CATALOG.filter(c=>c.provider==='bing');
 expect(caps.map(c=>[c.id,c.risk,c.resourceKind])).toEqual([['bing.traffic.read','read','site']]);
 const call=prepareCall(caps[0]!,'site:heji.pro',{});
 expect(call.url).toBe('https://ssl.bing.com/webmaster/api.svc/json/GetRankAndTrafficStats?site=heji.pro');
 expect(()=>prepareCall(caps[0]!,'site:https://heji.pro/',{})).toThrow();
 // Cloudflare 的分支不会被别的服务借用
 expect(()=>prepareCall({...caps[0]!,id:'bing.zone.read'},'site:heji.pro',{})).toThrow();
});

it('建连：Key 只进凭据库（仅本机账户可读）、站点必须是 Key 名下已验证的；平台任务能读到每日展示与点击，Key 失效时连接落到需要重新授权',async()=>{
 const {bing}=fakeBing();
 const {root,gateway}=gatewayWith(bing);
 await expect(gateway.connect({provider:'bing',label:'Bing',token:KEY,resources:['site:other.example']},'owner')).rejects.toMatchObject({code:'INVALID_RESOURCE'});
 await expect(gateway.connect({provider:'bing',label:'Bing',token:'f'.repeat(32),resources:['site:heji.pro']},'owner')).rejects.toMatchObject({code:'AUTH_FAILED'});
 const c=await gateway.connect({provider:'bing',label:'Bing',token:KEY,resources:['site:heji.pro']},'owner');
 expect(c).toMatchObject({provider:'bing',status:'connected',account:'Bing · heji.pro',driver:{id:'bing-key'}});
 expect(gateway.policies()[0]!.allowedCapabilityIds).toEqual(['bing.traffic.read']);
 expect(await gateway.availableResources({connectionId:c.id})).toEqual(['site:heji.pro']);
 const context={sessionId:'platform:sample',turnId:'t'};
 const out=await gateway.invoke(context,{connectionId:c.id,capabilityId:'bing.traffic.read',resource:'site:heji.pro',input:{}}) as {result:{days:unknown[]}};
 expect(out.result.days).toHaveLength(2);
 const hits=filesContaining(root,KEY).map(p=>p.slice(root.length));
 expect(hits).toHaveLength(1);
 expect(hits[0]).toMatch(/^\/vault\/[a-f0-9-]{36}\.json$/);
 expect(statSync(join(root,hits[0]!)).mode&0o077).toBe(0);
 // 用户在 Bing 删了这把 Key：调用失败，连接标成需要重新授权
 const fakeDead=new BingWebmaster((async()=>new Response(JSON.stringify({ErrorCode:3,Message:'ERROR!!! InvalidApiKey'}),{status:400})) as unknown as typeof fetch);
 (gateway as unknown as {bing:BingWebmaster}).bing=fakeDead;
 await expect(gateway.invoke(context,{connectionId:c.id,capabilityId:'bing.traffic.read',resource:'site:heji.pro',input:{}})).rejects.toMatchObject({code:'AUTH_FAILED'});
 expect(gateway.connections().find(x=>x.id===c.id)?.status).toBe('needs_reauth');
});

it('向导里刚粘贴的 Key 先列出已验证站点给人勾选：不建连、不落盘；只开放给 Bing',async()=>{
 const {bing}=fakeBing();
 const {root,gateway}=gatewayWith(bing);
 expect(await gateway.previewResources({provider:'bing',token:KEY})).toEqual(['site:heji.pro']);
 await expect(gateway.previewResources({provider:'bing',token:'f'.repeat(32)})).rejects.toMatchObject({code:'AUTH_FAILED'});
 await expect(gateway.previewResources({provider:'github',token:KEY})).rejects.toMatchObject({code:'INVALID_PROVIDER'});
 await expect(gateway.previewResources({provider:'bing',token:KEY,extra:1})).rejects.toMatchObject({code:'INVALID_INPUT'});
 expect(gateway.connections()).toEqual([]);
 expect(filesContaining(root,KEY)).toEqual([]);
});
