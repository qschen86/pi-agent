"use strict";
/*
 * 设置：独立页面，有自己的一条导航栏。自愈（平台能力组）是两级：#/settings/selfheal 板块列表 + 定时任务，#/settings/selfheal/<板块> 板块详情。
 * 顶部先分「平台设置 / 应用设置」两栏（页内标签：扁平，只有选中项带液态玻璃，手机上左右滑也能切）：
 * - 平台设置目录按用途分组，不设单独的分组定位条。
 *   - 智能球：会话及回复 / 能力增强（服务连接、技能）/ 通知。
 *   - 产物库：分类管理 / 可选应用。
 *   - 通用：深色模式 / 语言 / 设备权限 / 网络及设备。
 *   - 运行时与账户：运行时接入 / 登录会话 / 迭代升级，按需显示改造合己。
 *   - 平台能力：设计 / 研发 / 安全 / 记忆 / 统计 / 自愈。公开版为「记忆与质量」。
 *     服务连接是服务（GitHub、Cloudflare…）的连接账号；连接方式（CLI / MCP / API）只是标签，MCP 不单列。「语言」（v4.36）选界面语言，也决定平台注入给 AI 的提示语言。
 * - 应用设置：各产物自己的设置，先列应用，再进单个应用。
 * 旧地址（#/settings/cache、navmode、sessionlist、capabilities、auth、noticeservice、connections、errorstats、codexreset 等）由 app.js 重定向到合并后的页；
 * 调用记录是「能力增强」下的二级页；安装历史在 #/settings/appversion/installs。
 */
// 多语言（v4.36）：正式页面由 i18n.js 提供 _t；单独加载本文件时（测试）退回原文。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
(function () {
  // 分组顺序即目录顺序：同组条目连续排列，目录里先出组名再出条目。
  const SCOPES = [
    { id: "platform", label: _t("平台设置"), href: "#/settings" },
    { id: "apps", label: _t("应用设置"), href: "#/settings/application" },
  ];
  const GROUPS = [
    { id: "orb", label: _t("智能球") },
    { id: "library", label: _t("产物库") },
    { id: "general", label: _t("通用") },
    { id: "runtime", label: _t("运行时与账户") },
    { id: "harness", label: _t("平台能力") },
  ];
  // 每一项的说明都是详情页里的一个关键状态（通知/截图/连接/登录、缓存与回复、入口数、线上版本、记录开关），
  // 读不到状态时退回原来的静态描述，所以目录在脚本没加载完时也不会空着。
  // 单项组的条目名 = 组名；show 返回 false 的条目不进目录，地址也回到目录（平台 APP 版本只在 Android 客户端里有）。
  // 目录每项左侧的图标在 app-icons.js（通知服务等处共用同一份）；脚本没加载到时不画图形。
  const NAV_ICONS = window.piAppIcons?.settings || {};
  // 每一行的说明只讲「这页能做什么」，是不随数据变的固定文案（行高不跳、不给数据当喇叭）；
  // 真状态（未开启 / 待登录 / 待确认 / 有新版本 / 已连接 / 跟随系统）走右侧徽标，见 navState()。
  const SECTIONS = [
    { id: "reply", group: "orb", label: _t("会话及回复"), desc: _t("会话列表、消息展示与缓存") },
    { id: "enhancement", group: "orb", label: _t("能力增强"), desc: _t("服务连接与技能") },
    // 推送、通知服务会话、页面内提示合在一页；系统通知权限也并进推送总开关那一行。
    { id: "notifications", group: "orb", label: _t("通知"), desc: _t("推送、通知会话与页面内提示") },
    { id: "collections", group: "library", label: _t("分类管理"), desc: _t("新建、改名、合并与排序") },
    { id: "apps", group: "library", label: _t("可选应用"), desc: _t("可选应用开关，基础应用常开") },
    { id: "theme", group: "general", label: _t("深色模式"), desc: _t("浅色、深色或跟随系统") },
    { id: "language", group: "general", label: _t("语言"), desc: _t("界面语言与 AI 回复语言") },
    // 原「授权」：通知权限挪去通知页后只剩设备权限。
    { id: "permissions", group: "general", label: _t("设备权限"), desc: _t("剪贴板、相册与屏幕方向") },
    { id: "remote", group: "general", label: _t("网络及设备"), desc: _t("扫码配对手机，端到端加密访问") },
    { id: "runtimes", group: "runtime", label: _t("运行时接入"), title: _t("运行时配置"), desc: _t("连接检查与模型") },
    { id: "login", group: "runtime", label: _t("登录会话"), desc: _t("查看登录设备，管理登录会话") },
    { id: "upgrades", group: "runtime", label: _t("迭代升级"), desc: _t("新稳定版检测与更新记录") },
    { id: "selfmod", group: "runtime", label: _t("改造合己"), desc: _t("本地改造、交付队列与升级兼容报告"), show: localCustomization },
    // 平台能力组：统计会跳出设置页，名字后带 ↗。
    // 公开版（Homebrew）只留「记忆」和合并入口「质量与安全」，其余收进质量与安全二级页（需求 v4.35）。
    { id: "designharness", group: "harness", label: _t("设计"), desc: _t("基础规范、Loop 与核心文件"), show: () => !isPublic() },
    { id: "devharness", group: "harness", label: _t("研发"), desc: _t("改动进度、卡点与返工"), show: () => !isPublic() },
    { id: "securityharness", group: "harness", label: _t("安全"), desc: _t("可逆脱敏、规则词库与防护链路"), show: () => !isPublic() },
    { id: "memoryharness", group: "harness", label: _t("记忆"), desc: _t("公共记忆、待拍板、成效与配置") },
    { id: "stats", group: "harness", label: _t("统计"), desc: _t("消耗、会话、部署的趋势与拆解"), href: "#/stats", external: true, show: () => !isPublic() },
    { id: "selfheal", group: "harness", label: _t("自愈"), desc: _t("夜间检查、分层与待处理"), show: () => !isPublic() },
    { id: "quality", group: "harness", label: _t("质量与安全"), desc: _t("设计、安全、统计与自愈"), show: () => isPublic() },
  ];
  /** 公开版：实例类型由 route-loader 首帧读到（Cookie / 缓存）。 */
  function isPublic() { return window.piApps?.edition?.() === "homebrew"; }
  // 公开版「质量与安全」二级页里的条目。研发（部署进度、门禁返工）要等「改造合己」上线后才对公开版有意义，先不放。
  const QUALITY_ITEMS = ["designharness", "securityharness", "stats", "selfheal"];
  const QUALITY_DESC = { designharness: _t("界面规范与检查"), securityharness: _t("脱敏规则与防护"), stats: _t("消耗与会话的趋势"), selfheal: _t("夜间检查与待处理") };
  const inQuality = (id) => isPublic() && QUALITY_ITEMS.includes(id);
  /** 分组名：公开版只显示记忆与质量。 */
  function groupMeta(id) {
    const meta = GROUPS.find((g) => g.id === id);
    return id === "harness" && isPublic() ? { ...meta, label: _t("记忆与质量") } : meta;
  }
  // 旧分组 ID 兼容映射（除了 app.js 路由重定向，也保护直接设置 ui.settings.section 的场景）。
  const SECTION_ALIAS = { memory: "memoryharness", scheduled: "selfheal", cache: "reply", navmode: "reply", sessionlist: "reply", auth: "login", capabilities: "notifications", noticeservice: "notifications" };
  // 二级页：不在目录里出现，只能从父页进入（返回也回到父页）。
  const SUBS = {
    maildigest: { parent: "enhancement", label: _t("邮件日报") },
    connectionaudit: { parent: "enhancement", label: _t("使用记录") },
  };
  /** 二级页的父页：固定的 SUBS，加上公开版收进「质量与安全」的条目。 */
  function subOf(id) {
    if (SUBS[id]) return SUBS[id];
    if (inQuality(id)) return { parent: "quality", label: SECTIONS.find((x) => x.id === id)?.label || "" };
    return null;
  }
  const visibleSections = () => SECTIONS.filter((item) => !item.show || item.show());

  /**
   * 目录行右侧的状态徽标（设计稿 A）：只放真状态，没有状态就不放。
   * 中性描边表示「还没开，但不一定是错」，红色只留给真错误（这里一条都不给红）。
   */
  function navState(item) {
    switch (item.id) {
      case "selfmod": return custom.data?.report && !custom.data.report.deferred ? { label: _t("待确认"), tone: "warn" } : null;
      case "notifications":
        return pendingNotifications().length ? { label: _t("推送未开启"), short: _t("未开启"), tone: "warn" } : null;
      case "permissions":
        return pendingPermissions().length ? { label: _t("未开启"), tone: "warn" } : null;
      case "upgrades":
        // APP 自己那颗 .pi-new-version 芯片已经带「新版本」文案，不重复；这里只报 runtime 的新稳定版。
        return runtimeUpdatesAlerts().length ? { label: _t("有新版本"), tone: "warn" } : null;
      case "runtimes": {
        const profiles = typeof ui === "undefined" ? null : ui.rt?.profiles;
        if (!Array.isArray(profiles) || !profiles.length) return null;
        const login = profiles.filter((p) => p && p.state === "needs-login").length;
        return login ? { label: _t("{login} 个待登录", { login }), short: _t("待登录"), tone: "warn" } : null;
      }
      case "remote": {
        const r = state().remote;
        if (!r) return null;
        const devices = (r.devices || []).filter((d) => !d.revokedAt).length;
        return r.enabled ? { label: _t("已连接"), tone: "ok" } : { label: _t("未开启"), tone: "warn" };
      }
      case "theme": {
        const mode = window.piTheme?.mode?.() || "system";
        return { label: mode === "dark" ? _t("深色") : mode === "light" ? _t("浅色") : _t("跟随系统"), tone: "info" };
      }
      case "language":
        return { label: languageLabel(window.i18n?.mode?.() || "system"), tone: "info" };
      case "securityharness": {
        const cfg = typeof ui === "undefined" ? null : ui.securityHarnessConfig;
        return cfg && cfg.enabled === false ? { label: _t("已关闭"), tone: "warn" } : null;
      }
      default:
        return null;
    }
  }
  // 通知：push 是否开着、几个轻提示场景开着；通知服务场景数在详情页里管。
  // 授权：设备权限开关与系统权限状态（登录会话自己一条，不在这一页）。
  // 会话及回复：会话列表、回复展示、会话缓存与 PC 用量栏置顶的状态。
  // 会话列表快捷栏使用本机设置。
  const SESSION_QUICK_KEY = "pi-agent:quick-nav:v1";
  // 列表最底弱化的「最近」一行：本机键 pi.rt.recentHidden，runtime-directory.js 没加载时这里直接读写同一份键并广播同一事件
  const SESSION_RECENT_KEY = "pi.rt.recentHidden";
  function sessionRecentVisible() {
    if (typeof window.piRtRecent?.hidden === "function") return window.piRtRecent.hidden() !== true;
    try { return localStorage.getItem(SESSION_RECENT_KEY) !== "true"; } catch { return true; }
  }
  function setSessionRecentVisible(on) {
    if (typeof window.piRtRecent?.setHidden === "function") return window.piRtRecent.setHidden(!on) !== true;
    try { if (on) localStorage.removeItem(SESSION_RECENT_KEY); else localStorage.setItem(SESSION_RECENT_KEY, "true"); } catch { /* 存不下就只对本次生效 */ }
    window.dispatchEvent(new CustomEvent("pi-rt-recent-change", { detail: { hidden: !on } }));
    return !!on;
  }
  // 会话列表「按文件夹分组」：本机键 pi.rt.folderGrouping，默认关闭（平铺展示）
  const SESSION_FOLDER_GROUPING_KEY = "pi.rt.folderGrouping";
  function sessionFolderGroupingEnabled() {
    if (typeof window.piRtFolderGrouping?.enabled === "function") return window.piRtFolderGrouping.enabled() === true;
    try { return localStorage.getItem(SESSION_FOLDER_GROUPING_KEY) === "true"; } catch { return false; }
  }
  function setSessionFolderGroupingEnabled(on) {
    if (typeof window.piRtFolderGrouping?.setEnabled === "function") return window.piRtFolderGrouping.setEnabled(!!on) === true;
    try { if (on) localStorage.setItem(SESSION_FOLDER_GROUPING_KEY, "true"); else localStorage.removeItem(SESSION_FOLDER_GROUPING_KEY); } catch { /* 存不下就只对本次生效 */ }
    window.dispatchEvent(new CustomEvent("pi-rt-folder-grouping-change", { detail: { enabled: !!on } }));
    return !!on;
  }
  function sessionQuickNavVisible() {
    if (typeof window.piNavMode?.quickNavVisible === "function") return window.piNavMode.quickNavVisible() !== false;
    try { return localStorage.getItem(SESSION_QUICK_KEY) !== "hidden"; } catch { return true; }
  }
  function setSessionQuickNavVisible(on) {
    if (typeof window.piNavMode?.setQuickNav === "function") return window.piNavMode.setQuickNav(!!on) !== false;
    try { if (on) localStorage.removeItem(SESSION_QUICK_KEY); else localStorage.setItem(SESSION_QUICK_KEY, "hidden"); } catch { /* 存不下就只对本次生效 */ }
    window.dispatchEvent(new CustomEvent("pi-quick-nav-change", { detail: { visible: !!on } }));
    return !!on;
  }
  // 运行时优先级：决定会话区域（列表额度卡、新建会话、筛选条）同档内的展示顺序，跨设备同步（挂在新建会话偏好接口）。
  // runtime.js 未加载的独立单测场景下，直接读写同一份本机缓存键并调用同一接口。
  const RT_PREFERENCES_KEY = "pi-agent.runtime-chat.preferences.v1";
  const RT_PRIORITY_DEFAULT = ["codex", "antigravity", "qodercn", "pi"];
  const RT_PRIORITY_LABELS = { codex: "Codex", antigravity: "Antigravity", "claude-code": "Claude Code", qodercn: "QoderCN", pi: "Pi" };
  const RT_PRIORITY_GLYPHS = { codex: "◎", "claude-code": "✳", pi: "π", antigravity: "△", qodercn: "Q" };
  let rtPriorityDragging = false;
  function normalizeRuntimePriority(raw) {
    if (typeof window.piRuntimePriority?.normalize === "function") return window.piRuntimePriority.normalize(raw, true);
    const seen = new Set();
    const out = [];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === "string" && RT_PRIORITY_DEFAULT.includes(item) && !seen.has(item)) {
          seen.add(item);
          out.push(item);
        }
      }
    }
    for (const kind of RT_PRIORITY_DEFAULT) {
      if (!seen.has(kind)) {
        seen.add(kind);
        out.push(kind);
      }
    }
    return out;
  }
  function normalizeDisabledRuntimes(raw) {
    if (typeof window.piRuntimePriority?.normalizeDisabled === "function") return window.piRuntimePriority.normalizeDisabled(raw);
    if (!Array.isArray(raw) || !raw.length) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (typeof item === "string" && RT_PRIORITY_DEFAULT.includes(item) && !seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
    if (out.length >= RT_PRIORITY_DEFAULT.length) return out.filter((k) => k !== RT_PRIORITY_DEFAULT[0]);
    return out;
  }
  function runtimePriorityList() {
    if (typeof window.piRuntimePriority?.list === "function") return window.piRuntimePriority.list();
    try {
      const data = JSON.parse(localStorage.getItem(RT_PREFERENCES_KEY) || "null");
      if (data && Array.isArray(data.runtimePriority)) return normalizeRuntimePriority(data.runtimePriority);
    } catch { /* 读取失败退回默认顺序 */ }
    return [...RT_PRIORITY_DEFAULT];
  }
  function disabledRuntimesList() {
    if (typeof window.piRuntimePriority?.disabledList === "function") return window.piRuntimePriority.disabledList();
    try {
      const data = JSON.parse(localStorage.getItem(RT_PREFERENCES_KEY) || "null");
      if (data && Array.isArray(data.disabledRuntimes)) return normalizeDisabledRuntimes(data.disabledRuntimes);
    } catch { /* 读取失败退回全部开启 */ }
    return [];
  }
  function isDefaultRuntimePriority(order = runtimePriorityList(), disabled = disabledRuntimesList()) {
    if (typeof window.piRuntimePriority?.isDefault === "function") return window.piRuntimePriority.isDefault(order, disabled);
    return !disabled.length && order.length === RT_PRIORITY_DEFAULT.length && order.every((kind, i) => kind === RT_PRIORITY_DEFAULT[i]);
  }
  function saveRuntimePriorityConfig({ order, disabled, reset = false }) {
    const s = state();
    s.rtPrioritySyncNote = "";
    const onDone = (synced) => {
      if (synced === false) s.rtPrioritySyncNote = _t("已在本机生效；当前入口暂未同步到服务端。");
      else s.rtPrioritySyncNote = "";
      if (ui.view === "settings" && section() === "reply" && !rtPriorityDragging) renderMain();
    };
    if (reset && typeof window.piRuntimePriority?.reset === "function") {
      return Promise.resolve(window.piRuntimePriority.reset()).then((res) => { onDone(res?.synced); return res; });
    }
    if (!reset && order !== undefined && typeof window.piRuntimePriority?.set === "function") {
      return Promise.resolve(window.piRuntimePriority.set(order)).then((res) => { onDone(res?.synced); return res; });
    }
    if (!reset && disabled !== undefined && typeof window.piRuntimePriority?.setDisabled === "function") {
      return Promise.resolve(window.piRuntimePriority.setDisabled(disabled)).then((res) => { onDone(res?.synced); return res; });
    }
    let prev = {};
    try { prev = JSON.parse(localStorage.getItem(RT_PREFERENCES_KEY) || "null") || {}; } catch { prev = {}; }
    const nextOrder = reset ? null : (order !== undefined ? normalizeRuntimePriority(order) : (Array.isArray(prev.runtimePriority) ? normalizeRuntimePriority(prev.runtimePriority) : null));
    const nextDisabled = reset ? [] : (disabled !== undefined ? normalizeDisabledRuntimes(disabled) : normalizeDisabledRuntimes(prev.disabledRuntimes));
    const nextLocal = {
      version: 1,
      piPermissionPolicyVersion: 1,
      antigravityPermissionPolicyVersion: 1,
      ...(prev.lastRuntimeKind ? { lastRuntimeKind: prev.lastRuntimeKind } : {}),
      lastWorkspace: typeof prev.lastWorkspace === "string" ? prev.lastWorkspace : "",
      ...(nextOrder ? { runtimePriority: nextOrder } : {}),
      ...(nextDisabled.length ? { disabledRuntimes: nextDisabled } : {}),
      drafts: prev.drafts && typeof prev.drafts === "object" ? prev.drafts : {},
    };
    try { localStorage.setItem(RT_PREFERENCES_KEY, JSON.stringify(nextLocal)); } catch { /* 存不下就只对本次生效 */ }
    window.dispatchEvent(new CustomEvent("pi-rt-priority-change", { detail: { order: runtimePriorityList(), disabled: disabledRuntimesList() } }));
    if (typeof api !== "function") return Promise.resolve({ order: runtimePriorityList(), disabled: disabledRuntimesList(), synced: false });
    const body = reset
      ? { runtimePriority: null, disabledRuntimes: null }
      : {
        ...(order !== undefined ? { runtimePriority: nextOrder } : {}),
        ...(disabled !== undefined ? { disabledRuntimes: nextDisabled.length ? nextDisabled : null } : {}),
      };
    return api("/api/runtime-settings/preferences", { method: "PUT", body: JSON.stringify(body) })
      .then((saved) => {
        if (saved && typeof saved === "object") {
          try { localStorage.setItem(RT_PREFERENCES_KEY, JSON.stringify(saved)); } catch { /* 忽略 */ }
          onDone(true);
          return { order: runtimePriorityList(), disabled: disabledRuntimesList(), synced: true };
        }
        onDone(false);
        return { order: runtimePriorityList(), disabled: disabledRuntimesList(), synced: false };
      })
      .catch(() => { onDone(false); return { order: runtimePriorityList(), disabled: disabledRuntimesList(), synced: false }; });
  }
  function saveRuntimePriority(nextOrder) {
    return nextOrder === null ? saveRuntimePriorityConfig({ reset: true }) : saveRuntimePriorityConfig({ order: nextOrder });
  }
  function saveDisabledRuntimes(nextDisabled) {
    return saveRuntimePriorityConfig({ disabled: nextDisabled });
  }
  function hydrateRuntimePriority() {
    const s = state();
    if (s.rtPriorityHydrated || typeof api !== "function") return;
    if (typeof ui !== "undefined" && ui.rt?.settings?.newSessionPreferences) {
      s.rtPriorityHydrated = true;
      return;
    }
    s.rtPriorityHydrated = true;
    void api("/api/runtime-settings").then((res) => {
      if (!res || typeof res !== "object") return;
      if (typeof ui !== "undefined" && ui.rt && typeof ui.rt === "object") {
        ui.rt.settings = res;
        if (typeof rtSyncPreferencesFromServer === "function") {
          rtSyncPreferencesFromServer(res.newSessionPreferences);
          return;
        }
      }
      const serverPrefs = res.newSessionPreferences;
      if (serverPrefs && serverPrefs.version === 1 && serverPrefs.drafts && typeof serverPrefs.drafts === "object") {
        const before = `${runtimePriorityList().join(",")}|${disabledRuntimesList().join(",")}`;
        try { localStorage.setItem(RT_PREFERENCES_KEY, JSON.stringify(serverPrefs)); } catch { /* 忽略 */ }
        const after = `${runtimePriorityList().join(",")}|${disabledRuntimesList().join(",")}`;
        if (after !== before && ui.view === "settings" && section() === "reply" && !rtPriorityDragging) renderMain();
      }
    }).catch(() => { /* 离线或未授权时沿用本机缓存 */ });
  }
  // 别的页 / 另一个标签页改了开关或优先级：设置页跟着更新，不刷出不一致的显示
  for (const [event, apply] of [["pi-rt-recent-change", () => { const box = document.querySelector("[data-session-recent-settings] input[role='switch']"); if (box) box.checked = sessionRecentVisible(); }],
    ["pi-rt-folder-grouping-change", () => { const box = document.querySelector("[data-session-folder-grouping-settings] input[role='switch']"); if (box) box.checked = sessionFolderGroupingEnabled(); }],
    ["pi-quick-nav-change", () => { const box = document.querySelector("[data-quick-nav-settings] input[role='switch']"); if (box) box.checked = sessionQuickNavVisible(); }],
    ["pi-rt-priority-change", () => { if (!rtPriorityDragging && typeof ui !== "undefined" && ui.view === "settings" && section() === "reply") renderMain(); }]]) {
    window.addEventListener(event, apply);
  }
  // 外部资源：先报服务数量，再报有多少个服务的状态还没确认（凭据未验证、最近调用失败、额度读不到）。
  // 平台记忆：条数来自记忆面板自己读到的列表（没读过就退回静态描述）。
  // 应用：先报有多少个可选应用开着；还没读到时退回静态说明，目录不会空着。
  // 应用开关：读取服务端当前状态；切换后整份落到服务端，再由 route-loader 缓存并刷新页面，入口与模块按新状态重新装配。
  // 多语言（v4.36）：可选应用的名称与一句话说明由服务端清单按中文给出，界面上显示时过 _t()；
  // 交给 piApps.commit 的仍是原始清单（它按原文比对清单有没有变）。
  const localizeAppsView = (view) => (view && Array.isArray(view.apps)
    ? { ...view, apps: view.apps.map((app) => ({ ...app, name: app.name ? _t(app.name) : app.name, description: app.description ? _t(app.description) : app.description,
      alsoOff: (app.alsoOff || []).map((name) => _t(name)), needs: (app.needs || []).map((name) => _t(name)) })) }
    : view);
  async function loadApps() {
    const s = state();
    s.appsLoaded = true;
    try { s.appsView = localizeAppsView(await api("/api/apps")); s.appsError = ""; }
    catch (error) { s.appsError = error?.message || _t("读取应用列表失败"); }
    if (ui.view === "settings" && (section() === "apps" || section() === "application")) renderMain();
  }
  async function toggleApp(app, enabled) {
    const s = state();
    s.appsBusy = app.id; s.appsError = "";
    renderMain();
    try {
      const view = await api(`/api/apps/${encodeURIComponent(app.id)}`, { method: "PUT", body: JSON.stringify({ enabled }) });
      s.appsView = localizeAppsView(view);
      announce(enabled ? _t("已打开{name}", { name: app.name }) : _t("已关闭{name}，数据保留", { name: app.name }));
      // 入口和路由模块在启动时装配：清单变了就刷新一次页面（commit 内部判断，没变不刷新）。
      window.piApps?.commit?.(view);
    } catch (error) { s.appsError = error?.message || _t("保存失败，请重试"); }
    finally { s.appsBusy = ""; if (ui.view === "settings" && (section() === "apps" || section() === "application")) renderMain(); }
  }
  function appsSection() {
    const s = state();
    if (!s.appsLoaded) void loadApps();
    const view = s.appsView;
    const intro = h("div", { class: "settings-page-intro", "data-apps-intro": "" },
      h("p", { class: "settings-note" }, _t("会话、群聊、记忆、产物和设置是基础应用，始终开启。下面是可选应用：关闭后入口和功能隐藏、后台任务停止，已有数据都保留，随时可以重新打开。")),
      h("section", { class: "card settings-rows" },
        s.appsError ? h("p", { class: "field-error", role: "alert" }, s.appsError,
          h("button", { type: "button", class: "btn small", onclick: () => { s.appsError = ""; void loadApps(); } }, _t("重试"))) : null,
        !view && !s.appsError ? skeletonRows(3, _t("正在读取应用列表…")) : null,
        view && !view.apps.length ? h("p", { class: "settings-note" }, _t("这个版本没有可开关的可选应用。")) : null,
        ...(view?.apps || []).map((app) => {
          const control = h("input", { type: "checkbox", role: "switch", class: "settings-switch", "aria-label": app.name, checked: app.enabled, disabled: !!s.appsBusy,
            onchange: (event) => { event.target.checked = app.enabled; void toggleApp(app, !app.enabled); } });
          const notes = [
            app.alsoOff.length ? _t("关闭后「{v1}」也会一起关闭。", { v1: app.alsoOff.join(_t("、")) }) : "",
            !app.enabled && app.needs.length ? _t("打开时会一并打开「{v1}」。", { v1: app.needs.join(_t("、")) }) : "",
          ].filter(Boolean);
          return settingsRow(app.name, [app.description, ...notes].filter(Boolean).join(" "), control, {
            cls: s.appsBusy === app.id ? "is-busy" : "",
            attrs: { "data-app-switch": app.id },
          });
        })));
    return [intro];
  }
  // 应用设置：各产物自己的设置。先列已启用的应用，再进单个应用。
  // 现在真正存在应用内部的设置只有两处（通讯录的数据权限与同步范围、X 浏览器的采集设置），
  // 所以这里先给入口和说明；应用以后把自己的设置面板注册进来时，把入口换成面板即可。
  const APP_SETTINGS = {
    notes: [
      { label: _t("日历来源与设置"), hint: _t("待办页的日历 → 更多 → 日历来源与设置（Google / iCloud）"), href: "#/notes", standalone: true },
      { label: _t("笔记分类"), hint: _t("新建、改名、合并笔记分类，已归档的笔记跟着走"), href: "#/notes/categories" },
    ],
    communications: [{ label: _t("同步与权限"), hint: _t("通讯录页的「同步与权限」：逐项授权、采集范围、立即同步"), href: "#/communications" }],
    "web-x": [{ label: _t("采集设置"), hint: _t("AI 浏览器右上角齿轮：采集范围、停留时长与站点"), href: "#/web-x" }],
  };
  const appSettingsOf = (id) => APP_SETTINGS[id] || [];
  function appSettingsHint(app) {
    const entries = appSettingsOf(app.id);
    return entries.length ? `${entries.map((entry) => entry.label).join(_t("、"))}` : _t("还没有单独的设置项");
  }
  /**
   * 应用设置的清单 = 产物区导航里真的出现的产物（用户自己排过序、改过名字，所以名字读渲染后的标签）。
   * 优先问 piNav（顺序与自定义名都在它手里），没加载就直接读导航 DOM，再退到可选应用清单。
   */
  function appsForSettings() {
    let nav = [];
    try { nav = window.piNav?.apps?.() || []; } catch { nav = []; }
    if (nav.length) return nav.map((app) => ({ id: app.id, name: app.name, description: app.title, icon: app.icon || null }));
    const dom = [...document.querySelectorAll(".tabs .tab[data-app][data-view], #nav-more .tab[data-app][data-view]")]
      .filter((el) => !el.hasAttribute("data-offline"))
      .map((el) => ({ id: el.dataset.view, name: el.querySelector(".tab-label")?.textContent?.trim() || el.dataset.view, description: el.title, icon: el.querySelector("svg")?.cloneNode(true) || null }));
    if (dom.length) return dom;
    const view = state().appsView;
    return (view?.apps || []).filter((app) => app.enabled).map((app) => ({ id: app.id, name: app.name }));
  }
  function appSettingsLinks() {
    const s = state();
    if (!s.appsLoaded) void loadApps();
    const view = s.appsView;
    let nav = [];
    try { nav = window.piNav?.apps?.() || []; } catch { nav = []; }
    if (!nav.length && !view) {
      return s.appsError
        ? [h("p", { class: "field-error", role: "alert" }, s.appsError,
          h("button", { type: "button", class: "btn small", onclick: () => { s.appsError = ""; void loadApps(); } }, _t("重试")))]
        : [skeletonRows(4, _t("正在读取应用…"))];
    }
    const apps = appsForSettings();
    if (!apps.length) return [h("p", { class: "muted small" }, _t("没有已启用的应用。先到「平台设置 → 可选应用」打开需要的应用。"))];
    const current = currentAppId();
    // 没有独立设置的应用整行降级：灰字、没有箭头、点不进去（点进去也是空页，等于骗一次点击）。
    return apps.map((app) => {
      const entries = appSettingsOf(app.id);
      if (!entries.length) {
        return h("div", {
            class: "settings-nav-item is-empty",
            "data-settings-app": app.id,
            "data-settings-app-empty": "",
            "aria-disabled": "true",
          },
          appNavIcon(app),
          h("span", { class: "settings-nav-text" },
            h("span", { class: "settings-nav-head" }, h("span", { class: "settings-nav-label" }, app.name)),
            h("span", { class: "settings-nav-hint" }, _t("开关在应用页里"))),
          h("span", { class: "settings-nav-state is-info" }, _t("无需设置")));
      }
      return h("a", {
          class: `settings-nav-item${app.id === current ? " on" : ""}`,
          href: `#/settings/application/${app.id}`,
          "data-settings-app": app.id,
          ...(app.id === current ? { "aria-current": "page" } : {}),
        },
        appNavIcon(app),
        h("span", { class: "settings-nav-text" },
          h("span", { class: "settings-nav-head" }, h("span", { class: "settings-nav-label" }, app.name)),
          h("span", { class: "settings-nav-hint" }, appSettingsHint(app))),
        h("span", { class: "settings-nav-arrow", "aria-hidden": "true" }, "›"));
    });
  }
  /** 应用条目的图标：用产物区自己的图标，没有就用四宫格占位。 */
  function appNavIcon(app) {
    const box = document.createElement("span");
    box.className = "settings-nav-icon";
    box.setAttribute("aria-hidden", "true");
    if (app.icon) {
      const icon = app.icon.cloneNode(true);
      // 产物区自己的图标带 .tab-icon（那里控制显隐与 22px 尺寸），拿进来要去掉，尺寸交给目录样式。
      icon.classList?.remove("tab-icon");
      icon.removeAttribute?.("width"); icon.removeAttribute?.("height");
      box.append(icon);
    }
    else box.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${NAV_ICONS.apps}</svg>`;
    return box;
  }
  // 应用设置首页：PC 上靠左侧目录进入单个应用，手机目录就是这一页；没有选应用时给一句说明。
  function applicationSection() {
    const appId = currentAppId();
    if (!appId) {
      return h("section", { class: "card settings-card", "data-app-settings-empty": "" },
        h("h2", {}, _t("应用设置")),
        h("p", { class: "muted small" }, _t("选择左侧（手机上在目录里）的一个应用，看它自己的设置。平台级的开关在「平台设置」里。")));
    }
    if (!state().appsLoaded) void loadApps();
    const app = appsForSettings().find((item) => item.id === appId);
    if (!app) {
      if (!state().appsLoaded) return skeletonRows(3, _t("正在读取应用…"));
      return h("section", { class: "card settings-card", "data-app-settings-missing": "" },
        h("p", { class: "muted small" }, _t("没有这个应用，或它已经被关闭。")),
        h("a", { class: "btn small", href: "#/settings/application" }, _t("回到应用设置")));
    }
    const entries = appSettingsOf(app.id);
    return [
      h("section", { class: "card settings-card", "data-app-settings-intro": app.id },
        h("h2", {}, app.name),
        h("p", { class: "muted small" }, app.description)),
      entries.length
        ? h("section", { class: "card settings-card", "data-app-settings-list": app.id },
          h("h2", {}, _t("设置")),
          ...entries.map((entry) => h("a", { class: "settings-app-setting-row", href: entry.href, onclick: entry.standalone ? () => { ui.notesStandaloneOnce = true; } : null },
            h("span", {}, h("strong", {}, entry.label), h("span", { class: "muted small" }, entry.hint)),
            h("span", { class: "settings-nav-arrow", "aria-hidden": "true" }, "›"))))
        : h("section", { class: "card settings-card", "data-app-settings-none": app.id },
          h("h2", {}, _t("设置")),
          h("p", { class: "muted small" }, _t("这个应用还没有单独的设置项：它的用法和开关都在应用页里。"))),
    ];
  }
  function runtimePriorityIcon(kind) {
    if (typeof rtRuntimeBrandIcon === "function") return rtRuntimeBrandIcon(kind);
    const logoId = kind === "codex" ? "codexmark" : kind === "claude-code" ? "claude" : kind === "antigravity" ? "gemini" : "";
    if (logoId && typeof piLogoSrc === "function") {
      return h("span", { class: `rt-glyph rt-glyph-brand ${kind}`, "aria-hidden": "true" },
        h("img", { class: "rt-glyph-logo", src: piLogoSrc(logoId), alt: "" }));
    }
    return h("span", { class: `rt-glyph ${kind}`, "aria-hidden": "true" }, RT_PRIORITY_GLYPHS[kind] || "·");
  }
  function runtimePriorityGripIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = '<circle cx="5.5" cy="3.5" r="1.2" fill="currentColor"/><circle cx="10.5" cy="3.5" r="1.2" fill="currentColor"/><circle cx="5.5" cy="8" r="1.2" fill="currentColor"/><circle cx="10.5" cy="8" r="1.2" fill="currentColor"/><circle cx="5.5" cy="12.5" r="1.2" fill="currentColor"/><circle cx="10.5" cy="12.5" r="1.2" fill="currentColor"/>';
    return svg;
  }
  function runtimePriorityBlock() {
    hydrateRuntimePriority();
    const order = runtimePriorityList();
    const disabledList = disabledRuntimesList();
    const disabledSet = new Set(disabledList);
    const enabledCount = order.filter((k) => !disabledSet.has(k)).length;
    const isDefault = isDefaultRuntimePriority(order, disabledList);
    const syncNote = state().rtPrioritySyncNote || "";
    const commit = (nextOrder, focusSelector) => {
      void saveRuntimePriority(nextOrder);
      renderMain();
      if (focusSelector) {
        requestAnimationFrame(() => { document.querySelector(focusSelector)?.focus(); });
      }
    };
    const commitToggle = (kind, label, wantEnabled) => {
      if (!wantEnabled && enabledCount <= 1) return;
      const next = new Set(disabledList);
      if (wantEnabled) next.delete(kind);
      else next.add(kind);
      void saveDisabledRuntimes([...next]);
      if (typeof announce === "function") announce(wantEnabled ? _t("已启用 {label}", { label }) : _t("已停用 {label}", { label }));
      renderMain();
      requestAnimationFrame(() => {
        document.querySelector(`.rt-priority-row[data-runtime="${kind}"] [data-priority-toggle="${kind}"]`)?.focus();
      });
    };
    const move = (index, delta) => {
      const target = index + delta;
      if (target < 0 || target >= order.length) return;
      const next = [...order];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      const dir = (delta < 0 && target === 0) ? "down" : (delta > 0 && target === next.length - 1) ? "up" : (delta < 0 ? "up" : "down");
      commit(next, `.rt-priority-row[data-runtime="${item}"] [data-priority-move="${dir}"]`);
    };
    const list = h("div", { class: "rt-priority-list", role: "list", "aria-label": _t("运行时优先级") });
    const updateLiveRanks = () => {
      const rows = list.querySelectorAll(".rt-priority-row");
      let activeRank = 0;
      rows.forEach((el) => {
        const rank = el.querySelector(".rt-priority-rank");
        if (!rank) return;
        rank.textContent = el.classList.contains("is-disabled") ? "—" : String(++activeRank);
      });
    };
    let activeRank = 0;
    const rows = order.map((kind, index) => {
      const label = RT_PRIORITY_LABELS[kind] || kind;
      const isDisabled = disabledSet.has(kind);
      const isLastEnabled = !isDisabled && enabledCount <= 1;
      const rankText = isDisabled ? "—" : String(++activeRank);
      const grip = h("span", {
        class: "rt-priority-grip",
        title: _t("按住拖动排序"),
        "aria-hidden": "true",
        "data-priority-handle": kind,
      }, runtimePriorityGripIcon());
      const toggle = h("input", {
        type: "checkbox",
        role: "switch",
        class: "settings-switch sm rt-priority-switch",
        "data-priority-toggle": kind,
        checked: !isDisabled,
        disabled: isLastEnabled,
        "aria-label": _t("启用 {label}", { label }),
        title: isLastEnabled ? _t("至少保留 1 个开启的运行时") : _t("启用 {label}", { label }),
        onchange: (ev) => {
          const checked = !!ev.currentTarget.checked;
          if (!checked && enabledCount <= 1) { ev.currentTarget.checked = true; return; }
          commitToggle(kind, label, checked);
        },
      });
      const row = h("div", {
        class: `rt-priority-row${isDisabled ? " is-disabled" : ""}`,
        role: "listitem",
        "data-runtime": kind,
        "data-enabled": isDisabled ? "false" : "true",
      },
        grip,
        h("span", { class: "rt-priority-rank", "aria-hidden": "true" }, rankText),
        runtimePriorityIcon(kind),
        h("span", { class: "rt-priority-label" },
          h("span", { class: "rt-priority-name" }, label),
          isDisabled ? h("span", { class: "rt-priority-status" }, _t("已停用")) : null),
        h("div", { class: "rt-priority-actions" },
          h("button", {
            type: "button", class: "rt-priority-btn", "data-priority-move": "up",
            disabled: index === 0, "aria-label": _t("上移 {label}", { label }), title: _t("上移 {label}", { label }),
            onclick: () => move(index, -1),
          }, "↑"),
          h("button", {
            type: "button", class: "rt-priority-btn", "data-priority-move": "down",
            disabled: index === order.length - 1, "aria-label": _t("下移 {label}", { label }), title: _t("下移 {label}", { label }),
            onclick: () => move(index, 1),
          }, "↓"),
          toggle));
      grip.addEventListener("pointerdown", (ev) => {
        if (ev.pointerType === "mouse" && ev.button !== 0) return;
        ev.preventDefault();
        rtPriorityDragging = true;
        const startOrder = [...list.querySelectorAll(".rt-priority-row")].map((el) => el.dataset.runtime);
        row.classList.add("is-dragging");
        list.classList.add("is-sorting");
        try { grip.setPointerCapture?.(ev.pointerId); } catch { /* 某些环境不支持 */ }
        const onMove = (moveEv) => {
          const siblings = [...list.querySelectorAll(".rt-priority-row")].filter((el) => el !== row);
          let before = null;
          for (const sib of siblings) {
            const rect = sib.getBoundingClientRect();
            if (moveEv.clientY < rect.top + rect.height / 2) {
              before = sib;
              break;
            }
          }
          if (before) {
            if (row.nextElementSibling !== before) list.insertBefore(row, before);
          } else if (list.lastElementChild !== row) {
            list.append(row);
          }
          updateLiveRanks();
        };
        const finish = (cancelled) => {
          window.removeEventListener("pointermove", onMove, true);
          window.removeEventListener("pointerup", onUp, true);
          window.removeEventListener("pointercancel", onCancel, true);
          row.classList.remove("is-dragging");
          list.classList.remove("is-sorting");
          rtPriorityDragging = false;
          if (cancelled) { renderMain(); return; }
          const nextOrder = [...list.querySelectorAll(".rt-priority-row")].map((el) => el.dataset.runtime);
          if (nextOrder.join(",") !== startOrder.join(",")) commit(nextOrder);
          else renderMain();
        };
        const onUp = () => finish(false);
        const onCancel = () => finish(true);
        window.addEventListener("pointermove", onMove, true);
        window.addEventListener("pointerup", onUp, true);
        window.addEventListener("pointercancel", onCancel, true);
      });
      return row;
    });
    list.append(...rows);
    return [
      h("div", { class: "settings-group-head" },
        h("div", { class: "settings-group-label" }, _t("运行时优先级")),
        h("button", {
          type: "button", class: "rt-priority-reset", "data-priority-reset": "",
          disabled: isDefault,
          onclick: () => commit(null),
        }, _t("恢复默认"))),
      h("section", { class: "card settings-rows rt-priority-card", "data-runtime-priority-settings": "" },
        list,
        h("p", { class: "settings-note rt-priority-foot" }, _t("决定可用运行时及在新建会话、额度卡、筛选条和自动调度中的展示顺序（跨设备同步）；无额度或未就绪仍会自动后置，至少保留 1 个开启。")),
        syncNote ? h("p", { class: "settings-note rt-priority-sync-warn", role: "status" }, syncNote) : null),
    ];
  }
  // 服务端开关，不能用本机缓存推断授权。每次进入设置页重新读取，保存失败时保留上次确认的状态。
  async function syncAutoDeploy(enabled) {
    const s = state();
    if (s.autoDeployBusy) return;
    s.autoDeployBusy = true;
    s.autoDeployError = "";
    const saving = typeof enabled === "boolean";
    try {
      const result = await api("/api/runtime-settings/auto-deploy", saving ? { method: "PUT", body: JSON.stringify({ enabled }) } : {});
      if (typeof result?.enabled !== "boolean") throw new Error();
      s.autoDeploy = result.enabled;
      s.autoDeployAvailable = result.available;
    } catch (error) {
      if (!saving) delete s.autoDeploy;
      s.autoDeployError = error.status === 403 ? _t("当前入口没有部署权限。")
        : saving ? _t("保存失败，请重试。") : _t("无法读取自动部署设置。");
    } finally {
      s.autoDeployBusy = false;
      if (ui.view === "settings" && section() === "reply" && !rtPriorityDragging) renderMain();
    }
  }
  function autoDeployRow() {
    const s = state();
    const desc = s.autoDeployError || (s.autoDeployAvailable === false ? _t("当前服务未提供部署功能。")
      : _t("接入 CI 的项目改完代码后自动提交，检查通过后部署。"));
    const retry = s.autoDeployError && s.autoDeploy === undefined;
    return settingsRow(_t("自动部署"), desc, retry
      ? h("button", { type: "button", class: "btn", onclick: () => void syncAutoDeploy() }, _t("重试"))
      : h("input", {
        type: "checkbox", role: "switch", class: "settings-switch", "aria-label": _t("自动部署"),
        checked: s.autoDeploy === true, disabled: s.autoDeployBusy || s.autoDeploy === undefined || (!s.autoDeploy && !s.autoDeployAvailable),
        onchange: event => {
          const box = event.currentTarget;
          box.disabled = true;
          void syncAutoDeploy(box.checked);
        },
      }), { attrs: { "data-auto-deploy-settings": "" } });
  }

  // 会话及回复：会话列表、运行时优先级、回复展示与会话缓存合并为一页。
  // PC 用量栏只在电脑宽屏生效，手机上不列。
  function replySection() {
    const quick = sessionQuickNavVisible(), recentOn = sessionRecentVisible(), folderGrouping = sessionFolderGroupingEnabled();
    return [
      h("div", { class: "settings-group-label" }, _t("会话列表")),
      settingsRows([
        settingsRow(_t("按文件夹分组"), _t("开启后会话列表按工作目录折叠分组；关闭时直接按最近活跃平铺展示全部会话。"),
          h("input", {
            type: "checkbox", role: "switch", class: "settings-switch", "aria-label": _t("按文件夹分组"),
            checked: folderGrouping,
            onchange: (event) => { setSessionFolderGroupingEnabled(event.currentTarget.checked); renderMain(); },
          }), { attrs: { "data-session-folder-grouping-settings": "" } }),
        settingsRow(_t("最近访问的应用"), _t("会话列表最底下一行弱化的小字：按最近访问时间展示未隐藏的应用和小游戏，最多 3 个，点名字直接打开。关掉后列表到底不显示这一行。"),
          h("input", {
            type: "checkbox", role: "switch", class: "settings-switch", "aria-label": _t("最近访问的应用"),
            checked: recentOn,
            onchange: (event) => { setSessionRecentVisible(event.currentTarget.checked); renderMain(); },
          }), { attrs: { "data-session-recent-settings": "" } }),
        window.piNavMode?.quickNavAvailable?.() === false ? null : settingsRow(_t("顶栏快捷栏（日程 / 待办 / 笔记）"), _t("会话列表上的一行快捷入口：手机在顶栏下方，电脑在列表标题下面。关掉后手机顶栏只剩标题行、列表紧贴上去，电脑上这一行也不显示。"),
          h("input", {
            type: "checkbox", role: "switch", class: "settings-switch", "aria-label": _t("顶栏快捷栏"),
            checked: quick,
            onchange: (event) => { setSessionQuickNavVisible(event.currentTarget.checked); renderMain(); },
          }), { attrs: { "data-quick-nav-settings": "" } }),
        phone.matches ? null : settingsRow(_t("PC 会话列表：用量栏置顶"), _t("只在电脑宽屏上生效：顶部换成三个 runtime 的额度方框，点一下就用它新建会话；双击 Ctrl 不变。"),
          h("input", {
            type: "checkbox", role: "switch", class: "settings-switch", "aria-label": _t("PC 会话列表：用量栏置顶"),
            checked: usageTopEnabled(),
            onchange: event => { setUsageTopEnabled(event.currentTarget.checked); }
          }), { attrs: { "data-usage-top-settings": "" } }),
      ]),
      ...(!isPublic() ? [
        h("div", { class: "settings-group-label" }, _t("部署")),
        settingsRows([autoDeployRow()]),
      ] : []),
      ...runtimePriorityBlock(),
      h("div", { class: "settings-group-label" }, _t("回复展示")),
      settingsRows([
        settingsRow(_t("消息展示"), replyViewDesc(replyView()),
          h("div", { class: "inpage-tabs settings-theme-tabs settings-message-mode-tabs", role: "radiogroup", "aria-label": _t("消息展示") },
            ...REPLY_VIEWS.map(([id, label]) => h("button", {
              type: "button", role: "radio", class: replyView() === id ? "active" : "", "aria-checked": String(replyView() === id), "data-reply-view": id,
              onclick: () => { setReplyView(id); renderMain(); },
            }, label))), { cls: "settings-row-stack", attrs: { "data-reply-view-settings": "" } }),
        settingsRow(_t("原始回复样式"), messageModeDesc(messageMode()),
          h("div", { class: "inpage-tabs settings-theme-tabs settings-message-mode-tabs", role: "radiogroup", "aria-label": _t("原始回复样式") },
            ...MESSAGE_MODES.map(([id, label]) => h("button", {
              type: "button", role: "radio", class: messageMode() === id ? "active" : "", "aria-checked": String(messageMode() === id), "data-message-mode": id,
              onclick: () => { setMessageMode(id); renderMain(); },
            }, label))), { cls: "settings-row-stack", attrs: { "data-message-mode-settings": "" } }),
      ]),
      h("div", { class: "settings-group-label" }, _t("会话缓存")),
      cacheSection(),
      h("p", { class: "settings-note" }, isPublic() ? _t("除「运行时优先级」跨设备同步外，其余开关与缓存均为本机偏好，只保存在这个浏览器。")
        : _t("自动部署和运行时优先级在所有设备上生效，其余设置只保存在这个浏览器。")),
    ];
  }
  // 分类管理：产物页那个半屏面板的独立入口，不复制一套编辑逻辑。
  function collectionsSection() {
    return h("section", { class: "card settings-card", "data-collections-settings": "" },
      h("h2", {}, _t("分类管理")),
      h("p", { class: "muted small" }, _t("产物库的一级、二级分类在这里集中整理：新建、改名、合并与排序。保存后所有设备下次打开产物页时生效。")),
      h("div", { class: "rt-actions" },
        h("button", {
          type: "button", class: "btn primary",
          onclick: () => { window.piArtifactCategoryBrowser?.openManager?.({}); },
        }, _t("打开分类管理"))));
  }
  // 深色模式：和顶栏「夜间」按钮是同一个设置（pi-agent.theme.v1），这里能显式选「跟随系统」。
  function themeMode() {
    return window.piTheme?.mode?.() || "system";
  }
  function setThemeMode(mode) {
    if (typeof window.piTheme?.setMode === "function") return window.piTheme.setMode(mode);
    try {
      if (mode === "dark" || mode === "light") localStorage.setItem("pi-agent.theme.v1", mode);
      else localStorage.removeItem("pi-agent.theme.v1");
    } catch { /* 存不了就只在本页生效 */ }
    if (mode === "dark" || mode === "light") document.documentElement.dataset.theme = mode;
    else delete document.documentElement.dataset.theme;
  }

  function localCustomization() {
    return isPublic() && ["127.0.0.1", "localhost"].includes(location.hostname);
  }
  const custom = { data: null, pending: false, error: "", loaded: 0, timer: null, openSession: false };
  async function readCustomization(action) {
    if (!localCustomization() || custom.pending) return;
    clearTimeout(custom.timer);
    custom.pending = true;
    custom.error = "";
    if (action) renderMain();
    const before = custom.data;
    try {
      const data = await api("/api/local/self-mod", action ? {
        method: "POST", body: JSON.stringify({ action, reportId: before?.report?.id })
      } : {});
      if (!data.version) throw Error();
      custom.data = data;
      if (before && before.boot !== data.boot && section() === "selfmod" && ui.view === "settings") {
        location.reload();
        return;
      }
      if (action === "edit" || action === "migrate") custom.openSession = true;
      if (!data.phase && custom.openSession) {
        custom.openSession = false;
        if (data.session && !data.error && ui.view === "settings" && section() === "selfmod") location.hash = "#/rt/" + encodeURIComponent(data.session);
      }
    } catch {
      custom.error = _t("暂时无法读取改造状态，请刷新重试。");
    } finally {
      custom.loaded = Date.now();
      custom.pending = false;
      if (ui.view === "settings") {
        if (section() === "selfmod" || before?.report?.id !== custom.data?.report?.id) renderMain();
        if (custom.data?.phase || custom.data?.switching) custom.timer = setTimeout(() => {
          if (ui.view === "settings") void readCustomization();
        }, 1200);
      }
    }
  }
  function customSection() {
    const d = custom.data, r = d?.report;
    const button = (id, label, style = "ghost") => h("button", {
      class: "btn " + style, type: "button", "data-custom-action": id,
      disabled: custom.pending || !!d?.phase || d?.switching,
      onclick: () => {
        if (id === "park" && !window.confirm(_t("保留原会话与文件并移出交付队列？"))) return;
        if (id === "discard" && !window.confirm(_t("归档当前改动并切换到新版官方版？"))) return;
        void readCustomization(id);
      }
    }, label);
    const note = (text) => h("p", { class: "muted small" }, text);
    const labels = { tools: _t("准备工具链"), typecheck: _t("类型检查"), tests: _t("相关测试"), build: _t("构建"), smoke: _t("启动检查") };
    const gates = (results) => results && Object.keys(results).length ? h("div", { class: "custom-gates" },
      Object.entries(results).map(([id, result]) => h("span", { class: "small" }, labels[id], " · ", result === "passed" ? _t("通过") : _t("失败")))) : null;
    const errors = { protected: _t("引导器、安装向导和依赖由官方维护，请撤回这些改动。"), idle: _t("还有会话在运行，请等任务结束后重试。"), tools: _t("工具安装失败，请检查网络和磁盘空间后重试。"),
      empty: _t("还没有可交付的改动。"), files: _t("请先移除工作区里的密钥或依赖目录。") };
    const feedback = custom.error || (d?.error ? errors[d.error] || _t("操作未完成，请检查 Git 和本机运行时后重试。") : "");
    if (!d) return [h("p", { role: "status" }, feedback || _t("正在读取…")), feedback && button("", _t("刷新"))];
    const busy = d.switching ? _t("正在切换版本…") : d.phase ? (labels[d.phase] || _t("正在处理")) + "…" : "";
    const needsAI = r && (r.conflicts.length || r.failed && r.failed !== "tools");
    const current = d.active ? _t("定制版 v{v}", { v: d.baseline }) : _t("官方版 v{v}", { v: d.version });
    return [
      h("div", { role: "status", "aria-live": "polite" }, busy || feedback || (d.reason ? _t("定制版启动异常，已回到官方版。本地改动已保留。") : ""),
        custom.error && button("", _t("刷新"))),
      settingsRows([settingsRow(current, d.enabled ? _t("本地改造与官方安装目录分开保存。") : _t("首次开启会安装开发工具。开启和预演不会调用模型。"),
        !d.enabled ? button("enable", _t("开启改造"), "primary") : d.active ? button("rollback", _t("回到官方版")) : d.custom ? button("restore", _t("恢复定制版")) : null)]),
      r && !d.draft ? h("section", { class: "card settings-card custom-panel", "data-custom-report": "" },
        h("h2", {}, _t("升级兼容报告 · v{v}", { v: r.version })),
        note(r.deferred ? _t("已暂缓，当前版本保持不变。") : _t("本次预演未调用模型。")),
        h("b", {}, _t("自动合并 {n} 个文件，冲突 {m} 个", { n: r.merged, m: r.conflicts.length })),
        r.conflicts.map(c => h("div", { class: "custom-file", tabindex: "0" }, c.file, c.hunks ? _t(" · {n} 处，约 {lines} 行", { n: c.hunks, lines: c.lines }) : "")),
        r.conflicts.length ? note(_t("解决冲突后才能运行检查。")) : gates(r.gates),
        r.candidate?.detail && h("pre", { class: "custom-file" }, r.candidate.detail),
        r.failed === "tools" ? note(_t("需联网补齐新版工具后再预演。")) :
          note(_t("预计 {min} 分钟，模型费用约 ${usd}。仅供参考，实际按所选模型计费。", { min: r.estimate.minutes, usd: r.estimate.usd.toFixed(2) })),
        button("migrate", r.failed === "tools" ? _t("安装工具并重新预演") : needsAI ? _t("启动 AI 迁移会话") : _t("升级并迁移我的改动"), "primary"),
        !r.deferred && button("defer", _t("暂缓升级")),
        button("discard", _t("归档改动，改用新版官方版"), "danger")) : null,
      d.enabled && (!r || d.draft) ? h("section", { class: "card settings-card custom-panel" },
        h("h2", {}, _t("交付队列")),
        d.session ? h("a", { href: "#/rt/" + encodeURIComponent(d.session) }, _t("继续改造会话")) : null,
        gates(d.last),
        d.detail && h("pre", { class: "custom-file" }, d.detail),
        d.outdated ? note(_t("官方版本已更新。请先搁置旧草稿，原会话和文件会保留。")) : d.draft ? note(_t("将提交工作区改动，全部检查通过后才切换。")) : null,
        d.outdated ? null : d.session ? button("deliver", _t("检查并启用"), "primary") : d.upgrade && !d.draft ? button("preview", _t("重新预演")) :
          [note(_t("会话将使用当前模型，可能产生费用。")), button("edit", _t("启动改造会话"), "primary")],
        d.draft && button("park", _t("搁置草稿，保留文件"))) : null
    ];
  }

  function themeSection() {
    const mode = themeMode();
    return h("section", { class: "card settings-card", "data-theme-settings": "" },
      h("div", { class: "settings-card-head" }, h("div", {},
        h("h2", {}, _t("深色模式")),
        h("p", { class: "muted small" }, _t("只保存在这个浏览器；选「跟随系统」时随设备的深浅色切换。顶栏的「夜间」按钮也是同一个设置。")))),
      h("div", { class: "inpage-tabs settings-theme-tabs", role: "radiogroup", "aria-label": _t("深色模式") },
        ...[['system', _t('跟随系统')], ['light', _t('浅色')], ['dark', _t('深色')]].map(([id, label]) => h("button", {
          type: "button", role: "radio", class: mode === id ? "active" : "", "aria-checked": String(mode === id), "data-theme-mode": id,
          onclick: () => { setThemeMode(id); renderMain(); },
        }, label))));
  }

  // 语言：本设备的界面语言（heji.locale.v1），也决定平台注入给 AI 的提示用哪种语言。切换后整页重载。
  const LANGUAGE_OPTIONS = [["system", _t("跟随系统")], ["zh-CN", _t("简体中文")], ["en", "English"]];
  function languageLabel(mode) {
    const hit = LANGUAGE_OPTIONS.find(([id]) => id === mode) || LANGUAGE_OPTIONS[0];
    return _t(hit[1]);
  }
  function languageSection() {
    const mode = window.i18n?.mode?.() || "system";
    return h("section", { class: "card settings-card", "data-language-settings": "" },
      h("div", { class: "settings-card-head" }, h("div", {},
        h("h2", {}, _t("语言")),
        h("p", { class: "muted small" }, _t("只保存在这个设备；选「跟随系统」时随设备语言切换。AI 收到的平台提示也会换成同一种语言，回复随之变化。")))),
      h("div", { class: "inpage-tabs settings-theme-tabs", role: "radiogroup", "aria-label": _t("语言") },
        ...LANGUAGE_OPTIONS.map(([id, label]) => h("button", {
          type: "button", role: "radio", class: mode === id ? "active" : "", "aria-checked": String(mode === id), "data-language-mode": id,
          // 每个语言名用它自己的语言写（「English」不翻译），lang 让读屏按对应语言读。
          ...(id === "system" ? {} : { lang: id }),
          onclick: () => { if (window.i18n?.setMode?.(id) === window.i18n?.locale?.()) renderMain(); },
        }, id === "system" ? _t(label) : label))),
      h("p", { class: "muted small" }, _t("切换后页面会重新加载。")));
  }

  // 日程时区（v4.36 · P2 3a）：实例级，所有设备共用。服务端按它算周期日程、全天、提醒时刻、「今天」和 AI 理解的相对时间；
  // 带具体时刻的日程在各设备上按本机时间显示（中文界面固定北京时间）。完整实例默认北京时间，公开版英文默认首次进入设备的时区。
  const deviceTimeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } };
  let scheduleZoneList = null;
  function scheduleZoneOptions(current) {
    if (!scheduleZoneList) {
      try { scheduleZoneList = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []; } catch { scheduleZoneList = []; }
    }
    const list = scheduleZoneList.includes(current) ? scheduleZoneList : [current, ...scheduleZoneList];
    return list.map((zone) => h("option", { value: zone, selected: zone === current }, zone === "Asia/Shanghai" ? _t("北京时间（Asia/Shanghai）") : zone));
  }
  async function loadScheduleZone() {
    const s = state();
    s.schedTzLoaded = true;
    try { s.schedTz = await api("/api/schedule-time-zone"); s.schedTzError = ""; }
    catch (error) { s.schedTzError = error?.message || _t("读取日程时区失败"); }
    if (ui.view === "settings" && section() === "language") renderMain();
  }
  async function saveScheduleZone(timeZone) {
    const s = state();
    s.schedTzBusy = true; s.schedTzError = "";
    renderMain();
    try {
      s.schedTz = await api("/api/schedule-time-zone", { method: "PUT", body: JSON.stringify({ timeZone }) });
      announce(_t("日程时区已改为 {zone}", { zone: timeZone }));
    } catch (error) { s.schedTzError = error?.message || _t("保存失败，请重试"); }
    finally { s.schedTzBusy = false; if (ui.view === "settings" && section() === "language") renderMain(); }
  }
  function scheduleZoneSection() {
    const s = state();
    if (!s.schedTzLoaded) void loadScheduleZone();
    const view = s.schedTz;
    const device = deviceTimeZone();
    return h("section", { class: "card settings-card", "data-schedule-time-zone": "" },
      h("div", { class: "settings-card-head" }, h("div", {},
        h("h2", {}, _t("日程时区")),
        h("p", { class: "muted small" }, _t("待办和日程的周期、全天、提醒时刻和「今天」按这个时区算，AI 理解「明天下午三点」也按它；对这个实例的所有设备生效。带具体时刻的日程在各设备上按本机时间显示。")))),
      view ? h("select", { class: "connection-select", "aria-label": _t("日程时区"), "data-schedule-time-zone-select": "", disabled: !!s.schedTzBusy,
        onchange: (event) => void saveScheduleZone(event.target.value) }, ...scheduleZoneOptions(view.timeZone))
        : !s.schedTzError ? h("p", { class: "muted small" }, _t("读取中…")) : null,
      s.schedTzError ? h("p", { class: "muted small", role: "alert" }, s.schedTzError, " ",
        h("button", { type: "button", class: "btn small", onclick: () => { s.schedTzError = ""; void loadScheduleZone(); } }, _t("重试"))) : null,
      view && device && device !== view.timeZone && window.i18n?.locale?.() !== "zh-CN"
        ? h("p", { class: "muted small", "data-schedule-time-zone-device": "" }, _t("这台设备在 {zone}，和日程时区不同：带时刻的日程按本机时间显示，周期和全天日程按日程时区算。", { zone: device })) : null);
  }

  // 通知服务：通知服务会话里收哪些场景。只管「要不要记进会话」，系统推送各走各的开关；关闭只影响之后的新通知。
  function noticeServiceHint() {
    const view = state().noticesView;
    if (!view) return _t("决定哪些场景进通知服务会话");
    const on = view.scenes.filter((scene) => scene.enabled).length;
    return on === view.scenes.length ? _t("{on} 个场景全部开启", { on }) : _t("{on}/{length} 个场景开启", { on, length: view.scenes.length });
  }
  // 技能：平台技能（仓库 skills/platform）的开关，决定输入框 `/` 菜单里出现哪些。
  // 被关掉的技能对会话来说就像不存在：不出现在菜单里，也不会被展开。
  function skillsHint() {
    const list = state().skills;
    if (!Array.isArray(list) || !list.length) return _t("输入框 / 菜单里出现哪些技能");
    return _t("{length}/{v2} 个技能开启", { length: list.filter((skill) => skill.enabled !== false).length, v2: list.length });
  }
  async function loadSkills() {
    const s = state();
    s.skillsLoaded = true;
    try {
      const data = await api("/api/platform-skills/switches");
      s.skills = Array.isArray(data?.skills) ? data.skills : [];
      s.skillsError = "";
    } catch (error) { s.skillsError = error?.message || _t("读取技能失败"); }
    if (ui.view === "settings" && section() === "skills") renderMain();
  }
  async function toggleSkill(skill, enabled) {
    const s = state();
    s.skillsBusy = skill.id; s.skillsError = "";
    renderMain();
    try {
      const next = await api(`/api/platform-skills/${encodeURIComponent(skill.id)}`, { method: "PUT", body: JSON.stringify({ enabled }) });
      // 服务端返回整份开关表就整份换掉，否则只改这一项。
      if (Array.isArray(next?.skills)) s.skills = next.skills;
      else skill.enabled = enabled;
      announce(enabled ? _t("已开启 {name}", { name: skill.name }) : _t("已关闭 {name}", { name: skill.name }));
    } catch (error) { s.skillsError = error?.message || _t("保存失败，请重试"); }
    finally { s.skillsBusy = ""; if (ui.view === "settings" && section() === "skills") renderMain(); }
  }
  function skillsSection() {
    const s = state();
    if (!s.skillsLoaded) void loadSkills();
    const list = Array.isArray(s.skills) ? s.skills : [];
    const intro = h("div", { class: "settings-page-intro", "data-skills-intro": "" },
      h("p", { class: "settings-note" }, _t("在会话输入框输入对应指令即可调用，关闭后不再出现在快捷菜单中。")),
      h("section", { class: "card settings-rows" },
        s.skillsError ? h("p", { class: "field-error", role: "alert" }, s.skillsError,
          h("button", { type: "button", class: "btn small", onclick: () => { s.skillsError = ""; s.skillsLoaded = false; renderMain(); } }, _t("重试"))) : null,
        !s.skillsLoaded ? skeletonRows(3, _t("正在读取技能…"))
          : !list.length ? h("p", { class: "settings-note" }, _t("这台机器上没有平台技能。")) : null,
        ...list.map((skill) => h("label", { class: `settings-row${s.skillsBusy === skill.id ? " is-busy" : ""}`, "data-skill": skill.id },
          h("div", { class: "settings-row-text" },
            h("div", { class: "connection-title-line" },
              h("b", {}, skill.name),
              h("span", { class: "connection-cmd-chip" }, `/${skill.name}`)),
            skill.description ? h("p", {}, skill.description) : null),
          h("input", {
            type: "checkbox", role: "switch", class: "settings-switch", "aria-label": skill.name,
            checked: skill.enabled !== false, disabled: s.skillsBusy === skill.id,
            onchange: (event) => { event.target.checked = skill.enabled !== false; void toggleSkill(skill, !(skill.enabled !== false)); },
          })))));
    return [intro];
  }

  async function loadNotices() {
    const s = state();
    s.noticesLoaded = true;
    try { s.noticesView = await api("/api/service-notifications/settings"); s.noticesError = ""; }
    catch (error) { s.noticesError = error?.message || _t("读取通知设置失败"); }
    if (ui.view === "settings" && section() === "notifications") renderMain();
  }
  async function toggleNoticeScene(scene, enabled) {
    const s = state();
    s.noticesBusy = scene.id; s.noticesError = "";
    renderMain();
    try {
      s.noticesView = await api(`/api/service-notifications/settings/${encodeURIComponent(scene.id)}`, { method: "PUT", body: JSON.stringify({ enabled }) });
      announce(enabled ? _t("已开启{name}通知", { name: scene.name }) : _t("已关闭{name}通知", { name: scene.name }));
    } catch (error) { s.noticesError = error?.message || _t("保存失败，请重试"); }
    finally { s.noticesBusy = ""; if (ui.view === "settings" && section() === "notifications") renderMain(); }
  }
  // 平台自检与运维类场景：默认收进一行折叠，收起时给开关汇总；没列在这里的场景（含以后新加的）都直接露出。
  const NOTICE_OPS_SCENES = new Set(["memory-pending", "todo-ranking", "error-analysis", "self-heal", "automation-alert", "open-source-release"]);
  /** 折叠行：设置行的长相，整行可点，右侧箭头展开时转 90°。 */
  function settingsFoldRow(title, summary, bodyId, open, onToggle, attrs = {}) {
    return h("button", { type: "button", class: "settings-row settings-fold-row", "aria-expanded": String(!!open), "aria-controls": bodyId, ...attrs,
      onclick: (event) => {
        const button = event.currentTarget;
        const next = button.getAttribute("aria-expanded") !== "true";
        button.setAttribute("aria-expanded", String(next));
        const body = document.getElementById(bodyId);
        if (body) body.hidden = !next;
        onToggle?.(next);
      } },
      h("span", { class: "settings-row-text" }, h("b", {}, title), summary ? h("p", {}, summary) : null),
      h("span", { class: "settings-nav-arrow", "aria-hidden": "true" }, "›"));
  }
  function noticeServiceSection() {
    const s = state();
    if (!s.noticesLoaded) void loadNotices();
    const view = s.noticesView;
    const row = (scene) => {
      const control = h("input", { type: "checkbox", role: "switch", class: "settings-switch", "aria-label": scene.name, checked: scene.enabled, disabled: !!s.noticesBusy,
        onchange: (event) => { event.target.checked = scene.enabled; void toggleNoticeScene(scene, !scene.enabled); } });
      return settingsRow(scene.name, scene.description, control, {
        cls: s.noticesBusy === scene.id ? "is-busy" : "",
        attrs: { "data-notice-scene": scene.id },
      });
    };
    const scenes = view?.scenes || [];
    const main = scenes.filter((scene) => !NOTICE_OPS_SCENES.has(scene.id));
    const ops = scenes.filter((scene) => NOTICE_OPS_SCENES.has(scene.id));
    const opsOn = ops.filter((scene) => scene.enabled).length;
    const opsSummary = _t("{length} 项 · {v2}", { length: ops.length, v2: opsOn === ops.length ? _t("全部开启") : opsOn === 0 ? _t("全部关闭") : _t("{opsOn} 项开启", { opsOn }) });
    return h("div", { class: "settings-scope-group", "data-notify-group": "notice", "data-notice-intro": "" },
      scopeGroupHead(_t("记进「通知服务」会话"), _t("所有设备"), _t("在会话列表里留一条，随时回看")),
      h("section", { class: "card settings-rows" },
        s.noticesError ? h("p", { class: "field-error", role: "alert" }, s.noticesError,
          h("button", { type: "button", class: "btn small", onclick: () => { s.noticesError = ""; void loadNotices(); } }, _t("重试"))) : null,
        !view && !s.noticesError ? skeletonRows(3, _t("正在读取通知场景…")) : null,
        ...main.map(row),
        ops.length ? settingsFoldRow(_t("平台自检与运维"), opsSummary, "notice-ops-scenes", s.noticeOpsOpen, (open) => { s.noticeOpsOpen = open; }, { "data-notice-ops-toggle": "" }) : null,
        ops.length ? h("div", { class: "settings-fold-body", id: "notice-ops-scenes", hidden: !s.noticeOpsOpen }, ...ops.map(row)) : null),
      h("p", { class: "settings-note" }, _t("关掉只影响之后的新通知，已有的保留。")));
  }
  // 红点 = 有没被忽略的新稳定版。设置页每次打开只读一次小结（详情页里读完整数据），不打断别的页面。
  function runtimeUpdatesAlerts() {
    const s = state();
    // 左栏每一页都会问一次：接口回来的数据缺 runtimes 时当作没有新版本，不让整页渲染失败。
    return s.runtimeUpdates ? (s.runtimeUpdates.runtimes || []).filter((r) => r.alert).map((r) => ({ kind: r.kind, label: r.label, installed: r.installed, latest: r.latest })) : s.ruSummary?.items || [];
  }
  async function loadRuntimeUpdatesSummary() {
    const s = state();
    if (s.ruSummaryLoading || (s.ruSummaryAt && Date.now() - s.ruSummaryAt < 5 * 60_000)) return;
    s.ruSummaryLoading = true;
    s.ruSummaryAt = Date.now(); // 成功失败都记：失败也要隔 5 分钟再试，否则「读完 → 重绘 → 再读」会循环
    let next = null;
    try {
      // 红点用的小结直接 fetch：不占设置页的 api 读队列，失败（未登录等）就当没有
      const res = await fetch("/api/runtime-updates/summary", { credentials: "same-origin", headers: { accept: "application/json" } });
      if (res.ok) next = await res.json();
    } catch { /* 没登录或服务没接上：不显示红点 */ }
    s.ruSummaryLoading = false;
    if (next && JSON.stringify(next) !== JSON.stringify(s.ruSummary)) { s.ruSummary = next; if (ui.view === "settings") renderMain(); }
  }
  function appVersionHint() {
    const u = window.piNativeUpdate?.state?.();
    if (u?.available) return _t("有新版本 {v1}", { v1: u.versionName || "" }).trim();
    return _t("Android 客户端更新与安装历史");
  }
  function versionHint() {
    const s = state();
    hydrateSnapshot();
    const data = s.deployments;
    if (!data) return _t("部署历史");
    const parts = [];
    if (data.live) parts.push(_t("线上 {v1}", { v1: shortSha(data.live) }));
    if (typeof data.periods?.today?.total === "number") parts.push(_t("今日 {total} 次", { total: data.periods.today.total }));
    return parts.length ? parts.join(" · ") : _t("部署历史");
  }
  function errorStatsHint() {
    const data = state().errorStats;
    if (!data) return "";
    if (data.running) return _t("统计中…");
    const last = (data.runs || []).find((r) => r.status === "ok" || r.status === "failed");
    return last ? _t("上次 {v1}", { v1: beijing(last.startedAt) }) : _t("还没有统计记录");
  }
  // Codex reset 卡：每晚北京时间 23:30 自动扫一次，这里只说上次扫到什么时候。
  function codexResetHint() {
    const data = state().codexReset;
    if (!data) return "";
    if (data.running) return _t("扫描中…");
    if (!data.auth?.ok) return _t("没读到 Codex 登录态");
    return data.lastScanAt ? _t("上次 {v1}", { v1: beijing(data.lastScanAt) }) : _t("还没有扫描记录");
  }
  // 设置按钮上的红点（nav-settings.js 的 syncCapabilityAlert）= 这里列出的能力“设备支持但还没开”。
  // 目录保留能力入口提示；详情页由开关直接表达状态。push 通知归「通知」，设备权限归「授权」。
  function pendingNotifications() {
    const notifications = window.sessionNotifications;
    return notifications?.supported?.() && !notifications.enabled?.() ? [{ id: "notifications", label: _t("本设备通知") }] : [];
  }
  function pendingPermissions() {
    const list = [];
    const clipboard = window.piClipboardImages;
    if (clipboard?.supported?.() && !clipboard.enabled?.()) list.push({ id: "clipboard", label: window.piAndroidShell?.available ? _t("App 剪贴板图片与链接识别") : _t("PC 剪贴板图片与链接识别") });
    if (window.piRecentPhotos?.supported?.() && !window.piRecentPhotos.enabled()) list.push({ id: 'photos', label: _t('相册新图片') });
    return list;
  }
  /** 目录里的红点：哪一条还有设备上支持但没开的能力。 */
  /** 能力开关变化时就地换徽标（说明是固定文案，不跟着数据改）。 */
  /** 目录与桌面左栏同一份：左栏只标需要处理的状态（短字，直接跟在名字后），目录行放在箭头左边。 */
  function syncNavMarks(ids) {
    for (const nav of document.querySelectorAll(".settings-app [data-settings-nav]")) {
      const id = nav.dataset.settingsNav;
      if (ids && !ids.includes(id)) continue;
      const item = SECTIONS.find((entry) => entry.id === id);
      const sidebar = !!nav.closest(".settings-sidebar");
      const raw = item ? navState(item) : null;
      const state = sidebar && raw?.tone !== "warn" ? null : raw;
      const host = sidebar ? nav : nav.querySelector(".settings-nav-aside");
      let badge = nav.querySelector(`[data-settings-state="${id}"]`);
      if (state && !badge && host) { badge = document.createElement("span"); badge.dataset.settingsState = id; host.append(badge); }
      if (!state && badge) { badge.remove(); continue; }
      if (state && badge) {
        badge.className = `settings-nav-state is-${state.tone}${sidebar ? " settings-sidebar-state" : ""}`;
        badge.textContent = sidebar ? state.short || state.label : state.label;
      }
    }
  }
  const syncCapabilityMarks = () => syncNavMarks(["notifications", "permissions"]);
  window.addEventListener("pi-capabilities-change", syncCapabilityMarks);
  const VERSION_PAGE = 20;
  const phone = window.matchMedia("(max-width: 760px)");

  function state() {
    if (!ui.settings) ui.settings = {};
    if (!ui.settings.section) ui.settings.section = "home";
    if (ui.settings.returnHash === undefined) ui.settings.returnHash = "#/rt";
    if (ui.settings.auth === undefined) ui.settings.auth = null;
    if (ui.settings.authError === undefined) ui.settings.authError = "";
    if (ui.settings.authLoaded === undefined) ui.settings.authLoaded = false;
    if (ui.settings.deployments === undefined) ui.settings.deployments = null;
    if (ui.settings.deployError === undefined) ui.settings.deployError = "";
    if (ui.settings.deployLoading === undefined) ui.settings.deployLoading = false;
    if (ui.settings.deployLoadingMore === undefined) ui.settings.deployLoadingMore = false;
    if (ui.settings.deployMoreError === undefined) ui.settings.deployMoreError = "";
    if (ui.settings.deploySentinel === undefined) ui.settings.deploySentinel = null;
    if (ui.settings.deployFolds === undefined) ui.settings.deployFolds = {};
    if (ui.settings.heatRuntime === undefined) ui.settings.heatRuntime = "all";
    if (ui.settings.deployFoldAt === undefined) ui.settings.deployFoldAt = 0;
    if (ui.settings.deployAttempted === undefined) ui.settings.deployAttempted = false;
    if (ui.settings.deployStale === undefined) ui.settings.deployStale = false;
    if (ui.settings.deploySnapshotAt === undefined) ui.settings.deploySnapshotAt = "";
    if (ui.settings.deployHydrated === undefined) ui.settings.deployHydrated = false;
    if (ui.settings.resourcesLoaded === undefined) ui.settings.resourcesLoaded = false;
    return ui.settings;
  }
  /** Android 客户端关着或这个版本没带（公开版首发不带）：「更新」里不出现 APP 标签，旧链接回到运行时更新。 */
  const androidOff = () => window.piApps?.isOff?.("android") === true;
  function section() {
    const raw = state().section;
    let wanted = SECTION_ALIAS[raw] || raw;
    if (wanted === "home" && !phone.matches) wanted = desktopDefaultSection();
    // 内容仍复用原管理面板，路由负责选择聚合菜单和标签。
    if (wanted === "enhancement" && state().extra?.startsWith("mail-digest")) return "maildigest";
    if (wanted === "enhancement") return state().extra === "skills" ? "skills" : "connections";
    if (wanted === "upgrades") return state().extra === "app" && !androidOff() ? "appversion" : state().extra === "frontend" ? "version" : "runtimeupdates";
    if (wanted === "appversion" && androidOff()) return "runtimeupdates";
    if (["skills", "connections", "runtimeupdates", "version", "appversion"].includes(wanted)) return wanted;
    if (wanted === "home" || wanted === "application" || subOf(wanted)) return wanted;
    return visibleSections().some((x) => x.id === wanted && !x.href) ? wanted : "home";
  }
  /*
   * 桌面没有「什么都没选」的设置首页（2026-12-18，ui-20261217-1400-stnv / A）：左栏已经是完整目录，
   * 右边再铺一遍同样的列表是重复。#/settings 在桌面直接打开上次停留的分类，首次是目录第一项；
   * 应用设置同理打开上次看的、有设置项的应用。手机仍是「目录 → 分类」两层。地址不改写，关闭 / 返回的来路不变。
   */
  const LAST_KEY = "pi.settings.last.v1";
  function readLast() {
    try { const value = JSON.parse(localStorage.getItem(LAST_KEY) || "{}"); return value && typeof value === "object" ? value : {}; }
    catch { return {}; }
  }
  function rememberLast(key, id) {
    if (!id) return;
    const last = readLast();
    if (last[key] === id) return;
    try { localStorage.setItem(LAST_KEY, JSON.stringify({ ...last, [key]: id })); } catch { /* 存不了就每次从第一项开始 */ }
  }
  /** 能直接在设置里打开的分类：在目录里、不跳出设置页。 */
  const openableSections = () => visibleSections().filter((item) => !item.href);
  function desktopDefaultSection() {
    const items = openableSections();
    const last = readLast().section;
    return (items.find((item) => item.id === last) || items[0])?.id || "home";
  }
  /** 应用设置当前打开的应用：地址里带的优先；桌面没带时打开上次看的（或第一个）有设置项的应用。 */
  function currentAppId() {
    const extra = state().extra || "";
    if (extra || phone.matches || section() !== "application") return extra;
    const apps = appsForSettings().filter((app) => appSettingsOf(app.id).length);
    const last = readLast().app;
    return (apps.find((app) => app.id === last) || apps[0])?.id || "";
  }
  /** 目录页：平台设置首页、应用设置首页（没有具体应用）；它们不是详情页，不显示返回上一层。 */
  const rootSection = () => section() === "home" || (section() === "application" && !currentAppId());
  function menuSection() {
    const current = section();
    if (["skills", "connections", "connectionaudit", "maildigest"].includes(current)) return "enhancement";
    if (["runtimeupdates", "version", "appversion"].includes(current)) return "upgrades";
    if (inQuality(current)) return "quality";
    return current;
  }
  function sectionHref(id) { return `#/settings/${id}`; }
  function managementTabs() {
    if (installsRoute() || ruDetailRoute() || shBoardRoute() || shPendingRoute() || shRoundRoute() || shLayersRoute() || shDiskRoute() || shBoardsRoute() || SUBS[section()] || (section() === "connections" && connectionsState.view !== "home")) return null;
    const groups = {
      enhancement: [["connections", _t("外部服务"), "enhancement"], ["skills", _t("内部技能"), "enhancement/skills"]],
      runtimes: [["runtimes", _t("运行时", { _ctx: "plural" }), "runtimes"], ["models", _t("模型资源"), "runtimes/models"]],
      upgrades: [["runtimeupdates", _t("运行时", { _ctx: "plural" }), "upgrades"], ...(androidOff() ? [] : [["appversion", "APP", "upgrades/app"]]), ["version", _t("平台前端"), "upgrades/frontend"]],
    };
    const activeId = menuSection() === "runtimes" && state().extra === "models" ? "models" : section();
    const items = groups[menuSection()];
    if (!items) return null;
    const aria = menuSection() === "runtimes" ? _t("运行时配置分类") : _t("管理分类");
    return h("nav", { class: "inpage-tabs settings-management-tabs", "aria-label": aria },
      items.map(([id, label, path]) => h("a", { href: sectionHref(path), class: id === activeId ? "active" : "", "aria-current": id === activeId ? "page" : null }, label)));
  }
  function backHref() {
    const target = state().returnHash;
    return typeof target === "string" && target.startsWith("#/") && !target.startsWith("#/settings") ? target : "#/rt";
  }
  function shortSha(sha) {
    return (sha || "").slice(0, 7) || "—";
  }
  function when(value) {
    if (!value) return "—";
    const date = new Date(String(value).replace(" ", "T"));
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString("zh-CN", { hour12: false });
  }
  function ago(value) {
    if (!value) return "";
    const date = new Date(String(value).replace(" ", "T"));
    if (Number.isNaN(date.getTime())) return "";
    const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
    if (minutes < 1) return _t("刚刚");
    if (minutes < 60) return _t("{minutes}分钟前", { minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return _t("{hours}小时前", { hours });
    const days = Math.floor(hours / 24);
    if (days < 30) return _t("{days}天前", { days });
    const months = Math.floor(days / 30);
    return months < 12 ? _t("{months}个月前", { months }) : _t("{v1}年前", { v1: Math.floor(months / 12) });
  }
  function monthLabel(key) {
    const [year, month] = key.split("-");
    return _t("{year}年{v2}月", { year, v2: Number(month) });
  }
  function dayLabel(key) {
    const date = new Date(`${key}T00:00:00`);
    if (Number.isNaN(date.getTime())) return key;
    return _t("{v1}月{v2}日 {v3}", { v1: date.getMonth() + 1, v2: date.getDate(), v3: [_t("周日"), _t("周一"), _t("周二"), _t("周三"), _t("周四"), _t("周五"), _t("周六")][date.getDay()] });
  }
  function outcomeLabel(entry) {
    if (entry.state === "ok") return _t("已上线");
    if (entry.state === "failed") {
      const code = String(entry.outcome || "").split(":")[1];
      return code ? _t("失败（退出码 {code}）", { code }) : _t("失败");
    }
    if (entry.state === "cancelled") return _t("已取消");
    if (entry.state === "expired") return _t("等待超时");
    if (entry.state === "already-live") return _t("已在线上");
    return _t("已结束");
  }
  function noteLabel(note) {
    if (!note) return "";
    if (note === "main:moved") return _t("main 已快进");
    if (note === "main:contained") return _t("main 已包含");
    if (note.startsWith("main:")) return `main ${note.slice(5)}`;
    return note;
  }
  // 上次成功读到的统计（含第一页历史）存在本机，下次进「版本」先显示它，再后台同步。
  const SNAPSHOT_KEY = "pi-agent.deploy-stats.v1";
  function saveSnapshot(value) {
    try {
      if (!value || !Array.isArray(value.entries) || !value.periods) return;
      const { active, progress, ...rest } = value;
      localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ savedAt: new Date().toISOString(), data: { ...rest, active: [], statsTimeZone: "Asia/Shanghai" } }));
    } catch { /* 存储满了或被禁用：下次照常等网络 */ }
  }
  function hydrateSnapshot() {
    const s = state();
    if (s.deployments || s.deployHydrated) return;
    s.deployHydrated = true;
    try {
      const cached = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || "null");
      const data = cached?.data;
      if (!data || !Array.isArray(data.entries) || !Array.isArray(data.calendar) || !data.periods) return;
      s.deployments = data;
      s.deployStale = true;
      s.deploySnapshotAt = typeof cached.savedAt === "string" ? cached.savedAt : "";
    } catch { /* 没有快照或已损坏：照常等网络 */ }
  }
  function loadDeployments(force = false, more = false) {
    const s = state();
    if (more) {
      if (s.deployLoading || s.deployLoadingMore || !s.deployments) return;
      if (s.deployments.entries.length >= s.deployments.total) return;
      const offset = s.deployments.entries.length;
      s.deployLoadingMore = true;
      s.deployMoreError = "";
      if (ui.view === "settings" && section() === "version") renderMain();
      api(`/api/platform/deployments?limit=${VERSION_PAGE}&offset=${offset}&tz=Asia/Shanghai`)
        .then((value) => {
          const current = s.deployments;
          s.deployments = { ...value, statsTimeZone: "Asia/Shanghai", entries: [...(current?.entries ?? []), ...value.entries] };
        })
        .catch((error) => { s.deployMoreError = error.message; })
        .finally(() => {
          s.deployLoadingMore = false;
          if (ui.view === "settings" && section() === "version") renderMain();
        });
      return;
    }
    if (s.deployLoading || s.deployLoadingMore) return;
    // 先把上次的快照摆出来（不等网络），再在后台拉最新统计；服务端也是「快照 + 增量」，通常几毫秒。
    hydrateSnapshot();
    if (!force && s.deployAttempted) return;
    s.deployAttempted = true;
    s.deployLoading = true;
    s.deployError = "";
    s.deployMoreError = "";
    api(`/api/platform/deployments?limit=${VERSION_PAGE}&offset=0&tz=Asia/Shanghai`)
      .then((value) => {
        s.deployments = { ...value, statsTimeZone: "Asia/Shanghai" };
        s.deployStale = false;
        s.deploySnapshotAt = "";
        saveSnapshot(value);
      })
      .catch((error) => { s.deployError = s.deployStale ? _t("同步最新统计失败：{message}（先显示上次快照）", { message: error.message }) : error.message; })
      .finally(() => {
        s.deployLoading = false;
        if (ui.view === "settings" && section() === "version") renderMain();
      });
  }

  let historyObserver = null;
  function observeHistorySentinel() {
    historyObserver?.disconnect();
    historyObserver = null;
    const s = state();
    if (ui.view !== "settings" || section() !== "version" || !s.deploySentinel || !s.deployments) return;
    if (s.deployments.entries.length >= s.deployments.total || s.deployMoreError) return;
    if (typeof IntersectionObserver !== "function") return;
    historyObserver = new IntersectionObserver((entries) => {
      // 折叠会让 sentinel 立刻进入视口：这次不算“滚动到底”，避免一折叠就自动加载旧记录。
      if (Date.now() - (s.deployFoldAt || 0) < 700) return;
      if (entries.some((entry) => entry.isIntersecting)) loadDeployments(false, true);
    }, { rootMargin: "240px 0px" });
    historyObserver.observe(s.deploySentinel);
  }

  /** #/settings/appversion/installs：Android 客户端的安装历史明细页（卡片里只放摘要和入口）。 */
  function installsRoute() { return state().section === "appversion" && state().extra === "installs"; }
  /** #/settings/runtimeupdates/<kind>：某个 runtime 的详情二级页。 */
  function ruDetailRoute() {
    if (state().section !== "runtimeupdates" || !state().extra) return null;
    const data = state().runtimeUpdates;
    return (data?.runtimes || []).find((r) => r.kind === state().extra) || null;
  }
  /** #/settings/selfheal/pending：跨板块「等你决定」汇总页（二级）。 */
  function shPendingRoute() {
    return state().section === "selfheal" && state().extra === "pending";
  }
  /** #/settings/selfheal/round-<runId>：每日体检里点进来的「这一轮」（二级）。 */
  function shRoundRoute() {
    if (state().section !== "selfheal" || !state().extra) return null;
    const m = /^round-([a-z0-9]+)$/.exec(state().extra);
    return m ? m[1] : null;
  }
  /** #/settings/selfheal/daily：自愈日报（二级）。 */
  function shDailyRoute() {
    return state().section === "selfheal" && state().extra === "daily";
  }
  /** #/settings/selfheal/layers：六层与定时任务（二级）。 */
  function shLayersRoute() {
    return state().section === "selfheal" && state().extra === "layers";
  }
  /** #/settings/selfheal/boards：板块与检查策略（二级，板块列表）。 */
  function shBoardsRoute() {
    return state().section === "selfheal" && state().extra === "boards";
  }
  /** #/settings/selfheal/day-<月-日>：某一天的各轮体检（二级；一天只有一轮时首页直接进那一轮）。 */
  function shDayRoute() {
    if (state().section !== "selfheal" || !state().extra) return null;
    const m = /^day-(\d{2}-\d{2})$/.exec(state().extra);
    return m ? m[1] : null;
  }
  /** #/settings/selfheal/history：全部体检记录（二级，一天一行）。 */
  function shHistoryRoute() {
    return state().section === "selfheal" && state().extra === "history";
  }
  /** #/settings/selfheal/<板块>：自愈的板块详情二级页。板块清单没读到之前先按地址里的 id 显示。 */
  function shBoardRoute() {
    if (state().section !== "selfheal" || !state().extra || shRoundRoute() || shPendingRoute() || shLayersRoute() || shDiskRoute() || shBoardsRoute() || shDailyRoute() || shDayRoute() || shHistoryRoute()) return null;
    const known = (state().shOverview?.boards || []).find((b) => b.id === state().extra);
    return known || { id: state().extra, name: _t("板块") };
  }
  /** #/settings/enhancement/account-<id>：服务连接的账号详情二级页。 */
  function enhancementAccountRoute() {
    if (state().section !== "enhancement" || !state().extra) return null;
    const m = /^account-([A-Za-z0-9_-]+)$/.exec(state().extra);
    return m ? m[1] : null;
  }
  /** #/settings/enhancement/connect-<provider>：服务连接的连接向导二级页。 */
  function enhancementConnectRoute() {
    if (state().section !== "enhancement" || !state().extra) return null;
    const m = /^connect-([a-z0-9-]+)$/.exec(state().extra);
    return m ? m[1] : null;
  }
  function installsSection() {
    const page = window.piAndroidShell?.installsPage?.();
    return page ? [page] : [h("section", { class: "card settings-card" }, h("p", { class: "muted small" }, _t("安装历史只在 Android 客户端里可用。")))];
  }

  function settingsNavigation() {
    const scope = section() === "application" ? "apps" : "platform";
    const appId = scope === "apps" ? currentAppId() : "";
    const app = appId ? (appsForSettings().find((item) => item.id === appId) || (state().appsView?.apps || []).find((item) => item.id === appId)) : null;
    const root = rootSection();
    const detail = !root;
    const item = SECTIONS.find((item) => item.id === menuSection());
    const sub = subOf(section());
    const subRoute = installsRoute();
    const ru = ruDetailRoute();
    const dh = section() === "designharness" ? window.piDesignHarness?.navigation?.() : null;
    const sec = section() === "securityharness" ? window.piSecurityHarness?.navigation?.() : null;
    const dvh = section() === "devharness" ? window.piDevHarness?.navigation?.() : null;
    const mh = section() === "memoryharness" ? window.piMemoryHarness?.navigation?.() : null;
    // 公开版里设计 / 安全 harness 的首页是「质量与安全」的二级页：返回回到质量与安全，它们自己的内页仍按自己的返回。
    const harness = dh || sec || dvh || mh;
    const harnessBack = harness && (harness.internal || !inQuality(section())) ? harness : null;
    const shPending = shPendingRoute();
    const sh = shBoardRoute();
    const shRoundId = shRoundRoute();
    const shLayers2 = shLayersRoute();
    const shBoards2 = shBoardsRoute();
    const shDaily2 = shDailyRoute();
    const shDay2 = shDayRoute();
    const shHistory2 = shHistoryRoute();
    // 从「当天各轮」点进来的一轮，返回回到那一天；一天只有一轮的直接回自愈首页
    const shRoundDay = shRoundId ? shRoundDayOf(shRoundId) : "";
    const shSub2 = shRoundId || shPending || shDiskRoute() || shLayers2 || shBoards2 || shDaily2 || shDay2 || shHistory2;
    const shRoundData = shRoundId && state().shRound && state().shRound.round?.runId === shRoundId ? state().shRound.round : null;
    const connSub = section() === "connections" && (connectionsState.view !== "home" || !!enhancementAccountRoute() || !!enhancementConnectRoute());
    const connAccount = connSub && connectionsState.accountId ? connectionsState.connections.find((x) => x.id === connectionsState.accountId) : null;
    // 二级页（安装历史、runtime 详情、自愈板块/待决定/轮次、使用记录、服务连接子页、应用设置）的返回回到直接父页，其余回到目录。
    // 板块详情返回板块列表；其余自愈二级页回自愈首页
    const mail = section() === "maildigest" ? digestRoute() : null;
    const mailParent = mail?.fromHistory ? { href: digestHistory, label: _t("返回历史日报") }
      : mail?.date || mail?.archive ? { href: digestHome, label: _t("返回邮件日报") } : null;
    const backTarget = mailParent?.href || harnessBack?.backHref || (connSub ? "#/settings/enhancement" : subRoute ? "#/settings/upgrades/app" : ru ? "#/settings/upgrades" : sh ? "#/settings/selfheal/boards" : shRoundDay ? `#/settings/selfheal/day-${shRoundDay}` : shSub2 ? "#/settings/selfheal" : sub ? `#/settings/${sub.parent}` : detail ? (scope === "apps" ? "#/settings/application" : "#/settings") : backHref());
    const backLabel = mailParent?.label || harnessBack?.backLabel || (connSub ? _t("返回能力增强") : subRoute ? _t("返回迭代升级") : ru ? _t("返回迭代升级") : sh ? _t("返回板块列表") : shRoundDay ? _t("返回当天记录") : shSub2 ? _t("返回自愈") : sub ? _t("返回{v1}", { v1: SECTIONS.find((x) => x.id === sub.parent)?.label || _t("上一页") }) : scope === "apps" ? _t("返回应用设置") : _t("返回设置"));
    const connTitle = connectionsState.view === "wizard" ? _t("连接 {v1}", { v1: connectionLabel(connectionsState.provider) }) : (connAccount?.label || (connectionsState.loaded ? _t("{v1} 账号", { v1: connectionLabel(connectionsState.provider) }) : _t("账号详情")));
    const title = mail?.archive ? _t("历史日报") : harness ? harness.title : connSub ? connTitle : subRoute ? _t("安装历史") : ru ? ru.label.replace(/（.*?）/g, "") : shPending ? _t("等你决定") : shDaily2 ? _t("自愈日报") : shDiskRoute() ? _t("硬盘清理建议") : shLayers2 ? _t("六层与定时任务") : shBoards2 ? _t("板块与检查策略") : shDay2 ? _t("{v1} 体检记录", { v1: shDay2 }) : shHistory2 ? _t("体检记录") : sh ? sh.name : shRoundId ? (shRoundData ? _t("{v1} 体检报告", { v1: shDay(shRoundData.startedAt) }) : _t("体检报告")) : appId ? (app?.name || _t("应用设置")) : !root ? (sub?.label || item?.title || item?.label || _t("设置")) : scope === "apps" ? _t("应用设置") : _t("设置");
    // 顶栏右侧操作：能力增强「使用记录」/ 使用记录「刷新」（自愈架构图的入口在自愈首页页尾「了解更多」）
    const headAction = section() === "connections" && connectionsState.view !== "wizard"
        ? h("a", { class: "settings-head-action", href: "#/settings/connectionaudit", onclick: () => { connectionsState.filterConnection = connAccount ? connAccount.id : ""; } }, h("span", { class: "settings-head-action-text" }, _t("使用记录")))
      : section() === "connectionaudit"
        ? h("button", { type: "button", class: "settings-head-action", onclick: () => void loadConnectionAudit() }, h("span", { class: "settings-head-action-text" }, _t("刷新")))
      : null;
    const backAttrs = {
      class: "settings-back nav-pill",
      href: backTarget,
      "aria-label": root ? _t("返回上一页") : backLabel,
      title: _t("返回"),
      // 完整路由环境下由 router-stack 统一退栈回能力增强列表页；仅加载 settings.js 的单测环境兜底就地回首页。
      ...(connSub && !window.piRouter && typeof window.route !== "function" ? { onclick: (ev) => { ev.preventDefault(); connectionHome(); } } : {}),
    };
    return { title, backAttrs, backTarget, backLabel, headAction, dh, sec, dvh, mh };
  }

  function settingsHeader(nav) {
    const closeIcon = h("span", { class: "settings-close-icon", "aria-hidden": "true" });
    closeIcon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m7 7 10 10M17 7 7 17"/></svg>';
    const head = h("header", { class: "settings-app-head page-navigation-head", "data-design-harness-inner": nav.dh?.internal ? "true" : null, "data-security-harness-inner": nav.sec?.internal ? "true" : null, "data-dev-harness-inner": nav.dvh?.internal ? "true" : null, "data-memory-harness-inner": nav.mh?.internal ? "true" : null },
      // 和内置小程序页头同一规则：首屏没有底色和底线，正文滚到页头下面才渐隐出一层玻璃。
      h("span", { class: "settings-head-veil", "aria-hidden": "true" }),
      h("div", { class: "settings-head-row" },
        // 目录页（平台 / 应用设置首页）的返回和「关闭」去的是同一个地方：只留关闭胶囊。
        // 桌面左栏就是目录：上一级是设置根目录时返回会原地打开同一页，不放；更深的页仍逐级返回。
        rootSection() || (!phone.matches && rootBack(nav)) ? null : h("a", nav.backAttrs, backIcon()),
        h("div", { class: "settings-app-title" }, settingsTitle(nav)),
        section() === "maildigest" ? digestHeader() : null,
        // 关闭 = 整段退出设置：路由栈退回进入设置之前的那一页（data-router-exit），不往前再压一条；
        // href 只是栈里没有来路（直接打开设置地址）时的落点。
        h("a", { class: "nav-pill settings-close", href: backHref(), "data-router-exit": "#/settings", "aria-label": _t("关闭设置") }, closeIcon, h("span", {}, _t("关闭")))));
    return head;
  }
  /** Safari 等还不支持 scroll-state 的浏览器：页头上方放一个哨兵，哨兵离开视口就算吸顶，玻璃层才出现。 */
  let headStuckObserver = null;
  function headStuckSentinel(head) {
    headStuckObserver?.disconnect();
    headStuckObserver = null;
    if (!window.IntersectionObserver || window.CSS?.supports?.("container-type: scroll-state")) return null;
    const start = h("span", { class: "settings-head-start", "aria-hidden": "true" });
    const observer = headStuckObserver = new IntersectionObserver(([entry]) => {
      if (entry.target.isConnected) head.classList.toggle("is-stuck", !entry.isIntersecting);
    });
    requestAnimationFrame(() => { if (start.isConnected && headStuckObserver === observer) observer.observe(start); });
    return start;
  }

  /** 面包屑里的上一级：返回链接的说明去掉「返回」/「Back to」，英文首字母大写（「Back to self-heal」→「Self-heal」）。 */
  const crumbName = (label) => { const t = String(label || "").replace(/^返回/, "").replace(/^Back to /, ""); return t.charAt(0).toUpperCase() + t.slice(1); };
  /** 返回去的是设置根目录（平台设置 / 应用设置首页）。 */
  const rootBack = (nav) => nav.backTarget === "#/settings" || nav.backTarget === "#/settings/application";
  /**
   * 页头标题：手机只写当前页；桌面写成一条路径「设置 / 深色模式」，正文不再另起一行面包屑。
   * 「设置」和直接上一级是左栏里已经选中的位置，只作说明不做链接；更深的上一级（自愈 / 板块列表…）可点回去。
   */
  function settingsTitle(nav) {
    if (phone.matches || rootSection()) return h("h1", {}, nav.title);
    const parent = nav.backTarget.startsWith("#/settings") && !rootBack(nav);
    const sep = () => h("span", { class: "settings-crumb-sep", "aria-hidden": "true" });
    return h("nav", { class: "settings-breadcrumb", "aria-label": _t("当前位置") },
      h("span", { class: "settings-crumb" }, _t("设置")),
      parent ? [sep(), h("a", { class: "settings-crumb", href: nav.backTarget }, crumbName(nav.backLabel))] : null,
      sep(), h("h1", { "aria-current": "page" }, nav.title));
  }

  /** 返回图标：SVG 要从 SVG 命名空间建，createElement 建出来的不算图形。 */
  function backIcon() {
    const box = document.createElement("span");
    box.className = "settings-back-icon";
    box.setAttribute("aria-hidden", "true");
    box.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>';
    return box;
  }

  /** 统一的读取占位：先按最终尺寸铺行，数据到了原地替换（PB-004）。 */
  function skeletonRows(count = 3, label = _t("正在读取…")) {
    return h("div", { class: "settings-skeleton", role: "status", "aria-label": label },
      ...Array.from({ length: count }, () => h("div", { class: "settings-skeleton-row" },
        h("span", { class: "settings-skeleton-stack" },
          h("i", { class: "settings-skeleton-line main" }),
          h("i", { class: "settings-skeleton-line sub" })))));
  }

  /** 目录条目的图标：设计稿 A「分组列表」的左侧小图标（32×32 淡色方块里 18×18 图形）。 */
  function navIcon(id) {
    if (!NAV_ICONS[id]) return null;
    const box = document.createElement("span");
    box.className = "settings-nav-icon";
    box.setAttribute("aria-hidden", "true");
    box.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${NAV_ICONS[id]}</svg>`;
    return box;
  }

  /** 详情页的一条设置：左边标题 + 一句话，右边控件（设计稿 A「详情页一条设置一行」）。 */
  function settingsRow(title, desc, control, extra = {}) {
    return h("div", { class: `settings-row${extra.cls ? ` ${extra.cls}` : ""}`, ...(extra.attrs || {}) },
      h("span", { class: "settings-row-text" },
        h("b", {}, title, extra.tag ? h("span", { class: "settings-tag" }, extra.tag) : null),
        desc ? h("p", {}, desc) : null),
      control || null);
  }
  /** 一组设置行：一张卡片，行间细线。 */
  function settingsRows(rows, extra = {}) {
    return h("section", { class: "card settings-rows", ...(extra.attrs || {}) }, ...rows.filter(Boolean));
  }

  function settingsSearchText(item) {
    return [item.label, item.title, item.desc, ...(item.id === "reply" && !isPublic() ? [_t("部署"), _t("自动部署")] : [])].join(" ");
  }
  function settingsNav(sidebar = false) {
    const compact = sidebar && rootSection();
    const current = menuSection();
    const groups = [];
    for (const item of visibleSections()) {
      let group = groups.at(-1);
      if (!group || group.id !== item.group) {
        const meta = groupMeta(item.group);
        group = { id: item.group, label: meta?.label || "", items: [] };
        groups.push(group);
      }
      group.items.push(item);
    }
    const link = (item) => directoryLink(item, current, compact, sidebar);
    const isApps = section() === "application";
    if (sidebar) {
      const sidebarGroups = isApps
        ? [h("div", { class: compact ? "settings-sidebar-group" : "settings-nav-group" },
            h("span", { class: compact ? "settings-sidebar-group-label" : "settings-nav-group-label" }, _t("各应用的设置")),
            appsForSettings().map((app) => {
              const enabled = appSettingsOf(app.id).length > 0;
              return h(enabled ? "a" : "div", {
                class: `${compact ? "settings-sidebar-link" : "settings-nav-item"}${app.id === currentAppId() ? " on" : ""}${enabled ? "" : " is-empty"}`,
                ...(enabled ? { href: `#/settings/application/${app.id}` } : { "aria-disabled": "true" }),
                ...(!compact ? { "data-settings-app": app.id } : {}),
                ...(app.id === currentAppId() ? { "aria-current": "page" } : {}),
              }, appNavIcon(app), h("span", { class: compact ? "settings-sidebar-label" : "settings-nav-label" }, app.name));
            }))]
        : groups.map((group) => h("div", { class: compact ? "settings-sidebar-group" : "settings-nav-group", ...(!compact ? { "data-settings-group": group.id } : {}) },
            h("span", { class: compact ? "settings-sidebar-group-label" : "settings-nav-group-label" }, group.label),
            group.items.map((item) => h("a", {
              class: `${compact ? "settings-sidebar-link" : "settings-nav-item"}${item.id === current ? " on" : ""}`,
              href: item.href || sectionHref(item.id),
              ...(!compact ? { "data-settings-nav": item.id, "data-settings-search": settingsSearchText(item) } : {}),
              ...(item.id === current ? { "aria-current": "page" } : {}),
            }, navIcon(item.id), h("span", { class: compact ? "settings-sidebar-label" : "settings-nav-label" }, item.label), externalMark(item), sidebarState(item)))));
      const nav = h("nav", { class: "settings-app-nav settings-sidebar", "aria-label": _t("设置侧栏"), "data-keep-scroll": "settings-nav" });
      // 桌面没有目录首页：查找挪到左栏顶部，按名称和一句话说明过滤左栏条目（应用设置只有几项，不放查找）。
      const searchable = !phone.matches && !isApps;
      nav.append(...[
        !phone.matches ? scopeTabs() : null,
        searchable ? settingsSearch(nav) : null,
        ...sidebarGroups,
        searchable ? h("p", { class: "settings-directory-empty settings-sidebar-empty", hidden: true }, _t("没有找到相关设置")) : null,
      ].filter(Boolean));
      if (searchable) filterSettingsDirectory(nav, state().directoryQuery || "");
      return nav;
    }
    const body = isApps
      ? h("div", { class: "settings-nav-group settings-app-settings-list", "data-settings-apps": "" },
        h("span", { class: "settings-nav-group-label" }, _t("各应用的设置")),
        h("div", { class: "settings-nav-card" }, appSettingsLinks()))
      : groups.map((group) => h("div", { class: "settings-nav-group", "data-settings-group": group.id },
        // 单项组的条目标题就是组名：不再多出一行同名的组标题。
        group.items.length > 1 ? h("span", { class: "settings-nav-group-label" }, group.label) : null,
        h("div", { class: "settings-nav-card" }, group.items.map(link))));
    return h("nav", { class: sidebar ? "settings-app-nav settings-sidebar" : "settings-directory-nav", "aria-label": sidebar ? _t("设置侧栏") : _t("设置导航"), "data-keep-scroll": sidebar ? "settings-nav" : "settings-directory" },
      sidebar && !phone.matches ? scopeTabs() : null, body);
  }
  /** 目录的一行：图标 + 名称 + 一句话 + 状态 + 箭头。目录页和「质量与安全」二级页共用。 */
  function directoryLink(item, current, compact = false, sidebar = false) {
    const state = navState(item);
    return h("a", {
      class: `${compact ? "settings-sidebar-link" : "settings-nav-item"}${item.id === current ? " on" : ""}`,
      href: item.href || sectionHref(item.id),
      ...(compact ? {} : { "data-settings-nav": item.id }),
      ...(item.title || (item.id === "reply" && !isPublic()) ? { "data-settings-search": settingsSearchText(item) } : {}),
      ...(item.id === current ? { "aria-current": "page" } : {}),
    },
      navIcon(item.id === "selfmod" ? "devharness" : item.id),
      h("span", { class: "settings-nav-text" },
        h("span", { class: "settings-nav-head" },
          h("span", { class: "settings-nav-label" }, item.label),
          externalMark(item)),
        h("span", { class: "settings-nav-hint" }, item.desc)),
      // 状态字放在箭头左边、和箭头同一条中线（原来跟标题同一行，比箭头高半行）。
      h("span", { class: "settings-nav-aside" },
        !sidebar && item.id === "upgrades" ? window.piNativeUpdate?.badge?.() ?? null : null,
        !sidebar && state ? h("span", { class: `settings-nav-state is-${state.tone}`, "data-settings-state": item.id }, state.label) : null),
      h("span", { class: "settings-nav-arrow", "aria-hidden": "true" }, "›"));
  }
  /** 公开版「质量与安全」：设计、安全、统计、自愈四项，样式和设置目录同一套。 */
  function qualitySection() {
    const items = QUALITY_ITEMS.map((id) => { const item = SECTIONS.find((x) => x.id === id); return { ...item, desc: QUALITY_DESC[id] || item.desc }; });
    return [h("div", { class: "settings-nav-group", "data-settings-quality": "" }, h("div", { class: "settings-nav-card" }, items.map((item) => directoryLink(item, ""))))];
  }
  /**
   * 左栏条目的状态：只标需要处理的（未开启 / 待登录 / 有新版本 / 已关闭），用短字，
   * 「跟随系统」「已连接」这类中性状态进了分类页一眼就看到，左栏不重复。
   */
  function sidebarState(item) {
    const st = navState(item);
    // 桌面没有目录行了：APP 新版本的「新版本」字（native-update 自己管显隐）跟到左栏「迭代升级」后面。
    if ((!st || st.tone !== "warn") && item.id === "upgrades") return window.piNativeUpdate?.badge?.() ?? null;
    if (!st || st.tone !== "warn") return null;
    return h("span", { class: "settings-nav-state is-warn settings-sidebar-state", "data-settings-state": item.id }, st.short || st.label);
  }
  /** 会跳出设置页的条目（统计）在名字后带 ↗。 */
  function externalMark(item) {
    return item.external ? h("span", { class: "settings-nav-ext", "aria-hidden": "true", title: _t("会离开设置页") }, "↗") : null;
  }
  function filterSettingsDirectory(container, value) {
    const query = value.trim().toLocaleLowerCase();
    let matches = 0;
    for (const group of container.querySelectorAll(".settings-nav-group")) {
      let count = 0;
      // 保留完整版原来的组名搜索，不在目录标题里展示旧名。
      const label = group.querySelector(".settings-nav-group-label")?.textContent || "";
      const groupHit = !!query && (label.toLocaleLowerCase().includes(query) ||
        (group.dataset.settingsGroup === "harness" && !isPublic() && "harness".includes(query)));
      for (const row of group.querySelectorAll(".settings-nav-item")) {
        row.hidden = !!query && !groupHit && !(row.dataset.settingsSearch || row.textContent).toLocaleLowerCase().includes(query);
        if (!row.hidden) count++;
      }
      group.hidden = count === 0;
      matches += count;
    }
    const empty = container.querySelector(".settings-directory-empty");
    if (empty) empty.hidden = matches !== 0;
  }
  /** 查找设置：手机在目录正文顶部，桌面在左栏顶部；关键词跨页保留，清空恢复全部入口。 */
  function settingsSearch(target) {
    const searchIcon = h("span", { "aria-hidden": "true" });
    searchIcon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>';
    const input = h("input", { class: "search-bar-input", type: "search", name: "settings-query", "aria-label": _t("查找设置"), placeholder: _t("查找设置"), autocomplete: "off", autocapitalize: "none", autocorrect: "off", spellcheck: "false", value: state().directoryQuery || "",
      oninput: (event) => { state().directoryQuery = event.target.value; filterSettingsDirectory(target, event.target.value); } });
    return h("search", { class: "search-bar settings-directory-search", "aria-label": _t("查找设置") }, searchIcon, input);
  }

  function settingsDirectory() {
    const isApps = section() === "application";
    const directory = h("div", { class: "settings-directory" },
      phone.matches ? scopeTabs() : null);
    if (!isApps) directory.append(settingsSearch(directory));
    directory.append(settingsNav(), h("div", { class: "empty settings-directory-empty", hidden: true },
      h("strong", {}, _t("没有找到相关设置")), h("p", { class: "muted" }, _t("换一个关键词试试。"))));
    if (!isApps) filterSettingsDirectory(directory, state().directoryQuery || "");
    return directory;
  }

  /** 「平台设置 / 应用设置」两栏：页内标签，扁平背景，只有选中项带液态玻璃（seg-indicator 统一管）。 */
  function scopeTabs() {
    const scope = section() === "application" ? "apps" : "platform";
    return h("div", { class: "inpage-tabs settings-scope-tabs", role: "tablist", "aria-label": _t("设置范围") },
      ...SCOPES.map((item) => h("a", {
        class: `settings-scope-tab${item.id === scope ? " active" : ""}`,
        href: item.href,
        role: "tab",
        "aria-selected": String(item.id === scope),
        "data-settings-scope": item.id,
      }, item.label)));
  }

  /** 能力行里的附属动作：独立一行，按钮靠右。 */
  function settingsActionRow(node, extra = {}) {
    return h("div", { class: "settings-row settings-row-action", ...(extra.attrs || {}) }, node);
  }

  let clipboardBusy = false, clipboardMessage = '';
  function clipboardSection() {
    const clipboard = window.piClipboardImages;
    const label = window.piAndroidShell?.available ? _t('App 剪贴板图片与链接识别') : _t('PC 剪贴板图片与链接识别');
    const supported = !!clipboard?.supported?.(), on = !!clipboard?.enabled?.();
    const button = h("input", { type: "checkbox", role: "switch", class: "settings-switch", "aria-label": label, checked: on, disabled: clipboardBusy || !supported,
      onchange: async () => {
        clipboardBusy = true; clipboardMessage = ''; refreshClipboard();
        try {
          if (clipboard.enabled()) clipboard.disable();
          else if (!await window.imageIntake?.enableClipboard?.()) clipboardMessage = _t('未能开启，请允许浏览器访问剪贴板后重试。');
        } catch (error) { clipboardMessage = error.message || _t('剪贴板识别开启失败，请重试'); }
        finally { clipboardBusy = false; refreshClipboard(); }
      } });
    const message = clipboardMessage || (!supported ? _t('当前设备或浏览器不支持，可直接粘贴或选择图片') : '');
    const linkHint = window.piAndroidShell?.available && supported && clipboard.linksSupported?.() === false
      ? _t('当前 App 仅支持图片识别，链接识别需要升级至支持此功能的新版 App。') : '';
    return h('div', { class: 'settings-capability-rows', 'data-clipboard-settings': '' },
      // 笔记（含待办）关着时只说「发起会话」：识别后的选择里也没有「记录待办」
      settingsRow(label, window.piApps?.isOff?.('notes') ? _t('仅保存在本设备：回到 pi-agent 或剪贴板变化时检测图片与链接，可发起会话。') : _t('仅保存在本设备：回到 pi-agent 或剪贴板变化时检测图片与链接，可记录待办或发起会话。'), button),
      message || linkHint ? h('p', { class: 'settings-note', role: 'status', hidden: supported && !message }, [message, linkHint].filter(Boolean).join(' ')) : null);
  }
  function refreshClipboard() {
    const current = document.querySelector('[data-clipboard-settings]');
    if (!current) return;
    const focused = current.contains(document.activeElement);
    current.replaceWith(clipboardSection());
    if (focused) document.querySelector('[data-clipboard-settings] [role=switch]:not(:disabled)')?.focus();
  }
  window.addEventListener('pi-capabilities-change', refreshClipboard);
  let photosBusy = false, photosMessage = '';
  function photosSection() {
    if (!window.piAndroidShell?.available) return null;
    const photos = window.piRecentPhotos, supported = !!photos?.supported?.(), on = !!photos?.enabled?.();
    const limited = photos?.permission?.() === 'limited';
    async function allow() {
      photosBusy = true; photosMessage = ''; refreshPhotos();
      try { await photos.enable(); }
      catch (error) { photosMessage = error.message || _t('照片权限未开启'); }
      finally { photosBusy = false; refreshPhotos(); }
    }
    const message = photosMessage || (!supported ? _t('请更新 Android APK 后开启') : !on ? '' : limited ? _t('照片范围：仅获授权照片，新截图可能需要重新授权') : _t('照片范围：所有照片'));
    return h('div', { class: 'settings-capability-rows', 'data-photo-settings': '' },
      settingsRow(_t('相册新图片'), _t('首次授权读取最新一张；回到 App 时只提示上次检查后新增的那张，点开图片气泡才上传。'),
        h('input', { type: 'checkbox', role: 'switch', class: 'settings-switch', 'aria-label': _t('相册新图片'), checked: on, disabled: photosBusy || !supported, onchange: () => { if (photos.enabled()) { photos.disable(); refreshPhotos(); } else void allow(); } })),
      limited && on ? settingsActionRow(h('button', { type: 'button', class: 'btn', disabled: photosBusy, onclick: () => void allow() }, _t('重新选择照片'))) : null,
      h('p', { class: 'settings-note', role: 'status', hidden: supported && !on && !photosMessage }, message));
  }
  function refreshPhotos() {
    const current = document.querySelector('[data-photo-settings]');
    if (!current) return;
    const focused = current.contains(document.activeElement), next = photosSection();
    if (!next) return;
    current.replaceWith(next);
    if (focused) document.querySelector('[data-photo-settings] [role=switch]:not(:disabled)')?.focus();
  }
  window.addEventListener('pi-capabilities-change', refreshPhotos);
  function orientationStatusIsRoutine(status) { return /^(已保持竖屏|已跟随系统方向|本次游戏已切换横屏)$/.test(status || ''); }
  function orientationSection() {
    const controller = window.piOrientation;
    // 不再提供「进入全屏」重试按钮：App 内与多数浏览器上它都换不来方向锁定，只留失败文案（2026-12 去掉）。
    return h('div', { class: 'settings-capability-rows', 'data-orientation-settings': '' },
      settingsRow(_t('保持竖屏'), _t('仅保存在本设备；游戏切横屏前会确认，退出游戏后恢复。部分浏览器不支持网页锁定方向时，请在系统里锁定竖屏。'),
        h('input', { type: 'checkbox', role: 'switch', class: 'settings-switch', 'aria-label': _t('保持竖屏'), checked: controller?.enabled() !== false, disabled: !controller,
          onchange: event => controller.setEnabled(event.currentTarget.checked) })),
      h('p', { class: 'settings-note', role: 'status', hidden: orientationStatusIsRoutine(controller?.status()) }, controller?.status() || _t('方向设置正在加载，请刷新后重试。')));
  }
  window.addEventListener('pi-orientation-change', () => {
    const current = document.querySelector('[data-orientation-settings]');
    if (!current) return;
    // Keep the focused checkbox and its native interaction intact.
    const checkbox = current.querySelector('input');
    if (checkbox) checkbox.checked = window.piOrientation.enabled();
    const status = current.querySelector('[role="status"]');
    status.textContent = window.piOrientation.status(); status.hidden = orientationStatusIsRoutine(status.textContent);
  });
  // 消息展示模式（本机）：极简 / 压缩 / 全文。runtime.js 没加载时直接读写同一份键；旧「回合汇总模式」开着的设备算压缩。
  const MESSAGE_MODES = [['minimal', _t('极简')], ['compact', _t('压缩')], ['full', _t('全文')]];
  const MESSAGE_MODE_DESC = {
    minimal: _t('只看 agent 写给你的回复；执行记录、后台任务和平台消息收进每轮顶部的小胶囊，点开看这一轮全文。'),
    compact: _t('长回复、带产出物或待决定的回合在轮末汇总为结论卡片，正文默认折叠、一键可看。'),
    full: _t('完整显示每一轮的执行记录、后台任务和平台消息。'),
  };
  function messageModeDesc(mode) { return MESSAGE_MODE_DESC[mode] || MESSAGE_MODE_DESC.minimal; }
  // 回复视图（本机）：摘要 / 原始。摘要模式下点「查看原始回复」按上面的原始回复样式展开。
  const REPLY_VIEWS = [['digest', _t('摘要')], ['original', _t('原始')]];
  const REPLY_VIEW_DESC = {
    digest: _t('每轮结束后由轻量模型把这一轮写给你的回复总结成一张卡片（结论、要点、产出物、待决定、风险），推荐操作也在卡片里；点「查看原始回复」看原文。'),
    original: _t('直接看 agent 写给你的原始回复，样式按下面的极简 / 压缩 / 全文。'),
  };
  function replyViewDesc(mode) { return REPLY_VIEW_DESC[mode] || REPLY_VIEW_DESC.original; }
  function replyView() {
    if (typeof window.piReplyView?.mode === 'function') return window.piReplyView.mode();
    try { return localStorage.getItem('pi-agent:reply-view:v1') === 'digest' ? 'digest' : 'original'; } catch { return 'original'; }
  }
  function setReplyView(mode) {
    if (typeof window.piReplyView?.setMode === 'function') return window.piReplyView.setMode(mode);
    const next = mode === 'digest' ? 'digest' : 'original';
    try { if (next === 'digest') localStorage.setItem('pi-agent:reply-view:v1', next); else localStorage.removeItem('pi-agent:reply-view:v1'); } catch { /* 忽略 */ }
    window.dispatchEvent(new CustomEvent('pi-reply-view-change', { detail: { mode: next } }));
    return next;
  }
  window.addEventListener('pi-reply-view-change', () => {
    const row = document.querySelector('[data-reply-view-settings]');
    if (!row) return;
    const mode = replyView();
    for (const b of row.querySelectorAll('[data-reply-view]')) { const on = b.dataset.replyView === mode; b.classList.toggle('active', on); b.setAttribute('aria-checked', String(on)); }
    const desc = row.querySelector('.settings-row-text p');
    if (desc) desc.textContent = replyViewDesc(mode);
  });
  function messageMode() {
    if (typeof window.piMessageMode?.mode === 'function') return window.piMessageMode.mode();
    try {
      const v = localStorage.getItem('pi-agent:message-mode:v1');
      if (MESSAGE_MODES.some(([id]) => id === v)) return v;
      return localStorage.getItem('pi-agent:turn-summary-mode:v1') === '1' ? 'compact' : 'minimal';
    } catch { return 'minimal'; }
  }
  function setMessageMode(mode) {
    if (typeof window.piMessageMode?.setMode === 'function') return window.piMessageMode.setMode(mode);
    try { localStorage.setItem('pi-agent:message-mode:v1', mode); localStorage.removeItem('pi-agent:turn-summary-mode:v1'); } catch { /* 忽略 */ }
    window.dispatchEvent(new CustomEvent('pi-message-mode-change', { detail: { mode } }));
    window.dispatchEvent(new CustomEvent('pi-turn-summary-mode-change', { detail: { enabled: mode === 'compact' } }));
    return mode;
  }
  window.addEventListener('pi-message-mode-change', () => {
    const row = document.querySelector('[data-message-mode-settings]');
    if (!row) return;
    const mode = messageMode();
    for (const b of row.querySelectorAll('[data-message-mode]')) { const on = b.dataset.messageMode === mode; b.classList.toggle('active', on); b.setAttribute('aria-checked', String(on)); }
    const desc = row.querySelector('.settings-row-text p');
    if (desc) desc.textContent = messageModeDesc(mode);
  });
  // PC 会话列表「用量栏置顶」：只是本设备的显示偏好；列表模块（runtime-directory.js）按路由懒加载，这里先直接读写同一个本机键
  function usageTopEnabled() {
    if (typeof window.piUsageTopbar?.enabled === 'function') return !!window.piUsageTopbar.enabled();
    try { return localStorage.getItem('pi-agent:usage-topbar:v1') === '1'; } catch { return false; }
  }
  function setUsageTopEnabled(on) {
    if (typeof window.piUsageTopbar?.setEnabled === 'function') return window.piUsageTopbar.setEnabled(!!on);
    try {
      if (on) localStorage.setItem('pi-agent:usage-topbar:v1', '1');
      else localStorage.removeItem('pi-agent:usage-topbar:v1');
    } catch { /* 忽略 */ }
    window.dispatchEvent(new CustomEvent('pi-usage-topbar-change', { detail: { enabled: !!on } }));
    return !!on;
  }
  window.addEventListener('pi-usage-topbar-change', () => {
    const checkbox = document.querySelector('[data-usage-top-settings] input[role="switch"]');
    if (checkbox) checkbox.checked = usageTopEnabled();
  });
  // 通知：push 通知（本设备的系统推送与发送场景）、通知服务（平台场景）、toast 通知（应用内轻提示）。
  // 三个块各管自己的开关：push 是设备级推送，通知服务是记进会话列表的场景，toast 是页面内几秒消失的提示。
  /**
   * 通知页每一块的组头：标题 + 「本机 / 所有设备」小标签 + 一句话说明它从哪里收到。
   * 生效范围写在组头上，不再散在每行说明和页尾脚注里。
   */
  function scopeGroupHead(label, scope, hint, attrs = {}) {
    return h("div", { class: "settings-group-head settings-scope-head", ...attrs },
      h("span", { class: "settings-group-label" }, label),
      h("span", { class: "settings-scope-chip" }, scope),
      hint ? h("p", { class: "settings-scope-hint" }, hint) : null);
  }
  function notificationsSection() {
    const notificationPanel = window.sessionNotifications?.panel?.();
    return [
      h("div", { class: "settings-scope-group", "data-notify-group": "push" },
        scopeGroupHead(_t("推送到这台设备"), _t("本机"), _t("锁屏、关掉页面也能收到")),
        h("section", { class: "card settings-rows", "data-push-settings": "" },
          notificationPanel || h("p", { class: "settings-note" }, _t("通知设置正在加载，请稍后重试。")))),
      noticeServiceSection(),
      toastSceneSection(),
    ].flat().filter(Boolean);
  }

  // 页面内提示（原 toast 通知）：toast.js 里登记的场景，一个场景一个开关；场景名已经说清楚，不再逐行加说明。
  function toastSceneSection() {
    const settings = window.piToastSettings;
    const scenes = typeof settings?.scenes === "function" ? settings.scenes() : [];
    return h("div", { class: "settings-scope-group", "data-notify-group": "toast" },
      scopeGroupHead(_t("页面内提示"), _t("本机"), _t("打开页面时出现，几秒后自动消失")),
      h("section", { class: "card settings-rows", "data-toast-scene-settings": "" },
        !scenes.length ? h("p", { class: "settings-note" }, _t("页面内提示设置还没有加载，请刷新后重试。")) : null,
        ...scenes.map((scene) => settingsRow(scene.name, "", h("input", {
          type: "checkbox", role: "switch", class: "settings-switch", "aria-label": scene.name, checked: scene.enabled !== false,
          onchange: (event) => {
            const on = event.currentTarget.checked;
            settings?.setEnabled?.(scene.id, on);
            announce(_t("{v1}{name}提示", { v1: on ? _t("已开启") : _t("已关闭"), name: scene.name }));
          },
        }), { attrs: { "data-toast-scene": scene.id } }))),
      h("p", { class: "settings-note" }, _t("警告和错误总会显示，不受这里控制。")));
  }

  // 设备权限（原「授权」）：本设备的能力开关。系统通知权限已并进「通知」页的推送总开关；登录会话在「通用」组自己一条。
  function permissionsSection() {
    return [
      h("div", { class: "settings-scope-group" },
        scopeGroupHead(_t("这台设备"), _t("本机"), ""),
        h("section", { class: "card settings-rows", "data-permission-settings": "" },
          clipboardSection(),
          photosSection(),
          orientationSection()),
        h("p", { class: "settings-note" }, _t("系统设置里可以随时撤销。"))),
    ].flat().filter(Boolean);
  }

  // 运行时配置（连接检查、模型可选、工作目录与历史授权、用量、本机历史）：
  // 原来在会话列表右上角「更多」里，现在作为系统设置的一行；内容与 #/runtimes 是同一份。
  // 拆分后三个设置页都复用资源模块（模型资源 / 搜索增强 / 网络资源）：按需装上脚本并读一次读数。
  function resourcesPanelReady() {
    const s = state();
    if (typeof window.piResourcePanels !== "object" || !window.piResourcePanels) {
      if (!s.resourcesModuleLoading) {
        s.resourcesModuleLoading = true;
        const loading = ensureSectionModule("resources");
        if (!loading) s.resourcesModuleLoading = false;
        else void loading.finally(() => {
          s.resourcesModuleLoading = false;
          if (ui.view === "settings" && ["runtimes", "enhancement", "remote"].includes(menuSection())) renderMain();
        });
      }
      return false;
    }
    if (!s.resourcesLoaded) {
      s.resourcesLoaded = true;
      void Promise.resolve()
        .then(() => window.loadResources({ force: !ui.resources }))
        .catch(() => {})
        .finally(() => { if (ui.view === "settings" && ["runtimes", "enhancement", "remote"].includes(menuSection())) renderMain(); });
    }
    return true;
  }
  function resourcePanelPlaceholder(label) {
    return modulePlaceholder(label, !!state().resourcesModuleLoading);
  }

  function backgroundNavigation() {
    const backTarget = "#/settings/runtimes", backLabel = _t("返回运行时配置");
    return { title: _t("后台模型调用"), backLabel, backTarget,
      backAttrs: { class: "settings-back nav-pill", href: backTarget, "aria-label": backLabel } };
  }

  /** 页面只保留一份服务端快照；未保存的编辑和勾选与快照分离。 */
  function backgroundModelsPage() {
    const path = "/api/background-models";
    const head = settingsHeader(backgroundNavigation());
    const status = h("div", { class: "bm-status", role: "status" });
    const area = h("div", { class: "bm-area" });
    const page = h("section", { class: "settings-app settings-refined settings-detail bm-page" },
      headStuckSentinel(head), head, h("div", { class: "settings-app-body" }, status, area));
    const button = (text, onclick, attrs = {}) => h("button", { type: "button", class: "btn-link", onclick, ...attrs }, text);
    const row = (...children) => h("div", { class: "bm-line" }, ...children);
    const card = (...children) => h("div", { class: "card settings-rows" }, ...children);
    const hint = text => h("p", { class: "bm-hint" }, text);
    const option = (key, label, current) => h("option", { value: key, selected: key === current }, label);
    const select = (label, options, onchange) => h("select", { "aria-label": label, onchange: e => onchange(e.target.value) }, options);
    const rtName = id => RT_PRIORITY_LABELS[id] || id;
    const back = head.querySelector(".settings-back");
    let data, defaults, editable = false, saving = false, source = "", adding = false;
    const original = () => data.originalPlan.id;
    const plans = () => [...data.policy.plans, data.originalPlan];
    const find = id => plans().find(p => p.id === id);
    const count = id => data.counts[id] ?? 0;
    const profile = id => data.runtimes.find(rt => rt.runtime === id);
    const models = id => profile(id)?.models || [];
    const nameOf = c => models(c.runtime).find(m => m.id === c.model)?.label || c.model;
    function activeModel(choice) {
      const choices = models(choice.runtime);
      if (choice.model) return choices.find(m => m.id === choice.model);
      return choices.find(m => m.id === defaults[choice.runtime]?.model) || choices.find(m => m.isDefault) || choices[0];
    }
    function planName(plan) {
      if (plan.id === original()) return _t("默认方案");
      return plan.name === data.originalPlan.name ? _t("{name}（自定义）", { name: plan.name }) : plan.name;
    }
    function defaultGroups(scenes) {
      const groups = new Map();
      for (const scene of scenes) {
        const key = JSON.stringify(scene.defaultConfig);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(scene);
      }
      return [...groups.values()];
    }
    function configValues(config) {
      if (!config) return Array(3).fill(_t("未知"));
      const follow = _t("跟随运行时默认值");
      const backups = config.backups?.map(rtName).join(" → ");
      switch (config.source) {
        case "board": return [rtName(config.runtime), _t("按自愈板块设置"), _t("按自愈板块设置")];
        case "executor": return [_t("指定执行方"), follow, follow];
        case "priority": return [_t("按新会话优先级选择"), follow, follow];
        case "preview": return [backups, follow, follow];
        case "dual": return [_t("主评") + " Pi · " + _t("复审") + " " + backups, follow, follow];
      }
      const model = config.model === "deepseek/deepseek-flash" ? "DeepSeek Flash" : nameOf(config);
      const effort = config.source === "visual" ? _t("按评审范围选择关闭或高")
        : config.effort === "off" ? _t("关闭", { _ctx: "reasoning" }) : !config.effort ? _t("默认强度")
        : typeof rtEffortShort === "function" ? rtEffortShort(config.effort) : config.effort;
      return [rtName(config.runtime), model, effort];
    }
    function configSection(group) {
      const values = configValues(group[0].defaultConfig);
      const labels = ["Runtime", _t("模型"), _t("推理")];
      return h("section", { class: "bm-config bm-group" }, h("h3", {}, _t("运行配置")),
        card(labels.map((label, i) => h("div", { class: "settings-row bm-line" },
          h("small", { class: "bm-count" }, label), h("span", { class: "bm-single" }, values[i])))));
    }
    function defaultSummary() {
      const groups = defaultGroups(data.scenes.filter(s => s.planId === original()));
      if (!groups.length) return _t("还没有关联场景");
      if (groups.length > 1) return _t("按场景使用 {n} 种运行配置", { n: groups.length });
      const [runtime, model, effort] = configValues(groups[0][0].defaultConfig);
      return [runtime, model, model === effort ? "" : _t("推理{value}", { value: effort })].filter(Boolean).join(" · ");
    }
    function priorities(plan) {
      function group(order, label) {
        if (order === "original") return h("span", {}, _t("主评使用默认方案"));
        return h("span", { class: "bm-choices" }, label && h("b", {}, label), order.map((choice, i) => {
          const model = activeModel(choice);
          const name = model?.label || model?.id || choice.model || _t("跟随默认");
          return h("span", { class: "bm-choice" },
            h("span", { class: "bm-rank" }, String(i + 1)),
            h("span", {}, rtName(choice.runtime) + " · " + name),
            h("span", {}, i ? _t("备选") : _t("首选")));
        }));
      }
      return h("span", { class: "bm-priorities" }, group(plan.order, plan.secondary && _t("主评")),
        plan.secondary && group(plan.secondary, _t("复审")));
    }

    function message(text, action, label) {
      status.replaceChildren();
      if (text) status.append(h("span", { class: "bm-single" }, text));
      if (action) status.append(button(label, action));
    }
    async function load() {
      message(_t("正在读取方案…"));
      area.replaceChildren();
      head.hidden = false;
      try {
        const [view, access, settings] = await Promise.all([
          api(path), api("/api/runtime/access"), api("/api/runtime-settings"),
        ]);
        defaults = settings.defaultSessionByRuntime || {};
        data = view;
        editable = (access.canEditBackgroundModels ?? access.canEditSettings) === true && !view.invalid;
        browse();
        if (view.invalid) message(_t("后台配置损坏，已暂停调用。当前显示默认方案。"), load, _t("重新读取"));
      } catch (e) {
        message(e.message || _t("读取配置失败"), load, _t("重试"));
      }
    }
    // 服务端返回完整新快照。撤销使用这一次保存后的版本，不能覆盖其他窗口随后做的更改。
    async function write(change, done) {
      if (!editable || saving) return;
      const previous = data.policy;
      saving = true;
      area.inert = true;
      area.setAttribute("aria-busy", "true");
      message(_t("正在保存…"));
      try {
        data = await api(path, { method: change.policy ? "PUT" : "PATCH", body: JSON.stringify({ revision: data.revision, ...change }) });
      } catch (e) {
        const conflict = e.status === 409 || e.code === "RT_CONFLICT";
        message(conflict ? _t("配置已在其他窗口修改，重新读取将放弃当前编辑。") : e.message || _t("保存失败"),
          load, _t("重新读取"));
        if (page.isConnected) window.scrollTo(0, 0);
        return;
      } finally {
        saving = false;
        area.inert = false;
        area.removeAttribute("aria-busy");
      }
      if (!page.isConnected) return;
      done(() => write({ policy: previous }, () => { browse(); message(_t("已撤销本次更改")); }));
    }

    // 窄屏滚动整个页面，宽屏的方案目录另有独立滚动条。场景详情不能覆盖目录的位置。
    let listY = 0, listTop = 0;
    function rememberList() {
      const directory = area.querySelector(".bm-plans");
      if (!directory?.getClientRects().length) return;
      listY = window.scrollY;
      listTop = directory.scrollTop;
    }
    function returnToList(id) {
      browse();
      const directory = area.querySelector(".bm-plans");
      window.scrollTo(0, listY);
      const trigger = id ? directory.querySelector(`[data-edit="${id}"]`) : directory.querySelector("button");
      trigger?.focus({ preventScroll: true });
    }
    back.addEventListener("click", e => {
      if (adding || source || (page.dataset.list === "true" && matchMedia("(max-width: 860px)").matches)) {
        e.preventDefault();
        if (saving) return;
        if (adding) browse(source);
        else returnToList();
      }
    });
    function browse(id = "", add = false, showList = false) {
      source = id;
      adding = add;
      head.hidden = false;
      page.dataset.list = String(!!source || showList);
      page.classList.remove("bm-editing");
      message(editable ? "" : _t("当前入口只读，请在本机修改。"));
      function pick(key, title, sub, n, edit) {
        const total = h("span", { class: "bm-count" }, _t("{n} 项", { n }),
          !edit && h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›"));
        const name = h("strong", {}, title);
        const content = edit ? [h("span", { class: "bm-line" }, name, total), sub]
          : [h("span", { class: "settings-row-text" }, name, h("small", {}, sub)), total];
        return h("div", { class: edit ? "settings-row bm-plan" : "settings-row" },
          button(content, () => { rememberList(); browse(key, false, true); },
            { class: "bm-pick", "aria-current": String(key === source), "data-plan": key }),
          edit && button(editable ? _t("编辑") : _t("查看"), edit, { "data-edit": key, "aria-label": (editable ? _t("编辑") : _t("查看")) + title }));
      }
      const directory = h("section", { class: "bm-plans" },
        row(h("h2", {}, _t("配置方案")), editable && button(_t("新建方案"), () => editor())),
        card(pick("", _t("全部场景"), editable ? _t("跨模块批量分配") : _t("查看场景归属"), data.scenes.length)),
        card(data.policy.plans.map(p => pick(p.id, planName(p), priorities(p), count(p.id), () => editor(p))),
          pick(original(), planName(data.originalPlan), defaultSummary(), count(original()))));
      area.replaceChildren(directory, sceneList());
      directory.scrollTop = listTop;
      if (page.isConnected) window.scrollTo(0, 0);
    }

    // 目录和编辑抽屉共用搜索、筛选和当前结果全选。切换模块不清空其他模块的选择。
    function sceneSelection(candidates, picked, mode, onChange) {
      const picker = mode === "picker";
      const wrap = picker ? rows => h("div", { class: "ri-card" }, rows) : card;
      const planLabel = s => planName(find(s.planId));
      const search = h("input", { type: "search", placeholder: _t("搜索场景"), "aria-label": _t("搜索场景"), oninput: renderRows });
      const filter = select(_t("按模块筛选"), [option("", _t("全部模块")), Object.entries(data.modules).map(([k, n]) => option(k, n))], renderRows);
      const checkAll = h("input", { type: "checkbox", onchange: () => {
        for (const s of visible) checkAll.checked ? picked.add(s.id) : picked.delete(s.id);
        renderRows();
      } });
      const scope = h("span");
      const list = h("div", { class: "bm-results" });
      let visible = [];
      function update() {
        const n = visible.filter(s => picked.has(s.id)).length;
        checkAll.disabled = !visible.length;
        checkAll.checked = !!n && n === visible.length;
        checkAll.indeterminate = n > 0 && n < visible.length;
        scope.textContent = _t("全选当前 {n} 项", { n: visible.length });
        onChange();
      }
      function renderRows() {
        const q = search.value.trim().toLowerCase();
        visible = candidates.filter(s => (!filter.value || s.module === filter.value) &&
          [s.name, data.modules[s.module], planLabel(s)].join(" ").toLowerCase().includes(q));
        list.replaceChildren();
        const showConfig = mode === "assigned" && source === original();
        const groups = showConfig ? defaultGroups(visible)
          : Object.keys(data.modules).map(key => visible.filter(s => s.module === key)).filter(group => group.length);
        for (const group of groups) {
          const name = showConfig ? _t("关联场景 · {n}", { n: group.length }) : data.modules[group[0].module];
          if (showConfig) list.append(configSection(group));
          const combined = showConfig && group[0].defaultConfig?.model && ["quickReply", "turnDigest"].every(id => group.some(s => s.id === id));
          list.append(h("section", { class: "bm-group" }, h("h3", {}, name), wrap(group.map(s => {
            const info = mode !== "assigned" ? planLabel(s) : s.fixedRuntime ? _t("指定执行方") : s.dual ? _t("独立双评") : s.execution ? _t("创建前切换") : "";
            return h(editable ? "label" : "div", { class: "bm-check" },
              editable && h("input", { type: "checkbox", value: s.id, checked: picked.has(s.id), onchange: e => {
                e.target.checked ? picked.add(s.id) : picked.delete(s.id);
                update();
              } }), h("span", { class: "bm-single" }, s.name), h("small", {}, info));
          })), combined ? hint(_t("推荐操作和回复摘要同时生成时合并调用。")) : null));
        }
        if (!visible.length) {
          const empty = mode === "add" || picker ? _t("所有场景已移入") : _t("还没有关联场景");
          list.append(h("p", { class: "bm-empty" }, q || filter.value ? _t("没有匹配的场景") : empty));
        }
        update();
        list.scrollTop = 0;
      }
      renderRows();
      return {
        fields: h("div", { class: "bm-fields" }, search, filter),
        all: h("label", { class: "bm-check" }, checkAll, scope),
        list, renderRows,
      };
    }

    function sceneList() {
      const current = find(source);
      const picked = new Set();
      const candidates = data.scenes.filter(s => adding ? s.planId !== source : !source || s.planId === source);
      const clear = button("", () => { picked.clear(); renderRows(); });
      const target = select(_t("分配到方案"), [!adding && option("", _t("选择目标方案")),
        plans().filter(p => adding ? p.id === source : p.id !== source).map(p => option(p.id, planName(p)))], update);
      target.disabled = adding;
      const note = h("small", { role: "status" });
      const move = button("", () => {
        const planId = target.value;
        const sceneIds = changed().map(s => s.id);
        if (!planId || !sceneIds.length) return;
        void write({ planId, sceneIds }, undo => {
          browse(planId);
          message(_t("已移入「{name}」{n} 个场景", { name: planName(find(planId)), n: sceneIds.length }), undo, _t("撤销"));
        });
      }, { class: "btn primary" });
      const transfer = h("div", { class: "bm-transfer" }, row(target, move), note);
      const changed = () => data.scenes.filter(s => picked.has(s.id) && s.planId !== target.value);
      function update() {
        clear.hidden = transfer.hidden = !picked.size;
        clear.textContent = _t("已选 {n} 项 · 清空", { n: picked.size });
        const moved = changed();
        move.disabled = !target.value || !moved.length;
        move.textContent = adding ? _t("移入 {n} 项", { n: moved.length }) : _t("确认分配");
        note.textContent = !target.value ? _t("请选择目标方案") : !moved.length ? _t("所选场景已在此方案中")
          : moved.some(s => s.fixedRuntime) && target.value !== original() ? _t("指定执行方缺席时，该场景暂停执行。")
          : _t("{n} 个场景将从原方案移出。", { n: moved.length });
      }
      const { fields, all, list, renderRows } = sceneSelection(candidates, picked,
        adding ? "add" : source ? "assigned" : "all", update);
      const tools = h("div", { class: "bm-tools" }, fields, editable && row(all, clear), editable && transfer);
      return h("section", { class: "bm-scenes" },
        row(h("h2", { class: "bm-single" }, adding ? _t("添加场景") : current ? planName(current) : _t("全部场景")),
          current && h("div", { class: "bm-actions" }, adding ? button(_t("取消"), () => browse(source)) : [
            source !== original() && button(editable ? _t("编辑方案") : _t("查看方案"), () => editor(current)),
            editable && button(_t("添加场景"), () => browse(source, true))])),
        !adding && current ? (source === original() ? null : priorities(current)) : hint(adding ? _t("选中后移入「{name}」", { name: planName(current) }) :
          editable ? _t("勾选场景后，可统一分配到同一套方案。") : _t("每个场景使用一套方案。")), tools, list);
    }

    function editor(existing) {
      const policy = structuredClone(data.policy);
      const plan = existing ? policy.plans.find(p => p.id === existing.id)
        : { id: "plan-" + crypto.getRandomValues(new Uint32Array(3)).join("-"), name: "", order: [{ runtime: profile("pi")?.runtime || data.runtimes[0].runtime }] };
      if (!existing) policy.plans.push(plan);
      const initiallyEmpty = !count(plan.id);
      const members = () => data.scenes.filter(s => policy.assignments[s.id] === plan.id);
      const name = h("input", { value: plan.name, maxlength: 40, placeholder: _t("例如，文档分析"), readOnly: !editable });
      const result = h("div", { class: "sr-only", role: "status" });
      rememberList();
      // 先恢复目录再压入编辑层，浏览器退层时才会恢复目录的滚动位置，而非场景明细的位置。
      if (page.dataset.list === "true" && matchMedia("(max-width: 860px)").matches) {
        page.dataset.list = "false";
        window.scrollTo(0, listY);
      }
      page.classList.add("bm-editing");
      window.piOverlays?.reconcile();
      head.hidden = true;
      message("");
      function cancel() {
        if (!saving) returnToList(existing?.id);
      }
      function savePlan() {
        plan.name = name.value.trim();
        if (!plan.name || (plan.name !== existing?.name && plans().some(p => p.id !== plan.id && p.name === plan.name))) {
          message(plan.name ? _t("方案名称已存在") : _t("请填写方案名称"));
          name.focus();
          window.scrollTo(0, 0);
          return;
        }
        void write({ policy }, () => {
          const affected = count(plan.id);
          if (!existing) return browse(plan.id, !affected);
          returnToList(plan.id);
          const text = affected ? _t("已更新 {n} 个关联场景的方案", { n: affected }) : _t("已保存「{name}」", { name: plan.name });
          window.piNotice.show({ key: "background-model-saved", scene: "action", tone: "success", text, ttl: 1800 });
        });
      }
      function removePlan() {
        if (!existing || !initiallyEmpty || members().length) return;
        const next = { ...data.policy, plans: data.policy.plans.filter(p => p.id !== plan.id) };
        void write({ policy: next }, undo => { returnToList(); message(_t("已删除「{name}」", { name: existing.name }), undo, _t("撤销")); });
      }
      const reviewState = h("small");
      const chevron = () => rtMiniIcon(["m10 7 5 5-5 5"], { size: 17 });
      const effortLabel = value => typeof rtEffortShort === "function" ? rtEffortShort(value) : value;
      function configuration(choice, model) {
        if (!choice.model && !choice.effort) return _t("跟随默认");
        const label = choice.model ? (model ? model.label || model.id : choice.model + _t("（不可用）")) : _t("跟随默认");
        const efforts = model?.efforts || [];
        if (!efforts.length && !choice.effort) return label;
        const strength = choice.effort ? effortLabel(choice.effort) + (efforts.includes(choice.effort) ? "" : _t("（不可用）")) : _t("默认强度");
        return label + " · " + strength;
      }
      // 抽屉跟随设置页一起卸载，关闭、返回或点遮罩都不写回草稿。
      function sheet(title, content, { headerAction, footerAction } = {}) {
        const close = button(rtMiniIcon(["M18 6 6 18", "m6 6 12 12"], { size: 20 }), () => dialog.close(),
          { class: "ri-sheet-close", autofocus: true, "aria-label": _t("关闭") });
        const heading = h("strong", { id: "bm-sheet-title" }, title);
        const dialog = h("dialog", { class: "pi-sheet room-member-sheet bm-sheet" + (headerAction ? " bm-picker" : ""), closedby: "any", "aria-labelledby": "bm-sheet-title",
          onclose: () => dialog.remove() },
          h("div", { class: "pi-sheet-handle", "aria-hidden": "true" }),
          h("div", { class: "pi-sheet-head" }, headerAction ? [close, heading, headerAction] : [heading, close]),
          h("div", { class: "pi-sheet-body" }, content),
          footerAction && h("div", { class: "pi-sheet-foot" }, footerAction));
        page.append(dialog);
        dialog.showModal();
        return dialog;
      }
      function editChoice(entry, index, available, apply) {
        let draft = { ...entry };
        const title = h("span");
        const body = h("div");
        function paint(focusGroup) {
          title.textContent = index < 0 ? _t("添加运行时") : rtName(draft.runtime) + " · " + _t("第 {n} 顺位", { n: index + 1 });
          const groups = [];
          let focused;
          function group(label, options, current, update, tabs = true) {
            const controls = h("div", { class: tabs ? "inpage-tabs ri-seg" : "ri-card", role: "group", "aria-label": label });
            for (const [value, text, disabled] of options) {
              const selected = value === current;
              const item = button([h("span", { class: "bm-single" }, text), !tabs && selected && rtMiniIcon(["m5 12.5 4.5 4.5L19 7.5"], { size: 17 })],
                () => {
                  if (selected) return;
                  update(value);
                  paint(label);
                }, { class: tabs ? "" : "ri-opt", disabled, "aria-pressed": String(selected) });
              if (selected && label === focusGroup) focused = item;
              controls.append(item);
            }
            groups.push(h("p", { class: "ri-sheet-label" }, label), controls);
          }
          if (index < 0 || available.length > 1) group(_t("运行时"), available.map(rt => [rt.runtime, rtName(rt.runtime)]),
            draft.runtime, runtime => { draft = { runtime }; });
          const model = activeModel(draft);
          const options = [["", _t("跟随默认")], ...models(draft.runtime).map(m => [m.id, m.label || m.id])];
          if (draft.model && !model) options.push([draft.model, draft.model + _t("（不可用）"), true]);
          group(_t("模型"), options, draft.model || "", value => {
            if (value) draft.model = value; else delete draft.model;
            delete draft.effort;
          }, false);
          const efforts = model?.efforts || [];
          if (efforts.length || draft.effort) {
            const strengths = [["", _t("默认")], ...efforts.map(e => [e, effortLabel(e)])];
            if (draft.effort && !efforts.includes(draft.effort)) strengths.push([draft.effort, draft.effort + _t("（不可用）"), true]);
            group(_t("推理强度"), strengths, draft.effort || "", value => {
              if (value) draft.effort = value; else delete draft.effort;
            });
          }
          body.replaceChildren(...groups);
          focused?.focus({ preventScroll: true });
          focused?.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        paint();
        const done = button(index < 0 ? _t("添加") : _t("完成"), () => { dialog.close(); apply(draft); }, { class: "btn primary" });
        const dialog = sheet(title, body, { footerAction: done });
      }
      function priority(field) {
        const primary = field === "order";
        const section = h("section", { class: "bm-priority" });
        function draw() {
          const order = plan[field] || [];
          const list = h("div", { class: primary ? "ri-card bm-order" : "bm-order" });
          section.replaceChildren();
          if (primary) section.append(h("h2", {}, _t("运行时优先级"),
            editable && Array.isArray(order) && order.length > 1 && h("small", {}, _t("拖动手柄排序"))));
          else reviewState.textContent = order.length ? _t("自定义") : _t("跟随主评");
          if (order === "original") {
            section.append(hint(_t("主评使用默认方案")), ...(editable ? [button(_t("自定义主评顺序"), () => { plan.order = [{ runtime: "pi" }]; draw(); })] : []));
            return;
          }
          const available = data.runtimes.filter(rt => !order.some(c => c.runtime === rt.runtime));
          function update(index, draft) {
            order[index] = draft;
            plan[field] = order;
            draw();
            section.querySelectorAll(".bm-edit")[index]?.focus({ preventScroll: true });
          }
          const add = editable && available.length ? button([
            h("span", { class: "ri-add-icon", "aria-hidden": "true" }, rtMiniIcon(["M12 5v14", "M5 12h14"], { size: 16 })), _t("添加运行时")
          ], () => {
            const next = !primary && available.find(rt => rt.runtime !== plan.order[0]?.runtime);
            editChoice({ runtime: (next || available[0]).runtime }, -1, available, draft => update(order.length, draft));
          }, { class: "ri-add bm-add" }) : null;
          function syncRanks() {
            list.querySelectorAll("article").forEach((el, i) => {
              const rank = _t("第 {n} 顺位", { n: i + 1 });
              el.querySelector(".bm-rank").textContent = String(i + 1);
              el.setAttribute("aria-label", rank);
              el.querySelector(".bm-handle")?.setAttribute("aria-label", [rtName(order[i].runtime), rank, _t("拖动排序，点按调整或移除")].join(" · "));
            });
          }
          function move(c, to) {
            const from = order.indexOf(c);
            if (to === from || to < 0 || to >= order.length) return;
            const items = [...list.querySelectorAll("article")];
            const top = items.map(el => el.getBoundingClientRect().top);
            const node = items[from], ref = items[to + (to > from ? 1 : 0)] || add;
            if (list.moveBefore) list.moveBefore(node, ref);
            else list.insertBefore(node, ref);
            order.splice(from, 1);
            order.splice(to, 0, c);
            syncRanks();
            if (!matchMedia("(prefers-reduced-motion: reduce)").matches) items.forEach((el, i) => {
              const dy = top[i] - el.getBoundingClientRect().top;
              if (dy) el.animate([{ translate: "0 " + dy + "px" }, { translate: "0 0" }], { duration: 160, easing: "ease-out" });
            });
            node.querySelector(".bm-handle").focus({ preventScroll: true });
            node.scrollIntoView({ block: "nearest" });
            result.textContent = _t("{runtime} 已移至第 {n} 顺位", { runtime: rtName(c.runtime), n: to + 1 });
          }
          function actions(c) {
            const index = order.indexOf(c);
            const step = (label, to) => button(label, () => { dialog.close(); move(c, to); },
              { class: "ri-opt", disabled: to < 0 || to >= order.length });
            const remove = button(_t("移除"), () => {
              dialog.close();
              order.splice(index, 1);
              if (!order.length) delete plan[field];
              draw();
              const handles = section.querySelectorAll(".bm-handle");
              (handles[Math.min(index, handles.length - 1)] || section.querySelector(".bm-add"))?.focus({ preventScroll: true });
            }, { class: "ri-opt bm-remove", disabled: primary && order.length === 1 });
            const dialog = sheet(rtName(c.runtime) + " · " + _t("第 {n} 顺位", { n: index + 1 }),
              h("div", { class: "ri-card" }, step(_t("上移"), index - 1), step(_t("下移"), index + 1), remove));
          }
          for (const c of order) {
            const model = activeModel(c);
            const edit = () => {
              const choices = data.runtimes.filter(rt => rt.runtime === c.runtime || available.includes(rt));
              editChoice(c, order.indexOf(c), choices, draft => update(order.indexOf(c), draft));
            };
            const label = configuration(c, model);
            const content = [
              typeof rtAvatar === "function" ? rtAvatar(c.runtime, c.model || model?.id) : runtimePriorityIcon(c.runtime),
              h("span", { class: "ri-text" }, h("b", {}, rtName(c.runtime)),
                h("span", { class: "ri-conf" }, h("span", {}, label), editable && chevron()))
            ];
            const handle = editable && button(runtimePriorityGripIcon(), null, {
              class: "bm-handle", title: _t("拖动排序，点按调整或移除"), "data-no-app-swipe": "",
              onkeydown: e => {
                if (dragging || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
                e.preventDefault();
                move(c, order.indexOf(c) + (e.key === "ArrowUp" ? -1 : 1));
              },
            });
            const article = h("article", { class: "room-invite-row", "data-runtime": c.runtime },
              h("span", { class: "bm-rank", "aria-hidden": "true" }),
              editable ? button(content, edit, { class: "bm-edit", "aria-label": rtName(c.runtime) + " · " + label })
                : h("div", { class: "bm-edit" }, content), handle);
            list.append(article);
            if (editable) bindDrag(handle, article, list, to => move(c, to), () => actions(c));
          }
          if (add) list.append(add);
          syncRanks();
          if (list.childElementCount) section.append(list);
        }
        draw();
        return section;
      }
      // 先改当前编辑副本。方案、顺位和关联共用一次版本校验和写入。
      const addScenes = button(_t("添加场景"), openPicker);
      const linkedCount = h("span", { class: "bm-single", "aria-live": "polite" });
      const linkedRows = h("div", { class: "ri-card" });
      const linkedHint = hint("");
      const linked = h("section", { class: "bm-linked" },
        h("h2", {}, linkedCount, editable && addScenes), linkedRows, linkedHint);
      const deleteButton = editable && existing && initiallyEmpty
        ? button(_t("删除方案"), removePlan, { class: "btn-link bm-delete" }) : null;
      function drawMembers() {
        const assigned = members();
        linkedCount.textContent = _t("关联场景 · {n}", { n: assigned.length });
        linkedRows.hidden = !assigned.length;
        linkedRows.replaceChildren(...assigned.map((s, index) => {
          const remove = () => {
            // 撤回本次跨方案移入时保留原归属。已保存的关联移除后回到系统默认。
            if (s.planId !== plan.id && s.planId !== original()) policy.assignments[s.id] = s.planId;
            else delete policy.assignments[s.id];
            drawMembers();
            const buttons = linkedRows.querySelectorAll("button");
            (buttons[index] || buttons[index - 1] || addScenes).focus({ preventScroll: true });
          };
          return h("div", { class: "bm-check" }, h("span", { class: "bm-single" }, s.name),
            editable && button(_t("移除"), remove, { "aria-label": _t("移除 {v1}", { v1: s.name }) }));
        }));
        linkedHint.textContent = !assigned.length ? _t("还没有关联场景")
          : editable ? _t("移除后使用默认方案，保存方案后生效。") : "";
        if (deleteButton) deleteButton.hidden = !!assigned.length;
      }
      function openPicker() {
        const candidates = data.scenes.filter(s => policy.assignments[s.id] !== plan.id)
          .map(s => ({ ...s, planId: policy.assignments[s.id] ?? original() }));
        const picked = new Set();
        const note = h("small", { role: "status" });
        const confirm = button("", () => {
          for (const id of picked) policy.assignments[id] = plan.id;
          dialog.close();
          drawMembers();
        }, { class: "btn primary" });
        const { fields, all, list } = sceneSelection(candidates, picked, "picker", () => {
          const moved = candidates.filter(s => picked.has(s.id) && s.planId !== original()).length;
          confirm.disabled = !picked.size;
          confirm.textContent = picked.size ? _t("添加 {n} 项", { n: picked.size }) : _t("添加");
          note.textContent = moved ? _t("{n} 项将从其他方案移入", { n: moved }) : _t("保存方案后生效");
        });
        const dialog = sheet(_t("添加场景"), [h("search", {}, fields, row(all, note)), list], { headerAction: confirm });
      }
      drawMembers();
      const title = !editable ? _t("查看方案") : existing ? _t("编辑方案") : _t("新建方案");
      area.replaceChildren(h("div", { class: "bm-form" },
        row(h("span", { class: "settings-head-veil", "aria-hidden": "true" }), h("h1", {}, title), h("div", { class: "bm-actions" },
          button(editable ? _t("取消") : _t("返回"), cancel, { "data-bm-cancel": "" }),
          editable && button(_t("保存"), savePlan, { class: "btn primary" }))),
        h("label", { class: "bm-name ri-card" }, _t("方案名称"), name),
        result, priority("order"),
        h("details", { class: "ri-card", open: !!plan.secondary },
          h("summary", {}, _t("独立复审顺序"), reviewState, chevron()),
          hint(_t("双模型评审时，自动跳过主评使用的运行时。")), priority("secondary")),
        linked, deleteButton));
      window.scrollTo(0, 0);
    }

    // 只用手柄捕获单个指针。拖动中显示落点，释放时再同步 DOM 和配置数组。
    let dragging = false;
    function bindDrag(handle, item, list, move, tap) {
      let moved = false;
      handle.addEventListener("click", e => {
        if (!dragging && (!moved || !e.detail)) tap();
        moved = false;
      });
      handle.addEventListener("pointerdown", e => {
        if (!e.isPrimary || e.button !== 0 || dragging) return;
        const id = e.pointerId;
        handle.setPointerCapture(id);
        dragging = true;
        const listeners = new AbortController();
        const opts = { signal: listeners.signal };
        const siblings = [...list.querySelectorAll("article")].filter(el => el !== item);
        const from = [...list.children].indexOf(item);
        const start = list.getBoundingClientRect().top;
        let y = e.clientY, to = from, frame;
        moved = false;
        function update() {
          const top = list.getBoundingClientRect().top;
          item.style.translate = "0 " + (y - e.clientY + start - top) + "px";
          const pos = siblings.findIndex(el => el.offsetTop + el.offsetHeight / 2 > y - top);
          to = pos < 0 ? siblings.length : pos;
          list.toggleAttribute("data-drag", to !== from);
          const anchor = siblings[to] || list.querySelector(".bm-add");
          list.style.setProperty("--bm-drop", (anchor?.offsetTop ?? list.offsetHeight) + "px");
        }
        function scroll() {
          if (!list.isConnected) { finish(false); return; }
          const dy = y < 76 ? -9 : y > window.innerHeight - 64 ? 9 : 0;
          if (dy) { window.scrollBy(0, dy); update(); }
          frame = requestAnimationFrame(scroll);
        }
        function finish(apply) {
          listeners.abort();
          cancelAnimationFrame(frame);
          if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
          dragging = false;
          item.style.removeProperty("translate");
          item.classList.remove("bm-lift");
          list.removeAttribute("data-drag");
          list.style.removeProperty("--bm-drop");
          if (apply && moved) move(to);
          if (!apply) moved = true;
        }
        handle.addEventListener("pointermove", ev => {
          if (ev.pointerId !== id) return;
          y = ev.clientY;
          if (!moved && Math.abs(y - e.clientY) < 5) return;
          if (!moved) {
            moved = true;
            item.classList.add("bm-lift");
            frame = requestAnimationFrame(scroll);
          }
          update();
        }, opts);
        for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
          handle.addEventListener(type, ev => { if (ev.pointerId === id) finish(type === "pointerup"); }, opts);
        }
        document.addEventListener("keydown", ev => { if (ev.key === "Escape") finish(false); }, opts);
      });
    }
    void load();
    return page;
  }

  function runtimesSection() {
    const s = state();
    if (s.extra === "models") {
      if (!resourcesPanelReady()) return [resourcePanelPlaceholder(_t("模型资源"))];
      return [window.piResourcePanels.models()];
    }
    if (typeof window.rtRuntimesPanel !== "function") {
      return h("section", { class: "card settings-card" },
        h("h2", {}, _t("运行时配置")),
        h("p", { class: "muted small" }, _t("运行时配置还没有加载。刷新页面后再试。")));
    }
    if (!s.rtLoaded && !s.rtLoading) void loadRuntimeConfig();
    return window.rtRuntimesPanel();
  }
  // 运行时配置自己的读取：能力、各 runtime 状态、设置与授权。用量要扫本机记录，不阻塞其他卡片。
  async function loadRuntimeConfig() {
    const s = state();
    const call = (name) => (typeof window[name] === "function" ? Promise.resolve().then(() => window[name]()) : Promise.resolve());
    s.rtLoading = true;
    try {
      await Promise.all([call("rtLoadAccess"), call("rtLoadProfiles"), call("rtLoadSettings")]);
      void call("rtLoadUsage").then(() => { if (ui.view === "settings" && section() === "runtimes") renderMain(); });
    } catch (error) {
      if (ui.rt) ui.rt.error = _t("运行时配置：{v1}", { v1: error?.message || _t("读取失败") });
    } finally {
      s.rtLoading = false;
      s.rtLoaded = true;
    }
    if (ui.view === "settings" && section() === "runtimes") renderMain();
  }

  // 电脑上目录右侧的内容（设计稿 A）：本机与后端的当前状态摘要，顺手能处理的排在上面。
  // 页面结构没变，只是把原来那张只有三行解释的空卡换成可读的读数；手机不渲染这块（目录就是整页）。
  function statusServices() {
    let data = null;
    try { data = typeof ui === "undefined" ? null : ui.resources; } catch { data = null; }
    if (!data || !Array.isArray(data.services)) return null;
    const pending = data.services.filter((s) => ["not-configured", "configured-unverified", "last-failed", "quota-unavailable"].includes(s.state)).length;
    return { total: data.services.length, pending };
  }
  function statusProfiles() {
    const profiles = typeof ui === "undefined" ? null : ui.rt?.profiles;
    if (!Array.isArray(profiles) || !profiles.length) return null;
    return { total: profiles.length, ready: profiles.filter((p) => p && p.state === "executable").length, login: profiles.filter((p) => p && p.state === "needs-login").length };
  }
  function statusScenes() {
    const scenes = window.piToastSettings?.scenes?.();
    if (!Array.isArray(scenes) || !scenes.length) return null;
    return { total: scenes.length, on: scenes.filter((item) => item.enabled !== false).length };
  }
  function statusUpgrades() {
    const native = window.piNativeUpdate?.state?.();
    return runtimeUpdatesAlerts().length + (native?.available ? 1 : 0);
  }
  // 右栏的读数要真：进目录时顺手读一次运行时状态与账户资源，读到就重绘这一块（只读一次，不再循环）。
  function primeStatusReads() {
    const st = state();
    if (st.statusPrimed) return;
    st.statusPrimed = true;
    const mods = window.piRouteModules;
    const ensure = (id) => (typeof mods?.ensure === "function" && (!(typeof mods.has === "function") || mods.has(id)) && mods.state?.(id) !== "ready"
      ? Promise.resolve().then(() => mods.ensure(id)).catch(() => {})
      : Promise.resolve());
    const call = (name) => (typeof window[name] === "function" ? Promise.resolve().then(() => window[name]()) : Promise.resolve());
    // 手机目录整页重画；桌面只就地换左栏的状态字，不打断正在操作的分类页。
    const redraw = () => { if (ui.view !== "settings") return; if (rootSection()) renderMain(); else syncNavMarks(); };
    // 账户资源与运行时面板都是懒加载模块：先把模块装上，再读它们的数，读数才不是「—」。
    void Promise.all([ensure("resources"), ensure("runtimes")])
      .then(() => Promise.all([call("rtLoadProfiles"), window.loadResources ? Promise.resolve().then(() => window.loadResources({ force: !statusServices() })) : null]))
      .then(redraw)
      .catch(() => {});
  }

  function homeSection() {
    const services = statusServices(), profiles = statusProfiles(), scenes = statusScenes();
    const todo = [];
    if (pendingNotifications().length) todo.push({ label: _t("push 通知未开启"), note: _t("收到消息不会有提醒"), href: "#/settings/notifications" });
    if (pendingPermissions().length) todo.push({ label: _t("设备权限未开启"), note: _t("截图与相册用不了"), href: "#/settings/permissions" });
    if (services?.pending) {
      const pendingServices = (ui.resources?.services || []).filter((s) => ["not-configured", "configured-unverified", "last-failed", "quota-unavailable"].includes(s.state));
      const firstKind = pendingServices[0]?.kind;
      const pendingHref = ["search", "fetch", "voice"].includes(firstKind) ? "#/settings/enhancement" : firstKind === "infra" ? "#/settings/remote" : "#/settings/runtimes/models";
      todo.push({ label: _t("资源 {pending} 项待确认", { pending: services.pending }), note: _t("凭据或额度没读到"), href: pendingHref });
    }
    if (profiles?.login) todo.push({ label: _t("运行时 {login} 个待登录", { login: profiles.login }), note: _t("登不上就跑不了"), href: "#/settings/runtimes" });
    const readings = [
      { label: _t("运行时", { _ctx: "plural" }), value: profiles ? `${profiles.ready}/${profiles.total}` : "—", note: profiles ? _t("可执行") : _t("还没读到") },
      { label: _t("资源状态"), value: services ? String(services.total) : "—", note: services ? (services.pending ? _t("{pending} 项待确认", { pending: services.pending }) : _t("状态正常")) : _t("还没读到") },
      { label: _t("通知场景"), value: scenes ? `${scenes.on}/${scenes.total}` : "—", note: scenes ? (pendingNotifications().length ? _t("push 未开启") : _t("push 已开启")) : _t("还没读到") },
      { label: _t("迭代升级"), value: String(statusUpgrades()), note: _t("个新版本") },
    ];
    const shown = todo.slice(0, 3);
    return [
      h("section", { class: "card settings-card settings-status", "data-settings-home": "", "data-settings-status": "" },
        h("div", { class: "settings-status-head" },
          h("span", { class: "settings-status-count" }, String(todo.length)),
          h("div", { class: "settings-status-title" },
            h("strong", {}, todo.length ? _t("{length} 项可顺手处理", { length: todo.length }) : _t("这里没有待处理")),
            h("span", { class: "muted small" }, todo.length ? _t("都是本机或账户上的开关，点进去就能改") : _t("开关、凭据与登录都正常")))),
        shown.length ? h("div", { class: "settings-status-todo" },
          ...shown.map((item) => h("a", { class: "settings-status-row", href: item.href },
            h("span", { class: "settings-status-row-text" },
              h("span", { class: "settings-status-row-label" }, item.label),
              h("span", { class: "settings-status-row-note" }, item.note)),
            h("span", { class: "settings-nav-arrow", "aria-hidden": "true" }, "›"))),
          todo.length > shown.length ? h("p", { class: "muted small" }, _t("另外 {v1} 项也在左边目录里", { v1: todo.length - shown.length })) : null) : null,
        h("div", { class: "settings-status-grid" },
          ...readings.map((item) => h("div", { class: "settings-status-cell" },
            h("span", { class: "settings-status-value" }, item.value),
            h("span", { class: "settings-status-label" }, item.label),
            h("span", { class: "settings-status-note" }, item.note))))),
      h("section", { class: "card settings-card", "data-settings-home-tip": "" },
        h("p", { class: "muted small" }, _t("读完这些状态要连本机的运行时和账户服务，读不到的那一格显示「—」，不猜。")),
        h("p", { class: "muted small" }, _t("导航入口的名称、顺序与隐藏：到产物页长按应用卡片（电脑上右键）调整，卡片上的置顶按钮也在同一处。"))),
    ];
  }

  // 嵌入的页面脚本不在设置模块的依赖里（资源 / 记忆各是一个按需加载的模块）：
  // 进入对应设置页时再拉，拉到后重绘这一页，不阻塞设置目录首屏。
  function ensureSectionModule(id) {
    const modules = window.piRouteModules;
    if (typeof modules?.has !== "function" || !modules.has(id) || modules.state(id) === "ready") return null;
    return Promise.resolve()
      .then(() => modules.ensure(id))
      .catch(() => null);
  }
  function modulePlaceholder(label, loading) {
    return h("section", { class: "card settings-card", "data-settings-embed-loading": "" },
      loading ? skeletonRows(3, _t("正在加载{label}…", { label })) : h("p", { class: "muted small", role: "status" }, _t("{label}还没有加载。刷新页面后再试。", { label })));
  }

  function designHarnessSection() {
    if (window.piDesignHarness) return window.piDesignHarness.render();
    const s = state();
    if (!s.designHarnessLoading) {
      s.designHarnessLoading = true;
      const loading = ensureSectionModule("design-harness");
      if (!loading) s.designHarnessLoading = false;
      else void loading.finally(() => { s.designHarnessLoading = false; if (ui.view === "settings" && section() === "designharness") renderMain(); });
    }
    return modulePlaceholder(_t("设计 harness"), !!s.designHarnessLoading);
  }

  function securityHarnessSection() {
    if (window.piSecurityHarness) return window.piSecurityHarness.render();
    const s = state();
    if (!s.securityHarnessLoading) {
      s.securityHarnessLoading = true;
      const loading = ensureSectionModule("security-harness");
      if (!loading) s.securityHarnessLoading = false;
      else void loading.finally(() => { s.securityHarnessLoading = false; if (ui.view === "settings" && section() === "securityharness") renderMain(); });
    }
    return modulePlaceholder(_t("安全 harness"), !!s.securityHarnessLoading);
  }

  function devHarnessSection() {
    if (window.piDevHarness) return window.piDevHarness.render();
    const s = state();
    if (!s.devHarnessLoading) {
      s.devHarnessLoading = true;
      const loading = ensureSectionModule("dev-harness");
      if (!loading) s.devHarnessLoading = false;
      else void loading.finally(() => { s.devHarnessLoading = false; if (ui.view === "settings" && section() === "devharness") renderMain(); });
    }
    return modulePlaceholder(_t("研发 harness"), !!s.devHarnessLoading);
  }

  function memoryHarnessSection() {
    if (window.piMemoryHarness) return window.piMemoryHarness.render();
    const s = state();
    if (!s.memoryHarnessLoading) {
      s.memoryHarnessLoading = true;
      const loading = ensureSectionModule("memory-harness");
      if (!loading) s.memoryHarnessLoading = false;
      else void loading.finally(() => { s.memoryHarnessLoading = false; if (ui.view === "settings" && section() === "memoryharness") renderMain(); });
    }
    return modulePlaceholder(_t("记忆 harness"), !!s.memoryHarnessLoading);
  }

  // 平台记忆：设置 → 记忆首屏直接显示记忆列表（原型 A）；「提炼与注入」收进右上角「⋯」进入独立二级页（#/settings/memory/pipeline）。
  function memorySection() {
    const s = state();
    if (typeof window.renderPublicMemoryEmbedded !== "function") {
      if (!s.memoryModuleLoading) {
        s.memoryModuleLoading = true;
        const loading = ensureSectionModule("memory");
        if (!loading) s.memoryModuleLoading = false;
        else void loading.finally(() => { s.memoryModuleLoading = false; if (ui.view === "settings" && section() === "memory") renderMain(); });
      }
      return [modulePlaceholder(_t("记忆面板"), !!s.memoryModuleLoading)];
    }
    const pipeline = state().extra === "pipeline";
    return [h("div", { class: `settings-embedded settings-embedded-memory${pipeline ? " is-pipeline" : ""}`, "data-settings-embed": "memory" }, window.renderPublicMemoryEmbedded({ view: pipeline ? "pipeline" : "list" }))];
  }

  // 登录：服务端登录会话列表、吊销、退出其他登录、退出登录。原来是「运行时」配置页底部的「登录会话」，现在归到系统设置。
  async function loadAuth() {
    const s = state();
    s.authLoaded = true;
    try { s.auth = await api("/api/auth/sessions"); s.authError = ""; }
    catch (error) { s.authError = error?.message || _t("读取登录会话失败"); }
    if (ui.view === "settings") renderMain();
  }
  async function logout() {
    await window.rtDesktop?.stopForLogout?.();
    await window.piAndroidShell?.call("session.logout").catch(() => {});
    await window.imageIntake?.invalidate({ explicitLogout: true });
    sessionCachesClear();
    await api("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => {});
    location.href = "/login";
  }
  // 仅用已知平台和客户端名做展示，不将 UA 当成唯一设备标识。
  function loginDevice(session) {
    const ua = session.userAgent || "";
    const platform = /iPhone/i.test(ua) ? "iPhone" : /iPad/i.test(ua) ? "iPad" :
      /Android/i.test(ua) ? "Android" : /Windows/i.test(ua) ? "Windows" :
      /Macintosh|Mac OS/i.test(ua) ? "Mac" : /CrOS/i.test(ua) ? "ChromeOS" : /Linux/i.test(ua) ? "Linux" : "";
    const client = session.kind === "device" ? _t("合己 App") : /Edg(e|A|iOS)?\//i.test(ua) ? "Edge" :
      /Firefox|FxiOS/i.test(ua) ? "Firefox" : /SamsungBrowser/i.test(ua) ? _t("三星浏览器") :
      /OPR\//i.test(ua) ? "Opera" : /Chrome|CriOS/i.test(ua) ? "Chrome" : /Safari/i.test(ua) ? "Safari" : "";
    const icon = /iPhone|Android|iPad/.test(platform) ? "phone" : platform === "Mac" ? "laptop" : "desktop";
    return { icon, name: [platform, client].filter(Boolean).join(" · ") || _t("未知设备") };
  }

  function loginIcon(type) {
    const shapes = {
      phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18.5h4M11 5h2"/>',
      laptop: '<rect x="4" y="4" width="16" height="13" rx="2"/><path d="M4 17l-2 2q0 1 2 1h16q2 0 2-1l-2-2M10 17h4"/>',
      desktop: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M12 17v4m-4 0h8"/>',
      history: '<path d="M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l3 2"/>',
      arrow: '<path d="m6 9 6 6 6-6"/>'
    };
    const box = document.createElement("span");
    box.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${shapes[type]}</svg>`;
    return box.firstElementChild;
  }

  function loginSection() {
    const s = state();
    if (!s.authLoaded) void loadAuth();
    const a = s.auth;
    const error = s.authError ? h("p", { class: "field-error", role: "alert" }, s.authError,
      h("button", { type: "button", class: "btn small", onclick: loadAuth }, _t("重试"))) : null;
    const shell = (content) => h("section", { class: "card settings-card", "data-login-settings": "" }, content);
    if (!a) return shell(error || skeletonRows(3, _t("正在读取登录会话…")));
    if (!a.enabled || !a.public) return shell(error || h("p", { class: "muted small" }, _t("当前入口没有启用登录，没有可管理的登录会话。")));

    const sessions = a.sessions || [];
    const current = sessions.find(x => x.id === a.current);
    const seen = x => x.lastSeenAt || x.createdAt;
    const others = sessions.filter(x => x.active && x.id !== a.current)
      .sort((x, y) => Date.parse(seen(y)) - Date.parse(seen(x)));
    const history = sessions.filter(x => !x.active && x.id !== a.current);
    const now = Date.now();
    const day = ms => Math.floor((ms + 8 * 3600000) / 86400000);
    function recent(iso) {
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return "—";
      if (now >= ms && now - ms < 60000) return _t("刚刚");
      const diff = day(now) - day(ms);
      if (diff !== 0 && diff !== 1) return beijing(iso);
      return (diff === 0 ? _t("今天 ") : _t("昨天 ")) + beijing(iso).slice(-5);
    }

    const view = h("div", { class: "login-sessions", "data-login-settings": "" });
    // 同一台设备会在不同入口（主域 / 备用域）或重新配对后各留一条登录：列表按设备合并成一行，
    // 展开才看到每条登录从哪个入口来、什么时候登录的。
    function groupsOf(rows) {
      const groups = [];
      for (const row of rows) {
        const name = loginDevice(row).name;
        const group = groups.find(g => g.name === name);
        if (group) group.entries.push(row); else groups.push({ name, entries: [row] });
      }
      for (const group of groups) group.entries.sort((x, y) => Date.parse(seen(y)) - Date.parse(seen(x)));
      return groups;
    }
    const entryName = x => x.host || _t("未知入口");
    function confirmExit(target) {
      if (s.loginBusy || view.querySelector("dialog")) return;
      const entries = target ? target.entries : others;
      const mine = entries.length === 1 && entries[0].id === a.current;
      const single = entries.length === 1 ? entries[0] : null;
      const name = target ? target.name : "";
      const hosts = [...new Set(entries.map(entryName).filter(h => h !== _t("未知入口")))];
      const title = mine ? _t("退出当前登录？") : target ? _t("退出 {name}？", { name }) : _t("退出所有其他登录？");
      const scope = mine ? _t("当前设备将返回登录页，其他登录不受影响。") : single ?
        (single.host ? _t("仅退出 {host} 入口 {at} 建立的这条登录，其他登录不受影响。", { host: single.host, at: beijing(single.createdAt) }) : _t("仅退出 {at} 建立的这条登录，其他登录不受影响。", { at: beijing(single.createdAt) })) : target ?
        _t("这台设备的 {n} 条登录{hosts}都会失效，其他设备不受影响。", { n: entries.length, hosts: hosts.length ? "（" + hosts.join(_t("、")) + "）" : "" }) :
        _t("只保留当前登录，其他登录都需要重新验证。");
      const dialog = h("dialog", { "aria-labelledby": "login-confirm-title", "aria-describedby": "login-confirm-scope", onclose: () => dialog.remove() },
        h("h1", { id: "login-confirm-title" }, title), h("p", { id: "login-confirm-scope" }, scope),
        h("div", {},
          h("button", { type: "button", class: "btn", autofocus: true, onclick: () => dialog.close() }, _t("取消")),
          h("button", { type: "button", class: "btn danger", onclick: async () => {
            if (s.loginBusy) return;
            dialog.close();
            s.loginBusy = true;
            view.querySelectorAll("button").forEach(button => { button.disabled = true; });
            try {
              if (mine) return await logout();
              if (!target) {
                const result = await api("/api/auth/revoke-others", { method: "POST", body: "{}" });
                if (result?.ok === false) throw new Error(_t("登录状态已变化，请刷新后重试"));
                announce(_t("已退出其他登录"));
              } else {
                for (const entry of entries) {
                  const result = await api("/api/auth/sessions/" + encodeURIComponent(entry.id) + "/revoke", { method: "POST", body: "{}" });
                  if (result?.ok === false) throw new Error(_t("登录状态已变化，请刷新后重试"));
                }
                announce(entries.length > 1 ? _t("已退出{name}的 {n} 条登录", { name, n: entries.length }) : _t("已退出该登录"));
              }
              s.auth = null;
              await loadAuth();
            } catch (err) {
              s.authError = err?.message || _t("操作失败");
              if (ui.view === "settings") renderMain();
            } finally {
              s.loginBusy = false;
            }
          } }, _t("确认退出"))));
      view.append(dialog);
      dialog.showModal();
    }
    // 单条登录：和以前一样一行，只多了「从哪个入口登录」。
    function row(x) {
      const device = loginDevice(x);
      const mine = x.id === a.current;
      return h("div", { class: "login-row", "data-login-device": device.name },
        h("details", {}, h("summary", {},
          h("span", { class: "login-icon" }, loginIcon(device.icon)),
          h("span", {}, h("strong", {}, device.name), h("small", {}, _t("最近使用　{recent}", { recent: recent(seen(x)) }))), loginIcon("arrow")),
          h("p", {}, _t("登录时间　{at}", { at: beijing(x.createdAt) }) + (x.host ? "　·　" + _t("{host} 入口", { host: x.host }) : ""))),
        h("button", { type: "button", class: "btn small login-out", [mine ? "data-login-logout" : "data-login-revoke"]: "",
          "aria-label": mine ? _t("退出当前登录") : _t("退出 {device} {at} 的登录", { device: device.name, at: beijing(x.createdAt) }),
          onclick: () => confirmExit({ name: device.name, entries: [x] }) }, _t("退出")));
    }
    // 同一台设备的多条登录：一行一台设备，展开看每个入口，也能整台退出。
    function deviceRow(group) {
      const device = loginDevice(group.entries[0]);
      const last = group.entries[0];
      return h("div", { class: "login-row login-device", "data-login-device": device.name },
        h("details", {},
          h("summary", {},
            h("span", { class: "login-icon" }, loginIcon(device.icon)),
            h("span", {}, h("strong", {}, device.name),
              h("small", {}, _t("最近使用　{recent}　·　{n} 条登录", { recent: recent(seen(last)), n: group.entries.length }))),
            loginIcon("arrow")),
          h("div", { class: "login-entries" }, group.entries.map(x => h("div", { class: "login-entry" },
            h("span", {}, h("strong", {}, entryName(x)),
              h("small", {}, _t("{at} 登录　·　最近使用 {recent}", { at: beijing(x.createdAt), recent: recent(seen(x)) }))),
            h("button", { type: "button", class: "btn small login-out", "data-login-revoke": "",
              "aria-label": _t("退出 {device} {entry} {at} 的登录", { device: device.name, entry: entryName(x), at: beijing(x.createdAt) }),
              onclick: () => confirmExit({ name: device.name, entries: [x] }) }, _t("退出")))))),
        h("button", { type: "button", class: "btn small login-out", "data-login-device-revoke": "",
          "aria-label": _t("退出 {device} 这台设备的 {n} 条登录", { device: device.name, n: group.entries.length }),
          onclick: () => confirmExit({ name: device.name, entries: group.entries }) }, _t("退出")));
    }
    if (error) view.append(error);
    if (current) view.append(h("section", { class: "login-current" },
      h("h2", {}, _t("当前登录")), h("div", { class: "login-box" }, row(current))));
    if (others.length) view.append(h("section", { class: "login-others" },
      h("h2", {}, _t("其他有效登录 "), h("span", { class: "login-count" }, others.length)),
      h("div", { class: "login-box" }, groupsOf(others).map(group => group.entries.length > 1 ? deviceRow(group) : row(group.entries[0])),
        current && others.length > 1 ? h("button", { type: "button", class: "login-bulk", "data-login-revoke-others": "",
          onclick: () => confirmExit(null) }, _t("退出所有其他登录")) : null)));
    if (history.length) view.append(h("details", { class: "login-box login-history" },
      h("summary", {}, loginIcon("history"), _t("历史登录"), loginIcon("arrow")),
      h("div", { class: "login-past" }, history.map(x => h("div", {}, loginDevice(x).name,
        h("small", {}, _t("{at} 登录", { at: beijing(x.createdAt) }) + (x.host ? "　·　" + x.host : "")), h("span", {}, x.revokedAt ? (x.revokeReason === "同一台手机重新配对" ? _t("已失效") : _t("已退出")) : _t("已过期")))))));
    view.append(h("p", { class: "login-note" }, sessions.length ? _t("同一台设备的多个入口合并成一行。时间均为北京时间。") : _t("暂无登录记录")));
    return view;
  }

  // 会话缓存：本机会话列表 / 正文的保存与清除。
  function cacheSection() {
    const panel = typeof window.sessionPersistenceSettings === "function" ? window.sessionPersistenceSettings() : null;
    return h("section", { class: "card settings-rows settings-cache" },
      panel || h("p", { class: "settings-note" }, _t("缓存设置还没有加载。刷新页面后再试。")));
  }

  // 错误统计：手动触发每晚的统计（增量入库 + DeepSeek 归并 + 跨 runtime 重复建待办），下面是每一轮的历史。时间一律按北京时间。
  const RUN_TRIGGER = { manual: _t("手动"), schedule: _t("定时"), "catch-up": _t("补跑"), metric: _t("指标触发") };
  const RUN_STATE = { running: _t("统计中"), ok: _t("完成"), failed: _t("失败"), interrupted: _t("中断") };
  const beijingFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  function beijing(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    const p = Object.fromEntries(beijingFormat.formatToParts(date).map((x) => [x.type, x.value]));
    return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
  }
  function runDuration(run) {
    if (!run.finishedAt) return "";
    const sec = Math.max(0, Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000));
    return sec < 60 ? _t("{sec} 秒", { sec }) : _t("{v1} 分 {v2} 秒", { v1: Math.floor(sec / 60), v2: sec % 60 });
  }
  async function loadErrorStats() {
    const s = state();
    if (s.errorStatsLoading) return;
    s.errorStatsLoading = true;
    try { s.errorStats = await api("/api/error-stats"); s.errorStatsError = ""; }
    catch (error) { s.errorStatsError = error?.message || _t("读取统计记录失败"); }
    s.errorStatsLoading = false;
    clearTimeout(s.errorStatsPoll); s.errorStatsPoll = 0;
    // 有一轮在跑：隔几秒再读一次，跑完自动出现在历史里
    if (s.errorStats?.running && ui.view === "settings") s.errorStatsPoll = setTimeout(() => { if (ui.view === "settings" && section() === "selfheal") void loadErrorStats(); }, 2500);
    if (ui.view === "settings") renderMain();
  }
  // Codex reset：可用张数、近 7 / 30 天用掉的张数、扫描历史。数据都在服务端台账里，页面只读。
  async function loadCodexReset() {
    const s = state();
    if (s.codexResetLoading) return;
    s.codexResetLoading = true;
    try { s.codexReset = await api("/api/codex-resets"); s.codexResetError = ""; }
    catch (error) { s.codexResetError = error?.message || _t("读取 Codex reset 失败"); }
    s.codexResetLoading = false;
    clearTimeout(s.codexResetPoll); s.codexResetPoll = 0;
    if (s.codexReset?.running && ui.view === "settings") s.codexResetPoll = setTimeout(() => { if (ui.view === "settings" && section() === "selfheal") void loadCodexReset(); }, 2500);
    if (ui.view === "settings") renderMain();
  }
  async function runCodexResetScan() {
    const s = state();
    if (s.codexResetStarting || s.codexReset?.running) return;
    s.codexResetStarting = true; s.codexResetMessage = ""; renderMain();
    try { await api("/api/codex-resets/scan", { method: "POST", body: "{}" }); }
    catch (error) { s.codexResetMessage = error?.message || _t("没能开始扫描，请重试"); }
    s.codexResetStarting = false;
    await loadCodexReset();
  }
  async function runErrorStats() {
    const s = state();
    if (s.errorStatsStarting || s.errorStats?.running) return;
    s.errorStatsStarting = true; s.errorStatsMessage = ""; renderMain();
    try { await api("/api/error-stats/run", { method: "POST", body: "{}" }); }
    catch (error) { s.errorStatsMessage = error?.message || _t("没能开始统计，请重试"); }
    s.errorStatsStarting = false;
    await loadErrorStats();
  }
  // 采集账：每一行日志的归宿（入库 / 无关 / 太早 / 噪音 / 重复 / 解析失败 / 认不出 runtime 丢掉），用来判断「有没有漏采」。
  const COLLECT_SOURCE = { events: _t("会话事件"), deploy: _t("部署日志"), audit: _t("审计日志"), flaky: _t("门禁复跑") };
  const NOISE_REASON = { "user-stop": _t("用户中断"), "no-output": _t("没有输出"), "test-failure": _t("测试/类型检查失败") };
  function coverageText(run) {
    const cov = run.coverage;
    if (!cov) return "";
    return Object.keys(COLLECT_SOURCE).map((k) => {
      const t = cov[k];
      if (!t || !t.lines) return "";
      const bits = [_t("入库 {added}", { added: t.added })];
      const noise = Object.keys(t.noise || {}).map((r) => `${NOISE_REASON[r] || r} ${t.noise[r]}`);
      if (t.noiseLines) bits.push(_t("噪音 {noiseLines}{v2}", { noiseLines: t.noiseLines, v2: noise.length ? `（${noise.join(_t("、"))}）` : "" }));
      if (t.droppedUnknown) bits.push(_t("runtime 认不出丢掉 {droppedUnknown}", { droppedUnknown: t.droppedUnknown }));
      if (t.malformed) bits.push(_t("解析失败 {malformed}", { malformed: t.malformed }));
      if (t.tooOld) bits.push(_t("太早 {tooOld}", { tooOld: t.tooOld }));
      if (t.duplicateLines) bits.push(_t("已计过 {duplicateLines}", { duplicateLines: t.duplicateLines }));
      if (t.unrelated) bits.push(_t("无关 {unrelated}", { unrelated: t.unrelated }));
      return _t("{v1} {lines} 行 → {v3}", { v1: COLLECT_SOURCE[k], lines: t.lines, v3: bits.join(" · ") });
    }).filter(Boolean).join(_t("；"));
  }
  function runItem(run) {
    const s = state();
    const open = !!s.errorStatsOpen?.[run.id];
    const submitted = run.submitted ?? 0;
    const kinds = run.byKind || {};
    const covAlerts = run.coverageAlerts || [];
    const covText = coverageText(run);
    const title = _t("{v1} · 入库 {v2} 条 · 投给自愈 {submitted} 条", { v1: RUN_TRIGGER[run.trigger] || _t("统计"), v2: run.added ?? 0, submitted });
    const meta = [beijing(run.startedAt), run.status === "running" ? _t("进行中") : runDuration(run), run.assessed ? _t("评估 {assessed} 个", { assessed: run.assessed }) : "", run.costUsd ? `DeepSeek $${run.costUsd.toFixed(3)}` : "", covAlerts.length ? _t("采集账有问题") : ""].filter(Boolean).join(" · ");
    const assessments = run.assessments || [];
    const VERDICT = { do: _t("值得做"), skip: _t("不建议做"), unsure: _t("拿不准") };
    const body = [
      covAlerts.length ? h("p", { class: "settings-run-line settings-run-note", "data-coverage-alert": "" }, _t("采集账有问题：{v1}", { v1: covAlerts.join(_t("；")) })) : null,
      h("p", { class: "settings-run-line" }, _t("入库：工具 {v1} · 部署 {v2} · 记忆强约束 {v3} · 门禁不稳定 {v4}；DeepSeek 归并 {v5} 个指纹", { v1: kinds.tool ?? 0, v2: kinds.deploy ?? 0, v3: kinds.memory ?? 0, v4: kinds.flaky ?? 0, v5: run.merged ?? 0 })),
      covText ? h("p", { class: "settings-run-line", "data-coverage": "" }, _t("采集账：{covText}", { covText })) : null,
      run.assessed ? h("p", { class: "settings-run-line" }, _t("AI 评估（DeepSeek 推理 high，带上下文）：评估 {assessed} 个，值得做 {v2} 个，结论都投给自愈。", { assessed: run.assessed, v2: run.worth ?? 0 })) : null,
      submitted
        ? h("p", { class: "settings-run-line" }, _t("投给自愈 {submitted} 条结论：处置和人的决定都在「自愈」里。", { submitted }))
        : h("p", { class: "settings-run-line muted" }, _t("这一轮没有新的结论。")),
      assessments.length
        ? h("div", {}, h("p", { class: "settings-run-line" }, _t("评估明细：")),
          h("ul", { class: "settings-run-assess" }, assessments.map((x) => h("li", { class: `verdict-${x.verdict}` },
            h("span", { class: "settings-run-verdict" }, `${VERDICT[x.verdict] || x.verdict}${x.verdict === "do" && x.confidence === "low" ? _t("（把握低）") : ""}`),
            h("span", { class: "settings-run-assess-title" }, x.title),
            h("span", { class: "settings-run-assess-reason" }, x.reason)))))
        : null,
      run.deferred ? h("p", { class: "settings-run-line muted" }, _t("另有 {deferred} 个候选本轮没处理（超过单轮评估上限，或评估没成功），顺延到下一轮。", { deferred: run.deferred })) : null,
      run.note ? h("p", { class: "settings-run-line settings-run-note" }, run.note) : null,
    ];
    return h("div", { class: `settings-run-item${open ? " open" : ""}`, "data-run-id": run.id },
      h("button", { type: "button", class: "settings-run-row", "aria-expanded": String(open), onclick: () => { s.errorStatsOpen = { ...(s.errorStatsOpen || {}), [run.id]: !open }; renderMain(); } },
        h("span", { class: `settings-run-state ${run.status}` }, RUN_STATE[run.status] || "—"),
        h("span", { class: "settings-run-main" }, h("span", { class: "settings-run-title" }, title), h("span", { class: "settings-run-meta" }, meta)),
        h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      open ? h("div", { class: "settings-run-detail" }, body) : null);
  }
  const FLAKY_RELEASE = { expired: _t("到期，已恢复拦截"), fixed: _t("测试已修改并通过，已恢复拦截"), "red-streak": _t("隔离期间连续多次红，疑似真实问题，已恢复拦截") };
  const flakyLabel = (file) => String(file).split("/").pop().replace(/\.test\.ts$/, "").replace(/-browser$/, "");
  // 只读：隔离由门禁自动做，这里让人看得见「现在有哪些检查被暂时放过、为什么、什么时候恢复」。
  function flakyCard(flaky) {
    if (!flaky) return null;
    const entries = flaky.entries || [], released = flaky.released || [], redList = flaky.redList || [];
    const overdue = redList.filter((r) => r.overdue);
    const item = (cls, pill, file, reason) => h("li", { class: cls, "data-flaky-file": file },
      h("span", { class: "settings-run-verdict" }, pill),
      h("span", { class: "settings-run-assess-title" }, flakyLabel(file)),
      h("span", { class: "settings-run-assess-reason" }, reason));
    return h("div", { class: "settings-flaky-block", "data-error-stats-flaky": "" },
      h("h3", { class: "settings-task-sub" }, _t("门禁自动隔离"), overdue.length ? h("small", { class: "muted" }, _t(" · 已红清单 {n} 个超期", { n: overdue.length })) : null),
      h("p", { class: "muted small" }, _t("部署前的自动检查，近 {v1} 天有 {v2} 次「第一次没过、重跑才过」，会被自动隔离：照常运行，但红了不再拦住上线，14 天后到期恢复拦截。全程自动，不需要你操作。", { v1: flaky.windowDays ?? 7, v2: flaky.threshold ?? 3 })),
      entries.length
        ? h("ul", { class: "settings-run-assess" }, entries.map((e) => item("verdict-unsure", _t("已隔离"), e.file, _t("北京时间 {v1} 到期{v2}", { v1: beijing(e.expiresAt), v2: e.runs ? _t(" · 隔离期间跑了 {runs} 次，{red} 次红", { runs: e.runs, red: e.red }) : "" }))))
        : h("p", { class: "muted small", role: "status" }, _t("目前没有被隔离的自动检查。")),
      redList.length
        ? h("div", {}, h("p", { class: "muted small settings-flaky-sub" }, _t("已红清单（线上本来就红，带红放行）")),
          h("ul", { class: "settings-run-assess" }, redList.map((r) => item(r.overdue ? "verdict-bad" : "verdict-unsure", r.overdue ? _t("已红超期") : _t("已红"), r.file,
            _t("已红 {v1}", { v1: beijing(new Date(r.since).toISOString()) }) + (r.owner ? _t(" · 负责会话 {v1}", { v1: r.owner }) : "")))))
        : null,
      released.length
        ? h("div", {}, h("p", { class: "muted small settings-flaky-sub" }, _t("最近恢复拦截的")),
          h("ul", { class: "settings-run-assess" }, released.map((r) => item(r.suspectedRegression ? "verdict-bad" : "verdict-do", r.suspectedRegression ? _t("疑似真问题") : _t("已恢复"), r.file, _t("北京时间 {v1} · {v2}", { v1: beijing(r.at), v2: FLAKY_RELEASE[r.reason] || r.reason })))))
        : null);
  }
  /** 自迭代（错误统计夜检）：展开在自愈首页的定时任务下面，不再单独占一页。 */
  function errorStatsPanel() {
    const s = state();
    const data = s.errorStats;
    const running = !!data?.running || !!s.errorStatsStarting;
    const runs = data?.runs || [];
    const last = runs.find((r) => r.status === "ok" || r.status === "failed");
    const status = running ? _t("统计中，跑完会自动出现在下面的历史里…")
      : last ? _t("上次统计 {v1}（北京时间）· 入库 {v2} 条 · 投给自愈 {v3} 条", { v1: beijing(last.startedAt), v2: last.added ?? 0, v3: last.submitted ?? 0 }) : _t("还没有统计记录。第一次会回填过去 30 天的数据。");
    const list = !data
      ? [s.errorStatsError ? h("div", { class: "settings-run-empty", role: "status" }, s.errorStatsError) : skeletonRows(3)]
      : runs.length ? runs.map(runItem) : [h("div", { class: "settings-run-empty" }, _t("还没有统计记录。点上面的「立即统计」跑第一轮。"))];
    return h("div", { class: "settings-errorstats settings-task-panel" },
      h("p", { class: "muted small" }, _t("每晚北京时间 {v1}:{v2} 自动统计工具、部署和记忆强约束的报错（增量入库）。近 {v3} 天内同一个错误在 {v4} 个及以上 runtime 各出现 {v5} 次，先由 DeepSeek（推理 high）带上下文评估值不值得做，评估结论作为「结论候选」投给自愈，由自愈按板块处置、需要你决定的也在自愈里；记忆强约束用尽重试的，出现 1 次就评估。", { v1: data?.scheduleHour ?? 23, v2: String(data?.scheduleMinute ?? 50).padStart(2, "0"), v3: data?.windowDays ?? 30, v4: data?.minRuntimes ?? 2, v5: data?.minPerRuntime ?? 2 })),
      h("div", { class: "settings-run-actions" },
        h("button", { type: "button", class: "btn primary", "data-error-stats-run": "", disabled: running, "aria-busy": String(running), onclick: runErrorStats }, running ? _t("统计中…") : _t("立即统计")),
        h("span", { class: "muted small", role: "status", "data-error-stats-status": "" }, status)),
      s.errorStatsMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.errorStatsMessage) : null,
      data?.nextRunAt ? h("p", { class: "muted small" }, _t("下次自动统计：北京时间 {v1}", { v1: beijing(data.nextRunAt) })) : null,
      flakyCard(data?.flaky),
      h("h3", { class: "settings-task-sub" }, _t("统计历史")),
      h("p", { class: "muted small" }, _t("时间均为北京时间；点一轮查看明细和投给自愈的结论。")),
      h("div", { class: "settings-run-list", "data-error-stats-history": "" }, list));
  }

  /* ------------------------------ 自愈 ------------------------------ */
  /*
   * 两级（docs/requirements/self-heal）：
   * - 一级 #/settings/selfheal：夜检状态、定时任务（含自迭代的错误统计与 Codex reset 扫描，展开就地看历史）、板块列表；
   *   板块列表每个基础板块一行，回答「最近一次检查怎么样、有没有等我审核的」。
   * - 二级 #/settings/selfheal/<板块>：检查策略、屏蔽规则、归到这个板块的定时任务、检查历史。
   *   检查历史先看分析结论和结果状态；点「分析过程」才展开过程；点结果状态看执行历史与任务。
   * 定时任务 / 自迭代原来是自愈下面的第二个页内标签（#/settings/selfheal/scheduled），现全部并进一级页。
   */
  const SH_RESULT = {
    fixed: [_t("已修复"), "ok"], "no-fix": [_t("不修复"), ""], "awaiting-human": [_t("待人类审核"), "warn"], fixing: [_t("修复中"), ""], evaluating: [_t("评估中"), ""], failed: [_t("处理失败"), "bad"],
  };
  const SH_MODELS = [
    { id: "", label: _t("默认（DeepSeek V4.1 Flash）"), efforts: ["off", "low", "high", "max"] },
    { id: "deepseek/deepseek-flash", label: "DeepSeek V4.1 Flash", efforts: ["off", "low", "high", "max"] },
  ];
  const SH_EFFORT = { off: _t("关闭"), minimal: _t("最小"), low: _t("低"), medium: _t("中"), high: _t("高"), max: _t("最高") };
  const SH_TASK = { session: _t("修复会话"), note: _t("待办"), commit: _t("提交"), notice: _t("记录"), evaluation: _t("评估") };
  /** 与 apps/web/src/self-heal/flaky.ts 的 FLAKY_REPEAT_WINDOW_DAYS 保持一致（页面只做文案）。 */
  const FLAKY_REPEAT_DAYS = 14;

  /* ------------------------------ 自愈架构图 ------------------------------ */
  /*
   * 入口在自愈一级页页尾「了解更多」的最后一行，点开是弹层：不新增路由、不改板块详情。
   * 内容两段——上半「一轮夜检的流程」（今晚这条线怎么走、在哪分叉），下半「分层职责」（每层只管一件事）。
   * 文案口径与 docs/requirements/self-heal 一致；数字取代码常量（5 个名额 / 失败 2 次 / 60 分钟看门狗 / 5 分钟对账）。
   */
  const SH_ARCH_FLOW = [
    { id: "trigger", title: _t("触发"), lead: _t("03:00 定时 / 启动补跑 / 手动「立即检查」"), points: [_t("补跑只看「今天 03:00 那次的跑没跑过」，不拿距上次多少小时猜"), _t("看门狗：一轮超过 60 分钟记失败并释放 running，失败 30 分钟后重试一次")],
      detail: { note: _t("谁把这一轮叫起来，以及叫不起来时怎么办。定时、补跑、手动走同一条判定，只有 force 一项区别。"), steps: [
        { t: _t("注册定时任务"), d: _t("每天北京时间 03:00（SCHEDULE_HOUR/MINUTE）到点触发 schedule") },
        { t: _t("启动补跑"), d: _t("算今天的 03:00 跑过没有；没跑就在 5 分钟后补一次，撞上峰时就顺延到波谷") },
        { t: _t("先问在线槽位"), d: _t("isServing() 不是当前在线进程 → 每 2 分钟再看，最多 15 次（30 分钟）"), b: { label: _t("一直不在线"), text: _t("记一条 skips（not-serving），这一轮不跑，不发通知") } },
        { t: _t("开跑前查重"), d: _t("已经在跑（或超时记失败但进程还在跑）→ 记 skips（already-running），不叠加"), b: { label: _t("手动仍然重跑"), text: _t("force 只忽略「待处理为空」，不忽略真的在跑") } },
        { t: _t("看门狗"), d: _t("一轮超过 60 分钟没结果 → 记失败、释放 running、发「自愈夜检没有跑完」") },
        { t: _t("失败重试"), d: _t("这一轮失败 30 分钟后自动重试一次（记为补跑），再失败就交给人"), b: { label: _t("只重试一次"), text: _t("不会无限重跑，避免坏循环整夜烧钱") } },
      ], sources: ["service.ts · startSelfHealScheduler()", "service.ts · start() / markTimedOut()"] } },
    { id: "gate", title: _t("闸门 · 先探一眼"), lead: _t("只读探路：数五类待处理（证据包 / 待评估指纹 / 缓存告警 / 指标异常 / flaky）"), points: [_t("在状态副本上预演同一批增量采集：不调模型、不开会话、不落库")], branch: { label: _t("为空"), text: _t("记一条 skips，本轮结束，不发通知") },
      detail: { note: _t("闸门只做一件事：判断这一轮有没有必要跑。它读日志但写在副本上，跑完还是不跑都不改真实状态。"), steps: [
        { t: _t("预演指纹采集"), d: _t("pendingPreview()：在 store.fork() 副本上真跑一遍增量采集，得到「新指纹条数」和「该重新评估的条数」") },
        { t: _t("数链路候选"), d: _t("triagePending()：链路分诊水位之后的新候选，读不出来按 0 算并记日志") },
        { t: _t("数指标与缓存告警"), d: _t("未关闭的会话缓存告警（近 5 次累计 ≥2 次低于基线）与越线的 CI 部署指标（近 20 次成功率 / 耗时）") },
        { t: _t("数门禁 flaky"), d: _t("同一测试文件反复被隔离（窗口 14 天、达到次数阈值）的条数") },
        { t: _t("加总判定"), d: _t("total = 指纹 + 链路 + 缓存 + 指标 + flaky；快照缓存 1 分钟，每次开跑用 fresh 重算") },
        { t: _t("为空就跳过"), d: _t("记 skips（nothing-pending）并写清原因：没有新增，或出现过 N 条但都已处理"), b: { label: _t("手动 force"), text: _t("忽略「为空」，仍然跑一轮") } },
      ], sources: ["service.ts · pending() / triagePending()", "error-stats/service.ts · pendingPreview()", "metrics.ts"] } },
    { id: "ingest", title: _t("采集与分诊"), lead: _t("增量采集 → 模型评估 → 候选"), points: [_t("四类采集：工具失败 / 部署 / 约束耗尽 / flaky；游标和去重键在这推进"), _t("名额用满算这一轮没做完：写「明晚接着排」，水位不推进")],
      detail: { note: _t("这一轮真正的「读日志」发生在这里：先清掉已投递的，再发起一次联合分析，分析完把候选重新投进队列。"), steps: [
        { t: _t("清空旧队列"), d: _t("intake.drain() 取走上一轮残留的投递，避免把旧候选当新的") },
        { t: _t("联合分析开跑"), d: _t("errorStats.start(trigger, force=true)；已经在跑 → 抛「上一轮联合分析还在跑」，这一轮记失败") },
        { t: _t("四类采集"), d: _t("工具失败 → 部署 → 约束耗尽 → flaky，各写一行 byKind，游标与去重键在这里推进"), b: { label: _t("采集账不平"), text: _t("认不出 runtime、丢了行、解析失败 → 发「报错采集对不上账」，不进自愈") } },
        { t: _t("链路分诊"), d: _t("analyzeDiagnostics：归并指纹 → 模型分诊（原因 / 影响 / 方案 / 验收）") },
        { t: _t("投递候选"), d: _t("applyIntake：值得修的指纹 + 链路结论投到自愈队列；门禁 flaky 与指标自愈由自愈发问，不走这里") },
        { t: _t("补齐候选池"), d: _t("再 drain 一次，加上缓存告警、CI 部署指标异常与 flaky 候选"), b: { label: _t("名额用满"), text: _t("没判上收益的写「明晚接着排」，水位不推进，下一轮还是这批") } },
      ], sources: [_t("service.ts · nightly() 前段"), "error-stats/service.ts · nightly()", "intake.ts", "metrics.ts"] } },
    { id: "merge", title: _t("归并"), lead: _t("同一件事只留一条结论"), points: [_t("去重复用 / 传输层簇键 / 事故时间窗 / 同类合并 / 领域归并，原始指纹留在成员里")],
      detail: { note: _t("归并分两轮：候选进门前先并「同一件事」，结论落库后再并「同一根因」。原始指纹一个都不丢，只挂成成员。"), steps: [
        { t: _t("候选去重"), d: _t("同一 (板块, 去重键) 一轮里多条 → 只留一条，原始指纹合进 members") },
        { t: _t("跨板块事故合并"), d: _t("有首末次时间 + 传输层类型、且涉及 ≥2 个板块或 ≥2 种类型 → 合成一条事故候选（一次部署切换能同时解释）") },
        { t: _t("收养孤儿子项"), d: _t("以前几轮并出来的子项挂在子项下面 → 扶正到真正的主条目") },
        { t: _t("簇键合并"), d: _t("同板块同一簇键（读取超时 / 网络断开 / 接口 5xx）的待审结论并成一条，只留一条等人决定") },
        { t: _t("事故窗合并"), d: _t("跨板块同源再聚一层，不限板块与类型，按事故时间窗归到一条") },
        { t: _t("领域归并"), d: _t("「拿不准」的那批按同一用户现象收成一张卡（领域：部署、缓存、UI、会话…）") },
        { t: _t("重算收益"), d: _t("频次变了就把收益按新次数重算，沿用原来判的损耗档，不重问模型") },
      ], sources: ["service.ts · mergeIncidentItems() / mergeClusters()", "cluster.ts · incidentClusters() / transportClusterKey()", "domain.ts"] } },
    { id: "board", title: _t("归板块"), lead: _t("9 个基础板块 + 其他"), points: [_t("板块决定检查策略：分析模型、推理强度、屏蔽规则、夜间任务")],
      detail: { note: _t("板块是这条结论的「责任田」：决定谁来分析、用什么模型、要不要自动修，也决定记在谁的检查历史里。"), steps: [
        { t: _t("归到板块"), d: _t("指纹 / 链路组件 / 任务类型 → boardOfFingerprint / boardOfTrace / boardOfComponent / boardOfTask") },
        { t: _t("建检查记录"), d: _t("每个 collector 板块一条 Check：扫描条数、屏蔽条数、结论 id、花费、一句话总结") },
        { t: _t("套屏蔽规则"), d: _t("按指纹、簇键、标题正则匹配；命中就 check.ignored++ 跳过，不留结论") },
        { t: _t("读板块设置"), d: _t("分析模型 / 推理强度 / 是否自动修（autoFix）/ 夜间任务，都在板块详情里可改") },
        { t: _t("扫描计数"), d: _t("「上次检查至今」这个板块出现的报错条数（含已知重复），只用于说明覆盖，不当工作量") },
        { t: _t("跨板块同源"), d: _t("结论落在主板块，检查记录跟着结论走，不挂到候选来的那个板块") },
      ], sources: ["service.ts · checkOf() / countScanned()", "boards.ts", "store.ts · ignoredBy()"] } },
    { id: "policy", title: _t("处置 · 三路"), lead: _t("按「用户能不能感知」和「改动多大」分流"), split: [
      { title: _t("有感知"), text: _t("只出方案，等你决定：批准修复 / 不修复 / 以后忽略这类") },
      { title: _t("无感知 · 自动修"), text: _t("开修复会话先修，提交后平台按实际改动核对，通过才让会话部署（过门禁后上线），再发通知") },
      { title: _t("碰核心路径的大改"), text: _t("Pi 默认模型 + 备选运行时默认模型（Claude Code > Antigravity > Codex，跳过无额度）双评，都认可且收益大于风险才修；全无额度直接交给人，修完不自动部署") },
    ], points: [_t("自动上线看实际改动，不看方案预测：非测试文件 ≤3 个、不碰部署 / 鉴权 / 存储 / 会话核心、不改样式表和页面模板、带回归测试，缺一项就交你确认部署"), _t("名额：每轮最多 1 个自动修复会话（试运行），按 ROI 从高到低排")],
      detail: { note: _t("一条候选进门后按固定顺序过闸：先算账、再定类别、最后排名额。任何一步拿不准都交给人，不硬修。"), steps: [
        { t: _t("复用已有结论"), d: _t("同一去重键已有结论 → 只更新影响面与成员"), b: { label: _t("重试 / 复评"), text: _t("上次失败、名额排队、或满 14 天 / 次数翻倍 → 重新走一遍判定") } },
        { t: _t("算收益"), d: _t("judgeLoss：单次损耗档（1–3）× 次数 = 收益；每轮最多给 ROI_TOP_INPUT 条新候选判账"), b: { label: _t("没排上"), text: _t("写「按次数排第 N 位，没排上分析，明晚接着排」，不改判定") } },
        { t: _t("收益太小 → 不修"), d: _t("benefit 低于阈值 → 不修复；满 14 天或次数翻倍会自己回来重看"), b: { label: _t("次数未知"), text: _t("用户上报这类不按频次卡，只参与排序，不因此判不值得做") } },
        { t: _t("AI 判定"), d: _t("verdict=skip → 不修复；unsure 或把握低 → 交给你判断") },
        { t: _t("判改动类别"), d: _t("classify：可感知 / 无感知，同时给出预计涉及的文件和规模"), b: { label: _t("升格硬规则"), text: _t("碰部署、鉴权、存储、会话核心 → 大改走双模型评估；改样式表或方案明说改文案 / 按钮 / 布局 → 可感知") } },
        { t: _t("分流"), d: _t("可感知、板块不自动修、已失败 2 次 → 待人类审核（方案摆在你面前）；无感知且没碰核心路径 → 开会话先修，再按实际改动核对"), b: { label: _t("碰核心路径的大改"), text: _t("双模型评估风险收益，都认可才修；不通过或评估不完整 → 交给人") } },
        { t: _t("排名额"), d: _t("按分析账 ROI 从高到低排，每轮最多 1 个自动修复会话（试运行）"), b: { label: _t("名额用完"), text: _t("写「ROI 排第 N 位，明晚接着排」，下一轮仍在名单里") } },
      ], sources: ["service.ts · handle() / dispose()", "policy.ts · classify / evaluateRisk / applyHardRules", "roi.ts"] } },
    { id: "fix", title: _t("修复会话"), lead: _t("Claude Code · 独立 worktree · 免审批（夜里没人批）"), points: [_t("内部会话不进会话列表，只从结论里的链接进")], branch: { label: _t("启动失败"), text: _t("下一轮复用同一条结论重试；连续 2 次转人工，你批准后计数归零") },
      detail: { note: _t("真正动手的那一步。晚上没人点「允许」，所以会话以免审批 + 独立 worktree 启动，改动不碰你正在用的目录。"), steps: [
        { t: _t("拼提示词"), d: _t("结论、根因、影响、方案、验收标准 + 范围约束与部署约定（无感知的先提交、核对通过再部署 / 大改等你确认）") },
        { t: _t("起会话"), d: _t("按可用 runtime 选择执行者，internal、worktree，幂等键 self-heal-<结论 id>（重试不会开出第二条）") },
        { t: _t("记任务卡"), d: _t("结论里挂一条「修复会话（按实际改动判定能否自动上线 / 等你确认部署）」，可直接点进会话") },
        { t: _t("会话里干活"), d: _t("改代码 → 跑测试与类型检查 → 提交；核对通过后平台在会话里再发一条消息让它部署，过门禁后上线") },
        { t: _t("启动失败"), d: _t("failedAttempts + 1，结果记为「处理失败」（不记成等你审核），下一轮按上限重试") },
      ], sources: ["service.ts · launch()", "main.ts · launchFix()", "prompt.ts"] } },
    { id: "reconcile", title: _t("对账 · 每 5 分钟"), lead: _t("只看 git 事实，不看模型自述"), split: [
      { title: _t("已合入 main"), text: _t("已修复（自动部署的再核对一次）") },
      { title: _t("有提交未合入"), text: _t("待人类审核") },
      { title: _t("没有提交"), text: _t("不修复 / 处理失败") },
    ], points: [_t("人在会话里自己部署、合进 main 之后，结论也会被收尾，不会停在「等你确认部署」")],
      detail: { note: _t("夜检跑完就结束，会话却可能几小时后才收尾：对账是独立循环，只看会话与 git 的客观事实。"), steps: [
        { t: _t("定时触发"), d: _t("每 5 分钟一次，只有当前在线槽位才跑；夜检结束前也会顺手对一次账") },
        { t: _t("只查两类"), d: _t("修复中的结论；以及「修完等你确认部署」的结论（人已经自己合进 main 的）") },
        { t: _t("被中断继续等"), d: _t("额度耗尽等被打断的会话会被自动续跑，继续算修复中，最长等 8 天；不再记成「不需要改动」") },
        { t: _t("在跑就看时长"), d: _t("会话还在跑且超过 6 小时 → 处理失败（failedAttempts + 1）") },
        { t: _t("会话没了"), d: _t("会话已归档、读不到结果 → 待人类审核，请你看会话"), b: { label: _t("最后一轮失败"), text: _t("处理失败，进入重试计数") } },
        { t: _t("按实际改动核对"), d: _t("「按实际改动判定」的会话提交后：非测试文件 ≤3、不碰核心路径、不改样式表 / 页面模板、带回归测试 → 在会话里让它部署；缺一项 → 待人类审核，写明哪一项超了") },
        { t: _t("按 git 事实定结果"), d: _t("有提交且已合入 main → 已修复；有提交未合入 → 待人类审核（自动部署的写「没有成功上线」）；没有提交 → 不修复"), b: { label: _t("被中止"), text: _t("会话被中止且没有提交 → 待人类审核，请你看会话") } },
        { t: _t("落库 + 通知"), d: _t("结果写回结论文档、追加提交记录，发一条「自愈 · 板块 · 结果」通知") },
      ], sources: ["service.ts · reconcile() / reconcileFixing() / reconcileDeployed()", _t("startSelfHealScheduler() 的 5 分钟循环")] } },
    { id: "output", title: _t("出口"), lead: _t("服务通知（自愈场景）+ 设置 → 自愈"), points: [_t("板块列表 → 板块详情（策略 / 屏蔽规则 / 夜间任务 / 检查历史）→ 结论")],
      detail: { note: _t("一轮结束时把结果告诉人：一条汇总通知，加上每条待审核结论各一条；页面里再按板块逐层展开。"), steps: [
        { t: _t("本轮汇总"), d: _t("新增待处理 N（新建 X，已知同类 Y）、已修复、修复中、待审多少（累计多少），最多列 5 条标题") },
        { t: _t("逐条通知"), d: _t("每条待审核结论单独一条：「自愈 · 板块 · 结果」+ 标题与原因") },
        { t: _t("跳过也留痕"), d: _t("空轮、已经有一轮在跑、不在线槽位都不发通知，但写进 state.skips，页面看得到") },
        { t: _t("页面三层"), d: _t("板块列表（等你几条 / 上次检查）→ 板块详情（策略、屏蔽规则、夜间任务、检查历史）→ 结论（六种结果、分析过程、任务、决定按钮）") },
        { t: _t("接口"), d: "/api/self-heal、/run、/boards/:id、/boards/:id/settings、/boards/:id/ignore、/ignore/:id、/findings/:id/decision、/findings/merge-clusters" },
      ], sources: ["service.ts · notifyRun() / publishResult()", "routes.ts", "settings.js · selfHealHome() / selfHealBoard()"] } },
  ];
  /*
   * 结构（2026-11-30 用户定）：层级是顶层，板块与「执行」都挂在层下面；点执行线里某一环节仍可看它自己的子流程。
   * - 层级按触发条件分任务（layers.ts），一级页的定时任务分组与这里同一份数据；
   * - 板块只归第 3 层「报错自愈」产出的结论（错误统计指纹、链路分诊、flaky、缓存告警都投到 board），
   *   其余五层只标「涉及板块」，不硬塞；
   * - 原来单独成块的「0 上游」并入第 3 层的执行线开头（报错发生时不在这条线上跑）。
   */
  const SH_ARCH_UPSTREAM = _t("0 上游：报错当场由 runtime、前端与 CI 写成事件日志 / 证据包，不在这条线上跑");
  /** 标题栏按钮里的分层图标：三条不等宽横条，和目录图标的线条语言一致。 */
  /* 子流程：点开某个环节后，弹层内容切成这一环节自己的步骤（每步一句话 + 可选分支）。 */
  function shArchSubStep(step, index) {
    return h("section", { class: "sh-step sh-step-sub", "data-sh-substep": String(index + 1) },
      h("span", { class: "sh-step-no", "aria-hidden": "true" }, String(index + 1)),
      h("div", { class: "sh-step-card" },
        h("h4", {}, step.t),
        h("p", { class: "sh-step-lead" }, step.d),
        step.b ? h("p", { class: "sh-branch" }, h("b", {}, step.b.label), h("span", {}, step.b.text)) : null));
  }
  function shArchStage(step, index) {
    return h("div", { class: "sh-arch-stage", "data-sh-arch-stage": step.id },
      h("button", { type: "button", class: "sh-stage-back", "data-sh-arch-back": "", onclick: () => showSelfHealArchPane("") }, _t("← 全部流程")),
      h("div", { class: "sh-stage-head" },
        h("span", { class: "sh-stage-no" }, _t("第 {v1} 步", { v1: index + 1 })),
        h("h3", {}, step.title)),
      h("p", { class: "sh-stage-note" }, step.detail.note),
      h("div", { class: "sh-flow sh-flow-sub" }, step.detail.steps.flatMap((s, i) => [
        i ? h("div", { class: "sh-arrow", "aria-hidden": "true" }) : null,
        shArchSubStep(s, i),
      ])),
      h("p", { class: "sh-stage-src" }, _t("依据：{v1}", { v1: step.detail.sources.join(" · ") })));
  }
  /** 在「全部流程」与某个环节的流程之间切（同一个弹层，不新增路由）。 */
  function showSelfHealArchPane(stageId) {
    const dialog = document.querySelector("dialog.sh-arch-dialog");
    if (!dialog) return;
    const overview = dialog.querySelector("[data-sh-arch-overview]");
    const stage = dialog.querySelector("[data-sh-arch-stage-pane]");
    const body = dialog.querySelector(".sh-arch-body");
    const index = SH_ARCH_FLOW.findIndex((s) => s.id === stageId);
    if (!overview || !stage) return;
    if (index < 0) {
      stage.hidden = true; stage.replaceChildren(); overview.hidden = false;
    } else {
      stage.replaceChildren(shArchStage(SH_ARCH_FLOW[index], index));
      overview.hidden = true; stage.hidden = false;
    }
    if (body) body.scrollTop = 0;
  }
  function shArchStep(step, index) {
    const open = () => showSelfHealArchPane(step.id);
    return h("section", { class: "sh-step", "data-sh-step": step.id },
      h("span", { class: "sh-step-no", "aria-hidden": "true" }, String(index + 1)),
      h("div", {
        class: "sh-step-card", role: "button", tabindex: "0", "data-sh-open": step.id,
        "aria-label": _t("看「{title}」这一步的流程", { title: step.title }),
        onclick: open,
        onkeydown: (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); } },
      },
        h("div", { class: "sh-step-head" }, h("h4", {}, step.title), h("span", { class: "sh-step-more", "aria-hidden": "true" }, _t("看流程 ›"))),
        h("p", { class: "sh-step-lead" }, step.lead),
        step.points?.length ? h("ul", { class: "sh-points" }, step.points.map((p) => h("li", {}, p))) : null,
        step.split?.length ? h("div", { class: "sh-split" }, step.split.map((s) => h("div", { class: "sh-split-item" }, h("b", {}, s.title), h("span", {}, s.text)))) : null,
        step.branch ? h("p", { class: "sh-branch" }, h("b", {}, step.branch.label), h("span", {}, step.branch.text)) : null));
  }
  /** 层里的定时任务：名字 + 频率，单行不折成一堆。 */
  function shArchExec(tasks) {
    if (!tasks.length) return h("p", { class: "sh-arch-hint" }, _t("这一层还没有登记定时任务。"));
    return h("div", { class: "sh-arch-exec" }, tasks.map((t) => h("span", { class: "sh-arch-exec-item", "data-sh-arch-task": shTaskKey(t) },
      h("b", {}, t.name || shTaskKey(t)), h("span", {}, shScheduleText(t.schedule)))));
  }
  /**
   * 六层卡片：职责 / 触发 / 门槛 / 产出 + 执行 + 涉及板块。
   * 第 3 层额外展开板块格子与夜检执行线（环节本身可点开看子流程）。
   */
  function shArchLayerCard(layer, tasks, boards, close) {
    const mine = tasks.filter((t) => t.layer === layer.id);
    const boardNames = [...new Set(mine.map((t) => t.boardName).filter(Boolean))];
    const facts = [
      [_t("触发"), layer.trigger],
      [_t("门槛"), layer.gate],
      [_t("产出"), layer.report],
    ].filter(([, v]) => v);
    const slots = [];
    if (layer.id === "error") {
      slots.push(h("div", { class: "sh-arch-slot" },
        h("h5", {}, _t("执行 · 定时任务")),
        shArchExec(mine),
        h("h5", {}, _t("执行线 · 一轮夜检")),
        h("p", { class: "sh-arch-hint" }, SH_ARCH_UPSTREAM),
        h("div", { class: "sh-flow", "data-sh-arch-flow": "" }, SH_ARCH_FLOW.flatMap((step, i) => [
          i ? h("div", { class: "sh-arrow", "aria-hidden": "true" }) : null,
          shArchStep(step, i),
        ]))));
      const collector = boards.filter((b) => b.collector).length;
      slots.push(h("div", { class: "sh-arch-slot" },
        h("h5", {}, _t("板块 · {length} 个（{collector} 个已接入采集）", { length: boards.length, collector })),
        h("p", { class: "sh-arch-hint" }, _t("证据按板块归：板块决定检查策略（分析模型 / 推理强度 / 屏蔽规则 / 夜间任务），点一格看检查历史。")),
        h("div", { class: "settings-sh-boards sh-arch-boards", "data-sh-arch-boards": "",
          onclick: (ev) => { if (ev.target?.closest?.("[data-sh-board]")) close(); } },
          boards.map((b) => shBoardCell(b, tasks)))));
    } else {
      if (layer.id === "host" && state().shOverview?.hostGuard) {
        slots.push(h("div", { class: "sh-arch-slot" }, h("h5", {}, _t("主机进程与硬盘守护")), shHostGuardBoard(state().shOverview.hostGuard, { compact: true })));
      }
      if (layer.id === "metric" && state().shOverview?.metrics) {
        slots.push(h("div", { class: "sh-arch-slot" }, h("h5", {}, _t("重点监控指标")), shMetricBoard(state().shOverview.metrics, { compact: true })));
      }
      if (layer.id === "ui" && state().shOverview?.uiReview) {
        slots.push(h("div", { class: "sh-arch-slot" }, h("h5", {}, _t("最近 UI 巡检")), shUiReviewBoard(state().shOverview.uiReview, { compact: true })));
      }
      slots.push(h("div", { class: "sh-arch-slot" }, h("h5", {}, _t("执行")), shArchExec(mine)));
      if (boardNames.length) slots.push(h("div", { class: "sh-arch-slot" }, h("h5", {}, _t("涉及板块")), h("p", { class: "sh-arch-hint" }, boardNames.join(_t("、")))));
    }
    if ((layer.planned || []).length) slots.push(h("p", { class: "sh-arch-planned" }, _t("待接入：{v1}", { v1: layer.planned.map((p) => `${p.name}（${p.gate}）`).join(_t("、")) })));
    return h("section", { class: "sh-arch-layer", "data-sh-arch-layer": layer.id },
      h("div", { class: "sh-arch-layer-head" }, h("b", { class: "sh-arch-layer-name" }, layer.name)),
      h("p", { class: "sh-arch-layer-goal" }, layer.goal),
      h("dl", { class: "sh-arch-facts" }, facts.map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
      slots);
  }
  /** 六层卡片列表 + 未分层任务（不硬塞进某一层，也不丢掉）。 */
  function shArchLayers(layers, tasks, boards, close) {
    if (!layers.length) return h("p", { class: "muted small" }, _t("分层清单还在读，读完再打开一次就有。"));
    const unlayered = tasks.filter((t) => !t.layer);
    return h("div", { class: "sh-arch-layer-list", "data-sh-arch-layer-goals": "" }, [
      ...layers.map((l) => shArchLayerCard(l, tasks, boards, close)),
      unlayered.length ? h("section", { class: "sh-arch-layer", "data-sh-arch-layer": "unlayered" },
        h("div", { class: "sh-arch-layer-head" }, h("b", { class: "sh-arch-layer-name" }, _t("未分层"))),
        h("p", { class: "sh-arch-layer-goal" }, _t("还没登记归属的定时任务，页面照原样列出来，不硬塞进某一层。")),
        h("div", { class: "sh-arch-slot" }, h("h5", {}, _t("执行")), shArchExec(unlayered))) : null,
    ]);
  }
  function selfHealArchDialog() {
    const dialog = h("dialog", { class: "sh-arch-dialog", "aria-labelledby": "sh-arch-title", closedby: "any" });
    const close = () => dialog.close();
    dialog.append(
      h("div", { class: "sh-arch-panel" },
        h("div", { class: "sh-arch-head" },
          h("div", { class: "sh-arch-heading" }, h("h2", { id: "sh-arch-title" }, _t("自愈架构")), h("p", {}, _t("层级在上，板块与执行挂在层里；每晚一轮从报错到「已修复 / 交给你」，结果只认 git 事实。点执行线里任一环节看它自己的流程。"))),
          h("button", { type: "button", class: "btn small sh-arch-close", "data-sh-arch-close": "", "aria-label": _t("关闭架构图"), onclick: close }, _t("关闭"))),
        h("div", { class: "sh-arch-body" },
          h("div", { class: "sh-arch-pane", "data-sh-arch-overview": "" },
            h("section", { class: "sh-arch-block", "data-sh-arch-layers": "" },
              h("h3", {}, _t("六个自愈层")),
              h("p", { class: "sh-arch-hint" }, _t("一层一个触发条件，定时任务按这个归；板块与执行都在层里。")),
              shArchLayers(shLayers(), state().shOverview?.tasks || [], state().shOverview?.boards || [], close))),
          h("div", { class: "sh-arch-pane", hidden: "hidden", "data-sh-arch-stage-pane": "" }))));
    // 点背景关闭交给 closedby（点卡片不关）；关闭后把焦点还给入口按钮，键盘用户不会掉到页面顶上。
    dialog.addEventListener("close", () => document.querySelector("[data-self-heal-arch]")?.focus());
    return dialog;
  }
  function openSelfHealArch() {
    const open = document.querySelector("dialog.sh-arch-dialog");
    if (open) { open.close(); return; }
    const dialog = selfHealArchDialog();
    document.body.append(dialog);
    dialog.showModal();
    // 上一条已经退出的弹层不要留在 DOM 里
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
  }

  /** 待处理判定的一句话：与后端 pending 快照同口径（定时 / 手动都一样看它）。 */
  function shPendingText(p) {
    if (!p) return "";
    const parts = [[_t("链路分诊"), p.triage], [_t("指纹评估"), p.assess], [_t("缓存告警"), p.cache], [_t("指标异常"), p.metrics], [_t("门禁 flaky"), p.flaky], [_t("定时任务"), p.inbound]]
      .filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`);
    return parts.length ? _t("待处理 {total} 条（{v2}）", { total: p.total, v2: parts.join(" / ") }) : _t("没有未处理的新增");
  }
  /**
   * 自愈的板块、六层、平台定时任务是服务端写死的中文定义：读进来时按原文对照翻成界面语言（查不到的原样显示）。
   * 只换展示用的名字和说明；id、计数、结论（模型写的数据）都不动，回传服务端的也只用 id。
   */
  function shLocalizeDefs(data) {
    if (!data || typeof data !== "object" || !window.i18n || window.i18n.locale() === "zh-CN") return data;
    const tr = (x, keys) => {
      if (!x || typeof x !== "object") return x;
      const out = { ...x };
      for (const k of keys) if (typeof out[k] === "string" && out[k]) out[k] = _t(out[k]);
      return out;
    };
    const out = { ...data };
    if (Array.isArray(data.boards)) out.boards = data.boards.map((b) => tr(b, ["name", "description"]));
    if (data.board) out.board = tr(data.board, ["name", "description"]);
    if (Array.isArray(data.layers)) out.layers = data.layers.map((l) => ({ ...tr(l, ["name", "goal", "trigger", "gate", "report"]), planned: (l.planned || []).map((p) => tr(p, ["name", "gate"])) }));
    if (Array.isArray(data.tasks)) out.tasks = data.tasks.map((t) => tr(t, ["name", "description", "boardName", "layerName"]));
    if (data.hostGuard && typeof data.hostGuard === "object") {
      const hg = { ...data.hostGuard };
      for (const k of ["supervisor", "disk"]) if (hg[k] && typeof hg[k].reason === "string") hg[k] = { ...hg[k], reason: shHostReason(hg[k].reason) };
      out.hostGuard = hg;
    }
    return out;
  }
  /**
   * 主机守护的状态说明由服务端（apps/web/src/self-heal/host-guard.ts）用中文模板拼好（槽位、PID、容量）。
   * 英文界面按模板反查：先整句，再拆掉「；能自动清的…」这类后缀逐段翻；对不上的原样显示。
   */
  // i18n-ok: 服务端原文模板，只用来反查英文词条（词条齐全由 test/i18n-self-heal.test.ts 保证）
  const SH_HOST_TPL = ["槽位 {slot}（PID {pid}）运行正常", "监督进程 PID {pid} 未存活", "在线槽位 {slot} 进程已退出，等待拉起", "近 1 小时自动拉起 {n} 次（疑似重启风暴）", "可用 {free}（已用 {pct}%），低于严重水位（10 GB / 93%）", "可用 {free}（已用 {pct}%），已触发警戒水位（20 GB / 88%）", "可用 {free} / 共 {total}（已用 {pct}%）"];
  function shHostReason(text) {
    const one = (t) => {
      const exact = _t(t);
      if (exact !== t) return exact;
      for (const k of SH_HOST_TPL) {
        const names = [];
        const re = new RegExp("^" + k.replace(/\{(\w+)\}|[.*+?^$()|[\]\\]/g, (m, n) => (n ? (names.push(n), "(.+?)") : "\\" + m)) + "$");
        const m = re.exec(t);
        if (m) { const p = {}; names.forEach((n, i) => { p[n] = /^\d+$/.test(m[i + 1]) ? Number(m[i + 1]) : m[i + 1]; }); return _t(k, p); }
      }
      return t;
    };
    const parts = String(text).split("；");
    const out = parts.map(one);
    return out.every((x, i) => x !== parts[i]) ? out.join(_t("；")) : one(String(text));
  }
  async function loadSelfHeal() {
    const s = state();
    s.shLoadedAt = Date.now();
    try { s.shOverview = shLocalizeDefs(await api("/api/self-heal")); s.shError = ""; }
    catch (error) { s.shError = error?.message || _t("读取自愈状态失败"); }
    s.shLoadedAt = Date.now();
    // 现在确实有待处理了：上一次「仍然重跑」的追问就不用继续挂在那里
    if (s.shForce && s.shOverview?.pending?.total > 0) { s.shForce = false; s.shMessage = ""; }
    if (ui.view === "settings" && section() === "selfheal") renderMain();
  }
  /** 二级「等你决定」汇总页：所有板块还等你办的结论一次读全。 */
  async function loadSelfHealPending() {
    const s = state();
    if (s.shPendingLoading) return;
    s.shPendingLoading = true;
    s.shPendingLoadedAt = Date.now();
    try { s.shPending = await api("/api/self-heal/pending"); s.shPendingError = ""; }
    catch (error) { s.shPendingError = error?.message || _t("读取待决定结论失败"); }
    s.shPendingLoading = false;
    s.shPendingLoadedAt = Date.now();
    if (ui.view === "settings" && section() === "selfheal") renderMain();
  }
  /** 二级「自愈日报」：最近 30 份日报 + 今天的预算用量。 */
  async function loadSelfHealDaily() {
    const s = state();
    if (s.shDailyLoading) return;
    s.shDailyLoading = true;
    s.shDailyLoadedAt = Date.now();
    try { s.shDaily = await api("/api/self-heal/daily-reports"); s.shDailyError = ""; }
    catch (error) { s.shDailyError = error?.message || _t("读取自愈日报失败"); }
    s.shDailyLoading = false;
    s.shDailyLoadedAt = Date.now();
    if (ui.view === "settings" && section() === "selfheal") renderMain();
  }
  /** 二级「这一轮」：结论与决定一次读全（含每条的分析过程 / 执行历史 / 关联任务）。 */
  async function loadSelfHealRound(runId) {
    const s = state();
    if (s.shRoundLoading === runId) return;
    s.shRoundLoading = runId;
    s.shRoundLoadedAt = { ...(s.shRoundLoadedAt || {}), [runId]: Date.now() };
    try { s.shRound = await api(`/api/self-heal/rounds/${encodeURIComponent(runId)}`); s.shRoundError = ""; }
    catch (error) { s.shRoundError = error?.message || _t("读取这一轮失败"); }
    s.shRoundLoading = "";
    s.shRoundLoadedAt = { ...(s.shRoundLoadedAt || {}), [runId]: Date.now() };
    if (ui.view === "settings" && section() === "selfheal") renderMain();
  }
  async function loadSelfHealBoard(id) {
    const s = state();
    if (s.shBoardLoading?.[id]) return;
    s.shBoardLoading = { ...(s.shBoardLoading || {}), [id]: true };
    s.shBoardLoadedAt = { ...(s.shBoardLoadedAt || {}), [id]: Date.now() };
    try { s.shBoards = { ...(s.shBoards || {}), [id]: shLocalizeDefs(await api(`/api/self-heal/boards/${encodeURIComponent(id)}`)) }; s.shBoardError = ""; }
    catch (error) { s.shBoardError = error?.message || _t("读取板块失败"); }
    s.shBoardLoading = { ...(s.shBoardLoading || {}), [id]: false };
    s.shBoardLoadedAt = { ...(s.shBoardLoadedAt || {}), [id]: Date.now() };
    if (ui.view === "settings" && section() === "selfheal") renderMain();
  }
  /** 改动后重读总览和当前页，并让其他二级页的缓存失效（结果状态、待处理数都会变）。 */
  async function refreshSelfHeal() {
    const s = state();
    s.shBoardLoadedAt = {};
    s.shRoundLoadedAt = {};
    s.shPendingLoadedAt = 0;
    s.shDailyLoadedAt = 0;
    const roundId = shRoundRoute();
    await Promise.all([
      loadSelfHeal(),
      shPendingRoute() ? loadSelfHealPending() : shDailyRoute() ? loadSelfHealDaily() : roundId ? loadSelfHealRound(roundId) : shBoardRoute() ? loadSelfHealBoard(s.extra) : null,
    ]);
  }
  /**
   * 手动夜检：先按「有没有未处理的新增」试一下；待处理为空时后端返回 nothing-pending，
   * 这里不直接跑，而是弹二次确认（“仍然重跑”），避免手滑烧一轮模型额度。
   */
  async function runSelfHeal(force = false) {
    const s = state();
    if (s.shStarting || s.shOverview?.running) return;
    s.shStarting = true; s.shMessage = ""; s.shForce = false; renderMain();
    let result = null;
    try { result = await api("/api/self-heal/run", { method: "POST", body: JSON.stringify(force ? { force: true } : {}) }); }
    catch (error) { s.shMessage = error?.message || _t("没能开始夜检，请重试"); }
    s.shStarting = false;
    if (result && result.skipped === "nothing-pending") {
      s.shForce = true;
      s.shMessage = _t("{v1}。仍要重跑一轮吗？", { v1: result.detail || _t("没有新增待处理的报错") });
    }
    await refreshSelfHeal();
  }
  /** 「立即检查」：指标检测（轻、秒级）先发，再按夜检的规则跑一轮；任一边已在跑就只跑另一边。 */
  async function runCheckAll() {
    const s = state();
    if (s.shStarting || s.shBusy || s.shOverview?.running) return;
    await runMetricCheck(false);
    await runSelfHeal();
  }
  async function shAct(key, request, done) {
    const s = state();
    if (s.shBusy) return;
    s.shBusy = key; s.shMessage = ""; s.shErrorFor = ""; renderMain();
    try { await request(); if (done) announce(done); }
    catch (error) { s.shMessage = error?.message || _t("操作失败，请重试"); s.shErrorFor = key.includes(":") ? key.slice(key.indexOf(":") + 1) : ""; }
    s.shBusy = "";
    await refreshSelfHeal();
  }
  const shIsOpen = (key, defaultOpen = false) => {
    const map = state().shOpen || {};
    return Object.prototype.hasOwnProperty.call(map, key) ? !!map[key] : !!defaultOpen;
  };
  const shToggle = (key, defaultOpen = false) => { const s = state(); s.shOpen = { ...(s.shOpen || {}), [key]: !shIsOpen(key, defaultOpen) }; renderMain(); };
  /** 批准 / 不修复：同一条结论的两个决定，板块详情与「这一轮」两处都用它。 */
  const shDecide = (f, decision, extra) => void shAct(`${decision === "approve" ? "approve" : "reject"}:${f.id}`,
    () => api(`/api/self-heal/findings/${encodeURIComponent(f.id)}/decision`, { method: "POST", body: JSON.stringify({ decision, ...(extra || {}) }) }),
    decision === "approve" ? _t("已开始修复，修完等你确认部署") : f.source === "ui" ? _t("已记为不修复，同类界面问题以后不再出方案") : _t("已记为不修复"));
  /** UI 结论的「不修复」：先问一句为什么（可跳过），再记成界面裁定，夜检评审时放行同类。 */
  const SH_REJECT_REASONS = [["intentional", _t("有意为之")], ["minor", _t("影响太小")], ["rule-change", _t("规范该调整")], ["other", _t("其他")]];
  const shRejectToggle = (f) => { const s = state(); s.shReject = s.shReject?.id === f.id ? null : { id: f.id, reason: "", note: "" }; renderMain(); };
  function shRejectPanel(f) {
    const s = state(), r = s.shReject;
    if (!r || r.id !== f.id) return null;
    const confirm = () => {
      const note = r.note.trim();
      s.shReject = null;
      shDecide(f, "reject", { ...(r.reason ? { reason: r.reason } : {}), ...(note ? { note } : {}) });
    };
    return h("div", { class: "sh2-reject", "data-sh-reject-panel": "" },
      h("p", { class: "sh2-reject-lead" }, _t("为什么可以不修？（可跳过）")),
      h("div", { class: "sh2-reasons", role: "group", "aria-label": _t("不修复的原因") }, SH_REJECT_REASONS.map(([value, label]) =>
        h("button", { type: "button", class: "sh2-reason", "data-sh-reason": value, "aria-pressed": String(r.reason === value), onclick: () => { r.reason = r.reason === value ? "" : value; renderMain(); } }, label))),
      h("input", { type: "text", class: "input sh2-reject-note", maxlength: "120", autocomplete: "off", placeholder: _t("补一句话（可不填）"), "aria-label": _t("补一句原因"), "data-sh-reject-note": "", value: r.note, oninput: (ev) => { r.note = ev.target.value; } }),
      h("p", { class: "sh2-reject-hint" }, _t("记下后，夜检遇到同类问题不再出方案；选「规范该调整」会对全站放行。")),
      h("div", { class: "sh2-decide-actions" },
        h("button", { type: "button", class: "btn primary", "data-sh-reject-confirm": "", disabled: !!s.shBusy, onclick: confirm }, r.reason || r.note.trim() ? _t("记为不修复") : _t("跳过原因，直接不修复")),
        h("button", { type: "button", class: "btn", "data-sh-reject-cancel": "", onclick: () => shRejectToggle(f) }, _t("取消"))));
  }
  /** 以后忽略这类：先加屏蔽规则，再把这条结论判成不修复（两件事都要成，否则报错让人看见）。 */
  const shIgnoreFinding = (f) => void shAct(`ignore:${f.id}`, async () => {
    await api(`/api/self-heal/boards/${encodeURIComponent(f.board)}/ignore`, { method: "POST", body: JSON.stringify({ match: f.key || f.title, reason: "从结论里屏蔽" /* i18n-ok: 存进服务端的屏蔽原因（数据），不存译文 */ }) });
    await api(`/api/self-heal/findings/${encodeURIComponent(f.id)}/decision`, { method: "POST", body: JSON.stringify({ decision: "reject" }) });
  }, _t("已屏蔽这类报错"));
  const shPill = (text, tone) => h("span", { class: `ru2-pill${tone ? ` ${tone}` : ""}` }, text);

  /** RRULE → 一句人话（只覆盖平台任务用到的几种）。 */
  function shScheduleText(rule) {
    const text = String(rule || "").trim();
    if (/^KEEPALIVE$/i.test(text)) return _t("常驻（KeepAlive）");
    const part = (name) => (text.match(new RegExp(`${name}=([^;]+)`)) || [])[1];
    const freq = part("FREQ"), interval = Number(part("INTERVAL") || 1);
    const hh = part("BYHOUR"), mm = part("BYMINUTE");
    const clock = hh !== undefined ? `${String(hh).padStart(2, "0")}:${String(mm ?? 0).padStart(2, "0")}` : "";
    if (freq === "DAILY") return _t("每天 {v1}", { v1: clock || "" }).trim();
    if (freq === "WEEKLY") {
      // 星期按界面语言写：中文「每周三」，英文「Every Wed」（单字不进词典，免得和别处的「日」「一」撞键）
      const idx = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"].indexOf(part("BYDAY"));
      const zh = !window.i18n || window.i18n.locale() === "zh-CN";
      const wd = idx < 0 ? "" : zh ? "一二三四五六日"[idx] /* i18n-ok: 只在中文界面用 */ : new Date(Date.UTC(2024, 0, 1 + idx)).toLocaleDateString(window.i18n.intl(), { timeZone: "UTC", weekday: "short" });
      return _t("每周{v1} {clock}", { v1: wd, clock }).trim();
    }
    if (freq === "HOURLY") return interval > 1 ? _t("每 {interval} 小时", { interval }) : _t("每小时");
    if (freq === "MINUTELY") return _t("每 {interval} 分钟", { interval });
    if (freq === "SECONDLY") return _t("每 {interval} 秒", { interval });
    return text.replace(/^RRULE:/, "");
  }

  const SH_TASK_PANELS = { "error-stats-nightly": "errorStats", "codex-reset-nightly": "codexReset" };
  const SH_TASK_FIRST = ["self-heal-nightly", "error-stats-nightly", "codex-reset-nightly"];
  const shTaskKey = (t) => String(t.id || "").replace(/^pi-agent:/, "");
  function shTaskLast(t) {
    const s = state();
    const key = shTaskKey(t);
    if (key === "self-heal-nightly") return s.shOverview?.lastRunAt ? _t("上次 {v1}", { v1: beijing(s.shOverview.lastRunAt) }) : _t("还没有夜检记录");
    if (key === "error-stats-nightly") return errorStatsHint();
    if (key === "codex-reset-nightly") return codexResetHint();
    if (key === "web-supervisor") return s.shOverview?.hostGuard?.supervisor?.reason || "";
    if (key === "disk-guard") return s.shOverview?.hostGuard?.disk?.reason || "";
    return "";
  }
  function shTaskRow(t) {
    const s = state();
    const key = shTaskKey(t);
    const panel = SH_TASK_PANELS[key];
    const open = !!s.shTaskOpen?.[key];
    const meta = [t.boardName || _t("其他"), shScheduleText(t.schedule), shTaskLast(t), t.status === "unknown" ? _t("未确认") : ""].filter(Boolean).join(" · ");
    const main = h("span", { class: "settings-run-main" },
      h("span", { class: "settings-run-title" }, t.name || key),
      h("span", { class: "settings-run-meta" }, meta));
    // 没有运行历史的任务不另造详情页：一行点进它归的板块。
    if (!panel) return h("a", { class: "settings-run-row", href: `#/settings/selfheal/${t.board}`, "data-sh-task": key, title: t.description || "" },
      main, h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›"));
    const toggle = () => {
      const st = state();
      st.shTaskOpen = { ...(st.shTaskOpen || {}), [key]: !open };
      renderMain();
    };
    return h("div", { class: `settings-run-item${open ? " open" : ""}`, "data-sh-task": key },
      h("button", { type: "button", class: "settings-run-row", "aria-expanded": String(open), title: t.description || "", onclick: toggle },
        main, h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      open ? h("div", { class: "settings-run-detail" }, panel === "errorStats" ? errorStatsPanel() : codexResetPanel()) : null);
  }

  /* ------------------------------ 自愈首页 ------------------------------ */
  /*
   * 一级 #/settings/selfheal 只回答三个问题（docs/requirements/self-heal「首页重设计 · 有事先说」）：
   *   要不要我处理 → 顶部卡：一句结论 + 三类待办（点数字直达那一类）+ 指标越线一行；
   *   现在怎么样   → 只列有事的层（越线 → 待决定 → 处理中），没事的并成一行；卡底是下次体检与「立即检查」；
   *   修得怎么样   → 三格（自己修好 / 上线观察中 / 复发）+ 一行检测量与今日预算。
   * 下面是体检记录（一天一行，点进当天）和「了解更多」四个入口；电脑端顶部卡通栏、下面两栏。
   * 数字只取自 /api/self-heal（rounds / backlogGroups / backlogLayers / metrics / hostGuard / fixEffect），页面不自己造指标。
   */
  const shLayers = () => state().shOverview?.layers || [];
  const shRounds = () => state().shOverview?.rounds || [];
  const shDayFmt = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const shWeekFmt = new Intl.DateTimeFormat(window.i18n?.intl?.() || "zh-CN", { timeZone: "Asia/Shanghai", weekday: "short" });
  const shParts = (value) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    return Object.fromEntries(shDayFmt.formatToParts(d).map((x) => [x.type, x.value]));
  };
  /** 体检列表的日期一律北京时间、写成 11-30（和「下次 12-01 03:00」同一套写法）。 */
  const shDay = (v) => { const p = shParts(v); return p ? `${p.month}-${p.day}` : ""; };
  const shWeek = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? "" : shWeekFmt.format(d); };
  const shClock = (v) => { const p = shParts(v); return p ? `${p.hour}:${p.minute}` : ""; };
  /** 一轮要等人办的事：待人类审核 + 处理失败（两者都停在「等你决定」）。 */
  const shOpenCount = (r) => (r.awaiting || 0) + (r.failed || 0);
  /** 一轮里还在跑的事：修复会话 / 多模型评估进行中（点了「确认部署」后到上线之前也算）。不是「已处理完」。 */
  const shBusyCount = (r) => (r.fixing || 0) + (r.evaluating || 0);
  const shDuration = (ms) => (ms === null || ms === undefined ? "" : ms < 60_000 ? _t("{v1} 秒", { v1: Math.max(1, Math.round(ms / 1000)) }) : _t("{v1} 分钟", { v1: Math.round(ms / 60_000) }));

  /** 近 7 天合计：只数最近 7 天内开始的轮次（首页顶部状态头条的三个数）。 */
  function shWindowTotals(rounds) {
    const since = Date.now() - 7 * 86_400_000;
    return rounds.filter((r) => Date.parse(r.startedAt) >= since).reduce((a, r) => ({
      scanned: a.scanned + (r.scanned || 0), fixed: a.fixed + (r.fixed || 0), open: a.open + shOpenCount(r), busy: a.busy + shBusyCount(r)
    }), { scanned: 0, fixed: 0, open: 0, busy: 0 });
  }

  const SH_LAYERS_HREF = "#/settings/selfheal/layers";
  /** 点首页的某一层 / 指标越线那一行：进「六层与定时任务」时把这一层展开并滚到眼前。 */
  const shOpenLayer = (id) => { const s = state(); s.shLayerOpen = { ...(s.shLayerOpen || {}), [id]: true }; s.shLayerFocus = id; };
  /** 带节点的文案：整句先翻译，再把 {占位符} 换成节点（数字加粗等）。 */
  const shFill = (text, parts) => String(text).split(/(\{\w+\})/).filter(Boolean).map((seg) => { const m = /^\{(\w+)\}$/.exec(seg); return m && m[1] in parts ? parts[m[1]] : seg; });
  const shChev = () => h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›");

  /**
   * 顶部卡「要不要我处理」：一句结论 + 唯一主操作。
   *  - 有要人办的事：「N 件事等你决定」+ 主按钮「去决定」+ 三类待办（点数字直达「等你决定」页的那一组）；
   *  - 没有但主机 / 指标有事：标题写那件事，主按钮去「六层与定时任务」；一切正常：只有一句话，没有按钮。
   * 件数只取当前跨板块积压，与「等你决定」页同一口径；同一结论跨轮出现不重复计数。
   * 「立即检查」不在这张卡里，固定在「现在怎么样」卡底。
   */
  function shHero(data, running) {
    const rounds = shRounds();
    const totals = shWindowTotals(rounds);
    const pend = data.backlog || 0;
    const deploy = data.backlogDeploy || 0;
    // 件数与「等你决定」页同一口径：界面方案按页面算（一页一张卡）
    const groups = data.backlogGroups || { deploy, fix: Math.max(0, pend - deploy), uiPages: 0 };
    const things = groups.deploy + groups.fix + groups.uiPages;
    const model = shMetricModel(data.metrics);
    const counts = shMetricCounts(model);
    const overRows = model.flatMap((g) => g.rows).filter((r) => r.status === "alert");
    const over = overRows.length;
    const overText = over ? `${overRows[0].name} ${overRows[0].value}${over > 1 ? _t(" 等 {n} 项", { n: over }) : ""}` : "";
    const hostGuard = data.hostGuard || null;
    const hostAlert = hostGuard?.status === "alert";
    const hostReason = hostAlert ? [hostGuard?.supervisor?.status === "alert" ? hostGuard.supervisor.reason : "", hostGuard?.disk?.status === "alert" ? hostGuard.disk.reason : ""].filter(Boolean).join(" · ") : "";
    // 和「现在怎么样」右上角同一轮：最近一次完整夜检
    const last = shLastCheckup();
    const link = (attrs, text) => h("a", { class: "sh2-cta", ...attrs }, text, h("span", { "aria-hidden": "true" }, "›"));
    let tone = "ok", title = _t("一切正常"), sub = "", cta = null, overInTitle = false;
    if (running) { tone = "run"; title = _t("体检进行中…"); sub = _t("跑完这里会更新结果。"); }
    else if (pend) {
      tone = "warn"; title = _t("{n} 件事等你决定", { n: things });
      sub = [hostAlert ? _t("主机守护异常：{reason}", { reason: hostReason }) : "", totals.busy ? _t("另有 {n} 条在处理", { n: totals.busy }) : ""].filter(Boolean).join(" · ") || _t("按类处理更快，点下面的数字直达那一类。");
      cta = link({ href: "#/settings/selfheal/pending", "data-sh-backlog": "", "data-sh-pend-cta": "" }, _t("去决定"));
    } else if (hostAlert) {
      tone = "bad"; title = _t("主机守护异常"); sub = hostReason || _t("主进程或硬盘水位触达严重告警，请前往六层与定时任务查看。");
      cta = hostGuard.disk?.status === "alert" && hostGuard.supervisor?.status !== "alert"
        ? link({ href: SH_DISK_HREF, "data-sh-host-cta": "" }, _t("查看清理建议"))
        : link({ href: SH_LAYERS_HREF, "data-sh-host-cta": "", onclick: () => shOpenLayer("host") }, _t("查看主机守护"));
    } else if (over) {
      overInTitle = true; tone = counts.alert ? "bad" : "warn"; title = _t("{n} 项指标越线", { n: over });
      sub = `${overText}${_t("。")}${counts.alert ? _t("已触发检测，出了结论会在这里等你决定。") : _t("都已有处理结论，暂不再触发检测。")}`;
      cta = link({ href: SH_LAYERS_HREF, "data-sh-metric-cta": "", onclick: () => shOpenLayer("metric") }, _t("查看指标"));
    } else if (!last) { tone = "none"; title = _t("还没有体检记录"); sub = _t("点下面的「立即检查」跑一轮，或等今晚 03:00 自动跑。"); }
    else {
      sub = last.findings
        ? _t("上次体检 {at}：检测 {n} 条，{m} 个问题已全部处理完", { at: beijing(last.startedAt), n: last.scanned, m: last.findings })
        : _t("上次体检 {at}：检测 {n} 条，没有新问题", { at: beijing(last.startedAt), n: last.scanned });
      if (totals.busy) sub += ` · ${_t("{n} 条在处理", { n: totals.busy })}`;
    }
    // 三类待办：有的那一类整格可点，直达「等你决定」页对应的一组；没有的写 0、不可点
    const stat = (id, n, label, unit) => n
      ? h("a", { class: "w", href: "#/settings/selfheal/pending", "data-sh-group-stat": id, "aria-label": _t("{label} {n} {unit}，去处理", { label, n, unit }), onclick: () => { state().shPendingFocus = id; } },
        h("b", {}, String(n)), h("span", {}, label, shChev()))
      : h("div", { "data-sh-group-stat": id }, h("b", {}, "0"), h("span", {}, label));
    return h("section", { class: "card sh2-hero sh3-hero", "data-self-heal-run-bar": "", "data-sh-hero": tone },
      h("div", { class: "sh2-hero-main" },
        h("div", {},
          h("h2", { class: "sh2-hero-title" }, h("span", { class: `sh2-dot ${tone}`, "aria-hidden": "true" }), title),
          sub ? h("p", { class: "sh2-hero-sub" }, sub) : null),
        cta),
      pend && !running ? h("div", { class: "sh2-stats sh3-stats-links", "data-sh-groups": "" },
        stat("deploy", groups.deploy, _t("确认部署"), _t("件")), stat("fix", groups.fix, _t("批准修复"), _t("件")), stat("ui", groups.uiPages, _t("界面方案"), _t("个页面"))) : null,
      // 指标越线并进这张卡：标题已经在说指标时不再重复
      over && !overInTitle ? h("a", { class: "sh3-alert", href: SH_LAYERS_HREF, "data-sh-metric-alert": "", onclick: () => shOpenLayer("metric") },
        h("span", { class: "sh3-alert-main" }, h("span", { class: "sh2-dot bad", "aria-hidden": "true" }), h("b", {}, _t("{n} 项指标越线", { n: over })), h("span", {}, overText)),
        h("span", { "aria-hidden": "true" }, "›")) : null);
  }

  /* ------------------------------ 现在怎么样：只列有事的层 ------------------------------ */
  const SH_LAYER_HOME = { host: _t("主机进程"), ui: _t("界面"), error: _t("报错"), version: _t("版本"), metric: _t("指标"), data: _t("数据") };
  const shLayerHomeName = (l) => SH_LAYER_HOME[l.id] || String(l.name || "").replace(/^\d+\s*/, "");
  /**
   * 六层现在各自的状态。待决定数取 backlogLayers（跨轮累计、与顶部卡同一口径，各层相加等于顶部件数）；
   * 「查了什么、修了几条」取上次体检（最近一次完整夜检）；指标与主机是实时快照。
   * 红 = 指标越线 / 主机严重异常，橙 = 待决定 / 关注，蓝 = 只有处理中，其余算无异常。
   */
  /** 「上次体检」指最近一次完整的夜检（定时 / 补跑）；白天零星触发的小轮次只查一两条，不拿它代表现状。一次完整的都没有才退回最近一轮。 */
  const shLastCheckup = () => shRounds().find((r) => r.trigger === "schedule" || r.trigger === "catch-up") || shRounds()[0] || null;
  /** 首页指标那一行的一句话：只点名越线 / 关注的项和当前值（标准与差多少在指标明细里），没问题时写查了哪几类。 */
  function shMetricHomeSub(metrics) {
    const groups = shMetricModel(metrics);
    const bad = groups.flatMap((g) => g.rows).filter((r) => r.status === "alert" || r.status === "watch");
    if (!bad.length) return groups.map((g) => g.name).join(" · ");
    return bad.slice(0, 2).map((r) => `${r.name} ${r.value}`).join(" · ") + (bad.length > 2 ? _t(" 等 {n} 项", { n: bad.length }) : "");
  }
  function shNowRows(data) {
    const last = shLastCheckup();
    const defs = shLayers().length ? shLayers() : (last?.layers || []);
    const stats = new Map((last?.layers || []).map((l) => [l.id, l]));
    const mc = shMetricCounts(shMetricModel(data.metrics));
    const per = data.backlogLayers || null;
    const uiRun = data.uiReview?.latestRun || null;
    const uiPages = data.backlogGroups?.uiPages || 0;
    return defs.map((def, order) => {
      const st = stats.get(def.id) || {};
      // 老接口没有按层积压时退回最近一轮的数（只在新旧版本交替的那一刻会走到）
      const waiting = per ? per[def.id] || 0 : (st.awaiting || 0) + (st.failed || 0);
      const busy = (st.fixing || 0) + (st.evaluating || 0);
      const over = def.id === "metric" ? mc.alert + mc.suppressed : 0;
      const watch = def.id === "metric" ? mc.watch : 0;
      const hs = def.id === "host" ? data.hostGuard?.status || "" : "";
      const tone = over || hs === "alert" ? "bad" : waiting || watch || hs === "watch" ? "warn" : busy ? "acc" : "ok";
      const sub = (def.id === "metric" && data.metrics ? shMetricHomeSub(data.metrics)
        : def.id === "host" ? shHostLayerSub(data.hostGuard)
        : def.id === "ui" ? [uiRun ? _t("巡检 {n} 页", { n: uiRun.scanned ?? 0 }) : "", uiPages ? _t("{n} 页有改进方案", { n: uiPages }) : ""].filter(Boolean).join(" · ")
        : st.scanned ? _t("检测 {n} 条 → {m} 个问题", { n: st.scanned, m: st.findings || 0 }) : "") || def.goal || "";
      const waitText = waiting ? _t("待决定 {n}", { n: waiting }) : "";
      const watchText = watch ? _t("{n} 关注", { n: watch }) : "";
      const main = over ? _t("{n} 越线", { n: over }) : hs === "alert" ? _t("主机异常") : waitText
        || watchText || (hs === "watch" ? _t("警戒中") : busy ? _t("处理中 {n}", { n: busy }) : "");
      const extra = [main !== waitText ? waitText : "", main !== watchText ? watchText : ""].filter(Boolean);
      // 小字最多两三段：指标层有别的要说时不再报「几项正常」
      const note = [
        ...extra,
        def.id === "metric" && mc.ok && extra.length < 2 ? _t("{n} 正常", { n: mc.ok }) : "",
        st.fixed ? _t("修复 {n}", { n: st.fixed }) : "", st.noFix ? _t("不修 {n}", { n: st.noFix }) : "",
        busy && tone !== "acc" ? _t("处理中 {n}", { n: busy }) : "",
      ].filter(Boolean).join(" · ");
      return { id: def.id, name: shLayerHomeName(def), tone, sub, main, note, order };
    });
  }
  const SH_NOW_RANK = { bad: 0, warn: 1, acc: 2 };
  function shNowCard(data, running) {
    const s = state();
    const rows = shNowRows(data);
    const busy = rows.filter((r) => r.tone !== "ok").sort((a, b) => SH_NOW_RANK[a.tone] - SH_NOW_RANK[b.tone] || a.order - b.order);
    const calm = rows.filter((r) => r.tone === "ok");
    const last = shLastCheckup();
    const lastDay = last ? shDay(last.startedAt) : "";
    const lastText = last
      ? `${_t("上次体检 {at}", { at: `${lastDay === shDay(new Date().toISOString()) ? _t("今天") : lastDay} ${shClock(last.startedAt)}` })}${last.durationMs != null ? ` · ${shDuration(last.durationMs)}` : ""}`
      : _t("还没有体检过");
    const row = (r) => h("a", { class: `sh2-ly sh3-ly ${r.tone}`, href: SH_LAYERS_HREF, "data-sh-now-layer": r.id, "data-sh-now-tone": r.tone, onclick: () => shOpenLayer(r.id) },
      h("span", { class: `sh2-dot ${r.tone === "acc" ? "run" : r.tone}`, "aria-hidden": "true" }),
      h("span", { class: "sh2-ly-main" }, h("b", {}, r.name), r.sub ? h("small", {}, r.sub) : null),
      h("span", { class: `sh2-ly-res ${r.tone}`, "data-sh-layer-res": "" }, r.main, r.note ? h("small", {}, r.note) : null),
      shChev());
    const calmRow = calm.length ? h("a", { class: "sh2-ly sh3-ly ok", href: SH_LAYERS_HREF, "data-sh-now-rest": String(calm.length) },
      h("span", { class: "sh2-dot ok", "aria-hidden": "true" }),
      h("span", { class: "sh2-ly-main" }, h("b", {}, busy.length ? _t("其余 {n} 层无异常", { n: calm.length }) : _t("{n} 层都无异常", { n: calm.length })), h("small", {}, calm.map((r) => r.name).join(" · "))),
      h("span", { class: "sh2-ly-res" }, _t("查看")),
      shChev()) : null;
    const checking = running || s.shBusy === "metric-check";
    return h("section", { class: "sh3-now", "data-sh-now": "" },
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("现在怎么样")), h("span", { "data-sh-last": "" }, lastText)),
      h("div", { class: "card sh2-lys" },
        busy.map(row), calmRow,
        h("div", { class: "sh2-next" },
          h("span", { "data-sh-next": "" }, running ? _t("体检进行中…") : data.nextRunAt ? _t("下次体检 {at} · 每晚自动跑", { at: beijing(data.nextRunAt) }) : _t("下次时间还在读")),
          h("button", { type: "button", class: "sh2-link", "data-self-heal-run": "", disabled: checking, "aria-busy": String(checking), onclick: () => void runCheckAll() }, checking ? _t("检查中…") : _t("立即检查"))),
        s.shMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.shMessage) : null,
        s.shForce ? h("div", { class: "sh2-force" },
          h("button", { type: "button", class: "btn small", "data-self-heal-force": "", disabled: running, onclick: () => void runSelfHeal(true) }, _t("仍然重跑")),
          h("button", { type: "button", class: "btn small", "data-self-heal-force-cancel": "", onclick: () => { const st = state(); st.shForce = false; st.shMessage = ""; renderMain(); } }, _t("取消"))) : null,
        s.shMetricMsg ? h("p", { class: "sh2-note sh2-metric-status", role: "status", "data-sh-metric-msg": "" }, s.shMetricMsg) : null));
  }

  /** 折叠卡：标题一行永远在；正文传函数，展开才渲染（默认收起时连节点都不建，不占首屏高度）。 */
  function shFold(key, title, summary, body, attrs = {}, opts = {}) {
    const defaultOpen = !!opts.defaultOpen;
    const open = shIsOpen(key, defaultOpen);
    const build = typeof body === "function" ? body : () => body;
    return h("section", { class: `card settings-card settings-sh-fold${open ? " open" : ""}`, ...attrs },
      h("button", { type: "button", class: "settings-sh-fold-head", "aria-expanded": String(open), "data-sh-fold": key, onclick: () => shToggle(key, defaultOpen) },
        h("span", { class: "settings-sh-fold-main" }, h("b", {}, title), h("span", { class: "muted small" }, summary)),
        h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      open ? h("div", { class: "settings-sh-fold-body" }, build()) : null);
  }

  /* ------------------------------ 每日体检：一天一轮，六层并进每一轮 ------------------------------ */
  const SH_LAYER_SHORT = { host: _t("主机"), ui: "UI", error: _t("报错"), version: _t("版本"), metric: _t("指标"), data: _t("数据") };
  /** 一层在一轮里的状态：红 = 失败 / 指标越线 / 主机严重异常，琥珀 = 等你决定 / 关注，其余绿。 */
  function shLayerTone(l, metrics, hostGuard) {
    const ms = l.id === "metric" && metrics ? shMetricOverallStatus(metrics) : "";
    const hs = l.id === "host" && hostGuard ? hostGuard.status : "";
    if ((l.failed || 0) > 0 || ms === "alert" || hs === "alert") return "bad";
    if ((l.awaiting || 0) > 0 || ms === "watch" || hs === "watch") return "warn";
    return "ok";
  }
  function shHostLayerSub(hg) {
    if (!hg) return "";
    const parts = [];
    if (hg.supervisor?.reason) parts.push(_t("主进程：{reason}", { reason: hg.supervisor.reason }));
    if (hg.disk?.reason) parts.push(_t("硬盘：{reason}", { reason: hg.disk.reason }));
    return parts.join(" · ");
  }
  /** 一层一行：状态点 · 「序号 层名」+ 查了什么 · 结果。没问题的层也列，写「无异常」，表示查过了。 */
  function shLayerResultRow(l, opts = {}) {
    const waiting = (l.awaiting || 0) + (l.failed || 0);
    const busy = (l.fixing || 0) + (l.evaluating || 0);
    const metrics = l.id === "metric" ? opts.metrics || null : null;
    const hostGuard = l.id === "host" ? opts.hostGuard || null : null;
    const ms = metrics ? shMetricOverallStatus(metrics) : "";
    const hs = hostGuard ? hostGuard.status : "";
    const tone = shLayerTone(l, metrics, hostGuard);
    const def = shLayers().find((x) => x.id === l.id);
    const sub = [l.scanned ? _t("检测 {scanned} 条 → {findings} 个问题", { scanned: l.scanned, findings: l.findings }) : "", metrics ? shMetricLayerSub(metrics) : "", hostGuard ? shHostLayerSub(hostGuard) : ""].filter(Boolean).join(" · ") || def?.goal || "";
    const main = l.failed ? _t("处理失败 {failed}", { failed: l.failed }) : waiting ? _t("待决定 {waiting}", { waiting }) : busy ? _t("处理中 {busy}", { busy })
      : hs === "alert" ? _t("主机异常") : hs === "watch" ? _t("警戒中")
      : ms === "alert" ? _t("指标越线") : ms === "watch" ? _t("关注中") : l.findings ? piMark("check", _t("全部处理完")) : piMark("check", _t("无异常"));
    const note = [l.fixed ? _t("修复 {fixed}", { fixed: l.fixed }) : "", l.noFix ? _t("不修 {noFix}", { noFix: l.noFix }) : "", busy && waiting ? _t("处理中 {busy}", { busy }) : ""].filter(Boolean).join(" · ");
    return h("div", { class: `sh2-ly ${tone}`, "data-sh-layer-row": l.id },
      h("span", { class: `sh2-dot ${tone}`, "aria-hidden": "true" }),
      h("span", { class: "sh2-ly-main" }, h("b", {}, l.name), h("small", {}, sub)),
      h("span", { class: `sh2-ly-res ${tone === "ok" ? "" : tone}`, "data-sh-layer-res": "" }, main, note ? h("small", {}, note) : null));
  }
  /** 一排六个小圆点（主机 / UI / 报错 / 版本 / 指标 / 数据）：灰 = 无异常，橙 = 待决定，红 = 失败 / 越线。 */
  function shLayerStrip(r, metrics, hostGuard) {
    return h("span", { class: "sh2-dots", role: "img", "aria-label": _t("六层结果：{v1}", { v1: (r.layers || []).map((l) => `${SH_LAYER_SHORT[l.id] || l.name}${shLayerTone(l, l.id === "metric" ? metrics : null, l.id === "host" ? hostGuard : null) === "ok" ? _t("无异常") : _t("有事")}`).join(_t("，")) }) }, (r.layers || []).map((l) => {
      const tone = shLayerTone(l, l.id === "metric" ? metrics : null, l.id === "host" ? hostGuard : null);
      return h("i", { class: tone === "ok" ? "" : tone, title: SH_LAYER_SHORT[l.id] || l.name, "data-sh-strip": l.id });
    }));
  }

  /** 一轮一行：整行是链接，点了直接进这一轮的体检详情，首页不再就地展开。 */
  function shRoundRow(r, i, opts = {}) {
    const open = shOpenCount(r);
    const busy = shBusyCount(r);
    const metrics = i === 0 ? opts.metrics || null : null;
    const hostGuard = i === 0 ? opts.hostGuard || null : null;
    const tags = [
      r.status === "running" ? h("span", { class: "sh2-tag acc" }, _t("跑着呢")) : null,
      r.status === "failed" ? h("span", { class: "sh2-tag bad" }, _t("这一轮失败")) : null,
      r.fixed ? h("span", { class: "sh2-tag ok" }, _t("修复 {fixed}", { fixed: r.fixed })) : null,
      r.noFix ? h("span", { class: "sh2-tag" }, _t("不修 {noFix}", { noFix: r.noFix })) : null,
      busy ? h("span", { class: "sh2-tag acc" }, _t("处理中 {busy}", { busy })) : null,
      open ? h("span", { class: "sh2-tag warn" }, _t("待决定 {open}", { open })) : null,
    ].filter(Boolean);
    return h("a", { class: "sh2-rd", href: `#/settings/selfheal/round-${r.runId}`, "data-sh-round": r.runId, "data-sh-round-status": r.status, "data-sh-round-link": r.runId },
      h("span", { class: "sh2-rd-l1" },
        h("b", { class: "sh2-rd-time" }, shClock(r.startedAt)),
        h("span", { class: "sh2-rd-dur" }, shDuration(r.durationMs)),
        tags.length ? h("span", { class: "sh2-tags" }, tags) : null,
        h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      h("span", { class: "sh2-rd-l2" },
        r.status === "failed" ? h("span", { class: "sh2-round-funnel" }, r.note || _t("这一轮失败，没有结论"))
          : h("span", { class: "sh2-round-funnel" }, _t("检测 "), h("b", {}, String(r.scanned)), _t(" 条 → 归并成 "), h("b", {}, String(r.findings)), _t(" 个问题"),
            r.nightlyRed ? [_t(" · 测试连红 "), h("b", {}, String(r.nightlyRed)), _t(" 个文件")] : null),
        shLayerStrip(r, metrics, hostGuard)));
  }

  /** 按北京时间的日期分组；每组带「N 轮 · 修复 · 待决定」小计。 */
  function shRoundDays(rounds) {
    const days = [];
    for (const [i, r] of rounds.entries()) {
      const day = shDay(r.startedAt);
      let g = days[days.length - 1];
      if (!g || g.day !== day) { g = { day, week: shWeek(r.startedAt), items: [] }; days.push(g); }
      g.items.push({ r, i });
    }
    return days;
  }

  /* ------------------------------ 体检记录：一天一行 ------------------------------ */
  /** 首页只放最近这几天，更早的进「全部记录」。 */
  const SH_HOME_DAYS = 5;
  const shRoundLegend = () => h("p", { class: "sh2-legend" }, h("span", {}, _t("圆点依次：主机 · UI · 报错 · 版本 · 指标 · 数据")), h("span", {}, _t("灰 无异常 · 橙 待决定 · 红 越线")));
  /** 这一轮所在的那天有没有别的轮次：有就返回那天（顶栏返回回到当天各轮），没有返回空串。 */
  function shRoundDayOf(runId) {
    const days = shRoundDays(shRounds());
    const g = days.find((x) => x.items.some(({ r }) => r.runId === runId));
    return g && g.items.length > 1 ? g.day : "";
  }
  /**
   * 一天一行：日期 · 星期 · 这一天修了几条 / 判了几条不修；第二行是「N 轮 · 检测 → 归并」。
   * 一天只有一轮直接进那一轮的报告，多轮进当天的轮次列表。待决定数不在这里出现（只在顶部卡和对应的层）。
   */
  function shDayRow(g, today) {
    const sum = (key) => g.items.reduce((n, x) => n + (x.r[key] || 0), 0);
    const fixed = sum("fixed"), noFix = sum("noFix");
    const busy = g.items.reduce((n, x) => n + shBusyCount(x.r), 0);
    const failed = g.items.filter((x) => x.r.status === "failed").length;
    const single = g.items.length === 1 ? g.items[0].r : null;
    // 每晚全部测试连红的文件数：一天里各轮看到的是同一批，取最大的那个
    const red = Math.max(0, ...g.items.map((x) => x.r.nightlyRed || 0));
    const tags = [
      g.items.some((x) => x.r.status === "running") ? h("span", { class: "sh2-tag acc" }, _t("跑着呢")) : null,
      failed ? h("span", { class: "sh2-tag bad" }, single ? _t("这一轮失败") : _t("{n} 轮失败", { n: failed })) : null,
      fixed ? h("span", { class: "sh2-tag ok" }, _t("修复 {n}", { n: fixed })) : null,
      noFix ? h("span", { class: "sh2-tag" }, _t("不修 {n}", { n: noFix })) : null,
      busy ? h("span", { class: "sh2-tag acc" }, _t("处理中 {n}", { n: busy })) : null,
    ].filter(Boolean);
    const href = single ? `#/settings/selfheal/round-${single.runId}` : `#/settings/selfheal/day-${g.day}`;
    return h("a", { class: "sh2-rd", href, "data-sh-day": g.day, "data-sh-day-rounds": String(g.items.length) },
      h("span", { class: "sh2-rd-l1" },
        h("b", { class: "sh2-rd-time" }, g.day === today ? _t("今天 {v1}", { v1: g.day }) : g.day),
        h("span", { class: "sh2-rd-dur" }, g.week),
        tags.length ? h("span", { class: "sh2-tags" }, tags) : null,
        shChev()),
      h("span", { class: "sh2-rd-l2" },
        single && single.status === "failed" ? h("span", { class: "sh2-round-funnel" }, single.note || _t("这一轮失败，没有结论"))
          : h("span", { class: "sh2-round-funnel" }, shFill(_t("{rounds} 轮 · 检测 {scanned} 条 → 归并成 {findings} 个问题"), {
            rounds: String(g.items.length), scanned: h("b", {}, String(sum("scanned"))), findings: h("b", {}, String(sum("findings"))) }),
            red ? shFill(_t(" · 测试连红 {n} 个文件"), { n: h("b", {}, String(red)) }) : null)));
  }
  /** 首页的体检记录：最近几天各一行。没有记录、没有跑，都说清原因，不显示 0 假象。 */
  function shRecordList(data) {
    const rounds = shRounds();
    // 跳过不产生轮次：单独一行说明「这一次为什么没有跑」（不发通知，但页面上要看得到）
    const skip = data.lastSkip && (!data.lastRunAt || String(data.lastSkip.at) > String(data.lastRunAt)) ? data.lastSkip : null;
    const skipLine = skip ? h("p", { class: "muted small settings-sh-skip", "data-self-heal-gate": "" }, _t("{v1} 这一次没有跑：{detail}", { v1: beijing(skip.at), detail: skip.detail })) : null;
    if (!rounds.length) {
      return h("section", { class: "settings-sh-list sh3-records", "data-self-heal-rounds": "" },
        h("div", { class: "sh2-sec" }, h("h2", {}, _t("体检记录"))), skipLine,
        h("div", { class: "settings-run-empty" }, data.running ? _t("体检正在跑，跑完这里会出现第一条记录。") : _t("还没有体检记录：点上面的「立即检查」跑一轮，或者等今晚 03:00 自动跑。")));
    }
    const today = shDay(new Date().toISOString());
    const days = shRoundDays(rounds);
    return h("section", { class: "settings-sh-list sh3-records", "data-self-heal-rounds": "" },
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("体检记录")), h("span", {}, _t("点一天看当天报告"))), skipLine,
      h("div", { class: "card sh2-rounds" },
        days.slice(0, SH_HOME_DAYS).map((g) => shDayRow(g, today)),
        days.length > SH_HOME_DAYS ? h("a", { class: "sh2-linkrow", href: "#/settings/selfheal/history", "data-sh-history-entry": "" }, h("span", {}, _t("更早的记录")), h("span", { "aria-hidden": "true" }, "›")) : null));
  }
  /** 二级「当天各轮」：一天跑了多轮时，从体检记录点进来先到这里，再点一轮看报告。 */
  function shDayPage(day) {
    const s = state();
    const data = s.shOverview;
    if (!data) return [s.shError ? h("div", { class: "settings-run-empty", role: "status" }, s.shError) : skeletonRows(4, _t("正在读取体检记录…"))];
    const g = shRoundDays(shRounds()).find((x) => x.day === day);
    if (!g) {
      return [h("section", { class: "card settings-card", "data-sh-day-empty": "" },
        h("div", { class: "settings-run-empty" }, _t("这一天没有体检记录（这里只保留最近 {n} 轮）。", { n: shRounds().length || 14 })),
        h("div", { class: "settings-run-actions" }, h("a", { class: "btn small", href: "#/settings/selfheal" }, _t("回自愈首页"))))];
    }
    return [h("section", { class: "settings-sh-list sh3-records", "data-sh-day-page": day },
      h("div", { class: "sh2-sec" }, h("h2", {}, `${g.day} ${g.week}`), h("span", {}, _t("{n} 轮 · 点一轮看报告", { n: g.items.length }))),
      shRoundLegend(),
      h("div", { class: "card sh2-rounds" }, g.items.map(({ r, i }) => shRoundRow(r, i, { metrics: data.metrics, hostGuard: data.hostGuard }))))];
  }
  /** 二级「全部记录」：接口给的最近几轮，全部按天列出。 */
  function shHistoryPage() {
    const s = state();
    const data = s.shOverview;
    if (!data) return [s.shError ? h("div", { class: "settings-run-empty", role: "status" }, s.shError) : skeletonRows(6, _t("正在读取体检记录…"))];
    const rounds = shRounds();
    const today = shDay(new Date().toISOString());
    const days = shRoundDays(rounds);
    return [h("section", { class: "settings-sh-list sh3-records", "data-sh-history": "" },
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("全部记录")), h("span", {}, _t("最近 {n} 轮 · 一天一行", { n: rounds.length }))),
      days.length
        ? h("div", { class: "card sh2-rounds" }, days.map((g) => shDayRow(g, today)))
        : h("div", { class: "settings-run-empty" }, _t("还没有体检记录。")))];
  }

  /* ------------------------------ 二级：这一轮 ------------------------------ */
  /*
   * 每轮体检报告：完整起止时间、按模块展开结论与对比图、真实决策和医生署名。
   * 首页摘要仍可速览；报告内通过吸顶导航定位，不再把依据藏在二次展开里。
   */
  function shRoundHero(d) {
    const r = d.round;
    const open = shOpenCount(r);
    const working = shBusyCount(r);
    const verdict = r.status === "running" ? _t("这一轮还在跑") : open ? _t("{open} 条等你决定", { open }) : working ? _t("{working} 条在处理", { working }) : r.fixed ? _t("{fixed} 条自己修好了", { fixed: r.fixed }) : _t("这一轮没有要你办的事");
    return h("section", { class: "card settings-sh-round-hero", "data-sh-round-hero": r.runId },
      h("p", { class: "settings-sh-eyebrow" },
        h("span", { class: "settings-sh-dot", "aria-hidden": "true" }),
        `${beijing(r.startedAt)} · ${RUN_TRIGGER[r.trigger] || _t("夜检")}${r.durationMs !== null ? ` · ${shDuration(r.durationMs)}` : ""}`),
      h("h2", { class: "settings-sh-verdict" }, verdict),
      h("p", { class: "settings-sh-round-tally" },
        h("span", {}, _t("检测 "), h("b", {}, String(r.scanned)), _t(" 条")),
        h("span", { class: r.fixed ? "ok" : "muted" }, _t("自己修好 "), h("b", {}, String(r.fixed)), _t(" 条")),
        r.noFix ? h("span", { class: "muted" }, _t("判定不修 "), h("b", {}, String(r.noFix)), _t(" 条")) : null),
      null);
  }

  /** 最新一条带链接的修复会话：让用户不用展开分析过程就能直达会话看改动或部署日志。 */
  function shLatestSession(f) {
    const tasks = f.tasks || [];
    for (let i = tasks.length - 1; i >= 0; i--) {
      if (tasks[i]?.type === "session" && tasks[i]?.href) return tasks[i];
    }
    return null;
  }

  /** 还在等你批方案的界面卡（一页一张）：没到「确认部署」那一步。 */
  const shUiPlanCard = (f) => f.source === "ui" && !f.deployReady && !f.deploying && ["awaiting-human", "evaluating", "failed"].includes(f.result);
  const SH_PRINCIPLE = { delete: _t("删除"), group: _t("分组"), hide: _t("隐藏"), minimal: _t("精简"), visual: _t("视觉"), interaction: _t("交互") };
  const SH_PRINCIPLE_KEY = { "删除": "delete", "分组": "group", "隐藏": "hide", "如无必要勿增实体": "minimal", "整体视觉风格": "visual", "交互规范": "interaction" };
  /** 界面卡上的问题清单：新卡直接带结构化清单；老卡只有一句根因，按「原则｜元素：问题（建议：…）」拆回来。 */
  function shUiIssues(f) {
    if (f.uiIssues?.length) return f.uiIssues;
    const out = [];
    for (const seg of String(f.plan?.rootCause || "").split("；")) {
      const m = /^(.+?)｜(.+?)：(.+?)（建议：(.*)）$/.exec(seg.trim());
      if (m && SH_PRINCIPLE_KEY[m[1]]) out.push({ principle: SH_PRINCIPLE_KEY[m[1]], element: m[2], problem: m[3], suggestion: m[4] });
    }
    return out;
  }
  /** 界面卡标题「设置 · 3 处界面问题」：页面名取自巡检标题，取不到就用原标题。 */
  function shUiTitle(f) {
    const m = /^界面巡检：(.+?)\s*\d+\s*处/.exec(f.title || "");
    const n = shUiIssues(f).length || Number(/(\d+)\s*处/.exec(f.title || "")?.[1] || 0);
    return m && n ? _t("{v1} · {n} 处界面问题", { v1: m[1], n }) : f.title;
  }
  /** 界面卡副标题：哪几晚巡检出来的（并过几晚就写「合并了…」）+ 这个页面的访问量。 */
  function shUiSubline(f) {
    const days = [...new Set([...shUiIssues(f).map((i) => shDay(i.foundAt || f.createdAt)), shDay(f.createdAt)].filter(Boolean))].sort();
    const when = days.length > 1 ? _t("合并了 {v1} {length} 晚巡检的结果", { v1: days.join(_t("、")), length: days.length }) : days.length ? _t("{v1} 巡检", { v1: days[0] }) : "";
    return [when, f.impact?.occurrences ? _t("近 14 天访问 {occurrences} 次", { occurrences: f.impact.occurrences }) : ""].filter(Boolean).join(" · ");
  }
  function shUiIssueList(f) {
    const issues = shUiIssues(f);
    if (!issues.length) return null;
    const dated = new Set(issues.map((i) => shDay(i.foundAt || f.createdAt))).size > 1;
    return h("ul", { class: "sh2-issues", "data-sh-ui-issues": "" }, issues.map((i) => h("li", {},
      h("span", { class: "ru2-pill" }, SH_PRINCIPLE[i.principle] || i.principle),
      h("span", {}, `${i.element}：${i.problem}`, dated ? h("small", {}, _t("{v1} 发现", { v1: shDay(i.foundAt || f.createdAt) })) : null))));
  }
  /** 同页更早的旧方案（已过期 / 已并入）：收在最新那张卡底部，默认收起。 */
  function shUiExpired(f) {
    const kids = (f.children || []).filter((k) => k.result === "no-fix").sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    if (!kids.length) return null;
    return h("details", { class: "sh2-fold", "data-sh-ui-expired": "" },
      h("summary", {}, h("span", {}, _t("另有 {length} 条旧方案已过期", { length: kids.length })), h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      h("p", { class: "sh2-fold-note" }, _t("页面之后又改过，这些方案的对比图对不上现在的页面，不需要你处理。")),
      h("ul", { class: "sh2-rows" }, kids.map((k) => h("li", {},
        h("span", {}, [shDay(k.createdAt), k.brief || k.title].filter(Boolean).join(" · ")),
        h("span", {}, /已并入/.test(k.resultReason || "") ? _t("已并入") : _t("已过期"))))));
  }
  /** 部署没成功时的说明框：原因、平台已经自动做过什么、下一步。 */
  function shDeployFailure(f) {
    const text = String(f.resultReason || "");
    const reason = (/没有成功上线[：:]\s*(.+?)(?:；已自动补救|$)/.exec(text)?.[1] || "").trim();
    return [
      [_t("原因"), reason || _t("部署没有完成，具体原因见部署日志")],
      f.deployRetries ? [_t("已补救"), _t("让修复会话改过 {deployRetries} 次并重新部署，仍没过", { deployRetries: f.deployRetries })] : null,
      [_t("下一步"), _t("先看部署日志；或点「重新部署」再试一次")],
    ].filter(Boolean);
  }
  /** 修好又出现：第几次复发、上次什么时候修的。 */
  const shRecurred = (f) => (f.recurrences || 0) > 0 && f.result !== "fixed";
  function shLastFixText(f) {
    const v = f.verify;
    if (!v?.since) return "";
    return _t("{v1} 上线{v2}", { v1: shDay(v.since), v2: v.recurredAt ? _t("，{v1} 再次出现", { v1: shDay(v.recurredAt) }) : _t("，之后再次出现") });
  }

  function shUiPreviewBlocked(f) {
    return f.source === "ui" && !f.deployReady && (f.uiPreview?.status !== "ready" || !f.uiPreview.comparisons?.length);
  }

  /**
   * 一条结论现在处在哪个状态（只有「待确认」「待确认部署」「处理失败」要你操作）：
   * 评估中 → 待确认 → 修复中 → 待确认部署 → 部署中 → 部署成功；分支：不修复、部署未上线、处理失败。
   */
  function shStateOf(f) {
    if (f.deploying) return [_t("部署中"), "acc"];
    if (f.deployReady) return /没有成功上线/.test(f.resultReason || "") ? [_t("部署未上线"), "bad"] : [_t("待确认部署"), "warn"];
    if (shUiPlanCard(f) && f.uiPreview?.status === "generating") return [_t("对比图补做中"), ""];
    if (shUiPlanCard(f) && f.result === "awaiting-human" && shUiPreviewBlocked(f)) return [_t("对比图待补"), "bad"];
    if (f.result === "awaiting-human") return [_t("待确认"), "warn"];
    if (f.result === "failed") return [_t("处理失败"), "bad"];
    if (f.result === "fixed") return [(f.tasks || []).some((t) => t.type === "commit") ? _t("部署成功") : _t("已修复"), "ok"];
    return SH_RESULT[f.result] || [f.result, ""];
  }
  const shStatePill = (f) => { const [label, tone] = shStateOf(f); return h("span", { class: `ru2-pill${tone ? ` ${tone}` : ""}`, "data-sh-state": label }, label); };

  /** 部署中的进度条：排队 → 过门禁 → 等空闲 → 上线（与部署守候进程的真实阶段对应），下面一句说明当前在干什么。 */
  function shDeploySteps(d) {
    if (!d) return null;
    const steps = d.steps || [];
    return h("div", { class: `sh2-deploy${d.failed ? " failed" : ""}`, "data-sh-deploy-progress": "" },
      h("div", { class: "sh2-steps", role: "list", "aria-label": _t("部署进度") }, steps.map((name, i) => h("div", { role: "listitem", class: `s${i < d.step ? " done" : i === d.step ? " cur" : ""}`, ...(i === d.step ? { "aria-current": "step" } : {}) },
        h("span", { class: "b", "aria-hidden": "true" }, i < d.step ? piMark("check") : ""), name))),
      h("p", { class: "sh2-sdesc", "data-sh-deploy-detail": "" }, d.detail || ""));
  }

  /** UI 自愈的前后对比：Before / After 左右并排（手机也不用横滑），一排小标签切「手机 · 浅色 / 夜间 / 桌面」，点图进放大页来回切。 */
  const shUiActual = (f) => !!(f.deployReady || f.deploying || f.uiAcceptance || (f.tasks || []).some((t) => t.type === "commit"));
  const shUiEvidence = (f) => shUiActual(f) ? f.uiAcceptance : f.uiPreview;
  const shUiEvidenceKind = (f) => shUiActual(f) ? "acceptance" : "preview";
  const shUiAcceptanceBlocked = (f) => f.source === "ui" && (f.uiAcceptance?.status !== "ready" || !f.uiAcceptance.comparisons?.length);
  function shUiViewer(f, index, pair, start) {
    const p = shUiEvidence(f);
    const src = (phase) => `/api/self-heal/findings/${encodeURIComponent(f.id)}/${shUiEvidenceKind(f)}/${index}/${phase}?attempt=${p.attempt}`;
    const caption = shPairLabel(pair, true);
    const trigger = document.activeElement;
    let phase = start;
    const img = h("img", { src: src(phase), alt: `${phase === "before" ? "Before" : "After"} ${caption}` });
    const title = h("b", {}, "");
    const tabs = {};
    const apply = (next) => {
      phase = next;
      img.src = src(next);
      img.alt = `${next === "before" ? "Before" : "After"} ${caption}`;
      title.textContent = next === "before" ? (shUiActual(f) ? _t("Before · 修复前") : _t("Before · 当前问题界面")) : (shUiActual(f) ? _t("After · 实际修复") : _t("After · 建议修正预览"));
      for (const [k, b] of Object.entries(tabs)) b.setAttribute("aria-pressed", String(k === next));
    };
    const tab = (k, label) => (tabs[k] = h("button", { type: "button", "aria-pressed": String(k === phase), "data-sh-viewer-tab": k, onclick: () => apply(k) }, label));
    const dialog = h("dialog", { class: "sh2-viewer", "aria-label": _t("对比图放大") },
      h("div", { class: "sh2-viewer-top" },
        h("div", { class: "sh2-viewer-cap" }, title, h("span", {}, caption)),
        h("form", { method: "dialog" }, h("button", { class: "sh2-viewer-x", "aria-label": _t("关闭大图") }, "✕"))),
      h("div", { class: "sh2-viewer-stage" }, img),
      h("p", { class: "sh2-viewer-hint" }, _t("点下面来回切换，对比同一位置的差别")),
      h("div", { class: "sh2-viewer-tabs", role: "group", "aria-label": _t("切换对比") }, tab("before", shUiActual(f) ? _t("修复前") : _t("当前")), tab("after", shUiActual(f) ? _t("实际修复") : _t("建议"))));
    apply(start);
    dialog.addEventListener("close", () => { dialog.remove(); trigger?.focus?.(); });
    document.body.append(dialog);
    dialog.showModal();
  }
  const shPairWide = (pair) => Number(String(pair.viewport || "").split("x")[0]) >= 800;
  function shPairLabel(pair, full) {
    const base = `${shPairWide(pair) ? _t("桌面") : _t("手机")} · ${pair.theme === "dark" ? _t("夜间") : _t("浅色")}`;
    return full ? `${base} · ${pair.route}${pair.state && pair.state !== "default" ? ` · ${pair.state}` : ""}` : base;
  }
  function shUiComparison(f, opts = {}) {
    if (f.source !== "ui") return null;
    const actual = shUiActual(f);
    // 修复执行中不再提供方案预览重试；结束后的证据只能读实际修复。
    if (!actual && ["fixing", "fixed", "no-fix"].includes(f.result) && !opts.expanded) return null;
    const canRetry = actual ? !!f.deployReady : !f.parentId && ["awaiting-human", "failed", "evaluating"].includes(f.result);
    const s = state();
    const p = shUiEvidence(f);
    const generating = p?.status === "generating";
    const retry = () => void shAct(`${shUiEvidenceKind(f)}:${f.id}`, () => api(`/api/self-heal/findings/${encodeURIComponent(f.id)}/${shUiEvidenceKind(f)}`, { method: "POST", body: "{}" }), actual ? _t("已请求补齐实际修复验收") : _t("已请求生成隔离预览"));
    const retryButton = () => canRetry ? h("button", { type: "button", class: "btn small", [actual ? "data-sh-acceptance-retry" : "data-sh-preview-retry"]: "", disabled: !!s.shBusy, onclick: retry }, actual ? _t("补齐验收截图") : _t("重新生成对比图")) : null;
    if (p?.status !== "ready") return h("div", { class: "sh2-pend", "data-sh-preview-status": generating ? "generating" : "pending", role: "status" },
      generating ? h("span", { class: "sh2-spin", "aria-hidden": "true" }) : null,
      h("b", {}, actual ? (generating ? _t("正在补齐验收截图") : _t("实际修复验收截图待补")) : (generating ? (p.autoRetries ? _t("正在自动补做对比图") : _t("正在生成对比图")) : _t("对比图没生成出来"))),
      h("p", {}, generating ? (actual ? _t("正在对照修复前版本与实际修复提交，完成后再确认部署。") : p.autoRetries ? _t("第一次没生成出来{v1}。补好后这张卡就能批准。", { v1: p.lastError ? `：${p.lastError}` : "" }) : _t("正在隔离预览中制作方案，完成后再审核。"))
        : !actual && p?.autoRetries && !/自动补/.test(p.error || "") ? _t("已自动补做 {autoRetries} 次仍失败{v2}", { autoRetries: p.autoRetries, v2: p.error ? `：${p.error}` : "" }) : p?.error || (actual ? _t("补齐本次修复的 Before / After，查看后再确认部署。") : _t("先补齐 Before / After，再决定是否修复。"))),
      generating ? null : retryButton(),
      p?.sessionId ? h("a", { class: "sh-link", href: `#/rt/${encodeURIComponent(p.sessionId)}` }, actual ? _t("查看验收会话 ›") : _t("查看预览会话 ›")) : null);
    const pairs = p.comparisons || [];
    // 标了「已就绪」但没有任何一组图：当没生成出来处理（批准置灰），不能把页面渲染挂掉
    if (!pairs.length) return h("div", { class: "sh2-pend", "data-sh-preview-status": "pending", role: "status" },
      h("b", {}, actual ? _t("实际修复验收截图待补") : _t("对比图没生成出来")), h("p", {}, actual ? _t("这次修复还没有 Before / After 验收截图。") : _t("这条方案还没有 Before / After 截图。")),
      retryButton());
    if (opts.expanded && pairs.length > 1 && !opts.singlePair) {
      return h("div", { class: "sh-report-comparisons" }, pairs.map((pair, i) => shUiComparison(f, { ...opts, singlePair: true, pairIndex: i })));
    }
    const index = Math.max(0, Math.min(s.shPair?.[f.id] ?? 0, pairs.length - 1));
    const pair = pairs[index];
    const wide = shPairWide(pair);
    const imageFailed = (event) => {
      const region = event.target.closest("[data-sh-comparison]");
      if (!region || region.querySelector("[data-sh-image-error]")) return;
      region.append(h("p", { class: "sh2-pend bad", "data-sh-image-error": "", role: "alert" }, h("b", {}, _t("对比图加载失败")), h("span", {}, _t("请刷新页面，或重新生成后再审核。"))));
      const card = region.closest("[data-sh-decision], [data-sh-finding]");
      const approve = card?.querySelector(actual ? "[data-sh-deploy]" : "[data-sh-approve]");
      if (approve) approve.disabled = true;
    };
    const figure = (phase) => {
      const label = phase === "before" ? (actual ? _t("Before · 修复前") : _t("Before · 当前")) : (actual ? _t("After · 实际修复") : _t("After · 建议"));
      const src = `/api/self-heal/findings/${encodeURIComponent(f.id)}/${shUiEvidenceKind(f)}/${index}/${phase}?attempt=${p.attempt}`;
      return h("figure", { class: `sh2-fig is-${phase}` },
        h("figcaption", {}, label),
        h("button", { type: "button", class: "sh2-fig-btn", "data-sh-fig": phase, "aria-label": _t("放大 {label} {v2}", { label, v2: shPairLabel(pair, true) }), onclick: () => shUiViewer(f, index, pair, phase) },
          h("img", { src, alt: `${label} ${shPairLabel(pair, true)}`, loading: "lazy", onerror: imageFailed }),
          h("span", { class: "sh2-zoom", "aria-hidden": "true" }, "⤢")));
    };
    return h("section", { class: "sh2-compare", "data-sh-comparison": f.id, "aria-label": actual ? _t("Before / After 实际修复对比") : _t("Before / After 方案对比") },
      !opts.expanded && pairs.length > 1 ? h("div", { class: "sh2-seg", role: "group", "aria-label": _t("对比场景") }, pairs.map((x, i) => h("button", { type: "button", "aria-pressed": String(i === index), "data-sh-pair": String(i),
        onclick: () => { const st = state(); st.shPair = { ...(st.shPair || {}), [f.id]: i }; renderMain(); } }, shPairLabel(x)))) : null,
      h("div", { class: `sh2-pair${wide ? " wide" : ""}`, "data-sh-pair-view": shPairLabel(pair) }, figure("before"), figure("after")),
      h("p", { class: "sh2-compare-note" }, actual ? _t("实际修复对比：{v1} → {v2}。", { v1: p.baseCommit?.slice(0, 7), v2: p.head?.slice(0, 7) }) : _t("After 是建议修正的预览，还没有生效。"), _t("点图放大，来回切换看差别。")),
      p.summary ? h("div", { class: "sh2-change", "data-sh-ui-change": "" }, h("b", {}, _t("这次改了什么")), h("p", {}, p.summary)) : null,
      // 低频：对比图已齐时，「重新生成」和演示数据说明收进「分析过程」（展开的报告页里照常显示）
      opts.expanded || opts.withTools ? [p.fixture ? h("p", { class: "muted small" }, _t("共用演示数据：{fixture}", { fixture: p.fixture })) : null, retryButton()] : null);
  }

  /** 一条决定：状态 + 影响 + 建议 + 就地动作 + 修复会话直达；过程（分析 / 执行历史 / 任务）点开才看。 */
  function shDecisionCard(f, opts = {}) {
    const s = state();
    const open = !!opts.expanded || !!s.shOpen?.[`a:${f.id}`];
    const kids = f.children || [];
    const busy = (k) => s.shBusy === `${k}:${f.id}`;
    const advice = (f.plan?.proposal || []).length ? _t("建议：{v1}", { v1: f.plan.proposal.join(_t("；")) }) : f.conclusion || f.resultReason || "";
    const statusReason = f.resultReason && f.resultReason !== advice && f.resultReason !== "等你决定" ? f.resultReason : "";
    const deployFailed = !!(f.deployReady && /没有成功上线/.test(f.resultReason || ""));
    const sessionTask = shLatestSession(f);
    const failure = s.shErrorFor === f.id ? s.shMessage : "";
    const commit = [...(f.tasks || [])].reverse().find((t) => t.type === "commit");
    const stateTone = deployFailed || f.result === "failed" ? "bad" : f.deployReady ? "warn" : f.deploying ? "acc" : f.result === "fixed" ? "ok" : "";
    const roi = shRoiText(f);
    const pending = f.result === "awaiting-human" || f.result === "failed" || (f.result === "evaluating" && f.uiPreview?.status === "generating");
    const working = (f.result === "fixing" || (f.result === "evaluating" && !pending));
    // 界面方案卡（一页一张）：标题写页面和问题数，问题逐条列出；同页过期的旧方案收在卡片底部
    const uiPlan = shUiPlanCard(f);
    const recurred = shRecurred(f);
    const nightly = String(f.key || "").startsWith("nightly-test|");
    const impactText = uiPlan ? shUiSubline(f) : nightly && f.impact?.occurrences ? _t("每晚全部测试 · 连红 {occurrences} 晚", { occurrences: f.impact.occurrences }) : shImpactText(f);
    return h("article", { class: `card sh2-decide${open ? " open" : ""}${!opts.expanded && s.shPendingFlash === f.id ? " is-flash" : ""}`, "data-sh-decision": f.id, "data-sh-result": f.result, ...(opts.expanded ? { "data-sh-report-finding": f.id, tabindex: "-1" } : {}) },
      h("div", { class: "sh2-decide-tags" },
        shPill(f.boardName || f.board, ""),
        f.source === "ui" ? shPill(_t("UI 自愈"), "acc") : null,
        shStatePill(f),
        recurred ? h("span", { class: "ru2-pill bad", "data-sh-recurred": "" }, _t("复发 · 第 {v1} 次", { v1: f.recurrences + 1 })) : null,
        kids.length && !uiPlan ? shPill(_t("同类 {length} 条已并入", { length: kids.length }), "") : null),
      h("h3", { class: "sh2-decide-title" }, uiPlan ? shUiTitle(f) : f.title),
      impactText ? h("p", { class: "sh2-decide-impact", "data-sh-impact": "" }, impactText) : null,
      // 部署没成功的原因写进下面的说明框；界面方案的对比图状态在对比区就地说明——同一句话不放两处
      statusReason && !deployFailed && !(f.deployReady && /^修复已提交，等你确认部署$/.test(statusReason)) && !(recurred && !f.deployReady && !f.deploying) && !(uiPlan && f.result !== "failed") ? h("p", { class: `sh2-decide-status ${stateTone}`, "data-sh-status": "" }, statusReason) : null,
      uiPlan ? shUiIssueList(f) : null,
      recurred && !f.deploying && !f.deployReady ? h("div", { class: "sh2-box", "data-sh-recur-box": "" },
        shLastFixText(f) ? h("div", {}, h("span", {}, _t("上次修复")), h("span", {}, shLastFixText(f))) : null,
        (f.plan?.proposal || []).length ? h("div", {}, h("span", {}, _t("建议")), h("span", {}, f.plan.proposal.join(_t("；")))) : null) : null,
      advice && !f.deploying && !f.deployReady && !recurred && !(uiPlan && shUiIssues(f).length) ? h("p", { class: "sh2-decide-advice" }, advice) : null,
      roi && f.result === "awaiting-human" && !f.deployReady ? h("p", { class: "sh2-decide-impact", "data-sh-roi": "" }, roi) : null,
      f.deployReady ? h("div", { class: "sh2-box", "data-sh-deploy-box": "" },
        deployFailed ? shDeployFailure(f).map(([k, v]) => h("div", { "data-sh-deploy-row": k }, h("span", {}, k), h("span", {}, v))) : [
          commit ? h("div", {}, h("span", {}, _t("改动")), h("span", {}, commit.label)) : null,
          h("div", {}, h("span", {}, _t("部署")), h("span", {}, _t("确认后在平台空闲时过门禁（类型检查 + 测试）再上线")))]) : null,
      f.deploying ? shDeploySteps(f.deploy || { step: 0, steps: [_t("排队"), _t("过门禁"), _t("等空闲"), _t("上线")], detail: _t("已让修复会话去部署。") }) : null,
      opts.expanded && f.uiContext?.route ? h("code", { class: "sh-report-route" }, f.uiContext.route) : null,
      opts.expanded && f.plan ? h("dl", { class: "sh-report-plan" },
        [[_t("原因分析"), f.plan.rootCause], [_t("影响范围"), f.plan.impact], [_t("预期收益"), f.plan.benefit], [_t("投入与风险"), [f.plan.cost, f.plan.risk].filter(Boolean).join(" · ")], [_t("验收要求"), (f.plan.acceptance || []).join(_t("；"))]].filter(([, v]) => v).map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, v)))) : null,
      shUiComparison(f, { ...opts, withTools: open }),
      opts.expanded && f.doctors?.length ? h("div", { class: "sh-report-signatures" }, f.doctors.filter((d) => ["analysis", "triage", "routing", "review"].includes(d.stage)).map((d) => shDoctorCard(d, true))) : null,
      f.deploying ? null : working ? h("div", { class: "sh2-decide-actions" },
        h("button", { type: "button", class: "btn primary", "data-sh-working": "", disabled: true, "aria-busy": "true" }, f.result === "fixing" ? _t("修复中…") : _t("评估中…"))) : f.deployReady || pending ? h("div", { class: "sh2-decide-actions" },
        f.deployReady ? h("button", { type: "button", class: "btn primary", "data-sh-deploy": "", disabled: !!s.shBusy || shUiAcceptanceBlocked(f), "aria-busy": String(busy("deploy")), onclick: () => void shAct(`deploy:${f.id}`, () => api(`/api/self-heal/findings/${encodeURIComponent(f.id)}/deploy`, { method: "POST", body: "{}" }), _t("已让修复会话部署，过门禁后上线")) }, busy("deploy") ? _t("部署中…") : deployFailed ? _t("重新部署") : _t("确认部署")) : null,
        f.deployReady ? h("button", { type: "button", class: "btn", "data-sh-reject": "", disabled: !!s.shBusy, onclick: () => shDecide(f, "reject") }, _t("不上线")) : null,
        f.deployReady ? null : h("button", { type: "button", class: "btn primary", "data-sh-approve": "", disabled: !!s.shBusy || shUiPreviewBlocked(f), "aria-busy": String(busy("approve")), onclick: () => shDecide(f, "approve") }, busy("approve") ? _t("启动中…") : f.result === "failed" ? _t("重试修复") : _t("批准修复")),
        f.deployReady ? null : h("button", { type: "button", class: "btn", "data-sh-reject": "", "aria-expanded": f.source === "ui" ? String(s.shReject?.id === f.id) : null, disabled: !!s.shBusy, onclick: () => f.source === "ui" ? shRejectToggle(f) : shDecide(f, "reject") }, _t("不修复")),
        f.deployReady ? null : h("button", { type: "button", class: "sh2-textbtn", "data-sh-ignore-finding": "", disabled: !!s.shBusy, onclick: () => shIgnoreFinding(f) }, _t("以后忽略这类"))) : null,
      f.source === "ui" && pending && !f.deployReady ? shRejectPanel(f) : null,
      uiPlan ? shUiExpired(f) : null,
      h("div", { class: "sh2-decide-links" },
        sessionTask ? h("a", { class: "sh2-textbtn", href: sessionTask.href, "data-sh-session-link": "" }, f.deploying || f.deployReady ? (deployFailed ? _t("查看部署日志 ›") : _t("查看修复会话 ›")) : _t("查看修复会话 ›")) : null,
        f.deploying && sessionTask ? h("a", { class: "sh2-textbtn muted", href: sessionTask.href }, _t("查看部署日志 ›")) : null,
        opts.expanded ? null : h("button", { type: "button", class: "sh2-textbtn muted", "data-sh-analysis-btn": "", "aria-expanded": String(open), onclick: () => shToggle(`a:${f.id}`) }, open ? _t("收起分析过程") : _t("分析过程 ›"))),
      open ? h("div", { class: "sh-decide-proc", "data-sh-analysis": "" },
        (f.analysis || []).length ? h("ol", { class: "sh-analysis" }, f.analysis.map((line) => h("li", {}, line))) : null,
        kids.length ? h("p", { class: "muted small" }, _t("已并入的同类：{v1}", { v1: kids.map((k) => k.title).join(_t("；")) })) : null,
        h("h4", {}, _t("执行历史")),
        h("ul", { class: "sh-history" }, (f.history || []).length ? f.history.map((x) => h("li", {}, h("time", {}, beijing(x.at)), " ", (SH_RESULT[x.result] || [x.result])[0], " — ", x.reason)) : [h("li", { class: "muted" }, _t("还没有执行记录"))]),
        (f.tasks || []).length ? h("h4", {}, _t("关联任务")) : null,
        (f.tasks || []).length ? h("ul", { class: "sh-task-links" }, f.tasks.map((t) => h("li", {},
          h("span", { class: "sh-task-type" }, SH_TASK[t.type] || t.type), " ",
          t.href ? h("a", { href: t.href }, t.label) : t.label))) : null) : null,
      failure ? h("p", { class: "settings-run-note small", role: "alert", "data-sh-error": "" }, failure) : null);
  }

  function shDecisionBlock(items, opts = {}) {
    return h("section", { class: "sh2-decisions", "data-sh-decisions": "" },
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("等你决定")), opts.onBatch
        ? h("span", { class: "sh2-sec-right" }, h("b", { class: "warn" }, _t("{length} 条", { length: items.length })), h("button", { type: "button", class: "btn small sh2-sec-act", "data-sh-batch-enter": "", onclick: opts.onBatch }, _t("批量处理")))
        : h("span", {}, h("b", { class: "warn" }, _t("{length} 条", { length: items.length })))),
      opts.subtitle ? h("p", { class: "sh2-lead" }, opts.subtitle) : null,
      h("div", { class: "sh-decisions" }, items.map(shDecisionCard)));
  }
  /** 首页头条副标题与「等你决定」页开头共用的一句分类：只写有的那几类。 */
  const shGroupsText = (g) => [g.deploy ? _t("{deploy} 件确认部署", { deploy: g.deploy }) : "", g.fix ? _t("{fix} 件批准修复", { fix: g.fix }) : "", g.uiPages ? _t("{uiPages} 个页面的界面方案", { uiPages: g.uiPages }) : ""].filter(Boolean).join(" · ");
  /** 「等你决定」页的一组（确认部署 / 批准修复 / 界面方案）：没有就不出这一组。 */
  function shDecisionGroup(id, title, count, items, lead) {
    if (!items.length) return null;
    return h("section", { class: "sh2-decisions sh2-dgroup", "data-sh-group": id },
      h("div", { class: "sh2-sec" }, h("h2", {}, title), h("span", {}, count)),
      lead || null,
      h("div", { class: "sh-decisions" }, items.map((f) => shDecisionCard(f))));
  }
  /** 处理中（修复会话在跑 / 在部署 / 评估中）：不要你操作，但让人看得见它走到了哪一步。 */
  function shProgressBlock(items) {
    if (!items.length) return null;
    return h("section", { class: "sh2-decisions sh2-dgroup", "data-sh-inprogress": "" },
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("处理中")), h("span", {}, _t("{length} 件 · 不需要你操作", { length: items.length }))),
      h("div", { class: "sh-decisions" }, items.map((f) => shDecisionCard(f))));
  }
  /** 已上线、观察中：修复上线后观察 7 天，没再出现才算已验证；不要你操作，默认收起。 */
  /** 排到明天的（预算 / 名额用完、评审模型暂时不可用）：不要你操作，平台明天自动接着处理。 */
  function shQueuedBlock(items) {
    if (!items.length) return null;
    return h("details", { class: "card sh2-fold sh2-observe", "data-sh-queued": "" },
      h("summary", {}, h("span", {}, h("b", {}, _t("排到明天自动处理")), _t(" {length} 件", { length: items.length })), h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      h("ul", { class: "sh2-rows" }, items.map((q) => h("li", { "data-sh-queued-item": q.id },
        h("span", {}, q.title, h("small", {}, q.reason)),
        h("span", {}, q.boardName)))));
  }
  function shObservingBlock(items) {
    if (!items.length) return null;
    return h("details", { class: "card sh2-fold sh2-observe", "data-sh-observing": "" },
      h("summary", {}, h("span", {}, h("b", {}, _t("已上线，观察中")), _t(" {length} 件", { length: items.length })), h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      h("ul", { class: "sh2-rows" }, items.map((o) => h("li", { "data-sh-observing-item": o.id },
        h("span", {}, o.title, h("small", {}, _t("{v1} 上线 · 观察到 {v2}", { v1: shDay(o.since), v2: shDay(o.until) }))),
        h("span", {}, o.recurrences ? _t("曾复发 {recurrences} 次", { recurrences: o.recurrences }) : _t("暂未再出现"))))));
  }

  /* ---- 批量确认 / 取消：卡片收成一行一条，勾选后在底部一次提交 ---- */
  // 「规范该调整」会对全站放行，只能逐条选，不放进批量
  const SH_BATCH_REASONS = SH_REJECT_REASONS.filter(([value]) => value !== "rule-change");
  const shBatch = () => { const s = state(); return s.shBatch || (s.shBatch = { on: false, filter: "all", picked: {}, reason: "", open: {} }); };
  /** 待修复和待部署都支持批量决定。 */
  const shBatchable = (f) => (f.result === "awaiting-human" || f.result === "failed");
  const shWaitDays = (f) => Math.max(0, Math.floor((Date.now() - Date.parse(f.waitingSince || f.createdAt)) / 864e5));
  /** 重绘后把焦点还给刚操作的控件，键盘连续勾选不用每次重新找位置。 */
  const shBatchRepaint = (selector) => { renderMain(); if (selector) document.querySelector(selector)?.focus({ preventScroll: true }); };
  async function shBatchReject(ids, decision = "reject") {
    const s = state(), b = shBatch();
    if (s.shBusy || !ids.length) return;
    s.shBusy = "batch"; s.shMessage = ""; s.shErrorFor = ""; renderMain();
    try {
      const r = await api("/api/self-heal/findings/decisions", { method: "POST", body: JSON.stringify({ decision, ids, ...(b.reason ? { reason: b.reason } : {}) }) });
      const done = (r.done || []).length, failed = r.failed || [];
      if (done) announce(decision === "approve" ? _t("已确认 {done} 条", { done }) : _t("已取消 {done} 条", { done }));
      if (failed.length) s.shMessage = _t("{length} 条没有记上：{v2}{v3}", { length: failed.length, v2: failed.slice(0, 3).map((x) => `「${x.title || x.id}」${x.error}`).join(_t("；")), v3: failed.length > 3 ? _t(" 等") : "" });
      b.picked = Object.fromEntries(failed.map((x) => [x.id, true])); b.reason = ""; b.open = {};
    } catch (error) { s.shMessage = error?.message || _t("操作失败，请重试"); }
    s.shBusy = "";
    await refreshSelfHeal();
  }
  function shBatchPage(d, candidates) {
    const s = state(), b = shBatch();
    const stale = d.staleDays || 7;
    const filters = [["all", _t("全部"), () => true], ["ui", _t("界面"), (f) => f.source === "ui"], ["old", _t("超过 {stale} 天", { stale }), (f) => shWaitDays(f) >= stale]];
    const active = filters.find(([key]) => key === b.filter) || filters[0];
    const shown = candidates.filter(active[2]);
    const known = new Set(candidates.map((f) => f.id));
    for (const id of Object.keys(b.picked)) if (!known.has(id)) delete b.picked[id]; // 已经处理掉的不再算已选
    const picked = candidates.filter((f) => b.picked[f.id]);
    const allShown = shown.length > 0 && shown.every((f) => b.picked[f.id]);
    const busy = s.shBusy === "batch";
    const row = (f) => {
      const open = !!b.open[f.id];
      const days = shWaitDays(f), times = f.impact?.occurrences;
      const meta = [f.boardName || f.board, f.deployReady ? _t("待部署") : _t("待修复"), days ? _t("等了 {days} 天", { days }) : _t("今天新增"), times ? _t("出现 {times} 次", { times }) : ""].filter(Boolean).join(" · ");
      return [
        h("div", { class: "settings-row sh2-batch-row", "data-sh-batch-row": f.id },
          h("label", { class: "sh2-batch-pick" },
            h("input", { type: "checkbox", checked: !!b.picked[f.id], disabled: busy, "data-sh-batch-check": f.id,
              onchange: (ev) => { if (ev.target.checked) b.picked[f.id] = true; else delete b.picked[f.id]; shBatchRepaint(`[data-sh-batch-check="${f.id}"]`); } }),
            h("span", { class: "settings-row-text" }, h("b", {}, f.title), h("p", {}, meta))),
          h("button", { type: "button", class: "sh2-batch-open", "data-sh-batch-open": f.id, "aria-expanded": String(open), "aria-label": _t("{v1}完整结论：{title}", { v1: open ? _t("收起") : _t("展开看"), title: f.title }),
            onclick: () => { b.open[f.id] = !open; shBatchRepaint(`[data-sh-batch-open="${f.id}"]`); } }, "›")),
        open ? h("div", { class: "sh2-batch-detail", "data-sh-batch-detail": f.id }, shDecisionCard(f)) : null,
      ];
    };
    return h("section", { class: "sh2-decisions sh2-batch", "data-sh-batch": "" },
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("批量处理")),
        h("span", { class: "sh2-sec-right" }, h("button", { type: "button", class: "btn small sh2-sec-act", "data-sh-batch-done": "", disabled: busy, onclick: () => { s.shBatch = null; renderMain(); } }, _t("完成")))),
      h("div", { class: "rt-chips sh2-batch-filter", role: "group", "aria-label": _t("筛选等你决定的结论") }, filters.map(([key, label, test]) =>
        h("button", { type: "button", class: "filter-chip", "data-sh-batch-filter": key, "aria-pressed": String(key === active[0]),
          onclick: () => { if (b.filter === key) return; b.filter = key; shBatchRepaint(`[data-sh-batch-filter="${key}"]`); } }, `${label} ${candidates.filter(test).length}`))),
      h("div", { class: "sh2-batch-meta" },
        h("span", { role: "status", "data-sh-batch-count": "" }, _t("已选 "), h("b", {}, String(picked.length)), _t(" 条")),
        shown.length ? h("button", { type: "button", class: "sh2-textbtn", "data-sh-batch-all": "", disabled: busy,
          onclick: () => { for (const f of shown) { if (allShown) delete b.picked[f.id]; else b.picked[f.id] = true; } shBatchRepaint("[data-sh-batch-all]"); } }, allShown ? _t("取消全选") : _t("全选这 {length} 条", { length: shown.length })) : null),
      shown.length
        ? h("div", { class: "card settings-rows sh2-batch-list", "data-sh-batch-list": "" }, shown.flatMap(row).filter(Boolean))
        : h("p", { class: "empty", "data-sh-batch-empty": "" }, _t("这个筛选下没有等你决定的结论。")),
      h("div", { class: "ru2-bar sh2-batch-bar", "data-sh-batch-bar": "" },
        h("p", { class: "sh2-reject-lead" }, _t("为什么可以不修？（可跳过，这一批共用一个原因）")),
        h("div", { class: "sh2-reasons", role: "group", "aria-label": _t("不修复的原因") }, SH_BATCH_REASONS.map(([value, label]) =>
          h("button", { type: "button", class: "sh2-reason", "data-sh-batch-reason": value, "aria-pressed": String(b.reason === value), disabled: busy,
            onclick: () => { b.reason = b.reason === value ? "" : value; shBatchRepaint(`[data-sh-batch-reason="${value}"]`); } }, label))),
        h("div", { class: "ru2-bar-btns" },
          h("button", { type: "button", class: "btn primary", "data-sh-batch-approve": "", disabled: busy || !picked.length, onclick: () => void shBatchReject(picked.map((f) => f.id), "approve") }, _t("批量确认")),
          h("button", { type: "button", class: "btn ghost", "data-sh-batch-submit": "", disabled: busy || !picked.length, "aria-busy": String(busy),
            onclick: () => void shBatchReject(picked.map((f) => f.id)) }, busy ? _t("正在记录…") : _t("批量取消 {length} 条", { length: picked.length })),
          h("button", { type: "button", class: "btn ghost", "data-sh-batch-clear": "", disabled: busy || !picked.length,
            onclick: () => { b.picked = {}; shBatchRepaint("[data-sh-batch-all]"); } }, _t("取消选择")))));
  }

  /** 二级「等你决定」汇总页：所有板块待处理的结论放一页里处理，不用挨个进板块找。 */
  function shPendingPage() {
    const s = state();
    const d = s.shPending;
    if (!d) return [s.shPendingError ? h("div", { class: "settings-run-empty", role: "status" }, s.shPendingError) : skeletonRows(4, _t("正在读取等你决定的结论…"))];
    const items = d.findings || [];
    const progress = d.inProgress || [];
    if (!items.length) {
      return [
        s.shMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.shMessage) : null,
        h("section", { class: "card settings-card", "data-sh-pending-empty": "" },
          h("div", { class: "settings-run-empty" }, _t("现在没有等你决定的结论。")),
          h("div", { class: "settings-run-actions" }, h("a", { class: "btn small", href: "#/settings/selfheal" }, _t("回自愈首页")))),
        shProgressBlock(progress),
        shQueuedBlock(d.queued || []),
        shObservingBlock(d.observing || []),
      ].filter(Boolean);
    }
    const candidates = items.filter(shBatchable);
    const batch = shBatch();
    if (batch.on && !candidates.length) batch.on = false; // 这一批处理完了：回到卡片视图
    if (batch.on) {
      return [
        s.shMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.shMessage) : null,
        shBatchPage(d, candidates),
      ].filter(Boolean);
    }
    // 按「你要做的动作」分三组：确认部署 / 批准修复 / 界面方案（一个页面一张卡）；组内沿用接口给的顺序（影响与 ROI 从高到低）
    const deploy = items.filter((f) => f.deployReady);
    const ui = items.filter((f) => f.source === "ui" && !f.deployReady);
    const fix = items.filter((f) => !f.deployReady && f.source !== "ui");
    const pages = new Set(ui.map((f) => f.uiContext?.route || f.id)).size;
    const pause = d.uiPause;
    // 从首页点某一类的数字进来：数据到了就滚到那一组（只滚一次）
    if (s.shPendingFocus) {
      const target = s.shPendingFocus;
      s.shPendingFocus = "";
      requestAnimationFrame(() => document.querySelector(`[data-sh-group="${target}"]`)?.scrollIntoView({ block: "start", behavior: "instant" }));
    }
    // 从日报某一条点进来（?focus=<结论编号>）：数据到了滚到那张卡、短暂高亮；每次进来只定位一次
    if (s.shPendingTarget && s.shPendingPositioned !== s.shPendingTarget) {
      const id = s.shPendingTarget;
      s.shPendingPositioned = id;
      // 高亮记在状态里：数据刷新整页重画时卡片照样带着，不会一闪就没
      if (items.some((f) => f.id === id)) {
        s.shPendingFlash = id;
        setTimeout(() => {
          if (s.shPendingFlash !== id) return;
          s.shPendingFlash = "";
          document.querySelectorAll(".sh2-decide.is-flash").forEach((el) => el.classList.remove("is-flash"));
        }, 1600);
      }
      requestAnimationFrame(() => [...document.querySelectorAll("[data-sh-decisions] [data-sh-decision]")].find((el) => el.dataset.shDecision === id)?.scrollIntoView({ block: "start", behavior: "instant" }));
    }
    const leadSum = h("p", { class: "sh2-lead sh2-lead-sum", "data-sh-pending-sum": "" }, _t("共 "), h("b", {}, _t("{v1} 件事", { v1: deploy.length + fix.length + pages })), `${_t("：")}${shGroupsText({ deploy: deploy.length, fix: fix.length, uiPages: pages })}`);
    return [
      s.shMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.shMessage) : null,
      // 只有一条可批量结论时逐条点就够了，不放批量入口
      candidates.length > 1
        ? h("div", { class: "sh2-lead-bar" },
          leadSum,
          h("button", { type: "button", class: "btn small sh2-sec-act", "data-sh-batch-enter": "", onclick: () => { batch.on = true; shBatchRepaint("[data-sh-batch-done]"); } }, _t("批量处理")))
        : leadSum,
      h("div", { "data-sh-decisions": "" },
        shDecisionGroup("deploy", _t("确认部署"), _t("{length} 件", { length: deploy.length }), deploy),
        shDecisionGroup("fix", _t("批准修复"), _t("{length} 件", { length: fix.length }), fix),
        shDecisionGroup("ui", _t("界面方案"), _t("{pages} 个页面", { pages }), ui,
          pause?.paused ? h("p", { class: "sh2-strip", role: "status", "data-sh-ui-pause": "" }, _t("已有 {pages} 个页面待看，暂停出新的界面方案；看到 {limit} 个以内自动恢复。", { pages: pause.pages, limit: pause.limit })) : null)),
      shProgressBlock(progress),
      shQueuedBlock(d.queued || []),
      shObservingBlock(d.observing || []),
    ].filter(Boolean);
  }

  const SH_DOCTOR_RUNTIME = { pi: "Pi", codex: "Codex", "claude-code": "Claude Code", antigravity: "Antigravity", qodercn: "Qoder", "model-port": _t("模型服务"), rules: _t("规则引擎"), unknown: _t("Runtime 未留存") };
  function shReportHref(ref) {
    return ref && /^[a-z0-9]+$/.test(ref.runId) ? `#/settings/selfheal/round-${ref.runId}${ref.focus ? `?focus=${encodeURIComponent(ref.focus)}` : ""}` : null;
  }
  function shReportTime(at) {
    const date = new Date(at);
    return at && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(date) : _t("未留存");
  }
  function shDoctorCard(d, compact = false) {
    const runtime = SH_DOCTOR_RUNTIME[d.runtime] || d.runtime || _t("Runtime 未留存");
    const statuses = { ok: _t("已完成"), failed: _t("调用失败"), running: _t("进行中"), "not-started": _t("未启动"), unknown: _t("记录未留存") };
    return h("article", { class: `sh-doctor${compact ? " compact" : ""}`, "data-sh-doctor": d.stage },
      h("span", { class: "sh-doctor-avatar", "aria-hidden": "true" }, typeof rtAvatar === "function" && ["pi", "codex", "claude-code", "antigravity", "qodercn"].includes(d.runtime) ? rtAvatar(d.runtime, d.model || d.requestedModel || "", "sm") : d.runtime === "rules" ? "⚙" : runtime.slice(0, 1).toUpperCase()),
      h("div", { class: "sh-doctor-identity" },
        h("div", { class: "sh-doctor-heading" }, h("b", { class: "sh-doctor-name" }, d.name), h("span", { class: "sh-doctor-runtime" }, runtime)),
        h("div", { class: "sh-doctor-model" }, d.runtime === "rules" ? _t("未调用模型") : d.model || _t("实际模型未留存"), d.effort ? h("span", { class: "sh-doctor-effort" }, d.effort) : null),
        !d.model && d.requestedModel ? h("small", {}, _t("请求模型：{requestedModel}；实际模型未回传", { requestedModel: d.requestedModel })) : null,
        !compact ? [h("small", {}, [d.startedAt ? shReportTime(d.startedAt) : "", d.finishedAt ? _t("至 {v1}", { v1: shReportTime(d.finishedAt) }) : "", statuses[d.status] || _t("状态未留存")].filter(Boolean).join(" · ")),
          d.detail ? h("p", {}, d.detail) : null,
          d.sessionId ? h("a", { class: "sh-doctor-session", href: `#/rt/${encodeURIComponent(d.sessionId)}` }, _t("查看医生会话 ›")) : null] : null));
  }
  function shReportDoctors(d, findings) {
    const recorded = [...(d.doctors || []), ...findings.flatMap((f) => f.doctors || [])];
    const seen = new Set();
    const doctors = recorded.filter((x) => { const key = JSON.stringify([x.stage, x.name, x.runtime, x.model, x.startedAt, x.sessionId]); if (seen.has(key)) return false; seen.add(key); return true; });
    const stageNames = { analysis: _t("分析医生"), triage: _t("分诊医生"), benefit: _t("收益分析医生"), routing: _t("改动分流医生"), review: _t("风险评审医生"), preview: _t("界面预览医生"), execution: _t("修复执行医生"), acceptance: _t("修复验收医生") };
    for (const [stage, name] of Object.entries(stageNames)) if (!doctors.some((x) => x.stage === stage)) {
      const tasks = findings.flatMap((f) => f.tasks || []);
      const task = tasks.find((t) => stage === "execution" ? t.type === "session" : stage === "preview" ? t.type === "evaluation" && /预览/.test(t.label) : stage === "acceptance" ? t.type === "evaluation" && /验收/.test(t.label) : false);
      doctors.push({ stage, name, runtime: "unknown", status: "unknown", ...(task?.ref ? { sessionId: task.ref } : {}), detail: task ? _t("历史会话未留存医生模型身份。") : _t("本轮没有该环节的调用记录，不能据此推定使用了哪个模型。") });
    }
    return h("section", { class: "card sh-report-section", "data-sh-report-section": "doctors" },
      h("h2", {}, _t("本次体检医生")), h("p", { class: "sh-report-note" }, _t("与本轮结论关联的医生记录（含沿用结论的原始分析与后续执行）。历史缺失不按当前默认配置补写。")),
      h("div", { class: "sh-doctor-list" }, doctors.map((x) => shDoctorCard(x))));
  }
  let shNavQueued = false;
  function shSyncReportNav() {
    shNavQueued = false;
    const root = document.querySelector("[data-sh-report]");
    if (!root) return;
    const nav = root.querySelector("[data-sh-report-nav]");
    if (!nav) return;
    const top = nav.getBoundingClientRect().bottom + 28;
    let active = "overview";
    root.querySelectorAll("[data-sh-report-section]").forEach((el) => { if (el.getBoundingClientRect().top <= top) active = el.getAttribute("data-sh-report-section"); });
    nav.querySelectorAll("button").forEach((b) => b.setAttribute("aria-current", String(b.dataset.shJump === active)));
  }
  document.addEventListener("scroll", () => { if (!shNavQueued && shRoundRoute()) { shNavQueued = true; requestAnimationFrame(shSyncReportNav); } }, true);
  function shReportJump(target) {
    const root = document.querySelector("[data-sh-report]");
    const el = [...(root?.querySelectorAll("[data-sh-report-section], [data-sh-report-finding], [data-sh-report-page]") || [])].find((el) => el.dataset.shReportSection === target || `finding:${el.dataset.shReportFinding}` === target || `ui:${el.dataset.shReportPage}` === target);
    if (!el) return false;
    const far = Math.abs(el.getBoundingClientRect().top - (root.querySelector("[data-sh-report-nav]")?.getBoundingClientRect().bottom || 0)) > window.innerHeight;
    el.scrollIntoView({ block: "start", behavior: far || matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    el.focus?.({ preventScroll: true });
    return true;
  }
  function shRoundPage(runId) {
    const s = state();
    const d = s.shRound && s.shRound.round?.runId === runId ? s.shRound : null;
    if (!d) return [s.shRoundError ? h("div", { class: "settings-run-empty", role: "status" }, s.shRoundError) : skeletonRows(5, _t("正在读取这一轮…"))];
    const byId = new Map((d.findings || []).map((f) => [f.id, f]));
    for (const entry of d.uiReview?.reviewed || []) if (entry.finding && !byId.has(entry.finding.id)) byId.set(entry.finding.id, entry.finding);
    const findings = [...byId.values()];
    const cards = (items) => items.map((f) => shDecisionCard(f, { expanded: true }));
    const uiFindings = findings.filter((f) => f.source === "ui");
    const uiGroups = new Map();
    for (const f of uiFindings) { const key = f.uiContext?.route || f.id; if (!uiGroups.has(key)) uiGroups.set(key, []); uiGroups.get(key).push(f); }
    const metricFindings = findings.filter((f) => f.source === "metric" || f.source === "cache");
    const other = findings.filter((f) => !uiFindings.includes(f) && !metricFindings.includes(f));
    const reviewed = d.uiReview?.reviewed || [];
    const r = d.round;
    const latest = s.shOverview?.rounds?.[0]?.runId === runId;
    requestAnimationFrame(() => {
      const key = `${runId}:${s.shReportFocus || ""}`;
      if (s.shReportPositioned !== key) { s.shReportPositioned = key; if (s.shReportFocus) shReportJump(s.shReportFocus); }
      shSyncReportNav();
    });
    return [h("div", { class: "sh-report", "data-sh-report": runId },
      h("nav", { class: "sh-report-nav", "data-sh-report-nav": "", "aria-label": _t("体检报告导航") },
        [["overview", _t("概览")], ["ui", _t("UI 结论")], ["metric", _t("指标")], ["checks", _t("检测")], ["doctors", _t("体检医生")]].map(([id, label]) => h("button", { type: "button", "data-sh-jump": id, "aria-current": String(id === "overview"), onclick: () => shReportJump(id) }, label))),
      h("section", { class: "sh-report-section", "data-sh-report-section": "overview", tabindex: "-1" }, shRoundHero(d),
        h("dl", { class: "sh-report-time" }, [[_t("体检开始"), shReportTime(r.startedAt)], [_t("体检结束"), r.finishedAt ? shReportTime(r.finishedAt) : _t("尚未结束")], [_t("本次耗时"), r.durationMs != null ? shDuration(r.durationMs) : _t("进行中")], [_t("时间口径"), _t("北京时间 · UTC+8")]].map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, v)))),
        h("div", { class: "sh2-sec" }, h("h2", {}, _t("六层结果")), h("span", {}, _t("每层查了什么"))),
        h("div", { class: "card sh2-lys", "data-sh-report-layers": "" },
          (r.layers || []).map((l) => shLayerResultRow(l, latest ? { metrics: s.shOverview.metrics, hostGuard: s.shOverview.hostGuard } : {})))),
      h("section", { class: "sh-report-section", "data-sh-report-section": "ui", tabindex: "-1" },
        h("div", { class: "sh2-sec" }, h("h2", {}, _t("UI 巡检结论")), h("span", {}, d.uiReview ? _t("核对 {scanned} 页", { scanned: d.uiReview.scanned }) : "")),
        [...uiGroups.entries()].map(([route, fs]) => h("div", { "data-sh-report-page": route, tabindex: "-1" }, fs.map((f) => shDecisionCard(f, { expanded: true })))),
        reviewed.filter((e) => !uiFindings.some((f) => f.id === e.finding?.id || f.uiContext?.route === e.route)).map((e) => h("article", { class: "card sh-report-page", "data-sh-report-page": e.route, tabindex: "-1" },
          h("h3", {}, e.name || e.route), h("code", {}, e.route), shPill((SH_UI_STATUS[e.status] || [e.status])[0], (SH_UI_STATUS[e.status] || ["", ""])[1]), h("p", {}, e.result || _t("本轮没有记录分析结论")), e.doctor ? shDoctorCard(e.doctor, true) : null)),
        !uiFindings.length && !reviewed.length ? h("p", { class: "sh-report-note" }, d.uiReview?.note || _t("本轮未保存 UI 检测明细，不能据此判为无异常。")) : null),
      h("section", { class: "sh-report-section", "data-sh-report-section": "metric", tabindex: "-1" },
        h("div", { class: "sh2-sec" }, h("h2", {}, _t("指标分析与结论"))), cards(metricFindings), !metricFindings.length ? h("p", { class: "sh-report-note" }, _t("本轮没有指标问题结论；当前水位在「六层与定时任务」的指标一层查看。")) : null),
      h("section", { class: "sh-report-section", "data-sh-report-section": "checks", tabindex: "-1" },
        h("div", { class: "sh2-sec" }, h("h2", {}, _t("各模块检测与分析"))), cards(other),
        h("div", { class: "card sh-report-checks" }, h("p", { class: "sh-report-note" }, _t("本轮自动修复名额：最多 {v1} 个。检测失败与未留存记录单独标注。", { v1: d.maxAutoFixPerRun ?? 1 })), (r.layers || []).map((l) => h("div", { class: "sh-report-check" }, h("b", {}, l.name),
          h("p", {}, l.scanned || l.findings ? _t("检测 {scanned} 条 · {findings} 个问题 · 不修 {noFix} · 待决定 {awaiting}", { scanned: l.scanned, findings: l.findings, noFix: l.noFix, awaiting: l.awaiting }) : _t("本轮未保存检测结果，不能据此判为无异常。")))),
          (d.checks || []).map((c) => h("div", { class: "sh-report-check", "data-sh-round-check": c.board }, h("b", {}, c.boardName), shPill(c.status === "failed" ? _t("检查失败") : c.status === "running" ? _t("检测中") : _t("检查完成"), c.status === "failed" ? "bad" : ""),
            h("p", {}, c.summary || _t("覆盖 {scanned} 条，新增 {v2} 条结论", { scanned: c.scanned, v2: c.newItems || 0 })), c.startedAt ? h("small", {}, `${shReportTime(c.startedAt)} → ${c.finishedAt ? shReportTime(c.finishedAt) : _t("未结束")}`) : null)))),
      shReportDoctors(d, findings),
      h("p", { class: "sh-report-note" }, _t("检测与分析属于本次体检；问题状态和医生执行记录持续更新。每项执行历史标注发生时间。")),
      s.shMessage ? h("p", { class: "settings-run-note", role: "status" }, s.shMessage) : null)];
  }

  /* ------------------------------ 定时任务（按层折叠） ------------------------------ */
  /*
   * 一层一行：层名 + 「N 个任务 · M 项待接入」+ 一句职责；展开才看触发 / 门槛 / 产出与任务。
   * 默认展开「3 报错自愈」——这一页最常被问的就是「昨晚修了什么」；用户点过就以用户为准。
   */
  function shLayerExpanded(id, fallback) {
    const map = state().shLayerOpen || {};
    return Object.prototype.hasOwnProperty.call(map, id) ? !!map[id] : !!fallback;
  }
  function shToggleLayer(id, fallback = false) {
    const s = state();
    s.shLayerOpen = { ...(s.shLayerOpen || {}), [id]: !shLayerExpanded(id, fallback) };
    renderMain();
  }
  /** 层头一行可点；层身收起时留在 DOM 里但 hidden（不渲染、不占高度），展开即见。 */
  function shPlannedRow(p) {
    return h("div", { class: "settings-run-item is-planned", "data-sh-planned": p.id },
      h("span", { class: "settings-run-main" },
        h("span", { class: "settings-run-title" }, p.name),
        h("span", { class: "settings-run-meta" }, [p.schedule, p.gate, _t("产出：{report}", { report: p.report })].filter(Boolean).join(" · ")),
        p.note ? h("span", { class: "settings-run-meta" }, p.note) : null),
      shPill(_t("待接入"), ""));
  }

  /** 指标自愈：格式化百分比 / 分钟与状态胶囊。 */
  const SH_METRIC_STATUS = {
    ok: [_t("正常"), "ok"],
    alert: [_t("触发检测"), "bad"],
    watch: [_t("关注中"), "warn"],
    insufficient: [_t("样本不足"), ""],
    observing: [_t("观察中"), ""],
    "no-data": [_t("暂无数据"), ""],
  };
  const shMetricPct = (v) => (typeof v === "number" && Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : "—");
  const shMetricMin = (ms) => {
    if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
    if (ms < 60_000) return _t("{v1} 秒", { v1: Math.max(1, Math.round(ms / 1000)) });
    return _t("{v1} 分钟", { v1: (ms / 60_000).toFixed(1).replace(/\.0$/, "") });
  };
  const shMetricRate = (kbps) => {
    if (typeof kbps !== "number" || !Number.isFinite(kbps)) return "—";
    return kbps >= 1024 ? `${(kbps / 1024).toFixed(1)} MB/s` : `${Math.max(1, Math.round(kbps))} KB/s`;
  };
  const shMetricMs = (ms) => (typeof ms === "number" && Number.isFinite(ms) ? `${Math.round(ms)} ms` : "—");
  async function runMetricCheck(force = false) {
    const s = state();
    if (s.shBusy) return;
    s.shBusy = "metric-check"; s.shMetricMsg = ""; renderMain();
    try {
      const r = await api("/api/self-heal/metrics/check", { method: "POST", body: JSON.stringify(force ? { force: true } : {}) });
      if (r && r.skipped === "nothing-pending") s.shMetricMsg = r.detail || _t("当前各项指标均在正常水位或已有处理中的结论");
      else { s.shMetricMsg = _t("已发起指标自愈检测，稍后刷新结果"); announce(_t("已发起指标自愈检测")); }
    } catch (error) {
      s.shMetricMsg = error?.message || _t("没能发起指标检测，请重试");
    }
    s.shBusy = "";
    await refreshSelfHeal();
  }
  function shMetricOverallStatus(m) {
    const list = [m?.deploy?.status, m?.cache?.status, m?.route?.status].filter(Boolean);
    if (list.includes("alert")) return "alert";
    if (list.includes("watch")) return "watch";
    if (list.includes("ok")) return "ok";
    if (list.includes("observing")) return "observing";
    if (list.includes("insufficient")) return "insufficient";
    return "no-data";
  }
  /**
   * 指标自愈：把四类指标（CI 部署 / 会话缓存 / 连接线路 / 外部写入）整理成「按功能分组、每项和标准比较」的行。
   * 每行：当前值、标准、进度条（竖线 = 标准）、差多少。没数据的行不单列，并进组内「N 项暂无数据」。
   */
  const SH_TONE_OF = { alert: "bad", watch: "warn", ok: "ok" };
  /** 值 vs 标准：dir=min 要不低于标准，dir=max 要不高于标准；返回进度条填充 / 刻度位置与「差多少」。 */
  function shGauge(value, limit, dir, o) {
    if (!Number.isFinite(value) || !Number.isFinite(limit)) return null;
    const scale = o.scale || (dir === "min" ? Math.max(limit * 2, value * 1.1) : Math.max(limit * 2, value * 1.15, 1e-9));
    const clamp = (x) => Math.max(0, Math.min(100, x));
    const good = dir === "min" ? value >= limit : value <= limit;
    const delta = Math.abs(value - limit);
    return {
      pct: clamp(value / scale * 100), tick: clamp(limit / scale * 100),
      diff: good ? _t("余 {v1}", { v1: o.fmt(delta) }) : `${dir === "min" ? _t("差") : (o.over || _t("超"))} ${o.fmt(delta)}`,
    };
  }
  const shPoints = (v) => _t("{v1} 个点", { v1: Math.round(v * 100) });
  function shMetricModel(m) {
    const groups = [];
    if (!m) return groups;
    // 超标但被抑制（冷却中 / 近期已判不修 / 已在处理…）：照常标出超标，但不再说「触发检测」，写明为什么暂不触发
    const sups = m.suppressions || {};
    const row = (g, o) => {
      const status = o.status || "no-data";
      if (status === "no-data" || status === "insufficient") { g.nodata.push(o.name); return; }
      const sup = status === "alert" && o.supKey ? sups[o.supKey] || null : null;
      // 观察中：修复刚上线、只看上线后的新部署，样本没攒够不判定；不画进度条，免得拿几个样本的数当结论
      if (status === "observing" && o.obs) {
        const { pct, tick, diff, ...rest } = o;
        g.rows.push({ ...rest, status, tone: "", sup: null, value: _t("{sampleCount}/{need} 次", { sampleCount: o.obs.sampleCount, need: o.obs.need }), sub: _t("修复已上线，观察中：上线后新部署 {sampleCount}/{need} 次，攒够再判定", { sampleCount: o.obs.sampleCount, need: o.obs.need }) });
        return;
      }
      g.rows.push({ ...o, status, tone: SH_TONE_OF[status] || "", sup });
    };
    const finish = (g, status) => {
      g.alert = g.rows.filter((r) => r.status === "alert").length;
      g.watch = g.rows.filter((r) => r.status === "watch").length;
      g.okCount = g.rows.filter((r) => r.status === "ok").length;
      g.observing = g.rows.filter((r) => r.status === "observing").length;
      // 越线一律按指标项数：已有结论在处理的项也算越线，原因写在行里（行内「待审核 / 修复中」胶囊）
      g.chip = g.alert ? [_t("{alert} 越线", { alert: g.alert }), "bad"] : g.watch ? [_t("{watch} 关注", { watch: g.watch }), "warn"] : g.okCount ? [_t("正常"), "ok"] : g.observing ? [_t("观察中"), ""] : [_t("暂无数据"), ""];
      g.status = status;
      groups.push(g);
    };
    const d = m.deploy;
    if (d) {
      const g = { key: "ci-deploy", name: _t("CI 部署"), scope: _t("近 {v1} 次有效部署", { v1: d.windowSize || 20 }), rule: "", rows: [], nodata: [] };
      const rate = d.minSuccessRate ?? 0.8, maxMs = d.maxAvgOkDurationMs ?? 600_000;
      row(g, { supKey: "metric:ci-deploy:success-rate", attrVal: "deploy-success-rate", name: _t("部署成功率"), short: _t("成功率"), sub: d.sampleCount ? _t("{okCount}/{sampleCount} 次成功（满 {v3} 次判定）", { okCount: d.okCount, sampleCount: d.sampleCount, v3: d.minSamples || 5 }) : _t("至少 {v1} 次有效部署判定", { v1: d.minSamples || 5 }),
        value: shMetricPct(d.successRate), std: _t("标准 ≥ {v1}%", { v1: Math.round(rate * 100) }), status: d.successRateStatus, obs: d.observations?.successRate,
        ...(shGauge(d.successRate, rate, "min", { scale: 1, fmt: shPoints }) || {}) });
      row(g, { supKey: "metric:ci-deploy:avg-duration", attrVal: "deploy-avg-duration", name: _t("次均成功耗时"), short: _t("耗时"), sub: d.durationSampleCount ? _t("{durationSampleCount} 次有存档{v2}", { durationSampleCount: d.durationSampleCount, v2: d.p50OkDurationMs != null ? _t("，中位 {v1}", { v1: shMetricMin(d.p50OkDurationMs) }) : "" }) : _t("扣除等待会话空闲时间"),
        value: shMetricMin(d.avgOkDurationMs), std: _t("标准 ≤ {v1}", { v1: shMetricMin(maxMs) }), status: d.avgDurationStatus, obs: d.observations?.avgDuration,
        ...(shGauge(d.avgOkDurationMs, maxMs, "max", { fmt: shMetricMin }) || {}) });
      finish(g, d.status);
    }
    const c = m.cache;
    if (c) {
      const g = { key: "session-cache", name: _t("会话缓存"), scope: _t("近 {v1} 次热续聊首调", { v1: c.windowSize || 5 }), rule: _t("近 {v1} 次热续聊首调低于标准累计 ≥ {v2} 次才触发检测", { v1: c.windowSize || 5, v2: c.anomalyThreshold || 2 }), rows: [], nodata: [] };
      for (const r of c.runtimes || []) {
        const base = r.baselineRate ?? 0.85;
        row(g, { supKey: `metric:cache:${r.runtimeKind}`, attrName: "data-sh-cache-rt", attrVal: r.runtimeKind, name: r.label, short: r.label.split(/\s/)[0], sub: r.sampleCount ? _t("最新 {v1} · 异常 {anomalyCount}/{sampleCount}", { v1: shMetricPct(r.latestHitRate), anomalyCount: r.anomalyCount, sampleCount: r.sampleCount }) : _t("暂无热续聊样本"),
          value: shMetricPct(r.avgHitRate), std: _t("标准 ≥ {v1}%", { v1: Math.round(base * 100) }), status: r.status,
          ...(shGauge(r.avgHitRate, base, "min", { scale: 1, fmt: shPoints }) || {}) });
      }
      finish(g, c.status);
    }
    const rt = m.route;
    if (rt) {
      const g = { key: "remote-route", name: _t("连接线路"), scope: _t("近 1 小时 · 按网络环境分档"), rule: _t("按网络环境分档判定（局域网 / P2P / 自建中继 / 公共中继 / Web SSE），超标自动修复，部署前须确认"), rows: [], nodata: [] };
      for (const x of rt.routes || []) {
        const th = x.thresholds || {};
        const isWeb = x.env === "web_domain";
        row(g, { supKey: `metric:remote-route:disconnect:${x.key}`, attrName: "data-sh-route-disconnect", attrVal: x.key, name: _t("{label} · 中断次数", { label: x.label }), short: _t("中断"), sub: [isWeb ? _t("近 1 小时 Web SSE 重连") : _t("近 1 小时异常断连"), x.avgKbps != null ? _t("均速 {v1}", { v1: shMetricRate(x.avgKbps) }) : "", x.p50RttMs != null ? `${isWeb ? _t("API 延迟") : "RTT"} ${shMetricMs(x.p50RttMs)}` : ""].filter(Boolean).join(" · "),
          value: _t("{disconnectCount} 次", { disconnectCount: x.disconnectCount }), std: _t("标准 ≤ {v1} 次", { v1: th.maxDisconnects ?? 3 }), status: x.disconnectStatus,
          ...(shGauge(x.disconnectCount, th.maxDisconnects ?? 3, "max", { fmt: (v) => _t("{v} 次", { v }), over: _t("多") }) || {}) });
        if (th.minAvgKbps != null) {
          const status = x.speedStatus === "alert" || x.rttStatus === "alert" ? "alert" : x.speedStatus === "ok" || x.rttStatus === "ok" ? "ok" : x.speedStatus || x.rttStatus || "no-data";
          row(g, { supKey: `metric:remote-route:speed:${x.key}`, attrName: "data-sh-route-speed", attrVal: x.key, name: _t("{label} · 网速", { label: x.label }), short: _t("网速"),
            sub: x.speedSampleCount ? _t("{speedSampleCount} 次 ≥16 KB 传输{v2}", { speedSampleCount: x.speedSampleCount, v2: x.p50RttMs != null ? ` · RTT ${shMetricMs(x.p50RttMs)}（≤${th.maxP50RttMs} ms）` : "" }) : x.p50RttMs != null ? _t("暂未测速 · RTT {v1}（≤{maxP50RttMs} ms）", { v1: shMetricMs(x.p50RttMs), maxP50RttMs: th.maxP50RttMs }) : _t("等待 ≥16 KB 传输样本"),
            value: x.avgKbps != null ? shMetricRate(x.avgKbps) : (x.p50RttMs != null ? shMetricMs(x.p50RttMs) : "—"), std: _t("标准 ≥ {v1}", { v1: shMetricRate(th.minAvgKbps) }), status,
            ...(x.avgKbps != null ? shGauge(x.avgKbps, th.minAvgKbps, "min", { fmt: shMetricRate }) || {} : {}) });
        } else if (x.p50RttMs != null) {
          row(g, { supKey: `metric:remote-route:speed:${x.key}`, attrName: "data-sh-route-speed", attrVal: x.key, name: _t("{label} · API 延迟", { label: x.label }), short: _t("延迟"), sub: _t("{v1} 次公网 API 首字节均值", { v1: x.rttSampleCount || 0 }),
            value: shMetricMs(x.p50RttMs), std: _t("标准 ≤ {v1} ms", { v1: th.maxP50RttMs ?? 1200 }), status: x.rttStatus,
            ...(shGauge(x.p50RttMs, th.maxP50RttMs ?? 1200, "max", { fmt: (v) => `${Math.round(v)} ms` }) || {}) });
        }
      }
      if (!(rt.routes || []).length) g.nodata.push(_t("连接线路（中继 / 直连 / Web SSE）：近 1 小时没有样本"));
      finish(g, rt.status);
    }
    const ew = m.externalWrite;
    if (ew) {
      const threshold = ew.conflictThreshold ?? 3;
      const g = { key: "external-write", name: _t("外部写入"), scope: _t("近 1 小时 · 按 runtime 分组"), rule: _t("同一冲突重复拦截仅计一次，独立冲突 ≥ {threshold} 次自动触发自愈；真实外部写入仍保留保护", { threshold }), rows: [], nodata: [] };
      for (const x of ew.runtimes || []) {
        row(g, { supKey: `metric:external-write:${x.runtimeKind}`, attrName: "data-sh-external-write-rt", attrVal: x.runtimeKind,
          name: x.label, short: x.label, sub: _t("涉及 {sessionCount} 个会话 · 重复拦截不重复计数", { sessionCount: x.sessionCount }),
          value: _t("{conflictCount} 次", { conflictCount: x.conflictCount }), std: _t("触发 ≥ {threshold} 次", { threshold }), status: x.status,
          ...(shGauge(x.conflictCount, threshold, "max", { fmt: (v) => _t("{v} 次", { v }) }) || {}),
          diff: x.conflictCount >= threshold ? _t("已达阈值{v1}", { v1: x.conflictCount > threshold ? _t(" · 多 {v1} 次", { v1: x.conflictCount - threshold }) : "" }) : _t("距触发 {v1} 次", { v1: threshold - x.conflictCount }) });
      }
      finish(g, ew.status);
    }
    return groups;
  }
  function shMetricCounts(groups) {
    const all = groups.flatMap((g) => g.rows);
    return {
      alert: all.filter((r) => r.status === "alert" && !r.sup).length, suppressed: all.filter((r) => r.status === "alert" && r.sup).length, watch: all.filter((r) => r.status === "watch").length,
      ok: all.filter((r) => r.status === "ok").length, observing: all.filter((r) => r.status === "observing").length, nodata: groups.reduce((n, g) => n + g.nodata.length, 0),
    };
  }
  /** 进度条：宽度与刻度位置走 CSSOM（页面 CSP 不允许 style 属性）。 */
  function shGaugeEl(r) {
    const bar = h("i"), tick = h("em");
    bar.style.width = `${r.pct}%`;
    tick.style.left = `${r.tick}%`;
    return h("span", { class: `sh2-gauge ${r.tone}`, "aria-hidden": "true" }, bar, tick);
  }
  /** 一轮里「指标」那一层的一句话：越线 / 关注的写出当前值与标准，没问题的只点名查了哪几类。 */
  function shMetricLayerSub(metrics) {
    const rows = shMetricModel(metrics).flatMap((g) => g.rows);
    const bad = rows.filter((r) => r.status === "alert" || r.status === "watch");
    if (bad.length) return bad.slice(0, 2).map((r) => `${r.name} ${r.value}（${r.std}）`).join(_t("、")) + (bad.length > 2 ? _t(" 等 {length} 项", { length: bad.length }) : "");
    return shMetricModel(metrics).map((g) => g.name).join(_t("、"));
  }
  /** 越线但暂不触发的原因：失败达上限标红；人已判不修 / 忽略 / 收益低这类安静展示；其余（处理中 / 待确认 / 冷却）标橙。 */
  const SH_SUP_BAD = new Set(["failed-limit"]);
  const SH_SUP_QUIET = new Set(["human-no-fix", "no-fix-recent", "low-benefit", "ignored"]);
  function shMetricRow(g, r) {
    const key = `mrow:${g.key}:${r.attrVal}`;
    const open = shIsOpen(key, false);
    const attrs = { class: `sh2-mrow ${r.tone}`, type: "button", "aria-expanded": String(open), "data-sh-metric-item": r.attrVal, onclick: () => shToggle(key, false) };
    if (r.attrName) attrs[r.attrName] = r.attrVal;
    return [
      h("button", attrs,
        h("span", { class: `sh2-dot ${r.tone}`, "aria-hidden": "true" }),
        h("span", { class: "sh2-mrow-main" },
          h("b", {}, r.name),
          h("small", {}, r.sub)),
        h("b", { class: `sh2-mval ${r.tone}`, "data-sh-metric-value": "" }, r.value),
        r.pct != null ? shGaugeEl(r) : null,
        h("span", { class: "sh2-cmp" }, h("span", { "data-sh-metric-threshold": "" }, r.std), h("span", { class: r.tone }, r.diff || ""))),
      r.sup ? h("div", { class: "sh2-mact" },
        h("span", { class: "sh2-mact-main" },
          h("span", { class: `ru2-pill ${SH_SUP_BAD.has(r.sup.code) ? "bad" : SH_SUP_QUIET.has(r.sup.code) ? "" : "warn"}`, "data-sh-metric-suppression": r.sup.code || "" }, r.sup.label || _t("暂不触发")),
          r.sup.detail ? h("small", {}, r.sup.detail) : null),
        shReportHref(r.sup.report) ? h("a", { class: "sh2-link2", href: shReportHref(r.sup.report), "data-sh-report-link": "metric-item" }, _t("体检报告 ›")) : null) : null,
      open ? h("div", { class: "sh2-mdetail" }, [r.sub, g.rule].filter(Boolean).join("。"),
        r.status === "alert" ? h("a", { href: "#/settings/selfheal/pending" }, _t("去看相关结论 ›")) : null) : null,
    ];
  }
  const SH_VISIT_TONE = { pending: "warn", plan: "warn", compliant: "ok", baselined: "ok", new: "none" };
  /** 动态路由点击跳转：会话详情优先打开最近会话（无则进会话列表）；群聊优先最近群聊。 */
  async function shOpenVisitRoute(route) {
    if (!route || typeof route !== "string") return;
    if (!route.includes(":id")) { location.hash = route; return; }
    if (/^#\/rt\/:id/.test(route)) {
      if (ui.rt?.id && /^r[tx]-[A-Za-z0-9_-]+$/.test(ui.rt.id)) { location.hash = `#/rt/${ui.rt.id}`; return; }
      const last = typeof ui.rt?.lastChatHash === "string" ? ui.rt.lastChatHash.match(/^#\/rt\/(r[tx]-[A-Za-z0-9_-]+)$/) : null;
      if (last) { location.hash = `#/rt/${last[1]}`; return; }
      const cached = (ui.rt?.sessions || []).find((x) => x && typeof x.id === "string" && /^r[tx]-[A-Za-z0-9_-]+$/.test(x.id));
      if (cached) { location.hash = `#/rt/${cached.id}`; return; }
      try {
        const dir = await api("/api/session-directory?source=chat&limit=5");
        const entry = (dir?.entries || []).find((e) => e && typeof e.href === "string" && /^#\/rt\/r[tx]-[A-Za-z0-9_-]+$/.test(e.href));
        if (entry) { location.hash = entry.href; return; }
      } catch { /* 目录读取失败时回退到会话列表 */ }
      location.hash = "#/rt";
      return;
    }
    if (/^#\/rt\/room\/:id/.test(route)) {
      const lastRoom = typeof ui.rt?.lastChatHash === "string" ? ui.rt.lastChatHash.match(/^#\/rt\/room\/(room-[A-Za-z0-9_-]+)$/) : null;
      if (lastRoom) { location.hash = `#/rt/room/${lastRoom[1]}`; return; }
      try {
        const res = await api("/api/rooms");
        const list = Array.isArray(res) ? res : (res?.rooms || []);
        const first = list.find((r) => r && typeof r.roomId === "string" && /^room-[A-Za-z0-9_-]+$/.test(r.roomId));
        if (first) { location.hash = `#/rt/room/${first.roomId}`; return; }
      } catch { /* 读取失败时回退到会话列表 */ }
      location.hash = "#/rt";
      return;
    }
    location.hash = route.replace(/\/:id(?:\/.*)?$/, "") || "#/rt";
  }
  function shMetricGroup(g) {
    const open = shIsOpen(`mgroup:${g.key}`, g.alert > 0);
    const interesting = g.rows.filter((r) => r.status === "watch");
    const summary = open ? g.scope
      : interesting.length ? interesting.map((r) => _t("{name} {value}（{std}）", { name: r.short || r.name, value: r.value, std: r.std })).join(" · ") + (g.okCount ? _t(" · {okCount} 项达标", { okCount: g.okCount }) : "")
      : g.okCount ? `${g.rows.map((r) => `${r.short || r.name} ${r.value}`).join(" · ")} · ${g.observing ? _t("{observing} 项观察中", { observing: g.observing }) : _t("均达标")}`
      : g.observing ? `${g.rows.map((r) => _t("{v1} 观察中 {value}", { v1: r.short || r.name, value: r.value })).join(" · ")}`
      : g.nodata.length ? _t("近期没有样本") : g.scope;
    const dotTone = g.alert ? "bad" : g.watch ? "warn" : g.okCount ? "ok" : "none";
    const nodataKey = `mnodata:${g.key}`;
    const nodataOpen = shIsOpen(nodataKey, false);
    const head = h(g.rows.length || g.nodata.length ? "button" : "div", { class: "sh2-ghead", ...(g.rows.length || g.nodata.length ? { type: "button", "aria-expanded": String(open), "data-sh-mgroup-toggle": g.key, onclick: () => shToggle(`mgroup:${g.key}`, g.alert > 0) } : {}) },
      h("span", { class: `sh2-dot ${dotTone}`, "aria-hidden": "true" }),
      h("span", { class: "sh2-gname" }, h("b", {}, g.name), h("small", { class: interesting.length && !open ? "w" : "" }, summary)),
      shPill(g.chip[0], g.chip[1]),
      g.rows.length || g.nodata.length ? h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›") : null);
    const body = open ? h("div", { class: "sh2-gbody" },
      g.rows.map((r) => shMetricRow(g, r)),
      g.nodata.length ? [
        h("button", { class: "sh2-mrow fold", type: "button", "aria-expanded": String(nodataOpen), onclick: () => shToggle(nodataKey, false) },
          h("span", { class: "sh2-dot none", "aria-hidden": "true" }), h("span", { class: "sh2-mrow-main" }, h("b", {}, _t("{length} 项暂无数据", { length: g.nodata.length }))), h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
        nodataOpen ? h("div", { class: "sh2-mdetail" }, g.nodata.join(_t("、"))) : null] : null) : null;
    return h("div", { class: `sh2-group${open ? " open" : ""}`, "data-sh-metric": g.key }, head, body);
  }
  function shTodayVisitsCard(todayTop) {
    const pages = todayTop?.pages || [];
    if (!pages.length) {
      return h("div", { class: "card sh2-mcard sh2-visits-card", "data-sh-today-visits": "" },
        h("div", { class: "settings-run-empty" }, _t("今日（北京时间 00:00 起）还没有页面访问记录，浏览页面后这里会自动统计 Top 10 并纳入 UI 夜检。")));
    }
    return h("div", { class: "card sh2-mcard sh2-visits-card", "data-sh-today-visits": "" },
      pages.map((p, idx) => {
        const dynamic = p.route.includes(":id");
        const tone = SH_VISIT_TONE[p.uiStatus] || "ok";
        return h("div", { class: "sh2-visit", "data-sh-visit-route": p.route, "data-sh-visit-status": p.uiStatus || "baselined" },
          h("span", { class: `sh2-vrank${idx < 3 ? " top" : ""}` }, String(idx + 1)),
          h("span", { class: "sh2-vmain" },
            h("a", { class: "sh2-vtitle", href: dynamic ? "#/rt" : p.route, onclick: dynamic ? (ev) => { ev.preventDefault(); void shOpenVisitRoute(p.route); } : null },
              h("b", {}, p.name || p.route), h("code", { class: "sh2-vroute" }, p.route)),
            h(shReportHref(p.report) ? "a" : "span", { class: `sh2-vmeta ${tone === "warn" ? "warn" : ""}`, ...(shReportHref(p.report) ? { href: shReportHref(p.report), "data-sh-report-link": "visit" } : {}) },
              h("i", { class: `sh2-vdot ${tone}`, "aria-hidden": "true" }), p.uiLabel || _t("已纳入 UI 夜检"), shReportHref(p.report) ? " ↗" : "")),
          h("a", { class: "sh2-vcount", href: dynamic ? "#/rt" : p.route, onclick: dynamic ? (ev) => { ev.preventDefault(); void shOpenVisitRoute(p.route); } : null, "data-sh-visit-count": String(p.visits) }, h("b", {}, String(p.visits)), h("span", {}, _t("次"))),
          h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›"));
      }));
  }
  /** 指标明细（单卡同构 + 页内 Tab）：运行指标 / 今日访问 Top 10。放在「六层与定时任务」的指标一层里，首页只留一行结果。 */
  function shMetricBoard(m, opts = {}) {
    if (!m && !opts.uiReview?.todayTop) return null;
    const s = state();
    const groups = m ? shMetricModel(m) : [];
    const c = shMetricCounts(groups);
    const over = c.alert + c.suppressed;
    const parts = over ? [h("b", { class: "bad" }, _t("{over} 越线", { over }))] : [];
    const tail = [c.watch ? _t("{watch} 关注", { watch: c.watch }) : "", c.ok ? _t("{ok} 正常", { ok: c.ok }) : "", c.observing ? _t("{observing} 观察中", { observing: c.observing }) : "", c.nodata ? _t("{nodata} 暂无数据", { nodata: c.nodata }) : ""].filter(Boolean);
    const metricSummary = !over && !c.watch && !c.observing && c.ok ? [h("b", { class: "ok" }, _t("全部正常")), ...(c.nodata ? [_t(" · {nodata} 暂无数据", { nodata: c.nodata })] : [])]
      : [...parts, ...(parts.length && tail.length ? [" · "] : []), tail.join(" · ")];
    // 架构弹层里只要运行指标分组本身：不重复标题、页签与检测按钮
    if (opts.compact) return h("div", { class: "card sh2-mcard sh-metric-board is-compact", "data-sh-metrics": "" }, groups.map(shMetricGroup));
    const todayTop = opts.uiReview?.todayTop || { date: "", limit: 10, totalVisits: 0, pages: [] };
    const tab = s.shMetricTab === "visits" ? "visits" : "metrics";
    const setTab = (next) => {
      if (s.shMetricTab === next) return;
      s.shMetricTab = next;
      renderMain();
    };
    const visitsSummary = todayTop.pages.length
      ? [_t("今日 {totalVisits} 次 · {length} 页纳入夜检", { totalVisits: todayTop.totalVisits, length: todayTop.pages.length })]
      : [_t("北京时间今日 00:00 起")];
    const summary = tab === "visits" ? visitsSummary : metricSummary;
    return h("section", { class: "sh2-metrics", "data-self-heal-metrics": "" },
      h("p", { class: "sh2-subh sh2-metric-subh" }, h("span", {}, _t("当前指标与标准")), h("span", { "data-sh-metric-summary": "" }, ...summary)),
      h("div", { class: "sh2-metric-tabbar" },
        h("div", { class: "inpage-tabs sh2-metric-tabs", role: "tablist", "aria-label": _t("指标视图") },
          h("button", { type: "button", class: `sh2-mtab${tab === "metrics" ? " active" : ""}`, role: "tab", "aria-selected": String(tab === "metrics"), "data-sh-metric-tab": "metrics", onclick: () => setTab("metrics") },
            _t("运行指标"), over ? h("span", { class: "sh2-mtab-badge is-bad" }, String(over)) : null),
          h("button", { type: "button", class: `sh2-mtab${tab === "visits" ? " active" : ""}`, role: "tab", "aria-selected": String(tab === "visits"), "data-sh-metric-tab": "visits", onclick: () => setTab("visits") },
            _t("今日访问"), h("span", { class: "sh2-mtab-badge" }, todayTop.pages.length ? `Top ${todayTop.pages.length}` : "Top 10")))),
      h("div", { class: "sh2-metric-panel", "data-sh-metric-panel": "metrics", hidden: tab !== "metrics" },
        h("div", { class: "card sh2-mcard sh-metric-board", "data-sh-metrics": "" }, groups.map(shMetricGroup)),
        s.shMetricMsg ? h("p", { class: "sh2-note sh2-metric-status", role: "status", "data-sh-metric-msg": "" }, s.shMetricMsg) : null,
        null),
      h("div", { class: "sh2-metric-panel", "data-sh-metric-panel": "visits", hidden: tab !== "visits" },
        shTodayVisitsCard(todayTop),
        null));
  }

  /** 第 2 层「UI 自愈」巡检明细：展示最近一轮核对了哪几页、哪几页满额顺延 / 排队 / 建基线，以及当前待查页数。 */
  const SH_UI_STATUS = {
    plan: [_t("已出方案"), "warn"],
    compliant: [_t("符合原则"), "ok"],
    capped: [_t("满额顺延"), ""],
    queued: [_t("排队明晚"), ""],
    baselined: [_t("首次建基线"), ""],
    unchanged: [_t("无改动"), ""],
    failed: [_t("核对失败"), "bad"],
  };
  /** 展开某页的「已出方案」：问题 + 方案 + 验收 + 风险 + 对比图；还等人决定就直接给办理按钮，办完的只读。 */
  function shUiPlanDetail(f) {
    const waiting = f.result === "awaiting-human" || f.result === "failed" || f.uiPreview?.status === "generating";
    if (waiting || f.deployReady) return h("div", { class: "sh-ui-plan", "data-sh-ui-plan": f.id }, shDecisionCard(f));
    const [label, tone] = SH_RESULT[f.result] || [f.result, ""];
    const plan = f.plan || null;
    const issues = (f.analysis || []).filter((l) => /^(问题|取舍说明)：/.test(l));
    const list = (title, items) => items && items.length ? [h("h4", {}, title), h("ol", { class: "sh-analysis" }, items.map((x) => h("li", {}, x)))] : [];
    const sessionTask = shLatestSession(f);
    return h("div", { class: "sh-ui-plan", "data-sh-ui-plan": f.id },
      h("p", { class: "sh-ui-plan-status" }, shPill(label, tone), h("span", { class: "muted small" }, f.resultReason || "")),
      plan ? h("p", { class: "sh-decide-advice" }, plan.title) : null,
      ...list(_t("发现的问题"), issues.map((l) => l.replace(/^问题：/, ""))),
      ...list(_t("建议方案"), plan?.proposal),
      ...list(_t("怎么验收"), plan?.acceptance),
      plan?.risk ? h("p", { class: "muted small" }, _t("风险：{risk}", { risk: plan.risk })) : null,
      shUiComparison(f),
      sessionTask ? h("a", { class: "sh-link", href: sessionTask.href, "data-sh-session-link": "" }, _t("查看修复会话 ›")) : null);
  }
  function shUiReviewRunRows(run) {
    if (!run) return h("p", { class: "muted small sh-ui-empty" }, _t("还没有 UI 巡检记录，下次夜检会自动建基线并开始核对。"));
    const list = run.reviewed || [];
    const active = list.filter((e) => e.status !== "unchanged");
    const unchanged = list.filter((e) => e.status === "unchanged");
    return h("div", { class: "sh-ui-run", "data-sh-ui-run": run.runId || run.at || "" },
      active.length ? h("ul", { class: "sh-ui-list" }, active.map((e) => {
        const [label, tone] = SH_UI_STATUS[e.status] || [e.status || _t("已记录"), ""];
        const range = e.from && e.to && e.from !== e.to ? `${e.from}..${e.to}` : "";
        const visits = typeof e.visits === "number" ? _t("近 14 天 {visits} 次", { visits: e.visits }) : "";
        const meta = [e.result, visits, range].filter(Boolean).join(" · ");
        // 「已出方案」的行点得开：方案落库成了一条 UI 结论，展开就地看问题 / 方案 / 对比图并办理
        const f = e.finding || null;
        const openKey = `ui:${run.runId || run.at || ""}:${e.route}`;
        const open = !!f && !!state().shOpen?.[openKey];
        const head = [
          h("span", { class: "sh-ui-main" },
            h("span", { class: "sh-ui-title" },
              h("b", {}, e.name || e.route),
              e.route && e.route !== e.name ? h("code", { class: "sh-ui-route" }, e.route) : null),
            meta ? h("span", { class: "sh-ui-meta" }, meta) : null),
          shPill(label, tone),
          f ? h("span", { class: "sh-ui-chev", "aria-hidden": "true" }, "›") : null,
        ];
        return h("li", { class: `sh-ui-row${f ? " is-link" : ""}${open ? " open" : ""}`, "data-sh-ui-route": e.route, "data-sh-ui-status": e.status },
          f ? h("button", { type: "button", class: "sh-ui-row-btn", "data-sh-ui-plan-btn": "", "aria-expanded": String(open), onclick: () => shToggle(openKey) }, head) : head,
          open ? shUiPlanDetail(f) : null);
      })) : h("p", { class: "muted small sh-ui-empty" }, run.note || run.skipped || _t("本轮没有需要核对的页面改动。")),
      unchanged.length ? h("p", { class: "muted small sh-ui-unchanged" }, _t("无界面改动（{length} 页）：{v2}", { length: unchanged.length, v2: unchanged.map((e) => e.name || e.route).join(_t("、")) })) : null);
  }
  function shUiReviewBoard(u, opts = {}) {
    if (!u) return null;
    const lim = u.limits || { topPages: 12, maxPagesPerNight: 8, maxPlansPerNight: 5, visitWindowDays: 14 };
    const pendingRoutes = u.pendingRoutes || [];
    const pendingPreview = pendingRoutes.length
      ? _t("下轮待查（{pendingCount} 页）：{v2}{v3}", { pendingCount: u.pendingCount, v2: pendingRoutes.slice(0, 8).map((p) => p.name || p.route).join(_t("、")), v3: pendingRoutes.length > 8 ? _t(" 等 {pendingCount} 页", { pendingCount: u.pendingCount }) : "" })
      : _t("当前没有待查的界面改动");
    const latest = u.latestRun;
    return h("div", { class: `sh-ui-board${opts.compact ? " is-compact" : ""}`, "data-sh-ui-review": "" },
      h("p", { class: "sh-ui-rule muted small" }, _t("范围：近 {v1} 天前 {topPages} 高访问页 + 全局导航（并入今日前 {v3}）· 限额：每晚最多查 {maxPagesPerNight} 页、出 {maxPlansPerNight} 条方案 · 已建基线 {v6} 项", { v1: lim.visitWindowDays || 14, topPages: lim.topPages, v3: lim.todayTopPages || 10, maxPagesPerNight: lim.maxPagesPerNight, maxPlansPerNight: lim.maxPlansPerNight, v6: u.baselineCount ?? 0 })),
      h("p", { class: "sh-ui-pending small", "data-sh-ui-pending": "" }, pendingPreview),
      latest ? h("div", { class: "sh-ui-head" },
        h("b", {}, _t("最近一轮（{v1}）", { v1: beijing(latest.at) })),
        h("span", { class: "muted small" }, latest.note || "")) : null,
      shUiReviewRunRows(latest),
      shUiRulings(u.rulings || []));
  }

  /** 你点「不修复」沉淀的界面裁定：夜检评审时作为先例，命中的同类问题直接放行；这里能看见、能撤销。 */
  function shUiRulings(rulings) {
    if (!rulings.length) return null;
    const open = shIsOpen("ui-rulings");
    const revoke = (r) => void shAct(`ui-ruling:${r.id}`, () => api(`/api/self-heal/ui-rulings/${encodeURIComponent(r.id)}`, { method: "DELETE" }), _t("已撤销，同类问题之后照常出方案"));
    return h("div", { class: "sh-ui-rulings", "data-sh-ui-rulings": "" },
      h("button", { type: "button", class: "sh2-textbtn muted", "data-sh-ui-rulings-toggle": "", "aria-expanded": String(open), onclick: () => shToggle("ui-rulings") }, _t("已裁定可接受 {length} 条（夜检和界面检查遇到同类直接放行）{v2}", { length: rulings.length, v2: open ? " ▾" : " ›" })),
      open ? h("ul", { class: "sh-ui-list" }, [...rulings].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map((r) =>
        h("li", { class: "sh-ui-row sh-ui-ruling", "data-sh-ui-ruling": r.id },
          h("div", { class: "sh-ui-main" },
            h("div", { class: "sh-ui-title" }, h("b", {}, r.element), r.source === "polish" ? shPill(_t("界面检查"), "") : null, shPill(r.scope === "global" ? _t("全站") : r.routeName, ""), r.reason ? shPill((SH_REJECT_REASONS.find(([v]) => v === r.reason) || [])[1] || r.reason, "") : null),
            h("div", { class: "sh-ui-meta" }, `${r.problem}${r.note ? `（${r.note}）` : ""}${r.hits ? _t(" · 已放行 {hits} 次", { hits: r.hits }) : ""}`)),
          h("button", { type: "button", class: "sh2-textbtn", "data-sh-ui-ruling-revoke": "", disabled: !!state().shBusy, onclick: () => revoke(r) }, _t("撤销"))))) : null);
  }

  /* ------------------------------ 二级：六层与定时任务 ------------------------------ */
  /** 同一个任务可能在 launchd 里有多条规则：页面上一个任务只占一行，自愈相关的三件排在最前。 */
  function shTaskList(data) {
    const seen = new Set();
    const rank = (t) => { const i = SH_TASK_FIRST.indexOf(shTaskKey(t)); return i < 0 ? 99 : i; };
    return [...(data.tasks || [])]
      .filter((t) => { const key = shTaskKey(t); if (seen.has(key)) return false; seen.add(key); return true; })
      .sort((a, b) => rank(a) - rank(b) || shTaskKey(a).localeCompare(shTaskKey(b)));
  }
  /** 一层的触发 / 门槛 / 产出三行（接口没给就整块不渲染）。 */
  function shLayerFacts(layer) {
    const rows = [[_t("触发"), layer.trigger], [_t("门槛"), layer.gate], [_t("产出"), layer.report]].filter(([, v]) => v);
    return rows.length ? h("dl", { class: "sh2-facts" }, rows.map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, v)))) : null;
  }
  /** 第 n 层的卡：一行层头（序号 + 名字 + 职责 + 状态），点开才看触发 / 门槛 / 产出与任务。有任务出问题的层自动展开。 */
  const SH_HOST_STATUS = {
    ok: [_t("正常"), "ok"],
    watch: [_t("警戒"), "warn"],
    alert: [_t("异常"), "bad"],
    unknown: [_t("未确认"), ""],
  };
  const shFmtBytes = (bytes) => {
    if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes >= 1024 ** 3) return `${(bytes / (1024 ** 3)).toFixed(1)} GB`;
    if (bytes >= 1024 ** 2) return `${Math.round(bytes / (1024 ** 2))} MB`;
    return `${Math.round(bytes / 1024)} KB`;
  };
  const SH_DISK_HREF = "#/settings/selfheal/disk";
  function shDiskRoute() {
    return state().section === "selfheal" && state().extra === "disk";
  }

  function shDiskItem(item) {
    const name = item.name;
    switch (item.kind) {
      case "worktree": return [_t("会话副本 · {name}", { name }), _t("已合并或上线。移除本地副本，保留分支和会话记录。")];
      case "reverse": return [_t("反向验证 · {name}", { name }), _t("移除测试用的新旧代码副本。")];
      case "template": return [_t("旧依赖模板 · {name}", { name }), _t("再次使用这个版本时需重新下载依赖。")];
      case "avd": return [_t("Android 模拟器 · {name}", { name }), _t("用于测试应用。设备内的应用、数据和快照将永久删除。")];
      case "platform": return [_t("Android SDK · {name}", { name }), _t("用于编译应用。依赖此版本的项目需重新安装该平台。")];
      case "build-tools": return [_t("Android 构建工具 · {name}", { name }), _t("用于打包应用。指定此版本的项目需重新安装工具。")];
      case "gradle": return [_t("{name} 构建缓存", { name }), _t("存放处理过的依赖。下次构建会重新生成，耗时更长。")];
      default: return [_t("{name} 依赖缓存", { name }), _t("存放下载的包。下次安装可能需要联网重新下载。")];
    }
  }

  async function shDiskRequest(ids) {
    const s = state();
    if (s.shDisk?.busy) return;
    const view = s.shDisk = { busy: true, applying: !!ids, selected: new Set(), items: [] };
    if (ids) renderMain();
    try {
      const result = await api("/api/self-heal/host-guard/cleanup/" + (ids ? "apply" : "scan"), {
        method: "POST", body: JSON.stringify(ids ? { ids, confirm: true } : {}),
      });
      Object.assign(view, result);
      if (ids) {
        s.shLoadedAt = 0;
        s.shHostGuardMsg = "";
      }
    } catch (error) {
      view.error = error?.message ? _t(error.message) : _t("无法读取清理结果，请重新扫描");
    } finally {
      view.busy = false;
      if (ui.view === "settings" && shDiskRoute() && s.shDisk === view) renderMain();
    }
  }

  function shDiskConfirm(view, items) {
    if (!items.length || view.busy) return;
    const dialog = h("dialog", { class: "pi-dialog sh-disk-confirm", "aria-labelledby": "sh-disk-confirm-title" },
      h("h1", { id: "sh-disk-confirm-title", class: "pi-dialog-title" }, _t("确认清理 {n} 项？", { n: items.length })),
      items.map(item => {
        const [title, effect] = shDiskItem(item);
        return h("p", { class: "pi-dialog-body" }, h("b", {}, title), h("br"), effect);
      }),
      h("form", { method: "dialog", class: "pi-dialog-actions" },
        h("button", { class: "btn ghost", value: "cancel", autofocus: true }, _t("取消")),
        h("button", { class: "btn danger", value: "confirm" }, _t("确认清理"))));
    const dismiss = () => dialog.close("cancel");
    window.addEventListener("hashchange", dismiss, { once: true });
    dialog.addEventListener("close", () => {
      window.removeEventListener("hashchange", dismiss);
      dialog.remove();
      if (dialog.returnValue === "confirm" && ui.view === "settings" && shDiskRoute() && state().shDisk === view) {
        void shDiskRequest(items.map(item => item.id));
      }
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }

  function shDiskUsage(row) {
    const label = _t(row.label);
    if (row.incomplete) return _t("{label} · 统计未完成", { label });
    const size = shFmtBytes(row.bytes);
    const total = _t("{label} {n} 个 · {size}", { label, n: row.count, size });
    if (!row.growthBytes) return total;
    const change = shFmtBytes(Math.abs(row.growthBytes));
    return total + (row.growthBytes > 0 ? _t(" · 增加 {size}", { size: change }) : _t(" · 减少 {size}", { size: change }));
  }

  function shDiskPage() {
    const view = state().shDisk;
    const { current, items, selected, gapBytes } = view;
    if (view.busy) return h("p", { class: "muted small", role: "status" }, view.applying ? _t("正在清理所选项目…") : _t("正在检查闲置项目…"));
    const retained = view.retained || {};
    const reasons = [
      retained.bound && _t("会话占用 {n}", { n: retained.bound }),
      retained.changes && _t("含改动或产物 {n}", { n: retained.changes }),
      retained.recent && _t("近期创建或更新 {n}", { n: retained.recent }),
      retained.other && _t("其他保护 {n}", { n: retained.other }),
    ].filter(Boolean);
    const chosen = () => items.filter(item => selected.has(item.id));
    const submit = h("button", { type: "button", class: "btn primary", "data-sh-disk-submit": "",
      onclick: () => shDiskConfirm(view, chosen()) });
    const update = () => {
      submit.disabled = !selected.size || !current;
      const size = shFmtBytes(chosen().reduce((sum, item) => sum + item.bytes, 0));
      submit.textContent = selected.size ? _t("清理 {n} 项 · {size}", { n: selected.size, size }) : _t("清理所选");
    };
    update();
    const stat = (label, value) => h("div", {}, h("b", {}, value), h("span", {}, label));
    return h("div", { class: "sh-disk", "data-sh-disk": "" },
      view.error ? h("p", { class: "field-error", role: "alert" }, view.error) :
        h("section", { class: "card sh2-hero", role: "status" },
          view.applying ? h("b", {}, view.freedBytes == null ? _t("已清理 {n} 项", { n: view.removed }) :
            _t("已清理 {n} 项，可用空间增加 {size}", { n: view.removed, size: shFmtBytes(view.freedBytes) })) : null,
          view.skipped?.length ? h("p", { class: "field-error" }, _t("项目有变化或无法确认闲置，已跳过 {names}", { names: view.skipped.join("、") })) : null,
          view.failed?.length ? h("p", { class: "field-error" }, _t("未清理完成，可能已删除部分文件：{names}", { names: view.failed.join("、") })) : null,
          current ? [
            h("div", { class: "sh2-stats" }, stat(_t("已用"), current.usedPercent + "%"), stat(_t("剩余空间"), shFmtBytes(current.freeBytes))),
            h("p", { class: "muted small" }, gapBytes > 0 ? _t("还需释放约 {size} 才能回到安全水位", { size: shFmtBytes(gapBytes) }) : _t("硬盘空间已在安全水位")),
            view.usage?.filter(row => row.count || row.incomplete || row.growthBytes).map(row =>
              h("p", { class: "settings-run-note sh-disk-usage" }, shDiskUsage(row))),
            reasons.length ? h("p", { class: "settings-run-note sh-disk-usage" }, _t("保留副本 · {reasons}", { reasons: reasons.join(" · ") })) : null,
            view.baselineAt && view.usage?.some(row => row.growthBytes)
              ? h("p", { class: "muted small" }, _t("变化对比上次日检 {at}", { at: beijing(view.baselineAt) })) : null,
            items.length ? h("p", { class: "settings-run-note" }, _t("以下项目预计可释放约 {size}，以清理后实测为准。", {
              size: shFmtBytes(items.reduce((sum, item) => sum + item.bytes, 0)),
            })) : null,
          ] : h("p", { class: "settings-run-note" }, _t("暂时无法读取硬盘水位"))),
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("可清理项目")),
        h("button", { class: "btn-link", type: "button", onclick: () => { void shDiskRequest(); renderMain(); } }, _t("重新扫描"))),
      items.length && current ? [
        h("div", { class: "card settings-rows" }, items.map(item => {
          const [title, effect] = shDiskItem(item);
          return h("label", { class: "settings-row" },
            h("input", { type: "checkbox", checked: selected.has(item.id), onchange: event => {
              if (event.target.checked) selected.add(item.id); else selected.delete(item.id);
              update();
            } }),
            h("span", { class: "settings-row-text" },
              h("b", {}, title),
              h("span", { class: "sh-ui-meta" }, ["worktree", "reverse", "template"].includes(item.kind)
                ? _t("目录更新于 {at}", { at: beijing(item.lastUsedAt) }) : _t("最近使用约 {at}", { at: beijing(item.lastUsedAt) })),
              h("span", { class: "sh-ui-meta" }, effect)),
            h("span", { class: "small" }, shFmtBytes(item.bytes)));
        })),
        h("p", { class: "muted small" }, _t("只清理勾选项。执行前会再次检查，有变化的项目会跳过。")),
      ] : !view.error && current ? h("p", { class: "muted small" }, view.applying ? _t("重新扫描可查看剩余项目。") : _t("暂无可清理项目，最近使用或无法确认闲置的项目已保留。")) : null,
      h("div", { class: "sh-disk-actions" }, h("a", { class: "btn ghost", href: "#/settings/selfheal" }, view.applying ? _t("返回自愈") : _t("稍后处理")), items.length && current ? submit : null));
  }

  async function runHostGuardCheck() {
    const s = state();
    if (s.shBusy) return;
    s.shBusy = "host-guard-check"; s.shHostGuardMsg = ""; renderMain();
    try {
      const r = await api("/api/self-heal/host-guard/check", { method: "POST", body: "{}" });
      if (r?.hostGuard) {
        s.shOverview = { ...(s.shOverview || {}), hostGuard: r.hostGuard };
        const latest = r.hostGuard.disk?.latestRun;
        s.shHostGuardMsg = latest?.note || r.hostGuard.disk?.reason || _t("主机与硬盘守护检查完成");
        if (typeof announce === "function") announce(_t("主机与硬盘守护检查完成"));
      } else {
        s.shHostGuardMsg = _t("已完成检查");
      }
    } catch (error) {
      s.shHostGuardMsg = error?.message || _t("没能执行主机守护检查，请重试");
    }
    s.shBusy = "";
    await refreshSelfHeal();
  }
  /** 第 1 层「主机进程自愈」实时状态卡：主进程守护（com.pi-agent.web）+ 硬盘容量守护（水位与最近清理留痕）。 */
  function shHostGuardBoard(hg, opts = {}) {
    if (!hg) return null;
    const s = state();
    const sup = hg.supervisor || {};
    const disk = hg.disk || {};
    const [supLabel, supTone] = SH_HOST_STATUS[sup.status] || [sup.status || _t("未知"), ""];
    const [diskLabel, diskTone] = disk.status === "alert"
      ? [_t("严重不足"), "bad"]
      : disk.status === "unknown"
        ? [_t("待采样"), ""]
        : (SH_HOST_STATUS[disk.status] || [disk.status || _t("未知"), ""]);
    const supDetails = [
      sup.reason,
      sup.running?.sha ? _t("版本 {v1}", { v1: String(sup.running.sha).slice(0, 7) }) : "",
      typeof sup.recoveries24h === "number" ? _t("近 24 小时拉起 {recoveries24h} 次", { recoveries24h: sup.recoveries24h }) : "",
      sup.healthGuard?.failures ? _t("健康守护连续失败 {failures} 次", { failures: sup.healthGuard.failures }) : "",
    ].filter(Boolean).join(" · ");
    const latestEvent = (sup.recentEvents || [])[0] || null;
    const supEventLine = latestEvent
      ? _t("最近事件（{v1}）：{v2}{v3}", { v1: beijing(latestEvent.at), v2: latestEvent.event === "recovered" ? _t("自动拉起成功") : latestEvent.event === "recover-failed" ? _t("拉起失败（{v1}）", { v1: latestEvent.reason || "" }) : _t("后端退出"), v3: latestEvent.slot ? ` · ${latestEvent.slot}` : "" })
      : "";
    const cur = disk.current;
    const diskDetails = cur
      ? _t("可用 {v1} / 共 {v2}（已用 {usedPercent}%）· 警戒 < 20 GB 或 ≥ 88%，清理至 ≥ 25 GB 且 < 85%", { v1: shFmtBytes(cur.freeBytes), v2: shFmtBytes(cur.totalBytes), usedPercent: cur.usedPercent })
      : (disk.reason || _t("等待首次采样"));
    const latestRun = disk.latestRun || null;
    const runLine = latestRun
      ? _t("最近检查（{v1}）：{note}", { v1: beijing(latestRun.at), note: latestRun.note })
      : (disk.lastCheckAt ? _t("上次采样 {v1}", { v1: beijing(disk.lastCheckAt) }) : "");
    const topUsage = latestRun?.topUsage?.length
      ? _t("主要占用：{v1}", { v1: latestRun.topUsage.slice(0, 4).map((u) => `${_t(u.label)} ${u.incomplete ? _t("统计未完成") : shFmtBytes(u.bytes)}`).join(" · ") })
      : "";
    const manualUsage = latestRun?.manualUsage?.length
      ? _t("其他占用（仅供参考）：{v1}", { v1: latestRun.manualUsage.slice(0, 4).map((u) => `${_t(u.label)} ${u.incomplete ? _t("统计未完成") : shFmtBytes(u.bytes)}`).join(" · ") })
      : "";
    return h("div", { class: `sh-ui-board${opts.compact ? " is-compact" : ""}`, "data-sh-host-guard": "" },
      h("ul", { class: "sh-ui-list" },
        h("li", { class: "sh-ui-row", "data-sh-host-item": "supervisor" },
          h("span", { class: "sh-ui-main" },
            h("span", { class: "sh-ui-title" }, h("b", {}, _t("主进程守护")), h("code", { class: "sh-ui-route" }, "com.pi-agent.web")),
            supDetails ? h("span", { class: "sh-ui-meta" }, supDetails) : null,
            supEventLine ? h("span", { class: "sh-ui-meta" }, supEventLine) : null),
          shPill(supLabel, supTone)),
        h("li", { class: "sh-ui-row", "data-sh-host-item": "disk" },
          h("span", { class: "sh-ui-main" },
            h("span", { class: "sh-ui-title" }, h("b", {}, _t("硬盘容量守护")), h("code", { class: "sh-ui-route" }, _t("每 5 分钟"))),
            h("span", { class: "sh-ui-meta" }, diskDetails),
            runLine ? h("span", { class: "sh-ui-meta" }, runLine) : null,
            topUsage ? h("span", { class: "sh-ui-meta" }, topUsage) : null,
            manualUsage ? h("span", { class: "sh-ui-meta", "data-sh-disk-manual": "" }, manualUsage) : null),
          shPill(diskLabel, diskTone))),
      !opts.compact ? h("div", { class: "sh2-actions sh-disk-actions" },
        h("a", { class: "btn small primary", href: SH_DISK_HREF, "data-sh-disk-link": "" }, _t("查看清理建议")),
        h("button", { type: "button", class: "btn small", "data-sh-host-check": "", disabled: !!s.shBusy, onclick: () => void runHostGuardCheck() }, s.shBusy === "host-guard-check" ? _t("检查中…") : _t("立即检查主机与硬盘")),
        s.shHostGuardMsg ? h("span", { class: "muted small", role: "status", "data-sh-host-msg": "" }, s.shHostGuardMsg) : null) : null);
  }

  function shLayerCard(layer, tasks, boards) {
    const mine = tasks.filter((t) => (t.layer || "") === layer.id);
    const planned = layer.planned || [];
    const hostGuard = layer.id === "host" ? state().shOverview?.hostGuard : null;
    const uiReview = layer.id === "ui" ? state().shOverview?.uiReview : null;
    const odd = mine.filter((t) => t.status === "unknown").length;
    const hostAlert = hostGuard?.status === "alert";
    const hostWatch = hostGuard?.status === "watch";
    const overview = state().shOverview;
    const metricBoard = layer.id === "metric" && (overview?.metrics || overview?.uiReview?.todayTop) ? overview : null;
    const metricCounts = metricBoard?.metrics ? shMetricCounts(shMetricModel(metricBoard.metrics)) : null;
    const metricOver = metricCounts ? metricCounts.alert + metricCounts.suppressed : 0;
    const num = (layer.name.match(/^(\d+)/) || [])[1] || "";
    const name = layer.name.replace(/^\d+\s*/, "");
    const chip = hostAlert ? shPill(_t("主机异常"), "bad")
      : odd ? shPill(_t("{odd} 个未确认", { odd }), "bad")
      : metricOver ? shPill(_t("{n} 越线", { n: metricOver }), "bad")
      : hostWatch ? shPill(_t("警戒中"), "warn")
      : mine.length ? shPill(_t("{length} 个任务", { length: mine.length }), "")
      : uiReview ? shPill(uiReview.latestRun ? _t("最近查 {scanned} 页", { scanned: uiReview.latestRun.scanned }) : _t("随夜检"), "") : shPill(planned.length ? _t("{length} 项待接入", { length: planned.length }) : "", "");
    const defaultOpen = odd > 0 || hostAlert || hostGuard?.disk?.status === "watch" || metricOver > 0;
    const open = shLayerExpanded(layer.id, defaultOpen);
    const foot = layer.id === "error"
      ? h("a", { class: "sh2-linkrow", href: "#/settings/selfheal/boards", "data-sh-layer-boards": "" }, h("span", {}, _t("涉及 {length} 个板块 · 看板块与检查策略", { length: boards.filter((b) => b.collector).length })), h("span", { "aria-hidden": "true" }, "›"))
      : null;
    return h("section", { class: `card sh2-layer${open ? " open" : ""}`, "data-sh-layer": layer.id },
      h("button", { type: "button", class: "sh2-layer-head", "aria-expanded": String(open), "data-sh-layer-toggle": layer.id, onclick: () => shToggleLayer(layer.id, defaultOpen) },
        num ? h("span", { class: "sh2-num", "aria-hidden": "true" }, num) : null,
        h("span", { class: "sh2-layer-main" }, h("span", { class: "sh2-layer-name" }, h("b", {}, name), chip), layer.goal ? h("small", {}, layer.goal) : null),
        h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      open ? h("div", { class: "sh2-layer-body" },
        shLayerFacts(layer),
        hostGuard ? shHostGuardBoard(hostGuard) : null,
        uiReview ? shUiReviewBoard(uiReview, { compact: true }) : null,
        metricBoard ? shMetricBoard(metricBoard.metrics, { uiReview: metricBoard.uiReview }) : null,
        mine.length ? [h("p", { class: "sh2-subh" }, _t("定时任务")), h("div", { class: "settings-run-list settings-task-list" }, mine.map(shTaskRow))] : null,
        planned.length ? [h("p", { class: "sh2-subh" }, _t("待接入")), h("div", { class: "settings-run-list settings-task-list settings-task-planned" }, planned.map(shPlannedRow))] : null,
        foot) : null);
  }
  function shLayersPage() {
    const s = state();
    const data = s.shOverview;
    // 任务行要先能报「上次什么时候跑的」：两个快照随这一页一起读（只读、轻量）
    if (!s.errorStatsLoaded) { s.errorStatsLoaded = true; void loadErrorStats(); }
    if (!s.codexResetLoaded) { s.codexResetLoaded = true; void loadCodexReset(); }
    if (!data) return [s.shError ? h("div", { class: "settings-run-empty", role: "status" }, s.shError) : skeletonRows(6, _t("正在读取六层…"))];
    const tasks = shTaskList(data);
    const layers = shLayers();
    const odd = tasks.filter((t) => t.status === "unknown").length;
    const planned = layers.reduce((n, l) => n + (l.planned || []).length, 0);
    const unlayered = tasks.filter((t) => !t.layer);
    if (s.shLayerFocus) {
      const target = s.shLayerFocus;
      s.shLayerFocus = "";
      requestAnimationFrame(() => document.querySelector(`[data-sh-layer="${target}"]`)?.scrollIntoView({ block: "start", behavior: "instant" }));
    }
    return [
      h("p", { class: "sh2-lead" }, _t("一层只回答一个问题："), h("b", {}, _t("坏了靠什么弄回来")), _t("。")),
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("六层")), h("span", {}, _t("{length} 个任务", { length: tasks.length }), odd ? [" · ", h("b", { class: "bad" }, _t("{odd} 个未确认", { odd }))] : null, planned ? _t(" · {planned} 项待接入", { planned }) : "")),
      h("div", { class: "sh2-layers-list", "data-self-heal-tasks": "" },
        layers.length ? layers.map((l) => shLayerCard(l, tasks, data.boards || [])) : h("div", { class: "settings-run-list settings-task-list" }, tasks.map(shTaskRow)),
        layers.length && unlayered.length ? h("section", { class: "card sh2-layer open", "data-sh-layer": "unlayered" },
          h("div", { class: "sh2-layer-head static" }, h("span", { class: "sh2-layer-main" }, h("b", {}, _t("未分层")), h("small", {}, _t("还没归到任何一层：先照常跑，等确认它该归哪层再登记。"))), shPill(_t("{length} 个任务", { length: unlayered.length }), "")),
          h("div", { class: "sh2-layer-body" }, h("div", { class: "settings-run-list settings-task-list" }, unlayered.map(shTaskRow)))) : null),
    ];
  }

  /** 架构弹层里的板块格（点一格关弹层进板块详情）。 */
  function shBoardCell(b, tasks) {
    const last = b.lastCheck;
    const mine = tasks.filter((t) => (t.board || "other") === b.id).length;
    const sub = !b.collector
      ? (b.id === "other" ? _t("{mine} 个夜间任务挂在这里 · 只展示运行状态", { mine }) : _t("采集还没接入（二期补埋点），暂时没有检查记录"))
      : last ? _t("上次检查 {v1} · 覆盖 {v2} 条报错 · {length} 条结论", { v1: beijing(last.startedAt), v2: last.scanned ?? 0, length: (last.findingIds || []).length }) : _t("还没有检查记录");
    const pill = !b.collector ? shPill(b.id === "other" ? _t("不自动修复") : _t("待接入"), "")
      : b.open ? shPill(_t("{open} 条等你决定", { open: b.open }), "warn") : last?.status === "failed" ? shPill(_t("检查失败"), "bad") : last ? shPill(_t("无待处理"), "ok") : shPill(_t("未检查"), "");
    return h("a", { class: "settings-sh-board", href: `#/settings/selfheal/${b.id}`, "data-sh-board": b.id },
      h("span", { class: "settings-sh-board-top" }, h("b", {}, b.name), pill),
      h("small", {}, sub));
  }

  /* ------------------------------ 二级：板块与检查策略（列表） ------------------------------ */
  /** 一行一个板块：状态点、名字、上次检查、待决定数；点进去看检查策略 / 屏蔽规则 / 检查历史。 */
  function shBoardRow(b, tasks) {
    const last = b.lastCheck;
    const mine = tasks.filter((t) => (t.board || "other") === b.id).length;
    const tone = !b.collector ? "none" : b.open ? "warn" : last?.status === "failed" ? "bad" : last ? "ok" : "none";
    const sub = !b.collector
      ? (b.id === "other" ? _t("没有对应板块的夜间任务，只展示运行状态（{mine} 个任务）", { mine }) : _t("采集还没接入（二期补埋点），暂时没有检查记录"))
      : b.open || last?.status === "failed" ? `${last ? _t("{v1} 查 {v2} 条", { v1: beijing(last.startedAt), v2: last.scanned ?? 0 }) : _t("还没有检查记录")}`
      : b.description;
    const right = b.open ? shPill(_t("{open} 条等你决定", { open: b.open }), "warn")
      : last?.status === "failed" ? shPill(_t("检查失败"), "bad")
      : last ? h("span", { class: "sh2-bd-time" }, beijing(last.startedAt)) : null;
    return h("a", { class: `sh2-bd${b.collector ? "" : " dim"}`, href: `#/settings/selfheal/${b.id}`, "data-sh-board": b.id },
      h("span", { class: `sh2-dot ${tone}`, "aria-hidden": "true" }),
      h("span", { class: "sh2-bd-main" }, h("b", {}, b.name), h("small", {}, sub)),
      right, h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›"));
  }
  function shBoardsPage() {
    const s = state();
    const data = s.shOverview;
    if (!data) return [s.shError ? h("div", { class: "settings-run-empty", role: "status" }, s.shError) : skeletonRows(6, _t("正在读取板块…"))];
    const boards = data.boards || [];
    const tasks = shTaskList(data);
    const wait = boards.filter((b) => b.collector && b.open);
    const calm = boards.filter((b) => b.collector && !b.open);
    const rest = boards.filter((b) => !b.collector);
    const group = (label, list, attr) => list.length ? [h("p", { class: "sh2-lbl" }, label), h("div", { class: "card sh2-bds", ...(attr ? { [attr]: "" } : {}) }, list.map((b) => shBoardRow(b, tasks)))] : null;
    return [
      h("p", { class: "sh2-lead" }, _t("报错按归属分成 "), h("b", {}, _t("{length} 个板块", { length: boards.filter((b) => b.collector).length })), _t("，只服务「报错自愈」。")),
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("板块")), h("span", {}, wait.length ? [h("b", { class: "warn" }, _t("{length} 个有待决定", { length: wait.length })), _t(" · {length} 个正常", { length: calm.length })] : _t("{length} 个正常", { length: calm.length }))),
      h("div", { "data-self-heal-boards": "" }, group(_t("有待决定"), wait), group(_t("无待处理"), calm), group(_t("不参与自动修复"), rest)),
    ];
  }

  /* ------------------------------ 一级首页 ------------------------------ */
  function shIcon(svg) {
    const box = document.createElement("span");
    box.className = "sh2-entry-icon";
    box.setAttribute("aria-hidden", "true");
    box.innerHTML = svg.replace("<svg ", '<svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ');
    return box;
  }
  /** 页尾「了解更多」：日报、六层与定时任务、板块与检查策略、架构图四个入口；待决定数不在这里重复。 */
  function shManage(data, tasks, boards) {
    const odd = tasks.filter((t) => t.status === "unknown").length;
    const planned = shLayers().reduce((n, l) => n + (l.planned || []).length, 0);
    const main = (name, sub) => h("span", { class: "sh2-entry-main" }, h("b", {}, name), h("small", {}, sub));
    const entry = (href, attr, icon, name, sub) => h("a", { class: "sh2-entry", href, [attr]: "" }, shIcon(icon), main(name, sub), shChev());
    return h("section", { class: "sh2-manage", "data-self-heal-board-card": "" },
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("了解更多"))),
      h("div", { class: "card sh2-entries" },
        entry("#/settings/selfheal/daily", "data-sh-daily-entry", '<svg viewBox="0 0 24 24"><rect x="5" y="4" width="14" height="16" rx="2"/><path d="M9 9h6M9 13h6M9 17h3"/></svg>', _t("自愈日报"),
          _t("每天早上 9 点一份 · 含每日预算")),
        entry(SH_LAYERS_HREF, "data-self-heal-layers-entry", '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>', _t("六层与定时任务"),
          [_t("{n} 个任务按六层归", { n: tasks.length }), odd ? _t("{n} 个未确认", { n: odd }) : "", planned ? _t("{n} 项待接入", { n: planned }) : "", _t("含指标明细与 UI 巡检记录")].filter(Boolean).join(" · ")),
        entry("#/settings/selfheal/boards", "data-self-heal-boards-entry", '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>', _t("板块与检查策略"),
          _t("{n} 个板块 · 分析模型与屏蔽规则", { n: boards.filter((b) => b.collector).length })),
        h("button", { type: "button", class: "sh2-entry", "data-self-heal-arch": "", "aria-haspopup": "dialog", onclick: () => openSelfHealArch() },
          shIcon('<svg viewBox="0 0 24 24"><rect x="3.8" y="4.2" width="16.4" height="3.8" rx="1.9"/><rect x="3.8" y="10.1" width="16.4" height="3.8" rx="1.9"/><rect x="3.8" y="16" width="10" height="3.8" rx="1.9"/></svg>'),
          main(_t("自愈架构图"), _t("六个层怎么分工、一晚怎么跑")), shChev())));
  }

  function selfHealHome() {
    const s = state();
    const data = s.shOverview;
    // 任务行要先能报「上次什么时候跑的」：两个快照随首页一起读（只读、轻量），不展开也会显示。
    if (!s.errorStatsLoaded) { s.errorStatsLoaded = true; void loadErrorStats(); }
    if (!s.codexResetLoaded) { s.codexResetLoaded = true; void loadCodexReset(); }
    if (!data) return [s.shError ? h("div", { class: "settings-run-empty", role: "status" }, s.shError) : skeletonRows(6, _t("正在读取自愈状态…"))];
    const running = !!data.running || !!s.shStarting;
    const tasks = shTaskList(data);
    const boards = data.boards || [];
    return [h("div", { class: "sh3-home", "data-sh-home": "" },
      // 旧数据迁移只在没迁过时才冒出来；迁完这一条就不再出现
      data.migratedAt ? null : h("section", { class: "card sh2-notice", "data-self-heal-legacy": "" },
        h("span", { class: "sh2-notice-main" }, h("b", {}, _t("旧的「平台 / debug」待办还没迁入")), h("small", {}, _t("一次性：先备份、再删待办，把还能用的线索转成自愈结论。"))),
        h("button", { type: "button", class: "btn small", "data-self-heal-migrate": "", disabled: !!s.shBusy, onclick: () => void shAct("migrate", () => api("/api/self-heal/migrate-debug", { method: "POST", body: "{}" }), _t("旧的 debug 待办已迁入自愈，原待办已删除（备份 JSON 已保存）")) }, _t("迁入"))),
      shHero(data, running),
      // 手机一列；电脑端两栏：左边「现在怎么样 / 修得怎么样」，右边「体检记录 / 了解更多」
      h("div", { class: "sh3-cols" },
        h("div", { class: "sh3-col" }, shNowCard(data, running), shFixEffect(data)),
        h("div", { class: "sh3-col" }, shRecordList(data), shManage(data, tasks, boards))))];
  }

  /* ------------------------------ 自愈日报与每日预算 ------------------------------ */
  /** 「今日 $0.12 / $1 · 会话 2 / 6」：日报页的预算卡用；首页「修得怎么样」只写花费那一半。 */
  function shBudgetLine(b) {
    if (!b?.usd || !b?.sessions) return "";
    return _t("今日 ${v1} / ${limit} · 会话 {used} / {v4}", { v1: Number(b.usd.spent || 0).toFixed(2), limit: b.usd.limit, used: b.sessions.used, v4: b.sessions.limit });
  }
  const SH_DAILY_KINDS = [
    ["decide", _t("要你拍板")],
    ["reverted", _t("上线后出了问题，已自动撤回")],
    ["recurred", _t("修过又出现，正在换办法")],
    ["fixed", _t("修好了")]
  ];
  /** 效果观察在日报里的状态标签（和服务端 WATCH_LABEL 同义，这里是短标签） */
  const SH_WATCH_TAG = { observing: _t("观察中"), met: _t("达到预期"), missed: _t("未达预期"), "needs-human": _t("等你决定"), closed: _t("观察已关闭") };
  function shDailyWatches(r) {
    const list = r.watches || [];
    if (!list.length) return null;
    return h("section", { class: "sh2-daily-group", "data-sh-daily-kind": "watch" },
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("效果观察")), h("span", {}, _t("{n} 条", { n: list.length }))),
      h("ul", { class: "card sh2-daily-list" }, list.map((w) => h("li", { "data-sh-daily-watch": w.id, "data-status": w.status },
        h("div", { class: "sh2-daily-head" }, h("b", {}, w.title),
          h("span", { class: "sh2-tags" }, w.fresh ? h("span", { class: "sh2-tag acc" }, _t("新")) : null, h("span", { class: "sh2-tag" }, w.followUp?.label ? _t(w.followUp.label) : SH_WATCH_TAG[w.status] || w.status))),
        h("p", {}, w.text)))));
  }
  function shDailyPage() {
    const s = state();
    const d = s.shDaily;
    if (!d) return [s.shDailyError ? h("div", { class: "settings-run-empty", role: "status" }, s.shDailyError) : skeletonRows(4, _t("正在读取自愈日报…"))];
    const reports = d.reports || [];
    const pick = reports.find((r) => r.date === s.shDailyPick) || reports[0];
    return [
      s.shMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.shMessage) : null,
      pick ? shDailyReport(pick, reports) : h("section", { class: "card settings-card", "data-sh-daily-empty": "" },
        h("div", { class: "settings-run-empty" }, _t("还没有日报。每天北京时间 9 点发一份，告诉你修好了什么、哪些要你拍板。"))),
      shBudgetCard(d.budget),
    ].filter(Boolean);
  }
  function shDailyReport(r, reports) {
    const s = state();
    const count = (kind) => r.items.filter((i) => i.kind === kind).length + (r.more?.[kind] || 0);
    const decide = count("decide"), reverted = count("reverted");
    const tone = reverted ? "bad" : decide ? "warn" : "ok";
    const span = _t("{v1} 到 {v2}", { v1: shDayFmt.format(new Date(r.from)), v2: shDayFmt.format(new Date(r.to)) });
    const cell = (n, label, cls) => h("div", { class: cls || "", "data-sh-daily-stat": label }, h("b", {}, String(n || 0)), h("span", {}, label));
    // 「要你拍板」的数字也能点：去「等你决定」页（现在已经没有要处理的就不可点）
    const decideCell = (n, label) => n && (!s.shPending?.findings || s.shPending.findings.length)
      ? h("a", { class: "w", href: "#/settings/selfheal/pending", "data-sh-daily-stat": label, "aria-label": _t("{label} {n} 件，去处理", { label, n }) }, h("b", {}, String(n)), h("span", {}, label, shChev()))
      : cell(n, label, n ? "w" : "");
    const picker = reports.length > 1 ? h("label", { class: "sh-field sh2-daily-pick" }, h("span", {}, _t("看哪天的")),
      h("select", { "aria-label": _t("选择日报日期"), "data-sh-daily-pick": "", onchange: (ev) => { state().shDailyPick = ev.target.value; renderMain(); } },
        reports.map((x) => h("option", { value: x.date, selected: x.date === r.date }, (!window.i18n || window.i18n.locale() === "zh-CN" ? `${x.date.slice(5).replace("-", " 月 ")} 日` /* i18n-ok: 只在中文界面用 */ : new Date(`${x.date}T00:00:00Z`).toLocaleDateString(window.i18n.intl(), { timeZone: "UTC", month: "short", day: "numeric" })))))) : null;
    // 「要你拍板」对照现在的「等你决定」清单：还在等的整行可点、直达那张卡；已经处理过的标灰、不再跳转（清单没读到时都当还在等）
    const live = s.shPending?.findings ? new Set(s.shPending.findings.map((f) => f.id)) : null;
    const liveTotal = live ? live.size : decide;
    const pendingHref = "#/settings/selfheal/pending";
    const decideRow = (i) => {
      const head = (tag) => h("div", { class: "sh2-daily-head" }, h("b", {}, i.title),
        h("span", { class: "sh2-tags" }, i.fresh && tag !== "done" ? h("span", { class: "sh2-tag acc" }, _t("新")) : null, h("span", { class: "sh2-tag" }, tag === "done" ? _t("已处理") : i.area), tag === "go" ? shChev() : null));
      if (live && !live.has(i.findingId)) return h("li", { class: "sh2-daily-done", "data-sh-daily-item": i.findingId, "data-sh-daily-done": "" }, head("done"), h("p", {}, i.text));
      return h("li", { class: "sh2-daily-row", "data-sh-daily-item": i.findingId },
        h("a", { class: "sh2-daily-link", href: `${pendingHref}?focus=${encodeURIComponent(i.findingId)}`, "data-sh-daily-go": i.findingId }, head("go"), h("p", {}, i.text)));
    };
    const sections = SH_DAILY_KINDS.map(([kind, label]) => {
      const items = r.items.filter((i) => i.kind === kind);
      if (!items.length) return null;
      const more = r.more?.[kind] || 0;
      const isDecide = kind === "decide";
      return h("section", { class: "sh2-daily-group", "data-sh-daily-kind": kind },
        h("div", { class: "sh2-sec" }, h("h2", {}, label), h("span", {}, _t("{v1} 件", { v1: items.length + more }))),
        h("ul", { class: "card sh2-daily-list" }, items.map((i) => isDecide ? decideRow(i) : h("li", { "data-sh-daily-item": i.findingId },
          h("div", { class: "sh2-daily-head" }, h("b", {}, i.title), h("span", { class: "sh2-tags" }, i.fresh ? h("span", { class: "sh2-tag acc" }, _t("新")) : null, h("span", { class: "sh2-tag" }, i.area))),
          h("p", {}, i.text))),
          more ? h("li", { class: "sh2-daily-more" }, h("p", {}, _t("还有 {more} 件没列出来", { more }))) : null),
        isDecide ? (liveTotal
          ? h("a", { class: "btn primary sh2-daily-cta", href: pendingHref, "data-sh-daily-cta": "" }, _t("去处理全部 {n} 件", { n: liveTotal }))
          : h("p", { class: "sh2-daily-cleared", role: "status", "data-sh-daily-cleared": "" }, _t("这些事都已处理完"))) : null);
    });
    const notes = [
      r.weekly ? _t("这周还有 {total} 件等你决定{v2}。", { total: r.weekly.total, v2: r.weekly.stale ? _t("，其中 {stale} 件等了超过 7 天", { stale: r.weekly.stale }) : "" }) : "",
      r.dropped ? _t("另外 {dropped} 件 AI 判断不用修或这次先放下了（次数翻倍或再出现会重新看）。", { dropped: r.dropped }) : "",
      r.tests || "",
      r.memoryAlign || "",
      r.budget ? _t("{v1} 花了 ${v2}（预算 ${limit}），开了 {sessions} / {sessionLimit} 个修复会话{v6}。", { v1: shDay(`${r.budget.date}T12:00:00+08:00`), v2: Number(r.budget.spent).toFixed(2), limit: r.budget.limit, sessions: r.budget.sessions, sessionLimit: r.budget.sessionLimit, v6: r.budget.deferred ? _t("，{deferred} 件排到了第二天", { deferred: r.budget.deferred }) : "" }) : "",
    ].filter(Boolean);
    return [
      h("section", { class: "card sh2-hero", "data-sh-daily": r.date },
        h("div", { class: "sh2-hero-main" },
          h("div", {},
            h("h2", { class: "sh2-hero-title" }, h("span", { class: `sh2-dot ${tone}`, "aria-hidden": "true" }), r.headline),
            h("p", { class: "sh2-hero-sub" }, _t("说的是 {span}（北京时间）", { span }))),
          picker),
        h("div", { class: "sh2-stats sh3-stats-links" }, cell(count("fixed"), _t("修好")), decideCell(decide, _t("要你拍板")), cell(r.inProgress, _t("正在修")), cell(r.queued, _t("排到明天")))),
      ...sections,
      shDailyWatches(r),
      notes.length ? h("ul", { class: "sh2-daily-notes", "data-sh-daily-notes": "" }, notes.map((t) => h("li", {}, t))) : null,
    ].filter(Boolean);
  }
  /** 每日预算：今天用了多少；点「调整」就地改三个数。超出的事排到第二天，不会交给你。 */
  function shBudgetCard(b) {
    const s = state();
    const set = b?.settings || { usdPerDay: 1, sessionsPerDay: 6, quotaReservePct: 40 };
    const draft = s.shBudgetDraft;
    const field = (key, label, hint, attrs) => h("label", { class: "sh-field" }, h("span", {}, label),
      h("input", { type: "number", inputmode: "decimal", "data-sh-budget": key, value: String(draft[key]), ...attrs, oninput: (ev) => { draft[key] = ev.target.value; } }),
      h("small", { class: "muted" }, hint));
    const save = () => {
      const body = { usdPerDay: Number(draft.usdPerDay), sessionsPerDay: Number(draft.sessionsPerDay), quotaReservePct: Number(draft.quotaReservePct) };
      if (Object.values(body).some((v) => !Number.isFinite(v))) { s.shMessage = _t("预算要填数字"); renderMain(); return; }
      void shAct("budget", async () => { await api("/api/self-heal/budget", { method: "PUT", body: JSON.stringify(body) }); s.shBudgetDraft = null; }, _t("每日预算已保存"));
    };
    return h("section", { class: "card settings-card", "data-sh-budget-card": "" },
      h("div", { class: "settings-card-head" },
        h("div", {}, h("h2", {}, _t("每日预算")), h("p", { class: "muted small" }, _t("北京时间 0 点重置。用完了，剩下的问题排到第二天自动处理，不会交给你；当天只提醒一次。")))),
      h("dl", { class: "sh-facts" },
        h("dt", {}, _t("今天")), h("dd", { "data-sh-budget-today": "" }, shBudgetLine(b) || _t("还在读")),
        h("dt", {}, _t("模型调用费")), h("dd", {}, _t("每天最多 ${usdPerDay}", { usdPerDay: set.usdPerDay })),
        h("dt", {}, _t("修复会话")), h("dd", {}, _t("每天最多 {sessionsPerDay} 个", { sessionsPerDay: set.sessionsPerDay })),
        h("dt", {}, _t("订阅额度")), h("dd", {}, _t("Claude / Codex 等用到 {v1}% 就停，给你留 {quotaReservePct}%", { v1: 100 - set.quotaReservePct, quotaReservePct: set.quotaReservePct }))),
      draft ? null : h("div", { class: "settings-run-actions" },
        h("button", { type: "button", class: "btn small", "data-sh-budget-edit": "", disabled: !!s.shBusy, onclick: () => { s.shBudgetDraft = { ...set }; renderMain(); } }, _t("调整预算"))),
      draft ? h("div", { class: "sh2-budget-form" },
        h("div", { class: "sh-fields" },
          field("usdPerDay", _t("每天模型调用费（美元）"), _t("0.1 到 20"), { min: "0.1", max: "20", step: "0.1" }),
          field("sessionsPerDay", _t("每天修复会话（个）"), _t("0 到 30，0 = 暂停自动修"), { min: "0", max: "30", step: "1", inputmode: "numeric" }),
          field("quotaReservePct", _t("订阅额度给你留（%）"), _t("0 到 90"), { min: "0", max: "90", step: "5", inputmode: "numeric" })),
        h("div", { class: "settings-run-actions" },
          h("button", { type: "button", class: "btn small", "data-sh-budget-cancel": "", onclick: () => { s.shBudgetDraft = null; renderMain(); } }, _t("取消")),
          h("button", { type: "button", class: "btn small primary", "data-sh-budget-save": "", disabled: !!s.shBusy, onclick: save }, s.shBusy === "budget" ? _t("保存中…") : _t("保存")))) : null);
  }

  /**
   * 首页「修得怎么样」：近 N 天上线的修复里，多少观察期满没再出现（自己修好）、多少还在观察、多少又出现了；
   * 下面一行灰字带上近 7 天的检测量和今日预算（原来在顶部卡里各占一格 / 一行）。
   */
  function shFixEffect(data) {
    const e = data.fixEffect || null;
    const scanned = shWindowTotals(shRounds()).scanned;
    const usd = data.budget?.usd;
    if (!e && !scanned && !usd) return null;
    const cell = (n, label, key, cls) => h("div", { class: cls || "", "data-sh-effect": key }, h("b", {}, String(n || 0)), h("span", {}, label));
    const tail = [scanned ? _t("近 7 天共检测 {n} 条", { n: scanned }) : "", usd ? _t("今日预算 ${spent} / ${limit}", { spent: Number(usd.spent || 0).toFixed(2), limit: usd.limit }) : ""].filter(Boolean).join(" · ");
    return h("section", { class: "sh2-effect", "data-sh-fix-effect": "" },
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("修得怎么样")), e ? h("span", {}, _t("近 {n} 天上线的修复", { n: e.days })) : null),
      h("div", { class: "card sh2-effect-card" },
        h("div", { class: "sh2-stats sh2-effect-stats" }, cell(e?.verified, _t("自己修好"), "verified"), cell(e?.observing, _t("上线观察中"), "observing"), cell(e?.recurred, _t("复发"), "recurred", e?.recurred ? "r" : "")),
        h("p", { class: "sh2-effect-note" }, _t("观察满 7 天没再出现才算修好，复发的会自动重开。"), tail ? h("span", { "data-sh-effect-tail": "" }, tail) : null)));
  }

  /** 二级：板块详情。 */
  function shStrategyCard(b, d) {
    const s = state();
    const model = d.settings?.model || "", effort = d.settings?.effort || "";
    const current = SH_MODELS.find((m) => m.id === model) || SH_MODELS[0];
    const save = (patch) => shAct("settings", () => api(`/api/self-heal/boards/${encodeURIComponent(b.id)}/settings`, { method: "PUT", body: JSON.stringify({ model, effort, ...patch }) }), _t("已保存"));
    const rows = [
      [_t("覆盖范围"), b.collector ? _t("程序化采集上次检查至今该板块的全部报错；跑一段时间后，可以屏蔽无关紧要的报错类型或规则。") : _t("这个板块的报错采集还没有接入（二期补埋点），暂时没有检查记录。")],
      [_t("执行频率"), _t("每天北京时间 {v1}:{v2}", { v1: s.shOverview?.scheduleHour ?? 3, v2: String(s.shOverview?.scheduleMinute ?? 0).padStart(2, "0") })],
      [_t("自检策略"), _t("用户看不到的修复：自动修，按实际改动核对后自动上线，上线后 24 小时内出现相关新报错就自动撤回。界面 / 流程改动：几个 AI 评审一致认可就自动做，意见不一致才交给你。登录与权限、密钥、门禁与基线这类安全红线：一律交给你。每天有预算上限，超出的排到第二天。")],
    ];
    return h("section", { class: "card settings-card", "data-sh-strategy": b.id },
      h("div", { class: "settings-card-head" }, h("div", {}, h("h2", {}, _t("检查策略")), h("p", { class: "muted small" }, b.description))),
      h("dl", { class: "sh-facts" }, rows.map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
      b.autoFix ? h("div", { class: "sh-fields" },
        h("label", { class: "sh-field" }, h("span", {}, _t("分析模型")),
          h("select", { "aria-label": _t("分析模型"), "data-sh-model": "", disabled: !!s.shBusy,
            onchange: (ev) => { const next = SH_MODELS.find((m) => m.id === ev.target.value) || SH_MODELS[0]; void save({ model: ev.target.value, effort: next.efforts.includes(effort) ? effort : "" }); } },
            SH_MODELS.map((m) => h("option", { value: m.id, selected: m.id === model }, m.label)))),
        h("label", { class: "sh-field" }, h("span", {}, _t("推理强度")),
          h("select", { "aria-label": _t("推理强度"), "data-sh-effort": "", disabled: !!s.shBusy, onchange: (ev) => void save({ effort: ev.target.value }) },
            h("option", { value: "", selected: !effort }, _t("默认（高）")),
            current.efforts.map((e) => h("option", { value: e, selected: e === effort }, SH_EFFORT[e] || e))))) : h("p", { class: "muted small" }, _t("这个板块不参与自动修复，没有模型策略。")));
  }
  function shIgnoreCard(b, d) {
    const s = state();
    const rules = d.ignore || [];
    const input = h("input", { type: "text", class: "sh-ignore-input", "data-sh-ignore-input": "", placeholder: _t("要屏蔽的报错关键词（至少 3 个字）"), maxlength: "200", "aria-label": _t("屏蔽关键词"),
      onkeydown: (ev) => { if (ev.key === "Enter") { ev.preventDefault(); add(); } } });
    const add = () => {
      const match = input.value.trim();
      if (match.length < 3) { s.shMessage = _t("屏蔽关键词至少 3 个字"); renderMain(); return; }
      void shAct("ignore", () => api(`/api/self-heal/boards/${encodeURIComponent(b.id)}/ignore`, { method: "POST", body: JSON.stringify({ match }) }), _t("已屏蔽，之后的检查不再理会这类报错"));
    };
    return h("section", { class: "card settings-card", "data-sh-ignore": b.id },
      h("div", { class: "settings-card-head" }, h("div", {}, h("h2", {}, _t("屏蔽规则")), h("p", { class: "muted small" }, _t("命中关键词的报错（按指纹或标题匹配）不再形成结论，只在检查里计数。随时可以恢复。")))),
      rules.length ? h("ul", { class: "sh-rules" }, rules.map((r) => h("li", { "data-sh-rule": r.id },
        h("span", { class: "sh-rule-text" }, h("code", {}, r.match), r.reason ? h("small", { class: "muted" }, ` ${r.reason}`) : null),
        h("button", { type: "button", class: "btn small", disabled: !!s.shBusy, onclick: () => void shAct("ignore", () => api(`/api/self-heal/ignore/${encodeURIComponent(r.id)}`, { method: "DELETE" }), _t("已恢复这类报错的检查")) }, _t("恢复"))))) : h("p", { class: "muted small" }, _t("还没有屏蔽任何报错。")),
      h("div", { class: "sh-ignore-add" }, input, h("button", { type: "button", class: "btn small", disabled: !!s.shBusy, onclick: add }, _t("屏蔽"))));
  }
  /** 板块详情里的夜间任务：清单统一在自愈首页，这里只留归属说明和入口。 */
  function shTasksCard(d) {
    const tasks = d.tasks || [];
    return h("section", { class: "card settings-card", "data-sh-tasks": "" },
      h("div", { class: "settings-card-head" }, h("div", {}, h("h2", {}, _t("夜间任务")),
        h("p", { class: "muted small" }, tasks.length
          ? _t("这个板块有 {length} 个定时任务（{v2}）。运行历史和状态在「六层与定时任务」里看。", { length: tasks.length, v2: tasks.map((t) => `${t.name} ${shScheduleText(t.schedule)}`).join(_t("、")) })
          : _t("没有定时任务归到这个板块。")))),
      h("a", { class: "btn small", href: "#/settings/selfheal/layers" }, _t("看六层与定时任务")));
  }
  /** 影响面一句话：人决定「先修哪条」时最需要这个（以前只写在分析过程的文字里）。 */
  function shImpactText(f) {
    const i = f.impact;
    if (!i || !i.occurrences) return "";
    const bits = [_t("出现 {occurrences} 次", { occurrences: i.occurrences })];
    if (i.sessions) bits.push(_t("{sessions} 个浏览会话", { sessions: i.sessions }));
    if (i.runtimeCount) bits.push(_t("{runtimeCount} 个 runtime", { runtimeCount: i.runtimeCount }));
    if (i.firstSeen) bits.push(_t("{v1} 起", { v1: String(i.firstSeen).slice(5, 10) }));
    return _t("影响：{v1}", { v1: bits.join(_t("，")) });
  }

  /** 分析账一句话：收益（次数 × 单次损耗档）÷ 投入档 = ROI，名额按它排。 */
  function shRoiText(f) {
    const r = f.roi;
    if (!r) return "";
    const benefit = _t("收益 {benefit}（{occurrences} 次 × 损耗档 {lossTier}）", { benefit: r.benefit, occurrences: r.occurrences, lossTier: r.lossTier });
    if (r.costTier === undefined || r.roi === undefined) return _t("分析账：{benefit}，还没判投入", { benefit });
    const costName = { 1: _t("小"), 2: _t("中"), 4: _t("大") }[r.costTier] || String(r.costTier);
    return _t("分析账：{benefit}÷ 投入 {costTier}（{costName}{v4}）= ROI {roi}", { benefit, costTier: r.costTier, costName, v4: r.costReason ? `：${r.costReason}` : "", roi: r.roi });
  }

  function shFinding(f, boardId) {
    const s = state();
    const [label, tone] = shStateOf(f);
    const resultOpen = !!s.shOpen?.[`r:${f.id}`], analysisOpen = !!s.shOpen?.[`a:${f.id}`], kidsOpen = !!s.shOpen?.[`k:${f.id}`];
    const kids = f.children || [];
    const pending = f.result === "awaiting-human" || f.result === "failed";
    const sessionTask = shLatestSession(f);
    const busy = (k) => s.shBusy === `${k}:${f.id}`;
    // 失败提示就放在这颗按钮下面（页面顶部那条提示在手机上早就滑过去了）
    const failure = s.shErrorFor === f.id ? s.shMessage : "";
    return h("li", { class: `sh-finding${resultOpen ? " open" : ""}`, "data-sh-finding": f.id, "data-sh-result": f.result },
      h("div", { class: "sh-finding-head" },
        h("span", { class: "sh-finding-title" }, f.title),
        h("button", { type: "button", class: `ru2-pill sh-result-btn${tone ? ` ${tone}` : ""}`, "data-sh-result-btn": "", "aria-expanded": String(resultOpen), onclick: () => shToggle(`r:${f.id}`) }, label, h("span", { class: "sh-chev", "aria-hidden": "true" }, "›"))),
      h("p", { class: "sh-conclusion" }, f.resultReason || f.conclusion),
      shImpactText(f) ? h("p", { class: "muted small", "data-sh-impact": "" }, shImpactText(f)) : null,
      shUiComparison(f),
      shRoiText(f) ? h("p", { class: "muted small", "data-sh-roi": "" }, shRoiText(f)) : null,
      kids.length ? h("div", { class: "sh-kids" },
        h("button", { type: "button", class: "sh-link", "data-sh-kids-btn": "", "aria-expanded": String(kidsOpen), onclick: () => shToggle(`k:${f.id}`) },
          _t("同类 {length} 条已并入{v2}", { length: kids.length, v2: kidsOpen ? _t("（收起）") : _t("，展开看原条目") })),
        kidsOpen ? h("ol", { class: "sh-analysis", "data-sh-kids": "" }, kids.map((k) => h("li", {}, k.title))) : null) : null,
      h("button", { type: "button", class: "sh-link", "data-sh-analysis-btn": "", "aria-expanded": String(analysisOpen), onclick: () => shToggle(`a:${f.id}`) }, analysisOpen ? _t("收起分析过程") : _t("分析过程")),
      analysisOpen ? h("ol", { class: "sh-analysis", "data-sh-analysis": "" }, (f.analysis || []).map((line) => h("li", {}, line))) : null,
      resultOpen ? h("div", { class: "sh-result-detail", "data-sh-result-detail": "" },
        h("h4", {}, _t("执行历史")),
        h("ul", { class: "sh-history" }, (f.history || []).length ? f.history.map((x) => h("li", {}, h("time", {}, beijing(x.at)), " ", (SH_RESULT[x.result] || [x.result])[0], " — ", x.reason)) : [h("li", { class: "muted" }, _t("还没有执行记录"))]),
        h("h4", {}, _t("关联任务")),
        h("ul", { class: "sh-task-links" }, (f.tasks || []).length ? f.tasks.map((t) => h("li", {},
          h("span", { class: "sh-task-type" }, SH_TASK[t.type] || t.type), " ",
          t.href ? h("a", { href: t.href }, t.label) : t.label,
          t.status ? h("small", { class: "muted" }, ` · ${t.status === "running" ? _t("进行中") : t.status === "done" ? _t("已结束") : t.status === "failed" ? _t("失败") : t.status}`) : null)) : [h("li", { class: "muted" }, _t("没有关联任务"))])) : null,
      f.deployReady ? h("div", { class: "sh-actions", "data-sh-deploy-actions": "" },
        h("button", { type: "button", class: "btn small primary", "data-sh-deploy": "", disabled: !!s.shBusy || shUiAcceptanceBlocked(f), "aria-busy": String(busy("deploy")), onclick: () => void shAct(`deploy:${f.id}`, () => api(`/api/self-heal/findings/${encodeURIComponent(f.id)}/deploy`, { method: "POST", body: "{}" }), _t("已让修复会话部署，过门禁后上线")) }, busy("deploy") ? _t("部署中…") : _t("确认部署")),
        h("button", { type: "button", class: "btn small", "data-sh-reject": "", disabled: !!s.shBusy, onclick: () => void shAct(`reject:${f.id}`, () => api(`/api/self-heal/findings/${encodeURIComponent(f.id)}/decision`, { method: "POST", body: JSON.stringify({ decision: "reject" }) }), _t("已放弃这个修复")) }, _t("不上线")),
        sessionTask ? h("a", { class: "sh-link", href: sessionTask.href, "data-sh-session-link": "" }, _t("查看修复会话 ›")) : null) :
      pending ? h("div", { class: "sh-actions" },
        h("button", { type: "button", class: "btn small primary", "data-sh-approve": "", disabled: !!s.shBusy || shUiPreviewBlocked(f), "aria-busy": String(busy("approve")), onclick: () => shDecide(f, "approve") }, busy("approve") ? _t("启动中…") : _t("批准修复")),
        h("button", { type: "button", class: "btn small", "data-sh-reject": "", disabled: !!s.shBusy, onclick: () => shDecide(f, "reject") }, _t("不修复")),
        h("button", { type: "button", class: "btn small", "data-sh-ignore-finding": "", disabled: !!s.shBusy, onclick: () => shIgnoreFinding(f) }, _t("以后忽略这类")),
        sessionTask ? h("a", { class: "sh-link", href: sessionTask.href, "data-sh-session-link": "" }, _t("查看修复会话 ›")) : null) : null,
      failure ? h("p", { class: "settings-run-note small", role: "alert", "data-sh-error": "" }, failure) : null);
  }
  function shCheckSummaryPill(c) {
    const fs = c.findings || [];
    const n = (r) => fs.filter((f) => f.result === r).length;
    if (c.status === "failed") return shPill(_t("检查失败"), "bad");
    if (n("awaiting-human") + n("failed")) return shPill(_t("待处理 {v1}", { v1: n("awaiting-human") + n("failed") }), "warn");
    if (n("fixing") + n("evaluating")) return shPill(_t("处理中"), "");
    return shPill(fs.length ? _t("已处理") : _t("无异常"), "ok");
  }
  function shCheck(c, boardId) {
    const s = state();
    const open = !!s.shOpen?.[`c:${c.id}`];
    const findings = c.findings || [];
    return h("div", { class: `settings-run-item${open ? " open" : ""}`, "data-sh-check": c.id },
      h("button", { type: "button", class: "settings-run-row", "aria-expanded": String(open), onclick: () => shToggle(`c:${c.id}`) },
        shCheckSummaryPill(c),
        h("span", { class: "settings-run-main" }, h("span", { class: "settings-run-title" }, _t("{v1} · {length} 条结论", { v1: RUN_TRIGGER[c.trigger] || _t("夜检"), length: findings.length })), h("span", { class: "settings-run-meta" }, _t("{v1} · 覆盖 {v2} 条报错{v3}{v4}", { v1: beijing(c.startedAt), v2: c.scanned ?? 0, v3: c.ignored ? _t(" · 屏蔽 {ignored} 条", { ignored: c.ignored }) : "", v4: c.costUsd ? ` · $${c.costUsd.toFixed(3)}` : "" }))),
        h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      open ? h("div", { class: "settings-run-detail" },
        h("p", { class: "settings-run-line" }, c.summary),
        findings.length ? h("ul", { class: "sh-findings" }, findings.map((f) => shFinding(f, boardId))) : null) : null);
  }
  function shHistoryCard(d) {
    const checks = d.checks || [];
    return h("section", { class: "card settings-card", "data-sh-history": "" },
      h("div", { class: "settings-card-head" }, h("div", {}, h("h2", {}, _t("检查历史")), h("p", { class: "muted small" }, _t("时间均为北京时间。点一次检查看分析结论；每条结论右侧是最终执行结果，点它看执行历史和任务，点「分析过程」看推理依据。")))),
      h("div", { class: "settings-run-list" }, checks.length ? checks.map((c) => shCheck(c, d.board.id)) : [h("div", { class: "settings-run-empty" }, d.board.collector ? _t("还没有检查记录，等今晚夜检或点上一页的「立即检查」。") : _t("这个板块的采集还没有接入，暂时没有检查记录。"))]));
  }
  /** 门禁 flaky 的只读状态块（方案 A）：隔离归门禁，这里只让人看见「现在放过了什么、什么时候恢复」。 */
  function shFlakyCard(flaky) {
    const file = (f) => String(f).split("/").pop().replace(/\.test\.ts$/, "").replace(/-browser$/, "");
    const quarantined = flaky.quarantined || [], released = flaky.released || [], redList = flaky.redList || [];
    const row = (file0, pill, tone, reason) => h("li", { class: "sh-flaky-row", "data-sh-flaky": file0 },
      shPill(pill, tone), h("span", { class: "sh-rule-text" }, h("code", {}, file(file0)), h("small", { class: "muted" }, ` ${reason}`)));
    const soon = quarantined.map((e) => e.expiresAt).filter(Boolean).sort()[0];
    const overdue = redList.filter((r) => r.overdue);
    const suspect = released.some((r) => r.suspectedRegression) || overdue.length > 0;
    const summary = (quarantined.length ? _t("已隔离 {length} 个自动检查{v2}", { length: quarantined.length, v2: soon ? _t(" · 最近到期 {v1}", { v1: beijing(soon) }) : "" }) : _t("目前没有被隔离的自动检查")) +
      (overdue.length ? _t(" · 已红清单 {n} 个超期", { n: overdue.length }) : "");
    return h("details", { class: "card sh2-flaky", "data-sh-flaky-card": "", ...(suspect ? { open: "" } : {}) },
      h("summary", {}, h("span", { class: `sh2-dot ${suspect ? "bad" : "ok"}`, "aria-hidden": "true" }), h("span", { class: "sh2-flaky-main" }, h("b", {}, _t("门禁自动隔离")), h("small", {}, summary)), h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      h("div", { class: "sh2-flaky-body" },
        h("p", { class: "muted small" }, _t("部署前的自动检查，近 {v1} 天有 {v2} 次「第一次没过、重跑才过」会被自动隔离：照常运行，但红了不再拦住上线，{v3} 天后到期恢复拦截。隔离本身全程自动，不需要你操作；同一个文件近 {FLAKY_REPEAT_DAYS} 天被隔离两次以上，说明放宽等待只是拖延，夜检会生成一条「改测试」的结论交给自愈处理。", { v1: flaky.windowDays ?? 7, v2: flaky.threshold ?? 3, v3: flaky.ttlDays ?? 14, FLAKY_REPEAT_DAYS })),
        quarantined.length ? h("ul", { class: "sh-flaky-list" }, quarantined.map((e) => row(e.file, _t("已隔离"), "",
          _t("北京时间 {v1} 到期{v2}", { v1: beijing(e.expiresAt), v2: e.runs ? _t(" · 隔离期间跑了 {runs} 次，{red} 次红", { runs: e.runs, red: e.red }) : "" }))))
          : h("p", { class: "muted small" }, _t("目前没有被隔离的自动检查。")),
        redList.length ? h("div", { "data-sh-red-list": "" }, h("p", { class: "muted small" }, _t("已红清单（线上本来就红，带红放行）")),
          h("ul", { class: "sh-flaky-list" }, redList.map((r) => row(r.file, r.overdue ? _t("已红超期") : _t("已红"), r.overdue ? "bad" : "warn",
            _t("已红 {v1}", { v1: beijing(new Date(r.since).toISOString()) }) + (r.owner ? _t(" · 负责会话 {v1}", { v1: r.owner }) : ""))))) : null,
        released.length ? h("div", {}, h("p", { class: "muted small" }, _t("最近恢复拦截的")),
          h("ul", { class: "sh-flaky-list" }, released.map((r) => row(r.file, r.suspectedRegression ? _t("疑似真问题") : _t("已恢复"), r.suspectedRegression ? "bad" : "ok",
            _t("北京时间 {v1} · {v2}", { v1: beijing(r.at), v2: r.reason === "expired" ? _t("到期恢复") : r.reason === "fixed" ? _t("测试已修好") : r.reason === "red-streak" ? _t("隔离期间连续红") : r.reason }))))) : null));
  }
  function selfHealBoard(id) {
    const s = state();
    const d = s.shBoards?.[id];
    if (!d) return [s.shBoardError ? h("div", { class: "settings-run-empty", role: "status" }, s.shBoardError) : skeletonRows(4, _t("正在读取板块…"))];
    const open = d.open || [];
    const last = (d.checks || [])[0];
    const bits = [d.board.description, last ? _t("上次检查 {v1}", { v1: beijing(last.startedAt) }) : _t("还没有检查记录"), last ? _t("覆盖 {v1} 条报错", { v1: last.scanned ?? 0 }) : "", last?.ignored ? _t("屏蔽 {ignored} 条", { ignored: last.ignored }) : ""].filter(Boolean);
    // 顺序按「你来这一页要干什么」：先决定、再看历史、最后才是很少改的策略与规则
    return [
      s.shMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.shMessage) : null,
      h("section", { class: "card sh2-bhero", "data-sh-board-hero": id },
        h("h2", { class: "sh2-hero-title" }, h("span", { class: `sh2-dot ${open.length ? "warn" : last?.status === "failed" ? "bad" : "ok"}`, "aria-hidden": "true" }), open.length ? _t("{length} 条等你决定", { length: open.length }) : last?.status === "failed" ? _t("上次检查失败") : _t("无待处理")),
        h("p", { class: "sh2-hero-sub" }, bits.join(" · "))),
      open.length ? shDecisionBlock(open, { subtitle: _t("批准就开修复会话，修完等你确认部署；判过不修的不会再自动开。") }) : null,
      h("div", { class: "sh2-quiet", "data-sh-merge-row": "" },
        h("span", {}, _t("同类报错被拆成很多条？")),
        h("button", { type: "button", class: "sh2-textbtn", "data-self-heal-merge": "", disabled: !!s.shBusy, onclick: () => void shAct("merge", () => api("/api/self-heal/findings/merge-clusters", { method: "POST", body: JSON.stringify({ board: id }) }), _t("已把同类结论合并成一条，原来的条目挂在下面")) }, _t("合并同类结论"))),
      shHistoryCard(d),
      h("div", { class: "sh2-sec" }, h("h2", {}, _t("检查策略与规则")), h("span", {}, _t("这个板块自己的设置"))),
      shStrategyCard(d.board, d), shIgnoreCard(d.board, d), d.flaky ? shFlakyCard(d.flaky) : null, shTasksCard(d),
    ].filter(Boolean);
  }
  function selfHealSection() {
    const s = state();
    const pendingRoute = shPendingRoute();
    const roundId = shRoundRoute();
    const board = shBoardRoute();
    const layersRoute = shLayersRoute(), boardsRoute = shBoardsRoute(), dailyRoute = shDailyRoute();
    const dayRoute = shDayRoute(), historyRoute = shHistoryRoute();
    const routeKey = shDiskRoute() ? "disk" : pendingRoute ? "pending" : dailyRoute ? "daily" : roundId ? `round:${roundId}` : layersRoute ? "layers" : boardsRoute ? "boards" : dayRoute ? `day:${dayRoute}` : historyRoute ? "history" : board ? `board:${board.id}` : "home";
    const routeChanged = s.shRouteKey !== routeKey;
    if (routeChanged) s.shBatch = null; // 批量模式只属于「等你决定」这一页，离开就退出
    s.shRouteKey = routeKey;
    if (shDiskRoute()) {
      if (routeChanged || !s.shDisk) void shDiskRequest();
      return [h("div", { class: "settings-selfheal" }, shDiskPage())];
    }
    const now = Date.now();
    // 进入或回到这一页时读一次（隔 15 秒内不重复读）
    if (now - (s.shLoadedAt || 0) > 15_000) {
      s.shMessage = "";
      void loadSelfHeal();
    } else if (!s.shOverview) {
      void loadSelfHeal();
    }
    // 二级页自己的数据按地址读：每次进入该二级页或超过 15 秒自动在后台拉最新，已有缓存先展示不闪烁。
    if (pendingRoute) {
      if (!s.shPending || routeChanged || now - (s.shPendingLoadedAt || 0) > 15_000) void loadSelfHealPending();
    } else if (dailyRoute) {
      if (!s.shDaily || routeChanged || now - (s.shDailyLoadedAt || 0) > 15_000) void loadSelfHealDaily();
      // 日报是早上的快照：对照现在的「等你决定」清单，已经处理过的那几条标「已处理」、不再跳转
      if (!s.shPending || routeChanged || now - (s.shPendingLoadedAt || 0) > 15_000) void loadSelfHealPending();
    } else if (roundId) {
      if (s.shRound?.round?.runId !== roundId || routeChanged || now - (s.shRoundLoadedAt?.[roundId] || 0) > 15_000) void loadSelfHealRound(roundId);
    } else if (board) {
      if (!s.shBoards?.[board.id] || routeChanged || now - (s.shBoardLoadedAt?.[board.id] || 0) > 15_000) void loadSelfHealBoard(board.id);
    }
    const body = pendingRoute ? shPendingPage() : dailyRoute ? shDailyPage() : roundId ? shRoundPage(roundId) : layersRoute ? shLayersPage() : boardsRoute ? shBoardsPage() : dayRoute ? shDayPage(dayRoute) : historyRoute ? shHistoryPage() : board ? selfHealBoard(board.id) : selfHealHome();
    // 修复会话独立于夜检运行；决定页持续同步，外部启动或结束会话也能及时反映。
    if (!s.shPoll && (s.shOverview?.running || pendingRoute || roundId || board)) {
      s.shPoll = setTimeout(() => {
        s.shPoll = 0;
        if (ui.view !== "settings" || section() !== "selfheal") return;
        void refreshSelfHeal();
      }, 3000);
    }
    return [h("div", { class: "settings-selfheal" }, body)];
  }

  /* ------------------------------ 运行时更新 ------------------------------ */
  /*
   * 页面分两级（docs/requirements/runtime-version-updates）：
   * - 一级 #/settings/runtimeupdates：每个组件一行，只回答「有没有新版、推不推荐升」；
   * - 二级 #/settings/runtimeupdates/<kind>：结论 + 点开才看收益 / 风险，再往下才是步骤与版本记录。
   * 检测沿用服务端：每天 09:00 + 手动；检测到更新后服务端自动分析，页面只轮询进度（分析要几十秒，接口不再同步等）。
   */
  const RU_VERDICT = { upgrade: [_t("建议升级"), "ok"], wait: [_t("建议观望"), "warn"], skip: [_t("暂不升级"), "bad"] };
  const RU_LEVEL = { high: _t("高"), medium: _t("中"), low: _t("低") };
  const RU_TRIGGER = { manual: _t("手动"), schedule: _t("定时"), "catch-up": _t("补跑") };
  const RU_AUTO_ENTRY = { scheduled: _t("已安排"), started: _t("已开始"), done: _t("已完成"), failed: _t("失败"), cancelled: _t("已取消") };
  const ruDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v).slice(5) : v ? beijing(v) : "");
  const ruWorking = (data) => !!data?.running || (data?.analyzing || []).length > 0;
  async function loadRuntimeUpdates() {
    const s = state();
    if (s.ruLoading) return;
    s.ruLoading = true;
    const wasRunning = !!s.runtimeUpdates?.running;
    try { s.runtimeUpdates = await api("/api/runtime-updates"); s.ruError = ""; }
    catch (error) { s.ruError = error?.message || _t("读取版本更新失败"); }
    s.ruLoading = false;
    clearTimeout(s.ruPoll); s.ruPoll = 0;
    if (wasRunning && !s.runtimeUpdates?.running) window.dispatchEvent(new Event("pi-runtime-updates-change"));
    // 检测或分析还在跑：接着轮询，跑完自动刷新（等价于以前同步接口的等待，但不会撞上网关超时）
    if (ruWorking(s.runtimeUpdates) && ui.view === "settings" && section() === "runtimeupdates") {
      s.ruPoll = setTimeout(() => { if (ui.view === "settings" && section() === "runtimeupdates") void loadRuntimeUpdates(); }, 2500);
    }
    if (ui.view === "settings") renderMain();
  }
  async function runRuntimeUpdateCheck() {
    const s = state();
    if (s.ruStarting || s.runtimeUpdates?.running) return;
    s.ruStarting = true; s.ruMessage = ""; renderMain();
    try { await api("/api/runtime-updates/check", { method: "POST", body: "{}" }); }
    catch (error) { s.ruMessage = error?.message || _t("没能开始检测，请重试"); }
    s.ruStarting = false;
    await loadRuntimeUpdates();
    window.dispatchEvent(new Event("pi-runtime-updates-change"));
  }
  /** 重新分析：接口立即返回，进度靠轮询；失败原因从概览里读（服务端会记下来）。 */
  async function analyzeRuntimeUpdate(kind, force) {
    const s = state();
    s.ruAnalyzing = { ...(s.ruAnalyzing || {}), [kind]: true }; s.ruAnalyzeError = { ...(s.ruAnalyzeError || {}), [kind]: "" }; renderMain();
    try { await api(`/api/runtime-updates/${kind}/analyze`, { method: "POST", body: JSON.stringify({ force: force === true }) }); }
    catch (error) { s.ruAnalyzeError = { ...s.ruAnalyzeError, [kind]: error?.message || _t("分析没能开始，请重试") }; }
    s.ruAnalyzing = { ...s.ruAnalyzing, [kind]: false };
    await loadRuntimeUpdates();
  }
  async function setAutoUpgrade(enabled) {
    const s = state();
    s.ruAutoBusy = true; renderMain();
    try { await api("/api/runtime-updates/auto-upgrade", { method: "POST", body: JSON.stringify({ enabled }) }); }
    catch (error) { s.ruMessage = error?.message || _t("操作失败，请重试"); }
    s.ruAutoBusy = false;
    await loadRuntimeUpdates();
    window.dispatchEvent(new Event("pi-runtime-updates-change"));
  }
  async function cancelAutoUpgrade(kind) {
    const s = state();
    s.ruAutoBusy = true; renderMain();
    try { await api(`/api/runtime-updates/${kind}/auto-upgrade`, { method: "POST", body: "{}" }); }
    catch (error) { s.ruMessage = error?.message || _t("没能取消，请重试"); }
    s.ruAutoBusy = false;
    await loadRuntimeUpdates();
    window.dispatchEvent(new Event("pi-runtime-updates-change"));
  }
  async function ignoreRuntimeUpdate(kind, undo) {
    const s = state();
    try { await api(`/api/runtime-updates/${kind}/ignore`, { method: "POST", body: JSON.stringify({ undo: undo === true }) }); }
    catch (error) { s.ruMessage = error?.message || _t("操作失败，请重试"); }
    s.ruSummaryAt = 0;
    await loadRuntimeUpdates();
    window.dispatchEvent(new Event("pi-runtime-updates-change"));
  }
  const RU_EXECUTOR = { pi: ["Codex", "Pi"], antigravity: ["Codex", "Antigravity"], qodercn: ["Codex", "QoderCN"] };
  /** 运行时配置限定了可选模型、而默认模型没勾选时，升级会话要显式选一个已勾选的模型（优先新建默认配置里的，其次第一个）；返回 "" 表示沿用默认。 */
  async function ruExecutorModel(kind) {
    const [{ profiles }, settings] = await Promise.all([api("/api/runtime-profiles"), api("/api/runtime-settings")]);
    const allowed = settings?.enabledModelsByRuntime?.[kind];
    if (!allowed) return "";
    const models = (profiles || []).find((p) => p.runtimeKind === kind)?.models || [];
    const def = models.find((m) => m.isDefault) || (kind === "pi" ? models[0] : null);
    if (def && allowed.includes(def.id)) return "";
    const saved = settings?.defaultSessionByRuntime?.[kind]?.model;
    if (saved && allowed.includes(saved) && models.some((m) => m.id === saved)) return saved;
    const pick = models.find((m) => allowed.includes(m.id));
    if (!pick) throw new Error(_t("运行时配置里没有可用的已勾选模型，请先到运行时配置勾选至少一个模型"));
    return pick.id;
  }
  /** 点「升级」：服务端给出方案，交给新建会话流程在另一个 runtime 里执行（由 Codex 执行）。 */
  async function upgradeRuntime(kind) {
    const s = state();
    if (s.ruUpgrading?.[kind]) return;
    s.ruUpgrading = { ...(s.ruUpgrading || {}), [kind]: true }; s.ruUpgradeError = { ...(s.ruUpgradeError || {}), [kind]: "" }; renderMain();
    try {
      const { plan } = await api(`/api/runtime-updates/${kind}/upgrade`, { method: "POST", body: "{}" });
      const model = await ruExecutorModel(plan.executor);
      const prev = await api(`/api/runtime-profiles/${plan.executor}/settings-preview?cwd=${encodeURIComponent(plan.workspace)}&permissionMode=${encodeURIComponent(plan.permissionMode)}`);
      // 同一个版本重试沿用同一个请求键：第一次其实已建好会话时不会重复创建
      const keyId = `${kind}:${plan.to}`;
      s.ruUpgradeKeys = { ...(s.ruUpgradeKeys || {}) };
      const key = s.ruUpgradeKeys[keyId] ||= (typeof rtKey === "function" ? rtKey() : crypto.randomUUID());
      const res = await api("/api/runtime-sessions", { method: "POST", body: JSON.stringify({
        idempotencyKey: key, runtimeKind: plan.executor, workspace: plan.workspace, prompt: plan.prompt, title: plan.title, attachmentIds: [],
        permissionMode: plan.permissionMode, ...(model ? { model } : {}), ...(plan.worktree ? { worktree: true } : {}), confirmedProfileVersion: prev.profileVersion
      }) });
      delete s.ruUpgradeKeys[keyId];
      const id = res?.session?.platformSessionId;
      s.ruUpgrading = { ...s.ruUpgrading, [kind]: false };
      if (id) { location.hash = `#/rt/${id}`; return; }
      s.ruMessage = _t("正在部署，升级会话会在部署完成后创建，稍后到会话列表查看");
    } catch (error) { s.ruUpgradeError = { ...s.ruUpgradeError, [kind]: error?.message || _t("没能发起升级，请重试") }; }
    s.ruUpgrading = { ...s.ruUpgrading, [kind]: false };
    renderMain();
  }
  function ruToggle(key) { const s = state(); s.ruOpen = { ...(s.ruOpen || {}), [key]: !s.ruOpen?.[key] }; renderMain(); }
  function ruList(items, cls) { return h("ul", { class: `ru-list ${cls || ""}` }, items.map((t) => h("li", {}, t))); }
  function ruCopy(text, btn) {
    const done = () => { btn.textContent = _t("已复制"); setTimeout(() => { btn.textContent = _t("复制命令"); }, 1500); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done).catch(() => {});
    else { const ta = h("textarea", { style: "position:fixed;opacity:0" }, text); document.body.append(ta); ta.select(); try { document.execCommand("copy"); done(); } catch { /* 不支持复制 */ } ta.remove(); }
  }
  function ruRelease(r, key) {
    const s = state();
    const open = !!s.ruOpen?.[key];
    const sum = r.summary || { features: [], breaking: [] };
    return h("div", { class: `ru-release${open ? " open" : ""}`, "data-ru-release": r.version },
      h("button", { type: "button", class: "ru-release-row", "aria-expanded": String(open), onclick: () => ruToggle(key) },
        h("span", { class: "ru-release-ver" }, r.version),
        h("span", { class: "ru-release-meta" }, [ruDate(r.publishedAt) || _t("检测到 {v1}", { v1: beijing(r.firstSeenAt) }), sum.breaking.length ? _t("{length} 项破坏性变更", { length: sum.breaking.length }) : "", sum.features.length ? _t("{length} 项新增", { length: sum.features.length }) : ""].filter(Boolean).join(" · ")),
        h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›")),
      open ? h("div", { class: "ru-release-body" },
        sum.breaking.length ? [h("p", { class: "small warn-text" }, _t("破坏性变更")), ruList(sum.breaking)] : null,
        sum.features.length ? [h("p", { class: "small" }, _t("新增")), ruList(sum.features)] : null,
        h("pre", { class: "ru-notes" }, r.notes || _t("（这一版没有更新日志正文）")),
        r.url ? h("a", { class: "small", href: r.url, target: "_blank", rel: "noopener noreferrer" }, _t("打开原始发布页")) : null) : null);
  }
  /** 一个 runtime 在页面上的状态：一级列表和二级页共用同一套结论。 */
  function ruState(r) {
    const a = r.analysis;
    if (r.error && !r.latest) return { pill: [_t("检测失败"), "bad"], dot: "bad" };
    if (!r.installed || !r.latest) return { pill: [_t("版本未知"), ""], dot: "" };
    if (!r.hasUpdate) return { pill: [_t("已是最新"), "ok"], dot: "ok" };
    if (r.ignored) return { pill: [_t("已忽略"), ""], dot: "" };
    if (r.kind === "codex") return { pill: [_t("随桌面版"), ""], dot: "warn" };
    if (a && !a.stale) { const [t, k] = RU_VERDICT[a.value.verdict] || [a.value.verdict, ""]; return { pill: [t, k], dot: k === "ok" ? "ok" : "warn" }; }
    if (r.analyzing) return { pill: [_t("分析中"), ""], dot: "warn" };
    if (a?.stale) return { pill: [_t("报告过期"), "warn"], dot: "warn" };
    return { pill: [_t("待分析"), ""], dot: "warn" };
  }
  /** 卡片式折叠区：展开状态记在 ruOpen 里，重绘不丢。 */
  function ruFold(kind, name, summary, ...body) {
    const s = state(), key = `${name}-${kind}`;
    return h("details", { class: "ru2-card ru2-fold", ...(s.ruOpen?.[key] ? { open: true } : {}), ontoggle: (ev) => { s.ruOpen = { ...(s.ruOpen || {}), [key]: ev.currentTarget.open }; } },
      h("summary", {}, summary), h("div", { class: "ru2-fold-in" }, ...body));
  }
  function ruDots(items, risk) {
    return h("ul", { class: `ru2-list${risk ? " risk" : ""}` }, items.map((x) => h("li", { class: risk && x.severity === "high" ? "high" : "" }, h("div", {}, h("b", {}, x.title), h("span", {}, x.detail)))));
  }
  /** 结论：已装 → 最新 + 一句人话结论（收益 / 风险要再点一下才展开）。 */
  function ruHero(r, st) {
    const a = r.analysis, fresh = a && !a.stale;
    const track = h("div", { class: "ru2-track" },
      h("div", { class: "ru2-node from" }, h("small", {}, _t("已装版本")), h("code", {}, r.installed || _t("未知"))),
      h("div", { class: "ru2-line" }, r.hasUpdate ? h("em", {}, _t("落后 {pendingCount} 个版本", { pendingCount: r.pendingCount })) : null),
      h("div", { class: "ru2-node to" }, h("small", {}, _t("最新稳定版")), h("code", {}, r.latest || "—")));
    let verdict;
    if (fresh) {
      const [vl, vk] = RU_VERDICT[a.value.verdict] || [a.value.verdict, ""];
      verdict = h("div", { class: "ru2-verdict", "data-ru-analysis": r.kind, "data-ru-verdict": a.value.verdict }, h("span", { class: `ru2-pill ${vk}` }, vl), h("p", {}, a.value.reason));
    } else if (r.analyzing) {
      verdict = h("div", { class: "ru2-verdict", "data-ru-analysis": r.kind }, h("span", { class: "ru2-pill" }, _t("分析中")),
        h("p", { class: "muted" }, a?.stale ? _t("这一版已经有新报告在生成，等一会儿就好。") : _t("正在看更新日志，马上就出结论。")));
    } else if (a?.stale) {
      // 报告对不上当前版本：不把旧版本的判断当成现在的，只说差异
      verdict = h("div", { class: "ru2-verdict stale", "data-ru-analysis": r.kind, "data-ru-stale": r.kind }, h("span", { class: "ru2-pill warn" }, _t("待重新分析")),
        h("p", {}, _t("这份报告分析的是 {installed} → {latest}，现在是 {v3} → {v4}，正在重新分析。", { installed: a.installed, latest: a.latest, v3: r.installed || _t("未知"), v4: r.latest || _t("未知") })));
    } else if (r.hasUpdate) {
      verdict = h("div", { class: "ru2-verdict", "data-ru-analysis": r.kind }, h("span", { class: `ru2-pill ${st.pill[1]}` }, st.pill[0]),
        h("p", { class: "muted" }, r.kind === "codex" ? _t("已装的是 ChatGPT.app 内置的 alpha，随桌面版自动更新，平台不替你升级。") : _t("还没出结论：点下面的「重新分析」马上跑一次（检测到更新时也会自动分析）。")));
    } else {
      verdict = h("div", { class: "ru2-verdict", "data-ru-analysis": r.kind }, h("span", { class: `ru2-pill ${st.pill[1]}` }, st.pill[0]),
        h("p", { class: "muted" }, r.installed && r.latest ? (r.kind === "codex" ? _t("已装版本不低于最新稳定版，不用动。") : _t("已是最新稳定版，无需处理。")) : _t("还没检测过：回上一页点「立即检测」，就知道有没有新版、要不要升。")));
    }
    return h("div", { class: "ru2-hero" }, track, verdict,
      r.error ? h("p", { class: "small warn-text", role: "alert" }, _t("最近一次检测失败：{error}{v2}", { error: r.error, v2: r.latest ? _t("（下面仍是上次检测到的内容）") : "" })) : null,
      r.analysisError && !r.analyzing ? h("p", { class: "small warn-text", role: "alert" }, _t("上次分析没成功：{analysisError}", { analysisError: r.analysisError })) : null);
  }
  /** 收益 / 风险：各自一个折叠行，内容紧跟自己的标题（默认收起，一级只让人看「推不推荐」）。 */
  function ruPeek(r, a) {
    const s = state(), v = a.value;
    // 触发行用和页内其它折叠一样的 details：展开的内容就在自己标题下面，不会隔着别人的行
    const fold = (name, label, count, ...body) => {
      const key = `peek-${name}-${r.kind}`, open = !!s.ruOpen?.[key];
      return h("details", {
        class: "ru2-card ru2-fold", ...(open ? { open: true } : {}),
        ontoggle: (ev) => { s.ruOpen = { ...(s.ruOpen || {}), [key]: ev.currentTarget.open }; }
      },
        h("summary", { [`data-ru-${name}`]: r.kind },
          h("span", { class: "ru2-fold-title" }, label),
          h("span", { class: "ru2-fold-count" }, _t("{count} 条", { count }))),
        h("div", { class: "ru2-fold-in", [`data-ru-${name}-body`]: r.kind }, ...body));
    };
    return [
      fold("benefit", _t("升级有什么好处"), v.benefits.length,
        v.benefits.length ? ruDots(v.benefits) : h("p", { class: "muted small" }, _t("这一批更新里没有对平台有用的东西。"))),
      fold("risk", _t("可能出什么问题"), v.risks.length,
        v.risks.length ? ruDots(v.risks, true) : h("p", { class: "muted small" }, _t("没发现会碰到平台的问题。")),
        h("p", { class: "ru2-reassure" }, _t("升级前会先在临时目录验证，通过才替换；出问题可以退回现在的版本。"))),
      v.compat.length || v.testPlan.length ? ruFold(r.kind, "analysis-more", _t("平台要做哪些适配"),
        v.compat.length ? h("ul", { class: "ru-list" }, v.compat.map((c) => h("li", {}, h("strong", {}, c.what), h("span", { class: "muted" }, ` → ${c.action}`)))) : null,
        h("p", { class: "ru2-sub" }, _t("升级前后的验证步骤")), h("ol", { class: "ru-list" }, v.testPlan.map((t) => h("li", {}, t)))) : null,
      h("p", { class: "foot" }, _t("分析于北京时间 {v1} · 分析的是 {installed} → {latest}{v4}{v5}。只依据更新日志和平台依赖清单判断，仅供参考。", { v1: beijing(a.at), installed: a.installed, latest: a.latest, v4: a.costUsd ? ` · DeepSeek $${a.costUsd.toFixed(3)}` : "", v5: a.trigger === "auto" ? _t(" · 检测后自动分析") : "" }))
    ];
  }
  /** 自动夜间升级：已安排就显示时间并可取消；没安排就说清缺哪一条。 */
  function ruAutoBlock(r, data) {
    if (!r.hasUpdate) return null;
    const enabled = !!data?.autoUpgrade?.enabled;
    const threshold = data?.autoUpgrade?.threshold ?? 10;
    const entry = r.autoUpgrade?.entry;
    const supported = (data?.autoUpgrade?.kinds || []).includes(r.kind);
    const status = entry?.status;
    let pill = [_t("不会自动升级"), ""], body;
    if (status === "scheduled") {
      pill = [_t("已安排"), "ok"];
      body = _t("北京时间 {v1} 自动升到 {to}：到点先看有没有会话在跑，有就等，最晚等到 05:30，还忙就改到明晚。", { v1: beijing(entry.at), to: entry.to });
    } else if (status === "started") {
      pill = [_t("正在自动升级"), "ok"];
      body = _t("北京时间 {v1} 已经开始，升级完成后下一次检测会写进升级记录。", { v1: beijing(entry.at) });
    } else if (status === "done") {
      pill = [_t("已自动升过"), "ok"];
      body = _t("这个版本已经自动升过一次（{from} → {to}）。", { from: entry.from, to: entry.to });
    } else if (status === "failed") {
      pill = [_t("自动升级失败"), "bad"];
      body = _t("这次没有升成：{v1}。同一个版本不会再自动重试，需要你手动升。", { v1: entry.note || _t("开升级会话失败") });
    } else if (status === "cancelled") {
      pill = [_t("已取消"), ""];
      body = _t("这个版本的自动升级已被取消，需要的话可以手动升。");
    } else if (!supported) {
      body = _t("{v1} 不自动升级：{v2}", { v1: r.kind === "codex" ? "Codex" : "Claude Code", v2: r.kind === "codex" ? _t("它跟着 ChatGPT.app 一起更新。") : _t("它的升级要改代码并部署，交给人工决定。") });
    } else if (!enabled) {
      body = _t("自动夜间升级现在是关的。打开后：落后超过 {threshold} 个版本、结论是「建议升级」、又没有高风险时，平台会在北京时间 03:00–05:30 自动升。", { threshold });
    } else {
      body = _t("还不会自动升：{v1}。条件：落后超过 {threshold} 个版本 + 结论是「建议升级」+ 没有高风险项。", { v1: (r.autoUpgrade?.blocked || []).slice(0, 3).join(_t("；")), threshold });
    }
    const actions = [];
    if (status === "scheduled") actions.push(h("button", { type: "button", class: "btn small", "data-ru-auto-cancel": r.kind, disabled: !!state().ruAutoBusy, onclick: () => cancelAutoUpgrade(r.kind) }, _t("取消这次自动升级")));
    else if (supported && !enabled && !status) actions.push(h("button", { type: "button", class: "btn small", "data-ru-auto-enable": r.kind, disabled: !!state().ruAutoBusy, onclick: () => setAutoUpgrade(true) }, _t("打开自动夜间升级")));
    return h("section", { class: "ru2-card ru-auto-status", "data-ru-auto-status": r.kind },
      h("h3", {}, _t("自动夜间升级"), h("span", { class: `ru2-pill ${pill[1]}` }, pill[0])),
      h("p", { class: "small muted" }, body), actions.length ? h("div", { class: "ru-auto-actions" }, ...actions) : null);
  }
  /** 固定在底部的主操作：报告有效时「升级」是主按钮，否则先「分析」。 */
  function ruBar(r) {
    if (!r.hasUpdate) return null;
    const s = state(), a = r.analysis, fresh = a && !a.stale, executor = RU_EXECUTOR[r.kind];
    const busy = r.analyzing || !!s.ruAnalyzing?.[r.kind] || (s.runtimeUpdates?.analyzing || []).includes(r.kind);
    // 一屏只留一个实心主操作，另一个用 ghost：不和折叠行抢「按钮」的样子
    const analyze = (primary) => h("button", { type: "button", class: `btn${primary ? " primary" : " ghost"}`, "data-ru-analyze": r.kind, disabled: busy, "aria-busy": String(busy), onclick: () => analyzeRuntimeUpdate(r.kind, !!a) }, busy ? _t("分析中…") : a ? _t("重新分析") : _t("分析收益与风险"));
    const upgrade = executor ? h("button", { type: "button", class: `btn${fresh ? " primary" : " ghost"}`, "data-ru-upgrade": r.kind, disabled: !!s.ruUpgrading?.[r.kind], onclick: () => upgradeRuntime(r.kind) }, s.ruUpgrading?.[r.kind] ? _t("正在发起…") : fresh ? _t("升级 {v1} 到 {latest}", { v1: executor[1], latest: r.latest }) : _t("升级到 {latest}", { latest: r.latest })) : null;
    const err = s.ruAnalyzeError?.[r.kind] || s.ruUpgradeError?.[r.kind];
    return h("div", { class: "ru2-bar", "data-ru-bar": r.kind },
      err ? h("p", { class: "small warn-text ru2-bar-err", role: "alert" }, err) : null,
      h("div", { class: "ru2-bar-btns" }, fresh && upgrade ? [upgrade, analyze(false)] : [analyze(true), upgrade]));
  }
  /** 一级：一行一个组件，回答「有没有新版、推不推荐升」。 */
  function ruRow(r) {
    const st = ruState(r), entry = r.autoUpgrade?.entry;
    const sub = [];
    if (r.hasUpdate) sub.push(_t("落后 {pendingCount} 版", { pendingCount: r.pendingCount }));
    else if (r.installed && r.latest) sub.push(_t("已是最新"));
    if (r.hasUpdate && r.highlights.breaking.length) sub.push(_t("{length} 项破坏性变更", { length: r.highlights.breaking.length }));
    const auto = entry && entry.status === "scheduled" ? _t("{v1} 自动升级", { v1: beijing(entry.at) }) : entry && entry.status === "started" ? _t("自动升级进行中") : null;
    return h("a", { class: "ru-row", href: `#/settings/runtimeupdates/${r.kind}`, "data-ru-row": r.kind },
      h("span", { class: "ru-row-main" },
        h("b", {}, h("i", { class: `ru2-dot ${st.dot}`, "aria-hidden": "true" }), r.label.replace(/（.*?）/g, "")),
        h("span", { class: "ru-row-vers" }, h("code", {}, r.installed || _t("未知")), " → ", h("code", {}, r.latest || "—")),
        h("small", {}, auto ? `${sub.join(" · ")} · ${auto}` : sub.join(" · "))),
      h("span", { class: `ru2-pill ${st.pill[1]}` }, st.pill[0]),
      h("span", { class: "settings-run-chev", "aria-hidden": "true" }, "›"));
  }
  function ruHead(data) {
    const s = state();
    const running = !!data?.running || !!s.ruStarting;
    const analyzing = !!(data?.analyzing || []).length;
    const status = running ? _t("检测中，跑完会自动更新下面的内容…")
      : analyzing ? _t("检测完了，正在自动分析是不是值得升…")
      : data?.lastCheckAt ? _t("上次检测 {v1}（北京时间）", { v1: beijing(data.lastCheckAt) }) : _t("还没有检测记录，点「立即检测」。");
    return h("div", { class: "ru2-sum" },
      h("div", {}, h("h2", {}, !data ? _t("运行时版本") : data.alertCount ? _t("{alertCount} 个组件有新稳定版", { alertCount: data.alertCount }) : _t("都是最新稳定版")), h("p", { class: "muted small", role: "status" }, status)),
      h("button", { type: "button", class: "btn small", "data-ru-check": "", disabled: running, "aria-busy": String(running), onclick: runRuntimeUpdateCheck }, running ? _t("检测中…") : _t("立即检测")));
  }
  function ruAutoCard(data) {
    const enabled = !!data.autoUpgrade?.enabled;
    const threshold = data.autoUpgrade?.threshold ?? 10;
    const scheduled = (data.autoUpgrade?.entries || []).filter((e) => e.status === "scheduled" || e.status === "started");
    return h("section", { class: "ru2-card ru-auto-card", "data-ru-auto": enabled ? "on" : "off" },
      h("h3", {}, _t("自动夜间升级"), h("span", { class: `ru2-pill ${enabled ? "ok" : ""}` }, enabled ? _t("已开") : _t("已关"))),
      h("p", { class: "small muted" }, _t("落后超过 {threshold} 个版本、结论是「建议升级」、又没有高风险时，北京时间 03:00–05:30 没有会话在跑就自动升 Pi、Antigravity 和 QoderCN。Claude Code 要改代码并部署、Codex 跟着桌面版，都不自动升。", { threshold })),
      scheduled.length ? h("ul", { class: "ru-auto-list" }, scheduled.map((e) => h("li", {}, `${e.label} ${e.from} → ${e.to} · ${e.status === "started" ? _t("正在升级") : _t("北京时间 {v1}", { v1: beijing(e.at) })}`))) : null,
      h("button", { type: "button", class: `btn small${enabled ? "" : " primary"}`, "data-ru-auto-toggle": "", disabled: !!state().ruAutoBusy, onclick: () => setAutoUpgrade(!enabled) }, enabled ? _t("关掉自动夜间升级") : _t("开启自动夜间升级")));
  }
  function ruHistory(data, logs, checks) {
    const s = state();
    return h("details", { class: "ru2-card ru2-fold", ...(s.ruOpen?.["history"] ? { open: true } : {}), ontoggle: (ev) => { s.ruOpen = { ...(s.ruOpen || {}), history: ev.currentTarget.open }; } },
      h("summary", {}, _t("升级记录与检测历史")),
      h("div", { class: "ru2-fold-in" },
        h("p", { class: "ru2-sub" }, _t("升级记录（平台观察到的已装版本变化，升级完成后下一次检测时记下）")),
        logs.length ? h("ul", { class: "ru-list" }, logs.map((e) => h("li", {}, h("strong", {}, (data.runtimes.find((r) => r.kind === e.kind) || {}).label || e.kind), h("span", { class: "muted" }, _t(" {v1} · 北京时间 {v2}", { v1: e.from ? `${e.from} → ${e.to}` : _t("首次记录 {to}", { to: e.to }), v2: beijing(e.at) })))))
          : h("p", { class: "muted small" }, _t("还没有记录。点「运行时配置」里的「检查」后再检测一次，就会记下当前版本。")),
        (data.autoUpgrade?.entries || []).length ? [h("p", { class: "ru2-sub" }, _t("自动夜间升级")), h("ul", { class: "ru-list" }, data.autoUpgrade.entries.map((e) => h("li", {}, h("span", { class: `settings-run-state ${e.status === "failed" ? "failed" : "ok"}` }, RU_AUTO_ENTRY[e.status] || e.status), h("span", { class: "muted" }, _t(" {label} {from} → {to} · 北京时间 {v4}{v5}", { label: e.label, from: e.from, to: e.to, v4: beijing(e.at), v5: e.note ? ` · ${e.note}` : "" })))))] : null,
        checks.length ? [h("p", { class: "ru2-sub" }, _t("检测历史")), h("ul", { class: "ru-list" }, checks.map((c) => h("li", {}, h("span", { class: `settings-run-state ${c.status}` }, { running: _t("检测中"), ok: _t("完成"), failed: _t("失败") }[c.status] || c.status),
          h("span", { class: "muted" }, _t(" {v1} · 北京时间 {v2}{v3}{v4}", { v1: RU_TRIGGER[c.trigger] || _t("检测"), v2: beijing(c.startedAt), v3: c.found.length ? _t(" · 新发现 {v1}", { v1: c.found.map((f) => `${f.kind} ${f.version}`).join(_t("、")) }) : "", v4: c.errors.length ? _t(" · 失败 {v1}", { v1: c.errors.map((e) => e.kind).join(_t("、")) }) : "" })))))] : null));
  }
  /** 一级：列表 → 详情。 */
  function runtimeUpdatesList(data) {
    const s = state();
    return h("div", { class: "ru2 ru2-flat" },
      ruHead(data),
      s.ruMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.ruMessage) : null,
      h("nav", { class: "ru-rows", "aria-label": _t("运行时组件") }, data.runtimes.map(ruRow)),
      ruAutoCard(data),
      ruHistory(data, data.installLog || [], data.checks || []),
      h("p", { class: "foot" }, _t("每天北京时间 {v1}:{v2} 自动检测 Pi、Claude Code、Codex、Antigravity、QoderCN 的新稳定版（不含 alpha / beta / rc），检测到就自动分析值不值得升。点组件看收益和风险。{v3}", { v1: data.scheduleHour ?? 9, v2: String(data.scheduleMinute ?? 0).padStart(2, "0"), v3: data.nextRunAt ? _t("下次自动检测：北京时间 {v1}。", { v1: beijing(data.nextRunAt) }) : "" })));
  }
  /** 二级：一个组件的结论、收益、风险、安排与记录。 */
  function runtimeUpdatesDetail(r, data) {
    const s = state(), st = ruState(r), a = r.analysis, fresh = a && !a.stale;
    const executor = RU_EXECUTOR[r.kind];
    const features = r.highlights.features;
    return h("div", { class: "ru2 ru2-detail ru2-flat" },
      s.ruMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.ruMessage) : null,
      ruHero(r, st),
      fresh ? ruPeek(r, a) : null,
      a?.stale ? ruFold(r.kind, "analysis-old", _t("查看旧报告（仅供参考）"), h("p", { class: "ru2-sub" }, _t("分析的是 {installed} → {latest}：{v3}", { installed: a.installed, latest: a.latest, v3: (RU_VERDICT[a.value.verdict] || [a.value.verdict])[0] })), h("p", { class: "muted small" }, a.value.reason), ...ruPeek(r, a)) : null,
      ruAutoBlock(r, data),
      r.hasUpdate && r.highlights.breaking.length ? ruFold(r.kind, "breaking", _t("需要留意的破坏性变更（{length} 项）", { length: r.highlights.breaking.length }), ruList(r.highlights.breaking, "ru-breaking")) : null,
      r.hasUpdate && features.length ? ruFold(r.kind, "features", _t("新增功能（{length} 条）", { length: features.length }), ruList(features)) : null,
      r.hasUpdate ? ruFold(r.kind, "guide", executor ? _t("升级步骤（点「升级」后由 {v1} 会话照此执行）", { v1: executor[0] }) : _t("升级方式"),
        ruList(r.guide.steps), r.guide.note ? h("p", { class: "muted small" }, r.guide.note) : null,
        r.guide.command ? h("div", { class: "ru-command" }, h("code", {}, r.guide.command), h("button", { type: "button", class: "btn small", onclick: (ev) => ruCopy(r.guide.command, ev.currentTarget) }, _t("复制命令"))) : null) : null,
      ruFold(r.kind, "log", _t("版本更新记录（{v1} 版）", { v1: r.pending.length + r.history.length }),
        r.pending.length || r.history.length
          ? h("div", { class: "ru-releases" }, [...r.pending.map((x) => ruRelease(x, `rel-${r.kind}-${x.version}`)), ...r.history.map((x) => ruRelease(x, `rel-${r.kind}-${x.version}`))])
          : h("p", { class: "muted small" }, _t("还没有记录，回上一页点「立即检测」。")),
        r.pendingCount > r.pending.length ? h("p", { class: "muted small" }, _t("只列出最新 {length} 个新版本；更早的 {v2} 个见", { length: r.pending.length, v2: r.pendingCount - r.pending.length }), " ", h("a", { href: r.homepage, target: "_blank", rel: "noopener noreferrer" }, _t("完整更新日志"))) : null,
        r.kind === "codex" ? h("p", { class: "muted small" }, _t("Codex 的发布列表太大，平台只读最新稳定版和近期的稳定版，更早的版本会从首次检测起逐日积累。")) : null),
      r.hasUpdate ? h("p", { class: "ru2-ignore" },
        r.ignored ? [_t("已忽略 {latest}，有更新的版本才会再提醒。", { latest: r.latest }), h("button", { type: "button", class: "btn-link small", onclick: () => ignoreRuntimeUpdate(r.kind, true) }, _t("取消忽略"))]
          : [h("button", { type: "button", class: "btn-link small", "data-ru-ignore": r.kind, onclick: () => ignoreRuntimeUpdate(r.kind) }, _t("忽略这个版本")), _t("忽略后红点熄灭，出了更新的版本才再提醒。")]) : null,
      h("p", { class: "foot" }, _t("检查时间：{v1}。检测只认稳定版（不含 alpha / beta / rc）。", { v1: r.checkedAt ? _t("北京时间 {v1}", { v1: beijing(r.checkedAt) }) : _t("还没检测过") })),
      ruBar(r));
  }
  function runtimeUpdatesSection() {
    const s = state();
    if (!s.ruLoaded) { s.ruLoaded = true; void loadRuntimeUpdates(); }
    const data = s.runtimeUpdates;
    const kind = s.extra && data ? data.runtimes.find((r) => r.kind === s.extra) : null;
    if (!data) {
      return h("div", { class: "ru2 ru2-flat" }, ruHead(undefined),
        s.ruMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.ruMessage) : null,
        h("section", { class: "card settings-card" }, s.ruError ? h("div", { class: "settings-run-empty", role: "status" }, s.ruError) : skeletonRows(3)));
    }
    return kind ? runtimeUpdatesDetail(kind, data) : runtimeUpdatesList(data);
  }
  const CODEX_TRIGGER = { schedule: _t("定时"), "catch-up": _t("补扫"), manual: _t("手动") };
  /** Codex reset 夜间扫描：同样展开在自愈首页的定时任务下面。 */
  function codexResetPanel() {
    const s = state();
    const data = s.codexReset;
    const running = !!data?.running || !!s.codexResetStarting;
    const stats = data?.stats || {};
    const credits = data?.credits || [];
    const auth = data?.auth;
    const status = running ? _t("扫描中，跑完会自动刷新…")
      : !data ? (s.codexResetError || _t("读取中…"))
      : !auth?.ok ? _t("没读到 Codex 登录态：先在本机登录 Codex 客户端，再点「立即扫描」。")
      : data.error ? data.error
      : data.lastScanAt ? _t("上次扫描 北京时间 {v1}", { v1: beijing(data.lastScanAt) }) : _t("还没有扫描记录，点「立即扫描」跑第一轮。");
    const metric = (label, value, unit, sub) => h("div", { class: "settings-deploy-metric" },
      h("span", { class: "settings-deploy-metric-label" }, label),
      h("span", { class: "settings-deploy-metric-value" }, String(value ?? 0), h("small", {}, unit)),
      sub ? h("span", { class: "settings-deploy-metric-sub" }, sub) : null);
    const creditList = !data ? null : credits.length
      ? h("ul", { class: "codex-reset-credits" }, credits.map((credit) => h("li", { class: "codex-reset-credit" },
        h("span", { class: "codex-reset-credit-title" }, credit.title || _t("重置卡")),
        h("span", { class: "codex-reset-credit-meta" }, [credit.description, credit.grantedAt ? _t("发放 {v1}", { v1: beijing(credit.grantedAt) }) : "", credit.expiresAt ? _t("{v1} 过期", { v1: beijing(credit.expiresAt) }) : _t("长期有效")].filter(Boolean).join(" · ")))))
      : h("div", { class: "settings-run-empty" }, auth?.ok ? _t("现在没有可用的重置卡。") : _t("等读到登录态后再看。"));
    const scans = data?.scans || [];
    const scanList = !data
      ? (s.codexResetError ? h("div", { class: "settings-run-empty", role: "status" }, s.codexResetError) : skeletonRows(3))
      : scans.length ? scans.map((scan) => h("div", { class: "settings-run-item" },
        h("p", { class: "settings-run-line" }, _t("{v1} · {v2} · 可用 {v3} 张", { v1: CODEX_TRIGGER[scan.trigger] || _t("扫描"), v2: scan.status === "ok" ? _t("成功") : scan.status === "running" ? _t("进行中") : _t("失败"), v3: scan.availableCount ?? "—" })),
        h("p", { class: "settings-run-line muted" }, [beijing(scan.finishedAt || scan.startedAt), scan.newGranted?.length ? _t("新发放 {length} 张", { length: scan.newGranted.length }) : "", scan.newUsed?.length ? _t("新使用 {length} 张", { length: scan.newUsed.length }) : "", scan.error || ""].filter(Boolean).join(" · "))))
      : h("div", { class: "settings-run-empty" }, _t("还没有扫描记录。点上面的「立即扫描」跑第一轮。"));
    return h("div", { class: "settings-codexreset settings-task-panel" },
      h("p", { class: "muted small" }, _t("每晚北京时间 {v1}:{v2} 自动扫一次 Codex 的 reset 卡：现在有几张可用、过去 7 天用掉几张。数据来自 Codex 自己的用量接口（只读），不打开、不点击客户端。", { v1: data?.scheduleHour ?? 23, v2: String(data?.scheduleMinute ?? 30).padStart(2, "0") })),
      h("div", { class: "settings-run-actions" },
        h("button", { type: "button", class: "btn primary", "data-codex-reset-run": "", disabled: running, "aria-busy": String(running), onclick: runCodexResetScan }, running ? _t("扫描中…") : _t("立即扫描")),
        h("span", { class: "muted small", role: "status", "data-codex-reset-status": "" }, status)),
      s.codexResetMessage ? h("p", { class: "settings-run-note small", role: "alert" }, s.codexResetMessage) : null,
      data?.nextRunAt ? h("p", { class: "muted small" }, _t("下次自动扫描：北京时间 {v1}", { v1: beijing(data.nextRunAt) })) : null,
      h("h3", { class: "settings-task-sub" }, _t("重置卡用量")),
      h("p", { class: "muted small" }, _t("时间均为北京时间；本地台账会一直累积，不受 Codex 只保留 30 天流水的限制。")),
      h("div", { class: "settings-deploy-metrics" },
        metric(_t("可用"), data?.availableCount ?? 0, _t("张"), auth?.ok ? null : h("span", {}, _t("没读到登录态"))),
        metric(_t("近 7 天用掉"), stats.used7d ?? 0, _t("张"), stats.lastUsedAt ? h("span", {}, _t("最近 {v1}", { v1: beijing(stats.lastUsedAt) })) : h("span", {}, _t("没有记录"))),
        metric(_t("累计用掉"), stats.usedTotal ?? 0, _t("张"), h("span", {}, _t("近 30 天 {v1} 张", { v1: stats.used30d ?? 0 })))),
      h("div", { class: "codex-reset-block" },
        h("p", { class: "muted small" }, _t("当前可用：")),
        creditList),
      h("h3", { class: "settings-task-sub" }, _t("扫描历史")),
      h("p", { class: "muted small" }, _t("最近 12 轮；点「立即扫描」可手动补一次。")),
      h("div", { class: "settings-run-list", "data-codex-reset-history": "" }, scanList));
  }

  function deploySummary(data) {
    const mode = data?.runtimePeriods ? (state().heatRuntime || "all") : "all";
    const periods = mode === "all" ? data?.periods : data?.runtimePeriods?.[mode];
    const fallback = { total: data?.total ?? 0, ok: data?.counts?.ok ?? 0, failed: data?.counts?.failed ?? 0 };
    const rows = [
      [_t("今日"), periods?.today],
      [_t("最近 7 天"), periods?.last7],
      [_t("最近 30 天"), periods?.last30],
      [_t("累计"), periods?.all],
    ];
    return h("div", { class: "settings-deploy-metrics" },
      rows.map(([label, stat]) => {
        const value = stat || (label === _t("累计") && mode === "all" ? fallback : { total: 0, ok: 0, failed: 0 });
        return h("div", { class: "settings-deploy-metric" },
          h("span", { class: "settings-deploy-metric-label" }, label),
          h("span", { class: "settings-deploy-metric-value" }, String(value.total ?? 0), h("small", {}, _t("次"))),
          h("span", { class: "settings-deploy-metric-sub" },
            h("span", { class: "settings-deploy-summary-ok" }, _t("成功 "), h("strong", {}, String(value.ok ?? 0))),
            h("span", { class: "settings-deploy-summary-bad" }, _t("失败 "), h("strong", {}, String(value.failed ?? 0)))));
      }));
  }

  function syncStatus() {
    const s = state();
    if (!s.deployStale) return null;
    const from = s.deploySnapshotAt ? _t("{v1}的快照", { v1: ago(s.deploySnapshotAt) }) : _t("上次的快照");
    if (s.deployLoading) return h("span", { class: "settings-deploy-sync", role: "status" }, _t("先显示{from} · 正在同步最新统计…", { from }));
    return h("span", { class: "settings-deploy-sync warn", role: "status" }, _t("显示的是{from}，尚未同步最新", { from }));
  }

  function versionStatus(data) {
    return h("div", { class: "settings-version-status" },
      syncStatus(),
      data?.live ? h("span", { class: "settings-deploy-live" }, _t("线上 "), h("code", { class: "mono" }, shortSha(data.live))) : null,
      data && data.watcherRunning === false ? h("span", { class: "settings-deploy-watcher" }, _t("部署服务未运行")) : null);
  }

  function shareButton(data) {
    const s = state();
    const button = h("button", { type: "button", class: "btn small settings-share-button", disabled: !data || !!s.shareOpening,
      onclick: async () => {
        if (s.shareOpening || !s.deployments) return;
        s.shareOpening = true; button.disabled = true; s.shareError = "";
        try {
          const module = await window.piRouteModules.ensure("version-share");
          if (ui.view !== "settings" || section() !== "version") return;
          const latest = state();
          module.open({ data: latest.deployments, heatRuntime: latest.heatRuntime, stale: latest.deployStale, snapshotAt: latest.deploySnapshotAt, returnFocus: button });
        } catch {
          s.shareError = _t("分享组件未能加载，请重试");
          if (ui.view === "settings" && section() === "version") renderMain();
        } finally {
          s.shareOpening = false; button.disabled = !s.deployments;
          const mounted = document.querySelector(".settings-share-button"); if (mounted) mounted.disabled = !s.deployments;
        }
      }
    }, _t("分享图片"));
    return button;
  }

  function sessionCell(session, fallback) {
    if (!session) return h("span", { class: "settings-deploy-session muted" }, fallback);
    return h("span", { class: "settings-deploy-session" },
      h("span", { class: "settings-deploy-session-title" }, session.title, session.archived ? h("span", { class: "settings-deploy-archived" }, _t("已归档")) : null),
      h("span", { class: "settings-deploy-open", "aria-hidden": "true" }, "›"));
  }

  function deployRow(entry) {
    const session = entry.session || null;
    const title = entry.subject || session?.title || _t("部署 {v1}", { v1: shortSha(entry.sha) });
    const relative = ago(entry.at);
    const children = [
      h("time", { class: "settings-deploy-ago", datetime: entry.at, title: when(entry.at) }, relative),
      h("span", { class: `settings-deploy-state ${entry.state}` }, outcomeLabel(entry)),
      h("span", { class: "settings-deploy-main" },
        h("span", { class: "settings-deploy-title" }, title),
        h("span", { class: "settings-deploy-meta" },
          h("code", { class: "mono" }, shortSha(entry.sha)),
          h("span", { class: "settings-deploy-dot", "aria-hidden": "true" }, "·"),
          h("time", { datetime: entry.at }, when(entry.at)),
          h("span", { class: "settings-deploy-relative-inline" }, relative),
          entry.note ? h("span", { class: "settings-deploy-note" }, noteLabel(entry.note)) : null)),
      sessionCell(session, entry.sessionId ? _t("会话已删除") : _t("没有关联会话")),
    ];
    if (session) {
      return h("a", {
        class: `settings-deploy-row state-${entry.state}`,
        href: session.href,
        title: _t("打开会话：{title}", { title: session.title }),
        "aria-label": _t("{v1} {v2}，打开会话 {title}", { v1: outcomeLabel(entry), v2: shortSha(entry.sha), title: session.title }),
      }, ...children);
    }
    return h("div", { class: `settings-deploy-row disabled state-${entry.state}` }, ...children);
  }

  function activeRow(entry) {
    const session = entry.session || null;
    const started = entry.state === "started";
    const state = started ? "started" : "pending";
    const relative = ago(entry.requestedAt);
    const children = [
      h("time", { class: "settings-deploy-ago", datetime: entry.requestedAt, title: when(entry.requestedAt) }, relative),
      rtDeployClickable(h("span", { class: `settings-deploy-state ${state}` }, rtDeployLabel(entry)), entry),
      h("span", { class: "settings-deploy-main" },
        h("span", { class: "settings-deploy-title" }, entry.subject || session?.title || _t("部署 {v1}", { v1: shortSha(entry.sha) })),
        h("span", { class: "settings-deploy-meta" },
          h("code", { class: "mono" }, shortSha(entry.sha)),
          h("span", { class: "settings-deploy-dot", "aria-hidden": "true" }, "·"),
          h("time", { datetime: entry.requestedAt }, when(entry.requestedAt)),
          h("span", { class: "settings-deploy-relative-inline" }, relative))),
      sessionCell(session, entry.sessionId ? _t("会话已删除") : _t("没有关联会话")),
    ];
    if (session) {
      return h("a", {
        class: `settings-deploy-row state-${state}`,
        href: session.href,
        title: _t("打开会话：{title}", { title: session.title }),
        "aria-label": _t("{v1} {v2}，打开会话 {title}", { v1: rtDeployLabel(entry), v2: shortSha(entry.sha), title: session.title }),
      }, ...children);
    }
    return h("div", { class: `settings-deploy-row disabled state-${state}` }, ...children);
  }

  function historyFooter(data) {
    const s = state();
    if (!data) return null;
    if (data.entries.length >= data.total) {
      return h("p", { class: "muted small settings-deploy-end" }, data.total ? _t("已加载全部 {total} 条", { total: data.total }) : "");
    }
    if (s.deployMoreError) {
      return h("div", { class: "settings-deploy-loadmore" },
        h("p", { class: "field-error", role: "alert" }, s.deployMoreError),
        h("button", { type: "button", class: "btn small", onclick: () => { s.deployMoreError = ""; loadDeployments(false, true); } }, _t("重试加载")));
    }
    if (s.deployLoadingMore) {
      return h("p", { class: "muted small settings-deploy-loadmore", role: "status" }, _t("正在加载更早的记录…"));
    }
    const sentinel = h("div", { class: "settings-deploy-sentinel", "aria-hidden": "true" });
    s.deploySentinel = sentinel;
    queueMicrotask(observeHistorySentinel);
    return h("div", { class: "settings-deploy-loadmore" },
      sentinel,
      h("button", { type: "button", class: "btn small", onclick: () => loadDeployments(false, true) }, _t("加载更早的记录")));
  }

  function toggleFold(key) {
    const s = state();
    s.deployFolds[key] = !s.deployFolds[key];
    s.deployFoldAt = Date.now();
    renderMain();
  }

  function groupedEntries(entries) {
    const months = [];
    for (const entry of entries) {
      const date = entry.at.slice(0, 10), month = date.slice(0, 7);
      let group = months.at(-1);
      if (!group || group.key !== month) { group = { key: month, label: monthLabel(month), entries: [], days: [] }; months.push(group); }
      group.entries.push(entry);
      let day = group.days.at(-1);
      if (!day || day.key !== date) { day = { key: date, label: dayLabel(date), entries: [] }; group.days.push(day); }
      day.entries.push(entry);
    }
    return months;
  }

  function groupHeader({ key, label, count, kind }) {
    const folded = !!state().deployFolds[key];
    return h("button", {
      type: "button",
      class: `settings-deploy-${kind}`,
      "aria-expanded": String(!folded),
      onclick: () => toggleFold(key),
    },
      h("span", { class: `settings-deploy-${kind}-label` }, label),
      h("span", { class: `settings-deploy-${kind}-count` }, _t("{count} 条", { count })),
      h("span", { class: "settings-deploy-chevron", "aria-hidden": "true" }, folded ? "›" : "⌄"));
  }

  function deployGroups(entries) {
    return groupedEntries(entries).map((month) => {
      const nodes = [groupHeader({ key: `m:${month.key}`, label: month.label, count: month.entries.length, kind: "month" })];
      if (!state().deployFolds[`m:${month.key}`]) {
        for (const day of month.days) {
          nodes.push(groupHeader({ key: `d:${day.key}`, label: day.label, count: day.entries.length, kind: "day" }));
          if (!state().deployFolds[`d:${day.key}`]) nodes.push(day.entries.map(deployRow));
        }
      }
      return nodes;
    });
  }

  const RUNTIMES = [
    { id: "codex", label: "Codex" },
    { id: "claude-code", label: "Claude Code" },
    { id: "pi", label: "Pi" },
    { id: "antigravity", label: "Antigravity" },
    { id: "qodercn", label: "QoderCN" },
  ];
  /** 版本页只留关键指标；耗时、成功率、趋势和月度热力图都去统计应用看。 */
  function statsLink() {
    return h("a", { class: "settings-stats-link", href: "#/stats/deploys?focus=trend", "data-key": "settings-stats-link" },
      h("span", { class: "settings-stats-link-text" }, h("strong", {}, _t("更多部署统计")), h("span", { class: "muted small" }, _t("部署耗时、成功率、趋势、月度热力图，以及按控制器版本 / 发起端拆解"))),
      h("span", { class: "settings-stats-link-go", "aria-hidden": "true" }, _t("统计 ›")));
  }

  function versionSection() {
    const s = state();
    s.deploySentinel = null;
    loadDeployments();
    const data = s.deployments;
    const active = data?.active ?? [];
    const entries = data?.entries ?? [];
    const historyHead = h("div", { class: "settings-card-head" },
      h("div", {},
        h("h2", {}, _t("部署历史")),
        h("p", { class: "muted small" }, _t("按时间倒序。点一条记录打开发起这次部署的会话；滚动到底部会自动加载更早的记录。"))),
      h("div", { class: "settings-card-actions" },
        h("button", { type: "button", class: "btn small", disabled: s.deployLoading || s.deployLoadingMore, onclick: () => { s.deployAttempted = false; s.deployMoreError = ""; loadDeployments(true); } }, s.deployLoading || s.deployLoadingMore ? _t("读取中…") : _t("刷新"))));

    return [
      h("section", { class: "card settings-card settings-version settings-heat-card" },
        h("div", { class: "settings-card-head" },
          h("div", {},
            h("h2", {}, _t("平台前端版本")),
            h("p", { class: "muted small" }, _t("每次从页面或命令行发起的空闲时部署都会记在这里。部署成功后线上槽位切到对应提交；失败时线上保持不变。"))),
          h("div", { class: "settings-card-actions" }, versionStatus(data), shareButton(data))),
        s.shareError ? h("p", { class: "field-error", role: "alert" }, s.shareError) : null,
        h("div", { class: "settings-heat-filters", role: "group", "aria-label": _t("按 runtime 筛选部署统计") },
          [{ id: "all", label: _t("全部") }, ...RUNTIMES].map((item) => h("button", {
            type: "button", class: `settings-heat-filter${(data?.runtimePeriods ? (s.heatRuntime || "all") : "all") === item.id ? " on" : ""}`,
            "aria-pressed": String((data?.runtimePeriods ? (s.heatRuntime || "all") : "all") === item.id),
            disabled: item.id !== "all" && !data?.runtimePeriods,
            onclick: () => { s.heatRuntime = item.id; renderMain(); },
          }, item.label))),
        deploySummary(data),
        statsLink(),
        s.deployError ? h("p", { class: "field-error", role: "alert" }, s.deployError,
          h("button", { type: "button", class: "btn small", onclick: () => { s.deployAttempted = false; loadDeployments(true); } }, _t("重试"))) : null,
        !data && !s.deployError ? skeletonRows(3, _t("正在读取部署历史…")) : null,
        data && !active.length && data.total === 0 ? h("p", { class: "muted small" }, _t("还没有部署记录。")) : null),
      active.length ? h("section", { class: "card settings-card settings-deploy-active" },
        h("div", { class: "settings-card-head" }, h("div", {}, h("h2", {}, _t("进行中")), h("p", { class: "muted small" }, _t("已经登记、还在排队或正在部署的请求。")))),
        h("div", { class: "settings-deploy-list" }, active.map(activeRow))) : null,
      data && entries.length ? h("section", { class: "card settings-card" },
        historyHead,
        h("div", { class: "settings-deploy-list" }, deployGroups(entries)),
        historyFooter(data)) : null,
    ];
  }

  // APP 标签复用 Android 版本卡，浏览器中显示客户端能力说明。
  function appVersionSection() {
    return [window.piAndroidShell?.versionPanel() ?? h("section", { class: "card settings-card" }, h("p", { class: "muted small" }, _t("请在 Android 客户端中检查 APP 更新与查看安装历史。")))];
  }

  /* ------------------------------ 设备与远程连接 ------------------------------ */
  function formatMegabytes(bytes) {
    const mb = Number(bytes) / 1048576;
    return mb >= 100 ? `${Math.round(mb)} MB` : mb >= 1 ? `${Number(mb.toFixed(1))} MB` : `${Math.max(0, Math.round(Number(bytes) / 1024))} KB`;
  }
  function usageMeter(label, used, limit, usedText, limitText) {
    const ratio = limit > 0 ? Math.min(1, used / limit) : 0;
    const level = ratio >= 1 ? "bad" : ratio >= 0.8 ? "warn" : "ok";
    return h("div", { class: "settings-usage-row" },
      h("div", { class: "settings-usage-head" },
        h("span", { class: "small settings-usage-label" }, label),
        h("span", { class: "small settings-usage-nums" },
          h("strong", {}, usedText),
          h("span", {}, ` / ${limitText} · ${Math.round(ratio * 100)}%`))),
      h("div", { class: "settings-usage-bar", role: "progressbar", "aria-label": label, "aria-valuemin": "0", "aria-valuemax": String(limit), "aria-valuenow": String(Math.min(used, limit)) },
        h("div", { class: `settings-usage-fill ${level}`, style: `width:${Math.max(ratio > 0 ? 2 : 0, ratio * 100)}%` })));
  }
  /** 公共中继当日用量；自建中继显示无限额；还没查到时不画任何东西。 */
  function relayUsageBlock(usage) {
    if (!usage) return null;
    if (usage.kind === "unlimited") return h("div", { class: "settings-usage", "data-relay-usage": "unlimited" }, h("span", { class: "settings-run-meta" }, _t("自建中继 · 无限额")));
    return h("div", { class: "settings-usage", "data-relay-usage": "limited" },
      usageMeter(_t("今日流量"), usage.dayBytes, usage.dailyRoomBytes, formatMegabytes(usage.dayBytes), formatMegabytes(usage.dailyRoomBytes)),
      usageMeter(_t("今日帧数"), usage.dayFrames, usage.dailyRoomFrames, String(usage.dayFrames), String(usage.dailyRoomFrames)),
      h("span", { class: "settings-run-meta settings-usage-reset" }, usage.blocked
        ? _t("今日额度已用完，将于 {v1} 重置；可切换到自有域名或自建中继", { v1: beijing(new Date(usage.resetAt).toISOString()) })
        : _t("每日免费额度 · {v1} 重置", { v1: beijing(new Date(usage.resetAt).toISOString()) })));
  }
  function stopRemotePoll() {
    const s = state();
    if (s.remotePoll) { clearTimeout(s.remotePoll); s.remotePoll = 0; }
  }
  async function loadRemoteStatus(force = false) {
    const s = state();
    if (s.remoteLoading && !force) return;
    s.remoteLoading = true;
    try {
      const data = await api("/api/remote-connect/status");
      s.remote = data;
      s.remoteError = "";
      if (!s.remoteDraftDirty) {
        s.remoteHostName = data.hostName || "";
        s.remoteRelayMode = data.relayMode || "official";
        s.remoteCustomRelay = data.customRelayUrl || "";
      }
    } catch (error) {
      s.remoteError = error?.message || _t("读取远程连接状态失败");
    }
    // 自有域名方式添加的手机：仅电脑/浏览器登录态可读待批准列表；Android App 壳为设备身份，调用只会 403。
    if (window.piAndroidShell?.available) {
      s.devicePairs = [];
    } else {
      try { s.devicePairs = (await api("/api/auth/device-pairs/pending"))?.pairs || []; } catch { s.devicePairs = []; }
    }
    s.remoteLoading = false;
    stopRemotePoll();
    if (ui.view === "settings" && section() === "remote") {
      // 手机已经发来请求（比如刷新页面时配对进行到一半）：直接弹出新增设备弹窗，在同一个地方核对批准。
      // 只在等批准时弹；单纯还没人扫的二维码不弹，用户要用再点「新增设备」。
      const ap = s.remote?.activePairing;
      if (!link.open && ap?.status === "awaiting_approval" && !link.dismissed.has(ap.pairId)) openLinkModal({ restore: "relay" });
      else if (!link.open && (s.devicePairs || []).some((p) => !link.dismissed.has(p.pairId))) openLinkModal({ restore: "domain" });
      const waiting = s.remote?.activePairing || s.devicePairs.length > 0;
      s.remotePoll = setTimeout(() => { if (ui.view === "settings" && section() === "remote") void loadRemoteStatus(true); }, waiting ? 1500 : 4000);
    }
    if (ui.view === "settings") renderMain();
  }
  async function saveRemoteConfig(patch) {
    const s = state();
    s.remoteBusy = true; s.remoteError = ""; s.remoteNotice = ""; renderMain();
    try {
      s.remote = await api("/api/remote-connect/config", { method: "POST", body: JSON.stringify(patch) });
      s.remoteDraftDirty = false;
      s.remoteHostName = s.remote.hostName || "";
      s.remoteRelayMode = s.remote.relayMode || "official";
      s.remoteCustomRelay = s.remote.customRelayUrl || "";
      s.remoteNotice = _t("设置已保存");
    } catch (error) {
      s.remoteError = error?.message || _t("保存远程连接配置失败");
    }
    s.remoteBusy = false;
    renderMain();
  }
  /* ------------------------------ 新增设备弹窗：选线路 → 扫码 → 确认 → 完成 ------------------------------ */
  // 弹窗挂在 body 上、有自己的渲染：页面每 1.5~4 秒轮询刷新列表时不会重建弹窗，输入框的内容和光标不会丢。
  const LINK_STEPS = [{ id: "route", label: _t("选线路") }, { id: "scan", label: _t("扫码") }, { id: "confirm", label: _t("确认") }];
  const LINK_ROUTE_KEY = "heji.link.route";
  const link = {
    open: false, step: "route", routeId: "public", adding: false, addType: "custom_relay", addUrl: "", addName: "",
    busy: false, error: "", pair: null, baseline: new Set(), done: null, expired: false,
    root: null, box: null, poll: 0, tick: 0, dismissed: new Set(), onKey: null,
  };
  const publicRouteOf = () => ({ id: "public", type: "public_relay", name: _t("公共中继"), url: state().remote?.defaultRelayUrl || "wss://relay.heji.pro" });
  const linkRoutes = () => [publicRouteOf(), ...(state().remote?.routes || []).filter((r) => !isPublic() || r.type !== "domain")];
  const linkRoute = () => linkRoutes().find((r) => r.id === link.routeId) || publicRouteOf();
  const ROUTE_KIND = { public_relay: _t("公共中继"), custom_relay: _t("自建中继"), domain: _t("自有域名") };
  const routeHost = (url) => String(url || "").replace(/^[a-z]+:\/\//i, "").replace(/\/$/, "");
  const countdownText = (ms) => {
    const sec = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  };
  const pairCode = (code) => String(code || "").replace(/(\d{3})(\d{3})/, "$1 $2");
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function openLinkModal(opts = {}) {
    if (link.open) return;
    const s = state();
    Object.assign(link, {
      open: true, step: "route", adding: false, addType: "custom_relay", addUrl: "", addName: "", busy: false, error: "",
      pair: null, done: null, expired: false, baseline: new Set(),
    });
    try { link.routeId = localStorage.getItem(LINK_ROUTE_KEY) || "public"; } catch { link.routeId = "public"; }
    if (!linkRoutes().some((r) => r.id === link.routeId)) link.routeId = "public";

    if (opts.restore === "relay" && s.remote?.activePairing) {
      const ap = s.remote.activePairing;
      const route = linkRoutes().find((r) => r.url === ap.relayUrl);
      if (route) link.routeId = route.id;
      link.pair = { kind: "relay", pairId: ap.pairId, qrSvg: ap.qrSvg, qrText: ap.qrText, expiresAt: ap.expiresAt };
      link.step = "scan";
      if (ap.status === "awaiting_approval") adoptRelayRequest(ap);
    } else if (opts.restore === "domain") {
      const pair = (s.devicePairs || []).find((p) => !link.dismissed.has(p.pairId));
      if (pair) {
        link.pair = { kind: "domain", pairId: pair.pairId, expiresAt: pair.expiresAt };
        adoptDomainRequest(pair);
        link.baseline = domainDeviceIds();
      }
    }

    link.root = h("div", { class: "link-backdrop", "data-link-modal": "" });
    link.box = h("div", { class: "link-modal", role: "dialog", "aria-modal": "true", "aria-label": _t("新增设备") });
    link.root.append(link.box);
    document.body.append(link.root);
    link.onKey = (ev) => { if (ev.key === "Escape") void closeLinkModal(); };
    document.addEventListener("keydown", link.onKey);
    renderLink();
    startLinkLoops();
  }

  function startLinkLoops() {
    stopLinkLoops();
    link.tick = setInterval(() => {
      const el = link.box?.querySelector("[data-link-countdown]");
      if (!el || !link.pair?.expiresAt) return;
      const left = link.pair.expiresAt - Date.now();
      el.textContent = left > 0 ? countdownText(left) : _t("已过期");
      if (left <= 0 && link.step === "scan" && !link.expired) { link.expired = true; renderLink(); }
    }, 1000);
    const loop = async () => {
      if (!link.open) return;
      if (["scan", "confirm", "working"].includes(link.step)) await linkProgress();
      if (link.open) link.poll = setTimeout(loop, 1200);
    };
    link.poll = setTimeout(loop, 1200);
  }
  function stopLinkLoops() {
    if (link.tick) clearInterval(link.tick);
    if (link.poll) clearTimeout(link.poll);
    link.tick = 0; link.poll = 0;
  }

  async function closeLinkModal() {
    if (!link.open) return;
    const pair = link.pair;
    const wasPending = (link.step === "scan" || link.step === "confirm") && pair;
    link.open = false;
    stopLinkLoops();
    document.removeEventListener("keydown", link.onKey);
    link.root?.remove();
    link.root = null; link.box = null;
    if (wasPending) {
      // 关掉弹窗等于放弃这次配对：电脑上的二维码和待批准请求都作废，手机端会提示被拒绝。
      link.dismissed.add(pair.pairId);
      const url = pair.kind === "relay"
        ? `/api/remote-connect/pairings/${encodeURIComponent(pair.pairId)}/reject`
        : link.step === "confirm" ? `/api/auth/device-pairs/${encodeURIComponent(pair.pairId)}/reject` : "";
      if (url) { try { await api(url, { method: "POST", body: "{}" }); } catch { /* 已过期即可 */ } }
    }
    if (ui.view === "settings" && section() === "remote") void loadRemoteStatus(true);
  }

  function domainDeviceIds() {
    return new Set((state().remote?.devices || []).filter((d) => d.route === "domain").map((d) => d.id));
  }
  function adoptRelayRequest(ap) {
    link.pair = { ...link.pair, deviceName: ap.deviceName, code: ap.safetyCode };
    link.step = "confirm";
  }
  function adoptDomainRequest(pair) {
    link.pair = { ...link.pair, kind: "domain", pairId: pair.pairId, deviceName: pair.deviceName, code: pair.userCode, expiresAt: pair.expiresAt };
    link.step = "confirm";
  }
  function linkFail(message, step = "scan") {
    link.error = message; link.step = step; link.busy = false;
    renderLink();
  }

  // 轮询推进：电脑端状态由服务端权威给出，弹窗只负责把它翻译成当前步骤。
  async function linkProgress() {
    const s = state();
    let status, pending = [];
    try {
      [status, pending] = await Promise.all([
        api("/api/remote-connect/status"),
        window.piAndroidShell?.available ? Promise.resolve([]) : api("/api/auth/device-pairs/pending").then((r) => r?.pairs || []).catch(() => []),
      ]);
    } catch { return; }
    if (!link.open) return;
    s.remote = status; s.devicePairs = pending;
    const pair = link.pair;
    if (!pair) return;
    if (link.step === "working") {
      if (pair.kind === "domain") {
        const created = (status.devices || []).find((d) => d.route === "domain" && !link.baseline.has(d.id));
        if (created) finishLink(created);
      }
      return;
    }
    if (pair.kind === "relay") {
      const ap = status.activePairing;
      if (ap && ap.pairId === pair.pairId) {
        if (link.step === "scan" && ap.status === "awaiting_approval") { adoptRelayRequest(ap); link.error = ""; renderLink(); }
      } else if (!link.busy) {
        linkFail(_t("这次配对已失效（二维码过期或被取消），请重新生成二维码。"), "scan");
        link.expired = true; renderLink();
      }
      return;
    }
    // 自有域名：手机出示的六位码出现在待批准列表里
    const hit = link.step === "scan" ? pending[0] : pending.find((p) => p.pairId === pair.pairId);
    if (link.step === "scan" && hit) { adoptDomainRequest(hit); link.error = ""; renderLink(); }
    else if (link.step === "confirm" && !hit && !link.busy) { link.expired = true; linkFail(_t("手机已取消或请求已过期，请让手机重新扫码。"), "scan"); }
  }

  async function linkNext() {
    const route = linkRoute();
    link.busy = true; link.error = ""; renderLink();
    try {
      if (route.type === "domain") {
        const qr = await api("/api/remote-connect/domain-qr", { method: "POST", body: JSON.stringify({ routeId: route.id }) });
        link.baseline = domainDeviceIds();
        link.pair = { kind: "domain", pairId: "", qrSvg: qr.qrSvg, qrText: qr.qrText, expiresAt: qr.expiresAt, origin: qr.origin };
      } else {
        const pairing = await api("/api/remote-connect/pairings", { method: "POST", body: JSON.stringify({ routeId: route.id }) });
        link.pair = { kind: "relay", pairId: pairing.pairId, qrSvg: pairing.qrSvg, qrText: pairing.qrText, expiresAt: pairing.expiresAt };
      }
      try { localStorage.setItem(LINK_ROUTE_KEY, route.id); } catch { /* 无痕模式 */ }
      link.step = "scan"; link.expired = false;
    } catch (error) {
      link.error = error?.message || _t("生成二维码失败");
    }
    link.busy = false;
    renderLink();
  }

  async function linkBack() {
    const pair = link.pair;
    link.busy = true; renderLink();
    if (pair?.kind === "relay" && pair.pairId) { try { await api(`/api/remote-connect/pairings/${encodeURIComponent(pair.pairId)}/reject`, { method: "POST", body: "{}" }); } catch { /* ignore */ } }
    if (pair?.pairId) link.dismissed.add(pair.pairId);
    link.pair = null; link.step = "route"; link.busy = false; link.error = ""; link.expired = false;
    renderLink();
  }

  async function linkDecide(decision) {
    const pair = link.pair;
    if (!pair?.pairId) return;
    const started = Date.now();
    link.busy = true; link.error = "";
    if (decision === "approve") link.step = "working";
    renderLink();
    try {
      if (pair.kind === "relay") {
        const res = await api(`/api/remote-connect/pairings/${encodeURIComponent(pair.pairId)}/${decision}`, { method: "POST", body: "{}" });
        if (res?.status) state().remote = res.status;
        if (decision === "approve") {
          await sleep(Math.max(0, 700 - (Date.now() - started)));
          finishLink(res?.device || { name: pair.deviceName });
          return;
        }
      } else {
        await api(`/api/auth/device-pairs/${encodeURIComponent(pair.pairId)}/${decision}`, { method: "POST", body: "{}" });
        if (decision === "approve") {
          // 手机每 3 秒查一次批准结果，换到凭据后设备才会出现在列表里：这段时间一直显示「正在链接」。
          link.busy = false;
          const deadline = Date.now() + 30_000;
          while (link.open && link.step === "working" && Date.now() < deadline) await sleep(500);
          if (link.open && link.step === "working") linkFail(_t("已批准，但手机还没完成连接。请保持手机 App 在前台，连上后会自动出现在设备列表里。"), "scan");
          return;
        }
      }
      link.dismissed.add(pair.pairId);
      link.pair = null; link.step = "route"; link.busy = false; link.expired = false;
      renderLink();
    } catch (error) {
      linkFail(error?.message || (decision === "approve" ? _t("批准失败，请求可能已过期，请让手机重新扫码") : _t("拒绝失败，请求可能已过期")), decision === "approve" ? "scan" : "confirm");
      link.expired = decision === "approve";
    }
  }

  function finishLink(device) {
    if (link.step === "done") return;
    const s = state();
    link.done = { name: device?.name || link.pair?.deviceName || _t("新设备"), route: linkRoute() };
    link.step = "done"; link.busy = false;
    if (device?.id) { s.remoteHighlight = device.id; s.remoteHighlightAt = Date.now(); }
    renderLink();
    void loadRemoteStatus(true);
    setTimeout(() => { if (link.open && link.step === "done") void closeLinkModal(); }, 1600);
  }

  async function saveLinkRoute() {
    const url = link.addUrl.trim();
    if (!url) { link.error = link.addType === "domain" ? _t("请填写自有域名地址（https://…）") : _t("请填写自建中继地址（wss://…）"); renderLink(); return; }
    link.busy = true; link.error = ""; renderLink();
    try {
      const res = await api("/api/remote-connect/routes", { method: "POST", body: JSON.stringify({ type: link.addType, url, name: link.addName.trim() }) });
      if (res?.status) state().remote = res.status;
      link.routeId = res.route.id; link.adding = false; link.addUrl = ""; link.addName = "";
    } catch (error) {
      link.error = error?.message || _t("保存线路失败");
    }
    link.busy = false;
    renderLink();
  }
  async function removeLinkRoute(route) {
    if (!window.confirm(_t("移除线路「{name}」？已经用它链接的设备不受影响。", { name: route.name }))) return;
    try {
      const res = await api(`/api/remote-connect/routes/${encodeURIComponent(route.id)}`, { method: "DELETE" });
      if (res?.status) state().remote = res.status;
      if (link.routeId === route.id) link.routeId = "public";
    } catch (error) {
      link.error = error?.message || _t("移除线路失败");
    }
    if (link.open) renderLink(); else renderMain();
  }

  // 每种线路下面的说明和教程：选中哪条就讲哪条，教程里的命令都是仓库里真实存在的。
  function routeGuide(route) {
    const steps = (items) => h("ol", { class: "link-guide-steps" }, items.map((x) => h("li", {}, x)));
    if (route.type === "public_relay") {
      return h("details", { class: "link-guide", open: "", "data-link-guide": "public_relay" },
        h("summary", {}, _t("公共中继 · 说明与教程")),
        h("p", { class: "muted small" }, _t("官方 Cloudflare 中继，开箱即用，国内不用 VPN。中继只转发端到端加密的密文，看不到聊天、文件和模型密钥；它能看到连接 IP、在线状态和帧大小。免费额度每日 150 MB / 2 万帧，用完次日 0 点（UTC）自动恢复，重度使用建议自建中继。")),
        steps(isPublic()
          ? [_t("回到这里点「下一步」，用手机相机或浏览器扫描二维码"), _t("在手机网页中点「连接电脑」，屏幕上会出现六位码"), _t("回到电脑核对一致后批准，手机网页即可进入工作台")]
          : [_t("手机安装并打开 Heji App，点「扫码连接」"), _t("回到这里点「下一步」，用手机扫描二维码"), _t("手机上会出现六位码，回到电脑核对一致后批准")]));
    }
    if (route.type === "custom_relay") {
      return h("details", { class: "link-guide", open: "", "data-link-guide": "custom_relay" },
        h("summary", {}, _t("自建中继 · 说明与教程")),
        h("p", { class: "muted small" }, _t("把中继放在你自己的 Cloudflare 或服务器上，没有公共额度限制，连接也不经过官方中继。已经链接的设备不会自动迁移，需要重新新增。")),
        steps([
          h("span", {}, _t("部署中继：Cloudflare 在仓库 "), h("code", {}, "apps/relay/cloudflare"), _t(" 里运行 "), h("code", {}, "node build.mjs && cf deploy --prebuilt"), _t("；自有服务器用 "), h("code", {}, "apps/relay/node"), _t(" 的 Docker Compose，并配好 HTTPS（已附 Caddyfile）。")),
          h("span", {}, _t("确认 "), h("code", {}, _t("https://你的域名/health")), _t(" 返回 "), h("code", {}, "{\"ok\":true…}"), _t("，中继地址就是 "), h("code", {}, _t("wss://你的域名")), "。"),
          _t("点上方「新增我的线路」，类型选「自建中继」，填入地址并保存"),
          _t("选中它，点「下一步」，用手机扫码"),
        ]));
    }
    return h("details", { class: "link-guide", open: "", "data-link-guide": "domain" },
      h("summary", {}, _t("自有域名 · 说明与教程")),
      h("p", { class: "muted small" }, _t("适合电脑已经有公网 https 入口（Cloudflare Tunnel、frp 或反向代理到本机 Heji）。手机直连你的域名，不经过中继；同一局域网会自动走内网直连。")),
      steps([
        h("span", {}, _t("确认电脑已能通过 "), h("code", {}, _t("https://你的域名")), _t(" 打开 Heji")),
        _t("点上方「新增我的线路」，类型选「自有域名」，填入实例根地址并保存（不要带路径）"),
        _t("选中它，点「下一步」，手机扫码后会显示六位码"),
        _t("回到这里核对六位码一致，批准后手机自动进入；凭据可在「登录管理」里吊销"),
      ]));
  }

  function linkRouteCard(route) {
    const selected = link.routeId === route.id;
    const desc = route.type === "public_relay" ? _t("免费 · 开箱即用，国内可直连") : routeHost(route.url);
    return h("div", { class: `link-route${selected ? " is-selected" : ""}`, "data-link-route": route.id },
      h("button", {
        type: "button", class: "link-route-main", role: "radio", "aria-checked": selected ? "true" : "false", disabled: link.busy,
        onclick: () => { link.routeId = route.id; link.error = ""; renderLink(); },
      },
        h("span", { class: "link-route-radio", "aria-hidden": "true" }),
        h("span", { class: "link-route-text" },
          h("span", { class: "link-route-title" },
            h("span", { class: `settings-route-kind ${route.type === "domain" ? "kind-domain" : route.type === "custom_relay" ? "kind-custom-relay" : "kind-public-relay"}` }, ROUTE_KIND[route.type]),
            route.type === "public_relay" ? _t("官方中继") : route.name),
          h("span", { class: "muted small" }, desc))),
      route.id === "public" ? null : h("button", { type: "button", class: "link-route-remove", "aria-label": _t("移除线路 {name}", { name: route.name }), disabled: link.busy, onclick: () => removeLinkRoute(route) }, _t("移除")));
  }

  function linkAddRouteForm() {
    if (!link.adding) {
      return h("button", { type: "button", class: "link-add-route", "data-link-add-route": "", disabled: link.busy, onclick: () => { link.adding = true; link.addType = "custom_relay"; link.error = ""; renderLink(); } }, _t("＋ 新增我的线路"));
    }
    const webOnly = isPublic();
    if (webOnly && link.addType !== "custom_relay") link.addType = "custom_relay";
    const isDomain = !webOnly && link.addType === "domain";
    const here = location.protocol === "https:" && !/^(localhost|127\.|\[::1\])/.test(location.hostname) ? location.origin : "";
    return h("div", { class: "link-add-form", "data-link-add-form": "" },
      webOnly ? null : h("div", { class: "category-level-switch", role: "tablist" },
        ...[["custom_relay", _t("自建中继")], ["domain", _t("自有域名")]].map(([type, label]) => h("button", {
          type: "button", class: link.addType === type ? "active" : "", role: "tab", "aria-selected": link.addType === type ? "true" : "false",
          onclick: () => { link.addType = type; link.error = ""; renderLink(); },
        }, label))),
      h("input", {
        type: "url", class: "input", inputmode: "url", autocomplete: "off", autocapitalize: "off", spellcheck: "false", "data-link-add-url": "",
        placeholder: isDomain ? _t("https://你的域名") : _t("wss://relay.你的域名"), value: link.addUrl,
        oninput: (ev) => { link.addUrl = ev.target.value; },
      }),
      isDomain && here && !link.addUrl ? h("button", { type: "button", class: "link-chip", onclick: () => { link.addUrl = here; renderLink(); } }, _t("使用当前访问地址 {here}", { here })) : null,
      h("input", {
        type: "text", class: "input", maxlength: "40", autocomplete: "off", placeholder: _t("线路名称（可不填）"), value: link.addName,
        oninput: (ev) => { link.addName = ev.target.value; },
      }),
      h("div", { class: "link-add-actions" },
        h("button", { type: "button", class: "btn small", disabled: link.busy, onclick: () => { link.adding = false; link.error = ""; renderLink(); } }, _t("取消")),
        h("button", { type: "button", class: "btn primary small", disabled: link.busy, "data-link-save-route": "", onclick: saveLinkRoute }, link.busy ? _t("保存中…") : _t("保存线路"))));
  }

  function linkStepBody() {
    const pair = link.pair;
    if (link.step === "route") {
      return [
        h("p", { class: "muted small link-lead" }, _t("先选一条线路。手机通过它连到这台电脑，所有内容端到端加密。")),
        h("div", { class: "link-routes", role: "radiogroup", "aria-label": _t("连接线路"), "data-link-routes": "" }, linkRoutes().map(linkRouteCard)),
        linkAddRouteForm(),
        routeGuide(linkRoute()),
      ];
    }
    if (link.step === "scan") {
      const isDomain = pair?.kind === "domain";
      return [
        link.expired
          ? h("div", { class: "link-expired", "data-link-expired": "" }, h("strong", {}, _t("二维码已失效")), h("span", { class: "muted small" }, _t("请重新生成后再用手机扫码。")))
          : h("div", { class: "settings-remote-qr-wrap link-qr", "data-remote-qr": "" },
              h("div", { class: "settings-remote-qr-box" }, parseQrSvgNode(pair?.qrSvg)),
              h("div", { class: "settings-remote-qr-info" },
                h("p", { class: "link-wait" }, h("span", { class: "link-pulse", "aria-hidden": "true" }), _t("等待手机扫码…")),
                h("ol", { class: "link-guide-steps" },
                  ...(isPublic()
                    ? [
                        h("li", {}, _t("用手机相机或浏览器扫描二维码并打开链接")),
                        h("li", {}, _t("在手机网页点「连接电脑」")),
                        h("li", {}, _t("手机提交后，这里会自动出现确认卡片")),
                      ]
                    : [
                        h("li", {}, _t("手机打开 Heji App，点「扫码连接」")),
                        h("li", {}, _t("扫描二维码并提交")),
                        h("li", {}, isDomain ? _t("手机显示六位码后，这里会自动出现确认卡片") : _t("手机提交后，这里会自动出现确认卡片")),
                      ])),
                h("p", { class: "muted small" }, _t("线路：{v1}{v2}　有效期 ", { v1: ROUTE_KIND[linkRoute().type], v2: linkRoute().type === "public_relay" ? "" : ` · ${routeHost(linkRoute().url)}` }), h("span", { "data-link-countdown": "" }, countdownText((pair?.expiresAt || 0) - Date.now()))),
                !isDomain && pair?.qrText ? h("div", { class: "settings-run-actions" },
                  h("button", {
                    type: "button", class: "btn small",
                    onclick: async () => {
                      try { await navigator.clipboard.writeText(pair.qrText); link.error = ""; link.notice = _t("已复制配对码"); }
                      catch { link.notice = ""; link.error = _t("复制失败，请直接扫码"); }
                      renderLink();
                    },
                  }, _t("复制配对码"))) : null)),
        link.notice ? h("p", { class: "muted small", role: "status" }, link.notice) : null,
        h("p", { class: "muted small settings-remote-privacy" }, _t("中继只转发端到端加密的密文，不保存聊天、文件或模型 API Key；中继可见连接 IP、在线状态与帧大小。")),
      ];
    }
    if (link.step === "confirm") {
      return [
        h("div", { class: "settings-remote-approve link-confirm", "data-remote-approve": "", "data-device-pair": pair?.kind === "domain" ? pair.pairId : null },
          h("p", { class: "small" }, _t("手机「"), h("strong", {}, pair?.deviceName || (isPublic() ? _t("手机网页") : _t("Android 设备"))), _t("」请求连接，请核对手机屏幕上的六位码是否和下面一致：")),
          h("div", { class: "settings-remote-sas", "data-remote-sas": "", "data-device-pair-code": pair?.kind === "domain" ? "" : null }, pairCode(pair?.code)),
          h("p", { class: "muted small" }, _t("只在你本人刚刚用手机扫码、两边六位码一致时才批准。"))),
      ];
    }
    if (link.step === "working") {
      return [h("div", { class: "link-state", "data-link-working": "", role: "status" },
        h("span", { class: "link-spinner", "aria-hidden": "true" }),
        h("strong", {}, _t("正在建立加密通道…")),
        h("span", { class: "muted small" }, isPublic() ? _t("手机网页会自动进入，请保持浏览器页面在前台。") : _t("手机会自动进入，请保持手机 App 在前台。")))];
    }
    return [h("div", { class: "link-state is-done", "data-link-done": "", role: "status" },
      h("span", { class: "link-check", "aria-hidden": "true" }, piMark("check")),
      h("strong", {}, _t("链接成功")),
      h("span", { class: "muted small" }, _t("「{v1}」已加入，设备列表已更新。", { v1: link.done?.name || _t("新设备") })))];
  }

  function linkFooter() {
    const btn = (label, cls, onclick, extra = {}) => h("button", { type: "button", class: `btn ${cls}`.trim(), disabled: link.busy, onclick, ...extra }, label);
    if (link.step === "route") return [btn(_t("取消"), "", () => closeLinkModal()), btn(link.busy ? _t("正在生成…") : _t("下一步：生成二维码"), "primary", linkNext, { "data-link-next": "" })];
    if (link.step === "scan") return [btn(_t("上一步"), "", linkBack, { "data-link-back": "" }), link.expired ? btn(_t("重新生成二维码"), "primary", async () => { await linkBack(); await linkNext(); }, { "data-link-regenerate": "" }) : null];
    if (link.step === "confirm") return [
      btn(_t("拒绝"), "", () => linkDecide("reject"), { "data-link-reject": "" }),
      btn(_t("核对一致，批准连接"), "primary", () => linkDecide("approve"), { "data-link-approve": "", "data-device-pair-approve-btn": link.pair?.kind === "domain" ? "" : null }),
    ];
    if (link.step === "done") return [btn(_t("完成"), "primary", () => closeLinkModal(), { "data-link-finish": "" })];
    return [];
  }

  function renderLink() {
    if (!link.open || !link.box) return;
    const titles = { route: _t("新增设备 · 选择线路"), scan: _t("新增设备 · 手机扫码"), confirm: _t("新增设备 · 核对并批准"), working: _t("正在链接"), done: _t("链接成功") };
    const activeIdx = { route: 0, scan: 1, confirm: 2, working: 2, done: 3 }[link.step];
    const footer = linkFooter().filter(Boolean);
    const scroller = link.box.querySelector(".link-body");
    const top = scroller?.scrollTop ?? 0;
    link.box.replaceChildren(...[
      h("div", { class: "link-head" },
        h("h2", {}, titles[link.step]),
        h("button", { type: "button", class: "category-modal-close", "aria-label": _t("关闭"), "data-link-close": "", onclick: () => closeLinkModal() }, "×")),
      h("ol", { class: "link-steps", "aria-label": _t("进度") }, LINK_STEPS.map((x, i) => h("li", { class: i < activeIdx ? "is-done" : i === activeIdx ? "is-active" : "", "aria-current": i === activeIdx ? "step" : null },
        h("span", { class: "link-step-dot" }, i < activeIdx ? piMark("check") : String(i + 1)), h("span", {}, x.label)))),
      h("div", { class: "link-body" },
        ...linkStepBody(),
        link.error ? h("p", { class: "field-error", role: "alert", "data-link-error": "" }, link.error) : null),
      footer.length ? h("div", { class: "link-foot" }, ...footer) : null,
    ].filter(Boolean));
    const next = link.box.querySelector(".link-body");
    if (next && top) next.scrollTop = top;
    link.notice = "";
  }
  async function revokeRemoteDevice(device) {
    const group = (device.memberIds || [device.id]).length > 1;
    const tip = group ? _t("这台手机会同时断开所有线路并失效全部登录会话。") : _t("撤销后会立即断开它的连接。");
    if (!window.confirm(_t("确定撤销「{name}」的远程访问权限？{tip}", { name: device.name, tip }))) return;
    const s = state();
    s.remoteBusy = true; s.remoteError = ""; renderMain();
    try {
      const res = await api(`/api/remote-connect/devices/${encodeURIComponent(device.id)}`, { method: "DELETE" });
      if (res?.status) s.remote = res.status;
      s.remoteNotice = _t("已撤销「{name}」", { name: device.name });
    } catch (error) {
      s.remoteError = error?.message || _t("撤销设备失败");
    }
    s.remoteBusy = false;
    renderMain();
  }
  function parseQrSvgNode(svgText) {
    try {
      const doc = new DOMParser().parseFromString(String(svgText || ""), "image/svg+xml");
      const svg = doc.documentElement;
      if (svg && svg.tagName.toLowerCase() === "svg") return document.importNode(svg, true);
    } catch { /* fallback below */ }
    return h("span", { class: "muted small" }, _t("二维码加载失败，请使用下方配对码"));
  }
  async function loadNativeConnectionStatus(force = false) {
    const shell = window.piAndroidShell;
    if (!shell?.available || typeof shell.call !== "function") return;
    const s = state();
    if (s.nativeConnLoading && !force) return;
    s.nativeConnLoading = true;
    try {
      const status = await shell.call("shell.status");
      const caps = Array.isArray(status?.capabilities) ? status.capabilities : [];
      s.nativeConnSupported = caps.includes("connection.switch");
      s.nativeRoutesSupported = caps.includes("connection.routes.v1");
      if (s.nativeConnSupported) {
        s.nativeConn = await shell.call("connection.status");
        s.nativeConnError = "";
        // 中继用量由 App 在后台查询，第一次读状态时还没有；最多补读 3 次，不一直轮询。
        const waitingUsage = (s.nativeConn?.routes || []).some((r) => (r.type === "public_relay" || r.type === "custom_relay") && !r.usage);
        if (waitingUsage && (s.nativeUsageRetry || 0) < 3) {
          s.nativeUsageRetry = (s.nativeUsageRetry || 0) + 1;
          setTimeout(() => { if (ui.view === "settings") void loadNativeConnectionStatus(true); }, 2500);
        } else if (!waitingUsage) {
          s.nativeUsageRetry = 0;
        }
      }
    } catch (error) {
      s.nativeConnError = error?.message || _t("读取本机连接方式失败");
    }
    s.nativeConnLoading = false;
    if (ui.view === "settings") renderMain();
  }
  async function switchNativeConnection(target) {
    const shell = window.piAndroidShell;
    if (!shell?.available || typeof shell.call !== "function") return;
    const s = state();
    const params = typeof target === "string" ? { mode: target } : target;
    if (params.action) {
      // 添加线路改用 App 里的半屏弹层：网页这侧不进忙态、不重绘，刚看的设置页和滚动位置原样留着。
      s.nativeConnError = "";
      try {
        await shell.call("connection.switch", params);
      } catch (error) {
        s.nativeConnError = error?.message || _t("打不开添加线路");
        renderMain();
      }
      return;
    }
    s.nativeConnBusy = true; s.nativeConnError = ""; renderMain();
    try {
      await shell.call("connection.switch", params);
    } catch (error) {
      s.nativeConnError = error?.message || _t("切换连接线路失败");
      s.nativeConnBusy = false;
      renderMain();
    }
  }
  // App 里刚添加完线路会派发这个事件：页面回到线路列表，并把那条新线路高亮一会儿。
  let addedRouteId = null;
  let addedRouteTimer = 0;
  function markAddedRoute(routeId) {
    addedRouteId = routeId || null;
    state().remoteTab = "routes";
    if (addedRouteTimer) clearTimeout(addedRouteTimer);
    addedRouteTimer = setTimeout(() => {
      addedRouteId = null; addedRouteTimer = 0;
      rerenderIfSettings();
    }, 8000);
    rerenderIfSettings();
  }
  function rerenderIfSettings() {
    if (typeof renderMain === "function" && ui.view === "settings") renderMain();
  }
  window.addEventListener("pi-native-route-added", (event) => {
    const id = event?.detail?.routeId;
    if (id) markAddedRoute(id);
  });
  // 连接状态弹层里点「线路」跳过来：滚到当前线路并短暂高亮，回到列表就知道在用哪条。
  let focusRouteId = null;
  let focusRouteTimer = 0;
  function markFocusRoute(routeId) {
    if (!routeId) return;
    focusRouteId = routeId;
    state().remoteTab = "routes";
    if (focusRouteTimer) clearTimeout(focusRouteTimer);
    focusRouteTimer = setTimeout(() => {
      focusRouteId = null; focusRouteTimer = 0;
      rerenderIfSettings();
    }, 3000);
    rerenderIfSettings();
  }
  function scrollToFocusedRoute() {
    if (!focusRouteId) return;
    const item = [...document.querySelectorAll("[data-native-route-list] [data-route-item]")].find((el) => el.dataset.routeItem === focusRouteId);
    if (!item) return;
    try { item.scrollIntoView({ block: "center", behavior: "smooth" }); } catch { /* 老浏览器不滚动，只高亮 */ }
  }
  /** 跳转时这一页可能还没渲染：全局变量兜住时差，渲染这一页时消费掉（60 秒内有效，过期不重放）。 */
  function consumeRouteFocus() {
    const pending = window.piRouteFocus;
    if (!pending || !pending.id) return;
    window.piRouteFocus = null;
    if (Date.now() - (pending.at || 0) > 60_000) return;
    markFocusRoute(pending.id);
  }
  window.addEventListener("pi-route-focus", (event) => {
    const id = event?.detail?.id;
    if (!id) return;
    window.piRouteFocus = null;
    markFocusRoute(id);
  });
  // 页面重建时事件可能已经发过：全局变量兜住时差。
  if (window.__piNativeAddedRoute) markAddedRoute(window.__piNativeAddedRoute);
  async function removeNativeRoute(route) {
    if (!window.confirm(_t("确定移除线路「{label}」？不会影响其他已保存的线路。", { label: route.label }))) return;
    const shell = window.piAndroidShell;
    if (!shell?.available || typeof shell.call !== "function") return;
    const s = state();
    s.nativeConnBusy = true; s.nativeConnError = ""; renderMain();
    try {
      await shell.call("connection.removeRoute", { routeId: route.id });
      await loadNativeConnectionStatus(true);
    } catch (error) {
      s.nativeConnError = error?.message || _t("移除线路失败");
    }
    s.nativeConnBusy = false;
    renderMain();
  }
  async function unpairNativeRemote() {
    if (!window.confirm(_t("确定清除本机的加密远程连接配对信息？你原有的公网地址凭据会保留。"))) return;
    const shell = window.piAndroidShell;
    if (!shell?.available || typeof shell.call !== "function") return;
    const s = state();
    s.nativeConnBusy = true; s.nativeConnError = ""; renderMain();
    try {
      await shell.call("connection.unpairRemote");
      await loadNativeConnectionStatus(true);
    } catch (error) {
      s.nativeConnError = error?.message || _t("解除远程配对失败");
    }
    s.nativeConnBusy = false;
    renderMain();
  }
  function routeTypeMeta(type) {
    if (type === "public_domain") return { label: _t("自有域名"), cls: "kind-domain" };
    if (type === "custom_relay") return { label: _t("自建中继"), cls: "kind-custom-relay" };
    return { label: _t("公共中继"), cls: "kind-public-relay" };
  }
  function routeRefreshIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const p1 = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p1.setAttribute("d", "M21 12a9 9 0 1 1-2.64-6.36");
    const p2 = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p2.setAttribute("d", "M21 3v6h-6");
    svg.append(p1, p2);
    return svg;
  }
  function routeActiveStateBadge(text, quotaExceeded) {
    return h("span", {
      class: `settings-route-state ${quotaExceeded ? "is-quota" : "is-live"}`,
      "data-native-conn-active": "",
    },
      h("span", { class: "settings-route-dot", "aria-hidden": "true" }),
      text);
  }
  function nativeConnectionCard(remoteData) {
    if (!window.piAndroidShell?.available) return null;
    const s = state();
    if (!s.nativeConnLoaded) { s.nativeConnLoaded = true; void loadNativeConnectionStatus(true); }
    if (s.nativeConnSupported === false) {
      return h("section", { class: "card settings-card", "data-native-connection-card": "" },
        h("div", { class: "settings-card-head" },
          h("div", {},
            h("h2", {}, _t("连接线路")),
            h("p", { class: "muted small" }, _t("当前 App 版本暂不支持线路切换与扫码接入，请先到「设置 → 平台 APP 版本」更新客户端。")))));
    }
    const c = s.nativeConn;
    const busy = Boolean(s.nativeConnBusy);
    const loading = Boolean(s.nativeConnLoading);
    const isRemote = c?.active === "remote";
    const lanBadge = typeof window.piAndroidShell?.badge === "function" ? window.piAndroidShell.badge() : null;
    const hasMultiRoutes = Boolean(c && Array.isArray(c.routes));
    const activeRoute = hasMultiRoutes ? c.routes.find((r) => r.active) : null;
    const quotaHit = Boolean(c?.quotaExceeded || activeRoute?.quotaExceeded || remoteData?.connectionState === "quota_exceeded");

    const relayKindLabel = remoteData?.relayMode === "custom" ? _t("自建中继") : remoteData ? _t("公共中继") : _t("加密中继");

    let routeList = null;
    if (hasMultiRoutes) {
      const sortedRoutes = [...c.routes].sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
      const items = sortedRoutes.map((route) => {
        const meta = routeTypeMeta(route.type);
        const isNew = Boolean(addedRouteId && route.id === addedRouteId);
        const stateText = route.quotaExceeded
          ? _t("额度已满")
          : route.type === "public_domain"
            ? (lanBadge?.mode === "lan" ? _t("使用中 · {text}", { text: lanBadge.text }) : _t("使用中"))
            : (route.state && route.state !== "已保存" && route.state !== "使用中" && route.state !== "加密中继"
                ? _t("使用中 · {state}", { state: route.state })
                : _t("使用中"));
        const desc = route.type === "public_domain"
          ? (route.active && lanBadge?.mode === "lan" ? _t("{text}，页面与请求走内网", { text: lanBadge.text }) : _t("直连公网 HTTPS · 同局域网自动直连"))
          : route.type === "custom_relay"
            ? _t("{v1}端到端加密{v2}", { v1: route.relayHost ? `${route.relayHost} · ` : "", v2: route.usage?.kind === "unlimited" ? _t(" · 无限额") : "" })
            : route.quotaExceeded
              ? _t("端到端加密 · 今日已达上限")
              : route.state === "P2P 直连"
                ? _t("端到端加密 · 优先走 P2P 通道")
                : _t("{v1}端到端加密", { v1: route.state && route.state !== "已保存" && route.state !== "使用中" ? `${_t(route.state)} · ` : "" });
        const canRemove = c.routes.length > 1 || !route.active;
        const routeActionBtns = [
          canRemove
            ? h("button", { type: "button", class: "btn small settings-route-remove", disabled: busy, "data-remove-route": route.id, onclick: () => removeNativeRoute(route) }, _t("移除"))
            : null,
          !route.active
            ? h("button", { type: "button", class: "btn primary small", disabled: busy, "data-switch-route": route.id, onclick: () => switchNativeConnection({ routeId: route.id }) }, _t("切换"))
            : null,
        ].filter(Boolean);
        return h("article", {
          class: `settings-route-item${route.active ? " is-active" : ""}${route.quotaExceeded ? " is-quota" : ""}${isNew ? " is-new" : ""}${focusRouteId === route.id ? " is-focus" : ""}`,
          "data-route-item": route.id,
          "data-route-type": route.type,
          "data-route-new": isNew ? "1" : null,
        },
          h("div", { class: "settings-route-meta" },
            h("div", { class: "settings-route-meta-left" },
              h("span", { class: `settings-route-kind ${meta.cls}` }, meta.label),
              isNew ? h("span", { class: "settings-route-new" }, _t("刚刚添加")) : null),
            route.active ? routeActiveStateBadge(stateText, route.quotaExceeded) : null),
          h("div", { class: "settings-route-main" },
            h("strong", { class: "settings-route-title" }, route.label),
            h("p", { class: "muted small settings-route-desc" }, desc)),
          route.type === "public_relay" ? relayUsageBlock(route.usage) : null,
          routeActionBtns.length ? h("div", { class: "settings-route-actions" }, ...routeActionBtns) : null);
      });
      routeList = h("div", { class: "settings-route-list", "data-native-route-list": "" },
        items.length ? items : h("p", { class: "muted small" }, _t("还没有已保存的连接线路，点击下方按钮扫码或输入自有域名添加。")));
      if (focusRouteId) requestAnimationFrame(scrollToFocusedRoute);
    } else if (c) {
      const publicTitle = c.publicHost || _t("自有域名入口");
      const publicDesc = c.publicConfigured
        ? (isRemote ? _t("已保存登录凭据，可一键切回") : (lanBadge?.mode === "lan" ? _t("{text}，页面与请求走内网", { text: lanBadge.text }) : _t("直连公网 HTTPS · 同局域网自动直连")))
        : _t("输入你的公网域名并通过浏览器批准");
      const remoteTitle = c.remoteConfigured ? (c.remoteHostName || _t("我的电脑")) : _t("扫码接入电脑端中继");
      const remoteDesc = c.remoteConfigured
        ? _t("{relayKindLabel} · {v2} · 端到端加密", { relayKindLabel, v2: c.remoteState || _t("就绪") })
        : _t("在电脑端打开配对二维码，手机扫码核对 6 位安全码即可连接");
      const publicItem = h("article", { class: `settings-route-item${!isRemote ? " is-active" : ""}`, "data-route-item": "public" },
        h("div", { class: "settings-route-meta" },
          h("div", { class: "settings-route-meta-left" },
            h("span", { class: "settings-route-kind kind-domain" }, _t("自有域名"))),
          !isRemote ? routeActiveStateBadge(lanBadge?.mode === "lan" ? _t("使用中 · {text}", { text: lanBadge.text }) : _t("使用中"), false) : null),
        h("div", { class: "settings-route-main" },
          h("strong", { class: "settings-route-title" }, publicTitle),
          h("p", { class: "muted small settings-route-desc" }, publicDesc)),
        isRemote
          ? h("div", { class: "settings-route-actions" },
              h("button", { type: "button", class: "btn primary small", disabled: busy, "data-switch-public": "", onclick: () => switchNativeConnection("public") }, c.publicConfigured ? _t("切换") : _t("去配置")))
          : null);
      const remoteItem = h("article", { class: `settings-route-item${isRemote ? " is-active" : ""}`, "data-route-item": "remote" },
        h("div", { class: "settings-route-meta" },
          h("div", { class: "settings-route-meta-left" },
            h("span", { class: `settings-route-kind ${remoteData?.relayMode === "custom" ? "kind-custom-relay" : "kind-public-relay"}` }, relayKindLabel)),
          isRemote ? routeActiveStateBadge(c.remoteState && c.remoteState !== "加密中继" ? _t("使用中 · {remoteState}", { remoteState: _t(c.remoteState) }) : _t("使用中"), quotaHit) : null),
        h("div", { class: "settings-route-main" },
          h("strong", { class: "settings-route-title" }, remoteTitle),
          h("p", { class: "muted small settings-route-desc" }, remoteDesc)),
        !isRemote
          ? h("div", { class: "settings-route-actions" },
              h("button", { type: "button", class: "btn primary small", disabled: busy, "data-switch-remote": "", onclick: () => switchNativeConnection("remote") }, c.remoteConfigured ? _t("切换") : _t("扫码连接")))
          : null);
      routeList = h("div", { class: "settings-route-list", "data-native-route-list": "" },
        isRemote ? remoteItem : publicItem,
        isRemote ? publicItem : remoteItem);
    } else if (loading) {
      routeList = skeletonRows(2);
    }

    const bottomActions = hasMultiRoutes || s.nativeRoutesSupported
      ? h("div", { class: "settings-route-add-actions" },
          h("button", { type: "button", class: "btn primary small", disabled: busy, "data-add-relay-scan": "", onclick: () => switchNativeConnection({ action: "scan_relay" }) }, _t("扫码添加中继")),
          h("button", { type: "button", class: "btn small", disabled: busy, "data-add-domain": "", onclick: () => switchNativeConnection({ action: "add_domain" }) }, _t("添加自有域名")))
      : (c?.remoteConfigured
          ? h("div", { class: "settings-run-actions" },
              h("button", { type: "button", class: "btn small", disabled: busy, "data-unpair-remote": "", onclick: unpairNativeRemote }, _t("解除中继配对")))
          : null);

    return h("section", { class: "card settings-card", "data-native-connection-card": "" },
      h("div", { class: "settings-card-head settings-native-head" },
        h("div", {},
          h("h2", {}, _t("连接线路")),
          h("p", { class: "muted small" }, _t("各线路独立保存，随时一键切换"))),
        h("button", {
          type: "button",
          class: "btn small settings-route-refresh",
          disabled: loading || busy,
          "data-native-conn-refresh": "",
          onclick: () => loadNativeConnectionStatus(true),
        }, routeRefreshIcon(), h("span", {}, loading ? _t("读取中…") : _t("刷新")))),
      quotaHit
        ? h("p", { class: "settings-remote-quota-alert", role: "alert", "data-quota-alert": "" },
            remoteData?.quotaNotice || _t("公共中继今日免费额度（150 MB / 20,000 帧）已用完，次日 UTC 0 点自动重置；可切换到自有域名或自建中继线路。"))
        : null,
      routeList,
      s.nativeConnError ? h("p", { class: "field-error", role: "alert" }, s.nativeConnError) : null,
      bottomActions);
  }
  /* ------------------------------ 链接设备列表 ------------------------------ */
  const TIER_LABEL = { good: _t("流畅"), fair: _t("一般"), poor: _t("较慢"), unknown: _t("未测速") };
  const PLATFORM_LABEL = { android: "Android", ios: "iOS" };
  const ROUTE_NOTE = { public_relay: _t("公共中继"), custom_relay: _t("自建中继"), domain: _t("自有域名") };
  function formatRate(kbps) {
    return kbps >= 1024 ? `${(kbps / 1024).toFixed(1)} MB/s` : `${Math.max(1, Math.round(kbps))} KB/s`;
  }
  // 通道标签：在线时按实际走的通道（直连优先，其次中继种类），离线统一灰色。
  function deviceChannel(d) {
    if (!d.online) return { label: _t("离线"), cls: "is-off" };
    if (d.route === "domain") return { label: _t("自有域名"), cls: "kind-domain" };
    if (d.pathKind === "lan") return { label: _t("局域网直连"), cls: "kind-direct" };
    if (d.pathKind === "p2p") return { label: _t("P2P 直连"), cls: "kind-direct" };
    // 中继记录本身没通道、但同一台手机的自有域名会话在线：按实际在用的线路显示。
    if (!d.pathKind && (d.routes || []).some((r) => r.route === "domain" && r.online)) return { label: _t("自有域名"), cls: "kind-domain" };
    return d.route === "custom_relay" ? { label: _t("自建中继"), cls: "kind-custom-relay" } : { label: _t("公共中继"), cls: "kind-public-relay" };
  }
  function deviceRouteNote(d) {
    const other = (d.routes || []).filter((r) => r.route !== d.route).map((r) => ROUTE_NOTE[r.route]);
    const extra = other.length ? _t(" · 另有{v1}会话", { v1: [...new Set(other)].join("/") }) : "";
    if (d.route === "domain") return _t("线路：自有域名{extra}", { extra });
    const kind = d.route === "custom_relay" ? _t("自建中继") : _t("公共中继");
    const host = d.routeHost ? ` · ${d.routeHost}` : "";
    return d.online && (d.pathKind === "lan" || d.pathKind === "p2p") ? _t("中继备用：{kind}{host}{extra}", { kind, host, extra }) : _t("线路：{kind}{host}{extra}", { kind, host, extra });
  }
  function deviceQualityLine(d) {
    if (d.route === "domain") return h("span", { class: "link-quality is-unknown", "data-device-quality": "unknown" }, _t("自有域名按请求访问，暂不测速"));
    const q = d.quality;
    if (!q || q.tier === "unknown") {
      return h("span", { class: "link-quality is-unknown", "data-device-quality": "unknown" }, d.online ? _t("暂未测得网速") : _t("暂无测速记录"));
    }
    const detail = [q.rttMs !== undefined ? _t("延迟 {rttMs} ms", { rttMs: q.rttMs }) : "", q.kbps !== undefined ? formatRate(q.kbps) : "", d.online ? "" : _t("{v1}测得", { v1: ago(q.at) })].filter(Boolean).join(" · ");
    return h("span", { class: `link-quality is-${q.tier}`, "data-device-quality": q.tier },
      h("span", { class: "link-quality-dot", "aria-hidden": "true" }),
      h("strong", {}, _t("{v1}网速{v2}", { v1: d.online ? "" : _t("上次"), v2: TIER_LABEL[q.tier] })),
      detail ? h("span", { class: "muted small" }, ` · ${detail}`) : null);
  }
  function deviceRow(d, busy) {
    const s = state();
    const ch = deviceChannel(d);
    const fresh = s.remoteHighlight === d.id && Date.now() - (s.remoteHighlightAt || 0) < 8000;
    return h("div", { class: `link-device${d.online ? "" : " is-offline"}${fresh ? " is-new" : ""}`, "data-remote-device-id": d.id, "data-device-route": d.route, "data-device-channel": ch.label },
      h("div", { class: "link-device-icon", "aria-hidden": "true" }, "📱"),
      h("div", { class: "link-device-main" },
        h("div", { class: "link-device-title" },
          h("strong", {}, d.name),
          fresh ? h("span", { class: "settings-route-new" }, _t("刚刚添加")) : null),
        h("div", { class: "muted small" }, `${PLATFORM_LABEL[d.platform] || d.platform || _t("设备")} · ${d.online ? _t("在线") : _t("最近活跃 {v1}", { v1: beijing(d.lastSeenAt) })} · ${deviceRouteNote(d)}`),
        deviceQualityLine(d),
        relayUsageBlock(d.usage)),
      h("div", { class: "link-device-side" },
        h("span", { class: `settings-route-kind link-channel ${ch.cls}`, "data-device-channel-tag": "" }, ch.label),
        h("button", { type: "button", class: "btn small", disabled: busy, onclick: () => revokeRemoteDevice(d) }, _t("撤销"))));
  }

  function remoteSection() {
    const s = state();
    consumeRouteFocus();
    if (!s.remoteLoaded) { s.remoteLoaded = true; void loadRemoteStatus(true); }
    const data = s.remote;
    const busy = Boolean(s.remoteBusy);
    const devices = (data?.devices || []).filter((d) => !d.revokedAt);
    const stateCls = data?.connectionState === "lan" || data?.connectionState === "p2p" || data?.connectionState === "relay"
      ? "ok"
      : data?.connectionState === "quota_exceeded"
        ? "failed"
        : data?.connectionState === "recovering"
          ? "warn"
          : "";
    const isAndroidApp = Boolean(window.piAndroidShell?.available);

    const hostConnectCard = h("section", { class: "card settings-card", "data-remote-connect-card": "" },
      h("div", { class: "settings-card-head" },
        h("div", {},
          h("h2", {}, _t("链接设备")),
          h("p", { class: "muted small" }, isPublic()
            ? _t("用手机相机或浏览器扫码加入，设备经端到端加密通道访问这台电脑上的 Heji。")
            : _t("用手机 App 扫码加入，设备经端到端加密通道访问这台电脑上的 Heji。"))),
        h("div", { class: "settings-card-actions" },
          h("span", { class: `settings-run-state ${stateCls}`, "data-remote-state": "" }, data ? data.connectionLabel : _t("读取中…")),
          h("button", { type: "button", class: "btn primary", disabled: busy || !data, "data-remote-add": "", onclick: () => openLinkModal() }, _t("新增设备")))),
      data?.quotaNotice ? h("p", { class: "settings-remote-quota-alert", role: "alert", "data-host-quota-alert": "" }, data.quotaNotice) : null,
      s.remoteError ? h("p", { class: "field-error", role: "alert" }, s.remoteError) : null,
      s.remoteNotice ? h("p", { class: "muted small", role: "status" }, s.remoteNotice) : null,
      !data
        ? skeletonRows(2)
        : devices.length === 0
          ? h("div", { class: "link-empty", "data-link-empty": "" },
              h("strong", {}, _t("还没有链接的设备")),
              h("span", { class: "muted small" }, _t("点「新增设备」，选好线路后用手机扫码，电脑上确认即可。")),
              h("button", { type: "button", class: "btn primary", onclick: () => openLinkModal() }, _t("新增设备")))
          : h("div", { class: "link-device-list", "data-link-device-list": "" }, devices.map((d) => deviceRow(d, busy))),
      h("div", { class: "settings-run-actions link-list-foot" },
        h("button", { type: "button", class: "btn small", disabled: s.remoteLoading, onclick: () => loadRemoteStatus(true) }, _t("刷新状态")),
        h("span", { class: "muted small" }, _t("撤销后立即断开该设备并失效其登录凭据。"))),
      h("p", { class: "muted small settings-remote-privacy" }, _t("隐私说明：中继服务器仅转发端到端加密密文，不保存聊天、文件或模型 API Key；中继可见连接 IP、在线状态与帧大小。")));

    const savedRoutes = data?.routes || [];
    const hostAdvancedCard = h("section", { class: "card settings-card" },
      h("details", { class: "settings-remote-advanced", open: Boolean(s.remoteAdvOpen), ontoggle: (ev) => { s.remoteAdvOpen = ev.target.open; } },
        h("summary", { class: "settings-remote-summary" }, _t("高级设置（本机名称、远程服务开关、我的线路）")),
        h("div", { class: "settings-remote-form" },
          h("label", { class: "settings-remote-field" },
            h("span", { class: "small" }, _t("电脑显示名称")),
            h("input", {
              type: "text", class: "input", maxlength: "60",
              value: s.remoteHostName ?? data?.hostName ?? "",
              oninput: (ev) => { s.remoteHostName = ev.target.value; s.remoteDraftDirty = true; },
            })),
          h("div", { class: "settings-run-actions" },
            h("button", {
              type: "button", class: "btn primary small", disabled: busy || !data,
              onclick: () => saveRemoteConfig({ hostName: s.remoteHostName ?? data?.hostName ?? "" }),
            }, _t("保存名称")),
            h("button", {
              type: "button", class: `btn small ${data?.enabled ? "" : "primary"}`, disabled: busy || !data, "data-remote-toggle": "",
              onclick: () => saveRemoteConfig({ enabled: !data.enabled }),
            }, data?.enabled ? _t("关闭远程连接") : _t("开启远程连接"))),
          h("div", { class: "settings-remote-field" },
            h("span", { class: "small" }, _t("我的线路")),
            savedRoutes.length === 0
              ? h("p", { class: "muted small" }, _t("还没有自建中继或自有域名线路。在「新增设备」里选线路时可以添加。"))
              : h("div", { class: "link-saved-routes", "data-link-saved-routes": "" }, savedRoutes.map((r) => h("div", { class: "link-saved-route" },
                  h("span", { class: `settings-route-kind ${r.type === "domain" ? "kind-domain" : "kind-custom-relay"}` }, ROUTE_KIND[r.type]),
                  h("span", { class: "link-saved-route-name" }, r.name === routeHost(r.url) ? r.name : `${r.name} · ${routeHost(r.url)}`),
                  h("button", { type: "button", class: "btn small", disabled: busy, onclick: () => removeLinkRoute(r) }, _t("移除")))))))));

    // 3 个页头二级标签：连接线路（这台设备怎么连出去）/ 链接设备（别的设备怎么连进来）/ 基础资源（网络资源与高级设置）。
    // 桌面端没有线路卡，只留后两个标签；手机端有待批准的配对请求时自动落到链接设备。
    const autoOpenHost = data?.activePairing?.status === "awaiting_approval" || (s.devicePairs || []).length > 0;
    const tabs = isAndroidApp ? REMOTE_TABS : REMOTE_TABS.filter(([id]) => id !== "routes");
    const tabIds = tabs.map(([id]) => id);
    const activeTab = tabIds.includes(s.remoteTab) ? s.remoteTab : (autoOpenHost ? "devices" : tabIds[0]);
    const panel = activeTab === "routes"
      ? [nativeConnectionCard(data)]
      : activeTab === "devices"
        ? [hostConnectCard]
        : [...networkGroup(), hostAdvancedCard];
    return [
      remoteTabs(tabs, activeTab),
      h("div", {
        class: "settings-remote-panel",
        role: "tabpanel",
        id: `settings-remote-panel-${activeTab}`,
        "aria-labelledby": `settings-remote-tab-${activeTab}`,
        "data-remote-tab-panel": activeTab,
        tabindex: "0",
      }, ...panel),
    ];
  }

  /** 网络及设备页头二级标签：连接线路 / 链接设备 / 基础资源（扁平底，仅选中项走公共玻璃指示器）。 */
  const REMOTE_TABS = [["routes", _t("连接线路")], ["devices", _t("链接设备")], ["resources", _t("基础资源")]];
  function remoteTabs(tabs, active) {
    return h("div", {
      class: "inpage-tabs settings-management-tabs settings-remote-tabs",
      role: "tablist",
      "aria-label": _t("网络及设备分类"),
      onkeydown: (event) => {
        const order = tabs.map(([id]) => id);
        const from = order.indexOf(active);
        const next = event.key === "ArrowRight" ? (from + 1) % order.length
          : event.key === "ArrowLeft" ? (from + order.length - 1) % order.length
            : event.key === "Home" ? 0
              : event.key === "End" ? order.length - 1
                : -1;
        if (next < 0) return;
        event.preventDefault();
        selectRemoteTab(order[next]);
      },
    }, ...tabs.map(([id, label]) => h("button", {
      type: "button",
      role: "tab",
      id: `settings-remote-tab-${id}`,
      class: id === active ? "active" : "",
      "aria-selected": String(id === active),
      tabindex: id === active ? "0" : "-1",
      "data-remote-tab": id,
      onclick: () => selectRemoteTab(id),
    }, label)));
  }
  function selectRemoteTab(id) {
    const s = state();
    if (s.remoteTab === id) return;
    s.remoteTab = id;
    renderMain();
    requestAnimationFrame(() => {
      const button = document.querySelector(`[data-remote-tab="${id}"]`);
      if (button && document.activeElement !== button) button.focus({ preventScroll: true });
    });
  }
  /** 只有切到电脑端远程服务页签才读网络资源，避免停在连接线路时空跑占位。 */
  function networkGroup() {
    if (!resourcesPanelReady()) return [resourcePanelPlaceholder(_t("网络资源"))];
    return [window.piResourcePanels.network()];
  }

  // 每个设置页的渲染器；目录（home）在 PC 上就是导航页，手机上只显示组目录。
  // 能力增强（方案 A · 原生清单流）：服务连接与技能；统一术语为「服务 / 账号 / 权限 / 使用记录」。
  // 凭据只在内存里停留到验证完成，之后由宿主存进 Vault；接口不回显。
  const connectionsState = {loaded:false,loading:false,cliLoading:false,busy:false,error:"",notice:"",connections:[],services:[],cli:[],legacy:[],catalog:[],policies:[],sessions:[],audit:[],filterConnection:"",filterSession:"",view:"home",provider:"github",mode:"api",accountId:"",step:1,draft:null,available:null,availableBusy:false,availableAttempted:false,manualOpen:false,showAddMore:{},successId:"",auditLoaded:false};
  const connectionBadge = (c) => {
    if (c.expired || c.status === "needs_reauth") return { text: _t("需重新授权"), cls: "warn" };
    if (c.status === "pending") return { text: _t("待确认"), cls: "warn" };
    if (c.status === "verifying") return { text: _t("验证中"), cls: "" };
    if (c.status === "refreshing") return { text: _t("刷新中"), cls: "" };
    if (c.status === "connected") return { text: _t("已连接"), cls: "ok" };
    return { text: _t("已断开"), cls: "" };
  };
  const connectionNeedsAttention = (c) => c.expired || c.status === "needs_reauth" || c.status === "pending";
  const connectionPolicyOf = (c) => connectionsState.policies.find((p) => p.connectionId === c.id);
  // 目录里的能力是全局的：这条连接只拥有自己驱动 + 自己授权范围覆盖的那一部分。
  const connectionCapsOf = (c) => connectionsState.catalog.filter((cap) => cap.provider === c.provider && (!cap.drivers || cap.drivers.includes(c.driverId)) && (!cap.scopes || cap.scopes.every((id) => (c.oauthScopes || []).includes(id))));
  const connectionReadCaps = (c) => connectionCapsOf(c).filter((cap) => cap.risk === "read");
  const connectionWriteCaps = (c) => connectionCapsOf(c).filter((cap) => cap.risk !== "read");
  let connectionSecret = "";
  const connectionProviders = {
    github: { name: "GitHub", mark: "GH", description: _t("仓库、Issue、PR 与版本发布"), tokenUrl: "https://github.com/settings/personal-access-tokens/new", guideUrl: "https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens" },
    cloudflare: { name: "Cloudflare", mark: "CF", description: _t("查询域名解析、Workers 与 Pages 部署"), tokenUrl: "https://dash.cloudflare.com/profile/api-tokens", guideUrl: "https://developers.cloudflare.com/fundamentals/api/get-started/create-token/" },
    aliyun: { name: _t("阿里云"), mark: _t("云"), description: _t("查看 ECS、轻量服务器与域名到期时间"), tokenUrl: "", guideUrl: "https://help.aliyun.com/zh/cli/" },
    google: { name: "Google", mark: "G", description: _t("读取与起草邮件，或查看日历日程"), tokenUrl: "", guideUrl: "https://developers.google.com/workspace/guides/workspace-cli" },
    bing: { name: _t("Bing 站长平台"), mark: "B", description: _t("网站在 Bing 搜索里的展示与点击"), tokenUrl: "https://www.bing.com/webmasters", guideUrl: "https://learn.microsoft.com/en-us/bingwebmaster/getting-access" },
  };
  const connectionCard = (title, body) => h("section", { class: "card settings-card connection-card" }, title ? h("h2", {}, title) : null, ...body);
  const connectionLink = (url, label) => h("a", { class: "btn small", href: url, target: "_blank", rel: "noopener noreferrer" }, label);
  const connectionLabel = (id) => connectionProviders[id]?.name || id;
  const connectionResourceLabel = (value) => value.replace(/^repo:/, "").replace(/^zone:/, _t("域名区域 · ")).replace(/^account:/, _t("账号 · ")).replace(/^calendar:/, _t("日历 · ")).replace(/^mailbox:/, _t("邮箱 · ")).replace(/^region:/, _t("地域 · ")).replace(/^ecs:/, "ECS · ").replace(/^swas:/, _t("轻量服务器 · ")).replace(/^domain:/, _t("域名 · ")).replace(/^site:/, _t("站点 · "));
  const connectionResourceKind = (value) => value.startsWith("repo:") ? _t("仓库") : value.startsWith("zone:") ? _t("域名区域") : value.startsWith("account:") ? _t("账号") : value.startsWith("calendar:") ? _t("日历") : value.startsWith("mailbox:") ? _t("邮箱") : value.startsWith("region:") ? _t("地域") : value.startsWith("ecs:") ? "ECS" : value.startsWith("swas:") ? _t("轻量服务器") : value.startsWith("domain:") ? _t("域名") : value.startsWith("site:") ? _t("站点") : _t("资源");
  const connectionResourceSummary = (c) => {
    const list = Array.isArray(c.resources) ? c.resources : [];
    if (!list.length) return _t("未选资源");
    if (list.every((r) => r.startsWith("repo:"))) return _t("{length} 个仓库", { length: list.length });
    if (list.every((r) => r.startsWith("mailbox:"))) return _t("个人邮箱");
    if (list.every((r) => r.startsWith("calendar:"))) return _t("{length} 个日历", { length: list.length });
    if (list.every((r) => r.startsWith("domain:"))) return _t("{length} 个域名", { length: list.length });
    if (list.every((r) => r.startsWith("site:"))) return _t("{length} 个站点", { length: list.length });
    return _t("{length} 项资源", { length: list.length });
  };
  const connectionPermSummary = (c) => {
    const policy = connectionPolicyOf(c);
    const opened = connectionWriteCaps(c).filter((cap) => policy?.allowedCapabilityIds?.includes(cap.id));
    if (!opened.length) return _t("仅只读");
    if (opened.length === 1) return _t("允许读取与{title}", { title: opened[0].title });
    return _t("允许读取与 {length} 项写操作", { length: opened.length });
  };
  const connectionAccountSubtitle = (c) => {
    const handle = c.provider === "github" && c.account && !c.account.startsWith("@") ? `@${c.account}` : (c.account || connectionLabel(c.provider));
    // 标题已经是这个账号（如邮箱地址）时副标题不再重复一遍。
    const sameAsTitle = String(c.label || "").trim().toLowerCase() === String(handle || "").replace(/^@/, "").trim().toLowerCase();
    const parts = [sameAsTitle ? "" : handle, connectionResourceSummary(c)];
    if (c.status === "connected" && !c.expired) parts.push(connectionPermSummary(c));
    return parts.filter(Boolean).join(" · ");
  };
  // 服务清单来自宿主；读不到时用与契约一致的兜底值，页面不会空着。
  const connectionFallbackServices = [
    { id: "github", name: "GitHub", description: _t("仓库、Issue、PR 与版本发布"), modes: [{ kind: "cli", label: "GitHub CLI", available: true }, { kind: "api", label: _t("访问令牌"), available: true }] },
    { id: "cloudflare", name: "Cloudflare", description: _t("查询域名解析、Workers 与 Pages 部署"), modes: [{ kind: "cli", label: "Cloudflare CLI", available: true }, { kind: "api", label: _t("访问令牌"), available: true }] },
    { id: "google", name: "Google", description: _t("读取与起草邮件，或查看日历日程"), modes: [{ kind: "cli", label: "Google Workspace CLI", available: true }, { kind: "api", label: _t("Google 授权"), available: true }, { kind: "mcp", label: _t("官方远端 MCP"), available: false }] },
    { id: "aliyun", name: _t("阿里云"), description: _t("查看 ECS、轻量服务器与域名到期时间"), modes: [{ kind: "cli", label: _t("阿里云 CLI"), available: true }] },
    { id: "bing", name: _t("Bing 站长平台"), description: _t("网站在 Bing 搜索里的展示与点击"), modes: [{ kind: "api", label: "API Key", available: true }] },
  ];
  const connectionServices = () => connectionsState.services?.length ? connectionsState.services : connectionFallbackServices;
  // 外部增强服务按用途分五类：邮件 / 日历 / 云服务器 / Git / 搜索引擎。
  // Google 账号同时提供邮件与日历，所以两个类别各出现一次：邮件走平台 OAuth（api），日历走本机命令行（cli）。
  const CONNECTION_CATEGORIES = [
    { id: "mail", label: _t("邮件"), desc: _t("读取、起草与发送邮件") },
    { id: "calendar", label: _t("日历"), desc: _t("查看日程安排") },
    { id: "cloud", label: _t("云服务器"), desc: _t("实例、域名解析与部署") },
    { id: "git", label: "Git", desc: _t("仓库、Issue、PR 与版本发布") },
    { id: "search", label: _t("搜索引擎"), desc: _t("网站在搜索里的展示与点击") },
  ];
  const CONNECTION_CATEGORY_SERVICES = {
    mail: [{ id: "google", mode: "api", description: _t("读取与起草邮件，需要时逐次确认后发信") }],
    calendar: [{ id: "google", mode: "cli", description: _t("查看日历日程（只读）") }],
    cloud: [{ id: "aliyun" }, { id: "cloudflare" }],
    git: [{ id: "github" }],
    search: [{ id: "bing" }],
  };
  /** 一条已连接账号属于哪些类别：Google 按资源与连接方式分到邮件 / 日历，可能同时属于两组。 */
  const connectionCategoriesOf = (c) => {
    if (c.provider === "github") return ["git"];
    if (c.provider === "aliyun" || c.provider === "cloudflare") return ["cloud"];
    if (c.provider === "bing") return ["search"];
    if (c.provider === "google") {
      const resources = Array.isArray(c.resources) ? c.resources : [];
      const list = [];
      const mail = resources.some((r) => r.startsWith("mailbox:")) || c.mode === "api" || c.driverId === "google-oauth";
      const calendar = resources.some((r) => r.startsWith("calendar:")) || c.mode === "cli" || c.driverId === "gwscli";
      if (mail) list.push("mail");
      if (calendar) list.push("calendar");
      return list.length ? list : ["mail"];
    }
    return [];
  };
  const connectionCliOf = (provider) => provider === "github" ? "gh" : provider === "cloudflare" ? "cf" : provider === "google" ? "gwscli" : provider === "aliyun" ? "aliyun" : "";
  const connectionGoogleAuth = () => connectionsState.provider === "google" && connectionsState.mode === "api";
  const GOOGLE_SCOPE_OPTIONS = [
    { id: "gmail.readonly", label: _t("读取邮件（必选）"), note: _t("搜索邮件会话、查看邮件正文") },
    { id: "gmail.compose", label: _t("起草邮件"), note: _t("写入草稿箱，不会自动发出") },
    { id: "gmail.send", label: _t("以你的身份发信"), note: _t("每次发信前仍会在会话里向你逐次确认") },
  ];
  const connectionCli = (provider) => (connectionsState.cli || []).find((x) => x.cli === connectionCliOf(provider));
  const connectionModeLabel = (service, kind) => service?.modes?.find((m) => m.kind === kind)?.label || ({ cli: _t("本机命令行"), mcp: "MCP", api: _t("访问令牌") })[kind] || kind;
  const connectionSourceOf = (connection) => connection.source?.label || connectionModeLabel(connectionServices().find((s) => s.id === connection.provider), connection.mode || "api");
  function connectionWizardSteps(provider = connectionsState.provider, mode = connectionsState.mode) {
    if (provider === "google" && mode === "api") return ["scopes", "confirm"];
    const cli = mode === "cli" ? connectionCli(provider) : null;
    if ((provider === "github" || provider === "cloudflare") && mode === "cli" && cli?.detected) return ["resources", "confirm"];
    return ["auth", "resources", "confirm"];
  }
  const connectionStepKey = () => {
    const steps = connectionWizardSteps();
    return steps[Math.min(Math.max(connectionsState.step, 1), steps.length) - 1];
  };
  function connectionRerender() { if (ui.view === "settings") renderMain(); }
  /** 从 Google 回调回来时地址栏带着结果：只提示一次，然后从地址里抹掉。 */
  function consumeGoogleResult() {
    const hash = String(location.hash || ""), query = hash.includes("?") ? hash.slice(hash.indexOf("?") + 1) : "";
    if (!query.includes("google=")) return null;
    const result = new URLSearchParams(query).get("google") || "";
    const rest = new URLSearchParams(query); rest.delete("google");
    const clean = hash.split("?")[0] + (rest.toString() ? `?${rest}` : "");
    try { history.replaceState(null, "", `${location.pathname}${location.search}${clean}`); } catch {}
    if (window.opener && window.opener !== window) {
      try { window.opener.postMessage({ source: "heji-google-oauth", google: result }, location.origin); } catch {}
      setTimeout(() => { try { window.close(); } catch {} }, 50);
    }
    return result;
  }
  async function loadConnectionsCli({ force = false } = {}) {
    const s = connectionsState;
    if (s.cliLoading && !force) return;
    const token = (s.cliPollToken = (s.cliPollToken || 0) + 1);
    s.cliLoading = true;
    connectionRerender();
    const deadline = Date.now() + 30000;
    let refresh = force;
    try {
      while (true) {
        const data = await api(refresh ? "/api/capabilities/cli?refresh=1" : "/api/capabilities/cli", { retry: false });
        if (s.cliPollToken !== token) return;
        refresh = false;
        if (Array.isArray(data?.cli)) {
          s.cli = data.cli;
          if (s.view === "wizard" && s.provider === "aliyun" && s.draft) {
            const profiles = connectionCli("aliyun")?.profiles || [];
            if (profiles.length && !profiles.some((p) => p.name === s.draft.profile)) {
              s.draft.profile = profiles.find((p) => p.name === "pi-agent")?.name || profiles[0].name;
            }
          }
        }
        if (!data?.pending || Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 600));
        if (s.cliPollToken !== token) return;
      }
    } catch {
      // 本机 CLI 探测属于辅助检测：失败或超时不阻断主列表，也不弹出整页错误条。
    } finally {
      if (s.cliPollToken === token) {
        s.cliLoading = false;
        connectionRerender();
      }
    }
  }
  async function loadConnections() {
    const s = connectionsState; if (s.loading) return;
    const googleResult = consumeGoogleResult();
    s.loading = true; s.error = ""; s.notice = "";
    if (googleResult === "connected") s.notice = _t("Google 账号已连接。如需开启起草或发信，可在账号详情中打开对应开关。");
    else if (googleResult === "denied" || googleResult === "access_denied") s.error = _t("你取消了 Google 授权，未建立连接。");
    else if (googleResult) s.error = connectionError({ code: googleResult });
    const results = await Promise.allSettled([api("/api/capabilities/connections?cli=0"), api("/api/capabilities/catalog")]);
    let connectionsOk = false;
    let needCli = false;
    results.forEach((result, i) => {
      if (result.status === "rejected") s.error = connectionError(result.reason);
      else if (i === 0) {
        connectionsOk = true;
        const nextList = Array.isArray(result.value?.connections) ? result.value.connections : [];
        if (s.lastCreated && !nextList.some((c) => c.id === s.lastCreated.id)) nextList.push(s.lastCreated);
        s.connections = nextList;
        s.policies = Array.isArray(result.value?.policies) ? result.value.policies : [];
        s.services = Array.isArray(result.value?.services) ? result.value.services : [];
        if (Array.isArray(result.value?.cli)) s.cli = result.value.cli;
        s.legacy = Array.isArray(result.value?.legacy) ? result.value.legacy : [];
        if (result.value?.cliPending) needCli = true;
      }
      else s.catalog = Array.isArray(result.value?.capabilities) ? result.value.capabilities : [];
    });
    if (connectionsOk) s.loaded = true;
    s.loading = false; connectionRerender();
    if (connectionsOk && needCli) void loadConnectionsCli();
  }
  function connectionError(error) {
    const code = error?.code || error?.message || "";
    if (error?.status === 401) return _t("登录已过期，请重新登录后继续；账号名称和资源草稿仍会保留。");
    if (error?.status === 403) return _t("当前入口没有管理连接的权限，请在已授权的入口操作。");
    if (/CLI_NOT_INSTALLED/.test(code)) return _t("本机没有找到这个命令行工具。先在终端安装并登录，或改用访问令牌。");
    if (/CLI_NOT_AUTHORIZED/.test(code)) return _t("本机的命令行工具还没有登录。先在终端登录一次，再回来重试。");
    if (/CLI_CREDENTIAL_EXPIRED/.test(code)) return _t("本机命令行登录已过期，请先在终端重新登录，再回来刷新连接。");
    if (/CLI_PROVIDER_MISMATCH|PROVIDER_MISMATCH/.test(code)) return _t("这个命令行工具不属于所选服务。");
    if (/CLI_COMMAND_UNAVAILABLE/.test(code)) return _t("本机命令行版本缺少所需命令，请升级后重试。");
    if (/APPROVAL_REQUIRED/.test(code)) return _t("这次读取被 Google 命令行拦下，需要在终端确认一次。");
    if (/NOT_A_TOKEN_CONNECTION/.test(code)) return _t("这个连接由本机命令行持有凭据，没有可读取的访问令牌。");
    if (/AUTH_FAILED/.test(code)) return _t("凭据无效、已过期，或没有所选资源的权限。请核对后重试。");
    if (/CLI_ACCOUNT_CHANGED/.test(code)) return _t("本机命令行登录的账号已更换，请重新验证连接。");
    if (/OAUTH_CLIENT_MISSING/.test(code)) return _t("平台还没有配置 Google OAuth 客户端：把 Web 类型客户端 JSON 存到 ~/.pi-agent-gui/secrets/google-oauth-client.json（权限 0600），或配置 GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET。");
    if (/OAUTH_STATE_EXPIRED|OAUTH_STATE_INVALID/.test(code)) return _t("这次授权已过期，请重新点击授权。");
    if (/OAUTH_NO_REFRESH_TOKEN|OAUTH_SCOPE_MISSING/.test(code)) return _t("Google 没有返回完整授权，请重新授权并勾选需要的权限。");
    if (/AUTH_IDENTITY_UNVERIFIED/.test(code)) return _t("本机命令行未返回可核对的账号，写操作已被拒绝。重新登录后刷新连接即可恢复。");
    if (/INVALID_PROFILE/.test(code)) return _t("请选择有效的阿里云登录配置。");
    if (/INVALID_RESOURCE/.test(code)) return connectionsState.provider === "bing" ? _t("这个网站不在这把 Key 名下，或还没在 Bing 站长平台验证。") : _t("资源范围不正确，请核对所选地域、实例、域名或资源标识。");
    if (/RESOURCE_IN_USE/.test(code)) return _t("该账号已连接，请在已连接列表管理或更换连接方式。");
    if (/INVALID_TOKEN|INVALID_INPUT/.test(code)) return _t("请核对账号名称、令牌和资源内容。");
    if (error?.status === 408 || error?.status === 504 || /TIMEOUT|AbortError|超时/.test(code)) return _t("请求超时，请稍后重试。");
    if (/RATE_LIMITED/.test(code)) return _t("请求过于频繁，请稍后重试。");
    if (/UPSTREAM_UNAVAILABLE|UPSTREAM_FAILED/.test(code)) return _t("暂时无法访问该服务，请检查网络后重试。");
    return _t("暂时无法完成操作，请检查网络后重试。");
  }
  async function connectionAction(work) {
    const s = connectionsState; if (s.busy) return;
    s.busy = true; s.error = ""; connectionRerender();
    let done = false;
    try { await work(); done = true; await loadConnections(); }
    catch (error) {
      if (done) { s.error = ""; s.notice = _t("已保存；列表刷新超时，稍后刷新页面即可查看最新状态。"); }
      else s.error = connectionError(error);
    }
    finally { s.busy = false; connectionRerender(); }
  }
  function resetConnectionsHomeState() {
    connectionSecret = "";
    Object.assign(connectionsState, { view: "home", draft: null, error: "", successId: "", accountId: "", lastCreated: null, available: null, availableBusy: false, availableAttempted: false, manualOpen: false, showAddMore: {} });
  }
  function connectionApplyRoute(hash, { replace = false } = {}) {
    if (window.piRouter) {
      if (location.hash === hash) { connectionRerender(); return; }
      if (replace && typeof window.piRouter.replace === "function") window.piRouter.replace(hash);
      else if (typeof window.piRouter.navigate === "function") window.piRouter.navigate(hash);
      else location.hash = hash;
      return;
    }
    if (typeof window.route === "function") {
      if (location.hash === hash) { connectionRerender(); return; }
      if (replace) location.replace(hash);
      else location.hash = hash;
      return;
    }
    const m = /^#\/settings\/enhancement(?:\/([A-Za-z0-9_-]+))?$/.exec(hash);
    if (m) {
      state().section = "enhancement";
      state().extra = m[1] || null;
    }
    connectionRerender();
  }
  function connectionOpenAccount(c) {
    const s = connectionsState;
    s.provider = c.provider;
    s.accountId = c.id;
    s.view = "manage";
    s.error = "";
    s.successId = "";
    connectionApplyRoute(`#/settings/enhancement/account-${c.id}`);
  }
  function connectionBack({ toHome = false } = {}) {
    const inSubRoute = !!enhancementAccountRoute() || !!enhancementConnectRoute();
    if (window.piRouter) {
      if (toHome) {
        resetConnectionsHomeState();
        if (inSubRoute && typeof window.piRouter.backTo === "function") window.piRouter.backTo("#/settings/enhancement");
        else if (inSubRoute && typeof window.piRouter.replace === "function") window.piRouter.replace("#/settings/enhancement");
        else connectionRerender();
        return;
      }
      connectionSecret = "";
      connectionsState.draft = null;
      connectionsState.error = "";
      if (inSubRoute && typeof window.piRouter.back === "function") window.piRouter.back("#/settings/enhancement");
      else { resetConnectionsHomeState(); connectionRerender(); }
      return;
    }
    resetConnectionsHomeState();
    if (inSubRoute) connectionApplyRoute("#/settings/enhancement");
    else connectionRerender();
  }
  function connectionHome() {
    connectionBack({ toHome: true });
  }
  function connectionStart(provider, edit, mode, switchMode = false, { syncRoute = true } = {}) {
    const s = connectionsState; connectionSecret = "";
    const resolvedMode = mode || edit?.mode || (provider === "aliyun" ? "cli" : provider === "google" ? "api" : (connectionCli(provider)?.detected ? "cli" : "api"));
    const googleAuthDraft = provider === "google" && resolvedMode === "api";
    Object.assign(s, {
      view: "wizard", provider, mode: resolvedMode, step: 1, error: "", notice: "",
      available: null, availableBusy: false, availableAttempted: false, manualOpen: false, showAddMore: {},
      draft: {
        profile: edit?.cliProfile || connectionCli(provider)?.profiles?.find((p) => p.name === "pi-agent")?.name || connectionCli(provider)?.profiles?.[0]?.name || "pi-agent",
        region: "",
        label: edit?.label || (googleAuthDraft ? _t("个人 Gmail") : _t("个人 {v1}", { v1: connectionLabel(provider) })),
        resources: [...(edit?.resources || (googleAuthDraft ? ["mailbox:me"] : []))],
        resourceInput: "",
        resourceType: "account",
        editId: edit?.id || "",
        editRevision: edit?.revision ?? 0,
        switchTo: !!switchMode,
        switchFrom: switchMode ? edit?.id || "" : "",
        ...(googleAuthDraft ? { scopes: [...(edit?.oauthScopes || ["gmail.readonly"])] } : {}),
      },
    });
    if (connectionStepKey() === "resources" && s.mode === "cli") void connectionLoadAvailable();
    if (syncRoute) connectionApplyRoute(`#/settings/enhancement/connect-${provider}`);
    else connectionRerender();
  }
  function connectionFinishToAccount(created, { editId = "", isSwitch = false } = {}) {
    const s = connectionsState;
    s.provider = created.provider;
    s.accountId = created.id;
    s.draft = null;
    if (isSwitch) { s.successId = ""; s.view = "manage"; }
    else { s.successId = created.id; s.view = "success"; }
    const targetHash = `#/settings/enhancement/account-${created.id}`;
    if (editId && editId === created.id && window.piRouter?.stack?.().some((n) => n.hash === targetHash)) {
      window.piRouter.backTo(targetHash);
      return;
    }
    connectionApplyRoute(targetHash, { replace: true });
  }
  function syncConnectionRoute() {
    const curSec = section();
    if (curSec === "connections") {
      const routeAccountId = enhancementAccountRoute();
      const routeConnectProvider = enhancementConnectRoute();
      if (routeAccountId) {
        if (connectionsState.view === "wizard") { connectionSecret = ""; connectionsState.draft = null; }
        const matched = connectionsState.connections.find((c) => c.id === routeAccountId);
        if (matched) connectionsState.provider = matched.provider;
        if (connectionsState.accountId !== routeAccountId || connectionsState.view === "home" || connectionsState.view === "wizard") {
          connectionsState.accountId = routeAccountId;
          connectionsState.view = connectionsState.successId === routeAccountId ? "success" : "manage";
          if (connectionsState.successId !== routeAccountId) connectionsState.successId = "";
        }
        return;
      }
      if (routeConnectProvider) {
        if (connectionsState.view !== "wizard" || connectionsState.provider !== routeConnectProvider || !connectionsState.draft) {
          connectionStart(routeConnectProvider, null, undefined, false, { syncRoute: false });
        }
        return;
      }
      // 回到能力增强列表路由（#/settings/enhancement）：一律复位到列表态，不残留在详情或向导页。
      if (connectionsState.view !== "home") resetConnectionsHomeState();
      return;
    }
    if (connectionsState.view === "wizard") { connectionSecret = ""; connectionsState.draft = null; connectionsState.view = "home"; }
    if (curSec !== "connectionaudit") {
      if (connectionsState.view !== "home") resetConnectionsHomeState();
      if (!connectionsState.loaded && connectionsState.error) connectionsState.error = "";
    }
  }
  function connectionSwitchWizardMode(nextMode) {
    const s = connectionsState, d = s.draft;
    if (!d) return;
    connectionSecret = "";
    s.mode = nextMode;
    s.step = 1;
    s.error = "";
    s.available = null;
    s.availableBusy = false;
    s.availableAttempted = false;
    s.manualOpen = false;
    if (s.provider === "google" && nextMode === "api") {
      d.scopes = d.scopes?.length ? d.scopes : ["gmail.readonly"];
      if (!d.resources.length || d.resources.some((r) => !r.startsWith("mailbox:"))) d.resources = ["mailbox:me"];
      if ([_t("个人 {v1}", { v1: "Google" }), "个人 Google"].includes(d.label)) d.label = _t("个人 Gmail");
    } else if (s.provider === "google" && nextMode === "cli") {
      d.scopes = null;
      if (!d.editId && d.resources.length === 1 && d.resources[0] === "mailbox:me") d.resources = [];
      if ([_t("个人 Gmail"), "个人 Gmail"].includes(d.label)) d.label = _t("个人 Google");
    }
    if (connectionStepKey() === "resources" && s.mode === "cli") void connectionLoadAvailable();
    connectionRerender();
  }
  /** 换连接方式：先验证出一条候选连接，用户确认后才替换，旧连接在此之前一直可用。 */
  function connectionSwitch(connection, mode) {
    connectionStart(connection.provider, connection, mode, true);
  }
  function connectionParseResource(provider, input, type) {
    let raw = String(input || "").trim();
    if (provider === "github") {
      if (/^https:\/\//i.test(raw)) {
        let url; try { url = new URL(raw); } catch { throw new Error(_t("请粘贴完整的 GitHub 仓库网址，或填写 owner/repo。")); }
        if (url.hostname !== "github.com" || url.username || url.password || url.port || url.search || url.hash) throw new Error(_t("请使用 github.com 上的仓库首页网址。"));
        raw = url.pathname.replace(/^\//, "").replace(/\/$/, "");
      }
      raw = raw.replace(/^repo:/, "").replace(/\.git$/, "");
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw) || raw.includes("..")) throw new Error(_t("仓库格式应为 owner/repo，例如 lemon-demo/notes。"));
      return `repo:${raw}`;
    }
    if (provider === "aliyun") {
      if (!/^(region:[a-z][a-z0-9]*(?:-[a-z0-9]+)+|(ecs|swas):[a-z][a-z0-9]*(?:-[a-z0-9]+)+:[A-Za-z0-9][A-Za-z0-9-]{0,99}|domain:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/.test(raw) || raw.includes("..")) throw new Error(_t("请从资源列表勾选，或填写 region:地域、ecs:地域:实例ID、swas:地域:实例ID、domain:域名。"));
      return raw;
    }
    if (provider === "bing") {
      // 站点按域名记：https://www.example.com/ 和 example.com 是同一个站点。
      const host = raw.replace(/^site:/i, "").replace(/^https?:\/\//i, "").replace(/[/?#].*$/, "").replace(/^www\./i, "").toLowerCase();
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) throw new Error(_t("请填写在 Bing 站长平台验证过的网站域名，例如 example.com。"));
      return `site:${host}`;
    }
    if (provider === "google") {
      if (/^(mailbox:)?(me|mail)$/i.test(raw)) return "mailbox:me";
      if (connectionGoogleAuth() && !/^(mailbox:)?(me|mail)$/i.test(raw)) throw new Error(_t("Google 授权仅支持邮箱（mailbox:me）；如需日历请改用本机命令行只读连接。"));
      const calendarId = raw.replace(/^calendar:/, "");
      if (!/^(primary|[A-Za-z0-9._%+#@-]{1,200})$/.test(calendarId)) throw new Error(_t("日历 ID 只允许字母、数字和 . _ % + # @ -，例如 primary 或你的邮箱地址。"));
      return `calendar:${calendarId}`;
    }
    const match = raw.match(/^(zone|account):([a-fA-F0-9]{32})$/);
    if (match) return `${match[1]}:${match[2].toLowerCase()}`;
    if (!/^[a-fA-F0-9]{32}$/.test(raw)) throw new Error(_t("请复制控制台中完整的 32 位账号 ID 或区域 ID。"));
    return `${type}:${raw.toLowerCase()}`;
  }
  function connectionAddResource() {
    const s = connectionsState, d = s.draft;
    try {
      const value = connectionParseResource(s.provider, d.resourceInput, d.resourceType);
      if (d.resources.includes(value)) throw new Error(_t("这个资源已经添加，可以继续添加其他资源或进入下一步。"));
      if (d.resources.length >= 20) throw new Error(_t("每个连接最多添加 20 个资源。"));
      d.resources.push(value); d.resourceInput = ""; s.error = "";
    } catch (error) { s.error = error.message; s.manualOpen = true; }
    connectionRerender();
  }
  function connectionNext() {
    const s = connectionsState, d = s.draft; s.error = "";
    const key = connectionStepKey();
    if (key === "auth") {
      if (s.mode === "cli" && !connectionCli(s.provider)?.detected) s.error = _t("还没有检测到本机命令行登录，请先在终端登录，或改用其他连接方式。");
      else if (s.provider === "aliyun" && !connectionCli("aliyun")?.profiles?.some((p) => p.name === d.profile)) s.error = _t("请选择已登录的阿里云配置。");
      else if (s.mode !== "cli" && !connectionSecret.trim()) s.error = s.provider === "bing" ? _t("请先粘贴 API Key。") : _t("请先创建并粘贴访问令牌。");
      else {
        s.step++;
        if (connectionStepKey() === "resources" && (s.mode === "cli" || s.provider === "bing") && s.provider !== "google" && !s.availableAttempted) void connectionLoadAvailable();
      }
    } else if (key === "scopes") {
      const scopes = d.scopes || (d.scopes = ["gmail.readonly"]);
      if (!scopes.length) s.error = _t("请至少保留「读取邮件」这一级权限。");
      else if (!d.label.trim()) s.error = _t("请给这个账号起个名称。");
      else { d.resources = ["mailbox:me"]; s.step++; }
    } else if (key === "resources") {
      if (d.resourceInput.trim()) {
        try {
          const value = connectionParseResource(s.provider, d.resourceInput, d.resourceType);
          if (!d.resources.includes(value)) {
            if (d.resources.length >= 20) throw new Error(_t("每个连接最多添加 20 个资源。"));
            d.resources.push(value);
          }
          d.resourceInput = "";
        } catch (error) { s.error = error.message; s.manualOpen = true; connectionRerender(); return; }
      }
      if (!d.label.trim()) s.error = _t("请给这个账号起个名称。");
      else if (!d.resources.length) s.error = _t("请至少选择或添加一个允许访问的资源。");
      else s.step++;
    } else s.step++;
    connectionRerender();
  }
  /** Google 授权：开新窗口走 OAuth，回来后轮询连接列表，直到出现新的已连接账号或用户关窗。 */
  async function connectionGoogleAuthorize() {
    const s = connectionsState, d = s.draft;
    const scopes = (d.scopes || ["gmail.readonly"]).slice();
    await connectionAction(async () => {
      let started;
      try { started = await api("/api/capabilities/connect/google/oauth/start", { method: "POST", body: JSON.stringify({ redirectUri: `${location.origin}/api/capabilities/google/oauth/callback`, scopes, ...(d.editId ? { connectionId: d.editId } : {}) }) }); }
      catch (error) { s.step = 1; throw error; }
      const popup = window.open(started.url, "heji-google-oauth", "width=520,height=720");
      if (!popup) throw new Error(_t("浏览器拦截了新窗口，请允许弹窗后重试。"));
      const before = new Set(s.connections.filter((c) => c.provider === "google").map((c) => c.id));
      const deadline = Date.now() + 180_000;
      let created = null;
      let popupResult = "";
      const onMessage = (event) => {
        if (event.origin !== location.origin || event.data?.source !== "heji-google-oauth") return;
        popupResult = String(event.data.google || "");
      };
      window.addEventListener("message", onMessage);
      try {
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          let list; try { list = await api("/api/capabilities/connections?cli=0"); } catch { continue; }
          const fresh = (list?.connections || []).find((c) => c.provider === "google" && c.status === "connected" && !before.has(c.id));
          if (fresh) { created = fresh; break; }
          if (popupResult && popupResult !== "connected") throw new Error(connectionError({ code: popupResult }));
          if (popup.closed) break;
        }
      } finally { window.removeEventListener("message", onMessage); }
      try { popup.close(); } catch {}
      if (!created && d.editId) { try { const fresh = await api("/api/capabilities/connections?cli=0"); const hit = (fresh?.connections || []).find((c) => c.id === d.editId && c.status === "connected"); if (hit && hit.revision !== (d.editRevision || 0)) created = hit; } catch {} }
      if (!created && popupResult && popupResult !== "connected") throw new Error(connectionError({ code: popupResult }));
      if (!created) throw new Error(_t("还没有拿到 Google 授权结果，请重试。"));
      s.connections = [...s.connections.filter((c) => c.id !== created.id), created]; s.loaded = true;
      connectionFinishToAccount(created, { editId: d.editId });
    });
  }
  async function connectionSubmit() {
    const s = connectionsState, d = s.draft; if (s.busy || !d) return;
    if (connectionGoogleAuth()) return connectionGoogleAuthorize();
    if (s.mode !== "cli" && !connectionSecret.trim()) return;
    const payload = s.mode === "cli"
      ? { provider: s.provider, cli: connectionCliOf(s.provider), ...(s.provider === "aliyun" ? { profile: d.profile } : {}), label: d.label.trim(), resources: [...d.resources], ...(d.editId ? { connectionId: d.editId } : {}) }
      : { provider: s.provider, label: d.label.trim(), token: connectionSecret.trim(), resources: [...d.resources], ...(d.editId ? { connectionId: d.editId } : {}) };
    connectionSecret = "";
    await connectionAction(async () => {
      try {
        const path = d.switchTo ? `/api/capabilities/connections/${encodeURIComponent(d.switchFrom)}/switch` : (s.mode === "cli" ? "/api/capabilities/connections/cli" : "/api/capabilities/connections");
        const created = await api(path, { method: "POST", body: JSON.stringify(payload) });
        s.lastCreated = created;
        s.connections = [...s.connections.filter((c) => c.id !== created.id), created]; s.loaded = true;
        connectionFinishToAccount(created, { editId: d.editId, isSwitch: d.switchTo });
      } catch (error) { s.step = 1; throw error; }
      finally { payload.token = ""; }
    });
  }
  /** 只读：用本机 CLI 的凭据列出能访问的资源，用户再勾选。 */
  async function connectionLoadAvailable(kind) {
    const s = connectionsState; if (s.availableBusy) return;
    const draft = s.draft, provider = s.provider, profile = draft?.profile;
    s.availableBusy = true; s.availableAttempted = true; s.error = ""; connectionRerender();
    try {
      // Bing 没有本机命令行：用刚粘贴、还没保存的 Key 列出它名下已验证的站点（Key 走请求体）。
      if (s.provider === "bing") {
        if (!connectionSecret.trim()) { s.available = null; s.step = 1; throw new Error(_t("请先粘贴 API Key。")); }
        const list = await api("/api/capabilities/resources/preview", { method: "POST", body: JSON.stringify({ provider: "bing", token: connectionSecret.trim() }) });
        if (s.draft !== draft || s.provider !== provider) return;
        s.available = Array.isArray(list) ? list : [];
        if (!draft.resources.length && s.available.length === 1) draft.resources.push(s.available[0]);
        return;
      }
      const query = new URLSearchParams({ cli: connectionCliOf(s.provider) });
      if (s.provider === "aliyun") {
        query.set("profile", s.draft.profile);
        if (s.draft.region) query.set("region", s.draft.region);
        if (kind) query.set("kind", kind);
      }
      const list = await api(`/api/capabilities/resources?${query}`);
      if (s.draft !== draft || s.provider !== provider || s.draft?.profile !== profile) return;
      s.available = Array.isArray(list) ? [...new Set([...(s.provider === "aliyun" ? (s.available || []) : []), ...list])] : [];
    } catch (error) { if (s.draft === draft) s.error = error instanceof Error && !error.code && !error.status ? error.message : connectionError(error); }
    finally { if (s.draft === draft) s.availableBusy = false; connectionRerender(); }
  }
  function connectionWizard() {
    const s = connectionsState, d = s.draft, p = connectionProviders[s.provider], service = connectionServices().find((x) => x.id === s.provider);
    const cli = s.mode === "cli" ? connectionCli(s.provider) : null;
    const stepKeys = connectionWizardSteps();
    const key = connectionStepKey();
    const stepLabels = stepKeys.map((k) => k === "auth" ? (s.provider === "aliyun" ? _t("选择配置") : s.mode === "cli" ? _t("确认登录") : s.provider === "bing" ? _t("粘贴 Key") : _t("粘贴令牌")) : k === "scopes" ? _t("选择权限") : k === "resources" ? (s.provider === "github" ? _t("选择仓库") : s.provider === "bing" ? _t("选择站点") : _t("选择资源")) : (connectionGoogleAuth() ? _t("前往授权") : _t("确认连接")));
    const field = (label, input, help) => h("label", { class: "connection-field" }, h("span", { class: "field-label" }, label), input, help ? h("small", { class: "muted" }, help) : null);
    let body;
    if (key === "auth" && s.mode === "cli") {
      body = [
        h("div", { class: "connection-step-head" },
          h("h2", {}, s.provider === "aliyun" ? _t("选择阿里云登录配置") : _t("使用 {v1} 连接 {name}", { v1: connectionModeLabel(service, "cli"), name: p.name })),
          h("p", { class: "muted" }, s.provider === "aliyun" ? _t("凭据由本机阿里云 CLI 保管，管理实例前逐次向你确认。") : s.provider === "google" ? _t("仅读取日历与搜索邮件，凭据留在本机命令行。") : _t("检测到本机登录后可直接导入，无需手动建令牌。"))),
        cli?.detected
          ? h("div", { class: "connection-detected" },
            h("div", {}, h("strong", {}, _t("已检测到本机账号{v1}", { v1: cli.account ? ` · ${cli.account}` : "" })), h("span", {}, connectionModeLabel(service, "cli"))))
          : s.cliLoading
            ? h("div", { class: "connection-detected is-empty", role: "status" },
              h("div", {}, h("strong", {}, _t("正在检测 {v1} 登录状态…", { v1: connectionModeLabel(service, "cli") })), h("span", {}, _t("检测完成后会自动更新，也可以直接改用其他连接方式。"))))
            : h("div", { class: "connection-detected is-empty" },
              h("div", {}, h("strong", {}, cli?.reason === "not-installed" ? _t("本机未安装 {v1}", { v1: connectionModeLabel(service, "cli") }) : _t("{v1} 尚未登录", { v1: connectionModeLabel(service, "cli") })), h("span", {}, cli?.hint || _t("请先在终端完成登录，再回到这里重新读取。")))),
        s.provider === "aliyun" ? field(_t("登录配置"), h("select", { class: "connection-select", "aria-label": _t("阿里云登录配置"), value: d.profile, onchange: (ev) => { d.profile = ev.target.value; d.resources = []; d.region = ""; s.available = null; s.availableAttempted = false; connectionRerender(); } }, (cli?.profiles || []).map((prof) => h("option", { value: prof.name, selected: prof.name === d.profile }, prof.name)))) : null,
        s.provider === "google" ? h("details", { class: "connection-subfold", open: !cli?.detected ? true : null },
          h("summary", {}, h("span", {}, _t("查看终端安装与登录步骤")), h("span", { class: "connection-fold-arrow", "aria-hidden": "true" }, "›")),
          h("ol", { class: "connection-guide" },
            h("li", {}, _t("在终端安装：curl -fsSL https://dl.google.com/workspace-cli/install.sh | bash")),
            h("li", {}, _t("在 Google Cloud 控制台新建 Desktop 客户端并下载 client_secret.json。")),
            h("li", {}, _t("执行 gwscli auth setup --oauth_client_file=<文件路径>，再执行 gwscli auth login --bundle=readonly。")),
            h("li", {}, _t("完成后点击下方「重新读取」。")))) : null,
        h("div", { class: "connection-actions" },
          h("button", { class: "btn small", type: "button", disabled: s.loading || s.cliLoading, onclick: () => void loadConnectionsCli({ force: true }) }, s.cliLoading ? _t("读取中…") : _t("重新读取本机登录")),
          s.provider === "aliyun" ? connectionLink(p.guideUrl, _t("官方指引 ↗")) : h("button", { class: "btn small", type: "button", onclick: () => connectionSwitchWizardMode("api") }, s.provider === "google" ? _t("改用 Google 授权") : _t("改用访问令牌")),
          s.provider === "google" ? connectionLink(p.guideUrl, _t("官方 CLI 指引 ↗")) : null),
      ];
    } else if (key === "scopes") {
      body = [
        h("div", { class: "connection-step-head" },
          h("h2", {}, _t("允许合己用 Gmail 做什么？")),
          h("p", { class: "muted" }, _t("下一步将打开 Google 官方授权页，合己只申请你勾选的权限。"))),
        h("div", { class: "connection-check-list", role: "group", "aria-label": _t("授权范围") }, GOOGLE_SCOPE_OPTIONS.map((option) => {
          const scopes = d.scopes || (d.scopes = ["gmail.readonly"]), locked = option.id === "gmail.readonly", checked = scopes.includes(option.id);
          return h("label", { class: "connection-pick-row" },
            h("input", { type: "checkbox", checked, disabled: locked, onchange: (ev) => { const list = d.scopes || (d.scopes = ["gmail.readonly"]); const at = list.indexOf(option.id); if (ev.target.checked && at < 0) list.push(option.id); else if (!ev.target.checked && at >= 0) list.splice(at, 1); connectionRerender(); } }),
            h("div", { class: "connection-pick-text" }, h("strong", {}, option.label), h("small", {}, option.note)));
        })),
        field(_t("账号名称"), h("input", { class: "connection-input", type: "text", "aria-label": _t("账号名称"), value: d.label, maxlength: 80, oninput: (ev) => { d.label = ev.target.value; } })),
        h("div", { class: "connection-actions" },
          h("button", { class: "btn-link", type: "button", onclick: () => connectionSwitchWizardMode("cli") }, _t("只想读日历？改用本机 CLI（只读） ›"))),
      ];
    } else if (key === "auth") {
      const cliReady = connectionCli(s.provider)?.detected;
      if (s.provider === "bing") body = [
        h("div", { class: "connection-step-head" },
          h("h2", {}, _t("粘贴 Bing 站长平台 API Key")),
          h("p", { class: "muted" }, _t("Key 只保存在本机凭据库、不回显，平台只用它读取网站的搜索展示与点击。"))),
        h("ol", { class: "connection-guide" },
          h("li", {}, _t("打开 Bing 站长平台，点右上角「设置」，进入「API 访问」。")),
          h("li", {}, _t("第一次使用先同意条款，再点「API 密钥」→「生成 API 密钥」。")),
          h("li", {}, _t("复制生成的 Key 粘贴到下方。"))),
        h("div", { class: "connection-actions" },
          connectionLink(p.tokenUrl, _t("打开 Bing 站长平台 ↗")),
          connectionLink(p.guideUrl, _t("官方指引 ↗"))),
        field("API Key", h("input", { class: "connection-input", type: "password", "aria-label": "API Key", value: connectionSecret, autocomplete: "off", spellcheck: "false", maxlength: 128, placeholder: _t("粘贴刚刚生成的 API Key"), oninput: (ev) => { connectionSecret = ev.target.value; s.available = null; s.availableAttempted = false; } }), _t("请勿在会话中发送 Key；取消后将自动清除。")),
      ];
      else body = [
        h("div", { class: "connection-step-head" },
          h("h2", {}, _t("粘贴 {name} 访问令牌", { name: p.name })),
          h("p", { class: "muted" }, _t("令牌加密保存且不回显，仅用于访问你在下一步选择的资源。"))),
        h("ol", { class: "connection-guide" }, s.provider === "github" ? [
          h("li", {}, _t("打开 GitHub 令牌页，在 Repository access 选 Only select repositories 并勾选目标仓库。")),
          h("li", {}, _t("按需开启只读权限（Issues / Pull requests / Actions → Read-only），复制后粘贴到下方。")),
        ] : [
          h("li", {}, _t("打开 Cloudflare API Tokens 创建自定义令牌，只勾选需要读取的域名或账号权限。")),
          h("li", {}, _t("复制生成后的令牌粘贴到下方。")),
        ]),
        h("div", { class: "connection-actions" },
          connectionLink(p.tokenUrl, _t("打开令牌创建页 ↗")),
          connectionLink(p.guideUrl, _t("官方指引 ↗")),
          cliReady ? h("button", { class: "btn-link", type: "button", onclick: () => connectionSwitchWizardMode("cli") }, _t("改用本机 {v1}", { v1: connectionModeLabel(service, "cli") })) : null),
        field(_t("访问令牌"), h("input", { class: "connection-input", type: "password", "aria-label": _t("访问令牌"), value: connectionSecret, autocomplete: "off", spellcheck: "false", maxlength: 4096, placeholder: _t("粘贴刚刚创建的访问令牌"), oninput: (ev) => { connectionSecret = ev.target.value; } }), _t("请勿在会话中发送令牌；取消后将自动清除。")),
      ];
    } else if (key === "resources") {
      const isFastCli = (s.provider === "github" || s.provider === "cloudflare") && s.mode === "cli" && cli?.detected;
      const showAvailableFirst = s.mode === "cli" || s.provider === "bing";
      const manualInputBlock = h("div", { class: "connection-manual-box" },
        s.provider === "cloudflare" ? field(_t("资源类型"), h("select", { class: "connection-select", "aria-label": _t("资源类型"), onchange: (ev) => { d.resourceType = ev.target.value; } }, h("option", { value: "account", selected: d.resourceType === "account" }, _t("账号 · Workers / Pages")), h("option", { value: "zone", selected: d.resourceType === "zone" }, _t("域名区域 · DNS")))) : null,
        field(s.provider === "github" ? _t("仓库网址或 owner/repo") : s.provider === "google" ? _t("日历 ID 或邮箱") : s.provider === "aliyun" ? _t("资源标识") : s.provider === "bing" ? _t("网站域名") : _t("账号 ID 或区域 ID"),
          h("div", { class: "input-row" },
            h("input", { class: "connection-input", type: "text", "aria-label": _t("添加资源"), value: d.resourceInput, placeholder: s.provider === "github" ? "https://github.com/owner/repo" : s.provider === "google" ? _t("primary 或 你的邮箱") : s.provider === "aliyun" ? "domain:example.com" : s.provider === "bing" ? "example.com" : _t("32 位 ID"), autocapitalize: "off", spellcheck: "false", oninput: (ev) => { d.resourceInput = ev.target.value; }, onkeydown: (ev) => { if (ev.key === "Enter") { ev.preventDefault(); connectionAddResource(); } } }),
            h("button", { class: "btn", type: "button", onclick: connectionAddResource }, _t("添加资源")))),
        s.provider === "cloudflare" ? h("details", { class: "connection-subfold" }, h("summary", {}, h("span", {}, _t("在哪里找到 ID？")), h("span", { class: "connection-fold-arrow", "aria-hidden": "true" }, "›")), h("div", { class: "connection-subfold-body" }, h("p", { class: "muted small" }, _t("在 Cloudflare 控制台账号首页可复制 Account ID，进入域名概览可复制 Zone ID。")), connectionLink("https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/", _t("查看官方位置指引 ↗")))) : null);
      body = [
        isFastCli ? h("div", { class: "connection-detected" },
          h("div", {}, h("strong", {}, _t("已检测到本机账号{v1}", { v1: cli.account ? ` ${cli.account}` : "" })), h("span", {}, _t("将导入本机 {v1} 登录态，无需手动建令牌", { v1: connectionModeLabel(service, "cli") }))),
          h("button", { class: "btn-link connection-detected-switch", type: "button", onclick: () => connectionSwitchWizardMode("api") }, _t("改用访问令牌"))) : null,
        h("div", { class: "connection-step-head" },
          h("h2", {}, s.provider === "github" ? _t("允许合己访问哪些仓库？") : s.provider === "google" ? _t("允许访问哪些日历与邮箱？") : s.provider === "aliyun" ? _t("允许访问哪些实例与域名？") : s.provider === "bing" ? _t("读取哪些网站的搜索数据？") : _t("允许访问哪些账号或域名？")),
          h("p", { class: "muted" }, s.provider === "bing" ? _t("下面是这把 Key 名下已验证的站点。只读取展示与点击，不会修改任何设置。") : _t("仅限你勾选或添加的范围，建立后默认只读。"))),
        s.provider === "aliyun" ? field(_t("读取实例的地域"), h("select", { class: "connection-select", "aria-label": _t("阿里云地域"), onchange: (ev) => { d.region = ev.target.value; } }, h("option", { value: "", selected: !d.region }, _t("当前配置的默认地域")), (s.available || []).filter((r) => r.startsWith("region:")).map((r) => h("option", { value: r.slice(7), selected: r.slice(7) === d.region }, r.slice(7)))), _t("切换地域后点「读取可访问资源」即可补充该地域实例。")) : null,
        showAvailableFirst ? h("div", { class: "connection-available" },
          h("div", { class: "connection-actions" },
            h("button", { class: "btn small", type: "button", disabled: s.availableBusy, onclick: () => void connectionLoadAvailable() }, s.availableBusy ? _t("读取中…") : s.provider === "bing" ? _t("重新读取站点") : _t("读取可访问资源")),
            s.provider === "aliyun" ? h("button", { class: "btn small", type: "button", disabled: s.availableBusy, onclick: () => void connectionLoadAvailable("domain") }, _t("读取注册域名")) : null),
          s.available ? (s.available.length ? h("div", { class: "connection-check-list", "aria-label": _t("可访问资源") }, s.available.map((value) => {
            const checked = d.resources.includes(value);
            return h("label", { class: "connection-pick-row" },
              h("input", { type: "checkbox", checked, onchange: (ev) => { if (ev.target.checked) { if (d.resources.length < 20 && !d.resources.includes(value)) d.resources.push(value); else if (d.resources.length >= 20) s.error = _t("每个连接最多添加 20 个资源。"); } else { const at = d.resources.indexOf(value); if (at >= 0) d.resources.splice(at, 1); } connectionRerender(); } }),
              h("div", { class: "connection-pick-text" }, h("strong", {}, connectionResourceLabel(value)), h("small", {}, connectionResourceKind(value))));
          })) : h("p", { class: "muted small" }, s.provider === "bing" ? _t("这把 Key 名下还没有验证过的站点，先在 Bing 站长平台添加并验证网站。") : _t("未读到可勾选的资源，可展开下方手动添加。"))) : null) : null,
        showAvailableFirst && s.provider !== "google"
          ? h("details", { class: "connection-subfold", open: (s.manualOpen || (s.available !== null && !s.available.length)) ? true : null, ontoggle: (ev) => { s.manualOpen = ev.target.open; } },
            h("summary", {}, h("span", {}, s.provider === "bing" ? _t("手动输入网站域名") : _t("手动输入其他资源")), h("span", { class: "connection-fold-arrow", "aria-hidden": "true" }, "›")),
            h("div", { class: "connection-subfold-body" }, manualInputBlock))
          : manualInputBlock,
        d.resources.length ? h("div", { class: "connection-resources", "aria-label": _t("已添加资源") },
          h("span", { class: "field-label" }, _t("已选择（{length}）", { length: d.resources.length })),
          h("div", { class: "connection-selected-list" }, d.resources.map((resource, index) => h("div", { class: "connection-resource-row" },
            h("span", { class: "connection-resource-code" }, connectionResourceLabel(resource)),
            h("button", { class: "btn-link", type: "button", "aria-label": _t("移除 {v1}", { v1: connectionResourceLabel(resource) }), onclick: () => { d.resources.splice(index, 1); connectionRerender(); } }, _t("移除")))))) : null,
        field(_t("账号名称"), h("input", { class: "connection-input", type: "text", "aria-label": _t("账号名称"), value: d.label, maxlength: 80, oninput: (ev) => { d.label = ev.target.value; } }), _t("多个账号靠名称区分。")),
      ];
    } else {
      body = [
        h("div", { class: "connection-step-head" },
          h("h2", {}, connectionGoogleAuth() ? _t("核对范围后，前往 Google 授权") : _t("确认并建立连接")),
          h("p", { class: "muted" }, connectionGoogleAuth() ? _t("授权后将自动验证邮箱可读性；发信仍需逐次确认。") : _t("将验证账号身份与所选资源可读性，不会执行任何修改。"))),
        h("dl", { class: "connection-status connection-kv" },
          h("dt", {}, _t("服务与账号")), h("dd", {}, `${p.name} · ${d.label}`),
          h("dt", {}, _t("连接方式")), h("dd", {}, connectionModeLabel(service, s.mode)),
          s.provider === "aliyun" ? h("dt", {}, _t("登录配置")) : null, s.provider === "aliyun" ? h("dd", {}, d.profile) : null,
          connectionGoogleAuth() ? h("dt", {}, _t("授权范围")) : null, connectionGoogleAuth() ? h("dd", {}, (d.scopes || ["gmail.readonly"]).map((id) => GOOGLE_SCOPE_OPTIONS.find((o) => o.id === id)?.label?.replace(_t("（必选）"), "") || id).join(_t("、"))) : null,
          h("dt", {}, _t("允许访问")), h("dd", {}, d.resources.map((r) => h("div", {}, connectionResourceLabel(r)))),
          h("dt", {}, _t("默认权限")), h("dd", {}, connectionGoogleAuth() ? _t("只读默认可用，起草/发信逐次确认") : _t("仅只读（写操作需连接后单独开启并逐次确认）"))),
        s.mode === "cli" && s.provider === "cloudflare" ? h("p", { class: "muted small" }, _t("平台会用本机 Cloudflare 登录身份创建一枚 90 天有效、仅覆盖上述范围的专属令牌；断开连接时自动撤销。")) : null,
      ];
    }
    const isLast = s.step === stepKeys.length;
    const submitLabel = s.busy ? _t("验证中…") : isLast ? (connectionGoogleAuth() ? _t("去 Google 授权") : s.mode !== "cli" ? _t("验证并连接") : (s.provider === "google" || s.provider === "aliyun") ? _t("保存并连接") : _t("导入并连接")) : _t("下一步");
    return h("div", { class: "connection-wizard" },
      !phone.matches ? h("button", { class: "btn-link connection-back-inline", type: "button", onclick: () => connectionBack({ toHome: true }) }, _t("‹ 返回外部服务")) : null,
      h("div", { class: "connection-progress", "aria-label": _t("连接进度：第 {step} 步，共 {length} 步", { step: s.step, length: stepKeys.length }) },
        stepLabels.map((label, index) => h("span", { class: index + 1 === s.step ? "current" : index + 1 < s.step ? "done" : "", "aria-current": index + 1 === s.step ? "step" : null },
          h("span", { class: "connection-step-num" }, String(index + 1)),
          h("span", {}, label)))),
      h("form", { class: "connection-form", onsubmit: (ev) => { ev.preventDefault(); if (isLast) void connectionSubmit(); else connectionNext(); } },
        h("section", { class: "card settings-card connection-card" }, ...body),
        s.error ? h("div", { role: "alert", class: "connection-banner is-bad" },
          h("div", { class: "connection-banner-text" },
            h("strong", {}, s.error),
            h("span", {}, _t("账号名称与资源草稿已保留。{v1}", { v1: key === "auth" && s.mode !== "cli" && !connectionGoogleAuth() ? _t("请重新输入令牌后继续。") : "" })))) : null,
        h("div", { class: "connection-actions connection-wizard-actions" },
          h("button", { class: "btn", type: "button", disabled: s.busy, onclick: () => connectionBack() }, _t("取消")),
          s.step > 1 ? h("button", { class: "btn", type: "button", disabled: s.busy, onclick: () => { s.step--; s.error = ""; connectionRerender(); } }, _t("上一步")) : null,
          h("button", { class: "btn primary", type: "submit", disabled: s.busy }, submitLabel))));
  }
  function connectionOpenUseSheet(c) {
    if (!c.resources?.length) { announce(_t("这个账号还没有配置可访问资源")); return; }
    if (c.resources.length === 1) { void connectionTry(c, c.resources[0]); return; }
    document.querySelector("dialog.connection-use-sheet")?.close();
    const previous = document.activeElement;
    let selected = c.resources[0];
    const dialog = h("dialog", { class: "connection-use-sheet", "aria-labelledby": "connection-use-sheet-title", closedby: "any" });
    const close = () => dialog.close();
    const list = h("div", { class: "connection-sheet-list" }, c.resources.map((r) => h("label", { class: "connection-sheet-option" },
      h("input", { type: "radio", name: "conn-use-res", value: r, checked: r === selected, onchange: () => { selected = r; } }),
      h("span", { class: "connection-resource-code" }, connectionResourceLabel(r)))));
    dialog.append(
      h("div", { class: "connection-sheet-head" },
        h("h3", { id: "connection-use-sheet-title" }, _t("选择本次使用的资源")),
        h("button", { class: "btn small", type: "button", onclick: close }, _t("关闭"))),
      list,
      h("button", { class: "btn primary", type: "button", onclick: () => { close(); void connectionTry(c, selected); } }, _t("进入新会话")));
    dialog.addEventListener("close", () => { dialog.remove(); if (previous?.isConnected) previous.focus(); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }
  function connectionTask(c, resource) {
    if (c.provider === "github") return _t("汇总这个仓库待处理的 Issue，并标注来源。");
    if (c.provider === "aliyun") return resource.startsWith("domain:") ? _t("查看这个域名的状态、到期时间和自动续费情况。") : resource.startsWith("region:") ? _t("查询这个地域的 ECS 和轻量服务器实例、状态与到期时间。") : _t("查看这台服务器的状态和到期时间。");
    if (c.provider === "google") return resource.startsWith("mailbox:") ? _t("帮我查看最近的未读邮件摘要。") : _t("查看今天的日历日程安排。");
    if (c.provider === "bing") return _t("看看这个网站最近一周在 Bing 搜索里的展示与点击。");
    return resource.startsWith("zone:") ? _t("查看这个域名区域当前的 DNS 记录。") : _t("列出这个账号的 Pages 项目。");
  }
  function connectionReference(c, resource) {
    return _t("请通过平台外部能力工具，使用「{label}」（{v2} 账号：{account}，连接 ID：{id}），本次访问资源 {resource}。如该账号或资源不可用，请说明原因，不要自动改用其他账号。", { label: c.label, v2: connectionLabel(c.provider), account: c.account, id: c.id, resource });
  }
  async function connectionTry(c, resource) {
    const s = connectionsState; if (s.busy) return;
    s.busy = true; connectionRerender();
    try {
      if (window.piRouteModules?.has?.("rt-new")) await window.piRouteModules.ensure("rt-new");
      if (typeof rtStartNewSession !== "function") throw new Error("NEW_SESSION_UNAVAILABLE");
      const reference = connectionReference(c, resource);
      rtStartNewSession(`${connectionTask(c, resource)}\n\n${reference}`);
    } catch { s.error = _t("新建会话暂时无法打开，请重试。"); }
    finally { s.busy = false; connectionRerender(); }
  }
  function connectionManage() {
    const s = connectionsState;
    const accounts = s.connections.filter((c) => (s.accountId ? c.id === s.accountId : c.provider === s.provider));
    if (!accounts.length) {
      if (!s.loaded && s.loading) {
        return h("div", { class: "connections-view" }, h("section", { class: "card settings-rows" }, skeletonRows(3, _t("正在读取账号详情…"))));
      }
      if (enhancementAccountRoute()) {
        return h("div", { class: "connections-view" },
          !phone.matches ? h("button", { class: "btn-link connection-back-inline", type: "button", onclick: () => connectionBack({ toHome: true }) }, _t("‹ 返回外部服务")) : null,
          h("section", { class: "card settings-card empty" },
            h("strong", {}, _t("未找到该连接账号")),
            h("p", { class: "muted small" }, _t("这个账号可能已断开或不存在。")),
            h("div", { class: "connection-actions" },
              h("button", { class: "btn", type: "button", onclick: () => connectionBack({ toHome: true }) }, _t("返回能力增强")))));
      }
      s.view = "home"; return connectionsSection();
    }
    const renderAccount = (c) => {
      const badge = connectionBadge(c);
      const isLive = c.status === "connected" && !c.expired;
      const readCaps = connectionReadCaps(c);
      const writeCaps = connectionWriteCaps(c);
      const policy = connectionPolicyOf(c);
      const primaryAction = isLive
        ? h("button", { class: "btn primary", type: "button", disabled: s.busy, onclick: () => connectionOpenUseSheet(c) }, _t("去会话使用"))
        : (c.status === "needs_reauth" || c.expired)
          ? h("button", { class: "btn primary", type: "button", disabled: s.busy, onclick: () => connectionStart(c.provider, c, c.mode) }, c.driverId === "google-oauth" ? _t("重新授权") : _t("重新连接"))
          : null;
      const editBtnLabel = c.driverId === "google-oauth" ? _t("重新授权或调整权限") : c.mode === "cli" ? _t("更换资源") : c.provider === "bing" ? _t("更新 Key 或站点") : _t("更新令牌或资源");
      return h("div", { class: "connection-detail-stack" },
        h("section", { class: "card connection-hero" },
          h("div", { class: "connection-hero-id" },
            h("span", { class: `connection-svc-mark ${c.provider}`, "aria-hidden": "true" }, connectionProviders[c.provider]?.mark || c.provider.slice(0, 2)),
            h("div", { class: "connection-hero-meta" },
              h("div", { class: "connection-title-line" },
                h("h2", { class: "connection-hero-name" }, c.label),
                h("span", { class: `badge ${badge.cls}` }, badge.text)),
              h("p", { class: "connection-account" }, `${connectionLabel(c.provider)} · ${c.account}${c.cliProfile ? ` · ${c.cliProfile}` : ""}`))),
          primaryAction ? h("div", { class: "connection-hero-cta" }, primaryAction) : null),
        c.status === "pending" ? h("div", { class: "connection-banner is-warn" },
          h("div", { class: "connection-banner-text" },
            h("strong", {}, c.pendingReason === "awaiting_confirmation" ? _t("候选连接等待确认上线") : _t("同一资源存在冲突连接")),
            h("span", {}, c.pendingReason === "awaiting_confirmation" ? _t("新连接已验证通过，确认切换前旧连接继续正常工作。") : _t("请选择要保留哪一条连接。"))),
          c.pendingReason === "awaiting_confirmation" ? h("div", { class: "connection-actions" },
            h("button", { class: "btn primary small", type: "button", disabled: s.busy, onclick: () => void connectionAction(async () => { await api(`/api/capabilities/connections/${encodeURIComponent(c.id)}/switch/confirm`, { method: "POST", body: JSON.stringify({ candidateId: c.id }) }); }) }, _t("确认切换")),
            h("button", { class: "btn small", type: "button", disabled: s.busy, onclick: () => { if (confirm(_t("取消这条候选连接？已验证的凭据会被删除，现有连接不受影响。"))) void connectionAction(async () => { await api(`/api/capabilities/connections/${encodeURIComponent(c.id)}`, { method: "DELETE" }); }); } }, _t("取消候选"))) : null) : null,
        c.identityVerified === false ? h("div", { class: "connection-banner is-warn" },
          h("div", { class: "connection-banner-text" },
            h("strong", {}, _t("身份待确认")),
            h("span", {}, _t("本机命令行未返回可核对账号，当前仅支持只读操作；重新登录后刷新连接即可恢复。")))) : null,
        h("div", { class: "settings-group-head" },
          h("h3", { class: "settings-group-label" }, _t("允许访问的资源（{length}）", { length: c.resources.length })),
          h("button", { class: "btn-link", type: "button", disabled: s.busy, onclick: () => connectionStart(c.provider, c, c.mode) }, _t("调整资源"))),
        h("section", { class: "card settings-rows", "aria-label": _t("允许访问的资源") },
          c.resources.length
            ? c.resources.map((r) => h("div", { class: "settings-row" },
              h("div", { class: "settings-row-text" }, h("span", { class: "connection-resource-code" }, connectionResourceLabel(r))),
              h("span", { class: "connection-row-tag" }, connectionResourceKind(r))))
            : h("div", { class: "settings-row" }, h("p", { class: "muted small" }, _t("暂未配置可访问资源。")))),
        h("div", { class: "settings-group-head" },
          h("h3", { class: "settings-group-label" }, _t("操作权限")),
          h("span", { class: "connection-group-meta" }, _t("只读默认开启，写操作按需授权"))),
        h("section", { class: "card settings-rows", "aria-label": _t("操作权限") },
          h("div", { class: "settings-row" },
            h("div", { class: "settings-row-text" },
              h("b", {}, _t("基础读取")),
              h("p", {}, readCaps.length ? readCaps.map((cap) => cap.title).join(_t("、")) : _t("查看已授权资源的基础信息（具体权限以令牌或账号实际范围为准）"))),
            h("span", { class: "connection-row-tag" }, _t("默认开启"))),
          ...(c.status === "connected" ? writeCaps.map((cap) => {
            const opened = policy ? policy.allowedCapabilityIds.includes(cap.id) : false;
            return h("label", { class: "settings-row" },
              h("div", { class: "settings-row-text" },
                h("b", {}, cap.title),
                h("p", {}, _t("开启后，每次执行前仍会向你逐次确认"))),
              h("input", {
                type: "checkbox", role: "switch", class: "settings-switch", "aria-label": cap.title, checked: opened, disabled: s.busy,
                onchange: (ev) => {
                  const reads = readCaps.map((x) => x.id);
                  const openedWrites = writeCaps.filter((x) => x.id !== cap.id && policy?.allowedCapabilityIds?.includes(x.id)).map((x) => x.id);
                  const next = ev.target.checked ? [...reads, ...openedWrites, cap.id] : [...reads, ...openedWrites];
                  void connectionAction(async () => { await api(`/api/capabilities/connections/${encodeURIComponent(c.id)}/policy`, { method: "PATCH", body: JSON.stringify({ capabilities: next }) }); });
                },
              }));
          }) : [])),
        h("section", { class: "card settings-rows", "aria-label": _t("连接信息与高级操作") },
          h("details", { class: "connection-fold" },
            h("summary", {},
              h("span", {}, _t("连接信息与高级操作")),
              h("span", { class: "connection-fold-meta" }, h("span", {}, connectionSourceOf(c)), h("span", { class: "connection-fold-arrow", "aria-hidden": "true" }, "›"))),
            h("div", { class: "connection-fold-body" },
              h("dl", { class: "connection-kv" },
                h("dt", {}, _t("连接方式")), h("dd", {}, c.driver?.label || connectionSourceOf(c)),
                h("dt", {}, _t("凭据保存")), h("dd", {}, c.custodyLabel || _t("加密保存在本机")),
                h("dt", {}, _t("最近验证")), h("dd", {}, when(c.verifiedAt)),
                c.expiresAt ? h("dt", {}, _t("凭据到期")) : null, c.expiresAt ? h("dd", {}, when(c.expiresAt)) : null),
              h("div", { class: "connection-actions" },
                c.mode === "cli" ? h("button", { class: "btn small", type: "button", disabled: s.busy, onclick: () => void connectionAction(async () => { await api(`/api/capabilities/connections/${encodeURIComponent(c.id)}/refresh`, { method: "POST" }); }) }, _t("刷新连接")) : null,
                h("button", { class: "btn small", type: "button", disabled: s.busy, onclick: () => connectionStart(c.provider, c, c.mode) }, editBtnLabel),
                isLive && (c.provider === "github" || c.provider === "cloudflare") ? h("button", { class: "btn small", type: "button", disabled: s.busy, onclick: () => connectionSwitch(c, c.mode === "cli" ? "api" : "cli") }, _t("更换连接方式")) : null,
                h("a", { class: "btn small", href: "#/settings/connectionaudit", onclick: () => { s.filterConnection = c.id; } }, _t("使用记录"))),
              c.status === "connected" ? h("div", { class: "connection-danger-zone" },
                h("p", { class: "muted small" }, _t("断开后，合己将删除已保存的凭据并停止新调用；本机 CLI 自身登录不受影响。")),
                h("button", { class: "btn danger small", type: "button", disabled: s.busy, onclick: () => { if (confirm(_t("断开「{label}」？断开后所有会话将停止调用此账号。", { label: c.label }))) void connectionAction(async () => { await api(`/api/capabilities/connections/${encodeURIComponent(c.id)}`, { method: "DELETE" }); connectionHome(); }); } }, _t("断开连接"))) : null))));
    };
    return h("div", { class: "connections-view" },
      !phone.matches ? h("button", { class: "btn-link connection-back-inline", type: "button", onclick: () => connectionBack({ toHome: true }) }, _t("‹ 返回外部服务")) : null,
      s.view === "success" ? h("div", { class: "connection-banner is-ok", role: "status" },
        h("div", { class: "connection-banner-text" },
          h("strong", {}, _t("连接成功")),
          h("span", {}, _t("已验证账号与资源可读性，现在可以去会话里试一句真实任务。")))) : null,
      s.error ? h("div", { class: "connection-banner is-bad", role: "alert" }, h("div", { class: "connection-banner-text" }, h("strong", {}, s.error))) : null,
      ...accounts.map(renderAccount));
  }
  const mailDigestState = { data: null, loaded: false, error: "", draft: null, dirty: false, pendingId: null, busy: false, open: null, listY: null, query: "", lastPage: "", feedSpot: null, historySpot: null, folds: new Map() };

  // 地址只带北京时间日期和来路，避免把搜索词、发件人或邮件标识写进浏览历史。
  const digestHome = "#/settings/enhancement/mail-digest";
  const digestHistory = digestHome + "-history";
  const digestZone = "Asia/Shanghai";
  const digestKeyFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: digestZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const digestKey = at => digestKeyFormat.format(new Date(at));
  // 搜索每次输入最多要匹配 30 份日报，复用北京时间格式化器。
  const digestFormats = new Map();
  function digestFormat(kind, options) {
    if (!digestFormats.has(kind)) digestFormats.set(kind, new Intl.DateTimeFormat(window.i18n?.locale?.() || "zh-CN", {
      timeZone: digestZone, ...options,
    }));
    return digestFormats.get(kind);
  }
  function digestRoute() {
    const extra = ui.settings?.extra || "mail-digest";
    const match = /^mail-digest-(day|history)-(\d{4}-\d{2}-\d{2})$/.exec(extra);
    return { extra, archive: extra === "mail-digest-history", date: match?.[2], fromHistory: match?.[1] === "history" };
  }
  function digestHeader() {
    const { archive, date } = digestRoute();
    if (archive) return null;
    return date ? h("a", { href: digestHome, class: "mail-digest-latest", onclick: e => {
      if (!window.piRouter?.backTo || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      e.preventDefault();
      mailDigestState.feedSpot = { top: 0 };
      window.piRouter.backTo(digestHome);
    } }, _t("回到最新")) : digestLink(digestHistory, "mail-digest-history", _t("历史"));
  }
  function digestLink(href, cls, ...children) {
    return h("a", { href, class: cls, onclick: e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const s = mailDigestState;
      // 浏览器可能在详情首次渲染前就返回，下一次渲染仍须恢复来源页的位置。
      s.lastPage = "";
      const spot = { top: window.scrollY, href, cls: cls.split(" ")[0] };
      if (digestRoute().archive) {
        s.historySpot = spot;
        // 新一次命中定位优先于上次手动收起的状态。
        for (const key of s.folds.keys()) if (key.startsWith("detail:")) s.folds.delete(key);
      } else {
        s.feedSpot = spot;
        if (href === digestHistory) { s.query = ""; s.historySpot = null; }
      }
    } }, ...children);
  }
  function digestRestore(route) {
    const s = mailDigestState;
    if (s.lastPage === route.extra) return;
    const spot = route.archive ? s.historySpot : !route.date && s.feedSpot;
    s.lastPage = route.extra;
    if (!spot && !route.fromHistory) return;
    requestAnimationFrame(() => {
      if (ui.view !== "settings" || section() !== "maildigest" || digestRoute().extra !== route.extra) return;
      if (spot) {
        window.scrollTo(0, spot.top);
        if (spot.href) document.querySelector(`.${spot.cls}[href="${spot.href}"]`)?.focus({ preventScroll: true });
      } else if (s.query) {
        const match = document.querySelector(".mail-digest article details[open]");
        const bounds = match?.getBoundingClientRect();
        const header = document.querySelector(".settings-app-head");
        if (bounds && (bounds.bottom > window.innerHeight || bounds.top < (header?.getBoundingClientRect().bottom ?? 0))) {
          match.scrollIntoView({ block: "center" });
        }
        match?.querySelector("summary")?.focus({ preventScroll: true });
      }
    });
  }
  function digestDate(at, relative) {
    const now = Date.now();
    const key = digestKey(at);
    const prefix = relative && (key === digestKey(now) ? _t("今天") : key === digestKey(now - 86400000) ? _t("昨天") : "");
    const year = key.slice(0, 4) !== digestKey(now).slice(0, 4) ? "numeric" : undefined;
    const weekday = prefix ? undefined : "short";
    const value = digestFormat([year, weekday].join("-"), { month: "long", day: "numeric", year, weekday }).format(new Date(at));
    return prefix ? prefix + " · " + value : value;
  }
  const digestChevron = () => h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›");
  const digestNormalize = value => value.toLowerCase().replace(/\s/g, "").replace(/[年月./]/g, "-").replace(/日/g, "");
  // 长文只在仍有余文的一侧渐隐。缩放、旋转或关闭动画时也能读到首尾。
  function digestEdges(line) {
    line.classList.toggle("more-left", line.scrollLeft > 0);
    line.classList.toggle("more-right", line.scrollWidth - line.clientWidth - line.scrollLeft > 0.5);
  }
  const digestLineObserver = typeof ResizeObserver === "function" ? new ResizeObserver(entries => {
    for (const { target } of entries) {
      if (target.isConnected) digestEdges(target);
      else digestLineObserver.unobserve(target);
    }
  }) : null;
  function digestLine(tag, cls, text, title) {
    if (!text) return null;
    const line = h(tag, { class: cls, translate: "no", title, onscroll: e => digestEdges(e.currentTarget) }, text);
    digestLineObserver?.observe(line);
    return line;
  }
  // 保留邮件原文与空格，只在排版时把常见金额和币种作为一个整体换行。
  const digestNumber = /[+-]?\d+(?:,\d{3})*(?:\.\d+)?/.source;
  const digestCurrencyCode = /(?:USD|CAD|HKD|CNY|RMB|JPY|EUR|GBP|AUD|SGD|TWD)/.source;
  const digestCurrencyName = /(?:人民币|美元|美金|加元|港元|港币|日元|日圆|欧元|英镑|澳元|新加坡元|新台币|元)/.source;
  const digestAmount = new RegExp(
    String.raw`(${digestNumber}\s*(?:${digestCurrencyName}|${digestCurrencyCode}\b)|` +
    String.raw`(?:[¥￥$€£]|\b${digestCurrencyCode})\s*${digestNumber})`, "i");
  function digestTopicParts(topic) {
    return topic.split(digestAmount).map((part, i) =>
      i % 2 ? h("span", { class: "mail-digest-amount" }, part) : part);
  }
  function digestHeadline(item) {
    const from = item.from?.trim() || "";
    const sender = from.split("<")[0].trim().replace(/^"|"$/g, "").trim() || from.replace(/[<>]/g, "").trim();
    // 旧日报的署名和“通知”可能独占一行。先去掉明确重复的开头，再取事件首句。
    const summary = item.snippet?.trim();
    let text = summary || item.subject?.trim() || "";
    if (sender && text.startsWith(sender)) {
      const rest = text.slice(sender.length).trimStart();
      const body = rest.replace(/^(?:(?:通知|提醒)(?:您)?\s*)?[:：]\s*|^(?:通知|提醒)您[，,]?\s*/, "");
      if (body && body !== rest) text = body;
    }
    // 没有摘要时保留整条原信主题。金额的小数点和问句的语气都要保留。
    const lead = summary && text.match(/^[^。！？\r\n]+[！？]?/)?.[0];
    const topic = lead?.trim() || text;
    const extra = lead ? text.slice(lead.length).replace(/^。/, "").trim() : "";
    return {
      topic, extra: extra === topic ? "" : extra,
      lines: [
        digestLine("strong", "mail-digest-sender", sender, from),
        digestLine("span", "mail-digest-topic", topic && digestTopicParts(topic)),
      ],
    };
  }
  function digestMatches(report, query) {
    const term = digestNormalize(query);
    const date = digestKey(report.at);
    const parts = /^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})$/.exec(term);
    const byDate = parts ? date === [parts[1] || date.slice(0,4), parts[2].padStart(2, "0"), parts[3].padStart(2, "0")].join("-")
      : !term || date.includes(term) || date.replaceAll("-", "").includes(term)
        || digestNormalize(digestDate(report.at, true)).includes(term) || digestNormalize(digestDate(report.at, false)).includes(term);
    const hits = report.items.filter(i => i.included && (byDate ||
      [i.from, i.subject, i.snippet, i.reason, i.action].some(field => field && digestNormalize(field).includes(term))));
    return { byDate, hits };
  }
  function digestArchive(reports) {
    const s = mailDigestState;
    const count = h("p", { class: "muted small", role: "status" });
    const list = h("div", { class: "card settings-rows" });
    const update = () => {
      const rows = [];
      for (const report of reports) {
        const { hits, byDate } = digestMatches(report, s.query);
        if (!byDate && !hits.length) continue;
        rows.push(digestLink(digestHistory + "-" + digestKey(report.at), "mail-digest-result settings-row",
          h("span", { class: "settings-row-text" },
            h("span", { class: "mail-digest-meta muted" },
              h("span", {}, digestDate(report.at, false)),
              h("span", { class: "small" }, byDate ? _t("{count} 条重点", { count: hits.length }) : _t("{count} 条匹配", { count: hits.length }))),
            hits.length ? digestHeadline(hits[0]).lines : null), digestChevron()));
      }
      count.textContent = !reports.length ? _t("还没有正式日报，试生成的预览不计入历史") :
        !rows.length ? _t("没有匹配的日报，换个日期或关键词试试") : s.query.trim() ?
          _t("找到 {count} 份日报", { count: rows.length }) : _t("最近 {count} 份正式日报", { count: rows.length });
      list.hidden = !rows.length;
      list.replaceChildren(...rows);
      clear.hidden = !s.query;
    };
    const filter = e => {
      if (e.isComposing || s.query === e.target.value) return;
      s.query = e.target.value;
      s.historySpot = null;
      update();
    };
    const label = _t("搜索日期、发件人或关键词");
    const input = h("input", { class: "search-bar-input", type: "search", "data-key": "mail-digest-search", value: s.query, autocomplete: "off", spellcheck: "false",
      "aria-label": label, placeholder: label, oninput: filter, oncompositionend: filter });
    const clear = h("button", { type: "button", class: "search-bar-clear", "aria-label": _t("清空搜索"), onclick: () => {
      input.value = s.query = ""; s.historySpot = null; update(); input.focus();
    } }, "×");
    update();
    return h("div", { class: "mail-digest-archive" }, h("search", { class: "search-bar" }, input, clear), count, list);
  }
  function digestNeedsAction(item) {
    return !!item.action && !/无需|不需|不用|无须|仅供参考|no action|none required/i.test(item.action);
  }
  function digestArticle(item, key, matched, detail) {
    const { topic, extra, lines } = digestHeadline(item);
    const folds = mailDigestState.folds;
    return h("article", { translate: "no" }, h("details", { class: "fold", open: folds.get(key) ?? matched,
      ontoggle: e => { if (e.target.isConnected) folds.set(key, e.target.open); } },
      h("summary", { class: "settings-row" },
        h("span", { class: "settings-row-text" },
          ...lines,
          detail && digestNeedsAction(item) ? h("span", { class: "muted" }, item.action) : null),
        digestChevron()),
      h("div", { class: "settings-row-text mail-digest-info" },
        extra ? h("span", {}, extra) : null,
        item.action && !(detail && digestNeedsAction(item)) ? h("span", {}, item.action) : null,
        item.reason ? h("p", {}, item.reason) : null,
        h("a", { class: "settings-row-title", href: item.href, target: "_blank", rel: "noopener noreferrer" }, item.subject || item.from || topic))));
  }
  function digestImports(result) {
    if (!result) return null;
    const items = result.items || [];
    const count = key => items.reduce((sum, item) => sum + (Number(item[key]) || 0), 0);
    const failed = items.filter(item => item.status === "failed").length;
    const status = result.preview ? _t("拟导入") : _t("已保存");
    return h("details", { class: "mail-digest-excluded" },
      h("summary", {}, _t("邮件自动导入"), " · ", status, " ", String(count("added")), " · ", _t("待核对"), " ", String(count("pending")), " · ", _t("失败"), " ", String(failed)),
      result.preview ? h("p", { class: "muted small" }, _t("预览不会保存业务数据或发送通知")) : null,
      result.error || result.limited ? h("p", { role: "status" }, result.error || _t("本次扫描未覆盖全部邮件，请重试导入")) : null,
      ...items.filter(item => item.added || item.pending || item.status === "failed").map(item => h("p", {},
        h("a", { href: digestHome }, _t("邮件自动导入")),
        " · ", item.status === "failed" ? _t("失败") : item.pending ? _t("待核对") : status + " " + item.added,
        item.reason ? " · " + item.reason : "", " · ",
        /^https:\/\/mail\.google\.com\//.test(item.href || "") ? h("a", { href: item.href, target: "_blank", rel: "noopener noreferrer" }, _t("查看原邮件")) : null)));
  }
  function digestReport(report, mode, query = "") {
    const detail = mode === "detail";
    const preview = mode === "preview";
    const included = report.items.filter(i => i.included);
    const excluded = report.items.filter(i => !i.included);
    const { byDate, hits } = digestMatches(report, query);
    const date = digestDate(report.at, !detail);
    const title = detail ? date + " · " + digestFormat("time", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(report.at))
      : preview ? date + " · " + _t("预览") :
      digestLink(digestHome + "-day-" + digestKey(report.at), "mail-digest-day", date, digestChevron());
    const article = item => digestArticle(item, [mode, report.id || report.at, item.id || report.items.indexOf(item)].join(":"),
      !byDate && hits.includes(item), detail);
    const group = (items, label) => !items.length ? null : h("section", { class: "mail-digest-group" },
      label ? h("h3", { class: "settings-group-label" }, label, " · ", String(items.length)) : null,
      h("div", { class: "card settings-rows" }, ...items.map(article)));
    return h("section", { class: "mail-digest-report" },
      h("div", { class: "settings-group-head" },
        h("h2", { class: "settings-group-label" }, title),
        h("span", { class: "muted small" }, _t("{total} 封邮件 · {count} 条重点", { total: report.items.length, count: included.length }))),
      report.limited ? h("p", { role: "status", class: "muted small" }, _t("邮件较多，本次仅抽样，未覆盖全部邮件")) : null,
      (report.failed || report.skipped?.length) ? h("p", { role: "status", class: "muted small" }, _t("有 {count} 封邮件读取失败，已跳过", { count: report.failed || report.skipped.length })) : null,
      digestImports(report.imports),
      !included.length ? h("p", {}, report.items.length ? _t("没有需要关注的邮件") : _t("最近24小时没有可整理的邮件")) : null,
      detail ? [group(included.filter(digestNeedsAction), _t("需要处理")), group(included.filter(i => !digestNeedsAction(i)), _t("其他重点"))] : group(included),
      (detail || preview) && excluded.length ? h("details", { class: "mail-digest-excluded" },
        h("summary", {}, _t("查看排除原因")),
        ...excluded.map(i => h("p", { translate: "no" }, i.subject + " · " + i.reason))) : null);
  }

  async function pollMailPreview(requestId) {
    const statusPath = "/api/mail-digest?" + new URLSearchParams({ previewRequestId: requestId });
    const deadline = Date.now() + 300000;
    let misses = 0;
    while (Date.now() < deadline) {
      const data = await api(statusPath).catch(() => null);
      if (data?.preview?.requestId === requestId) return data.preview;
      if (data?.previewRequest?.id === requestId) {
        if (data.previewRequest.status === "failed") throw data.previewRequest;
        misses = 0;
      } else if (++misses >= 3) break;
      await sleep(3000);
    }
    return null;
  }

  async function generateMailPreview(rules, requestId) {
    let result;
    try {
      result = await api("/api/mail-digest/preview", {
        method: "POST", headers: { Prefer: "respond-async" }, body: JSON.stringify({ ...rules, requestId }),
      });
    } catch (error) {
      if ((error.status >= 400 && error.status < 500 && error.status !== 408) || error.code === "LOAD_FAILED") throw error;
    }
    // Older servers return a report directly. After a lost response only retry reads.
    if (Array.isArray(result?.items) && (!result.requestId || result.requestId === requestId)) return result;
    if (result?.preview?.requestId === requestId) return result.preview;
    if (result?.previewRequest?.id === requestId && result.previewRequest.status === "failed") throw result.previewRequest;
    return pollMailPreview(requestId);
  }

  function mailDigestPanel() {
    const s = mailDigestState;
    const failed = _t("预览未完成，请检查邮箱连接、读取权限和汇总模型后重试");
    const unknown = _t("未能确认预览结果，请稍后重新打开邮件日报查看");
    const request = async (path, body) => {
      if (s.busy) return;
      s.busy = true; s.error = "";
      if (path === "/preview") {
        s.pendingId = typeof rtKey === "function" ? rtKey() : crypto.randomUUID();
        s.dirty = true;
      }
      if (path || s.loaded) connectionRerender();
      try {
        if (path !== "/preview") {
          s.data = await api("/api/mail-digest" + path, body ? { method: "POST", body: JSON.stringify(body) } : undefined);
          if (s.data.importRequest?.status === "pending") {
            const id = s.data.importRequest.id, deadline = Date.now() + 300000;
            while (s.data.importRequest?.id === id && s.data.importRequest.status === "pending" && Date.now() < deadline) {
              await sleep(3000);
              s.data = await api("/api/mail-digest");
            }
            if (s.data.importRequest?.id !== id || s.data.importRequest.status === "pending") throw new Error(_t("未能确认导入结果，请稍后重新打开邮件日报查看"));
            if (s.data.importRequest.status === "failed") throw new Error(s.data.importRequest.error);
          }
          const attempt = s.data.previewRequest;
          if (!path && !s.dirty && attempt) {
            s.pendingId = attempt.id;
            s.dirty = true;
            s.draft = null;
            connectionRerender();
          }
          if (s.pendingId && s.data.preview?.requestId === s.pendingId) {
            s.dirty = false;
            s.pendingId = null;
          } else if (s.pendingId && attempt?.id === s.pendingId && attempt.status === "failed") {
            throw attempt;
          }
        }
        if (s.pendingId) {
          const result = path === "/preview" ? await generateMailPreview(body, s.pendingId) : await pollMailPreview(s.pendingId);
          if (!result) {
            s.error = unknown;
            return;
          }
          s.data = { ...s.data, preview: result, previewRequest: undefined };
          s.pendingId = null;
          s.dirty = false;
        }
        if (!s.dirty) s.draft = null;
      } catch (error) {
        const previewFailed = path === "/preview" || error.status === "failed";
        if (previewFailed) s.pendingId = null;
        const reason = error.code && (error.status === "failed" ? error.error : error.status && error.message);
        s.error = reason ? _t(reason) : previewFailed ? failed
          : path ? _t("操作未完成，请检查邮箱连接和读取权限，并先生成当前规则的预览")
          : _t("暂时无法读取邮件日报，请重新打开查看");
      } finally {
        s.loaded = true;
        s.busy = false;
        if (ui.view === "settings" && section() === "maildigest") {
          connectionRerender();
          // 预览结果和错误都在规则表单上方，只在用户主动提交后定位。
          if (digestRoute().extra === "mail-digest" && (path === "/preview" || (path && s.error))) window.scrollTo(0, 0);
        }
      }
    };
    if (!s.loaded && !s.busy) void request("");
    if (!s.loaded && !s.data) return h("div", { class: "card settings-rows" }, skeletonRows(3, _t("正在读取邮件日报…")));
    if (!s.data) return h("section", { class: "card settings-card" },
      h("p", { role: "alert" }, s.error),
      h("button", { type: "button", class: "btn", disabled: s.busy, onclick: () => void request("") }, _t("重试")));
    const automaticError = s.data.errorCode === "NOTIFY_FAILED" ? _t(s.data.error)
      : s.data.errorCode ? _t("上次自动生成未完成。{reason}", { reason: _t(s.data.error) })
      : _t("上次自动生成未完成，请检查邮箱连接、读取权限和汇总模型");
    const canRetryToday = !!s.data.enabled && !!s.data.errorCode && s.data.errorCode !== "NOTIFY_FAILED"
      && s.data.lastDate === digestKey(Date.now());
    const route = digestRoute();
    const reports = s.data.reports || [];
    digestRestore(route);
    if (route.archive || route.date) {
      const selected = route.date && reports.find(r => digestKey(r.at) === route.date);
      return h("div", { class: "mail-digest" },
        s.error ? h("p", { role: "alert" }, s.error) : null,
        route.archive ? digestArchive(reports) : selected ? digestReport(selected, "detail", route.fromHistory ? s.query : "")
          : h("p", { class: "muted" }, _t("没有找到这一天的日报")));
    }
    const latest = reports[0];
    const preview = s.dirty ? null : s.data?.preview;
    const showPreview = preview && (!latest || Date.parse(preview.at) > Date.parse(latest.at));
    const report = showPreview ? preview : latest;
    const canConfirm = showPreview && preview.mode === "ai-v2" && Date.now() - Date.parse(preview.at) <= 86400000;
    const defaults = { connectionId: "", contacts: [], topics: [], blocked: [], time: "09:00" };
    const d = s.draft || (s.draft = { ...defaults, ...(showPreview ? preview.rules : s.data?.rules || latest?.rules) });
    const confirmPreview = h("button", {
      class: "btn", type: "button", disabled: s.busy || !canConfirm,
      onclick: () => { if (canConfirm && !s.dirty) void request("/configure", { enabled: true, previewId: preview.id }); },
    }, _t("确认预览并启用"));
    const changed = () => { s.dirty = true; s.pendingId = null; confirmPreview.disabled = true; };
    const field = (name, key, type) => h("label", { class: "field" }, h("span", {}, name),
      h("input", { class: "connection-input", disabled: s.busy, type: type || "text", value: Array.isArray(d[key]) ? d[key].join(", ") : d[key], maxlength: 10000,
        oninput: e => { d[key] = type === "time" ? e.target.value : e.target.value.split(/[,，\n]/).map(x => x.trim()).filter(Boolean); changed(); } }));
    const active = s.data.rules;
    const account = connectionsState.connections.find(c => c.id === (active?.connectionId || d.connectionId));
    const status = s.busy && (s.pendingId ? _t("正在生成预览…") : _t("正在处理…"));
    return h("div", { class: "mail-digest" },
      s.error || s.data.error ? h("p", { role: "alert" }, s.error || automaticError,
        !s.error && canRetryToday ? h("button", { class: "btn small", type: "button", disabled: s.busy, onclick: () => void request("/retry", {}) }, _t("重试今天的日报")) : null) : null,
      showPreview ? digestReport(preview, "preview") : null,
      ...reports.slice(0, 3).map(r => digestReport(r, "feed")),
      s.data.imports && s.data.imports.at !== latest?.imports?.at ? digestImports(s.data.imports) : null,
      s.data.enabled && s.data.imports && (s.data.imports.error || s.data.imports.limited || s.data.imports.items?.some(item => item.pending || item.status === "failed"))
        ? h("button", { class: "btn", type: "button", disabled: s.busy, onclick: () => void request("/imports/retry", {}) }, _t("重试邮件导入")) : null,
      !report && s.busy && s.pendingId ? h("div", { class: "card settings-rows" }, skeletonRows(2, _t("正在生成预览…")))
        : !report && !s.busy && !s.error ? h("p", { class: "muted small" }, _t("尚无日报，请先试生成预览")) : null,
      reports.length > 3 ? digestLink(digestHistory, "mail-digest-all", _t("全部历史日报"), digestChevron()) : null,
      h("section", { class: "mail-digest-automation" },
        h("h2", { class: "settings-group-label" }, _t("自动生成"),
          status ? h("span", { role: "status", class: "page-status-inline", title: status }, h("span", { class: "sr-only" }, status)) : null),
        h("details", { class: "card settings-rows", open: s.open ?? (!active && !report),
          ontoggle: e => { if (e.target.isConnected) s.open = e.target.open; } },
          h("summary", { class: "settings-row" },
            h("span", { class: "settings-row-text" },
              h("b", {}, account?.label || _t("邮箱")),
              h("span", { class: "muted small" }, active ? _t("每天 {time}（北京时间）", { time: active.time }) : _t("尚未启用，先预览再确认"))),
            h("span", { class: "small" }, s.data.enabled ? _t("已开启") : active ? _t("已暂停") : null),
            h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›")),
          h("div", { class: "mail-digest-rules" },
            h("p", { class: "muted small" }, _t("使用 DeepSeek Flash 汇总最近24小时邮件。预览不写入业务数据。")),
            h("p", { class: "muted small" }, _t("最多扫描25封、收录10条；AI 汇总请以原邮件为准。")),
            connectionsState.error ? h("p", { role: "alert" }, connectionsState.error) : null,
            h("label", { class: "field" }, h("span", {}, _t("邮箱")),
              h("select", { class: "connection-select", disabled: s.busy, onchange: e => { d.connectionId = e.target.value; changed(); connectionRerender(); } },
                h("option", { value: "" }, _t("选择 Gmail 账号")),
                connectionsState.connections.filter(c => c.provider === "google" && c.driverId === "google-oauth" && c.status === "connected").map(c =>
                  h("option", { value: c.id, selected: c.id === d.connectionId }, c.label)))),
            field(_t("重点联系人邮箱（逗号分隔）"), "contacts"),
            field(_t("关注主题（逗号分隔）"), "topics"),
            field(_t("屏蔽发件人邮箱（逗号分隔）"), "blocked"),
            field(_t("每天生成时间（北京时间）"), "time", "time"),
            h("div", { class: "connection-actions" },
              h("button", { class: "btn primary", type: "button", disabled: s.busy, onclick: () => void request("/preview", d) }, _t("试生成预览")),
              confirmPreview,
              s.data?.enabled ? h("button", { class: "btn", type: "button", disabled: s.busy, onclick: () => void request("/configure", { enabled: false }) }, _t("暂停日报")) : null)))));
  }
  function connectionsSection() {
    const s = connectionsState; if (!s.loaded && !s.loading && !s.error) void loadConnections();
    if (s.view === "wizard") return connectionWizard();
    if (s.view === "manage" || s.view === "success") return connectionManage();
    const services = connectionServices();
    const connectedLegacy = s.legacy.filter((x) => x.connected);
    const attention = s.connections.find(connectionNeedsAttention);
    const serviceRow = (service, categoryId, entry) => {
      const id = service.id, p = connectionProviders[id] || { name: service.name, mark: service.name.slice(0, 2), description: service.description };
      const cli = connectionCli(id);
      // 只有本机命令行方式的入口才提示「本机已登录」；Google 邮件走 OAuth，不看 gwscli 的登录状态。
      const cliReady = !!cli?.detected && (!entry?.mode || entry.mode === "cli");
      return h("div", { class: "settings-row", "data-connection-service": id, "data-connection-category": categoryId, "data-connection-mode": entry?.mode || null },
        h("span", { class: `connection-svc-mark ${id}`, "aria-hidden": "true" }, p.mark),
        h("div", { class: "settings-row-text" },
          h("div", { class: "connection-title-line" },
            h("b", {}, p.name || service.name),
            cliReady ? h("span", { class: "connection-ready-hint" }, _t("本机已登录")) : null),
          h("p", {}, entry?.description || p.description || service.description)),
        h("button", { class: `btn small${cliReady ? " connection-btn-soft" : ""}`, type: "button", disabled: s.busy || !s.loaded || s.loading, onclick: () => connectionStart(id, null, entry?.mode) }, _t("连接")));
    };
    const accountRow = (c) => {
      // 列表里正常连接是默认状态，不额外标「已连接」；只在需要处理或进行中时显示短状态。
      const badge = c.status === "connected" && !c.expired ? null : connectionBadge(c);
      return h("button", { type: "button", class: "settings-row settings-row-link connection-acct-row", "data-connection-id": c.id, onclick: () => connectionOpenAccount(c) },
        h("span", { class: `connection-svc-mark ${c.provider}`, "aria-hidden": "true" }, connectionProviders[c.provider]?.mark || c.provider.slice(0, 2)),
        h("div", { class: "settings-row-text" },
          h("b", {}, c.label),
          h("p", {}, connectionAccountSubtitle(c))),
        h("div", { class: "connection-row-tail" },
          badge ? h("span", { class: `badge ${badge.cls}` }, badge.text) : null,
          h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›")));
    };
    const categoryGroups = s.loaded ? CONNECTION_CATEGORIES.map((cat) => {
      const accounts = s.connections.filter((c) => connectionCategoriesOf(c).includes(cat.id));
      const entries = (CONNECTION_CATEGORY_SERVICES[cat.id] || [])
        .map((entry) => ({ entry, service: services.find((svc) => svc.id === entry.id) }))
        .filter((x) => x.service);
      const connectedProviders = new Set(accounts.map((c) => c.provider));
      const available = entries.filter(({ entry }) => !connectedProviders.has(entry.id));
      const existing = entries.filter(({ entry }) => connectedProviders.has(entry.id));
      const open = !!s.showAddMore?.[cat.id];
      const rows = accounts.map(accountRow);
      rows.push(...available.map(({ service, entry }) => serviceRow(service, cat.id, entry)));
      if (existing.length) {
        if (open) {
          rows.push(...existing.map(({ service, entry }) => serviceRow(service, cat.id, entry)));
          rows.push(h("button", { type: "button", class: "connection-add-more-row", onclick: () => { s.showAddMore = { ...s.showAddMore, [cat.id]: false }; connectionRerender(); } }, h("span", { class: "connection-svc-mark connection-add-spacer", "aria-hidden": "true" }), h("span", {}, _t("收起"))));
        } else {
          rows.push(h("button", { type: "button", class: "connection-add-more-row", onclick: () => { s.showAddMore = { ...s.showAddMore, [cat.id]: true }; connectionRerender(); } }, h("span", { class: "connection-svc-mark connection-add-spacer", "aria-hidden": "true" }), h("span", {}, _t("＋ 添加账号"))));
        }
      }
      // 宿主没提供这一类的服务（旧后台没有 Bing）时整组不显示，不留空卡片。
      if (!rows.length) return null;
      return h("div", { class: "svc-group", "data-connection-category": cat.id },
        h("div", { class: "settings-group-head" },
          h("h2", { class: "settings-group-label" }, cat.label),
          cat.id === "mail" ? h("a", {
            class: "mail-digest-entry", href: "#/settings/enhancement/mail-digest", "aria-label": _t("邮件日报"),
            onclick: e => {
              if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) mailDigestState.listY = window.scrollY;
            },
          }, _t("日报"), h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›")) :
          accounts.length ? null : h("span", { class: "connection-group-meta" }, cat.desc)),
        h("section", { class: "card settings-rows connection-service-list", "aria-label": _t("{label}服务", { label: cat.label }) }, ...rows));
    }) : [];
    return h("div", { class: "connections-view" },
      s.error ? h("div", { role: "alert", class: "connection-banner is-bad" },
        h("div", { class: "connection-banner-text" }, h("strong", {}, s.error)),
        h("button", { class: "btn small", type: "button", onclick: () => void loadConnections() }, _t("重试"))) : null,
      s.notice ? h("div", { role: "status", class: "connection-banner is-ok" },
        h("div", { class: "connection-banner-text" }, h("span", {}, s.notice))) : null,
      attention ? h("div", { role: "status", class: "connection-banner is-warn" },
        h("div", { class: "connection-banner-text" },
          h("strong", {}, attention.status === "pending" ? _t("{label} 待确认", { label: attention.label }) : _t("{label} 需要重新授权", { label: attention.label })),
          h("span", {}, attention.status === "pending" ? _t("有一条候选连接等待确认上线。") : _t("凭据已过期或失效，重新授权后即可恢复使用。"))),
        h("button", { class: "btn primary small", type: "button", onclick: () => { if (attention.status === "pending") connectionOpenAccount(attention); else connectionStart(attention.provider, attention, attention.mode); } }, attention.status === "pending" ? _t("去处理") : _t("重新授权"))) : null,
      !s.loaded && s.loading ? h("section", { class: "card settings-rows" }, skeletonRows(3, _t("正在读取外部服务…"))) : null,
      ...categoryGroups,
      (() => {
        if (!resourcesPanelReady()) return h("div", { class: "svc-group" }, resourcePanelPlaceholder(_t("模型搜索增强")));
        return [window.piResourcePanels.search(), window.piResourcePanels.decision?.()];
      })(),
      s.loaded && connectedLegacy.length ? h("div", { class: "svc-group" },
        h("div", { class: "settings-group-head" }, h("h2", { class: "settings-group-label" }, _t("其他已有接入"))),
        h("section", { class: "card settings-rows" }, connectedLegacy.map((x) => h("div", { class: "settings-row" },
          h("div", { class: "settings-row-text" }, h("b", {}, x.name), h("p", {}, x.detail)),
          h("span", { class: "badge ok" }, _t("已连接")))))) : null);
  }
  async function loadConnectionAudit() {
    const s = connectionsState; s.auditLoaded = true;
    const results = await Promise.allSettled([api("/api/capabilities/audit"), api("/api/capabilities/sessions")]);
    results.forEach((r, i) => { if (r.status === "rejected") s.error = connectionError(r.reason); else if (i === 0) s.audit = Array.isArray(r.value?.records) ? r.value.records : []; else s.sessions = Array.isArray(r.value?.sessions) ? r.value.sessions : []; });
    connectionRerender();
  }
  function connectionAuditSection() {
    const s = connectionsState; if (!s.loaded && !s.loading && !s.error) void loadConnections(); if (!s.auditLoaded) void loadConnectionAudit();
    const connection = h("select", { class: "connection-select", "aria-label": _t("按连接筛选"), onchange: (ev) => { s.filterConnection = ev.target.value; connectionRerender(); } }, h("option", { value: "" }, _t("全部账号")), s.connections.map((c) => h("option", { value: c.id, selected: s.filterConnection === c.id }, c.label)));
    const session = h("select", { class: "connection-select", "aria-label": _t("按会话筛选"), onchange: (ev) => { s.filterSession = ev.target.value; connectionRerender(); } }, h("option", { value: "" }, _t("全部会话")), s.sessions.map((x) => h("option", { value: x.id, selected: s.filterSession === x.id }, x.title || x.id)));
    const names = { "connection.connect": _t("连接账号"), "connection.import": _t("导入连接"), "connection.switch": _t("切换连接"), "connection.disconnect": _t("断开连接"), "connection.verify": _t("验证账号"), "grant.create": _t("新增授权"), "grant.revoke": _t("撤销授权"), "approval.request": _t("请求确认"), "approval.decision": _t("确认决定"), invoke: _t("使用能力") };
    const outcomes = { connected: { text: _t("已连接"), cls: "ok" }, disconnected: { text: _t("已断开"), cls: "" }, succeeded: { text: _t("成功"), cls: "ok" }, failed: { text: _t("失败"), cls: "bad" }, denied: { text: _t("已拒绝"), cls: "bad" }, pending: { text: _t("等待确认"), cls: "warn" }, approved: { text: _t("已确认"), cls: "ok" }, AUTH_FAILED: { text: _t("凭据无效"), cls: "bad" }, TIMEOUT: { text: _t("请求超时"), cls: "bad" } };
    const rows = s.audit.filter((a) => (!s.filterConnection || a.connectionId === s.filterConnection) && (!s.filterSession || a.actor === s.filterSession));
    return h("div", { class: "connections-view" },
      !phone.matches ? h("a", { class: "btn-link connection-back-inline", href: "#/settings/enhancement" }, _t("‹ 返回外部服务")) : null,
      h("div", { class: "connection-filters" }, connection, session),
      h("p", { class: "settings-note" }, _t("仅记录账号、资源、操作类型和结果，不包含凭据与正文内容。")),
      s.error ? h("div", { role: "alert", class: "connection-banner is-bad" }, h("div", { class: "connection-banner-text" }, h("strong", {}, s.error))) : null,
      !rows.length
        ? h("section", { class: "card settings-card empty" }, h("strong", {}, _t("暂无使用记录")), h("p", { class: "muted small" }, _t("连接账号或在会话中使用外部服务后，记录会出现在这里。")))
        : h("section", { class: "card settings-rows", "aria-label": _t("使用记录列表") }, rows.map((a) => {
          const out = outcomes[a.outcome] || { text: ["grant.create", "grant.revoke"].includes(a.event) ? _t("已记录") : (a.outcome || _t("已记录")), cls: "" };
          const acctLabel = s.connections.find((c) => c.id === a.connectionId)?.label || "";
          const capTitle = s.catalog.find((c) => c.id === a.capabilityId)?.title || names[a.event] || _t("连接操作");
          const metaParts = [acctLabel, a.resource ? connectionResourceLabel(a.resource) : ""].filter(Boolean);
          return h("div", { class: "settings-row connection-audit-row" },
            h("div", { class: "settings-row-text" },
              h("b", {}, capTitle),
              metaParts.length ? h("p", {}, metaParts.join(" · ")) : null,
              a.actor && a.actor !== "platform-owner" ? h("a", { class: "connection-audit-session", href: `#/rt/${encodeURIComponent(a.actor)}` }, _t("会话：{v1} ›", { v1: s.sessions.find((x) => x.id === a.actor)?.title || _t("查看会话") })) : null),
            h("div", { class: "connection-audit-side" },
              h("span", { class: `badge ${out.cls}` }, out.text),
              h("span", { class: "connection-audit-time" }, when(a.at))));
        })));
  }
  window.addEventListener("hashchange",()=>{if(connectionsState.view==="wizard"&&!/^#\/settings\/enhancement\/connect-[a-z0-9-]+$/.test(location.hash)){connectionSecret="";connectionsState.draft=null;if(!/^#\/settings\/enhancement\/account-[A-Za-z0-9_-]+$/.test(location.hash))connectionsState.view="home";}});
  window.addEventListener("pagehide",()=>{connectionSecret="";if(connectionsState.view==="wizard")connectionsState.view="home";connectionsState.draft=null;});

  // Loaded on demand by the composer; selecting an account adds a visible request, never changes permissions.
  window.piConnections = {
    async openPicker(context,onSelect) {
      document.querySelector("dialog.connection-picker")?.close();
      const previous=document.activeElement;
      const dialog=h("dialog",{class:"connection-picker","aria-labelledby":"connection-picker-title",closedby:"any"});
      const content=h("div",{class:"connection-picker-body"});
      const close=()=>dialog.close();
      dialog.append(h("div",{class:"connection-heading"},h("h2",{id:"connection-picker-title"},_t("选择账号与资源")),h("button",{class:"btn small",type:"button","aria-label":_t("关闭连接选择"),onclick:close},_t("关闭"))),content);
      window.addEventListener("hashchange",close);
      dialog.addEventListener("close",()=>{window.removeEventListener("hashchange",close);dialog.remove();if(previous?.isConnected)previous.focus();},{once:true});
      document.body.append(dialog);dialog.showModal();
      const management=()=>h("a",{class:"btn",href:"#/settings/enhancement",onclick:()=>{state().returnHash=location.hash;resetConnectionsHomeState();close();}},_t("连接或管理账号"));
      const load=async()=>{
        content.replaceChildren(h("p",{class:"muted",role:"status"},_t("正在检查当前会话可用的连接…")));
        try{
          const query=new URLSearchParams(context);
          const data=await api(`/api/capabilities/availability?${query}`);
          if(!dialog.isConnected)return;
          if(!data.available){content.replaceChildren(h("p",{class:"connection-note",role:"status"},data.reason||_t("当前会话暂不可用")),h("a",{class:"btn primary",href:"#/rt/new",onclick:ev=>{ev.preventDefault();close();rtOpenSessionOrb();}},_t("新建会话")),management());return;}
          const connections=Array.isArray(data.connections)?data.connections:[];
          content.replaceChildren(h("p",{class:"muted small"},_t("选择本次要用的账号与资源，会在输入框中加入明确说明。不会修改会话权限，也不会自动发送。")));
          if(!connections.length)content.append(h("p",{class:"connection-note"},_t("还没有已连接的账号。先连接一个常用服务，再回到这里使用。")));
          for(const c of connections){
            let resource=c.resources.length===1?c.resources[0]:"";
            const selectedResource=h("p",{class:"connection-selected-resource muted small"},resource?connectionResourceLabel(resource):_t("请明确选择本次资源"));
            const select=h("select",{"aria-label":_t("选择 {label} 的资源", { label: c.label }),onchange:ev=>{resource=ev.target.value;use.disabled=!resource;selectedResource.textContent=connectionResourceLabel(resource);}},h("option",{value:"",disabled:true,selected:!resource},c.resources.length?_t("选择资源"):_t("当前会话没有可用的授权范围")),c.resources.map(r=>h("option",{value:r,selected:r===resource},connectionResourceLabel(r))));
            const use=h("button",{class:"btn primary",disabled:!resource,onclick:()=>{if(!resource)return;onSelect({connection:c,resource,reference:connectionReference(c,resource)});close();}},_t("使用此账号"));
            content.append(connectionCard(c.label,[h("p",{class:"muted small"},`${connectionLabel(c.provider)} · ${c.account}`),select,selectedResource,h("div",{class:"connection-actions"},use)]));
          }
          content.append(management());
        }catch(error){if(dialog.isConnected)content.replaceChildren(h("p",{role:"alert",class:"connection-error"},connectionError(error)),h("button",{class:"btn",onclick:()=>void load()},_t("重试")),management());}
      };
      await load();
    },
  };

  const SECTION_VIEWS = {
    designharness: designHarnessSection,
    securityharness: securityHarnessSection,
    devharness: devHarnessSection,
    memoryharness: memoryHarnessSection,
    reply: replySection,
    memory: memoryHarnessSection,
    notifications: notificationsSection,
    permissions: permissionsSection,
    login: loginSection,
    collections: collectionsSection,
    apps: appsSection,
    runtimes: runtimesSection,
    skills: skillsSection,
    connections: connectionsSection,
    remote: remoteSection,
    theme: themeSection,
    language: () => [languageSection(), scheduleZoneSection()],
    selfheal: selfHealSection,
    runtimeupdates: runtimeUpdatesSection,
    version: versionSection,
    appversion: appVersionSection,
    quality: qualitySection,
    selfmod: customSection,
    // 二级页（不在目录里，只能从父页进入）
    maildigest: () => {
      const c = connectionsState;
      if (state().extra === "mail-digest" && !c.loaded && !c.loading && !c.error) void loadConnections();
      return mailDigestPanel();
    },
    connectionaudit: connectionAuditSection,
  };
  function sectionContent() {
    if (section() === "application") return applicationSection();
    if (installsRoute()) return installsSection();
    const view = SECTION_VIEWS[section()];
    return view ? view() : homeSection();
  }

  /** 页内标签和页面操作（如「使用记录」）同时存在时并成一行：标签按文字收窄、操作靠右，不再各占一行。 */
  function settingsBodyHead(nav) {
    const tabs = managementTabs();
    if (tabs && nav.headAction) return [h("div", { class: "settings-tabs-row" }, tabs, nav.headAction)];
    return [nav.headAction ? h("div", { class: "settings-page-actions" }, nav.headAction) : null, tabs];
  }

  function render() {
    if (state().extra === "background-models" && section() === "runtimes") {
      // 后台状态刷新不能打断拖动、输入或清空跨模块选择。离开页面后，重新进入会读取最新版本。
      const mounted = document.querySelector("#main > .bm-page");
      if (!mounted) return backgroundModelsPage();
      // 旋转屏幕跨越手机断点时只换标题，保留输入、展开状态与勾选。
      const title = mounted.querySelector(".settings-app-title");
      if (title && phone.matches === !!title.querySelector(".settings-breadcrumb")) {
        title.replaceChildren(settingsTitle(backgroundNavigation()));
      }
      return mounted;
    }
    const curSec = section();
    if (localCustomization() && (Date.now() - custom.loaded > 20000 || (curSec === "selfmod" && state().lastRenderedSection !== curSec))) void readCustomization();
    syncConnectionRoute();
    if (curSec !== "selfheal") state().shRouteKey = "";
    if (curSec === "reply" && !isPublic() && !document.querySelector("[data-auto-deploy-settings]")) void syncAutoDeploy();
    if (curSec === "maildigest" && state().lastRenderedSection !== curSec) {
      mailDigestState.loaded = false;
      mailDigestState.open = null;
      mailDigestState.query = "";
      mailDigestState.lastPage = "";
      mailDigestState.folds.clear();
      mailDigestState.feedSpot = mailDigestState.historySpot = null;
    }
    if (curSec !== "maildigest" && mailDigestState.listY != null) {
      const top = mailDigestState.listY;
      mailDigestState.listY = null;
      if (curSec === "connections" && state().lastRenderedSection === "maildigest") requestAnimationFrame(() => {
        const entry = document.querySelector(".mail-digest-entry");
        if (!entry || location.hash !== "#/settings/enhancement") return;
        window.scrollTo(0, top);
        entry.focus({ preventScroll: true });
      });
    }
    state().lastRenderedSection = curSec;
    // 目录里的「登录会话」要报登录数：目录页打开时顺手读一次（每次进设置只读一次）。
    if (rootSection() && !state().authLoaded) void loadAuth();
    // 桌面左栏也标「未开启 / 待登录」：进设置就读一次状态（每次进设置只读一次）。
    if (rootSection() || !phone.matches) primeStatusReads();
    if (curSec !== "runtimeupdates") void loadRuntimeUpdatesSummary();
    // 回到这一页（含从详情返回）时隔一会儿重新读一次，进度和安排不会停在旧状态
    else if (Date.now() - (state().ruLoadedAt || 0) > 20_000) { state().ruLoadedAt = Date.now(); void loadRuntimeUpdates(); }
    if (section() !== "remote") { stopRemotePoll(); if (link.open) void closeLinkModal(); }
    if (section() !== "version" || installsRoute()) {
      historyObserver?.disconnect();
      historyObserver = null;
    }
    const root = rootSection();
    const nav = settingsNavigation();
    // 记下停留的分类 / 应用：桌面下次打开设置直接回到这里。
    if (openableSections().some((item) => item.id === menuSection())) rememberLast("section", menuSection());
    if (curSec === "application" && state().extra) rememberLast("app", state().extra);
    const head = settingsHeader(nav);
    return h("section", { class: `settings-app settings-refined ${root ? "settings-home" : "settings-detail"}`, "aria-label": _t("系统设置") },
      headStuckSentinel(head),
      head,
      h("div", { class: "settings-app-body" },
        settingsNav(true),
        h("main", { class: "settings-app-content", "data-keep-scroll": "settings-content" },
          root && localCustomization() && custom.data?.report && !custom.data.report.deferred && !custom.data.draft
            ? h("a", { class: "btn-link", href: "#/settings/selfmod" }, _t("升级兼容报告 · v{v}", { v: custom.data.version })) : null,
          ...(root ? [nav.headAction ? h("div", { class: "settings-page-actions" }, nav.headAction) : null, settingsDirectory()] : settingsBodyHead(nav).concat(sectionContent())))));
  }

  /*
   * 手机设置页「平台设置 ↔ 应用设置」两栏横滑互切（二级分类定位条已去掉，横滑只在两栏之间）。
   * 只认明显的横滑（横向位移 ≥ 64px 且大于纵向 1.5 倍）；详情页、控件与其它页签的手势不抢。
   * 设置是二级页，没有应用级横滑，所以不会和底栏导航的切换打架。
   */
  (function bindScopeSwipe() {
    let start = null, swipedAt = 0;
    // 新一次真实按下是主动点击，不能被上次横滑的防误触窗口吞掉。
    document.addEventListener("pointerdown", () => { swipedAt = 0; }, { passive: true });
    // 目录条目也在可滑范围内：横滑之后紧跟的那一次点击要吞掉，否则会顺手点进某一行。
    const IGNORE = "input, textarea, select, [contenteditable], dialog, .settings-switch, pre, table, iframe, [data-no-app-swipe]";
    document.addEventListener("touchstart", (event) => {
      start = null;
      if (!phone.matches || ui.view !== "settings" || !rootSection() || event.touches.length !== 1) return;
      if (!event.target?.closest?.(".settings-app")) return;
      if (event.target?.closest?.(IGNORE)) return;
      const tabs = event.target?.closest?.(".inpage-tabs");
      if (tabs && !tabs.matches(".settings-scope-tabs")) return;
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY, section: section() };
    }, { passive: true });
    document.addEventListener("touchcancel", () => { start = null; }, { passive: true });
    document.addEventListener("touchend", (event) => {
      const from = start;
      start = null;
      if (!from || !phone.matches || ui.view !== "settings" || !rootSection() || from.section !== section() || event.touches.length) return;
      const touch = event.changedTouches?.[0];
      if (!touch) return;
      const dx = touch.clientX - from.x, dy = touch.clientY - from.y;
      if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      const scope = section() === "application" ? "apps" : "platform";
      let href;
      if (scope === "platform" && dx < 0) href = "#/settings/application";
      else if (scope === "apps" && dx > 0) href = "#/settings";
      else return;
      // 横滑和点页签一样只占一层返回：直接写 location.hash 会每滑一次压一条历史
      if (window.piTabHistory?.navInLayer) window.piTabHistory.navInLayer(href);
      else location.hash = href;
      swipedAt = Date.now();
    }, { passive: true });
    document.addEventListener("click", (event) => {
      if (!swipedAt || Date.now() - swipedAt > 500) return;
      if (!event.target?.closest?.(".settings-nav-item, [data-settings-scope], [data-settings-app]")) return;
      swipedAt = 0;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  })();

  phone.addEventListener("change", () => { if (ui.view === "settings") renderMain(); });

  if (window.piRouteModules && typeof window.piRouteModules.register === "function") {
    window.piRouteModules.register("settings", { render });
  }
})();
