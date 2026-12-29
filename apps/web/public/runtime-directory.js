"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
// Directory UI, also used by new/room/comparison routes.

function rtArchiveScroll(box) {
  if (!ui.rt.showArchived || !box?.isConnected || !box.clientHeight) return;
  const state = rtArchiveState();
  state.scroll = box.scrollTop;
  const bounds = box.getBoundingClientRect();
  let missing = null, anchored = false;
  for (const el of box.querySelectorAll('[data-archive-page]')) {
    const index = Number(el.dataset.archivePage), page = state.pages[index];
    if (!page) continue;
    const rect = el.getBoundingClientRect();
    if (page.entries) page.height = rect.height;
    if (!anchored && rect.bottom > bounds.top && rect.top < bounds.bottom) {
      anchored = true; state.anchorIndex = index;
      if (page.entries) page.used = ++state.tick;
      else missing = index;
    }
  }
  if (state.loading || state.error) return;
  if (missing != null) { void rtArchiveLoad(missing); return; }
  const last = state.pages.at(-1);
  if (!last || (last.nextCursor && box.scrollHeight - box.scrollTop - box.clientHeight < 240)) void rtArchiveLoad(state.pages.length);
}
function rtArchivePageNodes(renderEntries) {
  if (ui.rt.access?.history === false) return h("p", { class: "muted small rt-pad" }, _t("当前入口未启用会话查看"));
  const state = rtArchiveState();
  const nodes = state.pages.map((page, index) => {
    const folded = page.entries ? (typeof roomFold === 'function' ? roomFold(rtcFold(rtArchiveDisplayEntries(page.entries, true, index === 0))) : rtcFold(rtArchiveDisplayEntries(page.entries, true, index === 0))) : null;
    const node = h("div", {
      "data-archive-page": String(index),
      "aria-hidden": page.entries ? null : "true"
    }, folded ? renderEntries(folded) : null);
    // CSSOM properties work with style-src 'self'; a style attribute is blocked by CSP.
    if (!page.entries) node.style.height = `${page.height || 3600}px`;
    return node;
  });
  if (!state.pages.length && !state.loading && !state.error) nodes.push(h("p", { class: "muted small rt-pad" }, _t("加载中…")));
  if (state.loading) nodes.push(h("p", { class: "muted small rt-pad", role: "status" }, _t("加载中…")));
  if (state.error) nodes.push(h("p", { class: "field-error rt-pad" }, state.error, h("button", { type: "button", class: "btn small", onclick: () => { state.error = ""; void rtArchiveLoad(state.failedIndex); } }, _t("重试"))));
  if (state.pages.length && !state.pages.at(-1).nextCursor && !state.loading) nodes.push(h("p", { class: "muted small rt-pad" }, state.total ? _t("已全部加载") : (ui.rt.filter.q || ui.rt.filter.runtime ? _t("没有符合条件的会话") : _t("没有已归档的会话。"))));
  queueMicrotask(() => { const box = document.querySelector('.rt-list .rt-items'); if (box) rtArchiveScroll(box); });
  return nodes;
}
/** 待办（可选应用）在这个构建里是否可用：笔记模块已经加载，或路由清单里登记了它（懒加载，首次上滑时还没执行）。
 *  没有路由加载器时（精简页面）沿用原行为，当作可用；只有清单明确没有 notes 才关掉。 */
const rtNotesAvailable = () => typeof notesFocusInput === "function" || !window.piRouteModules || window.piRouteModules.has("notes");
let rtTodayListRefreshTimer = null;
/* 手机上新会话只有右下角一个「＋」：第一次进会话列表时给一次文字提示（约 6 秒），之后不再出现。
 * 提示挂在列表的「＋」上，列表每次重绘都会重建它：所以用一个截止时间，重绘后仍在提示期内就继续显示。 */
const RT_NEW_HINT_KEY = "pi-agent:rt-new-hint:v1";
let rtNewCoachUntil = 0;
function rtNewCoachMark() {
  if (!rtPhone.matches) return null;
  try { if (localStorage.getItem(RT_NEW_HINT_KEY)) return null; } catch { return null; }
  const now = Date.now();
  if (!rtNewCoachUntil) {
    rtNewCoachUntil = now + 6000;
    setTimeout(() => {
      rtNewCoachUntil = 0;
      try { localStorage.setItem(RT_NEW_HINT_KEY, "1"); } catch { /* 存储不可用时每次进列表都提示一次 */ }
      document.querySelector(".rt-new-coach")?.remove();
    }, 6000);
  }
  if (now >= rtNewCoachUntil) return null;
  return h("span", { class: "rt-new-coach", "aria-hidden": "true" }, _t("＋ 新建会话"));
}
/* 列表签名：渲染出来的 HTML，去掉每秒原地走字的计时文字（运行中 1m15s、额度倒计时等由各自的 tick 原地改，
 * 不算内容变化）。签名记在当时挂上去的列表节点上，整页重绘换了节点就自然失效。 */
const RT_LIST_TICKING = "[data-reset-at],[data-countdown],[data-rt-memory-at],[data-rt-turn-start],[data-rt-quota-resume-left],[data-rt-background-start],[data-rt-minimal-start],[data-rt-steps-start],[data-rt-tool-start],[data-rt-deploy-step-since],[data-rt-deploy-row-start],[data-rt-ago],[data-rt-deploy-start],[data-rt-verify-start]";
const rtListSigs = new WeakMap();
function rtListSignature(el) {
  const copy = el.cloneNode(true);
  for (const node of copy.querySelectorAll(RT_LIST_TICKING)) { node.textContent = ""; node.removeAttribute("title"); }
  // value / checked / disabled 是 h() 设的属性值，不进 outerHTML，单独带上
  const props = [...el.querySelectorAll("input,textarea,select,button")].map((n) => `${n.value ?? ""}|${n.checked ? 1 : 0}|${n.disabled ? 1 : 0}`).join("\n");
  return `${copy.outerHTML}\n${props}`;
}
/** 把 from 的属性原样搬到 to 上（多的删掉），效果等同于换成 from 这个节点，但 to 的滚动位置和身份不变。 */
function rtSyncAttributes(to, from) {
  for (const { name } of [...to.attributes]) if (!from.hasAttribute(name)) to.removeAttribute(name);
  for (const { name, value } of from.attributes) if (to.getAttribute(name) !== value) to.setAttribute(name, value);
}
function rtSameNewButton(prior, next) {
  return prior && next && prior.href === next.href && prior.title === next.title &&
    prior.getAttribute("aria-current") === next.getAttribute("aria-current");
}
function rtDirectoryRenderListOnly() {
  if (rtDeferOrbPaint(rtDirectoryRenderListOnly)) return;
  clearTimeout(rtTodayListRefreshTimer);
  rtTodayListRefreshTimer = null;
  const old = document.querySelector(".rt-list");
  // 手机新会话的玻璃背景保持点击时的列表，避免实时通知触发整层重新模糊。
  if (!old || (ui.view === "rt-new" && old.closest("[inert]"))) return;
  if (rtRowPressBusy) { rtRowPressPending = true; return; }
  // 今日卡片随列表一起重建；手指按住卡片、横滑或退场提交期间都延迟刷新，避免拆掉正在处理触摸手势的节点。
  if (old.querySelector(".rt-items[data-list-pulling], #notes-today.is-sliding, #notes-today-body[data-today-touch], #notes-today-body[data-today-leaving]")) {
    rtTodayListRefreshTimer = setTimeout(rtDirectoryRenderListOnly, 200);
    return;
  }
  const scroll = old.querySelector(".rt-items")?.scrollTop ?? 0;
  // 横向条（底部 runtime 卡片、运行时筛选）也要留在原处：只保住纵向滚动的话，刚滑到最右边看额度，
  // 下一次实时更新 / 额度刷新把列表重画一遍就被拽回最左边，卡片内容还没看清
  const scrollsX = new Map();
  old.querySelectorAll("[data-keep-scroll-x]").forEach((el) => scrollsX.set(el.dataset.keepScrollX, el.scrollLeft));
  // 正在列表里输入（如搜索框）：重绘后把焦点与光标放回去，不打断输入
  const active = document.activeElement;
  const key = active && old.contains(active) && active.dataset ? active.dataset.key : undefined;
  const sel = key && "selectionStart" in active ? [active.selectionStart, active.selectionEnd] : null;
  const flat = {};
  const next = rtList(flat);
  // 实时流里任一会话有进展都会走到这里（运行中时约每秒一次）。整块换掉列表会新建滚动区再滚回原位，
  // macOS 的浮动滚动条每次都会闪一下：内容没变就不动 DOM；变了也只换内容、保留原来的滚动容器。
  const sig = rtListSignature(next);
  const oldItems = old.querySelector(":scope > .rt-items"), nextItems = next.querySelector(":scope > .rt-items");
  const previous = oldItems?.querySelector(":scope > .rt-flat-ul");
  if (sig === rtListSigs.get(old) && (!flat.ul || previous)) {
    if (flat.ul) rtUpdateFlatRows(previous, flat.entries, scroll);
    // 新建的那份被丢弃：额度块的可见性监听要挂回屏幕上的节点
    const summary = old.querySelector(".rt-rt-sum-grid");
    if (summary) rtSummaryWatch(summary);
    rtSyncInfo(document.querySelector(".rt-layout"));
    rtSyncMobileHeader();
    return;
  }
  if (flat.ul) {
    if (previous) flat.ul.replaceWith(previous);
    rtUpdateFlatRows(previous || flat.ul, flat.entries, scroll);
  }
  let target = next;
  if (oldItems && nextItems) {
    target = old;
    rtSyncAttributes(old, next);
    rtSyncAttributes(oldItems, nextItems);
    oldItems.replaceChildren(...nextItems.childNodes);
    // 滚动容器本身不能摘下再插回（会丢滚动位置）：只换它前后的兄弟节点
    // 实时消息更新不能反复卸载玻璃球的渲染器，也不能打断已按住的手势。
    const kids = [...next.childNodes], at = kids.indexOf(nextItems);
    const fab = rtPhone.matches && old.querySelector(":scope > .rt-new-btn");
    const nextFab = fab && next.querySelector(":scope > .rt-new-btn");
    const keep = rtSameNewButton(fab, nextFab) && kids.indexOf(nextFab) < at;
    for (const child of [...old.childNodes]) if (child !== oldItems && !(keep && child === fab)) child.remove();
    if (keep) {
      const index = kids.indexOf(nextFab);
      fab.before(...kids.slice(0, index));
      oldItems.before(...kids.slice(index + 1, at));
    } else oldItems.before(...kids.slice(0, at));
    oldItems.after(...kids.slice(at + 1));
  } else old.replaceWith(next);
  rtListSigs.set(target, sig);
  rtSyncInfo(document.querySelector(".rt-layout"));
  rtSyncMobileHeader();
  const items = target.querySelector(".rt-items");
  // 和消息区同一做法：位置真的变了才写，写 scrollTop 本身就会让滚动条露面
  if (items && Math.abs(items.scrollTop - scroll) > 1) items.scrollTop = scroll;
  if (scrollsX.size) target.querySelectorAll("[data-keep-scroll-x]").forEach((el) => {
    const left = scrollsX.get(el.dataset.keepScrollX);
    if (left) el.scrollLeft = left;
  });
  if (key) { const again = target.querySelector(`[data-key="${CSS.escape(key)}"]`); if (again) { again.focus(); if (sel) try { again.setSelectionRange(sel[0], sel[1]); } catch { /* 部分输入类型不支持 */ } } }
}
/** 展开 / 收起列表搜索；收起时清空搜索词与运行时筛选，恢复完整列表（筛选行是搜索区的一部分，收起后不留看不见的条件） */
function rtToggleSearch(open, setFilter) {
  ui.rt.searchOpen = open;
  clearTimeout(ui.rt.searchTimer);
  if (!open && (ui.rt.filter.q || ui.rt.filter.runtime)) { setFilter({ q: "", runtime: "" }); queueMicrotask(rtSyncListSearchUi); return; }
  rtRenderListOnly();
  if (open) document.querySelector('.rt-list [data-key="rt-search"]')?.focus();
  queueMicrotask(rtSyncListSearchUi);
}
/** 搜索入口收进「更多」：手机的状态菜单与 PC 的 ⋯ 菜单都按当前搜索状态显示文案和激活标记。 */
function rtListSearchIsOpen() {
  const f = ui.rt?.filter || {};
  return !!(ui.rt?.searchOpen || f.q || f.runtime);
}
let rtListSearchToggle = null;
function rtSyncListSearchUi() {
  const open = rtListSearchIsOpen();
  const label = open ? _t("关闭搜索") : _t("搜索会话");
  // 只在值真的变了才写：列表刷新时同步会反复执行，原样重写属性会让「内容没变零变动」的滚动稳定性失效。
  const setClass = (el, on) => { if (el.classList.contains("active") !== on) el.classList.toggle("active", on); };
  const setAttr = (el, name, value) => { if (el.getAttribute(name) !== value) el.setAttribute(name, value); };
  const setText = (el, value) => { if (el.textContent !== value) el.textContent = value; };
  document.querySelectorAll(".rt-list-head .rt-list-more-btn, .rt-list-head .rt-status-link").forEach((el) => setClass(el, open));
  document.querySelectorAll(".rt-list-search-act").forEach((el) => {
    setAttr(el, "title", label);
    setAttr(el, "aria-label", label);
    const text = el.querySelector(".rt-list-more-label");
    if (text) setText(text, label);
  });
  const navSearch = document.getElementById("nav-more-search");
  if (navSearch) {
    setClass(navSearch, open);
    setAttr(navSearch, "title", label);
    setAttr(navSearch, "aria-label", label);
    const text = navSearch.querySelector(".tab-label");
    if (text) setText(text, label);
  }
}
if (!window.__rtListMoreSearchBound) {
  window.__rtListMoreSearchBound = true;
  document.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target.closest("#nav-more-search") : null;
    if (!target || !rtListSearchToggle) return;
    rtListSearchToggle();
    const menu = document.getElementById("nav-more");
    if (menu && !menu.hidden) { menu.hidden = true; window.syncNavMore?.(); }
  });
}

function renderRtWorkbench() {
  rtSyncChrome();
  const service = rtServiceOpen();
  const listing = ui.rt.listOpen || rtListPage();
  const layout = h("div", { class: `rt-layout${listing ? " list-open" : ""}${rtListPage() ? " list-page" : ""}${rtListPage() && !ui.rt.lastId ? " list-root" : ""}${ui.rt.sideCollapsed || service ? " side-collapsed" : ""}${rtId() ? "" : " no-session"}` }, rtList(), rtCenter(), h("button", { type: "button", class: "rt-info-backdrop", tabindex: "-1", "aria-label": _t("关闭会话详情浮层"), onclick: () => rtSetInfoOpen(false) }), rtId() && !service ? rtSide() : null);
  rtSyncInfo(layout);
  if (rtId() && typeof rtInstallInfoSwipe === "function") rtInstallInfoSwipe(layout);
  if (!rtPhone.matches && window.piRtDesk?.activeKind?.()) window.piRtDesk.mount(layout);
  const page = h("div", { class: "rt-page" }, rtAccessNote(), layout);
  if (!rtListPage()) return page;
  const sheet = document.querySelector("#main .rt-orb-sheet");
  const prior = sheet ? (sheet.landed && sheet.orbButton) : document.querySelector("#main .rt-list > .rt-new-btn");
  const next = layout.querySelector(".rt-list > .rt-new-btn");
  if (!rtSameNewButton(prior, next) || (!sheet && !prior.querySelector("rt-new-aurora")?.createMorph)) return page;

  // 先接通新列表，再原地移动按钮和镜片。直接 replaceWith 会重启柔雾动画，
  // 路由紧接着刷新列表时又闪一次。renderMain 对已挂载的同一页不会再次替换。
  const previousPage = prior.closest("#main > .rt-page");
  if (previousPage && prior.moveBefore) {
    const list = next.parentNode, anchor = next.nextSibling;
    next.remove();
    previousPage.after(page);
    // Chromium 移向还没有计算样式的父节点时也会取消子动画。仅在接收镜片前
    // 解析一次目标的 display，不在键盘或弹簧动画中测量尺寸。
    if (!sheet) void getComputedStyle(list).display;
    list.moveBefore(prior, anchor);
    if (sheet) {
      void getComputedStyle(prior).display;
      prior.moveBefore(sheet.lens, prior.firstChild);
    }
    previousPage.remove();
  } else {
    if (sheet) prior.prepend(sheet.lens);
    next.replaceWith(prior);
  }
  if (sheet) {
    const style = sheet.lens.style;
    style.transform = style.opacity = "";
    for (const key of ["--narrow", "--orb-grow-x", "--orb-grow-y"]) style.removeProperty(key);
  }
  if (!next.querySelector(".rt-new-coach")) prior.querySelector(".rt-new-coach")?.remove();
  return page;
}

