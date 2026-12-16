// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
// New-session UI definitions; shared drafts and launch entry remain eager.


/* ------------------------------ 新建运行时会话 ------------------------------ */

/* 手机键盘弹起后页面按可视高度收（styles.css 的 html.kb-open）：新建页的输入区往往比剩下的
   高度还高，一屏高的页面里只有整块输入区能滚。滚动位置贴到底部，输入框和发送按钮才都露在
   键盘上方；放得下时不滚，和之前一模一样。 */
const rtNewMaxHeightByWidth = new Map();
function rtNewSyncCompact() {
  const phone = window.matchMedia("(max-width: 760px)").matches;
  const page = document.querySelector(".rt-new-session");
  if (!phone) {
    if (page) page.classList.remove("rt-new-kb-compact");
    return false;
  }
  const w = Math.round(window.innerWidth), h = Math.round(window.innerHeight);
  const maxH = Math.max(rtNewMaxHeightByWidth.get(w) || 0, h);
  rtNewMaxHeightByWidth.set(w, maxH);
  // 超高屏安卓原生壳弹键盘（imePadding 缩短整个 WebView）后可能仍高于 620px：按同宽最大高度的缩减量判定键盘弹起
  const shrunk = !document.documentElement.classList.contains("kb-open") && (maxH - h >= 120);
  if (page) page.classList.toggle("rt-new-kb-compact", shrunk);
  return shrunk;
}
function rtNewPinComposer() {
  const shrunk = rtNewSyncCompact();
  // Android 壳弹键盘是缩短整个 WebView，kb-open 不会置上：窗口矮到 620px 以下或高度明显收缩（styles.css 同一口径）也算
  if (!document.documentElement.classList.contains("kb-open") && !(window.matchMedia("(max-width: 760px)").matches && (window.innerHeight <= 620 || shrunk))) return;
  requestAnimationFrame(() => {
    const center = document.querySelector(".rt-new-center");
    if (center && center.scrollHeight > center.clientHeight + 1) center.scrollTop = center.scrollHeight;
    if (typeof rtSyncNewPrompts === "function") rtSyncNewPrompts();
  });
}
document.addEventListener("pi-keyboard", (ev) => {
  rtNewSyncCompact();
  if (ev.detail && ev.detail.inset) rtNewPinComposer();
});
// WebView 被缩短时没有 pi-keyboard 事件，只有窗口 resize：同步紧凑态并按需贴底
window.addEventListener("resize", () => {
  rtNewSyncCompact();
  if (document.activeElement instanceof Element && document.activeElement.matches(".rt-new-center .rt-new-prompt")) rtNewPinComposer();
});
// 整页重绘（添加 / 移除图片、刷新额度）会重置滚动位置：重新点回输入框时再贴一次底
document.addEventListener("focusin", (ev) => {
  if (ev.target instanceof Element && ev.target.matches(".rt-new-center .rt-new-prompt")) rtNewPinComposer();
});

/* 手机新建页「聚焦即详情」：点输入框后收起问候、单聊/群聊和运行时卡片，顶部换成和会话详情同构的标题栏，
   输入区落到底部贴住键盘；选中的运行时卡片缩成标题下的胶囊（FLIP，约 280ms，只动位移 / 缩放 / 透明度）。
   没写内容就收起键盘 → 反向回到未聚焦页；写了内容停在详情结构。状态记在 ui.rt.newFocused，整页重绘时保留。 */
const RT_NEW_FOCUS_MS = 280;
const RT_NEW_FOCUS_EASE = "cubic-bezier(.2,.7,.3,1)";
/* 回退（卡片落回）：比聚焦稍慢、减速更柔，问候 → 切换 → 运行时卡片自上而下错开一点落下 */
const RT_NEW_BACK_MS = 340;
const RT_NEW_BACK_EASE = "cubic-bezier(.22,1,.36,1)";
const RT_NEW_BACK_STAGGER = 30;
/* 收起要等键盘完全落下、视口连续几帧不再变才播：键盘还在收时 kb-open 下问候 / 切换仍是 display:none、整页高度也还按键盘算，
   提前播动画会在半路再跳一次（问候突然冒出、卡片被顶下去）。最多等这么久，兜底直接收。 */
