"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
/* Navigation preferences never change routes or feature eligibility. */
/* 临时诊断（设置点不动时定位用）：只在点击菜单/设置相关路径时上报一条 op_failure 事件，
   extra.phase 说明走到了哪一步。诊断定位完成后删掉这一段与所有 navDiag 调用。 */
function navDiag(phase, extra) {
  try {
    const bytes = new Uint8Array(10);
    window.crypto?.getRandomValues?.(bytes);
    const id = [...bytes].map(n => n.toString(36)).join("").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 22) || String(Date.now());
    const events = [{ schema: "client-event@1", event_id: id, occurred_at: new Date().toISOString(),
      event_name: "op_failure", telemetry_session_id: "navtapdiagnostic01", page_instance_id: "navtapdiagnostic01",
      component_id: "app", route_template: location.hash || "#/", result: "failure", error_type: "unknown", reason: "nav-tap",
      extra: { phase, ...extra } }];
    fetch("/api/client-events", { method: "POST", keepalive: true, cache: "no-store", credentials: "same-origin",
      headers: { "content-type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify({ events }) }).catch(() => {});
  } catch { /* 诊断本身出错不影响使用 */ }
}
window.piNavDiag = navDiag;
function initNavSettings() {
  const nav = document.querySelector('.tabs'), more = document.getElementById('nav-more'), moreBtn = document.getElementById('nav-more-btn');
  if (!nav || !more || nav.dataset.customized) { navDiag('nav-init-skip', { tabs: !!nav, more: !!more, customized: nav?.dataset.customized || '' }); return; }
  nav.dataset.customized = 'true';
  navDiag('nav-init', { tabs: true, more: true });
  const key = 'pi-agent:nav:v1';
  const serverPath = '/api/navigation';
  const pendingKey = 'pi-agent:nav:v1:pending';
  const phone = window.matchMedia('(max-width: 760px)');
  const isPhone = () => phone.matches || document.body.classList.contains('rt-phone-list') || document.body.classList.contains('primary-phone');
  // 已下线（data-offline）的项不参与导航设置，始终隐藏
  // 会话（会话区）、产物（产物区固定最后一项）不参与置顶；其余带 data-app 的是「产物里的应用」，置顶 = position 'main'。
  const topbar = nav.parentElement;
  const entries = [...topbar.querySelectorAll('.tab[data-view]:not([data-offline])')].map(el => ({ id: el.dataset.view, el, app: el.hasAttribute('data-app'), desc: el.title, name: el.querySelector('.tab-label').textContent, position: el.parentElement === more ? 'more' : 'main', available: !el.hidden }));
  // 最近激活的「未置顶应用」临时出现在产物区末尾，只记在本机；再打开另一个未置顶应用时被替换。
  // recent = { kind: 'app', id } 或 { kind: 'game', id, category, name, emoji }
  const recentKey = 'pi-agent:nav:recent2';
  let recent = null;
  try { recent = JSON.parse(localStorage.getItem(recentKey)); } catch { /* 本机存储不可用就不记 */ }
  if (recent?.kind === 'game' && recent.id === 'position-guard') recent = { kind: 'app', id: 'position-guard' };
  if (recent?.kind === 'app' ? !entries.some(e => e.app && e.id === recent.id) : recent?.kind !== 'game' || typeof recent.id !== 'string') recent = null;
  const saveRecent = () => { try { localStorage.setItem(recentKey, JSON.stringify(recent)); } catch { /* 同上 */ } };
  // 从产物里置顶的应用（小游戏等）：{ id, category, name, emoji }，跟内置应用的置顶一起存在服务端导航配置里。
  const cleanPinned = list => (Array.isArray(list) ? list : []).filter((p, i, all) => p && p.id !== 'position-guard' && typeof p.id === 'string' && /^[a-z][a-z0-9-]*$/.test(p.category || '') && typeof p.name === 'string' && p.name && all.findIndex(q => q?.id === p.id) === i).slice(0, 12).map(p => ({ id: p.id, category: p.category, name: p.name, emoji: typeof p.emoji === 'string' ? p.emoji : '' }));
  let pinnedGames = [];
  const changeListeners = new Set();
  const notifyChange = () => changeListeners.forEach(fn => { try { fn(); } catch { /* 监听方出错不影响导航 */ } });
  const defaults = () => entries.map(e => ({ id: e.id, label: '', position: e.position }));
  const normalize = raw => {
    if (!raw || raw.version !== 1 || !Array.isArray(raw.items)) return defaults();
    const seen = new Set(), items = [];
    for (const value of raw.items) {
      const e = entries.find(e => e.id === value?.id);
      if (!e || seen.has(e.id)) continue;
      seen.add(e.id);
      const label = typeof value.label === 'string' ? value.label.trim() : '';
      items.push({ id:e.id, label: !/[\r\n]/.test(label) && [...label].length <= 12 ? label : '', position:['main','more','hidden'].includes(value.position) ? value.position : e.position });
    }
    const result = [...items, ...defaults().filter(e => !seen.has(e.id))];
    // 旧版产物置顶迁为应用置顶，避免升级后消失或出现两个相同图标。
    if (!seen.has('position-guard') && Array.isArray(raw.pinned) && raw.pinned.some(p => p?.id === 'position-guard')) {
      const holding = result.find(e => e.id === 'position-guard');
      if (holding) holding.position = 'main';
    }
    return result;
  };
  // 手机一级页的导航固定在底部标签栏，最右「更多」收其余入口与设置（不再有顶栏导航模式）。
  let saved;
  // 本机缓存只负责首帧和离线；真正的账号级配置在服务端 /api/navigation。
  const readCache = () => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
  const writeCache = raw => { try { localStorage.setItem(key, JSON.stringify(raw)); return true; } catch { return false; } };
  const readPending = () => { try { return localStorage.getItem(pendingKey) === '1'; } catch { return false; } };
  const writePending = on => { try { if (on) localStorage.setItem(pendingKey, '1'); else localStorage.removeItem(pendingKey); } catch { /* 缓存不可用时仍可尝试服务端 */ } };
  const cached = readCache();
  saved = cached ? normalize(cached) : defaults();
  pinnedGames = cleanPinned(cached?.pinned);
  let pending = readPending();
  let serverRevision = 0, serverUpdatedAt = null, serverLoading = null, clientSaving = 0, localEpoch = 0;
  const localDocument = () => ({ version: 1, items: saved, pinned: pinnedGames });
  const hiddenBox = h('div', {hidden:true, 'aria-hidden':'true'}); nav.append(hiddenBox);
  // 手机底栏：最近打开的那一个应用单独放在最左，跟右边的置顶组用一条竖线隔开（宽屏竖栏 / 顶栏仍排在产物区末尾）。
  const recentSplit = h('span', {class:'nav-recent-split', hidden:true, 'aria-hidden':'true'});
  nav.insertBefore(recentSplit, moreBtn);
  const bottomBar = h('div', {class:'phone-bottom-nav', id:'phone-bottom-nav', hidden:true});
  document.body.append(bottomBar);
  const isBottom = () => isPhone() && document.body.classList.contains('nav-bottom');
  // 手机端已隐藏底部导航栏：#nav-more（夜间 / 设置 / 连接状态）始终直接挂在 body 上浮出，避免被隐藏底栏吞掉。
  const menuFloats = bottom => !!bottom;
  let lastBottom = null;
  // 底部模式把导航本体搬进底栏（不带 pi logo）；其他模式放回顶栏原位，按钮与事件都是同一份。
  const placeChrome = bottom => {
    const floating = menuFloats(bottom);
    if (bottom && nav.parentElement !== bottomBar) bottomBar.append(nav);
    if (!bottom && nav.parentElement !== topbar) topbar.querySelector('.zone-sessions')?.after(nav);
    if (floating) {
      if (more.parentElement !== document.body) document.body.append(more);
      more.classList.add('nav-more-floating');
    } else {
      more.classList.remove('nav-more-floating');
      if (bottom && more.parentElement !== bottomBar) bottomBar.append(more);
      if (!bottom && more.parentElement !== nav) nav.append(more);
    }
    // 切换布局时「更多」一律先收起（用 lastBottom 判断真实切换，不能拿已固定隐藏的 bottomBar.hidden 比）。
    if (lastBottom !== null && bottom !== lastBottom) more.hidden = true;
    lastBottom = bottom;
    // 手机上不展示底部导航栏，直接隐藏
    bottomBar.hidden = true;
  };
  // 底栏「选中气泡」：一颗独立的玻璃气泡，切换标签时滑到新位置。这里只量出当前选中项的位置写成 CSS 变量，
  // 动画写在样式里（第一次定位不做动画，之后才加 ind-ready）。选中项靠 .active 类标记，换页时 app.js 会改它。
  const syncIndicator = () => {
    if (bottomBar.hidden) return;
    // 「更多」展开时，选中气泡滑到「更多」上；收起后回到当前页的标签
    const active = [...nav.children].find(el => el.classList.contains('active') && !el.hidden && el.matches('.tab, .tab-more'));
    if (!active) { bottomBar.style.setProperty('--ind-o', '0'); return; }
    const n = nav.getBoundingClientRect(), a = active.getBoundingClientRect();
    if (!a.width) return;
    bottomBar.style.setProperty('--ind-x', `${Math.round(a.left - n.left)}px`);
    bottomBar.style.setProperty('--ind-w', `${Math.round(a.width)}px`);
    bottomBar.style.setProperty('--ind-o', '1');
    if (!bottomBar.classList.contains('ind-ready')) requestAnimationFrame(() => requestAnimationFrame(() => bottomBar.classList.add('ind-ready')));
  };
  new MutationObserver(syncIndicator).observe(nav, { attributes: true, attributeFilter: ['class', 'hidden'], childList: true, subtree: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(syncIndicator).observe(nav);
  window.addEventListener('resize', syncIndicator);
  // 左右滑切换应用（app-swipe.js）拖动中改写气泡位置，取消 / 结束后用它让气泡回到当前选中项。
  window.navSyncIndicator = syncIndicator;

  /* 底栏随滚动收放：一级页开始向下滚（进入浏览）就收起，向上滚立刻回来。
     会话列表（智力球那一层）不参与——底栏在那里是「来源 / 上推回产物区」的指示，收走会丢掉引导。
     收起时 body 仍按 --bottomnav-h 预留，内容不跳；滚回顶部、换页、键盘弹起都会复位。 */
  const SCROLL_HIDE_MIN = 10;   // 累积位移超过它才切换，手指抖动不算
  const SCROLL_KEEP_TOP = 24;   // 页面顶部这一段始终显示
  let navScrollHidden = false, navScrollLast = null, navScrollAccum = 0, navScrollFrame = 0, navScrollBox = null;
  // 一级页有的靠文档滚（产物 / 待办 / 资源），有的靠 .main 自己滚：哪个容器在动就跟哪个
  const navScrollDoc = () => document.scrollingElement || document.documentElement;
  // 键盘弹起时页面会跟着滚，这时不该把底栏收走（输入区的操作还要能看见）
  const navScrollTyping = () => { const el = document.activeElement; return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)); };
  // 会话列表是「下一层」，浮层打开时页面滚的是浮层自己，两种都不收。
  const navScrollBlocked = () => !isBottom() || bottomBar.hidden || navScrollTyping() ||
    document.body.classList.contains('rt-phone-list') || document.body.classList.contains('settings-mode') ||
    !!document.querySelector('dialog[open], #nav-more:not([hidden]), .rt-auth-overlay, .rt-lightbox, .image-zoom');
  function navScrollReset() {
    navScrollLast = null; navScrollAccum = 0;
    if (!navScrollHidden) return;
    navScrollHidden = false;
    document.body.classList.remove('nav-scroll-hidden');
    bottomBar.removeAttribute('inert');
    syncIndicator();
  }
  function navScrollHide(next) {
    if (next === navScrollHidden || (next && navScrollBlocked())) return;
    navScrollHidden = next;
    document.body.classList.toggle('nav-scroll-hidden', next);
    // 收起后不再能被点到 / 聚焦；回来时恢复（旧内核不认 inert 时只是少一层限制，样式照样收起）。
    if (next) bottomBar.setAttribute('inert', ''); else bottomBar.removeAttribute('inert');
  }
  function navScrollCheck(event) {
    if (navScrollFrame) return;
    const target = event?.target;
    // 文档滚动时事件 target 是 document；元素自己滚时是那个元素。
    const box = target && target.nodeType === 1 ? target : navScrollDoc();
    navScrollFrame = requestAnimationFrame(() => {
      navScrollFrame = 0;
      const at = Math.max(0, Math.round(box.scrollTop || 0));
      // 换了一个滚动容器（或刚复位）：从现在这个位置重新算方向
      if (box !== navScrollBox || navScrollLast === null) { navScrollBox = box; navScrollLast = at; navScrollAccum = 0; return; }
      const delta = at - navScrollLast;
      navScrollLast = at;
      if (!delta) return;
      // 页面顶部这一段始终显示；一往上滑就回来（包括在列表底部往上滑）。
      if (navScrollBlocked() || at <= SCROLL_KEEP_TOP) { navScrollReset(); return; }
      navScrollAccum = Math.sign(delta) === Math.sign(navScrollAccum) ? navScrollAccum + delta : delta;
      if (navScrollAccum >= SCROLL_HIDE_MIN) navScrollHide(true);
      else if (navScrollAccum <= -SCROLL_HIDE_MIN) navScrollHide(false);
    });
  }
  window.navScrollReset = navScrollReset;
  // 捕获阶段监听：滚动事件不冒泡，但元素的 scroll 在 window 的捕获阶段能收到
  window.addEventListener('scroll', navScrollCheck, { passive: true, capture: true });
  window.addEventListener('hashchange', () => navScrollReset());
  const gameTabs = new Map();
  const gameTab = g => {
    let el = gameTabs.get(g.id);
    if (!el) {
      el = h('button', { type: 'button', class: 'tab', 'data-game': g.id, onclick: () => { location.hash = `#/artifacts/${el.dataset.category}/${g.id}`; } },
        h('span', { class: 'tab-icon tab-emoji', 'aria-hidden': 'true' }, h('span', { class: 'tab-emoji-char' })), h('span', { class: 'tab-label' }));
      // 小游戏自己的图标直接上屏；没有或加载失败时退回 emoji
      const box = el.querySelector('.tab-emoji'), art = h('img', { src: `/games/${encodeURIComponent(g.id)}/icon.svg`, alt: '', draggable: 'false' });
      art.addEventListener('load', () => box.classList.add('has-art'));
      art.addEventListener('error', () => art.remove());
      box.append(art);
      gameTabs.set(g.id, el);
    }
    el.dataset.category = g.category;
    el.querySelector('.tab-emoji-char').textContent = g.emoji || '▣';
    { const name = _t(g.name); el.querySelector('.tab-label').textContent = name; el.title = name; el.setAttribute('aria-label', name); } // 小游戏名可能是本机记下的中文原名：显示时翻译
    return el;
  };
  // 打开了某个置顶 / 最近的小游戏时，亮它而不是「产物」。
  const syncActive = () => {
    const open = typeof ui !== 'undefined' && ui.view === 'artifacts' ? ui.artifactGame?.id : null;
    const hit = open && gameTabs.has(open);
    for (const [id, el] of gameTabs) el.classList.toggle('active', id === open);
    if (hit) nav.querySelector('.tab[data-view="artifacts"]')?.classList.remove('active');
  };
  window.navSyncActive = () => { syncActive(); if (overflowing) apply(); if (typeof syncNavMore === 'function') syncNavMore(); };
  let overflowing = false;
  const apply = () => {
    const bottom = isBottom();
    placeChrome(bottom);
    // 不是一级页（会话详情 / 二级页）时底栏本来就不在，收起状态一并清掉，回一级页时是展开的。
    if (!bottom) navScrollReset();
    // 宽屏时菜单入口可能尚未挂入 DOM；重新展示时读取当前连接状态。
    connection.querySelector('.nav-connection-status').textContent = conn?.querySelector('.conn-text')?.textContent || _t('连接中…');
    const pinned = id => saved.find(x => x.id === id)?.position === 'main';
    // PC：待办已在会话列表快捷栏（日程 / 待办 / 笔记，打开会话页工作台），Dock 不再重复放这一格；
    // 快捷栏在设置里被关掉时没有别的入口，照常显示。手机不受影响。
    const deskOwnsNotes = !isPhone() && window.piNavMode?.quickNavVisible?.() === true;
    const shown = [];
    for (const item of saved) {
      const e = entries.find(e => e.id === item.id), name = _t(item.label || e.name); // 名字可能是读骨架时的中文原文或服务端存的中文默认名：显示时再翻译，用户自定义的名字查不到词条原样显示
      e.el.querySelector('.tab-label').textContent = name; e.el.title = name; e.el.setAttribute('aria-label',name);
      e.el.toggleAttribute('data-recent', false);
      // 会话在会话区，不进产物区；产物固定在产物区最后一位；应用 = 置顶的 + 最近激活的 1 个未置顶的。
      // 手机上隐藏底栏，会话列表与产物区由 session-drawer.js 的下拉 / 上滑切换。
      if (item.id === 'rt') { e.el.hidden = false; e.el.toggleAttribute('data-drawer', bottom); continue; }
      const isRecent = bottom && e.app && !pinned(item.id) && item.position !== 'hidden' && recent?.kind === 'app' && item.id === recent.id;
      const show = e.available && !(item.id === 'notes' && deskOwnsNotes) && (item.id === 'artifacts' || (e.app && (pinned(item.id) || isRecent)));
      e.el.hidden = !show;
      e.el.toggleAttribute('data-recent', isRecent);
      if (show) shown.push(e.el); else hiddenBox.append(e.el);
    }
    // 「最近打开的 1 个未置顶项」只在手机底栏里临时出现；PC 竖栏 / 顶栏不放，它的「最近」在会话列表底部。
    // 产物区顺序：手机底栏是 置顶的内置应用 → 置顶的小游戏等 → 最近激活的 1 个（未置顶）→ 产物（固定最后一项）；
    // 宽屏竖栏 / 顶栏仍按 产物 → 应用 → 小游戏 → 最近，只改手机底栏。
    const rank = el => bottom
      ? (el.dataset.view === 'artifacts' ? 3 : el.hasAttribute('data-recent') ? -1 : el.hasAttribute('data-game') ? 1 : 0)
      : (el.dataset.view === 'artifacts' ? 0 : el.hasAttribute('data-recent') ? 3 : el.hasAttribute('data-game') ? 2 : 1);
    const wanted = new Set(pinnedGames.map(g => g.id));
    const recentGame = bottom && recent?.kind === 'game' && !wanted.has(recent.id) ? recent : null;
    for (const [id, el] of gameTabs) if (!wanted.has(id) && id !== recentGame?.id) { el.remove(); gameTabs.delete(id); }
    for (const g of pinnedGames) { const el = gameTab(g); el.hidden = false; el.toggleAttribute('data-recent', false); shown.push(el); }
    if (recentGame) { const el = gameTab(recentGame); el.hidden = false; el.toggleAttribute('data-recent', true); shown.push(el); }
    shown.sort((x, y) => rank(x) - rank(y));
    for (const el of shown) nav.insertBefore(el, moreBtn);
    // 竖线跟着「最近」那一格走：没有最近项就没有这条线（宽屏不带）。
    const recentEl = bottom ? shown.find(el => el.hasAttribute('data-recent')) : null;
    recentSplit.hidden = !recentEl;
    if (recentEl && recentEl.nextSibling !== recentSplit) nav.insertBefore(recentSplit, recentEl.nextSibling);
    syncActive();
    const theme = document.querySelector('.theme-toggle');
    if (bottom) {
      // 底部：直接展示的入口排成标签栏，最右是「全部产物」；放不下的从「全部产物」进，夜间 / 设置 / 连接状态收在会话页头部的菜单里。
      connection.hidden = false;
      more.append(...(theme ? [theme] : []), settings, connection);
      // 底栏没有「更多」：想看全部去「全部产物」；状态区（夜间 / 设置 / 连接）在会话页头部的按钮里，菜单还是同一份。
      moreBtn.hidden = true;
      const style = getComputedStyle(bottomBar);
      const budget = bottomBar.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
        - (recentSplit.hidden ? 0 : recentSplit.getBoundingClientRect().width);
      const direct = [...nav.querySelectorAll(':scope > .tab:not([hidden]):not([data-offline])')];
      // 底栏 = 产物区：最近打开的那一个在最左（竖线左边）→ 置顶应用按顺序 → 全部产物固定在最后一格（最右）；
      // 放不下的不显示（从「全部产物」进）。
      // 底栏图标最多 5 个（含「最近」与「全部产物」）：多出来的从「全部产物」进。
      // 「全部产物」是所有产物的唯一出口，任何宽度都要在；当前所在的应用也一定在底栏上：放不下时顶掉别的项。
      const slots = Math.min(BOTTOM_TAB_MAX, Math.max(2, Math.floor(budget / (recentEl ? 48 : BOTTOM_TAB_MIN))));
      // 先把两个必保项占住名额（「全部产物」与当前所在的应用），再按顺序补满剩下的格子。
      // 旧写法是切片后再替换，两个必保项同时不在切片里时后一个会把前一个顶掉（「全部产物」被挤没）。
      const musts = [direct.find(el => el.dataset.view === 'artifacts'), direct.find(el => el.classList.contains('active'))].filter(Boolean);
      const keep = new Set(musts);
      for (const el of direct) { if (keep.size >= slots) break; keep.add(el); }
      const kept = direct.filter(el => keep.has(el));
      overflowing = kept.length < direct.length;
      for (const el of direct) if (!keep.has(el)) { el.hidden = true; hiddenBox.append(el); }
      if (typeof syncNavMore === 'function') syncNavMore();
      return;
    }
    if (isPhone()) {
      connection.hidden = false;
      if (theme) more.append(theme);
      if (document.body.classList.contains('primary-phone')) nav.append(settings, connection);
      else more.append(settings, connection);
      moreBtn.hidden = false;
      const bar = nav.parentElement, style = getComputedStyle(bar);
      const gap = parseFloat(getComputedStyle(nav).gap) || 0;
      const budget = bar.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
        - (bar.querySelector('.brand')?.getBoundingClientRect().width || 0) - conn.getBoundingClientRect().width - 2 * (parseFloat(style.gap) || 0);
      const direct = [...nav.querySelectorAll(':scope > .tab:not([hidden]):not([data-offline])')];
      const conversation = direct.find(el => el.dataset.view === 'rt');
      let used = moreBtn.getBoundingClientRect().width + (conversation ? conversation.getBoundingClientRect().width + gap : 0);
      const overflow = new Set();
      const vertical = document.body.classList.contains('rt-phone-list') || document.body.classList.contains('primary-phone');
      for (const el of direct) {
        if (vertical || el === conversation) continue;
        const width = el.getBoundingClientRect().width + gap;
        if (used + width <= budget) used += width;
        else overflow.add(el.dataset.view);
      }
      // 溢出项与配置中的更多项一起按配置顺序排列。
      for (const item of saved) {
        const e = entries.find(e => e.id === item.id);
        if (overflow.has(item.id) || (item.position === 'more' && item.id !== 'rt')) more.insertBefore(e.el, theme || (settings.parentElement === more ? settings : null));
      }
    } else if (conn) {
      connection.hidden = true;
      conn.before(settings);
      if (theme) settings.before(theme);
    }
    // 电脑上产物区没有「更多」：不置顶的应用从产物页进入。
    moreBtn.hidden = !isPhone();
    if (moreBtn.hidden) more.hidden = true;
    if (typeof syncNavMore === 'function') syncNavMore();
  };
  // 服务端配置应用：先落到本机缓存，再按同一套 apply() 排布，保证多端看到同一份顺序 / 位置 / 名称。
  const applyServer = payload => {
    if (!payload || payload.version !== 1 || !Array.isArray(payload.items)) return false;
    saved = normalize(payload);
    if (Array.isArray(payload.pinned)) pinnedGames = cleanPinned(payload.pinned);
    writeCache(localDocument());
    if (typeof rtSyncChrome === 'function') rtSyncChrome();
    apply();
    notifyChange();
    return true;
  };
  const readServer = async () => {
    const res = await fetch(serverPath, { headers: { accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
    if (!res?.ok) throw new Error(`HTTP ${res?.status ?? 'fetch'}`);
    return await res.json();
  };
  const writeServer = async doc => {
    const res = await fetch(serverPath, { method: 'PUT', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(doc), credentials: 'same-origin', cache: 'no-store' });
    if (!res?.ok) throw new Error(`HTTP ${res?.status ?? 'fetch'}`);
    const body = await res.json();
    if (!body || body.version !== 1) throw new Error(_t('服务端返回的导航配置格式不对'));
    serverRevision = Number(body.revision) || 0; serverUpdatedAt = body.updatedAt ?? null;
    pending = false; writePending(false);
    return body;
  };
  // 读取服务端：本机有未同步的保存时先补传；服务端还没配置过时把本机旧偏好迁移上去。
  const syncWithServer = () => {
    if (serverLoading) return serverLoading;
    // 本端正在写服务端：不要用旧响应盖掉刚保存的排布；写完会由自己的 SSE 事件再核对。
    if (clientSaving > 0) return null;
    const epoch = localEpoch;
    serverLoading = (async () => {
      try {
        if (pending) { await writeServer(localDocument()); return; }
        const body = await readServer();
        if (!body || body.version !== 1 || !Array.isArray(body.items)) return;
        // 读取期间本端又保存过（或正在保存）：这份响应可能早于本机配置，不能用它覆盖。
        if (epoch !== localEpoch || clientSaving > 0 || pending) return;
        const nextRevision = Number(body.revision) || 0, nextUpdated = body.updatedAt ?? null;
        if (body.items.length === 0 && !nextUpdated) {
          const local = readCache();
          if (local && local.version === 1 && Array.isArray(local.items) && local.items.length) {
            pending = true; writePending(true);
            await writeServer(localDocument());
          }
          return;
        }
        if (nextRevision === serverRevision && nextUpdated === serverUpdatedAt) return;
        serverRevision = nextRevision; serverUpdatedAt = nextUpdated;
        applyServer(body);
      } catch { /* 断网 / 接口暂不可用：继续用本机缓存，online 或 SSE 会再试 */ }
    })().finally(() => { serverLoading = null; });
    return serverLoading;
  };
  const BOTTOM_TAB_MIN = 56;
  const BOTTOM_TAB_MAX = 5;   // 手机底栏最多 5 个图标（最近项与「全部产物」各算一个）
  // 「位置」设置页已经删掉：导航里的名称、顺序、隐藏都在产物页卡片的菜单里改（长按卡片，电脑上右键）。
  // 这里只留读写接口（window.piNav），产物页和回归测试都走这一份。

  // 与其它导航项同款：线条图标（22px）＋下方短名；齿轮占满画布，缩到 80% 与其它图标的留白一致（线宽相应加粗）
  const gear = document.createElement('template');
  gear.innerHTML = '<svg class="tab-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g transform="translate(2.4 2.4) scale(.8)" stroke-width="2.25"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></g></svg>';
  const settings = h('button', {type:'button',class:'tab-more nav-settings-button',title:_t('全局设置：本设备能力、导航、版本与故障上报'),'aria-label':_t('设置'),onclick:ev => { navDiag('nav-settings-click', {target: ev?.target?.className || '', menuHidden: !!more.hidden}); openSettings(); }}, gear.content.firstChild, h('span',{class:'tab-label'},_t('设置')));
  // runtime 有新稳定版（设置 → 运行时更新）：和「能力未开启」共用设置按钮上的红点；半小时内不重复读，读失败（未登录等）当作没有
  let runtimeUpdateCount = 0, runtimeUpdateAt = 0, runtimeUpdateBusy = false;
  const syncRuntimeUpdateAlert = async () => {
    if (runtimeUpdateBusy || Date.now() - runtimeUpdateAt < 30 * 60_000) return;
    runtimeUpdateBusy = true;
    try {
      const r = await fetch('/api/runtime-updates/summary', { credentials: 'same-origin', headers: { accept: 'application/json' } });
      runtimeUpdateCount = r.ok ? Number((await r.json()).alertCount) || 0 : 0;
      runtimeUpdateAt = Date.now();
    } catch { /* 离线：保持原状，下次再读 */ }
    runtimeUpdateBusy = false;
    syncCapabilityAlert();
  };
  const syncCapabilityAlert = () => {
    const missing = (window.sessionNotifications?.supported?.() && !window.sessionNotifications.enabled())
      || (window.piClipboardImages?.supported?.() && !window.piClipboardImages.enabled())
      || (window.piRecentPhotos?.supported?.() && !window.piRecentPhotos.enabled());
    const hasAlert = !!missing || runtimeUpdateCount > 0;
    const alertTitle = missing ? _t('全局设置：本设备有能力尚未开启') : runtimeUpdateCount > 0 ? _t('全局设置：有 runtime 出了新的稳定版') : _t('全局设置：本设备能力、导航、版本与故障上报');
    const alertDesc = missing ? _t('本设备有能力尚未开启') : runtimeUpdateCount > 0 ? _t('有运行时可更新') : '';
    settings.classList.toggle('has-capability-alert', hasAlert);
    settings.title = alertTitle;
    // 桌面端设置入口在会话列表头部右侧（rt-settings-link），红点与原因提示同步（保持 aria-label="设置" 不变）
    document.querySelectorAll('.rt-settings-link').forEach(el => {
      el.classList.toggle('has-capability-alert', hasAlert);
      el.title = alertTitle;
      if (alertDesc) el.setAttribute('aria-description', alertDesc);
      else el.removeAttribute('aria-description');
    });
  };
  window.addEventListener('pi-capabilities-change', syncCapabilityAlert);
  window.addEventListener('load', syncCapabilityAlert);
  window.addEventListener('focus', () => { syncCapabilityAlert(); void syncRuntimeUpdateAlert(); });
  syncCapabilityAlert();
  setTimeout(() => { void syncRuntimeUpdateAlert(); }, 3000);
  // 设置页里忽略 / 重新检测之后立刻刷新红点
  window.addEventListener('pi-runtime-updates-change', () => { runtimeUpdateAt = 0; void syncRuntimeUpdateAlert(); });
  const connection = h('button', {type:'button', class:'tab-more nav-connection-button', 'aria-label':_t('连接状态'), popovertarget:'conn-detail', 'aria-controls':'conn-detail', 'aria-expanded':'false', onclick:()=>{ if (typeof rtSetNavOpen === 'function') rtSetNavOpen(false); }}, h('span',{class:'nav-connection-icon','aria-hidden':'true'},'●'), h('span',{class:'nav-connection-copy'},h('span',{class:'tab-label'},_t('连接状态')),h('span',{class:'nav-connection-sub'},h('span',{class:'nav-connection-status'},document.querySelector('#conn .conn-text')?.textContent || _t('连接中…')),h('span',{class:'nav-connection-net',hidden:true})),h('span',{class:'nav-connection-host','data-pending':'1','aria-hidden':'true'})), h('span',{class:'nav-connection-chevron','aria-hidden':'true'},'›'));
  document.getElementById('conn-detail')?.addEventListener('beforetoggle', event => connection.setAttribute('aria-expanded', String(event.newState === 'open')));
  // Android 壳报告的网络（局域网直连 / 公网隧道）：不点开就能在这一行看到。事件与读取两条路都接，不依赖脚本加载顺序。
  // Mac Mini 资源占比的缩略行：这一行在屏幕上可见时才刷新（host-stats.js 负责轮询与绘制）。
  window.piHostStats?.attachCompact?.(connection.querySelector('.nav-connection-host'), connection);
  const netLabel = connection.querySelector('.nav-connection-net');
  const showNet = badge => {
    netLabel.hidden = !badge; netLabel.textContent = badge?.text || ''; netLabel.dataset.mode = badge?.mode || '';
    connection.setAttribute('aria-label', badge ? _t("连接状态，{text}", { text: badge.text }) : _t('连接状态'));
  };
  window.addEventListener('pi-network-change', event => showNet(event.detail));
  showNet(window.piAndroidShell?.badge?.() ?? null);
  // 设置放在竖栏底部（实时连接上方）；顶栏（手机）里排在导航之后
  const conn = document.getElementById('conn');
  if (conn) conn.before(settings); else nav.after(settings);

  window.piOpenSettings = () => openSettings();
  /** 打开平台设置：设置按钮只负责进设置目录（导航设置已并进产物页卡片菜单）。 */
  function openSettings() {
    navDiag('nav-open-settings', {hash: location.hash || '', renderMain: typeof renderMain});
    more.hidden = true;
    if (location.hash === '#/settings') { if (typeof renderMain === 'function') renderMain(); return; }
    location.hash = '#/settings';
  }

  // 新建会话：会话区按钮与「双击 Ctrl」共用；流程与会话列表上的「＋ 新建会话」一致。
  const newSession = () => {
    const href = typeof rtNewModeHref === 'function' ? rtNewModeHref() : '#/rt/new';
    if (typeof rtMarkNewEntry === 'function') rtMarkNewEntry('list');
    if (typeof rtSetListOpen === 'function') rtSetListOpen(false);
    more.hidden = true;
    if (typeof ui !== 'undefined' && ui.rt?.launch?.req) { ui.rt.launch = null; if (location.hash === href && typeof renderMain === 'function') renderMain(); }
    if (location.hash !== href) location.hash = href;
    // 页面渲染好后把光标放进输入框，Ctrl Ctrl 之后直接就能打字。
    const until = Date.now() + 1500;
    const focusInput = () => {
      const box = document.querySelector('#main textarea');
      if (box && box.offsetParent) { box.focus({ preventScroll: true }); return; }
      if (Date.now() < until) setTimeout(focusInput, 80);
    };
    setTimeout(focusInput, 80);
  };
  window.piNewSession = newSession;
  // 双击 Ctrl：两次「干净」的 Ctrl 按下松开（中间没按别的键、没点鼠标）间隔 ≤ 450ms；按住不放的重复事件不算。
  let ctrlClean = false, ctrlAt = 0;
  window.addEventListener('keydown', event => {
    if (event.key === 'Control') { if (!event.repeat) ctrlClean = true; return; }
    ctrlClean = false; ctrlAt = 0;
  }, true);
  window.addEventListener('pointerdown', () => { ctrlClean = false; ctrlAt = 0; }, true);
  window.addEventListener('keyup', event => {
    if (event.key !== 'Control' || !ctrlClean) return;
    ctrlClean = false;
    const now = performance.now();
    if (ctrlAt && now - ctrlAt <= 450) { ctrlAt = 0; if (!document.querySelector('dialog[open]')) newSession(); }
    else ctrlAt = now;
  }, true);
  const setRecent = next => { recent = next; saveRecent(); apply(); };
  // 会话列表底部「最近」那一行用的访问记录：按时间倒序、最多 8 条、只记引用（应用 id / 小游戏的名字与图标），
  // 置顶与否、改名、是否还在用都在读的时候再解析。跟底栏最左那一格（只记 1 个未置顶项）是两份独立的记录。
  const visitsKey = 'pi-agent:nav:visits:v1', VISITS_MAX = 8;
  const readVisits = () => {
    try {
      const raw = JSON.parse(localStorage.getItem(visitsKey));
      if (Array.isArray(raw)) return raw.filter(v => v && (v.kind === 'app' || v.kind === 'game') && typeof v.id === 'string' && v.id).slice(0, VISITS_MAX);
    } catch { /* 读不到就当没有 */ }
    // 第一次：用产物页已经记着的应用访问顺序垫个底，升级后这一行不是空的
    try {
      const old = JSON.parse(localStorage.getItem('pi-artifact-recent:v1') || '[]');
      return (Array.isArray(old) ? old : []).filter(r => r?.kind === 'app' && entries.some(e => e.app && e.id === r.id)).slice(0, VISITS_MAX).map(r => ({ kind: 'app', id: r.id }));
    } catch { return []; }
  };
  const noteVisit = visit => {
    const list = [visit, ...readVisits().filter(v => v.kind !== visit.kind || v.id !== visit.id)].slice(0, VISITS_MAX);
    try { localStorage.setItem(visitsKey, JSON.stringify(list)); } catch { /* 存不下就只对本次生效 */ }
  };
  window.navNoteVisit = view => {
    const e = entries.find(x => x.id === view);
    if (!e?.app) return;
    noteVisit({ kind: 'app', id: view });
    if (saved.find(x => x.id === view)?.position === 'main' || (recent?.kind === 'app' && recent.id === view)) return;
    setRecent({ kind: 'app', id: view });
  };
  window.navNoteGame = item => {
    if (!item?.id || !/^[a-z][a-z0-9-]*$/.test(item.category || '')) return;
    noteVisit({ kind: 'game', id: item.id, category: item.category, name: String(item.name || item.id).slice(0, 40), emoji: item.emoji || '' });
    if (pinnedGames.some(g => g.id === item.id) || (recent?.kind === 'game' && recent.id === item.id)) return;
    setRecent({ kind: 'game', id: item.id, category: item.category, name: String(item.name || item.id).slice(0, 40), emoji: item.emoji || '' });
  };
  /** 会话列表底部「最近」：按最近访问时间倒序取未隐藏的应用 / 小游戏（不过滤置顶），最多 limit 个；每项自带打开动作。 */
  const recentVisitList = (limit = 4) => {
    const out = [];
    for (const v of readVisits()) {
      if (out.length >= limit) break;
      if (v.kind === 'app') {
        const e = entries.find(x => x.app && x.id === v.id), it = saved.find(x => x.id === v.id);
        if (!e || !e.available || !it || it.position === 'hidden') continue;
        out.push({ kind: 'app', id: v.id, name: it.label || e.name, open: () => {
          if (window.piRouter?.openMiniApp && window.piRouter.BUILTIN_MINIAPPS?.has(v.id)) window.piRouter.openMiniApp(v.id);
          else location.hash = '#/' + v.id;
        } });
      } else {
        const targetHash = '#/artifacts/' + v.category + '/' + v.id;
        out.push({ kind: 'game', id: v.id, name: v.name || v.id, open: () => {
          if (window.piRouter?.openMiniApp) window.piRouter.openMiniApp(`artifact:${v.category}/${v.id}`, { targetHash });
          else location.hash = targetHash;
        } });
      }
    }
    return out;
  };
  // 本机先生效，再写服务端；断网时标记待同步，联网后补传（和导航编辑器保存同一套）。
  const persist = () => {
    writeCache(localDocument());
    apply(); notifyChange();
    pending = false; writePending(false); localEpoch++; clientSaving++;
    void writeServer(localDocument()).catch(() => { pending = true; writePending(true); })
      .finally(() => { clientSaving = Math.max(0, clientSaving - 1); });
  };
  // 产物页用：卡片的菜单里改名、调顺序、隐藏 / 置顶；仍走同一套本机缓存 + 服务端同步。
  const appItem = id => saved.find(x => x.id === id);
  const cleanLabel = value => {
    const label = typeof value === 'string' ? value.trim() : '';
    return /[\r\n]/.test(label) || [...label].length > 12 ? null : label;
  };
  // 组内换位：只在本组（置顶 / 不置顶 / 隐藏）里动；置顶组的顺序决定手机底栏先给谁留位置。
  const moveWithin = (item, dir) => {
    const peers = saved.filter(x => x.position === item.position);
    const at = peers.indexOf(item);
    const target = peers[at + dir];
    if (!target) return false;
    const a = saved.indexOf(item), b = saved.indexOf(target);
    [saved[a], saved[b]] = [saved[b], saved[a]];
    return true;
  };
  window.piNav = {
    recentVisits: recentVisitList,
    apps: () => entries.filter(e => e.app && e.available).map(e => {
      const it = saved.find(x => x.id === e.id), position = it?.position || 'more';
      const peers = saved.filter(x => x.position === position && entries.find(entry => entry.id === x.id)?.app);
      return {
        id: e.id, name: _t(it?.label || e.name), defaultName: _t(e.name), title: e.desc ? _t(e.desc) : e.desc, // 中文默认名显示时翻译；用户改过的名字查不到词条原样显示
        icon: e.el.querySelector('svg')?.cloneNode(true) || null,
        pinned: position === 'main', hidden: position === 'hidden', position,
        order: peers.indexOf(it)
      };
    }),
    setAppPinned: (id, on) => {
      const i = saved.findIndex(x => x.id === id); if (i < 0) return false;
      const [item] = saved.splice(i, 1); item.position = on ? 'main' : 'more';
      if (on) { let last = -1; saved.forEach((x, j) => { if (x.position === 'main') last = j; }); saved.splice(last + 1, 0, item); }
      else saved.splice(i, 0, item);
      if (on && recent?.kind === 'app' && recent.id === id) { recent = null; saveRecent(); }
      persist();
      return true;
    },
    /** 隐藏 / 取消隐藏：隐藏的入口不出现在导航里，随时可以放回「不置顶」。 */
    setAppHidden: (id, on) => {
      const item = appItem(id); if (!item) return false;
      item.position = on ? 'hidden' : 'more';
      if (on && recent?.kind === 'app' && recent.id === id) { recent = null; saveRecent(); }
      persist();
      return true;
    },
    /** 改名：最多 12 个字符、不能换行；空字符串恢复默认名称。名字格式不对返回 false，不写盘。 */
    setAppLabel: (id, value) => {
      const item = appItem(id); if (!item) return false;
      const label = cleanLabel(value);
      if (label === null) return false;
      item.label = label;
      persist();
      return true;
    },
    /** 同组内上移 / 下移（dir = -1 / 1）；到边界返回 false。 */
    moveApp: (id, dir) => {
      const item = appItem(id); if (!item || !moveWithin(item, dir)) return false;
      persist();
      return true;
    },
    /** 置顶的小游戏等产物：按产物区里的顺序。 */
    games: () => pinnedGames.map((g, i) => ({ id: g.id, category: g.category, name: g.name, emoji: g.emoji, order: i })),
    gamePinned: id => pinnedGames.some(g => g.id === id),
    setGamePinned: (item, on) => {
      pinnedGames = pinnedGames.filter(g => g.id !== item.id);
      if (on) pinnedGames = cleanPinned([...pinnedGames, { id: item.id, category: item.category, name: item.name, emoji: item.emoji || '' }]);
      if (on && recent?.kind === 'game' && recent.id === item.id) { recent = null; saveRecent(); }
      persist();
      return true;
    },
    moveGame: (id, dir) => {
      const at = pinnedGames.findIndex(g => g.id === id), to = at + dir;
      if (at < 0 || to < 0 || to >= pinnedGames.length) return false;
      const [game] = pinnedGames.splice(at, 1);
      pinnedGames.splice(to, 0, game);
      persist();
      return true;
    },
    pinnedCount: () => pinnedGames.length + saved.filter(x => entries.find(e => e.id === x.id)?.app && x.position === 'main').length,
    /** 恢复默认导航：内置入口回到默认位置与默认名，产物置顶清空。 */
    resetNav: () => {
      saved = defaults(); pinnedGames = []; recent = null; saveRecent();
      persist();
      return true;
    },
    onChange: fn => { changeListeners.add(fn); return () => changeListeners.delete(fn); }
  };
  window.setNavAvailability = (id, available) => { const e=entries.find(e=>e.id===id);if(e&&e.available!==available){e.available=available;apply();} };
  const closeMore = () => {
    more.hidden = true; if (typeof syncNavMore === 'function') syncNavMore();
  };
  /* 菜单里的每一项（夜间 / 设置 / 连接状态）在 Android WebView 上会「有按下态、但什么都没打开」：
     菜单在手机上是 <fixed> 到页头下方的一层，原生 click 在这两种情况下会消失——
     ① 按下期间元素被重排，click 派发到共同祖先；② 手指微动被浏览器当成滚动（pointercancel），不再合成 click。
     两者都表现为菜单也不收起、页面也不跳。这里按「抬手即算一次点按」兜底，而且不依赖事件目标：
     坐标落在菜单矩形内的那一行就认那一个按钮（Event 命中错位也能对上），位移不到 10px 才算点按；
     等一小会儿，原生 click 真的没落到这个按钮上就补一次。 */
  let navTapPending = null, navTapTimer = 0;
  const navTapClear = () => { clearTimeout(navTapTimer); navTapTimer = 0; navTapPending = null; };
  /** 菜单里落在 (x, y) 上的那一行按钮；命中错位（拿到的 target 不在菜单里）时也按视觉位置对得上。 */
  const navMenuButtonAt = (x, y) => {
    if (more.hidden || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const menu = more.getBoundingClientRect();
    if (!menu.width || x < menu.left || x > menu.right || y < menu.top || y > menu.bottom) return null;
    for (const button of more.querySelectorAll('button')) {
      if (button.hidden || button.disabled) continue;
      const rect = button.getBoundingClientRect();
      if (rect.width && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return button;
    }
    return null;
  };
  const navTapWatch = event => {
    const target = event.target instanceof Element ? event.target.closest('button') : null;
    const button = target && more.contains(target) ? target : navMenuButtonAt(event.clientX, event.clientY);
    return button && Number.isFinite(event.clientX) && Number.isFinite(event.clientY) ? { button, x: event.clientX, y: event.clientY } : null;
  };
  /** 抬手（或触摸被接管）后挂补点；原生 click 到同一个按钮就取消。 */
  const navTapArm = pending => {
    clearTimeout(navTapTimer);
    navTapTimer = setTimeout(() => {
      const button = navTapPending?.button;
      navTapClear();
      if (button && button.isConnected && !button.disabled) { navDiag('nav-fallback-click', { cls: button.className, text: (button.textContent || '').trim().slice(0, 8) }); button.click(); }
    }, 400);
  };
  document.addEventListener('pointerdown', event => {
    navTapClear();
    if (event.pointerType === 'mouse' && event.button > 0) return;
    navTapPending = navTapWatch(event);
    if (navTapPending) navDiag('nav-menu-press', { cls: navTapPending.button.className, via: event.pointerType || '' });
  }, true);
  document.addEventListener('pointerup', event => {
    const pending = navTapPending; if (!pending) return;
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > 10) { navTapClear(); return; }
    navTapArm(pending);
  }, true);
  // 触摸被滚动 / 双击缩放接管时只剩 pointercancel，坐标也不可靠：用最后一条 touch 的坐标判位移。
  document.addEventListener('touchend', event => {
    const pending = navTapPending, touch = event.changedTouches?.[0];
    if (!pending || !touch) return;
    if (Math.hypot(touch.clientX - pending.x, touch.clientY - pending.y) > 10) { navTapClear(); return; }
    navTapArm(pending);
  }, { capture: true, passive: true });
  document.addEventListener('pointercancel', event => {
    const pending = navTapPending; if (!pending) return;
    const known = Number.isFinite(event.clientX) && Number.isFinite(event.clientY) && (event.clientX || event.clientY);
    if (known && Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > 10) { navTapClear(); return; }
    if (known) navTapArm(pending);
  }, true);
  // 原生 click 正常落到这个按钮上（目标或它的子节点、或同一行的视觉位置）就取消补点，避免一次点按执行两遍。
  document.addEventListener('click', event => {
    if (!navTapPending) return;
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (button === navTapPending.button || navMenuButtonAt(event.clientX, event.clientY) === navTapPending.button) navTapClear();
  }, true);
  more.addEventListener('click', event => { if (isPhone() && event.target.closest('button')) closeMore(); });
  document.addEventListener('click', event => { if (isPhone() && !more.contains(event.target) && !moreBtn.contains(event.target) && !event.target.closest?.('[data-nav-more-trigger]')) closeMore(); });
  /* 状态菜单贴着打开它的那颗按钮展开：顶栏在「下拉进产物」这一层多出一条快捷栏（日程 / 待办 / 笔记），
     按整条顶栏的底边定位就要再让开一整行，齿轮和菜单之间空出一块，看着像两处不相干的东西。
     这里按触发按钮（[data-nav-more-trigger]，也就是会话页头部那颗齿轮旁边）的实际位置量一次：
     落在按钮下方 MENU_GAP，右边缘对齐那一行最右的图标；下方放不下就整体上移，始终留在屏幕里。
     没有这颗按钮（底栏「更多」、宽屏竖栏）时清掉内联定位，交回样式表。 */
  const MENU_GAP = 6, MENU_EDGE = 12, MENU_EDGE_MIN = 8;
  const clearMenuPlace = () => { more.style.removeProperty('top'); more.style.removeProperty('right'); more.style.removeProperty('bottom'); more.style.removeProperty('max-height'); };
  const placeMenu = () => {
    if (more.hidden) { clearMenuPlace(); return; }
    const trigger = document.querySelector('[data-nav-more-trigger]');
    const rect = trigger?.getBoundingClientRect();
    // display:none（宽屏 / 别的页面）时宽高为 0：这一层没有触发按钮，按样式表摆
    if (!trigger || !rect.width || !rect.height) { clearMenuPlace(); return; }
    // 右边缘对齐触发按钮所在那一行最右的图标（齿轮比状态按钮更靠右）
    const row = trigger.parentElement?.getBoundingClientRect();
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    // 先按样式表算出的高度量一次（宽度不变），再决定往下放还是往上收
    const height = more.getBoundingClientRect().height;
    const top = Math.round(Math.max(MENU_EDGE, Math.min(rect.bottom + MENU_GAP, vh - MENU_EDGE - height)));
    const edgeRight = Math.max(rect.right, row?.width ? row.right : 0);
    more.style.top = `${top}px`;
    more.style.bottom = 'auto';
    more.style.right = `${Math.round(Math.max(MENU_EDGE_MIN, vw - edgeRight))}px`;
    more.style.maxHeight = `${Math.max(120, vh - top - MENU_EDGE)}px`;
  };
  // 菜单可能由好几处代码打开（页头齿轮、兜底补点、菜单按钮）：只盯 hidden 这一个属性，开合都跟着重新摆。
  new MutationObserver(placeMenu).observe(more, { attributes: true, attributeFilter: ['hidden'] });
  window.addEventListener('resize', placeMenu);
  window.addEventListener('pi-nav-mode-change', placeMenu);
  // 会话页头部的「状态」按钮：开关同一份菜单（夜间 / 设置 / 连接状态）
  window.navToggleStatus = () => {
    navDiag('nav-toggle-status', {menuHidden: !!more.hidden});
    navTapClear(); more.hidden = !more.hidden; if (typeof syncNavMore === 'function') syncNavMore();
  };
  window.navStatusIcon = () => { const icon = settings.querySelector('svg')?.cloneNode(true); icon?.classList.remove('tab-icon'); return icon || null; };
  document.addEventListener('keydown', event => {
    if (isPhone() && event.key === 'Escape' && !more.hidden) { closeMore(); moreBtn.focus(); }
  });
  phone.addEventListener('change', () => { closeMore(); apply(); });
  // 快捷栏开关决定 PC Dock 里要不要待办这一格；等 nav-mode.js 先记下新状态再排。
  window.addEventListener('pi-quick-nav-change', () => setTimeout(apply));
  // 夜间模式按钮可能在 DOMContentLoaded 时才挂载。
  window.syncNavLayout = () => { navScrollReset(); apply(); };
  let layoutFrame = 0;
  const scheduleLayout = () => {
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => { layoutFrame = 0; if (isPhone()) apply(); });
  };
  window.addEventListener('resize', () => { if (isPhone()) apply(); });
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(scheduleLayout);
    observer.observe(topbar);
    observer.observe(bottomBar);
    if (conn) observer.observe(conn);
    const conversation = entries.find(e => e.id === 'rt');
    if (conversation) observer.observe(conversation.el);
  }
  document.fonts?.ready.then(scheduleLayout);
  // 其它标签页 / 设备保存后：SSE 调 navSettingsRemoteUpdate 重读；同一浏览器的其它标签页也会收到 storage 事件。
  window.navSettingsRemoteUpdate = () => syncWithServer();
  window.navSettingsSync = () => syncWithServer();
  window.addEventListener('online', () => { void syncWithServer(); });
  window.addEventListener('storage', event => {
    if (event.key === pendingKey) { pending = event.newValue === '1'; return; }
    if (event.key !== key) return;
    const raw = readCache();
    if (!raw) return;
    localEpoch++;
    saved = normalize(raw); pinnedGames = cleanPinned(raw.pinned);
    apply(); notifyChange();
  });
  apply();
  // 导航模式（上拉 / 下拉进产物）切换后这一层有没有底栏就变了：菜单要跟着重新安置。
  window.addEventListener('pi-nav-mode-change', () => apply());
  void syncWithServer();
}
initNavSettings();