/* ------------------------------ 列表底部：三个 runtime 的额度 / 余额 ------------------------------ */
// 会话列表滚到底就结束了：用几行弱化文字交代「现在还能不能跑、还剩多少」。
// 数据搭会话目录这一次读带回来（服务端只读缓存，不额外请求服务商）；目录还没带上时退回 runtime 配置
// 里的快照，再退回本机上次读到的数值，所以列表首屏不会为这三行多发一条请求。
const rtSummarySnapshot = (kind) => typeof rtAccountSnapshot === "function" ? rtAccountSnapshot(kind) : null;
function rtRuntimesSummaryData(kind) {
  const profile = (ui.rt.profiles || []).find((p) => p.runtimeKind === kind);
  const directory = (ui.rt.dir?.runtimes || []).find((r) => r.runtimeKind === kind);
  // 配置刷新可能先于目录推送到达，不能让旧目录覆盖刚读到的额度或余额。
  const sampledAt = (p) => Math.max(Date.parse(p?.rateLimit?.sampledAt || "") || 0,
    ...(p?.balances || []).map((b) => Date.parse(b.balance?.fetchedAt || "") || 0));
  const fromDir = sampledAt(profile) > sampledAt(directory) ? profile : directory;
  const state = fromDir?.state ?? directory?.state ?? profile?.state;
  const dirLive = fromDir?.rateLimit && fromDir.rateLimit.windows?.length ? fromDir.rateLimit : null;
  const dirBalances = fromDir?.balances?.length ? fromDir.balances : null;
  if (dirLive || dirBalances) return { rateLimit: dirLive, balances: dirBalances, cached: false, state };
  const live = profile?.rateLimit && profile.rateLimit.available && profile.rateLimit.windows?.length ? profile.rateLimit : null;
  const balances = profile?.balances?.length ? profile.balances : null;
  if (live || balances) return { rateLimit: live, balances, cached: false, state };
  const snap = rtSummarySnapshot(kind);
  return snap ? { rateLimit: snap.rateLimit, balances: snap.balances, cached: true, state } : { rateLimit: null, balances: null, cached: false, state };
}
/**
 * 状态色阶（与新建页卡片同一口径）：已用 <80% 够用、≥80% 快不够用、≥95% 基本用完；读不到比例不着色。
 * 颜色只落在数字、图标和方框描边上，且混入弱化色，不抢会话标题。
 */
const rtSummaryTone = (pct) => pct == null ? "" : rtQuotaTone(pct).trim() || "ok";
const RT_SUMMARY_TONE_WORD = { ok: _t("够用"), warn: _t("快不够用"), bad: _t("基本用完") };
const RT_SUMMARY_TONE_RANK = { "": 0, ok: 1, warn: 2, bad: 3 };
/** 一个窗口一行：名称（5h / 周）、已用比例、重置倒计时（只留最大的一个单位；倒计时节点由 rtTickCountdowns 原地刷新）；精确口径在悬停提示里 */
function rtSummaryQuotaNodes(rl, kind = "", model) {
  const compact = kind === "antigravity" && rl.windows.some(w => w.group);
  const modelShort = compact && typeof rtQuotaModelShort === "function" ? rtQuotaModelShort(kind, model) : "";
  // QoderCN 月套餐共享额度：同样在窗口名前标当前模型的两位代号（完整名称在悬停说明里）
  const modelTag = kind === "qodercn" && typeof rtQuotaModelCode === "function" ? rtQuotaModelCode(kind, model) : "";
  const modelName = kind === "qodercn" && typeof rtQuotaModelShort === "function" ? rtQuotaModelShort(kind, model) : "";
  rl = rtQuotaForModel(rl, kind, model);
  // QoderCN 用量卡最多两行；整卡着色仍按全部可用池判断（rtRuntimesSummary）
  if (kind === "qodercn") rl = { ...rl, windows: rl.windows.slice(0, 2) };
  if (!rl.windows.length) return [h("span", { class: "rt-rt-sum-item" }, _t("额度待确认"))];
  const row = (w) => {
    const tone = rtSummaryTone(w.usedPercent), word = RT_SUMMARY_TONE_WORD[tone];
    return h("span", { class: "rt-rt-sum-item", "data-tone": tone,
      title: [_t("{v1}{v2} 已用 {v3}{v4}", { v1: modelTag ? _t("当前模型：{modelName}（{modelTag}）\n", { modelName, modelTag }) : "", v2: rtQuotaWindowName(w), v3: rtQuotaPctText(w.usedPercent, _t("未知")), v4: word ? `（${word}）` : "" }), w.resetsAt ? (!compact && w.group ? rtQuotaResetTime(w.resetsAt) : rtCountdown(w.resetsAt, "long")) : ""].filter(Boolean).join("\n") },
      h("span", { class: "rt-rt-sum-key" }, [modelShort || modelTag, rtQuotaShortLabel(w.label)].filter(Boolean).join(" ")),
      h("span", { class: "rt-rt-sum-value" }, rtQuotaPctText(w.usedPercent)),
      w.resetsAt ? rtResetIn(w.resetsAt, "tiny", "rt-rt-sum-reset", !compact && !!w.group) : null);
  };
  return compact ? rl.windows.map(row) : rtQuotaGroups(rl.windows).map(g => g.name ? h("span", { class: "rt-quota-group-strip" }, h("span", { class: "rt-quota-group-name" }, g.name), g.windows.map(row)) : g.windows.map(row)).flat();
}
/** 余额一行：服务商缩写 + 整数金额（只留非零的主余额，小数位让给计费时段标记）+ DeepSeek 的 1X / 0.5X；余额见底标告急，读不到不着色 */
function rtSummaryBalanceNodes(balances) {
  return balances.slice(0, 2).map(({ provider, balance: b }) => {
    const { text, empty } = rtBalanceText(b, true);
    return h("span", { class: "rt-rt-sum-item", "data-tone": empty ? "bad" : b.status === "ok" ? "ok" : "", title: rtBalanceHint(provider, b) },
      h("span", { class: "rt-rt-sum-key" }, RT_PROVIDER_SHORT[provider] || rtProviderName(provider)),
      h("span", { class: "rt-rt-sum-value" }, text),
      ...(typeof rtTariffTag === "function" ? rtTariffTag(provider, { eta: false }) : []));
  });
}
/**
 * PC 会话列表「用量栏置顶」：把 runtime 的用量方框放到列表头部（点方框 = 用该 runtime 新建）。
 * 只是本设备的显示偏好（默认关），只在 PC 宽屏（> 760px）且有执行权限时生效；手机仍是右下角圆形「＋」，用量仍在列表底部。
 */
const RT_USAGE_TOP_KEY = "pi-agent:usage-topbar:v1";
const rtUsageTopWide = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 761px)") : null;
function rtUsageTopPref() { try { return localStorage.getItem(RT_USAGE_TOP_KEY) === "1"; } catch { return false; } }
if (!window.piUsageTopbar) {
  window.piUsageTopbar = {
    enabled: rtUsageTopPref,
    setEnabled(on) {
      try { if (on) localStorage.setItem(RT_USAGE_TOP_KEY, "1"); else localStorage.removeItem(RT_USAGE_TOP_KEY); } catch { /* 存不下就只对本次生效 */ }
      window.dispatchEvent(new CustomEvent("pi-usage-topbar-change", { detail: { enabled: !!on } }));
      return !!on;
    }
  };
}
function rtUsageTopActive(access) { return !!access?.control && !!rtUsageTopWide?.matches && !!window.piUsageTopbar?.enabled?.(); }
if (!window.__rtUsageTopBound) {
  window.__rtUsageTopBound = true;
  const refresh = () => { if (typeof ui !== "undefined" && ui.view === "rt" && typeof rtDirectoryVisible === "function" && rtDirectoryVisible()) rtDirectoryRenderListOnly(); };
  window.addEventListener("pi-usage-topbar-change", refresh);
  window.addEventListener("storage", (ev) => { if (ev.key === RT_USAGE_TOP_KEY) refresh(); });
  rtUsageTopWide?.addEventListener?.("change", refresh);
}
// 手机列表有可复用的玻璃球画布，沿用原位形变和系统返回动画。抽屉及其他页面不换路由。
function rtSummaryStart(kind, ev) {
  if (typeof rtIsRuntimeDisabled === "function" && rtIsRuntimeDisabled(kind)) return;
  const button = rtPhone.matches ? document.querySelector("#main .rt-list > .rt-new-btn") : ev?.currentTarget;
  rtOpenSessionOrb({ kind, button, entry: "list" });
}
/**
 * 会话列表底部：新建会话页输入框上方那套 runtime 卡片的弱化版（同样的名称、状态角标、5h / 周 · 已用% · ↻倒计时、Pi 余额），
 * 点卡片用这个 runtime 新建会话。列表底部单排横滑，长读数撑宽卡片，刷新时保留横滑位置。
 * 额度数值与新建页同源（rtQuotaStrip / rtBalanceStrip），进度条在这里不画。
 */
function rtRuntimesCards(data) {
  // 没有读数的卡不再只写一条「—」：目录和 runtime 配置都还没回来时写「读取中…」，回来了仍没有就写「未读到额度」。
  // 两行读数的高度照旧留着，读数到达时整块不跳。
  const loading = !ui.rt.dir && !(ui.rt.profiles || []).length;
  const cards = rtOrderedNewKinds([...data.values()]).map((kind) => {
    const d = data.get(kind);
    const profile = { state: d.state, rateLimit: d.rateLimit, balances: d.balances };
    const unavailable = !!d.state && d.state !== "executable";
    const exhausted = !unavailable && typeof rtRuntimeQuotaExhausted === "function" && rtRuntimeQuotaExhausted(kind, profile);
    const [status, tone] = unavailable ? (RT_PROFILE_STATE[d.state] || [d.state, "warn"]) : exhausted ? [_t("无额度"), "bad"] : [];
    const body = !unavailable && (rtQuotaStrip(d.rateLimit, "short", "", d.cached ? _t("本机上次读到的数值") : "", kind, undefined, true) || rtBalanceStrip(d.balances));
    const detail = [unavailable ? _t("当前不可执行") : _t("点一下用它新建会话"), !unavailable && !body ? _t("还没读到这台机器上的额度或余额") : "", d.cached ? _t("本机上次读到的数值") : ""].filter(Boolean).join("\n");
    return h("button", { type: "button", class: `rt-sum-card${exhausted ? " exhausted" : ""}`, "data-runtime": kind, disabled: unavailable,
      "aria-label": unavailable ? `${RT_KIND[kind]} ${status}` : _t("用 {v1} 新建会话", { v1: RT_KIND[kind] }), title: `${RT_KIND[kind]}\n${detail}`,
      "aria-haspopup": unavailable ? null : "dialog",
      onclick: ev => rtSummaryStart(kind, ev) },
      h("span", { class: "rt-sum-card-head" },
        h("span", { class: `rt-sum-card-icon ${kind}`, "aria-hidden": "true" }, rtRuntimeBrandIcon(kind)),
        h("span", { class: "rt-sum-card-name" }, RT_SHORT[kind]),
        status ? badge(status, tone) : null),
      body || (unavailable ? null : h("span", { class: "rt-quota-strip rt-sum-card-empty", "aria-busy": loading ? "true" : null }, loading ? _t("读取中…") : _t("未读到额度"))));
  });
  return h("div", { class: "rt-runtimes-summary rt-sum-cards", role: "group", "aria-label": _t("用哪个 runtime 新建会话（附账户额度与余额）") },
    h("div", { class: "rt-rt-sum-grid", "data-keep-scroll-x": "rt-runtimes-summary" }, cards));
}
/**
 * PC「用量栏置顶」模式的方框：一行三个，两行高（一行一个窗口 / 一个服务商余额）。
 * 方框左边复用新建会话的 runtime 图标与品牌色，整个方框可点，直接用这个 runtime 新建会话。
 * 运行时不可执行时方框变灰、不可点，只写「不可用」。
 */
function rtRuntimesSummary({ top = false } = {}) {
  if (typeof RT_KINDS === "undefined" || typeof rtQuotaShortLabel !== "function") return null;
  const data = new Map(RT_KINDS.map((kind) => {
    const d = rtRuntimesSummaryData(kind);
    // 目录摘要里的 rateLimit 只带 windows / sampledAt / stale，没有 available；排序（rtOrderedNewKinds）和额度条（rtQuotaStrip）都靠它判断「有额度」，统一在这里补上
    return [kind, { runtimeKind: kind, ...d, rateLimit: d.rateLimit?.windows?.length ? { available: true, ...d.rateLimit } : d.rateLimit }];
  }));
  if (!top) return rtRuntimesCards(data);
  const boxes = rtOrderedNewKinds([...data.values()]).map((kind) => {
    const d = data.get(kind);
    const unavailable = !!d.state && d.state !== "executable";
    const lines = unavailable
      ? [h("span", { class: "rt-rt-sum-item", "data-tone": "bad" }, h("span", { class: "rt-rt-sum-value" }, _t("不可用")))]
      : d.balances ? rtSummaryBalanceNodes(d.balances) : d.rateLimit ? rtSummaryQuotaNodes(d.rateLimit, kind) : [h("span", { class: "rt-rt-sum-item rt-rt-sum-empty" }, _t("未读到额度"))];
    // 默认按最差项着色；Qoder 的余额池可接续使用，全部耗尽才整卡标红。
    const tones = unavailable ? ["bad"] : d.balances ? d.balances.slice(0, 2).map(({ balance: b }) => rtBalanceText(b).empty ? "bad" : b.status === "ok" ? "ok" : "")
      : d.rateLimit ? rtQuotaForModel(d.rateLimit, kind).windows.map((w) => rtSummaryTone(w.usedPercent)) : [""];
    let tone = tones.reduce((worst, t) => RT_SUMMARY_TONE_RANK[t] > RT_SUMMARY_TONE_RANK[worst] ? t : worst, "");
    if (!unavailable && kind === "qodercn" && d.rateLimit?.windows?.length) {
      const exhausted = rtRuntimeQuotaExhausted(kind, d);
      tone = exhausted ? "bad"
        : tones.reduce((best, t) => RT_SUMMARY_TONE_RANK[t] < RT_SUMMARY_TONE_RANK[best] ? t : best, tones[0]);
      // 尚有余量时最多提示紧张，不能因各池都达到 95% 就提前标红。
      if (tone === "bad" && !exhausted) tone = "warn";
    }
    const detail = [
      d.rateLimit ? _t("账户额度{v1}", { v1: d.rateLimit.stale ? _t("（非实时）") : "" }) : d.balances ? _t("账户余额") : "",
      unavailable ? _t("当前不可执行") : _t("点一下用它新建会话"),
      !d.rateLimit && !d.balances ? _t("还没读到这台机器上的额度或余额") : "",
      d.cached ? _t("本机上次读到的数值") : ""
    ].filter(Boolean).join("\n");
    const icon = rtRuntimeBrandIcon(kind);
    return h("button", { type: "button", class: "rt-rt-sum-row", "data-tone": tone, "data-runtime": kind, disabled: unavailable,
      "aria-label": unavailable ? _t("{v1} 不可用", { v1: RT_KIND[kind] }) : _t("用 {v1} 新建会话", { v1: RT_KIND[kind] }), title: `${RT_KIND[kind]}\n${detail}`,
      "aria-haspopup": !rtPhone.matches && !unavailable ? "dialog" : null,
      onclick: ev => rtSummaryStart(kind, ev) },
      h("span", { class: "rt-rt-sum-name", "aria-hidden": "true" }, icon),
      h("span", { class: "rt-rt-sum-lines" }, lines),
      // 右上角：有可用 reset 卡时的小标（与输入区账户胶囊同一套，数据在同一份额度快照里）
      typeof rtResetDot === "function" ? rtResetDot(kind, d.rateLimit) : null,
      // 置顶时悬停 / 聚焦整格盖上「＋ 新建会话」，可用时才出现（换哪个方框都是同一个入口，文案不写 runtime）
      top && !unavailable ? h("span", { class: "rt-rt-sum-plus", "aria-hidden": "true" }, _t("＋ 新建会话")) : null);
  });
  // 两端保持同一条额度栏；窄列在栏内滚动，不改变页面宽度。
  return h("div", { class: `rt-runtimes-summary${top ? " rt-sum-top" : ""}`, role: "group", "aria-label": _t("用哪个 runtime 新建会话（附账户额度与余额）") },
    h("div", { class: "rt-rt-sum-grid", "data-keep-scroll-x": "rt-runtimes-summary" }, boxes));
}
/**
 * 窗口已经过了重置时间、比例却还停在旧值（例如 100% 卡了好几天）：这块真的在屏幕上时补读一次额度，
 * 读完重读目录把新数值铺上。60 秒内不重复，列表滚到别处就不做。
 */
