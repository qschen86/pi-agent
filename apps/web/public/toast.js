/* 轻提示栈：所有「几秒后自己消失」的提示都进同一个栈，样式和位置与会话列表顶部的「已归档」条一致。
   多条同时出现时从上往下排：同文案只保留一条（刷新计时）；最多同时 3 条，再来新的就挤掉最早的；
   每条都有自己的 × 可单独关闭。「已归档」条在栈的上面，栈自动让到它下面。
   桌面端有会话列表栏时，栈锚定在列表栏内（宽度跟随列表），不横跨详情页；其余页面和手机端居中。
   每个提示带一个场景（scene）：设置 → 通知 → toast 通知里按场景单独开关，关掉的场景不再出提示。
   场景默认全开；偏好在 localStorage 里按场景记 false，只影响轻提示，不影响系统推送与会话内容。 */
(function () {
  const MAX = 3;
  // 场景清单即设置页的开关行；新增场景在这里登记，调用处传同一个 id。
  const SCENES = [
    { id: 'connection', name: '连接中断与恢复', hint: '断线、重连与新页面版本核对、局域网直连切换' },
    { id: 'update', name: '版本更新', hint: '新版本已就绪、页面已刷新、已是最新版本' },
    { id: 'deploy', name: '部署与发送排队', hint: '部署期间排队发送、离开会话后的部署结果' },
    { id: 'image', name: '上传与拍照', hint: '图片导入的进度、完成与失败' },
    { id: 'archive', name: '归档与恢复', hint: '会话、群聊、产物分组的归档确认条' },
    { id: 'action', name: '操作结果', hint: '保存、更新、方向锁定、产物更新与收藏等一次操作的确认' },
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

  let stack = null;
  const ensure = () => {
    if (stack && stack.isConnected) return stack;
    stack = document.createElement('div');
    stack.className = 'toast-stack';
    stack.id = 'toast-stack';
    document.body.append(stack);
    return stack;
  };
  /** 桌面端把栈对齐到会话列表栏、排在「已归档」条下面；没有列表栏 / 手机端时回到居中。 */
  function layout() {
    if (!stack || !stack.isConnected) return;
    const list = window.matchMedia('(min-width: 761px)').matches ? document.querySelector('.rt-list') : null;
    const box = list && list.getBoundingClientRect();
    if (!box || !box.width) { stack.classList.remove('in-list'); return; }
    const flash = list.querySelector('.rt-flash');
    stack.style.setProperty('--toast-left', Math.round(box.left + 8) + 'px');
    stack.style.setProperty('--toast-w', Math.round(box.width - 16) + 'px');
    // 用布局值而不是 getBoundingClientRect：条正在滑入时带 transform，量出来会偏
    stack.style.setProperty('--toast-top', Math.round(box.top + 8 + (flash ? list.clientTop + flash.offsetTop + flash.offsetHeight : 0)) + 'px');
    stack.classList.add('in-list');
  }
  window.addEventListener('resize', layout);
  const drop = (el) => { clearTimeout(el._toastTimer); el.remove(); if (stack && !stack.children.length) stack.remove(); };
  /** piToast(text, { scene: 'connection', tone: 'warn', ms: 4000, attrs: { 'data-x': '' } }) → 提示元素（场景关掉时返回 null） */
  function piToast(text, options) {
    const opts = options || {};
    // 场景关掉：不出提示，返回 null（调用处都用可选链，拿不到元素也不报错）。
    if (opts.scene && !sceneEnabled(opts.scene)) return null;
    const root = ensure();
    const message = String(text);
    let el = [...root.children].find((child) => child.dataset.toastText === message);
    if (!el) {
      el = document.createElement('div');
      el.setAttribute('role', 'status');
      el.dataset.toastText = message;
      const body = document.createElement('span');
      body.className = 'toast-text';
      body.textContent = message;
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'toast-x';
      close.setAttribute('aria-label', '关闭提示');
      close.textContent = '×';
      close.addEventListener('click', () => drop(el));
      el.append(body, close);
      root.append(el);
      while (root.children.length > MAX) drop(root.firstElementChild);
    }
    layout();
    el.className = 'pwa-updated-toast' + (opts.tone ? ' ' + opts.tone : '');
    for (const [key, value] of Object.entries(opts.attrs || {})) el.setAttribute(key, value);
    clearTimeout(el._toastTimer);
    el._toastTimer = setTimeout(() => drop(el), opts.ms || 4000);
    return el;
  }
  window.piToast = piToast;
  window.piToastLayout = layout;
})();
