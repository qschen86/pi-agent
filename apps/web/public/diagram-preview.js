"use strict";
/*
 * 消息里的图表预览：SVG 文件、```mermaid / ```plantuml / ```layers / ```flow / ```wireframe 代码块、.mmd / .puml 文件。
 * 消息里直接显示缩略图，点击进入图片查看器（image-zoom.js，可缩放、拖动）。
 *
 * 渲染都得到一段 SVG 文本，之后只当图片（blob:）显示，从不把 SVG 放进控制台页面的 DOM：
 * - SVG 文件：读文件内容（/file-preview），规整尺寸与背景后转成图片。
 * - Mermaid：在隐藏的隔离 iframe（sandbox、不同源、不能联网）里渲染，见 diagram-render.ts。
 * - PlantUML：服务端用本机 Java 渲染（/api/diagrams/plantuml）；没装时退回显示源码。
 */
const DIAGRAM_LABEL = { svg: "SVG", mermaid: "Mermaid", plantuml: "PlantUML", layers: "分层", flow: "流程", wireframe: "线框" };
/** 「Mermaid 图」「分层图」：英文名后空一格，中文名直接接「图」 */
function diagramName(kind) { const label = DIAGRAM_LABEL[kind] || kind; return /^[\x00-\x7f]+$/.test(label) ? `${label} 图` : `${label}图`; }
const DIAGRAM_SOURCE_MAX = 100000;
const DIAGRAM_CACHE_MAX = 80;
const DIAGRAM_ZOOM_TARGET = 1600;
const DIAGRAM_SVG_NS = "http://www.w3.org/2000/svg";

/** 代码块语言 → 图表类型；SVG 代码块必须真的以 <svg 开头 */
function diagramKindForLang(lang, source) {
  const l = String(lang || "").toLowerCase(), text = String(source || "");
  if (l === "mermaid" || l === "mmd") return "mermaid";
  if (l === "flowchart" && /^\s*(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)\b/i.test(text)) return "mermaid";
  if (l === "plantuml" || l === "puml") return "plantuml";
  if (l === "layers" || l === "flow" || l === "wireframe") return l;
  if (l === "svg" && /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) return "svg";
  if (!l || l === "text" || l === "txt") { if (/^\s*@start(?:uml|mindmap|gantt|salt|json|yaml|wbs)\b/i.test(text)) return "plantuml"; }
  return null;
}
function diagramKindForPath(path) {
  const ext = (String(path || "").split(".").pop() || "").toLowerCase();
  if (ext === "svg") return "svg";
  if (ext === "mmd" || ext === "mermaid") return "mermaid";
  if (["puml", "plantuml", "pu", "iuml", "wsd"].includes(ext)) return "plantuml";
  return null;
}

/* ------------------------------ SVG 文本 → 可显示的图片 ------------------------------ */

function diagramLength(value) {
  const m = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/.exec(value || "");
  return m ? Number(m[1]) : NaN;
}
/**
 * 规整 SVG：补 viewBox 和明确的宽高（否则在 <img> 里尺寸不定）、垫一层底色（透明背景在深色下看不见；
 * Mermaid 垫当前主题的表面色，SVG / PlantUML 仍垫白底）、去掉脚本。
 * 返回 { width, height, thumbUrl, zoomUrl() }；zoomUrl 按需生成一份放大尺寸的版本，放大查看时矢量图不糊。
 */
function diagramPrepare(svgText, backdropColor = "#ffffff") {
  const text = String(svgText || "");
  if (!text.trim()) throw new Error("图片内容为空");
  const doc = new DOMParser().parseFromString(text, "image/svg+xml"), root = doc.documentElement;
  if (!root || root.localName !== "svg" || doc.getElementsByTagName("parsererror").length) throw new Error("不是有效的 SVG");
  for (const node of [...root.getElementsByTagName("script")]) node.remove();
  const box = (root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  let x = 0, y = 0, width, height;
  if (box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0) [x, y, width, height] = box;
  else {
    width = diagramLength(root.getAttribute("width")); height = diagramLength(root.getAttribute("height"));
    if (!(width > 0) || !(height > 0)) { width = 300; height = 150; }
    root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }
  root.removeAttribute("style");
  if (!root.getAttribute("xmlns")) root.setAttribute("xmlns", DIAGRAM_SVG_NS);
  const backdrop = doc.createElementNS(DIAGRAM_SVG_NS, "rect");
  for (const [k, v] of Object.entries({ x, y, width, height, fill: backdropColor })) backdrop.setAttribute(k, String(v));
  root.insertBefore(backdrop, root.firstChild);
  const serialize = (w, h) => {
    root.setAttribute("width", String(Math.round(w))); root.setAttribute("height", String(Math.round(h)));
    return URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(root)], { type: "image/svg+xml" }));
  };
  const thumbUrl = serialize(width, height);
  let zoom;
  const scale = Math.min(8, Math.max(1, DIAGRAM_ZOOM_TARGET / Math.max(width, height)), 6000 / Math.max(width, height));
  return { width, height, thumbUrl, zoomUrl() { return zoom ||= scale === 1 ? thumbUrl : serialize(width * scale, height * scale); } };
}

/* ------------------------------ Mermaid 主题：跟随深浅色 ------------------------------ */

/*
 * Mermaid 用平台设计 token 出图（生成式消息 V1.1 WP4）。Mermaid 要实际颜色值、不认 CSS 变量，
 * 所以这里把 token 在当前主题下解析成 #rrggbb（半透明的先叠在表面色上）送进隔离渲染页；渲染页只收白名单键和 #rrggbb。
 * 缓存键带上这组颜色的摘要：切换深浅色后同一份源码会按新主题重新出图，不会拿到旧配色。
 *
 * 观感（V1.2）：节点白底、浅灰细描边、深灰连线，接近 ChatGPT 的消息内图。描边和连线是正文色按比例叠在表面色上
 * （[token, 浅色占比%, 深色占比%]），在 JS 里算，不依赖浏览器对 color-mix 的取色。
 */
const DIAGRAM_BORDER = ["--text", 22, 30], DIAGRAM_LINE = ["--text", 42, 50];
const DIAGRAM_THEME_TOKENS = {
  background: "--surface", primaryColor: "--surface", primaryTextColor: "--text", primaryBorderColor: DIAGRAM_BORDER,
  lineColor: DIAGRAM_LINE, secondaryColor: "--surface-2", tertiaryColor: "--surface-2", clusterBkg: "--surface-2", clusterBorder: DIAGRAM_BORDER,
  edgeLabelBackground: "--surface", noteBkgColor: "--surface-2", noteTextColor: "--text", noteBorderColor: DIAGRAM_BORDER,
  actorBkg: "--surface", actorBorder: DIAGRAM_BORDER, actorLineColor: DIAGRAM_BORDER, actorTextColor: "--text", signalColor: DIAGRAM_LINE, signalTextColor: "--text",
  labelBoxBkgColor: "--surface", labelBoxBorderColor: DIAGRAM_BORDER, activationBkgColor: "--surface-2", activationBorderColor: DIAGRAM_BORDER,
  titleColor: "--text", attributeBackgroundColorOdd: "--surface", attributeBackgroundColorEven: "--surface-2",
  ok: "--ok", okSoft: "--ok-soft", warn: "--warn", warnSoft: "--warn-soft", bad: "--bad", badSoft: "--bad-soft",
  info: "--accent", infoSoft: ["--accent", 9, 22], muted: "--muted", onAccent: "--on-accent"
};
let diagramThemeCache = null;
function diagramIsDark() {
  const set = document.documentElement.dataset.theme;
  if (set === "dark" || set === "light") return set === "dark";
  return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}
/** 当前主题：{ dark, vars, key }；取色失败时 vars 为 null（渲染页退回 Mermaid 自带的 default / dark） */
function diagramTheme() {
  if (diagramThemeCache) return diagramThemeCache;
  const dark = diagramIsDark();
  let vars = null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const probe = document.createElement("span");
    probe.hidden = true;
    document.body.append(probe);
    const resolve = (token) => { probe.style.color = `var(${token})`; return getComputedStyle(probe).color; };
    const surface = resolve("--surface");
    const hex = (color) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = surface; ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    };
    const base = hex(surface), rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const mix = (token, pct) => {
      const top = rgb(hex(resolve(token))), under = rgb(base);
      return `#${top.map((n, i) => Math.round((n * pct + under[i] * (100 - pct)) / 100).toString(16).padStart(2, "0")).join("")}`;
    };
    const value = (spec) => Array.isArray(spec) ? mix(spec[0], dark ? spec[2] : spec[1]) : hex(resolve(spec));
    if (ctx) vars = Object.fromEntries(Object.entries(DIAGRAM_THEME_TOKENS).map(([k, spec]) => [k, value(spec)]));
    probe.remove();
  } catch { vars = null; }
  const key = `${dark ? "d" : "l"}:${vars ? Object.values(vars).join("") : "builtin"}`;
  return (diagramThemeCache = { dark, vars, key });
}

/* ------------------------------ Mermaid：隔离 iframe ------------------------------ */