const RT_NEW_SETTLE_MAX_MS = 700;
let rtNewCollapseWait = 0;
let rtNewKbSeenOpen = false;
let rtNewLastPointer = null;
function rtNewPage() { return document.querySelector(".rt-new-session:not(.rt-home-page)"); }
function rtNewFocusEligible() { return rtPhone.matches && ui.view === "rt-new" && !ui.rt.launch && !ui.rt.confirm && !!rtNewPage(); }
function rtNewKeyboardOpen() {
  return document.documentElement.classList.contains("kb-open") || !!rtNewPage()?.classList.contains("rt-new-kb-compact");
}
/** 输入框里还有东西（正文、引用的待办 / 会话、图片）就不算空 */
function rtNewDraftEmpty() {
  const prompt = rtNewPage()?.querySelector(".rt-new-prompt");
  if (prompt && prompt.value.trim()) return false;
  if ((rtForm().prompt || "").trim()) return false;
  if (prompt?.closest(".rt-mention-input")?.querySelector(".rt-session-chips")?.childElementCount) return false;
  return !rtImageDraft("new").images.length;
}
function rtNewCanCollapse() {
  if (!ui.rt.newFocused) return false;
  if (ui.rt.newOptionsOpen || ui.rt.newRtMenuOpen || ui.rt.moreOpen || ui.rt.wsOpen || ui.rt.busy) return false;
  return rtNewDraftEmpty();
}
/** fromKeyboard：安卓收键盘不失焦，只能从键盘高度变化判断 */
function rtNewMaybeCollapse(fromKeyboard = false) {
  const prompt = rtNewPage()?.querySelector(".rt-new-prompt");
  if (!prompt) return;
  // 整页重绘会先摘掉再还原输入框焦点：焦点已经回来就不是收起键盘
  if (!fromKeyboard && document.activeElement === prompt) return;
  // 点的是输入区 / 标题栏里的控件（加图片、目录、胶囊、更多）：是在操作，不是收起键盘
  const p = rtNewLastPointer;
  if (!fromKeyboard && p && Date.now() - p.at < 800 && p.target instanceof Element && p.target.isConnected && p.target.closest(".rt-new-composer, .rt-new-head, .rt-new-rt-menu, .rt-new-options")) return;
  if (!rtNewCanCollapse()) return;
  rtNewCollapseWhenSettled(fromKeyboard);
}
function rtNewCancelCollapse() {
  if (rtNewCollapseWait) cancelAnimationFrame(rtNewCollapseWait);
  rtNewCollapseWait = 0;
}
const rtNewViewportSig = () => { const vv = window.visualViewport; return `${window.innerWidth}x${window.innerHeight}|${vv ? `${Math.round(vv.height)}|${Math.round(vv.offsetTop)}` : ""}`; };
/** 等键盘收完、视口稳定后再收起；期间焦点回到输入框、键盘重新弹起、有了草稿或开了菜单就作罢 */
function rtNewCollapseWhenSettled(fromKeyboard = false) {
  rtNewCancelCollapse();
  const started = performance.now();
  let sig = "", stable = 0;
  const tick = () => {
    rtNewCollapseWait = 0;
    if (!rtNewFocusEligible() || !rtNewCanCollapse()) return;
    const prompt = rtNewPage()?.querySelector(".rt-new-prompt");
    if (!fromKeyboard && document.activeElement === prompt) return;
    // 安卓是键盘落下后才开始等：等的时候键盘又弹起来，说明用户又点回了输入框
    if (fromKeyboard && rtNewKeyboardOpen()) return;
    const now = rtNewViewportSig();
    stable = now === sig ? stable + 1 : 0;
    sig = now;
    if ((!rtNewKeyboardOpen() && stable >= 2) || performance.now() - started > RT_NEW_SETTLE_MAX_MS) {
      rtNewSetFocused(false);
      if (prompt && document.activeElement === prompt) prompt.blur();
      return;
    }
    rtNewCollapseWait = requestAnimationFrame(tick);
  };
  tick();
}
/** 动画用的替身：放在原元素的同一个父节点里（样式选择器照样命中），固定在原位置，不占布局、不可交互 */
function rtNewGhost(el, r, parent = el.parentNode) {
  const g = el.cloneNode(true);
  g.querySelectorAll("input, select, textarea").forEach((x) => x.remove());
  for (const x of [g, ...g.querySelectorAll("[id], [data-key], [data-keep-scroll], [data-keep-scroll-x]")]) {
    for (const a of ["id", "data-key", "data-keep-scroll", "data-keep-scroll-x"]) x.removeAttribute(a);
  }
  g.classList.add("rt-new-ghost");
  g.setAttribute("aria-hidden", "true");
  g.inert = true;
  Object.assign(g.style, { position: "fixed", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: "0", pointerEvents: "none", zIndex: "calc(var(--z-content) + 3)" });
  parent.appendChild(g);
  // 祖先带 transform 时 fixed 不以视口为准：按实际落点校正一次
  const gr = g.getBoundingClientRect();
  if (Math.abs(gr.left - r.left) > .5 || Math.abs(gr.top - r.top) > .5) { g.style.left = `${r.left * 2 - gr.left}px`; g.style.top = `${r.top * 2 - gr.top}px`; }
  return g;
}
/** 选中的运行时卡片替身：包一层同名容器（卡片样式靠「.rt-new-dock > .rt-runtime-choices > .rt-runtime-choice」命中），容器不裁切 */
function rtNewCardGhost(card, r) {
  const choices = card.parentNode;
  const wrap = h("div", { class: "rt-runtime-choices rt-new-ghost", "aria-hidden": "true" });
  const clone = card.cloneNode(true);
  clone.querySelectorAll("input").forEach((x) => x.remove());
  Object.assign(clone.style, { width: "100%", height: "100%", boxSizing: "border-box" });
  wrap.append(clone);
  wrap.inert = true;
  Object.assign(wrap.style, { position: "fixed", display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: "0", padding: "0", overflow: "visible", pointerEvents: "none", zIndex: "calc(var(--z-content) + 4)", transformOrigin: "0 0" });
  choices.parentNode.appendChild(wrap);
  const gr = wrap.getBoundingClientRect();
  if (Math.abs(gr.left - r.left) > .5 || Math.abs(gr.top - r.top) > .5) { wrap.style.left = `${r.left * 2 - gr.left}px`; wrap.style.top = `${r.top * 2 - gr.top}px`; }
  return wrap;
}
const rtNewIdleParts = (page) => [...page.querySelectorAll(":scope > .rt-new-nav, :scope > .rt-new-scroll, .rt-new-dock > .rtc-modes, .rt-new-dock > .rt-runtime-choices, .rt-new-dock > .rt-quota-notice")].filter((el) => !el.classList.contains("rt-new-ghost"));
function rtNewSetFocused(on) {
  on = !!on;
  rtNewCancelCollapse();
  if (!!ui.rt.newFocused === on) return;
  ui.rt.newFocused = on;
  if (!on) { ui.rt.newRtMenuOpen = false; rtNewKbSeenOpen = false; }
  const page = rtNewPage();
  if (!page) return;
  const animate = typeof page.animate === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const composer = page.querySelector(".rt-new-composer");
  const head = page.querySelector(".rt-new-head:not(.rt-new-ghost)");
  const card = page.querySelector(".rt-new-dock > .rt-runtime-choices > .rt-runtime-choice.selected");
  const before = composer?.getBoundingClientRect();
  const ghosts = [];
  if (animate && on) {
    for (const el of rtNewIdleParts(page)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const g = rtNewGhost(el, r);
      if (el.classList.contains("rt-runtime-choices")) { g.scrollLeft = el.scrollLeft; g.querySelector(".rt-runtime-choice.selected")?.style.setProperty("visibility", "hidden"); }
      ghosts.push(g);
    }
  }
  const cardBefore = card?.getBoundingClientRect();
  const cardGhost = animate && on && card && cardBefore?.width ? rtNewCardGhost(card, cardBefore) : null;
  const headGhost = animate && !on && head ? rtNewGhost(head, head.getBoundingClientRect()) : null;
  const chipBefore = !on ? page.querySelector(".rt-new-rt-chip")?.getBoundingClientRect() : null;
  page.classList.toggle("rt-new-focused", on);
  page.querySelector(".rt-new-rt-chip")?.setAttribute("aria-expanded", "false");
  if (!on) page.querySelector(".rt-new-rt-menu")?.setAttribute("hidden", "");
  if (!animate) return;
  const opts = { duration: RT_NEW_FOCUS_MS, easing: RT_NEW_FOCUS_EASE };
  const done = (a, el) => { a.onfinish = a.oncancel = () => el.remove(); };
  if (composer && before) {
    const dy = before.top - composer.getBoundingClientRect().top;
    if (Math.abs(dy) > .5) composer.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], on ? opts : { duration: RT_NEW_BACK_MS, easing: RT_NEW_BACK_EASE });
  }
  if (on) {
    for (const g of ghosts) done(g.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-16px)" }], { duration: 180, easing: RT_NEW_FOCUS_EASE, fill: "forwards" }), g);
    const chip = page.querySelector(".rt-new-rt-chip");
    const c = chip?.getBoundingClientRect();
    if (cardGhost && c?.width) {
      const move = `translate(${c.left - cardBefore.left}px, ${c.top - cardBefore.top}px) scale(${c.width / cardBefore.width}, ${c.height / cardBefore.height})`;
      done(cardGhost.animate([{ transform: "none", opacity: 1 }, { opacity: 1, offset: .55 }, { transform: move, opacity: 0 }], { ...opts, fill: "forwards" }), cardGhost);
      chip.animate([{ opacity: 0 }, { opacity: 0, offset: .5 }, { opacity: 1 }], opts);
    } else cardGhost?.remove();
    head?.querySelector(".rt-head-logo")?.animate([{ opacity: 0, transform: "scale(.6)" }, { opacity: 1, transform: "none" }], { ...opts, delay: 60, fill: "backwards" });
    head?.querySelector(".rt-title-line")?.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 220, delay: 80, easing: RT_NEW_FOCUS_EASE, fill: "backwards" });
    head?.querySelectorAll(".rt-new-head-back, .rt-more-btn").forEach((b) => b.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, delay: 40, fill: "backwards" }));
    for (const el of page.querySelectorAll(".rt-new-focus-hint, .rt-new-dock .rt-new-account")) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 120, fill: "backwards" });
  } else {
    if (headGhost) done(headGhost.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-8px)" }], { duration: 180, easing: RT_NEW_BACK_EASE, fill: "forwards" }), headGhost);
    // 选中卡的落点要在那一排开始播之前量：播起来后 fill: backwards 已经把整排往上挪了 14px，量到的是半空里的位置，
    // 替身会停在比真卡高 14px 的地方，播完一摘再跳下去
    const real = page.querySelector(".rt-new-dock > .rt-runtime-choices > .rt-runtime-choice.selected");
    const a = real?.getBoundingClientRect();
    // 自上而下错开落下；运行时卡片那一排的落定时刻也是选中卡替身的落定时刻，两者同一帧对齐，不会一前一后
    let choicesEnd = 0;
    rtNewIdleParts(page).filter((el) => el.getClientRects().length).forEach((el, i) => {
      const delay = 40 + i * RT_NEW_BACK_STAGGER;
      if (el.classList.contains("rt-runtime-choices")) choicesEnd = delay + RT_NEW_BACK_MS;
      el.animate([{ opacity: 0, transform: "translateY(-14px)" }, { opacity: 1, transform: "none" }], { duration: RT_NEW_BACK_MS, delay, easing: RT_NEW_BACK_EASE, fill: "backwards" });
    });
    if (real && a?.width && chipBefore?.width) {
      const g = rtNewCardGhost(real, a);
      real.style.visibility = "hidden";
      // 胶囊和卡片宽高比差很多：按高度等比放大，起点以胶囊左上角对齐，避免前半段被压扁再弹开
      const k = chipBefore.height / a.height;
      const from = `translate(${chipBefore.left - a.left}px, ${chipBefore.top - a.top}px) scale(${k})`;
      const anim = g.animate([{ transform: from, opacity: 0 }, { opacity: 1, offset: .4 }, { transform: "none", opacity: 1 }], { duration: choicesEnd || RT_NEW_BACK_MS, easing: RT_NEW_BACK_EASE });
      anim.onfinish = anim.oncancel = () => { g.remove(); real.style.visibility = ""; };
    }
  }
}
/** 标题胶囊的换运行时菜单：按下不抢输入框焦点，键盘保持弹起；开关只改这一块，不整页重绘 */
function rtNewSetRtMenu(open) {
  ui.rt.newRtMenuOpen = !!open;
  const page = rtNewPage();
  page?.querySelector(".rt-new-rt-chip")?.setAttribute("aria-expanded", String(!!open));
  const menu = page?.querySelector(".rt-new-rt-menu");
  if (menu) menu.hidden = !open;
  page?.querySelector(".rt-new-rt-scrim")?.toggleAttribute("hidden", !open);
}
document.addEventListener("pointerdown", (ev) => { rtNewLastPointer = { target: ev.target, at: Date.now() }; }, true);
document.addEventListener("focusin", (ev) => {
  if (!(ev.target instanceof Element) || !ev.target.matches(".rt-new-session:not(.rt-home-page) .rt-new-prompt")) return;
  if (rtNewFocusEligible()) rtNewSetFocused(true);
});
document.addEventListener("focusout", (ev) => {
  if (!(ev.target instanceof Element) || !ev.target.matches(".rt-new-session:not(.rt-home-page) .rt-new-prompt")) return;
  setTimeout(() => rtNewMaybeCollapse(false), 0);
});
function rtNewWatchKeyboard() {
  if (!ui.rt.newFocused || !rtNewFocusEligible()) return;
  if (rtNewKeyboardOpen()) { rtNewKbSeenOpen = true; return; }
  if (!rtNewKbSeenOpen) return;
  rtNewKbSeenOpen = false;
  rtNewMaybeCollapse(true);
}
document.addEventListener("pi-keyboard", () => rtNewWatchKeyboard());
window.addEventListener("resize", () => rtNewWatchKeyboard());

/** 手机底栏紧凑模型名：默认态写「默认」，长模型名去掉冗余品牌前缀或括号，避免生硬截断 */
function rtCompactModelLabel(kind, label, isDefault) {
  if (isDefault) return _t("默认");
  let s = String(label || "").trim();
  if (!s) return _t("默认");
  const paren = s.match(/\(([^)]+)\)/);
  if (/^orchestrator\b/i.test(s) && paren) return paren[1].trim();
  s = s.replace(/^Gemini\s+/i, "").replace(/^Claude\s+/i, "").replace(/\s+Codex$/i, "");
  if (kind === "codex") s = s.replace(/^Codex\s+/i, "");
  s = s.replace(/^DeepSeek\s+Reasoner$/i, "DS R1").replace(/^DeepSeek\s+/i, "DS ");
  return s || label;
}
function rtCompactEffortLabel(effortShort) {
  return effortShort === _t("极高") ? _t("极") : effortShort === _t("很高") ? _t("高+") : effortShort === _t("最高") ? _t("满") : effortShort === _t("最低") ? _t("低") : effortShort;
}

/** 新建页常驻提醒的审批模式：不经确认就能改文件、跑命令 */
const RT_RISKY_PERMISSIONS = new Set(["full-access", "bypassPermissions"]);

