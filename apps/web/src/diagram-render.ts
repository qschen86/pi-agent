/**
 * 消息里的图表预览（Mermaid / PlantUML）的服务端部分。
 *
 * - Mermaid 在浏览器里渲染，但不放进控制台页面：页面 CSP 不允许内联样式，Mermaid 量文字、套样式都会失真。
 *   这里提供一个隔离的渲染页（sandbox、不同源、不能联网），前端用隐藏 iframe + postMessage 把源码送进去、
 *   把 SVG 字符串取回来，之后只当图片（blob:）显示，SVG 不会进入控制台页面的 DOM。
 * - PlantUML 用本机 Java 渲染（SANDBOX 安全档：禁止 !include 读本机文件和访问网络），结果按源码缓存。
 *   没装 Java / plantuml.jar 时接口返回 501，前端退回显示源码。
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";
import type { Context, Hono } from "hono";

export const DIAGRAM_SOURCE_MAX = 100_000;
const VENDOR_DIR = join(dirname(fileURLToPath(import.meta.url)), "../vendor");
const PLANTUML_TIMEOUT_MS = 20_000;
const PLANTUML_OUTPUT_MAX = 8 * 1024 * 1024;
const PLANTUML_CACHE_MAX = 100;
const PLANTUML_PARALLEL = 2;

export class DiagramError extends Error {
  constructor(message: string, public status: 400 | 413 | 422 | 501 | 503 | 504, public code: string) { super(message); }
}

export interface PlantUmlRenderer { render(source: string): Promise<string> }

/** 本机 Java / plantuml.jar 的位置：环境变量优先，其次常见安装位置。每次渲染前才查，装好后无需重启。 */
export function plantUmlTools(env: NodeJS.ProcessEnv = process.env, home = homedir()): { java: string; jar: string } | null {
  const jar = env["PI_PLANTUML_JAR"] || join(home, ".pi-agent-gui", "tools", "plantuml.jar");
  if (!existsSync(jar)) return null;
  const javaHome = env["JAVA_HOME"];
  const candidates = [
    env["PI_PLANTUML_JAVA"],
    javaHome ? join(javaHome, "bin", "java") : undefined,
    "/opt/homebrew/opt/openjdk/bin/java", "/opt/homebrew/opt/openjdk@21/bin/java", "/opt/homebrew/opt/openjdk@17/bin/java",
    "/usr/local/opt/openjdk/bin/java", "/usr/local/opt/openjdk@17/bin/java", "/usr/lib/jvm/default-java/bin/java"
  ];
  const java = candidates.find((path): path is string => !!path && existsSync(path));
  return java ? { java, jar } : null;
}

/** 补 @startuml / @enduml，并默认用内置的 smetana 布局（不依赖本机装了 Graphviz） */
export function preparePlantUmlSource(source: string): string {
  let text = source.replace(/\r\n?/g, "\n").trim();
  if (!/^\s*@start\w+/m.test(text)) text = `@startuml\n${text}\n@enduml`;
  if (!/^\s*!pragma\s+layout\b/m.test(text)) text = text.replace(/^(\s*@start\w+[^\n]*)/m, "$1\n!pragma layout smetana");
  return text;
}

export class LocalPlantUml implements PlantUmlRenderer {
  private readonly cache = new Map<string, string>();
  private readonly pending = new Map<string, Promise<string>>();
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(private readonly tools: () => { java: string; jar: string } | null = plantUmlTools) {}

