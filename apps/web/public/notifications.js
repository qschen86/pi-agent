// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
/* Push devices use one delivery path in both foreground and background. */
window.sessionNotifications = (() => {
  navigator.serviceWorker?.addEventListener?.("message", event => {
    if (event.data?.type !== "notification-route-desktop") return;
    let routed = false;
    const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
      || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    try {
      const url = new URL(event.data.url, location.origin);
      if (!mobile && location.pathname === "/" && url.origin === location.origin && url.pathname === "/"
        && /^#\/rt(?:\/[A-Za-z0-9_-]+)?$/.test(url.hash)) {
        // Use the normal hash router so in-memory sessions, drafts and scroll
        // positions survive. Repeated clicks on the current session need no render.
        if (location.hash !== url.hash) location.hash = url.hash;
        routed = true;
      }
    } catch { /* invalid target: let the worker use its normal opening path */ }
    event.ports[0]?.postMessage({ routed });
  });
  function notificationEntry() {
    const url = new URL(location.href), id = url.searchParams.get("notification-session");
    if (!id || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) return;
    url.searchParams.delete("notification-session");
    url.hash = "#/rt";
    // Back from a notification-opened conversation always lands on the chat home,
    // including a cold launch or returning through login.
    history.replaceState(null, "", url);
    url.hash = `#/rt/${id}`;
    history.pushState(null, "", url);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }
  const native = window.piAndroidShell;
  let nativeState = { registered: false, permission: false };
  const storage = "pi-agent.notifications.v2";
  const defaults = { reply: true, completed: true, failed: true, approval: true, reminder: true, currentSession: false, preview: false };
  let settings = { enabled: false, mode: "push", preferences: { ...defaults } };
  const storedSettings = localStorage.getItem(storage);
  try { const saved = JSON.parse(storedSettings || "null"); if (saved) settings = { ...settings, ...saved, preferences: { ...defaults, ...saved.preferences } }; } catch { /* fresh device */ }
  // Diagnostics: why this device's bell went off, and recent 401s. Kept in its own key so
  // settings writes never drop it. A cookie mirrors "opted in": site-storage eviction clears
  // localStorage but not cookies, so cookie-without-settings means the browser wiped our data.
  const diagKey = "pi-agent.notifications.diag", optInCookie = "pi_notif_on";
  const OFF_REASONS = { user: _t("你手动关闭"), logout: _t("点了退出登录"), permission: _t("系统通知权限不是“允许”"), "subscription-missing": _t("浏览器里的推送订阅没了"), "enable-failed": _t("开启失败"), "storage-cleared": _t("本机网站数据被清除，铃铛设置丢失") };
  const readDiag = () => { try { const d = JSON.parse(localStorage.getItem(diagKey) || "null"); return { offs: Array.isArray(d?.offs) ? d.offs : [], auth401: Array.isArray(d?.auth401) ? d.auth401 : [] }; } catch { return { offs: [], auth401: [] }; } };
  const writeDiag = update => { try { const d = readDiag(); update(d); d.offs = d.offs.slice(-5); d.auth401 = d.auth401.slice(-5); localStorage.setItem(diagKey, JSON.stringify(d)); } catch { /* storage full or blocked */ } };
  const optedInCookie = () => document.cookie.split("; ").includes(`${optInCookie}=1`);
  const setOptInCookie = on => { document.cookie = `${optInCookie}=${on ? "1; max-age=31536000" : "; max-age=0"}; path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`; };
  // A late recovery must never undo a newer explicit shutdown or logout.
  let intentRevision = 0, recoveryNeeded = !!settings.recoveryPending;
  function turnOff(reason, detail) {
    intentRevision++; recoveryNeeded = false; delete settings.recoveryPending;
    settings.enabled = false; save(); setOptInCookie(false);
    writeDiag(d => d.offs.push({ reason, at: Date.now(), ...(detail ? { detail: String(detail).slice(0, 160) } : {}) }));
  }
  function noteAuthFailure(path) { writeDiag(d => d.auth401.push({ at: Date.now(), path: String(path).split("?")[0].slice(0, 120) })); renderPanel(); }
  let status = settings.enabled ? _t("正在核对本设备通知…") : _t("通知未开启"), busy = false, dialog, embeddedPanel, restoring, lastRestoreAt = 0;
  const client = crypto.randomUUID?.() ?? `page-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const supported = () => !!native || isSecureContext && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
  const enabled = () => native ? nativeState.registered === true && nativeState.permission === true : supported() && Notification.permission === "granted" && settings.enabled;
  const save = () => localStorage.setItem(storage, JSON.stringify(settings));
  if (storedSettings === null && optedInCookie()) turnOff("storage-cleared");
  async function registration() {
    const reg = await navigator.serviceWorker.register("/sw.js");
    let timer;
    try {
      await Promise.race([navigator.serviceWorker.ready, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(_t("通知服务未就绪，请刷新后重试"))), 10000); })]);
      const installing = reg.installing || reg.waiting;
      if (installing && installing.state !== "activated") await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(_t("通知服务更新未完成，请刷新后重试"))), 10000);
        installing.addEventListener("statechange", () => {
          if (installing.state === "activated" || installing.state === "redundant") {
            clearTimeout(timeout); installing.state === "activated" ? resolve() : reject(new Error(_t("通知服务更新失败")));
          }
        });
      });
      return reg;
    } finally { clearTimeout(timer); }
  }
  async function workerSettings(reg) {
    const worker = reg.active || navigator.serviceWorker.controller;
    if (!worker) throw new Error(_t("通知服务未就绪"));
    await new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => { channel.port1.close(); reject(new Error(_t("通知设置保存失败，请重试"))); }, 5000);
      channel.port1.onmessage = e => { clearTimeout(timeout); channel.port1.close(); e.data?.ok ? resolve() : reject(new Error(_t("浏览器无法保存通知设置"))); };
      worker.postMessage({ type: "notification-settings", settings }, [channel.port2]);
    });
  }
  function keyBytes(key) {
    const s = atob(key.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(key.length / 4) * 4, "="));
    return Uint8Array.from(s, c => c.charCodeAt(0));
  }
  const currentSession = () => document.visibilityState === "visible" && document.hasFocus() ? (location.hash.match(/^#\/rt\/([A-Za-z0-9_-]{1,100})$/)?.[1] || "") : "";
  let presenceAt = 0, presenceSession = null, presenceFlight = null;
  async function presence() {
    if (!enabled() || !settings.id) return;
    // 回前台时 visibilitychange / focus / restore 常在同一秒各叫一次；同内容心跳 5 秒内只发一条。
    if (presenceFlight) return presenceFlight;
    // 心跳参数信任边界：client 必须是服务端接受的 8–80 个字母/数字/连字符（crypto.randomUUID 满足）；
    // 不合法时不发必然 400 的请求。
    if (!/^[A-Za-z0-9-]{8,80}$/.test(client)) return;
    const sessionId = currentSession();
    // 后台且已经没有前台标记时不发空心跳：服务端 45 秒后自行过期，少一次无谓的互斥竞争。
    if (!sessionId && !presenceSession) return;
    const now = Date.now();
    if (sessionId === presenceSession && now - presenceAt < 5000) return;
    presenceSession = sessionId; presenceAt = now;
    presenceFlight = api("/api/notifications/presence", { method: "POST", body: JSON.stringify({ id: settings.id, client, sessionId }) })
      .catch(() => { /* short-lived heartbeat expires */ })
      .finally(() => { presenceFlight = null; });
    return presenceFlight;
  }
  let readingTimer;
  function readingUpdated() { clearTimeout(readingTimer); readingTimer = setTimeout(() => void presence(), 80); }
  // 推送存储忙（503 + Retry-After）是部署互斥下的瞬时状态：最多短退避重试一次，
  // 并把 503 声明为 expectedStatuses，让它不落入 request_failed http_5xx 指纹。
  const DEVICE_RETRY_MS = 2000, DEVICE_RETRY_MAX_MS = 5000;
  async function deviceRequest(path, options = {}) {
    for (let attempt = 0; ; attempt++) {
      try { return await api(path, { ...options, expectedStatuses: [503] }); }
      catch (error) {
        if (error?.status !== 503 || attempt >= 1) throw error;
        const wait = Number(error.retryAfter) || DEVICE_RETRY_MS;
        await new Promise(resolve => setTimeout(resolve, Math.min(wait, DEVICE_RETRY_MAX_MS)));
      }
    }
  }
  async function subscribe(reg, revision = intentRevision) {
    const current = () => revision === intentRevision && Notification.permission === "granted";
    const caps = await api("/api/notifications/capabilities");
    if (!current()) return;
    if (!caps.supported || !caps.publicKey || !reg.pushManager) throw new Error(_t("当前服务或浏览器未支持后台推送"));
    const publicKey = keyBytes(caps.publicKey);
    let sub = await reg.pushManager.getSubscription();
    if (!current()) return;
    if (sub?.options.applicationServerKey) {
      const old = new Uint8Array(sub.options.applicationServerKey);
      if (old.length !== publicKey.length || !old.every((v, i) => publicKey[i] === v)) { await sub.unsubscribe(); sub = null; }
    }
    if (!current()) return;
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
    if (!current()) return;
    const result = await deviceRequest("/api/notifications/device", { method: "PUT", body: JSON.stringify({ subscription: sub.toJSON(), preferences: settings.preferences }) });
    if (!current()) return;
    if (!result.subscribed || !result.id || !result.binding) throw new Error(_t("设备订阅未保存成功"));
    settings = { ...settings, enabled: true, mode: "push", id: result.id, binding: result.binding };
    save(); setOptInCookie(true); await workerSettings(reg);
    if (!current()) return;
    await api("/api/notifications/activate", { method: "POST", body: JSON.stringify({ id: settings.id, binding: settings.binding }) });
    if (!current()) return;
    await presence();
    if (!current()) return;
    recoveryNeeded = false; delete settings.recoveryPending; save();
    status = _t("后台通知已开启，可在锁屏和关闭窗口后接收");
  }
  async function nativeOperation(method) {
    if (busy) return; busy = true; renderPanel();
    try { nativeState = await native.call(method); status = enabled() ? _t("Android 后台通知已开启") : nativeState.configured === false ? _t("此安装包未配置正式客户端推送") : method === "notifications.enable" ? (nativeState.permission === false ? _t("系统通知权限未允许，请到系统通知设置中授权。") : _t("通知尚未注册成功，请重试。")) : _t("Android 通知未开启"); }
    catch (error) { status = error.message; }
    finally { busy = false; renderPanel(); refreshButton(); }
  }
  async function enable() {
    if (native) return nativeOperation("notifications.enable");
    if (busy) return;
    if (!supported()) { status = _t("当前浏览器不支持推送；iPhone 请从主屏幕应用打开"); renderPanel(); return; }
    const revision = ++intentRevision;
    busy = true; renderPanel();
    try {
      // Request directly from the click, before any network operation.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error(_t("通知权限未允许，请在系统或浏览器设置中开启"));
      if (restoring) await restoring;
      await subscribe(await registration(), revision);
    } catch (error) { if (revision === intentRevision) { status = _t("开启失败：{message}", { message: error.message }); turnOff("enable-failed", error.message); } }
    finally { busy = false; renderPanel(); refreshButton(); }
  }
  async function disable() {
    if (native) return nativeOperation("notifications.disable");
    if (busy) return; busy = true;
    turnOff("user"); renderPanel();
    try {
      const reg = await registration(); await workerSettings(reg);
      if (settings.id) await deviceRequest("/api/notifications/device", { method: "DELETE", body: JSON.stringify({ id: settings.id }) });
      await (await reg.pushManager?.getSubscription())?.unsubscribe();
      delete settings.id; delete settings.binding; save(); status = _t("通知已关闭");
      for (const n of await reg.getNotifications()) n.close();
    } catch { status = _t("本设备已关闭通知；取消订阅未确认，下次打开会重试"); }
    finally { busy = false; renderPanel(); refreshButton(); }
  }
  async function stopForLogout() {
    if (native) { nativeState = { registered: false, permission: false }; await native.call("session.logout").catch(() => {}); refreshButton(); return; }
    if (settings.enabled) turnOff("logout");
    else { intentRevision++; recoveryNeeded = false; setOptInCookie(false); }
    refreshButton();
    try {
      const reg = await navigator.serviceWorker?.getRegistration("/");
      if (reg?.active) { await workerSettings(reg); for (const n of await reg.getNotifications()) n.close(); }
    } catch { /* server revocation is authoritative; startup retries local cleanup */ }
  }
  async function restore() {
    if (native) return nativeOperation("notifications.status");
    if (busy) return;
    if (restoring) return restoring;
    restoring = (async () => {
      const revision = intentRevision;
      if (!supported()) return;
      try {
        const reg = await registration();
        if (revision !== intentRevision) return;
        if (!settings.enabled || Notification.permission !== "granted") {
          if (Notification.permission !== "granted") { if (settings.enabled) turnOff("permission", Notification.permission); status = _t("通知权限未允许，请重新开启"); }
          const cleanupRevision = intentRevision;
          await workerSettings(reg);
          if (cleanupRevision !== intentRevision) return;
          if (settings.id) { await deviceRequest("/api/notifications/device", { method: "DELETE", body: JSON.stringify({ id: settings.id }) }); if (cleanupRevision !== intentRevision) return; delete settings.id; delete settings.binding; save(); }
          renderPanel(); refreshButton(); return;
        }
        const sub = await reg.pushManager?.getSubscription();
        if (revision !== intentRevision) return;
        // The preference is still on: repair the subscription without asking for permission again.
        if (!sub || settings.recoveryPending) {
          // Keep this across reloads: a rebuilt browser subscription may still need its server PUT.
          settings.recoveryPending = true; save();
          await subscribe(reg, revision);
        }
        else {
          const result = await deviceRequest(`/api/notifications/device?id=${encodeURIComponent(settings.id || "")}`);
          if (revision !== intentRevision) return;
          if (!result.subscribed) await subscribe(reg, revision);
          else { settings.binding = result.binding; settings.preferences = result.preferences; save(); await workerSettings(reg);
            if (revision !== intentRevision) return;
            await api("/api/notifications/activate", { method: "POST", body: JSON.stringify({ id: settings.id, binding: settings.binding }) });
            if (revision !== intentRevision) return;
            recoveryNeeded = false;
            status = result.lastError ? _t("通知已开启；最近发送异常：{lastError}", { lastError: result.lastError }) : _t("后台通知已开启"); await presence(); }
        }
      } catch (error) {
        if (revision !== intentRevision) return;
        recoveryNeeded = enabled();
        status = recoveryNeeded ? _t("通知暂未恢复：{message}。请重试恢复通知", { message: error.message }) : _t("通知状态未确认：{message}", { message: error.message });
      }
      renderPanel(); refreshButton();
    })().finally(() => { restoring = null; lastRestoreAt = Date.now(); });
    return restoring;
  }
  // 一个开关可以对应多个偏好（「这一轮完成或失败」= completed + failed），一次保存、失败一起回滚。
  async function change(keys, value) {
    if (busy) return; busy = true;
    const list = Array.isArray(keys) ? keys : [keys];
    const revision = intentRevision;
    const previous = Object.fromEntries(list.map(key => [key, settings.preferences[key]]));
    for (const key of list) settings.preferences[key] = value;
    renderPanel();
    try {
      save();
      if (enabled()) await subscribe(await registration(), revision);
      else if (supported()) await workerSettings(await registration());
    } catch (error) { Object.assign(settings.preferences, previous); save(); status = _t("设置未保存：{message}", { message: error.message }); }
    finally { busy = false; renderPanel(); }
  }
  async function test() {
    if (busy) return; busy = true; renderPanel();
    try { await api("/api/notifications/test", { method: "POST", body: JSON.stringify({ id: settings.id }) }); status = _t("测试推送已提交，请确认系统通知栏是否收到"); }
    catch (error) { status = error.message; }
    finally { busy = false; renderPanel(); }
  }
  function refreshButton() {
    window.dispatchEvent(new Event("pi-capabilities-change"));
    const button = document.querySelector('[data-notification-button]');
    if (button) button.replaceWith(createButton());
  }
  function renderPanel() {
    window.dispatchEvent(new Event("pi-capabilities-change"));
    if (dialog?.open) drawPanel(dialog, true);
    if (embeddedPanel?.isConnected) drawPanel(embeddedPanel, false);
  }
  // 推送场景：常用的直接露出，低频细项收进「更多选项」。「这一轮完成或失败」一个开关管 completed + failed 两个偏好。
  const PUSH_SCENES = [
    { keys: ["reply"], label: _t("回复写完了") },
    { keys: ["completed", "failed"], label: _t("这一轮完成或失败") },
    { keys: ["approval"], label: _t("需要我审批或处理") },
    { keys: ["reminder"], label: _t("日程提醒"), desc: _t("按日程设定的提前量") },
  ];
  const PUSH_MORE = [
    { keys: ["currentSession"], label: _t("正在看的会话也提醒"), desc: _t("默认只提醒你没在看的会话") },
    { keys: ["preview"], label: _t("通知里显示消息摘要"), desc: _t("关闭时只显示会话标题") },
  ];
  let moreOpen = false;
  const sceneOn = scene => scene.keys.every(key => settings.preferences[key] !== false);
  /** 系统通知权限的可读状态（原来在授权页单独一行，现在并进推送总开关那一行）。 */
  function permissionInfo() {
    if (!supported()) return { id: "unsupported", text: _t("当前浏览器不支持推送；iPhone 请从主屏幕应用打开") };
    // Android 开启时会自己弹系统授权，所以不拦开关，只说明状态。
    if (native) return nativeState.permission === true ? { id: "granted", text: _t("系统通知已允许") } : { id: "prompt", text: _t("开启时会请求系统通知权限") };
    const permission = typeof Notification === "undefined" ? "default" : Notification.permission;
    if (permission === "granted") return { id: "granted", text: _t("系统通知已允许") };
    if (permission === "denied") return { id: "denied", text: _t("系统通知已拒绝，需要先在系统设置里允许"), blocked: true };
    return { id: "prompt", text: _t("还没有允许系统通知，开启时会询问") };
  }
  function notificationHeading(container, closable) {
    if (closable) return h("div", { class: "notification-heading" }, h("strong", {}, _t("本设备会话通知")), h("button", { type: "button", class: "btn small", onclick: () => dialog.close(), "aria-label": _t("关闭通知设置") }, _t("关闭")));
    const info = permissionInfo();
    // 浏览器里系统权限已被拒绝且推送没开：开关拨了也开不了，给「去开启」（点了会说明要去系统 / 浏览器设置里允许）。
    const control = info.blocked && !enabled()
      ? h("button", { type: "button", class: "btn small", "data-notification-open-settings": "", disabled: busy, onclick: () => void enable() }, _t("去开启"))
      : h("input", { type: "checkbox", role: "switch", class: "settings-switch", "aria-label": _t("接收推送"), checked: !!enabled(), disabled: busy || !supported(),
          onchange: () => enabled() ? void disable() : void enable() });
    return h("div", { class: "notification-heading settings-switch-row settings-row", "data-notification-permission": info.id },
      h("span", { class: "settings-row-text" },
        h("b", {}, _t("接收推送")),
        h("p", { class: info.blocked ? "notification-permission is-blocked" : "notification-permission" }, info.text)),
      control);
  }
  function updatePanel(container, heading, ...children) {
    // 重画时保住焦点：总开关 / 场景开关 / 折叠行被点过后焦点还在原位。
    const active = document.activeElement;
    const key = container.contains(active) ? (active.getAttribute("data-notification-setting") || (active.matches?.(`[role="switch"][aria-label="${CSS.escape(_t("接收推送"))}"]`) ? "master" : active.hasAttribute?.("data-notification-more") ? "more" : "")) : "";
    container.replaceChildren(heading, ...children.flat(Infinity).filter(Boolean));
    if (key === "master") container.querySelector(`[role="switch"][aria-label="${CSS.escape(_t("接收推送"))}"]`)?.focus();
    else if (key === "more") container.querySelector("[data-notification-more]")?.focus();
    else if (key) container.querySelector(`[data-notification-setting="${key}"]`)?.focus();
  }
  function notificationStatus(closable) {
    // 「权限未允许」已经写在总开关那一行，设置页里不再重复一条状态。
    const routine = new Set([_t('通知未开启'), _t('通知已关闭'), _t('Android 通知未开启'), _t('Android 后台通知已开启'), _t('后台通知已开启'), _t('后台通知已开启，可在锁屏和关闭窗口后接收'), _t('通知权限未允许，请重新开启')]);
    const message = busy ? _t('正在处理…') : !supported() ? _t('当前浏览器不支持推送；iPhone 请从主屏幕应用打开') : status;
    return h('p', { role: 'status', class: 'notification-status', hidden: !closable && routine.has(message) }, message);
  }
  function sceneSwitch(scene, embedded) {
    const id = scene.keys.join(",");
    const input = h("input", { type: "checkbox", role: "switch", class: embedded ? "settings-switch" : "settings-switch sm", "aria-label": scene.label, checked: sceneOn(scene), disabled: busy, "data-notification-setting": id, onchange: e => void change(scene.keys, e.target.checked) });
    if (!embedded) return h("label", { class: "notification-setting" }, h("span", {}, scene.label), input);
    return h("div", { class: "settings-row notification-scene" },
      h("span", { class: "settings-row-text" }, h("b", {}, scene.label), scene.desc ? h("p", {}, scene.desc) : null), input);
  }
  function drawPanel(container, closable) {
    if (native) {
      updatePanel(container, notificationHeading(container, closable),
        notificationStatus(closable),
        closable ? h("button", { type: "button", class: "btn primary", disabled: busy, onclick: () => enabled() ? disable() : enable() }, enabled() ? _t("关闭本设备通知") : _t("开启本设备通知")) : null,
        h("button", { type: "button", class: "btn", disabled: busy, onclick: () => void nativeOperation("notifications.settings") }, _t("打开系统通知设置")),
        closable ? h("p", { class: "muted" }, _t("通过 Android 接收任务完成、失败和待审批提醒，不发送聊天正文。审批与失败会震动，日程提醒有提示音；想调整可在「系统通知设置」里改。退出登录后停止推送。"))
          : enabled() ? null : offHint());
      return;
    }
    if (closable) {
      updatePanel(container, notificationHeading(container, closable),
        notificationStatus(closable),
        h("button", { type: "button", class: "btn primary", disabled: busy, onclick: () => enabled() ? disable() : enable() }, enabled() ? _t("关闭本设备通知") : _t("开启本设备通知")),
        ...[...PUSH_SCENES, ...PUSH_MORE].map(scene => sceneSwitch(scene, false)),
        h("p", { class: "muted" }, _t("默认只显示会话标题，最后一条消息与紧接着的本轮完成会合并提醒。退出登录后停止推送。")),
        recoveryNeeded ? h("button", { type: "button", class: "btn", disabled: busy, onclick: () => void restore() }, _t("重试恢复通知")) : null,
        h("button", { type: "button", class: "btn", disabled: busy || !enabled() || recoveryNeeded, onclick: () => void test() }, _t("发送测试通知")),
        h("p", { class: "muted" }, _t("收不到测试通知时，请检查系统通知权限及网络。系统强制停止应用后可能无法接收。")),
        ...diagnostics());
      return;
    }
    // 设置页「通知」里的推送卡：推送没开时下面的场景收起，不再显示成「开着」。
    const on = enabled() || recoveryNeeded;
    updatePanel(container, notificationHeading(container, closable),
      notificationStatus(closable),
      // 关着时诊断记录直接露出（为什么关掉的）；开着时收在「更多选项」里。
      on ? PUSH_SCENES.map(scene => sceneSwitch(scene, true)) : [...diagnostics(), offHint()],
      on ? h("button", { type: "button", class: "settings-row settings-fold-row", "data-notification-more": "", "aria-expanded": String(moreOpen), "aria-controls": "notification-more",
        onclick: event => { moreOpen = !moreOpen; event.currentTarget.setAttribute("aria-expanded", String(moreOpen)); const body = container.querySelector("#notification-more"); if (body) body.hidden = !moreOpen; } },
        h("span", { class: "settings-row-text" }, h("b", {}, _t("更多选项")), h("p", {}, _t("正在看的会话也提醒、通知里显示摘要、测试通知"))),
        h("span", { class: "settings-nav-arrow", "aria-hidden": "true" }, "›")) : null,
      on ? h("div", { class: "settings-fold-body", id: "notification-more", hidden: !moreOpen },
        ...PUSH_MORE.map(scene => sceneSwitch(scene, true)),
        recoveryNeeded ? h("div", { class: "settings-row" }, h("span", { class: "settings-row-text" }, h("b", {}, _t("通知待恢复")), h("p", {}, _t("浏览器的推送订阅需要重新登记"))),
          h("button", { type: "button", class: "btn small", disabled: busy, onclick: () => void restore() }, _t("重试恢复通知"))) : null,
        h("div", { class: "settings-row" }, h("span", { class: "settings-row-text" }, h("b", {}, _t("收不到通知？")), h("p", {}, _t("先发一条试试，还不行就检查系统通知设置"))),
          h("button", { type: "button", class: "btn small", disabled: busy || !enabled() || recoveryNeeded, onclick: () => void test() }, _t("发送测试通知"))),
        ...diagnostics()) : null);
  }
  function offHint() {
    return h("p", { class: "notification-off-hint", "data-notification-off": "" }, _t("推送没开，回复、本轮结果、审批和日程提醒都不会推到这台设备；开启后再选要推送哪些。"));
  }
  function diagnostics() {
    const d = readDiag(), when = at => new Date(at).toLocaleString(_tlang(), { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
    if (!d.offs.length && !d.auth401.length) return [];
    return [h("div", { class: "notification-diagnostics muted", "data-notification-diagnostics": "" },
      h("strong", {}, _t("诊断记录")),
      ...d.offs.slice(-3).reverse().map(o => h("p", {}, _t("{v1} 关闭：{v2}{v3}", { v1: when(o.at), v2: OFF_REASONS[o.reason] || o.reason, v3: o.detail ? `（${o.detail}）` : "" }))),
      ...d.auth401.slice(-3).reverse().map(a => h("p", {}, _t("{v1} 登录失效（401）：{path}", { v1: when(a.at), path: a.path }))))];
  }
  function open() {
    if (!dialog) {
      dialog = h("dialog", { class: "notification-dialog", "aria-label": _t("本设备会话通知"), closedby: "any" });
      document.body.append(dialog);
    }
    if (!dialog.open) dialog.showModal(); renderPanel(); void restore();
  }
  function createButton() {
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [key, value] of Object.entries({ width: "18", height: "18", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) icon.setAttribute(key, value);
    for (const d of ["M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4", ...(!enabled() ? ["M3 3l18 18"] : [])]) { const path = document.createElementNS(icon.namespaceURI, "path"); path.setAttribute("d", d); icon.append(path); }
    return h("button", { type: "button", class: "rt-icon-link", "data-notification-button": "", "aria-label": _t("通知设置"), title: enabled() ? (recoveryNeeded ? _t("会话通知待恢复") : _t("会话通知已开启")) : _t("开启会话通知"), onclick: open }, icon);
  }
  window.addEventListener("load", () => { notificationEntry(); void restore(); });
  // 只由 visibilitychange 触发一次设备核对：focus 紧跟着到达时不重复 GET / activate。
  document.addEventListener("visibilitychange", () => { void presence(); if (document.visibilityState === "visible" && Date.now() - lastRestoreAt > 10_000) void restore(); });
  window.addEventListener("hashchange", () => void presence());
  window.addEventListener("focus", () => void presence());
  window.addEventListener("blur", () => void presence());
  window.addEventListener("storage", e => {
    if (e.key !== storage) return;
    intentRevision++; recoveryNeeded = false;
    try { settings = JSON.parse(e.newValue) || { enabled: false, preferences: { ...defaults } }; recoveryNeeded = !!settings.recoveryPending; refreshButton(); renderPanel(); } catch { /* invalid storage */ }
  });
  setInterval(() => void presence(), 20000);
  function panel() {
    embeddedPanel = h("section", { class: "card settings-card notification-settings-panel", "aria-label": _t("本设备通知") });
    drawPanel(embeddedPanel, false); void restore(); return embeddedPanel;
  }
  return { supported, panel, enabled, button: createButton, open, disable, restore, stopForLogout, readingUpdated, noteAuthFailure };
})();