/** 新建会话放在对话工作台里：左侧会话列表保留，右侧消息区显示新建表单 */
function renderRtNewWorkbench() {
  rtSyncChrome();
  if (ui.rt.launch) return rtLaunchWorkbench(ui.rt.launch);
  const enter = !!ui.rt.newEnter;
  ui.rt.newEnter = false;
  const layout = h("div", { class: `rt-layout rt-layout-new${ui.rt.listOpen ? " list-open" : ""}` }, rtList(), h("section", { class: "rt-center rt-new-center", "aria-label": _t("新建会话") },
    h("button", { type: "button", class: "btn small rt-list-toggle", "aria-expanded": String(ui.rt.listOpen), onclick: () => rtSetListOpen(!ui.rt.listOpen) }, _t("会话列表")), renderRtNew()));
  return h("div", { class: `rt-page rt-page-new${enter ? " rt-page-enter" : ""}` }, rtAccessNote(), layout);
}

/** 输入框里移除待办引用 chip 时，同步解除这次会话与那条待办的关联（发送时不再带 noteId）。
 *  正常只有一个引用；手工拼出多段引用时，只要正文里还留着别的引用就继续关联。 */
function rtClearNoteReference(stillQuoted) {
  const draft = rtImageDraft("new");
  if (!draft.noteRef || stillQuoted) return;
  delete draft.noteRef;
  rtSaveImageDraft("new");
}

/**
 * 提交后的过渡态：服务器还没给出真实会话 ID 之前，按会话详情页的结构摆好标题栏、对话区、输入框与会话详情，
 * 创建成功后切到真实详情页时只是内容补齐，不换版式。
 */
function rtLaunchWorkbench(launch) {
  const layout = h("div", { class: `rt-layout rt-layout-launch${ui.rt.listOpen ? " list-open" : ""}${ui.rt.sideCollapsed ? " side-collapsed" : ""}` },
    rtList(), rtLaunchView(launch),
    h("button", { type: "button", class: "rt-info-backdrop", tabindex: "-1", "aria-label": _t("关闭会话详情浮层"), onclick: () => rtSetInfoOpen(false) }),
    rtLaunchSide(launch), rtSideHandle());
  rtSyncInfo(layout);
  return h("div", { class: "rt-page rt-page-launch" }, rtAccessNote(), layout);
}

function rtLaunchStatus(launch) {
  if (launch.createdId) return badge(_t("已创建"), "ok");
  return launch.error ? badge(_t("提交未完成"), "bad") : badge(_t("创建中"), "accent");
}
/** 后台完成创建后用户回到创建页：由用户自己打开，不在切回时自动换成别的会话。 */
function rtOpenLaunchCreated(launch) {
  if (!launch?.createdId) return;
  ui.rt.launch = null;
  if (typeof rtPrepareDetailOrigin === "function") rtPrepareDetailOrigin(launch.createdId, launch.origin || null);
  const target = `#/rt/${encodeURIComponent(launch.createdId)}`;
  if (window.piRouter?.replace) window.piRouter.replace(target);
  else location.hash = target;
}
function rtLaunchSubText(f) {
  return [rtModelShort(f.model) || _t("默认模型"), RT_KIND[f.runtimeKind], f.mode === "chat" ? "" : (f.workspace || "").trim(), f.worktree ? _t("独立 worktree") : ""].filter(Boolean).join(" · ");
}
/** 与 rtHead 同构；真实标题由服务器生成，这里先用占位标题。 */
function rtLaunchHead(launch) {
  const f = launch.form;
  const title = _t("新会话");
  const tags = h("div", { class: "rt-title-tags" }, rtLaunchStatus(launch));
  if (rtPhone.matches) {
    const openInfo = () => { rtToggleMore(false); rtSetInfoOpen(true); };
    return h("header", { class: "rt-head rt-head-phone", "aria-busy": String(!launch.error && !launch.createdId) },
      h("div", { class: "rt-head-nav" },
        h("button", { type: "button", class: "btn small rt-list-toggle rt-back", "aria-label": _t("返回会话列表"), onclick: () => { if (window.piRouter?.back) window.piRouter.back("#/rt"); else location.hash = "#/rt"; } }, "‹"),
        h("span", { class: "rt-head-logo" }, rtAvatar(f.runtimeKind, f.model, "lg")),
        h("div", { class: "rt-title-line" }, h("h1", { class: "rt-title" }, h("span", { class: "rt-title-text" }, title))),
        h("div", { class: `rt-more${ui.rt.moreOpen ? " open" : ""}` },
          h("button", { type: "button", class: "btn small rt-more-btn", "aria-label": _t("更多"), "aria-expanded": String(!!ui.rt.moreOpen), "aria-controls": "rt-more-sheet", onclick: () => rtToggleMore(!ui.rt.moreOpen) }, "⋮"),
          h("button", { type: "button", class: "rt-more-backdrop", tabindex: "-1", "aria-label": _t("关闭菜单"), onclick: () => rtToggleMore(false) }),
          h("div", { class: "rt-more-sheet", id: "rt-more-sheet", role: "menu", "aria-label": _t("会话菜单") },
            h("button", { type: "button", role: "menuitem", class: "rt-more-item", onclick: openInfo }, h("span", { class: "rt-more-check", "aria-hidden": "true" }), h("span", { class: "rt-more-label" }, _t("会话详情"))),
            h("div", { class: "rt-more-sep", role: "separator" }),
            h("button", { type: "button", role: "menuitem", class: "rt-more-item rt-more-cancel", onclick: () => rtToggleMore(false) }, h("span", { class: "rt-more-label" }, _t("取消"))))),
        tags));
  }
  return h("header", { class: "rt-head", "aria-busy": String(!launch.error && !launch.createdId) },
    h("button", { type: "button", class: "btn small rt-list-toggle", "aria-expanded": String(!!ui.rt.listOpen), onclick: () => rtSetListOpen(!ui.rt.listOpen) }, _t("会话列表")),
    h("button", { type: "button", class: "btn small rt-info-toggle", "aria-controls": "rt-session-info", "aria-expanded": "false", onclick: () => rtSetInfoOpen(true) }, _t("会话详情")),
    h("div", { class: "rt-title-row" },
      rtAvatar(f.runtimeKind, f.model, "lg"),
      h("div", { class: "rt-title-main" },
        h("h1", { class: "rt-title" }, title),
        h("p", { class: "rt-sub muted small" }, rtLaunchSubText(f))),
      tags));
}

/** 输入框先摆好：可以先写下一条，创建成功后草稿带进新会话；发送要等会话创建完成。 */
function rtLaunchComposer(launch) {
  return h("div", { class: "rt-composer", "aria-busy": String(!launch.error && !launch.createdId) },
    h("div", { class: "rt-compose-row rt-compose-stack" },
      rtSessionMentionInput({ class: "rt-input", rows: "2", "data-key": "rt-launch-draft", allowReferences: false,
        value: launch.draft || "", placeholder: _t("可以先输入，会话创建完成后发送"), "aria-label": _t("发送给该 runtime 的消息"),
        oninput: (ev) => { launch.draft = ev.target.value; },
        onkeydown: (ev) => { if (rtIsSendKey(ev)) ev.preventDefault(); }
      }, "launch"),
      h("div", { class: "rt-compose-actions" },
        h("span", { class: "rt-compose-spacer", "aria-hidden": "true" }),
        launch.createdId
          ? h("button", { type: "button", class: "btn primary", onclick: () => rtOpenLaunchCreated(launch) }, _t("打开会话"))
          : h("button", { type: "button", class: "btn primary", disabled: true, title: _t("会话创建完成后可发送") }, _t("发送")))));
}

/** 会话详情侧栏：只列提交时已经确定的配置，其余等真实会话返回后补齐。 */
function rtLaunchSide(launch) {
  const f = launch.form;
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === f.runtimeKind);
  const permission = (p?.permissionOptions || []).find((x) => x.id === f.permissionMode);
  const pending = () => h("span", { class: "muted" }, launch.error ? _t("未创建") : launch.createdId ? _t("已创建") : _t("创建后显示"));
  return h("aside", { class: "rt-side", id: "rt-session-info", hidden: !rtInfoOverlay.matches && ui.rt.sideCollapsed, "aria-label": _t("会话信息"), onkeydown: rtInfoKeydown },
    h("div", { class: "rt-info-head" }, h("strong", {}, _t("会话详情")), h("button", { type: "button", class: "btn small rt-info-close", "aria-label": _t("关闭会话详情"), onclick: () => rtSetInfoOpen(false) }, _t("关闭"))),
    h("div", { class: "rt-info" },
      h("section", { class: "card rt-card rt-usage-card" },
        h("div", { class: "rt-card-head" }, h("h3", {}, _t("本会话用量"))),
        h("p", { class: "muted" }, launch.error ? _t("会话尚未创建") : _t("会话创建后开始统计"))),
      h("section", { class: "card rt-card" }, h("h3", {}, _t("会话信息")),
        h("dl", { class: "kv" },
          h("dt", {}, _t("运行时")), h("dd", {}, `${RT_KIND[f.runtimeKind]}${p?.binaryVersion ? ` ${p.binaryVersion}` : ""}`),
          h("dt", {}, _t("宿主机")), h("dd", {}, p?.hostLabel || _t("本机")),
          h("dt", {}, _t("请求模型")), h("dd", {}, f.model || _t("runtime 默认")),
          h("dt", {}, _t("推理强度")), h("dd", {}, f.effort || _t("runtime 默认")),
          h("dt", {}, _t("权限模式")), h("dd", {}, permission?.label || f.permissionMode || _t("默认")),
          f.mode === "chat" ? null : h("dt", {}, _t("工作目录")), f.mode === "chat" ? null : h("dd", { class: "mono small" }, (f.workspace || "").trim()),
          f.worktree ? h("dt", {}, _t("改动位置")) : null,
          f.worktree ? h("dd", {}, _t("独立 worktree（创建后分配分支）")) : null,
          h("dt", {}, _t("原生会话 ID")), h("dd", {}, pending()),
          h("dt", {}, _t("平台 ID")), h("dd", {}, pending())))));
}