  async render(source: string): Promise<string> {
    if (!source.trim()) throw new DiagramError("图表源码为空", 400, "DIAGRAM_INPUT");
    if (source.length > DIAGRAM_SOURCE_MAX) throw new DiagramError("图表源码过长", 413, "DIAGRAM_TOO_LARGE");
    const tools = this.tools();
    if (!tools) throw new DiagramError("服务器没有安装 PlantUML（需要 Java 和 plantuml.jar）", 501, "PLANTUML_UNAVAILABLE");
    const prepared = preparePlantUmlSource(source), key = createHash("sha256").update(prepared).digest("hex");
    const hit = this.cache.get(key);
    if (hit) { this.cache.delete(key); this.cache.set(key, hit); return hit; }
    const running = this.pending.get(key);
    if (running) return running;
    const job = this.slot(() => this.run(tools, prepared)).then(svg => {
      this.cache.set(key, svg);
      for (const old of this.cache.keys()) { if (this.cache.size <= PLANTUML_CACHE_MAX) break; this.cache.delete(old); }
      return svg;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, job);
    return job;
  }

  private async slot<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= PLANTUML_PARALLEL) await new Promise<void>(resolve => this.waiting.push(resolve));
    this.running++;
    try { return await work(); } finally { this.running--; this.waiting.shift()?.(); }
  }

  private run(tools: { java: string; jar: string }, source: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(tools.java, ["-Djava.awt.headless=true", "-Dfile.encoding=UTF-8", "-Xmx512m", "-jar", tools.jar, "-tsvg", "-pipe", "-charset", "UTF-8"], {
        // SANDBOX：!include 不能读本机文件，也不能访问网络
        env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", LANG: "en_US.UTF-8", PLANTUML_SECURITY_PROFILE: "SANDBOX" },
        stdio: ["pipe", "pipe", "pipe"]
      });
      const chunks: Buffer[] = [];
      let size = 0, settled = false;
      const finish = (error: Error | null, svg = "") => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(svg); };
      const timer = setTimeout(() => { child.kill("SIGKILL"); finish(new DiagramError("PlantUML 渲染超时", 504, "DIAGRAM_TIMEOUT")); }, PLANTUML_TIMEOUT_MS);
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > PLANTUML_OUTPUT_MAX) { child.kill("SIGKILL"); finish(new DiagramError("渲染结果过大", 413, "DIAGRAM_TOO_LARGE")); return; }
        chunks.push(chunk);
      });
      child.on("error", () => finish(new DiagramError("无法启动 PlantUML（检查 Java 是否可用）", 501, "PLANTUML_UNAVAILABLE")));
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => { if (stderr.length < 4096) stderr += chunk.toString("utf8"); });
      child.on("close", (code) => {
        const svg = Buffer.concat(chunks).toString("utf8");
        // 语法错误时 PlantUML 仍会输出一张写着错误的图，但退出码非 0（stderr 形如 ERROR / 行号 / 说明）
        if (code !== 0 || !/<svg[\s>]/.test(svg)) {
          const detail = stderr.split("\n").map(line => line.trim()).filter(Boolean).filter(line => line !== "ERROR" && !/^\d+$/.test(line))[0]?.slice(0, 120);
          return finish(new DiagramError(`PlantUML 语法错误${detail ? `：${detail}` : ""}`, 422, "DIAGRAM_SYNTAX"));
        }
        finish(null, svg);
      });
      child.stdin.on("error", () => { /* 进程提前退出：由 close 事件给出结果 */ });
      child.stdin.end(source);
    });
  }
}

/** 隔离渲染页的 CSP：不能联网、不同源（sandbox 没有 allow-same-origin）；脚本只有页面自带的内联脚本 */
export const MERMAID_FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts";

/**
 * 主题（生成式消息 V1.1 WP4）：主页面把当前深浅色的设计 token 解析成实际颜色（Mermaid 不认 CSS 变量）随渲染请求送进来，
 * 这里只接受白名单里的键、且值必须是 #rrggbb；用 theme:'base' + themeVariables 出图，语义色类（ok / warn / bad）的样式也由这里生成。
 * secure 列表把主题、样式、各图种配置都锁住：图里的 %%{init}%% 与 frontmatter config 改不了平台主题和安全设置。
 * 没送主题（旧页面 / 取色失败）时按 dark 选 Mermaid 自带的 default / dark。
 *
 * 观感（V1.2，对齐 ChatGPT 的消息内图）：节点圆角细描边，标签第一行加粗、后面几行灰色小字；流程图连线走直角（stepAfter）；
 * 时序图不重复底部参与者、生命线虚线、备注做成胶囊。语义色只落在描边和连线上（框底只带一点色调，文字保持中性）。
 * 语义色类 ok / warn / bad / info 可以挂在节点上，也可以挂在有名字的连线上
 * （A e1@-->|否| B 加 class e1 warn）——Mermaid 不会把 class 写到连线上，这里按源码里的 class 语句补上，
 * 并给连线的箭头、连线文字上同一种颜色。
 */
