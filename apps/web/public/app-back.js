"use strict";
/*
 * 手机上的「返回」按层级退（2026-11-29 与用户定稿）：
 *   · 二级页返回 → 该应用的一级页（各页自己的返回入口，见 settings.js 的 backHref()、stats.js 的 returnHash、会话详情的返回图标）；
 *   · 已经在应用的一级主页时，返回 = 想切到别的应用，按「最近使用顺序」切上一个用过的应用。
 *
 * 这里只负责一级主页那一段：浏览器的返回（Android 系统返回键最终也是 WebView 的 goBack）在一级页
 * 落到应用之外时，不白屏退出，而是切到最近用过的另一个应用；落到应用自己的页面时交给历史正常回退。
 * 最近使用顺序只记一级页（底栏上的应用），二级页不算一次「使用应用」，但回到一级页时会更新。
 */
(function () {
  if (window.piAppBack) return;
  const KEY = "pi-agent:app-mru:v1";
  const phone = window.matchMedia("(max-width: 760px)");
  const HOME_VIEWS = ["artifacts", "notes", "ledger", "position-guard", "communications", "web-x", "resources", "memory", "open-source-release"];
  const tabs = () => [...document.querySelectorAll("#phone-bottom-nav .tabs > .tab[data-view]:not([hidden]):not([data-offline])")].map((el) => el.dataset.view);
  const isApp = (view) => {
    const tab = document.querySelector(`#phone-bottom-nav .tabs > .tab[data-view="${view}"]:not([hidden])`);
    return !!tab && (tab.hasAttribute("data-app") || view === "artifacts") && !tab.hasAttribute("data-offline");
  };

  let mru = [];
  try { const saved = JSON.parse(localStorage.getItem(KEY) || "[]"); if (Array.isArray(saved)) mru = saved.filter((v) => typeof v === "string"); } catch { /* 存不了就只在本页记 */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(mru.slice(0, 12))); } catch { /* 忽略 */ } };

  /** 当前地址是不是某个应用的一级主页（底栏入口、没有更深的分段）。会话不在切换序列里：它盖在最上面，用下拉 / 上推进出。 */
  function homeView(hash = location.hash) {
    const view = (hash.match(/^#\/([a-z][a-z0-9-]*)\/?$/) || [])[1];
    if (!view || view === "rt" || !HOME_VIEWS.includes(view)) return null;
    return isApp(view) ? view : null;
  }

  function remember(view) {
    if (!view) return;
    mru = [view, ...mru.filter((v) => v !== view)];
    save();
  }

  /** 最近用过、现在还能进、且不是当前这个的另一个应用 */
  function previousApp(except) {
    const available = new Set(tabs());
    for (const view of mru) if (view !== except && available.has(view) && view !== "rt") return view;
    return [...available].find((view) => view !== except && view !== "rt") || null;
  }

  let lastHome = homeView();
  let lastUrl = location.href;

  window.addEventListener("hashchange", () => {
    lastUrl = location.href;
    const now = homeView();
    if (now) { remember(now); lastHome = now; }
  });

  // 进入应用一级页先记一次（冷启动直接落在某个应用也算用过它）
  requestAnimationFrame(() => { const now = homeView(); if (now) { remember(now); lastHome = now; } });

  window.addEventListener("popstate", () => {
    if (!phone.matches) return;
    if (!document.body.classList.contains("nav-bottom")) return; // 二级页 / 智力球自己按页面逻辑退
    // 浏览器恢复历史、同一地址重复报 popstate 都不算「用户退出了应用」，不介入
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    const from = lastHome;
    const to = homeView();
    if (to) { lastHome = to; return; }   // 落到另一个应用的一级页：历史顺序本身就是上次用过的应用
    // 只接管「退回应用之外」：地址落成没有 hash 的那条历史。别的地址交给页面自己的路由
    if (location.hash && location.hash !== "#") return;
    if (!from) return;                   // 不知道自己刚才在哪个应用：不猜，让浏览器正常退
    const target = previousApp(from);
    if (!target || target === from) return; // 没有别的应用可切：让浏览器正常退（离开页面）
    // 回到应用之外（没有 hash 的那条历史）：不白屏退出，切到最近用过的另一个应用
    history.pushState(history.state, "", location.href);
    location.hash = `#/${target}`;
  }, true);

  window.piAppBack = {
    recent: () => mru.slice(),
    previous: () => previousApp(homeView()),
    go: () => { const target = previousApp(homeView()); if (target) location.hash = `#/${target}`; return target; },
    homeView,
  };
})();
