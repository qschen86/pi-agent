"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
/*
 * 手机端「会话列表 ↔ 产物区」唯一一套竖向手势与底部页头条：
 *   · 会话列表主页（#/rt）：随时从顶部页头 / 快捷栏下拉，或列表在顶部时继续下拉（有阻尼）
 *     → 过阈值震动一下 → 松手，帘子从上方落下进入产物区（#/artifacts）；没过阈值则回弹。
 *   · 产物区主页（#/artifacts）：底部钉一条「会话」页头条（#session-return-strip，参考微信小程序顶页），
 *     点它、从页头条上推、或正文滚到底部（含不满一屏）继续上推
 *     → 过阈值震动一下 → 松手，帘子从下方升起回到会话列表（#/rt）；没过阈值则回弹。
 *     不再支持产物区顶部下拉回会话，两个方向完全互斥。
 *   · 小程序（内置小程序与独立 iframe 小程序）、主应用二级页（会话详情 / 新建 / 设置 / 统计等）
 *     与宽屏桌面端不参与这套手势，避免绕过返回栈或小程序离开按钮造成串台。
 *
 * 不抢输入与组件专用手势：输入控件、可横向滚动 / 自己有手势的区域、浮层 / 弹窗、屏幕左右边缘、
 * 以及通过 window.piSessionDrawerClaimers 登记的区域均让路。
 */