/** 中间栏：与 rtDetailCenter 同序——标题栏、对话、输入框。 */
function rtLaunchView(launch) {
  // 创建中也能先回去：和详情页同位置的「← 待办」扒边入口（电话档显示，桌面档由 CSS 隐藏）
  const edge = rtOriginLink(launch.origin, "rt-origin-edge");
  return h("section", { class: "rt-center rt-launch-page", "aria-label": _t("会话内容") },
    rtLaunchHead(launch),
    // 二级标签已取消（工具 / 用量 / 来源），只留发起场景的扒边入口
    h("div", { class: `rt-tx-wrap${edge ? " has-origin-tab" : ""}` }, h("div", { class: "rt-transcript", role: "log", "aria-live": "off", "aria-label": _t("对话与工具记录"), tabindex: "0" },
      h("div", { class: "rt-row user" }, h("div", { class: "rt-bubble user" },
        h("div", { class: "rt-launch-text" }, launch.form.prompt), rtAttachmentHistory(launch.images)),
        h("div", { class: "rt-row-meta" }, h("span", { class: "muted small rt-outgoing-state" }, launch.error ? _t("尚未确认发送") : launch.createdId ? _t("已创建") : _t("发送中…")))),
      h("div", { class: "rt-row assistant rt-thinking", role: "status", "aria-live": "polite" },
        launch.error || launch.createdId ? null : h("span", { class: "rt-thinking-dot", "aria-hidden": "true" }),
        h("span", { class: "rt-thinking-label" }, launch.error ? _t("提交未完成") : launch.createdId ? _t("会话已创建") : launch.phase === "deployment" ? _t("消息已排队，部署完成后自动发送") : launch.phase === "check" ? _t("正在检查配置") : _t("正在创建会话")),
        launch.error || launch.createdId ? null : h("span", { class: "rt-thinking-ellipsis", "aria-hidden": "true" }, h("i"), h("i"), h("i")),
        launch.createdId ? h("button", { type: "button", class: "btn small primary rt-launch-open", onclick: () => rtOpenLaunchCreated(launch) }, _t("打开会话")) : null),
      launch.error ? h("div", { class: "rt-launch-error" },
        h("p", { class: "field-error", role: "alert" }, launch.error),
        h("div", { class: "rt-actions" },
          // 后台条目（launch.req）：重试 / 放回输入框都走同一份后台逻辑；旧的等待页对象保留原行为
          launch.recommendationChanged
            ? h("button", { type: "button", class: "btn primary", onclick: () => {
              if (launch.req) return rtBgRecreateStandalone(launch);
              const c = { ...launch.request, key: rtKey() }; delete c.recommendationRef;
              const draft = rtImageDraft("new"); delete draft.recommendationRef; delete draft.noteRef;
              launch.recommendationChanged = false;
              void rtCreateSession(c);
            } }, _t("按当前内容创建"))
            : h("button", { type: "button", class: "btn primary", disabled: !!launch.running, onclick: () => { if (launch.req) { launch.attempt = 0; void rtBgRun(launch); } else if (launch.request) void rtCreateSession(launch.request); else void rtPrepareConfirm(); } }, launch.retryTimer ? _t("立即重试") : _t("重试")),
          h("button", { type: "button", class: "btn", onclick: () => {
            if (launch.req) return rtBgGiveBack(launch);
            ui.rt.launch = null; ui.rt.confirm = null; ui.rt.formError = "";
            // An unknown POST result must be reconciled with its original key before editing.
            renderMain();
          }, disabled: !!launch.unknown && !launch.req }, launch.req ? _t("放回输入框") : _t("返回修改")))) : null,
      h("div", { class: "rt-tail" })), edge),
    rtLaunchComposer(launch));
}

/** 新建页与 PC 首页即用工作台共用输入逻辑 */
function rtNewRouteVisible() {
  return ui.view === "rt-new" || (ui.view === "rt" && !rtId() && !rtPhone.matches);
}

// 只做连接/认证探测，不发送模型任务。同一时刻只允许一次，切走或已提交后不打断当前页面。
async function rtCheckAntigravityConnection() {
  const check = ui.rt.antigravityCheck ||= { pending: false, error: "" };
  if (check.pending) return;
  check.pending = true; check.generation = ui.rt.gen; check.error = "";
  const visible = () => rtNewRouteVisible() && !ui.rt.launch && !ui.rt.confirm && rtForm().runtimeKind === "antigravity";
  if (visible()) renderMain();
  try {
    await rtLoadAccess();
    if (!ui.rt.access?.control) throw new Error(_t("当前入口没有控制权限，请登录后重试"));
    const profile = await api("/api/runtime-profiles/antigravity/probe", { method: "POST", body: "{}" });
    if (profile?.runtimeKind !== "antigravity" || !profile.state) throw new Error(_t("连接检查未返回有效状态，请重试"));
    // 等待已有读取完成后采用本次探测结果，避免旧快照盖掉刚确认的登录状态。
    await rtLoadProfiles();
    // probe 返回认证/能力，不附带账号额度；同一账号刚读回的额度仍要保留。
    const quota = ui.rt.profiles?.find(p => p.runtimeKind === "antigravity")?.rateLimit;
    const sameAccount = quota?.identityScopeId && quota.identityScopeId === profile.identity?.identityScopeId;
    ui.rt.profiles = [...(ui.rt.profiles || []).filter(p => p.runtimeKind !== "antigravity"), { ...profile, ...(sameAccount ? { rateLimit: quota } : {}) }];
    ui.rt.profilesCached = false;
    rtWriteCache();
    if (profile.state !== "executable") check.error = profile.stateReason || _t("Antigravity 当前不可用，请重试检查");
  } catch (e) {
    check.error = /Failed to fetch|NetworkError|Load failed/i.test(e.message || "")
      ? _t("连接失败：无法连接服务，请检查网络后重试")
      : e.message || _t("连接检查失败，请重试");
  } finally {
    check.pending = false;
    if (visible()) renderMain();
  }
}

/** 聚焦态标题栏：和会话详情 / 创建中页（rtLaunchHead）同一套结构；标题下的胶囊显示当前运行时与模型，点开换运行时 */
function rtNewFocusHead({ f, p, profiles, orderedKinds, mo, compactModel, compactEffort, permShortLabel, openOptionsSheet }) {
  const keep = { onpointerdown: (ev) => ev.preventDefault() };
  const menuOpen = !!ui.rt.newRtMenuOpen;
  const pick = (kind) => { rtNewSetRtMenu(false); if (kind !== f.runtimeKind) rtSelectRuntime(kind); };
  return h("header", { class: "rt-head rt-head-phone rt-new-head" },
    h("div", { class: "rt-head-nav" },
      // 返回和未聚焦页左上角的返回是同一个入口（同地址、同读屏名），聚焦前后返回行为不变
      h("a", { href: "#/rt", class: "rt-new-head-back", "aria-label": _t("返回会话"), title: _t("返回会话") }, "‹"),
      h("span", { class: "rt-head-logo" }, rtAvatar(f.runtimeKind, f.model || mo?.id || "", "lg")),
      h("div", { class: "rt-title-line" }, h("h1", { class: "rt-title" }, h("span", { class: "rt-title-text" }, _t("新会话")))),
      h("div", { class: `rt-more${ui.rt.moreOpen ? " open" : ""}` },
        h("button", { type: "button", class: "btn small rt-more-btn", "aria-label": _t("更多"), "aria-expanded": String(!!ui.rt.moreOpen), "aria-controls": "rt-more-sheet", onclick: () => rtToggleMore(!ui.rt.moreOpen) }, "⋮"),
        h("button", { type: "button", class: "rt-more-backdrop", tabindex: "-1", "aria-label": _t("关闭菜单"), onclick: () => rtToggleMore(false) }),
        h("div", { class: "rt-more-sheet rt-more-acts", id: "rt-more-sheet", role: "menu", "aria-label": _t("新建会话菜单") },
          h("a", { href: "#/runtimes", role: "menuitem", class: "rt-more-item", onclick: () => rtToggleMore(false) }, _t("运行时配置")))),
      h("div", { class: "rt-title-tags" },
        h("button", { type: "button", class: "rt-new-rt-chip", ...keep, "aria-haspopup": "menu", "aria-expanded": String(menuOpen), "aria-controls": "rt-new-rt-menu", "aria-label": _t("运行时：{v1} · {compactModel}，点按切换", { v1: RT_KIND[f.runtimeKind], compactModel }), onclick: () => rtNewSetRtMenu(!ui.rt.newRtMenuOpen) },
          rtAvatar(f.runtimeKind, f.model || mo?.id || "", "xxs"),
          h("span", { class: "rt-new-rt-chip-txt" }, `${RT_SHORT[f.runtimeKind] || RT_KIND[f.runtimeKind]} · ${compactModel}`),
          rtMiniIcon(RT_MINI_PATHS.chevron, { className: "rt-new-rt-chip-caret", size: 12 })))),
    h("button", { type: "button", class: "rt-new-rt-scrim", tabindex: "-1", "aria-label": _t("关闭运行时菜单"), hidden: !menuOpen, ...keep, onclick: () => rtNewSetRtMenu(false) }),
    h("div", { class: "rt-new-rt-menu", id: "rt-new-rt-menu", role: "menu", "aria-label": _t("换运行时"), hidden: !menuOpen, ...keep },
      h("p", { class: "rt-new-rt-menu-label" }, _t("按余量优先排序")),
      orderedKinds.map((kind) => {
        const profile = profiles.find((x) => x.runtimeKind === kind);
        const exhausted = profile?.state === "executable" && typeof rtRuntimeQuotaExhausted === "function" && rtRuntimeQuotaExhausted(kind, profile);
        const usable = profile?.state === "executable";
        const status = !profile ? (ui.rt.profiles === null ? _t("读取中") : _t("未检查")) : exhausted ? _t("无额度") : usable ? "" : (RT_PROFILE_STATE[profile.state] || [profile.state])[0];
        return h("button", { type: "button", role: "menuitemradio", class: `rt-new-rt-row${kind === f.runtimeKind ? " on" : ""}${exhausted || !usable ? " dim" : ""}`, "data-runtime": kind, "aria-checked": String(kind === f.runtimeKind), onclick: () => pick(kind) },
          h("span", { class: "rt-new-rt-row-name" }, rtAvatar(kind, "", "xxs"), h("span", {}, RT_SHORT[kind] || RT_KIND[kind])),
          status ? h("span", { class: `rt-new-rt-row-status${exhausted ? " bad" : ""}` }, status) : (rtQuotaStrip(profile?.rateLimit, "short", "", "", kind, undefined, true) || rtBalanceStrip(profile?.balances)));
      }),
      h("button", { type: "button", class: "rt-new-rt-foot", onclick: () => { rtNewSetRtMenu(false); document.querySelector(".rt-new-session .rt-new-prompt")?.blur(); openOptionsSheet("chip"); } },
        h("strong", {}, _t("模型与审批")),
        h("span", { class: "rt-new-rt-foot-val" }, [compactModel, compactEffort, permShortLabel].filter(Boolean).join(" · ")),
        rtMiniIcon(RT_MINI_PATHS.chevron, { className: "rt-new-rt-foot-caret", size: 12 }))));
}