let diagramFrame = null, diagramFrameReady = null, diagramFrameWake = null, diagramJobSeq = 0;
const diagramJobs = new Map();
window.addEventListener("message", (ev) => {
  const data = ev.data;
  if (!diagramFrame || ev.source !== diagramFrame.contentWindow || !data) return;
  if (data.type === "ready") diagramFrameWake?.(diagramFrame);
  else if (data.type === "result") {
    const job = diagramJobs.get(data.id);
    if (!job) return;
    diagramJobs.delete(data.id); clearTimeout(job.timer);
    if (typeof data.svg === "string") job.resolve(data.svg); else job.reject(new Error(data.error || "Mermaid 渲染失败"));
  }
});
function diagramMermaidFrame() {
  if (diagramFrameReady) return diagramFrameReady;
  diagramFrameReady = new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.className = "diagram-frame"; frame.title = "Mermaid 渲染"; frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true"); frame.setAttribute("sandbox", "allow-scripts");
    const timer = setTimeout(() => { frame.remove(); diagramFrame = diagramFrameReady = diagramFrameWake = null; reject(new Error("Mermaid 渲染器加载超时")); }, 30000);
    diagramFrameWake = (f) => { clearTimeout(timer); resolve(f); };
    diagramFrame = frame; frame.src = "/api/diagrams/mermaid-frame";
    document.body.append(frame);
  });
  return diagramFrameReady;
}
async function diagramMermaid(source, theme) {
  const frame = await diagramMermaidFrame(), id = String(++diagramJobSeq);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { diagramJobs.delete(id); reject(new Error("Mermaid 渲染超时")); }, 20000);
    diagramJobs.set(id, { resolve, reject, timer });
    frame.contentWindow.postMessage({ type: "render", id, source, theme: theme ? { dark: theme.dark, vars: theme.vars } : null }, "*");
  });
}

async function diagramPlantuml(source) {
  try {
    const result = await api("/api/diagrams/plantuml", { method: "POST", body: JSON.stringify({ source }) });
    return result.svg;
  } catch (error) {
    // 没装 PlantUML 是服务器配置问题，给一句能照着做的话
    if (error?.status === 501) error.message = "服务器没有安装 PlantUML（需要 Java 和 plantuml.jar），已显示源码";
    throw error;
  }
}

/* ------------------------------ 网格图：```layers / ```flow（生成式消息 V1.3，C 方案） ------------------------------ */

/*
 * 模型只写结构，平台按网格排版成 SVG（同层等宽铺满、直角汇流线、回路走侧边），和 Mermaid 一样只当图片显示。
 * 写法（表达规范里教给模型）：
 *   title: 图注（可省）
 *   - 名称 | 说明 | 第二行说明 :ok      每个「- 」开头的行是一层（flow 里是一步）；末尾 :ok / :warn / :bad / :info 是颜色
 *     名称 | 说明 :info                 layers：缩进的行是同一层的另一个框
 *     - 子项 :ok                        layers：缩进的「- 」行是上面那个框里的子项（V1.4，框变成容器，子项竖排成小块）
 *     否 → 某一步的名称：说明 :warn      flow：缩进的行是上一步（判断）的分支；「是 :ok」= 接着往下
 *                                       箭头后面不是流程里的步骤（「等你决定」「转人工」）= 流程外出口，画成那一步下方旁边的虚线小框
 * 文字宽度用 canvas 量（与页面同一套字体），布局宽度取卡片实际宽度（按 20px 分档），卡片宽度变了就重排。
 */
const DIAGRAM_GRID_KINDS = ["layers", "flow", "wireframe"];
const DIAGRAM_GRID_FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', Roboto, sans-serif";
const DIAGRAM_GRID = { title: 14, titleLine: 20, desc: 12, descLine: 18, padX: 12, padY: 9, minH: 52, gapX: 12, gapY: 32, radius: 10, stroke: 1.5, stepMax: 360, side: 32, maxCols: 4, maxSides: 2,
  item: 13, itemLine: 18, itemMin: 30, itemPadX: 8, itemGap: 6, itemTop: 10, maxItems: 8 };
const DIAGRAM_GRID_BRANCH = /^(是|否|通过|不通过|成功|失败|达标|不达标|yes|no|ok)$/i;
function diagramIsGrid(kind) { return DIAGRAM_GRID_KINDS.includes(kind); }
function diagramGridKind(text) {
  const m = /\s+:(ok|warn|bad|info)\s*$/.exec(text);
  return m ? { kind: m[1], rest: text.slice(0, m.index).trim() } : { kind: null, rest: text.trim() };
}
function diagramGridBox(text) {
  const { kind, rest } = diagramGridKind(text);
  const parts = rest.split("|").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error("有一个框没写名称");
  return { title: parts[0], lines: parts.slice(1), kind, items: [] };
}
/** 解析成 { caption, rows: [{ boxes, branches }] }；写法不对抛出能照着改的中文原因 */
function diagramGridParse(kind, source) {
  const out = { caption: "", rows: [] };
  for (const raw of String(source || "").split(/\r?\n/)) {
    if (!raw.trim() || /^\s*%%/.test(raw)) continue;
    const title = /^\s*title\s*[:：]\s*(.*)$/.exec(raw);
    if (title && !out.rows.length) { out.caption = title[1].trim().slice(0, 200); continue; }
    const bullet = /^(\s*)[-*]\s+/.exec(raw), row = out.rows[out.rows.length - 1];
    // layers：缩进的「- 」行是上一个框里的子项（V1.4）；不缩进的「- 」行是新的一层
    if (bullet && kind === "layers" && bullet[1].replace(/\t/g, "  ").length >= 2) {
      const box = row?.boxes[row.boxes.length - 1];
      if (!box) throw new Error(`子项要写在某个框下面：${raw.trim().slice(0, 40)}`);
      const { kind: color, rest } = diagramGridKind(raw.slice(bullet[0].length));
      const text = rest.split("|").map((s) => s.trim()).filter(Boolean).join(" · ");
      if (!text) throw new Error(`「${box.title}」下面有一个子项没写内容`);
      if (box.items.push({ text, kind: color }) > DIAGRAM_GRID.maxItems) throw new Error(`一个框里最多 ${DIAGRAM_GRID.maxItems} 个子项（「${box.title}」有更多），请合并或拆成几张图`);
      continue;
    }
    if (bullet) { out.rows.push({ boxes: [diagramGridBox(raw.slice(bullet[0].length))], branches: [] }); continue; }
    if (!row) throw new Error(`第一层要以「- 」开头：${raw.trim().slice(0, 40)}`);
    if (kind === "layers") { row.boxes.push(diagramGridBox(raw)); continue; }
    const { kind: color, rest } = diagramGridKind(raw);
    const arrow = /^([^→]{1,16}?)\s*(?:→|->)\s*(.+)$/.exec(rest);  // 标签可带空格（「超过 3 轮」）
    if (arrow) {
      const [to, ...note] = arrow[2].split(/[：:]/);
      row.branches.push({ label: arrow[1], to: to.trim(), note: note.join("：").trim(), kind: color });
    } else if (DIAGRAM_GRID_BRANCH.test(rest)) row.branches.push({ label: rest, to: "", note: "", kind: color });
    else throw new Error(`流程每一步只能有一个框，「${rest.slice(0, 30)}」请单独写成一步（同层并排请用 layers）`);
  }
  if (!out.rows.length) throw new Error("没有以「- 」开头的层或步骤");
  if (out.rows.length > 16) throw new Error("层数太多（最多 16 层），请拆成几张图");
  if (kind === "layers") {
    const wide = out.rows.find((r) => r.boxes.length > DIAGRAM_GRID.maxCols);
    if (wide) throw new Error(`一层最多 ${DIAGRAM_GRID.maxCols} 个框（「${wide.boxes[0].title}」那一层有 ${wide.boxes.length} 个）`);
  } else {
    const titles = out.rows.map((r) => r.boxes[0].title);
    let sides = 0;
    out.rows.forEach((row, i) => row.branches.forEach((b) => {
      if (!b.to) return;
      b.target = titles.indexOf(b.to);
      // 指向流程外（「等你决定」「转人工」）：不是写错，是旁路出口，不占绕回 / 跳转的名额
      if (b.target < 0) { b.exit = true; return; }
      if (b.target === i) throw new Error(`分支「${b.label}」指回了自己`);
      if (b.target !== i + 1 && ++sides > DIAGRAM_GRID.maxSides) throw new Error(`绕回 / 跳转的分支最多 ${DIAGRAM_GRID.maxSides} 条，更复杂的流程请用 Mermaid`);
    }));
    // 判断只有左右两侧：同一步往侧边分出去的（绕回 / 跳转 / 流程外出口）最多两条
    const crowded = out.rows.find((row, i) => row.branches.filter((b) => b.exit || (b.to && b.target !== i + 1)).length > 2);
    if (crowded) throw new Error(`「${crowded.boxes[0].title}」往两侧分出去的分支最多 2 条（绕回、跳转、流程外出口合计），更复杂的流程请用 Mermaid`);
  }
  return out;
}