export const MERMAID_THEME_KEYS = [
  "background", "primaryColor", "primaryTextColor", "primaryBorderColor", "lineColor", "secondaryColor", "tertiaryColor",
  "clusterBkg", "clusterBorder", "edgeLabelBackground", "noteBkgColor", "noteTextColor", "noteBorderColor",
  "actorBkg", "actorBorder", "actorTextColor", "signalColor", "signalTextColor", "labelBoxBkgColor", "labelBoxBorderColor",
  "activationBkgColor", "activationBorderColor", "titleColor", "attributeBackgroundColorOdd", "attributeBackgroundColorEven",
  "actorLineColor", "ok", "okSoft", "warn", "warnSoft", "bad", "badSoft", "info", "infoSoft", "muted"
] as const;

const FRAME_GLUE = `
(function(){
 var font='-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",Roboto,sans-serif';
 var KEYS=${JSON.stringify(MERMAID_THEME_KEYS)};
 var SEMANTIC=['ok','okSoft','warn','warnSoft','bad','badSoft','info','infoSoft','muted'];
 var KINDS=['ok','warn','bad','info'];
 var SECURE=['secure','securityLevel','startOnLoad','maxTextSize','suppressErrorRendering','maxEdges','theme','themeVariables','themeCSS','darkMode',
  'fontFamily','fontSize','look','handDrawnSeed','htmlLabels','markdownAutoWrap','dompurifyConfig','arrowMarkerAbsolute','deterministicIds','deterministicIDSeed',
  'layout','elk','flowchart','sequence','class','state','er','gantt','journey','pie','requirement','mindmap','gitGraph','c4','sankey','xyChart','block','packet',
  'architecture','quadrantChart','timeline','kanban','radar','treemap'];
 // htmlLabels:false：文字用纯 SVG，之后只当图片显示，Safari 里 <img> 中的 foreignObject 不可靠
 // 间距、字号按手机宽度收紧；时序图参与者只画在顶部
 function base(){return {startOnLoad:false,securityLevel:'strict',htmlLabels:false,fontFamily:font,secure:SECURE,
  flowchart:{htmlLabels:false,nodeSpacing:28,rankSpacing:34,padding:14,diagramPadding:6,curve:'stepAfter'},class:{htmlLabels:false},state:{htmlLabels:false},er:{useMaxWidth:false},
  sequence:{useMaxWidth:false,mirrorActors:false,actorMargin:22,width:96,height:50,boxMargin:8,messageMargin:34,noteMargin:10,diagramMarginX:4,diagramMarginY:4,
   actorFontSize:14,messageFontSize:13,noteFontSize:12,wrap:true}};}
 function clean(t){
  if(!t||typeof t!=='object')return null;
  var vars={},n=0,v=t.vars||{};
  for(var i=0;i<KEYS.length;i++){var k=KEYS[i];if(typeof v[k]==='string'&&/^#[0-9a-fA-F]{6}$/.test(v[k])){vars[k]=v[k];n++;}}
  return n?{dark:t.dark===true,vars:vars}:{dark:t.dark===true,vars:null};
 }
 // 语义色叠在底色上的淡色：颜色只落在描边上，框底只带一点色调（深色下多一点，不然看不出）
 function tint(hex,base,pct){
  var a=parseInt(hex.slice(1),16),b=parseInt(base.slice(1),16),out='#';
  for(var s=16;s>=0;s-=8){var x=Math.round((((a>>s)&255)*pct+((b>>s)&255)*(100-pct))/100);out+=(x<16?'0':'')+x.toString(16);}
  return out;
 }
 function themeCss(v,dark){
  var muted=v.muted||v.primaryTextColor||'',css='.node rect,.node polygon,.node circle,.node path{stroke-width:1px !important;}.flowchart-link{stroke-width:1.3px !important;}'+
   '.node text>tspan.row:first-child>tspan{font-weight:600 !important;}.actor-line{stroke-dasharray:3 4;}.messageText{font-size:13px !important;}'+
   '.note{stroke:none !important;}text.actor>tspan{font-size:14px !important;}g[data-et=participant] text.actor:first-of-type>tspan{font-weight:600;}';
  if(muted)css+='.node text>tspan.row+tspan.row>tspan{fill:'+muted+' !important;font-size:12px;}.edgeLabel text,.edgeLabel tspan{fill:'+muted+';font-size:12px;}'+
   '.noteText,.noteText>tspan{fill:'+muted+' !important;font-size:12px !important;}g[data-et=participant] text.actor+text.actor>tspan{fill:'+muted+' !important;font-size:12px !important;}';
  KINDS.forEach(function(k){
   if(!v[k])return;
   var fill=v.background?tint(v[k],v.background,dark?14:5):(v[k+'Soft']||v[k]);
   css+='.node.'+k+' rect,.node.'+k+' polygon,.node.'+k+' circle,.node.'+k+' path{fill:'+fill+' !important;stroke:'+v[k]+' !important;stroke-width:1.5px !important;}'+
    'path.'+k+'{stroke:'+v[k]+' !important;stroke-width:1.5px !important;}';
  });
  return css;
 }
 // 源码里的 class a,b warn：连线名 → 语义色（节点 Mermaid 自己会处理）
 function edgeKinds(src){
  var map={},lines=String(src).split(String.fromCharCode(10));
  for(var i=0;i<lines.length;i++){
   var m=/^[ \t]*class[ \t]+([A-Za-z0-9_, \t-]+?)[ \t]+([a-z]+)[ \t]*;?[ \t]*$/.exec(lines[i].trim());
   if(m&&KINDS.indexOf(m[2])>=0)m[1].split(',').forEach(function(id){id=id.trim();if(id)map[id]=m[2];});
  }
  return map;
 }
 function polish(svg,src,v){
  try{
   var doc=new DOMParser().parseFromString(svg,'image/svg+xml'),root=doc.documentElement;
   if(!root||root.localName!=='svg'||doc.getElementsByTagName('parsererror').length)return svg;
   var all=function(sel){return Array.prototype.slice.call(root.querySelectorAll(sel));};
   all('g.node > rect').forEach(function(r){if(!(+r.getAttribute('rx'))){r.setAttribute('rx','10');r.setAttribute('ry','10');}});
   all('rect.actor').forEach(function(r){r.setAttribute('rx','10');r.setAttribute('ry','10');});
   all('rect.note').forEach(function(r){var h=Math.min(14,(+r.getAttribute('height')||28)/2);r.setAttribute('rx',String(h));r.setAttribute('ry',String(h));});
   var kinds=edgeKinds(src),defs=null;
   all('path[data-edge][data-id]').forEach(function(path){
    var id=path.getAttribute('data-id'),k=kinds[id];
    if(!k||!v[k])return;
    path.setAttribute('class',(path.getAttribute('class')||'')+' '+k);
    var end=path.getAttribute('marker-end')||'',a=end.indexOf('#'),b=end.lastIndexOf(')'),mid=a>=0&&b>a?end.slice(a+1,b).replace(/["']/g,''):'';
    if(mid){
     var nid=mid+'-'+k;
     if(!root.querySelector('[id="'+nid+'"]')){
      var marker=root.querySelector('[id="'+mid+'"]');
      if(marker){
       var copy=marker.cloneNode(true);copy.setAttribute('id',nid);
       Array.prototype.forEach.call(copy.querySelectorAll('path,polygon,circle'),function(s){s.setAttribute('style','fill:'+v[k]+';stroke:'+v[k]+';stroke-width:1;');});
       (marker.parentNode||root).appendChild(copy);
      }
     }
     if(root.querySelector('[id="'+nid+'"]'))path.setAttribute('marker-end','url(#'+nid+')');
    }
    all('.edgeLabel [data-id="'+id+'"] text, .edgeLabel [data-id="'+id+'"] tspan').forEach(function(t){t.setAttribute('style','fill:'+v[k]+' !important;');});
   });
   return new XMLSerializer().serializeToString(root);
  }catch(e){return svg;}
 }
 var current='',vars=null;
 function configure(t){
  var c=clean(t),key=JSON.stringify(c);
  vars=c&&c.vars;
  if(key===current)return;
  current=key;
  var cfg=base();
  if(c&&c.vars){
   var tv={darkMode:c.dark,fontFamily:font};
   for(var k in c.vars)if(SEMANTIC.indexOf(k)<0)tv[k]=c.vars[k];
   tv.fontSize='14px';cfg.theme='base';cfg.themeVariables=tv;cfg.darkMode=c.dark;cfg.themeCSS=themeCss(c.vars,c.dark);
  }else cfg.theme=c&&c.dark?'dark':'default';
  mermaid.initialize(cfg);
 }
 configure(null);
 var chain=Promise.resolve();
 addEventListener('message',function(ev){
  var d=ev.data;if(ev.source!==parent||!d||d.type!=='render'||typeof d.source!=='string')return;
  chain=chain.then(function(){
   configure(d.theme);
   var id='dm'+String(d.id).replace(/[^a-zA-Z0-9_-]/g,'');
   return mermaid.render(id,d.source).then(function(r){parent.postMessage({type:'result',id:d.id,svg:vars?polish(r.svg,d.source,vars):r.svg},'*');},
    function(e){parent.postMessage({type:'result',id:d.id,error:String(e&&e.message||e).slice(0,500)},'*');})
    .then(function(){var left=document.getElementById(id)||document.getElementById('d'+id);if(left)left.remove();});
  });
 });
 parent.postMessage({type:'ready'},'*');
})();`;

