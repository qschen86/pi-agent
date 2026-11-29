"use strict";
/* 长按（手机）/ 右键（电脑）页面上的任意元素，菜单里点「改造」：
 * 把元素所在的可视页面截成图、其余部分压暗、元素描一圈高亮，在上面划线与写备注；
 * 确认后作为附件带去「新建会话」，输入框预填一行「改造对象：页面 · 元素」，用户补需求或直接发送。
 *
 * 约定（2026-11-19 待办确认）：
 * · 已有自己的长按手势的地方保持原样（会话行、待办卡片、输入区加号拍照、图片气泡）；
 * · 截图只截元素所在的可视区域，不做整页拼接；
 * · 正文选字优先：一旦起了选区，这次长按就是「选字复制」，不弹改造菜单。
 */
(() => {
  const LONG_PRESS_MS = 500, MOVE_PX = 10;
  const SKIP = "dialog, .image-zoom, .rt-lightbox, .notes-composer, .rt-attachment-add, .image-intake-bubble, .rt-li, .note-entry, [data-pi-remodel-skip]";
  const EDITABLE = "input, textarea, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']";
  const SKIP_CAPTURE = ".pi-remodel-busy, .pi-remodel-menu, .pi-remodel-editor, [data-pi-remodel-skip]";
  const PEN = "#ff3b30";
  const VIEW_LABEL = { rt: "会话", notes: "待办记录", artifacts: "全部产物", resources: "外部资源", memory: "记忆", settings: "设置", ledger: "股票账户", communications: "通讯录", "web-x": "AI浏览器", "open-source-release": "开源发布", "position-guard": "股票持仓" };

  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const selectionActive = () => { try { return !window.getSelection()?.isCollapsed; } catch { return false; } };
  const isEditable = (node) => node instanceof Element && !!node.closest(EDITABLE);
  const accent = () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#534ab7";
  const pageBg = () => getComputedStyle(document.body).backgroundColor || "#f5f4fa";

  /* ---------------------------- 元素与页面的名字 ---------------------------- */

  /** 菜单标题和会话上下文里的元素名：首选读屏名，其次可见文字，最后退成标签 / 类名。 */
  function piRemodelElementLabel(el) {
    if (!(el instanceof Element)) return "元素";
    const tag = el.tagName.toLowerCase();
    const aria = (el.getAttribute("aria-label") || "").trim();
    if (aria) return piRemodelShort(aria);
    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    if (tag === "img") return piRemodelShort(el.getAttribute("alt") || "图片");
    if (tag === "input") return piRemodelShort(el.getAttribute("placeholder") || el.getAttribute("title") || (el.type === "search" ? "搜索框" : "输入框"));
    if (tag === "textarea") return piRemodelShort(el.getAttribute("placeholder") || "文本框");
    if (tag === "select") return piRemodelShort(el.getAttribute("title") || "下拉选择");
    const title = (el.getAttribute("title") || "").trim();
    if (text) return piRemodelShort(text);
    if (title) return piRemodelShort(title);
    const cls = String(el.className || "").split(/\s+/).filter(Boolean)[0];
    return cls ? piRemodelShort(cls) : ({ button: "按钮", a: "链接", svg: "图标", canvas: "画布", video: "视频" })[tag] || "元素";
  }
  function piRemodelShort(text) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    return clean.length > 20 ? `${clean.slice(0, 20)}…` : clean;
  }
  /** 页面名：底栏按钮的读屏名；会话详情再带上会话标题。 */
  function piRemodelPageLabel() {
    const view = (window.ui && ui.view) || "";
    const tab = view ? document.querySelector(`.tab[data-view="${CSS.escape(view)}"]`) : null;
    const base = (tab?.getAttribute("aria-label") || tab?.getAttribute("title")?.split("（")[0] || VIEW_LABEL[view] || "").trim()
      || (location.hash.replace(/^#\/?/, "").split("/")[0] || "") || "当前页面";
    const detail = view === "rt" ? (document.querySelector(".rt-title-text, .rt-title")?.textContent || "").trim() : "";
    return detail ? `${base}「${piRemodelShort(detail)}」` : base;
  }

  /** 手指按住的元素：行内元素往上收到最近的块级容器，免得只圈住半行字。 */
  function piRemodelPickElement(target) {
    let el = target instanceof Element ? target : null;
    if (!el) return null;
    for (let i = 0; i < 3 && el.parentElement && el.parentElement !== document.body; i++) {
      if (!["inline", "contents"].includes(getComputedStyle(el).display)) break;
      el = el.parentElement;
    }
    if (!el.isConnected || el === document.documentElement || el === document.body) return null;
    const rect = el.getBoundingClientRect();
    return rect.width && rect.height ? el : null;
  }

  /* ------------------------------ 长按 / 右键 ------------------------------ */

  let press = null, firedAt = 0, firedEl = null;

  function clearPress() {
    if (!press) return;
    clearTimeout(press.timer);
    document.removeEventListener("selectionchange", watchSelection, true);
    window.removeEventListener("scroll", clearPress, true);
    press = null;
  }
  function watchSelection() { if (selectionActive()) clearPress(); }

  function fire() {
    if (!press) return;
    const target = press.el;
    clearPress();
    if (!target.isConnected || selectionActive()) return;
    // 已经有弹层开着（图片放大、确认卡、别的菜单）：不叠第二层
    if (document.querySelector("dialog[open]")) return;
    try { navigator.vibrate?.(12); } catch { /* 没有 Vibration API 的浏览器跳过 */ }
    firedAt = Date.now(); firedEl = target;
    piRemodelMenuOpen(target);
  }

  document.addEventListener("pointerdown", (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    if (ev.pointerType === "mouse") return; // 鼠标走右键，长按会和拖拽、选字打架
    const target = ev.target;
    if (!(target instanceof Element) || target.closest(SKIP)) return;
    if (ev.pointerType !== "pen" && window.piOtherTouchDown?.(ev)) return; // 三指截图等系统手势
    if (document.querySelector("dialog[open]")) return;
    const el = piRemodelPickElement(target);
    if (!el) return;
    clearPress();
    press = { pointerId: ev.pointerId, pointerType: ev.pointerType, x: ev.clientX, y: ev.clientY, el, timer: setTimeout(fire, LONG_PRESS_MS) };
    document.addEventListener("selectionchange", watchSelection, true);
    window.addEventListener("scroll", clearPress, true);
  }, true);

  document.addEventListener("pointermove", (ev) => {
    if (!press || ev.pointerId !== press.pointerId) return;
    if (Math.abs(ev.clientX - press.x) > MOVE_PX || Math.abs(ev.clientY - press.y) > MOVE_PX) clearPress();
  }, true);
  document.addEventListener("pointerup", clearPress, true);
  document.addEventListener("pointercancel", clearPress, true);
  document.addEventListener("pointerdown", (ev) => { if (press && ev.pointerId !== press.pointerId && ev.pointerType === "touch") clearPress(); }, true);

  // 长按松手后浏览器补发的那次 click：只拦按下的元素自己，别顺手触发按钮
  document.addEventListener("click", (ev) => {
    if (!firedAt || Date.now() - firedAt > 1500) return;
    firedAt = 0;
    if (firedEl && ev.target instanceof Element && (firedEl === ev.target || firedEl.contains(ev.target))) { ev.preventDefault(); ev.stopPropagation(); }
  }, true);

  document.addEventListener("contextmenu", (ev) => {
    // 系统的长按菜单先于我们的计时到达：手指没动过就是长按，就地接管
    if (press && (press.pointerType === "touch" || press.pointerType === "pen")) { ev.preventDefault(); fire(); return; }
    if (firedAt && Date.now() - firedAt < 1500) { ev.preventDefault(); return; }
    const target = ev.target;
    if (!(target instanceof Element) || target.closest(SKIP)) return;
    // 正文选字 / 输入框里右键仍是系统的选择与复制菜单
    if (isEditable(target) || selectionActive()) return;
    if (document.querySelector("dialog[open]")) return;
    const el = piRemodelPickElement(target);
    if (!el) return;
    ev.preventDefault();
    piRemodelMenuOpen(el, { x: ev.clientX, y: ev.clientY });
  }, true);

  /* -------------------------------- 菜单 -------------------------------- */

  function piRemodelMenuOpen(el, at) {
    document.querySelectorAll("dialog.pi-remodel-menu").forEach((d) => d.remove());
    const label = piRemodelElementLabel(el);
    const opened = Date.now();
    const close = () => { try { dialog.close(); } catch { /* 已经关了 */ } dialog.remove(); };
    const start = h("button", {
      type: "button", class: "pi-remodel-menu-item", role: at ? "menuitem" : null, "data-key": "pi-remodel-start",
      onclick: () => { close(); void piRemodelStart(el); }
    }, "改造");
    const dialog = h("dialog", { class: `pi-remodel-menu${at ? " at-point" : ""}`, "aria-label": `元素操作：${label}` },
      h("div", { class: "pi-remodel-menu-body", role: at ? "menu" : null },
        h("p", { class: "pi-remodel-menu-title" }, `改造：${label}`),
        h("p", { class: "pi-remodel-menu-hint" }, "截图这个元素，划线或写备注后带去新建会话"),
        start,
        at ? null : h("button", { type: "button", class: "pi-remodel-menu-item cancel", onclick: close }, "取消")));
    dialog.addEventListener("cancel", (ev) => { ev.preventDefault(); close(); });
    // 触屏长按的手指刚抬起时不算点空白处；电脑右键菜单没有这个问题
    dialog.addEventListener("click", (ev) => { if (ev.target === dialog && (at || Date.now() - opened > 350)) close(); });
    if (at) dialog.addEventListener("contextmenu", (ev) => { ev.preventDefault(); if (ev.target === dialog) close(); });
    document.body.append(dialog);
    dialog.showModal();
    if (at) {
      const box = dialog.getBoundingClientRect(), gap = 8;
      dialog.style.left = `${Math.max(gap, Math.min(at.x, window.innerWidth - box.width - gap))}px`;
      dialog.style.top = `${Math.max(gap, Math.min(at.y, window.innerHeight - box.height - gap))}px`;
    }
    start.focus();
  }

  /* ------------------------------- 截图 ------------------------------- */

  /** 元素所在的可滚动容器：没有就整页（window）。 */
  function piRemodelScrollBox(el) {
    let node = el.parentElement;
    while (node && node !== document.body && node !== document.documentElement) {
      const style = getComputedStyle(node);
      if (/(auto|scroll)/.test(`${style.overflowY} ${style.overflow}`) && node.scrollHeight > node.clientHeight + 2) return node;
      node = node.parentElement;
    }
    return null;
  }

  /** 元素自己或祖先里有 fixed / sticky：截图平移后位置会和视觉位置对不上。 */
  function piRemodelPositionKind(el) {
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      const position = getComputedStyle(node).position;
      if (position === "fixed" || position === "sticky") return position;
    }
    return "";
  }

  /** 只往当前路径里加一段圆角矩形；beginPath 由调用方负责（压暗时要和整块画布组成 evenodd 洞）。 */
  function roundRect(g, x, y, w, hgt, r) {
    const radius = Math.max(0, Math.min(r, w / 2, hgt / 2));
    g.moveTo(x + radius, y);
    g.arcTo(x + w, y, x + w, y + hgt, radius);
    g.arcTo(x + w, y + hgt, x, y + hgt, radius);
    g.arcTo(x, y + hgt, x, y, radius);
    g.arcTo(x, y, x + w, y, radius);
    g.closePath();
  }

  /** 压暗元素以外的部分，并给元素描一圈高亮：截图里「背景还是整个页面」，只有目标亮着。 */
  function piRemodelHighlight(g, canvas, rect) {
    // 元素可能有一部分在截图外：裁到画布范围内再挖洞
    const x = Math.max(0, Math.min(canvas.width, rect.x));
    const y = Math.max(0, Math.min(canvas.height, rect.y));
    const x2 = Math.max(0, Math.min(canvas.width, rect.x + rect.w));
    const y2 = Math.max(0, Math.min(canvas.height, rect.y + rect.h));
    const w = x2 - x, hgt = y2 - y;
    g.save();
    if (w > 0 && hgt > 0) {
      const radius = Math.min(14, w / 2, hgt / 2);
      g.beginPath();
      g.rect(0, 0, canvas.width, canvas.height);
      roundRect(g, x, y, w, hgt, radius);
      g.fillStyle = "rgba(10, 8, 32, .55)";
      g.fill("evenodd");
      g.strokeStyle = "rgba(255, 255, 255, .92)";
      g.lineWidth = 4;
      g.beginPath();
      roundRect(g, x, y, w, hgt, radius);
      g.stroke();
      g.strokeStyle = accent();
      g.lineWidth = 2;
      g.beginPath();
      roundRect(g, x, y, w, hgt, radius);
      g.stroke();
    } else {
      g.fillStyle = "rgba(10, 8, 32, .55)";
      g.fillRect(0, 0, canvas.width, canvas.height);
    }
    g.restore();
  }

  /**
   * 截当前可视区域：先把元素滚进视野，再截它所在的滚动容器（没有就整页）。
   * 元素矩形换算成图片坐标后压暗其余部分。截图失败时降级成只截元素本身。
   * @returns {Promise<{canvas: HTMLCanvasElement, hole: {x:number,y:number,w:number,h:number}}>}
   */
  async function piRemodelCapture(el) {
    const htmlToImage = await loadCapture();
    if (!el.isConnected) throw new Error("这个元素已经不在页面上了，请重新长按");
    const view = el.getBoundingClientRect();
    if (view.top < 8 || view.bottom > window.innerHeight - 8 || view.left < 0 || view.right > window.innerWidth) {
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      await nextFrame();
    }
    if (!el.isConnected) throw new Error("这个元素已经不在页面上了，请重新长按");
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) throw new Error("这个元素现在不可见，换个地方长按试试");
    const positioned = piRemodelPositionKind(el);
    // 固定定位的元素跟着视口走，按它所在的滚动容器截反而会把它裁掉
    const box = positioned === "fixed" ? null : piRemodelScrollBox(el);
    const node = box || document.documentElement;
    // 整页滚动时用视口尺寸：root 的 clientHeight 会跟着内容高度变，不是可视高度
    const width = box ? box.clientWidth : window.innerWidth;
    const height = box ? box.clientHeight : window.innerHeight;
    const offsetX = box ? box.scrollLeft : (window.scrollX || 0);
    const offsetY = box ? box.scrollTop : (window.scrollY || 0);
    let base = null;
    try {
      base = await htmlToImage.toCanvas(node, {
        width, height, pixelRatio: 1, skipFonts: true, fontEmbedCSS: "", skipAutoScale: true,
        backgroundColor: pageBg(),
        style: { transform: `translate(${-offsetX}px, ${-offsetY}px)`, transformOrigin: "top left" },
        filter: (n) => !(n instanceof Element && n.matches(SKIP_CAPTURE))
      });
    } catch { base = null; }
    const canvas = document.createElement("canvas");
    if (base && base.width && base.height) {
      canvas.width = base.width; canvas.height = base.height;
      const g = canvas.getContext("2d");
      g.drawImage(base, 0, 0);
      const origin = box ? box.getBoundingClientRect() : { left: 0, top: 0 };
      const hole = {
        x: rect.left - origin.left - (box ? box.clientLeft : 0),
        y: rect.top - origin.top - (box ? box.clientTop : 0),
        w: rect.width, h: rect.height
      };
      // 固定 / 吸附定位的元素在截图里会跟着内容平移（克隆上加了 transform），位置对不上：
      // 把它单独截一张，按元素当前的真实位置贴回去。
      if (positioned) {
        try {
          const patch = await htmlToImage.toCanvas(el, { pixelRatio: 1, skipFonts: true, fontEmbedCSS: "", skipAutoScale: true, backgroundColor: "transparent" });
          if (patch?.width && patch?.height) g.drawImage(patch, hole.x, hole.y, hole.w, hole.h);
        } catch { /* 贴不回去也只是位置差一点，不挡主流程 */ }
      }
      piRemodelHighlight(g, canvas, hole);
      return { canvas, hole };
    }
    // 降级：这个页面截不了整屏（跨域图 / 画布 / 超长 DOM），就只把元素本身放到页面底色上
    const only = await htmlToImage.toCanvas(el, { pixelRatio: 1, skipFonts: true, fontEmbedCSS: "", skipAutoScale: true, backgroundColor: pageBg() });
    if (!only || !only.width || !only.height) throw new Error("这个页面暂时截不了图，请稍后再试");
    const pad = 24, maxW = 900, scale = Math.min(1, (maxW - pad * 2) / only.width);
    const w = Math.max(1, Math.round(only.width * scale)), hgt = Math.max(1, Math.round(only.height * scale));
    canvas.width = w + pad * 2; canvas.height = hgt + pad * 2;
    const g = canvas.getContext("2d");
    g.fillStyle = pageBg(); g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(only, pad, pad, w, hgt);
    piRemodelHighlight(g, canvas, { x: pad, y: pad, w, h: hgt });
    return { canvas, hole: { x: pad, y: pad, w, h: hgt }, degraded: true };
  }

  /* html-to-image 不在首屏包里（只有分享图用）：改造时先按路由清单把分享图模块拉起来，
     它自带 html-to-image；没走上路由（开发服务器、单独静态目录）就退回 vendor 那份。 */
  let captureLoading = null;
  function loadCapture() {
    if (window.htmlToImage) return Promise.resolve(window.htmlToImage);
    if (!captureLoading) {
      captureLoading = (async () => {
        if (window.piRouteModules?.has("share-image-renderer")) await window.piRouteModules.ensure("share-image-renderer").catch(() => undefined);
        if (window.htmlToImage) return window.htmlToImage;
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "/vendor/html-to-image.js";
          script.async = true;
          script.onload = resolve;
          script.onerror = () => reject(new Error("截图组件没加载成功，请检查网络后重试"));
          document.head.append(script);
        });
        if (!window.htmlToImage) throw new Error("截图组件加载失败，请重试");
        return window.htmlToImage;
      })().catch((error) => { captureLoading = null; throw error; });
    }
    return captureLoading;
  }

  function piRemodelBusyOpen() {
    const dialog = h("dialog", { class: "pi-remodel-busy", "data-pi-remodel-skip": "", "aria-label": "正在准备截图" },
      h("p", {}, "正在准备截图…"));
    document.body.append(dialog);
    try { dialog.showModal(); } catch { /* 极老浏览器直接显示 */ }
    return { close: () => { try { dialog.close(); } catch { /* 已经关了 */ } dialog.remove(); } };
  }

  async function piRemodelStart(el) {
    if (!el || !el.isConnected) { if (typeof announce === "function") announce("这个元素已经不在页面上了，请重新长按"); return; }
    const busy = piRemodelBusyOpen();
    let shot;
    try { shot = await piRemodelCapture(el); }
    catch (error) { busy.close(); if (typeof announce === "function") announce(error?.message || "截图失败，请重试"); return; }
    busy.close();
    piRemodelEditor(el, shot);
  }

  /* ------------------------------ 标注编辑器 ------------------------------ */

  function renameFile(label) {
    return String(label || "元素").replace(/[\\/:*?"<>|\n\r]+/g, "").slice(0, 20) || "元素";
  }

  function wrapText(g, text, maxWidth) {
    const lines = [];
    let line = "";
    for (const ch of [...String(text)]) {
      if (ch === "\n") { lines.push(line); line = ""; continue; }
      const next = line + ch;
      if (line && g.measureText(next).width > maxWidth) { lines.push(line); line = ch; } else line = next;
    }
    if (line) lines.push(line);
    return lines.slice(0, 6);
  }

  function drawStroke(g, action) {
    const points = action.points;
    if (!points.length) return;
    g.strokeStyle = action.color || PEN;
    g.lineWidth = action.width || 3.5;
    g.lineCap = "round"; g.lineJoin = "round";
    if (points.length === 1) {
      g.fillStyle = action.color || PEN;
      g.beginPath(); g.arc(points[0].x, points[0].y, (action.width || 3.5) / 2, 0, Math.PI * 2); g.fill();
      return;
    }
    g.beginPath();
    g.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) g.lineTo(points[i].x, points[i].y);
    g.stroke();
  }

  function drawNote(g, action, canvas) {
    const padX = 8, padY = 5, lineH = 18;
    g.save();
    g.font = '600 13px -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif';
    const maxW = Math.min(260, Math.max(120, canvas.width - action.x - 12));
    const lines = wrapText(g, action.text, maxW - padX * 2);
    const width = Math.min(maxW, Math.max(...lines.map((line) => g.measureText(line).width)) + padX * 2);
    const height = lines.length * lineH + padY * 2;
    const x = Math.max(4, Math.min(action.x, canvas.width - width - 4));
    const y = Math.max(4, Math.min(action.y, canvas.height - height - 4));
    g.fillStyle = "rgba(26, 22, 58, .94)";
    g.beginPath();
    roundRect(g, x, y, width, height, 8); g.fill();
    g.strokeStyle = "rgba(255, 255, 255, .3)"; g.lineWidth = 1; g.stroke();
    g.fillStyle = "#fff"; g.textBaseline = "top";
    lines.forEach((line, i) => g.fillText(line, x + padX, y + padY + i * lineH));
    g.restore();
  }

  /** 全屏标注：划线 / 备注 / 撤销 / 清空，确认后把合成好的 PNG 带进新建会话。 */
  function piRemodelEditor(el, shot) {
    const label = piRemodelElementLabel(el);
    const page = piRemodelPageLabel();
    const base = shot.canvas;
    const actions = [];
    let tool = "pen", stroke = null, noteAt = null;

    const canvas = h("canvas", { class: "pi-remodel-canvas", width: base.width, height: base.height, "aria-label": `${label} 的截图，可以划线或写备注` });
    const g = canvas.getContext("2d");
    const input = h("input", { type: "text", class: "pi-remodel-note-input", placeholder: "写备注，回车确认", "aria-label": "备注内容", maxlength: "80", autocomplete: "off" });
    input.hidden = true;
    const stage = h("div", { class: "pi-remodel-stage" }, canvas, input);

    const penButton = h("button", { type: "button", class: "pi-remodel-tool", "data-tool": "pen", "aria-pressed": "true", onclick: () => setTool("pen") }, "划线");
    const noteButton = h("button", { type: "button", class: "pi-remodel-tool", "data-tool": "note", "aria-pressed": "false", onclick: () => setTool("note") }, "备注");
    const undoButton = h("button", { type: "button", class: "pi-remodel-tool", "data-act": "undo", disabled: true, onclick: undo }, "撤销");
    const clearButton = h("button", { type: "button", class: "pi-remodel-tool", "data-act": "clear", disabled: true, onclick: clearAll }, "清空");
    const tools = h("div", { class: "pi-remodel-tools", role: "toolbar", "aria-label": "标注工具" }, penButton, noteButton, undoButton, clearButton);

    const top = h("div", { class: "pi-remodel-top" },
      h("button", { type: "button", class: "pi-remodel-close", "aria-label": "关闭改造", onclick: () => close() }, "×"),
      h("div", { class: "pi-remodel-head-text" },
        h("p", { class: "pi-remodel-title" }, `改造：${label}`),
        h("p", { class: "pi-remodel-sub" }, `${page}${shot.degraded ? " · 这张只截到元素本身" : ""}`)),
      tools);

    const actionsBar = h("div", { class: "pi-remodel-actions" },
      h("button", { type: "button", class: "btn", "data-key": "pi-remodel-cancel", onclick: () => close() }, "取消"),
      h("button", { type: "button", class: "btn primary", "data-key": "pi-remodel-confirm", onclick: () => void confirm() }, "确认，去新建会话"));

    const dialog = h("dialog", { class: "pi-remodel-editor", "aria-label": `改造：${label}` }, top, stage, actionsBar);
    document.body.append(dialog);
    document.body.classList.add("pi-remodel-open");
    try { dialog.showModal(); } catch { /* 极老浏览器直接显示 */ }

    redraw();
    dialog.addEventListener("cancel", (ev) => { ev.preventDefault(); close(); });
    dialog.addEventListener("close", teardown);

    /* --- 状态与按钮 --- */
    function redraw() {
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.drawImage(base, 0, 0);
      for (const action of actions) action.type === "stroke" ? drawStroke(g, action) : drawNote(g, action, canvas);
      syncTools();
    }
    function syncTools() {
      undoButton.disabled = !actions.length;
      clearButton.disabled = !actions.length;
    }
    function setTool(next) {
      tool = next;
      if (next !== "note") commitNote();
      penButton.setAttribute("aria-pressed", String(next === "pen"));
      noteButton.setAttribute("aria-pressed", String(next === "note"));
      if (next === "note") input.placeholder = "点图上的位置写备注";
    }
    function undo() { commitNote(); if (actions.pop()) redraw(); }
    function clearAll() { commitNote(); actions.length = 0; redraw(); }

    /* --- 坐标换算：显示尺寸与图片尺寸可能不同 --- */
    function pointIn(event) {
      const box = canvas.getBoundingClientRect();
      const x = (event.clientX - box.left) * canvas.width / box.width;
      const y = (event.clientY - box.top) * canvas.height / box.height;
      return { x: Math.max(0, Math.min(canvas.width, x)), y: Math.max(0, Math.min(canvas.height, y)) };
    }

    /* --- 划线 --- */
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      if (tool === "note") { openNote(event); return; }
      event.preventDefault();
      commitNote();
      try { canvas.setPointerCapture(event.pointerId); } catch { /* 不支持指针捕获 */ }
      stroke = { type: "stroke", color: PEN, width: 3.5, points: [pointIn(event)] };
      actions.push(stroke);
      syncTools();
      drawStroke(g, stroke);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!stroke) return;
      const point = pointIn(event), last = stroke.points[stroke.points.length - 1];
      if (Math.abs(point.x - last.x) + Math.abs(point.y - last.y) < 0.7) return;
      // 只补画新的一段：整张重画在大截图上会跟手不跟手
      g.strokeStyle = stroke.color; g.lineWidth = stroke.width; g.lineCap = "round"; g.lineJoin = "round";
      g.beginPath(); g.moveTo(last.x, last.y); g.lineTo(point.x, point.y); g.stroke();
      stroke.points.push(point);
    });
    const endStroke = () => { stroke = null; };
    canvas.addEventListener("pointerup", endStroke);
    canvas.addEventListener("pointercancel", endStroke);
    canvas.addEventListener("pointerleave", endStroke);

    /* --- 备注 --- */
    function openNote(event) {
      event.preventDefault(); // 别让按下的默认行为把焦点从输入框抢走
      commitNote();
      const box = canvas.getBoundingClientRect();
      noteAt = pointIn(event);
      const left = Math.max(4, Math.min(box.width - 180, event.clientX - box.left));
      const top = Math.max(4, Math.min(box.height - 44, event.clientY - box.top));
      input.style.left = `${left}px`;
      input.style.top = `${top}px`;
      input.hidden = false;
      input.value = "";
      setTimeout(() => input.focus(), 0);
    }
    function commitNote() {
      if (noteAt === null) return;
      const text = input.value.trim();
      const at = noteAt;
      noteAt = null;
      input.hidden = true;
      input.value = "";
      if (!text) return;
      actions.push({ type: "note", x: at.x, y: at.y, text });
      redraw();
    }
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); commitNote(); }
      else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); noteAt = null; input.hidden = true; input.value = ""; }
    });
    input.addEventListener("blur", commitNote);
    // 键盘弹起时输入框留在可视区：滚到输入框位置，别被键盘盖住
    input.addEventListener("focus", () => setTimeout(() => input.scrollIntoView({ block: "center", behavior: "smooth" }), 120));

    /* --- 确认 / 取消 --- */
    async function confirm() {
      commitNote();
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) { if (typeof announce === "function") announce("生成图片失败，请重试"); return; }
      const file = new File([blob], `改造-${renameFile(label)}.png`, { type: "image/png" });
      const context = `改造对象：${page} · ${label}`;
      close();
      if (typeof rtStartNewSession !== "function") { if (typeof announce === "function") announce("会话页还没就绪，请稍后再试"); return; }
      rtStartNewSession(context);
      if (typeof rtAddImages === "function") await rtAddImages("new", [file]);
      else if (typeof announce === "function") announce("附件组件还没就绪，请手动把截图加进来");
    }
    function close() { try { dialog.close(); } catch { /* 已经关了 */ } teardown(); }
    function teardown() {
      if (!dialog.isConnected) return;
      document.body.classList.remove("pi-remodel-open");
      dialog.remove();
    }
  }

  window.piElementRemodel = {
    version: 1,
    open: piRemodelMenuOpen,
    capture: piRemodelCapture,
    start: piRemodelStart,
    elementLabel: piRemodelElementLabel,
    pageLabel: piRemodelPageLabel
  };
})();
