"use strict";
/*
 * 页内 tab 的返回折叠（v4.22）：tab 之间怎么切，系统返回都先回到「进入本页时停的那个 tab」，
 * 再按一次才往更早的页面退；组内反复切不会堆出一串历史。
 *
 * 做法：
 *   - 只收「页面顶部的视图 tab」（GROUPS 白名单，或页面显式写 data-tab-nav）。
 *     筛选胶囊行（未完成 / 已完成、年份、Runtime、分类筛选）是即时视图不是导航层，不参与——
 *     否则每换一次筛选都要多按一次返回。
 *   - 任意一组选中项变了：当前页第一次变化时压一条同 URL 历史（state.piTabLayer 存快照），
 *     之后再变只更新快照（replaceState），不新增。
 *   - 快照里每组记两个下标：cur = 现在停在哪，home = 进入本页时停在哪（切 tab 前的那一项，之后不再变）。
 *   - 系统返回退掉这一层：各组复位到 home（带地址的 tab 连地址一起换），人留在本页；
 *     再按一次返回才离开本页。
 *   - 全部回到 home 时这一层「休眠」：历史条目删不掉，所以原地 replaceState 记下已在 home，
 *     返回落到那条同址旧条目时再往前跳一步，避免出现「返回按了没反应」。再切走就复用这一层，不新压。
 *   - 从别的页面返回这一页时，恢复离开时停的那一项。
 *
 * 和浮层的关系：浮层压在 tab 层之上，返回先关浮层，再回最左 tab，再离开页面。
 *
 * 这一层只属于压它的那一条历史：走到别的页面（哪怕路由第一段相同，如会话 A → 会话 B、设置首页 → 设置子页）
 * 就不再认它。否则之后在别的页面按返回，会被当成「退掉了 tab 层」，要么多退一步跳过中间页，要么把页签乱复位。
 */
