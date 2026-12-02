import type {Locator,Page} from 'playwright';

/** 默认定位等待（原 10s）；调用方可用 waitMs 在 100–30000 内调整。 */
export const DEFAULT_WAIT_MS=4000;
const MAX_CANDIDATES=5,MAX_ITEMS=10,MAX_TEXT=200;
const HTML_TAGS=new Set('a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p param picture pre progress q rp rt ruby s samp script search section select slot small source span strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track u ul var video wbr path g circle rect line polyline polygon ellipse text use defs symbol'.split(' '));

export function waitMsOf(p:Record<string,unknown>){
 if(p.waitMs===undefined)return DEFAULT_WAIT_MS;
 const n=Number(p.waitMs);if(!Number.isInteger(n)||n<100||n>30000)throw new Error('参数错误：waitMs 需为 100–30000 的整数（毫秒）');
 return n;
}

/** 明显的参数错误立即返回，不空等定位超时。 */
export function validateLocateParams(p:Record<string,unknown>){
 if(p.action==='press'&&typeof p.value==='string'&&!validKey(p.value))throw new Error(`参数错误：press 的 value 必须是键名（如 Enter、Escape、ArrowDown、Control+a），收到 "${p.value.slice(0,40)}"。要输入文字请用 fill`);
 if(typeof p.selector==='string'){const bad=unknownTag(p.selector);if(bad)throw new Error(`参数错误：selector 里的 "${bad}" 不是 HTML 标签（role/aria 请写 [role="${bad}"]，或改用 role / text / label 参数）。可先用 action=query 确认目标存在`);}
}
function validKey(v:string){return v.split('+').every(k=>k.length===1||/^[A-Za-z][A-Za-z0-9]*$/.test(k));}
function unknownTag(selector:string){
 if(/^\s*(?:\/\/|xpath=|css=|text=|role=|id=|data-testid=|internal:)|>>/.test(selector))return undefined;
 const plain=selector.replace(/"[^"]*"|'[^']*'/g,'""').replace(/\([^()]*\)/g,'()').replace(/\[[^\]]*\]/g,'[]');
 for(const part of plain.split(/[\s>+~,]+/)){
  const m=/^([A-Za-z][A-Za-z0-9-]*)(?=$|[.#:[])/.exec(part);
  if(m&&!m[1]!.includes('-')&&!HTML_TAGS.has(m[1]!.toLowerCase()))return m[1];
 }
 return undefined;
}

const re=(s:string,pattern:unknown)=>{if(pattern!==true)return s;try{return new RegExp(s,'i');}catch{throw new Error('参数错误：pattern=true 时 text/label/name 必须是合法正则');}};
const str=(v:unknown,key:string)=>{if(v===undefined)return undefined;if(typeof v!=='string'||!v||v.length>2000)throw new Error(`参数错误：${key} 需为 2000 字符内的非空字符串`);return v;};
export function hasLocator(p:Record<string,unknown>){return ['selector','role','text','label'].some(k=>p[k]!==undefined);}
/** selector（CSS）优先；否则按 role(+name) / text / label 定位，pattern=true 时按正则匹配（用于含动态数字的文案）。 */
export function buildLocator(page:Page,p:Record<string,unknown>):Locator{
 const selector=str(p.selector,'selector'),role=str(p.role,'role'),text=str(p.text,'text'),label=str(p.label,'label'),name=str(p.name,'name');
 if(selector)return page.locator(selector);
 if(role)return page.getByRole(role as Parameters<Page['getByRole']>[0],name?{name:re(name,p.pattern)}:{});
 if(text)return page.getByText(re(text,p.pattern));
 if(label)return page.getByLabel(re(label,p.pattern));
 throw new Error('selector required（或提供 role / text / label）');
}

const clip=(s:string)=>s.replace(/\s+/g,' ').trim().slice(0,MAX_TEXT);
type Item={tag:string;role:string|null;text:string;visible:boolean;enabled:boolean;covered:boolean};
async function describe(loc:Locator):Promise<Item[]>{
 return loc.evaluateAll((nodes,max)=>(nodes as any[]).slice(0,max).map((el:any)=>{
  const g=globalThis as any;
  const r=el.getBoundingClientRect(),cs=g.getComputedStyle(el),visible=r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none';
  let covered=false;if(visible){const top=g.document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);covered=!!top&&top!==el&&!el.contains(top)&&!top.contains(el);}
  return {tag:el.tagName.toLowerCase(),role:el.getAttribute('role'),text:(el.getAttribute('aria-label')||el.textContent||'').slice(0,400),visible,enabled:!el.disabled&&el.getAttribute('aria-disabled')!=='true',covered};
 }),MAX_ITEMS).then(items=>items.map(i=>({...i,text:clip(i.text)})));
}
/** 只读查询：命中数 + 前若干个元素的可见性，不等待、不触发交互。 */
export async function queryElements(page:Page,p:Record<string,unknown>){
 const loc=buildLocator(page,p),count=await loc.count();
 return {ok:true,url:page.url(),count,elements:count?await describe(loc):[],...(count?{}:{candidates:await candidatesFor(page,p)})};
}
function keywords(p:Record<string,unknown>){
 const src=[p.text,p.label,p.name,p.selector].filter((v):v is string=>typeof v==='string').join(' ');
 const quoted=[...src.matchAll(/"([^"]{1,80})"|'([^']{1,80})'/g)].map(m=>m[1]??m[2]!);
 const words=quoted.length?quoted:typeof p.selector==='string'?[]:src.split(/\s+/);
 return [...new Set(words.map(w=>w.replace(/[\\^$.*+?()[\]{}|]/g,' ').trim().toLowerCase()).filter(w=>w.length>=2))].slice(0,8);
}
/** 按文本 / aria-label 模糊匹配的前 5 个可交互候选。 */
async function candidatesFor(page:Page,p:Record<string,unknown>){
 const words=keywords(p);if(!words.length)return [];
 const whole=await scan(page,words);if(whole.length)return whole;
 const parts=[...new Set(words.flatMap(w=>w.split(/[\s·,，、:：|/_-]+/)).filter(w=>w.length>=2&&!words.includes(w)))].slice(0,8);
 return parts.length?scan(page,parts):[];
}
async function scan(page:Page,words:string[]){
 const found=await page.evaluate(({words,max})=>{
  const out:{tag:string;role:string|null;text:string;score:number}[]=[],g=globalThis as any;
  for(const el of Array.from(g.document.querySelectorAll('button,a,input,select,textarea,summary,[role],[aria-label],[onclick],[tabindex]'))as any[]){
   const text=(el.getAttribute('aria-label')||el.placeholder||el.textContent||'').replace(/\s+/g,' ').trim(),low=text.toLowerCase();
   const score=words.filter(w=>low.includes(w)).length;
   if(score&&text.length<=400)out.push({tag:el.tagName.toLowerCase(),role:el.getAttribute('role'),text,score});
  }
  return out.sort((a,b)=>b.score-a.score||a.text.length-b.text.length).slice(0,max);
 },{words,max:MAX_CANDIDATES});
 return found.map(({score:_s,...c})=>({...c,text:clip(c.text)}));
}

/** 定位/交互超时后的结构化诊断：命中数、可见/可用/被遮挡、近似候选。 */
export async function diagnoseFailure(page:Page,p:Record<string,unknown>,cause:string){
 let body:Record<string,unknown>;
 try{
  const loc=buildLocator(page,p),count=await loc.count();
  body={count,...(count?{elements:(await describe(loc)).slice(0,MAX_CANDIDATES)}:{}),candidates:count?[]:await candidatesFor(page,p)};
 }catch(e){body={diagnosticError:String((e as Error).message).slice(0,200)};}
 const lines=[`${p.action} 失败：${clip(cause.split('\n')[0]!)}`,`${body.count??0} 个元素命中${Number(body.count)?'（命中但不可操作：见 visible/enabled/covered）':''}`];
 return lines.join('\n')+'\n'+JSON.stringify(body)+'\n建议：先用 action=query 确认目标，再操作；也可改用 role / text / label 定位。';
}