let rtSummaryOnScreen = false;
let rtSummaryObserver = null;
let rtSummaryRefreshAt = 0;
function rtListQuotaVisible() { return rtSummaryOnScreen && !!document.querySelector(".rt-rt-sum-grid")?.getClientRects().length; }
function rtSummaryRefreshStale() {
  if (!rtListQuotaVisible() || Date.now() - rtSummaryRefreshAt < 60_000) return;
  const now = Date.now();
  const due = (ui.rt.dir?.runtimes || []).filter((r) => r.runtimeKind !== "pi" && r.state === "executable"
    && !(typeof rtIsRuntimeDisabled === "function" && rtIsRuntimeDisabled(r.runtimeKind))
    && r.rateLimit?.windows?.some((w) => w.resetsAt && Date.parse(w.resetsAt) <= now));
  if (!due.length) return;
  rtSummaryRefreshAt = Date.now();
  void Promise.allSettled(due.map((r) => api(`/api/runtime-profiles/${r.runtimeKind}/rate-limits`, { method: "POST", body: JSON.stringify({ automatic: true }) })))
    .then(() => rtLoadDir({ background: true }))
    .then(() => { if (rtDirectoryVisible()) rtRenderListOnly(); })
    .catch(() => { /* 读不到就继续显示上一份，服务端会标陈旧 */ });
}
function rtSummaryWatch(node) {
  if (typeof IntersectionObserver !== "function") { rtSummaryOnScreen = true; rtSummaryRefreshStale(); return; }
  if (!rtSummaryObserver) rtSummaryObserver = new IntersectionObserver((entries) => {
    rtSummaryOnScreen = entries.some((e) => e.isIntersecting);
    if (rtSummaryOnScreen) rtSummaryRefreshStale();
  });
  rtSummaryObserver.disconnect();
  rtSummaryOnScreen = false;
  rtSummaryObserver.observe(node);
}

/**
 * 会话列表最底下弱化的一行「最近 待办 · 股票 · 笔记」：按最近访问时间倒序取未隐藏的应用 / 小游戏（不过滤置顶），最多 3 个；
 * PC 上待办由列表头快捷栏承接，不进这一行。
 * 设置 → 会话列表里可关（本机键 pi.rt.recentHidden，默认显示）；一行放不下的靠样式藏到第二行之外，不换行也不横滑。
 * 开关的读写与广播（pi-rt-recent-change）同样在设置页里有一份，不靠模块先后加载。
 */
const RT_RECENT_HIDDEN_KEY = "pi.rt.recentHidden";
function rtRecentHidden() {
  try { return localStorage.getItem(RT_RECENT_HIDDEN_KEY) === "true"; } catch { return false; }
}
if (!window.piRtRecent) {
  window.piRtRecent = {
    hidden: rtRecentHidden,
    setHidden(hidden) {
      try { if (hidden) localStorage.setItem(RT_RECENT_HIDDEN_KEY, "true"); else localStorage.removeItem(RT_RECENT_HIDDEN_KEY); } catch { /* 存不下就只对本次生效 */ }
      window.dispatchEvent(new CustomEvent("pi-rt-recent-change", { detail: { hidden: !!hidden } }));
      return !!hidden;
    },
  };
  const refresh = () => { if (typeof rtDirectoryVisible === "function" && rtDirectoryVisible()) rtDirectoryRenderListOnly(); };
  window.addEventListener("pi-rt-recent-change", refresh);
  window.addEventListener("storage", (ev) => { if (ev.key === RT_RECENT_HIDDEN_KEY) refresh(); });
}
/**
 * 设置 → 会话及回复 → 会话列表里的「按文件夹分组」开关（本机，默认关闭：平铺展示全部会话）。
 * 设置页先加载时直接读写同一份本机键并广播 pi-rt-folder-grouping-change，不依赖加载顺序。
 */
const RT_FOLDER_GROUPING_KEY = "pi.rt.folderGrouping";
function rtFolderGroupingEnabled() {
  try { return localStorage.getItem(RT_FOLDER_GROUPING_KEY) === "true"; } catch { return false; }
}
if (!window.piRtFolderGrouping) {
  window.piRtFolderGrouping = {
    enabled: rtFolderGroupingEnabled,
    setEnabled(on) {
      const enabled = !!on;
      try { if (enabled) localStorage.setItem(RT_FOLDER_GROUPING_KEY, "true"); else localStorage.removeItem(RT_FOLDER_GROUPING_KEY); } catch { /* 存不下就只对本次生效 */ }
      window.dispatchEvent(new CustomEvent("pi-rt-folder-grouping-change", { detail: { enabled } }));
      return enabled;
    },
  };
  const refresh = () => { if (typeof rtDirectoryVisible === "function" && rtDirectoryVisible()) rtDirectoryRenderListOnly(); };
  window.addEventListener("pi-rt-folder-grouping-change", refresh);
  window.addEventListener("storage", (ev) => { if (ev.key === RT_FOLDER_GROUPING_KEY) refresh(); });
}
/**
 * PC 会话列表头下面的快捷入口（日程 / 待办 / 笔记）：和手机顶栏第二行是同一排入口、同一份数字角标与同一个开关
 * （设置 → 会话及回复 →「顶栏快捷栏」）；手机上不在这里画，它在顶栏里。数字读 nav-mode.js 的缓存，读到新数字再就地刷新。
 */
function rtQuickRow() {
  if (rtPhone.matches || !window.piNavMode?.quickNavVisible?.()) return null;
  const items = window.piNavMode.quickItems?.() || [];
  if (!items.length) return null;
  void window.piNavMode.loadBadges?.();
  const row = h("nav", { class: "rt-quick-row", "aria-label": _t("快捷入口"), "data-key": "rt-quick-row" },
    items.map((it) => {
      const icon = h("span", { class: "rt-quick-icon", "aria-hidden": "true" });
      icon.innerHTML = it.icon;
      const active = window.piRtDesk?.activeKind?.() === it.kind;
      return h("button", { type: "button", class: "rt-quick-tab", "data-quick-kind": it.kind, "aria-pressed": active ? "true" : "false", title: _t("打开{label}", { label: it.label }), "aria-label": _t("打开{label}", { label: it.label }), onclick: () => { if (!rtPhone.matches && window.piRtDesk?.toggle) window.piRtDesk.toggle(it.kind); else window.piNavMode.openQuick(it.kind); } },
        icon, h("span", { class: "rt-quick-label" }, it.label));
    }));
  // 列表每次重绘都会重建这一排：建好就先按缓存把数字补上，不能等下一次 badges 事件（缓存未过期时不会再发）——否则数字会时有时无。
  rtQuickPaint(row);
  return row;
}
function rtQuickPaint(row) {
  // 事件监听会把 Event 传进来：只接受元素，其余情况取页面上那一条
  if (!(row instanceof Element)) row = document.querySelector(".rt-quick-row");
  if (!row || !window.piNavMode?.quickBadge) return;
  for (const tab of row.querySelectorAll(".rt-quick-tab")) {
    const kind = tab.dataset.quickKind, label = tab.querySelector(".rt-quick-label")?.textContent || "";
    const text = window.piNavMode.quickBadge(kind), current = tab.querySelector(".rt-quick-count");
    if (!text) { current?.remove(); tab.title = _t("打开{label}", { label }); tab.setAttribute("aria-label", _t("打开{label}", { label })); continue; }
    const count = current || tab.appendChild(h("span", { class: "rt-quick-count" }));
    if (count.textContent !== text) count.textContent = text;
    tab.title = `${label}：${text}`; tab.setAttribute("aria-label", _t("打开{label}（{text}）", { label, text }));
  }
}
if (!window.piRtQuickBound) {
  window.piRtQuickBound = true;
  window.addEventListener("pi-quick-badges-change", rtQuickPaint);
  window.addEventListener("pi-quick-nav-change", () => { if (typeof rtDirectoryVisible === "function" && rtDirectoryVisible()) rtDirectoryRenderListOnly(); });
}
function rtRecentAppsSegment() {
  // PC 端最近访问的应用已经放到左侧 Dock（置顶区下方），会话列表底部不再重复展示；手机端保留。
  if (!rtPhone.matches || rtRecentHidden()) return null;
  const visits = (window.piNav?.recentVisits?.(4) || []).slice(0, 3);
  if (!visits.length) return null;
  // 外层管吸附和实色衬底，里层只负责完整名称的单行横滑。
  return h("nav", { class: "rt-recent-apps", "aria-label": _t("最近访问的应用"), "data-key": "rt-recent-apps" },
    h("div", { class: "rt-recent-inner" },
      h("span", { class: "rt-recent-label" }, _t("最近")),
      visits.map((v) => h("button", { type: "button", class: "rt-recent-chip", "data-recent-id": v.id, title: v.name, "aria-label": v.name, onclick: () => v.open() }, h("span", { class: "rt-recent-chip-label" }, v.name)))));
}
/** 列表宽度的上限：不超过 480，也要给对话区（和右侧信息栏）留够位置。 */
function rtListWidthMax() {
  const layout = document.querySelector(".rt-layout");
  const side = layout?.querySelector(".rt-side");
  const sideW = side && !side.hidden && window.innerWidth > 1100 ? side.offsetWidth : 0;
  const room = layout ? layout.clientWidth - RT_CENTER_MIN - sideW : RT_LIST_W_MAX;
  return Math.max(RT_LIST_W_MIN, Math.min(RT_LIST_W_MAX, room));
}
// 取的是列宽（卡片宽 + 水平外边距）：桌面列表是带 4px 左边距的悬浮卡片，只量卡片会让每次拖动 / 方向键后宽度悄悄少 4px。
function rtListWidthNow() {
  const el = document.querySelector(".rt-list");
  if (!el) return RT_LIST_W_DEFAULT;
  const cs = getComputedStyle(el), margin = (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0);
  return Math.round(el.getBoundingClientRect().width + margin) || RT_LIST_W_DEFAULT;
}
/** width 为 null 时恢复默认（去掉覆盖，回到样式表里 300 / 260 的默认值）。 */
function rtSetListWidth(width, { save = true } = {}) {
  const root = document.documentElement;
  if (width == null) { root.style.removeProperty("--rt-list-w"); if (save) try { localStorage.removeItem(RT_LIST_W_KEY); } catch { /* in-memory preference */ } return null; }
  const w = Math.round(Math.max(RT_LIST_W_MIN, Math.min(rtListWidthMax(), width)));
  root.style.setProperty("--rt-list-w", `${w}px`);
  if (save) try { localStorage.setItem(RT_LIST_W_KEY, String(w)); } catch { /* in-memory preference */ }
  return w;
}
/** 列表与对话区之间的拖拽条：拖动 / 方向键调宽，双击恢复默认。手机端（全屏列表）样式里隐藏。 */
function rtListResizer() {
  const sync = (el) => { const w = rtListWidthNow(); el.setAttribute("aria-valuenow", String(w)); el.setAttribute("aria-valuemax", String(Math.round(rtListWidthMax()))); };
  const el = h("div", {
    class: "rt-list-resizer", role: "separator", "aria-orientation": "vertical", "aria-label": _t("调整会话列表宽度（双击恢复默认）"), title: _t("拖动调整列表宽度，双击恢复默认"),
    tabindex: "0", "aria-valuemin": String(RT_LIST_W_MIN), "aria-valuemax": String(RT_LIST_W_MAX), "aria-valuenow": String(RT_LIST_W_DEFAULT),
    onpointerdown: (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      const startX = ev.clientX, startW = rtListWidthNow(), id = ev.pointerId;
      document.body.classList.add("rt-list-resizing");
      // 监听挂在 window 上：拖动中列表被重绘（替换节点）也不会丢
      const move = (e) => { if (e.pointerId === id) rtSetListWidth(startW + e.clientX - startX, { save: false }); };
      const end = (e) => {
        if (e.pointerId !== id) return;
        window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end);
        document.body.classList.remove("rt-list-resizing");
        rtSetListWidth(rtListWidthNow());
        const cur = document.querySelector(".rt-list-resizer"); if (cur) sync(cur);
      };
      window.addEventListener("pointermove", move); window.addEventListener("pointerup", end); window.addEventListener("pointercancel", end);
    },
    ondblclick: () => { rtSetListWidth(null); sync(el); },
    onkeydown: (ev) => {
      const dir = ev.key === "ArrowLeft" ? -1 : ev.key === "ArrowRight" ? 1 : 0;
      if (ev.key === "Home" || ev.key === "Enter") { ev.preventDefault(); rtSetListWidth(null); sync(el); return; }
      if (!dir) return;
      ev.preventDefault();
      rtSetListWidth(rtListWidthNow() + dir * RT_LIST_W_STEP); sync(el);
    }
  });
  queueMicrotask(() => { if (el.isConnected) sync(el); });
  return el;
}

