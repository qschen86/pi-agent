/*
 * 小程序胶囊（微信小程序同款）——五个独立小程序共用同一份实现，改一处就五处同步。
 * ------------------------------------------------------------------
 * · 右上角常驻胶囊：左半「⋯ 更多」开本小程序的辅助菜单，右半「◉ 圆点」挂起离开当前小程序、
 *   退回到发起小程序的入口（不销毁状态，下次未指定页面打开时恢复到上次离开的页面）。
 * · 左上角主页按钮（🏠）：进入小程序内部子页 / 弹层时出现，点击一键回到小程序主页并重置内部路径。
 * · 宿主协议：宿主支持 pi-host-miniapp-ready 时，由宿主统一管理历史栈（支持挂起保活与跨页恢复）；
 *   独立打开或旧宿主里自动回退到本窗口历史栈，保持向后兼容。
 */
(function (root) {
  "use strict";

  var doc = root.document;
  // 多语言：js/i18n.js 先加载时用它的 _t / _th；单独引用本文件时原样显示中文
  var fillIn = function (s, params) {
    return String(s).replace(/\{(\w+)\}/g, function (all, name) { return params && name in params ? String(params[name]) : all; });
  };
  var _t = root._t || fillIn;
  var _th = root._th || fillIn;

  /** 装在控制台（同源 iframe）里：退出与路径栈交给控制台 */
  var EMBEDDED = (function () {
    try {
      return root.parent !== root && root.parent.location.origin === root.location.origin;
    } catch (_) {
      return false;
    }
  })();

  var options = { items: null, layers: null };
  var bar = null;
  var homeBtn = null;
  var menu = null;
  var backdrop = null;
  var rows = [];
  var pending = false;
  var timer = 0;
  var exiting = false;
  var hostManaged = false;
  var lastReportedDepth = 0;

  function esc(text) {
    return String(text == null ? "" : text).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  /* ==================================================================
   * 页内返回：记录当前层数，与宿主（或独立历史栈）同步
   * ================================================================== */
  function gameLayers() {
    try {
      return (options.layers && options.layers()) || [];
    } catch (_) {
      return [];
    }
  }

  /** 从下到上：小程序自己的层，最上面是胶囊菜单 */
  function layerList() {
    var list = gameLayers().slice();
    if (menuOpen()) list.push(function () { closeMenu(); });
    return list;
  }

  function depth() {
    try {
      var n = root.history.state && root.history.state.piGameLayers;
      return typeof n === "number" && n > 0 ? n : 0;
    } catch (_) {
      return 0;
    }
  }

  function syncHomeButton() {
    if (!homeBtn) return;
    // 只有进入小程序内部子页（不在主页，且未被全屏看图/弹层遮盖）时显示左上角快捷主页按钮
    var inSubpage = typeof options.showHome === "function" ? !!options.showHome() : gameLayers().length > 0;
    homeBtn.hidden = !inSubpage;
    doc.body.classList.toggle("has-pi-capsule-home", inSubpage);
  }

  function go(delta) {
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(function () { pending = false; sync(); }, 800);
    try {
      root.history.go(delta);
    } catch (_) {
      pending = false;
    }
  }

  function sync() {
    syncHomeButton();
    if (exiting) return;
    var want = layerList().length;
    if (hostManaged && EMBEDDED) {
      if (want !== lastReportedDepth) {
        lastReportedDepth = want;
        try {
          root.parent.postMessage({ type: "pi-miniapp-layers", depth: want }, root.location.origin);
        } catch (_) { /* 忽略 */ }
      }
      return;
    }
    if (pending) return;
    var have = depth();
    try {
      if (want > have) {
        for (var i = have + 1; i <= want; i++) root.history.pushState({ piGameLayers: i }, "", root.location.href);
      } else if (want < have) {
        go(want - have);
      }
    } catch (_) { /* 历史接口不可用：页面照常，只是返回不先关这一层 */ }
  }

  function popToDepth(targetDepth) {
    var guard = 0;
    var list = layerList();
    while (list.length > targetDepth && guard++ < 20) {
      list.pop()();
      list = layerList();
    }
    lastReportedDepth = list.length;
    syncHomeButton();
  }

  /** 回到小程序主页（关闭内部所有子页 / 弹层，重置内部路径栈） */
  function goHome() {
    if (hostManaged && EMBEDDED) {
      popToDepth(0);
      try {
        root.parent.postMessage({ type: "pi-miniapp-home-click" }, root.location.origin);
      } catch (_) { /* 忽略 */ }
      return;
    }
    popToDepth(0);
    sync();
  }

  function postExit() {
    if (!exiting) return;
    exiting = false;
    clearTimeout(timer);
    if (EMBEDDED) {
      try { root.parent.postMessage({ type: "pi-artifact-exit" }, root.location.origin); } catch (_) { /* 已经不在控制台里 */ }
      return;
    }
    // 单独打开 / 分享链接：先试着关掉这一层窗口，关不掉就退回打开它的页面
    try { root.close(); } catch (_) { /* 不是脚本打开的窗口 */ }
    try { if (!root.closed && root.history.length > 1) root.history.back(); } catch (_) { /* 忽略 */ }
  }

  /**
   * 离开当前小程序（右上角圆点 ◉）：
   * · 新宿主模式：直接通知宿主挂起隐藏当前小程序、退回发起入口（保留当前子页与全部页面状态！）；
   * · 独立模式 / 旧宿主：退干净本地历史后退出。
   */
  function exit() {
    if (hostManaged && EMBEDDED) {
      if (menuOpen()) closeMenu();
      try {
        root.parent.postMessage({ type: "pi-miniapp-leave" }, root.location.origin);
      } catch (_) { /* 忽略 */ }
      return;
    }
    var have = depth();
    exiting = true;
    clearTimeout(timer);
    if (!have) { postExit(); return; }
    timer = setTimeout(postExit, 600);
    try {
      root.history.go(-have);
    } catch (_) {
      postExit();
    }
  }

  root.addEventListener("popstate", function () {
    if (hostManaged) return;
    if (exiting) { postExit(); return; }
    if (pending) {
      pending = false;
      clearTimeout(timer);
      sync();
      return;
    }
    var have = depth();
    var list = layerList();
    if (list.length > have) {
      while (list.length > have) {
        list.pop()();
        list = layerList();
      }
      sync();
    } else if (have > list.length) {
      go(list.length - have);
    }
  });

  if (EMBEDDED) {
    root.addEventListener("message", function (ev) {
      if (ev.origin !== root.location.origin || !ev.data || typeof ev.data !== "object") return;
      var msg = ev.data;
      if (msg.type === "pi-host-miniapp-ready") {
        // 切换为宿主统一路径栈模式：如此前本地压过历史先摘掉标记，同步当前层数给宿主
        hostManaged = true;
        if (depth()) {
          try { root.history.replaceState(null, "", root.location.href); } catch (_) { /* 忽略 */ }
        }
        lastReportedDepth = -1;
        sync();
        return;
      }
      if (msg.type === "pi-miniapp-pop") {
        var target = typeof msg.targetDepth === "number" && msg.targetDepth >= 0 ? msg.targetDepth : 0;
        popToDepth(target);
        return;
      }
      if (msg.type === "pi-miniapp-home") {
        popToDepth(0);
      }
    });
  }

  /* ==================================================================
   * 更多菜单
   * ================================================================== */
  function menuOpen() {
    return !!menu && menu.classList.contains("is-open");
  }

  function renderMenu() {
    if (!menu) return;
    rows = [];
    try {
      rows = (options.items && options.items()) || [];
    } catch (_) {
      rows = [];
    }
    menu.innerHTML =
      _th("<p class=\"pi-capsule__menu-title\">更多</p>" +
        "{v1}", { v1: rows.map(function (item, i) {
        var toggle = item.on !== undefined;
        return (
          '<button class="pi-capsule__row" type="button" data-index="' + i + '"' + (toggle ? ' role="switch" aria-checked="' + !!item.on + '"' : "") + ">" +
          '<span class="pi-capsule__row-icon" aria-hidden="true">' + esc(item.icon || "•") + "</span>" +
          '<span class="pi-capsule__row-text"><strong>' + esc(item.label) + "</strong>" +
          (item.desc ? "<small>" + esc(item.desc) + "</small>" : "") +
          "</span>" +
          (toggle
            ? '<span class="pi-capsule__switch' + (item.on ? " is-on" : "") + '" aria-hidden="true"></span>'
            : '<span class="pi-capsule__go" aria-hidden="true">›</span>') +
          "</button>"
        );
      }).join("") });
  }

  function openMenu() {
    if (!bar || menuOpen()) return;
    renderMenu();
    menu.classList.add("is-open");
    backdrop.hidden = false;
    bar.classList.add("is-open");
    bar.querySelector('[data-pi-act="more"]').setAttribute("aria-expanded", "true");
    sync();
  }

  function closeMenu() {
    if (!menuOpen()) return;
    menu.classList.remove("is-open");
    backdrop.hidden = true;
    bar.classList.remove("is-open");
    bar.querySelector('[data-pi-act="more"]').setAttribute("aria-expanded", "false");
    sync();
  }

  /* ==================================================================
   * 胶囊本体（右上角 [ ⋯ | ◉ ] + 左上角子页主页按钮 [ 🏠 ]）
   * ================================================================== */
  function build() {
    bar = doc.createElement("div");
    bar.className = "pi-capsule";
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", _t("小程序控制"));
    bar.innerHTML =
      _th("<button class=\"pi-capsule__btn pi-capsule__btn--more\" type=\"button\" data-pi-act=\"more\" aria-label=\"更多\" aria-haspopup=\"dialog\" aria-expanded=\"false\">" +
        "<span class=\"pi-capsule__dots\" aria-hidden=\"true\"><i></i><i></i><i></i></span>" +
        "</button>" +
        "<button class=\"pi-capsule__btn pi-capsule__btn--close\" type=\"button\" data-pi-act=\"exit\" aria-label=\"离开小程序\" title=\"离开小程序（保留当前状态）\">" +
        "<span class=\"pi-capsule__close\" aria-hidden=\"true\"></span>" +
        "</button>" +
        "<div class=\"pi-capsule__menu\" role=\"dialog\" aria-label=\"更多\"></div>");

    homeBtn = doc.createElement("button");
    homeBtn.type = "button";
    homeBtn.className = "pi-capsule-home";
    homeBtn.hidden = true;
    homeBtn.setAttribute("data-pi-act", "home");
    homeBtn.setAttribute("aria-label", _t("返回小程序主页"));
    homeBtn.title = _t("返回小程序主页");
    homeBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5L12 3l9 7.5"/><path d="M5.5 9.5V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9.5"/></svg>';
    homeBtn.addEventListener("click", function () { goHome(); });

    backdrop = doc.createElement("div");
    backdrop.className = "pi-capsule__backdrop";
    backdrop.hidden = true;

    var moreBtn = bar.querySelector('[data-pi-act="more"]');
    var exitBtn = bar.querySelector('[data-pi-act="exit"]');
    menu = bar.querySelector(".pi-capsule__menu");

    moreBtn.addEventListener("click", function () {
      if (menuOpen()) closeMenu();
      else openMenu();
    });
    exitBtn.addEventListener("click", function () { exit(); });
    backdrop.addEventListener("click", closeMenu);

    menu.addEventListener("click", function (ev) {
      var row = ev.target && ev.target.closest ? ev.target.closest("[data-index]") : null;
      if (!row) return;
      var item = rows[Number(row.getAttribute("data-index"))];
      if (!item || typeof item.run !== "function") return;
      if (!item.toggle) closeMenu();
      try {
        item.run();
      } catch (_) { /* 菜单项自己的错误不影响胶囊 */ }
      if (item.toggle) renderMenu();
    });

    doc.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && menuOpen()) closeMenu();
    });

    doc.body.appendChild(backdrop);
    doc.body.appendChild(homeBtn);
    doc.body.appendChild(bar);
    doc.body.classList.toggle("has-pi-capsule", true);
  }

  function mount(config) {
    options = config || {};
    if (!bar) build();
    sync();
    if (EMBEDDED) {
      try { root.parent.postMessage({ type: "pi-artifact-ready", exit: true }, root.location.origin); } catch (_) { /* 忽略 */ }
    }
  }

  if (depth()) {
    try { root.history.replaceState(null, "", root.location.href); } catch (_) { /* 忽略 */ }
  }

  root.PiGameCapsule = {
    embedded: EMBEDDED,
    mount: mount,
    sync: sync,
    exit: exit,
    home: goHome,
    openMenu: openMenu,
    closeMenu: closeMenu,
    menuOpen: menuOpen
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