let frameHtml: Buffer | undefined, frameDigest = "";
const frameEncodings = new Map<string, Buffer>();
function mermaidFrame(): { body: Buffer; etag: string } {
  if (!frameHtml) {
    const mermaid = readFileSync(join(VENDOR_DIR, "mermaid.min.js"), "utf8").replace(/<\/script/gi, "<\\/script");
    frameHtml = Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><title>Mermaid</title></head><body><script>${mermaid}</script><script>${FRAME_GLUE}</script></body></html>`);
    frameDigest = createHash("sha256").update(frameHtml).digest("hex").slice(0, 16);
  }
  return { body: frameHtml, etag: `"mf-${frameDigest}"` };
}
function encodeFrame(body: Buffer, accept: string | undefined): { bytes: Buffer; encoding?: "br" | "gzip" } {
  const accepted = (accept ?? "").toLowerCase();
  const encoding = /\bbr\b/.test(accepted) ? "br" : /\bgzip\b/.test(accepted) ? "gzip" : undefined;
  if (!encoding) return { bytes: body };
  let bytes = frameEncodings.get(encoding);
  if (!bytes) {
    bytes = encoding === "br" ? brotliCompressSync(body, { params: { 1: 5 } }) : gzipSync(body, { level: 6 });
    frameEncodings.set(encoding, bytes);
  }
  return { bytes, encoding };
}

export function mountDiagramRoutes(app: Hono, options: { plantuml?: PlantUmlRenderer } = {}): void {
  const plantuml = options.plantuml ?? new LocalPlantUml();
  app.get("/api/diagrams/mermaid-frame", (c: Context) => {
    const { body, etag } = mermaidFrame();
    const headers: Record<string, string> = {
      "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": MERMAID_FRAME_CSP, "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400", ETag: etag, Vary: "Accept-Encoding"
    };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    const { bytes, encoding } = encodeFrame(body, c.req.header("accept-encoding"));
    return c.body(new Uint8Array(bytes), 200, { ...headers, ...(encoding ? { "Content-Encoding": encoding } : {}), "Content-Length": String(bytes.length) });
  });
  app.post("/api/diagrams/plantuml", async (c: Context) => {
    const headers = { "Cache-Control": "private, no-store" };
    try {
      const body = await c.req.json().catch(() => null) as { source?: unknown } | null;
      if (typeof body?.source !== "string") throw new DiagramError("缺少图表源码", 400, "DIAGRAM_INPUT");
      return c.json({ svg: await plantuml.render(body.source) }, 200, headers);
    } catch (e) {
      if (e instanceof DiagramError) return c.json({ error: e.message, code: e.code }, e.status, headers);
      return c.json({ error: "PlantUML 渲染失败", code: "DIAGRAM_FAILED" }, 503, headers);
    }
  });
}