let diagramGridCanvas = null;
function diagramGridMeasure(text, size, bold) {
  diagramGridCanvas ||= document.createElement("canvas").getContext("2d");
  if (!diagramGridCanvas) return String(text).length * size;
  diagramGridCanvas.font = `${bold ? 600 : 400} ${size}px ${DIAGRAM_GRID_FONT}`;
  return diagramGridCanvas.measureText(String(text)).width;
}
/** 按宽度折行：中文逐字可断，英文按词断，单个词超宽再逐字断 */
function diagramGridWrap(text, max, size, bold, measure = diagramGridMeasure) {
  const tokens = [];
  for (const t of String(text).match(/[A-Za-z0-9_.,:;!?'"()[\]{}\/\\@#$%&*+=<>~^|-]+\s*|\s+|./gu) || []) {
    if (measure(t, size, bold) > max && t.trim().length > 1) tokens.push(...Array.from(t)); else tokens.push(t);
  }
  const lines = [];
  let cur = "";
  for (const t of tokens) {
    if (!cur || measure(cur + t, size, bold) <= max) cur += t;
    else { lines.push(cur.trimEnd()); cur = t.trimStart(); }
  }
  if (cur.trim()) lines.push(cur.trimEnd());
  return lines.length ? lines : [""];
}
function diagramGridEsc(text) { return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function diagramMixHex(top, under, pct) {
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = rgb(top), b = rgb(under);
  return `#${a.map((n, i) => Math.round((n * pct + b[i] * (100 - pct)) / 100).toString(16).padStart(2, "0")).join("")}`;
}
function diagramGridColors(theme) {
  const v = theme?.vars;
  if (!v?.background || !v.primaryTextColor) throw new Error("取不到当前主题的颜色");
  const bg = v.background, text = v.primaryTextColor, dark = !!theme.dark, out = { bg, text, muted: v.muted || text };
  out.box = diagramMixHex(text, bg, dark ? 32 : 26); out.line = diagramMixHex(text, bg, dark ? 38 : 32);
  // 子项小块 / 线框图：页面底、细描边、浅色块（语义色的块比框的淡色调再深一点，叠在淡色调的框里也看得出）
  out.page = diagramMixHex(text, bg, dark ? 6 : 4); out.hair = diagramMixHex(text, bg, dark ? 18 : 12); out.pill = diagramMixHex(text, bg, dark ? 11 : 6);
  out.onAccent = v.onAccent || bg;
  for (const k of ["ok", "warn", "bad", "info"]) if (v[k]) { out[k] = v[k]; out[`${k}Tint`] = diagramMixHex(v[k], bg, dark ? 12 : 5); out[`${k}Pill`] = diagramMixHex(v[k], bg, dark ? 24 : 11); }
  return out;
}
/** 一个框的文字排版：标题（加粗）+ 说明（灰色小字），返回高度和各行 */
function diagramGridContent(box, width, measure) {
  const G = DIAGRAM_GRID, inner = Math.max(24, width - G.padX * 2);
  const title = diagramGridWrap(box.title, inner, G.title, true, measure);
  const desc = box.lines.flatMap((l) => diagramGridWrap(l, inner, G.desc, false, measure));
  const head = title.length * G.titleLine + desc.length * G.descLine;
  if (!box.items?.length) return { title, desc, items: [], height: Math.max(G.minH, G.padY * 2 + head) };
  // 容器框：标题和说明在上，子项竖排成等宽小块
  const items = box.items.map((it) => {
    const lines = diagramGridWrap(it.text, Math.max(24, inner - G.itemPadX * 2), G.item, false, measure);
    return { ...it, lines, height: Math.max(G.itemMin, lines.length * G.itemLine + 12) };
  });
  const body = items.reduce((n, it) => n + it.height, 0) + (items.length - 1) * G.itemGap;
  return { title, desc, items, height: G.padY + 2 + head + G.itemTop + body + G.padY + 3 };
}
function diagramGridText(content, cx, top, height, c, box = null) {
  const G = DIAGRAM_GRID, total = content.title.length * G.titleLine + content.desc.length * G.descLine;
  const container = content.items?.length > 0;
  // 容器框的说明（「构建期 · 轻约束」）用框的语义色，普通框的说明是灰字
  const descFill = container && box?.kind && c[box.kind] ? c[box.kind] : c.muted;
  let y = container ? top + G.padY + 2 : top + (height - total) / 2, out = "";
  for (const t of content.title) { out += `<text x="${cx}" y="${(y + G.titleLine / 2).toFixed(1)}" font-size="${G.title}" font-weight="600" fill="${c.text}">${diagramGridEsc(t)}</text>`; y += G.titleLine; }
  for (const t of content.desc) { out += `<text x="${cx}" y="${(y + G.descLine / 2).toFixed(1)}" font-size="${G.desc}" fill="${descFill}">${diagramGridEsc(t)}</text>`; y += G.descLine; }
  return out;
}
/** 容器框里的子项：等宽小块（无描边、浅色块），文字居中；子项自己标了颜色就用它的语义色，否则跟框走 */
function diagramGridItems(p, c) {
  const G = DIAGRAM_GRID, content = p.content, x = p.x + G.padX - 2, w = p.w - (G.padX - 2) * 2, cx = +(p.x + p.w / 2).toFixed(1);
  let y = p.y + G.padY + 2 + content.title.length * G.titleLine + content.desc.length * G.descLine + G.itemTop, out = "";
  for (const it of content.items) {
    const k = it.kind && c[it.kind] ? it.kind : p.box.kind && c[p.box.kind] ? p.box.kind : null;
    out += `<rect class="diagram-item" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${it.height}" rx="6" fill="${k ? c[`${k}Pill`] : c.pill}"/>`;
    let ty = y + (it.height - it.lines.length * G.itemLine) / 2;
    for (const t of it.lines) { out += `<text x="${cx}" y="${(ty + G.itemLine / 2).toFixed(1)}" font-size="${G.item}" fill="${it.kind && c[it.kind] ? c[it.kind] : c.text}">${diagramGridEsc(t)}</text>`; ty += G.itemLine; }
    y += it.height + G.itemGap;
  }
  return out;
}
function diagramGridRect(x, y, w, h, kind, c) {
  const s = DIAGRAM_GRID.stroke;
  return `<rect x="${(x + s / 2).toFixed(1)}" y="${(y + s / 2).toFixed(1)}" width="${(w - s).toFixed(1)}" height="${(h - s).toFixed(1)}" rx="${DIAGRAM_GRID.radius}" fill="${kind && c[kind] ? c[`${kind}Tint`] : c.bg}" stroke="${kind && c[kind] ? c[kind] : c.box}" stroke-width="${s}"/>`;
}
function diagramGridPath(d, color) { return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${DIAGRAM_GRID.stroke}"/>`; }
function diagramGridHead(x, y, dir, color) {
  const s = 4.5, p = dir === "down" ? [x - s, y - 7, x + s, y - 7, x, y] : dir === "right" ? [x - 7, y - s, x - 7, y + s, x, y] : [x + 7, y - s, x + 7, y + s, x, y];
  return `<polygon points="${p.map((n) => n.toFixed(1)).join(",")}" fill="${color}"/>`;
}
function diagramGridSvg(parts, width, height, c) {
  return `<svg xmlns="${DIAGRAM_SVG_NS}" viewBox="0 0 ${width} ${Math.ceil(height)}" width="${width}" height="${Math.ceil(height)}" font-family="${DIAGRAM_GRID_FONT}" text-anchor="middle" dominant-baseline="central">${parts.join("")}</svg>`;
}

function diagramGridLayers(model, W, c, measure) {
  const G = DIAGRAM_GRID, wires = [], boxes = [], rows = [];
  let y = 0;
  for (const row of model.rows) {
    const n = row.boxes.length, bw = (W - (n - 1) * G.gapX) / n;
    const contents = row.boxes.map((b) => diagramGridContent(b, bw, measure)), h = Math.max(...contents.map((x) => x.height));
    const placed = row.boxes.map((b, i) => ({ x: i * (bw + G.gapX), y, w: bw, h, box: b, content: contents[i] }));
    rows.push(placed); y += h + G.gapY;
  }
  for (let i = 0; i + 1 < rows.length; i++) {
    const up = rows[i], dn = rows[i + 1], top = up[0].y + up[0].h, bottom = dn[0].y, mid = (top + bottom) / 2;
    const cx = (p) => +(p.x + p.w / 2).toFixed(1);
    if (up.length === 1 && dn.length === 1) { wires.push(diagramGridPath(`M${cx(up[0])},${top}V${bottom}`, c.line)); continue; }
    const xs = [...up, ...dn].map(cx);
    for (const p of up) wires.push(diagramGridPath(`M${cx(p)},${top}V${mid}`, c.line));
    wires.push(diagramGridPath(`M${Math.min(...xs)},${mid}H${Math.max(...xs)}`, c.line));
    for (const p of dn) wires.push(diagramGridPath(`M${cx(p)},${mid}V${bottom}`, c.line));
  }
  for (const p of rows.flat()) boxes.push(diagramGridRect(p.x, p.y, p.w, p.h, p.box.kind, c), diagramGridText(p.content, +(p.x + p.w / 2).toFixed(1), p.y, p.h, c, p.box), diagramGridItems(p, c));
  return diagramGridSvg([...wires, ...boxes], W, y - G.gapY, c);
}

function diagramGridFlow(model, W, c, measure) {
  const G = DIAGRAM_GRID, cx = W / 2, stepW = Math.min(G.stepMax, W - G.side * 2), parts = [], top = [], labels = [];
  const decW = Math.min(260, stepW * 0.78);
  // 绕回 / 跳转先分左右（第一条走左边、第二条走右边）；流程外出口用这一步没被占的一侧（先右后左），出口框让开侧线
  const lanes = { left: false, right: false };
  let side = 0;
  model.rows.forEach((row, i) => row.branches.forEach((b) => {
    if (b.to && !b.exit && b.target !== i + 1) { b.side = side++ === 0 ? "left" : "right"; lanes[b.side] = true; }
  }));
  let y = 0;
  const steps = model.rows.map((row, i) => {
    const dec = row.branches.length > 0, w = dec ? decW : stepW;
    const content = diagramGridContent(row.boxes[0], dec ? w * 0.62 : w, measure);
    const h = dec ? Math.max(60, content.height + 8) : content.height, s = { row, dec, x: cx - w / 2, y, w, h, content };
    // 流程外出口：判断下方、主干旁边一个虚线小框，箭头从判断侧角拐下去；主干往下让出这块的高度
    const onward = row.branches.find((b) => !b.to || b.target === i + 1);
    const free = ["right", "left"].filter((d) => !row.branches.some((b) => !b.exit && b.side === d));
    s.exits = row.branches.filter((b) => b.exit).map((b, j) => {
      const right = free[j] === "right", gap = right && onward ? 8 + Math.ceil(measure(onward.label, G.desc, false)) + 10 : 14;
      const [x0, x1] = right ? [cx + gap, W - (lanes.right ? G.side : 4)] : [lanes.left ? G.side : 4, cx - gap];
      const bw = Math.max(48, Math.min(220, x1 - x0)), box = { title: b.to, lines: b.note ? [b.note] : [], kind: b.kind, items: [] };
      const ec = diagramGridContent(box, bw, measure);
      return { b, right, x: right ? x0 : x1 - bw, y: y + h + 12, w: bw, h: ec.height, box, content: ec };
    });
    y += h + G.gapY + (s.exits.length ? 12 + Math.max(...s.exits.map((e) => e.h)) : 0);
    return s;
  });
  const color = (k) => (k && c[k]) || c.line;
  const label = (text, x, y, anchor, k) => labels.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${G.desc}" text-anchor="${anchor}" fill="${k && c[k] ? c[k] : c.muted}">${diagramGridEsc(text)}</text>`);
  steps.forEach((s, i) => {
    const next = steps[i + 1], branches = s.row.branches, onward = branches.find((b) => !b.to || b.target === i + 1);
    if (next) {
      const k = onward?.kind, col = color(k);
      parts.push(diagramGridPath(`M${cx},${s.y + s.h}V${next.y - 1}`, col), diagramGridHead(cx, next.y, "down", col));
      if (onward) label(onward.label, cx + 8, s.y + s.h + G.gapY / 2, "start", k);
    }
    for (const b of branches) {
      if (!b.to || b.exit || b.target === i + 1) continue;
      const left = b.side === "left", t = steps[b.target], col = color(b.kind);
      const gx = left ? 14 : W - 14, sx = left ? s.x : s.x + s.w, sy = s.y + s.h / 2, ty = t.y + t.h / 2, tx = left ? t.x : t.x + t.w;
      parts.push(diagramGridPath(`M${sx},${sy}H${gx}V${ty}H${left ? tx - 1 : tx + 1}`, col), diagramGridHead(tx, ty, left ? "right" : "left", col));
      label(b.label, left ? sx - 6 : sx + 6, sy - 10, left ? "end" : "start", b.kind);
      if (b.note) {
        const span = Math.abs(ty - sy) - 24, chars = Array.from(b.note), fit = Math.max(1, Math.floor(span / 15));
        const shown = chars.length > fit ? [...chars.slice(0, Math.max(1, fit - 1)), "…"] : chars, h = shown.length * 15, my = (sy + ty) / 2;
        top.push(`<rect x="${gx - 8}" y="${(my - h / 2 - 3).toFixed(1)}" width="16" height="${h + 6}" fill="${c.bg}"/>`);
        shown.forEach((ch, j) => top.push(`<text x="${gx}" y="${(my - h / 2 + j * 15 + 7.5).toFixed(1)}" font-size="${G.desc}" fill="${col}">${diagramGridEsc(ch)}</text>`));
      }
    }
    for (const e of s.exits) {
      const col = color(e.b.kind), sx = e.right ? s.x + s.w : s.x, sy = s.y + s.h / 2;
      const dx = +(e.right ? Math.min(sx + 14, e.x + e.w - 16) : Math.max(sx - 14, e.x + 16)).toFixed(1);
      parts.push(diagramGridPath(`M${sx},${sy}H${dx}V${e.y - 1}`, col), diagramGridHead(dx, e.y, "down", col));
      label(e.b.label, e.right ? sx + 6 : sx - 6, sy - 10, e.right ? "start" : "end", e.b.kind);
      top.push(diagramGridRect(e.x, e.y, e.w, e.h, e.box.kind, c).replace("<rect ", '<rect class="diagram-exit" stroke-dasharray="4 3" '), diagramGridText(e.content, +(e.x + e.w / 2).toFixed(1), e.y, e.h, c));
    }
  });
  for (const s of steps) {
    if (s.dec) parts.push(`<polygon points="${[cx, s.y + 0.75, s.x + s.w - 0.75, s.y + s.h / 2, cx, s.y + s.h - 0.75, s.x + 0.75, s.y + s.h / 2].map((n) => n.toFixed(1)).join(",")}" fill="${s.row.boxes[0].kind && c[s.row.boxes[0].kind] ? c[`${s.row.boxes[0].kind}Tint`] : c.bg}" stroke="${s.row.boxes[0].kind && c[s.row.boxes[0].kind] ? c[s.row.boxes[0].kind] : c.box}" stroke-width="${G.stroke}"/>`);
    else parts.push(diagramGridRect(s.x, s.y, s.w, s.h, s.row.boxes[0].kind, c));
    parts.push(diagramGridText(s.content, cx, s.y, s.h, c));
  }
  return diagramGridSvg([...parts, ...top, ...labels], W, y - G.gapY, c);
}
/* ------------------------------ 线框图：```wireframe（V1.4） ------------------------------ */

/*
 * 「页面长什么样」用线框图：模型只写结构，平台按 token 排成一屏（宽度不超过手机屏宽），和网格图同一条出图路。
 * 写法（表达规范里教给模型；一行一块，从上往下排）：
 *   title: 图注（可省）
 *   # 页面标题 | 右侧操作            顶栏
 *   ## 分组名 | 右侧操作             分组小标题（右侧如「+」「全部」）
 *   - 名称 | 说明 | 右侧文字 :ok     列表行：首字色块 + 名称 + 说明，右侧文字或箭头；连续的行合成一张卡片
 *   [按钮] [[主按钮]]                一行等宽按钮（最多 4 个），双括号是主色按钮
 *   {标签 | 数值 :ok} {标签 | 数值}   一行等宽数据卡（最多 4 个）
 *   (输入提示)                       输入框
 *   tabs: 全部* | 进行中 | 已完成     页内标签，带 * 的是选中
 *   ---                              分隔线
 *   其他文字                         灰色说明文字
 */
const DIAGRAM_WF = { maxW: 480, pad: 14, gap: 12, sectionGap: 8, cardR: 12, ctlR: 10, frameR: 16, h1: 18, h1Line: 26, h2: 14, h2Line: 22, title: 14, titleLine: 20,
  desc: 12, descLine: 17, text: 13, textLine: 19, rowPadX: 12, rowPadY: 10, rowMin: 56, tile: 32, ctlMin: 44, ctlGap: 8, input: 40, tab: 34, maxCols: 4, maxTabs: 5, maxBlocks: 40 };
function diagramWireCells(line, open, close, what) {
  const items = [], re = open === "[" ? /\[\[([^\]]*)\]\]|\[([^\]]*)\]/g : /\{([^}]*)\}/g;
  const rest = line.replace(re, (_, a, b) => { items.push({ raw: (a ?? b ?? "").trim(), double: a !== undefined && open === "[" }); return ""; });
  if (rest.trim()) throw new Error(`${what}行只能写 ${open}…${close}，「${line.slice(0, 30)}」里夹了别的文字`);
  if (items.some((x) => !x.raw)) throw new Error(`「${line.slice(0, 30)}」里有空的${what}`);
  if (items.length > DIAGRAM_WF.maxCols) throw new Error(`一行最多 ${DIAGRAM_WF.maxCols} 个${what}（「${line.slice(0, 30)}」有 ${items.length} 个），请分两行写`);
  return items;
}
function diagramWirePipes(text) { return String(text).split("|").map((s) => s.trim()).filter(Boolean); }
/** 解析成 { caption, blocks }；写法不对抛出能照着改的中文原因 */
function diagramWireParse(source) {
  const out = { caption: "", blocks: [] };
  for (const raw of String(source || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("%%")) continue;
    let m = /^title\s*[:：]\s*(.*)$/.exec(line);
    if (m && !out.blocks.length && !out.caption) { out.caption = m[1].trim().slice(0, 200); continue; }
    const last = out.blocks[out.blocks.length - 1];
    if (/^-{3,}$/.test(line)) out.blocks.push({ type: "divider" });
    else if ((m = /^(#{1,2})\s+(.+)$/.exec(line))) {
      const [text, ...action] = diagramWirePipes(m[2]);
      out.blocks.push({ type: m[1].length === 1 ? "header" : "section", text: text || "", action: action.join(" · ") });
    } else if ((m = /^[-*]\s+(.+)$/.exec(line))) {
      // 按位置取：「名称 | | 右侧文字」= 没有说明、只有右侧文字
      const { kind, rest } = diagramGridKind(m[1]), [title, desc = "", ...right] = rest.split("|").map((x) => x.trim());
      if (!title) throw new Error("有一个列表行没写名称");
      const row = { title, desc, right: right.filter(Boolean).join(" · "), kind };
      if (last?.type === "list") last.rows.push(row); else out.blocks.push({ type: "list", rows: [row] });
    } else if (line.startsWith("[")) {
      out.blocks.push({ type: "buttons", items: diagramWireCells(line, "[", "]", "按钮").map((x) => ({ text: x.raw, primary: x.double })) });
    } else if (line.startsWith("{")) {
      out.blocks.push({ type: "stats", items: diagramWireCells(line, "{", "}", "数据卡").map((x) => {
        const { kind, rest } = diagramGridKind(x.raw), [label = "", ...value] = diagramWirePipes(rest);
        return { label, value: value.join(" · "), kind };
      }) });
    } else if ((m = /^[(（](.*)[)）]$/.exec(line))) out.blocks.push({ type: "input", text: m[1].trim() });
    else if ((m = /^tabs\s*[:：]\s*(.*)$/i.exec(line))) {
      const items = diagramWirePipes(m[1]).map((t) => ({ text: t.replace(/^\*|\*$/g, "").trim(), on: /^\*|\*$/.test(t) })).filter((t) => t.text);
      if (!items.length) throw new Error("tabs: 后面要写标签，用 | 分开");
      if (items.length > DIAGRAM_WF.maxTabs) throw new Error(`页内标签最多 ${DIAGRAM_WF.maxTabs} 个`);
      if (!items.some((t) => t.on)) items[0].on = true;
      out.blocks.push({ type: "tabs", items });
    } else out.blocks.push({ type: "text", text: line });
  }
  if (!out.blocks.length) throw new Error("线框图没有内容");
  if (out.blocks.length > DIAGRAM_WF.maxBlocks) throw new Error(`线框图太长（最多 ${DIAGRAM_WF.maxBlocks} 块），请拆成几张图`);
  return out;
}
function diagramWireLayout(model, W, c, measure) {
  const F = DIAGRAM_WF, Wd = Math.max(240, Math.min(F.maxW, W)), x0 = F.pad, w = Wd - F.pad * 2, right = x0 + w, parts = [];
  const wrap = (text, max, size, bold) => diagramGridWrap(text, Math.max(16, max), size, bold, measure);
  const text = (x, y, t, size, fill, anchor = "start", bold = false) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}"${bold ? ' font-weight="600"' : ""} text-anchor="${anchor}" fill="${fill}">${diagramGridEsc(t)}</text>`;
  const lines = (arr, x, top, size, lh, fill, anchor, bold) => arr.map((t, i) => text(x, top + i * lh + lh / 2, t, size, fill, anchor, bold)).join("");
  const rect = (x, y, bw, bh, r, fill, stroke) => `<rect x="${(x + 0.5).toFixed(1)}" y="${(y + 0.5).toFixed(1)}" width="${(bw - 1).toFixed(1)}" height="${(bh - 1).toFixed(1)}" rx="${r}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="1"` : ""}/>`;
  const line = (d) => `<path d="${d}" fill="none" stroke="${c.hair}" stroke-width="1"/>`;
  const kindColor = (k) => (k && c[k] ? c[k] : null);
  /** 右侧短文字：最多占 40% 宽 */
  const side = (t, size) => t ? Math.min(w * 0.4, Math.ceil(measure(t, size, false)) + 2) : 0;
  let y = F.pad;
  model.blocks.forEach((b, i) => {
    if (i) y += model.blocks[i - 1].type === "section" ? F.sectionGap : F.gap;
    if (b.type === "header" || b.type === "section") {
      const size = b.type === "header" ? F.h1 : F.h2, lh = b.type === "header" ? F.h1Line : F.h2Line, aw = side(b.action, F.title);
      const head = wrap(b.text, w - (aw ? aw + 12 : 0), size, true), act = b.action ? wrap(b.action, aw, F.title, false) : [];
      parts.push(lines(head, x0, y, size, lh, c.text, "start", true));
      if (act.length) parts.push(lines(act, right, y + (lh - F.titleLine) / 2, F.title, F.titleLine, b.type === "section" && c.info ? c.info : c.muted, "end"));
      y += Math.max(head.length * lh, act.length * F.titleLine);
    } else if (b.type === "list") {
      const tx = x0 + F.rowPadX + F.tile + 10, top = y, rows = b.rows.map((r) => {
        const rw = r.right ? side(r.right, F.desc + 1) : 12, max = right - F.rowPadX - rw - 10 - tx;
        const title = wrap(r.title, max, F.title, true), desc = r.desc ? wrap(r.desc, max, F.desc, false) : [], rt = r.right ? wrap(r.right, rw, F.desc + 1, false) : [];
        const h = Math.max(F.rowMin, F.rowPadY * 2 + title.length * F.titleLine + desc.length * F.descLine, F.rowPadY * 2 + rt.length * F.textLine);
        return { r, title, desc, rt, h };
      });
      const total = rows.reduce((n, r) => n + r.h, 0);
      parts.push(rect(x0, top, w, total, F.cardR, c.bg, c.hair));
      rows.forEach((row, j) => {
        const k = kindColor(row.r.kind), mid = y + row.h / 2, ty = mid - (row.title.length * F.titleLine + row.desc.length * F.descLine) / 2;
        if (j) parts.push(line(`M${tx},${y + 0.5}H${right}`));
        parts.push(`<rect class="wf-tile" x="${x0 + F.rowPadX}" y="${(mid - F.tile / 2).toFixed(1)}" width="${F.tile}" height="${F.tile}" rx="8" fill="${k ? c[`${row.r.kind}Pill`] : c.pill}"/>`);
        parts.push(text(x0 + F.rowPadX + F.tile / 2, mid, Array.from(row.r.title)[0] || "", F.title, k || c.muted, "middle", true));
        parts.push(lines(row.title, tx, ty, F.title, F.titleLine, c.text, "start", true), lines(row.desc, tx, ty + row.title.length * F.titleLine, F.desc, F.descLine, c.muted, "start"));
        if (row.rt.length) parts.push(lines(row.rt, right - F.rowPadX, mid - row.rt.length * F.textLine / 2, F.desc + 1, F.textLine, c.muted, "end"));
        else parts.push(`<path class="wf-chevron" d="M${right - F.rowPadX - 5},${(mid - 5).toFixed(1)}L${right - F.rowPadX},${mid.toFixed(1)}L${right - F.rowPadX - 5},${(mid + 5).toFixed(1)}" fill="none" stroke="${c.muted}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`);
        y += row.h;
      });
    } else if (b.type === "buttons" || b.type === "stats") {
      const n = b.items.length, cw = (w - (n - 1) * F.ctlGap) / n, pad = 12;
      const cells = b.items.map((it) => b.type === "buttons"
        ? { it, a: wrap(it.text, cw - pad * 2, F.title, it.primary), b: [] }
        : { it, a: wrap(it.label, cw - pad * 2, F.desc, false), b: it.value ? wrap(it.value, cw - pad * 2, F.h1, true) : [] });
      const h = b.type === "buttons"
        ? Math.max(F.ctlMin, ...cells.map((x) => x.a.length * F.titleLine + 20))
        : Math.max(...cells.map((x) => pad * 2 + x.a.length * F.descLine + (x.b.length ? 4 + x.b.length * F.h1Line : 0)));
      cells.forEach((x, j) => {
        const cx = x0 + j * (cw + F.ctlGap);
        if (b.type === "buttons") {
          parts.push(rect(cx, y, cw, h, F.ctlR, x.it.primary && c.info ? c.info : c.bg, x.it.primary && c.info ? null : c.hair));
          parts.push(lines(x.a, cx + cw / 2, y + (h - x.a.length * F.titleLine) / 2, F.title, F.titleLine, x.it.primary && c.info ? c.onAccent : c.text, "middle", x.it.primary));
        } else {
          const k = kindColor(x.it.kind);
          parts.push(rect(cx, y, cw, h, F.ctlR, c.bg, c.hair));
          parts.push(lines(x.a, cx + pad, y + pad, F.desc, F.descLine, c.muted, "start"));
          parts.push(lines(x.b, cx + pad, y + pad + x.a.length * F.descLine + 4, F.h1, F.h1Line, k || c.text, "start", true));
        }
      });
      y += h;
    } else if (b.type === "input") {
      const ph = wrap(b.text || " ", w - 24, F.title, false), h = Math.max(F.input, ph.length * F.titleLine + 18);
      parts.push(rect(x0, y, w, h, F.ctlR, c.bg, c.hair), lines(ph, x0 + 12, y + (h - ph.length * F.titleLine) / 2, F.title, F.titleLine, c.muted, "start"));
      y += h;
    } else if (b.type === "tabs") {
      const n = b.items.length, tw = w / n, cells = b.items.map((t) => ({ t, l: wrap(t.text, tw - 16, F.title, t.on) }));
      const h = Math.max(F.tab, ...cells.map((x) => x.l.length * F.titleLine + 12));
      cells.forEach((x, j) => {
        const tx = x0 + j * tw;
        if (x.t.on) parts.push(`<rect class="wf-tab-on" x="${(tx + 2).toFixed(1)}" y="${y}" width="${(tw - 4).toFixed(1)}" height="${h}" rx="${h / 2}" fill="${c.pill}"/>`);
        parts.push(lines(x.l, tx + tw / 2, y + (h - x.l.length * F.titleLine) / 2, F.title, F.titleLine, x.t.on ? c.text : c.muted, "middle", x.t.on));
      });
      y += h;
    } else if (b.type === "divider") {
      parts.push(line(`M${x0},${y + 0.5}H${right}`)); y += 1;
    } else {
      const l = wrap(b.text, w, F.text, false);
      parts.push(lines(l, x0, y, F.text, F.textLine, c.muted, "start")); y += l.length * F.textLine;
    }
  });
  const H = Math.ceil(y + F.pad);
  parts.unshift(`<rect class="wf-frame" x="0.5" y="0.5" width="${Wd - 1}" height="${H - 1}" rx="${F.frameR}" fill="${c.page}" stroke="${c.hair}" stroke-width="1"/>`);
  return diagramGridSvg(parts, Wd, H, c);
}