function renderRtNew(opts = {}) {
  const home = !!opts.home;
  if (ui.rt.launch) return rtLaunchView(ui.rt.launch);
  // 聚焦态只在手机独立新建页、且这页正挂着时延续；从别的页面进来一律从未聚焦开始
  if (home || !rtPhone.matches || !document.querySelector(".rt-new-session:not(.rt-home-page)")) { ui.rt.newFocused = false; ui.rt.newRtMenuOpen = false; }
  const focusMode = !home && rtPhone.matches;
  const f = rtForm();
  const a = ui.rt.access;
  const profiles = ui.rt.profiles || [];
  const p = profiles.find((x) => x.runtimeKind === f.runtimeKind);
  const check = f.runtimeKind === "antigravity" ? ui.rt.antigravityCheck : null;
  // 后台探测不阻塞已有可用配置的新建提交；只在明确检查失败时才拦截发送。
  const checkBlocksSend = !!check?.error;
  const roots = rtWorkspaceRoots(f.runtimeKind);
  if (a && !a.control) return h("div", { class: "rt-form-page" }, h("h1", {}, home ? _t("合己工作台") : _t("新建运行时会话")), rtAccessNote() || h("p", { class: "muted" }, _t("当前入口没有控制权限")));
  // pending 也用于保存正在提交的请求；仅恢复未完成请求时进入确认页，提交期间保持输入页。
  if (ui.rt.busy !== "create" && !ui.rt.confirm && rtImageDraft("new").pending) ui.rt.confirm = rtImageDraft("new").pending;
  if (ui.rt.confirm) return rtConfirmView(ui.rt.confirm);
  const set = (k) => (ev) => { f[k] = ev.target.value; if (k === "prompt") rtSaveImageDraft("new", f.prompt); ui.rt.formError = ""; };
  const permissions = p && p.permissionOptions && p.permissionOptions.length ? p.permissionOptions : [{ id: rtDefaultPermission(f.runtimeKind), label: f.runtimeKind === "codex" ? "Ask for approval" : f.runtimeKind === "pi" ? _t("原生工具权限") : f.runtimeKind === "antigravity" || f.runtimeKind === "qodercn" ? _t("自动审批") : _t("默认审批"), detail: _t("检查连接后显示该运行时支持的权限模式。") }];
  const selectable = rtSelectableModels(f.runtimeKind, p);
  if (p && f.model && !selectable.models.some((m) => m.id === f.model)) f.model = "";
  // 默认模型没被勾选：落到第一个可选模型，而不是让运行时用未授权的默认模型
  if (p && !f.model && !selectable.defaultAllowed && selectable.models.length) f.model = selectable.models[0].id;
  if (p && f.effort && !(rtModelOption(p, f.model)?.efforts || []).includes(f.effort)) f.effort = "";
  if (p && !permissions.some((x) => x.id === f.permissionMode)) f.permissionMode = permissions[0].id;
  const selectedPermission = permissions.find((x) => x.id === f.permissionMode) || permissions[0];
  const mo = rtModelOption(p, f.model);
  const packInfo = typeof rtQoderPackInfo === "function" ? rtQoderPackInfo(f.runtimeKind) : null;
  const modelLabel = f.model ? (selectable.models.find((m) => m.id === f.model)?.label || f.model) : _t("默认模型");
  const activeEffort = f.effort || mo?.defaultEffort || "";
  const effortShort = activeEffort ? (activeEffort === "ultra" ? _t("极高") : (RT_EFFORT[activeEffort] || activeEffort).split("（")[0]) : "";
  const compactModel = rtCompactModelLabel(f.runtimeKind, modelLabel, !f.model);
  const compactEffort = rtCompactEffortLabel(effortShort);
  const workspaceText = (f.workspace || "").trim();
  // v4.37 聊天优先：普通新建先进问答（只读、不建 worktree），不让用户先选目录；需要改文件时会话里同意「开始改」再换。
  // 从待办 / 推荐任务发起的会话目标已经明确，照旧直接建能改文件的会话（保留目录与 worktree 选项）。
  const chatMode = rtNewChatMode();
  const permIconPath = RT_MINI_PATHS[RT_PERMISSION_ICON[selectedPermission.id]] || RT_MINI_PATHS.help;
  const permShortLabel = RT_PERMISSION_ICON_LABEL[selectedPermission.id] || rtPermissionShort(selectedPermission);
  const orderedKinds = typeof rtOrderedNewKinds === "function" ? rtOrderedNewKinds(profiles) : RT_KINDS;
  // 图片加号放到输入框底部工具栏最左，和发送按钮同一行；草稿缩略图留在输入框上方
  const att = rtAttachmentComposer("new", f.runtimeKind, f.model || "", !!ui.rt.busy);
  const uploadDraft = rtImageDraft("new"), uploadingCount = uploadDraft.images.filter(i => i.state === "uploading").length;
  const uploadNoun = uploadDraft.images.some(rtIsFileAttachment) ? _t("附件") : _t("图片");
  const uploadUnit = uploadNoun === _t("附件") ? _t("个") : _t("张");
  rtRevealSelected(".rt-runtime-choices", ".rt-runtime-choice.selected");
  const openOptionsSheet = (ctx) => {
    if (ui.rt.newOptionsOpen && ui.rt.newOptionsOpener === ctx) {
      rtSetNewOptionsOpen(false);
      return;
    }
    ui.rt.newOptionsOpener = ctx;
    rtSetNewOptionsOpen(true);
  };
  return h("div", { class: `rt-new-page rt-new-session${home ? " rt-home-page" : ""}${focusMode && ui.rt.newFocused ? " rt-new-focused" : ""}` },
    home ? null : h("div", { class: "rt-new-nav" }, rtNewBackLink(), rtRuntimeConfigLink()),
    focusMode ? rtNewFocusHead({ f, p, profiles, orderedKinds, mo, compactModel, compactEffort, permShortLabel, openOptionsSheet }) : null,
    // 统一合己品牌 Hero（桌面首页与独立新建页同构，保留 .rt-new-intro 供布局定位与测试使用）
    h("div", { class: "rt-new-scroll", "data-keep-scroll": "rt-new-scroll" },
      h("div", { class: "rt-heji-hero rt-new-intro" },
        h("div", { class: "rt-heji-logo-wrap" },
          h("img", { class: "rt-heji-logo rt-heji-logo-light", src: "/icons/heji-logo-light.png", alt: _t("合己 heji") }),
          h("img", { class: "rt-heji-logo rt-heji-logo-dark", src: "/icons/heji-logo-dark.png", alt: _t("合己 heji") }),
          h("span", { class: "rt-heji-sparkle s1", "aria-hidden": "true" }, "✦"),
          h("span", { class: "rt-heji-sparkle s2", "aria-hidden": "true" }, "✦")),
        h("h1", {}, _t("想让"), h("span", { class: "rt-brand-word" }, _t("合己")), _t("做什么？")),
        h("p", { class: "rt-heji-sub" }, home ? _t("选一个运行时直接开始，或从左侧继续进行中的会话") : _t("按当前余量优先级排序，点选即可开始")))),
    h("section", { class: "rt-new-dock", "aria-label": home ? _t("合己即用输入框") : _t("新建运行时会话") },
      rtNewModeSwitch(),
      // 单行可横向滑动的运行时优先级条：有额度按用户优先级排序，无额度自动后置；
      // 无额度档里按实际可恢复时间从早到晚细分（订阅取受限窗口最晚重置时间，QoderCN 取最早重置池；见 rtOrderedNewKinds）
      h("div", { class: "rt-runtime-choices", role: "radiogroup", "aria-label": _t("运行时"), "data-keep-scroll-x": "rt-new-runtimes" }, orderedKinds.map((kind) => {
        const profile = profiles.find((x) => x.runtimeKind === kind);
        const checking = kind === "antigravity" && ui.rt.antigravityCheck;
        const loadingLabel = checking?.pending ? _t("正在检查 Antigravity 连接与登录状态…") : !profile && ui.rt.profiles === null ? _t("读取中") : "";
        const exhausted = profile?.state === "executable" && !checking?.error && typeof rtRuntimeQuotaExhausted === "function" && rtRuntimeQuotaExhausted(kind, profile);
        const [status, tone] = checking?.error ? [_t("检查失败"), "bad"] : exhausted ? [_t("无额度"), "bad"] : profile ? RT_PROFILE_STATE[profile.state] || [profile.state, ""] : [_t("未检查"), "warn"];
        const statusBadge = loadingLabel || (profile?.state === "executable" && !checking?.error && !exhausted) ? null : badge(status, tone);
        if (statusBadge && exhausted) statusBadge.classList.add("rt-exhausted-badge");
        return h("div", { class: `rt-runtime-choice${kind === f.runtimeKind ? " selected" : ""}${exhausted ? " exhausted" : ""}`, "data-runtime": kind },
          h("label", { class: "rt-runtime-select" },
            h("input", { type: "radio", name: "rt-new-runtime", "data-key": `rt-kind-${kind}`, value: kind, checked: kind === f.runtimeKind, "aria-label": RT_KIND[kind], onchange: () => rtSelectRuntime(kind) }),
            h("span", { class: "rt-runtime-head" },
              h("span", { class: "rt-runtime-name" },
                typeof rtRuntimeBrandIcon === "function" ? rtRuntimeBrandIcon(kind) : h("span", { class: `rt-glyph ${kind}`, "aria-hidden": "true" }, RT_GLYPH[kind]),
                // 手机新版卡片用单色品牌图标（与会话列表底部小卡同源），彩色图标仅桌面显示，由 CSS 二选一
                h("span", { class: `rt-name-mono ${kind}`, "aria-hidden": "true" }, RT_ACCOUNT_LOGO[kind] ? rtAccountLogo(RT_ACCOUNT_LOGO[kind]) : (RT_GLYPH[kind] || "π")),
                h("span", { class: "rt-name-full" }, RT_KIND[kind]),
                h("span", { class: "rt-name-short", "aria-hidden": "true" }, RT_SHORT[kind]),
                loadingLabel ? h("span", { class: "rt-runtime-loading", role: "status", title: loadingLabel }, h("span", { class: "rt-note-launch-spinner", "aria-hidden": "true" }), h("span", { class: "sr-only" }, loadingLabel)) : null),
              statusBadge,
              h("span", { class: "rt-runtime-check-mark", "aria-hidden": "true" }, piMark("check"))),
            rtQuotaStrip(profile?.rateLimit, "short", "", "", kind, undefined, true) || rtBalanceStrip(profile?.balances)));
      })),
      focusMode ? h("button", { type: "button", class: "rt-new-focus-hint", tabindex: "-1", "aria-hidden": "true", onclick: () => rtNewMaybeCollapse(false) }, _t("发送后创建会话")) : null,
      h("div", { class: "rt-new-composer" },
        att.node,
        rtSessionMentionInput({ onpaste: ev => rtImagePaste("new", ev), ondragover: ev => ev.preventDefault(), ondrop: ev => rtImageDrop("new", ev), onNoteRemove: rtClearNoteReference, class: "rt-new-prompt", rows: "3", "aria-label": _t("首条消息"), "data-key": "rt-prompt", value: f.prompt, oninput: set("prompt"), placeholder: chatMode ? _t("想问什么、想做什么，直接说…") : _t("描述任务，输入 @ 引用未归档会话，/ 调用技能…"), onkeydown: (ev) => { if (!rtIsSendKey(ev)) return; ev.preventDefault(); if (!ui.rt.busy) rtPrepareConfirm(); } }),
        h("div", { class: "rt-new-toolbar" },
          att.addButton,
          // 双端统一方案 C（极简两段式，无 · 分隔符）：左段工作目录，右段融合权限+模型胶囊；
          // 手机端极简显示「目录 + [权限图标] 短模型名」，PC 宽屏自然释放 worktree 微标、权限短字、完整模型名与强度角标
          h("div", { class: "rt-new-ctx-bar", "aria-label": _t("当前会话配置") },
            chatMode ? null : h("button", { type: "button", class: "rt-new-ctx-pill", "data-ctx": "workspace", "aria-haspopup": "dialog", "aria-expanded": String(!!ui.rt.newOptionsOpen), "aria-label": `${workspaceText || _t("选择目录")}${f.worktree ? _t("（独立 worktree）") : ""}`, title: `${workspaceText || _t("选择工作目录")}${f.worktree ? _t(" · 独立 worktree") : ""}`, onclick: () => openOptionsSheet("workspace") },
              rtMiniIcon(f.worktree ? RT_MINI_PATHS.worktree : RT_MINI_PATHS["worktree-off"], { className: `rt-new-ctx-ico${f.worktree ? " on" : ""}`, size: 12 }),
              h("span", { class: "rt-new-ctx-txt rt-new-options-path" }, workspaceText ? rtFolderName(workspaceText) : _t("目录")),
              f.worktree ? h("span", { class: "rt-new-ctx-wt-tag", "aria-hidden": "true" }, "worktree") : null),
            h("button", { type: "button", class: `rt-new-ctx-pill rt-new-ctx-tune${RT_RISKY_PERMISSIONS.has(selectedPermission.id) ? " risk" : ""}`, "data-ctx": "model", "data-perm": selectedPermission.id, "aria-haspopup": "dialog", "aria-expanded": String(!!ui.rt.newOptionsOpen), "aria-label": _t("{modelLabel}{v2} · 审批：{label}", { modelLabel, v2: effortShort ? _t(" · 推理强度 {effortShort}", { effortShort }) : "", label: selectedPermission.label }), title: [modelLabel, effortShort ? _t("推理强度 {effortShort}", { effortShort }) : "", selectedPermission.label, selectedPermission.detail].filter(Boolean).join(" · "), onclick: () => openOptionsSheet("model") },
              rtMiniIcon(permIconPath, { className: "rt-new-ctx-ico rt-new-options-perm", size: 12, attrs: { "data-perm": selectedPermission.id } }),
              h("span", { class: "rt-new-ctx-perm-word" }, permShortLabel),
              h("span", { class: "rt-new-ctx-divider", "aria-hidden": "true" }),
              rtAvatar(f.runtimeKind, f.model || mo?.id || "", "xxs"),
              h("span", { class: "rt-new-ctx-txt rt-new-options-model-name rt-ctx-model-short" }, compactModel),
              h("span", { class: "rt-new-ctx-txt rt-ctx-model-full" }, modelLabel),
              compactEffort ? h("span", { class: "rt-new-ctx-effort" }, compactEffort) : null)),
          // 聚焦态（手机）：当前运行时额度挪到输入区，和会话详情输入区同一位置；点它打开换运行时菜单
          focusMode && p ? rtComposeAccount({ session: { runtimeKind: f.runtimeKind, identityScopeId: p.rateLimit?.identityScopeId, effectiveModel: f.model || mo?.id || "" }, rateLimit: p.rateLimit, balances: p.balances }, () => rtNewSetRtMenu(!ui.rt.newRtMenuOpen)) : null,
          rtNewOptions(
            _t("全部选项"),
            chatMode ? null : rtWorkspacePicker(f, roots, a),
            chatMode ? null : h("label", { class: `rt-new-control rt-new-worktree${f.worktree ? " on" : ""}`, title: _t("从工作目录所在 git 仓库的 main 切出这个会话专用的 worktree（分支 pi/<会话>），会话只在里面改，不和其他会话的未提交改动混在一起；改完可在会话页「提交并在空闲时部署」。工作目录要在 git 仓库里。") },
              h("input", { type: "checkbox", class: "settings-switch sm", "data-key": "rt-worktree", checked: !!f.worktree, onchange: (ev) => { f.worktree = ev.target.checked; renderMain(); } }), h("span", {}, _t("独立 worktree"))),
            h("label", { class: "rt-new-control", title: selectedPermission.detail }, h("span", { class: "rt-new-option-label" }, rtMiniIcon(permIconPath, { className: "rt-new-field-icon", size: 12 }), _t("审批模式")),
              rtMiniIcon(permIconPath, { className: "rt-new-desktop-perm", size: 12 }),
              h("select", { "aria-label": _t("审批模式"), "data-key": "rt-permission", onchange: (ev) => { f.permissionMode = ev.target.value; f.browserProfileId = "isolated"; renderMain(); } }, permissions.map((x) => h("option", { value: x.id, selected: x.id === f.permissionMode }, x.label)))),
            selectedPermission.detail ? h("p", { class: `rt-new-drawer-perm-note small${RT_RISKY_PERMISSIONS.has(selectedPermission.id) ? " warn-text" : " muted"}` }, selectedPermission.detail) : null,
            h("label", { class: "rt-new-control" }, h("span", { class: "rt-new-option-label" }, rtAvatar(f.runtimeKind, f.model || mo?.id || "", "xxs"), _t("模型")), h("select", { "aria-label": _t("模型"), "data-key": "rt-model", onchange: (ev) => { f.model = ev.target.value; const nextMo = rtModelOption(p, f.model); if (!nextMo || !(nextMo.efforts || []).includes(f.effort)) f.effort = ""; renderMain(); rtPatchQuotaViews(); } },
              selectable.defaultAllowed ? h("option", { value: "", selected: !f.model }, _t("默认模型")) : null,
              selectable.models.map((m) => h("option", { value: m.id, selected: f.model === m.id }, packInfo?.model.id === m.id ? _t("{label}（推荐）", { label: m.label }) : m.label))),
              packInfo ? h("p", { class: "muted small", "data-qoder-pack-hint": "" }, _t("{v1}，优先用 {label}。", { v1: rtQoderPackText(packInfo.pack), label: packInfo.model.label })) : null),
            // 只有确实有得选（多于一个配置）且当前审批模式支持持久浏览器（工作区沙盒）时才显示；
            // 否则它只是一个点不开的「临时隔离」，白占一行把输入框工具栏挤成两行。
            f.runtimeKind === "pi" && f.permissionMode === "pi-ask" && p?.browserProfiles?.length > 1 ? h("label", { class: "rt-new-control", title: _t("持久浏览器保留登录状态，同一配置同时只供一个任务使用；仅工作区沙盒模式可用") }, h("span", { class: "rt-new-option-label" }, _t("浏览器配置")),
              // 选项文字保持短名：浏览器下拉按最长选项定宽，长后缀会把工具栏撑宽
              h("select", { "aria-label": _t("浏览器配置"), "data-key": "rt-browser-profile", onchange: ev => { f.browserProfileId = ev.target.value; renderMain(); } }, p.browserProfiles.map(x => h("option", { value: x.id, selected: x.id === (f.browserProfileId || "isolated"), title: x.persistent ? _t("{label}：保留登录状态，同一时间只供一个任务使用", { label: x.label }) : _t("{label}：每个任务都从空白浏览器状态开始", { label: x.label }) }, x.label)))) : null,
            rtEffortSelect(mo, f.effort, (v) => { f.effort = v; renderMain(); }, "rt-effort", true)),
          h("span", { class: "rt-new-send-hint", "aria-hidden": "true" }, _t("长按可预约")),
          h("button", { type: "button", class: `rt-new-send${uploadingCount ? " waiting" : ""}`, "aria-label": uploadingCount ? _t("发送（{uploadNoun}上传中）", { uploadNoun }) : _t("发送"), ...(uploadingCount ? { "aria-disabled": "true" } : {}), title: uploadingCount ? _t("正在上传{uploadNoun}（{uploadingCount} {uploadUnit}），上传完成后才能发送", { uploadNoun, uploadingCount, uploadUnit }) : ui.rt.busy ? _t("正在准备附件…") : _t("点击发送，长按预约发送（Alt + ↓）"), disabled: !!ui.rt.busy || checkBlocksSend || !roots.length || !p || p.state !== "executable", ...rtSchedulePress(() => rtPrepareConfirm(), () => rtScheduleOpen(time => rtPrepareConfirm(time)), () => !checkBlocksSend && !rtImageDraft("new").images.some(i => i.state === "uploading")) }, ui.rt.busy ? "…" : uploadingCount ? h("span", { class: "rt-note-launch-spinner on-accent", "aria-hidden": "true" }) : _t("发送")))),
      check?.error ? h("div", { class: "rt-runtime-check small", role: "alert" },
        h("span", {}, check.error),
        h("button", { type: "button", class: "btn small", onclick: () => void rtCheckAntigravityConnection() }, _t("重试检查"))) : null,
      !check?.error && a?.canEditSettings && p && (p.state === "needs-login" || p.state === "not-installed")
        ? h("div", { class: "rt-runtime-check rt-runtime-connect-hint small", role: "status" },
            h("span", {}, p.state === "not-installed" ? _t("{v1} 尚未启用，可在界面一键安装并登录。", { v1: RT_KIND[f.runtimeKind] }) : _t("{v1} 尚未登录，无需打开终端即可在浏览器完成授权。", { v1: RT_KIND[f.runtimeKind] })),
            h("button", { type: "button", class: "btn small primary", onclick: () => { ui.rt.pendingAuthKind = f.runtimeKind; location.hash = "#/settings/runtimes"; } }, p.state === "not-installed" ? _t("去启用并连接") : _t("去网页登录")))
        : null,
      uploadingCount ? h("p", { class: "rt-new-upload-status small", role: "status", "data-key": "rt-upload-status" }, h("span", { class: "rt-note-launch-spinner", "aria-hidden": "true" }), _t("正在上传{uploadNoun}（{uploadingCount}/{length}），上传完成后才能发送", { uploadNoun, uploadingCount, length: uploadDraft.images.length })) : null,
      ui.rt.noteLaunch ? h("p", { class: "rt-note-launch-status muted small", role: "status" }, h("span", { class: "rt-note-launch-spinner", "aria-hidden": "true" }), _t("正在附上推荐来源的图片（{count} 张）…", { count: ui.rt.noteLaunch.count })) : null,
      ui.rt.formError ? h("p", { class: "field-error", role: "alert" }, ui.rt.formError) : null,
      // 审批模式说明平时在选择框的悬停提示里；只有完全访问这类高风险模式才在桌面常驻提醒（手机端收进配置抽屉）
      RT_RISKY_PERMISSIONS.has(selectedPermission.id) ? h("p", { class: "rt-new-permission-note small warn-text" }, selectedPermission.detail) : null));
}

