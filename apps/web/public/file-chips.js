"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
/* V3.5 file references are presentation only. Reads happen only on activation —— 唯一例外：SVG / .mmd / .puml 引用进入视野后读一次文件来画缩略图（diagram-preview.js），走同一个受授权范围限制的 file-preview 接口。 */
let fileRenderContext;
/** 末段没有扩展名的路径是目录（临时工作区、docs/x 这类），服务端只能预览文件：不做成可点胶囊，按普通文本显示 */
const FILE_EXTENSIONLESS=/^(?:Makefile|Dockerfile|LICENSE|LICENCE|README|CHANGELOG|Procfile|Gemfile|Rakefile|Jenkinsfile|Vagrantfile|CODEOWNERS|Doxyfile|BUILD|WORKSPACE)$/i;
function fileHasExtension(path){const name=String(path||'').split('/').pop()||'';return /\.[A-Za-z0-9]{1,12}$/.test(name)||FILE_EXTENSIONLESS.test(name);}
function fileReference(raw, explicit=false, decodeLink=false) {
 let path=String(raw||'').trim().replace(/^<|>$/g,'');
 if(!path || path.startsWith('#') || (/^[a-z][a-z0-9+.-]*:/i.test(path)&&!/^file:\/\//i.test(path)) || path.endsWith('/'))return null;
 if(decodeLink&&!/^file:\/\//i.test(path)){try {path=decodeURIComponent(path);}catch{}}
 const match=/:(\d+)(?::\d+)?$/.exec(path),line=match?Number(match[1]):undefined;
 if(match)path=path.slice(0,match.index);
 if(!explicit&&!/^(?:\/|~\/|file:\/\/|\.\.?\/)|^[\w\-.一-龥]+\/[\w\-./一-龥]+/.test(path))return null;
 if(!/^(?:\/|~\/|file:\/\/|\.\.?\/)/.test(path)&&!path.includes('.')&&!path.includes('/'))return null;
 if(!fileHasExtension(path))return null;
 return {path,line};
}
/** 行内代码里只写了图片或 Office 文件名（没有目录）：也当作文件引用，点开时服务端会在工作目录内按文件名找 */
function fileInlineCodeReference(value){
 const ref=fileReference(value);if(ref)return ref;
 const name=String(value||'').trim();
 return /^[\w\-.一-龥]+\.(?:png|jpe?g|gif|webp|pptx?|docx?|xlsx?)$/i.test(name)?{path:name}:null;
}
/** 消息里另外写过的目录（行内代码或链接里带「/」的片段；结尾是「/」就是目录本身，否则取文件所在目录），最近的在前。省略了目录的相对路径读取时先按这些目录拼（与 image-index.ts 的 directoryHints 同规则） */
function fileDirectoryHints(text){
 const found=[],take=(raw,index,decode)=>{
  let token=String(raw).trim().replace(/^<|>$/g,'');
  try{if(token.startsWith('file://'))token=decodeURIComponent(token.slice(7));else if(decode)token=decodeURIComponent(token);}catch{return;}
  token=token.replace(/:\d+(?::\d+)?$/,'');
  if(!token.includes('/')||token.length>1024||/[\s*<>|?]|^[a-z][a-z0-9+.-]*:/i.test(token)||token.startsWith('..'))return;
  const dir=token.endsWith('/')?token:/\.[A-Za-z0-9]{1,12}$/.test(token)?token.slice(0,token.lastIndexOf('/'))||'/':'';
  const clean=dir.replace(/^\.\//,'').replace(/\/+$/,'');
  if(clean&&clean!=='.'&&!clean.startsWith('..'))found.push({dir:clean,index});
 };
 const s=String(text||'');
 for(const m of s.matchAll(/`([^`\n]+)`/g))take(m[1],m.index,false);
 for(const m of s.matchAll(/!?\[[^\]\n]*\]\((<[^>\n]+>|[^)\n]+)\)/g))take(m[1],m.index,true);
 return [...new Set(found.sort((a,b)=>b.index-a.index).map(x=>x.dir))].slice(0,8);
}
function fileType(path){
 const ext=(path.split('.').pop()||'').toLowerCase();
 for(const [type,extensions] of Object.entries({image:['png','jpg','jpeg','gif','webp','svg','avif'],pdf:['pdf'],document:['doc','docx','odt','rtf'],sheet:['xls','xlsx','csv','tsv'],slides:['ppt','pptx'],audio:['mp3','wav','m4a','ogg'],video:['mp4','webm','mov'],archive:['zip','tar','gz','7z'],code:['js','ts','jsx','tsx','py','json','yaml','yml','html','htm','css','svg','sh','go','rs','c','cpp','java'],text:['md','txt','log','tex']}))if(extensions.includes(ext))return type;
 return 'file';
}
function fileIcon(type){
 const paths={image:'M3 3h18v18H3z M3 16l6-6 5 5 3-3 4 4 M15 7h.01',pdf:'M5 2h9l5 5v15H5z M14 2v6h5 M8 12h8 M8 16h6',document:'M5 2h9l5 5v15H5z M8 12h8 M8 16h8 M8 19h5',sheet:'M3 3h18v18H3z M3 9h18 M3 15h18 M9 3v18',slides:'M3 4h18v13H3z M12 17v5 M7 22h10 M7 8h10 M7 12h5',audio:'M9 18V5l11-2v13 M9 5v5l11-2 M9 18c0 3-6 4-6 1s6-4 6-1 M20 16c0 3-6 4-6 1s6-4 6-1',video:'M3 5h13v14H3z M16 10l5-4v12l-5-4',archive:'M5 2h14v20H5z M12 2v12 M10 14h4v4h-4z',code:'M8 7l-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16',text:'M5 2h14v20H5z M8 7h8 M8 12h8 M8 17h6',markdown:'M3 6h18v12H3z M6 15V9l2.5 3L11 9v6 M16 9v6 M13.5 12.5 16 15l2.5-2.5',html:'M3 4h18v16H3z M3 8h18 M10 11.5 7.5 14l2.5 2.5 M14 11.5l2.5 2.5-2.5 2.5',link:'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',file:'M5 2h9l5 5v15H5z M14 2v6h5'};
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 for(const [key,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(key,value);
 const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',paths[type]||paths.file);svg.append(path);return svg;
}
/* 渲染前预检：胶囊先照常显示，服务端（和点开时同一套定位 + 授权判断）确认读不到，就换成不可点的灰字——不可点的东西不该长得像按钮。
   预检请求失败、结果缺失一律不动胶囊（宁可多一个点不开的，也不误伤能开的）。 */
const FILE_CHECK_OK_MS=120000,FILE_CHECK_BAD_MS=8000,FILE_CHECK_BATCH=20;
const fileCheckCache=new Map(),fileCheckWaiting=new Map(),fileCheckInflight=new Map();let fileCheckTimer=0;
function fileChipUnavailable(el,reason){
 const path=el.getAttribute('data-file-path')||'',label=el.getAttribute('aria-label')?.match(/^预览 (.*?)：/)?.[1]||path.split('/').pop();
 return h('span',{class:'file-chip-unavailable','data-file-unavailable':'true','data-file-path':path,title:`${reason||_t('文件读不到')}：${path}`},label);
}
function fileCheckFlush(){
 fileCheckTimer=0;const groups=new Map();
 for(const [key,entry] of fileCheckWaiting){let g=groups.get(entry.base);if(!g)groups.set(entry.base,g=[]);g.push([key,entry]);}
 for(const [key,entry] of fileCheckWaiting)fileCheckInflight.set(key,entry);
 fileCheckWaiting.clear();
 for(const [base,items] of groups)for(let i=0;i<items.length;i+=FILE_CHECK_BATCH){
  const chunk=items.slice(i,i+FILE_CHECK_BATCH);
  const query=new URLSearchParams();for(const [,entry] of chunk)query.append('ref',JSON.stringify({path:entry.path,hints:entry.hints}));
  if(chunk[0][1].memberId)query.set('memberId',chunk[0][1].memberId);
  fetch(`${base}/file-check?${query}`,{credentials:'same-origin'}).then(r=>r.ok?r.json():null).then(data=>{
   const files=Array.isArray(data?.files)?data.files:null;
   chunk.forEach(([key,entry],index)=>{
    const result=files?.[index];if(!result||typeof result.ok!=='boolean')return;
    fileCheckCache.set(key,{ok:result.ok,reason:result.reason,at:Date.now()});
    for(const waiter of entry.waiters)waiter(result);
   });
  }).catch(()=>{}).finally(()=>{for(const [key] of chunk)fileCheckInflight.delete(key);});
 }
}
function fileWatchAvailability(el,context){
 const base=fileBase(context),path=el.getAttribute?.('data-file-path');
 if(!base||!path||context?.inert||typeof fetch!=='function')return el;
 let hints=[];try{hints=JSON.parse(el.getAttribute('data-file-hints')||'[]')||[];}catch{}
 const key=`${base}|${context?.memberId||''}|${path}|${hints.join('\n')}`;
 const apply=result=>{if(result.ok||!el.parentNode)return;el.replaceWith(fileChipUnavailable(el,result.reason));};
 const hit=fileCheckCache.get(key);
 if(hit&&Date.now()-hit.at<(hit.ok?FILE_CHECK_OK_MS:FILE_CHECK_BAD_MS)){if(!hit.ok)setTimeout(()=>apply(hit),0);return el;}
 let entry=fileCheckWaiting.get(key)||fileCheckInflight.get(key);
 if(!entry)fileCheckWaiting.set(key,entry={base,path,hints,memberId:context?.memberId,waiters:[]});
 entry.waiters.push(apply);
 if(!fileCheckTimer)fileCheckTimer=setTimeout(fileCheckFlush,40);
 return el;
}
function fileChip(reference,context=fileRenderContext){return fileWatchAvailability(fileChipBuild(reference,context),context);}
function fileChipBuild(reference,context=fileRenderContext){
 // 缩略图里的引用只当文字：缩略图本身就是一个按钮，不能再套按钮，也不该在这里被点
 if(context?.inert)return h('span',{class:'file-chip-inert'},reference.label||String(reference.path||'').split('/').pop());
 if(context?.baseDir&&!/^(?:\/|~\/|file:\/\/)/i.test(reference.path))reference={...reference,path:fileResolveRelative(reference.path,context.baseDir)};
 // 省略了目录的相对路径：带上同一条消息里写过的目录，点开时服务端先按这些目录找
 else if(context?.hints?.length&&!reference.hints&&!/^(?:\/|~\/|file:\/\/)/i.test(reference.path))reference={...reference,hints:context.hints};
 // 非会话来源的独立文档（如待办文档附件、设计规范）：优先交给自定义链接处理器，否则不画会报错的会话文件按钮
 if(context?.localFileChips===false){
  if(typeof context.onOpenFile==='function'){
   const custom=context.onOpenFile(reference);
   if(custom)return h('button',{type:'button',class:'file-chip','data-file-type':fileType(reference.path),'data-file-path':reference.path,title:reference.path,'aria-label':_t("预览 {v1}：{path}", { v1: reference.label||reference.path.split('/').pop(), path: reference.path }),onclick:ev=>custom(ev.currentTarget)},fileIcon(fileType(reference.path)),h('span',{class:'file-chip-label'},reference.label||reference.path.split('/').pop()));
  }
  return h('span',{class:'file-chip-inert',title:reference.path},reference.label||String(reference.path||'').split('/').pop());
 }
 // SVG / Mermaid / PlantUML 文件：胶囊里直接显示缩略图，点击用图片查看器放大（diagram-preview.js）
 const diagram=context?.thumbs!==false&&typeof diagramKindForPath==='function'?diagramKindForPath(reference.path):null;
 if(diagram&&fileBase(context)&&typeof diagramFileChip==='function')return diagramFileChip(reference,context,diagram);
 const type=fileType(reference.path),name=reference.path.split('/').pop();
 // md / html：和图片一样给一帧缩略预览（md 按排版、html 按网页），点开才是完整预览半屏
 // 预览半屏里的文档链接不再生成缩略图（避免自己套自己、也省掉来回读文件）
 const docKind=context?.thumbs===false||context?.docThumbs===false||!fileBase(context)?null:FILE_MARKDOWN.test(reference.path)?'md':FILE_HTML.test(reference.path)&&context?.sessionId?'html':null;
 if(docKind)return docThumbChip(reference,context,docKind,type);
 // 位图引用：消息里直接显示缩略图（压缩 WebP），点击进放大查看器；读不到再退回文字胶囊
 const thumbUrl=context?.thumbs!==false&&FILE_ZOOM_IMAGE.test(reference.path)?fileImageUrl(reference.path,context,'thumb',reference.hints):null;
 if(thumbUrl){
  const alt=reference.label||name;
  const img=h('img',{src:thumbUrl,alt,loading:'lazy',decoding:'async',draggable:'false'});
  const docCaption=context?.document&&reference.isImageSyntax&&reference.label?h('span',{class:'md-inline-image-cap'},reference.label):null;
  const button=h('button',{type:'button',class:`file-chip file-chip-image${context?.document?' md-doc-image':''}`,'data-file-type':type,'data-file-path':reference.path,'data-file-hints':reference.hints?.length?JSON.stringify(reference.hints):null,title:reference.path,'aria-label':_t("预览 {alt}：{path}", { alt, path: reference.path }),onclick:ev=>openFilePreview(reference,context,ev.currentTarget)},img,docCaption);
  img.addEventListener('error',()=>button.replaceWith(fileChip(reference,{...context,thumbs:false})),{once:true});
  return button;
 }
 return fileChipPlainBuild(reference,context,type);
}
/** 退回的普通胶囊（缩略图读不到时）同样要预检：它是新建的元素，不在原来那次预检的范围里 */
function fileChipPlain(reference,context=fileRenderContext,type=fileType(reference.path)){return fileWatchAvailability(fileChipPlainBuild(reference,context,type),context);}
function fileChipPlainBuild(reference,context=fileRenderContext,type=fileType(reference.path)){
 const name=reference.path.split('/').pop();
 return h('button',{type:'button',class:'file-chip','data-file-type':type,'data-file-path':reference.path,'data-file-hints':reference.hints?.length?JSON.stringify(reference.hints):null,title:reference.path,'aria-label':_t("预览 {v1}：{path}", { v1: reference.label||name, path: reference.path }),onclick:ev=>openFilePreview(reference,context,ev.currentTarget)},fileIcon(type),h('span',{class:'file-chip-label'},reference.label||name),reference.line?h('span',{class:'file-chip-line'},`:${reference.line}`):null);
}
function filePlainParts(text,context=fileRenderContext){
 const s=String(text||''),out=[];
 // Spaces require quotes or Markdown links, so prose is never consumed as a path.
 // 「…/a.png」是省略写法，不当路径
 const re=/(?<![\w:/.…])(?:[`"']([^`"'\n]+)[`"']|((?:file:\/\/|~\/|\/|\.\.?\/|[\w一-龥.-]+\/)[^\s<>`"'|()\[\]，。；！？;,]*?\.[a-zA-Z0-9]{1,12}(?::\d+(?::\d+)?)?)(?=$|[\s，。,;；:：!?！？)\]]))/g;
 const remote=[...s.matchAll(/\b(?!file:)[a-z][a-z0-9+.-]*:\/\/[^\s<>]+/gi)];
 let last=0;
 for(const m of s.matchAll(re)){
  if(remote.some(url=>m.index>=url.index&&m.index<url.index+url[0].length))continue;
  const ref=fileReference(m[1]||m[2]);if(!ref)continue;
  out.push(s.slice(last,m.index),fileChip(ref,context));last=m.index+m[0].length;
 }
 out.push(s.slice(last));return out;
}
function fileTextParts(text,context=fileRenderContext){
 const s=String(text||''),out=[];let last=0;
 const re=/!?\[([^\]\n]+)\]\((<[^>\n]+>|[^)\n]+)\)/g;
 for(const m of s.matchAll(re)){
  const ref=fileReference(m[2],true,true);if(!ref)continue;
  out.push(...filePlainParts(s.slice(last,m.index),context),fileChip({...ref,label:m[1]},context));last=m.index+m[0].length;
 }
 out.push(...filePlainParts(s.slice(last),context));return out;
}
function fileCodeReferences(code,context=fileRenderContext){
 // 代码块 / 工具输出下面的引用只是一排小标签，不展开缩略图
 const parts=fileTextParts(code,{...context,thumbs:false}),chips=parts.filter(p=>p instanceof Node);
 return chips.length?h('div',{class:'file-code-refs'},chips):null;
}
function fileDecorate(container,context){
 const walker=document.createTreeWalker(container,NodeFilter.SHOW_TEXT),nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
 for(const node of nodes){if(node.parentElement.closest('button,a,pre,code'))continue;const parts=fileTextParts(node.textContent,context);if(parts.some(x=>x instanceof Node))node.replaceWith(...parts.map(p=>p instanceof Node?p:document.createTextNode(p)));}
 return fileLayoutPreviews(container);
}
/** 大预览独占一行；表格、代码和缩略图内部保留原排版。原文分隔符保留在 DOM，避免复制丢字。 */
function fileLayoutPreviews(container){
 for(const card of container.querySelectorAll('.file-chip-doc,.file-chip-image,.file-chip-diagram,.md-inline-image')){
  if(card.closest('td,th,pre,code,.doc-thumb-page'))continue;
  card.classList.add('file-preview-block');
  const next=card.nextSibling;
  if(next?.nodeType===Node.TEXT_NODE){
   const match=/^[\s、，,。；;]+/.exec(next.textContent);
   if(match&&/[、，,。；;]/.test(match[0])){
    const separator=h('span',{class:'file-preview-separator','aria-hidden':'true'},match[0]);
    next.before(separator);next.textContent=next.textContent.slice(match[0].length);
   }
  }
 }
 return container;
}
let filePreviewGeneration=0,filePreviewClose,filePreviewTrigger;
function fileBase(context){return context?.sessionId?`/api/runtime-sessions/${encodeURIComponent(context.sessionId)}`:context?.roomId?`/api/rooms/${encodeURIComponent(context.roomId)}`:null;}
/** 服务端能按位图读取的图片（SVG 按文本预览，AVIF 不识别） */
const FILE_ZOOM_IMAGE=/\.(png|jpe?g|gif|webp)$/i;
/** 图片地址：size=thumb 消息内嵌缩略图、size=view 放大查看（都压缩成 WebP）；不带 size 是原图 */
function fileImageUrl(path,context,size,hints){
 const base=fileBase(context);if(!base)return null;
 const query=new URLSearchParams({path,...(context?.memberId?{memberId:context.memberId}:{}),...(size?{size}:{})});
 for(const hint of hints||[])query.append('hint',hint);
 return `${base}/file-content?${query}`;
}
/** 入口里已经显示出来的缩略图：查看器先用它垫着，清晰图到了再换 */
function fileShownThumb(el){const img=el?.querySelector?.('img');return img&&img.complete&&img.naturalWidth?img.currentSrc||img.src:undefined;}
/** 左右切换的范围：预览里的文档按整篇；群聊按整个群的消息；其余按所在消息 */
function fileGalleryScope(trigger){
 const doc=trigger?.closest?.('.file-preview-doc');if(doc)return doc;
 const room=trigger?.closest?.('.room-row');if(room?.parentElement)return room.parentElement;
 return trigger?.closest?.('.rt-row,.room-bubble,.rt-md')||null;
}
/** Markdown 文档里的图片（本地位图 + 外链/站内/data 图）：同篇文档内可左右切换，自动挂在当前顶层浮层之上；会话消息里的走整个会话的图库 */
function openMarkdownImageZoom(trigger,context){
 if(typeof openImageZoom!=='function'||!trigger)return false;
 if(trigger.matches?.('.md-inline-image')&&!trigger.closest('.file-preview-doc')&&trigger.closest('.rt-transcript .rt-row[data-ev-key]')&&typeof rtOpenSessionImages==='function'&&typeof rtId==='function'){
  const sid=context?.sessionId||rtId(),src=trigger.getAttribute('data-md-img-src');
  if(sid&&src&&rtOpenSessionImages(sid,{src,original:src,name:trigger.getAttribute('data-md-img-name')||_t('图片')},trigger))return true;
 }
 const scope=fileGalleryScope(trigger)||document;
 const items=[];let activeIndex=-1;
 for(const el of scope.querySelectorAll('.md-inline-image,.file-chip[data-file-type="image"]')){
  if(el.matches('.md-inline-image')){
   const src=el.getAttribute('data-md-img-src');if(!src)continue;
   if(el===trigger)activeIndex=items.length;
   items.push({src,original:src,name:el.getAttribute('data-md-img-name')||_t('图片'),thumb:fileShownThumb(el)});
  }else if(context&&fileBase(context)){
   const p=el.getAttribute('data-file-path');if(!p||!FILE_ZOOM_IMAGE.test(p))continue;
   let hints;try{hints=JSON.parse(el.getAttribute('data-file-hints')||'null')||undefined;}catch{}
   if(el===trigger)activeIndex=items.length;
   items.push({src:fileImageUrl(p,context,'view',hints),original:fileImageUrl(p,context,undefined,hints),name:p.split('/').pop(),kind:'file',path:p,thumb:fileShownThumb(el)});
  }
 }
 if(!items.length)return false;
 openImageZoom(items,Math.max(0,activeIndex));
 return true;
}
/** 图片直接进放大查看器（和看上传图片一样能缩放、拖动）；同一条消息或同一篇文档里的其他图片可左右切换 */
function openImageReference(ref,context,trigger){
 if(typeof openImageZoom!=='function'||!FILE_ZOOM_IMAGE.test(ref.path)||!fileBase(context))return false;
 // 预览弹窗里的文档配图：按当前文档内的全部图片切图，避免跳去外层会话图库或被弹窗盖住
 if(trigger?.closest?.('.file-preview-doc'))return openMarkdownImageZoom(trigger,context);
 if(context?.sessionId && typeof rtOpenSessionImages==='function' && rtOpenSessionImages(context.sessionId,{src:fileImageUrl(ref.path,context,'view',ref.hints),original:fileImageUrl(ref.path,context,undefined,ref.hints),name:ref.path.split('/').pop(),kind:'file',path:ref.path,...(ref.hints?.length?{hints:ref.hints}:{})},trigger))return true;
 // 群聊：整个群里的图一起左右切换（含 Markdown 图）
 if(context?.roomId&&!context.sessionId&&trigger?.matches?.('.file-chip[data-file-type="image"]')&&trigger.closest('.room-row')&&openMarkdownImageZoom(trigger,context))return true;
 const scope=trigger?.closest?.('.rt-row,.room-bubble'),paths=[],hintsOf={};
 for(const chip of scope?scope.querySelectorAll('.file-chip[data-file-type="image"]'):[]){const p=chip.getAttribute('data-file-path');if(p&&FILE_ZOOM_IMAGE.test(p)&&!paths.includes(p)){paths.push(p);try{hintsOf[p]=JSON.parse(chip.getAttribute('data-file-hints')||'null')||undefined;}catch{}}}
 if(!paths.includes(ref.path)){paths.splice(0,paths.length,ref.path);hintsOf[ref.path]=ref.hints;}
 openImageZoom(paths.map(path=>({src:fileImageUrl(path,context,'view',hintsOf[path]),original:fileImageUrl(path,context,undefined,hintsOf[path]),name:path.split('/').pop(),kind:'file',path})),paths.indexOf(ref.path),{
  ...(context?.sessionId&&window.piArtifactCollect?{tagControl:(item,helpers)=>window.piArtifactCollect.control({kind:'image',title:item.name,source:{type:'file',sessionId:context.sessionId,path:item.path,...(hintsOf[item.path]?.length?{hints:hintsOf[item.path]}:{}),name:item.name},variant:'dark',capture:helpers.capture})}:{}),
 });
 return true;
}
/** Markdown 文件里的相对链接按这个文件所在目录解析（context.baseDir） */
function fileResolveRelative(path,baseDir){
 if(!baseDir||/^(?:\/|~\/|file:\/\/)/i.test(path))return path;
 const abs=baseDir.startsWith('/'),parts=baseDir.split('/').filter(Boolean);
 for(const seg of path.split('/')){if(seg==='..'){if(parts.length&&parts[parts.length-1]!=='..')parts.pop();else if(!abs)parts.push('..');}else if(seg&&seg!=='.')parts.push(seg);}
 return (abs?'/':'')+parts.join('/');
}
const FILE_MARKDOWN=/\.(md|markdown|mdx)$/i,FILE_HTML=/\.html?$/i;
/* ------------------------------ 消息里的文档缩略图：md / html ------------------------------ */
/**
 * md / html 的文件引用在消息里给一帧缩略预览（与图片缩略图同尺寸），点开才是完整预览半屏。
 * - md：读文件开头，用现有 rtMarkdown 按 320 宽排版后整体缩到卡片宽；
 * - html：服务端给一帧静态快照（内联同目录样式与图片、去掉脚本、不联网），沙箱 iframe 缩放显示。
 * 只有滚到视野附近才加载，同一份内容只读一次；读不到就退回原来的图标胶囊。
 */
const DOC_THUMB_PAGE_WIDTH=320,DOC_HTML_PAGE_WIDTH=1280,DOC_HTML_PAGE_HEIGHT=768,DOC_THUMB_TEXT_MAX=200000;
const DOC_THUMB_CACHE_MAX=60,DOC_THUMB_TIMEOUT=12000;
const docThumbTexts=new Map(),docThumbStarts=new WeakMap(),docThumbFits=new WeakMap();
let docThumbChain=Promise.resolve(),docThumbObserver=null,docThumbResizeObserver=null;

/** 一条消息里可能有十来个文档引用：缩略图排队渲染，不同时抢带宽；一个卡住也不会把后面的全堵死 */
function docThumbQueued(run){
 const next=docThumbChain.then(run,run);
 docThumbChain=next.then(()=>{},()=>{});
 let timer;
 const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(_t('缩略图渲染超时'))),DOC_THUMB_TIMEOUT);});
 return Promise.race([next,timeout]).finally(()=>clearTimeout(timer));
}
/** 滚到视野附近（含 320px 预量）再开始渲染 */
function docThumbWhenVisible(card,start){
 if(typeof IntersectionObserver!=='function'){start();return;}
 if(!docThumbObserver)docThumbObserver=new IntersectionObserver(entries=>{
  for(const entry of entries){if(!entry.isIntersecting)continue;docThumbObserver.unobserve(entry.target);const run=docThumbStarts.get(entry.target);docThumbStarts.delete(entry.target);run?.();}
 },{rootMargin:'320px 0px'});
 docThumbStarts.set(card,start);docThumbObserver.observe(card);
}
function docThumbWatchFit(frame,fit){
 docThumbFits.set(frame,fit);fit();
 if(typeof ResizeObserver!=='function')return;
 if(!docThumbResizeObserver)docThumbResizeObserver=new ResizeObserver(entries=>{for(const entry of entries)docThumbFits.get(entry.target)?.();});
 docThumbResizeObserver.observe(frame);
}
/** 页面按虚拟宽度排好，再等比缩到卡片宽度（宽度变化时重算，横竖屏切换也不会错位） */
function docThumbFit(frame,page,pageWidth,pageHeight){
 page.style.width=pageWidth+'px';
 if(pageHeight)page.style.height=pageHeight+'px';
 frame.replaceChildren(page);
 docThumbWatchFit(frame,()=>{
  // Markdown 随加宽后的卡片重新排版，避免桌面卡片右侧留下大块空白；HTML 保持固定视口快照。
  const width=frame.clientWidth||220,layoutWidth=pageHeight?pageWidth:Math.max(pageWidth,width);
  page.style.width=layoutWidth+'px';
  const scale=Math.max(.05,Math.min(1,width/layoutWidth));page.style.transform=`scale(${scale.toFixed(4)})`;
 });
}
function docThumbUrl(reference,context,path){
 const query=new URLSearchParams({path:reference.path,...(context?.memberId?{memberId:context.memberId}:{})});
 for(const hint of reference.hints||[])query.append('hint',hint);
 return `${fileBase(context)}${path}?${query}`;
}
function docThumbMarkdownText(reference,context){
 const key=`${fileBase(context)}|${reference.path}`;
 const hit=docThumbTexts.get(key);if(hit)return hit;
 const promise=docThumbQueued(async()=>{
  const data=await api(docThumbUrl(reference,context,'/file-preview'));
  if(!data||data.mode!=='text'||typeof data.text!=='string'||!data.text.trim())throw new Error(_t('文件不可预览'));
  return data.text.slice(0,DOC_THUMB_TEXT_MAX);
 });
 docThumbTexts.set(key,promise);
 promise.catch(()=>docThumbTexts.delete(key));
 // 只留最近的若干份：长会话里翻过的文档不会一直占着内存
 for(const old of docThumbTexts.keys()){if(docThumbTexts.size<=DOC_THUMB_CACHE_MAX)break;if(old!==key)docThumbTexts.delete(old);}
 return promise;
}
function docThumbMarkdownPage(reference,context,text){
 const dir=reference.path.includes('/')?reference.path.slice(0,reference.path.lastIndexOf('/'))||'/':'';
 // 缩略图里不再展开图片 / 文档缩略图，写成普通小胶囊就行
 const doc=typeof rtMarkdown==='function'?rtMarkdown(text,{...context,baseDir:dir,thumbs:false,docThumbs:false,inert:true,streaming:false}):h('div',{},text.slice(0,4000));
 doc.classList.add('doc-thumb-page');doc.setAttribute('aria-hidden','true');
 // 缩略图只是一帧画面：不可聚焦、不可点（里面的链接和引用不停在这里）
 if('inert' in doc)doc.inert=true;
 return doc;
}
function docThumbHtmlPage(reference,context){
 return h('iframe',{class:'doc-thumb-html',title:'',tabindex:'-1','aria-hidden':'true',loading:'lazy',sandbox:'',referrerpolicy:'no-referrer',src:docThumbUrl(reference,context,'/files/thumb')});
}
function docThumbChip(reference,context,kind,type){
 const label=reference.label||reference.path.split('/').pop();
 const frame=h('span',{class:'file-chip-doc-frame'},h('span',{class:'file-chip-doc-pending','aria-hidden':'true'},_t('预览中…')));
 const card=h('button',{type:'button',class:'file-chip file-chip-doc','data-doc-thumb':kind,'data-file-type':type,'data-file-path':reference.path,'data-file-hints':reference.hints?.length?JSON.stringify(reference.hints):null,title:_t("{v1}预览：{path}", { v1: kind==='html'?_t('网页'):'Markdown', path: reference.path }),'aria-label':_t("预览 {label}：{path}", { label, path: reference.path }),onclick:ev=>openFilePreview(reference,context,ev.currentTarget)},
  frame,
  h('span',{class:'file-chip-doc-foot'},h('span',{class:'file-chip-doc-kind'},kind==='html'?'HTML':'MD'),h('span',{class:'file-chip-doc-name'},label)));
 const fallback=()=>{if(card.isConnected)card.replaceWith(fileChipPlain(reference,context,type));};
 docThumbWhenVisible(card,()=>{
  if(kind==='html'){docThumbFit(frame,docThumbHtmlPage(reference,context),DOC_HTML_PAGE_WIDTH,DOC_HTML_PAGE_HEIGHT);return;}
  docThumbMarkdownText(reference,context).then(text=>{
   if(!card.isConnected||card.dataset.docFilled)return;
   card.dataset.docFilled='1';docThumbFit(frame,docThumbMarkdownPage(reference,context,text),DOC_THUMB_PAGE_WIDTH);
  }).catch(fallback);
 });
 return card;
}
/** 文本按行显示：带行号，可选自动换行，ref.line 那一行高亮 */
function filePreviewLines(text,line,wrap){
 return h('pre',{class:`file-preview-text${wrap?' wrap':''}`},text.split('\n').map((l,i)=>h('div',{class:`file-preview-line${line===i+1?' active':''}`},h('span',{class:'file-preview-number','aria-hidden':'true'},String(i+1)),h('span',{class:'file-preview-code'},l||' '))));
}
function filePreviewTime(iso){
 const d=new Date(iso);if(Number.isNaN(d.getTime()))return '';
 return new Intl.DateTimeFormat(_tlang(),{timeZone:_tzone(),month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(d);
}
function filePreviewSize(n){return !Number.isFinite(n)?'':n<1024?`${n} B`:n<1048576?`${(n/1024).toFixed(1)} KB`:`${(n/1048576).toFixed(1)} MB`;}
/** 手机底部浮层：按住顶部往下拖超过一段距离就关闭 */
function filePreviewSwipe(handle,panel,close){
 let startY=null,dy=0;
 handle.addEventListener('pointerdown',e=>{if(e.pointerType==='mouse'||e.target.closest('button')||!matchMedia('(max-width: 700px)').matches)return;startY=e.clientY;dy=0;panel.style.transition='none';handle.setPointerCapture?.(e.pointerId);});
 handle.addEventListener('pointermove',e=>{if(startY===null)return;dy=Math.max(0,e.clientY-startY);panel.style.transform=dy?`translateY(${dy}px)`:'';});
 const end=()=>{if(startY===null)return;startY=null;panel.style.transition='';if(dy>90)close();else panel.style.transform='';};
 handle.addEventListener('pointerup',end);handle.addEventListener('pointercancel',end);
}
/** 文件预览的来源：聊天里是当前消息行，产物里是已保存的 source。 */
function fileArtifactSource(ref,context,trigger){
 if(context?.artifactSource)return context.artifactSource;
 if(!context?.sessionId)return null;
 const row=trigger?.closest?.('.rt-row[data-ev-key]')||filePreviewTrigger?.closest?.('.rt-row[data-ev-key]'),name=ref.path.split('/').pop();
 return {type:'file',sessionId:context.sessionId,path:ref.path,...(ref.hints?.length?{hints:ref.hints}:{}),name,...(row?.dataset.evKey?{eventKey:row.dataset.evKey}:{}),...(Number(row?.dataset.evSeq)?{eventSeq:Number(row.dataset.evSeq)}:{})};
}
/** 预览菜单线性图标：与文件图标同一套描边规格。 */
const FILE_PREVIEW_GLYPHS={
 phone:'M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM11 18h2',
 tablet:'M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM11 18h2',
 pc:'M5 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 20h6M12 16v4',
 sun:'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
 moon:'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
 mark:'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M12 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
 markOff:'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M9 15l6-6',
 compare:'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM12 5v14',
 add:'M4 7h16v12H4zM12 10v6M9 13h6M7 4h10',
 remove:'M4 7h16v12H4zM9 13h6M7 4h10',
 close:'M6 6l12 12M18 6L6 18',
 annotate:'M4 20h4L18.5 9.5a2.1 2.1 0 0 0-4-4L4 16v4zM13.5 6.5l4 4',
 check:'M5 12.5l4.5 4.5L19 7.5',
 back:'M15 5l-7 7 7 7',
 chevron:'M9 5l7 7-7 7',
 more:'M6.5 12a1.6 1.6 0 1 1-3.2 0 1.6 1.6 0 0 1 3.2 0zM13.6 12a1.6 1.6 0 1 1-3.2 0 1.6 1.6 0 0 1 3.2 0zM20.7 12a1.6 1.6 0 1 1-3.2 0 1.6 1.6 0 0 1 3.2 0z'
};
function filePreviewGlyph(name){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 for(const [key,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',class:'file-preview-glyph'}))svg.setAttribute(key,value);
 // 「更多」是实心圆点：不用文字「···」，否则不同系统字体宽度不一，会撑出胶囊。
 if(name==='more'){svg.setAttribute('fill','currentColor');svg.setAttribute('stroke','none');}
 const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',FILE_PREVIEW_GLYPHS[name]);svg.append(path);return svg;
}
/** 母页面操作区：独立拖动柄，操作按钮不接管拖拽；菜单跟随胶囊且始终留在可见区域。 */
/** 电脑（能悬停、指针精确）：菜单可以连着操作不收，关闭常驻胶囊；与 styles.css 同一媒体查询。 */
function filePreviewFinePointer(){return !!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;}
function filePreviewMoveTools(capsule,grip,menu,panel){
 let drag=null,dragged=false,placed=false,disposed=false;
 const rootStyle=getComputedStyle(document.documentElement),token=name=>parseFloat(rootStyle.getPropertyValue(name))||0;
 const gap=token('--sp-2'),margin=token('--sp-3'),step=token('--sp-4')||grip.offsetHeight/2,threshold=token('--sp-1');
 const status=h('span',{class:'sr-only',role:'status','aria-live':'polite'});capsule.append(status);
 const clamp=(value,min,max)=>Math.min(Math.max(value,min),Math.max(min,max));
 const viewport=()=>{const v=window.visualViewport;return {x:v?.offsetLeft||0,y:v?.offsetTop||0,width:v?.width||innerWidth,height:v?.height||innerHeight};};
 const bounds=()=>{
  const v=viewport(),r=panel.getBoundingClientRect(),c=capsule.getBoundingClientRect();
  const left=Math.max(v.x,r.left)+margin,top=Math.max(v.y,r.top)+margin+token('--safe-area-inset-top');
  return {left,top,right:Math.max(left,Math.min(v.x+v.width,r.right)-margin-token('--safe-area-inset-right')-c.width),bottom:Math.max(top,Math.min(v.y+v.height,r.bottom)-margin-token('--safe-area-inset-bottom')-c.height)};
 };
 const menuOpen=()=>('popover' in HTMLElement.prototype)?menu.matches(':popover-open'):!menu.hidden;
 const positionMenu=()=>{
  if(disposed||!menuOpen())return;
  const v=viewport(),c=capsule.getBoundingClientRect();
  const top=v.y+margin+token('--safe-area-inset-top'),bottom=v.y+v.height-margin-token('--safe-area-inset-bottom');
  const above=Math.max(0,c.top-gap-top),below=Math.max(0,bottom-c.bottom-gap);
  menu.style.maxHeight=`${Math.max(above,below)}px`;
  const m=menu.getBoundingClientRect();
  const x=clamp(c.right-m.width,v.x+margin+token('--safe-area-inset-left'),v.x+v.width-margin-token('--safe-area-inset-right')-m.width);
  const y=clamp(below>=m.height?c.bottom+gap:c.top-gap-m.height,top,bottom-m.height);
  menu.style.position='fixed';menu.style.inset='auto';menu.style.left=`${x}px`;menu.style.top=`${y}px`;
 };
 const moveTo=(x,y)=>{
  const b=bounds(),r=panel.getBoundingClientRect();placed=true;
  capsule.style.inset='auto';capsule.style.left=`${clamp(x,b.left,b.right)-r.left}px`;capsule.style.top=`${clamp(y,b.top,b.bottom)-r.top}px`;
  positionMenu();
 };
 const describe=()=>{const c=capsule.getBoundingClientRect(),v=viewport();status.textContent=_t("操作区已移到{v1}{v2}方", { v1: c.left+c.width/2<v.x+v.width/2?_t('左'):_t('右'), v2: c.top+c.height/2<v.y+v.height/2?_t('上'):_t('下') });};
 const finish=()=>{if(dragged)describe();drag=null;grip.style.cursor='grab';};
 grip.style.touchAction='none';grip.style.cursor='grab';grip.style.webkitUserSelect='none';grip.style.userSelect='none';grip.hidden=false;
 grip.addEventListener('pointerdown',e=>{
  if(e.button!==0||!e.isPrimary)return;
  const c=capsule.getBoundingClientRect();drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:c.left,top:c.top};dragged=false;
  grip.setPointerCapture(e.pointerId);
 });
 grip.addEventListener('pointermove',e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(!dragged&&Math.hypot(dx,dy)<threshold)return;
  if(!dragged)menu.hidePopover?.();dragged=true;grip.style.cursor='grabbing';moveTo(drag.left+dx,drag.top+dy);
 });
 for(const event of ['pointerup','pointercancel','lostpointercapture'])grip.addEventListener(event,finish);
 grip.addEventListener('click',e=>{if(dragged&&e.detail!==0){e.preventDefault();e.stopImmediatePropagation();}dragged=false;},true);
 const reposition=h('button',{type:'button',class:'btn small ghost',onclick:()=>{
  const b=bounds(),c=capsule.getBoundingClientRect(),corners=[[b.left,b.top],[b.right,b.top],[b.right,b.bottom],[b.left,b.bottom]];
  let closest=0;for(let i=1;i<corners.length;i++)if(Math.hypot(c.left-corners[i][0],c.top-corners[i][1])<Math.hypot(c.left-corners[closest][0],c.top-corners[closest][1]))closest=i;
  menu.hidePopover?.();moveTo(...corners[(closest+1)%corners.length]);describe();grip.focus();
 }},_t('换个位置'));
 (menu.querySelector('.file-preview-menu-sub')||menu).append(h('div',{class:'file-preview-tools'},reposition));
 grip.addEventListener('keydown',e=>{
  const delta={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[e.key];
  if(!delta)return;e.preventDefault();const c=capsule.getBoundingClientRect();menu.hidePopover?.();moveTo(c.left+delta[0],c.top+delta[1]);describe();
 });
 const refresh=()=>{if(disposed)return;if(placed){const c=capsule.getBoundingClientRect();moveTo(c.left,c.top);}else positionMenu();};
 const toggle=capsule.querySelector('.file-preview-menu-toggle');
 toggle.addEventListener('click',e=>{
  if('popover' in HTMLElement.prototype){
   e.preventDefault();if(menuOpen())menu.hidePopover();else menu.showPopover({source:toggle});
  }
  positionMenu();
 });
 menu.addEventListener('toggle',positionMenu);
 menu.addEventListener('toggle',positionMenu,true);
 menu.addEventListener('click',()=>queueMicrotask(positionMenu));
 const observer=new ResizeObserver(refresh);observer.observe(panel);observer.observe(capsule);observer.observe(menu);
 window.addEventListener('resize',refresh);window.visualViewport?.addEventListener('resize',refresh);window.visualViewport?.addEventListener('scroll',refresh);
 return ()=>{disposed=true;observer.disconnect();window.removeEventListener('resize',refresh);window.visualViewport?.removeEventListener('resize',refresh);window.visualViewport?.removeEventListener('scroll',refresh);};
}
/** 设计稿标注：按「会话 + 文件」留在本页内存里（截图是二进制，不进本机存储），关掉预览再打开还能接着标；刷新页面后清空。 */
const filePreviewAnnotations=new Map();
const FILE_PREVIEW_ANNOT_VIEWS=5,FILE_PREVIEW_ANNOT_SHOT_BYTES=20*1024*1024;
const filePreviewAnnotUid=()=>typeof rtKey==='function'?rtKey():Array.from(crypto.getRandomValues(new Uint8Array(12)),b=>b.toString(16).padStart(2,'0')).join('');
const FILE_PREVIEW_VP={mobile:_t('手机'),desktop:_t('电脑'),tablet:_t('平板')};
const FILE_PREVIEW_VP_ZH={mobile:'手机',desktop:'电脑',tablet:'平板'}; // i18n-ok: 发给会话的标注消息用中文
/** 外壳发来的选取结果只取白名单字段，长度都截断；不认的直接丢掉。 */
function filePreviewAnnotPick(raw){
 const str=(v,n)=>typeof v==='string'?v.slice(0,n):'';
 const rect=r=>r&&[r.x,r.y,r.w,r.h].every(Number.isFinite)?{x:Math.round(r.x),y:Math.round(r.y),w:Math.max(0,Math.round(r.w)),h:Math.max(0,Math.round(r.h))}:null;
 const target=t=>{if(!t||typeof t!=='object')return null;const r=rect(t.rect);return r?{kind:str(t.kind,12)||_t('区块'),tag:str(t.tag,20),text:str(t.text,80),name:str(t.name,80),selector:str(t.selector,300),changed:str(t.changed,100),rect:r}:null;};
 if(!raw||typeof raw!=='object'||typeof raw.id!=='string'||!/^[\w-]{1,40}$/.test(raw.id)||!['element','region'].includes(raw.mode))return null;
 const v=raw.view;
 if(!v||typeof v.key!=='string'||v.key.length>200)return null;
 const view={key:v.key,direction:str(v.direction,20),directionName:str(v.directionName,80),screen:str(v.screen,80),screenLabel:str(v.screenLabel,80),viewport:str(v.viewport,12),theme:v.theme==='dark'?'dark':'light'};
 let t;
 if(raw.mode==='element'){t=target(raw.target);if(!t)return null;}
 else{const r=rect(raw.target?.rect);if(!r)return null;t={kind:_t('区域'),rect:r,within:target(raw.target?.within)};}
 const levels=Number.isInteger(raw.levels)&&raw.levels>=0&&raw.levels<200?raw.levels:0;
 const level=Number.isInteger(raw.level)&&raw.level>=0&&raw.level<Math.max(1,levels)?raw.level:0;
 return {id:raw.id,mode:raw.mode,view,target:t,level,levels,outer:str(raw.outer,12)};
}
/** 一句话说清选中了什么：「按钮「保存」 · 120×44」 */
function filePreviewAnnotLabel(pick){
 const t=pick.target,quote=s=>s?`「${s.length>24?`${s.slice(0,23)}…`:s}」`:'';
 if(pick.mode==='region'){const w=t.within;return _t("区域 · {w}×{h}{v3}", { w: t.rect.w, h: t.rect.h, v3: w?_t(" · 在{kind}{v2}里", { kind: w.kind, v2: quote(w.text||w.name) }):'' });}
 return `${t.kind}${quote(t.text||t.name)} · ${t.rect.w}×${t.rect.h}`;
}
function filePreviewAnnotViewLabel(v,zh){
 // zh：拼进发给会话的标注消息时用中文（i18n-ok: 平台技能按中文格式读这条消息）
 if(zh)return `方案 ${v.direction}${v.directionName?` · ${v.directionName}`:''} / ${v.screenLabel||v.screen} · ${FILE_PREVIEW_VP_ZH[v.viewport]||v.viewport} · ${v.theme==='dark'?'深色':'浅色'}`; // i18n-ok: 发给会话的标注消息
 return _t("方案 {direction}{v2} / {v3} · {v4} · {v5}", { direction: v.direction, v2: v.directionName?` · ${v.directionName}`:'', v3: v.screenLabel||v.screen, v4: FILE_PREVIEW_VP[v.viewport]||v.viewport, v5: v.theme==='dark'?_t('深色'):_t('浅色') });
}
/**
 * 发给会话的文字：按画面分组，每条带编号、元素、坐标、选择器和备注，模型能据此回到稿件源码定位。
 * 整段保持中文（i18n-ok）：这是发给模型的消息，平台技能 ui-design-refinement 按「【设计稿标注】」格式读它。
 */
function filePreviewAnnotPrompt(groups,path,total){
 const lines=[`【设计稿标注】${path?`文件 ${path}，`:''}共 ${total} 处问题。`]; // i18n-ok: 发给会话的标注消息
 if(groups.some(g=>g.image))lines.push('截图里的红框和编号对应下面的编号；坐标是稿件页面里的 CSS 像素（左上角为原点，含滚动距离）。'); // i18n-ok: 同上
 for(const [gi,g] of groups.entries()){
  lines.push('',`画面 ${gi+1}${g.image?`（第 ${g.image} 张截图）`:'（截图没生成，只有文字定位）'}：${filePreviewAnnotViewLabel(g.view,true)}`); // i18n-ok: 同上
  for(const {item,n} of g.items){
   const t=item.target,r=t.rect,pos=`位置 (${r.x}, ${r.y})，${r.w}×${r.h}`; // i18n-ok: 同上
   // i18n-ok: 同上
   if(item.mode==='region'){const w=t.within;lines.push(`${n}. 区域 — ${pos}${w?`；所在${w.kind}${w.text?`「${w.text}」`:''}${w.selector?`（\`${w.selector}\`）`:''}`:''}`);}
   // i18n-ok: 同上
   else lines.push(`${n}. ${t.kind}${t.text||t.name?`「${t.text||t.name}」`:''} — ${pos}${t.selector?`；选择器 \`${t.selector}\``:''}${t.changed?`；本次改动标记「${t.changed}」`:''}`);
   lines.push(`   问题：${item.comment||'（没写备注，请看截图里的标记）'}`); // i18n-ok: 同上
  }
 }
 return lines.join('\n');
}
/** 把外壳截的整页图按这一画面的标注裁一段，描框、写编号；颜色取平台 token（经一个探针元素解析成实际色值）。 */
async function filePreviewAnnotCompose(shot,entries,probe){
 const bmp=await createImageBitmap(shot.blob);
 try{
  const s=bmp.width/shot.width,pad=120;
  let top=Math.min(...entries.map(e=>e.item.target.rect.y))-pad,bottom=Math.max(...entries.map(e=>e.item.target.rect.y+e.item.target.rect.h))+pad;
  const minH=Math.min(shot.height,shot.viewportHeight||shot.height);
  if(bottom-top<minH){const c=(top+bottom)/2;top=c-minH/2;bottom=c+minH/2;}
  if(top<0){bottom-=top;top=0;}
  if(bottom>shot.height){top=Math.max(0,top-(bottom-shot.height));bottom=shot.height;}
  const canvas=document.createElement('canvas');canvas.width=bmp.width;canvas.height=Math.max(1,Math.round((bottom-top)*s));
  const g=canvas.getContext('2d');
  g.drawImage(bmp,0,top*s,bmp.width,(bottom-top)*s,0,0,canvas.width,canvas.height);
  const ink=getComputedStyle(probe),pen=ink.color,on=ink.backgroundColor;
  for(const {item,n} of entries){
   const r=item.target.rect,x=r.x*s,y=(r.y-top)*s,w=r.w*s,hh=r.h*s;
   g.save();g.strokeStyle=pen;g.lineWidth=Math.max(2,2*s);if(item.mode==='region')g.setLineDash([6*s,4*s]);g.strokeRect(x,y,w,hh);g.restore();
   const rad=11*s,cx=Math.max(rad,Math.min(canvas.width-rad,x)),cy=Math.max(rad,Math.min(canvas.height-rad,y));
   g.beginPath();g.arc(cx,cy,rad,0,Math.PI*2);g.fillStyle=pen;g.fill();
   g.fillStyle=on;g.font=`600 ${Math.round(13*s)}px -apple-system,BlinkMacSystemFont,sans-serif`;g.textAlign='center';g.textBaseline='middle';g.fillText(String(n),cx,cy+0.5*s);
  }
  const blob=await new Promise(res=>canvas.toBlob(res,'image/webp',0.9));
  const out=blob&&blob.size<=10*1024*1024?blob:await new Promise(res=>canvas.toBlob(res,'image/jpeg',0.82));
  if(!out)throw new Error(_t('截图生成失败'));
  const type=out.type||'image/png';
  return new File([out],_t("标注-{n}.{v2}", { n: entries[0].n, v2: type==='image/webp'?'webp':type==='image/jpeg'?'jpg':'png' }),{type});
 }finally{bmp.close?.();}
}
// Office shares the existing drawer, history, focus restoration and source permissions.
function officeButton(label,onclick,content=label){
 return h('button',{type:'button','aria-label':label,onclick},content);
}
function officeSwipe(node,move){
 let start;
 node.addEventListener('touchstart',e=>{start=e.touches.length===1?e.touches[0]:null;},{passive:true});
 node.addEventListener('touchend',e=>{
  if(!start)return;
  const dx=e.changedTouches[0].clientX-start.clientX,dy=e.changedTouches[0].clientY-start.clientY;
  if(Math.abs(dx)>48&&Math.abs(dx)>Math.abs(dy)*1.5)move(dx<0?1:-1);
  start=null;
 },{passive:true});
}
function officeColumn(index){
 let s='';
 for(let n=index+1;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;
 return s;
}
function officeSheets(body,sheets){
 const tabs=h('nav',{class:'office-tabs','aria-label':_t('工作表')});
 const value=h('output',{class:'office-cell','aria-label':_t('单元格内容')});
 const scroll=h('div',{class:'office-grid',role:'region',tabindex:0,'aria-label':_t('表格内容')});
 body.append(tabs,value,scroll);
 let current=0;
 function selectSheet(index){
  if(!sheets[index])return;
  current=index;
  Array.from(tabs.children).forEach((b,i)=>b.setAttribute('aria-pressed',String(i===index)));
  tabs.children[index].scrollIntoView({block:'nearest',inline:'nearest'});
  const {rows,name}=sheets[index];
  const columns=rows.reduce((max,row)=>Math.max(max,row.length),0);
  scroll.onscroll=null;value.replaceChildren();scroll.replaceChildren();scroll.scrollTo(0,0);
  if(!columns){scroll.append(h('p',{class:'file-preview-empty'},_t('此工作表为空')));return;}
  const table=h('table',{'aria-label':name}),thead=h('thead',{}),tbody=h('tbody',{});
  table.append(thead,tbody);scroll.append(table);
  let active=null,loaded=0;
  function selectCell(cell){
   active?.removeAttribute('aria-pressed');
   active?.closest('tr').classList.remove('office-row');
   thead.querySelector('.office-col')?.classList.remove('office-col');
   active=cell;
   const td=cell.parentNode,tr=td.parentNode,x=td.cellIndex,y=tr.rowIndex;
   cell.setAttribute('aria-pressed','true');tr.classList.add('office-row');
   thead.rows[0].cells[x].classList.add('office-col');
   value.replaceChildren(h('b',{},officeColumn(x)+(y+1)),
    h('span',{},[y?rows[y][0]:'',x?rows[0][x]:''].filter(Boolean).join(' · ')),
    h('strong',{},rows[y][x]||_t('空白')));
   value.scrollTop=0;
  }
  function appendRows(){
   const end=Math.min(rows.length,loaded+Math.max(1,Math.min(100,Math.floor(3000/columns))));
   for(;loaded<end;loaded++){
    const tr=h('tr',{});
    // Avoid expanding sparse sheets into millions of blank buttons.
    const width=loaded===0?columns:Math.max(1,rows[loaded].length);
    for(let col=0;col<width;col++){
     const text=rows[loaded][col]??'';
     const button=h('button',{type:'button',title:text,'aria-label':officeColumn(col)+(loaded+1)+' '+text},text);
     const cell=loaded===0||col===0?h('th',{scope:loaded===0?'col':'row'},button):h('td',{},button);
     tr.append(cell);
    }
    (loaded?tbody:thead).append(tr);
   }
  }
  appendRows();
  table.addEventListener('click',e=>{const cell=e.target.closest('button');if(cell)selectCell(cell);});
  function fillViewport(){
   if(!table.isConnected||loaded>=rows.length||scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight>=400)return;
   appendRows();requestAnimationFrame(fillViewport);
  }
  scroll.onscroll=fillViewport;
  requestAnimationFrame(fillViewport);
  const first=tbody.rows[0]||thead.rows[0];
  selectCell((first.cells[1]||first.cells[0]).firstChild);
 }
 sheets.forEach((s,i)=>tabs.append(officeButton(s.name,()=>selectSheet(i))));
 officeSwipe(tabs,step=>selectSheet(current+step));
 selectSheet(0);
}
function officePages(body,doc,url,reload){
 const slides=doc.kind==='slides';
 const reader=h('div',{class:slides?'office-slide':'office-pages',tabindex:0,role:'region','aria-label':slides?_t('幻灯片'):_t('文档页面')});
 body.append(reader);
 function page(n){
  const item=h('div',{class:'office-page'});
  const img=h('img',{alt:_t('第 ')+n+_t(' 页'),decoding:'async'});
  img.addEventListener('error',()=>{
   if(!item.isConnected)return;
   item.replaceChildren(h('p',{role:'alert'},_t('第 ')+n+_t(' 页加载失败')),officeButton(_t('重新加载'),reload));
  });
  // Rendering a page can take a moment on first open; reuse the drawer's light loading hint.
  const loading=h('span',{class:'file-preview-loading',role:'status'},h('span',{class:'rt-spinner','aria-hidden':'true'}),_t('加载中'));
  img.addEventListener('load',()=>{item.classList.add('is-ready');loading.hidden=true;});
  item.append(img,loading);
  img.src=url+'&page='+n+'&version='+encodeURIComponent(doc.version);
  return item;
 }
 if(!slides){
  // Keep the number of simultaneous raster jobs below the converter's concurrency limit.
  let next=1;
  const more=h('div',{class:'office-sentinel'});
  reader.append(more);
  const observer=new IntersectionObserver(entries=>{
   if(!entries.some(e=>e.isIntersecting)||!reader.isConnected)return;
   observer.unobserve(more);
   const node=page(next++),image=node.firstChild;
   more.before(node);
   const done=()=>{if(next<=doc.pages&&reader.isConnected)observer.observe(more);};
   image.addEventListener('load',done,{once:true});image.addEventListener('error',done,{once:true});
  },{root:reader,rootMargin:'600px'});
  observer.observe(more);
  return ()=>observer.disconnect();
 }
 let current=1;
 const prev=officeButton(_t('上一页'),()=>show(current-1),filePreviewGlyph('back'));
 const next=officeButton(_t('下一页'),()=>show(current+1),filePreviewGlyph('chevron'));
 const numbers=h('div',{class:'office-numbers'});
 const nav=h('nav',{class:'office-pager','aria-label':_t('幻灯片翻页')},prev,numbers,next);
 body.append(nav);
 function show(n){
  if(n<1||n>doc.pages)return;
  current=n;prev.disabled=n===1;next.disabled=n===doc.pages;
  const start=Math.max(1,Math.min(n-1,doc.pages-2));
  numbers.replaceChildren();
  for(let i=start;i<=Math.min(doc.pages,start+2);i++){
   const b=officeButton(_t('第 ')+i+_t(' 页'),()=>show(i),String(i));
   b.setAttribute('aria-pressed',String(i===n));numbers.append(b);
  }
  reader.replaceChildren(page(n));reader.scrollTo(0,0);
 }
 officeSwipe(reader,step=>{if(reader.scrollWidth<=reader.clientWidth)show(current+step);});
 reader.onkeydown=e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();show(current+(e.key==='ArrowRight'?1:-1));}};
 show(1);
}
function officeReader(dialog,head,body,url,name,copyBtn){
 dialog.classList.add('is-office');
 const tools=head.querySelector('.file-preview-tools'),close=tools.querySelector('.file-preview-close');
 close.replaceChildren(filePreviewGlyph('close'));
 const status=h('span',{class:'office-status',role:'status'},_t('只读'));
 const download=h('a',{href:url+'&download=1',download:name},_t('下载原件'));
 const menu=h('div',{class:'office-menu',popover:'auto',id:'office-file-tools'},h('strong',{},name));
 const label=h('span',{},'100%');
 const toggle=h('button',{type:'button',popovertarget:menu.id,'aria-label':_t('缩放与文件操作')},label,filePreviewGlyph('chevron'));
 const levels=h('div',{class:'office-levels'});
 for(const percent of [75,100,125,150,200]){
  const b=officeButton(percent+'%',()=>{
   label.textContent=percent+'%';body.style.setProperty('--office-scale',String(percent/100));
   for(const choice of levels.children)choice.setAttribute('aria-pressed',String(choice===b));
   menu.hidePopover();
   body.querySelector('.office-grid')?.dispatchEvent(new Event('scroll'));
  });
  b.setAttribute('aria-pressed',String(percent===100));levels.append(b);
 }
 menu.append(levels,download);
 if(copyBtn)menu.append(copyBtn);
 const details=head.querySelector('.file-preview-meta');
 if(details?.textContent)menu.append(h('small',{class:'muted'},details.textContent));
 tools.replaceChildren(status,toggle,close);dialog.append(menu);
 menu.addEventListener('toggle',()=>{
  if(menu.matches(':popover-open')){
   const rect=toggle.getBoundingClientRect();
   menu.style.top=(rect.bottom+8)+'px';menu.style.right=Math.max(12,innerWidth-rect.right)+'px';
  }
 });
 let dispose,epoch=0;
 async function read(){
  const id=++epoch;dispose?.();
  status.replaceChildren(h('span',{class:'rt-spinner','aria-label':_t('正在读取')}));
  body.replaceChildren(h('div',{class:'office-skeleton','aria-hidden':'true'}));
  try{
   const doc=await api(url,{readTimeoutMs:65000});
   if(id!==epoch||!dialog.isConnected)return;
   body.replaceChildren();
   if(doc.kind==='sheet'&&doc.sheets?.length)officeSheets(body,doc.sheets);
   else if(['document','slides'].includes(doc.kind)&&Number.isInteger(doc.pages)&&doc.pages>0&&doc.version)
    dispose=officePages(body,doc,url,read);
   else throw Error(_t('暂时无法预览'));
  }catch(error){
   if(id!==epoch||!dialog.isConnected)return;
   body.replaceChildren(h('div',{class:'file-preview-empty'},h('p',{role:'alert'},error.message||_t('读取失败')),officeButton(_t('重试'),read),download.cloneNode(true)));
  }finally{if(id===epoch)status.textContent=_t('只读');}
 }
 return {read,dispose(){epoch++;dispose?.();}};
}

/** 平台统一的文件 / Markdown 预览器：会话、产物、待办文档附件、设计规范等所有入口共用同一浮层与排版引擎。 */
async function openUnifiedPreview(spec,trigger){
 // 预览里的 Markdown 链接点开新文件时替换当前面板，焦点仍回到最初的消息
 const origin=trigger?.closest?.('.file-preview-dialog')?filePreviewTrigger:trigger;
 filePreviewClose?.(false,'replace');const generation=++filePreviewGeneration;filePreviewTrigger=origin;
 const name=spec.name||_t('文档预览'),pathText=spec.path||'',type=spec.type||fileType(pathText||name);
 const markdown=!!spec.markdown,html=!!spec.html,line=spec.line;
 const immersive=html&&!!spec.htmlUrl&&!spec.subbar;
 let previewMenu=null,disposeFloatingTools=null,initializeFloatingTools=null,frameLoading=null;
 const setFrameLoading=on=>{if(!frameLoading)return;frameLoading.hidden=!on;frameLoading.parentElement?.setAttribute('aria-busy',String(on));};
 const fromArtifact=!!spec.fromArtifact,artifactSource=spec.artifactSource||null,artifactKind=spec.artifactKind||null;
 const canCollect=!!(artifactSource&&artifactKind&&window.piArtifactCollect);
 // Markdown 默认排版、HTML 默认按网页显示；引用带行号时先看原文
 const state={view:spec.view||((markdown||html)&&!line?'rendered':'raw'),wrap:spec.wrap!==undefined?!!spec.wrap:type!=='code',data:null,contentRoot:null};
 const body=h('div',{class:'file-preview-body',tabindex:'0'},h('p',{role:'status',class:'muted'},_t('正在读取…')));
 const meta=h('p',{class:'file-preview-meta',title:spec.metaTitle||_t('显示文件当前内容')},spec.initialMeta||_t('当前内容'));
 const viewBtn=h('button',{type:'button',class:'btn small ghost file-preview-toggle',hidden:true,onclick:()=>{state.view=state.view==='rendered'?'raw':'rendered';render();if(previewMenu){previewMenu.hidePopover?.();panel.querySelector('.file-preview-menu-toggle')?.focus();}}});
 const wrapBtn=h('button',{type:'button',class:'btn small ghost file-preview-toggle',hidden:true,onclick:()=>{state.wrap=!state.wrap;render();}});
 const openLink=h('a',{class:'btn small ghost file-preview-open',target:'_blank',rel:'noopener noreferrer',hidden:true,title:_t('在新窗口打开网页（同样在沙箱里）')},_t('新窗口'));
 const downloadLink=spec.download?.href?h('a',{class:'btn small ghost file-preview-download',href:spec.download.href,download:spec.download.filename||`${name.replace(/\.md$/i,'')}.md`,title:spec.download.title||_t('下载 .md'),'aria-label':spec.download.ariaLabel||_t('下载 .md')},spec.download.label||_t('下载')):null;
 const copyMode=spec.copyMode||(pathText?'path':'content');
 const copyLabel=spec.copyLabel||(copyMode==='content'?_t('复制全文'):_t('复制路径'));
 const copyBtn=copyMode==='none'?null:h('button',{type:'button',class:'btn small ghost file-preview-copy',onclick:async()=>{
  const value=copyMode==='content'?(state.data?.text??''):pathText;
  try{
   if(typeof rtWriteClipboard==='function')await rtWriteClipboard(String(value));
   else await navigator.clipboard?.writeText(String(value));
   copyBtn.textContent=_t('已复制');
  }catch{copyBtn.textContent=_t('复制失败');}
  setTimeout(()=>{if(copyBtn.isConnected)copyBtn.textContent=copyLabel;},1500);
 }},copyLabel);
 let closed=false;
 const bridgeGroups=new Set(['dir-seg','screen-seg','vp-seg','theme-btn','marks-btn','cmp-btn']);
 let bridgeFrame=null,bridgeToken='',bridgeSection=null,bridgeView=null,previewMenuToggle=null,directionToggle=null,recentButton=null,compareTool=null,bridgeCompare=false,bridgeMarksApplied=false,bridgeCompareName=_t('上一版');
 let menuMain=null,menuSub=null,navRow=null,planSlot=null,infoLink=null,infoText=null;
 const preferenceKey='pi-agent:preview-marks:v1',recentKey='pi-agent:preview-recent:v2';
 const readPreference=key=>{try{return localStorage.getItem(key);}catch{return null;}};
 const writePreference=(key,value)=>{try{localStorage.setItem(key,value);}catch{}};
 // v1 里的「加入」多半来自胶囊默认推荐的误触，升级时不带过来；对比 / 标注照旧保留。
 const legacyRecent=readPreference('pi-agent:preview-recent:v1');
 let recentAction=readPreference(recentKey)||(legacyRecent&&legacyRecent!=='collect'?legacyRecent:'')||'compare';
 // 标注：只有平台接管了设计稿、稿件外壳支持标注、而且知道发给哪个会话时才出现。
 const annotTarget=spec.annotate||(immersive&&artifactSource?.sessionId?{sessionId:artifactSource.sessionId,path:pathText||artifactSource.path||''}:null);
 const annotStoreKey=annotTarget?`${annotTarget.sessionId}\n${annotTarget.path}`:'';
 let annotSupported=false,annotTool=null,annotState=null,annotUi=null,capsuleEl=null,inkProbe=null;
 const canAnnotate=()=>!!annotTarget&&annotSupported&&!!bridgeFrame;
 function refreshRecent(){
  if(!recentButton)return;
  // 胶囊里的「最近操作」：上次用过、现在可用的那个；否则按 对比 → 标注 取第一个可用的。
  // 「加入产物」一点就入库，只有用户自己用过才放上胶囊，不当默认推荐（误触后用户根本不知道加了东西）。
  const avail={compare:bridgeCompare,collect:canCollect,annotate:canAnnotate()};
  const action=avail[recentAction]?recentAction:['compare','annotate'].find(a=>avail[a]);
  if(annotTool)annotTool.hidden=!avail.annotate;
  recentButton.hidden=!action;
  if(!action)return;
  recentButton.dataset.action=action;
  if(action==='compare'){recentButton.textContent=_t('对比');recentButton.setAttribute('aria-label',_t("长按对比{bridgeCompareName}", { bridgeCompareName }));recentButton.disabled=false;}
  else if(action==='annotate'){recentButton.textContent=_t('标注');recentButton.setAttribute('aria-label',_t('标注问题，发给会话'));recentButton.disabled=false;}
  else{const main=control?.querySelector('.artifact-collect-main');recentButton.setAttribute('aria-label',main?.getAttribute('aria-label')||_t('加入产物'));recentButton.disabled=!!main?.disabled;recentButton.textContent=main?.classList.contains('is-added')?_t('移出'):_t('加入');}
 }
 function rememberAction(action){recentAction=action;writePreference(recentKey,action);refreshRecent();}
 function bindComparison(button){
  let active=false;
  const end=()=>{if(!active)return;active=false;sendPreviewCommand('cmp-btn',0,'end');};
  const start=()=>{if(!bridgeCompare)return;active=true;rememberAction('compare');sendPreviewCommand('cmp-btn',0,'start');};
  button.addEventListener('pointerdown',e=>{if(button===recentButton&&button.dataset.action!=='compare')return;if(e.button!==0)return;e.preventDefault();button.setPointerCapture(e.pointerId);start();});
  button.addEventListener('keydown',e=>{if(button===recentButton&&button.dataset.action!=='compare')return;if(e.key===' '||e.key==='Enter'){e.preventDefault();start();}});
  for(const type of ['pointerup','pointercancel','lostpointercapture','blur','keyup'])button.addEventListener(type,end);
  button.addEventListener('contextmenu',e=>e.preventDefault());
  window.addEventListener('blur',end);
  return ()=>{end();window.removeEventListener('blur',end);};
 }
 const comparisonDisposers=[];let collectObserver=null;

 function refreshNav(bridged){
  if(!navRow)return;
  const plan=planSlot.childElementCount>0;
  navRow.classList.toggle('has-plan',plan);
  infoLink.firstChild.textContent=plan?_t('详细说明与文件'):bridged?_t('说明与文件'):_t('文件与更多操作');
  infoLink.setAttribute('aria-label',bridged?_t('方案说明与文件信息'):_t('文件信息与更多操作'));
 }
 function showMenuView(view,focus=true){
  if(!menuMain)return;
  menuMain.hidden=view!=='main';menuSub.hidden=view!=='sub';
  if(focus)(view==='sub'?menuSub.querySelector('.file-preview-back'):infoLink)?.focus();
 }
 function resetPreviewBridge(){
  annotStop(false);annotSupported=false;
  bridgeFrame=null;bridgeToken='';bridgeSection?.remove();bridgeSection=null;bridgeView?.remove();bridgeView=null;
  planSlot?.replaceChildren();if(infoText){infoText.textContent='';infoText.hidden=true;}refreshNav(false);
  bridgeCompare=false;bridgeMarksApplied=false;bridgeCompareName=_t('上一版');if(directionToggle)directionToggle.hidden=true;if(compareTool)compareTool.hidden=true;refreshRecent();
 }
 function annotData(){
  let d=filePreviewAnnotations.get(annotStoreKey);
  if(!d){d={items:[],shots:new Map(),shotWant:new Map(),shotSeq:0,messageId:''};filePreviewAnnotations.set(annotStoreKey,d);}
  return d;
 }
 function sendAnnot(msg){bridgeFrame?.contentWindow?.postMessage({type:'pi-ui-preview-annotate',version:1,token:bridgeToken,...msg},'*');}
 function sendPins(){
  const d=annotData();
  sendAnnot({action:'pins',pins:d.items.map((it,i)=>({id:it.id,n:i+1,key:it.view.key,rect:it.target.rect,region:it.mode==='region'}))});
 }
 function requestShot(key){const d=annotData(),seq=++d.shotSeq;d.shotWant.set(key,seq);sendAnnot({action:'capture',key,seq});}
 function annotStatus(text,tone=''){if(!annotState)return;annotState.status=text;annotState.tone=tone;annotRender();}
 const touchLike=()=>window.matchMedia?.('(hover: none), (pointer: coarse)').matches;
 function annotStart(){
  if(!canAnnotate()||annotState)return;
  previewMenu?.hidePopover?.();
  annotState={tool:'pick',pending:null,listOpen:false,busy:false,status:'',tone:''};
  if(!annotUi)annotUi=buildAnnotUi();
  annotUi.input.value='';
  dialog.classList.add('is-annotating');
  if(capsuleEl)capsuleEl.hidden=true;
  panel.append(annotUi.root);
  sendAnnot({action:'start',tool:'pick'});sendPins();annotRender();
  annotUi.root.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
 }
 function annotStop(notify=true){
  if(!annotState)return;
  if(notify)sendAnnot({action:'stop'});
  annotState=null;annotUi?.root.remove();
  dialog.classList.remove('is-annotating');
  if(capsuleEl)capsuleEl.hidden=false;
  refreshRecent();
 }
 function annotSetTool(tool){if(!annotState||annotState.tool===tool)return;annotState.tool=tool;sendAnnot({action:'tool',tool});annotRender();}
 function annotCancelPick(){if(!annotState?.pending)return;annotState.pending=null;sendAnnot({action:'cancel'});annotRender();}
 function annotAdd(){
  const p=annotState?.pending;if(!p||annotState.busy)return;
  const d=annotData(),views=new Set(d.items.map(it=>it.view.key));
  if(!views.has(p.view.key)&&views.size>=FILE_PREVIEW_ANNOT_VIEWS){annotStatus(_t("一次最多标 {FILE_PREVIEW_ANNOT_VIEWS} 个画面，先发送这些再接着标", { FILE_PREVIEW_ANNOT_VIEWS }),'warn');return;}
  d.items.push({id:p.id,mode:p.mode,view:p.view,target:p.target,comment:annotUi.input.value.trim().slice(0,2000)});
  d.messageId='';annotUi.input.value='';annotState.pending=null;annotState.status='';
  sendPins();requestShot(p.view.key);annotRender();
 }
 function annotRemove(id){
  const d=annotData(),gone=d.items.find(it=>it.id===id);if(!gone||annotState?.busy)return;
  d.items=d.items.filter(it=>it!==gone);d.messageId='';
  if(!d.items.some(it=>it.view.key===gone.view.key)){d.shots.delete(gone.view.key);d.shotWant.delete(gone.view.key);}
  sendPins();annotRender();
 }
 async function annotWaitShots(d){
  for(let waited=0;waited<8000&&[...d.shotWant.keys()].some(k=>d.items.some(it=>it.view.key===k));waited+=100)await new Promise(r=>setTimeout(r,100));
 }
 async function annotSend(){
  const d=annotData();
  if(!annotState||annotState.busy||!d.items.length)return;
  annotState.busy=true;annotStatus(_t('正在准备截图…'));
  const sid=annotTarget.sessionId;let draftKey='';
  try{
   await annotWaitShots(d);
   const groups=[];
   d.items.forEach((item,i)=>{let g=groups.find(x=>x.key===item.view.key);if(!g)groups.push(g={key:item.view.key,view:item.view,items:[],image:0});g.items.push({item,n:i+1});});
   const files=[];
   for(const g of groups){
    const shot=d.shots.get(g.key);if(!shot)continue;
    try{files.push(await filePreviewAnnotCompose(shot,g.items,inkProbe));g.image=files.length;}catch{/* 这一画面只发文字定位 */}
   }
   let attachmentIds=[];
   if(files.length&&typeof rtAddImages==='function'){
    annotStatus(_t('正在上传截图…'));
    draftKey=`annotate:${sid}:${filePreviewAnnotUid()}`;
    await rtAddImages(draftKey,files);
    const images=rtImageDraft(draftKey).images,bad=images.find(i=>i.state!=='ready');
    if(bad)throw new Error(_t("截图上传失败：{v1}", { v1: bad.error||_t('请重试') }));
    attachmentIds=images.map(i=>i.attachmentId);
   }else groups.forEach(g=>{g.image=0;});
   annotStatus(_t('正在发送…'));
   const total=d.items.length,prompt=filePreviewAnnotPrompt(groups,annotTarget.path,total);
   d.messageId||=filePreviewAnnotUid();
   // 走会话的发送排队：会话空闲立刻发出，正在跑就排在本轮后面。
   const r=await api(`/api/runtime-sessions/${encodeURIComponent(sid)}/outbox`,{method:'POST',body:JSON.stringify({messageId:d.messageId,prompt,attachmentIds})});
   const session=r?.session;
   try{if(typeof rtOutboxApply==='function'&&session)rtOutboxApply(sid,session);}catch{}
   d.items=[];d.shots.clear();d.shotWant.clear();d.messageId='';
   if(annotState)annotState.pending=null;
   sendPins();
   const busy=['creating','running','waiting-input','stopping'].includes(session?.status);
   annotStatus(session?.outboxPaused?_t("{total} 处标注已加入排队；队列暂停中，回会话点「继续发送」", { total }):busy?_t("{total} 处标注已排队，本轮结束后发出", { total }):_t("已发送 {total} 处标注", { total }),'ok');
  }catch(e){annotStatus(_t("没发出去：{v1}", { v1: e?.message||_t('请重试') }),'error');}
  finally{
   if(draftKey&&typeof rtClearImageDraft==='function')rtClearImageDraft(draftKey);
   if(annotState){annotState.busy=false;annotRender();}
  }
 }
 function buildAnnotUi(){
  const seg=h('div',{class:'file-preview-seg',role:'group','aria-label':_t('标注方式')},
   h('button',{type:'button','data-tool':'pick',onclick:()=>annotSetTool('pick')},_t('点选')),
   h('button',{type:'button','data-tool':'region',onclick:()=>annotSetTool('region')},_t('框选')));
  const listToggle=h('button',{type:'button',class:'btn small ghost file-preview-annot-list-toggle','aria-expanded':'false',onclick:()=>{if(!annotState)return;annotState.listOpen=!annotState.listOpen;annotRender();}});
  const send=h('button',{type:'button',class:'btn small primary file-preview-annot-send',onclick:()=>void annotSend()});
  const exit=h('button',{type:'button',class:'btn small ghost','aria-label':_t('退出标注'),onclick:()=>annotStop()},_t('退出'));
  const hint=h('p',{class:'file-preview-annot-hint'});
  const status=h('p',{class:'file-preview-annot-status',role:'status','aria-live':'polite'});
  const target=h('p',{class:'file-preview-annot-target'});
  const bigger=h('button',{type:'button',class:'btn small',onclick:()=>sendAnnot({action:'adjust',delta:1})},_t('选大一点'));
  const smaller=h('button',{type:'button',class:'btn small',onclick:()=>sendAnnot({action:'adjust',delta:-1})},_t('选小一点'));
  const levels=h('div',{class:'file-preview-annot-levels',role:'group','aria-label':_t('调整选中范围')},bigger,smaller);
  const input=h('textarea',{class:'file-preview-annot-note',rows:'1',maxlength:'2000',placeholder:_t('这里有什么问题？'),'aria-label':_t('标注备注'),enterkeyhint:'done',onkeydown:e=>{
   if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();annotAdd();}
  }});
  const add=h('button',{type:'button',class:'btn small primary',onclick:annotAdd},_t('添加'));
  const cancel=h('button',{type:'button',class:'btn small ghost',onclick:annotCancelPick},_t('取消'));
  const pick=h('div',{class:'file-preview-annot-pick'},h('div',{class:'file-preview-annot-pick-head'},target,levels),h('div',{class:'file-preview-annot-input'},input,add,cancel));
  const list=h('ol',{class:'file-preview-annot-list','aria-label':_t('已标注')});
  inkProbe=h('span',{class:'file-preview-annot-ink','aria-hidden':'true'});
  const root=h('section',{class:'file-preview-annot','aria-label':_t('标注')},
   h('div',{class:'file-preview-annot-head'},seg,listToggle,h('span',{class:'file-preview-annot-spacer'}),send,exit),
   hint,pick,list,status,inkProbe);
  return {root,seg,listToggle,send,hint,status,target,bigger,smaller,levels,input,pick,list};
 }
 function annotRender(){
  if(!annotState||!annotUi)return;
  const u=annotUi,st=annotState,d=annotData(),n=d.items.length,p=st.pending;
  for(const b of u.seg.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.tool===st.tool));
  u.listToggle.hidden=!n;u.listToggle.textContent=_t("清单 {n}", { n });u.listToggle.setAttribute('aria-expanded',String(st.listOpen&&n>0));
  u.send.textContent=st.busy?_t('发送中…'):n?_t("发送 {n} 条", { n }):_t('发送');u.send.disabled=st.busy||!n;
  u.hint.hidden=!!p;
  u.hint.textContent=st.tool==='region'?_t('在稿件上拖动，框出有问题的一块区域')
   :touchLike()?_t('轻点选中元素；长按后拖动可以精确对准；要圈一块区域切到「框选」')
   :_t('鼠标移到元素上会描边，单击选中；按住拖动可以框出一块区域；↑ ↓ 调整范围');
  u.pick.hidden=!p;
  if(p){
   u.target.textContent=filePreviewAnnotLabel(p);
   u.levels.hidden=p.mode!=='element'||p.levels<2;
   u.bigger.disabled=p.level>=p.levels-1;u.bigger.textContent=p.outer?_t("选大一点（{outer}）", { outer: p.outer }):_t('选大一点');
   u.smaller.disabled=p.level<=0;
  }
  u.list.hidden=!(st.listOpen&&n);
  if(st.listOpen&&n)u.list.replaceChildren(...d.items.map((it,i)=>h('li',{class:'file-preview-annot-item'},
   h('span',{class:'file-preview-annot-num'},String(i+1)),
   h('span',{class:'file-preview-annot-item-text',title:`${filePreviewAnnotLabel(it)} · ${it.comment}`},h('strong',{},filePreviewAnnotLabel(it)),it.comment?` ${it.comment}`:''),
   h('button',{type:'button',class:'btn small ghost','aria-label':_t("删除第 {v1} 条标注", { v1: i+1 }),disabled:st.busy,onclick:()=>annotRemove(it.id)},_t('删除')))));
  u.status.hidden=!st.status;u.status.textContent=st.status;u.status.dataset.tone=st.tone||'';
 }
 function receiveAnnotation(event){
  const m=event.data;
  if(closed||!bridgeFrame||event.source!==bridgeFrame.contentWindow||!m||m.type!=='pi-ui-preview-annotation'||m.version!==1||m.token!==bridgeToken)return;
  if(m.event==='shot'){
   const d=annotData();
   if(typeof m.key!=='string'||d.shotWant.get(m.key)!==m.seq)return;
   d.shotWant.delete(m.key);
   if(m.ok===true&&m.blob instanceof Blob&&/^image\/(png|webp|jpeg)$/.test(m.blob.type)&&m.blob.size<=FILE_PREVIEW_ANNOT_SHOT_BYTES&&[m.width,m.height].every(v=>Number.isFinite(v)&&v>0))
    d.shots.set(m.key,{blob:m.blob,width:m.width,height:m.height,viewportHeight:Number.isFinite(m.viewportHeight)&&m.viewportHeight>0?m.viewportHeight:m.height});
   return;
  }
  if(!annotState)return;
  if(m.event==='cancel'){annotState.pending=null;annotRender();return;}
  if(m.event==='pick'){
   const pick=filePreviewAnnotPick(m.pick);if(!pick)return;
   annotState.pending=pick;annotState.status='';annotRender();
   // 电脑上选中就能直接打字；手机先不弹键盘，留着调范围
   if(!touchLike())annotUi.input.focus({preventScroll:true});
  }
 }
 function sendPreviewCommand(group,index,action='click'){
  bridgeFrame?.contentWindow?.postMessage({type:'pi-ui-preview-command',version:1,token:bridgeToken,group,index,action},'*');
 }
 function receivePreviewState(event){
  const m=event.data;
  // opaque 沙箱的 origin 都是 null，必须按当前窗口引用和本次加载 token 校验。
  if(closed||!bridgeFrame||event.source!==bridgeFrame.contentWindow||!m||m.type!=='pi-ui-preview-state'||m.version!==1||m.token!==bridgeToken)return;
  if(!['hifi','sketch'].includes(m.fidelity)||typeof m.direction!=='string'||m.direction.length>80||typeof m.info!=='string'||m.info.length>50000||!Array.isArray(m.groups)||m.groups.length>6)return;
  if(m.annotate!==undefined&&typeof m.annotate!=='boolean')return;
  if(!m.groups.every(g=>g&&bridgeGroups.has(g.id)&&typeof g.label==='string'&&g.label.length<80&&Array.isArray(g.options)&&g.options.length<=50&&g.options.every(o=>o&&Number.isInteger(o.index)&&o.index>=0&&o.index<50&&typeof o.label==='string'&&o.label.length<=500&&(o.pressed===null||typeof o.pressed==='boolean'))))return;
  // 展开菜单按「看哪个 → 怎么看 → 做什么」分组；控件状态只来自已校验的子页面快照。
  const focusKey=document.activeElement?.dataset?.previewControl;
  const group=id=>m.groups.find(g=>g.id===id);
  const dir=group('dir-seg'),screens=group('screen-seg'),vp=group('vp-seg'),theme=group('theme-btn'),marks=group('marks-btn');
  // 电脑上连着切方案 / 页面，菜单不收，靠点外面、点稿件或 Esc 收起；手机和触屏点完就收，把画面让出来。
  const pick=(id,index)=>{
   // 只响应宿主菜单里的主动选择。子页面发来的状态消息不能替用户选稿或提交确认。
   if(id==='dir-seg'&&m.fidelity==='hifi'&&annotTarget){
    const run=/(?:^|\/)\.ui-refinement-runs\/(ui-\d{8}-\d{4}-[a-z0-9]{4})\/preview\.html$/.exec(annotTarget.path);
    const selected=dir?.options.find(o=>o.index===index)?.label.split('·')[0].trim();
    if(run&&selected)window.rtPickDesignDirection?.(annotTarget.sessionId,run[1],selected);
   }
   sendPreviewCommand(id,index);if(filePreviewFinePointer())return;previewMenu.hidePopover?.();previewMenuToggle.focus();
  };
  planSlot.replaceChildren();
  // 方案：字母分段 + 一张只讲选中方案的卡（标题 + 副标题），不同时展开所有方案；详细要点在第三层。
  if(dir&&dir.options.length>=1){
   const chosen=dir.options.find(o=>o.pressed===true)||dir.options[0],recommended=/\s推荐$/.test(chosen.label),name=chosen.label.replace(/\s*推荐$/,'');
   const title=name.split('·').slice(1).join('·').trim()||name,hint=typeof chosen.hint==='string'?chosen.hint.slice(0,200):'';
   planSlot.append(
    h('div',{class:'file-preview-seg file-preview-plan-seg',role:'group','aria-label':_t('方案')},dir.options.map(o=>{
     const full=o.label.replace(/\s*推荐$/,'');
     return h('button',{type:'button','aria-pressed':String(o.pressed===true),'aria-label':full,'data-preview-control':`dir-seg:${o.index}`,onclick:()=>pick('dir-seg',o.index)},full.split('·')[0].trim().slice(0,4));
    })),
    h('div',{class:'file-preview-plan-card'},h('strong',{},title,recommended?h('span',{class:'file-preview-plan-rec'},_t('推荐')):null),hint?h('small',{},hint):null));
  }
  refreshNav(true);
  if(!bridgeSection){bridgeSection=h('div',{'data-preview-bridge':'',role:'group','aria-label':_t('页面'),class:'file-preview-pages'});navRow.after(bridgeSection);}
  bridgeSection.hidden=!(screens&&screens.options.length>1);
  bridgeSection.replaceChildren(...(screens?.options||[]).map(o=>h('button',{type:'button',class:'file-preview-page','aria-current':o.pressed===true?'true':null,'data-preview-control':`screen-seg:${o.index}`,onclick:()=>pick('screen-seg',o.index)},filePreviewGlyph('check'),h('span',{},o.label))));
  // 设备 / 主题 / 标记：同一条轨道，显示当前值，点按即切换且菜单不收起。
  const views=[];
  if(vp&&vp.options.length>1){
   const current=vp.options.find(o=>o.pressed===true)||vp.options[0],next=vp.options[(vp.options.indexOf(current)+1)%vp.options.length];
   const label=current.label==='电脑'?'PC':current.label;
   views.push(h('button',{type:'button','data-preview-control':'vp-seg',onclick:()=>sendPreviewCommand('vp-seg',next.index)},filePreviewGlyph(label==='手机'?'phone':label==='平板'?'tablet':'pc'),label));
  }
  if(theme?.options.length){
   // 子页面按钮文字是「切到哪个」，当前主题是它的反面。
   const dark=theme.options[0].pressed===null?theme.options[0].label==='浅色':theme.options[0].pressed;
   views.push(h('button',{type:'button','data-preview-control':'theme-btn',onclick:()=>sendPreviewCommand('theme-btn',theme.options[0].index)},filePreviewGlyph(dark?'moon':'sun'),dark?_t('深色'):_t('浅色')));
  }
  if(marks?.options.length){
   const on=marks.options[0].pressed===true;
   views.push(h('button',{type:'button','data-preview-control':'marks-btn',onclick:()=>{writePreference(preferenceKey,String(!on));sendPreviewCommand('marks-btn',marks.options[0].index);}},filePreviewGlyph(on?'mark':'markOff'),on?_t('标记开'):_t('标记关')));
  }
  if(!bridgeView){bridgeView=h('div',{class:'file-preview-view'},h('div',{class:'file-preview-view-bar',role:'group','aria-label':_t('预览视图，点按切换')}));bridgeSection.after(bridgeView);}
  bridgeView.hidden=!views.length;bridgeView.firstChild.replaceChildren(...views);
  const current=dir?.options.find(o=>o.pressed===true);
  const lines=Array.isArray(m.infoLines)?m.infoLines.filter(x=>typeof x==='string').slice(0,30).map(x=>x.slice(0,400)):[];
  infoText.replaceChildren(h('strong',{},current?_t("方案 {v1}", { v1: current.label.replace(/\s*推荐$/,'') }):m.direction),lines.length?h('ul',{class:'file-preview-info-list'},lines.map(x=>h('li',{},x))):m.info?h('span',{},m.info):'');infoText.hidden=false;
  if(focusKey)Array.from(menuMain.querySelectorAll('button')).find(b=>b.dataset.previewControl===focusKey)?.focus();
  const summary=`${m.direction} · ${m.fidelity==='hifi'?_t('高保真'):_t('低保真')}`;
  directionToggle.hidden=false;
  const number=h('span',{class:'file-preview-direction-number'},m.direction.replace(/^方案\s*/,''));
  directionToggle.replaceChildren(h('span',{class:'file-preview-plan-anchor'},number,h('span',{class:'file-preview-fidelity','data-fidelity':m.fidelity},m.fidelity==='hifi'?_t('高保'):_t('低保'))));
  directionToggle.setAttribute('aria-label',_t("{summary}，切换方案", { summary }));
  const cmp=m.groups.find(g=>g.id==='cmp-btn'&&g.options.length);
  bridgeCompare=!!cmp;bridgeCompareName=cmp&&/线上现状/.test(cmp.options[0].label)?_t('线上现状'):_t('上一版');
  if(compareTool)compareTool.setAttribute('aria-label',_t("长按对比{bridgeCompareName}", { bridgeCompareName }));
  annotSupported=m.annotate===true;
  compareTool.hidden=!bridgeCompare;refreshRecent();
  // 确认接管后同步本机配置；沙箱没有存储权限，偏好由宿主保存。
  bridgeFrame.contentWindow.postMessage({type:'pi-ui-preview-ack',version:1,token:bridgeToken},'*');
  if(!bridgeMarksApplied){
   bridgeMarksApplied=true;
   const saved=readPreference(preferenceKey),marks=m.groups.find(g=>g.id==='marks-btn')?.options[0];
   if(marks&&['true','false'].includes(saved)&&marks.pressed!==(saved==='true'))sendPreviewCommand('marks-btn',marks.index);
  }
 }
 function dismissToolsOnFrameFocus(){
  // 沙箱 iframe 内点击不冒泡到控制台，焦点进入画布时收起外层工具。
  if(immersive&&document.activeElement?.matches('iframe.file-preview-html'))previewMenu?.hidePopover?.();
 }
 const close=(restoreFocus=true,reason='user')=>{
  if(closed)return;closed=true;office?.dispose();
  if(generation===filePreviewGeneration)filePreviewGeneration++;
  try{dialog.close();}catch{}
  disposeFloatingTools?.();collectObserver?.disconnect();comparisonDisposers.forEach(dispose=>dispose());
  window.removeEventListener('message',receivePreviewState);
  window.removeEventListener('message',receiveAnnotation);
  window.removeEventListener('blur',dismissToolsOnFrameFocus);
  dialog.remove();
  if(filePreviewClose===close)filePreviewClose=null;
  spec.onClose?.(reason);
  if(restoreFocus&&origin?.isConnected)origin.focus();
 };
 // 头部两行：文件名 + 操作按钮；路径/副标题 + 大小/修改时间（手机全屏时尽量少占高度）
 const pathEl=h('p',{class:'file-preview-path',title:pathText||spec.subtitle||name},h('bdi',{},pathText||spec.subtitle||''));
 const head=h('header',{class:'file-preview-head'},
  h('div',{class:'file-preview-title'},h('span',{class:'file-preview-icon','data-file-type':type},fileIcon(type)),h('strong',{title:name},name)),
  h('div',{class:'file-preview-tools'},viewBtn,wrapBtn,openLink,downloadLink,copyBtn,h('button',{type:'button',class:'btn small ghost file-preview-close','aria-label':_t('关闭'),onclick:()=>close(true,'close-button')},_t('关闭'))),
  pathEl,meta);
 const panel=h('div',{class:'file-preview-panel'},head,body);
 let mediaNode=null,office=null;
 const control=canCollect&&typeof window.piArtifactCollect?.control==='function'?window.piArtifactCollect.control({
  kind:artifactKind,title:name,source:artifactSource,variant:'light',
  ...(artifactKind==='image'?{capture:()=>window.piArtifactCollect.captureImageElement(mediaNode)}:{}),
  ...(artifactKind==='document'?{excerpt:()=>state.data?.mode==='text'?state.data.text:''}:{}),
  actions:fromArtifact?[{label:_t('回到会话'),onClick:()=>{close(false,'return-to-session');void window.piArtifactCollect.returnToSession(artifactSource);}}]:[],
  onDone:(data,item)=>{if(immersive)noticeCollect(data,item);},
 }):null;
 /* 全屏稿件里产物控件收在菜单深处，加入 / 移出后画面几乎没变化：用统一通知条明确告诉用户，并给撤销。 */
 function noticeCollect(data,item){
  const notice=globalThis.piNotice;if(!notice||!control)return;
  const main=()=>control.querySelector('.artifact-collect-main');
  if(item&&Array.isArray(data?.tags)){
   const names=data.tags.map(tag=>tag.secondary||tag.primary).filter(Boolean);
   notice.show({key:'file-preview-collect',tone:'success',scene:'action',text:_t('已加入产物'),note:names.length?_t("分类：{v1}", { v1: names.join('、') }):'',action:{label:_t('撤销'),run:()=>{const b=main();if(b?.classList.contains('is-added'))b.click();}}});
  }else if(!item){
   notice.show({key:'file-preview-collect',tone:'success',scene:'action',text:_t('已移出产物'),action:{label:_t('撤销'),run:()=>{control.querySelector('.artifact-collect-undo-btn')?.click();}}});
  }
 }
 const dialog=h('dialog',{
  class:`file-preview-dialog${spec.dialogClass?` ${spec.dialogClass}`:''}`,
  closedby:'any',
  'aria-label':spec.ariaLabel||_t('文件预览'),
  'data-markdown':markdown?'true':null,
  'data-html':html?'true':null,
  ...(spec.sourceKind?{'data-preview-source':spec.sourceKind}:{}),
  ...(spec.noOverlayHistory?{'data-no-overlay-history':''}:{})
 },panel);
 if(typeof spec.subbar==='function'){
  const sub=spec.subbar({dialog,body,panel,getState:()=>state,getContentRoot:()=>state.contentRoot,render:()=>render(),close});
  if(sub)head.after(sub);
 }
 if(control){
  dialog.classList.add('has-artifact-footer');panel.append(control);
  if(fromArtifact){
   const tools=h('div',{class:'artifact-preview-tools'},viewBtn,wrapBtn,openLink,downloadLink,copyBtn);
   control.append(tools);
  }
 }
 if(immersive){
  // 文件信息与产物操作是低频工具，不再挤占 HTML 稿件的上下空间。
  dialog.classList.add('is-immersive');
  const menuId=`file-preview-menu-${generation}`;
  compareTool=h('button',{type:'button',class:'file-preview-compare',hidden:true,'aria-label':_t('长按对比上一版')},filePreviewGlyph('compare'),_t('长按对比'));
  comparisonDisposers.push(bindComparison(compareTool));
  const collectTool=canCollect?h('button',{type:'button',class:'file-preview-collect',onclick:()=>{previewMenu.hidePopover?.();control.querySelector('.artifact-collect-main')?.click();}},filePreviewGlyph('add'),h('span',{},_t('加入产物'))):null;
  annotTool=annotTarget?h('button',{type:'button',class:'file-preview-annotate',hidden:true,'aria-label':_t('标注问题，发给会话'),onclick:()=>{rememberAction('annotate');annotStart();}},filePreviewGlyph('annotate'),_t('标注')):null;
  // 一级：方案 + 说明入口、页面；二级视图轨道；最底一行操作紧挨胶囊。说明与文件信息在菜单内下一级。
  planSlot=h('div',{class:'file-preview-plan'});
  infoLink=h('button',{type:'button',class:'file-preview-info-link',onclick:()=>showMenuView('sub')},h('span',{},_t('文件与更多操作')),filePreviewGlyph('chevron'));
  navRow=h('div',{class:'file-preview-nav'},planSlot,infoLink);
  menuMain=h('div',{class:'file-preview-menu-main'},navRow,
   h('div',{class:'file-preview-actions',role:'group','aria-label':_t('预览操作')},compareTool,collectTool,annotTool,h('button',{type:'button',class:'file-preview-menu-close','aria-label':_t('关闭预览'),onclick:()=>close(true,'close-button')},filePreviewGlyph('close'),_t('关闭'))));
  infoText=h('div',{class:'file-preview-info-text',hidden:true});
  const back=h('button',{type:'button',class:'file-preview-back',onclick:()=>showMenuView('main')},filePreviewGlyph('back'),_t('返回'));
  menuSub=h('div',{class:'file-preview-menu-sub',hidden:true},h('div',{class:'file-preview-sub-head'},back,h('strong',{},_t('说明与文件'))),infoText,head,control);
  previewMenu=h('section',{id:menuId,class:'file-preview-menu',popover:'auto','aria-label':_t('预览菜单')},menuMain,menuSub);
  previewMenu.addEventListener('toggle',e=>{if(e.newState==='closed')showMenuView('main',false);});
  refreshNav(false);
  const menuBtn=previewMenuToggle=h('button',{type:'button',class:'file-preview-menu-toggle','aria-label':_t('文件信息与操作'),popovertarget:menuId},filePreviewGlyph('more'));
  directionToggle=h('button',{type:'button',class:'file-preview-direction',hidden:true,popovertarget:menuId});
  recentButton=h('button',{type:'button',class:'file-preview-recent',hidden:true,onclick:()=>{if(recentButton.dataset.action==='collect'){previewMenu.hidePopover?.();control?.querySelector('.artifact-collect-main')?.click();}else if(recentButton.dataset.action==='annotate')annotStart();}});
  comparisonDisposers.push(bindComparison(recentButton));
  control?.addEventListener('click',e=>{if(e.target.closest('.artifact-collect-main'))rememberAction('collect');});
  const collectMain=control?.querySelector('.artifact-collect-main');
  // 已加入时直接写动作「移出产物」，不写状态「已加入」：状态词看不出还能点。
  if(collectMain){collectObserver=new MutationObserver(()=>{refreshRecent();const added=collectMain.classList.contains('is-added');collectTool.disabled=collectMain.disabled;collectTool.firstChild.replaceWith(filePreviewGlyph(added?'remove':'add'));collectTool.lastChild.textContent=added?_t('移出产物'):collectMain.classList.contains('is-busy')?_t('打标中'):collectMain.classList.contains('is-error')?_t('重试'):_t('加入产物');collectTool.setAttribute('aria-label',added?_t('移出产物'):collectMain.getAttribute('aria-label')||_t('加入产物'));});collectObserver.observe(collectMain,{attributes:true,childList:true,subtree:true});}
  refreshRecent();
  frameLoading=h('span',{class:'file-preview-loading',role:'status'},h('span',{class:'rt-spinner','aria-hidden':'true'}),_t('加载中'));
  // 电脑上没有系统返回，关闭常驻在胶囊最右边；手机靠系统返回或菜单里的关闭（显隐由样式按指针类型切换）。
  const capsuleClose=h('button',{type:'button',class:'file-preview-capsule-close','aria-label':_t('关闭预览'),title:_t('关闭'),onclick:()=>close(true,'close-button')},filePreviewGlyph('close'));
  const capsule=capsuleEl=h('div',{class:'file-preview-capsule',role:'group','aria-label':_t('预览操作区'),'aria-busy':'true'},frameLoading,directionToggle,recentButton,menuBtn,capsuleClose);
  panel.append(capsule,previewMenu);
  // showModal 后取得真实尺寸；界面内容加载和视图切换不会重建这个操作区。
  initializeFloatingTools=()=>filePreviewMoveTools(capsule,menuBtn,previewMenu,panel);
  window.addEventListener('blur',dismissToolsOnFrameFocus);
  window.addEventListener('message',receivePreviewState);
  if(annotTarget)window.addEventListener('message',receiveAnnotation);
  // 关闭工具面板不关闭预览。旧浏览器没有 Popover 时，用同一 DOM 保留展开入口。
  if(!('popover' in HTMLElement.prototype)){
   previewMenu.hidden=true;
   menuBtn.setAttribute('aria-expanded','false');
   directionToggle.onclick=menuBtn.onclick=()=>{previewMenu.hidden=!previewMenu.hidden;menuBtn.setAttribute('aria-expanded',String(!previewMenu.hidden));};
   previewMenu.hidePopover=()=>{previewMenu.hidden=true;menuBtn.setAttribute('aria-expanded','false');menuBtn.focus();};
  }
 }
 dialog.addEventListener('cancel',e=>{e.preventDefault();
  // 标注中按 Esc：先撤掉正在选的，再按一次退出标注；不直接关掉预览。
  if(annotState){if(annotState.pending)annotCancelPick();else annotStop();return;}
  if(previewMenu&&!previewMenu.hidden&&!('popover' in HTMLElement.prototype)){previewMenu.hidePopover();return;}close(true,'cancel');});
 // 点浮层外的遮罩关闭交给 closedby（走上面的 cancel；老版本 Safari 由 overlay-history.js 兜底）
 filePreviewSwipe(head,panel,()=>close(true,'swipe'));
 document.body.append(dialog);dialog.showModal();disposeFloatingTools=initializeFloatingTools?.();filePreviewClose=close;
 function render(){
  const data=state.data;if(!data||data.mode!=='text')return;
  const rendered=(markdown||html)&&state.view==='rendered';
  resetPreviewBridge();
  viewBtn.hidden=!markdown&&!html;viewBtn.textContent=html?(rendered?_t('看源码'):_t('看网页')):(rendered?_t('看原文'):_t('看排版'));
  openLink.hidden=!(html&&rendered);
  wrapBtn.hidden=rendered;wrapBtn.textContent=state.wrap?_t('不换行'):_t('自动换行');
  dialog.toggleAttribute('data-rendered',rendered);
  const notice=data.truncated?h('p',{class:'file-preview-notice'},_t('文件较大，仅显示前 1 MB')):null;
  if(rendered&&html&&spec.htmlUrl){
   // 网页放进沙箱 iframe：服务端同时下发 sandbox CSP，页面不同源、不能联网、拿不到控制台的登录状态
   openLink.href=spec.htmlUrl;
   const frame=h('iframe',{class:'file-preview-html',src:spec.htmlUrl,title:_t("网页预览：{name}", { name }),sandbox:'allow-scripts',referrerpolicy:'no-referrer'});
   if(immersive&&/<meta\b[^>]*\bname=["']pi-ui-preview["']/i.test(data.text)){
    bridgeFrame=frame;bridgeToken=Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16)).join('-');
    frame.addEventListener('load',()=>{if(bridgeFrame===frame)frame.contentWindow?.postMessage({type:'pi-ui-preview-host',version:1,token:bridgeToken},'*');});
   }
   setFrameLoading(true);
   frame.addEventListener('load',()=>{if(state.contentRoot===frame)setFrameLoading(false);},{once:true});
   state.contentRoot=frame;
   body.replaceChildren(frame);
  }else if(rendered){
   setFrameLoading(false);
   const dir=pathText.includes('/')?pathText.slice(0,pathText.lastIndexOf('/'))||'/':'';
   const mdCtx={...(spec.markdownContext||{}),...(dir?{baseDir:dir}:{}),foldCode:false,docThumbs:false,document:true};
   const doc=typeof rtMarkdown==='function'?rtMarkdown(data.text,mdCtx):h('div',{class:'rt-md'},data.text);
   doc.classList.add('file-preview-doc');
   state.contentRoot=doc;
   body.replaceChildren(notice||'',doc);body.scrollTop=0;
  }else{
   setFrameLoading(false);
   const code=filePreviewLines(data.text,line,state.wrap);
   state.contentRoot=code;
   body.replaceChildren(notice||'',code);
   requestAnimationFrame(()=>code.querySelector('.active')?.scrollIntoView({block:'center'}));
  }
  spec.onRender?.({view:state.view,rendered,contentRoot:state.contentRoot,data,body,dialog});
 }
 async function load(){
  try{
   const data=typeof spec.initialText==='string'
    ?{mode:'text',name,text:spec.initialText,size:spec.size,modifiedAt:spec.modifiedAt,metaText:spec.initialMeta}
    :await spec.load();
   if(generation!==filePreviewGeneration||closed)return;
   state.data=data;
   if(data.mode!=='text')setFrameLoading(false);
   const info=data.metaText||[filePreviewSize(data.size),data.modifiedAt?_t("修改于 {v1}", { v1: filePreviewTime(data.modifiedAt) }):''].filter(Boolean).join(' · ');
   meta.textContent=info||spec.initialMeta||_t('当前内容');
   body.replaceChildren();
   if(data.mode==='text')render();
   else if(data.mode==='office'&&spec.mediaUrlFor){
    office=officeReader(dialog,head,body,spec.mediaUrlFor(data).url,name,copyBtn);
    await office.read();
   }
   else if(['image','pdf','audio','video'].includes(data.mode)&&spec.mediaUrlFor){
    const {url,mediaUrl}=spec.mediaUrlFor(data);
    const node=data.mode==='image'?h('img',{src:url,alt:data.name||name}):data.mode==='pdf'?h('iframe',{src:url,title:data.name||name,class:'file-preview-pdf'}):data.mode==='video'?h('video',{src:mediaUrl,controls:true,preload:'none',playsinline:''}):h(data.mode,{src:url,controls:true,preload:'metadata'});
    mediaNode=node;
    node.addEventListener('error',()=>body.replaceChildren(h('p',{role:'alert',class:'file-preview-empty'},_t('浏览器不支持此格式预览'))));body.append(h('div',{class:'file-preview-media'},node));
   }else body.append(h('div',{class:'file-preview-empty'},h('p',{},_t('暂不支持此格式预览')),h('p',{class:'muted'},`${data.name||name} · ${data.type||''} · ${filePreviewSize(data.size)}`)));
  }catch(e){
   if(generation!==filePreviewGeneration||closed)return;
   setFrameLoading(false);
   body.replaceChildren(h('div',{class:'file-preview-empty'},h('p',{role:'alert',class:'field-error'},e?.message||_t('读取失败')),h('button',{type:'button',class:'btn small',onclick:()=>{body.replaceChildren(h('p',{role:'status',class:'muted'},_t('正在读取…')));setFrameLoading(true);void load();}},_t('重试'))));
  }
 }
 await load();
 return {dialog,close,render,body};
}
/** 独立 Markdown 文档入口（待办文档附件、设计规范等）：走与 openFilePreview 完全一致的预览器 */
function openMarkdownPreview(spec,trigger){
 return openUnifiedPreview({
  ...spec,
  type:'text',
  markdown:true,
  html:false,
  markdownContext:{localFileChips:false,...(spec.markdownContext||{})}
 },trigger);
}
function closeFilePreview(restoreFocus=false,reason='programmatic'){
 filePreviewClose?.(restoreFocus,reason);
}
async function openFilePreview(ref,context,trigger){
 if(openImageReference(ref,context,trigger))return;
 const name=ref.path.split('/').pop(),type=fileType(ref.path),markdown=FILE_MARKDOWN.test(ref.path),html=FILE_HTML.test(ref.path);
 // 产物入口：文件预览从聊天打开时加入，从产物打开时编辑；回到会话只在从产物打开时出现（聊天里本来就在这里）。
 const fromArtifact=!!context?.artifactSource;
 const artifactSource=context?.artifactSource||fileArtifactSource(ref,context,trigger);
 const artifactKind=html||markdown?'document':type==='video'?'video':type==='image'?'image':null;
 const base=fileBase(context);
 const query=new URLSearchParams({path:ref.path,...(context?.memberId?{memberId:context.memberId}:{})});
 for(const hint of ref.hints||[])query.append('hint',hint);
 const contentUrl=base?`${base}/file-content?${query}`:'';
 return openUnifiedPreview({
  name,path:ref.path,type,markdown,html,line:ref.line,
  fromArtifact,artifactSource,artifactKind,
  sourceKind:fromArtifact?'artifact':'session',
  metaTitle:_t('显示文件当前内容，不是消息发出时的快照'),
  htmlUrl:contentUrl,
  markdownContext:context,
  mediaUrlFor:(data)=>({url:contentUrl,mediaUrl:data.mode==='video'?`${contentUrl}&size=preview`:contentUrl}),
  load:async()=>{
   if(!base)throw new Error(_t('无法定位文件所属会话或工作目录'));
   return api(`${base}/file-preview?${query}`);
  }
 },trigger);
}
