// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
/* 统一通知条（window.piNotice）：所有「异步结果」的提示都走这一个组件，调用方只提供内容。
   旧的 piToast(text, opts) 保留为薄包装（key = 文案），旧调用不用同时改。
   - 一个容器、最多 3 条，从上往下按到达顺序排；超出时挤掉「级别最低、最早」的（info < success < warn < error），错误不会被信息类挤掉。
   - 同 key 只留一条：再次 show 是原地更新（文案、状态、动作、计时都刷新，不重播入场动画）。
   - 停留：info / success 4 秒（带动作 6 秒）；warn / error 无动作 8 秒，带动作的不自动消失。
     按住、悬停、焦点在条内、页面在后台时计时暂停。
   - 每条都有 ×，整条上滑超过阈值也能关掉；条里最多一个动作（撤销 / 重试 / 去处理）。
   - 场景（scene）：设置 → 通知 → toast 通知里按场景开关，只管 info / success；warn / error 是必须知道的异常，
     关掉场景也照常显示。被静音但带动作的条缩成「只有动作和 ×」的紧凑条；没有动作就不出（silent 场景例外：整条不出，
     连动作入口也不保留，如归档与恢复——归档后仍可在「已归档」视图恢复）。偏好在 localStorage 里按场景记 false。
   - 读屏：出现或更新时写入 #live-status（error 写入 #live-alert），不受静音影响；调用方不用再手写 announce()。
   桌面端有会话列表栏时，容器锚定在列表栏内（宽度跟随列表），不横跨详情页；其余页面和手机端居中。 */