/** v4.37：普通新建是问答会话；从待办 / 推荐任务带着来源发起的不是 */
function rtNewChatMode() {
  const d = rtImageDraft("new");
  return !d.noteRef?.noteId && !d.recommendationRef;
}

async function rtPrepareConfirm(scheduledFor) {
  if (ui.rt.launch && !ui.rt.launch.error) return;
  if (rtForm().runtimeKind === "antigravity" && ui.rt.antigravityCheck) {
    if (ui.rt.antigravityCheck.error) {
      announce(_t("连接检查失败，请先重试检查"));
      return;
    }
    const antigravityProfile = (ui.rt.profiles || []).find((x) => x.runtimeKind === "antigravity");
    if (ui.rt.antigravityCheck.pending && (!antigravityProfile || antigravityProfile.state !== "executable")) {
      announce(_t("正在检查连接，请稍候"));
      return;
    }
  }
  if (rtImageDraft("new").images.some(i => i.state === "uploading")) {
    // 不往表单底部塞报错（常在视野外）：让输入框下面那行上传状态闪一下，并播报
    announce(_t("图片还在上传，上传完成后才能发送"));
    const line = document.querySelector(".rt-new-upload-status");
    if (line) { line.classList.remove("nudge"); void line.offsetWidth; line.classList.add("nudge"); line.scrollIntoView?.({ block: "nearest" }); }
    return;
  }
  const f = { ...rtForm() };
  const generation = (ui.rt.confirmGeneration || 0) + 1; ui.rt.confirmGeneration = generation;
  ui.rt.formError = "";
  if (!rtWorkspaceRoots(f.runtimeKind).length) { ui.rt.formError = _t("该运行时尚未配置允许的工作目录根"); return renderMain(); }
  const chatMode = rtNewChatMode();
  // 问答会话不让选目录：没选过时用第一个允许的根
  if (chatMode && !f.workspace.trim().startsWith("/")) f.workspace = rtWorkspaceRoots(f.runtimeKind)[0] || "";
  if (!f.workspace.trim().startsWith("/")) { ui.rt.formError = _t("工作目录必须是绝对路径"); return renderMain(); }
  const imageError = rtImageError("new", f.runtimeKind, f.model || "");
  if (imageError) { ui.rt.formError = imageError; return renderMain(); }
  if (!f.prompt.trim() && !rtImageIds("new").length) { ui.rt.formError = _t("首条消息不能为空"); return renderMain(); }
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === f.runtimeKind);
  if (!p) { ui.rt.formError = _t("先到运行时配置检查连接"); return renderMain(); }
  if (p.state !== "executable") { ui.rt.formError = _t("{v1} 当前不可执行：{stateReason}", { v1: RT_KIND[f.runtimeKind], stateReason: p.stateReason }); return renderMain(); }
  // QoderCN：还有未到期的 Qwen 专属积分时，非 Qwen 模型按“先用快到期的”策略拦一次（换模型 / 保持 / 关闭取消）
  if (f.runtimeKind === "qodercn" && typeof rtQoderPackInfo === "function") {
    const info = rtQoderPackInfo(f.runtimeKind);
    const at = typeof scheduledFor === "string" ? Date.parse(scheduledFor) : Date.now();
    const live = info && (!info.pack.resetsAt || Date.parse(info.pack.resetsAt) > at);
    if (live && !rtQoderModelIsQwen(f.runtimeKind, f.model)) {
      if (ui.rt.qoderPackOpen) return;
      ui.rt.qoderPackOpen = true;
      let choice;
      try { choice = await rtQoderPackPrompt(info, rtQuotaModelShort(f.runtimeKind, f.model)); } finally { ui.rt.qoderPackOpen = false; }
      if (choice === "cancel") return;
      if (choice === "switch") { f.model = info.model.id; f.effort = ""; }
      if (ui.rt.launch && !ui.rt.launch.error) return;
    }
  }
  // 额度余量 <3%：先问要不要等到下个周期再发起。已经自己选了预约时间的不再问
  let toScheduledList = false;
  if (typeof scheduledFor !== "string") {
    const low = rtQuotaLowInfo(f.runtimeKind, f.model || "");
    if (low) {
      if (ui.rt.quotaLowOpen) return;
      ui.rt.quotaLowOpen = true;
      let choice;
      try { choice = await rtQuotaLowPrompt(low, "session"); } finally { ui.rt.quotaLowOpen = false; }
      if (choice.action === "cancel") return;
      if (choice.action === "wait") { scheduledFor = low.at; toScheduledList = true; }
      if (ui.rt.launch && !ui.rt.launch.error) return;
    }
  }
  // 提交后不再占着表单：请求交给后台条目（列表顶部显示进度），页面立刻回到空白的新建表单
  const draft = rtImageDraft("new");
  const noteRef = draft.noteRef;
  const recommendationRef = draft.recommendationRef;
  const req = {
    key: rtKey(), ...(typeof scheduledFor === "string" ? { scheduledFor } : {}), runtimeKind: f.runtimeKind, workspace: f.workspace.trim(), prompt: f.prompt, attachmentIds: rtImageIds("new"),
    ...(f.model ? { model: f.model } : {}), ...(f.effort ? { effort: f.effort } : {}), ...(chatMode ? { mode: "chat" } : f.worktree ? { worktree: true } : {}), ...(f.runtimeKind === "pi" && f.permissionMode === "pi-ask" && f.browserProfileId ? { browserProfileId: f.browserProfileId } : {}), permissionMode: f.permissionMode,
    ...(recommendationRef ? { recommendationRef: { ...recommendationRef } } : noteRef?.noteId ? { noteId: noteRef.noteId } : {})
  };
  const images = draft.images.filter(i => i.state === "ready").map(i => ({ ...i }));
  rtClearImageDraft("new"); ui.rt.form = null; ui.rt.draftsByRuntime = {}; ui.rt.confirm = null; ui.rt.formError = ""; ui.rt.busy = "";
  const job = rtBgSubmit(req, images, rtNewSubmitOrigin());
  if (toScheduledList) {
    // 预约到下个周期：直接回会话列表；创建成功后条目自己收进右上角时钟，要看再点时钟
    announce(_t("已预约：{v1} 额度重置后发起会话", { v1: rtScheduleLabel(scheduledFor) }));
    if (rtNewFromList() && rtPhone.matches) rtLeaveNewAfterSubmit(); else location.replace("#/rt");
  } else if (rtNewFromList() && rtPhone.matches) {
    // 手机：从会话列表来就回会话列表；列表顶部「正在创建」条目显示进度
    announce(_t("已提交：会话在后台创建，可在会话列表查看"));
    rtLeaveNewAfterSubmit();
  } else {
    // 别处发起（待办、记忆、推荐任务、图片导入）与 PC：发送后直接进入这条会话的详情页。
    // 创建是后台异步的，先按会话详情页的版式显示「正在创建」，拿到会话 ID 后原地换成真实详情。
    announce(_t("已提交：正在创建会话"));
    ui.rt.launch = job;
    renderMain();
  }
}