// 默认平铺列表：只在目录仍然有效时保留上一屏的行。签名只比较列表外壳，
// 不为每次实时事件重新创建、深拷贝并序列化几千个含内联图标的节点。
const rtFlatCache = new WeakMap();
const rtFlatKeys = new WeakMap();
const rtFlatJobs = new WeakMap();
function rtUpdateFlatRows(ul, entries, scroll) {
  const dir = ui.rt.dir, access = ui.rt.access;
  const source = ul.childElementCount ? ul : rtFlatCache.get(dir) || ul;
  const rows = new Map([...source.children].map(li => [li.dataset.id, li]));
  rtFlatCache.set(dir, ul);
  const swipe = rtSwipeEnabled(), lang = _tlang();
  const ids = new Set(entries.map(e => e.id));
  if (source === ul) for (const [id, row] of rows) if (!ids.has(id)) row.remove();
  let index = 0;
  const append = (end) => {
    while (index < end) {
      const e = entries[index], old = rows.get(e.id);
      // 目录项也会原地修改。除服务端内容外，权限、草稿、未读和相对时间都会改变行。
      const at = rtTurnOrderAt(e) || ((e.room || e.comparison) && e.lastActivityAt);
      const key = JSON.stringify([e, !!access?.control, lang, swipe, ui.rt.swipeOpen === e.id,
        rtUnreadCount(e), rtSessionHasDraft(e.id), at && rtAgo(at), e.scheduledNext && new Date().toDateString()]);
      let row = old;
      if (!row || rtFlatKeys.get(row) !== key || row.matches(".swiping, .swipe-open")) {
        row = rtListItem(e, access);
        if (!row) { index++; continue; }
        rtFlatKeys.set(row, key);
        if (old?.parentNode === ul) old.replaceWith(row);
      }
      const current = ul.children[index++];
      if (current !== row) ul.insertBefore(row, current || null);
    }
  };
  // 已经显示的列表原地更新，保留滚动和焦点。重新进入长列表时先装满首屏，
  // 剩余部分留到首帧之后；用户立即滚动时在下一次绘制前补齐。
  const count = entries.length;
  const staged = !scroll && (!ul.childElementCount || rtFlatJobs.has(ul)) && count > 48;
  const initial = staged ? Math.min(count, Math.ceil(innerHeight / 60) + 4) : count;
  append(initial);
  while (ul.childElementCount > initial) ul.lastElementChild.remove();
  rtFlatJobs.delete(ul);
  if (initial === count) {
    ul.style.removeProperty("padding-bottom");
    return;
  }
  const finish = () => {
    if (rtFlatJobs.get(ul) !== finish || !ul.isConnected) return;
    rtFlatJobs.delete(ul);
    append(count);
    ul.style.removeProperty("padding-bottom");
  };
  rtFlatJobs.set(ul, finish);
  requestAnimationFrame(() => {
    if (rtFlatJobs.get(ul) !== finish || !ul.isConnected) return;
    // 沿用实际行距预留滚动范围，适应字体和设备缩放。
    const step = (ul.lastElementChild.offsetTop - ul.firstElementChild.offsetTop) / (initial - 1);
    ul.style.paddingBottom = (count - initial) * step + "px";
    requestAnimationFrame(finish);
  });
}
function rtList(flat = null) {
  const plan = flat || {};
  const el = rtListBase(plan);
  el.append(rtListResizer());
  if (plan.ul && !flat) {
    rtListSigs.set(el, rtListSignature(el));
    const scroll = document.querySelector(".rt-list .rt-items")?.scrollTop || 0;
    rtUpdateFlatRows(plan.ul, plan.entries, scroll);
  }
  return el;
}
// 桌面端沿用胶囊首行，向下展开搜索和设置。手机用独立的状态区菜单。
function rtListDesktopMore(searchOpen, setFilter, scheduleLabel, scheduleBadge) {
  const navSettings = document.querySelector(".nav-settings-button");
  const hasAlert = !!navSettings?.classList.contains("has-capability-alert");
  const settingsTitle = navSettings?.title || _t("全局设置：本设备能力、导航、版本与故障上报");
  const settingsDesc = hasAlert ? (settingsTitle.includes("能力") ? _t("本设备有能力尚未开启") : _t("有运行时可更新")) : null;
  const searchLabel = searchOpen ? _t("关闭搜索") : _t("搜索会话");
  const menu = h("div", { id: "rt-list-more", popover: "auto", role: "menu", class: "rt-list-more-menu", "aria-label": _t("会话列表更多操作") },
    h("div", { class: "rt-list-more-top", role: "none" },
      h("button", { type: "button", role: "menuitem", class: "rt-list-more-act rt-list-schedule-act", "aria-label": scheduleLabel, onclick: () => {
        menu.hidePopover();
        rtScheduledOverview();
      } }, rtClockIcon(), h("span", { class: "rt-list-more-label" }, _t("预约")),
      scheduleBadge ? h("span", { class: "rt-list-more-count", "aria-hidden": "true" }, scheduleBadge) : null),
      h("button", { type: "button", role: "menuitem", class: "rt-list-more-close", "aria-label": _t("关闭"), onclick: closeMenu }, rtMoreDotsIcon(), rtMiniIcon(["M6 6l12 12M6 18L18 6"], { size: 18 }))),
    h("div", { class: "rt-list-more-items", role: "none" },
      h("button", { type: "button", role: "menuitem", class: "rt-list-more-act rt-list-search-act", title: searchLabel, "aria-label": searchLabel, onclick: () => {
        try { menu.hidePopover?.(); } catch { /* 老浏览器没有 popover */ }
        rtToggleSearch(!rtListSearchIsOpen(), setFilter);
      } }, rtSearchIcon(), h("span", { class: "rt-list-more-label" }, searchLabel)),
      h("button", { type: "button", role: "menuitem", class: `rt-list-more-act rt-settings-link${hasAlert ? " has-capability-alert" : ""}`, title: settingsTitle, "aria-label": _t("设置"), ...(settingsDesc ? { "aria-description": settingsDesc } : {}), onclick: () => {
        try { menu.hidePopover?.(); } catch { /* 老浏览器没有 popover */ }
        // 不依赖 nav-settings.js 先加载完：它的入口全局没挂上时直接跳设置路由，不让菜单项点了没动静。
        if (typeof window.piOpenSettings === "function") window.piOpenSettings();
        else if (location.hash !== "#/settings") location.hash = "#/settings";
      } }, rtGearIcon(), h("span", { class: "rt-list-more-label" }, _t("设置")))));
  const trigger = h("button", { type: "button", class: `rt-icon-link rt-list-more-btn${searchOpen ? " active" : ""}`, "aria-label": _t("更多"), title: _t("更多"), "aria-expanded": "false", "aria-haspopup": "menu", popovertarget: "rt-list-more" }, rtMoreDotsIcon());
  // 不支持 overlay 过渡的浏览器会在 hidePopover 时直接移出顶层。
  // 点关闭时先收回外框，途中再次点同一位置就反向展开。
  async function closeMenu() {
    if (!CSS.supports("overlay: auto")) {
      if (!menu.toggleAttribute("data-closing")) return;
      const motion = menu.getAnimations().filter(a => a.transitionProperty === "height");
      await Promise.allSettled(motion.map(a => a.finished));
      if (!menu.hasAttribute("data-closing")) return;
    }
    menu.hidePopover();
    trigger.focus({ preventScroll: true });
  }
  const place = () => {
    // 首帧就和整颗胶囊重合。窄侧栏的图标格会变窄，不能写死收起尺寸。
    const pill = trigger.closest(".rt-head-actions");
    const r = pill.getBoundingClientRect();
    menu.style.top = `${r.top}px`;
    menu.style.right = `${document.documentElement.clientWidth - r.right}px`;
    menu.style.maxHeight = `calc(100dvh - ${r.top}px - var(--sp-2))`;
    menu.style.setProperty("--pill-width", `${pill.offsetWidth}px`);
    menu.style.setProperty("--pill-height", `${pill.offsetHeight}px`);
  };
  menu.addEventListener("beforetoggle", (ev) => {
    if (ev.newState === "open") place();
    else menu.removeAttribute("data-closing");
  });
  const onResize = () => {
    // 缩到手机宽度时「⋯」按钮隐藏，别把浮层留在屏幕上
    if (!trigger.offsetParent) { try { menu.hidePopover?.(); } catch { /* 老浏览器没有 popover */ } return; }
    place();
  };
  menu.addEventListener("toggle", (ev) => {
    trigger.setAttribute("aria-expanded", String(ev.newState === "open"));
    if (ev.newState === "open") {
      window.addEventListener("resize", onResize);
      menu.querySelector("button")?.focus({ preventScroll: true });
    } else {
      window.removeEventListener("resize", onResize);
    }
  });
  return h("span", { class: "rt-list-more-wrap" }, trigger, menu);
}
function rtListBase(plan) {
  const f = ui.rt.filter;
  if (f.runtime && typeof rtIsRuntimeDisabled === "function" && rtIsRuntimeDisabled(f.runtime)) {
    f.runtime = "";
    if (typeof rtArchiveInvalidate === "function") rtArchiveInvalidate();
  }
  const a = ui.rt.access;
  const d = ui.rt.dir;
  const setFilter = (patch) => { Object.assign(f, patch); rtArchiveInvalidate(); if (ui.rt.showArchived) { rtRenderListOnly(); void rtArchiveLoad(); } else if (rtDirServes(f)) rtRenderListOnly(); else void rtLoadDir().then(rtRenderListOnly); };
  // 输入法组字中不筛；目录已拿全时本地过滤即时生效，否则仍按 250ms 合并请求
  const search = (q) => { clearTimeout(ui.rt.searchTimer); ui.rt.searchTimer = setTimeout(() => setFilter({ q }), !ui.rt.showArchived && rtDirServes({ ...f, q }) ? 0 : 250); };
  // 搜索收起时列表上方只留标题与图标：搜索框和运行时筛选行都随「更多」菜单里的「搜索会话」一起出现
  const searchOpen = !!(ui.rt.searchOpen || f.q || f.runtime);
  rtListSearchToggle = () => rtToggleSearch(!rtListSearchIsOpen(), setFilter);
  queueMicrotask(rtSyncListSearchUi);
  const chipIcon = (id) => typeof piLogoSrc === "function" ? piLogoSrc(id) : `/logos/${id}.svg`;
  const chip = (v, label) => h("button", { type: "button", class: `rt-chip${f.runtime === v ? " active" : ""}`, "aria-pressed": String(f.runtime === v), onclick: () => setFilter({ runtime: v }) },
    v === "codex" ? h("img", { src: chipIcon("codex"), alt: "" }) : v === "claude-code" ? h("img", { src: chipIcon("claudecode"), alt: "" }) : v === "pi" ? h("span", { class: "rt-chip-pi", "aria-hidden": "true" }, "π") : v === "antigravity" ? h("img", { src: chipIcon("gemini"), alt: "" }) : v === "qodercn" ? h("img", { src: chipIcon("qoderapp"), alt: "" }) : null, label);
  const localEntries = rtArchiveDisplayEntries(d?.entries || [], false);
  const entries = f.q ? localEntries.filter(e => rtDirMatches(e, f.q)) : localEntries;
  rtReadSync(entries);
  queueMicrotask(rtRenderNavStatus);
  queueMicrotask(rtSyncMobileHeader);
  const folded = typeof roomFold === "function" ? roomFold(rtcFold(entries)) : rtcFold(entries);
  const live = folded.filter((e) => !e.archived);
  const archived = folded.filter((e) => e.archived);
  // 直接打开一个已归档的会话：列表先切到「已归档」；之后以用户在标题下拉里的选择为准
  if (ui.rt.showArchived == null && ui.rt.view?.session) ui.rt.showArchived = !!ui.rt.view.session.archived;
  const showArchived = !!ui.rt.showArchived;
  // 时钟上的计数与预约弹窗同一口径：所有可读的未归档预约消息，不随搜索 / 运行时筛选变化
  const scheduledCount = Math.max(0, Number(d?.scheduledCount) || 0);
  const shown = showArchived ? archived : live;
  const folderGrouped = rtFolderGroupingEnabled();
  const group = (g) => {
    if (g.entries.every(e => e.serviceNotifications)) return h("ul", { class: "rt-ul" }, g.entries.map(e => rtListItem(e, a)));
    // 两个视图的同名目录各记各的收起状态
    const ck = showArchived ? `archived:${g.key}` : g.key;
    const open = !ui.rt.collapsed[ck];
    return h("section", { class: "rt-group" },
      h("button", { type: "button", class: "rt-group-head", title: g.path || _t("工作目录未知"), "aria-expanded": String(open), onclick: () => { ui.rt.collapsed[ck] = open; rtRenderListOnly(); } },
        h("span", { class: `rt-caret${open ? " open" : ""}`, "aria-hidden": "true" }, "›"),
        h("span", { class: "rt-folder", "aria-hidden": "true" }),
        h("span", { class: "rt-group-name" }, g.label),
        !open && g.entries.some(rtUnread) ? h("span", { class: "rt-unread-dot", title: _t("有未读"), "aria-label": _t("有未读") }) : null,
        h("span", { class: "rt-group-count" }, String(g.entries.length))),
      open ? h("ul", { class: "rt-ul" }, g.entries.map((e) => rtListItem(e, a))) : null);
  };
  const renderEntries = (list) => {
    if (folderGrouped) return rtGroupByWorkspace(list).map(group);
    const ordered = typeof rtSortEntries === "function" ? rtSortEntries(list) : list;
    if (ordered.length && !showArchived && ui.view === "rt" && !rtId()) {
      plan.entries = ordered;
      plan.ul = h("ul", { class: "rt-ul rt-flat-ul" });
      return plan.ul;
    }
    return ordered.length ? h("ul", { class: "rt-ul rt-flat-ul" }, ordered.map((e) => rtListItem(e, a))) : null;
  };
  const scheduleLabel = scheduledCount ? _t("预约发送消息，{scheduledCount} 条", { scheduledCount }) : _t("预约发送消息");
  const scheduleBadge = scheduledCount > 99 ? "99+" : scheduledCount ? String(scheduledCount) : "";
  const usageTop = rtUsageTopActive(a);
  return h("aside", { class: `rt-list${searchOpen ? " search-open" : ""}`, "aria-label": _t("会话列表") },
    rtNavGlass(h("div", { class: "rt-list-head" }, rtListViewSwitch(live, archived),
      h("div", { class: "rt-head-actions" },
        h("button", { type: "button", class: "btn small rt-list-toggle", "aria-label": _t("收起会话列表"), onclick: () => rtCloseList() }, _t("返回")),
        h("button", { type: "button", class: `rt-icon-link${scheduledCount ? " has-count" : ""}`, "aria-label": scheduleLabel, title: scheduledCount ? _t("预约发送消息（{scheduledCount} 条）", { scheduledCount }) : _t("预约发送消息"), onclick: rtScheduledOverview }, rtClockIcon(),
          scheduledCount ? h("span", { class: "rt-schedule-count", "aria-hidden": "true" }, scheduleBadge) : null),
        rtListDesktopMore(searchOpen, setFilter, scheduleLabel, scheduleBadge),
        // 手机的状态区「⋯」（搜索 / 夜间 / 设置 / 连接状态）：底栏没有「更多」了，入口在会话页头部
        h("button", { type: "button", class: `rt-icon-link rt-status-link${searchOpen ? " active" : ""}`, "data-nav-more-trigger": "", title: _t("更多"), "aria-label": _t("更多"), "aria-controls": "nav-more", "aria-expanded": String(document.getElementById("nav-more")?.hidden === false), onclick: () => {
          // 菜单开关自己也能兜住：入口全局没挂上时就地开关 #nav-more；点下去菜单没有任何变化（原生 click 被杀）就再补一次。
          const menu = document.getElementById("nav-more"), before = menu ? menu.hidden : null;
          const toggle = () => {
            if (typeof window.navToggleStatus === "function") window.navToggleStatus();
            else if (menu) { menu.hidden = !menu.hidden; window.syncNavMore?.(); }
          };
          toggle();
          // 只在这一下真的没能让菜单变化时补一次：已经变化过（比如紧接着进设置把它收起）就再也不插手；
          // 期间用户又点了一下（时间戳变了）也不插手。
          const after = menu ? menu.hidden : null;
          const stamp = (window.piNavGearTapAt = Date.now());
          setTimeout(() => {
            if (after !== before || window.piNavGearTapAt !== stamp) return;
            const now = document.getElementById("nav-more");
            if (!now || now.hidden !== before) return;
            toggle();
          }, 260);
        } }, rtMoreDotsIcon())))),
    // 搜索默认收起成图标；有搜索词时保持展开，看得出列表正在被筛选
    searchOpen ? h("div", { class: "rt-search-row", id: "rt-search-box" },
      h("input", { class: "rt-search", type: "search", placeholder: _t("搜索标题或目录…"), "aria-label": _t("搜索会话"), value: f.q, "data-key": "rt-search",
        oninput: (ev) => { if (!ev.isComposing) search(ev.target.value); },
        oncompositionend: (ev) => search(ev.target.value),
        onkeydown: (ev) => { if (ev.key === "Escape") { ev.preventDefault(); rtToggleSearch(false, setFilter); } } })) : null,
    rtQuickRow(),
    // 手机玻璃球：直接拖动换位置，单击新建会话，按住后上滑进入待办。
    usageTop ? (() => { const top = rtRuntimesSummary({ top: true }); if (top) rtSummaryWatch(top.querySelector(".rt-rt-sum-grid") || top); return top; })()
      : rtPhone.matches && a && a.control ? (() => {
      const cur = ui.view === "rt-new" || ui.view === "rt-room-new";
      // 按住就绪的阈值压到 180ms：手指落下后很快就震动、给出「上滑」提示，与会话列表的待办页加号一致
      const HOLD_MS = 180, BUZZ_LEAD_MS = 80, SWIPE_UP = 36, DRIFT_X = 40;
      // 马达从收到指令到真正震起来有几十毫秒延迟，震动指令比「上滑」提示提前发，两者在手上才同时到；脉冲稍长一点更容易感到
      const HOLD_BUZZ = 20;
      // 震动反馈：不支持或用户关掉震动的设备上静默跳过（iOS Safari 没有 Vibration API）
      const buzz = (pattern) => { try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* 忽略 */ } };
      const hint = h("span", { class: "rt-new-hint", "aria-hidden": "true" }, _t("上滑进入待办"));
      let holdTimer = null, buzzTimer = null, startY = 0, startX = 0, holding = false, armed = false, suppressClick = false, preBuzzed = false;
      const cleanup = () => {
        clearTimeout(holdTimer); holdTimer = null; clearTimeout(buzzTimer); buzzTimer = null;
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onCancel, true);
        holding = false; armed = false;
        el.classList.remove("rt-new-holding", "rt-new-armed");
      };
      // 按住已经就绪，手指上滑越过阈值就武装；松手才真正进入待办。
      const onMove = (ev) => {
        if (!holding) return;
        const dy = ev.clientY - startY, dx = Math.abs(ev.clientX - startX);
        if (dx > DRIFT_X) { cleanup(); return; }
        if (dy <= -SWIPE_UP) {
          if (!armed) { armed = true; hint.textContent = _t("松开进入待办"); el.classList.add("rt-new-armed"); }
        } else if (armed) {
          // 又滑回来了：取消这次手势，松手还是普通新建
          armed = false; hint.textContent = _t("上滑进入待办"); el.classList.remove("rt-new-armed");
        }
      };
      const onUp = (ev) => {
        const commit = armed;
        cleanup();
        if (!commit) return;
        suppressClick = true;
        buzz([10, 30, 10]);
        if (ev.cancelable) ev.preventDefault();
        // 这是手势不是普通点击：结束按住的指针状态，让渲染与聚焦在这个手势里同步完成
        if (typeof pointerHeld !== "undefined") pointerHeld = false;
        if (location.hash !== "#/notes") location.hash = "#/notes";
        if (typeof route === "function") route();
        // 待办模块是按路由懒加载的：首次上滑时 notes.js 还没执行，notesFocusInput 不存在。
        // 此时只记下意图，模块加载完成后由 renderNotes 把新建浮层拉起来（手机）/ 聚焦输入框（PC）。
        if (typeof notesFocusInput === "function") notesFocusInput();
        else { ui.notesFocusInput = true; ui.notesComposerOpen = true; }
      };
      const onCancel = () => cleanup();
      const el = h("a", {
        class: `btn primary rt-new-btn${cur ? " current" : ""}`, href: rtNewModeHref(), "aria-current": cur ? "page" : null,
        "aria-label": _t("＋ 新建会话"), title: rtNotesAvailable() ? _t("新建会话（快捷键：双击 Ctrl；按住上滑进入待办记录）") : _t("新建会话（快捷键：双击 Ctrl）"), draggable: "false",
        // 长按时不要弹出浏览器自带的菜单（Android 的链接菜单、iOS 的链接预览）
        oncontextmenu: (ev) => ev.preventDefault(),
        onclick: (ev) => {
          if (suppressClick) { suppressClick = false; ev.preventDefault(); return; }
          ev.preventDefault();
          rtOpenSessionOrb({ button: el, entry: "list" });
          if (!preBuzzed) buzz(10);
          preBuzzed = false;
        },
        onpointerdown: (ev) => {
          if (ev.pointerType === "mouse" && ev.button !== 0) return;
          // 利用按下到松手的时间提前加载。只取模块，导航仍由短按决定，长按上滑仍去待办。
          const loader = window.piRouteModules;
          if (rtPhone.matches && loader?.has("rt-new") && ["idle", "error"].includes(loader.state("rt-new"))) {
            void loader.ensure("rt-new").catch(() => {}); // 路由入口负责重试和报错
          }
          // 待办是可选应用：这个构建没带笔记模块时，按住上滑这个手势不启用，新建按钮只做新建。
          if (!rtNotesAvailable()) return;
          cleanup(); suppressClick = false; preBuzzed = false; startY = ev.clientY; startX = ev.clientX;
          // 手指可能滑出这个小小的圆形按钮，移动与松手都放在 window 上听
          window.addEventListener("pointermove", onMove, true);
          window.addEventListener("pointerup", onUp, true);
          window.addEventListener("pointercancel", onCancel, true);
          holdTimer = setTimeout(() => { holdTimer = null; holding = true; hint.textContent = _t("上滑进入待办"); el.classList.add("rt-new-holding"); document.querySelector(".rt-new-coach")?.remove(); }, HOLD_MS);
          buzzTimer = setTimeout(() => { buzzTimer = null; preBuzzed = true; buzz(HOLD_BUZZ); }, HOLD_MS - BUZZ_LEAD_MS);
        }
      }, rtPhone.matches ? h("rt-new-aurora", { "aria-hidden": "true" }) : null,
      h("span", { class: "rt-new-plus", "aria-hidden": "true" }, "＋"), h("span", { class: "rt-new-text" }, _t("新建会话")), hint, rtNewCoachMark());
      window.piPhoneOrbPosition?.bind(el, {
        keepHold: (dx, dy) => holding && dy < 0 && -dy > Math.abs(dx) && Math.abs(dx) <= DRIFT_X,
        cancelHold: () => { cleanup(); el.querySelector(".rt-new-coach")?.remove(); },
      });
      return el;
    })() : null,
    // 运行时筛选跟着搜索一起出现 / 收起：不搜索时列表上方只留标题行，把高度让给会话
    searchOpen ? h("div", { class: "rt-chips rt-strip", id: "rt-runtime-filters", role: "group", "aria-label": _t("按运行时筛选"), "data-keep-scroll-x": "rt-runtime-filters" }, chip("", _t("全部")), (typeof rtEnabledRuntimePriorityList === "function" ? rtEnabledRuntimePriorityList() : (typeof rtRuntimePriorityList === "function" ? rtRuntimePriorityList() : RT_KINDS)).map((k) => chip(k, RT_SHORT[k]))) : null,
    !showArchived && typeof rtBgJobsNode === "function" ? rtBgJobsNode() : null,
    !showArchived && ui.rt.dirError ? h("p", { class: "field-error" }, ui.rt.dirError) : null,
    d && d.restricted ? h("p", { class: "muted small" }, d.restricted) : null,
    h("div", { class: "rt-items", "data-keep-scroll": "rt-items", onscroll: (ev) => {
      rtFlatJobs.get(ev.currentTarget.querySelector(".rt-flat-ul"))?.();
      rtArchiveScroll(ev.currentTarget);
    } },
      showArchived ? rtArchivePageNodes(renderEntries) : !d ? h("p", { class: "muted small rt-pad" }, _t("加载中…"))
        : !shown.length ? h("p", { class: "muted small rt-pad" }, f.q || f.runtime ? _t("没有符合条件的会话") : showArchived ? _t("没有已归档的会话。") : _t("还没有会话。新建一个，和 Codex、Claude Code、Pi 或 Antigravity 对话。"))
          : renderEntries(shown),
      !showArchived && d && d.total > entries.length ? h("p", { class: "muted small rt-pad" }, _t("共 {total} 项，已显示最近 {length} 项；用搜索缩小范围", { total: d.total, length: entries.length })) : null,
      // 会话列表到底之后先交代三个 runtime 的额度 / 余额，最后是最近访问的应用
      !showArchived && !usageTop ? (() => { const summary = rtRuntimesSummary(); if (summary) rtSummaryWatch(summary.querySelector(".rt-rt-sum-grid") || summary); return summary; })() : null,
      rtRecentAppsSegment()));
}

