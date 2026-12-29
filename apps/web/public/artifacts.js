// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
/* V3.9 产物：平台里"可以直接玩"的东西（目前是「小游戏」分类）。
 *
 * 加载：点开就用 iframe 装进控制台，小游戏自己注册 Service Worker，
 *       第一次打开后缓存到本机，断网也能玩。
 * 更新：沿用顶栏那套前端更新策略——服务端给出版本号（运行时文件的内容哈希），
 *       页面比对已打开和手动下载的版本，在右上角提示「应用更新」或「游戏更新」，
 *       蓝蓝抓娃娃还会在重进时核对缓存，不会打断正在进行的操作。
 */
(() => {
  const _t = globalThis._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
  const CACHE_PREFIX = "pi-artifact-seen:";
  const FILTER_KEY = "pi-artifact-mine-filter";
  const RECENT_KEY = "pi-artifact-recent:v1";
  const VIEW_KEY = "pi-artifact-view:v1";
  const POLL_MS = 300000;
  const CHECK_MIN_MS = 30000;

  const STATE = { tab: "", mineFilter: null, panelOpen: false, catalog: null, collections: null, samples: [], enabling: "", enableError: "", loading: false, error: "", applying: false, pending: null, dismissed: new Set(), lastCheck: 0, entered: false };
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
  function syncRecent() {
    document.querySelector(".artifact-desktop")?.refreshRecent?.();
    const old = document.querySelector(".artifact-recent");
    if (old) old.replaceWith(renderRecent());
  }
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
      return app && { kind: "app", id: app.id, title: app.name, label: _t("小程序"), svgIcon: app.icon || null, open: () => openApp(app) };
    }
    if (visit.kind === "game") {
      const game = findItem(visit.id);
      return game && { kind: "game", id: game.id, category: game.category, title: game.name, label: catalogCategoryName(game.category) || _t("小程序"), emoji: game.emoji, open: () => enterGame(game) };
    }
    if (visit.kind === "collection") {
      const item = collectionItems().find((item) => item.id === visit.id);
      return item && { kind: "collection", id: item.id, title: item.title, label: window.piArtifactCollect?.kindLabel?.(item.kind) || _t("产物"), fileKind: item.kind === "image" || item.kind === "video" ? item.kind : "document", thumb: item.kind === "image" ? window.piArtifactCollect?.itemUrl?.(item, "thumb") : "", open: () => openCollectionItem(item, collectionItems()) };
    }
    const suites = window.piEvalArtifacts?.state().data?.suites || [];
    for (const suite of suites) {
      const testCase = suite.cases.find((item) => `${suite.id}/${item.id}` === visit.id);
      if (testCase) return { kind: "eval", id: visit.id, title: testCase.title, label: _t("评测"), fileKind: "eval", open: () => { location.hash = "#/artifacts/evals/" + suite.id + "/" + testCase.id; } };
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
    const art = h("img", { src: `${spec.base || "/games/"}${encodeURIComponent(spec.id)}/icon.svg`, alt: "", draggable: "false" });
    art.addEventListener("load", () => box.classList.add("has-art"));
    art.addEventListener("error", () => art.remove());
    box.append(char, art);
    return box;
  }
  function renderRecent() {
    const entries = recentVisits().map((r) => ({ ...r, item: resolveRecent(r) })).filter((r) => r.item).slice(0, 5);
    const when = new Intl.DateTimeFormat(_tlang(), { timeZone: _tzone(), month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
    return h("section", { class: "artifact-recent", "aria-label": _t("最近打开"), hidden: entries.length ? null : "" },
      h("h2", { class: "artifact-recent-head" }, _t("最近打开")),
      entries.length
        ? h("div", { class: "artifact-recent-icons" }, entries.map(({ item, at }) => {
          const miniId = item.kind === "app" ? item.id : item.kind === "game" ? `artifact:${item.category}/${item.id}` : "";
          const alive = !!miniId && !!window.piRouter?.isSuspended?.(miniId);
          const meta = item.fileKind ? `${item.label} · ${when.format(at)}` : "";
          return h("button", { type: "button", class: "artifact-icon-tile artifact-icon-tile--compact", title: meta ? `${item.title}\n${meta}` : item.title, "aria-label": _t("打开 ") + item.title + (meta ? "（" + meta + "）" : ""), onclick: item.open },
            h("span", { class: "artifact-icon-wrap" }, makeAppGlyph(item), alive ? h("span", { class: "artifact-icon-dot is-alive", title: _t("后台保活中"), "aria-hidden": "true" }) : null),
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
  const playerShown = () => !!((livePlayer && livePlayer.section.isConnected || samplePlayer && samplePlayer.section.isConnected) && typeof ui !== "undefined" && ui.view === "artifacts" && ui.artifactGame);
  /* 后台刷新（焦点回来 / 切后台回来 / 定时）只更新数据；播放页已经在显示时不重绘 */
  /* 分类面板里按住 / 拖动抓手时也不整页重绘（面板被换掉会打断拖动）；放手后下一次数据变化再补 */
  const panelBusy = () => !!document.querySelector(".artifact-category-directory.pressing, .artifact-category-directory.dragging");
  const repaint = () => { if (typeof ui !== "undefined" && ui.view === "artifacts" && !playerShown() && !panelBusy()) renderMain(); };

  const preparedKey = (id) => "pi-artifact-prepared:" + id;
  const unsavedVersions = new Map();
  function readVersion(key) {
    if (unsavedVersions.has(key)) return unsavedVersions.get(key);
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function writeVersion(key, version) {
    try {
      if (version) localStorage.setItem(key, version);
      else localStorage.removeItem(key);
      unsavedVersions.delete(key);
    } catch { unsavedVersions.set(key, version); }
  }
  const seenVersion = (id) => readVersion(CACHE_PREFIX + id);
  const markSeen = (id, version) => writeVersion(CACHE_PREFIX + id, version);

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
   * category 为 "apps" 的工具型产物（持仓）也住在这一页，跟内置应用同一张网格，不再单独成组。 */
  const APPS_CATEGORY = { id: "apps", name: _t("应用"), kind: "apps" };
  // 内置 / 按类型自动建的分类名由服务端按中文给出，英文界面下换成复数的分类名（「文档」词条已用于单个产物的类型标签 Document）；用户自建的分类名原样显示。
  const CATEGORY_NAME_EN = { "小游戏": "Mini games", "评测产物": "Evaluation artifacts", "文档": "Documents", "图片": "Images", "视频": "Videos" }; // i18n-ok: 按服务端给的中文分类名查表
  const catName = (category) => (window.i18n?.locale?.() === "en" && CATEGORY_NAME_EN[category?.name]) || category?.name || "";
  const categories = () => [APPS_CATEGORY, ...(collections().catalogRefsSeen ? [] : ((STATE.catalog && STATE.catalog.categories) || [])), ...collectionCategories(), ...(uncategorizedItems().length ? [{ id: "uncategorized", name: _t("未分类"), kind: "uncategorized" }] : [])];
  function catalogRefs(category, secondary = "") {
    if (category.kind === "uncategorized") return [];
    const tree = collections().categories || [];
    return tree.filter((c) => (secondary ? c.id === secondary : c.id === category.id || c.parentId === category.id)).flatMap((c) => c.catalogRefs || []);
  }
  const SECONDARIES = new Map();
  function secondaryRail(category, entries, onSelect) {
    const selected = SECONDARIES.get(category.id) || "";
    return h("div", { class: "artifact-secondary-row pm-filter-line", role: "group", "aria-label": _t("二级分类"), "data-seg-key": "artifact-secondary:" + category.id },
      h("span", { class: "pm-filter-label" }, _t("二级")),
      [ { id: "", name: _t("全部") }, ...entries ].map((entry) => h("button", {
        type: "button", class: "artifact-filter-chip" + (selected === entry.id ? " active" : ""),
        "aria-pressed": String(selected === entry.id), onclick: () => { SECONDARIES.set(category.id, entry.id); onSelect(); },
      }, catName(entry), entry.count != null ? h("span", { class: "pm-chip-count" }, String(entry.count)) : null)));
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

  /* 多语言（v4.36）：内置应用、小游戏、示例作品的名称与一句话简介由服务端按中文给出，读进来时统一过 _t()：
   * 页面上几十处显示和搜索都直接用英文；用户自己的产物名查不到词条，原样保留。中文界面下 _t() 原样返回。
   * 分类（categories）不在这里换：分类名按 catName() 查表显示。长篇 description 也一起换（P2 第四批），用户自己的产物查不到词条照旧。 */
  function localizeEntry(entry) {
    if (!entry || typeof entry !== "object") return entry;
    return {
      ...entry,
      name: entry.name ? _t(entry.name) : entry.name,
      summary: entry.summary ? _t(entry.summary) : entry.summary,
      description: entry.description ? _t(entry.description) : entry.description,
    };
  }
  function localizeCatalog(catalog) {
    if (!catalog || !Array.isArray(catalog.items)) return catalog;
    return { ...catalog, items: catalog.items.map(localizeEntry) };
  }
  async function loadArtifacts({ force = false } = {}) {
    // app.js 未执行时全局 ui 不存在：直接记录并返回，不能让未捕获的 rejection 掩盖
    // 真正的资源错误（诊断 f0f4421f56e9e4618）。重试由页面刷新触发。
    if (typeof ui === "undefined") { STATE.loading = false; STATE.error = _t("页面未完整加载，请刷新重试"); return; }
    if (ui.view !== "artifacts" || document.visibilityState === "hidden" || STATE.loading) return;
    if (STATE.catalog && !force) return;
    if (force && Date.now() - STATE.lastCheck < CHECK_MIN_MS) return;
    STATE.loading = true; STATE.error = "";
    repaint();
    try {
      const [catalog, collections, samples] = await Promise.all([
        api("/api/artifacts"),
        window.piArtifactCollect ? window.piArtifactCollect.load({ force }).catch(() => STATE.collections) : Promise.resolve(STATE.collections),
        // 示例作品：只有关着的可选应用才有；接口不在（旧版服务端）就当没有
        api("/api/artifact-samples").then((data) => data?.items || []).catch(() => STATE.samples),
      ]);
      STATE.catalog = localizeCatalog(catalog);
      STATE.samples = Array.isArray(samples) ? samples.map(localizeEntry) : [];
      // 分类脚本可能比目录接口晚一步就绪：再取一次，别让用户分类等到下次轮询才出现。
      STATE.collections = collections || STATE.collections || (window.piArtifactCollect ? await window.piArtifactCollect.load().catch(() => null) : null);
      STATE.lastCheck = Date.now();
    }
    catch (error) { STATE.error = error?.message || _t("加载失败"); }
    finally {
      STATE.loading = false;
      repaint();
      syncTrigger();
    }
  }

  // 已经下载、尚未安全切换的新版不再提示。顶栏和应用角标使用同一个判断。
  function hasUpdate(item) {
    const local = seenVersion(item.id);
    return !!local && local !== item.version && readVersion(preparedKey(item.id)) !== item.version;
  }
  const outdated = () => items().filter(hasUpdate);

  /* ------------------------------ 顶栏更新提示 ------------------------------ */
  const make = (tag, text, cls) => { const el = document.createElement(tag); if (text) el.textContent = text; if (cls) el.className = cls; return el; };
  const button = (text, cls) => { const el = make("button", text, cls); el.type = "button"; return el; };

  const trigger = button("", "btn small pwa-update-trigger artifact-update-trigger");
  trigger.hidden = true;
  trigger.setAttribute("popovertarget", "artifact-update-panel");
  const panel = make("aside", "", "pwa-update-panel");
  panel.id = "artifact-update-panel";
  panel.setAttribute("popover", "auto");
  const heading = make("strong");
  heading.id = "artifact-update-title";
  panel.setAttribute("aria-labelledby", heading.id);
  const status = make("p", "", "");
  status.id = "artifact-update-status";
  status.setAttribute("role", "status");
  const confirmUpdate = button(_t("立即更新"), "btn primary");
  confirmUpdate.setAttribute("aria-describedby", status.id);
  const later = button(_t("稍后"), "btn");
  const actions = make("div", "", "pwa-update-actions");
  actions.append(confirmUpdate, later);
  panel.append(heading, status, actions);
  const panelIsOpen = () => panel.showPopover ? panel.matches(":popover-open") : panel.hidden === false;
  const closePanel = () => {
    if (!panel.showPopover) panel.hidden = true;
    else if (panelIsOpen()) panel.hidePopover();
  };
  const updateKey = (item) => item.id + ":" + item.version;
  let displayedKey = null;
  let failedUpdate = null;

  function toast(text, options) {
    window.piToast(text, { scene: "action", ...options });
  }

  function syncTrigger() {
    const list = outdated();
    const failed = failedUpdate && list.find((item) => updateKey(item) === failedUpdate.key);
    if (!failed) failedUpdate = null;
    const candidate = STATE.pending || failed || list.find((item) => !STATE.dismissed.has(updateKey(item))) || null;
    displayedKey = candidate && updateKey(candidate);
    trigger.hidden = !candidate;
    if (!candidate) closePanel();
    const app = isInlineArtifact(candidate);
    trigger.textContent = app ? _t("应用更新") : _t("游戏更新");
    const title = app ? _t("应用更新") : _t("小游戏更新");
    heading.textContent = candidate ? title + " · " + candidate.name : title;
    trigger.setAttribute("aria-label", heading.textContent);
    let message = "";
    if (STATE.applying) message = _t("正在把新版本缓存到本机…");
    else if (failedUpdate) message = failedUpdate.message;
    else if (candidate) message = app
      ? _t("有新版本（{version}）。更新不会打断当前操作。", { version: candidate.version })
      : _t("服务端有新版本（") + candidate.version + _t("）。更新后本机缓存换成新版，断网时也能玩到新内容。");
    if (status.textContent !== message) status.textContent = message;
    confirmUpdate.textContent = STATE.applying ? _t("正在更新…") : failedUpdate ? _t("重试") : _t("立即更新");
    confirmUpdate.disabled = STATE.applying || !candidate;
    later.hidden = STATE.applying;
    return { candidate, list };
  }

  // 另一标签页可能已更新这一项，不能把这次点击转给下一项。
  function selectedUpdate() {
    const key = displayedKey;
    const { candidate } = syncTrigger();
    return key === displayedKey ? candidate : null;
  }

  const artifactScope = (item) => new URL(item.entry || "/games/" + item.id + "/", location.origin).pathname;

  const usesVersionedFrame = item => item.id === "blue-claw";

  // Only the active worker for this exact game can confirm a download.
  // null = no worker (normal network navigation), false = sync failed, string = confirmed version.
  async function syncArtifactCache(item, timeoutMs = 6000) {
    const sw = navigator.serviceWorker;
    if (!sw) return null;
    const scope = new URL(artifactScope(item), location.origin).href;
    let worker;
    try { worker = (await sw.getRegistrations()).find((reg) => reg.scope === scope)?.active; }
    catch { return false; }
    if (!worker) return null;
    const requestId = crypto.randomUUID();
    const result = await new Promise((resolve) => {
      const finish = (value) => {
        clearTimeout(timer);
        sw.removeEventListener("message", listener);
        resolve(value);
      };
      const listener = ({ source, data }) => {
        if (source !== worker || !data || (data.requestId != null && data.requestId !== requestId)) return;
        if (data.type === "version-sync-failed") finish(false);
        if (data.type === "version-synced") finish(data);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      sw.addEventListener("message", listener);
      try { worker.postMessage({ type: "sync-version", requestId }); } catch { finish(false); }
    });
    if (!result) return false;
    if (!usesVersionedFrame(item)) return result.version || item.version;
    if (result.requestId === requestId) return typeof result.version === "string" && result.version ? result.version : false;
    // Legacy workers reply without an ID or version. Verify the actual cached entry.
    try {
      const entry = await caches.match(scope, { cacheName: "blue-claw-shell-v1" });
      return entry?.headers.get("X-Pi-Artifact-Version") || false;
    } catch { return false; }
  }

  // An offline cold start may still load the original game, which has no idle-state API.
  // Only replace that document if the player has not interacted with the game.
  const untouchedLegacyGames = new WeakSet();
  function loadedVersion(frame, item) {
    const doc = frame.contentDocument;
    if (!doc) return "";
    return doc.documentElement.dataset.artifactVersion || "";
  }

  function trackFrameLoad(frame, item) {
    const doc = frame.contentDocument;
    if (!doc || doc.URL === "about:blank") return;
    const actual = loadedVersion(frame, item);
    if (actual) {
      const prepared = readVersion(preparedKey(item.id));
      // 旧页迟到的 load 不能清掉刚手动下载的新版。
      if (prepared && (actual === prepared || actual === findItem(item.id)?.version)) writeVersion(preparedKey(item.id), null);
      markSeen(item.id, actual);
      syncTrigger();
    } else if (item.id === "blue-claw") {
      untouchedLegacyGames.add(doc);
      const interacted = (event) => {
        if (!event.target.closest?.(".pi-capsule")) untouchedLegacyGames.delete(doc);
      };
      doc.addEventListener("pointerdown", interacted, true);
      doc.addEventListener("keydown", interacted, true);
    }
  }

  const launches = new WeakMap();
  async function enterVersionedFrame(entry, retry = true) {
    const { frame, section, item, src } = entry;
    launches.get(frame)?.cancelRetry?.();
    const launch = {};
    launches.set(frame, launch);
    const active = () => launches.get(frame) === launch && section.isConnected && !section.hidden;
    const first = !frame.hasAttribute("src");
    const original = frame.contentDocument;
    const safe = () => original && frame.contentDocument === original && ((frame.contentWindow?.piArtifactCanReload?.() ?? untouchedLegacyGames.has(original)));
    if (!first && !safe()) return;
    let version;
    try {
      version = navigator.onLine === false ? false : await syncArtifactCache(item);
      if (version === null && !first) {
        version = false;
        const manifest = await fetch(new URL("version.json", frame.src), { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5500) });
        const remote = manifest.ok && (await manifest.json()).version;
        if (typeof remote === "string" && remote) version = remote;
      }
    } catch { /* Offline: open the last shell or keep the suspended page. */ }
    if (!active()) return;
    // The library may still have the previous catalog during its 30 second throttle.
    if (version && findItem(item.id) === item && item.version !== version) {
      item.version = version;
      syncTrigger();
    }
    const url = new URL(src, location.origin);
    if (version) url.searchParams.set("v", version);
    if (first) {
      if (frame.hasAttribute("src")) return;
      frame.addEventListener("load", () => {
        trackFrameLoad(frame, item);
        const current = launches.get(frame);
      });
      frame.src = url.href;
    } else if (version && version !== loadedVersion(frame, item) && safe()) {
      // 下载期间可能已经开始编辑或开局。最后一刻检查，且返回键不应回到旧文档。
      frame.contentWindow.location.replace(url.href);
    }
  }

  async function applyUpdate(candidate) {
    if (!candidate || STATE.applying) return;
    // 重进时的缓存检查也可能改写目录版本。只确认点击时看到的那一版。
    const item = { ...candidate };
    failedUpdate = null;
    STATE.applying = true; STATE.pending = item; syncTrigger();
    let version;
    try {
      version = navigator.onLine === false ? false : await syncArtifactCache(item);
      if (!version || version !== item.version) throw new Error("Game cache not confirmed");
      if (!usesVersionedFrame(item)) {
        const frame = [...document.querySelectorAll(".artifact-frame")].find((f) =>
          new URL(f.src, location.origin).pathname === artifactScope(item));
        frame?.contentWindow?.postMessage({ type: "pi-artifact-update" }, location.origin);
      }
      markSeen(item.id, version);
    } catch {
      let message = _t("更新失败，未能确认新版已缓存，请重试。");
      if (navigator.onLine === false) message = _t("更新失败，网络已断开，请联网后重试。");
      else if (version === null) message = _t("更新失败，离线缓存未就绪，请先打开一次再重试。");
      else if (version && version !== item.version) message = _t("更新失败，版本已变化，请保存后刷新再试。");
      failedUpdate = { key: updateKey(item), message };
    }
    const failure = failedUpdate;
    STATE.applying = false;
    STATE.pending = null;
    if (failure) {
      // 目录已换版时不把旧错误留给下一项，也不能让弹窗挡住结果。
      const { candidate: current } = syncTrigger();
      if (!current || updateKey(current) !== failure.key) closePanel();
      if (!panelIsOpen()) toast(failure.message, { tone: "error" });
    } else {
      closePanel();
      syncTrigger();
      toast(item.name + (usesVersionedFrame(item) ? _t(" 新版已缓存，空闲时重新进入生效") : _t(" 已更新到新版本")));
    }
    repaint();
  }

  /* ------------------------------ 页面 ------------------------------ */
  function artifactEntry(item) { return item.entry || "/games/" + item.id + "/"; }

  /* 点开小游戏就是全屏：先在这次点击里请求浏览器全屏（iPhone 不支持也没关系，下面的沉浸层照样铺满屏幕），
   * 再切路由渲染沉浸式播放层。退出按钮在游戏自己的顶栏里（postMessage 通知这里）。
   * 「应用」里的产物（持仓等，category = "apps"）不是小游戏：它像待办那样是一级页里的普通应用，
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
    return h("button", { class: "btn small artifact-pin" + (pinned ? " on" : ""), type: "button", "aria-pressed": String(pinned), title: pinned ? _t("取消置顶（从导航产物区移除）") : _t("置顶到导航产物区"), "aria-label": (pinned ? _t("取消置顶 ") : _t("置顶 ")) + name, onclick: onToggle }, pinned ? _t("已置顶") : _t("置顶"));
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
  const navPlaceText = (state) => state.hidden ? _t("隐藏 · 不在导航里显示")
    : state.pinned ? _t("置顶 · 产物区第 {v1} 个", { v1: state.order + 1 })
      : _t("不置顶 · 打开后临时出现在产物区");
  function navRenameRow(spec, state, redraw) {
    // 不设 maxlength：粘过来一长串要能看见「最多 12 个字符」的提示，而不是被悄悄截断。
    const input = h("input", { type: "text", value: state.name === state.defaultName ? "" : state.name, placeholder: state.defaultName, "aria-label": _t("导航里的名称") });
    const error = h("p", { class: "field-error", role: "alert" });
    const save = () => {
      if (!window.piNav?.setAppLabel?.(spec.id, input.value)) { error.textContent = _t("名称最多 12 个字符，且不能换行"); return; }
      error.textContent = "";
      redraw();
    };
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) { ev.preventDefault(); save(); } });
    return h("div", { class: "artifact-nav-menu__rename" },
      h("label", { class: "artifact-nav-menu__label" }, _t("导航里的名称")),
      h("div", { class: "artifact-nav-menu__rename-line" }, input,
        h("button", { class: "btn primary", type: "button", onclick: save }, _t("保存名称")),
        h("button", { class: "btn", type: "button", onclick: () => { input.value = ""; save(); } }, _t("用默认名"))),
      h("p", { class: "muted small" }, _t("默认名称：{defaultName}；最多 12 个字符，留空就是默认名。", { defaultName: state.defaultName })),
      error);
  }
  const moveNav = (spec, dir) => spec.kind === "app" ? window.piNav?.moveApp?.(spec.id, dir) : window.piNav?.moveGame?.(spec.id, dir);
  function navMenuRows(spec, state, redraw, close) {
    const rows = [h("p", { class: "artifact-nav-menu__state muted small" }, navPlaceText(state))];
    if (spec.kind === "app") rows.push(navRenameRow(spec, state, redraw));
    if (state.pinned) rows.push(h("div", { class: "artifact-nav-menu__order", role: "group", "aria-label": _t("调整顺序") },
      h("button", { class: "btn", type: "button", disabled: state.order <= 0, onclick: () => { moveNav(spec, -1); redraw(); } }, _t("↑ 上移")),
      h("button", { class: "btn", type: "button", disabled: state.order >= state.count - 1, onclick: () => { moveNav(spec, 1); redraw(); } }, _t("↓ 下移"))));
    rows.push(h("button", { class: "btn artifact-nav-menu__action", type: "button", onclick: () => {
      if (spec.kind === "app") window.piNav?.setAppPinned?.(spec.id, !state.pinned);
      else window.piNav?.setGamePinned?.(spec.item, !state.pinned);
      redraw();
    } }, state.pinned ? _t("取消置顶（从导航移除）") : _t("置顶到导航")));
    if (spec.kind === "game" && spec.item) {
      if (!spec.item.private) {
        rows.push(h("button", { class: "btn artifact-nav-menu__action", type: "button", onclick: () => { close(); openShareDialog(spec.item); } }, _t("分享给别人")));
      }
      rows.push(h("a", { class: "btn artifact-nav-menu__action", href: artifactEntry(spec.item), target: "_blank", rel: "noopener", onclick: close }, _t("新窗口打开")));
    }
    if (spec.kind === "app") rows.push(h("button", { class: "btn artifact-nav-menu__action", type: "button", onclick: () => { window.piNav?.setAppHidden?.(spec.id, !state.hidden); redraw(); } }, state.hidden ? _t("取消隐藏（放回导航）") : _t("隐藏（不在导航里显示）")));
    const reset = h("button", { class: "btn artifact-nav-menu__reset", type: "button" }, _t("恢复默认导航"));
    let armed = false;
    reset.addEventListener("click", () => {
      if (!armed) { armed = true; reset.textContent = _t("再点一次：恢复全部默认"); return; }
      window.piNav?.resetNav?.();
      close();
    });
    rows.push(h("footer", { class: "artifact-nav-menu__foot" }, reset, h("button", { class: "btn", type: "button", onclick: close }, _t("关闭"))));
    return rows;
  }
  /** 长按卡片弹出的导航菜单：名称、顺序、隐藏 / 置顶和恢复默认都在这一处。 */
  function openNavMenu(spec) {
    if (document.querySelector("dialog[open]")) return;   // 长按同时触发浏览器菜单时，只留一份
    const body = h("div", { class: "artifact-nav-menu__body" });
    const dialog = h("dialog", { class: "artifact-nav-menu", "aria-label": _t("导航设置：") + (spec.kind === "app" ? (navApp(spec.id)?.name || _t("应用")) : spec.item.name), closedby: "any" });
    const close = () => dialog.close();
    dialog.addEventListener("close", () => dialog.remove());
    const redraw = () => {
      const state = navMenuState(spec);
      if (!state) { close(); return; }
      if (!dialog.open) return;
      body.replaceChildren(...navMenuRows(spec, state, redraw, close));
    };
    dialog.append(h("header", { class: "artifact-nav-menu__head" },
      h("div", {}, h("h2", {}, spec.kind === "app" ? (navApp(spec.id)?.name || _t("应用")) : spec.item.name), h("p", { class: "muted small" }, _t("导航里的名字、位置与顺序（和卡片上的置顶按钮是同一份配置）")))), body);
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
        class: "artifact-icon-tile__btn", type: "button", title: app.title || app.name, "aria-label": _t("打开 ") + app.name,
        onclick: () => { if (!afterNavHold()) openApp(app); },
      },
      h("span", { class: "artifact-icon-wrap" },
        makeAppGlyph({ kind: "app", id: app.id, title: app.name, svgIcon: app.icon || null }),
        alive ? h("span", { class: "artifact-icon-dot is-alive", title: _t("后台保活中"), "aria-hidden": "true" }) : null),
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
    const empty = LIBRARY.query ? _t("没有找到匹配的小程序，试试其他关键词。") : _t("暂时没有可用的小程序。");
    const tiles = [...apps.map(renderAppTile), ...tools.map(renderCard)];
    return tiles.length
      ? h("div", { class: "artifact-icon-grid artifact-app-grid" }, tiles)
      : h("p", { class: "card muted small", role: "status" }, empty);
  }
  if (window.piNav) window.piNav.onChange(() => repaint());

  /** 所有类应用产物（小游戏 / 工具 / 练习册等）统一使用高屏效 Icon 宫格项；长按或右键打开管理/分享菜单。 */
  function renderCard(item) {
    const stale = hasUpdate(item);
    const miniId = `artifact:${item.category}/${item.id}`;
    const alive = !!window.piRouter?.isSuspended?.(miniId);
    const tile = h("div", { class: "artifact-icon-tile", "data-game-id": item.id },
      h("button", {
        class: "artifact-icon-tile__btn", type: "button",
        title: item.summary ? `${item.name} · ${item.summary}` : item.name,
        "aria-label": _t("打开 ") + item.name,
        onclick: () => { if (!afterNavHold()) enterGame(item); },
      },
      h("span", { class: "artifact-icon-wrap" },
        makeAppGlyph({ kind: "game", id: item.id, title: item.name, emoji: item.emoji }),
        stale ? h("span", { class: "artifact-icon-dot is-update", title: _t("有新版本 ") + item.version, "aria-hidden": "true" })
          : alive ? h("span", { class: "artifact-icon-dot is-alive", title: _t("后台保活中"), "aria-hidden": "true" }) : null),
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
    const onEnter = usesVersionedFrame(item) ? enterVersionedFrame : null;
    if (!onEnter && cached && cached !== item.version) void syncArtifactCache(item);
    const allow = item.id === "wrong-book" ? "fullscreen; autoplay; camera" : "fullscreen; autoplay";

    // 独立 iframe 小程序统一挂在 piRouter 的保活舞台（#pi-miniapp-stage）：
    // 离开只隐藏，不摘除 DOM。支持更新的游戏仅在安全重入时替换旧文档。
    if (window.piRouter?.activateIframe) {
      const miniId = `artifact:${item.category}/${item.id}`;
      const entry = window.piRouter.activateIframe(miniId, item, src, allow, onEnter);
      livePlayer = { src, section: entry.section };
      return h("div", { class: "artifact-stage-placeholder", "aria-hidden": "true" });
    }

    if (livePlayer && livePlayer.src === src && livePlayer.section.isConnected) return livePlayer.section;
    const frame = h("iframe", { class: "artifact-frame", src: onEnter ? null : src, title: item.name, allow, loading: "eager" });
    const player = h("section", { class: "artifact-player artifact-player--immersive", "aria-label": item.name },
      frame,
      h("button", { class: "artifact-exit", type: "button", "aria-label": _t("离开小程序"), onclick: exitGame }, "◉"));
    if (onEnter) queueMicrotask(() => onEnter({ frame, section: player, item, src }));
    livePlayer = { src, section: player };
    return player;
  }

  /* ------------------------------ 分享链接 ------------------------------
   * 分享给控制台之外的人：对方只能打开这一个产物，需要输入这里设定的密码；
   * 输对后链接绑定那台设备，转发给别人也打不开（可在这里重置设备或撤销）。 */
  const SHARE_EXPIRY = [["7", _t("7 天")], ["30", _t("30 天")], ["90", _t("90 天")], ["", _t("不限")]];
  const SHARE_DEVICES = [["1", _t("1 台")], ["2", _t("2 台")], ["3", _t("3 台")]];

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
      btn.replaceChildren(...piMark("check", _t("已复制")));
    } catch { btn.textContent = _t("复制失败"); }
    setTimeout(() => { btn.textContent = old; }, 1500);
  }

  function randomPassword() {
    const digits = new Uint32Array(1);
    crypto.getRandomValues(digits);
    return String(digits[0] % 1000000).padStart(6, "0");
  }

  const fmtTime = (iso) => { if (!iso) return ""; const d = new Date(iso); return (d.getMonth() + 1) + "-" + String(d.getDate()).padStart(2, "0") + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

  function openShareDialog(item) {
    const dialog = h("dialog", { class: "share-dialog", "aria-label": _t("分享 ") + item.name, closedby: "any", onclose: () => dialog.remove() });
    const state = { shares: null, error: "", created: null, busy: false };
    const password = h("input", { type: "text", name: "share-password", value: randomPassword(), maxlength: "64", autocomplete: "off", spellcheck: "false", required: true });
    const label = h("input", { type: "text", name: "share-label", maxlength: "40", placeholder: _t("例如：家人或朋友"), autocomplete: "off" });
    const expiry = h("select", { name: "share-expiry" }, SHARE_EXPIRY.map(([v, t]) => h("option", { value: v, ...(v === "30" ? { selected: true } : {}) }, t)));
    const devices = h("select", { name: "share-devices" }, SHARE_DEVICES.map(([v, t]) => h("option", { value: v }, t)));
    const body = h("div", { class: "share-dialog__body" });

    async function refresh() {
      try { state.shares = (await api("/api/artifact-shares?artifact=" + encodeURIComponent(item.id))).shares; state.error = ""; }
      catch (error) { state.error = error?.message || _t("读取分享失败"); }
      draw();
    }

    async function act(share, action, confirmText) {
      if (confirmText && !confirm(confirmText)) return;
      try { await api("/api/artifact-shares/" + encodeURIComponent(share.id) + "/" + action, { method: "POST", body: "{}" }); }
      catch (error) { state.error = error?.message || _t("操作失败"); }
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
      } catch (error) { state.error = error?.message || _t("生成失败"); }
      state.busy = false;
      await refresh();
    }

    function shareRow(share) {
      const status = share.status === "active" ? _t("有效") : share.status === "revoked" ? _t("已撤销") : _t("已过期");
      const meta = [
        _t("设备 ") + share.devices.length + "/" + share.maxDevices,
        _t("打开 ") + share.opens + _t(" 次"),
        share.lastOpenAt ? _t("最近 ") + fmtTime(share.lastOpenAt) : _t("还没打开过"),
        share.expiresAt ? _t("到期 ") + fmtTime(share.expiresAt) : _t("不限期"),
      ].join(" · ");
      const link = share.inviteUrl || share.url;
      const copyBtn = h("button", { class: "btn small", type: "button", onclick: (ev) => copyText(link, ev.currentTarget) }, _t("复制链接"));
      return h("li", { class: "share-row share-row--" + share.status },
        h("div", { class: "share-row__head" },
          h("strong", {}, share.label || _t("未备注")),
          h("span", { class: "share-status share-status--" + share.status }, status),
          h("span", { class: "muted small" }, _t("创建于 ") + fmtTime(share.createdAt))),
        h("div", { class: "muted small" }, meta),
        h("div", { class: "muted small" }, share.inviteUrl ? _t("复制的链接里带着密码，对方打开点一下「进入」就行") : _t("这条链接没存密码，要带密码请重新生成一条")),
        share.blockedDevices ? h("div", { class: "share-warn small" }, _t("⚠ 有 ") + share.blockedDevices + _t(" 次在其他设备上输对了密码但被拦下（链接可能被转发了）")) : null,
        h("div", { class: "share-row__actions" },
          share.status === "active" ? [
            copyBtn,
            share.devices.length ? h("button", { class: "btn small", type: "button", onclick: () => act(share, "reset-devices", _t("重置后，已绑定的设备需要重新输入密码，先输对的设备重新占用名额。确定吗？")) }, _t("重置设备")) : null,
            h("button", { class: "btn small danger", type: "button", onclick: () => act(share, "revoke", _t("撤销后这个链接立刻失效，不能恢复。确定吗？")) }, _t("撤销")),
          ] : h("button", { class: "btn small", type: "button", onclick: () => act(share, "delete") }, _t("删除记录"))));
    }

    function draw() {
      const created = state.created;
      const invite = created && (created.share.inviteUrl || created.share.url);
      const createdBox = created ? h("div", { class: "share-created", role: "status" },
        h("strong", {}, _t("邀请链接已生成")),
        h("code", { class: "share-created__url" }, invite),
        h("div", { class: "share-created__pw" }, _t("密码："), h("b", {}, created.password)),
        h("div", { class: "share-row__actions" },
          h("button", { class: "btn small primary", type: "button", onclick: (ev) => copyText(item.name + "：" + invite + _t("\n（只能在 ") + created.share.maxDevices + _t(" 台设备上打开，请不要转发）"), ev.currentTarget) }, _t("复制链接"))),
        h("p", { class: "muted small" }, _t("密码已经放在链接里，对方打开点一下「进入」就进来了；密码也记在本机，随时能在下面再复制这条链接。"))) : null;
      const list = state.shares === null
        ? h("p", { class: "muted small", role: "status" }, _t("正在读取…"))
        : state.shares.length
          ? h("ul", { class: "share-list" }, state.shares.map(shareRow))
          : h("p", { class: "muted small" }, _t("还没有分享过。"));
      body.replaceChildren(...[
        h("form", { class: "share-form", onsubmit: create },
          h("label", {}, h("span", {}, _t("访问密码")), h("div", { class: "share-form__pw" }, password,
            h("button", { class: "btn small", type: "button", onclick: () => { password.value = randomPassword(); } }, _t("换一个")))),
          h("label", {}, h("span", {}, _t("给谁（备注，可不填）")), label),
          h("div", { class: "share-form__row" },
            h("label", {}, h("span", {}, _t("有效期")), expiry),
            h("label", {}, h("span", {}, _t("可用设备")), devices)),
          h("p", { class: "muted small" }, _t("链接里会带上这个密码：对方打开后密码框已经填好，点「进入」才登录。输对后链接和那台设备绑定（最多「可用设备」台），转发给别人也打不开；对方看不到控制台，也不能再分享。你自己打开也会占用设备名额，可以随时重置。")),
          state.error ? h("p", { class: "field-error", role: "alert" }, state.error) : null,
          h("button", { class: "btn primary", type: "submit", disabled: state.busy }, state.busy ? _t("正在生成…") : _t("生成分享链接"))),
        createdBox,
        h("h3", { class: "share-dialog__sub" }, _t("已分享的链接")),
        list].filter(Boolean));
    }

    dialog.append(
      h("header", { class: "share-dialog__head" },
        h("strong", {}, _t("分享 ") + item.emoji + " " + item.name),
        h("button", { class: "btn small", type: "button", onclick: () => dialog.close() }, _t("关闭"))),
      body);
    draw();
    document.body.append(dialog);
    dialog.showModal();
    void refresh();
  }

  /* 搜索框常驻在页头下面一行：不再需要右上角放大镜开关，输入即过滤所有分类段。 */
  function renderSearchRow() {
    const input = h("input", { type: "search", value: LIBRARY.query, placeholder: _t("搜索产物、分类名"), "aria-label": _t("搜索产物、分类名"),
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
  const SORTS = [{ id: "updated", name: _t("最近更新") }, { id: "opened", name: _t("最近打开") }, { id: "name", name: _t("名称排序") }];
  const VIEWS = [{ id: "cards", name: _t("卡片视图") }, { id: "list", name: _t("列表视图") }];
  function fillFilterMenu(menu, close) {
    const current = activeCategory(categories());
    const radio = (option, checked, pick) => h("button", { type: "button", class: "pi-menu-item", role: "menuitemradio", "aria-checked": String(checked), onclick: () => { close(); pick(); } }, option.name);
    menu.replaceChildren(
      h("div", { class: "artifact-filter-menu__label", role: "presentation" }, _t("排序")),
      ...SORTS.map((option) => radio(option, LIBRARY.sort === option.id, () => { LIBRARY.sort = option.id; refreshLibrary(); })),
      ...(categoryHasFiles(current) ? [
        h("div", { class: "pi-menu-sep", role: "separator" }),
        h("div", { class: "artifact-filter-menu__label", role: "presentation" }, _t("显示方式")),
        ...VIEWS.map((option) => radio(option, LIBRARY.view === option.id, () => {
          LIBRARY.view = option.id;
          try { localStorage.setItem(VIEW_KEY, option.id); } catch { /* 仍可使用 */ }
          document.querySelector(".artifact-library")?.classList.toggle("is-list", option.id === "list");
        })),
      ] : []),
      h("div", { class: "pi-menu-sep", role: "separator" }),
      h("button", { type: "button", class: "pi-menu-item", role: "menuitem", onclick: () => { close(); window.piArtifactCategoryBrowser?.openManager?.(); } }, _t("管理分类…")));
  }
  function placeFilterMenu(button, menu) {
    const pad = 8, gap = 6;
    const r = button.getBoundingClientRect(), vw = document.documentElement.clientWidth || window.innerWidth;
    const w = Math.min(menu.getBoundingClientRect().width, vw - pad * 2);
    menu.style.left = `${Math.round(Math.min(Math.max(r.right - w, pad), vw - pad - w))}px`;
    menu.style.top = `${Math.round(r.bottom + gap)}px`;
    menu.style.maxHeight = `${Math.max(160, window.innerHeight - pad - (r.bottom + gap))}px`;
  }
  function filterControl(fill = fillFilterMenu) {
    const icon = h("span", { "aria-hidden": "true" });
    icon.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5" fill="var(--surface)"/><circle cx="15" cy="17" r="2.5" fill="var(--surface)"/></svg>';
    const menu = h("div", { id: "artifact-filter-menu", class: "pi-menu artifact-filter-menu", popover: "auto", role: "menu", "aria-label": _t("筛选与排序") });
    const button = h("button", { type: "button", class: "btn small ghost artifact-filter-btn", title: _t("筛选与排序"), "aria-label": _t("筛选与排序"), "aria-haspopup": "menu", "aria-expanded": "false", "aria-controls": "artifact-filter-menu" }, icon);
    const close = () => { if (menu.hidePopover) { try { menu.hidePopover(); } catch { /* 已关 */ } } else { menu.hidden = true; button.setAttribute("aria-expanded", "false"); } };
    if (menu.showPopover) {
      button.setAttribute("popovertarget", "artifact-filter-menu");
      // 点击监听先于 popovertarget 的默认动作执行：打开前按当前分类现画菜单
      button.addEventListener("click", () => { if (!menu.matches(":popover-open")) fill(menu, close); });
      menu.addEventListener("toggle", (ev) => {
        const open = ev.newState === "open";
        button.setAttribute("aria-expanded", String(open));
        if (!open) return;
        placeFilterMenu(button, menu);
        menu.querySelector('select, [aria-checked="true"], .pi-menu-item')?.focus({ preventScroll: true });
      });
    } else {
      menu.hidden = true;
      button.addEventListener("click", () => {
        if (menu.hidden) { fill(menu, close); menu.hidden = false; button.setAttribute("aria-expanded", "true"); placeFilterMenu(button, menu); } else close();
      });
    }
    return [button, menu];
  }
  /* 页头：标题 + 右上角「筛选」（搜索框常驻在下面，不再有放大镜开关）。产物库不是小程序，右上角没有胶囊；
   * 回会话列表走底部「会话」条（session-drawer.js）。这两点是 PT-01 对产物库主页的已裁定例外（2026-12-10）。 */
  function artifactPageHead() {
    const lead = h("div", { class: "artifact-page-lead" }, h("h1", {}, _t("产物库")));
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
    if (!value) return _t("全部分类");
    if (value === "uncategorized") return _t("未分类");
    const category = api?.categoryById(value);
    if (!category) return _t("全部分类");
    const parent = category.parentId ? api.categoryById(category.parentId) : null;
    return parent ? `${catName(parent)} / ${catName(category)}` : catName(category);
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
    img.addEventListener("error", () => box.replaceChildren(h("span", { class: "artifact-preview-missing muted small" }, _t("预览暂不可用"), h("br"), _t("点开查看说明"))), { once: true });
    box.append(img);
    return box;
  }

  function collectionDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat(_tlang(), { timeZone: _tzone(), month: "numeric", day: "numeric" }).format(d);
  }

  function renderCollectionCard(item, list) {
    const kind = window.piArtifactCollect?.kindLabel?.(item.kind) || _t("产物");
    const open = () => openCollectionItem(item, list);
    const caption = h("span", { class: "artifact-collection-caption" },
      h("span", { class: "artifact-collection-title" }, item.title),
      h("span", { class: "artifact-collection-meta" }, kind, item.updatedAt ? " · " + collectionDate(item.updatedAt) : ""));
    // 文档缩略图自身是可聚焦按钮，避免嵌套按钮；标题也可打开同一预览。
    if (item.kind === "document") return h("article", { class: "card artifact-collection-card" }, collectionThumb(item),
      h("button", { class: "artifact-collection-open", type: "button", onclick: open, "aria-label": _t("浏览 {title}", { title: item.title }) }, caption));
    return h("article", { class: "card artifact-collection-card" },
      h("button", { class: "artifact-collection-open", type: "button", "aria-label": _t("浏览 {title}", { title: item.title }), onclick: open }, collectionThumb(item), caption));
  }

  /* 首页里的图片 / 文档用 56px 行卡（图标 + 名称 + 类型与时间），比大缩略图卡省一半高度；
   * 单分类页仍用缩略图卡 / 列表视图。 */
  function renderCollectionRow(item, list) {
    const kind = window.piArtifactCollect?.kindLabel?.(item.kind) || _t("产物");
    const meta = [kind, item.updatedAt ? collectionDate(item.updatedAt) : ""].filter(Boolean).join(" · ");
    return h("button", { class: "card artifact-file-row", type: "button", "aria-label": _t("浏览 {title}", { title: item.title }), onclick: () => openCollectionItem(item, list) },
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
          locateLabel: _t("回到会话"),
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
    if (!ref || typeof openFilePreview !== "function") { toast(_t("这个产物暂时打不开（原会话文件可能已删除）"), { tone: "warn" }); return; }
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
      evalIds.length ? window.piEvalArtifacts?.renderSection({ name: _t("评测产物"), description: "" }, { suiteIds: evalIds, hideFilter: true, query: LIBRARY.query, sort: LIBRARY.sort, plain: true }) : null,
      !count ? h("p", { class: "card muted small", role: "status" }, LIBRARY.query ? _t("没有找到匹配的产物，试试其他关键词或分类。") : _t("这个分类下还没有产物。")) : null,
    ];
  }

  // PC 与手机共用目录、打开记录及原文件查看器。桌面独立记住布局，避免把手机默认卡片改成列表。
  const desktopWidth = window.matchMedia?.("(min-width: 761px)");
  const DESK_VIEW_KEY = "pi-artifact-desktop-view:v1";
  const desk = { category: "", child: "", query: "", view: "list", sort: "updated", expanded: new Set(), selected: "" };
  try { if (localStorage.getItem(DESK_VIEW_KEY) === "cards") desk.view = "cards"; } catch { /* 仅本页有效 */ }

  // 每个产物只生成一个条目。一级分类同时索引子类，目录里的游戏和评测按用户整理后的引用归属。
  function desktopCatalog() {
    const tree = collections().categories || [];
    const byId = new Map(tree.map(c => [c.id, c]));
    const refs = new Map();
    for (const c of tree) for (const ref of c.catalogRefs || []) {
      if (!refs.has(ref)) refs.set(ref, []);
      refs.get(ref).push(c.id);
    }
    const tabs = categories();
    const labels = new Map([...tree, ...tabs].map(c => [c.id, catName(c)]));
    const entries = [];
    const counts = new Map();
    const query = desk.query.trim().toLocaleLowerCase();
    const recent = new Map(recentVisits().map(r => [r.kind + ":" + r.id, r.at]));
    function add(kind, item, ids, group, ...terms) {
      if (!ids?.length) return;
      const groups = new Set(ids);
      for (const id of ids) {
        const parent = byId.get(id)?.parentId;
        if (parent) groups.add(parent);
      }
      const title = item.name || item.title;
      if (query && ![title, item.summary, ...terms, ...Array.from(groups, id => labels.get(id))]
        .filter(Boolean).join(" ").toLocaleLowerCase().includes(query)) return;
      for (const id of groups) counts.set(id, (counts.get(id) || 0) + 1);
      const key = kind + ":" + item.id;
      entries.push({ kind, item, groups, group, key, title, opened: recent.get(key) || 0,
        updated: Date.parse(item.updatedAt || item.createdAt) || 0 });
    }
    const apps = navApps();
    for (const app of apps) add("app", app, ["apps"], "apps", app.title);
    const managed = !!collections().catalogRefsSeen;
    for (const game of items()) {
      const tool = game.category === "apps";
      if (tool && apps.some(app => app.id === game.id)) continue;
      const ids = tool || !managed ? [game.category] : refs.get("game:" + game.id);
      add("game", game, ids, tool ? "apps" : game.category, ...(game.tags || []));
    }
    for (const file of collectionItems()) {
      add("collection", file, file.categoryIds?.length ? file.categoryIds : ["uncategorized"], "files",
        file.source?.sessionTitle, window.piArtifactCollect?.kindLabel?.(file.kind));
    }
    const evalTab = tabs.find(c => c.kind === "eval");
    const evaluations = window.piEvalArtifacts?.state();
    const hasEvals = managed ? [...refs.keys()].some(k => k.startsWith("eval:")) : !!evalTab;
    if (hasEvals && evaluations && !evaluations.data && !evaluations.error && !evaluations.loading) void window.piEvalArtifacts.load();
    for (const suite of evaluations?.data?.suites || []) {
      const ids = managed ? refs.get("eval:" + suite.id) : evalTab && [evalTab.id];
      for (const task of suite.cases) {
        const updatedAt = (task.results || []).reduce((last, result) => result.createdAt > last ? result.createdAt : last, "");
        add("eval", { ...task, id: suite.id + "/" + task.id, suiteName: suite.name, updatedAt }, ids, "evals", suite.name);
      }
    }
    if (!labels.has(desk.category)) desk.category = "";
    const children = tree.filter(c => c.parentId && c.parentId === desk.category && counts.has(c.id));
    if (!children.some(c => c.id === desk.child)) desk.child = "";
    const scope = desk.child || desk.category;
    const visible = entries.filter(entry => !scope || entry.groups.has(scope));
    visible.sort((a, b) => desk.sort === "name" ? a.title.localeCompare(b.title, _tlang())
      : desk.sort === "opened" ? b.opened - a.opened : b.updated - a.updated);
    return { tabs, children, counts, visible, total: entries.length, evalState: hasEvals ? evaluations : null };
  }

  function desktopTime() {
    const options = { timeZone: _tzone(), month: "numeric", day: "numeric" };
    const day = new Intl.DateTimeFormat(_tlang(), { ...options, year: "numeric" });
    const short = new Intl.DateTimeFormat(_tlang(), options);
    const clock = new Intl.DateTimeFormat(_tlang(), { timeZone: _tzone(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const today = day.format(Date.now()), yesterday = day.format(Date.now() - 86400000);
    return at => !at ? "—" : day.format(at) === today ? _t("今天") + " " + clock.format(at)
      : day.format(at) === yesterday ? _t("昨天") + " " + clock.format(at) : short.format(at);
  }

  function desktopRecent(open) {
    const visits = recentVisits().map(resolveRecent).filter(Boolean);
    const card = item => {
      const game = item.kind === "game" && findItem(item.id);
      const app = item.kind === "app" || game?.category === "apps";
      const miniId = game ? "artifact:" + game.category + "/" + game.id : app ? item.id : "";
      const tile = h("button", { type: "button", class: "artifact-desk-visit", title: item.title, onclick: event => {
        if (afterNavHold()) return;
        event.currentTarget.closest("dialog")?.close();
        if (item.fileKind && open(item.kind + ":" + item.id)) return;
        item.open();
      } },
      h("span", { class: "artifact-icon-wrap" }, makeAppGlyph(item),
        miniId && window.piRouter?.isSuspended?.(miniId) ? h("span", { class: "artifact-icon-dot is-alive", title: _t("后台保活中") }) : null),
      h("span", {}, h("b", { class: "artifact-desk-long" }, item.title), h("small", { class: "artifact-desk-long" }, app ? _t("应用") : item.label)));
      if (miniId) attachNavHold(tile, { kind: item.kind, id: item.id, item: game });
      return tile;
    };
    const section = h("section", { class: "artifact-desk-recent", hidden: !visits.length });
    const history = () => {
      const dialog = h("dialog", { class: "pi-dialog artifact-desk-history", closedby: "any", "aria-label": _t("最近打开") },
        h("div", { class: "artifact-desk-line" }, h("h2", {}, _t("最近打开")),
          h("button", { type: "button", autofocus: "", onclick: () => dialog.close() }, _t("关闭"))),
        visits.map(card));
      if (!("closedBy" in dialog)) dialog.addEventListener("click", event => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
      });
      dialog.addEventListener("close", () => {
        dialog.remove();
        if (section.isConnected && dialog.hasAttribute("data-refresh")) section.closest(".artifact-desktop")?.refreshCatalog();
      }, { once: true });
      section.append(dialog);
      dialog.showModal();
    };
    section.append(h("div", { class: "artifact-desk-line" }, h("h2", {}, _t("最近打开")),
      h("button", { type: "button", onclick: history }, _t("查看全部"))),
    h("div", { class: "artifact-desk-visits" }, visits.slice(0, 4).map(card)));
    return section;
  }

  function desktopFiles(list, open) {
    const cards = desk.view === "cards";
    const full = h("div", { class: cards ? "artifact-desk-cards" : "artifact-desk-rows" });
    if (!cards) full.append(h("div", { class: "artifact-desk-row artifact-desk-labels", "aria-hidden": "true" },
      h("span", {}, _t("类型")), h("span", {}, _t("名称")), h("span", { class: "artifact-desk-source" }, _t("来源会话")), h("span", {}, _t("更新时间"))));
    for (const entry of list) {
      const { item, title, key, source, time } = entry;
      const thumb = cards && item.kind === "image" ? window.piArtifactCollect?.itemUrl?.(item, "thumb") : "";
      const type = entry.kind === "eval" ? _t("评测") : window.piArtifactCollect?.kindLabel?.(item.kind);
      const node = h("button", { type: "button", class: cards ? "artifact-desk-card" : "artifact-desk-row", "data-artifact-key": key,
        title, "aria-label": [type, title, source, time].filter(Boolean).join(" · "), "aria-pressed": "false", onclick: () => open(key) },
      makeAppGlyph({ fileKind: entry.kind === "eval" ? "eval" : item.kind, thumb }),
      h("span", { class: "artifact-desk-long" }, title), h("small", { class: "artifact-desk-source artifact-desk-long" }, source), h("small", {}, time));
      entry.node = node;
      full.append(node);
    }
    return full;
  }

  // 每次切换创建独立内容节点，异步返回的旧文档不会写到当前文件里。
  function desktopContent(entry) {
    const { item, source, time, title } = entry;
    const body = h("div", { class: "artifact-desk-body" });
    const article = h("article", {}, h("h2", { class: "artifact-desk-long" }, title),
      h("small", { class: "artifact-desk-long" }, [source, time].filter(Boolean).join(" · ")), body);
    const failed = () => body.replaceChildren(h("p", { role: "status" }, _t("预览暂不可用")));
    if (entry.kind === "eval") {
      body.append(h("p", {}, item.summary), h("p", {}, item.prompt));
      return article;
    }
    const collect = window.piArtifactCollect;
    const url = collect?.itemUrl?.(item, item.kind === "video" ? "preview" : "view");
    if (!url) failed();
    else if (item.kind === "image") body.append(h("img", { src: url, alt: title, onerror: failed }));
    else if (item.kind === "video") body.append(h("video", { src: url, controls: "", playsinline: "", preload: "metadata", onerror: failed }));
    else {
      const ref = collect.sourceRef(item.source);
      const context = { sessionId: item.source.sessionId, artifactSource: item.source };
      if (!ref || typeof docThumbUrl !== "function") failed();
      else if (/\.html?$/i.test(ref.path)) {
        body.append(h("iframe", { title, sandbox: "allow-scripts", referrerpolicy: "no-referrer", src: collect.itemUrl(item) }));
      } else {
        body.append(h("small", { role: "status" }, _t("预览中…")));
        api(docThumbUrl(ref, context, "/file-preview")).then(data => {
          if (!body.isConnected) return;
          if (data?.mode !== "text" || typeof data.text !== "string") return failed();
          const dir = ref.path.includes("/") ? ref.path.slice(0, ref.path.lastIndexOf("/")) || "/" : "";
          const doc = typeof rtMarkdown === "function"
            ? rtMarkdown(data.text, { ...context, baseDir: dir, foldCode: false, docThumbs: false, document: true })
            : h("p", {}, data.text);
          body.replaceChildren(doc);
          if (data.truncated) body.prepend(h("small", {}, _t("文件较大，仅显示前 1 MB")));
        }).catch(failed);
      }
    }
    return article;
  }

  function desktopLibrary() {
    const tabs = h("div", { class: "artifact-desk-tabs inpage-tabs", role: "group", "aria-label": _t("分类") });
    const stream = h("div", { class: "artifact-desk-stream artifact-groups" });
    const content = h("div", { class: "artifact-desk-content" });
    const position = h("span", { "aria-live": "polite" });
    const move = delta => show(files[index + delta]?.key);
    const prev = h("button", { type: "button", onclick: () => move(-1) }, _t("上一份"));
    const next = h("button", { type: "button", onclick: () => move(1) }, _t("下一份"));
    const preview = h("aside", { class: "artifact-desk-preview", hidden: "", "aria-label": _t("文件预览") },
      h("div", { class: "artifact-desk-line" }, h("button", { type: "button", onclick: enlarge }, _t("放大查看")),
        h("button", { type: "button", onclick: () => show("") }, _t("关闭预览"))),
      content, h("div", { class: "artifact-desk-line artifact-desk-pager" }, prev, position, next));
    const searchText = _t("搜索产物、分类或来源会话");
    const input = h("input", { type: "search", "data-key": "artifact-desk-search", value: desk.query, placeholder: searchText, "aria-label": searchText, autocomplete: "off",
      oninput: event => { if (!event.isComposing) search(); }, oncompositionend: search,
      onkeydown: event => {
        if (event.key !== "Escape" || event.isComposing || !input.value) return;
        event.preventDefault();
        input.value = "";
        search();
      } });
    const searchIcon = h("span", { "aria-hidden": "true" });
    searchIcon.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 5.25 5.25"/></svg>';
    const [filter, menu] = filterControl(fillOptions);
    filter.append(h("span", {}, _t("筛选与排序")));
    filter.setAttribute("aria-haspopup", "dialog");
    menu.setAttribute("role", "dialog");
    const root = h("section", { class: "artifacts-page artifact-library artifact-desktop" },
      h("header", { class: "artifact-page-head page-navigation-head" },
        h("div", { class: "artifact-page-lead" }, h("h1", {}, _t("产物库"))),
        h("search", {}, h("label", { class: "artifact-library-search" }, searchIcon, input)), filter, menu),
      tabs, h("div", { class: "artifact-desk-work" }, stream, preview));
    let files = [], index = -1, previewVersion = "";
    function search() {
      if (desk.query === input.value) return;
      desk.query = input.value;
      desk.child = desk.selected = "";
      draw();
      window.scrollTo(0, 0);
    }
    function choose(id, child = false) {
      desk.selected = "";
      desk.child = child ? id : "";
      if (!child) desk.category = id;
      desk.expanded.clear();
      draw();
      window.scrollTo(0, 0);
      const target = (child ? stream : tabs).querySelector('button[aria-pressed="true"]');
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    function setView(view) {
      desk.view = view;
      try { localStorage.setItem(DESK_VIEW_KEY, view); } catch { /* 仅本页有效 */ }
      draw();
    }
    function fillOptions(panel, close) {
      const select = (label, choices, value, pick) => h("label", {}, label,
        h("select", { onchange: event => { close(); pick(event.target.value); } },
          choices.map(o => h("option", { value: o.id, selected: o.id === value }, o.name))));
      const rows = [select(_t("排序"), SORTS, desk.sort, value => { desk.sort = value; draw(); })];
      if (files.length) rows.push(select(_t("文件视图"), VIEWS, desk.view, setView));
      rows.push(h("button", { type: "button", class: "pi-menu-item", onclick: () => { close(); window.piArtifactCategoryBrowser?.openManager?.(); } }, _t("管理分类")));
      panel.replaceChildren(...rows);
    }
    function enlarge() {
      const entry = files[index];
      if (!entry) return;
      content.querySelector("video")?.pause();
      if (entry.kind === "eval") location.hash = "#/artifacts/evals/" + entry.item.id;
      else openCollectionItem(entry.item, files.filter(f => f.kind === "collection").map(f => f.item));
    }
    function show(key, restore = false) {
      const target = files.findIndex(f => f.key === key);
      if (key && target < 0) return false;
      const entry = files[target], old = files[index];
      const anchor = entry?.node || old?.node;
      const y = anchor?.getBoundingClientRect().top;
      old?.node.setAttribute("aria-pressed", "false");
      index = target;
      desk.selected = key;
      preview.hidden = !entry;
      if (entry) {
        entry.node.setAttribute("aria-pressed", "true");
        position.textContent = (index + 1) + " / " + files.length;
        prev.disabled = index === 0;
        next.disabled = index === files.length - 1;
        const version = JSON.stringify([key, entry.title, entry.source, entry.updated]);
        if (previewVersion !== version) {
          content.replaceChildren(desktopContent(entry));
          previewVersion = version;
          content.scrollTop = 0;
        }
        if (!restore) {
          noteRecent(entry.kind, entry.item.id);
          // 从最近打开进入时，原入口会因排序而被换掉。
          if (document.activeElement === document.body) entry.node.focus({ preventScroll: true });
        }
      } else {
        content.replaceChildren();
        previewVersion = "";
      }
      // 列表、卡片或缩窄的应用区会因分栏重排。以当前行锚定滚动，翻页只在必要时跟随。
      if (!restore && anchor) {
        const desired = entry ? Math.max(80, Math.min(y, innerHeight - anchor.offsetHeight - 48)) : y;
        window.scrollBy(0, anchor.getBoundingClientRect().top - desired);
        if (!entry) anchor.focus({ preventScroll: true });
      }
      return true;
    }
    function draw() {
      const { tabs: cats, children, counts, visible, total, evalState } = desktopCatalog();
      const home = !desk.category && !desk.query.trim();
      const tab = (c, child = false) => h("button", { type: "button", "data-group": c.id,
        "aria-pressed": String(c.id === (child ? desk.child : desk.category)), onclick: () => choose(c.id, child) },
        catName(c), c.id && !child ? h("span", {}, counts.get(c.id) || 0) : null);
      tabs.replaceChildren(tab({ id: "", name: _t("全部") }), ...cats.map(c => tab(c)));
      const blocks = [];
      if (children.length) blocks.push(h("div", { class: "inpage-tabs artifact-desk-sub", role: "group", "aria-label": _t("二级分类") },
        tab({ id: "", name: _t("全部子类") }, true), children.map(c => tab(c, true))));
      if (home) blocks.push(desktopRecent(show));
      const samples = !desk.category ? renderSamples(desk.query) : null;
      const size = visible.length + (samples?.querySelectorAll("[data-sample-id]").length || 0);
      if (desk.query.trim() && size) blocks.push(h("div", { role: "status", class: "artifact-desk-result" }, _t("找到 {n} 项", { n: size })));
      const groups = new Map();
      for (const entry of visible) {
        if (!groups.has(entry.group)) groups.set(entry.group, []);
        groups.get(entry.group).push(entry);
      }
      const time = desktopTime();
      files = [...(groups.get("files") || []), ...(groups.get("evals") || [])];
      for (const entry of files) {
        entry.source = entry.item.source?.sessionTitle || entry.item.suiteName || "";
        entry.time = time(entry.updated);
      }
      function group(id, title, fileGroup = false) {
        let rows = groups.get(id);
        if (!rows) return;
        const head = !desk.category || groups.size > 1 ? h("div", { class: "artifact-desk-line" }, h("h2", {}, title)) : null;
        if (fileGroup && head && (id === "files" || !groups.has("files"))) {
          head.append(h("button", { type: "button", onclick: () => setView(desk.view === "list" ? "cards" : "list") },
            desk.view === "list" ? _t("卡片视图") : _t("列表视图")));
        }
        if (home && !fileGroup && rows.length > 8) {
          const expanded = desk.expanded.has(id);
          head.append(h("button", { type: "button", "aria-expanded": String(expanded), onclick: () => {
            if (expanded) desk.expanded.delete(id); else desk.expanded.add(id);
            draw();
            root.querySelector("#artifact-group-" + CSS.escape(id) + " .artifact-desk-line button")?.focus({ preventScroll: true });
          } }, expanded ? _t("收起") : _t("展开全部")));
          if (!expanded) rows = rows.slice(0, 8);
        }
        const body = fileGroup ? desktopFiles(rows, show)
          : h("div", { class: "artifact-icon-grid" + (id === "apps" ? " artifact-app-grid" : "") },
            rows.map(e => e.kind === "app" ? renderAppTile(e.item) : renderCard(e.item)));
        blocks.push(h("section", { class: "artifact-group", id: "artifact-group-" + id, "aria-label": title }, head, body));
      }
      group("apps", _t("应用"));
      group("files", _t("文件"), true);
      for (const category of catalogCategories()) {
        if (category.kind !== "eval" && category.id !== "apps") group(category.id, catName(category));
      }
      group("evals", _t("评测产物"), true);
      if (samples) blocks.push(samples);
      const focus = cats.find(c => c.id === desk.category);
      if (evalState && !evalState.data && (!focus || focus.kind === "eval" || catalogRefs(focus, desk.child).some(ref => ref.startsWith("eval:")))) {
        blocks.push(evalState.error ? h("div", { role: "alert" }, _t("评测产物加载失败：") + evalState.error,
          h("button", { type: "button", onclick: () => window.piEvalArtifacts.load({ force: true }) }, _t("重试")))
          : h("small", { role: "status" }, _t("正在加载评测产物…")));
      } else if (!size) {
        const other = desk.category && total;
        blocks.push(h("div", { class: "artifact-desk-result", role: "status" },
          desk.query.trim() ? _t("没有找到匹配的产物。") : _t("这个分类下还没有产物。"),
          other ? h("button", { type: "button", onclick: () => choose("") }, _t("查看全部分类"))
            : desk.query.trim() ? h("button", { type: "button", onclick: () => { input.value = ""; search(); input.focus(); } }, _t("清空搜索")) : null));
      }
      stream.replaceChildren(...blocks);
      if (root.isConnected) window.piSegSync?.();
      index = -1;
      if (!show(desk.selected, true)) show("", true);
    }
    root.refreshRecent = () => {
      const recent = stream.querySelector(".artifact-desk-recent");
      if (recent && !recent.querySelector("dialog[open]")) recent.replaceWith(desktopRecent(show));
    };
    root.refreshCatalog = () => {
      const history = root.querySelector("dialog[open]");
      if (history) history.setAttribute("data-refresh", "");
      else draw();
    };
    root.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && !preview.hidden &&
        !root.querySelector("dialog[open], [aria-expanded=true].artifact-filter-btn") && !event.target.closest("input,select,textarea")) show("");
    });
    draw();
    return root;
  }

  function renderArtifacts() {
    syncEnterRefresh();
    if (!STATE.collections && window.piArtifactCollect && !STATE.loading) {
      void window.piArtifactCollect.load().then((data) => { STATE.collections = data; repaint(); }).catch(() => {});
    }
    if (ui.artifactEval) return window.piEvalArtifacts ? window.piEvalArtifacts.renderRoute(ui.artifactEval) : h("section", { class: "card" }, h("p", { role: "status" }, _t("正在加载评测产物…")));
    if (!STATE.catalog && !STATE.loading) void loadArtifacts();
    const open = ui.artifactGame;
    if (open && open.category === "samples") return renderSampleRoute(open.id);
    if (open) {
      const item = findItem(open.id);
      if (!item) {
        return h("section", { class: "card" },
          h("p", { class: "field-error", role: "alert" }, STATE.loading ? _t("正在加载…") : _t("没有这个产物。")),
          h("button", { class: "btn", type: "button", onclick: () => { location.hash = "#/artifacts"; } }, _t("返回产物")));
      }
      return renderPlayer(item);
    }
    if (STATE.error) {
      return h("section", { class: "artifacts-page" }, ...artifactPageHead(),
        h("div", { class: "card" },
          h("p", { class: "field-error", role: "alert" }, _t("产物加载失败：") + STATE.error),
          h("button", { class: "btn", type: "button", onclick: () => { void loadArtifacts({ force: true }); } }, _t("重试"))));
    }
    if (!STATE.catalog) return h("section", { class: "artifacts-page" }, ...artifactPageHead(), h("p", { class: "card", role: "status" }, _t("正在加载产物…")));

    if (desktopWidth?.matches) {
      // 目录轮询只更新列表。保持同一节点，避免打断视频、网页预览或正在输入的搜索。
      const mounted = document.querySelector("#main > .artifact-desktop");
      if (!mounted) return desktopLibrary();
      mounted.refreshCatalog();
      return mounted;
    }
    const cats = categories();
    const focus = activeCategory(cats);
    if (recentVisits().some((r) => r.kind === "eval") && !window.piEvalArtifacts?.state().data) void window.piEvalArtifacts?.load();
    return h("section", { class: "artifacts-page artifact-library" + (LIBRARY.view === "list" ? " is-list" : "") }, ...artifactPageHead(),
      renderSearchRow(), renderRecent(),
      ...(focus
        ? [renderFocusBar(focus), h("div", { class: "artifact-focus-body", "data-category-panel": "" }, categoryBody(focus))]
        : [renderGroupNav(cats), h("div", { class: "artifact-groups" }, ...renderGroups(cats))]));
  }

  /* ------------------------------ 示例作品（v4.35 A5） ------------------------------
   * 可选应用关着时，产物库最后一段列出它的示例：点开全屏试玩，数据是虚构的，关掉就还原；
   * 顶部「正式启用」直接打开这个应用，再跳到正式版。试玩页不进保活舞台——离开就整个丢掉。 */
  let samplePlayer = null;
  const sampleById = (id) => STATE.samples.find((sample) => sample.id === id) || null;

  function renderSamples(query = LIBRARY.query) {
    const q = query.trim().toLocaleLowerCase();
    const list = STATE.samples.filter(sample => [sample.name, sample.summary].join(" ").toLocaleLowerCase().includes(q));
    if (!list.length) return null;
    return h("section", { class: "artifact-section artifact-group artifact-samples", id: "artifact-group-samples", "aria-label": _t("示例作品"), "data-artifact-samples": "" },
      h("div", { class: "artifact-section__head artifact-group-head" },
        h("h2", { class: "artifact-group-title" }, _t("示例作品"), h("span", { class: "artifact-group-count" }, String(list.length)))),
      h("p", { class: "artifact-samples-intro muted small" }, _t("这些应用还没打开。先用虚构数据试玩，喜欢再正式启用。")),
      h("div", { class: "artifact-icon-grid" }, list.map(renderSampleCard)));
  }

  function renderSampleCard(sample) {
    return h("div", { class: "artifact-icon-tile", "data-sample-id": sample.id },
      h("button", {
        class: "artifact-icon-tile__btn", type: "button",
        title: `${sample.name} · ${sample.summary}`,
        "aria-label": _t("试玩 {name}", { name: sample.name }),
        onclick: () => { location.hash = "#/artifacts/samples/" + sample.id; },
      },
      h("span", { class: "artifact-icon-wrap" }, makeAppGlyph({ kind: "game", id: sample.id, title: sample.name, emoji: sample.emoji, base: "/samples/" })),
      h("span", { class: "artifact-icon-label" }, sample.name),
      h("span", { class: "artifact-sample-tag" }, _t("试玩"))));
  }

  function renderSampleRoute(id) {
    const sample = sampleById(id);
    if (!sample) {
      // 已经正式启用了：直接去正式版
      const real = findItem(id);
      if (real) { queueMicrotask(() => { location.replace("#/artifacts/" + real.category + "/" + real.id); }); return h("div", { class: "artifact-stage-placeholder", "aria-hidden": "true" }); }
      return h("section", { class: "card" },
        h("p", { class: "field-error", role: "alert" }, STATE.loading || !STATE.catalog ? _t("正在加载…") : _t("没有这个示例作品。")),
        h("button", { class: "btn", type: "button", onclick: () => { location.hash = "#/artifacts"; } }, _t("返回产物")));
    }
    if (samplePlayer && samplePlayer.id === id && samplePlayer.section.isConnected) { syncSampleBar(); return samplePlayer.section; }
    const src = "/samples/" + encodeURIComponent(id) + "/";
    const status = h("span", { class: "artifact-sample-error", role: "alert" });
    const enable = h("button", { class: "btn primary artifact-sample-enable", type: "button", onclick: () => void enableSample(sample) }, _t("正式启用"));
    const close = h("button", { class: "btn artifact-sample-close", type: "button", "aria-label": _t("关闭试玩"), onclick: closeSample }, _t("关闭"));
    const bar = h("div", { class: "artifact-sample-bar", role: "region", "aria-label": _t("试玩提示") },
      h("span", { class: "artifact-sample-badge" }, _t("示例")),
      h("span", { class: "artifact-sample-note" }, _t("数据是虚构的，关掉就还原")),
      status, enable, close);
    const section = h("section", { class: "artifact-player artifact-player--immersive artifact-sample-player", "aria-label": _t("{name}（示例）", { name: sample.name }), "data-sample-player": id },
      bar,
      h("iframe", { class: "artifact-frame artifact-sample-frame", src, title: _t("{name}（示例）", { name: sample.name }), allow: "fullscreen; autoplay", loading: "eager" }));
    samplePlayer = { id, section, enable, status };
    syncSampleBar();
    return section;
  }

  function syncSampleBar() {
    if (!samplePlayer) return;
    const busy = STATE.enabling === samplePlayer.id;
    samplePlayer.enable.disabled = busy;
    samplePlayer.enable.textContent = busy ? _t("正在启用…") : _t("正式启用");
    samplePlayer.status.textContent = STATE.enableError;
  }

  function closeSample() {
    samplePlayer = null;
    STATE.enableError = "";
    // 和小游戏的 ◉ 一样退回打开它的地方（路由栈记着入口）；没有路由栈时回产物库
    if (window.piRouter?.leaveMiniApp) window.piRouter.leaveMiniApp();
    else location.hash = "#/artifacts";
  }

  async function enableSample(sample) {
    if (STATE.enabling) return;
    STATE.enabling = sample.id; STATE.enableError = "";
    syncSampleBar();
    try {
      const view = await api(`/api/apps/${encodeURIComponent(sample.app)}`, { method: "PUT", body: JSON.stringify({ enabled: true }) });
      samplePlayer = null;
      STATE.samples = STATE.samples.filter((item) => item.app !== sample.app);
      // 先把地址换成正式版，再按新清单刷新一次页面（入口和模块在启动时装配）；没刷新就原地重新加载目录
      history.replaceState(history.state, "", "#/artifacts/" + sample.category + "/" + sample.id);
      if (!window.piApps?.commit?.(view)) {
        STATE.catalog = null; STATE.lastCheck = 0;
        window.dispatchEvent(new HashChangeEvent("hashchange"));
        void loadArtifacts({ force: true });
      }
    } catch (error) {
      STATE.enableError = error?.message || _t("启用失败，请重试");
    } finally {
      STATE.enabling = "";
      syncSampleBar();
    }
  }

  /* ------------------------------ 首页：分类一段段铺开 ------------------------------
   * 分类不再是需要横向滑动切换的导航，而是页面上的分区：从上到下把每个分类各铺成一段，
   * 顶部的 chips 只是跳到对应段的目录（分类多时不用一直往下找）。没有内容的分类整段不出现。 */
  const groupHasContent = (category) => category.kind === "eval"
    ? !!window.piEvalArtifacts?.hasMatch?.(LIBRARY.query)
    : (categoryCount(category, LIBRARY.query) || 0) > 0;

  function renderGroups(cats) {
    const shown = cats.filter(groupHasContent);
    const samples = renderSamples();
    if (shown.length) {
      const groups = shown.map(renderGroup);
      // 示例作品紧跟在「应用」段后面：其余分类可能是用户自建的、也可能很长，固定在这里最好找；没有「应用」段就放最前
      if (samples) groups.splice(shown.findIndex((category) => category.kind === "apps") + 1, 0, samples);
      return groups;
    }
    if (samples) return [samples];
    return [h("p", { class: "card muted small", role: "status" }, _t("没有找到匹配的产物，试试其他关键词。"))];
  }

  function renderGroup(category) {
    const count = categoryCount(category, LIBRARY.query);
    return h("section", { class: "artifact-section artifact-group", id: "artifact-group-" + category.id, "aria-label": catName(category) },
      h("div", { class: "artifact-section__head artifact-group-head" },
        h("h2", { class: "artifact-group-title" }, catName(category), count == null ? null : h("span", { class: "artifact-group-count" }, String(count))),
        h("button", { type: "button", class: "artifact-group-more", "aria-label": _t("查看全部") + catName(category), onclick: () => focusCategory(category.id) },
          count == null ? _t("全部") : _t("全部 ") + count)),
      categoryBody(category, { rows: true }));
  }

  /* 分类快捷导航：一行 chips，点一下跳到对应段（不换内容、不换路由）。分类多时只多出横滑，不用往下翻。 */
  function renderGroupNav(cats) {
    const shown = cats.filter(groupHasContent);
    if (shown.length < 2) return null;   // 只剩一个分类时没有跳转价值，别在标题上面再重复一行
    return h("nav", { class: "artifact-group-nav pm-filter-line", "aria-label": _t("分类快捷导航") },
      shown.map((category) => {
        const count = categoryCount(category, LIBRARY.query);
        return h("button", { type: "button", class: "pm-chip", "data-group": category.id,
          onclick: (event) => {
            const target = document.getElementById("artifact-group-" + category.id);
            if (!target) return;
            document.querySelectorAll(".artifact-group-nav .pm-chip").forEach((chip) => chip.classList.toggle("active", chip === event.currentTarget));
            target.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
          } },
        catName(category), count == null ? null : h("span", { class: "pm-chip-count" }, String(count)));
      }));
  }

  /* 单分类页（点了「全部 N」）：顶上是返回全部 + 分类名，下面接二级分类和完整列表。 */
  function renderFocusBar(category) {
    const count = categoryCount(category);
    return h("div", { class: "artifact-focus-bar" },
      h("button", { type: "button", class: "artifact-focus-back", onclick: () => focusCategory("") },
        h("span", { class: "artifact-focus-chevron", "aria-hidden": "true" }, "‹"), _t("全部分类")),
      h("h2", { class: "artifact-focus-title" }, catName(category), count == null ? null : h("span", { class: "artifact-group-count" }, String(count))),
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
      : h("p", { class: "card muted small", role: "status" }, LIBRARY.query ? _t("没有找到匹配的产物，试试其他关键词或分类。") : _t("这个分类下还没有产物。"));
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
    if (frame.closest("[data-sample-player]")) {
      if (ev.data.type === "pi-artifact-exit" || ev.data.type === "pi-miniapp-leave") closeSample();
      if (ev.data.type === "pi-artifact-haptic" && window.piAndroidShell?.haptic) void window.piAndroidShell.haptic(ev.data.payload);
      return;
    }
    if (!window.piRouter?.activateIframe) {
      if (ev.data.type === "pi-artifact-exit") exitGame();
      if (ev.data.type === "pi-artifact-ready" && ev.data.exit) frame.closest(".artifact-player")?.classList.add("has-game-exit");
    }
    if (ev.data.type === "pi-artifact-haptic" && window.piAndroidShell?.haptic) void window.piAndroidShell.haptic(ev.data.payload);
  }

  function start() {
    desktopWidth?.addEventListener?.("change", () => {
      if (document.querySelector(".artifact-library")) repaint();
    });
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
      void applyUpdate(selectedUpdate());
    });
    later.addEventListener("click", () => {
      const candidate = selectedUpdate();
      if (!candidate || STATE.applying) return;
      STATE.dismissed.add(updateKey(candidate));
      failedUpdate = null;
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