/** 创建会话；失败时就地重试，结果未知时保留同一个请求键核对。 */
async function rtCreateSession(c) {
  if (ui.rt.busy) return;
  const launch = ui.rt.launch || { form: c, images: rtImageDraft("new").images.filter(i => i.state === "ready").map(i => ({ ...i })) };
  ui.rt.launch = launch; launch.phase = "create"; launch.request = c; launch.error = "";
  rtImageDraft("new").pending = c; rtSaveImageDraft("new", c.prompt);
  ui.rt.busy = "create"; ui.rt.formError = ""; renderMain();
  try {
    const noteRef = rtImageDraft("new").noteRef;
    const r = await api("/api/runtime-sessions", { method: "POST", onDeploymentWait: () => { launch.phase = "deployment"; if (rtNewRouteVisible() && ui.rt.launch === launch) renderMain(); }, body: JSON.stringify({
      idempotencyKey: c.key, ...(c.scheduledFor ? { scheduledFor: c.scheduledFor } : {}), runtimeKind: c.runtimeKind, workspace: c.workspace, prompt: c.prompt, attachmentIds: c.attachmentIds || [],
      ...(c.model ? { model: c.model } : {}), ...(c.effort ? { effort: c.effort } : {}), ...(c.mode === "chat" ? { mode: "chat" } : c.worktree ? { worktree: true } : {}), ...(c.runtimeKind === "pi" && c.browserProfileId ? { browserProfileId: c.browserProfileId } : {}), ...(c.recommendationRef ? { recommendationId: c.recommendationRef.taskId, recommendationRevision: c.recommendationRef.revision } : noteRef?.noteId ? { noteId: noteRef.noteId } : {}), permissionMode: c.permissionMode, confirmedProfileVersion: c.preview.profileVersion
    }) });
    const id = r.session.platformSessionId;
    // 从今天卡片发起的推荐任务：待办页可能已经返回并停在屏幕上，就地刷新推荐栏。
    if (c.recommendationRef && typeof noteRecommendationLaunched === "function") noteRecommendationLaunched(c.recommendationRef.taskId, id);
    // 部署排空时只建了会话：首条消息还在排队，不能把它当成已发送的消息画进对话。
    const deferredFirstTurn = !(r.session.turns?.length);
    // The POST response seeds display only; GET still confirms permission to act.
    sessionSnapshotPut(`rt:${id}`, {
      view: { session: r.session, readOnly: false, approvals: [], notes: [], usage: { semantics: _t("正在读取用量…") } }, events: [],
      ...(deferredFirstTurn ? {} : { initialOutgoing: { text: c.prompt, images: launch.images, accepted: true, seq: 0,
        ...(r.session.turns?.[0]?.clientMessageId ? { eventKey: `user:${r.session.turns[0].clientMessageId}` } : {}) } }),
      atBottom: true, reading: { atBottom: true, top: 0 }, tab: "chat"
    });
    const active = rtNewRouteVisible() && ui.rt.launch === launch;
    const away = active && rtPageAway();
    if (!away) ui.rt.launch = null;
    if (launch.draft?.trim()) { ui.rt.drafts[id] = launch.draft; rtSaveImageDraft(id, launch.draft); }
    rtClearImageDraft("new"); ui.rt.confirm = null; ui.rt.form = null; ui.rt.draftsByRuntime = {}; if (active) ui.rt.busy = "";
    if (away) {
      // 已经切到其他应用：把「创建中」就地换成「已创建」，不把用户从离开时的页面带走。
      launch.phase = "done"; launch.createdId = id; ui.rt.launch = launch;
      renderMain();
    }
    announce(r.replayed ? _t("这个请求已经提交过，打开原会话") : deferredFirstTurn ? _t("已创建：首条消息将在部署完成后发送") : _t("已发送：正在创建会话"));
    if (active && !away) { if (typeof rtPrepareDetailOrigin === "function") rtPrepareDetailOrigin(id, launch.origin || null); rtEnterCreated(`#/rt/${id}`); }
    return;
  } catch (e) {
    ui.rt.confirm = c;
    ui.rt.formError = e.status >= 500 || !e.status ? _t("结果未知：{message}。再点一次会用同一个请求键核对，不会重复创建。", { message: e.message }) : e.message;
    launch.error = ui.rt.formError; launch.unknown = e.status >= 500 || !e.status;
    launch.recommendationChanged = e.status === 409 && !!c.recommendationRef && /推荐版本已变化|推荐正在更新、已过期或需要先决策|来源已变化，请重新生成推荐/.test(e.message);
    if (launch.recommendationChanged) launch.error = _t("原推荐已变化，尚未创建会话。可按当前输入内容创建独立会话，或返回待办查看最新推荐。");
    if (e.status && e.status < 500) { delete rtImageDraft("new").pending; rtSaveImageDraft("new"); }
    if (e.status === 409 && /重新检查过/.test(e.message)) { ui.rt.confirm = null; launch.request = null; await rtLoadProfiles(); }
  }
  if (rtNewRouteVisible() && ui.rt.launch === launch) { ui.rt.busy = ""; renderMain(); }
}