/** 网格图 / 线框图 → SVG 文本（theme.width 是布局宽度） */
function diagramGridRender(kind, source, theme, measure = diagramGridMeasure) {
  const c = diagramGridColors(theme), W = theme.width || 360;
  if (kind === "wireframe") { const model = diagramWireParse(source); return { caption: model.caption, svg: diagramWireLayout(model, W, c, measure) }; }
  const model = diagramGridParse(kind, source);
  return { caption: model.caption, svg: kind === "layers" ? diagramGridLayers(model, W, c, measure) : diagramGridFlow(model, W, c, measure) };
}
/** 布局宽度：卡片里图区的实际宽度，按 20px 分档（260–640）；还没有卡片时按窗口估一个，出图后按实际宽度校正 */
let diagramGridW = 0;
function diagramGridBucket(width) { return width > 0 ? Math.max(260, Math.min(640, Math.floor(width / 20) * 20)) : 0; }
function diagramGridWidth() {
  if (diagramGridW) return diagramGridW;
  const host = document.querySelector(".rt-transcript, main");
  return diagramGridBucket((host?.clientWidth || window.innerWidth || 390) - 32 - 26);
}

/**
 * 图注：Mermaid 开头 frontmatter 里的 title 不画进图（Mermaid 会把它画在图上方），改成卡片里图下面的一行灰字（V1.2）。
 * 返回 { caption, body }：body 是去掉 title 那一行后送去渲染的源码；frontmatter 只剩空行时整段去掉。
 */