/**
 * 列表标题即视图切换：「会话 ▾」下拉选「会话」或「已归档」，列表只显示所选的一类。
 * 已归档的不标未读；看已归档时，会话里有未读就在标题旁出个点。
 */
function rtListViewSwitch(live, archived) {
  const showArchived = !!ui.rt.showArchived;
  const open = !!ui.rt.viewMenuOpen;
  const pick = (v) => {
    ui.rt.viewMenuOpen = false;
    if (!ui.rt.showArchived) ui.rt.liveListScroll = document.querySelector('.rt-items')?.scrollTop || 0;
    if (ui.rt.showArchived) { const box = document.querySelector('.rt-items'); if (box) rtArchiveState().scroll = box.scrollTop; }
    ui.rt.showArchived = v;
    rtRenderListOnly();
    const box = document.querySelector('.rt-items');
    if (box) box.scrollTop = v ? rtArchiveState().scroll : (ui.rt.liveListScroll || 0);
    if (v && box) rtArchiveScroll(box);
    else if (!v && (!rtDirServes() || Date.now() - (ui.rt.dirAt || 0) > 60_000)) void rtLoadDir().then(rtRenderListOnly);
    document.querySelector(".rt-view-switch")?.focus();
  };
  const item = (v, label, list) => h("button", {
    type: "button", role: "menuitemradio", class: "rt-view-item", "aria-checked": String(showArchived === v), onclick: () => pick(v)
  }, h("span", { class: "rt-view-check", "aria-hidden": "true" }, showArchived === v ? piMark("check") : ""), h("span", { class: "rt-view-label" }, label),
    list.some(rtUnread) ? h("span", { class: "rt-unread-dot", title: _t("有未读"), "aria-label": _t("有未读") }) : null,
    h("span", { class: "rt-group-count" }, v ? (rtArchiveCache?.pages.length ? String(rtArchiveCache.total) : "") : String(list.length)));
  const onkeydown = (ev) => {
    if (ev.key === "Escape" && open) { ev.preventDefault(); rtSetViewMenu(false); document.querySelector(".rt-view-switch")?.focus(); return; }
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    ev.preventDefault();
    if (!open) { rtSetViewMenu(true); document.querySelector(".rt-view-item[aria-checked=true]")?.focus(); return; }
    const items = [...document.querySelectorAll(".rt-view-item")];
    const i = items.indexOf(document.activeElement);
    items[(i + (ev.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  };
  return h("div", { class: "rt-view-wrap", onkeydown },
    h("h2", {}, h("button", {
      type: "button", class: "rt-view-switch", "aria-haspopup": "menu", "aria-expanded": String(open), "aria-controls": "rt-view-menu",
      title: _t("切换会话 / 已归档"), onclick: () => rtSetViewMenu(!open)
    }, showArchived ? _t("已归档") : _t("会话"),
      !open && showArchived && live.some(rtUnread) ? h("span", { class: "rt-unread-dot", title: _t("会话里有未读"), "aria-label": _t("会话里有未读") }) : null,
      h("span", { class: `rt-caret rt-view-caret${open ? " open" : ""}`, "aria-hidden": "true" }, "›"))),
    open ? h("div", { class: "rt-view-menu", id: "rt-view-menu", role: "menu", "aria-label": _t("列表视图") },
      item(false, _t("会话"), live), item(true, _t("已归档"), archived)) : null);
}
function rtSetViewMenu(open) {
  if (!!ui.rt.viewMenuOpen === open) return;
  ui.rt.viewMenuOpen = open;
  rtRenderListOnly();
}

// Pending rows stay hidden even if an SSE reload returns the old server snapshot.
// Failed rows remain available for retry, including failures after server-side archiving.
function rtArchiveDisplayEntries(entries, archived, includeFailures = true) {
  const rows = new Map(entries.map(e => [e.id, e]));
  for (const [id, entry] of includeFailures ? rtArchiveFailures : []) {
    // 快照是失败那一刻的样子：部署 / 验证状态（带自己走的计时）早已过期，不显示
    if (!!entry.archived === archived && (!ui.rt.filter.runtime || entry.runtimeKind === ui.rt.filter.runtime) && rtDirMatches(entry, ui.rt.filter.q)) { const { deploy, verify, ...rest } = entry; rows.set(id, rest); }
  }
  return [...rows.values()].filter(e => !rtArchivePending.has(e.id));
}
function rtArchiveBusy(id) { return rtArchivePending.has(id); }
/** 归档 / 恢复的结果走统一通知条：同一个 key，后到的替换先到的（一次只留一条），不跟着列表重绘。 */
function rtArchiveNotice(options) {
  return globalThis.piNotice?.show({ key: "archive", scene: "archive", ...options });
}
/** 列表里排第一的（未归档、符合当前筛选的）条目；没有则为 null。 */
function rtLatestListEntry(excludeId) {
  const f = ui.rt.filter;
  const local = rtArchiveDisplayEntries(ui.rt.dir?.entries || [], false).filter((e) => e.id !== excludeId);
  const entries = f.q ? local.filter((e) => rtDirMatches(e, f.q)) : local;
  const folded = typeof roomFold === "function" ? roomFold(rtcFold(entries)) : rtcFold(entries);
  const live = folded.filter((e) => !e.archived);
  if (rtFolderGroupingEnabled()) return rtGroupByWorkspace(live)[0]?.entries[0] || null;
  return (typeof rtSortEntries === "function" ? rtSortEntries(live) : live)[0] || null;
}
/**
 * 归档了正在看的会话之后去哪：手机回会话列表；PC 需要展示详情，默认打开列表里最新的一条，
 * 列表里已经没有会话了才落到空白兜底页（#/rt）。用 replace，已归档的会话不留在返回链路里。
 */
function rtLeaveArchivedSession(id) {
  if (ui.view !== "rt" || rtId() !== id) return;
  const next = rtPhone.matches ? null : rtLatestListEntry(id);
  if (next && typeof rtMarkDetailEntry === "function") rtMarkDetailEntry("list");
  location.replace(next?.href || "#/rt");
}

/** 归档 / 恢复：即时收起当前项，逐条独立处理，后台清理完成后提供恢复入口。 */
async function rtArchive(e, archived, btn) {
  if (rtArchiveBusy(e.id)) return;
  let done = false;
  rtArchiveFailures.delete(e.id);
  rtArchivePending.set(e.id, { entry: e, archived });
  if (btn) { btn.disabled = true; btn.textContent = archived ? _t("归档中…") : _t("恢复中…"); }
  rtRenderListOnly();
  try {
    const result = await api(`/api/runtime-sessions/${e.id}/archive`, { method: "POST", body: JSON.stringify({ archived }) });
    // Reject older directory requests and update locally before background reconciliation.
    ui.rt.dirGeneration = (ui.rt.dirGeneration || 0) + 1;
    if (ui.rt.dir) {
      const previous = ui.rt.dir.entries;
      const entries = previous.filter(row => row.id !== e.id);
      if (!archived && (!ui.rt.filter.runtime || ui.rt.filter.runtime === e.runtimeKind) && rtDirMatches(e, ui.rt.filter.q)) entries.push({ ...e, archived });
      ui.rt.dir = { ...ui.rt.dir, entries, total: Math.max(0, (ui.rt.dir.total ?? previous.length) + entries.length - previous.length) };
    }
    rtArchiveInvalidate();
    // 归档后输入区只读：同时清掉这个会话的文字与图片草稿，别让「草稿」标签和过期图片留在已归档会话里
    if (archived) {
      if (ui.rt.drafts) ui.rt.drafts[e.id] = "";
      if (typeof rtClearImageDraft === "function") rtClearImageDraft(e.id);
      // 幂等键只属于当前打开的会话，归档别的会话时不要碰正在发送的重试状态
      if (e.id === rtId()) { ui.rt.sendKey = null; ui.rt.queueKey = null; }
    }
    const removed = result && result.worktree && result.worktree.removedAt;
    // 归档 / 恢复成功：统一满宽标准通知条，保留简短状态文案与撤销入口；worktree 被删时附上说明。
    const undoEntry = { ...e, archived };
    rtArchiveNotice({
      tone: "success",
      text: archived ? _t("已归档") : _t("已恢复"),
      note: removed ? _t("worktree 已删除，恢复后不含代码改动") : "",
      say: archived ? _t("已归档：{title}", { title: e.title }) : _t("已恢复：{title}", { title: e.title }),
      action: { label: removed && archived ? _t("恢复到列表") : archived ? _t("撤销归档") : _t("撤销恢复"), run: () => { void rtArchive(undoEntry, !undoEntry.archived); } },
    });
    done = true;
  } catch (err) {
    // 服务端明确拒绝（部署还没结束）：状态没变，列表里的真实行还在，不留失败快照；说清楚等什么
    if (err.code === "RT_DEPLOY_PENDING") rtArchiveNotice({ tone: "error", text: _t("暂时不能归档「{title}」：{message}", { title: e.title, message: err.message }) });
    else {
      rtArchiveFailures.set(e.id, e);
      rtArchiveNotice({ tone: "error", text: _t("{v1}未完成「{title}」：{message}，可在列表重试", { v1: archived ? _t("归档") : _t("恢复"), title: e.title, message: err.message }) });
    }
  } finally {
    rtArchivePending.delete(e.id);
    rtRenderListOnly();
  }
  // Neither list reconciliation nor detail loading holds up another archive action.
  void rtLoadDir().then(rtRenderListOnly);
  if (done && archived && e.id === rtId()) { rtLeaveArchivedSession(e.id); return; }
  if (e.id === rtId()) {
    const gen = ui.rt.gen;
    void rtLoadView(e.id, gen).then(() => { if (rtReadCurrent(e.id, gen)) rtRenderSoft(); });
  }
}
/** 会话里还有没发出的文字或图片草稿：列表在状态标签前显示「草稿」 */
function rtSessionHasDraft(id) {
  if (!id) return false;
  const saved = typeof rtImageDrafts === "object" && rtImageDrafts ? rtImageDrafts[id] : undefined;
  const text = ui.rt.drafts?.[id] ?? saved?.text ?? "";
  return !!String(text).trim() || !!saved?.images?.length;
}
function rtDraftBadge(id) {
  return rtSessionHasDraft(id) ? h("span", { class: "badge", title: _t("输入框里有未发送的草稿"), "data-rt-draft-badge": "" }, _t("草稿")) : null;
}
/** 推荐操作标签：只有快捷回复的第一条本身就是 action（部署 / 归档）时才显示，打开会话即可一键执行。
 *  排队 / 等待 / 部署中时下一步是看部署结果，不再展示旧的推荐操作标签（部署结束会按新回复重新生成）。 */
const RT_LIST_QUICK_ACTIONS = new Set(["deploy", "archive", "upgrade"]);
function rtQuickActionBadge(e) {
  const a = e.quickAction;
  // 部署已成功（请求还没从队列里消失的那一瞬或列表还没刷新）：只认归档，旧的「部署」推荐不再出现
  const deployed = e.deploy?.progress?.phase === "ready";
  // 「开始改」（问答会话升级成能改文件）和部署、归档一样是带代码执行的推荐，列表上同样显示推荐操作标签
  if ((e.deploy && !deployed) || !a?.label || !RT_LIST_QUICK_ACTIONS.has(a.action) || (deployed && a.action !== "archive")) return null;
  // 服务端给的是固定中文名（部署 / 提交并部署 / 归档会话 / 开始改），显示时再翻译；
  // 带方案选择的「开始改」推荐保留了模型起的名字（「选 1 开始改」），列表上仍统一叫「开始改」
  const label = a.action === "upgrade" ? _t("开始改") : _t(a.label);
  // 英文的完整名（Commit and deploy / Archive session / Start editing）在列表标签里放不下：
  // 英文下标签只写动作短词（只在英文分支取词条，中文仍显示服务端给的完整名），完整名留在悬停与读屏说明
  const short = window.i18n?.locale?.() === "en" ? ({ archive: _t("归档"), deploy: _t("部署"), upgrade: _t("改") }[a.action] || label) : label;
  return rtRecommendationBadge(a.action, short, _t("推荐操作：{label}（打开会话后可执行）", { label }), _t("推荐操作：{label}", { label }));
}
function rtRecommendationIcon() {
  return rtMiniIcon(RT_MINI_PATHS.next, { className: "rt-item-quick-action-icon", size: 11, attrs: { "stroke-width": "1.6" } });
}
function rtRecommendationBadge(action, label, title, aria = label) {
  const archive = action === "archive";
  return h("span", {
    class: `badge ${archive ? "ok" : "warn"} rt-item-quick-action`, "data-rt-quick-action": action,
    title, "aria-label": aria
  }, rtRecommendationIcon(), h("span", { class: "rt-item-quick-action-label" }, label));
}
/** 预约标签：会话里排着预约发送的消息时显示「预约 12:04」（非当天带日期），悬停看完整时间；点开会话可修改或撤销 */
function rtScheduledBadge(e) {
  if (!e.scheduledNext) return null;
  const at = new Date(e.scheduledNext);
  if (!Number.isFinite(at.getTime())) return null;
  const now = new Date(), sameDay = at.toDateString() === now.toDateString();
  const clock = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const text = sameDay ? clock : `${at.getMonth() + 1}/${at.getDate()} ${clock}`;
  return h("span", {
    class: "badge accent rt-item-scheduled", "data-rt-scheduled-badge": e.scheduledNext,
    title: _t("预约发送：{v1}（打开会话可修改或撤销）", { v1: rtScheduleLabel(e.scheduledNext) }), "aria-label": _t("预约发送于 {v1}", { v1: rtScheduleLabel(e.scheduledNext) })
  }, rtMiniIcon(["M12 8v4l3 2", "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0"], { className: "rt-item-scheduled-icon", size: 11 }), _t("预约 {text}", { text }));
}
/**
 * 额度用尽后自动续聊的倒计时：最多两个粒度（1d5h / 5h23m / 23m），和部署计时同一套单位。
 * 只写剩余时间，前缀「自动续聊」由标签自己加。
 */
function rtQuotaResumeLeft(scheduledFor, now = Date.now()) {
  const at = Date.parse(scheduledFor);
  if (!Number.isFinite(at)) return "";
  const left = Math.max(0, Math.floor((at - now) / 1000));
  const days = Math.floor(left / 86400), hours = Math.floor(left % 86400 / 3600), minutes = Math.floor(left % 3600 / 60);
  if (days) return `${days}d${hours ? `${hours}h` : ""}`;
  if (hours) return `${hours}h${minutes ? `${minutes}m` : ""}`;
  return left < 60 ? "<1m" : `${minutes}m`;
}
/**
 * 自动续聊标签：整轮被额度（5 小时 / 周窗口）打断、平台已安排在窗口重置后自动继续时，
 * 用它替代「被中断」——列表里才能看到还差多久、不用去会话详情找。倒计时由 rtTickVisibleTimes 每秒刷新。
 */
function rtQuotaResumeBadge(e) {
  const q = e && e.quotaResumeNext;
  if (!q || !q.scheduledFor || !Number.isFinite(Date.parse(q.scheduledFor))) return null;
  const at = new Date(q.scheduledFor);
  const when = at.toLocaleString(_tlang(), { timeZone: _tzone(), hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const why = q.mismatch ? _t("额度读数与报错不一致") : q.known === false ? _t("额度暂时用尽") : _t("{v1}额度已用尽", { v1: q.window || _t("额度") });
  const title = q.mismatch
    ? _t("额度读数显示还有额度，但服务端报错要等更久（读数与报错不一致），北京时间 {when} {v2}（不需要你操作，打开会话可取消）", { when, v2: q.mismatch.rechecked ? _t("按报错时间自动继续") : _t("左右先试发一次") })
    : _t("{why}，预计北京时间 {when} 重置后自动继续（不需要你操作，打开会话可取消）", { why, when });
  return h("span", {
    class: "badge accent rt-item-quota-resume", "data-rt-quota-resume": q.scheduledFor,
    title, "aria-label": _t("{why}，自动续聊倒计时 {v2}", { why, v2: rtQuotaResumeLeft(q.scheduledFor) })
  }, rtMiniIcon(["M12 8v4l3 2", "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0"], { className: "rt-item-scheduled-icon", size: 11 }),
    _t("自动续聊 "), h("span", { "data-rt-quota-resume-left": q.scheduledFor }, rtQuotaResumeLeft(q.scheduledFor)));
}
/** 输入、发图、发送或退回草稿后只更新这一行的标签，不重绘列表（避免滚动和焦点跳动） */
function rtSyncDraftBadge(id) {
  if (!id || typeof document === "undefined") return;
  const sub = document.querySelector(`.rt-li[data-id="${CSS.escape(id)}"] .rt-item-sub`);
  if (!sub) return;
  const existing = sub.querySelector("[data-rt-draft-badge]");
  if (!rtSessionHasDraft(id)) { existing?.remove(); return; }
  if (!existing) {
    const anchor = sub.querySelector(".rt-item-note, .rt-item-model");
    if (anchor) anchor.after(rtDraftBadge(id));
    else sub.prepend(rtDraftBadge(id));
  }
}
/** 从待办 / 推荐任务发起的会话：列表行里单独一个关联图标，不占会话提示的统计数字。
 *  推荐任务本身是待办聚合，沿用同一套图标位置，只把图形换成叠层；两者都是灰色线性图标，
 *  颜色只留给状态胶囊（运行中 / 归档 / 部署待处理），来源标记不再抢注意力。 */
function rtSessionLinkIcon(e) {
  const recommendation = e.recommendationRef;
  const noteId = e.noteRef?.noteId;
  if (!recommendation && !noteId) return null;
  const aggregate = !!recommendation;
  const detail = aggregate ? [recommendation.title || _t("推荐任务"), recommendation.sourceCount ? _t("{sourceCount} 条待办", { sourceCount: recommendation.sourceCount }) : ""].filter(Boolean).join(" · ") : _t("从待办记录发起");
  return h("span", {
    class: `rt-item-note${aggregate ? " rt-item-recommendation" : ""}`, role: "img",
    "aria-label": aggregate ? _t("关联推荐任务") : _t("关联待办"),
    title: `${aggregate ? _t("关联推荐任务") : _t("关联待办")}：${detail}`,
    "data-rt-note-icon": aggregate ? null : "",
    "data-rt-recommendation-icon": aggregate ? "" : null
  }, rtMiniIcon(RT_MINI_PATHS[aggregate ? "recommendation" : "note"], { size: 12 }));
}
/** 聊天优先的会话阶段（v4.37）只有两种：问答 = chat，其余一律 build。列表行读目录的 stage；详情页没有目录项时按会话本身的 mode 判断。 */
function rtSessionStage(e) {
  if (!e) return "";
  if (e.stage === "chat" || e.stage === "build") return e.stage;
  return e.mode === "chat" ? "chat" : "build";
}
/** 会话阶段小图标：问答 = 对话气泡，构建 = 小锤子。只是标记、不能点，灰色线条，和关联待办图标一样大；
 *  列表与详情均嵌入状态标签最前。 */
function rtSessionStageIcon(e, { size = 12, className = "rt-item-stage" } = {}) {
  const stage = rtSessionStage(e);
  if (!stage) return null;
  const tip = stage === "chat" ? _t("问答阶段：只读，不改文件") : _t("构建中：可以改文件");
  return h("span", { class: className, role: "img", "aria-label": tip, title: tip, "data-rt-stage": stage },
    rtMiniIcon(RT_MINI_PATHS[stage === "chat" ? "message" : "hammer"], { size }));
}
/** 观察不是实时的会话（补读中 / 待核对 / 观察中断 / 部分）：状态可能不是最新，要在主标签这一档就看到 */
function rtObservationBadge(e) {
  if (!e.observation || e.observation === "live") return null;
  const node = badge(RT_OBS[e.observation] || e.observation, "warn");
  node.setAttribute("data-rt-state", "observation");
  node.title = _t("状态观察：{v1}，下面的状态可能不是最新", { v1: RT_OBS[e.observation] || e.observation });
  return node;
}
/**
 * 会话状态的主标签与它的来源。列表行与详情头部共用这一个函数，文案 / 颜色 / 计时规则只在这里定义；每个会话必有主标签。
 * 优先级：部署需要人 / 正在解决冲突 > 额度打断后的自动续聊（含「解决冲突那一轮被额度打断、等续聊」的部署暂停：只显示这一个） > 会话进行中 / 异常（创建中、运行中、排队中、等待你处理、停止中、被中断、失败）
 *   > 观察非实时 > 部署进度 > 本地验证 > 推荐操作 > 预约发送 > 兜底（按最后一轮结果：本轮完成 / 本轮失败 / 已停止 / 已结束 / 空闲 / 状态未知）。
 * overlay=true 表示主标签盖掉了会话自身状态（部署、验证、推荐操作、预约、观察），详情头部在它后面补一个会话自身状态标签；
 * 额度自动续聊本身就是「被中断」的细化，不另补。
 */
/** 部署门禁的验证任务：正常门禁 deploy-gate 和小改动快车道 deploy-fast 一样，跟着部署状态走，不单独显示验证标签。 */
function rtIsDeployVerify(profile) { return profile === "deploy-gate" || profile === "deploy-fast"; }
function rtSessionPrimaryState(e) {
  // 解决冲突那一轮被额度打断、已排好自动续聊：部署只是暂停，标签交给下面的「自动续聊」，不再并排「部署待处理」「被中断」
  const deployPaused = e.deploy && e.deploy.state === "resolving" && !!e.deploy.waitingQuota;
  const deployHuman = e.deploy && !deployPaused && (e.deploy.state === "needs-human" || e.deploy.state === "resolving");
  if (deployHuman) return { node: rtDeployBadge(e.deploy), overlay: true };
  // 额度打断已经排好自动续聊：标签要说「还差多久自己继续」，比单纯「被中断」有用
  const quotaResume = rtQuotaResumeBadge(e);
  if (quotaResume) {
    if (deployPaused) quotaResume.title = _t("{title}；部署暂停，续聊完成合并后自动重新提交部署", { title: quotaResume.title });
    return { node: quotaResume, overlay: false };
  }
  // 续聊时刻还没同步到列表：用部署暂停标签兜底，仍只显示一个
  if (deployPaused) return { node: rtDeployBadge(e.deploy), overlay: false };
  const attention = RT_ATTENTION[e.status] ? rtListAttention(e, RT_ATTENTION[e.status]) : null;
  if (attention) return { node: attention, overlay: false };
  const observation = rtObservationBadge(e);
  if (observation) return { node: observation, overlay: true };
  const quick = rtQuickActionBadge(e);
  // 部署正在通过新 CI 验证引擎跑门禁：列表显示「验证排队 / 验证中」，并保留雷达进度小动图
  const deployPhase = e.deploy?.progress?.phase;
  const deployRunningGate = e.deploy && !e.deploy.ended && e.deploy.state === "started"
    && (!deployPhase || deployPhase === "preparing")
    && e.verify && e.verify.active && rtIsDeployVerify(e.verify.profile);
  if (deployRunningGate) return { node: rtVerifyBadge(e.verify, e.deploy), overlay: true };
  // 部署成功后下一步是推荐操作（归档会话）：它出现时不再并排放一个「部署成功」
  if (e.deploy && !(quick && e.deploy.progress?.phase === "ready")) return { node: rtDeployBadge(e.deploy), overlay: true };
  if (e.verify && !(rtIsDeployVerify(e.verify.profile) && !e.verify.active)) return { node: rtVerifyBadge(e.verify), overlay: true };
  const overlay = quick || rtScheduledBadge(e);
  if (overlay) return { node: overlay, overlay: true };
  return { node: rtBaseStateBadge(e), overlay: false };
}
/** 会话行上只放一个状态标签（第二个参数保留给旧调用，不再使用）；草稿、外部写入不是状态，仍可并排显示。 */
function rtSessionStatusBadge(e) {
  let { node } = rtSessionPrimaryState(e);
  // 只替换列表里的完成或待答问询，保留审批、部署、异常等主状态。
  const state = node?.getAttribute("data-rt-state");
  if (state === "completed" && e.waitingChoice === "replies") node = rtRecommendationBadge("choice", _t("等待选择"), _t("打开会话查看推荐操作"));
  if (state === "waiting-input" && e.waitingChoice === "question") node = rtRecommendationBadge("choice", _t("等待选择"), _t("打开会话回答问题"));
  node = rtSessionTypeStateBadge(node, e);
  const progress = e.phaseProgress;
  if (!progress?.total) return node;
  // 部署饼图自带图标，计时仍挂在标签本身。把走秒文字移到子节点，避免刷新时擦掉进度。
  if (node.hasAttribute("data-rt-deploy-start") || node.hasAttribute("data-rt-verify-start")) {
    node.append(rtSessionStateLabel(node));
  }
  const suffix = _t(" · 计划 {plan}", { plan: `${progress.done}/${progress.total}` });
  node.append(suffix);
  const aria = node.getAttribute("aria-label");
  if (aria) node.setAttribute("aria-label", aria + suffix);
  return node;
}
/** 每秒只更新这段文字，保留同一标签里的图标和计划进度。 */
function rtSessionStateLabel(node) {
  const label = h("span", { class: "rt-item-state-label" }, ...node.childNodes);
  for (const attr of ["data-rt-turn-start", "data-rt-elapsed-prefix", "data-rt-deploy-start", "data-rt-verify-start"]) {
    if (node.hasAttribute(attr)) {
      label.setAttribute(attr, node.getAttribute(attr));
      node.removeAttribute(attr);
    }
  }
  return label;
}
/** 列表与详情共用类型图标的尺寸、优先级与计时动效。 */
function rtSessionTypeStateBadge(node, e) {
  // 状态已有语义图标（含 CSS 部署饼图）时，不再叠加会话类型图标。
  if (node?.querySelector("svg, img, [role=img]") || node?.hasAttribute("data-rt-deploy-pie")) return node;
  if (node) {
    const label = rtSessionStateLabel(node);
    node.setAttribute("data-rt-stage-badge", "");
    const icon = rtSessionStageIcon(e);
    // 有计时才动：构建阶段运行中 = 锤子一直砸（smash），其余计时（问答阶段、排队等）只轻呼吸两次。
    if (icon && ["data-rt-turn-start", "data-rt-deploy-start", "data-rt-verify-start"].some(attr => label.hasAttribute(attr))) {
      const smash = icon.getAttribute("data-rt-stage") === "build" && node.getAttribute("data-rt-state") === "running";
      icon.setAttribute("data-rt-stage-timed", smash ? "smash" : "");
    }
    node.append(icon, label);
  }
  return node;
}
/** 详情头部沿用原状态，不做列表专用的「等待选择」替换。主标签盖掉了会话自身状态时，再补一个会话自身状态。 */
function rtSessionStatusBadges(e) {
  const { node, overlay } = rtSessionPrimaryState(e);
  const primary = rtSessionTypeStateBadge(node, e);
  return overlay ? [primary, rtBaseStateBadge(e)] : [primary];
}
function rtSessionListContent(e) {
  const unread = rtUnread(e), orderAt = rtTurnOrderAt(e), knownTime = !!orderAt;
  return [
      rtAvatarUnread(e.serviceNotifications ? h("span", { class: "rt-avatar", "aria-hidden": "true" }, "🔔") : rtAvatar(e.runtimeKind, e.model, "", true), rtUnreadCount(e), e.pendingApprovals || 0, e.status === "waiting-input", !e.archived && e.waitingChoice === "question" ? 1 : 0),
      h("span", { class: "rt-item-main" },
        h("span", { class: "rt-item-top" },
          h("span", { class: "rt-item-title" }, unread ? h("span", { class: "sr-only" }, _t("未读：")) : null, e.serviceNotifications ? _t("通知服务") : e.title),
          h("time", { class: "rt-item-time", datetime: knownTime ? orderAt : null, title: knownTime ? _t("最近轮次开始或结束：{v1}", { v1: rtTime(orderAt) }) : _t("暂无轮次时间") }, knownTime ? rtAgo(orderAt).replace(" 分钟前", " 分钟").replace(" 小时前", " 小时") : "—")),
        h("span", { class: "rt-item-sub", "data-rt-phase-progress": e.phaseProgress?.total ? "" : null },
          e.serviceNotifications ? h("span", { class: "rt-item-model" }, e.preview) : null,
          rtSessionLinkIcon(e),
          rtDraftBadge(e.id),
          // 等待审批 / 待审批数算进头像上的红色数字角标，这里不再重复
          // 通知服务是聚合出来的虚拟会话，没有「本轮完成」这类轮次状态，行里只放最近通知摘要
          e.serviceNotifications ? null : rtSessionStatusBadge(e),
          e.conflict ? badge(_t("外部写入"), "warn") : null))];
}

/** 触屏设备（手机）左滑会话行露出归档入口，点入口再半屏确认；有 hover 的鼠标设备仍用 hover 显示按钮 */
const RT_SWIPE_W = 84;
const rtHoverNone = typeof window.matchMedia === "function" ? window.matchMedia("(hover: none)") : null;
const rtNarrowForSwipe = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 760px)") : null;
/** 手机布局（窄屏）或触屏：行的左滑布局；宽屏鼠标设备保持 hover 小按钮 */
function rtSwipeEnabled() {
  try { return !!rtNarrowForSwipe?.matches || !!rtHoverNone?.matches; } catch { return false; }
}

/**
 * 手指按在某一行上的这段时间不能重绘整张列表：会话状态 / 目录刷新会 replaceWith 整个列表，
 * 手指下的那一行被换掉，后续 move / up 落到已摘除的节点上，滑动 / 点按就悄悄丢了。
 * 这段时间的重绘先挂起，手指抬起后补一次；兜底超时防止 pointerup 丢失后列表一直不刷新。
 */
let rtRowPressBusy = false, rtRowPressPending = false, rtRowPressGuard = 0, rtRowPressFlush = 0;
function rtRowPress(on) {
  clearTimeout(rtRowPressGuard); clearTimeout(rtRowPressFlush);
  rtRowPressBusy = on;
  if (on) { rtRowPressGuard = setTimeout(() => rtRowPress(false), 5000); return; }
  // 点按之后紧跟着还有 click：晚一点再补重绘，别把刚点的行换掉
  if (rtRowPressPending) rtRowPressFlush = setTimeout(() => { if (rtRowPressBusy || !rtRowPressPending) return; rtRowPressPending = false; rtDirectoryRenderListOnly(); }, 350);
}

/**
 * 运行中 / 等待处理 / 停止中的会话没有归档入口，露出按钮后的提示要说清「现在为什么不能归档、先做什么」。
 */
function rtArchiveBlockedNote(e) {
  switch (e && e.status) {
    case "creating": return _t("会话还在创建，建好之后才能归档");
    case "running": return _t("会话正在运行，停止后才能归档");
    case "waiting-input": return _t("会话在等你处理，处理完或停止后才能归档");
    case "stopping": return _t("会话正在停止，停下来之后才能归档");
    default: return "";
  }
}

/** 行滑开 / 收起：整行向左滑出 RT_SWIPE_W，露出背后那颗归档 / 恢复按钮 */
function rtSwipeShift(li, item, open) {
  if (!li || !item) return;
  item.style.transform = open ? `translateX(-${RT_SWIPE_W}px)` : "";
  li.classList.toggle("swipe-open", !!open);
}

/** 收起当前露出归档入口的行；exceptId 是要保留的那一行 */
function rtSwipeClose(exceptId) {
  const li = document.querySelector(".rt-li.swipe-open");
  if (!li || li.dataset.id === exceptId) return;
  rtSwipeShift(li, li.querySelector(".rt-item"), false);
  if (ui.rt.swipeOpen === li.dataset.id) ui.rt.swipeOpen = null;
}

/** 收起这一行自己（点行内其它地方 / 点了不能归档的入口之后） */
function rtSwipeCloseRow(li, item) {
  rtSwipeShift(li, item, false);
  if (ui.rt.swipeOpen === li.dataset.id) ui.rt.swipeOpen = null;
}

/** 手指按在归档 / 恢复入口上，按下到抬起的位移超过这个值就算滑动，不当作点按 */
const RT_ACT_TAP_SLOP = 10;
/** 抬手之后等这么久再替浏览器补点入口：原生 click 一般先到，这里只是兜底 */
const RT_ACT_TAP_FALLBACK_MS = 260;
/** 拖动结束补发的 click 拦掉之后，拖动标记留这么久：键盘 / 读屏点入口没有 pointerdown，标记卡住会吞掉那次点击 */
const RT_DRAG_CLICK_GUARD_MS = 800;

/**
 * 触屏会话行的左滑（Apple 式）：向左滑跟手露出右侧归档 / 恢复按钮，滑过一半松手就停住，点行内其它地方收起。
 * 竖直方向的滑动仍然交给列表滚动；滑开之后抬手补发的 click 要拦掉，否则会顺手打开这个会话。
 * 只对触摸指针接管，鼠标设备仍用 hover 小按钮。当前滑开的行记在 ui.rt.swipeOpen，列表重绘后仍是滑开的。
 * 按在归档 / 恢复入口上的点按不接管滑动：抬手即算一次点按（onActEnd），不把「能不能归档」交给浏览器是否补发 click。
 */
function rtSwipeRow(li, item) {
  let pid = null, startX = 0, startY = 0, base = 0, cur = 0, axis = "", dragged = false, touching = false, dragger = null;
  // 这一次按在归档 / 恢复入口上（不是滑动）；actFallback 是替浏览器补点的那次定时，dragGuard 收回拖动标记
  let actPress = null, actFallback = 0, dragGuard = 0, actGuard = 0;
  const detachAct = () => {
    clearTimeout(actGuard);
    document.removeEventListener("pointerup", onActEnd, true);
    document.removeEventListener("pointercancel", onActCancel, true);
  };
  const isOpen = () => li.classList.contains("swipe-open");
  const actOf = (target) => target instanceof Element ? target.closest(".rt-item-act") : null;
  const restoreDrag = () => { if (dragger) { dragger.setAttribute("draggable", "true"); dragger = null; } };
  const reset = () => { pid = null; axis = ""; li.classList.remove("swiping"); restoreDrag(); rtRowPress(false); };
  const shift = (value) => { cur = Math.max(-RT_SWIPE_W, Math.min(0, value)); item.style.transform = cur ? `translateX(${cur}px)` : ""; };
  const settle = (open) => {
    rtSwipeShift(li, item, open);
    if (open) ui.rt.swipeOpen = li.dataset.id;
    else if (ui.rt.swipeOpen === li.dataset.id) ui.rt.swipeOpen = null;
    if (open) { try { navigator.vibrate?.(10); } catch { /* 不支持震动 */ } }
  };
  /**
   * 入口上的一次点按，抬手就收尾：浏览器有时不补发 click（点一下只是停住列表惯性、按住期间列表重绘换掉了节点、
   * iOS 的双击缩放判定），只等 click 会让人点第二次。原生 click 先到就取消这次补点，正常点击不重复。
   */
  const onActEnd = (ev) => {
    const press = actPress;
    if (!press || ev.pointerId !== press.id) return;
    press.el.classList.remove("is-pressed");
    actPress = null;
    detachAct();
    rtRowPress(false);
    if (ev.type === "pointercancel") return;
    // 手指在入口上滑开了：不算点按，也不拦这次手势
    if (Math.abs(ev.clientX - press.x) > RT_ACT_TAP_SLOP || Math.abs(ev.clientY - press.y) > RT_ACT_TAP_SLOP) return;
    clearTimeout(actFallback);
    actFallback = setTimeout(() => {
      actFallback = 0;
      // 按住的这一下被列表重绘换掉了节点：按行 id 找回现在这颗入口再点
      const el = press.el.isConnected ? press.el
        : document.querySelector(`.rt-li[data-id="${CSS.escape(String(li.dataset.id || ""))}"] .rt-item-act`);
      if (el && el.isConnected && !el.disabled) el.click();
    }, RT_ACT_TAP_FALLBACK_MS);
  };
  const onActCancel = (ev) => {
    if (!actPress || (ev && ev.pointerId !== actPress.id)) return;
    actPress.el.classList.remove("is-pressed");
    actPress = null;
    detachAct();
    rtRowPress(false);
  };
  li.addEventListener("pointerdown", (ev) => {
    dragged = false;
    const touch = ev.pointerType === "touch";
    // 不看 isPrimary：三指截图等系统手势吞掉抬起事件后它会一直是 false，改成「别的手指也按着就不算滑动」
    if (touch && window.piOtherTouchDown?.(ev)) return;
    // 新的一按从头开始：上一次的抬起被系统吞掉（三指截图 / 系统返回手势 / 通知栏）时 pid、拖动标记会留在旧值上，
    // 同一个指针号再用上来就会被当成上一手势的移动——行跟着跳一下、这次点击被吞掉，看起来就是要按两次。
    reset();
    onActCancel(null);
    // 按在归档 / 恢复入口上：这是点按，不接管滑动；按住期间也别让列表重绘把这颗按钮换掉
    const act = actOf(ev.target);
    if (act && !act.disabled) {
      act.classList.add("is-pressed");
      touching = touch;
      actPress = { el: act, id: ev.pointerId, x: ev.clientX, y: ev.clientY };
      rtRowPress(true);
      document.addEventListener("pointerup", onActEnd, true);
      document.addEventListener("pointercancel", onActCancel, true);
      // 抬起被系统吞掉时，别让这两条监听留在 document 上
      clearTimeout(actGuard);
      actGuard = setTimeout(() => onActCancel(null), 5000);
      return;
    }
    // 仅从会话内容区起手才接管滑动；按钮点按中的轻微移动不能变成行滑动。
    if (!(ev.target instanceof Node) || !item.contains(ev.target)) return;
    // 仅在状态行确实装不下时让给原生横滚，标题和头像仍可左滑归档。
    const sub = ev.target.closest?.("[data-rt-phase-progress]");
    if (sub && sub.scrollWidth > sub.clientWidth && !isOpen()) return;
    touching = touch;
    // 只有左滑布局的行（手机 / 触屏）接管横向手势；宽屏鼠标设备仍然用 hover 小按钮
    if (!touch && !li.classList.contains("rt-swipeable")) return;
    // 触屏上也可能先是鼠标、之后才用手指：第一次触摸时补上左滑布局
    li.classList.add("rt-swipeable");
    pid = ev.pointerId; startX = ev.clientX; startY = ev.clientY; axis = "";
    base = cur = isOpen() ? -RT_SWIPE_W : 0;
    // 同时只留一行滑开
    rtSwipeClose(li.dataset.id);
    rtRowPress(true);
    // 行里的链接是可拖动的（桌面拖进分类）：手指按着时先关掉，否则安卓会把横滑当成拖拽起手
    dragger = li.querySelector('a[draggable="true"]');
    dragger?.setAttribute("draggable", "false");
  });
  li.addEventListener("pointermove", (ev) => {
    if (actPress && ev.pointerId === actPress.id &&
      (Math.abs(ev.clientX - actPress.x) > RT_ACT_TAP_SLOP || Math.abs(ev.clientY - actPress.y) > RT_ACT_TAP_SLOP)) {
      actPress.el.classList.remove("is-pressed");
    }
    if (ev.pointerId !== pid) return;
    const dx = ev.clientX - startX, dy = ev.clientY - startY;
    if (!axis) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      // 竖滑留给列表滚动：这次手势不接管，move 不拦
      if (Math.abs(dy) >= Math.abs(dx)) { reset(); return; }
      axis = "x";
      li.classList.add("swiping");
      try { li.setPointerCapture(ev.pointerId); } catch { /* 合成事件没有活动指针 */ }
    }
    ev.preventDefault(); dragged = true;
    shift(base + dx);
  });
  const end = (ev) => {
    if (ev.pointerId !== pid) return;
    const horizontal = axis === "x";
    reset();
    if (!horizontal) return;
    settle(cur < -RT_SWIPE_W / 2);
    // 拖动结束浏览器补发的 click 要拦掉；但标记不能一直留着，否则键盘 / 读屏点入口会被它吞掉
    clearTimeout(dragGuard);
    dragGuard = setTimeout(() => { dragged = false; }, RT_DRAG_CLICK_GUARD_MS);
  };
  li.addEventListener("pointerup", end);
  li.addEventListener("pointercancel", end);
  li.addEventListener("click", (ev) => {
    const act = actOf(ev.target);
    // 原生 click 到了：替浏览器补点的那次定时取消，这次点击照常交给入口按钮
    if (act) { clearTimeout(actFallback); actFallback = 0; }
    // 拖动结束浏览器还会补一次 click：拦掉它，别顺手打开会话、也别顺手归档
    if (dragged) { dragged = false; ev.preventDefault(); ev.stopPropagation(); return; }
    if (!isOpen()) return;
    // 归档 / 恢复按钮自己处理这次点击
    if (act) return;
    ev.preventDefault(); ev.stopPropagation();
    settle(false);
  }, true);
  // 触摸时不要弹系统菜单 / 起系统拖拽：横滑只留给我们
  li.addEventListener("contextmenu", (ev) => { if (touching) ev.preventDefault(); });
  li.addEventListener("dragstart", (ev) => { if (touching) { ev.preventDefault(); ev.stopPropagation(); } }, true);
}

/**
 * 长按会话行弹出菜单（引用发起新会话 / 接力干活 / 改造）：新建会话，首条消息带这个会话的引用 chip，和输入框里 @ 会话是同一种引用。
 * 手指移动（滚动 / 左滑）就不算长按；长按松手后补发的那次 click 要拦掉，否则会顺手打开这个会话。
 */
const RT_ROW_LONG_PRESS_MS = 500;
const RT_ROW_LONG_PRESS_MOVE_PX = 10;
function rtQuoteSessionToNew(entry) {
  if (typeof rtStartNewSession !== "function" || typeof rtSessionReference !== "function") { if (typeof announce === "function") announce(_t("请稍后再试")); return; }
  const draft = typeof rtImageDraft === "function" ? rtImageDraft("new") : null;
  // 新建草稿里已经引用过这个会话就不再重复加
  const quoted = draft && typeof rtSessionReferenceDraft === "function" && rtSessionReferenceDraft(draft.text || "").references.some(ref => ref.entry.id === entry.id);
  rtStartNewSession(quoted ? "" : rtSessionReference(entry), null);
}
/**
 * 「接力干活」：新开一个会话（可以换 runtime）接管这个会话的工作目录 / 分支 / 待办，旧会话归档；
 * 服务端走的是缓存变冷自动续聊同一套（handoffSession），只是不看缓存冷不冷。
 */
function rtRelayUnavailable(entry) {
  if (entry.archived) return _t("已归档的会话不能接力");
  if (entry.roomRef || entry.comparisonRef || entry.projectRef || entry.serviceNotifications) return _t("群聊、对比、项目会话不能接力");
  if (entry.conflict) return _t("会话有写入冲突，先处理冲突");
  if (["creating", "running", "waiting-input", "stopping"].includes(entry.status)) return _t("会话正在运行，等这一轮结束再接力");
  return "";
}
/** 目标 runtime 的模型 / 推理强度 / 权限：和新建会话页同一套继承（最近一次选择 > 服务端默认 > 内置默认），再按当前可用配置校正 */
function rtRelayOptions(kind) {
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === kind);
  let model = rtDraftValue(kind, "model") || "", effort = rtDraftValue(kind, "effort") || "", permissionMode = rtDraftValue(kind, "permissionMode") || "";
  if (p) {
    const selectable = rtSelectableModels(kind, p);
    if (model && !selectable.models.some((m) => m.id === model)) model = "";
    if (!model && !selectable.defaultAllowed && selectable.models.length) model = selectable.models[0].id;
    if (effort && !(rtModelOption(p, model)?.efforts || []).includes(effort)) effort = "";
    if (p.permissionOptions?.length && !p.permissionOptions.some((x) => x.id === permissionMode)) permissionMode = p.permissionOptions[0].id;
  }
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(permissionMode ? { permissionMode } : {}) };
}
function rtRelayDialogOpen(entry) {
  document.querySelectorAll("dialog.rt-relay").forEach((el) => el.remove());
  const key = `rl-${entry.id}-${Date.now().toString(36)}`.slice(0, 80);
  const enabledKinds = typeof rtEnabledRuntimePriorityList === "function" ? rtEnabledRuntimePriorityList() : RT_KINDS;
  let kind = enabledKinds.includes(entry.runtimeKind) ? entry.runtimeKind : enabledKinds[0], busy = false;
  const close = () => { try { dialog.close(); } catch { /* 已经关了 */ } dialog.remove(); };
  const unavailable = (k) => { const st = rtRuntimesSummaryData(k).state; return !!st && st !== "executable"; };
  if (unavailable(kind)) kind = enabledKinds.find((k) => !unavailable(k)) || kind;
  const error = h("p", { class: "rt-relay-error small", role: "alert", hidden: true });
  const start = h("button", { type: "button", class: "btn primary", "data-key": "rt-relay-start" }, _t("开始接力"));
  const list = h("div", { class: "rt-relay-kinds", role: "radiogroup", "aria-label": _t("接力用哪个 runtime") });
  const paint = () => {
    list.replaceChildren(...rtOrderedNewKinds((ui.rt.dir?.runtimes || [])).map((k) => {
      const off = unavailable(k), on = k === kind;
      return h("button", { type: "button", class: `rt-relay-kind${on ? " selected" : ""}`, role: "radio", "aria-checked": String(on), "data-runtime": k, disabled: off || busy,
        onclick: () => { kind = k; paint(); } },
        h("span", { class: `rt-sum-card-icon ${k}`, "aria-hidden": "true" }, rtRuntimeBrandIcon(k)),
        h("span", { class: "rt-relay-kind-name" }, RT_KIND[k]),
        off ? h("span", { class: "muted small" }, (RT_PROFILE_STATE[rtRuntimesSummaryData(k).state] || [_t("不可用")])[0]) : (k === entry.runtimeKind ? h("span", { class: "muted small" }, _t("当前")) : null));
    }));
  };
  start.addEventListener("click", async () => {
    if (busy) return;
    busy = true; start.disabled = true; start.textContent = _t("接力中…"); error.hidden = true; paint();
    try {
      const out = await api(`/api/runtime-sessions/${encodeURIComponent(entry.id)}/relay`, { method: "POST", body: JSON.stringify({ idempotencyKey: key, runtimeKind: kind, ...rtRelayOptions(kind) }) });
      close();
      const nid = out?.session?.platformSessionId;
      if (typeof announce === "function") announce(_t("已接力到新会话：{v1}", { v1: out?.session?.title || entry.title }));
      if (nid) location.hash = `#/rt/${encodeURIComponent(nid)}`;
    } catch (e) {
      busy = false; start.disabled = false; start.textContent = _t("重试"); error.hidden = false; error.textContent = _t("接力没成功：{v1}", { v1: e.message || e }); paint();
    }
  });
  const dialog = h("dialog", { class: "rt-row-menu rt-relay", "aria-label": _t("接力干活：{v1}", { v1: entry.title || entry.id }), closedby: "any" },
    h("div", { class: "rt-row-menu-body" },
      h("p", { class: "rt-row-menu-title" }, _t("接力干活 · {v1}", { v1: entry.title || entry.id })),
      h("p", { class: "muted small rt-relay-hint" }, _t("新会话接管这个会话的工作目录、分支和待办，旧会话归档。选新会话用哪个 runtime：")),
      list, error,
      h("div", { class: "rt-relay-actions" },
        h("button", { type: "button", class: "btn", onclick: close }, _t("取消")), start)));
  // 点遮罩（closedby）与 Esc 都先发 cancel：接力进行中不关
  dialog.addEventListener("cancel", (ev) => { ev.preventDefault(); if (!busy) close(); });
  paint();
  document.body.append(dialog); dialog.showModal();
}
function rtRowMenuOpen(entry, at, li, opts = {}) {
  document.querySelectorAll("dialog.rt-row-menu").forEach(el => el.remove());
  const close = () => { try { dialog.close(); } catch { /* 已经关了 */ } dialog.remove(); };
  // 已归档：第一项是「恢复到列表」（和左滑 / 悬停的恢复同一个操作，没有控制权限就不出现）；接力用不上，直接不出现
  const restore = entry.archived && opts.canRestore ? h("button", {
    type: "button", class: `rt-row-menu-item${entry.worktreeBranch ? " has-why" : ""}`, role: at ? "menuitem" : null, "data-key": "rt-row-menu-restore",
    onclick: () => { close(); void rtArchive(entry, false); }
  }, _t("恢复到列表"), entry.worktreeBranch ? h("span", { class: "rt-row-menu-why muted small" }, _t("已删除的 worktree 不会恢复")) : null) : null;
  const quote = h("button", { type: "button", class: "rt-row-menu-item", role: at ? "menuitem" : null, "data-key": "rt-row-menu-quote", onclick: () => { close(); rtQuoteSessionToNew(entry); } }, _t("引用发起新会话"));
  const relayWhy = rtRelayUnavailable(entry);
  const relay = entry.archived ? null : h("button", { type: "button", class: `rt-row-menu-item${relayWhy ? " has-why" : ""}`, role: at ? "menuitem" : null, "data-key": "rt-row-menu-relay", disabled: !!relayWhy, title: relayWhy || null,
    onclick: () => { close(); rtRelayDialogOpen(entry); } }, _t("接力干活"), relayWhy ? h("span", { class: "rt-row-menu-why muted small" }, relayWhy) : null);
  const remodel = h("button", {
    type: "button", class: "rt-row-menu-item", role: at ? "menuitem" : null, "data-key": "rt-row-menu-remodel",
    onclick: () => {
      close();
      if (typeof window.piElementRemodel?.start !== "function") { if (typeof announce === "function") announce(_t("改造还没就绪，请稍后再试")); return; }
      window.piElementRemodel.start(li, { label: entry.title || entry.id });
    }
  }, _t("改造/提问"));
  // 电脑右键：贴着鼠标的小菜单，只有菜单项；触屏长按：底部半屏，带标题和取消
  const dialog = h("dialog", { class: `rt-row-menu${at ? " at-point" : ""}`, "aria-label": _t("会话操作：{v1}", { v1: entry.title || entry.id }), closedby: "any" },
    h("div", { class: "rt-row-menu-body", role: at ? "menu" : null },
      at ? null : h("p", { class: "rt-row-menu-title" }, entry.title || entry.id),
      restore,
      quote,
      relay,
      remodel,
      at ? null : h("button", { type: "button", class: "rt-row-menu-item cancel", onclick: close }, _t("取消"))));
  // 点遮罩关闭交给 closedby="any"，与 Esc 一样先发 cancel。长按 / 右键弹出后那次松手不算点外面，
  // 由 overlay-history.js 统一拦掉（按下时菜单还没打开）。
  dialog.addEventListener("cancel", (ev) => { ev.preventDefault(); close(); });
  // 菜单外再点右键：关掉这一个，不弹系统菜单
  if (at) dialog.addEventListener("contextmenu", (ev) => { ev.preventDefault(); if (ev.target === dialog) close(); });
  document.body.append(dialog); dialog.showModal();
  if (at) {
    // 贴着鼠标，放不下就往左 / 往上收，始终留在窗口内
    const box = dialog.getBoundingClientRect(), gap = 8;
    dialog.style.left = `${Math.max(gap, Math.min(at.x, window.innerWidth - box.width - gap))}px`;
    dialog.style.top = `${Math.max(gap, Math.min(at.y, window.innerHeight - box.height - gap))}px`;
    (restore || quote).focus();
  }
}
function rtRowLongPress(li, entry, menuOpts) {
  let state = null, fired = 0, dragger = null, lastType = "";
  const restoreDrag = () => { dragger?.setAttribute("draggable", "true"); dragger = null; };
  const clear = () => { document.removeEventListener("pointerdown", extra, true); if (state) { clearTimeout(state.timer); state = null; } restoreDrag(); };
  // 按住期间又落下别的手指（三指截图等系统手势）：不是长按，放弃
  const extra = (ev) => { if (state && ev.pointerId !== state.pointerId && ev.pointerType === "touch") clear(); };
  const fire = () => {
    if (!state) return;
    clear();
    // 这段时间里列表重绘掉了这一行，或手指已滑开成左滑：不弹
    if (!li.isConnected || li.classList.contains("swiping")) return;
    fired = Date.now();
    try { navigator.vibrate?.(12); } catch { /* 不支持震动 */ }
    try { window.getSelection()?.removeAllRanges(); } catch { /* 老浏览器没有 Selection API */ }
    rtRowMenuOpen(entry, undefined, li, menuOpts);
  };
  li.addEventListener("pointerdown", (ev) => {
    fired = 0; lastType = ev.pointerType;
    if (ev.button !== undefined && ev.button !== 0) return;
    // 鼠标不靠长按（会和拖进分类、点选打架），电脑上走右键
    if (ev.pointerType === "mouse") return;
    if (ev.target instanceof Element && ev.target.closest(".rt-item-act")) return;
    // 不看 isPrimary：别的手指也按着就不算长按
    if (ev.pointerType === "touch" && window.piOtherTouchDown?.(ev)) return;
    clear();
    state = { pointerId: ev.pointerId, pointerType: ev.pointerType, x: ev.clientX, y: ev.clientY, timer: setTimeout(fire, RT_ROW_LONG_PRESS_MS) };
    // 行里的链接是可拖动的（桌面拖进分类）：安卓上长按它会被系统当成拖拽起手，抛 pointercancel 把计时清掉
    if (ev.pointerType === "touch") { dragger = li.querySelector('a[draggable="true"]'); dragger?.setAttribute("draggable", "false"); }
    document.addEventListener("pointerdown", extra, true);
  });
  li.addEventListener("pointermove", (ev) => {
    if (!state || ev.pointerId !== state.pointerId) return;
    if (Math.abs(ev.clientX - state.x) > RT_ROW_LONG_PRESS_MOVE_PX || Math.abs(ev.clientY - state.y) > RT_ROW_LONG_PRESS_MOVE_PX) clear();
  });
  li.addEventListener("pointerup", clear);
  li.addEventListener("pointercancel", clear);
  li.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") clear(); });
  li.addEventListener("click", (ev) => {
    if (!fired || Date.now() - fired > 1500) return;
    fired = 0; ev.preventDefault(); ev.stopPropagation();
  }, true);
  // 系统的长按（contextmenu）先于我们的计时到达：手指没动过就是长按，就地接管；菜单刚弹出来那一下也挡掉系统菜单
  // 电脑上的右键（鼠标 / 触控板 / 菜单键）：弹出贴着鼠标的自定义菜单，不出浏览器自带的菜单
  li.addEventListener("contextmenu", (ev) => {
    if (state?.pointerType === "touch") { ev.preventDefault(); fire(); return; }
    if (state || (fired && Date.now() - fired < 1500) || lastType === "touch" || lastType === "pen") { ev.preventDefault(); return; }
    // 行里的按钮（归档 / 恢复）保持浏览器原有的右键行为
    if (ev.target instanceof Element && ev.target.closest(".rt-item-act")) return;
    ev.preventDefault();
    if (!li.isConnected) return;
    // 键盘菜单键没有鼠标位置（坐标为 0）：贴在这一行左上
    const box = li.getBoundingClientRect(), keyboard = !ev.clientX && !ev.clientY;
    rtRowMenuOpen(entry, { x: keyboard ? box.left + 16 : ev.clientX, y: keyboard ? box.bottom - 8 : ev.clientY }, li, menuOpts);
  });
}

/** 会话列表行：包一层 <li>；触屏接左滑，单聊 / 群聊 / 对比三种行共用。传 entry 的行（单聊，含已归档）还接长按 / 右键菜单 */
function rtSessionRow(id, item, act, note, entry, menuOpts) {
  // 触屏上从一开始就是左滑布局；列表重绘 / 切换视图时，滑开的行接着用左滑布局恢复成滑开态
  const swipe = rtSwipeEnabled() || ui.rt.swipeOpen === id;
  /** 运行中 / 等待处理 / 停止中的会话没有归档入口：按钮照样露出，点它说清现在为什么不能归档 */
  const blocked = !act && note ? h("button", {
    type: "button", class: "rt-item-act archive blocked", title: note, "aria-label": _t("归档：{note}", { note }),
    onclick: (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      rtSwipeCloseRow(li, item);
      window.piToast?.(note, { scene: "archive", tone: "warn", attrs: { "data-rt-archive-note": "" } });
    }
  }, h("span", { class: "rt-item-act-label" }, _t("归档"))) : null;
  const li = h("li", { class: `rt-li${swipe ? " rt-swipeable" : ""}`, "data-id": id }, item, act || blocked);
  if (act || blocked) rtSwipeRow(li, item);
  if (entry) rtRowLongPress(li, entry, menuOpts);
  if (swipe && (act || blocked) && ui.rt.swipeOpen === id) rtSwipeShift(li, item, true);
  return li;
}

/** 会话行上的横向手势归左滑归档：手机一级页「左右滑切换应用」要在这里让路 */
function rtRowSwipeClaims(target, dx) {
  if (!(target instanceof Element)) return false;
  const li = target.closest(".rt-li");
  // 左滑露出归档；已经滑开的行，右滑是把它收回去
  return !!li && (dx < 0 || li.classList.contains("swipe-open"));
}
(window.piAppSwipeClaimers = window.piAppSwipeClaimers || []).push(rtRowSwipeClaims);

function rtListItem(e, a) {
  if (rtArchiveBusy(e.id)) return null;
  if (e.room) return roomListItem(e, a);
  if (e.comparison) return rtcListItem(e, a);
  const current = ui.view === "rt" && e.id === rtId();
  const unread = rtUnread(e);
  const busy = ["creating", "running", "waiting-input", "stopping"].includes(e.status);
  const canArchive = !e.serviceNotifications && a && a.control && !busy;
  const canSwipe = e.serviceNotifications || a && a.control;
  const note = e.serviceNotifications ? _t("通知服务会话不能归档") : canSwipe && busy ? rtArchiveBlockedNote(e) || _t("会话正在运行，停止后才能归档") : "";
  // AI 正在干活（创建中 / 运行中）：头像外圈转一圈光谱细环（样式见 styles.css「Apple Intelligence · 液态玻璃」）
  const working = e.status === "creating" || e.status === "running";
  const item = h("a", { class: `rt-item${current ? " active" : ""}${unread ? " unread" : ""}${working ? " is-working" : ""}`, href: e.href, draggable: e.archived || e.serviceNotifications ? "false" : "true",
    ondragstart: ev => {
      if (e.archived || e.serviceNotifications || !ev.dataTransfer) { ev.preventDefault(); return; }
      rtDraggedSession = e; ev.dataTransfer.effectAllowed = "copy";
      ev.dataTransfer.setData(RT_SESSION_DRAG_TYPE, e.id);
    },
    ondragend: () => { rtDraggedSession = null; document.querySelectorAll(".rt-reference-drop").forEach(el => el.classList.remove("rt-reference-drop")); },
    "aria-current": current ? "page" : null, onclick: () => { ui.rt.listOpen = false; if (typeof rtMarkDetailEntry === "function") rtMarkDetailEntry("list"); } },
    rtSessionListContent(e));
  const act = canArchive ? h("button", {
    type: "button", class: `rt-item-act ${e.archived ? "restore" : "archive"}`, title: e.archived ? _t("恢复到列表（不会恢复已删除的 worktree）") : e.worktreeBranch ? _t("归档并删除 worktree，未提交、未合并改动将丢弃") : _t("归档"), "aria-label": `${e.archived ? _t("恢复") : _t("归档")}：${e.title}`,
    disabled: rtArchiveBusy(e.id),
    // 点左滑露出的入口直接归档（完成后列表里收起 + 顶部提示可撤销）
    onclick: (ev) => { ev.preventDefault(); ev.stopPropagation(); void rtArchive(e, !e.archived, ev.currentTarget); }
  }, h("span", { class: "rt-item-act-label" }, rtArchiveBusy(e.id) ? (e.archived ? _t("恢复中…") : _t("归档中…")) : e.archived ? _t("恢复") : _t("归档"))) : null;
  // 通知服务会话不接菜单；已归档的会话菜单里有「恢复到列表」（能恢复时）和「引用发起新会话」
  return rtSessionRow(e.id, item, act, note, e.serviceNotifications ? null : e, { canRestore: !!canArchive });
}
// 入口权限到达时只更新桌面首页的提示，不加载新会话模块或重建列表。
function rtRefreshHomeCenter() {
  if (ui.view !== "rt" || rtId() || rtPhone.matches || ui.rt.launch) return;
  const old = document.querySelector("#main .rt-home-center");
  if (!old) return;
  if (old.contains(document.activeElement) || (typeof pointerHeld !== "undefined" && pointerHeld)) { renderMain(); return; }
  old.replaceWith(rtCenter());
  window.imageIntake?.refresh?.();
  rtSyncPageEffects();
}
function rtCenter() {
  const id = rtId();
  if (!id) {
    if (!rtPhone.matches) {
      return h("section", { class: "rt-center rt-empty-state rt-home-center", "aria-label": _t("合己工作台") },
        h("button", { type: "button", class: "btn small rt-list-toggle", onclick: () => rtSetListOpen(!ui.rt.listOpen) }, _t("会话列表")),
        h("div", { class: "rt-heji-hero" },
          h("div", { class: "rt-heji-logo-wrap" },
            h("img", { class: "rt-heji-logo rt-heji-logo-light", src: "/icons/heji-logo-light.png", alt: _t("合己 heji") }),
            h("img", { class: "rt-heji-logo rt-heji-logo-dark", src: "/icons/heji-logo-dark.png", alt: _t("合己 heji") }),
            h("span", { class: "rt-heji-sparkle s1", "aria-hidden": "true" }, "✦"),
            h("span", { class: "rt-heji-sparkle s2", "aria-hidden": "true" }, "✦")),
          (() => {
            const [before, after = ""] = _t("想让{brand}做什么？").split("{brand}");
            return h("h1", {}, before, h("span", { class: "rt-brand-word" }, _t("合己")), after);
          })(),
          h("p", { class: "rt-heji-sub" }, ui.rt.access?.control ? _t("点击智能球或双击 Ctrl 新建会话") : _t("从左侧选择会话"))));
    }
    return h("section", { class: "rt-center rt-empty-state" },
      h("button", { type: "button", class: "btn rt-list-toggle", onclick: () => rtSetListOpen(!ui.rt.listOpen) }, _t("会话列表")),
      h("h2", {}, _t("合己对话")),
      h("p", { class: "muted" }, _t("在 Codex、Claude Code、Pi 和 Antigravity 上直接发起任务、续聊、审批与对比。")),
      h("a", { class: "btn primary rt-empty-cta", href: rtNewModeHref(), onclick: ev => { ev.preventDefault(); rtOpenSessionOrb({ entry: "list" }); } }, _t("＋ 开始新对话")));
  }
  return rtServiceOpen() ? rtServiceCenter() : rtDetailCenter();
}

globalThis.piRouteModules?.register("rt-list", {render: renderRtWorkbench});

// 点菜单外面就收起：捕获阶段先改状态，被点的元素照常处理这次点击（它自己的重绘也不会再带出菜单）
function rtDirectoryOutsideClick(ev) {
  if (!ui.rt.viewMenuOpen) return;
  if (ev.target instanceof Element && ev.target.closest(".rt-view-wrap")) return;
  ui.rt.viewMenuOpen = false;
  setTimeout(() => { if (document.getElementById("rt-view-menu")) rtRenderListOnly(); });
}


let rtDirectoryEffectsActive = false;
function rtDirectoryEffects(active) {
  if (active === rtDirectoryEffectsActive) return;
  rtDirectoryEffectsActive = active;
  document[active ? 'addEventListener' : 'removeEventListener']('click', rtDirectoryOutsideClick, true);
}
