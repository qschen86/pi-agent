"use strict";
/* 长按（手机）/ 右键（电脑）页面上的任意元素，菜单里点「改造」：
 * 把元素所在的可视页面截成图、其余部分压暗、元素描一圈高亮，在上面划线与写备注；
 * 确认后作为附件带去「新建会话」，输入框预填一行「改造对象：页面 · 元素」，用户补需求或直接发送。
 *
 * 约定（2026-11-19 待办确认）：
 * · 已有自己的长按手势的地方保持原样（会话行、待办卡片、输入区加号拍照、图片气泡）；
 * · 截图只截元素所在的可视区域，不做整页拼接；
 * · 正文选字优先：一旦起了选区，这次长按就是「选字复制」，不弹改造菜单。
 * · 宿主动作：元素在 [data-pi-menu-host] 里、且宿主挂了 piMenuActions() 时，菜单先列宿主给的动作
 *   （{ key, label, disabled, run }），再列「改造」，改造对象是整个宿主（如通知卡片的「置顶 / 改造」）。
 */
(() => {
  const LONG_PRESS_MS = 500, MOVE_PX = 10;
  const SKIP = "dialog, .image-zoom, .rt-lightbox, .notes-composer, .rt-attachment-add, .image-intake-bubble, .rt-li, .note-entry, [data-pi-remodel-skip]";
  const EDITABLE = "input, textarea, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']";
  const SKIP_CAPTURE = ".pi-remodel-busy, .pi-remodel-menu, .pi-remodel-editor, [data-pi-remodel-skip]";
  const PEN = "#ff3b30";
  const VIEW_LABEL = { rt: "会话", notes: "待办记录", artifacts: "全部产物", resources: "外部资源", memory: "记忆", settings: "设置",      };

  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const selectionActive = () => { try { return !window.getSelection()?.isCollapsed; } catch { return false; } };
  const isEditable = (node) => node instanceof Element && !!node.closest(EDITABLE);
  const accent = () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#534ab7";
  /** 页面底色：body 常常是透明的（颜色挂在 html / --bg 上），透明时不能拿它铺底，否则成图有透明洞。 */
  const pageBg = () => {
    const solid = (color) => !!color && color !== "transparent" && !/rgba?\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(color);
    const body = getComputedStyle(document.body).backgroundColor;
    if (solid(body)) return body;
    const root = getComputedStyle(document.documentElement);
    if (solid(root.backgroundColor)) return root.backgroundColor;
    const token = root.getPropertyValue("--bg").trim();
    return solid(token) ? token : "#ffffff";
  };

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

  /** 宿主卡片：按住卡片里任何地方都算按住整张卡，菜单带上宿主自己的动作。 */
  function piRemodelHost(el) {
    const host = el instanceof Element ? el.closest("[data-pi-menu-host]") : null;
    return host && typeof host.piMenuActions === "function" ? host : null;
  }
  function piRemodelHostActions(host) {
    try { return (host?.piMenuActions() || []).filter(a => a && a.label && typeof a.run === "function"); } catch { return []; }
  }

  /* ------------------------------ 长按 / 右键 ------------------------------ */

  let press = null, firedAt = 0, firedEl = null;

  /** 手指下真有字吗：取字符位置后还要落在某一行文字的矩形里，空白处（卡片留白、行尾）都算没有。 */
  function textAtPoint(x, y) {
    let node = null;
    try {
      const caret = document.caretPositionFromPoint?.(x, y);
      const range = caret ? null : document.caretRangeFromPoint?.(x, y);
      node = caret?.offsetNode || range?.startContainer || null;
    } catch { return false; }
    if (!node || node.nodeType !== 3 || !node.nodeValue?.trim()) return false;
    try {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].some(r => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1);
    } catch { return false; }
  }

  // 空白处长按：浏览器会就近选词（选中旁边的文字）。按住期间挡掉选字，松手再放开；
  // 按在字上的仍然交给系统，长按选字不受影响。
  let guarding = false;
  const stopSelect = (ev) => ev.preventDefault();
  const dropSelection = () => { try { const sel = window.getSelection(); if (sel && !sel.isCollapsed) sel.removeAllRanges(); } catch { /* 老浏览器没有 Selection API */ } };
  function guardOn() {
    if (guarding) return;
    guarding = true;
    document.documentElement.classList.add("pi-remodel-guarding");
    document.addEventListener("selectstart", stopSelect, true);
    document.addEventListener("selectionchange", dropSelection, true);
  }
  function guardOff() {
    if (!guarding) return;
    guarding = false;
    document.documentElement.classList.remove("pi-remodel-guarding");
    document.removeEventListener("selectstart", stopSelect, true);
    document.removeEventListener("selectionchange", dropSelection, true);
  }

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
    const el = piRemodelHost(target) || piRemodelPickElement(target);
    if (!el) return;
    clearPress();
    const blank = !textAtPoint(ev.clientX, ev.clientY) && !selectionActive();
    if (blank) guardOn();
    press = { pointerId: ev.pointerId, pointerType: ev.pointerType, x: ev.clientX, y: ev.clientY, el, blank, timer: setTimeout(fire, LONG_PRESS_MS) };
    document.addEventListener("selectionchange", watchSelection, true);
    window.addEventListener("scroll", clearPress, true);
  }, true);

  document.addEventListener("pointermove", (ev) => {
    if (!press || ev.pointerId !== press.pointerId) return;
    if (Math.abs(ev.clientX - press.x) > MOVE_PX || Math.abs(ev.clientY - press.y) > MOVE_PX) clearPress();
  }, true);
  document.addEventListener("pointerup", () => { clearPress(); guardOff(); }, true);
  document.addEventListener("pointercancel", () => { clearPress(); guardOff(); }, true);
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
    const el = piRemodelHost(target) || piRemodelPickElement(target);
    if (!el) return;
    ev.preventDefault();
    piRemodelMenuOpen(el, { x: ev.clientX, y: ev.clientY });
  }, true);

  /* -------------------------------- 菜单 -------------------------------- */

  function piRemodelMenuOpen(el, at) {
    document.querySelectorAll("dialog.pi-remodel-menu").forEach((d) => d.remove());
    const label = piRemodelElementLabel(el);
    const close = () => { try { dialog.close(); } catch { /* 已经关了 */ } dialog.remove(); };
    const start = h("button", {
      type: "button", class: "pi-remodel-menu-item", role: at ? "menuitem" : null, "data-key": "pi-remodel-start",
      onclick: () => { close(); void piRemodelStart(el); }
    }, "改造/提问");
    const extra = piRemodelHostActions(piRemodelHost(el)).map((action) => h("button", {
      type: "button", class: "pi-remodel-menu-item", role: at ? "menuitem" : null, "data-key": action.key || null,
      disabled: !!action.disabled, onclick: () => { close(); action.run(); }
    }, action.label));
    const dialog = h("dialog", { class: `pi-remodel-menu${at ? " at-point" : ""}`, "aria-label": `元素操作：${label}`, closedby: "any" },
      // 弹层里只留动作本身：标题和说明会盖住元素、也拖慢一眼决策（元素名放在 aria-label 里）。
      h("div", { class: "pi-remodel-menu-body", role: at ? "menu" : null },
        ...extra,
        start,
        at ? null : h("button", { type: "button", class: "pi-remodel-menu-item cancel", onclick: close }, "取消")));
    // 点遮罩关闭交给 closedby="any"，与 Esc 一样先发 cancel。长按 / 右键弹出后那次松手不算点外面，
    // 由 overlay-history.js 统一拦掉（按下时菜单还没打开）。
    dialog.addEventListener("cancel", (ev) => { ev.preventDefault(); close(); });
    if (at) dialog.addEventListener("contextmenu", (ev) => { ev.preventDefault(); if (ev.target === dialog) close(); });
    document.body.append(dialog);
    dialog.showModal();
    if (at) {
      const box = dialog.getBoundingClientRect(), gap = 8;
      dialog.style.left = `${Math.max(gap, Math.min(at.x, window.innerWidth - box.width - gap))}px`;
      dialog.style.top = `${Math.max(gap, Math.min(at.y, window.innerHeight - box.height - gap))}px`;
    }
    (extra.find((b) => !b.disabled) || start).focus();
  }

  /* ------------------------------- 截图 ------------------------------- */

  /** 元素所在的可滚动容器：没有就整页（window）。 */
  function piRemodelScrollBox(el) {
    let node = el.parentElement;
    while (node && node !== document.body && node !== document.documentElement) {
      if (piRemodelIsScrollBox(node)) return node;
      node = node.parentElement;
    }
    return null;
  }
  function piRemodelIsScrollBox(node) {
    if (!(node instanceof Element) || node === document.body || node === document.documentElement) return false;
    const style = getComputedStyle(node);
    return /(auto|scroll)/.test(`${style.overflowY} ${style.overflow}`) && node.scrollHeight > node.clientHeight + 2;
  }

  /* ------------------------- 标注期间页面重绘了 -------------------------
     会话还在跑时，新消息一到会话页就整块重渲染，长按选中的那个节点被换成了新的。
     打开标注时记下它的特征，确认时按特征找回新节点；找不回就截当前整屏。 */
  const piRemodelText = (el) => String(el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200);
  function piRemodelFingerprint(el) {
    const rect = el.getBoundingClientRect();
    const ancestors = [];
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) ancestors.push(p);
    return {
      tag: el.tagName, id: el.id || "", cls: el.getAttribute("class") || "", aria: el.getAttribute("aria-label") || "",
      key: el.getAttribute("data-key") || "", text: piRemodelText(el),
      x: rect.left, y: rect.top, w: rect.width, h: rect.height, ancestors
    };
  }
  /** 按标签 + 类名 + 文字 + 原位置找回重渲染后的同一个元素；对不上就返回 null，不乱认。 */
  function piRemodelRelocate(fp) {
    if (fp.id) {
      const byId = document.getElementById(fp.id);
      if (byId && byId.tagName === fp.tag && !byId.closest(SKIP_CAPTURE)) return byId;
    }
    const classes = fp.cls.split(/\s+/).filter(Boolean);
    let selector = fp.tag.toLowerCase();
    try { selector = `${CSS.escape(fp.tag.toLowerCase())}${classes.map((c) => `.${CSS.escape(c)}`).join("")}`; } catch { /* 用标签兜底 */ }
    let best = null, bestScore = Infinity;
    const list = document.querySelectorAll(selector);
    for (let i = 0; i < list.length && i < 3000; i++) {
      const node = list[i];
      if (node.closest(SKIP_CAPTURE)) continue;
      if ((node.getAttribute("class") || "") !== fp.cls) continue;
      if ((node.getAttribute("aria-label") || "") !== fp.aria || (node.getAttribute("data-key") || "") !== fp.key) continue;
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const dist = Math.abs(r.left - fp.x) + Math.abs(r.top - fp.y);
      const sameText = piRemodelText(node) === fp.text;
      // 文字一样：同类里取离原位置最近的；文字变了（流式消息在长）：只认带类名、几乎原地、宽度没变的那个，
      // 没类名的裸 div 只靠位置会认错（删掉后顶上来的下一块）
      if (!sameText && (!fp.cls || dist > 24 || Math.abs(r.width - fp.w) > Math.max(8, fp.w * 0.15))) continue;
      const score = dist + (sameText ? 0 : 1000);
      if (score < bestScore) { best = node; bestScore = score; }
    }
    return best;
  }
  /** 整屏兜底的锚点：原元素最近一个还在页面上的祖先（决定截哪个滚动容器），都没了就整页。 */
  function piRemodelScreenAnchor(fp) {
    return fp.ancestors.find((node) => node.isConnected) || document.body;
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

  /** 分阶段耗时打点：复用图片上传诊断队列，服务端日志按 phase 输出 [image-upload] client_event。 */
  function remodelDiag(phase, fields = {}) {
    try { if (typeof window.rtImageDiag === "function") window.rtImageDiag("remodel_capture", { phase, ...fields }); } catch { /* 统计不能影响截图 */ }
  }
  const msSince = (start) => Math.max(0, Math.round(performance.now() - start));

  const CLONE_SKIP_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "META", "TEMPLATE", "NOSCRIPT"]);
  /** 克隆进截图舞台：跳过不该进图的层，并补上 cloneNode 不会带的表单当前值 / canvas 像素。 */
  function piRemodelCloneNode(node, skip) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.nodeValue || "");
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const el = node;
    if (skip?.has(el)) {
      // 吸附条（sticky）本身占正常流：整条摘走会让后面的内容在舞台里整体上移一截，
      // 高亮框 / 划线还按实时坐标画，标记就全歪了。克隆里留一个等尺寸的隐形占位。
      if (getComputedStyle(el).position !== "sticky") return null;
      const placeholder = piRemodelCloneNode(el, null);
      if (!placeholder) return null;
      placeholder.style.setProperty("visibility", "hidden", "important");
      placeholder.style.setProperty("pointer-events", "none", "important");
      return placeholder;
    }
    if (el.matches(SKIP_CAPTURE)) return null;
    if (CLONE_SKIP_TAGS.has(el.tagName)) return null;
    if (el.tagName === "DIALOG" && !el.hasAttribute("open")) return null;
    const copy = el.cloneNode(false);
    if (el instanceof HTMLCanvasElement) {
      try { copy.getContext("2d")?.drawImage(el, 0, 0); } catch { /* 跨域画布复制不了就留空 */ }
    } else if (el instanceof HTMLInputElement) {
      if (el.type !== "file") copy.setAttribute("value", el.value);
      if (el.checked) copy.setAttribute("checked", ""); else copy.removeAttribute("checked");
    } else if (el instanceof HTMLTextAreaElement) {
      copy.textContent = el.value;
    } else if (el instanceof HTMLSelectElement) {
      const options = copy.options;
      for (let i = 0; i < options.length; i++) {
        if (el.options[i]?.selected) options[i].setAttribute("selected", ""); else options[i].removeAttribute("selected");
      }
    }
    for (const child of el.childNodes) {
      const childCopy = piRemodelCloneNode(child, skip);
      if (childCopy) copy.appendChild(childCopy);
    }
    return copy;
  }

  /** 贴到舞台里的节点补回祖先类名 / 自定义属性上下文，但祖先不占版面（display: contents）。 */
  function piRemodelWithContext(host, node, original) {
    const chain = [];
    for (let p = original?.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) chain.unshift(p);
    let target = host;
    for (const anc of chain) {
      const wrap = anc.cloneNode(false);
      wrap.removeAttribute("id");
      wrap.style.setProperty("display", "contents", "important");
      wrap.style.setProperty("pointer-events", "none", "important");
      wrap.style.setProperty("transform", "none", "important");
      wrap.style.setProperty("filter", "none", "important");
      wrap.style.setProperty("backdrop-filter", "none", "important");
      wrap.style.setProperty("contain", "none", "important");
      target.appendChild(wrap);
      target = wrap;
    }
    target.appendChild(node);
    return node;
  }

  /**
   * 只搭「当前屏幕这一屏」的舞台：滚动容器内容整体平移 -scroll，
   * 固定 / 吸附的小条按当前视口位置贴进同一个舞台，html-to-image 只跑一次。
   */
  function piRemodelStage(box, skip) {
    const canvasW = window.innerWidth, canvasH = window.innerHeight;
    const scrollX = box ? box.scrollLeft : (window.scrollX || 0);
    const scrollY = box ? box.scrollTop : (window.scrollY || 0);
    const stage = document.createElement("div");
    stage.setAttribute("data-pi-remodel-stage", "");
    stage.style.cssText = `position:fixed;left:0;top:0;width:${canvasW}px;height:${canvasH}px;overflow:hidden;margin:0;padding:0;border:0;pointer-events:none;opacity:0;background:${pageBg()};`;
    const host = document.createElement("div");
    if (box) {
      const rootRect = box.getBoundingClientRect();
      const viewW = box.clientWidth, viewH = box.clientHeight;
      host.style.cssText = `position:absolute;left:${rootRect.left}px;top:${rootRect.top}px;width:${viewW}px;height:${viewH}px;overflow:hidden;`;
      const content = piRemodelCloneNode(box, skip);
      if (content) {
        content.style.setProperty("position", "static", "important");
        content.style.setProperty("inset", "auto", "important");
        content.style.setProperty("margin", "0", "important");
        content.style.setProperty("width", `${box.offsetWidth || viewW}px`, "important");
        content.style.setProperty("height", `${Math.max(box.scrollHeight, box.clientHeight)}px`, "important");
        content.style.setProperty("max-height", "none", "important");
        content.style.setProperty("min-height", "0", "important");
        content.style.setProperty("overflow", "visible", "important");
        content.style.setProperty("box-sizing", "border-box", "important");
        content.style.setProperty("flex", "none", "important");
        content.style.setProperty("transform", `translate(${-scrollX}px, ${-scrollY}px)`, "important");
        piRemodelWithContext(host, content, box);
      }
    } else {
      host.style.cssText = `position:absolute;left:0;top:0;width:${canvasW}px;height:${canvasH}px;overflow:hidden;`;
      const content = document.createElement("div");
      const bodyStyle = getComputedStyle(document.body);
      content.style.cssText = `width:${canvasW}px;box-sizing:${bodyStyle.boxSizing};padding:${bodyStyle.padding};transform:translate(${-scrollX}px, ${-scrollY}px);`;
      for (const child of document.body.childNodes) {
        const childCopy = piRemodelCloneNode(child, skip);
        if (childCopy) content.appendChild(childCopy);
      }
      host.appendChild(content);
    }
    stage.appendChild(host);
    return stage;
  }

  /** 固定 / 吸附小条贴进舞台：按当前视口矩形绝对定位，保留原来的层级。 */
  function piRemodelAppendChrome(stage, node) {
    const r = node.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const clone = piRemodelCloneNode(node, null);
    if (!clone) return;
    clone.style.setProperty("position", "absolute", "important");
    clone.style.setProperty("inset", "auto", "important");
    clone.style.setProperty("left", `${r.left}px`, "important");
    clone.style.setProperty("top", `${r.top}px`, "important");
    clone.style.setProperty("width", `${r.width}px`, "important");
    clone.style.setProperty("height", `${r.height}px`, "important");
    clone.style.setProperty("margin", "0", "important");
    clone.style.setProperty("box-sizing", "border-box", "important");
    clone.style.setProperty("transform", "none", "important");
    clone.style.setProperty("pointer-events", "none", "important");
    piRemodelWithContext(stage, clone, node);
  }

  /**
   * 截「屏幕上看到的那一页」：只截当前这一屏。滚动内容按滚动偏移平移进视口舞台，
   * 顶栏 / 底栏 / 输入区等固定小条一起并入同一张图，html-to-image 只渲染一次。
   */
  async function piRemodelCapture(el, options = {}) {
    // screen：el 只是「还在页面上的祖先」，用来找滚动容器，截当前整屏，不要求它可见、不滚动、不降级
    const screen = options.screen === true;
    const captureStart = performance.now();
    const htmlToImage = await loadCapture();
    const loadDone = performance.now();
    if (!el.isConnected) throw new Error("这个元素已经不在页面上了，请重新长按");
    const view = el.getBoundingClientRect();
    if (!screen && options.scroll !== false && (view.top < 8 || view.bottom > window.innerHeight - 8 || view.left < 0 || view.right > window.innerWidth)) {
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      await nextFrame();
    }
    if (!el.isConnected) throw new Error("这个元素已经不在页面上了，请重新长按");
    const rect = el.getBoundingClientRect();
    if (!screen && (!rect.width || !rect.height)) throw new Error("这个元素现在不可见，换个地方长按试试");
    const prepareDone = performance.now();

    // 手机上按物理像素截，图在相册 / 模型眼里才不糊；上限 2 倍，别把大页面撑爆
    const ratio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const box = screen && piRemodelIsScrollBox(el) ? el : piRemodelScrollBox(el);
    const canvasW = window.innerWidth, canvasH = window.innerHeight;

    const scanStart = performance.now();
    const chrome = piRemodelChrome(el);
    const scanDone = performance.now();
    const skip = new Set(chrome);

    let base = null, stage = null, renderError = "";
    const buildStart = performance.now();
    let buildDone = buildStart, renderDone = buildStart;
    try {
      stage = piRemodelStage(box, skip);
      for (const node of chrome) piRemodelAppendChrome(stage, node);
      buildDone = performance.now();
      document.body.append(stage);
      const renderStart = performance.now();
      base = await htmlToImage.toCanvas(stage, {
        width: canvasW, height: canvasH, pixelRatio: ratio, skipFonts: true, fontEmbedCSS: "", skipAutoScale: true,
        backgroundColor: pageBg(),
        style: { opacity: "1", position: "relative", left: "0px", top: "0px", margin: "0px", zIndex: "auto" }
      });
      renderDone = performance.now();
    } catch (error) {
      base = null;
      renderDone = performance.now();
      renderError = String(error?.message || "截图失败").slice(0, 120);
    } finally {
      stage?.remove();
    }
    remodelDiag("load_capture", { durationMs: Math.round(loadDone - captureStart) });
    remodelDiag("prepare", { durationMs: Math.round(prepareDone - loadDone) });
    remodelDiag("chrome_scan", { durationMs: Math.round(scanDone - scanStart), count: chrome.length });
    remodelDiag("stage_build", { durationMs: Math.round(buildDone - buildStart), count: chrome.length, width: canvasW, height: canvasH });
    if (renderError) remodelDiag("render_failed", { durationMs: Math.round(renderDone - buildDone), reason: renderError });
    else remodelDiag("render", { durationMs: Math.round(renderDone - buildDone), width: base?.width || 0, height: base?.height || 0 });

    const canvas = document.createElement("canvas");
    const g = canvas.getContext("2d");
    // 画布就是屏幕：元素矩形直接用视口坐标，压暗的洞不会跑偏
    const hole = {
      x: Math.max(0, Math.min(canvasW, rect.left)),
      y: Math.max(0, Math.min(canvasH, rect.top)),
      w: Math.min(rect.width, canvasW - Math.max(0, rect.left)),
      h: Math.min(rect.height, canvasH - Math.max(0, rect.top))
    };
    const composeStart = performance.now();
    if (base && base.width && base.height) {
      canvas.width = Math.round(canvasW * ratio); canvas.height = Math.round(canvasH * ratio);
      g.fillStyle = "#ffffff"; g.fillRect(0, 0, canvas.width, canvas.height);
      g.fillStyle = pageBg(); g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(base, 0, 0, canvas.width, canvas.height);
      if (options.mask !== false) piRemodelHighlight(g, canvas, { x: hole.x * ratio, y: hole.y * ratio, w: hole.w * ratio, h: hole.h * ratio });
      remodelDiag("compose", { durationMs: msSince(composeStart), width: canvas.width, height: canvas.height });
      remodelDiag("capture_total", { durationMs: msSince(captureStart), width: canvas.width, height: canvas.height, count: chrome.length });
      return { canvas, hole, scale: ratio };
    }

    // 整屏兜底没有「元素本身」可退：直接报错，由调用方提示重试，不拿空底图凑数
    if (screen) throw new Error(renderError || "这个页面暂时截不了图，请稍后再试");
    // 降级：这个页面截不了整屏（跨域图 / 画布 / 超长 DOM），就只把元素本身放到页面底色上
    remodelDiag("fallback", { durationMs: msSince(composeStart), reason: renderError || "empty_base" });
    const only = await htmlToImage.toCanvas(el, { pixelRatio: 1, skipFonts: true, fontEmbedCSS: "", skipAutoScale: true, backgroundColor: pageBg() });
    if (!only || !only.width || !only.height) throw new Error("这个页面暂时截不了图，请稍后再试");
    const pad = 24, maxW = 900, scale = Math.min(1, (maxW - pad * 2) / only.width);
    const w = Math.max(1, Math.round(only.width * scale)), hgt = Math.max(1, Math.round(only.height * scale));
    canvas.width = w + pad * 2; canvas.height = hgt + pad * 2;
    g.fillStyle = "#ffffff"; g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = pageBg(); g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(only, pad, pad, w, hgt);
    piRemodelHighlight(g, canvas, { x: pad, y: pad, w, h: hgt });
    remodelDiag("capture_total", { durationMs: msSince(captureStart), width: canvas.width, height: canvas.height, reason: "degraded" });
    return { canvas, hole: { x: pad, y: pad, w, h: hgt }, scale: 1, degraded: true };
  }

  /** 主图之外还在屏幕上的小条：顶栏 / 底栏 / 输入区。只贴真正小、自己不再滚动的，避免把整块内容画两遍。 */
  function piRemodelChrome(el) {
    const vw = window.innerWidth, vh = window.innerHeight;
    const root = piRemodelScrollBox(el) || document.documentElement;
    const found = [];
    for (const node of document.querySelectorAll("body *")) {
      if (node.closest(SKIP_CAPTURE)) continue;
      if (found.some((item) => item.node.contains(node))) continue;
      const style = getComputedStyle(node);
      const fixed = style.position === "fixed";
      const sticky = style.position === "sticky";
      if (fixed || sticky) {
        if (node.contains(root)) continue;
        // 别处的吸附条位置依赖它自己的滚动容器，贴不准就不贴
        const scroller = sticky ? piRemodelScrollBox(node) : null;
        if (scroller && scroller !== root) continue;
      } else {
        // 普通小块：已经在主图里、或者是主图的祖先（画了会整页重影）都跳过；
        // 固定条里的子元素会随固定条整条克隆，不再单独重复贴一遍。
        if (node === el || node.contains(el) || el.contains(node)) continue;
        if (root.contains(node) || node.contains(root)) continue;
        if (piRemodelScrollBox(node)) continue;
      }
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
      const r = node.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
      if (r.width * r.height > vw * vh * 0.45) continue;
      if (node.scrollHeight > node.clientHeight + 4) continue;
      if (node.parentElement && getComputedStyle(node.parentElement).position === "fixed") continue;
      found.push({ node, z: Number(style.zIndex) || 0, order: fixed ? 0 : sticky ? 1 : 2 });
      if (found.length >= 12) break;
    }
    found.sort((a, b) => a.order - b.order || a.z - b.z);
    return found.slice(0, 8).map((item) => item.node);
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

  async function piRemodelStart(el, options = {}) {
    if (!el || !el.isConnected) { if (typeof announce === "function") announce("这个元素已经不在页面上了，请重新长按"); return; }
    piRemodelEditor(el, options);
  }

  /* ------------------------------ 标注编辑器 ------------------------------ */

  const CAPTURE_TIMEOUT_MS = 12000;
  /** 截图库遇到加载不动的图会一直不返回：到点就放弃，让调用方走降级。 */
  function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("截图超时")), ms);
      promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
    });
  }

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

  function drawStroke(g, action, k = 1) {
    const points = action.points;
    if (!points.length) return;
    g.strokeStyle = action.color || PEN;
    g.lineWidth = (action.width || 3.5) * k;
    g.lineCap = "round"; g.lineJoin = "round";
    if (points.length === 1) {
      g.fillStyle = action.color || PEN;
      g.beginPath(); g.arc(points[0].x, points[0].y, ((action.width || 3.5) * k) / 2, 0, Math.PI * 2); g.fill();
      return;
    }
    g.beginPath();
    g.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) g.lineTo(points[i].x, points[i].y);
    g.stroke();
  }

  function drawNote(g, action, canvas, k = 1) {
    const padX = 8 * k, padY = 5 * k, lineH = 18 * k;
    g.save();
    g.font = `600 ${13 * k}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif`;
    const maxW = Math.min(260 * k, Math.max(120 * k, canvas.width - action.x - 12 * k));
    const lines = wrapText(g, action.text, maxW - padX * 2);
    const width = Math.min(maxW, Math.max(...lines.map((line) => g.measureText(line).width)) + padX * 2);
    const height = lines.length * lineH + padY * 2;
    const x = Math.max(4, Math.min(action.x, canvas.width - width - 4));
    const y = Math.max(4, Math.min(action.y, canvas.height - height - 4));
    g.fillStyle = "rgba(26, 22, 58, .94)";
    g.beginPath();
    roundRect(g, x, y, width, height, 8 * k); g.fill();
    g.strokeStyle = "rgba(255, 255, 255, .3)"; g.lineWidth = k; g.stroke();
    g.fillStyle = "#fff"; g.textBaseline = "top";
    lines.forEach((line, i) => g.fillText(line, x + padX, y + padY + i * lineH));
    g.restore();
  }

  /** 全屏标注：先把整块屏幕压暗、高亮选中元素，直接在活页面上划线和写备注；
   *  确认时才截一次图，把蒙层与标注一起合进 PNG 带去新建会话。 */
  function piRemodelEditor(el, options = {}) {
    const label = options.label || piRemodelElementLabel(el);
    const page = options.page || piRemodelPageLabel();
    const ratio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const fingerprint = piRemodelFingerprint(el);
    const actions = [];
    let stroke = null, noteAt = null, noteTimer = 0, pressAt = null;

    const canvas = h("canvas", { class: "pi-remodel-canvas", "data-live": "", width: Math.round(window.innerWidth * ratio), height: Math.round(window.innerHeight * ratio), "aria-label": `${label} 的位置，可以划线或写备注` });
    const g = canvas.getContext("2d");
    const input = h("input", { type: "text", class: "pi-remodel-note-input", placeholder: "写备注，回车确认", "aria-label": "备注内容", maxlength: "80", autocomplete: "off" });
    input.hidden = true;
    const regionBox = h("div", { class: "pi-remodel-region", "aria-hidden": "true" });
    const handle = (dir, cls, text, aria) => h("button", {
      type: "button", class: `pi-remodel-handle ${cls}`, "data-dir": dir, "aria-label": aria, tabindex: "-1", title: aria
    }, text);
    const handles = h("div", { class: "pi-remodel-handles" },
      regionBox,
      handle("nw", "is-nw", "", "调整高亮范围"),
      handle("n", "is-n", "", "调整高亮范围"),
      handle("ne", "is-ne", "", "调整高亮范围"),
      handle("e", "is-e", "", "调整高亮范围"),
      handle("se", "is-se", "", "调整高亮范围"),
      handle("s", "is-s", "", "调整高亮范围"),
      handle("sw", "is-sw", "", "调整高亮范围"),
      handle("w", "is-w", "", "调整高亮范围"));
    for (const node of handles.querySelectorAll(".pi-remodel-handle")) node.hidden = true;
    const stage = h("div", { class: "pi-remodel-stage" }, canvas, input, handles);

    const undoButton = h("button", { type: "button", class: "pi-remodel-undo", "data-act": "undo", hidden: true, onclick: undo }, "撤销");

    // 蒙层上不再写「改造：元素名」那行字：元素名保留在 dialog 的 aria-label、截图文件名与
    // 「改造对象：页面 · 元素」里，视觉上只留右上角的关闭钮。
    // 关闭键单独 fixed 定位、直接挂在 dialog 上：不依赖顶栏的 pointer-events，
    // 手指按下就关（输入法收键盘时 iOS 的第一下点按常被吞），同时保留 click 给键盘用户。
    const closeButton = h("button", {
      type: "button", class: "pi-remodel-close", "data-key": "pi-remodel-cancel", "aria-label": "取消改造",
      onpointerdown: (ev) => { ev.preventDefault(); ev.stopPropagation(); close({ keepHit: true }); },
      onclick: (ev) => { ev.preventDefault(); close(); }
    }, "×");

    // 手指一按下就确认：备注框还开着时，iOS 第一下点按会先收键盘、按钮随视口跳走，click 常常落空（「点确认没反应」）。
    // preventDefault 不让按钮抢走焦点；click 只留给键盘（detail 为 0）。重复触发由 confirming 挡住。
    const confirmButton = h("button", {
      type: "button", class: "btn primary", "data-key": "pi-remodel-confirm",
      onpointerdown: (ev) => { if (ev.button !== undefined && ev.button !== 0) return; ev.preventDefault(); void confirm(); },
      onclick: (ev) => { if (ev.detail === 0) void confirm(); }
    }, "确认");
    const actionsBar = h("div", { class: "pi-remodel-actions" }, confirmButton);

    const dialog = h("dialog", { class: "pi-remodel-editor", "data-live": "", "aria-label": `改造：${label}` }, closeButton, stage, undoButton, actionsBar);
    document.body.append(dialog);
    document.body.classList.add("pi-remodel-open");
    try { dialog.showModal(); } catch { /* 极老浏览器直接显示 */ }

    let hole = measureHole();
    redraw();
    dialog.addEventListener("cancel", (ev) => { ev.preventDefault(); close(); });
    dialog.addEventListener("close", teardown);
    window.addEventListener("resize", syncViewport);
    window.visualViewport?.addEventListener?.("resize", syncViewport);
    window.visualViewport?.addEventListener?.("scroll", syncViewport);

    /* --- 蒙层：压暗全屏、挖出元素，再描一圈 --- */
    function measureHole() {
      const rect = el.isConnected ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      const x = Math.max(0, Math.min(window.innerWidth, rect.left));
      const y = Math.max(0, Math.min(window.innerHeight, rect.top));
      return {
        x: x * ratio, y: y * ratio,
        w: Math.max(0, Math.min(rect.width, window.innerWidth - x)) * ratio,
        h: Math.max(0, Math.min(rect.height, window.innerHeight - y)) * ratio
      };
    }
    function syncViewport() {
      const w = Math.round(window.innerWidth * ratio), hgt = Math.round(window.innerHeight * ratio);
      if (canvas.width === w && canvas.height === hgt) return;
      canvas.width = w; canvas.height = hgt;
      hole = measureHole();
      redraw();
    }
    function redraw() {
      g.clearRect(0, 0, canvas.width, canvas.height);
      if (hole.w > 0 && hole.h > 0) piRemodelHighlight(g, canvas, hole);
      else { g.fillStyle = "rgba(10, 8, 32, .55)"; g.fillRect(0, 0, canvas.width, canvas.height); }
      for (const action of actions) action.type === "stroke" ? drawStroke(g, action, ratio) : drawNote(g, action, canvas, ratio);
      syncTools();
      syncHandles();
    }
    function syncTools() {
      // 有了标记才出现撤销，没东西可撤时不占位置
      undoButton.hidden = !actions.length;
      placeUndo();
    }

    /* 撤销跟着标注走：钉在屏幕左下角时，刚落笔的位置在右半边，要横跨大半屏才点得到
       （用户反馈「撤销的位置太远了，要放在相关的标注附近」）。锚点取最后一笔的笔尖 /
       最后一条备注的位置，撤销就贴在那儿，退一步也跟着回到上一笔旁边。 */
    function undoAnchorCss() {
      const last = actions[actions.length - 1];
      if (!last) return null;
      if (last.type === "note") return { x: last.x / ratio, y: last.y / ratio };
      const points = last.points || [];
      const tip = points[points.length - 1] || points[0];
      return tip ? { x: tip.x / ratio, y: tip.y / ratio } : null;
    }
    function placeUndo() {
      if (undoButton.hidden) return;
      const anchor = undoAnchorCss();
      if (!anchor) return;
      const w = undoButton.offsetWidth, hgt = undoButton.offsetHeight;
      if (!w || !hgt) return;
      const pad = 8, gap = 12;
      const vw = window.innerWidth, vh = window.innerHeight;
      // 顶边留出安全区：贴着状态栏的位置看得见却按不到
      const topLimit = Math.max(pad, parseFloat(getComputedStyle(dialog).getPropertyValue("--rm-top")) || pad);
      let left = Math.max(pad, Math.min(vw - w - pad, anchor.x - w / 2));
      // 默认在标注上方（不压住刚画的那一笔）；上方没地方就翻到下面，再夹回屏幕内
      let top = anchor.y - hgt - gap;
      if (top < topLimit) top = anchor.y + gap;
      top = Math.max(topLimit, Math.min(vh - pad - hgt, top));
      // 别盖住右下角的「确认」：先往左让开，左边让不出位置就整块上移
      const bar = actionsBar.getBoundingClientRect();
      const hitsBar = left < bar.right + pad && left + w > bar.left - pad && top < bar.bottom + pad && top + hgt > bar.top - pad;
      if (hitsBar) {
        const beside = bar.left - w - pad;
        if (beside >= pad) left = beside;
        else top = Math.max(topLimit, bar.top - hgt - pad);
      }
      undoButton.style.left = `${Math.round(left)}px`;
      undoButton.style.top = `${Math.round(top)}px`;
    }

    /* --- 高亮范围：按住边缘才出现小圆点并直接拖，平时不占视线，也不进图 --- */
    function holeCss() { return { x: hole.x / ratio, y: hole.y / ratio, w: hole.w / ratio, h: hole.h / ratio }; }
    function syncHandles() {
      const box = holeCss();
      regionBox.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px`;
      for (const node of handles.querySelectorAll(".pi-remodel-handle")) {
        const dir = node.dataset.dir;
        const x = dir.includes("w") ? box.x : dir.includes("e") ? box.x + box.w : box.x + box.w / 2;
        const y = dir.includes("n") ? box.y : dir.includes("s") ? box.y + box.h : box.y + box.h / 2;
        node.style.left = `${x}px`;
        node.style.top = `${y}px`;
      }
    }
    let regionDrag = null, handlesTimer = 0, handlesHover = false, handlesLinger = false;
    /** 三个来源任一成立就露小圆点：正在拖、电脑鼠标悬在高亮框上、松手后的一小会儿（能看清刚拖到哪儿）。 */
    function paintHandles() {
      const on = !!regionDrag || handlesHover || handlesLinger;
      for (const node of handles.querySelectorAll(".pi-remodel-handle")) node.hidden = !on;
    }
    function showHandles(on) {
      clearTimeout(handlesTimer);
      handlesLinger = false;
      if (!on) {
        handlesLinger = true;
        handlesTimer = setTimeout(() => { handlesLinger = false; paintHandles(); }, 700);
      }
      paintHandles();
    }
    /** 按点离高亮块哪条边最近（14px 以内才算）：返回 nw / n / ne / e / se / s / sw / w。 */
    function regionEdgeAt(ev) {
      const box = holeCss(), band = 14;
      const x = ev.clientX, y = ev.clientY;
      if (x < box.x - band || x > box.x + box.w + band || y < box.y - band || y > box.y + box.h + band) return "";
      const dl = Math.abs(x - box.x), dr = Math.abs(x - box.x - box.w);
      const dt = Math.abs(y - box.y), db = Math.abs(y - box.y - box.h);
      if (Math.min(dl, dr, dt, db) > band) return "";
      let dir = "";
      if (dl <= band) dir += "w"; else if (dr <= band) dir += "e";
      if (dt <= band) dir += "n"; else if (db <= band) dir += "s";
      return dir;
    }
    const RESIZE_CURSOR = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" };
    /** 鼠标在高亮框里（框外 8px 也算）：露小圆点做「这里能按住拖」的指引，并在边上换成拉伸光标。 */
    function hoverRegion(ev) {
      if (ev.pointerType !== "mouse" || stroke || regionDrag || noteAt !== null) return;
      const box = holeCss(), out = 8;
      const dir = regionEdgeAt(ev);
      handlesHover = !!dir || (ev.clientX >= box.x - out && ev.clientX <= box.x + box.w + out
        && ev.clientY >= box.y - out && ev.clientY <= box.y + box.h + out);
      canvas.style.cursor = dir ? RESIZE_CURSOR[dir] : "";
      paintHandles();
    }
    function startRegionDrag(ev, dir) {
      ev.preventDefault();
      commitNote();
      try { canvas.setPointerCapture(ev.pointerId); } catch { /* 不支持指针捕获 */ }
      handlesHover = false;
      regionDrag = { id: ev.pointerId, dir, x: ev.clientX, y: ev.clientY, start: holeCss() };
      showHandles(true);
      holdControls(true);
    }
    function moveRegionDrag(ev) {
      if (!regionDrag || ev.pointerId !== regionDrag.id) return;
      ev.preventDefault();
      applyRegion(regionDrag.dir, regionDrag.start, ev.clientX - regionDrag.x, ev.clientY - regionDrag.y);
    }
    function endRegionDrag(ev) {
      if (!regionDrag || ev.pointerId !== regionDrag.id) return;
      regionDrag = null;
      // 鼠标还在高亮框上就直接按悬停算，否则留 0.7s 看清刚拖到哪儿
      if (ev.pointerType === "mouse") hoverRegion(ev); else showHandles(false);
      holdControls(false);
    }
    function applyRegion(dir, start, dx, dy) {
      const W = window.innerWidth, H = window.innerHeight, MIN = 44;
      let l = start.x, r = start.x + start.w, t = start.y, b = start.y + start.h;
      if (dir.includes("w")) l += dx;
      if (dir.includes("e")) r += dx;
      if (dir.includes("n")) t += dy;
      if (dir.includes("s")) b += dy;
      if (r - l < MIN) { if (dir.includes("w")) l = r - MIN; else r = l + MIN; }
      if (b - t < MIN) { if (dir.includes("n")) t = b - MIN; else b = t + MIN; }
      l = Math.max(0, Math.min(W - MIN, l)); r = Math.max(MIN, Math.min(W, r));
      t = Math.max(0, Math.min(H - MIN, t)); b = Math.max(MIN, Math.min(H, b));
      if (r - l < MIN) { if (dir.includes("w")) l = r - MIN; else r = l + MIN; }
      if (b - t < MIN) { if (dir.includes("n")) t = b - MIN; else b = t + MIN; }
      hole = { x: l * ratio, y: t * ratio, w: (r - l) * ratio, h: (b - t) * ratio };
      redraw();
    }
    function undo() { commitNote(); if (actions.pop()) redraw(); }

    /* --- 坐标换算：显示尺寸与画布尺寸可能不同 --- */
    function pointIn(event) {
      const box = canvas.getBoundingClientRect();
      const x = (event.clientX - box.left) * canvas.width / box.width;
      const y = (event.clientY - box.top) * canvas.height / box.height;
      return { x: Math.max(0, Math.min(canvas.width, x)), y: Math.max(0, Math.min(canvas.height, y)) };
    }

    /* --- 划线 --- */
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      const edge = regionEdgeAt(event);
      if (edge) { startRegionDrag(event, edge); return; }
      event.preventDefault();
      commitNote();
      // 开始划线后不再挂着小圆点，免得浮在高亮框边上挡视线
      if (handlesHover) { handlesHover = false; paintHandles(); }
      try { canvas.setPointerCapture(event.pointerId); } catch { /* 不支持指针捕获 */ }
      stroke = { type: "stroke", color: PEN, width: 3.5 * ratio, points: [pointIn(event)] };
      actions.push(stroke);
      syncTools();
      holdControls(true);
      drawStroke(g, stroke, ratio);
      // 按住不动 0.6 秒：这一笔撤销，原地写备注
      pressAt = { clientX: event.clientX, clientY: event.clientY };
      noteTimer = setTimeout(() => {
        if (!pressAt) return;
        const at = pressAt; pressAt = null;
        if (stroke) { const i = actions.indexOf(stroke); if (i >= 0) actions.splice(i, 1); stroke = null; }
        redraw();
        openNote({ preventDefault() {}, clientX: at.clientX, clientY: at.clientY });
        holdControls(false);
      }, 600);
    });
    canvas.addEventListener("pointermove", (event) => {
      moveRegionDrag(event);
      hoverRegion(event);
      if (pressAt && Math.hypot(event.clientX - pressAt.clientX, event.clientY - pressAt.clientY) > 6) {
        clearTimeout(noteTimer); pressAt = null;
      }
      if (!stroke) return;
      const point = pointIn(event), last = stroke.points[stroke.points.length - 1];
      if (Math.abs(point.x - last.x) + Math.abs(point.y - last.y) < 0.7) return;
      // 只补画新的一段：整张重画在手机上会跟手不跟手
      g.strokeStyle = stroke.color; g.lineWidth = stroke.width; g.lineCap = "round"; g.lineJoin = "round";
      g.beginPath(); g.moveTo(last.x, last.y); g.lineTo(point.x, point.y); g.stroke();
      stroke.points.push(point);
    });
    let controlsTimer = 0;
    /* 落笔时才让出事件；抬手立即恢复可点，只让它们淡着，避免刚划完点不到「×」 */
    function holdControls(holding) {
      clearTimeout(controlsTimer);
      if (holding) { dialog.classList.remove("is-faded"); dialog.classList.add("is-drawing"); return; }
      dialog.classList.remove("is-drawing");
      dialog.classList.add("is-faded");
      controlsTimer = setTimeout(() => dialog.classList.remove("is-faded"), 400);
    }
    const endStroke = (event) => {
      clearTimeout(noteTimer); pressAt = null;
      endRegionDrag(event);
      stroke = null;
      holdControls(false);
      placeUndo(); // 笔尖落定，撤销再贴过去（划线途中不跟着抖）
    };
    canvas.addEventListener("pointerup", endStroke);
    canvas.addEventListener("pointercancel", endStroke);
    canvas.addEventListener("pointerleave", (event) => {
      endStroke(event);
      // 鼠标离开高亮框：小圆点和拉伸光标一起收，不留在画面上
      handlesHover = false;
      if (!regionDrag) canvas.style.cursor = "";
      paintHandles();
    });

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
      if (event.isComposing || event.keyCode === 229) return; // 中文输入法选词时的回车 / Esc 归输入法
      if (event.key === "Enter") { event.preventDefault(); commitNote(); }
      else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); noteAt = null; input.hidden = true; input.value = ""; }
    });
    input.addEventListener("blur", commitNote);
    input.addEventListener("focus", () => setTimeout(() => input.scrollIntoView({ block: "center", behavior: "smooth" }), 120));

    /* --- 确认：这时才截一次图，把页面、蒙层、标注合成一张 ---
       截图要几秒：期间再点只会多截一张、多开一个新建会话，所以进行中直接忽略；
       元素被重渲染就找回新节点，找不回截整屏；都截不到不发空图，放开按钮让用户重试，不留一个没反应的界面。 */
    let confirming = false;
    async function confirm() {
      if (confirming || closing) return;
      confirming = true;
      confirmButton.disabled = true;
      const confirmStart = performance.now();
      const busy = piRemodelBusyOpen();
      try {
        commitNote();
        const base = await captureBase();
        if (closing) { busy.close(); return; } // 截图期间用户已经取消
        // 元素、整屏都截不到：不发一张只有蒙层的空图，留在标注界面让用户再点一次
        if (!base) throw new Error("页面刚刷新，截图没成功，请再点一次确认");
        const composeStart = performance.now();
        const out = compose(base);
        remodelDiag("confirm_compose", { durationMs: msSince(composeStart), width: out.width, height: out.height });
        const encodeStart = performance.now();
        const blob = await new Promise((resolve) => out.toBlob(resolve, "image/png"));
        remodelDiag("confirm_encode_png", { durationMs: msSince(encodeStart), bytes: blob?.size || 0, width: out.width, height: out.height });
        if (!blob) throw new Error("生成图片失败，请重试");
        const file = new File([blob], `改造-${renameFile(label)}.png`, { type: "image/png" });
        const context = `改造对象：${page} · ${label}`;
        busy.close();
        if (typeof rtStartNewSession !== "function") throw new Error("会话页还没就绪，请稍后再试");
        close();
        if (rtStartNewSession(context, { elementRemodel: true }) === false) return;
        const attachStart = performance.now();
        if (typeof rtAddImages === "function") await rtAddImages("new", [file]);
        else if (typeof announce === "function") announce("附件组件还没就绪，请手动把截图加进来");
        remodelDiag("confirm_attach", { durationMs: msSince(attachStart), bytes: blob.size, width: out.width, height: out.height });
        remodelDiag("confirm_total", { durationMs: msSince(confirmStart), bytes: blob.size, width: out.width, height: out.height });
      } catch (error) {
        remodelDiag("confirm_failed", { durationMs: msSince(confirmStart), reason: String(error?.message || "生成图片失败").slice(0, 120) });
        busy.close();
        if (typeof announce === "function") announce(error?.message || "生成图片失败，请重试");
        if (!closing) { confirming = false; confirmButton.disabled = false; }
      }
    }

    /** 先截选中的元素（标注期间被重渲染了就按特征找回新节点）；找不回或截失败，退一步截当前整屏。
     *  高亮框和标注都是按屏幕坐标画在蒙层上的，整屏图上位置照样对得上。都不行返回 null。 */
    async function captureBase() {
      const reason = (error) => String(error?.message || "截图失败").slice(0, 120);
      let target = el.isConnected ? el : piRemodelRelocate(fingerprint);
      if (target !== el) remodelDiag("confirm_relocate", { durationMs: 0, reason: target ? "found" : "missing" });
      if (target) {
        el = target;
        const captureStart = performance.now();
        try {
          const base = await withTimeout(piRemodelCapture(target, { mask: false, scroll: false }), CAPTURE_TIMEOUT_MS);
          remodelDiag("confirm_capture", { durationMs: msSince(captureStart) });
          return base;
        } catch (error) {
          remodelDiag("confirm_capture", { durationMs: msSince(captureStart), reason: reason(error) });
          // 截图库卡死（超时）时整屏也是同一个渲染器，不再等第二个 12 秒
          if (error?.message === "截图超时" || closing) return null;
        }
      }
      const screenStart = performance.now();
      try {
        const base = await withTimeout(piRemodelCapture(piRemodelScreenAnchor(fingerprint), { mask: false, scroll: false, screen: true }), CAPTURE_TIMEOUT_MS);
        remodelDiag("confirm_screen", { durationMs: msSince(screenStart) });
        return base;
      } catch (error) {
        remodelDiag("confirm_screen", { durationMs: msSince(screenStart), reason: reason(error) });
        return null;
      }
    }

    /** 页面截不到时至少把元素本体放进洞里，蒙层与标注照常保留。 */
    function compose(base) {
      if (base && !base.degraded) {
        const out = document.createElement("canvas");
        out.width = base.canvas.width; out.height = base.canvas.height;
        const og = out.getContext("2d");
        og.drawImage(base.canvas, 0, 0);
        og.drawImage(canvas, 0, 0, out.width, out.height);
        return out;
      }
      const out = document.createElement("canvas");
      out.width = canvas.width; out.height = canvas.height;
      const og = out.getContext("2d");
      og.fillStyle = pageBg(); og.fillRect(0, 0, out.width, out.height);
      if (base?.canvas && hole.w > 0 && hole.h > 0) {
        const scale = Math.min(hole.w / base.canvas.width, hole.h / base.canvas.height);
        const w = base.canvas.width * scale, hgt = base.canvas.height * scale;
        og.drawImage(base.canvas, hole.x + (hole.w - w) / 2, hole.y + (hole.h - hgt) / 2, w, hgt);
      }
      og.drawImage(canvas, 0, 0);
      return out;
    }

    /* 关蒙层不能把这一下手指漏给下面的页面：按下就移除 dialog 的话，浏览器会把
       随后的 click 按同一坐标逆给底下的按钮（用户反馈「关闭的同时把下面的按钮也点了」）。
       所以按下时只把画面淡掉，dialog 留在原位继续吃这一下的 pointerup / click，
       等这轮手势过去再真正移除；确认 / Esc 这类已过完手势的关闭直接收。 */
    let closing = false, closeTimer = 0, releaseTimer = 0;
    function close(options = {}) {
      if (closing) return;
      closing = true;
      if (!options.keepHit) { finishClose(); return; }
      dialog.classList.add("is-closing");
      window.addEventListener("click", onCloseGesture, true);
      window.addEventListener("pointerup", onCloseRelease, true);
      window.addEventListener("pointercancel", onCloseGesture, true);
      closeTimer = setTimeout(finishClose, 2600); // 拿不到 click 也不要留一层看不见的蒙层
    }
    function onCloseGesture() { finishClose(); }
    function onCloseRelease() {
      clearTimeout(releaseTimer);
      releaseTimer = setTimeout(finishClose, 320); // click 一般紧跟 pointerup；没有就自己收
    }
    function finishClose() {
      clearTimeout(closeTimer);
      clearTimeout(releaseTimer);
      window.removeEventListener("click", onCloseGesture, true);
      window.removeEventListener("pointerup", onCloseRelease, true);
      window.removeEventListener("pointercancel", onCloseGesture, true);
      try { dialog.close(); } catch { /* 已经关了 */ }
      teardown();
    }
    function teardown() {
      if (!dialog.isConnected) return;
      clearTimeout(controlsTimer);
      clearTimeout(handlesTimer);
      clearTimeout(noteTimer);
      window.removeEventListener("resize", syncViewport);
      window.visualViewport?.removeEventListener?.("resize", syncViewport);
      window.visualViewport?.removeEventListener?.("scroll", syncViewport);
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
