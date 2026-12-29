/**
 * Bing 站长平台（Bing Webmaster Tools）只读 API。
 *
 * 用户在 Bing 站长平台「设置 → API 访问」生成一枚 API Key，平台存进凭据库。Bing 只认 URL 里的
 * `apikey=` 参数，所以 Key 只在这里拼进请求地址：不进返回值、不进审计、报错里也不带。
 * 只开放两个固定方法：列出已验证站点、读某个站点的每日搜索展示 / 点击。
 */
import {GatewayError} from './contracts.js';

export const BING_ORIGIN='https://ssl.bing.com';
const API=BING_ORIGIN+'/webmaster/api.svc/json/';
type Method='GetUserSites'|'GetRankAndTrafficStats';
export interface BingSite {url:string;host:string;verified:boolean}
export interface BingTrafficDay {date:string;impressions:number;clicks:number}

/** 站点地址 → 域名：Bing 里的地址可能带不带 https、末尾斜杠、www，都归到同一个域名上比。 */
export function siteHost(url:string):string{
 const raw=String(url).trim().toLowerCase();
 const host=(/^[a-z]+:\/\//.test(raw)?raw.replace(/^[a-z]+:\/\//,''):raw).split(/[/?#]/)[0]??'';
 return host.replace(/^www\./,'').replace(/\.$/,'');
}
/**
 * Bing 的日期是 WCF 格式 `/Date(毫秒±时区)/`：毫秒是 UTC 时刻，时区是 Bing 记账用的当地时间。
 * 报表要的是「Bing 那一天」，所以按它给的时区换回当地日期。
 */
export function bingDate(value:unknown):string{
 const m=/^\/Date\((-?\d+)([+-]\d{4})?\)\/$/.exec(String(value));
 if(!m)throw new GatewayError('INVALID_UPSTREAM');
 const offset=m[2]?(m[2][0]==='-'?-1:1)*(Number(m[2].slice(1,3))*60+Number(m[2].slice(3,5))):0;
 return new Date(Number(m[1])+offset*60_000).toISOString().slice(0,10);
}
const count=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>=0?Math.floor(value):0;

export class BingWebmaster {
 constructor(private fetcher:typeof fetch=fetch){}
 private async call(method:Method,key:string,params:Record<string,string>,signal?:AbortSignal):Promise<unknown>{
  if(!/^[A-Za-z0-9]{16,128}$/.test(key))throw new GatewayError('AUTH_FAILED');
  const url=new URL(API+method);
  for(const [k,v]of Object.entries(params))url.searchParams.set(k,v);
  url.searchParams.set('apikey',key);
  let res:Response;
  try{res=await this.fetcher(url,{method:'GET',headers:{Accept:'application/json','User-Agent':'pi-agent-capability/1'},redirect:'error',signal});}
  catch{throw new GatewayError(signal?.aborted?'TIMEOUT':'UPSTREAM_UNAVAILABLE');}
  const reader=res.body?.getReader();let total=0;const chunks:Uint8Array[]=[];
  if(reader)try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>240*1024)throw new GatewayError('RESULT_TOO_LARGE');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
  const body=Buffer.concat(chunks).toString('utf8');
  // Key 无效时 Bing 回 400 + 「InvalidApiKey」，不是 401；站点不在这把 Key 名下时回「NotAuthorized」。
  if(!res.ok)throw new GatewayError(res.status===401||res.status===403||/InvalidApiKey|NotAuthorized|UserBlocked/i.test(body)?'AUTH_FAILED':res.status===429||/ThrottleUser/i.test(body)?'RATE_LIMITED':'UPSTREAM_FAILED');
  let data:unknown;try{data=JSON.parse(body);}catch{throw new GatewayError('INVALID_UPSTREAM');}
  const d=(data as {d?:unknown})?.d;
  if(!Array.isArray(d))throw new GatewayError('INVALID_UPSTREAM');
  return d;
 }
 /** 这把 Key 名下的站点（含是否已验证）。 */
 async sites(key:string,signal?:AbortSignal):Promise<BingSite[]>{
  const list=await this.call('GetUserSites',key,{},signal) as {Url?:unknown;IsVerified?:unknown}[];
  return list.flatMap(s=>typeof s?.Url==='string'&&s.Url.length<=300?[{url:s.Url,host:siteHost(s.Url),verified:s.IsVerified===true}]:[]);
 }
 /** 按域名找到 Bing 里那个已验证站点的原始地址（Bing 只认它登记的写法）。 */
 async siteFor(key:string,host:string,signal?:AbortSignal):Promise<BingSite>{
  const site=(await this.sites(key,signal)).find(s=>s.host===host&&s.verified);
  if(!site)throw new GatewayError('AUTH_FAILED');
  return site;
 }
 /** 站点的每日搜索展示 / 点击（Bing 每天更新，通常晚一两天），按日期从旧到新。 */
 async traffic(key:string,host:string,signal?:AbortSignal):Promise<{site:string;days:BingTrafficDay[]}>{
  const site=await this.siteFor(key,host,signal);
  const list=await this.call('GetRankAndTrafficStats',key,{siteUrl:site.url},signal) as {Date?:unknown;Impressions?:unknown;Clicks?:unknown}[];
  const days=list.map(item=>({date:bingDate(item?.Date),impressions:count(item?.Impressions),clicks:count(item?.Clicks)})).sort((a,b)=>a.date.localeCompare(b.date));
  return {site:site.host,days};
 }
}