(function () {
  const MAX = 3;
  // 场景清单即设置页的开关行；新增场景在这里登记，调用处传同一个 id。
  const SCENES = [
    { id: 'connection', name: _t('连接断开与恢复'), hint: _t('连接恢复后需要你处理的事、局域网直连切换') },
    { id: 'update', name: _t('页面已更新'), hint: _t('新版本已准备好、页面已刷新') },
    { id: 'deploy', name: _t('部署结果'), hint: _t('离开会话后的部署结果') },
    { id: 'image', name: _t('上传与拍照'), hint: _t('图片导入失败，但页面上没有位置显示时') },
    { id: 'archive', name: _t('归档与恢复'), hint: _t('会话、群聊、产物分组的归档提示；关闭后连撤销条也不再弹出，可在「已归档」里恢复'), silent: true },
    { id: 'action', name: _t('其他操作结果'), hint: _t('方向锁定、产物更新、收藏失败等没有就地位置的结果') },
  ];
  const KEY = 'pi-agent.toast-scenes.v1';
  const sceneIds = SCENES.map((scene) => scene.id);
  const readPrefs = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!saved || typeof saved !== 'object') return {};
      return Object.fromEntries(sceneIds.filter((id) => saved[id] === false).map((id) => [id, false]));
    } catch { return {}; }
  };
  let prefs = readPrefs();
  const sceneEnabled = (id) => prefs[id] !== false;
  const sceneSilent = (id) => SCENES.some((scene) => scene.id === id && scene.silent);
  const sceneList = () => SCENES.map((scene) => ({ ...scene, enabled: sceneEnabled(scene.id) }));
  function setSceneEnabled(id, on) {
    if (!sceneIds.includes(id)) return sceneList();
    if (on) delete prefs[id]; else prefs[id] = false;
    try {
      if (Object.keys(prefs).length) localStorage.setItem(KEY, JSON.stringify(prefs)); else localStorage.removeItem(KEY);
    } catch { /* 存储不可用：本次会话内仍然生效 */ }
    window.dispatchEvent(new CustomEvent('pi-toast-scenes-change', { detail: { id, enabled: !!on, scenes: sceneList() } }));
    return sceneList();
  }
  window.piToastSettings = { scenes: sceneList, enabled: sceneEnabled, setEnabled: setSceneEnabled };

  const RANK = { info: 0, success: 1, warn: 2, error: 3 };
  // 旧调用的 tone：缺省（绿色）= success，bad = error。
  const toneOf = (value) => (value in RANK ? value : value === 'bad' ? 'error' : 'success');
  const ICONS = {
    success: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.01"/>',
    warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.5v.01"/>',
    error: '<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>',
  };
  const icon = (tone) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'notice-icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICONS[tone];
    return svg;
  };

  let stack = null, seq = 0;
  /* 模态对话框（全屏稿件预览、半屏面板）打开时，框外内容被浏览器设成惰性、压在下面：
     通知条挂进最上层的模态框里才看得见、点得到撤销；框关掉后下一条回到 body。 */
  const host = () => {
    const open = [...document.querySelectorAll('dialog[open]')].filter((dialog) => { try { return dialog.matches(':modal'); } catch { return false; } });
    return open[open.length - 1] || document.body;
  };
  const ensure = () => {
    const parent = host();
    if (stack && stack.isConnected) { if (stack.parentElement !== parent) parent.append(stack); return stack; }
    stack = document.createElement('div');
    stack.className = 'notice-stack';
    stack.id = 'notice-stack';
    parent.append(stack);
    return stack;
  };
  const items = () => (stack && stack.isConnected ? [...stack.children] : []);
  /** 桌面端把容器对齐到会话列表栏标题下方（不挡「会话」与操作按钮）；没有列表栏 / 手机端时回到居中。 */
  function layout() {
    if (!stack || !stack.isConnected) return;
    if (stack.parentElement !== document.body) { stack.classList.remove('in-list'); return; } // 在模态框里：列表栏被遮住，回到居中
    const list = window.matchMedia('(min-width: 761px)').matches ? document.querySelector('.rt-list') : null;
    const box = list && list.getBoundingClientRect();
    if (!box || !box.width) { stack.classList.remove('in-list'); return; }
    const head = list.querySelector('.rt-list-head');
    const headBox = head && head.getBoundingClientRect();
    const top = headBox && headBox.height > 0 ? Math.max(box.top + 8, headBox.bottom + 8) : box.top + 8;
    stack.style.setProperty('--notice-left', Math.round(box.left + 12) + 'px');
    stack.style.setProperty('--notice-w', Math.round(box.width - 24) + 'px');
    stack.style.setProperty('--notice-top', Math.round(top) + 'px');
    stack.classList.add('in-list');
  }
  window.addEventListener('resize', layout);

  /* ---------- 计时：按住 / 悬停 / 焦点 / 页面在后台时暂停，放开后接着走剩下的时间 ---------- */
  const arm = (el) => {
    clearTimeout(el._toastTimer); el._toastTimer = 0;
    if (el._holds.size || document.hidden || el._ttl === Infinity) return;
    el._deadline = Date.now() + el._remain;
    el._toastTimer = setTimeout(() => drop(el), el._remain);
  };
  const freeze = (el) => {
    if (!el._toastTimer) return;
    el._remain = Math.max(0, el._deadline - Date.now());
    clearTimeout(el._toastTimer); el._toastTimer = 0;
  };
  const hold = (el, why) => { freeze(el); el._holds.add(why); };
  const release = (el, why) => { el._holds.delete(why); arm(el); };
  document.addEventListener('visibilitychange', () => { for (const el of items()) { if (document.hidden) freeze(el); else arm(el); } });
  function drop(el) {
    clearTimeout(el._toastTimer);
    el.remove();
    if (stack && !stack.children.length) stack.remove();
  }

  /* ---------- 读屏 ---------- */
  function say(text, tone) {
    if (!text) return;
    const region = document.getElementById(tone === 'error' ? 'live-alert' : 'live-status') || document.getElementById('live-status');
    if (!region) return;
    // 读屏区域必须脱离文档流：写入文本时不能顶动页面布局，否则锚定在列表标题下的提示栈会错位
    region.classList.add('sr-only');
    region.textContent = '';
    setTimeout(() => { region.textContent = text; }, 50);
  }

  /* ---------- 上滑关闭：跟手往上走并淡出，松手超过阈值就消失，不够就弹回；往下拖带阻尼 ---------- */
  function swipeToDismiss(el) {
    const THRESHOLD = 36;
    let id = null, startY = 0, dy = 0;
    const settle = () => { el.classList.remove('swiping'); el.style.transform = ''; el.style.opacity = ''; };
    el.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest('button')) return;
      id = event.pointerId; startY = event.clientY; dy = 0;
      el.classList.add('swiping');
      hold(el, 'drag');
      try { el.setPointerCapture(id); } catch { /* 不支持捕获时同一元素的 pointerup 仍然可用 */ }
    });
    el.addEventListener('pointermove', (event) => {
      if (id === null || event.pointerId !== id) return;
      const raw = event.clientY - startY;
      dy = raw < 0 ? raw : raw / 4;
      el.style.transform = `translateY(${dy}px)`;
      el.style.opacity = String(Math.max(0, 1 + Math.min(0, dy) / 96));
    });
    const end = (event) => {
      if (id === null || (event && event.pointerId !== id)) return;
      const away = dy <= -THRESHOLD;
      try { el.releasePointerCapture(id); } catch { /* 已经释放 */ }
      id = null;
      if (away) {
        el.classList.add('leaving');
        el.style.transform = ''; el.style.opacity = '';
        setTimeout(() => drop(el), 160);
        return;
      }
      settle();
      // 没推走：重新计满时间，别让弹回的提示紧接着就自动消失
      el._remain = el._ttl;
      release(el, 'drag');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  const NOOP = Object.freeze({ el: null, key: '', update: () => NOOP, dismiss() {} });
  const infinite = (value) => value === Infinity || value >= 2147483647;

  /** piNotice.show({ key, text, note, tone, scene, action: { label, run }, ttl, say, attrs }) → { el, key, update(patch), dismiss() }
      被静音且没有动作时返回空句柄（方法可调用、什么都不做）；silent 场景（归档与恢复）被静音后即使带动作也返回空句柄。 */
  function show(options) {
    const o = options || {};
    const tone = toneOf(o.tone);
    const text = o.text == null ? '' : String(o.text);
    const note = o.note ? String(o.note) : '';
    const key = String(o.key != null ? o.key : text);
    const action = o.action && o.action.label ? o.action : null;
    const muted = !!o.scene && RANK[tone] < RANK.warn && !sceneEnabled(o.scene);
    say(o.say != null ? o.say : [text, note].filter(Boolean).join('，'), tone);
    // 静音且整条不出：silent 场景（归档与恢复）连动作入口也不保留，其余场景有动作时留紧凑条
    if (muted && (sceneSilent(o.scene) || !action)) return NOOP;
    // 静音：文字和说明都不出，只留动作；没有文字和说明（如归档成功只留撤销）本来就是紧凑条
    const visibleText = muted ? '' : text, visibleNote = muted ? '' : note;
    const compact = !visibleText && !visibleNote;

    const root = ensure();
    let el = [...root.children].find((child) => child.dataset.noticeKey === key);
    const fresh = !el;
    if (fresh) {
      el = document.createElement('div');
      el.dataset.noticeKey = key;
      el.dataset.notice = '';
      el._holds = new Set();
      el._seq = ++seq;
      el._attrs = [];
      el.addEventListener('pointerenter', () => hold(el, 'hover'));
      el.addEventListener('pointerleave', () => release(el, 'hover'));
      el.addEventListener('focusin', () => hold(el, 'focus'));
      el.addEventListener('focusout', () => release(el, 'focus'));
      swipeToDismiss(el);
      root.append(el);
    }
    el.className = `notice tone-${tone}${compact ? ' compact' : ''}`;
    el.dataset.noticeTone = tone;
    if (o.scene) el.dataset.noticeScene = o.scene; else delete el.dataset.noticeScene;
    for (const name of el._attrs) el.removeAttribute(name);
    el._attrs = Object.keys(o.attrs || {});
    for (const [name, value] of Object.entries(o.attrs || {})) el.setAttribute(name, value);

    const parts = [];
    if (!compact) {
      parts.push(icon(tone));
      const body = document.createElement('span');
      body.className = 'notice-body';
      if (visibleText) { const t = document.createElement('span'); t.className = 'notice-text'; t.textContent = visibleText; body.append(t); }
      if (visibleNote) { const n = document.createElement('span'); n.className = 'notice-note'; n.textContent = visibleNote; body.append(n); }
      parts.push(body);
    }
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'notice-action';
      button.textContent = String(action.label);
      button.addEventListener('click', () => { const result = action.run && action.run(); if (result !== 'keep') drop(el); });
      parts.push(button);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'notice-x';
    close.setAttribute('aria-label', _t('关闭提示'));
    close.textContent = '×';
    close.addEventListener('click', () => drop(el));
    parts.push(close);
    el.replaceChildren(...parts);

    let ttl = o.ttl != null ? o.ttl : o.ms;
    if (ttl == null) ttl = RANK[tone] >= RANK.warn ? (action ? Infinity : 8000) : (action ? 6000 : 4000);
    el._ttl = infinite(ttl) ? Infinity : ttl;
    el._remain = el._ttl;
    el._opts = { ...o, key };
    arm(el);

    // 超出上限：在所有条（含这一条）里挤掉级别最低、最早的；错误不会被信息类挤掉。
    const all = items();
    if (all.length > MAX) {
      const victim = all.reduce((low, item) => {
        const a = RANK[item.dataset.noticeTone], b = RANK[low.dataset.noticeTone];
        return a < b || (a === b && item._seq < low._seq) ? item : low;
      });
      drop(victim);
    }
    layout();
    const handle = {
      el, key,
      update: (patch) => (el.isConnected ? show({ ...el._opts, ...patch, key }) : NOOP),
      dismiss: () => { if (el.isConnected) drop(el); },
    };
    return handle;
  }
  function dismiss(key) {
    const el = items().find((item) => item.dataset.noticeKey === String(key));
    if (el) drop(el);
  }
  window.piNotice = { show, dismiss, layout };

  /** 旧入口：piToast(text, { scene, tone, ms, attrs }) → 提示元素（被静音时返回 null）。key = 文案，同文案只留一条。 */
  window.piToast = (text, options) => {
    const o = options || {};
    return show({ text, tone: o.tone, scene: o.scene, ttl: o.ms, attrs: o.attrs, action: o.action, key: o.key }).el;
  };
  window.piToastLayout = layout;
})();
