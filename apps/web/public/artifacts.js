/* V3.9 产物：平台里"可以直接玩"的东西（目前是「小游戏」分类）。
 *
 * 加载：点开就用 iframe 装进控制台，小游戏自己注册 Service Worker，
 *       第一次打开后缓存到本机，断网也能玩。
 * 更新：沿用顶栏那套前端更新策略——服务端给出版本号（运行时文件的内容哈希），
 *       页面把它和上次玩过的版本比对，不一致就在右上角冒出「游戏更新」，
 *       点了才更新，不会打断正在进行的操作。
 */
(() => {
  const CACHE_PREFIX = "pi-artifact-seen:";
  const FILTER_KEY = "pi-artifact-mine-filter";
  const RECENT_KEY = "pi-artifact-recent:v1";
  const VIEW_KEY = "pi-artifact-view:v1";
  const POLL_MS = 300000;
  const CHECK_MIN_MS = 30000;

  const STATE = { tab: "", mineFilter: null, panelOpen: false, catalog: null, collections: null, loading: false, error: "", applying: false, pending: null, dismissed: null, lastCheck: 0, entered: false };
  const LIBRARY = { query: "", sort: "updated", view: "cards" };
  try { if (localStorage.getItem(VIEW_KEY) === "list") LIBRARY.view = "list"; } catch { /* 隐私模式仍可切换 */ }

  // 只保存引用和打开时间；名称、权限和可用性每次从当前目录重新解析。
  function recentVisits() {
    try {
      const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
      return Array.isArray(raw) ? raw.filter((r) => r && ["app", "game", "collection", "eval"].includes(r.kind) && typeof r.id === "string" && r.id && Number.isFinite(r.at) && r.at > 0 && r.at <= 8640000000000000).slice(0, 12) : [];
    } catch { return []; }
  }
  function noteRecent(kind, id) {
    const recent = recentVisits();
    if (recent[0]?.kind === kind && recent[0]?.id === id && Date.now() - recent[0].at < 1000) return;
    try { localStorage.setItem(RECENT_KEY, JSON.stringify([{ kind, id, at: Date.now() }, ...recent.filter((r) => r.kind !== kind || r.id !== id)].slice(0, 12))); } catch { /* 存储不可用不阻挡打开 */ }
    syncRecent();
  }
  function syncRecent() { const old = document.querySelector(".artifact-recent"); if (old) old.replaceWith(renderRecent()); }
  const matchesSearch = (...parts) => !LIBRARY.query.trim() || parts.filter(Boolean).join(" ").toLocaleLowerCase().includes(LIBRARY.query.trim().toLocaleLowerCase());
  function orderItems(list, kind, title = (item) => item.title || item.name || "") {
    const recent = recentVisits();
    const opened = (item) => recent.find((r) => r.kind === kind && r.id === item.id)?.at || 0;
    return [...list].sort((a, b) => LIBRARY.sort === "name" ? title(a).localeCompare(title(b), "zh-CN")
      : LIBRARY.sort === "opened" ? opened(b) - opened(a)
        : (Date.parse(b.updatedAt || b.createdAt) || 0) - (Date.parse(a.updatedAt || a.createdAt) || 0));
  }
  function openApp(app) {
    noteRecent("app", app.id);
    if (window.piRouter?.openMiniApp && window.piRouter.BUILTIN_MINIAPPS?.has(app.id)) {
      window.piRouter.openMiniApp(app.id);
      return;
    }
    location.hash = "#/" + app.id;
  }
  function resolveRecent(visit) {
    if (visit.kind === "app") {
      const app = window.piNav?.apps().find((item) => item.id === visit.id);
      return app && { kind: "app", id: app.id, title: app.name, label: "小程序", svgIcon: app.icon || null, open: () => openApp(app) };
    }
    if (visit.kind === "game") {
      const game = findItem(visit.id);
      return game && { kind: "game", id: game.id, category: game.category, title: game.name, label: catalogCategoryName(game.category) || "小程序", emoji: game.emoji, open: () => enterGame(game) };
    }
    if (visit.kind === "collection") {
      const item = collectionItems().find((item) => item.id === visit.id);
      return item && { kind: "collection", id: item.id, title: item.title, label: window.piArtifactCollect?.kindLabel?.(item.kind) || "产物", fileKind: item.kind === "image" || item.kind === "video" ? item.kind : "document", thumb: item.kind === "image" ? window.piArtifactCollect?.itemUrl?.(item, "thumb") : "", open: () => openCollectionItem(item, collectionItems()) };
    }
    const suites = window.piEvalArtifacts?.state().data?.suites || [];
    for (const suite of suites) {
      const testCase = suite.cases.find((item) => `${suite.id}/${item.id}` === visit.id);
      if (testCase) return { kind: "eval", id: visit.id, title: testCase.title, label: "评测", fileKind: "eval", open: () => { location.hash = "#/artifacts/evals/" + suite.id + "/" + testCase.id; } };
    }
    return null;
  }
  /* 最近打开里的文件类条目也用图标：图片用缩略图，文档 / 视频 / 评测用线条图标 + 类型底色 */
  const FILE_GLYPHS = {
    document: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="m20.5 16-4.5-4.5L6 19.5"/></svg>',
    video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="m10.5 9.5 4 2.5-4 2.5z"/></svg>',
    eval: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M8.5 16v-3M12 16V8M15.5 16v-5"/></svg>',
  };
  function makeAppGlyph(spec) {
    const box = h("span", { class: "artifact-icon-box", "aria-hidden": "true" });
    if (spec.fileKind) {
      box.dataset.fileHue = spec.fileKind;
      box.innerHTML = FILE_GLYPHS[spec.fileKind] || FILE_GLYPHS.document;
      if (spec.thumb) {
        const art = h("img", { src: spec.thumb, alt: "", draggable: "false", loading: "lazy", decoding: "async" });
        art.addEventListener("load", () => box.classList.add("has-art"));
        art.addEventListener("error", () => art.remove());
        box.append(art);
      }
      return box;
    }
    if (spec.kind === "app") {
      box.dataset.appHue = spec.id;
      if (spec.svgIcon) box.append(spec.svgIcon.cloneNode ? spec.svgIcon.cloneNode(true) : spec.svgIcon);
      else box.textContent = (spec.title || "▣").slice(0, 1);
      return box;
    }
    box.dataset.gameHue = spec.id;
    const char = h("span", { class: "artifact-icon-emoji" }, spec.emoji || "▣");
    const art = h("img", { src: `/games/${encodeURIComponent(spec.id)}/icon.svg`, alt: "", draggable: "false" });
    art.addEventListener("load", () => box.classList.add("has-art"));
    art.addEventListener("error", () => art.remove());
    box.append(char, art);
    return box;
  }
  function renderRecent() {
    const entries = recentVisits().map((r) => ({ ...r, item: resolveRecent(r) })).filter((r) => r.item).slice(0, 5);
    const when = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
    return h("section", { class: "artifact-recent", "aria-label": "最近打开", hidden: entries.length ? null : "" },
      h("h2", { class: "artifact-recent-head" }, "最近打开"),
      entries.length
        ? h("div", { class: "artifact-recent-icons" }, entries.map(({ item, at }) => {
          const miniId = item.kind === "app" ? item.id : item.kind === "game" ? `artifact:${item.category}/${item.id}` : "";
          const alive = !!miniId && !!window.piRouter?.isSuspended?.(miniId);
          const meta = item.fileKind ? `${item.label} · ${when.format(at)}` : "";
          return h("button", { type: "button", class: "artifact-icon-tile artifact-icon-tile--compact", title: meta ? `${item.title}\n${meta}` : item.title, "aria-label": "打开 " + item.title + (meta ? "（" + meta + "）" : ""), onclick: item.open },
            h("span", { class: "artifact-icon-wrap" }, makeAppGlyph(item), alive ? h("span", { class: "artifact-icon-dot is-alive", title: "后台保活中", "aria-hidden": "true" }) : null),
            h("span", { class: "artifact-icon-label" }, item.title));
        }))
        : null);
  }

  /* 搜索 / 排序变化：只换段里的内容，不重建搜索框（整页重绘会让输入丢焦点和光标）。 */
  function refreshLibrary() {
    const groups = document.querySelector(".artifact-groups"), panel = document.querySelector("[data-category-panel]");
    if (groups && groups.isConnected) {
      const cats = categories(), nav = document.querySelector(".artifact-group-nav"), next = renderGroupNav(cats);
      groups.replaceChildren(...renderGroups(cats));
      if (nav && next) nav.replaceWith(next);
      else if (nav) nav.remove();
      else if (next) groups.before(next);
      return;
    }
    const current = activeCategory(categories());
    if (panel && panel.isConnected && current) { panel.replaceChildren(...[categoryBody(current)].flat().filter(Boolean)); return; }
    repaint();
  }
  function categoryHasFiles(category) {
    if (!category) return false;
    if (category.kind === "eval") return true;
    if (category.kind === "uncategorized") return uncategorizedItems().length > 0;
    if (category.kind === "collection") {
      const api = window.piArtifactCollect;
      return collectionItems().some((item) => api?.matchesCategory(item, category.primaryId));
    }
    return false;
  }
  /* 正在播放的游戏播放层。iframe 一旦从文档里摘下再装回就会重新加载（游戏回到首页、对战画面丢失），
   * 所以同一次播放（同一个 src、播放层还在页面上）一律复用同一个节点，后台刷新也不重绘它。 */
  let livePlayer = null;
  const playerShown = () => !!(livePlayer && livePlayer.section.isConnected && typeof ui !== "undefined" && ui.view === "artifacts" && ui.artifactGame);
  /* 后台刷新（焦点回来 / 切后台回来 / 定时）只更新数据；播放页已经在显示时不重绘 */
  /* 分类面板里按住 / 拖动抓手时也不整页重绘（面板被换掉会打断拖动）；放手后下一次数据变化再补 */
  const panelBusy = () => !!document.querySelector(".artifact-category-directory.pressing, .artifact-category-directory.dragging");
  const repaint = () => { if (typeof ui !== "undefined" && ui.view === "artifacts" && !playerShown() && !panelBusy()) renderMain(); };

  const seenKey = (id) => CACHE_PREFIX + id;
  function seenVersion(id) { try { return localStorage.getItem(seenKey(id)); } catch { return null; } }
  function markSeen(id, version) { try { localStorage.setItem(seenKey(id), version); } catch { /* 隐私模式下忽略 */ } }

  /* 分类不再是导航条：首页把所有分类铺成一段段，「全部 N」才进单分类页。聚焦只记在内存里，
   * 刷新 / 重新进产物库都先看到首页，不会停在上次点开的那个分类。 */
  function focusCategory(id) {
    STATE.tab = id || "";
    STATE.panelOpen = false;
    repaint();
    requestAnimationFrame(() => {
      const scroller = document.querySelector("main.main");
      if (scroller) scroller.scrollTop = 0;
      window.scrollTo({ top: 0, behavior: "auto" });
    });
  }
  /* 进入产物区（从别的页面切回来）就按需刷一次目录：新上线的分类（比如当天新加的「阅读」）
   * 不用等 5 分钟轮询、也不用退出重进。同一视图内的重绘不重复拉（force 还受 CHECK_MIN_MS 去重）。 */
  const libraryRoute = () => /^#\/artifacts(?:$|[/?])/.test(location.hash);
  function noteRoute() { if (!libraryRoute()) STATE.entered = false; }
  function syncEnterRefresh() {
    if (STATE.entered) return;
    STATE.entered = true;
    if (STATE.catalog) void loadArtifacts({ force: true });
  }

  /* 当前聚焦的分类：首页（全部段铺开）为 null；分类被下线 / 重命名时也回到首页，不留空白 */
  function activeCategory(list) {
    return STATE.tab ? list.find((category) => category.id === STATE.tab) || null : null;
  }

  const catalogCategories = () => (STATE.catalog && STATE.catalog.categories) || [];
  const catalogCategoryName = (id) => catalogCategories().find((category) => category.id === id)?.name || "";
  const items = () => (STATE.catalog && STATE.catalog.items) || [];
  const findItem = (id) => items().find((item) => item.id === id) || null;
  const collections = () => STATE.collections || window.piArtifactCollect?.state?.() || { schema: 1, categories: [], items: [] };
  const collectionItems = () => collections().items || [];
  /* 用户分类直接与小游戏、评测并列；图片 / 视频 / 文档始终可见。 */
  const collectionCategories = () => (collections().categories || []).filter((c) => !c.parentId).map((c) => ({ ...c, kind: "collection", primaryId: c.id }));
  /* 没有「全部」页签：一级分类各自一页；还没打分类的产物放在最后的「未分类」页签（有才出现），不会丢。 */
  const uncategorizedItems = () => collectionItems().filter((item) => !(item.categoryIds || []).length);
  /* 「应用」放在最前：待办 / 通讯录 / 股票 / AI浏览器等内置应用也是产物；在这里（和小游戏卡片上）置顶，置顶的常驻导航的产物区。
   * category 为 "apps" 的工具型产物（股票持仓）也住在这一页，跟内置应用同一张网格，不再单独成组。 */
  const APPS_CATEGORY = { id: "apps", name: "应用", kind: "apps" };
  const categories = () => [APPS_CATEGORY, ...(collections().catalogRefsSeen ? [] : ((STATE.catalog && STATE.catalog.categories) || [])), ...collectionCategories(), ...(uncategorizedItems().length ? [{ id: "uncategorized", name: "未分类", kind: "uncategorized" }] : [])];
  function catalogRefs(category, secondary = "") {
    if (category.kind === "uncategorized") return [];
    const tree = collections().categories || [];
    return tree.filter((c) => (secondary ? c.id === secondary : c.id === category.id || c.parentId === category.id)).flatMap((c) => c.catalogRefs || []);
  }
  const SECONDARIES = new Map();
  function secondaryRail(category, entries, onSelect) {
    const selected = SECONDARIES.get(category.id) || "";
    return h("div", { class: "artifact-secondary-row pm-filter-line", role: "group", "aria-label": "二级分类", "data-seg-key": "artifact-secondary:" + category.id },
      h("span", { class: "pm-filter-label" }, "二级"),
      [ { id: "", name: "全部" }, ...entries ].map((entry) => h("button", {
        type: "button", class: "artifact-filter-chip" + (selected === entry.id ? " active" : ""),
        "aria-pressed": String(selected === entry.id), onclick: () => { SECONDARIES.set(category.id, entry.id); onSelect(); },
      }, entry.name, entry.count != null ? h("span", { class: "pm-chip-count" }, String(entry.count)) : null)));
  }

  /** 当前一级分类的二级行：和页签条放在同一个固顶块里（记忆页的两行筛选也是整块一起），滚动时内容不会从它们中间穿过去。 */
  function subRail(category) {
    if (!category || category.kind === "apps" || category.kind === "eval" || category.kind === "uncategorized") return null;
    if (category.kind === "collection") {
      const api = window.piArtifactCollect;
      const children = (collections().categories || []).filter((c) => c.parentId && c.parentId === category.primaryId);
      if (SECONDARIES.get(category.id) && !children.some((c) => c.id === SECONDARIES.get(category.id))) SECONDARIES.delete(category.id);
      if (!children.length) return null;
      const scoped = collectionItems().filter((item) => api?.matchesCategory(item, category.primaryId));
      return secondaryRail(category, children.map((c) => ({ ...c, count: scoped.filter((item) => api?.matchesCategory(item, c.id)).length + (c.catalogRefs || []).length })), repaint);
    }
    return secondaryRail(category, items().filter((item) => item.category === category.id).map((item) => ({ id: item.id, name: item.name })), repaint);
  }

  async function loadArtifacts({ force = false } = {}) {
    // app.js 未执行时全局 ui 不存在：直接记录并返回，不能让未捕获的 rejection 掩盖
    // 真正的资源错误（诊断 f0f4421f56e9e4618）。重试由页面刷新触发。
    if (typeof ui === "undefined") { STATE.loading = false; STATE.error = "页面未完整加载，请刷新重试"; return; }
    if (ui.view !== "artifacts" || document.visibilityState === "hidden" || STATE.loading) return;
    if (STATE.catalog && !force) return;
    if (force && Date.now() - STATE.lastCheck < CHECK_MIN_MS) return;
    STATE.loading = true; STATE.error = "";
    repaint();
    try {
      const [catalog, collections] = await Promise.all([
        api("/api/artifacts"),
        window.piArtifactCollect ? window.piArtifactCollect.load({ force }).catch(() => STATE.collections) : Promise.resolve(STATE.collections),
      ]);
      STATE.catalog = catalog;
      // 分类脚本可能比目录接口晚一步就绪：再取一次，别让用户分类等到下次轮询才出现。
      STATE.collections = collections || STATE.collections || (window.piArtifactCollect ? await window.piArtifactCollect.load().catch(() => null) : null);
      STATE.lastCheck = Date.now();
    }
    catch (error) { STATE.error = error?.message || "加载失败"; }
    finally {
      STATE.loading = false;
      repaint();
      syncTrigger();
    }
  }

  /* 本地玩过、但服务端版本已经变了的产物 */
  function outdated() {
    return items().filter((item) => { const local = seenVersion(item.id); return !!local && local !== item.version; });
  }

  /* ------------------------------ 顶栏更新提示 ------------------------------ */
  const make = (tag, text, cls) => { const el = document.createElement(tag); if (text) el.textContent = text; if (cls) el.className = cls; return el; };
  const button = (text, cls) => { const el = make("button", text, cls); el.type = "button"; return el; };

  const trigger = button("游戏更新", "btn small pwa-update-trigger artifact-update-trigger");
  trigger.hidden = true;
  trigger.setAttribute("aria-label", "小游戏有新版本，查看更新");
  trigger.setAttribute("popovertarget", "artifact-update-panel");
  const panel = make("aside", "", "pwa-update-panel");
  panel.id = "artifact-update-panel";
  panel.setAttribute("popover", "auto");
  panel.setAttribute("aria-label", "小游戏更新");
  const heading = make("strong", "小游戏更新");
  const status = make("p", "", "");
  status.setAttribute("role", "status");
  const confirmUpdate = button("立即更新", "btn primary");
  const later = button("稍后", "btn");
  const actions = make("div", "", "pwa-update-actions");
  actions.append(confirmUpdate, later);
  panel.append(heading, status, actions);
  const closePanel = () => { panel.hidePopover?.(); if (!panel.showPopover) panel.hidden = true; };

  function toast(text, options) {
    window.piToast(text, { scene: "action", ...options });
  }

  function syncTrigger() {
    const list = outdated();
    const candidate = STATE.pending || list.find((item) => item.id !== STATE.dismissed) || null;
    trigger.hidden = !STATE.applying && !candidate;
    heading.textContent = candidate ? "小游戏更新 · " + candidate.name : "小游戏更新";
    status.textContent = STATE.applying
      ? "正在把新版本缓存到本机…"
      : candidate
        ? "服务端有新版本（" + candidate.version + "）。更新后本机缓存换成新版，断网时也能玩到新内容。"
        : "";
    confirmUpdate.textContent = STATE.applying ? "正在更新…" : "立即更新";
    confirmUpdate.disabled = STATE.applying || !candidate;
    later.hidden = STATE.applying;
    return { candidate, list };
  }

  const artifactScope = (item) => new URL(item.entry || "/games/" + item.id + "/", location.origin).pathname;

  /**
   * 直接让小游戏自己的 Service Worker 按最新清单重建缓存。
   * 只发 postMessage 给页面是不够的：旧页面的代码可能根本没有「问 SW 要新版本」这一步，
   * 而且浏览器对 sw.js 的更新检查会被节流（最长 24 小时），于是发版后手机一直用旧页面。
   * 守在这里重建成 buff，页面一重载就是新版。
   */
  async function syncArtifactCache(item, timeoutMs = 6000) {
    if (!("serviceWorker" in navigator)) return false;
    let registrations = [];
    try { registrations = await navigator.serviceWorker.getRegistrations(); } catch { return false; }
    const scope = artifactScope(item);
    const reg = registrations.find((r) => { try { return new URL(r.scope).pathname === scope; } catch { return false; } });
    const worker = reg && (reg.active || reg.waiting);
    if (!worker) return false;
    let settled = false;
    const done = new Promise((resolve) => {
      const finish = () => { if (!settled) { settled = true; resolve(true); } };
      const timer = setTimeout(finish, timeoutMs);
      const listener = (event) => {
        if (event.data && event.data.type === "version-synced") { clearTimeout(timer); navigator.serviceWorker.removeEventListener("message", listener); finish(); }
      };
      navigator.serviceWorker.addEventListener("message", listener);
    });
    try { worker.postMessage({ type: "sync-version" }); } catch { return false; }
    return done;
  }

  async function applyUpdate(item) {
    if (!item || STATE.applying) return;
    STATE.applying = true; STATE.pending = item; syncTrigger();
    try {
      // 先让 SW 把缓存换成新版（旧页面没有这个能力也照样生效），再让页面重载。
      const synced = await syncArtifactCache(item);
      const frame = document.querySelector(".artifact-frame");
      frame?.contentWindow?.postMessage({ type: "pi-artifact-update" }, location.origin);
      await new Promise((resolve) => setTimeout(resolve, synced ? 800 : 1500));
      markSeen(item.id, item.version);
      toast(item.name + " 已更新到新版本");
    } catch {
      toast("更新失败，可以稍后重试", { tone: "error" });
    } finally {
      STATE.applying = false; STATE.pending = null; syncTrigger();
      repaint();
    }
  }

  /* ------------------------------ 页面 ------------------------------ */
  function artifactEntry(item) { return item.entry || "/games/" + item.id + "/"; }

  /* 点开小游戏就是全屏：先在这次点击里请求浏览器全屏（iPhone 不支持也没关系，下面的沉浸层照样铺满屏幕），
   * 再切路由渲染沉浸式播放层。退出按钮在游戏自己的顶栏里（postMessage 通知这里）。
   * 「应用」里的产物（股票持仓等，category = "apps"）不是小游戏：它像待办那样是一级页里的普通应用，
   * 不请求全屏、不盖住控制台，页面跟着整体滚动，底栏随滚动收放。 */
  const IMMERSIVE_RE = /^#\/artifacts\/(?!evals\/|apps\/)[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/;
  /** 工具型产物（category "apps"）：住在「应用」里，按普通页面打开 */
  const isInlineArtifact = (item) => item?.category === "apps";
  let wentFullscreen = false;

  function enterGame(item) {
    if (item.id === "position-guard") {
      noteRecent("app", item.id);
      if (window.piRouter?.openMiniApp) window.piRouter.openMiniApp("position-guard");
      else location.hash = "#/position-guard";
      return;
    }
    const targetHash = "#/artifacts/" + item.category + "/" + item.id;
    const miniId = `artifact:${item.category}/${item.id}`;
    if (window.piRouter?.openMiniApp) {
      window.piRouter.openMiniApp(miniId, { targetHash });
      return;
    }
    location.hash = targetHash;
  }

  function exitGame() {
    window.piOrientation?.restorePortrait();
    if (wentFullscreen && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    wentFullscreen = false;
    if (window.piRouter?.leaveMiniApp) {
      window.piRouter.leaveMiniApp();
      return;
    }
    if (/^#\/artifacts\/(?!evals\/)/.test(location.hash)) location.hash = "#/artifacts";
  }

  /* 离开播放页（返回键、点别的导航）时收起沉浸层与全屏 */
  function syncImmersive() {
    const on = IMMERSIVE_RE.test(location.hash);
    document.body.classList.toggle("artifact-immersive", on);
    if (!on && wentFullscreen && document.fullscreenElement) { void document.exitFullscreen().catch(() => {}); wentFullscreen = false; }
  }

  /* 置顶开关：置顶的应用常驻导航「产物区」；没置顶的，最近打开的 1 个会临时出现在产物区末尾。 */
  function pinButton(pinned, name, onToggle) {
    return h("button", { class: "btn small artifact-pin" + (pinned ? " on" : ""), type: "button", "aria-pressed": String(pinned), title: pinned ? "取消置顶（从导航产物区移除）" : "置顶到导航产物区", "aria-label": (pinned ? "取消置顶 " : "置顶 ") + name, onclick: onToggle }, pinned ? "已置顶" : "置顶");
  }
  /* ---------------------- 导航菜单：名称、顺序、隐藏 ----------------------
   * 原来设置里有一页「位置」；现在导航入口的名字、顺序和隐藏都在产物页的这张卡片上：
   * 长按卡片（电脑上右键）打开菜单。卡片上的「置顶」按钮读写的是同一份配置，两处不会打架。
   * 置顶组的顺序决定手机底栏先给谁留位置（底栏最多 5 格），所以上移 / 下移只对已置顶的项有效。 */
  const NAV_HOLD_MS = 500, NAV_HOLD_MOVE_PX = 10;
  let navHoldAt = 0;
  const navApps = () => { try { return window.piNav?.apps?.() || []; } catch { return []; } };
  const navApp = (id) => navApps().find((app) => app.id === id) || null;
  const navMenuState = (spec) => {
    if (spec.kind === "app") {
      const app = navApp(spec.id);
      if (!app) return null;
      return { name: app.name, defaultName: app.defaultName, position: app.position, order: app.order, pinned: app.pinned, hidden: app.hidden, count: navApps().filter((a) => a.position === "main").length };
    }
    const games = (() => { try { return window.piNav?.games?.() || []; } catch { return []; } })();
    const at = games.findIndex((g) => g.id === spec.id);
    return { name: spec.item.name, defaultName: spec.item.name, position: at >= 0 ? "main" : "more", order: at, pinned: at >= 0, hidden: false, count: games.length };
  };
  const navPlaceText = (state) => state.hidden ? "隐藏 · 不在导航里显示"
    : state.pinned ? `置顶 · 产物区第 ${state.order + 1} 个`
      : "不置顶 · 打开后临时出现在产物区";
  function navRenameRow(spec, state, redraw) {
    // 不设 maxlength：粘过来一长串要能看见「最多 12 个字符」的提示，而不是被悄悄截断。
    const input = h("input", { type: "text", value: state.name === state.defaultName ? "" : state.name, placeholder: state.defaultName, "aria-label": "导航里的名称" });
    const error = h("p", { class: "field-error", role: "alert" });
    const save = () => {
      if (!window.piNav?.setAppLabel?.(spec.id, input.value)) { error.textContent = "名称最多 12 个字符，且不能换行"; return; }
      error.textContent = "";
      redraw();
    };
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) { ev.preventDefault(); save(); } });
    return h("div", { class: "artifact-nav-menu__rename" },
      h("label", { class: "artifact-nav-menu__label" }, "导航里的名称"),
      h("div", { class: "artifact-nav-menu__rename-line" }, input,
        h("button", { class: "btn primary", type: "button", onclick: save }, "保存名称"),
        h("button", { class: "btn", type: "button", onclick: () => { input.value = ""; save(); } }, "用默认名")),
      h("p", { class: "muted small" }, `默认名称：${state.defaultName}；最多 12 个字符，留空就是默认名。`),
      error);
  }
  const moveNav = (spec, dir) => spec.kind === "app" ? window.piNav?.moveApp?.(spec.id, dir) : window.piNav?.moveGame?.(spec.id, dir);
  function navMenuRows(spec, state, redraw, close) {
    const rows = [h("p", { class: "artifact-nav-menu__state muted small" }, navPlaceText(state))];
    if (spec.kind === "app") rows.push(navRenameRow(spec, state, redraw));
    if (state.pinned) rows.push(h("div", { class: "artifact-nav-menu__order", role: "group", "aria-label": "调整顺序" },
      h("button", { class: "btn", type: "button", disabled: state.order <= 0, onclick: () => { moveNav(spec, -1); redraw(); } }, "↑ 上移"),
      h("button", { class: "btn", type: "button", disabled: state.order >= state.count - 1, onclick: () => { moveNav(spec, 1); redraw(); } }, "↓ 下移")));
    rows.push(h("button", { class: "btn artifact-nav-menu__action", type: "button", onclick: () => {
      if (spec.kind === "app") window.piNav?.setAppPinned?.(spec.id, !state.pinned);
      else window.piNav?.setGamePinned?.(spec.item, !state.pinned);
      redraw();
    } }, state.pinned ? "取消置顶（从导航移除）" : "置顶到导航"));
    if (spec.kind === "game" && spec.item) {
      if (!spec.item.private) {
        rows.push(h("button", { class: "btn artifact-nav-menu__action", type: "button", onclick: () => { close(); openShareDialog(spec.item); } }, "分享给别人"));
      }
      rows.push(h("a", { class: "btn artifact-nav-menu__action", href: artifactEntry(spec.item), target: "_blank", rel: "noopener", onclick: close }, "新窗口打开"));
    }
    if (spec.kind === "app") rows.push(h("button", { class: "btn artifact-nav-menu__action", type: "button", onclick: () => { window.piNav?.setAppHidden?.(spec.id, !state.hidden); redraw(); } }, state.hidden ? "取消隐藏（放回导航）" : "隐藏（不在导航里显示）"));
    const reset = h("button", { class: "btn artifact-nav-menu__reset", type: "button" }, "恢复默认导航");
    let armed = false;
    reset.addEventListener("click", () => {
      if (!armed) { armed = true; reset.textContent = "再点一次：恢复全部默认"; return; }
      window.piNav?.resetNav?.();
      close();
    });
    rows.push(h("footer", { class: "artifact-nav-menu__foot" }, reset, h("button", { class: "btn", type: "button", onclick: close }, "关闭")));
    return rows;
  }
  /** 长按卡片弹出的导航菜单：名称、顺序、隐藏 / 置顶和恢复默认都在这一处。 */
  function openNavMenu(spec) {
    if (document.querySelector("dialog[open]")) return;   // 长按同时触发浏览器菜单时，只留一份
    const body = h("div", { class: "artifact-nav-menu__body" });
    const dialog = h("dialog", { class: "artifact-nav-menu", "aria-label": "导航设置：" + (spec.kind === "app" ? (navApp(spec.id)?.name || "应用") : spec.item.name), closedby: "any" });
    const close = () => dialog.close();
    dialog.addEventListener("close", () => dialog.remove());
    const redraw = () => {
      const state = navMenuState(spec);
      if (!state) { close(); return; }
      if (!dialog.open) return;
      body.replaceChildren(...navMenuRows(spec, state, redraw, close));
    };
    dialog.append(h("header", { class: "artifact-nav-menu__head" },
      h("div", {}, h("h2", {}, spec.kind === "app" ? (navApp(spec.id)?.name || "应用") : spec.item.name), h("p", { class: "muted small" }, "导航里的名字、位置与顺序（和卡片上的置顶按钮是同一份配置）"))), body);
    document.body.append(dialog);
    dialog.showModal();
    redraw();
  }
  function attachNavHold(card, spec) {
    let press = null;
    const clear = () => { if (press) { clearTimeout(press.timer); press = null; } };
    card.addEventListener("pointerdown", (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      if (ev.target instanceof Element && ev.target.closest("button, a, input, textarea, select")) return;
      clear();
      const current = { x: ev.clientX, y: ev.clientY, timer: 0 };
      current.timer = setTimeout(() => {
        if (press !== current) return;
        clear();
        if (!card.isConnected) return;
        navHoldAt = Date.now();
        try { navigator.vibrate?.(12); } catch { /* 没有振动 API 就算了 */ }
        openNavMenu(spec);
      }, NAV_HOLD_MS);
      press = current;
    });
    card.addEventListener("pointermove", (ev) => {
      if (press && (Math.abs(ev.clientX - press.x) > NAV_HOLD_MOVE_PX || Math.abs(ev.clientY - press.y) > NAV_HOLD_MOVE_PX)) clear();
    });
    card.addEventListener("pointerup", clear);
    card.addEventListener("pointercancel", clear);
    card.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") clear(); });
    // 电脑上右键就是同一个菜单；长按刚弹出来的那一下浏览器菜单也挡掉，免得两层叠在一起。
    card.addEventListener("contextmenu", (ev) => { ev.preventDefault(); openNavMenu(spec); });
    // 键盘也能打开：菜单键或 Shift+F10 是系统里「右键」的标准按键，没有它们键盘用户就改不了导航。
    card.addEventListener("keydown", (ev) => {
      if (ev.key !== "ContextMenu" && !(ev.shiftKey && ev.key === "F10")) return;
      ev.preventDefault();
      openNavMenu(spec);
    });
  }
  // 长按松手后浏览器补的那次 click 不再打开产物（和笔记卡片同一套判断）。
  const afterNavHold = () => Date.now() - navHoldAt < 800;

  function renderAppTile(app) {
    const alive = !!window.piRouter?.isSuspended?.(app.id);
    const tile = h("div", { class: "artifact-icon-tile", "data-app-id": app.id },
      h("button", {
        class: "artifact-icon-tile__btn", type: "button", title: app.title || app.name, "aria-label": "打开 " + app.name,
        onclick: () => { if (!afterNavHold()) openApp(app); },
      },
      h("span", { class: "artifact-icon-wrap" },
        makeAppGlyph({ kind: "app", id: app.id, title: app.name, svgIcon: app.icon || null }),
        alive ? h("span", { class: "artifact-icon-dot is-alive", title: "后台保活中", "aria-hidden": "true" }) : null),
      h("span", { class: "artifact-icon-label" }, app.name)));
    attachNavHold(tile, { kind: "app", id: app.id });
    return tile;
  }

  function appsBody() {
    const nav = window.piNav;
    const apps = orderItems((nav ? nav.apps() : []).filter((app) => matchesSearch(app.name, app.title)), "app");
    /* 类应用（内置小程序 + 全部工具 / 小游戏类小程序）均用紧凑 Icon 宫格展示，一屏直达、控屏效；
     * 置顶、改名、排序、分享等管理操作收在长按 / 右键菜单里。 */
    const tools = orderItems(items().filter((item) => item.category === "apps" && !apps.some((app) => app.id === item.id) && matchesSearch(item.name, item.summary, ...(item.tags || []))), "game");
    const empty = LIBRARY.query ? "没有找到匹配的小程序，试试其他关键词。" : "暂时没有可用的小程序。";
    const tiles = [...apps.map(renderAppTile), ...tools.map(renderCard)];
    return tiles.length
      ? h("div", { class: "artifact-icon-grid artifact-app-grid" }, tiles)
      : h("p", { class: "card muted small", role: "status" }, empty);
  }
  if (window.piNav) window.piNav.onChange(() => repaint());

  /** 所有类应用产物（小游戏 / 工具 / 错题本等）统一使用高屏效 Icon 宫格项；长按或右键打开管理/分享菜单。 */
  function renderCard(item) {
    const local = seenVersion(item.id);
    const stale = !!local && local !== item.version;
    const miniId = `artifact:${item.category}/${item.id}`;
    const alive = !!window.piRouter?.isSuspended?.(miniId);
    const tile = h("div", { class: "artifact-icon-tile", "data-game-id": item.id },
      h("button", {
        class: "artifact-icon-tile__btn", type: "button",
        title: item.summary ? `${item.name} · ${item.summary}` : item.name,
        "aria-label": "打开 " + item.name,
        onclick: () => { if (!afterNavHold()) enterGame(item); },
      },
      h("span", { class: "artifact-icon-wrap" },
        makeAppGlyph({ kind: "game", id: item.id, title: item.name, emoji: item.emoji }),
        stale ? h("span", { class: "artifact-icon-dot is-update", title: "有新版本 " + item.version, "aria-hidden": "true" })
          : alive ? h("span", { class: "artifact-icon-dot is-alive", title: "后台保活中", "aria-hidden": "true" }) : null),
      h("span", { class: "artifact-icon-label" }, item.name)));
    attachNavHold(tile, { kind: "game", id: item.id, item });
    return tile;
  }

  /* 应用型产物的 iframe 跟着内容长高：外层页面就是它自己的滚动条（和待办一样），
   * 所以底栏的滚动收放、返回手势、下拉刷新都跟一级页一致，而不是被关在 iframe 里。 */
  function fitInlineFrame(frame) {
    const fit = () => {
      try {
        const doc = frame.contentDocument;
        const root = doc?.documentElement;
        if (!root) return;
        const height = Math.max(root.scrollHeight, doc.body ? doc.body.scrollHeight : 0);
        if (height > 0) frame.style.height = Math.max(320, Math.ceil(height)) + "px";
      } catch { /* 还没加载完或跨源：保持默认高度 */ }
    };
    frame.addEventListener("load", () => {
      fit();
      try {
        const body = frame.contentDocument?.body;
        if (body && typeof ResizeObserver === "function") new ResizeObserver(fit).observe(body);
      } catch { /* 同上 */ }
    });
  }

  function renderPlayer(item) {
    const src = artifactEntry(item);
    window.navNoteGame?.(item);
    noteRecent("game", item.id);
    if (window.piAndroidShell?.available) void window.piAndroidShell.call("widget.visit", {
      id: item.id, category: item.category, name: item.name, emoji: item.emoji || "▣"
    }).catch(() => {});
    const cached = seenVersion(item.id);
    if (cached && cached !== item.version) void syncArtifactCache(item);
    const allow = item.id === "wrong-book" ? "fullscreen; autoplay; camera" : "fullscreen; autoplay";

    // 独立 iframe 小程序统一挂在 piRouter 的保活舞台（#pi-miniapp-stage）：
    // 离开时只隐藏不摘除 DOM，iframe 状态 100% 保留，下次进入秒恢复。
    if (window.piRouter?.activateIframe) {
      const miniId = `artifact:${item.category}/${item.id}`;
      const entry = window.piRouter.activateIframe(miniId, item, src, allow);
      livePlayer = { src, section: entry.section };
      return h("div", { class: "artifact-stage-placeholder", "aria-hidden": "true" });
    }

    if (livePlayer && livePlayer.src === src && livePlayer.section.isConnected) return livePlayer.section;
    const player = h("section", { class: "artifact-player artifact-player--immersive", "aria-label": item.name },
      h("iframe", { class: "artifact-frame", src, title: item.name, allow, loading: "eager" }),
      h("button", { class: "artifact-exit", type: "button", "aria-label": "离开小程序", onclick: exitGame }, "◉"));
    livePlayer = { src, section: player };
    return player;
  }

  /* ------------------------------ 分享链接 ------------------------------
   * 分享给控制台之外的人：对方只能打开这一个产物，需要输入这里设定的密码；
   * 输对后链接绑定那台设备，转发给别人也打不开（可在这里重置设备或撤销）。 */
  const SHARE_EXPIRY = [["7", "7 天"], ["30", "30 天"], ["90", "90 天"], ["", "不限"]];
  const SHARE_DEVICES = [["1", "1 台"], ["2", "2 台"], ["3", "3 台"]];

  async function copyText(text, btn) {
    const old = btn.textContent;
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const ta = document.createElement("textarea");
        ta.value = text; ta.setAttribute("readonly", ""); ta.className = "rt-copy-buffer";
        document.body.append(ta); ta.select();
        try { if (!document.execCommand("copy")) throw new Error("copy failed"); } finally { ta.remove(); }
      }
      btn.replaceChildren(...piMark("check", "已复制"));
    } catch { btn.textContent = "复制失败"; }
    setTimeout(() => { btn.textContent = old; }, 1500);
  }

  function randomPassword() {
    const digits = new Uint32Array(1);
    crypto.getRandomValues(digits);
    return String(digits[0] % 1000000).padStart(6, "0");
  }

  const fmtTime = (iso) => { if (!iso) return ""; const d = new Date(iso); return (d.getMonth() + 1) + "-" + String(d.getDate()).padStart(2, "0") + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

  function openShareDialog(item) {
    const dialog = h("dialog", { class: "share-dialog", "aria-label": "分享 " + item.name, closedby: "any", onclose: () => dialog.remove() });
    const state = { shares: null, error: "", created: null, busy: false };
    const password = h("input", { type: "text", name: "share-password", value: randomPassword(), maxlength: "64", autocomplete: "off", spellcheck: "false", required: true });
    const label = h("input", { type: "text", name: "share-label", maxlength: "40", placeholder: "例如：家人或朋友", autocomplete: "off" });
    const expiry = h("select", { name: "share-expiry" }, SHARE_EXPIRY.map(([v, t]) => h("option", { value: v, ...(v === "30" ? { selected: true } : {}) }, t)));
    const devices = h("select", { name: "share-devices" }, SHARE_DEVICES.map(([v, t]) => h("option", { value: v }, t)));
    const body = h("div", { class: "share-dialog__body" });

    async function refresh() {
      try { state.shares = (await api("/api/artifact-shares?artifact=" + encodeURIComponent(item.id))).shares; state.error = ""; }
      catch (error) { state.error = error?.message || "读取分享失败"; }
      draw();
    }

    async function act(share, action, confirmText) {
      if (confirmText && !confirm(confirmText)) return;
      try { await api("/api/artifact-shares/" + encodeURIComponent(share.id) + "/" + action, { method: "POST", body: "{}" }); }
      catch (error) { state.error = error?.message || "操作失败"; }
      await refresh();
    }

    async function create(ev) {
      ev.preventDefault();
      if (state.busy) return;
      state.busy = true; state.error = ""; draw();
      try {
        const res = await api("/api/artifact-shares", { method: "POST", body: JSON.stringify({
          artifactId: item.id, password: password.value.trim(), label: label.value.trim(),
          expiresInDays: expiry.value ? Number(expiry.value) : null, maxDevices: Number(devices.value),
        }) });
        state.created = { share: res.share, password: password.value.trim() };
        password.value = randomPassword(); label.value = "";
      } catch (error) { state.error = error?.message || "生成失败"; }
      state.busy = false;
      await refresh();
    }

    function shareRow(share) {
      const status = share.status === "active" ? "有效" : share.status === "revoked" ? "已撤销" : "已过期";
      const meta = [
        "设备 " + share.devices.length + "/" + share.maxDevices,
        "打开 " + share.opens + " 次",
        share.lastOpenAt ? "最近 " + fmtTime(share.lastOpenAt) : "还没打开过",
        share.expiresAt ? "到期 " + fmtTime(share.expiresAt) : "不限期",
      ].join(" · ");
      const link = share.inviteUrl || share.url;
      const copyBtn = h("button", { class: "btn small", type: "button", onclick: (ev) => copyText(link, ev.currentTarget) }, "复制链接");
      return h("li", { class: "share-row share-row--" + share.status },
        h("div", { class: "share-row__head" },
          h("strong", {}, share.label || "未备注"),
          h("span", { class: "share-status share-status--" + share.status }, status),
          h("span", { class: "muted small" }, "创建于 " + fmtTime(share.createdAt))),
        h("div", { class: "muted small" }, meta),
        h("div", { class: "muted small" }, share.inviteUrl ? "复制的链接里带着密码，对方打开点一下「进入」就行" : "这条链接没存密码，要带密码请重新生成一条"),
        share.blockedDevices ? h("div", { class: "share-warn small" }, "⚠ 有 " + share.blockedDevices + " 次在其他设备上输对了密码但被拦下（链接可能被转发了）") : null,
        h("div", { class: "share-row__actions" },
          share.status === "active" ? [
            copyBtn,
            share.devices.length ? h("button", { class: "btn small", type: "button", onclick: () => act(share, "reset-devices", "重置后，已绑定的设备需要重新输入密码，先输对的设备重新占用名额。确定吗？") }, "重置设备") : null,
            h("button", { class: "btn small danger", type: "button", onclick: () => act(share, "revoke", "撤销后这个链接立刻失效，不能恢复。确定吗？") }, "撤销"),
          ] : h("button", { class: "btn small", type: "button", onclick: () => act(share, "delete") }, "删除记录")));
    }

    function draw() {
      const created = state.created;
      const invite = created && (created.share.inviteUrl || created.share.url);
      const createdBox = created ? h("div", { class: "share-created", role: "status" },
        h("strong", {}, "邀请链接已生成"),
        h("code", { class: "share-created__url" }, invite),
        h("div", { class: "share-created__pw" }, "密码：", h("b", {}, created.password)),
        h("div", { class: "share-row__actions" },
          h("button", { class: "btn small primary", type: "button", onclick: (ev) => copyText(item.name + "：" + invite + "\n（只能在 " + created.share.maxDevices + " 台设备上打开，请不要转发）", ev.currentTarget) }, "复制链接")),
        h("p", { class: "muted small" }, "密码已经放在链接里，对方打开点一下「进入」就进来了；密码也记在本机，随时能在下面再复制这条链接。")) : null;
      const list = state.shares === null
        ? h("p", { class: "muted small", role: "status" }, "正在读取…")
        : state.shares.length
          ? h("ul", { class: "share-list" }, state.shares.map(shareRow))
          : h("p", { class: "muted small" }, "还没有分享过。");
      body.replaceChildren(...[
        h("form", { class: "share-form", onsubmit: create },
          h("label", {}, h("span", {}, "访问密码"), h("div", { class: "share-form__pw" }, password,
            h("button", { class: "btn small", type: "button", onclick: () => { password.value = randomPassword(); } }, "换一个"))),
          h("label", {}, h("span", {}, "给谁（备注，可不填）"), label),
          h("div", { class: "share-form__row" },
            h("label", {}, h("span", {}, "有效期"), expiry),
            h("label", {}, h("span", {}, "可用设备"), devices)),
          h("p", { class: "muted small" }, "链接里会带上这个密码：对方打开后密码框已经填好，点「进入」才登录。输对后链接和那台设备绑定（最多「可用设备」台），转发给别人也打不开；对方看不到控制台，也不能再分享。你自己打开也会占用设备名额，可以随时重置。"),
          state.error ? h("p", { class: "field-error", role: "alert" }, state.error) : null,
          h("button", { class: "btn primary", type: "submit", disabled: state.busy }, state.busy ? "正在生成…" : "生成分享链接")),
        createdBox,
        h("h3", { class: "share-dialog__sub" }, "已分享的链接"),
        list].filter(Boolean));
    }

    dialog.append(
      h("header", { class: "share-dialog__head" },
        h("strong", {}, "分享 " + item.emoji + " " + item.name),
        h("button", { class: "btn small", type: "button", onclick: () => dialog.close() }, "关闭")),
      body);
    draw();
    document.body.append(dialog);
    dialog.showModal();
    void refresh();
  }

  /* 搜索框常驻在页头下面一行：不再需要右上角放大镜开关，输入即过滤所有分类段。 */
  function renderSearchRow() {
    const input = h("input", { type: "search", value: LIBRARY.query, placeholder: "搜索产物、分类名", "aria-label": "搜索产物、分类名",
      oninput: (event) => { LIBRARY.query = event.target.value; refreshLibrary(); },
      onkeydown: (event) => {
        if (event.key !== "Escape" || !LIBRARY.query) return;
        event.preventDefault();
        LIBRARY.query = "";
        event.target.value = "";
        refreshLibrary();
      } });
    return h("label", { class: "artifact-library-search", id: "artifact-search-box" }, h("span", { "aria-hidden": "true" }, "⌕"), input);
  }
  /* 右上角「筛选」菜单：排序、（文件类分类的）显示方式、管理分类收在一处。每次打开按当前分类现画，
   * 选中项用 aria-checked 标出。弹层走浏览器 popover（点外面 / Esc / 返回都先关它，见 overlay-history.js）。 */
  const SORTS = [{ id: "updated", name: "最近更新" }, { id: "opened", name: "最近打开" }, { id: "name", name: "名称排序" }];
  const VIEWS = [{ id: "cards", name: "卡片视图" }, { id: "list", name: "列表视图" }];
  function fillFilterMenu(menu, close) {
    const current = activeCategory(categories());
    const radio = (option, checked, pick) => h("button", { type: "button", class: "pi-menu-item", role: "menuitemradio", "aria-checked": String(checked), onclick: () => { close(); pick(); } }, option.name);
    menu.replaceChildren(
      h("div", { class: "artifact-filter-menu__label", role: "presentation" }, "排序"),
      ...SORTS.map((option) => radio(option, LIBRARY.sort === option.id, () => { LIBRARY.sort = option.id; refreshLibrary(); })),
      ...(categoryHasFiles(current) ? [
        h("div", { class: "pi-menu-sep", role: "separator" }),
        h("div", { class: "artifact-filter-menu__label", role: "presentation" }, "显示方式"),
        ...VIEWS.map((option) => radio(option, LIBRARY.view === option.id, () => {
          LIBRARY.view = option.id;
          try { localStorage.setItem(VIEW_KEY, option.id); } catch { /* 仍可使用 */ }
          document.querySelector(".artifact-library")?.classList.toggle("is-list", option.id === "list");
        })),
      ] : []),
      h("div", { class: "pi-menu-sep", role: "separator" }),
      h("button", { type: "button", class: "pi-menu-item", role: "menuitem", onclick: () => { close(); window.piArtifactCategoryBrowser?.openManager?.(); } }, "管理分类…"));
  }
  function placeFilterMenu(button, menu) {
    const pad = 8, gap = 6;
    const r = button.getBoundingClientRect(), vw = document.documentElement.clientWidth || window.innerWidth;
    const w = Math.min(menu.getBoundingClientRect().width, vw - pad * 2);
    menu.style.left = `${Math.round(Math.min(Math.max(r.right - w, pad), vw - pad - w))}px`;
    menu.style.top = `${Math.round(r.bottom + gap)}px`;
    menu.style.maxHeight = `${Math.max(160, window.innerHeight - pad - (r.bottom + gap))}px`;
  }
  function filterControl() {
    const icon = h("span", { "aria-hidden": "true" });
    icon.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5" fill="var(--surface)"/><circle cx="15" cy="17" r="2.5" fill="var(--surface)"/></svg>';
    const menu = h("div", { id: "artifact-filter-menu", class: "pi-menu artifact-filter-menu", popover: "auto", role: "menu", "aria-label": "筛选与排序" });
    const button = h("button", { type: "button", class: "btn small ghost artifact-filter-btn", title: "筛选与排序", "aria-label": "筛选与排序", "aria-haspopup": "menu", "aria-expanded": "false", "aria-controls": "artifact-filter-menu" }, icon);
    const close = () => { if (menu.hidePopover) { try { menu.hidePopover(); } catch { /* 已关 */ } } else { menu.hidden = true; button.setAttribute("aria-expanded", "false"); } };
    if (menu.showPopover) {
      button.setAttribute("popovertarget", "artifact-filter-menu");
      // 点击监听先于 popovertarget 的默认动作执行：打开前按当前分类现画菜单
      button.addEventListener("click", () => { if (!menu.matches(":popover-open")) fillFilterMenu(menu, close); });
      menu.addEventListener("toggle", (ev) => {
        const open = ev.newState === "open";
        button.setAttribute("aria-expanded", String(open));
        if (!open) return;
        placeFilterMenu(button, menu);
        menu.querySelector('[aria-checked="true"], .pi-menu-item')?.focus({ preventScroll: true });
      });
    } else {
      menu.hidden = true;
      button.addEventListener("click", () => {
        if (menu.hidden) { fillFilterMenu(menu, close); menu.hidden = false; button.setAttribute("aria-expanded", "true"); placeFilterMenu(button, menu); } else close();
      });
    }
    return [button, menu];
  }
  /* 页头：标题 + 右上角「筛选」（搜索框常驻在下面，不再有放大镜开关）。产物库不是小程序，右上角没有胶囊；
   * 回会话列表走底部「会话」条（session-drawer.js）。这两点是 PT-01 对产物库主页的已裁定例外（2026-12-10）。 */
  function artifactPageHead() {
    const lead = h("div", { class: "artifact-page-lead" }, h("h1", {}, "产物库"));
    return [h("div", { class: "artifact-section__head artifact-page-head" }, lead, h("div", { class: "page-navigation-actions" }, ...filterControl()))];
  }

  function syncCollections() {
    STATE.collections = window.piArtifactCollect?.state?.() || STATE.collections;
    repaint();
  }

  /* 「我的」里的筛选：""=全部，"uncategorized"=没打分类，其余是分类 id（一级含它下面所有二级）。记在本机。 */
  function savedFilter() { try { return localStorage.getItem(FILTER_KEY) || ""; } catch { return ""; } }
  function mineFilter() {
    const value = STATE.mineFilter ?? savedFilter();
    const api = window.piArtifactCollect;
    if (value === "uncategorized") return collectionItems().some((item) => !(item.categoryIds || []).length) ? value : "";
    return value && api?.categoryById(value) ? value : "";
  }
  function setMineFilter(value) {
    STATE.mineFilter = value;
    try { localStorage.setItem(FILTER_KEY, value); } catch { /* 隐私模式下忽略 */ }
  }
  function mineFilterLabel(value) {
    const api = window.piArtifactCollect;
    if (!value) return "全部分类";
    if (value === "uncategorized") return "未分类";
    const category = api?.categoryById(value);
    if (!category) return "全部分类";
    const parent = category.parentId ? api.categoryById(category.parentId) : null;
    return parent ? `${parent.name} / ${category.name}` : category.name;
  }
  function collectionItemsFor(value) {
    const list = collectionItems();
    if (!value) return list;
    if (value === "uncategorized") return list.filter((item) => !(item.categoryIds || []).length);
    return list.filter((item) => window.piArtifactCollect.matchesCategory(item, value));
  }

  function collectionThumb(item) {
    if (item.kind === "document" && item.source.type === "file" && typeof docThumbChip === "function") {
      const ref = { ...window.piArtifactCollect.sourceRef(item.source), label: item.title };
      const card = docThumbChip(ref, { sessionId: item.source.sessionId, artifactSource: item.source }, /\.html?$/i.test(ref.path) ? "html" : "md", "document");
      card.classList.add("artifact-document-preview");
      card.addEventListener("click", () => noteRecent("collection", item.id), { capture: true });
      return card;
    }
    if (item.kind === "video") return h("span", { class: "artifact-collection-thumb", "aria-hidden": "true" }, "▶");
    const url = window.piArtifactCollect?.itemUrl?.(item, "view") || window.piArtifactCollect?.sourceUrl?.(item.source, "view");
    const box = h("span", { class: "artifact-collection-thumb" });
    if (!url) return box;
    const img = h("img", { src: url, alt: "", loading: "lazy", decoding: "async" });
    img.addEventListener("error", () => box.replaceChildren(h("span", { class: "artifact-preview-missing muted small" }, "预览暂不可用", h("br"), "点开查看说明")), { once: true });
    box.append(img);
    return box;
  }

  function collectionDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric" }).format(d);
  }

  function renderCollectionCard(item, list) {
    const kind = window.piArtifactCollect?.kindLabel?.(item.kind) || "产物";
    const open = () => openCollectionItem(item, list);
    const caption = h("span", { class: "artifact-collection-caption" },
      h("span", { class: "artifact-collection-title" }, item.title),
      h("span", { class: "artifact-collection-meta" }, kind, item.updatedAt ? " · " + collectionDate(item.updatedAt) : ""));
    // 文档缩略图自身是可聚焦按钮，避免嵌套按钮；标题也可打开同一预览。
    if (item.kind === "document") return h("article", { class: "card artifact-collection-card" }, collectionThumb(item),
      h("button", { class: "artifact-collection-open", type: "button", onclick: open, "aria-label": `浏览 ${item.title}` }, caption));
    return h("article", { class: "card artifact-collection-card" },
      h("button", { class: "artifact-collection-open", type: "button", "aria-label": `浏览 ${item.title}`, onclick: open }, collectionThumb(item), caption));
  }

  /* 首页里的图片 / 文档用 56px 行卡（图标 + 名称 + 类型与时间），比大缩略图卡省一半高度；
   * 单分类页仍用缩略图卡 / 列表视图。 */
  function renderCollectionRow(item, list) {
    const kind = window.piArtifactCollect?.kindLabel?.(item.kind) || "产物";
    const meta = [kind, item.updatedAt ? collectionDate(item.updatedAt) : ""].filter(Boolean).join(" · ");
    return h("button", { class: "card artifact-file-row", type: "button", "aria-label": `浏览 ${item.title}`, onclick: () => openCollectionItem(item, list) },
      makeAppGlyph({ fileKind: FILE_GLYPHS[item.kind] ? item.kind : "document" }),
      h("span", { class: "artifact-file-copy" },
        h("span", { class: "artifact-file-name" }, item.title),
        meta ? h("span", { class: "artifact-file-meta" }, meta) : null));
  }

  /** 图片在现有放大器里浏览同分类的前后项；视频 / 文档沿用文件预览半屏。 */
  function openCollectionItem(item, list) {
    if (!window.piArtifactCollect) return;
    if (item.kind === "image") {
      const media = list.filter((entry) => entry.kind === "image");
      const index = Math.max(0, media.indexOf(item));
      const entries = media.map((entry) => ({
        src: window.piArtifactCollect.itemUrl(entry, "view"),
        original: window.piArtifactCollect.itemUrl(entry),
        name: entry.title,
        key: entry.source.eventKey,
        seq: entry.source.eventSeq,
        artifactItem: entry,
      }));
      if (entries.length && typeof openImageZoom === "function") {
        noteRecent("collection", item.id);
        openImageZoom(entries, index, {
          closeOnNavigate: true,
          artifactMode: true,
          onLocate: (entry) => window.piArtifactCollect.returnToSession(entry.artifactItem || entry),
          locateAlways: true,
          locateLabel: "回到会话",
          tagControl: (entry, helpers) => window.piArtifactCollect.control({
            item: entry.artifactItem,
            kind: "image",
            title: entry.name || entry.artifactItem?.title || "",
            source: (entry.artifactItem || entry).source,
            variant: "dark",
            compact: true,
            capture: helpers?.capture,
            onDone: syncCollections,
          }),
        });
        return;
      }
    }
    const ref = window.piArtifactCollect.sourceRef?.(item.source);
    if (!ref || typeof openFilePreview !== "function") { toast("这个产物暂时打不开（原会话文件可能已删除）", { tone: "warn" }); return; }
    noteRecent("collection", item.id);
    openFilePreview(ref, { sessionId: item.source.sessionId, artifactSource: item.source }, null);
  }

  /** 只重画「我的」这一块（展开 / 收起分类面板、选了分类）。 */
  function refreshMine() {
    const panel = document.querySelector("[data-category-panel]");
    const current = activeCategory(categories());
    if (!panel || !panel.isConnected || !current) { repaint(); return; }
    panel.replaceChildren(...[categoryBody(current)].flat().filter(Boolean));
  }

  function setPanel(open) {
    if (STATE.panelOpen === open) return;
    STATE.panelOpen = open;
    if (open) window.piArtifactCategoryBrowser?.reset({ editing: false });
    refreshMine();
  }

  function collectionBody(category, { rows = false } = {}) {
    const api = window.piArtifactCollect;
    const children = (collections().categories || []).filter((c) => c.parentId && c.parentId === category.primaryId);
    if (SECONDARIES.get(category.id) && !children.some((c) => c.id === SECONDARIES.get(category.id))) SECONDARIES.delete(category.id);
    const secondary = SECONDARIES.get(category.id) || "";
    const scoped = category.kind === "uncategorized" ? uncategorizedItems() : collectionItems().filter((item) => api?.matchesCategory(item, category.primaryId));
    const owned = orderItems((secondary ? scoped.filter((item) => api?.matchesCategory(item, secondary)) : scoped).filter((item) => matchesSearch(item.title, item.source?.sessionTitle)), "collection");
    const refs = catalogRefs(category, secondary);
    const games = orderItems(items().filter((item) => refs.includes("game:" + item.id) && matchesSearch(item.name, item.summary, ...(item.tags || []))), "game");
    const evalIds = refs.filter((ref) => ref.startsWith("eval:")).map((ref) => ref.slice(5));
    const count = owned.length + games.length + evalIds.length;
    return [
      games.length ? h("div", { class: "artifact-icon-grid" }, games.map(renderCard)) : null,
      owned.length ? (rows
        ? h("div", { class: "artifact-file-list" }, owned.map((item) => renderCollectionRow(item, owned)))
        : h("div", { class: "artifact-collection-grid" }, owned.map((item) => renderCollectionCard(item, owned)))) : null,
      evalIds.length ? window.piEvalArtifacts?.renderSection({ name: "评测产物", description: "" }, { suiteIds: evalIds, hideFilter: true, query: LIBRARY.query, sort: LIBRARY.sort, plain: true }) : null,
      !count ? h("p", { class: "card muted small", role: "status" }, LIBRARY.query ? "没有找到匹配的产物，试试其他关键词或分类。" : "这个分类下还没有产物。") : null,
    ];
  }

  function renderArtifacts() {
    syncEnterRefresh();
    if (!STATE.collections && window.piArtifactCollect && !STATE.loading) {
      void window.piArtifactCollect.load().then((data) => { STATE.collections = data; repaint(); }).catch(() => {});
    }
    if (ui.artifactEval) return window.piEvalArtifacts ? window.piEvalArtifacts.renderRoute(ui.artifactEval) : h("section", { class: "card" }, h("p", { role: "status" }, "正在加载评测产物…"));
    if (!STATE.catalog && !STATE.loading) void loadArtifacts();
    const open = ui.artifactGame;
    if (open) {
      const item = findItem(open.id);
      if (!item) {
        return h("section", { class: "card" },
          h("p", { class: "field-error", role: "alert" }, STATE.loading ? "正在加载…" : "没有这个产物。"),
          h("button", { class: "btn", type: "button", onclick: () => { location.hash = "#/artifacts"; } }, "返回产物"));
      }
      return renderPlayer(item);
    }
    if (STATE.error) {
      return h("section", { class: "artifacts-page" }, ...artifactPageHead(),
        h("div", { class: "card" },
          h("p", { class: "field-error", role: "alert" }, "产物加载失败：" + STATE.error),
          h("button", { class: "btn", type: "button", onclick: () => { void loadArtifacts({ force: true }); } }, "重试")));
    }
    if (!STATE.catalog) return h("section", { class: "artifacts-page" }, ...artifactPageHead(), h("p", { class: "card", role: "status" }, "正在加载产物…"));

    const cats = categories();
    const focus = activeCategory(cats);
    if (recentVisits().some((r) => r.kind === "eval") && !window.piEvalArtifacts?.state().data) void window.piEvalArtifacts?.load();
    return h("section", { class: "artifacts-page artifact-library" + (LIBRARY.view === "list" ? " is-list" : "") }, ...artifactPageHead(),
      renderSearchRow(), renderRecent(),
      ...(focus
        ? [renderFocusBar(focus), h("div", { class: "artifact-focus-body", "data-category-panel": "" }, categoryBody(focus))]
        : [renderGroupNav(cats), h("div", { class: "artifact-groups" }, ...renderGroups(cats))]));
  }

  /* ------------------------------ 首页：分类一段段铺开 ------------------------------
   * 分类不再是需要横向滑动切换的导航，而是页面上的分区：从上到下把每个分类各铺成一段，
   * 顶部的 chips 只是跳到对应段的目录（分类多时不用一直往下找）。没有内容的分类整段不出现。 */
  const groupHasContent = (category) => category.kind === "eval"
    ? !!window.piEvalArtifacts?.hasMatch?.(LIBRARY.query)
    : (categoryCount(category, LIBRARY.query) || 0) > 0;

  function renderGroups(cats) {
    const shown = cats.filter(groupHasContent);
    if (shown.length) return shown.map(renderGroup);
    return [h("p", { class: "card muted small", role: "status" }, "没有找到匹配的产物，试试其他关键词。")];
  }

  function renderGroup(category) {
    const count = categoryCount(category, LIBRARY.query);
    return h("section", { class: "artifact-section artifact-group", id: "artifact-group-" + category.id, "aria-label": category.name },
      h("div", { class: "artifact-section__head artifact-group-head" },
        h("h2", { class: "artifact-group-title" }, category.name, count == null ? null : h("span", { class: "artifact-group-count" }, String(count))),
        h("button", { type: "button", class: "artifact-group-more", "aria-label": "查看全部" + category.name, onclick: () => focusCategory(category.id) },
          count == null ? "全部" : "全部 " + count)),
      categoryBody(category, { rows: true }));
  }

  /* 分类快捷导航：一行 chips，点一下跳到对应段（不换内容、不换路由）。分类多时只多出横滑，不用往下翻。 */
  function renderGroupNav(cats) {
    const shown = cats.filter(groupHasContent);
    if (shown.length < 2) return null;   // 只剩一个分类时没有跳转价值，别在标题上面再重复一行
    return h("nav", { class: "artifact-group-nav pm-filter-line", "aria-label": "分类快捷导航" },
      shown.map((category) => {
        const count = categoryCount(category, LIBRARY.query);
        return h("button", { type: "button", class: "pm-chip", "data-group": category.id,
          onclick: (event) => {
            const target = document.getElementById("artifact-group-" + category.id);
            if (!target) return;
            document.querySelectorAll(".artifact-group-nav .pm-chip").forEach((chip) => chip.classList.toggle("active", chip === event.currentTarget));
            target.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
          } },
        category.name, count == null ? null : h("span", { class: "pm-chip-count" }, String(count)));
      }));
  }

  /* 单分类页（点了「全部 N」）：顶上是返回全部 + 分类名，下面接二级分类和完整列表。 */
  function renderFocusBar(category) {
    const count = categoryCount(category);
    return h("div", { class: "artifact-focus-bar" },
      h("button", { type: "button", class: "artifact-focus-back", onclick: () => focusCategory("") },
        h("span", { class: "artifact-focus-chevron", "aria-hidden": "true" }, "‹"), "全部分类"),
      h("h2", { class: "artifact-focus-title" }, category.name, count == null ? null : h("span", { class: "artifact-group-count" }, String(count))),
      subRail(category));
  }

  /* 一段的内容：不同分类各自的内容体，外面统一由 renderGroup / 单分类页包一层。 */
  function categoryBody(category, { rows = false } = {}) {
    if (!category) return null;
    if (category.kind === "eval") return window.piEvalArtifacts ? window.piEvalArtifacts.renderSection(category, { query: LIBRARY.query, sort: LIBRARY.sort, plain: true, hideFilter: true }) : null;
    if (category.kind === "apps") return appsBody();
    if (category.kind === "collection" || category.kind === "uncategorized") return collectionBody(category, { rows });
    const scoped = items().filter((item) => item.category === category.id);
    const secondary = SECONDARIES.get(category.id) || "";
    const owned = orderItems((secondary ? scoped.filter((item) => item.id === secondary) : scoped).filter((item) => matchesSearch(item.name, item.summary, ...(item.tags || []))), "game");
    return owned.length
      ? h("div", { class: "artifact-icon-grid" }, owned.map(renderCard))
      : h("p", { class: "card muted small", role: "status" }, LIBRARY.query ? "没有找到匹配的产物，试试其他关键词或分类。" : "这个分类下还没有产物。");
  }

  /* 分类后面的数量：每个分类同一个口径（「应用」也带数），评测产物的数量要等评测数据加载，读不到就不写。
   * 带搜索词时按过滤后的条数算，段标题和快捷导航的数量就不会和段里看到的对不上。 */
  function categoryCount(category, query = "") {
    const q = String(query || "").trim();
    const search = (...text) => !q || matchesSearch(...text);
    if (category.kind === "apps") {
      const all = window.piNav ? window.piNav.apps() : [];
      const apps = all.filter((app) => search(app.name, app.title));
      return apps.length + items().filter((item) => item.category === "apps" && !all.some((app) => app.id === item.id) && search(item.name, item.summary, ...(item.tags || []))).length;
    }
    if (category.kind === "collection") {
      const api = window.piArtifactCollect, refs = catalogRefs(category);
      const owned = collectionItems().filter((item) => api?.matchesCategory(item, category.id) && search(item.title, item.source?.sessionTitle)).length;
      const games = items().filter((item) => refs.includes("game:" + item.id) && search(item.name, item.summary, ...(item.tags || []))).length;
      // 评测任务的关键词命中在评测模块里判断，读不到就保守地算命中
      const evalRefs = refs.filter((ref) => ref.startsWith("eval:"));
      const evalCount = evalRefs.length && (window.piEvalArtifacts?.hasMatch?.(q) ?? true) ? evalRefs.length : 0;
      return owned + games + evalCount;
    }
    if (category.kind === "uncategorized") return uncategorizedItems().filter((item) => search(item.title, item.source?.sessionTitle)).length;
    if (category.kind === "eval") return null;
    return items().filter((item) => item.category === category.id && search(item.name, item.summary, ...(item.tags || []))).length;
  }

  const reducedMotion = () => { try { return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches; } catch { return false; } };

  /* ------------------------------ 启动 ------------------------------ */
  function onFrameMessage(ev) {
    if (ev.origin !== location.origin || !ev.data || typeof ev.data !== "object") return;
    const frame = [...document.querySelectorAll(".artifact-frame")].find((f) => ev.source === f.contentWindow);
    if (!frame) return;
    if (!window.piRouter?.activateIframe) {
      if (ev.data.type === "pi-artifact-exit") exitGame();
      if (ev.data.type === "pi-artifact-ready" && ev.data.exit) frame.closest(".artifact-player")?.classList.add("has-game-exit");
    }
    if (ev.data.type === "pi-artifact-haptic" && window.piAndroidShell?.haptic) void window.piAndroidShell.haptic(ev.data.payload);
  }

  function start() {
    window.addEventListener("message", onFrameMessage);
    window.addEventListener("hashchange", () => { syncImmersive(); noteRoute(); });
    noteRoute();
    // 面板展开时：点面板和入口按钮之外的地方、按 Esc 收起（手机上点遮罩同样收起）
    document.addEventListener("click", (ev) => {
      if (!STATE.panelOpen || !(ev.target instanceof Element)) return;
      if (ev.target.closest(".artifact-category-directory, .artifact-filter-entry, .notes-filter-backdrop")) return;
      setPanel(false);
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || !STATE.panelOpen || (ev.target instanceof Element && ev.target.closest("input, textarea, select"))) return;
      setPanel(false);
    });
    window.addEventListener("pi-artifact-collections-change", () => { STATE.collections = window.piArtifactCollect?.state?.() || STATE.collections; repaint(); });
    syncImmersive();
    const bar = document.querySelector(".topbar");
    if (bar) bar.append(trigger); else document.body.append(trigger);
    document.body.append(panel);
    if (!panel.showPopover) {
      panel.hidden = true;
      trigger.addEventListener("click", () => { panel.hidden = !panel.hidden; syncTrigger(); });
    }
    confirmUpdate.addEventListener("click", () => {
      const list = outdated();
      void applyUpdate(STATE.pending || list[0]);
    });
    later.addEventListener("click", () => {
      const list = outdated();
      STATE.dismissed = list[0]?.id ?? null;
      closePanel();
      syncTrigger();
    });
    panel.addEventListener("toggle", syncTrigger);
    syncTrigger();
    void loadArtifacts();
    setInterval(() => { if (document.visibilityState !== "hidden") void loadArtifacts({ force: true }); }, POLL_MS);
    window.addEventListener("focus", () => void loadArtifacts({ force: true }));
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void loadArtifacts({ force: true }); });
  }

  Object.assign(window, {
    renderArtifacts,
    loadArtifacts,
    piArtifacts: { state: () => ({ ...STATE }), outdated: () => outdated().map((item) => item.id), syncNow: syncTrigger, noteRecent, syncRecent,
      recentAt: (kind, id) => recentVisits().find((r) => r.kind === kind && r.id === id)?.at || 0 },
  });
  if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