(function () {
  if (window.piTabHistory) return;

  /** 参与折叠的 tab 组：页面顶部的视图页签。筛选胶囊行不在此列。 */
  const GROUPS = [
    ".notes-kind-tabs", // 待办：笔记 / 待办 / 日程
    ".notes-today-switch", // 今天的卡片：人 / Agent
    ".settings-scope-tabs", // 设置：平台 / 应用设置（地址跟着变）
    ".settings-management-tabs", // 设置二级页：运行时 / 模型资源、服务连接 / 技能、迭代升级三项（地址跟着变）；网络及设备三项
    ".stats-domains", // 统计：模块（地址跟着变）
    ".stats-metrics", // 统计：指标（地址跟着变）
    ".com-tabs", // 通讯录：总览 / 联系人 / 同步与权限
    ".webx-tabs", // AI浏览器：订阅 / 采集
    ".pm-viewtabs", // 记忆 / 记忆架构：分类 / 动态
    ".rt-memory-tabs", // 会话详情：记录类型
    ".rt-tabs", // 会话详情 / 对比：页签
    ".rtc-lane-tabs", // 对比 / 群聊：通道
    ".room-round-tabs", // 群聊：对比方式
  ];
  const OPT_IN = "[data-tab-nav]";
  const SELECTOR = [...GROUPS, OPT_IN].join(",");
  const ACTIVE = ".active, .on, .selected, [aria-selected='true'], [aria-pressed='true'], [aria-checked='true']";
  const ITEM = "button, a, [role='tab'], [role='radio']";
  const KEY = "piTabLayer";
  /** 压层前在原来那一条历史上留的记号（和这一层成对）：返回落到带同一个记号的条目，才是「退掉了这一层」。
   *  浏览器给 <a href> / location.hash 新压的条目也会派发 popstate（state 为空），那是往前走，不能当成退层。 */
  const BASE = "piTabBase";
  /** 压 tab 层时要摘掉的其他层标记：页面自己的历史层（待办日历 / 分类筛选）不能被复制到这一层，
   *  否则返回退掉 tab 层时页面会以为自己的层还在、把日历重新打开。 */
  const FOREIGN = ["piOverlayDepth", KEY, BASE, "notesCalendarView", "notesCategoryFilter"];

  const object = (v) => (v && typeof v === "object" ? v : {});
  const state = () => object(history.state);

  /** 页面身份：路由第一段。同一个页面里切 tab 才算同一层。 */
  function pageKey() {
    const rest = String(location.hash || "").replace(/^#\/?/, "");
    return "#/" + (rest.split(/[/?]/)[0] || "");
  }

  /** 当前历史条目是路由栈里的第几页（没有路由栈 / 还没登记时为空）。本模块自己压层、换地址都不会改它。 */
  function entryId() {
    const nav = object(state().piNav);
    return typeof nav.gen === "string" && Number.isInteger(nav.idx) ? `${nav.gen}:${nav.idx}` : "";
  }

  function layerOf(st) {
    const layer = object(st)[KEY];
    if (!layer || !Array.isArray(layer.groups)) return null;
    return layer.page === pageKey() ? layer : null;
  }

  const tabsOf = (el) => [...el.children].filter((c) => c.matches(ITEM));

  function activeIndex(el) {
    const tabs = tabsOf(el);
    const picked = [];
    for (let i = 0; i < tabs.length; i++) if (tabs[i].matches(ACTIVE)) picked.push(i);
    return picked.length === 1 ? picked[0] : -1; // 多选（筛选组）不当作页签
  }

  function groupSel(el) {
    for (const sel of GROUPS) {
      try {
        if (el.matches(sel)) return sel;
      } catch {
        /* 选择器不支持就跳过 */
      }
    }
    return el.hasAttribute("data-tab-nav") ? OPT_IN : "";
  }

  function found() {
    const out = [];
    for (const el of document.querySelectorAll(SELECTOR)) {
      if (el.closest("[data-tab-nav='off']") || el.closest("[hidden]")) continue;
      const sel = groupSel(el);
      if (!sel) continue;
      out.push({ el, sel, label: el.getAttribute("aria-label") || "" });
    }
    return out;
  }

  const keyOf = (g) => `${g.sel}|${g.label}`;

  let active = null; // { page, base, groups: [{ sel, label, cur, home }] }
  let lastEntry = ""; // 上一次核对时所在的路由栈条目
  const seen = new Map(); // key -> 上一次看到的选中下标
  let restoring = false;
  let queued = 0;
  let lastPage = pageKey();
  let wantCurrent = null; // 落到新页面后要恢复的「离开时那一项」
  // 复位换地址后页面异步重绘出来的选中项是我们自己改的，不是用户又切了一次 tab：
  // 不记下来，sync 会把它当成新的一次切换、悄悄多压一层（home 还记成了切走前那一项）。
  const expected = new Map(); // key -> 复位目标下标
  let expectedTimer = 0;

  function seed() {
    seen.clear();
    for (const g of found()) {
      const cur = activeIndex(g.el);
      if (cur >= 0) seen.set(keyOf(g), cur);
    }
  }

  function snapshotNow() {
    const groups = [];
    for (const g of found()) {
      const cur = activeIndex(g.el);
      if (cur >= 0) groups.push({ sel: g.sel, label: g.label, cur, home: cur });
    }
    return { page: pageKey(), groups };
  }

  function cleanState() {
    const next = { ...state() };
    for (const k of FOREIGN) delete next[k];
    return next;
  }

  function pushLayer() {
    try {
      active.base = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      history.replaceState({ ...state(), [BASE]: active.base }, "", location.href);
      history.pushState({ ...cleanState(), [KEY]: active }, "", location.href);
    } catch {
      /* 历史不可用：退化成没有这一层，返回照旧离开本页 */
    }
  }

  function persistLayer() {
    if (!active || !layerOf(state())) return;
    try {
      history.replaceState({ ...state(), [KEY]: active }, "", location.href);
    } catch {
      /* 忽略 */
    }
  }

  /** 全部回到进入时的 tab：这一层休眠（条目还在，但再返回要跳过它）。 */
  const atHome = (layer) => !!layer && layer.groups.length > 0 && layer.groups.every((g) => g.cur === g.home);

  function sync() {
    if (restoring) return;
    const key = pageKey();
    const entry = entryId();
    // 手里的这一层已经不在当前历史条目上了（同一条目被换成了另一页）：放下它，按新页面重新记起点
    if (active && key === lastPage && !layerOf(state())) {
      active = null;
      wantCurrent = null;
      if (entry) lastEntry = entry;
      seed();
      return;
    }
    // 换了页面：路由第一段变了，或者走到了路由栈里的另一条（会话 A → 会话 B、设置首页 → 设置子页）
    if (key !== lastPage || (entry && lastEntry && entry !== lastEntry)) {
      lastPage = key;
      lastEntry = entry;
      active = layerOf(state());
      seed();
      if (active && wantCurrent) {
        const records = wantCurrent;
        wantCurrent = null;
        restore(records, "cur");
      }
      return;
    }
    if (entry) lastEntry = entry;
    const list = found();
    let changed = false;
    const snap = list.map((g) => {
      const cur = activeIndex(g.el);
      const k = keyOf(g);
      const prev = seen.has(k) ? seen.get(k) : cur;
      if (expected.has(k) && expected.get(k) === cur) {
        expected.delete(k); // 复位自己带来的重绘：只更新记录，不算切换
        seen.set(k, cur);
        return { sel: g.sel, label: g.label, cur, prev: cur };
      }
      if (seen.has(k) && prev !== cur) changed = true;
      seen.set(k, cur);
      return { sel: g.sel, label: g.label, cur, prev };
    });
    if (!changed) return;

    if (!active) {
      if (object(state()).piOverlayDepth) return; // 浮层开着时不压 tab 层，免得和浮层层数对不上
      active = { page: key, groups: [] };
      for (const s of snap) if (s.cur >= 0) active.groups.push({ sel: s.sel, label: s.label, cur: s.cur, home: s.prev >= 0 ? s.prev : s.cur });
      if (!active.groups.length) active = null;
      else pushLayer();
      return;
    }
    for (const s of snap) {
      if (s.cur < 0) continue;
      const rec = active.groups.find((x) => x.sel === s.sel && x.label === s.label);
      if (!rec) {
        active.groups.push({ sel: s.sel, label: s.label, cur: s.cur, home: s.prev >= 0 ? s.prev : s.cur });
        continue;
      }
      rec.cur = s.cur;
    }
    persistLayer();
  }

  function schedule() {
    if (queued) return;
    queued = requestAnimationFrame(() => {
      queued = 0;
      sync();
    });
  }

  /** 把各组复位到快照里的某一项（home = 进入本页时的位置，cur = 离开时的位置）。 */
  function restore(records, field) {
    const list = found();
    let urlChanged = false;
    restoring = true;
    try {
      for (const rec of records) {
        const g = list.find((x) => x.sel === rec.sel && x.label === rec.label);
        if (!g) continue;
        const tabs = tabsOf(g.el);
        const want = Number.isInteger(rec[field]) ? rec[field] : rec.cur;
        const target = tabs[want] || tabs.find((t) => (t.textContent || "").trim() === rec.label);
        if (!target || target.matches(ACTIVE)) continue;
        const href = target.getAttribute("href") || "";
        if (target.tagName === "A" && href.startsWith("#/")) {
          const next = { ...state() };
          if (active) next[KEY] = active;
          else delete next[KEY];
          try {
            history.replaceState(next, "", href);
          } catch {
            /* 忽略 */
          }
          urlChanged = true;
          expected.set(keyOf(g), tabs.indexOf(target));
          continue;
        }
        target.click();
      }
    } finally {
      restoring = false;
      seed();
    }
    if (urlChanged) {
      clearTimeout(expectedTimer);
      expectedTimer = setTimeout(() => expected.clear(), 1500); // 页面没按预期重绘就不再等
      if (typeof window.route === "function") window.route();
    }
  }

  /** 带地址的 tab（设置范围）：先压一层再换地址，不让每次切换各压一条。 */
  function navInLayer(href) {
    if (!href) return;
    if (!active) {
      if (object(state()).piOverlayDepth) return;
      active = snapshotNow();
      if (!active.groups.length) active = null;
      else pushLayer();
    }
    try {
      history.replaceState({ ...state() }, "", href);
    } catch {
      /* 忽略 */
    }
    if (typeof window.route === "function") window.route();
    schedule();
  }

  document.addEventListener(
    "click",
    (ev) => {
      if (restoring) return;
      const target = ev.target instanceof Element ? ev.target : null;
      const group = target && found().find((g) => g.el.contains(target));
      if (!group) return;
      const link = target.closest("a[href^='#/']");
      if (link && group.el.contains(link)) {
        ev.preventDefault();
        navInLayer(link.getAttribute("href"));
        return;
      }
      // 按钮型页签：页面自己的 click 里改选中状态，这里跟着同步（同步 / 异步都覆盖）
      schedule();
      setTimeout(schedule, 0);
    },
    true
  );

  window.addEventListener("popstate", (ev) => {
    // 路由栈自己在连跳（整段退出 / 离开小程序）：中间经过的条目不处理，落到目标页那一下才算
    if (window.piRouter?.traversing?.()) { active = null; wantCurrent = null; return; }
    const key = pageKey();
    const layer = layerOf(ev.state);
    if (layer) {
      // 回到这一页的 tab 层：恢复离开时停的那一项
      lastPage = key;
      lastEntry = entryId() || lastEntry;
      active = layer;
      if (found().length) restore(layer.groups, "cur");
      else wantCurrent = layer.groups.slice();
      return;
    }
    if (active && active.page === key) {
      // 落点不是压层前的那一条（新压的条目、同一路由段里的别的页面）：这不是退层，放下这一层就行
      if (!active.base || object(ev.state)[BASE] !== active.base) {
        active = null;
        wantCurrent = null;
        return;
      }
      // 退掉了 tab 层：先回到进入时的 tab，再按一次才离开本页
      const records = active.groups.slice();
      const dormant = atHome(active);
      active = null;
      wantCurrent = null;
      // 这一层本来就休眠（人已经在 home）：落到的是同址旧条目，没有东西可复位，再往前跳一步
      if (dormant) {
        try {
          history.back();
        } catch {
          /* 忽略 */
        }
        return;
      }
      restore(records, "home");
    }
  });

  // 页签被整块重绘（异步刷新）也要跟上：只盯会改选中状态的属性，合并到一帧里处理。
  const observer = new MutationObserver(() => schedule());
  const start = () => {
    if (!document.body) return;
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "aria-selected", "aria-pressed", "aria-checked", "hidden"],
    });
    seed();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
  // 换了历史条目但页面没重绘出新节点时（同一页面骨架换数据）也要核对一次这一层还在不在
  window.addEventListener("hashchange", schedule);

  /** An embedded page can start a new entry within the same top-level route.
   * Clear only this entry's copied tab snapshot; older history remains intact. */
  function beginPage() {
    active = null;
    wantCurrent = null;
    lastPage = pageKey();
    lastEntry = entryId() || lastEntry;
    const next = { ...state() };
    delete next[KEY];
    try { history.replaceState(next, "", location.href); } catch { /* history unavailable */ }
    seed();
  }

  window.piTabHistory = {
    beginPage,
    /** 手动触发一次同步（页签由脚本直接改状态、没走点击时用）。 */
    sync,
    /** 脚本代替点击切带地址的 tab（横滑）：和点击同一条折叠路径，不能直接写 location.hash。 */
    navInLayer,
    /** 当前这一层的快照（调试与测试用）。 */
    layer: () => (active ? JSON.parse(JSON.stringify(active)) : null),
    groups: () => GROUPS.slice(),
    pageKey,
  };
})();