function diagramSplitTitle(source) {
  const text = String(source || "");
  const m = /^\s*---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { caption: "", body: text };
  const lines = m[1].split(/\r?\n/);
  const at = lines.findIndex((line) => /^title\s*:/.test(line));
  if (at < 0) return { caption: "", body: text };
  const caption = lines[at].replace(/^title\s*:\s*/, "").trim().replace(/^(["'])(.*)\1$/, "$2").trim().slice(0, 200);
  lines.splice(at, 1);
  const rest = text.slice(m[0].length);
  return { caption, body: lines.some((line) => line.trim()) ? `---\n${lines.join("\n")}\n---\n${rest}` : rest };
}

/* ------------------------------ 渲染入口与缓存 ------------------------------ */

const diagramCache = new Map();
/** 失败结果保留这么久：生成中的消息每来一段增量都会重绘，坏图不能每次都重新渲染；过后（如渲染器临时没加载上）允许再试 */
const DIAGRAM_FAILURE_TTL = 60000;
/** Mermaid 与网格图跟随主题（网格图还带布局宽度）；SVG / PlantUML 与主题无关 */
function diagramThemeFor(kind, layoutWidth = 0) {
  if (kind === "mermaid") return diagramTheme();
  if (!diagramIsGrid(kind)) return null;
  const theme = diagramTheme(), width = layoutWidth || diagramGridWidth();
  return { ...theme, width, key: `${theme.key}:w${width}` };
}
function diagramThemed(kind) { return kind === "mermaid" || diagramIsGrid(kind); }
function diagramKey(kind, source, theme) { return `${kind}\0${theme ? theme.key : ""}\0${source}`; }
function diagramEntry(kind, source, width = 0) {
  const key = diagramKey(kind, source, diagramThemeFor(kind, width)), hit = diagramCache.get(key);
  if (hit && hit.failedAt && Date.now() - hit.failedAt > DIAGRAM_FAILURE_TTL) { diagramCache.delete(key); return undefined; }
  return hit;
}
/** 同一份源码（同一主题）只渲染一次；渲染好的结果可同步取回，消息重绘时缩略图不闪 */
function diagramCached(kind, source, width = 0) { return diagramEntry(kind, source, width)?.value; }
/** 最近失败过的同一份源码：直接给出原因，不再重新渲染 */
function diagramCachedError(kind, source, width = 0) { return diagramEntry(kind, source, width)?.error; }
/** width：网格图的布局宽度（卡片实际宽度档），不给就按估算 */
function diagramRender(kind, source, width = 0) {
  const theme = diagramThemeFor(kind, width), key = diagramKey(kind, source, theme), hit = diagramEntry(kind, source, width);
  if (hit) { diagramCache.delete(key); diagramCache.set(key, hit); return hit.promise; }
  const entry = { value: undefined, error: undefined, failedAt: 0, promise: null };
  entry.promise = (async () => {
    if (source.length > DIAGRAM_SOURCE_MAX) throw new Error("图表源码过长，不预览");
    if (diagramIsGrid(kind)) {
      const grid = diagramGridRender(kind, source, theme);
      return { ...diagramPrepare(grid.svg, theme.vars.background), caption: grid.caption, layoutWidth: theme.width };
    }
    const svg = kind === "svg" ? source : kind === "mermaid" ? await diagramMermaid(diagramSplitTitle(source).body, theme) : await diagramPlantuml(source);
    return diagramPrepare(svg, theme?.vars?.background || "#ffffff");
  })();
  entry.promise.then((value) => { entry.value = value; }, (error) => { entry.error = error; entry.failedAt = Date.now(); });
  diagramCache.set(key, entry);
  for (const [oldKey, old] of diagramCache) {
    if (diagramCache.size <= DIAGRAM_CACHE_MAX) break;
    diagramCache.delete(oldKey);
    old.value && URL.revokeObjectURL(old.value.thumbUrl);
  }
  return entry.promise;
}
function diagramErrorText(kind, error) {
  const message = String(error?.message || error || "").split("\n")[0].slice(0, 160);
  return error?.status === 501 ? message : `${diagramName(kind)}未能渲染${message ? `：${message}` : ""}，已显示源码`;
}

/* ------------------------------ 放大查看 ------------------------------ */

/** 可点开的缩略图 → 渲染结果；同一条消息里的其他图表可以左右切换 */
const diagramEntries = new WeakMap();
function diagramOpenZoom(trigger) {
  if (typeof openImageZoom !== "function") return;
  const scope = trigger.closest(".rt-row,.room-bubble,.file-preview-doc,.file-preview-body") || document;
  const buttons = [...scope.querySelectorAll("[data-diagram-zoom]")].filter((b) => diagramEntries.has(b));
  if (!buttons.includes(trigger)) buttons.push(trigger);
  const items = buttons.map((b) => { const e = diagramEntries.get(b); return { src: e.result.zoomUrl(), name: e.name }; });
  openImageZoom(items, buttons.indexOf(trigger));
  // 文件预览浮层是模态的（顶层），放大查看器要放进它里面才看得见
  const host = trigger.closest("dialog"), overlay = document.querySelector("body > .image-zoom");
  if (host && overlay) host.append(overlay);
}
function diagramKeepBottom(node) {
  const box = node.closest?.(".rt-transcript");
  if (box && typeof ui !== "undefined" && ui.rt?.atBottom) box.scrollTop = box.scrollHeight;
}

/* ------------------------------ 代码块：```mermaid ``` ------------------------------ */

/**
 * 图表代码块：圆角卡片里按原始大小显示图，右下角「源码」「复制」「放大」三个小图标。渲染失败（语法错误、没装 PlantUML）退回普通代码块并说明原因。
 * fallback(source) 返回普通代码块节点；opts.streaming = 这个代码块还没写完（没有结尾围栏），先显示源码。
 * 代码块一写完就出图，不等整条消息结束（生成式消息 V1.1 WP3）。
 */
const diagramCards = new WeakMap();
/** 卡片右下角的小图标（源码 / 复制 / 放大）：图形是固定的内置 SVG，不来自消息内容 */
const DIAGRAM_ICONS = {
  code: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/>',
  copy: '<rect x="5" y="5" width="8.5" height="8.5" rx="2"/><path d="M11 5V3.8A1.3 1.3 0 0 0 9.7 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v5.9A1.3 1.3 0 0 0 3.8 11H5"/>',
  zoom: '<path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"/>',
  caret: '<path d="M6 3.5 10.5 8 6 12.5"/>',
  done: '<path d="M3 8.5 6.5 12 13 4.5"/>'
};
function diagramIcon(name) {
  const icon = h("span", { class: "diagram-icon", "aria-hidden": "true" });
  icon.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${DIAGRAM_ICONS[name]}</svg>`;
  return icon;
}
function diagramTool(icon, name, attrs, onclick) {
  return h("button", { type: "button", ...attrs, class: `diagram-tool ${attrs.class || ""}`.trim(), "aria-label": name, title: name, onclick }, diagramIcon(icon));
}
async function diagramCopy(button, source) {
  let ok = true;
  try {
    if (typeof rtWriteClipboard === "function") await rtWriteClipboard(source); else await navigator.clipboard.writeText(source);
  } catch { ok = false; }
  if (typeof announce === "function") announce(ok ? "已复制图表源码" : "复制失败：浏览器不允许访问剪贴板");
  if (!ok) return;
  button.classList.add("copied"); button.replaceChildren(diagramIcon("done"));
  clearTimeout(button._diagramTimer);
  button._diagramTimer = setTimeout(() => { button.classList.remove("copied"); button.replaceChildren(diagramIcon("copy")); }, 1500);
}
/** 「查看源码」「复制源码」两个图标和展开的源码；重新出图（换主题）时保留源码的展开状态 */
function diagramSourceTools(box, source) {
  const open = box.querySelector(".diagram-source")?.hidden === false;
  const code = h("pre", { class: "diagram-source", hidden: !open }, h("code", {}, source));
  const toggle = diagramTool("code", open ? "收起源码" : "查看源码", { class: "diagram-source-toggle", "aria-expanded": String(open) }, () => {
    const show = code.hidden; code.hidden = !show; toggle.setAttribute("aria-expanded", String(show));
    const name = show ? "收起源码" : "查看源码"; toggle.setAttribute("aria-label", name); toggle.title = name;
  });
  const copy = diagramTool("copy", "复制源码", { class: "diagram-copy" }, () => diagramCopy(copy, source));
  return { code, toggle, copy };
}
/** 图按原始大小显示，比卡片宽时才缩到卡片宽；缩得太小（< 80%）时提示点开看大图 */
function diagramFit(box) {
  const img = box?.querySelector?.(".diagram-thumb img"), width = Number(box?.dataset?.width);
  if (!img || !img.clientWidth || !(width > 0)) return;
  box.toggleAttribute("data-wide", img.clientWidth < width * 0.8);
}
let diagramFitTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(diagramFitTimer);
  diagramFitTimer = setTimeout(() => {
    for (const box of document.querySelectorAll('.diagram-card[data-state="ready"]')) {
      const card = diagramCards.get(box);
      if (card) card.refits = 0;
      if (!diagramGridRefit(box)) diagramFit(box);
    }
  }, 150);
});
function diagramBlock(kind, source, lang, opts = {}) {
  const fallback = () => opts.fallback(source);
  if (opts.streaming) return fallback();
  if (kind === "mermaid" && diagramIsMindmap(source)) {
    // 脑图做成可以一层层展开的树；写法解析不了就照旧出 Mermaid 静态图（由 Mermaid 给出错误原因）
    let model = null;
    try { model = diagramMindParse(source); } catch { model = null; }
    if (model) return diagramMindBlock(source, model);
  }
  const box = h("div", { class: "diagram-card", "data-diagram-kind": kind, "data-state": "loading" });
  diagramCards.set(box, { kind, source, fallback });
  diagramPaint(box);
  return box;
}
/** 按当前主题给卡片出图；切换深浅色时再调一次。只认最后一次请求的结果，旧主题的异步结果不会盖掉新的。 */
function diagramPaint(box) {
  const card = diagramCards.get(box);
  if (!card) return;
  const { kind, source, fallback } = card, name = diagramName(kind), token = (card.token || 0) + 1;
  const width = diagramIsGrid(kind) ? card.gridWidth || diagramGridWidth() : 0;
  card.token = token;
  const current = () => diagramCards.get(box)?.token === token;
  const show = (result) => {
    if (!current()) return;
    const width = Math.round(result.width), height = Math.round(result.height);
    const img = h("img", { src: result.thumbUrl, alt: name, decoding: "async", draggable: "false", width, height });
    const thumb = h("button", { type: "button", class: "diagram-thumb", "data-diagram-zoom": "", "aria-label": `放大查看${name}`, title: "点击放大查看", onclick: (ev) => diagramOpenZoom(ev.currentTarget) }, img);
    diagramEntries.set(thumb, { result, name });
    const { code, toggle, copy } = diagramSourceTools(box, source);
    const zoom = diagramTool("zoom", "放大查看", {}, () => diagramOpenZoom(thumb));
    box.className = "diagram-card"; box.dataset.state = "ready"; box.dataset.width = String(width);
    if (diagramThemed(kind)) box.dataset.themed = ""; else delete box.dataset.themed;
    if (result.layoutWidth) box.dataset.layoutWidth = String(result.layoutWidth); else delete box.dataset.layoutWidth;
    const caption = kind === "mermaid" ? diagramSplitTitle(source).caption : result.caption || "";
    box.replaceChildren(thumb, ...(caption ? [h("p", { class: "diagram-caption" }, caption)] : []), h("div", { class: "diagram-foot" }, h("span", { class: "diagram-hint" }, "图比较宽，点开看大图"), h("span", { class: "diagram-actions" }, toggle, copy, zoom)), code);
    const settle = () => { if (diagramGridRefit(box)) return; diagramFit(box); diagramKeepBottom(box); };
    if (img.complete) requestAnimationFrame(settle); else img.addEventListener("load", settle, { once: true });
  };
  const failed = (error) => {
    if (!current()) return;
    box.dataset.state = "failed"; box.className = "diagram-card failed"; delete box.dataset.themed;
    box.replaceChildren(h("p", { class: "diagram-note", role: "status" }, diagramErrorText(kind, error)), fallback());
  };
  const cached = diagramCached(kind, source, width);
  if (cached) { show(cached); return; }
  const error = diagramCachedError(kind, source, width);
  if (error) { failed(error); return; }
  // 换主题时旧图先留着，新图好了再替换，不闪「正在渲染」
  if (box.dataset.state !== "ready") {
    box.replaceChildren(h("p", { class: "diagram-status", role: "status" }, `正在画${/^[\x00-\x7f]/.test(name) ? " " : ""}${name}…`));
  }
  diagramRender(kind, source, width).then(show, failed);
}
/* ------------------------------ 可折叠脑图：```mermaid mindmap ------------------------------ */

/*
 * Mermaid 的 mindmap 不出静态图，平台解析成一棵能一层层点开的树（DOM，文字一律当纯文本放进去，不放 HTML）：
 * - 默认只展开根节点的下一层；点有下级的节点展开 / 收起它的下一层，收起时右边显示有几项下级；底部「全部展开 / 全部收起」。
 * - 卡片窄（手机）是缩进列表，卡片宽（PC）是根在左、分支往右的脑图，靠 CSS 容器查询切换，同一份 DOM。
 * - 「放大查看」时才用 Mermaid 隔离页出一张完整的静态图；源码解析不了就照旧按 Mermaid 出静态图（错误原因由 Mermaid 给）。
 * - 展开状态按源码记住：生成中、列表刷新导致的消息重绘不会把用户点开的节点收回去。
 */
const DIAGRAM_MIND_SHAPES = [["((", "))"], ["))", "(("], ["{{", "}}"], ["(", ")"], [")", "("], ["[", "]"]];
const DIAGRAM_MIND_MAX = 500;
const DIAGRAM_FRONTMATTER = /^\s*---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
function diagramIsMindmap(source) {
  const first = String(source || "").replace(DIAGRAM_FRONTMATTER, "").split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith("%%"));
  return first === "mindmap";
}
/** 节点文字：去掉 id 和形状括号（root((文字))、id[文字]、id(文字)…）、引号与 Markdown 记号；<br/> 分行，第一行是标题、后面是说明 */
function diagramMindText(raw) {
  let text = raw.replace(/\s+:::[\w -]+$/, "").trim();
  for (const [open, close] of DIAGRAM_MIND_SHAPES) {
    const at = text.indexOf(open);
    if (at < 0 || /\s/.test(text.slice(0, at)) || !text.endsWith(close) || text.length < at + open.length + close.length) continue;
    text = text.slice(at + open.length, text.length - close.length).trim();
    break;
  }
  text = text.replace(/^"([\s\S]*)"$/, "$1").replace(/^`([\s\S]*)`$/, "$1");
  const lines = text.replace(/<br\s*\/?>/gi, "\n").replace(/\*\*([^*\n]+)\*\*/g, "$1").split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.length ? lines : [text];
}
/** 按缩进建树（和 Mermaid 同一规则：上级 = 前面最近一个缩进更少的节点）；返回 { caption, root }，写法不对抛错 */
function diagramMindParse(source) {
  const { caption, body } = diagramSplitTitle(source);
  const stack = [];
  let header = false, root = null, count = 0;
  for (const line of body.replace(DIAGRAM_FRONTMATTER, "").split(/\r?\n/)) {
    const raw = line.replace(/\t/g, "    ").replace(/\s+$/, ""), text = raw.trim();
    if (!text || text.startsWith("%%")) continue;
    if (!header) { if (text !== "mindmap") throw new Error("不是脑图"); header = true; continue; }
    // 图标、样式类单独一行，挂在上一个节点上，树里不显示
    if (text.startsWith("::icon(") || text.startsWith(":::")) continue;
    if (++count > DIAGRAM_MIND_MAX) throw new Error("脑图节点太多");
    const indent = raw.length - raw.trimStart().length, node = { lines: diagramMindText(text), kids: [] };
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    if (stack.length) stack[stack.length - 1].node.kids.push(node);
    else if (root) throw new Error("脑图只能有一个根节点");
    else root = node;
    stack.push({ indent, node });
  }
  if (!root) throw new Error("脑图是空的");
  return { caption, root };
}
/** 每份源码点开了哪些节点（节点路径 "0"、"0.2"…）；默认只展开根节点 */
const diagramMindOpen = new Map();
function diagramMindState(source) {
  const open = diagramMindOpen.get(source) || new Set(["0"]);
  diagramMindOpen.delete(source); diagramMindOpen.set(source, open);
  while (diagramMindOpen.size > DIAGRAM_CACHE_MAX) diagramMindOpen.delete(diagramMindOpen.keys().next().value);
  return open;
}
function diagramMindNode(node, path, depth, open, changed) {
  const [title, ...desc] = node.lines;
  const text = h("span", { class: "mm-text" }, h("span", { class: "mm-title" }, title), desc.map((line) => h("span", { class: "mm-desc" }, line)));
  const item = h("li", { class: "mm-node", "data-depth": String(Math.min(depth, 2)) });
  if (!node.kids.length) {
    item.append(h("span", { class: "mm-label" }, h("span", { class: "mm-dot", "aria-hidden": "true" }), text));
    return item;
  }
  const expanded = open.has(path);
  const kids = h("ul", { class: "mm-kids", hidden: !expanded }, node.kids.map((kid, i) => diagramMindNode(kid, `${path}.${i}`, depth + 1, open, changed)));
  const caret = diagramIcon("caret");
  caret.classList.add("mm-caret");
  const button = h("button", { type: "button", class: "mm-label", "aria-expanded": String(expanded), "data-path": path },
    caret, text, h("span", { class: "mm-count", "aria-hidden": "true" }, String(node.kids.length)));
  button.addEventListener("click", () => { diagramMindSet(button, kids.hidden, open); changed(); });
  item.append(button, kids);
  return item;
}
function diagramMindSet(button, show, open) {
  const kids = button.nextElementSibling;
  if (kids) kids.hidden = !show;
  button.setAttribute("aria-expanded", String(show));
  if (show) open.add(button.dataset.path); else open.delete(button.dataset.path);
}
function diagramMindBlock(source, model) {
  const name = "脑图", open = diagramMindState(source);
  const box = h("div", { class: "diagram-card", "data-diagram-kind": "mindmap", "data-state": "ready" });
  const all = h("button", { type: "button", class: "btn-link mm-all" });
  const buttons = () => [...tree.querySelectorAll("button.mm-label")];
  // 只有根节点能展开（下面全是叶子）时不需要「全部展开」
  const sync = () => {
    const list = buttons(), full = list.every((b) => b.getAttribute("aria-expanded") === "true");
    all.hidden = list.length < 2;
    all.textContent = full ? "全部收起" : "全部展开";
  };
  const tree = h("ul", { class: "mm-tree", "aria-label": name }, diagramMindNode(model.root, "0", 0, open, sync));
  all.addEventListener("click", () => {
    const full = all.textContent === "全部收起";
    // 收起 = 回到默认（只展开根节点的下一层），不是整棵收成一个点
    for (const b of buttons()) diagramMindSet(b, full ? b.dataset.path === "0" : true, open);
    sync();
  });
  sync();
  const { code, toggle, copy } = diagramSourceTools(box, source);
  const zoom = diagramTool("zoom", "放大查看", {}, async (ev) => {
    const button = ev.currentTarget;
    if (button.getAttribute("aria-busy") === "true") return;
    button.setAttribute("aria-busy", "true");
    try {
      // 放大看的是 Mermaid 出的整张静态图（全部展开），按需才渲染
      diagramEntries.set(button, { result: await diagramRender("mermaid", source), name });
      button.setAttribute("data-diagram-zoom", "");
      diagramOpenZoom(button);
    } catch (error) {
      if (typeof announce === "function") announce(`脑图大图没能生成：${String(error?.message || error || "").split("\n")[0].slice(0, 80)}`);
    } finally { button.removeAttribute("aria-busy"); }
  });
  box.append(h("div", { class: "mm-scroll" }, tree), ...(model.caption ? [h("p", { class: "diagram-caption" }, model.caption)] : []),
    h("div", { class: "diagram-foot" }, all, h("span", { class: "diagram-actions" }, toggle, copy, zoom)), code);
  return box;
}

const DIAGRAM_THEMED_CARDS = '.diagram-card[data-diagram-kind="mermaid"], .diagram-card[data-diagram-kind="layers"], .diagram-card[data-diagram-kind="flow"], .diagram-card[data-diagram-kind="wireframe"]';
/** 深浅色变了：页面上的 Mermaid / 网格图 / 线框图卡片按新主题重新出图 */
function diagramThemeChanged() {
  const before = diagramThemeCache?.key;
  diagramThemeCache = null;
  if (before === diagramTheme().key) return;
  for (const box of document.querySelectorAll(DIAGRAM_THEMED_CARDS)) diagramPaint(box);
}
/** 网格图按卡片实际宽度排版：出图后发现宽度档变了（首次估算不准、窗口变了）就记下新宽度并重排；返回是否重排了 */
function diagramGridRefit(box) {
  const used = Number(box?.dataset?.layoutWidth), thumb = box?.querySelector?.(".diagram-thumb"), card = diagramCards.get(box);
  if (!used || !card || !thumb?.isConnected || !thumb.clientWidth) return false;
  const width = diagramGridBucket(thumb.clientWidth);
  // 图区宽度不随图片变，正常一次就对齐；连续重排设上限，防止某种容器里来回跳
  if (!width || width === used || (card.refits || 0) >= 3) return false;
  card.gridWidth = diagramGridW = width; card.refits = (card.refits || 0) + 1;
  diagramPaint(box);
  return true;
}
if (typeof MutationObserver === "function") new MutationObserver(diagramThemeChanged).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
if (window.matchMedia) window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", diagramThemeChanged);

/* ------------------------------ 文件引用：.svg / .mmd / .puml 的缩略图胶囊 ------------------------------ */

/**
 * 文件引用胶囊的图表版本：读到文件并渲染出来后，胶囊里直接显示缩略图，点击放大查看；
 * 读不到 / 渲染不了（文件过大、语法错误、没装 PlantUML）就当普通文件胶囊，点击走文件预览。
 * 只有能定位文件所属会话 / 群聊的消息才会读文件。
 */
function diagramFileChip(reference, context, kind) {
  const type = fileType(reference.path), name = reference.path.split("/").pop(), label = reference.label || name;
  const base = fileBase(context);
  const placeholder = h("span", { class: "file-chip-thumb", "aria-hidden": "true" }, fileIcon(type));
  const chip = h("button", { type: "button", class: "file-chip file-chip-diagram", "data-file-type": type, "data-file-path": reference.path, "data-diagram-state": "idle", title: reference.path, "aria-label": `预览 ${label}：${reference.path}` },
    placeholder, h("span", { class: "file-chip-label" }, label), reference.line ? h("span", { class: "file-chip-line" }, `:${reference.line}`) : null);
  let loading = null;
  const load = () => loading ||= (async () => {
    chip.dataset.diagramState = "loading";
    const query = new URLSearchParams({ path: reference.path, ...(context?.memberId ? { memberId: context.memberId } : {}) });
    const data = await api(`${base}/file-preview?${query}`);
    if (data.mode !== "text" || data.truncated) throw new Error("文件无法作为图表预览");
    const result = await diagramRender(kind, data.text);
    const img = h("img", { src: result.thumbUrl, alt: label, decoding: "async", draggable: "false" });
    placeholder.replaceChildren(img); placeholder.classList.add("ready");
    diagramEntries.set(chip, { result, name });
    chip.setAttribute("data-diagram-zoom", ""); chip.dataset.diagramState = "ready";
    chip.setAttribute("aria-label", `放大查看 ${label}：${reference.path}`);
    if (img.complete) diagramKeepBottom(chip); else img.addEventListener("load", () => diagramKeepBottom(chip), { once: true });
    return result;
  })().catch(() => { chip.dataset.diagramState = "failed"; chip.classList.remove("file-chip-diagram"); return null; });
  chip.addEventListener("click", async (ev) => {
    const trigger = ev.currentTarget;
    const result = await load();
    if (result) diagramOpenZoom(trigger); else openFilePreview(reference, context, trigger);
  });
  // 进入视野才读文件：长对话里不会一次读完所有被提到的图
  if (typeof IntersectionObserver === "function") {
    const watcher = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { watcher.disconnect(); void load(); } }, { rootMargin: "300px" });
    watcher.observe(chip);
  } else void load();
  return chip;
}