function rtConfirmView(c) {
  const p = c.profile;
  const create = () => rtCreateSession(c);
  return h("div", { class: "rt-form-page" },
    h("h1", {}, _t("确认创建")), rtAttachmentHistory(rtImageDraft("new").images.filter(i => i.state === "ready")),
    h("div", { class: "rt-banner warn", role: "note" }, _t("使用 {v1} 的 {label} 模式运行，尚未启用完整 pi-agent 合约门禁。", { v1: RT_KIND[c.runtimeKind], label: c.preview.permissions.label })),
    h("dl", { class: "kv rt-confirm" },
      h("dt", {}, _t("运行时")), h("dd", {}, `${RT_KIND[c.runtimeKind]} ${p.binaryVersion || ""}${p.sdkVersion ? `（Agent SDK ${p.sdkVersion}）` : ""}`),
      h("dt", {}, _t("宿主机")), h("dd", {}, _t("{hostLabel}（运行目录、凭据与 transcript 都在这台机器上）", { hostLabel: p.hostLabel })),
      h("dt", {}, _t("账号")), h("dd", {}, p.identity ? `${typeof rtIdentitySummary === "function" ? rtIdentitySummary(p.identity) : p.identity.summary} · ${p.identity.authMode}` : _t("未知")),
      h("dt", {}, _t("工作目录")), h("dd", { class: "mono" }, c.workspace),
      h("dt", {}, _t("改动位置")), h("dd", {}, c.worktree ? _t("独立 worktree：从仓库的 main 切出，分支 pi/<会话>；改完可在会话页「提交并在空闲时部署」") : _t("直接在工作目录里改")),
      h("dt", {}, _t("模型")), h("dd", {}, c.model || _t("runtime 默认")),
      h("dt", {}, _t("推理强度")), h("dd", {}, c.effort || rtDefaultEffortLabel(rtModelOption(p, c.model))),
      h("dt", {}, _t("执行模式")), h("dd", {}, _t("runtime-native（本轮完成不等于合约验收）")),
      h("dt", {}, _t("权限")), h("dd", {}, h("strong", {}, c.preview.permissions.label), h("div", { class: "muted small" }, c.preview.permissions.detail)),
      h("dt", {}, _t("生效配置")), h("dd", {}, h("ul", { class: "small" }, c.preview.lines.map((l) => h("li", {}, l)))),
      h("dt", {}, _t("首条消息")), h("dd", {}, h("pre", { class: "rt-code" }, h("code", {}, c.prompt)))),
    ui.rt.formError ? h("p", { class: "field-error", role: "alert" }, ui.rt.formError) : null,
    h("div", { class: "rt-actions" },
      h("button", { type: "button", class: "btn", disabled: ui.rt.busy === "create", onclick: () => { ui.rt.confirm = null; renderMain(); } }, _t("返回修改")),
      h("button", { type: "button", class: "btn primary", disabled: ui.rt.busy === "create", onclick: create }, ui.rt.busy === "create" ? _t("提交中…") : _t("创建并运行"))));
}
globalThis.piRouteModules?.register("rt-new", { render: () => renderRtNewWorkbench() });
