"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
/*
 * 通用图片放大查看：滚轮 / 双指自由放大缩小、拖动平移、双击切换适应/放大；
 * 多张时左右滑动或 ‹ › / ←→ 切换（当前图加载完后预加载并解码左右各 PRELOAD_SPAN 张，滑过去即显示）；未放大时下拉关闭；Esc 或点背景关闭。
 *
 * 用法：
 *   openImageZoom("https://…/a.png", "a.png")
 *   openImageZoom([{ src, name }, …], 2)   // 从第 3 张开始，可左右切换
 *   openImageZoom([{ src, name, original }])  // src 是压缩图，栏上多一个「原图」按钮切到 original
 *   openImageZoom([{ src, thumb }])  // thumb：页面上已经显示过的缩略图，清晰图到之前先用它垫着（秒开、滑过去不空白）
 *   openImageZoom(items, i, { loadItems, itemKey })  // 先用页面上已有的图打开，后台补齐整套图；按 itemKey 合并，正在看的那张不跳走
 *
 * 带 original 的条目：压缩图用 fetch 取（读响应头 X-Image-Compressed / X-Image-Original-Bytes），
 * 文件名旁标「已压缩 · WEBP 94 KB · 原图 1.2 MB」——文件名仍是原名（.png），单看名字分不出压没压缩。
 * img 的 data-source 记着当前显示的地址（压缩图经 blob: 显示）。
 *
 * 只做图片展示，不读取业务数据；动态变换一律走 CSSOM（el.style.xxx），不拼内联 style，避免被 CSP 拦。
 */