(function () {
  if (window.piSessionDrawer) return;
  const PULL_THRESHOLD = 90;  // 会话列表下拉进产物区：阻尼后的位移达到它 = 过阈值（手指约拉 192px）
  const PULL_DAMP = 0.5;      // 下拉阻尼：偏重，避免列表顶部轻滑误触发
  const PULL_LOCK = 12;       // 下拉起始死区与方向判定阈值
  const UP_THRESHOLD = 72;    // 产物区上推回会话列表：阻尼后的位移达到它 = 过阈值
  const UP_DAMP = 0.6;        // 上推阻尼
  const UP_LOCK = 8;          // 上推起始死区与方向判定阈值
  const DIR_SLOPE = 1.5;      // 纵向位移至少是横向的 1.5 倍才接管，避免与横滑切分类 / 返回手势冲突
  const MAX = 150;            // 阻尼后的最大位移
  const EDGE = 24;            // 屏幕左右边缘，留给系统返回手势
  const SETTLE_MS = 200;      // 帘子盖满 / 页面滑出的时长
  const FADE_MS = 200;        // 帘子淡出的时长
  const IGNORE = "input, textarea, select, [contenteditable], pre, table, canvas, iframe, dialog, [popover], .rt-lightbox, .image-zoom, .notes-new-fab, .rt-new-btn";
  const OVERLAYS = "dialog[open], .rt-orb-sheet, .rt-lightbox, .image-zoom, #nav-more:not([hidden]), body.notes-sheet-open";

  const isUp = (kind) => kind === "return";
  const thresholdOf = (kind) => (isUp(kind) ? UP_THRESHOLD : PULL_THRESHOLD);
  const dampOf = (kind) => (isUp(kind) ? UP_DAMP : PULL_DAMP);
  const lockOf = (kind) => (isUp(kind) ? UP_LOCK : PULL_LOCK);

  const root = document.documentElement;
  const body = () => document.body;
  const reduced = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const buzz = (pattern) => { try { navigator.vibrate?.(pattern); } catch { /* 不支持震动的设备静默跳过 */ } };
  const claimers = (window.piSessionDrawerClaimers = window.piSessionDrawerClaimers || []);
  const claimed = (target) => claimers.some((fn) => { try { return !!fn(target); } catch { return false; } });
  const mainEl = () => document.getElementById("main");
  const headerBar = () => document.getElementById("rt-mobile-header");
  const quickNav = () => document.getElementById("phone-quick-nav");

  /** 当前页是否参与手机竖向切换：仅会话列表主页（下拉进产物区）与产物区主页（上推/点页头条回会话列表）。 */
  function mode() {
    const b = body();
    if (!b || !b.classList.contains("nav-bottom")) return "";
    if (b.classList.contains("rt-phone-list")) return "artifacts";
    if (location.hash === "#/artifacts" && !window.piRouter?.isMiniAppHash?.(location.hash)) return "return";
    return "";
  }

  const scrollsY = (el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1;
  const parentOf = (el) => el.parentElement || el.getRootNode()?.host || null;

  /** 手指下面这一路滚动容器（含整页）是否都已在顶 / 底 */
  function pinned(target, side) {
    const doc = document.scrollingElement || document.documentElement;
    const docScrolls = ![document.documentElement, document.body].some((el) => /^(hidden|clip)$/.test(getComputedStyle(el).overflowY));
    if (docScrolls && (side === "top" ? doc.scrollTop > 1 : doc.scrollHeight - doc.scrollTop - doc.clientHeight > 2)) return false;
    for (let el = target; el && el !== document.body && el !== document.documentElement; el = parentOf(el)) {
      if (!scrollsY(el)) continue;
      if (side === "top" ? el.scrollTop > 1 : el.scrollHeight - el.scrollTop - el.clientHeight > 2) return false;
    }
    return true;
  }

  let gesture = null, busy = false, suppressUntil = 0;

  // 跟手一起动的：正文 + 顶栏里的标题行 + 会话列表的快捷栏
  const movers = () => {
    const main = mainEl(), bar = headerBar(), quick = quickNav();
    return main ? [main, ...(bar ? [...bar.children] : []), ...(quick ? [quick] : [])] : [];
  };

  /** 帘子：下拉进产物区从上方落下，上推回会话列表从下方升起，盖住换页的瞬间 */
  function curtain(kind) {
    let el = document.getElementById("session-curtain");
    if (!el) {
      el = document.createElement("div");
      el.id = "session-curtain"; el.className = "session-curtain"; el.setAttribute("aria-hidden", "true"); el.hidden = true;
      el.innerHTML = '<div class="session-curtain-body"><span class="session-curtain-icon"></span><span class="session-curtain-text"></span></div>';
      document.body.append(el);
    }
    const view = kind === "artifacts" ? "artifacts" : "rt";
    const icon = document.querySelector(`.tab[data-view="${view}"] .tab-icon`);
    el.querySelector(".session-curtain-icon").replaceChildren(...(icon ? [icon.cloneNode(true)] : []));
    el.dataset.kind = kind;
    return el;
  }

  function hint(el, ready) {
    el.querySelector(".session-curtain-text").textContent = el.dataset.kind === "artifacts"
      ? (ready ? _t("松手进入产物区") : _t("下拉进入产物区"))
      : (ready ? _t("松手回到会话") : _t("继续上推，回到会话"));
    el.classList.toggle("ready", !!ready);
  }

  function place(g, offset) {
    const up = isUp(g.kind), sign = up ? -1 : 1, h = window.innerHeight;
    for (const el of g.movers) el.style.transform = offset ? `translateY(${sign * offset}px)` : "";
    g.curtain.style.transform = `translateY(${up ? h - offset : offset - h}px)`;
    g.curtain.style.setProperty("--reveal", String(Math.min(1, offset / 40)));
  }

  function transition(g, value) { for (const el of [...g.movers, g.curtain]) el.style.transition = value; }

  function begin(g) {
    g.movers = movers(); g.curtain = curtain(g.kind);
    hint(g.curtain, false);
    g.curtain.hidden = false;
    root.dataset.drawerKind = g.kind;
    root.classList.add("session-drawer-dragging");
    transition(g, "none"); place(g, 0);
  }

  function cleanup(g) {
    for (const el of [...(g?.movers || movers()), ...(headerBar() ? [...headerBar().children] : []), ...(quickNav() ? [quickNav()] : [])]) {
      el.style.transition = ""; el.style.transform = "";
    }
    const c = document.getElementById("session-curtain");
    if (c) { c.hidden = true; c.style.transition = ""; c.style.transform = ""; c.style.opacity = ""; c.classList.remove("ready"); }
    root.classList.remove("session-drawer-dragging", "session-drawer-committing");
    delete root.dataset.drawerKind;
    busy = false;
  }

  function springBack(g) {
    if (reduced()) { cleanup(g); return; }
    busy = true;
    root.classList.remove("session-drawer-dragging");
    root.classList.add("session-drawer-committing");
    transition(g, `transform ${SETTLE_MS}ms ease-out`); place(g, 0);
    setTimeout(() => cleanup(g), SETTLE_MS + 40);
  }

  function commit(g) {
    const target = g.kind === "artifacts" ? "#/artifacts" : "#/rt";
    busy = true;
    root.classList.remove("session-drawer-dragging");
    root.classList.add("session-drawer-committing");
    const go = () => {
      const main = mainEl();
      let finished = false, timer = 0, observer = null;
      const reveal = () => {
        if (finished) return; finished = true; observer?.disconnect(); clearTimeout(timer);
        for (const el of [main, ...(headerBar() ? [...headerBar().children] : []), ...(quickNav() ? [quickNav()] : [])]) {
          if (el) { el.style.transition = ""; el.style.transform = ""; }
        }
        if (reduced()) { cleanup(g); return; }
        g.curtain.style.transition = `opacity ${FADE_MS}ms ease-out`; g.curtain.style.opacity = "0";
        setTimeout(() => cleanup(g), FADE_MS + 40);
      };
      if (main && typeof MutationObserver === "function") { observer = new MutationObserver(reveal); observer.observe(main, { childList: true }); }
      timer = setTimeout(reveal, 500);
      if (location.hash === target) {
        reveal();
      } else if (g.kind === "return" && window.piRouter?.backTo) {
        window.piRouter.backTo("#/rt");
      } else if (window.piRouter?.navigate) {
        window.piRouter.navigate(target);
      } else {
        location.hash = target;
      }
    };
    if (reduced()) { go(); return; }
    const sign = isUp(g.kind) ? -1 : 1, h = window.innerHeight;
    transition(g, `transform ${SETTLE_MS}ms cubic-bezier(.2,.7,.3,1)`);
    for (const el of g.movers) el.style.transform = `translateY(${sign * h}px)`;
    g.curtain.style.transform = "translateY(0)";
    setTimeout(go, SETTLE_MS);
  }

  function detach() {
    document.removeEventListener("touchmove", onMove, { passive: false });
    document.removeEventListener("touchend", onEnd);
    document.removeEventListener("touchcancel", onCancel);
  }

  function onMove(ev) {
    const g = gesture;
    if (!g) return;
    if (ev.touches.length !== 1) { onCancel(); return; }
    const t = ev.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y;
    const up = isUp(g.kind);
    const along = up ? -dy : dy;
    const lock = lockOf(g.kind);
    if (!g.dragging) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < lock) return;
      // 方向不对（往回滑 / 横滑 / 斜滑）：交还给页面正常滚动或分类左右切
      if (along <= 0 || along < Math.abs(dx) * DIR_SLOPE) { detach(); gesture = null; return; }
      g.dragging = true; begin(g);
    }
    if (ev.cancelable) ev.preventDefault();
    const effective = Math.max(0, along - lock);
    const offset = Math.max(0, Math.min(MAX, effective * dampOf(g.kind)));
    place(g, offset);
    const ready = offset >= thresholdOf(g.kind);
    if (ready !== g.ready) { g.ready = ready; hint(g.curtain, ready); if (ready) buzz(14); }
  }

  function onEnd() {
    const g = gesture; gesture = null; detach();
    if (!g?.dragging) return;
    if (g.ready) commit(g); else { suppressUntil = Date.now() + 300; springBack(g); }
  }

  function onCancel() {
    const g = gesture; gesture = null; detach();
    if (g?.dragging) { suppressUntil = Date.now() + 300; springBack(g); }
  }

  document.addEventListener("touchstart", (ev) => {
    if (gesture) { detach(); const g = gesture; gesture = null; if (g?.dragging) springBack(g); }
    if (busy || ev.touches.length !== 1) return;
    const path = ev.composedPath().filter((node) => node instanceof Element);
    const kind = mode(), target = path[0], main = mainEl();
    if (!kind || !(target instanceof Element) || !main) return;
    const inContent = path.some((el) => el.matches("#main, #rt-mobile-header, #phone-quick-nav, #session-return-strip")) || target === document.body || target === document.documentElement;
    if (!inContent) return;
    const t = ev.touches[0];
    if (t.clientX < EDGE || t.clientX > window.innerWidth - EDGE) return;
    if (path.some((el) => el.matches(IGNORE)) || document.querySelector(OVERLAYS) || claimed(target)) return;
    if (kind === "artifacts") {
      // 会话列表：顶部页头 / 快捷栏随时可下拉；正文在顶部才接下拉，保留正常滚动。
      const fromHeader = path.some((el) => el.matches("#rt-mobile-header, #phone-quick-nav"));
      if (!fromHeader && !pinned(target, "top")) return;
    } else {
      // 产物区：顶栏不接上推；底部「会话」页头条随时可上推；正文或空白区在底部（含不满一屏）才接上推，保留正常浏览滚动。
      if (path.some((el) => el.matches("#rt-mobile-header, .topbar"))) return;
      const fromStrip = path.some((el) => el.matches("#session-return-strip"));
      if (!fromStrip && !pinned(target, "bottom")) return;
    }
    gesture = { kind, x: t.clientX, y: t.clientY, dragging: false, ready: false, movers: null, curtain: null };
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onCancel);
  }, { passive: true });

  /** 程序触发切换（点击页头条、测试或兜底入口）：走同一套帘子过渡再换页 */
  function run(kind) {
    if (busy || gesture) return false;
    if (Date.now() < suppressUntil) return false;
    if (mode() !== kind) return false;
    const g = { kind, dragging: true, ready: true, movers: null, curtain: null };
    begin(g); hint(g.curtain, true);
    commit(g);
    return true;
  }

  /* 产物库主页底部钉一条「会话」页头（参考微信小程序顶页，会话列表只露页头沉在屏幕底边）：
   * 点它、或在产物主页里往上推，会话列表从下方升起。只在手机端产物库主页出现，进小程序 / 二级页就收起。 */
  let strip = null;
  function ensureStrip() {
    if (strip) return strip;
    strip = document.createElement("button");
    strip.id = "session-return-strip"; strip.className = "session-return-strip"; strip.type = "button"; strip.hidden = true;
    strip.setAttribute("aria-label", _t("回到会话列表"));
    strip.innerHTML = '<span class="session-return-grip" aria-hidden="true"></span>'
      + '<span class="session-return-row"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 5.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6.5L8 21v-3.5H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z"/></svg>'
      + '<span class="session-return-title">' + _t("会话") + '</span>'
      + '<svg class="session-return-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 14l6-6 6 6"/></svg></span>';
    strip.addEventListener("click", () => run("return"));
    document.body.append(strip);
    return strip;
  }
  function syncStrip() { if (body()) ensureStrip().hidden = mode() !== "return"; }
  window.addEventListener("hashchange", syncStrip);
  if (body()) new MutationObserver(syncStrip).observe(body(), { attributes: true, attributeFilter: ["class"] });
  syncStrip();

  window.piSessionDrawer = {
    openArtifacts: () => run("artifacts"),
    backToSessions: () => run("return"),
    enter: () => run("return"),
    busy: () => busy,
  };
})();
