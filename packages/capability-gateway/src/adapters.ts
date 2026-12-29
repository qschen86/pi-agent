import {GatewayError,resourceId,type Provider,type Capability} from './contracts.js';
import {BING_ORIGIN} from './bing-webmaster.js';
export interface PreparedCall {method:'GET'|'POST'|'PATCH';url:string;body?:Record<string,unknown>;form?:Record<string,string>;graphql?:boolean}
/** 上游返回里出现的凭据一律打码；驱动在返回结果前调用它。 */
export function scrub(value:unknown,token:string):unknown{
 if(typeof value==='string')return value.split(token).join('[已脱敏]');
 if(Array.isArray(value))return value.map(x=>scrub(x,token));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,/token|secret|password|authorization|credential/i.test(k)?'[已脱敏]':scrub(v,token)]));
 return value;
}
const gh='https://api.github.com',cf='https://api.cloudflare.com/client/v4';
/**
 * 访问统计只走这两条固定 GraphQL 查询：调用方只能给时间窗和域名，不能传任意查询。
 * Web Analytics（浏览器端信标）是真人访问；域名请求统计是边缘看到的全部请求，含爬虫。
 */
const RUM_GROUP='rumPageloadEventsAdaptiveGroups';
const RUM_QUERY=`query($account:string!,$filter:AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!){viewer{accounts(filter:{accountTag:$account}){
total:${RUM_GROUP}(limit:1,filter:$filter){count sum{visits}}
referers:${RUM_GROUP}(limit:10,filter:$filter,orderBy:[sum_visits_DESC]){count sum{visits} dimensions{refererHost}}
paths:${RUM_GROUP}(limit:10,filter:$filter,orderBy:[count_DESC]){count sum{visits} dimensions{requestPath}}
countries:${RUM_GROUP}(limit:10,filter:$filter,orderBy:[sum_visits_DESC]){count sum{visits} dimensions{countryName}}
devices:${RUM_GROUP}(limit:5,filter:$filter,orderBy:[sum_visits_DESC]){count sum{visits} dimensions{deviceType}}
}}}`;
const TRAFFIC_QUERY=`query($zone:string!,$since:Time!,$until:Time!){viewer{zones(filter:{zoneTag:$zone}){
hours:httpRequests1hGroups(limit:72,filter:{datetime_geq:$since,datetime_lt:$until}){sum{requests pageViews threats}}
}}}`;
export function prepareCall(cap:Capability,resource:string,input:Record<string,unknown>):PreparedCall{
 resourceId(cap.provider,resource);if(!resource.startsWith(cap.resourceKind+':'))throw new GatewayError('INVALID_RESOURCE');
 const id=resource.slice(resource.indexOf(':')+1),parts=cap.id.split('.'),kind=parts[1],action=parts[2];
 if(cap.provider==='github'){
  const root=gh+'/repos/'+id.split('/').map(encodeURIComponent).join('/');
  const suffix:Record<string,string>={repo:'',pr:'/pulls',issue:'/issues',workflow:'/actions/runs',release:'/releases'};
  if(!(kind in suffix))throw new GatewayError('UNKNOWN_CAPABILITY');
  return {method:action==='read'?'GET':'POST',url:root+suffix[kind]+(kind!=='repo'&&action==='read'?'?per_page=30':''),...(action!=='read'?{body:input}:{})};
 }
 // Bing：Key 只在驱动里拼进地址，这里给出的只是不含 Key 的调用描述（审批与审计里展示用）。
 if(cap.provider==='bing'){
  if(kind==='traffic'&&action==='read')return {method:'GET',url:BING_ORIGIN+'/webmaster/api.svc/json/GetRankAndTrafficStats?site='+encodeURIComponent(id)};
  throw new GatewayError('UNKNOWN_CAPABILITY');
 }
 if(cap.provider!=='cloudflare')throw new GatewayError('UNKNOWN_CAPABILITY');
 const base=cf+(cap.resourceKind==='zone'?'/zones/':'/accounts/')+id;
 if(kind==='zone'&&action==='read')return {method:'GET',url:base};
 if(kind==='dns'&&action==='read')return {method:'GET',url:base+'/dns_records?per_page=30'};
 if(kind==='dns'&&action==='update'){const {recordId,...body}=input;return {method:'PATCH',url:base+'/dns_records/'+encodeURIComponent(String(recordId)),body};}
 if(kind==='workers'&&action==='read')return {method:'GET',url:base+'/workers/scripts'};
 if(kind==='pages'&&action==='read')return {method:'GET',url:base+'/pages/projects'};
 if(kind==='analytics'&&action==='read'){
  const host=String(input.host);
  return {method:'POST',url:cf+'/graphql',graphql:true,body:{query:RUM_QUERY,variables:{account:id,filter:{AND:[{datetime_geq:String(input.since),datetime_lt:String(input.until)},{requestHost_in:[host,'www.'+host]}]}}}};
 }
 if(kind==='traffic'&&action==='read')return {method:'POST',url:cf+'/graphql',graphql:true,body:{query:TRAFFIC_QUERY,variables:{zone:id,since:String(input.since),until:String(input.until)}}};
 if(kind==='deployment')return {method:action==='read'?'GET':'POST',url:base+'/pages/projects/'+encodeURIComponent(String(input.project))+'/deployments',...(action==='create'?{form:{branch:String(input.branch)}}:{})};
 throw new GatewayError('UNKNOWN_CAPABILITY');
}
/** Fixed origins, no redirects, no automatic write retries, and bounded streaming reads. */
export class RestAdapters {
 constructor(private fetcher:typeof fetch=fetch){}
 async request(provider:Provider,token:string,call:PreparedCall,signal?:AbortSignal):Promise<unknown>{
  const u=new URL(call.url);if(u.origin!==(provider==='github'?gh:'https://api.cloudflare.com')||u.username||u.password)throw new GatewayError('UNSAFE_UPSTREAM');
  const headers:Record<string,string>={Authorization:'Bearer '+token,Accept:'application/json','User-Agent':'pi-agent-capability/1'};
  if(provider==='github')headers['X-GitHub-Api-Version']='2022-11-28';
  let body:string|FormData|undefined;if(call.body){headers['Content-Type']='application/json';body=JSON.stringify(call.body);}else if(call.form){const form=new FormData();for(const [k,v]of Object.entries(call.form))form.append(k,v);body=form;}
  let res:Response;try{res=await this.fetcher(call.url,{method:call.method,headers,body,redirect:'error',signal});}catch{throw new GatewayError(signal?.aborted?'TIMEOUT':'UPSTREAM_UNAVAILABLE');}
  if(!res.ok){await res.body?.cancel();throw new GatewayError(res.status===401||res.status===403?'AUTH_FAILED':res.status===429?'RATE_LIMITED':'UPSTREAM_FAILED');}
  const reader=res.body?.getReader();let total=0;const chunks:Uint8Array[]=[];
  if(reader)try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>240*1024)throw new GatewayError('RESULT_TOO_LARGE');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
  let data:unknown;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new GatewayError('INVALID_UPSTREAM');}
  // GraphQL 不走 REST 信封：权限不够时照样回 200，错误放在 errors 里。
  if(provider==='cloudflare'&&call.graphql){
   const view=data as {data?:unknown;errors?:{message?:unknown}[]|null};
   if(Array.isArray(view.errors)&&view.errors.length)throw new GatewayError(view.errors.some(e=>/authoriz|permission|access/i.test(String(e?.message??'')))?'AUTH_FAILED':'UPSTREAM_FAILED');
   if(!view.data||typeof view.data!=='object')throw new GatewayError('INVALID_UPSTREAM');
   return view.data;
  }
  if(provider==='cloudflare'){const envelope=data as {success?:boolean;result?:unknown};if(envelope.success!==true)throw new GatewayError('UPSTREAM_FAILED');return envelope.result;}
  return data;
 }
 async verify(provider:Provider,token:string,resources:string[],signal?:AbortSignal):Promise<string>{
  let account:string;
  if(provider==='github'){const user=await this.request(provider,token,{method:'GET',url:gh+'/user'},signal) as {login?:unknown};if(typeof user.login!=='string')throw new GatewayError('AUTH_FAILED');account=user.login;}
  else {
   // /user/tokens/verify 只认用户令牌；平台自建的账号级令牌只能走账号端点核对。
   const accounts=resources.filter(resource=>resource.startsWith('account:')).map(resource=>resource.slice(8));
   account='';
   try{const verification=await this.request(provider,token,{method:'GET',url:cf+'/user/tokens/verify'},signal) as {status?:string;id?:string};if(verification.status==='active')account=verification.id??'Cloudflare';}
   catch(e){if(!(e instanceof GatewayError)||e.code!=='AUTH_FAILED'||!accounts.length)throw e;}
   if(!account)for(const id of accounts){
    try{const verification=await this.request(provider,token,{method:'GET',url:cf+'/accounts/'+id+'/tokens/verify'},signal) as {status?:string};if(verification.status!=='active')continue;}
    catch(e){if(e instanceof GatewayError&&e.code==='AUTH_FAILED')continue;throw e;}
    try{const detail=await this.request(provider,token,{method:'GET',url:cf+'/accounts/'+id},signal) as {name?:unknown};account=typeof detail.name==='string'&&detail.name.trim()?detail.name.trim().slice(0,80):'Cloudflare';}catch{account='Cloudflare';}
    break;
   }
   if(!account)throw new GatewayError('AUTH_FAILED');
  }
  const parsed=resources.map(resource=>{resourceId(provider,resource);const [kind,id]=resource.split(':');return {kind,id};});
  await Promise.all(parsed.map(({kind,id})=>this.request(provider,token,{method:'GET',url:provider==='github'?gh+'/repos/'+id:cf+'/'+(kind==='zone'?'zones/':'accounts/')+id},signal)));
  return account;
 }
 /** Read-only: what the credential itself can see, so the user can narrow it down. */
 async listResources(provider:Provider,token:string,signal?:AbortSignal):Promise<string[]>{
  const out:string[]=[];
  if(provider==='github'){
   const repos=await this.request(provider,token,{method:'GET',url:gh+'/user/repos?per_page=50&sort=updated'},signal) as unknown;
   for(const repo of Array.isArray(repos)?repos as {full_name?:unknown}[]:[])if(typeof repo.full_name==='string')out.push('repo:'+repo.full_name);
  }else{
   const zones=await this.request(provider,token,{method:'GET',url:cf+'/zones?per_page=50'},signal) as unknown;
   for(const zone of Array.isArray(zones)?zones as {id?:unknown}[]:[])if(typeof zone.id==='string')out.push('zone:'+zone.id);
   // 账号列表需要 Account Settings Read；没有这个权限的受限令牌照样可以只看域名。
   try{
    const accounts=await this.request(provider,token,{method:'GET',url:cf+'/accounts?per_page=50'},signal) as unknown;
    for(const account of Array.isArray(accounts)?accounts as {id?:unknown}[]:[])if(typeof account.id==='string')out.push('account:'+account.id);
   }catch(e){if(!(e instanceof GatewayError)||e.code!=='AUTH_FAILED')throw e;}
  }
  return [...new Set(out)].filter(value=>{try{resourceId(provider,value);return true;}catch{return false;}});
 }
}
