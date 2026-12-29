"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
/*
 * 统一页面路由栈与小程序运行时（2026-12 重构）：
 *
 * 两类空间，各自维护清晰的返回路径：
 * 1. 主应用（非小程序）：
 *    · 唯一主页 = 会话列表页（#/rt）；
 *    · 从会话列表进入任何非小程序页面（会话详情、群聊、新建、产物库、设置及子页、统计、记忆、资源等），
 *      一律按真实访问路径逐级原路返回，直到会话列表主页；除非页面显式重置返回路由（replace / resetBack）。
 *    · tab 切换（底栏点击 / 手机一级页左右滑）不算一层：从会话列表、二级页切到一个应用才压一条，
 *      之后在应用之间来回切只覆盖这一条（节点标 viaTab），返回一次就退到进入那一层之前的页面，
 *      不重放中间滑过的应用顺序。页内子 tab 不写地址也不写历史。
 * 2. 小程序（7 个内置 SPA 小程序 + 所有独立 iframe 产物小程序）：


 *    · 独立 iframe 小程序：#/artifacts/<category>/<id>（排除 evals）；
 *    · 每个小程序有独立主页与内部路径栈：从主页进入内部子页记录真实路径，系统返回沿路径逐级回退
 *      （先关浮层/弹层，再退内部路径），退到小程序主页后再按一次系统返回则挂起离开小程序、回到发起入口；
 *    · 左上角「主页」快捷按钮（子页展示）：直接回到该小程序主页并重置内部路径栈；
 *    · 右上角「圆点 ◉」离开按钮（任意页展示）：挂起离开当前小程序，退回发起该小程序的入口页；
 *    · 挂起 ≠ 关闭：离开后保留页面状态与内部路径栈（iframe 留在保活舞台不销毁、不重载）；
 *      下次未指定具体页面打开时直接恢复上次离开的状态，直到后台被杀 / 页面重载后才默认进小程序主页。
 *
 * 三条让「返回」不乱的约束（2026-12 系统返回整体梳理）：
 * · 时间线跟着标签页活过整页重载（sessionStorage）：重载前压的历史条目，重载后仍然知道各是哪一页；
 * · 退到一条不认识的历史条目（别的世代留下的）= 以它为新的根，绝不当成「又往前打开了一页」；
 * · 「关闭设置」这类整段退出走 exitSection 退栈，不往前再压一条。
 */