(function () {
  let active = null;
  /** 左右各预加载几张；更远的释放掉（blob: 和解码缓存），长图集也不会越翻越占内存 */
  const PRELOAD_SPAN = 3;
  const PRELOAD_PARALLEL = 3;
  /** 图片读不到：画框 + 斜线 */
  const BROKEN_ICON = "M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM3 17l5-5 4 4 3-3 6 6M4 20 20 4M8 7h.01";

  function close(reason = "close") {
    if (!active) return;
    const a = active;
    active = null;
    document.removeEventListener("keydown", a.onKey, true);
    if (a.onHashChange) window.removeEventListener("hashchange", a.onHashChange);
    a.resizeObserver.disconnect();
    a.busyObserver?.disconnect();
    a.overlay.remove();
    document.body.classList.remove("image-zoom-open");
    for (const it of a.items || []) if (it.blobUrl) URL.revokeObjectURL(it.blobUrl);
    a.onClose?.(reason);
  }

  function normalize(a, b) {
    if (Array.isArray(a)) {
      const items = a
        .filter(Boolean)
        .map((it) => (typeof it === "string" ? { src: it, name: "" } : { ...it, src: it.src, name: it.name || "", original: it.original || "" }))
        .filter((it) => it.src);
      const index = Number.isInteger(b) ? Math.min(Math.max(0, b), Math.max(0, items.length - 1)) : 0;
      return { items, index };
    }
    return { items: [{ src: a, name: typeof b === "string" ? b : "" }], index: 0 };
  }

  function openImageZoom(a, b, options = {}) {
    let { items, index } = normalize(a, b);
    if (!items.length) return;
    close();

    let current = index, entry = index;
    let loadToken = 0;
    const state = { scale: 1, tx: 0, ty: 0, max: 8 };

    const overlay = document.createElement("div");
    overlay.className = "image-zoom";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", items.length > 1 ? _t("查看图片") : _t("查看图片 {name}", { name: items[index].name }));

    const title = document.createElement("span");
    title.className = "image-zoom-name";
    const counter = document.createElement("span");
    counter.className = "image-zoom-counter";
    const level = document.createElement("span");
    level.className = "image-zoom-level";
    /* 会话 / 消息里的看图（产物库预览之外）：全黑沉浸，顶栏只留关闭 · 页码 · 更多，底部缩略图条 */
    const immersive = !options.artifactMode;
    if (immersive) overlay.classList.add("is-immersive");

    const mkButton = (label, text, onClick, extraClass) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = extraClass || "image-zoom-btn";
      btn.setAttribute("aria-label", label);
      btn.title = label;
      btn.textContent = text;
      btn.addEventListener("click", onClick);
      return btn;
    };

    const stage = document.createElement("div");
    stage.className = "image-zoom-stage";
    const img = document.createElement("img");
    img.className = "image-zoom-img";
    img.draggable = false;
    // 用户正在看的这一张优先于旁边预载的图和后台读取；慢链路上先把它拉下来。
    img.setAttribute("fetchpriority", "high");
    const neighbors = [-1, 1].map((side) => {
      const el = document.createElement("img");
      el.className = "image-zoom-neighbor";
      el.draggable = false;
      el.setAttribute("fetchpriority", "low");
      el.alt = "";
      el.setAttribute("aria-hidden", "true");
      // 滑到一半时旁边那张还没好：跟着它一起移动的「正在加载…」，而不是一块空白
      const note = document.createElement("p");
      note.className = "image-zoom-neighbor-loading";
      note.setAttribute("aria-hidden", "true");
      stage.append(el, note);
      return { el, note, side };
    });
    const placeNeighbors = () => {
      for (const { el, note, side } of neighbors) note.style.transform = el.style.transform = `translateX(${side * stride() + slideX}px)`;
    };
    stage.append(img);
    /* 换地址后浏览器会一直显示上一张，直到新图解码完——切到另一张时先藏起来（只显示「正在加载…」），
       加载完 / 失败再露出，免得把上一张当成这一张。同一张图的换源（blob:、原图）不藏。 */
    const markPending = (el) => el.classList.toggle("pending", !(el.complete && el.naturalWidth));
    for (const el of [img, ...neighbors.map(n => n.el)]) {
      for (const type of ["load", "error"]) el.addEventListener(type, () => el.classList.remove("pending"));
    }
    let slideX = 0, dismissY = 0, settling = false;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const stride = () => stage.clientWidth + 16;
    function paintGesture() {
      img.style.transform = `translate(${slideX}px, ${dismissY}px) scale(${Math.max(.75, 1 - dismissY / Math.max(1, stage.clientHeight) * .3)})`;
      placeNeighbors();
      if (!options.artifactMode) overlay.style.backgroundColor = `color-mix(in srgb, var(--shadow-ink) ${(100 * (1 - Math.min(.8, dismissY / Math.max(1, stage.clientHeight)))).toFixed(1)}%, transparent)`; // 下拉关闭时遮罩随距离变淡
    }
    /** 要走 fetch 取压缩图的条目，blob: 没好之前给 null——不让 <img> 再并行下一遍同一张 */
    const needsFetch = (item) => item.original && item.original !== item.src && !item.showingOriginal;
    const displayUrl = (item) => item.showingOriginal ? item.original
      : item.blobUrl || (needsFetch(item) && !item.fetchFailed ? null : item.src);
    function refreshNeighbors() {
      for (const { el, side } of neighbors) {
        const item = items[current + side];
        el.hidden = !item;
        if (!item) continue;
        const url = displayUrl(item) || item.thumb;
        if (!url) { el.removeAttribute("src"); el.classList.add("pending"); }
        else if (el.getAttribute("src") !== url) { el.src = url; markPending(el); }
      }
    }
    function syncNeighbors() {
      refreshNeighbors();
      slideX = dismissY = 0;
      paintGesture();
    }
    function settle(x = 0, y = 0, done = () => {}) {
      if (settling) return;
      settling = true;
      const elements = [img, ...neighbors.flatMap(n => [n.el, n.note]), overlay];
      const before = elements.map(el => ({ transform: el.style.transform, backgroundColor: el.style.backgroundColor }));
      slideX = x; dismissY = y;
      paintGesture();
      const animations = elements.map((el, i) => el.animate([
        before[i], { transform: el.style.transform, backgroundColor: el.style.backgroundColor }
      ], { duration: reducedMotion ? 0 : 260, easing: "cubic-bezier(.22,.75,.25,1)" }));
      Promise.all(animations.map(a => a.finished.catch(() => {}))).then(() => {
        settling = false;
        if (active?.overlay !== overlay) return;
        done();
      });
    }

    const apply = () => {
      img.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale})`;
      level.textContent = `${Math.round(state.scale * 100)}%`;
    };
    const clampScale = (s) => Math.min(state.max, Math.max(1, s));
    /** 以 (cx,cy)（相对舞台中心）为锚点缩放，锚点下的像素保持不动 */
    const zoomTo = (next, cx, cy) => {
      if (settling) return;
      const target = clampScale(next);
      if (target === state.scale) return;
      const k = target / state.scale;
      state.tx = cx - k * (cx - state.tx);
      state.ty = cy - k * (cy - state.ty);
      state.scale = target;
      apply();
    };
    const reset = () => { state.scale = 1; state.tx = 0; state.ty = 0; apply(); };
    const centerOf = (x, y) => {
      const r = stage.getBoundingClientRect();
      return { cx: x - r.left - r.width / 2, cy: y - r.top - r.height / 2 };
    };

    const prevBtn = mkButton(_t("上一张"), "‹", () => go(-1), "image-zoom-nav prev");
    const badge = document.createElement("span");
    badge.className = "image-zoom-badge";
    badge.hidden = true;
    const fmtBytes = (n) => n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
    /** 文件名旁的标记：压缩版显示格式与大小、原图大小；看原图时显示原图大小 */
    function renderBadge(item) {
      const info = item.info;
      originalSize.textContent = info?.originalBytes ? fmtBytes(info.originalBytes) : "";
      if (!info) { badge.hidden = true; return; }
      badge.hidden = false;
      const compressed = info.compressed && !item.showingOriginal;
      badge.classList.toggle("compressed", compressed);
      badge.textContent = compressed
        ? _t("已压缩 · {format} {v2}{v3}", { format: info.format, v2: fmtBytes(info.bytes), v3: info.originalBytes ? _t(" · 原图 {v1}", { v1: fmtBytes(info.originalBytes) }) : "" })
        : _t("原图{v1}", { v1: info.originalBytes ? ` · ${fmtBytes(info.originalBytes)}` : "" });
      badge.title = compressed ? _t("为加快加载显示的是压缩图，点「原图」看原始文件") : _t("显示的是原始文件");
    }
    /** 取压缩图：读出是否压缩与原图大小，转成 blob: 显示；同一张只取一次 */
    function fetchItem(item) {
      if (!item.original || item.original === item.src) return null;
      if (!item.pending) {
        item.pending = fetch(item.src, { credentials: "same-origin" }).then(async (r) => {
          if (!r.ok) {
            item.error = (await r.json().catch(() => null))?.error || _t("图片暂时无法读取，请稍后重试。");
            throw new Error(String(r.status));
          }
          const blob = await r.blob();
          item.info = {
            compressed: r.headers.get("x-image-compressed") === "1",
            bytes: blob.size,
            originalBytes: Number(r.headers.get("x-image-original-bytes")) || 0,
            format: ((blob.type || "").split("/")[1] || "").toUpperCase(),
          };
          if (active && active.items === items) item.blobUrl = URL.createObjectURL(blob);
          return item;
        });
        item.pending.then(() => { item.fetchFailed = false; }, () => { item.pending = null; item.fetchFailed = true; });
      }
      return item.pending;
    }
    /** source：请求的地址（压缩图 / 原图）；shown：实际给 img 的地址（压缩图是 blob:） */
    function setSource(source, shown = source) { img.dataset.source = source; img.src = shown; delete img.dataset.thumb; }
    /** 同一张图换成清晰版：正垫着缩略图时不藏起来（新图解码完之前浏览器继续显示缩略图） */
    function upgrade(shown) {
      const fromThumb = img.dataset.thumb === "1" && img.complete && img.naturalWidth;
      setSource(items[current].src, shown);
      if (!fromThumb) markPending(img);
    }
    /* 默认看压缩图（公网更快）；需要看清细节时切原图，缩放位置不变 */
    const originalBtn = mkButton(_t("查看原图"), _t("原图"), () => {
      menu?.hidePopover?.();
      const item = items[current];
      if (!item.original || item.showingOriginal) return;
      item.showingOriginal = true;
      originalBtn.hidden = true;
      stage.classList.add("loading");
      setSource(item.original);
      renderBadge(item);
    });
    originalBtn.classList.add("image-zoom-original");
    const originalSize = document.createElement("em");
    if (immersive) {
      originalBtn.className = "image-zoom-menu-item image-zoom-original";
      originalBtn.removeAttribute("title");
      originalBtn.textContent = "";
      actionIcon(originalBtn, "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5");
      const label = document.createElement("span"); label.textContent = _t("查看原图");
      originalBtn.append(label, originalSize);
    }
    const nextBtn = mkButton(_t("下一张"), "›", () => go(1), "image-zoom-nav next");

    /* 预加载：先下一张、再上一张、再往外，最多 PRELOAD_PARALLEL 路并行；
       每张取完后 decode() 并留住 Image 对象，切过去时 <img> 同步就是解码好的，不会闪「正在加载…」。 */
    let preloadQueue = [], preloadBusy = 0, preloadAfterMain = null, preloadTimer = 0;
    function warm(item) {
      return Promise.resolve(fetchItem(item)).catch(() => null).then(() => {
        const url = displayUrl(item);
        if (!url || item.warmUrl === url) return;
        const pre = new Image();
        pre.fetchPriority = "low";
        pre.src = url;
        return pre.decode().then(() => { item.warm = pre; item.warmUrl = url; }, () => {});
      });
    }
    function pumpPreload() {
      while (preloadBusy < PRELOAD_PARALLEL && preloadQueue.length) {
        const item = preloadQueue.shift();
        if (item.warming || (item.warmUrl && item.warmUrl === displayUrl(item))) continue;
        item.warming = true; preloadBusy++;
        warm(item).finally(() => {
          item.warming = false; preloadBusy--;
          if (active?.overlay !== overlay) return;
          refreshNeighbors();
          if (immersive) renderStrip();
          pumpPreload();
        });
      }
    }
    function preloadAround(i) {
      const order = [];
      for (let d = 1; d <= PRELOAD_SPAN; d++) order.push(i + d, i - d);
      preloadQueue = order.filter((j) => j >= 0 && j < items.length).map((j) => items[j]);
      // 远处的释放掉；回来时重新取
      items.forEach((item, j) => {
        if (Math.abs(j - i) <= PRELOAD_SPAN + 2 || item.warming) return;
        if (item.blobUrl) { URL.revokeObjectURL(item.blobUrl); item.blobUrl = ""; item.pending = null; }
        item.warm = null; item.warmUrl = "";
      });
      pumpPreload();
    }
    /** 紧挨着的左右两张马上开始取（滑过去就是清晰图）；更远的等当前这张加载完（或最多等 1 秒）再取 */
    function schedulePreload(i) {
      preloadQueue = [];
      clearTimeout(preloadTimer);
      if (items.length < 2) return;
      preloadQueue = [items[i + 1], items[i - 1]].filter(Boolean);
      pumpPreload();
      const run = () => { if (preloadAfterMain !== run || !overlay.isConnected) return; preloadAfterMain = null; clearTimeout(preloadTimer); preloadAround(i); };
      preloadAfterMain = run;
      if (img.complete && img.naturalWidth && img.dataset.thumb !== "1") run();
      else preloadTimer = setTimeout(run, 1000);
    }

    function show(i) {
      current = i;
      renderNavigation();
      const item = items[i];
      title.textContent = item.name || _t("第 {v1} 张", { v1: i + 1 });
      title.title = item.name || "";
      counter.textContent = items.length > 1 || options.artifactMode ? `${i + 1} / ${items.length}` : "";
      prevBtn.hidden = i === 0;
      nextBtn.hidden = i === items.length - 1;
      reset();
      syncNeighbors();
      stage.classList.remove("error");
      overlay.classList.remove("has-image-error");
      originalBtn.hidden = !item.original || item.original === item.src || item.showingOriginal || (item.info && !item.info.compressed);
      stage.classList.add("loading");
      img.hidden = false;
      img.alt = item.name || _t("图片");
      renderBadge(item);
      const switched = img.shownItem !== item || !img.getAttribute("src");
      img.shownItem = item;
      mountCollect(item);
      const token = ++loadToken;
      const job = item.showingOriginal ? null : fetchItem(item);
      if (job) {
        if (item.blobUrl) { setSource(item.src, item.blobUrl); if (switched) markPending(img); }
        else if (item.thumb) {
          // 压缩图还在 fetch：先显示页面上已有的缩略图垫着，清晰图到了再换
          setSource(item.src, item.thumb);
          img.dataset.thumb = "1";
          if (switched) markPending(img);
        } else {
          // 压缩图还在 fetch：等 blob:，不让 <img> 再并行下载一遍
          img.dataset.source = item.src;
          img.removeAttribute("src");
          img.classList.add("pending");
        }
        job.then(() => {
          if (token !== loadToken) return;
          renderBadge(item);
          // 服务端发回的就是原图（已经够小或不能压缩）：「原图」按钮没有意义
          if (!item.info.compressed) originalBtn.hidden = true;
          if (immersive) renderStrip();
          if (img.getAttribute("src") !== item.blobUrl) upgrade(item.blobUrl || item.src);
        }, () => { if (token === loadToken) upgrade(item.src); });
      } else {
        setSource(item.showingOriginal ? item.original : item.src);
        if (switched) markPending(img);
        if (img.complete && img.naturalWidth) stage.classList.remove("loading");
      }
      schedulePreload(i);
    }
    const footer = document.createElement("nav");
    footer.className = "image-zoom-footer";
    footer.setAttribute("aria-label", options.onLocate ? _t("会话图片导航") : _t("图片导航"));
    /* 产物控件固定在右下角；切图时按当前这张重建（已加入状态由产物目录自己恢复）。 */
    const collectHost = document.createElement("div");
    collectHost.className = "image-zoom-collect-host";
    if (options.artifactMode) { overlay.classList.add("is-artifact-preview"); footer.prepend(collectHost); }
    else if (!immersive) overlay.append(collectHost);
    /** 控件贴着页面右下角，但要落在图片导航栏上方；导航栏高度会随「定位 / 回到进入处」两行变化。 */
    function placeCollect() {
      const node = collectHost.firstElementChild;
      if (!node) return;
      if (!options.artifactMode && !immersive) node.style.bottom = `${(footer.hidden ? 0 : footer.offsetHeight) + 12}px`;
    }
    function mountCollect(item) {
      collectHost.replaceChildren();
      if (!options.tagControl) return;
      const node = options.tagControl(item, { capture: () => window.piArtifactCollect?.captureImageElement?.(img) });
      if (!node) return;
      node.classList.add(immersive ? "is-menu" : "is-overlay");
      collectHost.append(node);
      placeCollect();
    }
    const rail = document.createElement("div");
    rail.className = "image-zoom-rail";
    rail.tabIndex = 0;
    rail.setAttribute("role", "slider");
    rail.setAttribute("aria-label", _t("图片位置"));
    rail.setAttribute("aria-valuemin", "1");
    const navigationStatus = document.createElement("span");
    navigationStatus.className = "image-zoom-index-status";
    navigationStatus.setAttribute("role", "status");
    const retry = mkButton(_t("重新加载会话图片"), _t("重试"), () => void loadGallery());
    retry.hidden = true;
    const locate = mkButton(options.locateLabel || _t("定位这条消息"), "", () => {
      const item = items[current]; close("locate");
      Promise.resolve(options.onLocate?.(item)).catch(() => {
        if (typeof announce === "function") announce(_t("消息定位失败，请重试"));
      });
    });
    const back = mkButton(_t("回到进入处"), "", () => {
      if (!settling) { show(entry); rail.focus({ preventScroll: true }); }
    });
    function actionIcon(button, path) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
      const shape = document.createElementNS(svg.namespaceURI, "path");
      shape.setAttribute("d", path); svg.append(shape); button.append(svg);
    }
    actionIcon(locate, "M8 4H4v4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 9h8M8 13h6");
    actionIcon(back, "M9 5 3 11l6 6M3 11h10a7 7 0 0 1 7 7v2");
    const actions = document.createElement("div");
    actions.className = "image-zoom-location-actions";
    actions.append(locate, back);
    actions.hidden = !options.onLocate;
    /* 沉浸模式：底部缩略图条（当前白框、进入处下面一个小点），可点可横向滑；定位消息收进「⋯」 */
    const strip = document.createElement("div");
    strip.className = "image-zoom-strip";
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", _t("会话里的图片"));
    /* 格子里的小图：页面上已有的缩略图直接复用；会话图片取 size=mini（长边 240 的小 WebP）；
       没有小图版本的（外链、普通图集）只给当前附近几张填图（和预加载同一批，不额外下载），走到附近再填 */
    const miniOf = (it) => it.thumb || (/[?&]size=view\b/.test(it.src) ? it.src.replace(/([?&]size=)view\b/, "$1mini") : "");
    const fillThumb = (btn, item, i) => {
      if (btn.dataset.filled || btn.classList.contains("broken")) return;
      // 附近的图用预加载已经取到的同一份（压缩图是 blob:），不另起请求；还没取到就等预加载完再填
      const url = miniOf(item) || (Math.abs(i - current) <= PRELOAD_SPAN ? displayUrl(item) : "");
      if (!url) return;
      btn.dataset.filled = "1";
      const pic = document.createElement("img");
      pic.alt = ""; pic.loading = "lazy"; pic.decoding = "async"; pic.draggable = false;
      pic.addEventListener("error", () => { btn.classList.add("broken"); pic.remove(); actionIcon(btn, BROKEN_ICON); }, { once: true });
      pic.src = url;
      btn.append(pic);
    };
    let stripSignature = "";
    function renderStrip() {
      strip.hidden = items.length < 2;
      const signature = items.map(it => it.id || it.src).join("\n");
      if (signature !== stripSignature) {
        stripSignature = signature;
        strip.replaceChildren(...items.map((item, i) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "image-zoom-thumb";
          btn.setAttribute("aria-label", _t("第 {v1} 张：{v2}", { v1: i + 1, v2: item.name || _t("图片") }));
          btn.addEventListener("click", () => { if (!settling && i !== current) show(i); });
          return btn;
        }));
      }
      [...strip.children].forEach((btn, i) => {
        fillThumb(btn, items[i], i);
        btn.classList.toggle("current", i === current);
        btn.classList.toggle("entry", i === entry && items.length > 1);
        if (i === current) btn.setAttribute("aria-current", "true"); else btn.removeAttribute("aria-current");
      });
      const cur = strip.children[current];
      if (cur && strip.clientWidth) strip.scrollTo({ left: cur.offsetLeft - (strip.clientWidth - cur.offsetWidth) / 2, behavior: reducedMotion ? "auto" : "smooth" });
    }
    strip.addEventListener("keydown", ev => {
      if (ev.key !== "Home" && ev.key !== "End") return;
      ev.preventDefault(); if (!settling) { show(ev.key === "Home" ? 0 : items.length - 1); strip.children[current]?.focus({ preventScroll: true }); }
    });
    if (immersive) footer.append(strip, navigationStatus, retry);
    else footer.append(rail, actions, navigationStatus, retry);
    if (options.artifactMode) {
      // 产物只有单行底部操作区；多图导航浮在画布内，来源定位收进顶部详情。
      actions.hidden = true;
      stage.append(rail, navigationStatus, retry);
    }
    let railSignature = "", railPointer = null;
    function renderNavigation() {
      if (immersive) {
        renderStrip();
        footer.hidden = strip.hidden && !navigationStatus.textContent && retry.hidden;
        return;
      }
      footer.hidden = !options.onLocate && !options.tagControl && items.length < 2;
      if (options.artifactMode) rail.hidden = items.length < 2;
      rail.setAttribute("aria-valuemax", String(items.length));
      rail.setAttribute("aria-valuenow", String(current + 1));
      rail.setAttribute("aria-valuetext", _t("当前第 {v1} 张，共 {length} 张；从第 {v3} 张进入", { v1: current + 1, length: items.length, v3: entry + 1 }));
      const away = current !== entry;
      locate.hidden = !away && !options.locateAlways;
      back.hidden = !away;
      const position = i => items.length === 1 ? 50 : i / (items.length - 1) * 100;
      locate.style.left = `${position(current)}%`;
      back.style.left = `${position(entry)}%`;
      // Nearby markers retain distinct touch targets by placing the entry action one row lower.
      actions.classList.toggle("nearby", away && Math.abs(position(current) - position(entry)) * rail.clientWidth / 100 < 44);
      const signature = items.map(it => it.id || it.src).join("\n");
      if (signature !== railSignature) {
        railSignature = signature; rail.replaceChildren();
        items.forEach((item, i) => {
          const dot = document.createElement("span");
          dot.className = "image-zoom-dot";
          dot.style.left = `${items.length === 1 ? 50 : i / (items.length - 1) * 100}%`;
          dot.title = _t("第 {v1} 张：{v2}", { v1: i + 1, v2: item.name || _t("图片") });
          rail.append(dot);
        });
      }
      [...rail.children].forEach((dot, i) => {
        dot.classList.toggle("current", i === current);
        dot.classList.toggle("entry", i === entry);
      });
      placeCollect();
    }
    const scrub = x => {
      const r = rail.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(1, (x - r.left) / Math.max(1, r.width)));
      const i = Math.round(fraction * (items.length - 1));
      if (!settling && i !== current) show(i);
    };
    rail.addEventListener("pointerdown", ev => {
      if (ev.button !== 0) return;
      ev.preventDefault(); railPointer = ev.pointerId; rail.focus({ preventScroll: true });
      try { rail.setPointerCapture(ev.pointerId); } catch { /* Synthetic tests */ }
      scrub(ev.clientX);
    });
    rail.addEventListener("pointermove", ev => { if (railPointer === ev.pointerId) scrub(ev.clientX); });
    const releaseRail = ev => { if (railPointer === ev.pointerId) railPointer = null; };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) rail.addEventListener(type, releaseRail);
    rail.addEventListener("keydown", ev => {
      if (ev.key !== "Home" && ev.key !== "End") return;
      ev.preventDefault(); if (!settling) show(ev.key === "Home" ? 0 : items.length - 1);
    });
    let indexLoading = false;
    async function loadGallery() {
      if (!options.loadItems || indexLoading) return;
      indexLoading = true; retry.hidden = true;
      navigationStatus.textContent = _t("正在收集会话图片…");
      navigationStatus.classList.toggle("is-quiet", immersive);
      try {
        const result = await options.loadItems();
        while (active?.overlay === overlay && (settling || pointers.size || railPointer !== null)) await new Promise(requestAnimationFrame);
        if (active?.overlay !== overlay) return;
        if (!result?.items?.length && !items.length) throw new Error(_t("图片目录为空"));
        /* 和已经打开的图合并：同一张图保留原对象（已解码的图、缩放、正在取的原图都不丢），
           目录里没有、但页面上看得到的图（刚生成的、外链图）按消息顺序留在原位；正在看的那张不跳走。 */
        const keyOf = options.itemKey || ((it) => it.original || it.src);
        const known = new Map(items.map((it) => [keyOf(it), it]));
        const merged = normalize(result.items, 0).items.map((it) => {
          const old = known.get(keyOf(it));
          if (!old) return it;
          known.delete(keyOf(it));
          return Object.assign(old, { ...it, src: old.src, original: old.original, thumb: old.thumb || it.thumb });
        });
        for (const old of known.values()) {
          const at = merged.findIndex((it) => Number(it.seq) > Number(old.seq));
          merged.splice(at < 0 ? merged.length : at, 0, old);
        }
        const viewing = items[current], entered = items[entry], saved = { ...state };
        items = merged; active.items = items;
        entry = Math.max(0, items.indexOf(entered));
        show(Math.max(0, items.indexOf(viewing))); Object.assign(state, saved); apply();
        navigationStatus.textContent = "";
      } catch {
        if (active?.overlay !== overlay) return;
        navigationStatus.textContent = _t("会话图片目录加载失败"); navigationStatus.classList.remove("is-quiet"); retry.hidden = false;
      } finally { indexLoading = false; if (active?.overlay === overlay) renderNavigation(); }
    }

    function go(delta) {
      if (settling) return;
      const next = current + delta;
      if (next < 0 || next >= items.length) return;
      show(next);
    }

    /* 滚轮缩放（鼠标）/ 触控板 */
    stage.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      const { cx, cy } = centerOf(ev.clientX, ev.clientY);
      zoomTo(state.scale * Math.exp(-ev.deltaY * (ev.deltaMode === 1 ? 0.06 : 0.0016)), cx, cy);
    }, { passive: false });

    /* 单指锁定方向：适应窗口时切图/下拉，放大时平移；取消手势始终回位。 */
    const pointers = new Map();
    let drag = null, pinch = null, moved = false, downOnStage = false;
    const beginDrag = (x, y) => ({ x, y, tx: state.tx, ty: state.ty, axis: "", started: performance.now(), pinched: false });
    stage.addEventListener("pointerdown", (ev) => {
      // 原生 popover 会在 pointerup 轻关闭；必须在 pointerdown 记住本次只用于收菜单。
      if (menu?.matches(":popover-open")) { downOnStage = false; return; }
      if (ev.target.closest("button, input, [role='slider']")) { downOnStage = false; return; }
      if (settling || (ev.pointerType === "mouse" && ev.button !== 0)) return;
      try { stage.setPointerCapture(ev.pointerId); } catch { /* synthetic events */ }
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      downOnStage = ev.target === stage || ev.target === img;
      if (pointers.size === 1) {
        moved = false;
        drag = beginDrag(ev.clientX, ev.clientY);
        stage.classList.add("dragging");
      } else if (pointers.size === 2) {
        moved = true;
        slideX = dismissY = 0; paintGesture(); apply();
        drag = null;
        const [p, q] = [...pointers.values()];
        pinch = { dist: Math.hypot(p.x - q.x, p.y - q.y), mid: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } };
      }
    });
    stage.addEventListener("pointermove", (ev) => {
      if (!pointers.has(ev.pointerId)) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pointers.size >= 2 && pinch) {
        const [p, q] = [...pointers.values()];
        const dist = Math.hypot(p.x - q.x, p.y - q.y);
        const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
        if (pinch.dist > 0 && dist > 0) {
          const { cx, cy } = centerOf(mid.x, mid.y);
          zoomTo(state.scale * dist / pinch.dist, cx, cy);
          state.tx += mid.x - pinch.mid.x;
          state.ty += mid.y - pinch.mid.y;
          apply();
        }
        pinch.dist = dist; pinch.mid = mid;
      } else if (drag) {
        const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
        if (Math.hypot(dx, dy) > 6) moved = true;
        if (state.scale > 1.01 || drag.pinched) {
          state.tx = drag.tx + dx; state.ty = drag.ty + dy; apply();
          return;
        }
        if (!drag.axis && moved) drag.axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
        if (drag.axis === "x") {
          const edge = (dx > 0 && current === 0) || (dx < 0 && current === items.length - 1);
          slideX = edge ? Math.sign(dx) * 80 * (1 - Math.exp(-Math.abs(dx) / 240)) : Math.max(-stride(), Math.min(stride(), dx));
        } else if (drag.axis === "y") dismissY = Math.max(0, dy);
        paintGesture();
      }
    });
    const endPointer = (ev) => {
      if (!pointers.has(ev.pointerId)) return;
      pointers.delete(ev.pointerId);
      if (pointers.size < 2) pinch = null;
      if (!pointers.size) {
        stage.classList.remove("dragging");
        if (drag && state.scale <= 1.01 && !drag.pinched) {
          const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
          const elapsed = Math.max(1, performance.now() - drag.started);
          const cancelled = ev.type !== "pointerup";
          if (!cancelled && drag.axis === "y" && (dy > Math.min(160, stage.clientHeight * .22) || (dy > 45 && dy / elapsed > .65))) {
            settle(0, stage.clientHeight, close);
          } else if (!cancelled && drag.axis === "x" && (Math.abs(dx) > stage.clientWidth * .25 || (Math.abs(dx) > 35 && Math.abs(dx) / elapsed > .5))) {
            const delta = dx < 0 ? 1 : -1;
            if (items[current + delta]) settle(-delta * stride(), 0, () => show(current + delta));
            else settle();
          } else if (drag.axis) settle(); /* 没拖动就不回弹：回弹期间会吞掉紧接着的双击放大 */
        }
        drag = null;
      } else if (pointers.size === 1) {
        const [p] = [...pointers.values()];
        drag = { ...beginDrag(p.x, p.y), pinched: true };
      }
    };
    stage.addEventListener("pointerup", endPointer);
    stage.addEventListener("pointercancel", endPointer);
    stage.addEventListener("lostpointercapture", endPointer);

    /* 双击切换适应 / 2×；单击空白处关闭（拖动过就不算点击） */
    stage.addEventListener("dblclick", (ev) => {
      clearTimeout(tapTimer);
      if (ev.target.closest("button, input, [role='slider']")) return;
      if (state.scale > 1.01) return reset();
      const { cx, cy } = centerOf(ev.clientX, ev.clientY);
      zoomTo(2, cx, cy);
    });
    /* 沉浸模式单击图片：上下栏一起隐藏 / 出现（等一下，双击放大时不切）；产物预览仍是点空白处关闭 */
    let tapTimer = 0;
    overlay.addEventListener("pointerdown", (ev) => {
      // 操作控件时取消上一下图片点击的延迟隐藏，避免刚点开菜单胶囊就消失。
      if (ev.target.closest("button, input, a, [role='slider']") || menu?.matches(":popover-open")) clearTimeout(tapTimer);
    }, true);
    stage.addEventListener("click", (ev) => {
      if (!downOnStage || moved) return;
      if (!immersive) { if (ev.target === stage) close(); return; }
      clearTimeout(tapTimer);
      if (ev.detail > 1 || (ev.target !== stage && ev.target !== img)) return;
      tapTimer = setTimeout(() => overlay.classList.toggle("chrome-off"), 260);
    });

    const bar = document.createElement("div");
    bar.className = "image-zoom-bar";
    bar.append(
      title,
      badge,
      counter,
      mkButton(_t("缩小"), "−", () => zoomTo(state.scale / 1.5, 0, 0)),
      level,
      mkButton(_t("放大"), "+", () => zoomTo(state.scale * 1.5, 0, 0)),
      mkButton(_t("适应窗口"), _t("适应"), reset),
      originalBtn,
      mkButton(_t("关闭"), "×", close, "image-zoom-close")
    );
    /* 「⋯」更多：这张图的文件名与大小、查看原图、加入产物、定位到这条消息、下载 */
    let menu = null;
    if (immersive) {
      bar.replaceChildren();
      const closeBtn = mkButton(_t("关闭"), "", close, "image-zoom-icon image-zoom-close");
      actionIcon(closeBtn, "M6 6l12 12M18 6 6 18");
      const count = document.createElement("div");
      count.className = "image-zoom-count";
      const spin = document.createElement("i");
      spin.className = "image-zoom-spin";
      spin.setAttribute("role", "img");
      spin.setAttribute("aria-label", _t("清晰图加载中"));
      count.append(counter, spin);
      const more = mkButton(_t("更多操作"), "", () => {}, "image-zoom-icon image-zoom-more");
      actionIcon(more, "M5 12h.01M12 12h.01M19 12h.01");
      more.setAttribute("aria-expanded", "false");
      menu = document.createElement("div");
      menu.className = "image-zoom-menu";
      menu.id = `image-zoom-menu-${Date.now().toString(36)}`;
      menu.setAttribute("popover", "auto");
      menu.setAttribute("aria-label", _t("这张图"));
      more.setAttribute("popovertarget", menu.id);
      const head = document.createElement("div");
      head.className = "image-zoom-menu-head";
      head.append(title, badge);
      const menuRow = (label, icon, onClick) => {
        const row = mkButton(label, "", () => { menu.hidePopover(); onClick(); }, "image-zoom-menu-item");
        row.removeAttribute("title");
        actionIcon(row, icon);
        const text = document.createElement("span"); text.textContent = label; row.append(text);
        return row;
      };
      const locateRow = menuRow(options.locateLabel || _t("定位到这条消息"), "M4 5h16v11H9l-5 4zM8 9.5h8M8 12.5h5", () => locate.click());
      locateRow.hidden = !options.onLocate;
      const download = document.createElement("a");
      download.className = "image-zoom-menu-item";
      actionIcon(download, "M12 4v11M7 10l5 5 5-5M5 20h14");
      const downloadText = document.createElement("span"); downloadText.textContent = _t("下载"); download.append(downloadText);
      download.addEventListener("click", () => menu.hidePopover());
      menu.append(head, originalBtn, collectHost, locateRow, download);
      menu.addEventListener("toggle", (ev) => {
        const open = ev.newState === "open";
        more.setAttribute("aria-expanded", String(open));
        if (!open) return;
        const item = items[current];
        download.href = item.original || item.src;
        download.setAttribute("download", item.name || "");
        renderBadge(item);
      });
      const actions = document.createElement("div");
      actions.className = "rt-head-pill image-zoom-actions";
      actions.setAttribute("role", "group");
      actions.setAttribute("aria-label", _t("图片操作"));
      more.classList.add("rt-icon-link");
      closeBtn.classList.add("rt-icon-link");
      actions.append(more, closeBtn);
      bar.append(count, actions, menu);
      prevBtn.textContent = ""; actionIcon(prevBtn, "M15 5l-7 7 7 7");
      nextBtn.textContent = ""; actionIcon(nextBtn, "M9 5l7 7-7 7");
    }
    if (options.artifactMode) {
      const header = document.createElement("header");
      header.className = "image-zoom-header";
      const heading = document.createElement("div");
      heading.className = "image-zoom-heading";
      const caption = document.createElement("div");
      caption.className = "image-zoom-caption";
      caption.append(_t("图片 · "), counter);
      heading.append(title, caption);
      const details = document.createElement("dialog");
      details.className = "image-zoom-details";
      details.setAttribute("aria-label", _t("图片详情"));
      const detailsHead = document.createElement("header");
      detailsHead.className = "image-zoom-details-head";
      const detailsTitle = document.createElement("strong");
      detailsTitle.textContent = _t("图片详情");
      const closeDetails = () => details.close();
      detailsHead.append(detailsTitle, mkButton(_t("关闭详情"), "×", closeDetails, "image-zoom-close"));
      const description = document.createElement("dl");
      const openDetails = () => {
        description.replaceChildren();
        const item = items[current];
        const field = (label, value) => {
          if (!value) return;
          const dt = document.createElement("dt"), dd = document.createElement("dd");
          dt.textContent = label; dd.textContent = value; description.append(dt, dd);
        };
        field(_t("名称"), item.name || _t("图片"));
        field(_t("来源会话"), item.artifactItem?.source?.sessionTitle);
        field(_t("文件状态"), stage.classList.contains("error") ? item.error || _t("图片暂时无法读取，请稍后重试。") : stage.classList.contains("loading") ? _t("正在加载…") : _t("可预览"));
        field(_t("图片尺寸"), !stage.classList.contains("error") && img.naturalWidth ? `${img.naturalWidth} × ${img.naturalHeight}` : "");
        for (const button of bar.querySelectorAll("button")) button.disabled = stage.classList.contains("error") || stage.classList.contains("loading");
        details.showModal();
      };
      // 缩放按钮保留在详情内，画布仍支持双指、滚轮和双击。
      bar.querySelector(".image-zoom-close").remove();
      const detailsSource = mkButton(_t("回到原会话"), _t("回到原会话 ↗"), () => locate.click());
      detailsSource.hidden = !options.onLocate;
      details.append(detailsHead, description, bar, detailsSource);
      details.addEventListener("click", (ev) => { if (ev.target === details) closeDetails(); });
      details.addEventListener("keydown", ev => ev.stopPropagation());
      const detailsButton = mkButton(_t("查看图片详情"), _t("详情"), openDetails, "image-zoom-details-button");
      header.append(heading, detailsButton, mkButton(_t("关闭"), "×", close, "image-zoom-close"));
      overlay.append(header, stage, prevBtn, nextBtn, footer, details);
    } else overlay.append(bar, stage, prevBtn, nextBtn, footer);
    const openDialogs = [...document.querySelectorAll("dialog[open]")];
    const dialogHost = openDialogs.at(-1) || null;
    (dialogHost || document.body).append(overlay);
    document.body.classList.add("image-zoom-open");

    img.addEventListener("load", () => { stage.classList.remove("loading"); if (img.dataset.thumb !== "1") preloadAfterMain?.(); });
    img.addEventListener("error", () => {
      // 垫着的缩略图读不到不算失败：等清晰图
      if (img.dataset.thumb === "1") { delete img.dataset.thumb; img.removeAttribute("src"); img.classList.add("pending"); return; }
      preloadAfterMain?.();
      stage.classList.remove("loading");
      stage.classList.add("error");
      img.hidden = true;
      overlay.classList.add("has-image-error");
      if (immersive) {
        errorNote.replaceChildren();
        const icon = document.createElement("span");
        icon.className = "image-zoom-error-icon"; icon.setAttribute("aria-hidden", "true");
        actionIcon(icon, BROKEN_ICON);
        const heading = document.createElement("strong");
        heading.textContent = _t("这张图已经读不到了");
        const copy = document.createElement("p");
        copy.textContent = items.length > 1 ? _t("文件可能被移动或删除。左右滑可以继续看其他图。") : _t("文件可能被移动或删除。");
        errorNote.append(icon, heading, copy);
        if (options.onLocate) errorNote.append(mkButton(_t("去原消息看看"), _t("去原消息看看"), () => locate.click(), "image-zoom-recover"));
      } else if (options.artifactMode) {
        errorNote.replaceChildren();
        const icon = document.createElement("span");
        icon.className = "image-zoom-error-icon"; icon.setAttribute("aria-hidden", "true");
        actionIcon(icon, BROKEN_ICON);
        const heading = document.createElement("strong");
        const message = items[current]?.error || _t("图片暂时无法读取，请稍后重试。");
        heading.textContent = message.includes("已失效") /* i18n-ok: 服务端报错原文 */ ? _t("图片已失效") : _t("图片暂不可用");
        const copy = document.createElement("p");
        copy.textContent = message;
        errorNote.append(icon, heading, copy);
        if (options.onLocate) errorNote.append(mkButton(_t("回到原会话"), _t("回到原会话 ↗"), () => locate.click(), "image-zoom-recover"));
      }
    });

    const onKey = (ev) => {
      // 详情或标签弹层优先处理键盘；承载图片查看器的外层弹层不拦截。
      if ([...document.querySelectorAll("dialog[open]")].some(dialog => !dialog.contains(overlay))) return;
      // 「⋯」菜单打开时：Esc 只关菜单，方向键留给菜单
      if (menu?.matches(":popover-open")) {
        if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); menu.hidePopover(); overlay.querySelector(".image-zoom-more")?.focus(); }
        return;
      }
      if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); close(); return; }
      if (ev.key === "ArrowLeft") { ev.preventDefault(); go(-1); return; }
      if (ev.key === "ArrowRight") { ev.preventDefault(); go(1); return; }
      if (ev.key === "+" || ev.key === "=") { ev.preventDefault(); zoomTo(state.scale * 1.25, 0, 0); }
      if (ev.key === "-" || ev.key === "_") { ev.preventDefault(); zoomTo(state.scale / 1.25, 0, 0); }
      if (ev.key === "0") { ev.preventDefault(); reset(); }
    };
    document.addEventListener("keydown", onKey, true);

    show(index);
    // 加载失败时给一句可读提示
    const errorNote = document.createElement(immersive || options.artifactMode ? "div" : "p");
    errorNote.className = "image-zoom-error";
    errorNote.textContent = _t("图片加载失败或无权读取");
    stage.append(errorNote);
    const loadingNote = document.createElement("p");
    loadingNote.className = "image-zoom-loading";
    loadingNote.setAttribute("role", "status");
    loadingNote.textContent = _t("正在加载…");
    stage.append(loadingNote);

    // 页码旁的小圈：当前这张还在加载、或正垫着缩略图等清晰图时转
    const syncBusy = () => overlay.classList.toggle("is-busy", !stage.classList.contains("error") && (stage.classList.contains("loading") || img.dataset.thumb === "1"));
    const busyObserver = new MutationObserver(syncBusy);
    busyObserver.observe(stage, { attributes: true, attributeFilter: ["class"] });
    busyObserver.observe(img, { attributes: true, attributeFilter: ["data-thumb"] });
    syncBusy();
    const resizeObserver = new ResizeObserver(() => {
      renderNavigation();
      if (!settling) placeNeighbors();
    });
    resizeObserver.observe(stage);
    const onHashChange = options.closeOnNavigate ? () => close("navigation") : null;
    if (onHashChange) window.addEventListener("hashchange", onHashChange);
    active = { overlay, onKey, items, resizeObserver, busyObserver, onClose: options.onClose, onHashChange };
    void loadGallery();
    overlay.querySelector(".image-zoom-close")?.focus();
  }

  window.openImageZoom = openImageZoom;
})();
