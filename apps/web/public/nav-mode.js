"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供（在本文件之前同步加载）；单独加载本文件时（测试）退回中文。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
/*
 * 手机端统一导航壳（唯一一套模式）：
 *   · 会话列表（#/rt）是首页，隐藏手机底栏，顶栏下方挂一条弱化快捷栏（日程 / 待办 / 笔记）；
 *   · 列表顶部下拉进入产物区（#/artifacts），产物区底部上滑回到会话列表（session-drawer.js）；
 *   · 快捷栏可在设置 → 会话及回复里按本机开关，关掉后 <html data-quick-nav="off"> 把 --quicknav-h 归零。
 * <html data-nav-mode="down"> 在 <head> 里同步落好，首帧前生效。
 */
(function () {
  if (window.piNavMode) return;
  // 版本注释：改动本文件时不用手写，见 scripts/version-web-assets.mjs
  const KEY = "pi-agent:nav-mode:v1";
  // 快捷栏 = 待办应用的三个大类（「日程」就是那个应用里的日程大类），顺序按使用频率排：日程 / 待办 / 笔记（笔记最右，用户 2026 定）。
  // 每格一个图标 + 文字、三等分并排（参考企业微信首页「日历 / 待办 / 通话」那一条），图标用平台同一套 24 格描边。
  const ICON = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
  const QUICK = [
    ["event", _t("日程"), `<svg ${ICON}><rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M8 2.5v4M16 2.5v4M3 10h18"/></svg>`],
    ["todo", _t("待办"), `<svg ${ICON}><rect x="4" y="3.5" width="16" height="17" rx="4"/><path d="M8.2 12.1l2.6 2.6 4.8-5.4"/></svg>`],
    ["note", _t("笔记"), `<svg ${ICON}><rect x="4" y="3.5" width="16" height="17" rx="3.5"/><path d="M8.4 9h7.2M8.4 13h7.2M8.4 17h4.4"/></svg>`]
  ];
  // 统一架构后会话列表就是唯一主页，不再分「上拉/下拉」两套导航模式：始终以会话列表为主页、下拉进产物库、隐藏手机底栏。
  const read = () => "down";
  const apply = () => {
    document.documentElement.dataset.navMode = "down";
  };
  let mode = read();
  apply(mode);

  /* 设置 → 会话列表里的「顶栏快捷栏」开关（本机）：关掉后这条不挂，顶栏只剩标题行、
     列表紧贴上去；CSS 读 <html data-quick-nav="off"> 把 --quicknav-h 归零，不留那一行空白。 */
  const QUICK_KEY = "pi-agent:quick-nav:v1";
  const readQuick = () => { try { return localStorage.getItem(QUICK_KEY) !== "hidden"; } catch { return true; } };
  let quickVisible = readQuick();
  // 快捷栏三格都属于「笔记、待办与日程」：这个应用在设置 → 可选应用里关掉时（公开版默认关）整条不挂。
  // 本文件比 route-loader.js 先跑，读同一份「已关闭应用」Cookie / 本机缓存；都没有就当开着。
  const notesOff = (() => {
    try {
      const hit = document.cookie.match(/(?:^|;\s*)pi_apps_off=([^;]*)/);
      const raw = hit ? JSON.parse(decodeURIComponent(hit[1])) : JSON.parse(localStorage.getItem("pi-agent:apps:v1") || "null")?.disabled;
      return Array.isArray(raw?.apps) && raw.apps.includes("notes");
    } catch { return false; }
  })();
  const quickShown = () => quickVisible && !notesOff;
  const applyQuick = () => {
    if (quickShown()) delete document.documentElement.dataset.quickNav;
    else document.documentElement.dataset.quickNav = "off";
  };
  applyQuick();

  let bar = null;
  /** 顶栏少/多了一行就重算高度：列表偏移（--topbar-h）跟实测的顶栏底边走，不靠固定算式估。 */
  function remeasure() {
    if (typeof window.syncViewport === "function") window.syncViewport();
  }
  /** 弱化的快捷栏：挂在顶栏里的最后一位，是顶栏自己的第二行（见 styles.css 的 .phone-quick-nav）。 */
  function mount() {
    if (bar?.isConnected) return bar;
    if (!quickShown()) return null;
    const topbar = document.querySelector(".topbar");
    if (!topbar) return null;
    bar = document.createElement("nav");
    bar.className = "phone-quick-nav";
    bar.id = "phone-quick-nav";
    bar.setAttribute("aria-label", _t("快捷入口"));
    for (const [kind, label, icon] of QUICK) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "phone-quick-tab";
      button.dataset.quickKind = kind;
      button.innerHTML = `<span class="phone-quick-icon">${icon}</span><span class="phone-quick-label"></span>`;
      button.lastElementChild.textContent = label;
      button.title = _t("打开{label}", { label });
      button.setAttribute("aria-label", _t("打开{label}", { label }));
      button.addEventListener("click", () => open(kind));
      bar.append(button);
    }
    topbar.append(bar);
    paintBadges();
    // 顶栏多出一行：立刻重量一次（同时也交给 app.js 那只观察顶栏的 ResizeObserver 兜底）
    remeasure();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(remeasure);
    void loadBadges(true);
    return bar;
  }

  /* ---------------- 快捷栏上的两个数字 ---------------- */
  /* 待办后面是「置顶未完成的记录」（待办 + 日程，和今日推荐里的置顶同口径），日程后面是「今天还没结束的日程」。
     只有数字、没有正文，由 /api/notes/badges 算好；数字为 0 时整颗角标不出现。读完缓存 30 秒，
     笔记变更（app.js 的实时事件）、回前台、换页时再读。读不到就保持上一次的数字，不拦任何操作。 */
  const BADGE_TTL_MS = 30_000;
  let badgeData = null, badgeAt = 0, badgeFlight = null;
  const badgeValue = (kind) => {
    const n = Math.max(0, Math.floor(Number(kind === "todo" ? badgeData?.pinnedTodos : kind === "event" ? badgeData?.todaySchedules : 0)) || 0);
    return n ? (n > 99 ? "99+" : String(n)) : "";
  };
  function paintBadges() {
    if (!bar?.isConnected) return;
    for (const [kind, label] of QUICK) {
      const tab = bar.querySelector(`.phone-quick-tab[data-quick-kind="${kind}"]`);
      if (!tab) continue;
      const text = badgeValue(kind), current = tab.querySelector(".phone-quick-count");
      if (!text) { if (current) current.remove(); tab.setAttribute("aria-label", _t("打开{label}", { label })); tab.title = _t("打开{label}", { label }); continue; }
      const count = current || tab.appendChild(document.createElement("span"));
      if (!current) count.className = "phone-quick-count";
      if (count.textContent !== text) count.textContent = text;
      // 读屏用同一句：数字写进标签里，不靠视觉位置表达
      tab.setAttribute("aria-label", _t("打开{label}（{text}）", { label, text }));
      tab.title = `${label}：${text}`;
    }
  }
  /** force=true 或缓存过期才真的去读；并发只发一条。 */
  function loadBadges(force) {
    if (mode !== "down" || badgeFlight) return badgeFlight;
    if (!force && badgeData && Date.now() - badgeAt < BADGE_TTL_MS) return null;
    badgeFlight = (async () => {
      try {
        const data = typeof api === "function" ? await api("/api/notes/badges", { retry: false }) : null;
        if (data && typeof data === "object" && (typeof data.pinnedTodos === "number" || typeof data.todaySchedules === "number")) { badgeData = data; badgeAt = Date.now(); }
      } catch { /* 读不到就继续显示上一次的数字 */ }
      finally { badgeFlight = null; paintBadges(); try { window.dispatchEvent(new CustomEvent("pi-quick-badges-change")); } catch { /* 没有事件就不通知 */ } }
    })();
    return badgeFlight;
  }
  /** 点了快捷入口：以「指定目标分类」方式打开待办小程序（不恢复旧子页）。 */
  function open(kind) {
    if (window.piRouter?.openMiniApp) {
      window.piRouter.openMiniApp("notes", {
        specified: true,
        targetHash: "#/notes",
        beforeEnter: () => {
          try {
            ui.notesTab = "records";
            ui.notesKindFilter = kind;
          } catch { /* 没有 ui 时交给模块默认 */ }
        },
      });
      if (typeof window.piNotesOpenKind === "function") window.piNotesOpenKind(kind);
      return;
    }
    if (typeof window.piNotesOpenKind === "function") { window.piNotesOpenKind(kind); return; }
    try { ui.notesKindFilter = kind; } catch { /* 没有 ui 就只换页 */ }
    if (location.hash !== "#/notes") location.hash = "#/notes";
  }

  /* 手机底栏已统一隐藏，不再在底栏挂载智能球占位按钮。 */
  function syncOrb() {
    if (document.body.classList.contains("orb-home")) document.body.classList.remove("orb-home");
  }

  /** 兼容保留接口：导航模式已统一为会话列表主页 + 下拉进产物。 */
  function set() {
    mode = "down";
    apply(mode);
    mount();
    syncOrb();
    remeasure();
    try { window.dispatchEvent(new CustomEvent("pi-nav-mode-change", { detail: { mode } })); } catch { /* 忽略 */ }
    return mode;
  }

  /** 切开关：记住 → 换掉 html 上的标记 → 需要时挂上 / 摘掉这一行，再量一次顶栏高度。 */
  function setQuickNav(visible) {
    quickVisible = visible !== false;
    try { if (quickVisible) localStorage.removeItem(QUICK_KEY); else localStorage.setItem(QUICK_KEY, "hidden"); } catch { /* 存不了就只在本页生效 */ }
    applyQuick();
    if (quickShown()) { if (mode === "down") mount(); }
    else { bar?.remove(); bar = null; badgeData = null; }
    remeasure();
    return quickVisible;
  }
  window.piNavMode = {
    mode: () => mode,
    isDown: () => mode === "down",
    set,
    mount,
    quick: QUICK.map(([, label]) => label),
    /** PC 会话列表里的同一排快捷入口复用：[kind, 文字, 图标 svg]、数字角标、点击打开。 */
    quickItems: () => QUICK.map(([kind, label, icon]) => ({ kind, label, icon })),
    quickBadge: badgeValue,
    openQuick: open,
    loadBadges: () => loadBadges(false),
    /** 设置 → 会话列表：「顶栏快捷栏」当前是否显示。 */
    quickNavVisible: () => quickShown(),
    /** 笔记应用关着时快捷栏没有东西可放：设置里不再出现这个开关。 */
    quickNavAvailable: () => !notesOff,
    setQuickNav,
    /** 笔记变更后由 app.js 调：下一次 mount / 回前台读到的是新数字。
        旧数字留到新结果回来再换：中途重绘（PC 快捷栏）不会先空一拍再补上。 */
    invalidateBadges: () => { badgeAt = 0; void loadBadges(true); },
  };

  // 换页、切模式、转屏都会换这一格；一级页身份写在 body 的 class 上，跟着它同步。
  // 这个脚本在 <head> 里跑，那时还没有 body：监听和第一次对齐都等 DOM 出来再说（写在这里之前会直接抛错，
  // 后面的 DOMContentLoaded 也就再也注册不上，球永远不出现）。
  function start() {
    // 设置 → 会话列表那个开关（那边在没有 piNavMode 时直接写本机键并广播）：两边任一边改了都落到同一个状态上
    window.addEventListener("pi-quick-nav-change", (ev) => setQuickNav(ev.detail?.visible !== false));
    window.addEventListener("storage", (ev) => { if (ev.key === QUICK_KEY) setQuickNav(readQuick()); });
    // 顶栏的标题行是路由渲染时搬进来的：它每变一次高度都重量一次（app.js 的 ResizeObserver 只盯尺寸变化）
    window.addEventListener("hashchange", () => { syncOrb(); remeasure(); void loadBadges(false); });
    // 回前台（手机上从别的应用切回来）顺手核一次：数字可能已经过时
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void loadBadges(false); });
    window.addEventListener("pi-nav-mode-change", syncOrb);
    window.addEventListener("resize", syncOrb);
    mount();
    syncOrb();
    remeasure();
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