(function () {
  if (window.piRouter) return;

  const MAIN_HOME = "#/rt";
  const newGen = () => Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
  let GEN = newGen();
  const STORE_KEY = "pi-router-timeline:v1";
  const STORE_MAX = 400; // 条目再多就不存了：重载后退化成「不认识的条目 = 新的根」
  /** 新页面条目不继承上一页的层标记（浮层层数、页内 tab 层、待办日历 / 分类筛选层）。 */
  const LAYER_KEYS = ["piOverlayDepth", "piTabLayer", "piTabBase", "notesCalendarView", "notesCategoryFilter"];

  const BUILTIN_MINIAPPS = new Set([
    "notes",
    "web-x",
    "position-guard",
    "ledger",
    "communications",
    "open-source-release",
    "footprints",
  ]);

  function normalizeHash(raw) {
    const h = String(raw || "").trim();
    if (!h || h === "#" || h === "#/") return MAIN_HOME;
    return h.startsWith("#") ? h : `#${h}`;
  }

  /** 将任意 hash 归类到「主应用」或具体的「小程序」及是否为主页。 */
  function classify(rawHash) {
    const hash = normalizeHash(rawHash);
    if (hash === "#/artifacts/apps/position-guard") {
      return { space: "miniapp", kind: "spa", id: "position-guard", homeHash: "#/position-guard", isHome: true, hash: "#/position-guard" };
    }
    const baseMatch = hash.match(/^#\/([a-z][a-z0-9-]*)(?:\/|$|\?)/);
    const view = baseMatch ? baseMatch[1] : "";
    if (BUILTIN_MINIAPPS.has(view)) {
      const homeHash = `#/${view}`;
      const cleanPath = hash.split("?")[0].replace(/\/+$/, "");
      return {
        space: "miniapp",
        kind: "spa",
        id: view,
        homeHash,
        isHome: cleanPath === homeHash,
        hash,
      };
    }
    const artMatch = hash.match(/^#\/artifacts\/(?!evals\/)([a-z][a-z0-9-]*)\/([a-z][a-z0-9-]*)(?:$|\?)/);
    if (artMatch) {
      const category = artMatch[1];
      const itemId = artMatch[2];
      const homeHash = `#/artifacts/${category}/${itemId}`;
      return {
        space: "miniapp",
        kind: "iframe",
        id: `artifact:${category}/${itemId}`,
        artifactCategory: category,
        artifactId: itemId,
        homeHash,
        isHome: true, // iframe 实际是否为主页还要看 iframeDepth === 0
        hash: homeHash,
      };
    }
    return {
      space: "main",
      kind: "main",
      id: "main",
      homeHash: MAIN_HOME,
      isHome: hash === MAIN_HOME,
      hash,
    };
  }

  function homeHashFor(id) {
    if (BUILTIN_MINIAPPS.has(id)) return `#/${id}`;
    if (typeof id === "string" && id.startsWith("artifact:")) return `#/artifacts/${id.slice("artifact:".length)}`;
    return MAIN_HOME;
  }

  function isMiniAppHash(hash) {
    return classify(hash).space === "miniapp";
  }

  // 练习册也登记在 games 下，做题时保留提问入口；其余小游戏不显示右下角智能球。
  function isGameMiniAppId(id) {
    return typeof id === "string" && id.startsWith("artifact:games/") && id !== "artifact:games/wrong-book";
  }

  const phoneMedia = window.matchMedia?.("(max-width: 760px)") ?? null;

  /* ------------------------------ 状态存储 ------------------------------ */
  /** 线性历史时间线：与 window.history 严格一一对应 */
  let timeline = [];
  let cursor = -1;
  /** 各小程序的内存保活会话：刷新 / 杀后台后自动清空，回到默认主页 */
  const miniApps = new Map();
  /** 独立 iframe 小程序的 DOM 保活池（绝不移动或摘除 iframe 节点，避免重载丢状态） */
  const iframePool = new Map();

  let pendingTraversal = null; // { kind: 'leave' | 'internal' | 'home' | 'to-index', targetIdx, hops, onDone? }
  let pendingTimer = 0;
  /** 最近一次换页是怎么来的："push" 向前进入 / "pop" 历史回退（系统返回、退栈、整段退出）。 */
  let lastMove = "push";
  const TRAVERSE_HOPS_MAX = 8; // 一次程序化回退最多补跳几次（中间夹着页内 tab 层 / 页面自管的层时落点会偏）

  /* ------------------------------ 跨重载保留 ------------------------------ */
  let persistQueued = false;
  function persistNow() {
    persistQueued = false;
    try {
      if (cursor < 0) return; // 这次加载还没建时间线（启动早期就重载）：上一份留着，下次还能接上
      if (timeline.length > STORE_MAX) { sessionStorage.removeItem(STORE_KEY); return; }
      sessionStorage.setItem(STORE_KEY, JSON.stringify({ gen: GEN, cursor, timeline }));
    } catch { /* 存储不可用：重载后按「不认识的条目」处理 */ }
  }
  function persistSoon() {
    if (persistQueued) return;
    persistQueued = true;
    queueMicrotask(persistNow);
  }
  /**
   * 整页重载（应用新版本、手动刷新、WebView 回收后恢复）后接上重载前的时间线：
   * 当前历史条目带着上一世代的 piNav，且存下来的时间线里那一条正好是当前地址，才认；否则从头建。
   * 小程序的保活状态（iframe、内部状态）重载后本来就没了，这里只恢复「历史里每一条是哪一页」。
   */
  function restoreTimeline(rawHash) {
    try {
      const nav = history.state && typeof history.state === "object" ? history.state.piNav : null;
      if (!nav || typeof nav.gen !== "string" || !Number.isInteger(nav.idx)) return false;
      const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || "null");
      if (!saved || saved.gen !== nav.gen || !Array.isArray(saved.timeline)) return false;
      const node = saved.timeline[nav.idx];
      if (!node || node.hash !== classify(rawHash).hash) return false;
      if (!saved.timeline.every((n, i) => n && n.idx === i && n.gen === saved.gen && typeof n.hash === "string")) return false;
      GEN = saved.gen;
      timeline = saved.timeline;
      cursor = nav.idx;
      return true;
    } catch { return false; }
  }
  /** 当前节点在小程序里却没有会话（重载后 / 换根后）：按时间线里连续的那一段补一个，胶囊与内部返回才有依据。 */
  function ensureSessionForCurrent() {
    const cur = currentNode();
    if (!cur || cur.space !== "miniapp" || miniApps.has(cur.miniAppId)) return;
    const session = getOrCreateSession(cur.miniAppId, cur.kind, homeHashFor(cur.miniAppId));
    const firstIdx = cur.entryIdx >= 0 ? cur.entryIdx + 1 : 0;
    const seg = timeline.slice(firstIdx, cursor + 1).filter((n) => n.miniAppId === cur.miniAppId).map((n) => n.hash);
    session.stack = cur.kind === "iframe" ? [session.homeHash] : (seg.length ? seg : [cur.hash]);
    session.iframeDepth = cur.kind === "iframe" ? (cur.iframeDepth || 0) : 0;
    session.entryIdx = cur.entryIdx;
    session.entryHash = timeline[cur.entryIdx]?.hash || MAIN_HOME;
  }

  function clearPending() {
    pendingTraversal = null;
    clearTimeout(pendingTimer);
    pendingTimer = 0;
  }

  function currentNode() {
    return timeline[cursor] || null;
  }

  function readStateNav(st) {
    const nav = st && typeof st === "object" ? st.piNav : null;
    return nav && nav.gen === GEN && Number.isInteger(nav.idx) ? nav : null;
  }

  /**
   * fresh = 这是一条新页面（新压的条目，或当前条目被换成另一页）：上一页的层标记一个都不带过去。
   * 否则只清浮层层数——同一页就地改写地址（页内带地址的 tab、别名重定向）时，页内 tab 层要留着。
   */
  function cloneBaseState(extra, fresh = false) {
    const base = history.state && typeof history.state === "object" ? { ...history.state } : {};
    if (fresh) for (const k of LAYER_KEYS) delete base[k];
    else delete base.piOverlayDepth;
    return { ...base, ...extra };
  }

  /** viaTab：这一条是不是「点底栏 / 手机一级页横滑」切过来的落地条。只有这类条目允许被下一次 tab 切换就地覆盖。 */
  function makeNode(idx, info, { iframeDepth = 0, entryIdx = -1, viaTab = false } = {}) {
    return {
      gen: GEN,
      idx,
      space: info.space,
      kind: info.kind,
      miniAppId: info.space === "miniapp" ? info.id : null,
      hash: info.hash,
      iframeDepth,
      entryIdx,
      viaTab: !!viaTab,
    };
  }

  function getOrCreateSession(id, kind, homeHash) {
    let s = miniApps.get(id);
    if (!s) {
      s = {
        id,
        kind,
        homeHash,
        stack: [homeHash],
        iframeDepth: 0,
        entryIdx: -1,
        entryHash: MAIN_HOME,
        scrollTop: 0,
        alive: true,
        suspended: false,
      };
      miniApps.set(id, s);
    }
    return s;
  }

  /**
   * 时间线与真实地址对齐：两者失配（外部改写地址、旧稿历史、浮层 / 页内层被别的模块退掉）时
   * 先按地址重建当前节点。否则下面每一个判断都建立在过期的时间线上，返回键会静默失效——
   * 地址不动 = 刷新还在原页、只能杀掉 App 重进。
   */
  function alignToLocation() {
    const hash = normalizeHash(location.hash);
    if (cursor < 0) {
      initTimeline(hash);
      return true;
    }
    // 已经有一次跳转在飞（逐层退 / 回到栈内某项）：这段窗口里地址本来就还没落定，不强行对齐
    if (pendingTraversal) return false;
    const cur = currentNode();
    if (cur && cur.hash === hash) return false;
    const info = classify(hash);
    const nextNode = makeNode(cursor, info, { iframeDepth: 0, entryIdx: cur ? cur.entryIdx : -1, viaTab: !!cur?.viaTab });
    timeline[cursor] = nextNode;
    try {
      history.replaceState(cloneBaseState({ piNav: nextNode }), "", info.hash);
    } catch { /* 忽略 */ }
    syncChrome();
    return true;
  }

  let pendingPopRoute = null;
  function clearPendingPopRoute() {
    if (!pendingPopRoute) return;
    clearTimeout(pendingPopRoute.timer);
    pendingPopRoute = null;
  }

  function triggerRoute() {
    clearPendingPopRoute();
    if (typeof window.route === "function") window.route();
  }

  function triggerRouteAfterPop(prevHash, nextHash, expected = 1) {
    triggerRoute();
    // 浏览器在 popstate 之后会紧接着派发同地址的 hashchange：标记待吞并的 hashchange，
    // 避免 app.js 的 route() 重复执行并掐断刚发出的同会话读取请求。
    // 补跳过的回退每一跳都可能欠着一个 hashchange，落地后才一起到（expected > 1），都要吞掉，否则落地页会被再画一遍。
    if (prevHash && nextHash && prevHash !== nextHash) {
      const entry = { hash: nextHash, idx: cursor, left: Math.max(1, expected), timer: null };
      entry.timer = setTimeout(() => { if (pendingPopRoute === entry) pendingPopRoute = null; }, 120);
      pendingPopRoute = entry;
    }
  }

  /* ------------------------- Iframe 保活舞台 ------------------------- */
  let stageEl = null;

  function ensureStage() {
    if (stageEl && stageEl.isConnected) return stageEl;
    stageEl = document.getElementById("pi-miniapp-stage");
    if (!stageEl) {
      stageEl = document.createElement("div");
      stageEl.id = "pi-miniapp-stage";
      stageEl.className = "pi-miniapp-stage";
      stageEl.hidden = true;
      document.body.append(stageEl);
    }
    return stageEl;
  }

  // 只跟随前台应用。纯色可直接同步，渐变和网格须在整窗坐标系里只绘制一次。
  let releaseRailBackground = null;
  function syncRailBackground() {
    releaseRailBackground?.();
    const entry = activeIframeEntry();
    if (!entry || entry.section.hidden || phoneMedia?.matches) return;
    const doc = entry.frame.contentDocument;
    if (!doc?.body || doc.URL === "about:blank") return;
    const rail = document.querySelector("body > .topbar");
    if (!rail) return;

    const { section } = entry;
    const view = doc.defaultView;
    const scheme = view.matchMedia("(prefers-color-scheme: dark)");
    // 独立应用只允许同源样式，不能插入内联 style。样式表归子文档所有，
    // 仅在前台桌面模式采用，保活切换时不动应用自己的规则。
    const transparent = "adoptedStyleSheets" in doc ? new view.CSSStyleSheet() : null;
    const reset = () => {
      if (transparent) transparent.disabled = true;
      section.style.removeProperty("background");
      section.style.removeProperty("--miniapp-overlay");
      rail.style.removeProperty("background-color");
    };
    const update = () => {
      // 先撤下宿主规则再读应用自身的响应式样式，不改写应用的内联声明。
      reset();
      if (entry.frame.contentDocument !== doc || !doc.body) return;
      const body = view.getComputedStyle(doc.body);
      const root = view.getComputedStyle(doc.documentElement);
      const base = body.backgroundImage === "none" && /^rgba\(.*,[ ]*0\)$/.test(body.backgroundColor)
        ? root : body;
      if (!transparent || base.backgroundImage === "none") {
        rail.style.backgroundColor = base.backgroundColor;
        return;
      }
      // 多层背景的简写在部分浏览器里会返回空串，分项保留网格尺寸和每层的位置。
      for (const prop of ["backgroundColor", "backgroundImage", "backgroundSize", "backgroundPosition",
        "backgroundRepeat", "backgroundAttachment", "backgroundOrigin", "backgroundClip"]) {
        section.style[prop] = base[prop];
      }
      // 只接管覆盖整个窗口、没有交互的装饰层（如句子侦探社网格上的柔光）。
      const before = view.getComputedStyle(doc.body, "::before");
      const overlay = before.position === "fixed" && ["left", "right", "top", "bottom"].every(edge => before[edge] === "0px") &&
        before.pointerEvents === "none" && before.backgroundImage !== "none";
      if (overlay) section.style.setProperty("--miniapp-overlay", before.background || before.backgroundImage);
      transparent.replaceSync(`
        :root { color-scheme: light dark; }
        :root, body { background: transparent !important; }
        ${overlay ? "body::before { background: transparent !important; }" : ""}
      `);
      if (!doc.adoptedStyleSheets.includes(transparent)) doc.adoptedStyleSheets.push(transparent);
      transparent.disabled = false;
    };
    const observer = new MutationObserver(update);
    for (const node of [doc.documentElement, doc.body]) {
      observer.observe(node, { attributes: true, attributeFilter: ["data-theme", "data-route", "class"] });
    }
    scheme.addEventListener("change", update);
    const resize = window.ResizeObserver && new ResizeObserver(update);
    resize?.observe(entry.frame);
    update();
    releaseRailBackground = () => {
      observer.disconnect();
      scheme.removeEventListener("change", update);
      resize?.disconnect();
      if (transparent) doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(sheet => sheet !== transparent);
      reset();
      releaseRailBackground = null;
    };
  }

  function hideAllIframes() {
    releaseRailBackground?.();
    if (stageEl) stageEl.hidden = true;
    for (const entry of iframePool.values()) {
      entry.section.hidden = true;
    }
    document.body.classList.remove("artifact-immersive", "miniapp-iframe");
  }

  function activateIframe(id, item, src, allow, onEnter) {
    const stage = ensureStage();
    let entry = iframePool.get(id);
    // A render of the visible game (focus, rotation, polling) is not a new launch.
    const entering = !entry?.section.isConnected || entry.section.hidden || entry.src !== src;
    for (const [key, entry] of iframePool) {
      entry.section.hidden = key !== id;
    }
    if (!entry || !entry.section.isConnected) {
      const frame = document.createElement("iframe");
      frame.className = "artifact-frame";
      if (!onEnter) frame.src = src;
      frame.title = item.name || id;
      frame.setAttribute("allow", allow || "fullscreen; autoplay");
      frame.setAttribute("loading", "eager");

      const fallbackExit = document.createElement("button");
      fallbackExit.type = "button";
      fallbackExit.className = "artifact-exit";
      fallbackExit.setAttribute("aria-label", _t("离开小程序"));
      fallbackExit.title = _t("离开小程序（保留当前状态）");
      fallbackExit.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/></svg>';
      fallbackExit.addEventListener("click", () => leaveMiniApp());

      const section = document.createElement("section");
      section.className = "artifact-player artifact-player--immersive";
      section.dataset.miniappId = id;
      section.setAttribute("aria-label", item.name || id);
      frame.addEventListener("load", () => {
        if (!section.hidden) syncRailBackground();
      });
      section.append(frame, fallbackExit);
      stage.append(section);
      entry = { id, src, item, section, frame };
      iframePool.set(id, entry);
    } else if (entry.src !== src) {
      entry.src = src;
      if (!onEnter) entry.frame.src = src;
    }
    entry.section.hidden = false;
    if (miniOrb && miniOrb.parentElement !== entry.section) entry.section.append(miniOrb);
    stage.hidden = false;
    entry.item = item;
    if (entering) onEnter?.(entry);
    document.body.classList.add("artifact-immersive", "miniapp-iframe");
    if (entering) syncRailBackground();
    return entry;
  }

  function activeIframeEntry() {
    const node = currentNode();
    if (!node || node.kind !== "iframe") return null;
    return iframePool.get(node.miniAppId) || null;
  }

  /** 只读取当前页面的已呈现正文；不读其他保活应用或输入框内容。 */
  function pageContext() {
    const node = currentNode();
    if (!node || node.space !== "miniapp") return null;
    const entry = activeIframeEntry();
    let doc = document, root = document.getElementById("main");
    let pageUrl = location.href;
    if (entry) {
      try {
        doc = entry.frame.contentDocument;
        root = doc?.querySelector("main") || doc?.body;
        pageUrl = entry.frame.contentWindow.location.href;
      } catch { root = null; }
    }
    const appName = miniName(node.miniAppId) || entry?.item?.title || entry?.item?.name || _t("子应用");
    const title = (root ? [...root.querySelectorAll("h1, h2")].find(el => el.getClientRects().length)?.innerText?.trim() : "") || (entry ? doc?.title : miniTitle(node.hash)) || appName;
    const content = (root?.innerText || "").trim();
    const filters = root ? [...root.querySelectorAll('[aria-selected="true"], [aria-pressed="true"], [aria-checked="true"], input[type="search"], select')]
      .filter(el => el.getClientRects().length && !el.closest('[hidden], [inert]'))
      .map(el => el.tagName === "SELECT" ? el.selectedOptions?.[0]?.textContent : el.tagName === "INPUT" ? el.value : el.innerText)
      .filter(Boolean).join(" · ").slice(0, 1000) : "";
    return { appName, title, url: location.href, pageUrl, hash: node.hash, filters,
      content: content.slice(0, 12000), truncated: content.length > 12000 };
  }

  /* ------------------------- SPA 小程序顶栏胶囊 ------------------------- */
  // 路径只用静态名称，不把联系人号码、版本键或会话 ID 带到公共页头。
  function miniName(id) {
    return ({
      notes: _t("笔记 · 待办 · 日程"),



    })[id];
  }

  function miniTitle(hash) {
    const [, app, page, child] = hash.split("?")[0].split("/");



    if (app === "notes") {
      if (page === "relations") return _t("条目关系");
      return page === "categories" ? _t("分类管理") : _t("日程");
    }

    return _t("详情");
  }

  // 显示的目的地与实际退栈使用同一入口。直达且无来源时回会话列表。
  function exitTarget(node, session) {
    const idx = node.entryIdx;
    if (idx >= 0 && idx < cursor && timeline[idx]) return timeline[idx];
    const hash = session?.entryHash;
    return { idx: -1, hash: hash && !isMiniAppHash(hash) ? hash : MAIN_HOME };
  }

  function entryName(hash) {
    const [, view, detail] = hash.split("?")[0].split("/");
    if (BUILTIN_MINIAPPS.has(view)) return miniName(view);
    if (view === "rt") return detail === "new" ? _t("新建会话") : detail ? _t("会话详情") : _t("会话列表");
    switch (view) {
      case "artifacts": return _t("产物库");
      case "settings": return _t("设置");
      case "resources": return _t("资源");
      case "memory": return _t("记忆");
      case "stats": return _t("统计");
      default: return _t("上一页");
    }
  }

  function navigationHooks(id) {
    const modules = window.piRouteModules;
    return modules?.has?.(id) ? modules.module(id)?.navigation : null;
  }

  let miniHead, parentLink, currentLink, destination, miniOrb;
  let leftBarEl = null;
  let leftBackBtn = null;
  let leftHomeBtn = null;
  let leftSepEl = null;
  let rightCapsuleEl = null;

  // 只构造外观。全局 ID 和退栈事件仅在宿主挂载时添加。
  function miniAppCapsule() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pi-miniapp-capsule";
    button.setAttribute("aria-label", _t("离开小程序"));
    button.title = _t("离开小程序（回到发起入口，保留当前状态）");
    button.innerHTML =
      '<span class="pi-miniapp-dot" aria-hidden="true"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/></svg></span>';
    const destination = document.createElement("span");
    destination.className = "pi-miniapp-destination";
    button.append(destination);
    return { button, destination };
  }

  function ensureMiniAppChrome() {
    if (!document.body) return;
    if (miniHead?.isConnected) return;
    miniHead = document.createElement("header");
    miniHead.className = "pi-miniapp-head";
    miniHead.hidden = true;
    miniHead.innerHTML = '<span class="pi-miniapp-veil" aria-hidden="true"></span>' +
      '<div class="pi-miniapp-line"><nav><ol><li><a></a></li><li><h1><a aria-current="page"></a></h1></li></ol></nav></div>';
    const line = miniHead.querySelector(".pi-miniapp-line");
    line.querySelector("nav").setAttribute("aria-label", _t("页面路径"));
    parentLink = line.querySelector("a");
    currentLink = line.querySelector("[aria-current]");
    parentLink.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      miniAppHome();
    });
    currentLink.addEventListener("click", event => event.preventDefault());
    const layout = document.querySelector(".layout") || document.getElementById("main");
    if (layout) layout.before(miniHead);
    else document.body.prepend(miniHead);
    if (window.ResizeObserver) new ResizeObserver(() => window.syncViewport?.()).observe(miniHead);
    // Safari 等未支持 scroll-state 的浏览器也要在正文经过时才显示模糊。
    if (window.IntersectionObserver && !window.CSS?.supports("container-type: scroll-state")) {
      const start = document.createElement("span");
      start.className = "pi-miniapp-start";
      miniHead.before(start);
      new IntersectionObserver(([entry]) => miniHead.classList.toggle("is-stuck", !entry.isIntersecting)).observe(start);
    }

    leftBarEl = document.createElement("div");
    leftBarEl.id = "pi-miniapp-leftbar";
    leftBarEl.className = "pi-miniapp-leftbar";
    leftBarEl.hidden = true;
    leftBarEl.setAttribute("role", "group");
    leftBarEl.setAttribute("aria-label", _t("小程序导航"));

    leftBackBtn = document.createElement("button");
    leftBackBtn.type = "button";
    leftBackBtn.className = "pi-miniapp-leftbar__btn pi-miniapp-leftbar__back";
    leftBackBtn.setAttribute("aria-label", _t("返回上一页"));
    leftBackBtn.title = _t("返回上一页");
    leftBackBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';
    leftBackBtn.addEventListener("click", () => back());

    leftSepEl = document.createElement("span");
    leftSepEl.className = "pi-miniapp-leftbar__sep";
    leftSepEl.setAttribute("aria-hidden", "true");

    leftHomeBtn = document.createElement("button");
    leftHomeBtn.type = "button";
    leftHomeBtn.className = "pi-miniapp-leftbar__btn pi-miniapp-leftbar__home";
    leftHomeBtn.setAttribute("aria-label", _t("返回小程序主页"));
    leftHomeBtn.title = _t("返回小程序主页");
    leftHomeBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5L12 3l9 7.5"/><path d="M5.5 9.5V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9.5"/></svg>';
    leftHomeBtn.addEventListener("click", () => miniAppHome());

    leftBarEl.append(leftBackBtn, leftSepEl, leftHomeBtn);
    const backText = document.createElement("span");
    backText.textContent = _t("返回");
    leftBackBtn.append(backText);
    line.prepend(leftBarEl);

    ({ button: rightCapsuleEl, destination } = miniAppCapsule());
    rightCapsuleEl.id = "pi-miniapp-capsule";
    rightCapsuleEl.hidden = true;
    rightCapsuleEl.addEventListener("click", () => leaveMiniApp());
    line.append(rightCapsuleEl);

    // 独立 iframe 也使用宿主入口，不移动或重载其页面。
    miniOrb = document.createElement("button");
    miniOrb.type = "button";
    miniOrb.className = "pi-miniapp-orb";
    miniOrb.hidden = true;
    miniOrb.setAttribute("aria-label", _t("智能球"));
    miniOrb.setAttribute("aria-haspopup", "dialog");
    miniOrb.addEventListener("contextmenu", event => event.preventDefault());
    if (typeof rtCreateFloatingOrb === "function") miniOrb.append(rtCreateFloatingOrb());
    else miniOrb.textContent = _t("智能球");
    miniOrb.addEventListener("click", () => {
      if (typeof rtOpenSessionOrb === "function") rtOpenSessionOrb({ button: miniOrb, entry: "page" });
    });
    window.piPhoneOrbPosition?.bind(miniOrb);
    document.body.append(miniOrb);
  }

  function syncMiniOrb() {
    if (!miniOrb) return;
    const node = currentNode();
    const inMini = !!node && node.space === "miniapp";
    const route = inMini ? classify(node.hash) : null;
    const hideForGame = isGameMiniAppId(route?.id);
    const isPhone = phoneMedia ? phoneMedia.matches : true;
    miniOrb.hidden = !isPhone || !inMini || hideForGame;
  }

  function syncChrome() {
    if (!document.body) return;
    ensureMiniAppChrome();
    const node = currentNode();
    const inMini = !!node && node.space === "miniapp";
    const inSpaMini = inMini && node.kind === "spa";
    const route = inMini ? classify(node.hash) : null;
    syncMiniOrb();
    const inIframeMini = inMini && node.kind === "iframe";
    // iframe 舞台高于正文；把入口放在舞台内，导航浮层仍在它上方。
    const orbHost = inIframeMini ? (activeIframeEntry()?.section || ensureStage()) : document.body;
    if (miniOrb && miniOrb.parentElement !== orbHost) orbHost.append(miniOrb);
    const session = inMini ? miniApps.get(node.miniAppId) : null;
    const isSubpage = inSpaMini
      ? !route.isHome
      : inIframeMini
        ? (node.iframeDepth || 0) > 0
        : false;

    document.body.classList.toggle("miniapp-active", inMini);
    document.body.classList.toggle("miniapp-spa", inSpaMini);
    document.body.classList.toggle("miniapp-iframe", inIframeMini);
    document.body.classList.toggle("miniapp-subpage", isSubpage);

    // 独立 iframe 小程序自带同款胶囊（capsule.js）；SPA 小程序由宿主管胶囊与左上角主页
    const showRight = inSpaMini;
    const showLeft = inSpaMini && isSubpage;
    const showLeftBack = showLeft && (session?.stack?.length || 0) > 1;

    if (rightCapsuleEl) rightCapsuleEl.hidden = !showRight;
    if (leftBarEl) leftBarEl.hidden = !showLeft;
    if (leftBackBtn) leftBackBtn.hidden = !showLeftBack;
    miniHead.hidden = !inSpaMini;
    if (inSpaMini) {
      const id = node.miniAppId;
      const appName = miniName(id);
      const previous = session?.stack.at(-2);
      const sameHome = previous && classify(previous).isHome && !navigationHooks(id)?.hasAlternateHome?.();
      leftHomeBtn.hidden = !showLeft || !!sameHome;
      leftSepEl.hidden = !showLeftBack || leftHomeBtn.hidden;
      parentLink.parentElement.hidden = !isSubpage;
      parentLink.href = homeHashFor(id);
      parentLink.textContent = appName;
      currentLink.href = node.hash;
      currentLink.textContent = isSubpage ? miniTitle(node.hash) : appName;
      const label = entryName(exitTarget(node, session).hash);
      destination.textContent = _t("回到{label}", { label });
      rightCapsuleEl.setAttribute("aria-label", _t("离开{name}，回到{label}", { name: appName, label }));
      rightCapsuleEl.title = rightCapsuleEl.getAttribute("aria-label");
      document.body.dataset.miniapp = id;
    } else {
      delete document.body.dataset.miniapp;
    }

    document.body.classList.toggle("has-miniapp-capsule", showRight);
    document.body.classList.toggle("has-miniapp-leftbar", showLeft);

    if (!inIframeMini) hideAllIframes();
    window.piCloseCapsule?.sync?.();
    persistSoon();
  }

  /* ------------------------- 核心栈操作 ------------------------- */
  function initTimeline(rawHash) {
    if (restoreTimeline(rawHash)) {
      ensureSessionForCurrent();
      const cur = currentNode();
      // iframe 小程序的内部层重载后已经不在了：把多出来的那几条历史退掉，免得返回要空按几下
      if (cur.kind === "iframe" && (cur.iframeDepth || 0) > 0) {
        const base = Math.max(0, cursor - cur.iframeDepth);
        const session = miniApps.get(cur.miniAppId);
        if (session) session.iframeDepth = 0;
        setTimeout(() => { if (!pendingTraversal && currentNode() === cur) goToIndex(base, "internal"); }, 0);
      }
      syncChrome();
      return;
    }
    const info = classify(rawHash);
    const node = makeNode(0, info, { iframeDepth: 0, entryIdx: -1 });
    timeline = [node];
    cursor = 0;
    if (info.space === "miniapp") {
      const session = getOrCreateSession(info.id, info.kind, info.homeHash);
      session.stack = [info.hash];
      session.iframeDepth = 0;
      session.entryIdx = -1;
      session.entryHash = MAIN_HOME;
      session.suspended = false;
      session.alive = true;
    }
    try {
      history.replaceState(cloneBaseState({ piNav: node }), "", info.hash);
    } catch { /* 历史不可用时仅维护内存栈 */ }
    syncChrome();
  }

  /** 在当前位置压入一个新节点（同步更新 window.history） */
  function pushNode(info, { iframeDepth = 0, entryIdx = -1, pushHistory = true, viaTab = false } = {}) {
    timeline.length = cursor + 1;
    const node = makeNode(cursor + 1, info, { iframeDepth, entryIdx, viaTab });
    timeline.push(node);
    cursor = node.idx;
    lastMove = "push";
    persistSoon();
    if (pushHistory) {
      try {
        history.pushState(cloneBaseState({ piNav: node }, true), "", info.hash);
      } catch { /* 忽略 */ }
    } else {
      try {
        history.replaceState(cloneBaseState({ piNav: node }), "", info.hash);
      } catch { /* 忽略 */ }
    }
    markSynced();
    return node;
  }

  /**
   * tab 切换落地的条目：底栏点击 / 手机一级页横滑切到另一个应用。
   *
   * 一级应用之间来回切不重放返回路径：如果当前这条本身就是上一次 tab 切换落地的（viaTab），
   * 就把它就地改写成目标页（replaceState），不再往后压一条；从会话列表、二级页或更深页切走才压新条。
   * 这样「返回」永远只退一层：关浮层 → 退应用内页 → 退到进入这一层之前的页面，
   * 而在应用之间滑来滑去不会堆出一串历史。
   */
  function enterTabNode(info, { iframeDepth = 0, entryIdx = -1 } = {}) {
    if (tabFoldIndex() >= 0) {
      const node = makeNode(cursor, info, { iframeDepth, entryIdx, viaTab: true });
      timeline[cursor] = node;
      lastMove = "push";
      persistSoon();
      try {
        history.replaceState(cloneBaseState({ piNav: node }, true), "", info.hash);
      } catch { /* 历史不可用时只维护内存栈 */ }
      return node;
    }
    return pushNode(info, { iframeDepth, entryIdx, pushHistory: true, viaTab: true });
  }

  /**
   * 这次 tab 切换能把当前条目折叠掉吗？返回被折叠条目的前一条下标（即新条目真正的来路），不能折叠时返回 -1。
   * 只有「历史里还有来路（cursor > 0）」且「当前条目就是上一次 tab 落地条」才行：
   * 会话列表是根，二级页 / 应用内部页是用户走过的原路，都不能被覆盖。
   */
  function tabFoldIndex() {
    const cur = currentNode();
    return cur && cursor > 0 && cur.viaTab ? cursor - 1 : -1;
  }

  /** 将当前活跃小程序标记为挂起并保存滚动位置（绝不销毁状态） */
  function suspendCurrentIfMiniApp() {
    const cur = currentNode();
    if (!cur || cur.space !== "miniapp") return;
    const session = miniApps.get(cur.miniAppId);
    if (!session) return;
    session.suspended = true;
    session.alive = true;
    if (cur.kind === "spa") {
      session.scrollTop = Math.max(0, window.scrollY || document.documentElement.scrollTop || 0);
    }
    if (cur.kind === "iframe") {
      hideAllIframes();
    }
  }

  /**
   * 切回一个已挂起的小程序时，它的旧一段可能还留在历史里（例如从它的二级页切走时按规则保留了原路）。
   * 找到就从那段末尾后退回去，不再重压一遍，否则返回会先走新的内部层、再撞上旧的一段，像在原地打转。
   * 返回该段末尾的下标（-1 = 找不到）。
   */
  function reusableSegmentEnd(session) {
    if (!session || !session.alive) return -1;
    const iframe = session.kind === "iframe";
    const list = iframe
      ? Array.from({ length: Math.max(0, session.iframeDepth || 0) + 1 }, () => session.homeHash)
      : (session.stack.length ? session.stack.slice() : [session.homeHash]);
    const n = list.length;
    for (let end = Math.min(cursor - 1, timeline.length - 1); end >= n - 1; end--) {
      if (timeline[end]?.hash !== list[n - 1]) continue;
      const start = end - n + 1;
      if (start <= 0) continue;
      let ok = true;
      for (let i = 0; i < n && ok; i++) {
        const node = timeline[start + i];
        ok = !!node && node.hash === list[i] && (iframe || node.miniAppId === session.id);
      }
      if (ok) return end;
    }
    return -1;
  }

  /**
   * 打开或恢复小程序：
   * - 未指定页面（specified = false）且该小程序已存活：直接恢复到上次离开时的页面状态与内部路径栈；
   * - 指定了页面（specified = true）或首次打开 / 后台被杀后：打开指定页或默认主页。
   */
  function openMiniApp(id, opts = {}) {
    const homeHash = homeHashFor(id);
    const targetHash = normalizeHash(opts.targetHash || homeHash);
    const targetInfo = classify(targetHash);
    if (targetInfo.space !== "miniapp") {
      navigate(targetHash, { replace: !!opts.replace, tab: !!opts.tab });
      return;
    }
    if (cursor < 0) initTimeline(location.hash);
    clearPending(); // 回退途中又发起了新的导航：以这次为准

    const cur = currentNode();
    // 已经在同一个小程序里且没有指定新页面：不做重复压栈
    if (cur && cur.space === "miniapp" && cur.miniAppId === targetInfo.id && !opts.specified) {
      syncChrome();
      return;
    }
    // 已经在同一个小程序里且指定了页面：当作小程序内部跳转
    if (cur && cur.space === "miniapp" && cur.miniAppId === targetInfo.id && opts.specified) {
      if (typeof opts.beforeEnter === "function") opts.beforeEnter();
      const session = getOrCreateSession(targetInfo.id, targetInfo.kind, targetInfo.homeHash);
      if (cur.hash !== targetInfo.hash) {
        pushNode(targetInfo, { iframeDepth: 0, entryIdx: cur.entryIdx, pushHistory: true });
        session.stack.push(targetInfo.hash);
      }
      syncChrome();
      triggerRoute();
      return;
    }

    // 切到另一个小程序前先挂起当前小程序
    suspendCurrentIfMiniApp();

    // tab 切换且当前条就是上一次 tab 落地条：折叠它，不再往后压（见 enterTabNode）
    const foldIdx = opts.tab ? tabFoldIndex() : -1;
    const callerIdx = foldIdx >= 0 ? foldIdx : cursor;
    const callerHash = foldIdx >= 0 ? (timeline[foldIdx]?.hash || MAIN_HOME) : (cur ? cur.hash : MAIN_HOME);
    /** 落地第一层：tab 切换走折叠规则，其余导航照旧向后压一条。 */
    const land = (info, extra) => (opts.tab ? enterTabNode(info, extra) : pushNode(info, { ...extra, pushHistory: true }));
    const existing = miniApps.get(targetInfo.id);
    const shouldResume = !opts.specified && !!existing && existing.alive && existing.suspended;

    if (typeof opts.beforeEnter === "function") opts.beforeEnter();

    if (shouldResume) {
      const reuseEnd = opts.tab ? reusableSegmentEnd(existing) : -1;
      if (reuseEnd >= 0) {
        const span = existing.kind === "iframe" ? Math.max(0, existing.iframeDepth || 0) : Math.max(0, existing.stack.length - 1);
        const start = reuseEnd - span;
        existing.entryIdx = start - 1;
        existing.entryHash = timeline[start - 1]?.hash || MAIN_HOME;
        existing.suspended = false;
        goToIndex(reuseEnd, "tab-restore");
        if (existing.kind === "spa" && existing.scrollTop > 0) {
          const y = existing.scrollTop;
          requestAnimationFrame(() => window.scrollTo(0, y));
        }
        return;
      }
      existing.entryIdx = callerIdx;
      existing.entryHash = callerHash;
      existing.suspended = false;
      if (existing.kind === "iframe") {
        const depth = Math.max(0, existing.iframeDepth || 0);
        for (let d = 0; d <= depth; d++) {
          if (d === 0) land(classify(existing.homeHash), { iframeDepth: d, entryIdx: callerIdx });
          else pushNode(classify(existing.homeHash), { iframeDepth: d, entryIdx: callerIdx, pushHistory: true });
        }
      } else {
        const stack = existing.stack.length ? existing.stack.slice() : [existing.homeHash];
        existing.stack = stack;
        for (let i = 0; i < stack.length; i++) {
          if (i === 0) land(classify(stack[i]), { iframeDepth: 0, entryIdx: callerIdx });
          else pushNode(classify(stack[i]), { iframeDepth: 0, entryIdx: callerIdx, pushHistory: true });
        }
      }
      syncChrome();
      triggerRoute();
      if (existing.kind === "spa" && existing.scrollTop > 0) {
        const y = existing.scrollTop;
        requestAnimationFrame(() => window.scrollTo(0, y));
      }
      return;
    }

    // 首次进入 / 后台被杀后首次进入 / 显式指定了目标页
    const session = getOrCreateSession(targetInfo.id, targetInfo.kind, targetInfo.homeHash);
    session.entryIdx = callerIdx;
    session.entryHash = callerHash;
    session.suspended = false;
    session.alive = true;
    session.iframeDepth = 0;
    session.scrollTop = 0;
    session.stack = [targetInfo.hash];
    land(targetInfo, { iframeDepth: 0, entryIdx: callerIdx });
    syncChrome();
    triggerRoute();
  }

  /** 主应用或小程序内部的常规前向导航 / 替换导航 */
  function navigate(rawHash, { replace = false, specified = false, tab = false } = {}) {
    clearPendingBack(); // 已经有人接管导航：不要再把待核对的返回退回去
    clearPending();     // 同理：回退途中又发起了新的导航，兜底定时器不能再把时间线拉回旧目标
    if (cursor < 0) initTimeline(location.hash);
    const target = classify(rawHash);
    const cur = currentNode();

    // 切往小程序：走统一的小程序打开 / 恢复逻辑
    if (target.space === "miniapp" && (!cur || cur.miniAppId !== target.id)) {
      const explicitSubpage = specified || !target.isHome;
      openMiniApp(target.id, { targetHash: target.hash, specified: explicitSubpage, tab });
      return;
    }

    if (cur && cur.hash === target.hash && !replace) {
      syncChrome();
      return;
    }

    // 显式替换当前页（重置返回路由，例如新建会话创建完成后替换掉新建页）
    if (replace && cur) {
      const entryIdx = target.space === "miniapp" && cur.space === "miniapp" && cur.miniAppId === target.id ? cur.entryIdx : -1;
      const nextNode = makeNode(cursor, target, { iframeDepth: 0, entryIdx });
      timeline[cursor] = nextNode;
      if (target.space === "miniapp") {
        const session = getOrCreateSession(target.id, target.kind, target.homeHash);
        if (session.stack.length) session.stack[session.stack.length - 1] = target.hash;
        else session.stack = [target.hash];
      }
      lastMove = "push";
      try {
        history.replaceState(cloneBaseState({ piNav: nextNode }, true), "", target.hash);
      } catch { /* 忽略 */ }
      syncChrome();
      triggerRoute();
      return;
    }

    // 主应用回到主页 #/rt：如果历史根就是 #/rt，直接退回到根，不造循环历史
    if (target.space === "main" && target.isHome && cur && cur.space === "main" && timeline[0]?.hash === MAIN_HOME && cursor > 0) {
      goToIndex(0, "to-index");
      return;
    }

    // 从小程序直接跳到主应用某页（如笔记/产物里的「回到会话」链接）：先挂起小程序再压主应用页
    if (cur && cur.space === "miniapp" && target.space === "main") {
      suspendCurrentIfMiniApp();
    }

    const entryIdx = target.space === "miniapp" && cur && cur.miniAppId === target.id ? cur.entryIdx : -1;
    // 底栏点击 / 一级页横滑：能折叠就覆盖当前 tab 条，让返回只退一层
    if (tab) enterTabNode(target, { iframeDepth: 0, entryIdx });
    else pushNode(target, { iframeDepth: 0, entryIdx, pushHistory: true });
    if (target.space === "miniapp") {
      const session = getOrCreateSession(target.id, target.kind, target.homeHash);
      session.stack.push(target.hash);
    }
    syncChrome();
    triggerRoute();
  }

  /** 替换当前路由（重置返回链路中当前节点） */
  function replace(rawHash) {
    navigate(rawHash, { replace: true });
  }

  /**
   * 显式重置当前页的返回路由：
   * 把「当前页的上一跳」重置为 targetHash（如果当前在根则插入一个上一跳），
   * 后续系统返回会直接回到 targetHash。
   */
  function resetBack(targetHash) {
    if (cursor < 0) initTimeline(location.hash);
    const cur = currentNode();
    if (!cur) return;
    const prevInfo = classify(targetHash);
    if (cursor === 0) {
      const prevNode = makeNode(0, prevInfo, { iframeDepth: 0, entryIdx: -1 });
      const nextCur = { ...cur, idx: 1 };
      timeline = [prevNode, nextCur];
      cursor = 1;
      try {
        history.replaceState(cloneBaseState({ piNav: prevNode }), "", prevInfo.hash);
        history.pushState(cloneBaseState({ piNav: nextCur }), "", cur.hash);
      } catch { /* 忽略 */ }
    } else {
      timeline[cursor - 1] = makeNode(cursor - 1, prevInfo, {
        iframeDepth: 0,
        entryIdx: prevInfo.space === "miniapp" ? cur.entryIdx : -1,
      });
    }
    if (cur.space === "miniapp") {
      const session = miniApps.get(cur.miniAppId);
      if (session) {
        if (prevInfo.space === "miniapp" && prevInfo.id === cur.miniAppId) {
          session.stack = [prevInfo.hash, cur.hash];
        } else {
          session.entryHash = prevInfo.hash;
        }
      }
    }
    syncChrome();
  }

  function closeOpenOverlaysBeforeJump() {
    // 关闭弹窗/浮层，避免留下悬空的浮层历史条目
    for (const d of document.querySelectorAll("dialog[open]")) {
      try { d.close(); } catch { /* 忽略 */ }
    }
    const more = document.getElementById("nav-more");
    if (more && !more.hidden) more.hidden = true;
  }

  function goToIndex(targetIdx, kind, onDone) {
    // iframe 回主页时会依次报告各层关闭和主页点击。前一跳落地前 cursor 仍是旧值，
    // 只更新最终目标，让 popstate 根据实际落点补足差额，不能从旧位置重复后退。
    if (currentNode()?.kind === "iframe" && (kind === "internal" || kind === "home") &&
        (pendingTraversal?.kind === "internal" || pendingTraversal?.kind === "home")) {
      pendingTraversal.targetIdx = Math.min(pendingTraversal.targetIdx, targetIdx);
      if (kind === "home") pendingTraversal.kind = kind;
      return;
    }
    const overlayDepth = window.piOverlays?.depth?.() || 0;
    const delta = (targetIdx - cursor) - overlayDepth;
    if (delta === 0) {
      if (onDone) onDone();
      syncChrome();
      triggerRoute();
      return;
    }
    clearPending();
    pendingTraversal = { kind, targetIdx, onDone, hops: 0 };
    armTraversalTimeout();
    try {
      history.go(delta);
    } catch {
      recoverTraversal("nav-traverse-rejected");
    }
  }

  /** 历史跳转被拒绝或没有落地时，同步修复地址、时间线和页面。 */
  function recoverTraversal(reason) {
    const p = pendingTraversal;
    clearPending();
    if (!p) return;
    const from = cursor;
    cursor = Math.max(0, Math.min(timeline.length - 1, p.targetIdx));
    const landed = currentNode();
    lastMove = "pop";
    if (landed && (location.hash !== landed.hash || readStateNav(history.state)?.idx !== landed.idx)) {
      try { history.replaceState(cloneBaseState({ piNav: landed }, true), "", landed.hash); } catch { /* 忽略 */ }
      reportNav(reason, { kind: p.kind, from, to: p.targetIdx, hops: p.hops || 0 });
    }
    if (p.onDone) p.onDone();
    syncChrome();
    triggerRoute();
  }

  function armTraversalTimeout() {
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => recoverTraversal("nav-traverse-timeout"), 600);
  }

  /** 导航异常留一条现场（只带形状，不带会话 id）；同一种情况每次页面加载最多报 3 条。 */
  const navReported = new Map();
  function reportNav(reason, extra) {
    try {
      const used = navReported.get(reason) || 0;
      if (used >= 3) return;
      navReported.set(reason, used + 1);
      window.piTelemetry?.incident?.("op_failure", {
        component_id: "navigation",
        result: "failure",
        error_type: "unknown",
        reason,
        error_detail: _t("{reason}（栈深 {v2} / {length}）", { reason, v2: cursor + 1, length: timeline.length }),
        extra: { ...extra, depth: cursor + 1, entries: timeline.length },
      });
    } catch { /* 诊断本身出错不影响导航 */ }
  }

  /** 页面段：hash 是不是 prefix 这一段里的页面（#/settings、#/settings/…、#/settings?…）。 */
  function inSection(hash, prefix) {
    return hash === prefix || hash.startsWith(prefix + "/") || hash.startsWith(prefix + "?");
  }

  /**
   * 整段退出（「关闭设置」）：从当前页往回找到第一条不属于 prefix 这一段的页面，退栈回到那里。
   * 不往前压新条目——否则历史里留着设置那一段，之后在会话列表按返回会掉回设置。
   * 冷启动直达这一段（栈里没有来路）时就地换成 fallbackHash。
   */
  function exitSection(prefix, fallbackHash) {
    if (cursor < 0) initTimeline(location.hash);
    clearPendingBack();
    alignToLocation();
    const base = classify(prefix).hash;
    let i = cursor;
    while (i >= 0 && timeline[i] && inSection(timeline[i].hash, base)) i--;
    if (i >= 0 && i < cursor) { goToIndex(i, "to-index"); return; }
    if (i === cursor) return; // 当前页本来就不在这一段里
    replace(fallbackHash || MAIN_HOME);
  }

  /**
   * 退到了一条不认识的历史条目（别的世代留下的、时间线里已经没有的）：以它为新的根重建时间线。
   * 只有带 piNav 的条目才会走到这里——那一定是以前访问过的页面，是「退回去」，不是新打开。
   * 换一个世代号，剩下那些旧条目之后再碰到也按同样的规则处理，不会和新编号撞车。
   */
  function rerootAt(rawHash) {
    const prev = currentNode();
    if (prev && prev.space === "miniapp") {
      const prevSession = miniApps.get(prev.miniAppId);
      if (prevSession) { prevSession.suspended = true; prevSession.alive = true; }
      if (prev.kind === "iframe") hideAllIframes();
    }
    for (const session of miniApps.values()) session.entryIdx = -1; // 旧下标全部作废，离开小程序时按 entryHash 兜底
    clearPending();
    clearPendingBack();
    GEN = newGen();
    const info = classify(rawHash);
    const node = makeNode(0, info, { iframeDepth: 0, entryIdx: -1 });
    timeline = [node];
    cursor = 0;
    lastMove = "pop";
    if (info.space === "miniapp") {
      const session = getOrCreateSession(info.id, info.kind, info.homeHash);
      session.stack = [info.hash];
      session.iframeDepth = 0;
      session.suspended = false;
      session.alive = true;
    }
    try { history.replaceState(cloneBaseState({ piNav: node }, true), "", info.hash); } catch { /* 忽略 */ }
    reportNav("nav-unknown-entry", { from: prev ? prev.kind : "", to: info.kind });
    syncChrome();
    return prev;
  }

  /** 右上角圆点 ◉：挂起离开当前小程序，退回发起入口（不销毁小程序状态） */
  function leaveMiniApp() {
    // 连点退出时保留第一次跳转及其截止时间，避免第二跳越过来源页。
    if (pendingTraversal?.kind === "leave") return;
    if (cursor < 0) initTimeline(location.hash);
    const cur = currentNode();
    if (!cur || cur.space !== "miniapp") {
      back();
      return;
    }
    closeOpenOverlaysBeforeJump();
    suspendCurrentIfMiniApp();

    const session = miniApps.get(cur.miniAppId);
    const { idx: targetIdx, hash: fallback } = exitTarget(cur, session);
    if (targetIdx >= 0) {
      goToIndex(targetIdx, "leave");
      return;
    }
    // 小程序是冷启动直达（没有发起入口）：退回主应用主页 #/rt
    const info = classify(fallback);
    const node = makeNode(0, info, { iframeDepth: 0, entryIdx: -1 });
    timeline = [node];
    cursor = 0;
    try {
      history.replaceState(cloneBaseState({ piNav: node }), "", info.hash);
    } catch { /* 忽略 */ }
    syncChrome();
    triggerRoute();
  }

  /** 左上角主页 🏠：回到当前小程序主页，并重置该小程序的内部路径栈 */
  function miniAppHome() {
    if (cursor < 0) initTimeline(location.hash);
    const cur = currentNode();
    if (!cur || cur.space !== "miniapp") return;
    closeOpenOverlaysBeforeJump();
    const session = miniApps.get(cur.miniAppId);
    if (!session) return;

    if (cur.kind === "iframe") {
      const entry = iframePool.get(cur.miniAppId);
      const depth = cur.iframeDepth || 0;
      session.iframeDepth = 0;
      try {
        entry?.frame?.contentWindow?.postMessage({ type: "pi-miniapp-home" }, location.origin);
      } catch { /* 忽略 */ }
      if (depth > 0 && cursor - depth >= 0) {
        goToIndex(cursor - depth, "home");
      } else {
        syncChrome();
      }
      return;
    }

    // SPA 小程序：退到该小程序段的起点，并确保落在该小程序主页
    const resetHome = navigationHooks(cur.miniAppId)?.resetHome;
    const resetTabs = () => {
      if (!resetHome) return;
      resetHome();
      // 等本次同步渲染完毕再记录首页页签，避免快速再次进入时沿用上次详情的选中项。
      queueMicrotask(() => {
        if (currentNode()?.hash === session.homeHash) window.piTabHistory?.beginPage?.();
      });
    };
    const firstIdx = cur.entryIdx >= 0 ? cur.entryIdx + 1 : 0;
    const homeInfo = classify(session.homeHash);
    session.stack = [session.homeHash];
    if (firstIdx < cursor && timeline[firstIdx]?.miniAppId === cur.miniAppId) {
      const needsReplace = timeline[firstIdx].hash !== session.homeHash;
      if (needsReplace) {
        timeline[firstIdx] = makeNode(firstIdx, homeInfo, { iframeDepth: 0, entryIdx: cur.entryIdx });
      }
      goToIndex(firstIdx, "home", () => {
        resetTabs();
        if (needsReplace) {
          try { history.replaceState(cloneBaseState({ piNav: timeline[firstIdx] }), "", session.homeHash); } catch { /* 忽略 */ }
        }
      });
      return;
    }
    // 当前就在第一层但不是主页（深链直达子页）：直接原地替换为小程序主页
    resetTabs();
    const nextNode = makeNode(cursor, homeInfo, { iframeDepth: 0, entryIdx: cur.entryIdx });
    timeline[cursor] = nextNode;
    try {
      history.replaceState(cloneBaseState({ piNav: nextNode }), "", session.homeHash);
    } catch { /* 忽略 */ }
    syncChrome();
    triggerRoute();
  }

  /* ------------------------- 退栈落地核对 ------------------------- */
  /*
   * 详情页 / 二级页的返回只发一次 history.back()，但历史里可能压着同址条目：浮层（每层一条）、
   * 页内 tab 层、通知深链 pushState(null) 的同址条目。落在这些条目上时地址一个字都不变：
   * 浮层 / 页内层各管自己那一条（那是设计好的），但如果是浏览器根本没动（或那一条已被别的模块退掉），
   * 界面就停在原地、地址也不变——刷新还是这一页，只能杀掉 App 重进。这里对“什么都没发生”的那一次
   * 补再退一步，还不走就按 fallbackHash 就地落到上一层页面（地址一定会变），并记一条客户端事件。
   */
  const BACK_VERIFY_MS = 260;
  const BACK_STUCK_MAX = 2;   // 同一次返回最多补退 2 步，绝不无限退（防止把设备返回手势 / 其它历史一起吃掉）
  let pendingBack = null;

  const stateKey = (st) => { try { return JSON.stringify(st ?? null); } catch { return String(st); } };

  /**
   * 最近这次历史移动是往回退吗：只有浏览器给得出历史下标（Navigation API）时才下结论，给不出就当不知道。
   * currententrychange 先于 popstate 派发，这里记下「从第几条来的」。
   */
  let navFromIndex = -1;
  try {
    window.navigation?.addEventListener?.("currententrychange", (ev) => {
      const i = ev?.from?.index;
      navFromIndex = Number.isInteger(i) ? i : -1;
    });
  } catch { /* 没有 Navigation API */ }
  function navIndexNow() {
    try { const i = window.navigation?.currentEntry?.index; return Number.isInteger(i) ? i : -1; } catch { return -1; }
  }
  function traversedBack() {
    const now = navIndexNow();
    return now >= 0 && navFromIndex >= 0 && now < navFromIndex;
  }
  /** 上一次时间线和浏览器对齐时，浏览器停在第几条历史：用来认出「地址变了但没有新压条目」的就地改写。 */
  let syncedNavIndex = -1;
  const markSynced = () => { syncedNavIndex = navIndexNow(); };

  /** 栈内最近的、地址与当前不同的节点：强退时落在这里，保证地址真的变了。 */
  function nearestDistinctHash(hash) {
    for (let i = cursor - 1; i >= 0; i--) {
      const node = timeline[i];
      if (node && node.hash !== hash) return node.hash;
    }
    return "";
  }

  /** 这一次“返回没走”记成客户端事件：真机上再踩到时能看到当时停在哪、压了几层。 */
  function reportBackStuck(info) {
    try {
      window.piTelemetry?.incident?.("op_failure", {
        component_id: "session-content",
        result: "failure",
        error_type: "unknown",
        reason: "rt-back-stuck",
        // 不写具体地址：route_template 已经带了路由形状（#/rt/:id），这里只留层数，不把会话 id 带进诊断
        error_detail: _t("返回没离开（历史条目 {entries}，浮层层数 {overlays}）", { entries: info.entries, overlays: info.overlays }),
        extra: { entries: info.entries, overlays: info.overlays, steps: info.steps },
      });
    } catch { /* 诊断本身出错不影响返回 */ }
  }

  function clearPendingBack() {
    if (!pendingBack) return;
    clearTimeout(pendingBack.timer);
    pendingBack = null;
  }

  /**
   * 退一步并核对落地：地址与 history.state 都没变 = 这一步被吃掉了，再退一步；
   * 补退到头仍不动就把当前条目就地换成 targetHash（地址一定变，页面一定换）。
   * 地址 / state 真的变了（包括落到页内 tab 层、浮层条目）就交回各自的模块，不自作主张。
   */
  function stepBack(fallbackHash) {
    clearPendingBack();
    const startHash = location.hash;
    const startState = stateKey(history.state);
    const startEntries = cursor;
    const target = () => fallbackHash || nearestDistinctHash(startHash) || MAIN_HOME;
    let left = BACK_STUCK_MAX;
    const step = () => {
      try { history.back(); } catch { /* 忽略 */ }
      pendingBack = {
        timer: setTimeout(() => {
          pendingBack = null;
          if (location.hash !== startHash) return;            // 地址变了：已经离开
          if (stateKey(history.state) !== startState) return;  // 落到了同址条目（浮层 / 页内 tab）：它们的模块负责
          if ((window.piOverlays?.depth?.() || 0) > 0) return; // 浮层还开着：先关浮层是对的行为
          // 什么都没发生（浏览器没动 / 那一条已被别的模块退掉）：还有条目可退就再退一步
          if (--left > 0 && cursor > 0) { step(); return; }
          reportBackStuck({ hash: startHash, entries: startEntries, overlays: window.piOverlays?.depth?.() || 0, steps: BACK_STUCK_MAX - Math.max(left, 0) });
          replace(target());
        }, BACK_VERIFY_MS),
      };
    };
    step();
  }

  /** 统一返回一步（页面内返回按钮调用）：优先退栈，不往前追加重复历史 */
  function back(fallbackHash) {
    if (cursor < 0) initTimeline(location.hash);
    // 先让浮层自己关
    if ((window.piOverlays?.depth?.() || 0) > 0) {
      clearPendingBack();
      try { history.back(); } catch { /* 忽略 */ }
      return;
    }
    // 时间线与地址失配：先按地址对齐，否则下面的判断全建立在过期数据上，返回键会静默失效
    alignToLocation();
    const cur = currentNode();
    if (!cur) return;
    // 主应用主页：已在最顶层主页，不再往外退
    if (cur.space === "main" && cur.isHome && cursor <= 0) return;

    if (cursor > 0) {
      stepBack(fallbackHash);
      return;
    }
    // cursor === 0 但不在主应用主页（例如冷启动直达某个二级页或小程序）
    if (cur.space === "miniapp") {
      if (!classify(cur.hash).isHome) {
        miniAppHome();
      } else {
        leaveMiniApp();
      }
      return;
    }
    replace(fallbackHash || MAIN_HOME);
  }

  /** 回到栈内最近的 targetHash（逐层退到它，来回切换不增长历史）；栈内没有就就地替换当前页。 */
  function backTo(targetHash) {
    if (cursor < 0) initTimeline(location.hash);
    const target = classify(targetHash).hash;
    for (let i = cursor - 1; i >= 0; i--) {
      if (timeline[i]?.hash === target) { goToIndex(i, "to-index"); return; }
    }
    replace(target);
  }

  /* ---------------------- 处理外部 hash 变更（<a href> / location.hash =） ---------------------- */
  /**
   * 由 app.js 的 route() 开头调用：
   * 拦截并非由 piRouter 发起的 hashchange，补齐时间线状态，并在「重新打开已挂起小程序且未指定子页」时
   * 自动恢复到上次离开的页面状态。返回 true 表示已重定向并触发了新的 route()，当前这次可跳过。
   */
  function syncBeforeRoute(rawHash) {
    const handled = syncTimelineBeforeRoute(rawHash);
    markSynced();
    return handled;
  }

  function syncTimelineBeforeRoute(rawHash) {
    const hash = normalizeHash(rawHash);
    if (cursor < 0) {
      initTimeline(hash);
      return false;
    }
    const cur = currentNode();
    const stateNav = readStateNav(history.state);

    if (pendingTraversal) {
      // 程序化回退还在路上（补跳中）：中间落到的栈内页面不渲染，落到目标页那一下由 popstate 统一渲染
      if (stateNav && timeline[stateNav.idx] && (stateNav.idx !== pendingTraversal.targetIdx || pendingTraversal.skipTab)) {
        pendingTraversal.skipped = (pendingTraversal.skipped || 0) + 1;
        return true;
      }
      // 回退途中用户又点进了别的页面（浏览器压了一条新条目）：以用户为准，不再把时间线拉回目标页
      if (!stateNav) clearPending();
    }

    // 已经对齐到当前时间线节点（由 piRouter 自己或 popstate 更新好）
    if (stateNav && cur && stateNav.idx === cursor && cur.hash === hash) {
      if (pendingPopRoute && pendingPopRoute.idx === cursor && pendingPopRoute.hash === hash) {
        if (--pendingPopRoute.left <= 0) clearPendingPopRoute();
        syncChrome();
        return true;
      }
      syncChrome();
      return false;
    }
    clearPendingPopRoute();
    // 当前条目被 location.replace 就地改写（例如旧路由别名重定向 #/settings/navmode → #/settings/reply）：
    // 原地更新当前节点，不额外压一条历史。
    if (stateNav && cur && stateNav.idx === cursor && cur.hash !== hash) {
      const replaced = classify(hash);
      const entryIdx = replaced.space === "miniapp" && cur.space === "miniapp" && cur.miniAppId === replaced.id ? cur.entryIdx : cur.entryIdx;
      const nextNode = makeNode(cursor, replaced, { iframeDepth: 0, entryIdx, viaTab: cur.viaTab });
      timeline[cursor] = nextNode;
      if (replaced.space === "miniapp") {
        const session = getOrCreateSession(replaced.id, replaced.kind, replaced.homeHash);
        if (session.stack.length) session.stack[session.stack.length - 1] = replaced.hash;
        else session.stack = [replaced.hash];
      }
      try { history.replaceState(cloneBaseState({ piNav: nextNode }), "", replaced.hash); } catch { /* 忽略 */ }
      syncChrome();
      return false;
    }
    // 浏览器执行了前进/后退，但 hashchange 先于 popstate 到达：交给下面的对齐逻辑
    if (stateNav && timeline[stateNav.idx] && timeline[stateNav.idx].hash === hash) {
      cursor = stateNav.idx;
      syncChrome();
      return false;
    }

    // 当前条目被页面自己 replaceState 改写、顺手把记号抹掉了（没有新压条目）：原地更新当前节点。
    // 当成新页面压进时间线的话，时间线会比真实历史多出一截，之后按下标回退就会退过头。
    if (!stateNav && cur && syncedNavIndex >= 0 && navIndexNow() === syncedNavIndex) {
      const replaced = classify(hash);
      if (replaced.hash !== cur.hash) {
        const nextNode = makeNode(cursor, replaced, { iframeDepth: 0, entryIdx: cur.entryIdx, viaTab: cur.viaTab });
        timeline[cursor] = nextNode;
        if (replaced.space === "miniapp") {
          const session = getOrCreateSession(replaced.id, replaced.kind, replaced.homeHash);
          if (session.stack.length) session.stack[session.stack.length - 1] = replaced.hash;
          else session.stack = [replaced.hash];
        }
      }
      try { history.replaceState(cloneBaseState({ piNav: timeline[cursor] }), "", replaced.hash); } catch { /* 忽略 */ }
      syncChrome();
      return false;
    }

    // 外部直接改了 location.hash 或点了 <a href="#/...">（浏览器刚压了一条无 piNav 的历史）
    const target = classify(hash);

    // 如果是从主应用或另一个小程序点进了一个已挂起的小程序主页（未指定子页）：自动恢复上次离开状态！
    if (
      target.space === "miniapp" &&
      target.isHome &&
      (!cur || cur.miniAppId !== target.id)
    ) {
      const existing = miniApps.get(target.id);
      if (existing && existing.alive && existing.suspended) {
        const callerIdx = cursor;
        const callerHash = cur ? cur.hash : MAIN_HOME;
        existing.entryIdx = callerIdx;
        existing.entryHash = callerHash;
        existing.suspended = false;

        if (existing.kind === "iframe") {
          const depth = Math.max(0, existing.iframeDepth || 0);
          // 浏览器已经为当前 hash 压了一条记录：先把它标成 depth=0，再补剩余层
          pushNode(classify(existing.homeHash), { iframeDepth: 0, entryIdx: callerIdx, pushHistory: false });
          for (let d = 1; d <= depth; d++) {
            pushNode(classify(existing.homeHash), { iframeDepth: d, entryIdx: callerIdx, pushHistory: true });
          }
          syncChrome();
          return false;
        }
        const stack = existing.stack.length ? existing.stack.slice() : [existing.homeHash];
        existing.stack = stack;
        if (stack.length > 1 || stack[0] !== hash) {
          pushNode(classify(stack[0]), { iframeDepth: 0, entryIdx: callerIdx, pushHistory: false });
          for (let i = 1; i < stack.length; i++) {
            pushNode(classify(stack[i]), { iframeDepth: 0, entryIdx: callerIdx, pushHistory: true });
          }
          syncChrome();
          if (existing.scrollTop > 0) {
            const y = existing.scrollTop;
            requestAnimationFrame(() => window.scrollTo(0, y));
          }
          triggerRoute();
          return true;
        }
      }
    }

    // 常规外部导航：挂起旧小程序（若跨出）并记录新节点
    if (cur && cur.space === "miniapp" && (target.space !== "miniapp" || target.id !== cur.miniAppId)) {
      suspendCurrentIfMiniApp();
    }

    const sameMini = cur && cur.space === "miniapp" && target.space === "miniapp" && cur.miniAppId === target.id;
    const entryIdx = target.space === "miniapp" ? (sameMini ? cur.entryIdx : cursor) : -1;
    const callerHash = cur ? cur.hash : MAIN_HOME;

    pushNode(target, { iframeDepth: 0, entryIdx, pushHistory: false });

    if (target.space === "miniapp") {
      const session = getOrCreateSession(target.id, target.kind, target.homeHash);
      if (sameMini) {
        if (session.stack[session.stack.length - 1] !== target.hash) session.stack.push(target.hash);
      } else {
        session.entryIdx = entryIdx;
        session.entryHash = callerHash;
        session.suspended = false;
        session.alive = true;
        session.iframeDepth = 0;
        session.stack = [target.hash];
      }
    }

    syncChrome();
    return false;
  }

  /* ---------------------- 系统返回（popstate） ---------------------- */
  window.addEventListener("popstate", (ev) => {
    // 没有 piNav 的条目是浏览器刚为 <a href> / location.hash 压的新条目（部分浏览器此时也会派发 popstate）：
    // 那是向前进入，交给 syncBeforeRoute 记节点。
    const rawNav = ev.state && typeof ev.state === "object" ? ev.state.piNav : null;
    if (!rawNav || typeof rawNav !== "object") { lastMove = "push"; return; }
    lastMove = "pop";
    if (cursor < 0) return; // 时间线还没建：第一次 route() 会按当前条目恢复 / 新建
    markSynced();
    const stateNav = readStateNav(ev.state);

    // 回退已经落地，立即取消补退。快速再进同一个详情时，地址和下标都可能与起点相同。
    if (stateNav && stateNav.idx !== cursor) clearPendingBack();

    // 1. 若有正在进行的程序化回退（离开小程序 / 回到小程序主页 / 回退内部层 / 整段退出）
    if (pendingTraversal) {
      const p = pendingTraversal;
      if (stateNav && stateNav.idx === p.targetIdx) {
        // 页签层与主页共用路由下标。「首页」要落到页签切换前的原条目，
        // 否则下一次返回详情时，tab-history 会把旧页签重新选中。
        if (p.kind === "home" && navigationHooks(stateNav.miniAppId)?.resetHome && ev.state?.piTabLayer?.base && !p.skipTab) {
          p.skipTab = true;
          p.hops++;
          armTraversalTimeout();
          try { history.back(); } catch { /* 由回退超时兜底 */ }
          return;
        }
        clearPending();
        const prev = currentNode();
        cursor = stateNav.idx;
        const landed = currentNode();
        if (p.onDone) p.onDone();
        syncChrome();
        // 离开小程序 / 回到 SPA 主页时渲染落地页；iframe 内部退层不重绘宿主
        if (p.kind !== "internal" && (!prev || prev.hash !== landed?.hash || prev.kind === "iframe")) {
          // 每一跳最多欠一个 hashchange；途中已经到了的（被 syncBeforeRoute 跳过的）不再算
          triggerRouteAfterPop(prev?.hash, landed?.hash, (p.hops || 0) + 1 - (p.skipped || 0));
        }
        return;
      }
      // 落点偏了：中间夹着时间线不知道的同址条目（页内 tab 层、待办日历层），一次 history.go 数不准。
      // 还在栈里就按差值补跳，直到落在目标页；补不动的交给兜底定时器就地落地。
      if (stateNav && timeline[stateNav.idx] && p.hops < TRAVERSE_HOPS_MAX) {
        p.hops++;
        armTraversalTimeout();
        try { history.go(p.targetIdx - stateNav.idx); } catch { /* 交给兜底定时器 */ }
      }
      return;
    }

    // 2. 不认识的条目（别的世代 / 时间线里已经没有）：以它为新的根，不当成新打开的页面
    if (!stateNav || !timeline[stateNav.idx]) {
      const hash = normalizeHash(location.hash);
      const prev = currentNode();
      const sameHash = !!prev && prev.hash === hash;
      rerootAt(hash);
      // 地址没变 = 这一下在用户看来什么都没发生：是「退」过来的就再退一步（到头了浏览器自己不动）
      if (sameHash) { if (traversedBack()) { try { history.back(); } catch { /* 忽略 */ } } return; }
      triggerRouteAfterPop(prev?.hash, hash);
      return;
    }

    // 3. 浮层 / 页内层历史回退（piNav.idx 没变，仅层标记变了）：交给 overlay-history.js / tab-history.js 处理
    if (stateNav.idx === cursor) return;

    const prev = currentNode();
    const nextIdx = stateNav.idx;
    cursor = nextIdx;
    const next = timeline[cursor];

    // 3. 在同一个独立 iframe 小程序内部系统返回：通知 iframe 关闭顶层页面/弹层
    if (prev && prev.kind === "iframe" && next.kind === "iframe" && prev.miniAppId === next.miniAppId) {
      const session = miniApps.get(next.miniAppId);
      if (session) session.iframeDepth = next.iframeDepth || 0;
      const entry = iframePool.get(next.miniAppId);
      try {
        entry?.frame?.contentWindow?.postMessage(
          { type: "pi-miniapp-pop", targetDepth: next.iframeDepth || 0 },
          location.origin
        );
      } catch { /* 忽略 */ }
      syncChrome();
      return;
    }

    // 4. 在同一个 SPA 小程序内部系统返回：同步裁掉小程序内部路径栈
    if (prev && prev.space === "miniapp" && next.space === "miniapp" && prev.miniAppId === next.miniAppId) {
      const session = miniApps.get(next.miniAppId);
      if (session) {
        const firstIdx = next.entryIdx >= 0 ? next.entryIdx + 1 : 0;
        session.stack = timeline.slice(firstIdx, cursor + 1).map((n) => n.hash);
        if (!session.stack.length) session.stack = [next.hash];
      }
      syncChrome();
      triggerRouteAfterPop(prev?.hash, next?.hash);
      return;
    }

    // 5. 跨出小程序（方案 B：在小程序主页再按系统返回 → 挂起离开，退回发起入口！）
    if (prev && prev.space === "miniapp" && (next.space !== "miniapp" || next.miniAppId !== prev.miniAppId)) {
      const prevSession = miniApps.get(prev.miniAppId);
      if (prevSession) {
        prevSession.suspended = true;
        prevSession.alive = true;
        if (prev.kind === "iframe") {
          prevSession.iframeDepth = prev.iframeDepth || 0;
          hideAllIframes();
        }
      }
    }

    // 6. 落入某个小程序（例如浏览器前进回到小程序；重载后退回小程序页时会话要按时间线补出来）
    if (next.space === "miniapp") {
      ensureSessionForCurrent();
      const nextSession = miniApps.get(next.miniAppId);
      if (nextSession) nextSession.suspended = false;
    }

    syncChrome();
    triggerRouteAfterPop(prev?.hash, next?.hash);
  }, true);

  /* ---------------------- 独立 iframe 小程序消息协议 ---------------------- */
  window.addEventListener("message", (ev) => {
    if (ev.origin !== location.origin || !ev.data || typeof ev.data !== "object") return;
    const entry = activeIframeEntry();
    if (!entry || ev.source !== entry.frame.contentWindow) return;

    const msg = ev.data;
    const cur = currentNode();
    if (!cur || cur.kind !== "iframe") return;
    const session = miniApps.get(cur.miniAppId);

    if (msg.type === "pi-miniapp-leave" || msg.type === "pi-artifact-exit") {
      leaveMiniApp();
      return;
    }
    if (msg.type === "pi-miniapp-home-click") {
      miniAppHome();
      return;
    }
    if (msg.type === "pi-miniapp-layers" && Number.isInteger(msg.depth) && msg.depth >= 0) {
      const want = msg.depth;
      const have = cur.iframeDepth || 0;
      if (want === have) return;
      if (session) session.iframeDepth = want;
      if (want > have) {
        for (let d = have + 1; d <= want; d++) {
          pushNode(classify(cur.hash), { iframeDepth: d, entryIdx: cur.entryIdx, pushHistory: true });
        }
        syncChrome();
      } else {
        // 小程序内部按钮关掉了子页/弹层：把多余的宿主历史条退掉
        const targetIdx = Math.max((cur.entryIdx >= 0 ? cur.entryIdx + 1 : 0), cursor - (have - want));
        goToIndex(targetIdx, "internal");
      }
      return;
    }
    if (msg.type === "pi-artifact-ready" && msg.exit) {
      entry.section.classList.add("has-game-exit");
      // 告知 iframe 宿主支持统一路径栈与保活离开协议
      try {
        entry.frame.contentWindow.postMessage({ type: "pi-host-miniapp-ready" }, location.origin);
      } catch { /* 忽略 */ }
    }
  });

  /* ---------------------- 兼容拦截页内返回链接 ---------------------- */
  // 统一把「返回」类 <a> 链接转为退栈，避免往前 push 制造系统返回死循环
  document.addEventListener("click", (ev) => {
    if (ev.defaultPrevented) return;
    const a = ev.target instanceof Element ? ev.target.closest("a.settings-back, a.stats-back, a.rt-origin, a[data-router-back], a[data-router-exit]") : null;
    if (!a || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const href = a.getAttribute("href") || "";
    if (!href.startsWith("#/")) return;
    // 「关闭」这一整段（data-router-exit="#/settings"）：退栈回到进入这一段之前的页面，href 只是没有来路时的落点
    const section = a.getAttribute("data-router-exit");
    if (section) {
      ev.preventDefault();
      exitSection(section, href);
      return;
    }
    // 如果目标正好是上一跳（或者本身是返回按钮），走退栈
    const cur = currentNode();
    const prev = cursor > 0 ? timeline[cursor - 1] : null;
    if (a.matches("a.settings-back, a.stats-back, a[data-router-back]") || (prev && prev.hash === href)) {
      ev.preventDefault();
      back(href);
    }
  });

  /** 查询某个小程序是否处于后台挂起保活状态（供产物页角标等使用） */
  function isSuspended(id) {
    const s = miniApps.get(id);
    return !!(s && s.alive && s.suspended);
  }

  /** 主动关闭并销毁某个小程序（供未来后台清理或测试使用） */
  function killMiniApp(id) {
    miniApps.delete(id);
    const entry = iframePool.get(id);
    if (entry) {
      if (!entry.section.hidden) releaseRailBackground?.();
      entry.section.remove();
      iframePool.delete(id);
    }
  }

  phoneMedia?.addEventListener?.("change", syncMiniOrb);
  phoneMedia?.addEventListener?.("change", syncRailBackground);
  window.addEventListener("pagehide", persistNow);

  window.piRouter = {
    MAIN_HOME,
    BUILTIN_MINIAPPS,
    classify,
    pageContext,
    isMiniAppHash,
    openMiniApp,
    navigate,
    replace,
    resetBack,
    back,
    backTo,
    exitSection,
    /** 最近一次换页的方向："push" 向前进入 / "pop" 历史回退。记来路（设置 / 统计的返回目标）只认向前进入。 */
    lastMove: () => lastMove,
    /** 程序化回退还没落地：中间经过的条目别的历史模块不要处理。 */
    traversing: () => !!pendingTraversal,
    leaveMiniApp,
    miniAppHome,
    miniAppCapsule,
    syncBeforeRoute,
    syncChrome,
    activateIframe,
    hideAllIframes,
    isSuspended,
    killMiniApp,
    current: () => {
      const n = currentNode();
      return n ? { ...n } : null;
    },
    stack: () => timeline.slice(0, cursor + 1).map((n) => ({ ...n })),
    session: (id) => {
      const s = miniApps.get(id);
      return s ? { ...s, stack: s.stack.slice() } : null;
    },
  };
})();
