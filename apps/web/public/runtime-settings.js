// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
// 账号摘要由服务端按「片段 · 片段」拼成（如「ChatGPT 登录 · a***@x.com · 计划未知」）：逐段翻译，邮箱、套餐名等查不到词条的原样保留
function rtIdentitySummary(identity) {
  const text = identity?.summary || "";
  // 服务端用中文顿号拼的列表（如 Pi 的 provider 名）换成当前语言的分隔符
  return text ? text.split(" · ").map((part) => _t(part).split("、").join(_t("、"))).join(" · ") : "";
}

const RT_AUTH_META = {
  codex: {
    title: "Codex（ChatGPT / OpenAI）",
    hint: _t("在浏览器完成 OpenAI 官方授权，授权通过后会自动回传并完成校验，无需操作终端。"),
    codePlaceholder: "",
  },
  "claude-code": {
    title: "Claude Code（Anthropic）",
    hint: _t("在浏览器打开 Claude 官方页授权；若页面自动完成登录将直接通过，若显示授权码可直接粘贴提交。"),
    codePlaceholder: _t("粘贴 Claude 页面显示的授权码"),
  },
  antigravity: {
    title: "Antigravity（Google AI Pro）",
    hint: _t("在浏览器用 Google 账号完成授权，然后将回调页上的授权码（或跳转后的完整网址）粘贴到这里。"),
    codePlaceholder: _t("粘贴授权码或 https://antigravity.google/oauth-callback?…"),
  },
  qodercn: {
    title: _t("QoderCN（终端登录）"),
    hint: _t("请在运行服务的主机终端执行 qodercn login 完成浏览器登录，完成后点下方「立即检查」刷新连接状态。"),
    codePlaceholder: "",
  },
  pi: {
    title: "Pi（API Key）",
    hint: _t("填写模型服务商的 API Key，平台将直连官方只读接口验证并隔离保存在本机。"),
    codePlaceholder: "",
  },
};

function rtAuthState() {
  return ui.rt.authModal || (ui.rt.authModal = {
    open: false,
    kind: null,
    busy: "",
    error: "",
    flow: null,
    code: "",
    copied: false,
    networkKey: "",
    networkResult: null,
    apiProvider: "deepseek",
    apiKey: "",
    pollTimer: null,
  });
}

function rtStopAuthPoll() {
  const m = ui.rt.authModal;
  if (m?.pollTimer) { clearTimeout(m.pollTimer); m.pollTimer = null; }
}

async function rtLoadAuthCaps(force = false) {
  if (!ui.rt.access?.canEditSettings) return;
  if (ui.rt.authCapsLoading) return;
  if (!force && ui.rt.authCaps) return;
  ui.rt.authCapsLoading = true;
  try {
    ui.rt.authCaps = await api("/api/runtime-auth/capabilities");
  } catch {
    ui.rt.authCaps = { available: false, isolatedCredentials: false, runtimes: {} };
  } finally {
    ui.rt.authCapsLoading = false;
    if (ui.view === "runtimes" || ui.view === "settings") renderMain();
  }
}

function rtOpenAuthModal(kind) {
  rtStopAuthPoll();
  const m = rtAuthState();
  m.open = true;
  m.kind = kind;
  m.busy = "";
  m.error = "";
  m.flow = null;
  m.code = "";
  m.copied = false;
  m.networkKey = "";
  m.networkResult = null;
  m.apiProvider = "deepseek";
  m.apiKey = "";
  renderMain();
  void rtLoadAuthCaps(true);
}

async function rtCloseAuthModal(cancelFlow = false) {
  rtStopAuthPoll();
  const m = rtAuthState();
  const kind = m.kind, flowId = m.flow?.flowId;
  const active = m.flow && ["starting", "awaiting-auth", "submitting"].includes(m.flow.phase);
  m.open = false;
  m.kind = null;
  m.busy = "";
  m.error = "";
  m.code = "";
  m.apiKey = "";
  renderMain();
  if (cancelFlow && kind && active) {
    try { await api(`/api/runtime-auth/${kind}/cancel`, { method: "POST", body: JSON.stringify({ flowId }) }); } catch { /* ignore */ }
  }
}

function rtScheduleAuthPoll() {
  rtStopAuthPoll();
  const m = rtAuthState();
  if (!m.open || !m.kind || !m.flow?.flowId) return;
  if (!["starting", "awaiting-auth", "submitting", "verifying"].includes(m.flow.phase)) return;
  m.pollTimer = setTimeout(async () => {
    m.pollTimer = null;
    if (!m.open || !m.kind || !m.flow?.flowId) return;
    try {
      const res = await api(`/api/runtime-auth/${m.kind}/status?flowId=${encodeURIComponent(m.flow.flowId)}`);
      if (res?.flow) m.flow = res.flow;
      if (m.flow?.phase === "succeeded") {
        await Promise.allSettled([rtLoadProfiles(), rtLoadAuthCaps(true)]);
        announce(_t("{v1} 连接已通过", { v1: RT_KIND[m.kind] }));
        renderMain();
        return;
      }
      if (m.flow?.phase === "failed" || m.flow?.phase === "cancelled") {
        if (m.flow.error) m.error = m.flow.error;
        renderMain();
        return;
      }
    } catch { /* 下轮重试 */ }
    renderMain();
    rtScheduleAuthPoll();
  }, 1800);
}

function rtAuthModal() {
  const m = ui.rt.authModal;
  if (!m?.open || !m.kind) return null;
  const kind = m.kind;
  const meta = RT_AUTH_META[kind] || { title: RT_KIND[kind], hint: "" };
  const cap = ui.rt.authCaps?.runtimes?.[kind] || {
    managedInstall: false,
    requiresNetworkGate: false,
    installed: true,
    enabled: true,
    isolatedCredentials: !!ui.rt.authCaps?.isolatedCredentials,
    supportsApiKey: kind === "pi" || kind === "codex",
    loginMode: kind === "pi" ? "api-key" : kind === "codex" ? "callback" : kind === "antigravity" ? "code-paste" : kind === "qodercn" ? "terminal" : "hybrid",
  };
  const profile = (ui.rt.profiles || []).find((x) => x.runtimeKind === kind);
  const needsNetwork = !!cap.requiresNetworkGate;
  const networkPassed = !needsNetwork || !!m.networkResult?.decision?.allowed;
  const needsInstall = !!cap.managedInstall && !cap.installed;
  const installed = !needsInstall;
  const flow = m.flow;
  const flowRunning = !!(flow && ["starting", "awaiting-auth", "submitting", "verifying"].includes(flow.phase));
  const succeeded = flow?.phase === "succeeded";

  const runNetworkCheck = async () => {
    m.busy = "network"; m.error = ""; renderMain();
    try {
      m.networkResult = await api(`/api/runtime-auth/${kind}/network-check`, {
        method: "POST",
        body: JSON.stringify(m.networkKey.trim() ? { apiKey: m.networkKey.trim() } : {}),
      });
      m.networkKey = "";
    } catch (e) { m.error = e.message; }
    m.busy = ""; renderMain();
  };

  const runInstall = async () => {
    m.busy = "install"; m.error = ""; renderMain();
    try {
      const res = await api(`/api/runtime-auth/${kind}/install`, { method: "POST", body: "{}" });
      if (res?.capabilities) ui.rt.authCaps = { available: true, ...res.capabilities };
      else await rtLoadAuthCaps(true);
      await rtLoadProfiles().catch(() => {});
      announce(_t("{v1} 组件已安装", { v1: RT_KIND[kind] }));
    } catch (e) { m.error = e.message; }
    m.busy = ""; renderMain();
  };

  const startLogin = async () => {
    m.busy = "start"; m.error = ""; m.copied = false; m.code = ""; renderMain();
    try {
      m.flow = await api(`/api/runtime-auth/${kind}/start`, { method: "POST", body: "{}" });
      if (m.flow?.authUrl) window.open(m.flow.authUrl, "_blank", "noopener,noreferrer");
      if (m.flow?.phase === "failed") m.error = m.flow.error || m.flow.message;
      else rtScheduleAuthPoll();
    } catch (e) { m.error = e.message; }
    m.busy = ""; renderMain();
  };

  const submitCode = async (ev) => {
    ev?.preventDefault?.();
    if (!m.flow?.flowId || !m.code.trim() || m.busy) return;
    m.busy = "submit"; m.error = ""; renderMain();
    try {
      m.flow = await api(`/api/runtime-auth/${kind}/submit`, {
        method: "POST",
        body: JSON.stringify({ flowId: m.flow.flowId, code: m.code.trim() }),
      });
      m.code = "";
      if (m.flow?.phase === "succeeded") {
        await Promise.allSettled([rtLoadProfiles(), rtLoadAuthCaps(true)]);
        announce(_t("{v1} 连接已通过", { v1: RT_KIND[kind] }));
      } else {
        rtScheduleAuthPoll();
      }
    } catch (e) { m.error = e.message; }
    m.busy = ""; renderMain();
  };

  const submitPiKey = async (ev) => {
    ev?.preventDefault?.();
    if (!m.apiKey.trim() || m.busy) return;
    m.busy = "submit"; m.error = ""; renderMain();
    try {
      let current = m.flow;
      if (!current?.flowId || current.phase === "failed" || current.phase === "cancelled") {
        current = await api(`/api/runtime-auth/${kind}/start`, { method: "POST", body: "{}" });
        m.flow = current;
      }
      m.flow = await api(`/api/runtime-auth/${kind}/submit`, {
        method: "POST",
        body: JSON.stringify({ flowId: current.flowId, provider: m.apiProvider, apiKey: m.apiKey.trim() }),
      });
      m.apiKey = "";
      if (m.flow?.phase === "succeeded") {
        await Promise.allSettled([rtLoadProfiles(), rtLoadAuthCaps(true)]);
        announce(_t("Pi API Key 已保存并验证通过"));
      } else if (m.flow?.error) {
        m.error = m.flow.error;
      }
    } catch (e) { m.error = e.message; }
    m.busy = ""; renderMain();
  };

  const verifyNow = async () => {
    m.busy = "verify"; m.error = ""; renderMain();
    try {
      m.flow = await api(`/api/runtime-auth/${kind}/verify`, {
        method: "POST",
        body: JSON.stringify(m.flow?.flowId ? { flowId: m.flow.flowId } : {}),
      });
      if (m.flow?.phase === "succeeded") {
        await Promise.allSettled([rtLoadProfiles(), rtLoadAuthCaps(true)]);
        announce(_t("{v1} 连接已通过", { v1: RT_KIND[kind] }));
      } else if (m.flow?.error) {
        m.error = m.flow.error;
      }
    } catch (e) { m.error = e.message; }
    m.busy = ""; renderMain();
  };

  const cancelFlow = async () => {
    rtStopAuthPoll();
    if (m.flow?.flowId) {
      try { await api(`/api/runtime-auth/${kind}/cancel`, { method: "POST", body: JSON.stringify({ flowId: m.flow.flowId }) }); } catch { /* ignore */ }
    }
    m.flow = null; m.code = ""; m.error = ""; renderMain();
  };

  const copyAuthUrl = async () => {
    if (!m.flow?.authUrl) return;
    try {
      await navigator.clipboard.writeText(m.flow.authUrl);
      m.copied = true; renderMain();
      setTimeout(() => { if (ui.rt.authModal) { ui.rt.authModal.copied = false; renderMain(); } }, 2000);
    } catch { m.error = _t("复制失败，请右键「打开官方登录页」复制链接"); renderMain(); }
  };

  let stepNo = 1;
  const steps = [];

  if (needsNetwork) {
    const netReport = m.networkResult?.report;
    const netLabels = { region: _t("支持地区"), connectivity: _t("官方连通性"), networkType: _t("IP 类型") };
    steps.push(h("section", { class: `rt-auth-step${networkPassed ? " is-done" : " is-active"}` },
      h("div", { class: "rt-auth-step-head" },
        h("span", { class: "rt-auth-num" }, networkPassed ? piMark("check") : String(stepNo)),
        h("h3", {}, _t("网络与地区检查")),
        badge(networkPassed ? _t("已通过") : _t("必检项"), networkPassed ? "ok" : "warn")),
      h("div", { class: "rt-auth-row" },
        h("input", {
          type: "password", autocomplete: "off", placeholder: _t("ipapi.is API Key（已保存可留空）"),
          "aria-label": "ipapi.is API Key", "data-key": "rt-auth-net-key",
          value: m.networkKey, disabled: !!m.busy,
          oninput: (ev) => { m.networkKey = ev.target.value; },
        }),
        h("button", { type: "button", class: `btn${networkPassed ? "" : " primary"}`, disabled: !!m.busy, onclick: runNetworkCheck },
          m.busy === "network" ? _t("检查中…") : networkPassed ? _t("重新检查") : _t("检查网络"))),
      netReport ? h("dl", { class: "kv rt-auth-kv" },
        h("dt", {}, _t("出口国家")), h("dd", {}, netReport.exit?.countryCode || _t("未确认")),
        ...Object.entries(netLabels).flatMap(([k, lbl]) => {
          const st2 = netReport.checks?.[k]?.status;
          return [h("dt", {}, lbl), h("dd", { class: st2 === "passed" ? "rt-auth-ok" : "warn-text" }, st2 === "passed" ? (k === "networkType" ? _t("非机房") : _t("通过")) : st2 === "failed" ? _t("未通过") : _t("无法确认"))];
        })) : h("p", { class: "muted small" }, _t("核对出口地区与非机房类型后再安装组件或发起官方登录。"))));
    stepNo++;
  }

  if (cap.managedInstall) {
    steps.push(h("section", { class: `rt-auth-step${installed ? " is-done" : networkPassed ? " is-active" : " is-locked"}` },
      h("div", { class: "rt-auth-step-head" },
        h("span", { class: "rt-auth-num" }, installed ? piMark("check") : String(stepNo)),
        h("h3", {}, _t("安装 {v1} 组件", { v1: RT_SHORT[kind] })),
        badge(installed ? _t("已安装") : _t("待安装"), installed ? "ok" : "warn")),
      installed
        ? h("p", { class: "muted small" }, _t("组件已安装到实例私有目录并通过校验，不会影响宿主机全局配置。"))
        : [
            h("p", { class: "muted small" }, _t("自动下载并校验哈希后安装到实例隔离目录，装完即可启用，无需重启服务。")),
            h("div", { class: "rt-auth-actions" },
              h("button", { type: "button", class: "btn primary", disabled: !!m.busy || !networkPassed, onclick: runInstall },
                m.busy === "install" ? _t("正在安装组件…") : _t("安装 {v1} 组件", { v1: RT_SHORT[kind] }))),
          ]));
    stepNo++;
  }

  // 登录步骤
  const loginReady = networkPassed && installed;
  const needsCode = flow && (flow.mode === "code-paste" || flow.mode === "hybrid");
  steps.push(h("section", { class: `rt-auth-step${succeeded ? " is-done" : loginReady ? " is-active" : " is-locked"}` },
    h("div", { class: "rt-auth-step-head" },
      h("span", { class: "rt-auth-num" }, succeeded ? piMark("check") : String(stepNo)),
      h("h3", {}, kind === "pi" ? _t("配置 API Key") : cap.loginMode === "terminal" ? _t("终端登录（状态检测）") : _t("网页官方登录")),
      badge(succeeded ? _t("已连接") : flowRunning ? _t("进行中") : _t("待完成"), succeeded ? "ok" : flowRunning ? "accent" : "warn")),
    succeeded
      ? h("div", { class: "rt-auth-success" },
          h("strong", {}, piMark("check", _t("{v1} 已连接就绪", { v1: RT_KIND[kind] }))),
          h("p", { class: "small" }, [flow.identitySummary, flow.modelCount ? _t("检测到 {modelCount} 个可用模型", { modelCount: flow.modelCount }) : ""].filter(Boolean).join(" · ") || _t("账号验证已通过，可以立即新建会话。")))
      : kind === "pi"
        ? h("form", { class: "rt-auth-form", onsubmit: submitPiKey },
            h("p", { class: "muted small" }, meta.hint),
            h("div", { class: "rt-auth-row" },
              h("select", { "aria-label": _t("模型服务商"), value: m.apiProvider, disabled: !!m.busy, onchange: (ev) => { m.apiProvider = ev.target.value; } },
                h("option", { value: "deepseek", selected: m.apiProvider === "deepseek" }, "DeepSeek")),
              h("input", {
                type: "password", autocomplete: "off", placeholder: _t("输入你的 API Key"),
                "aria-label": "API Key", "data-key": "rt-auth-pi-key",
                value: m.apiKey, disabled: !!m.busy,
                oninput: (ev) => { m.apiKey = ev.target.value; const btn = document.querySelector("[data-key='rt-auth-pi-submit']"); if (btn) btn.disabled = !!m.busy || !m.apiKey.trim(); },
              }),
              h("button", { type: "submit", class: "btn primary", "data-key": "rt-auth-pi-submit", disabled: !!m.busy || !m.apiKey.trim() }, m.busy === "submit" ? _t("验证中…") : _t("验证并保存"))))
        : cap.loginMode === "terminal"
          ? [
              h("p", { class: "muted small" }, meta.hint),
              h("pre", { class: "rt-code small" }, h("code", {}, "qodercn login")),
              !cap.installed && !cap.managedInstall
                ? h("p", { class: "warn-text small" }, _t("当前机器尚未检测到 {v1} 可执行文件。", { v1: RT_KIND[kind] }))
                : null,
              h("div", { class: "rt-auth-actions" },
                h("button", { type: "button", class: "btn primary", disabled: !!m.busy, onclick: verifyNow }, m.busy === "verify" ? _t("检查中…") : _t("已登录？立即检查"))),
            ]
          : !flowRunning
          ? [
              h("p", { class: "muted small" }, meta.hint),
              !cap.installed && !cap.managedInstall
                ? h("p", { class: "warn-text small" }, _t("当前机器尚未检测到 {v1} 可执行文件。", { v1: RT_KIND[kind] }))
                : null,
              h("div", { class: "rt-auth-actions" },
                h("button", { type: "button", class: "btn primary", "data-key": "rt-auth-start", disabled: !!m.busy || !loginReady || (!cap.installed && !cap.managedInstall), onclick: startLogin },
                  m.busy === "start" ? _t("正在准备链接…") : _t("开始官方登录")),
                profile?.state === "needs-login" || profile?.lastAuthFailure
                  ? h("button", { type: "button", class: "btn", disabled: !!m.busy, onclick: verifyNow }, m.busy === "verify" ? _t("检查中…") : _t("已登录？立即检查"))
                  : null),
            ]
          : [
              h("div", { class: "rt-auth-live", role: "status" },
                h("span", { class: "rt-auth-pulse", "aria-hidden": "true" }),
                h("span", {}, flow.phase === "verifying" ? _t("授权已收到，正在验证账号与模型…") : flow.phase === "submitting" ? _t("正在提交授权回执…") : _t("等待你在浏览器完成官方授权…"))),
              h("p", { class: "muted small" }, _t(flow.message)),
              flow.authUrl ? h("div", { class: "rt-auth-actions" },
                h("a", { class: "btn primary", href: flow.authUrl, target: "_blank", rel: "noopener noreferrer" }, _t("打开官方登录页 ↗")),
                h("button", { type: "button", class: "btn", onclick: copyAuthUrl }, m.copied ? piMark("check", _t("已复制链接")) : _t("复制登录链接")),
                h("button", { type: "button", class: "btn", disabled: !!m.busy, onclick: cancelFlow }, _t("取消"))) : null,
              needsCode ? h("form", { class: "rt-auth-code-form", onsubmit: submitCode },
                h("label", { class: "small muted", for: "rt-auth-code-input" }, flow.mode === "code-paste" ? _t("授权完成后，粘贴授权码或回调网址：") : _t("若页面给出授权码请粘贴到这里（自动完成时无需填写）：")),
                h("div", { class: "rt-auth-row" },
                  h("input", {
                    id: "rt-auth-code-input", type: "text", autocomplete: "off", spellcheck: "false",
                    placeholder: meta.codePlaceholder || _t("粘贴授权码"), "data-key": "rt-auth-code",
                    value: m.code, disabled: !!m.busy || flow.phase === "verifying",
                    oninput: (ev) => { m.code = ev.target.value; const btn = document.querySelector("[data-key='rt-auth-code-submit']"); if (btn) btn.disabled = !!m.busy || !m.code.trim(); },
                  }),
                  h("button", { type: "submit", class: "btn primary", "data-key": "rt-auth-code-submit", disabled: !!m.busy || !m.code.trim() || flow.phase === "verifying" }, m.busy === "submit" ? _t("提交中…") : _t("提交")))) : null,
              h("div", { class: "rt-auth-fallback" },
                h("button", { type: "button", class: "btn-link small", disabled: !!m.busy, onclick: verifyNow }, m.busy === "verify" ? _t("检查中…") : _t("已完成浏览器授权？立即检查连接"))),
            ]));

  return h("div", {
    class: "rt-auth-overlay",
    role: "presentation",
    onclick: (ev) => { if (ev.target === ev.currentTarget) void rtCloseAuthModal(false); },
    onkeydown: (ev) => { if (ev.key === "Escape") void rtCloseAuthModal(false); },
  },
    h("div", { class: "rt-auth-dialog", role: "dialog", "aria-modal": "true", "aria-label": _t("连接 {v1}", { v1: RT_KIND[kind] }) },
      h("header", { class: "rt-auth-head" },
        h("div", { class: "rt-auth-title" },
          h("span", { class: `rt-glyph ${kind}`, "aria-hidden": "true" }, RT_GLYPH[kind]),
          h("div", {},
            h("h2", {}, _t("连接 {title}", { title: meta.title })),
            h("p", { class: "muted small" }, cap.isolatedCredentials ? _t("实例强隔离凭据 · 仅本机 127.0.0.1 可操作") : _t("网页托管官方授权 · 仅本机 127.0.0.1 可操作")))),
        h("button", { type: "button", class: "btn small rt-auth-close", "aria-label": _t("关闭"), onclick: () => void rtCloseAuthModal(false) }, "✕")),
      h("div", { class: "rt-auth-body" },
        m.error ? h("p", { class: "field-error", role: "alert" }, m.error) : null,
        steps),
      h("footer", { class: "rt-auth-foot" },
        succeeded
          ? h("button", { type: "button", class: "btn primary", onclick: () => void rtCloseAuthModal(false) }, _t("完成并返回"))
          : h("button", { type: "button", class: "btn", onclick: () => void rtCloseAuthModal(true) }, flowRunning ? _t("取消登录并关闭") : _t("关闭")))));
}

/* ------------------------------ 运行时配置（方向 A：清单收口 · 零 Tab） ------------------------------ */

function rtEnsureSettingsShape(s) {
  if (!s) return null;
  for (const k of RT_KINDS) (s.history ||= {})[k] ||= { enabled: false, roots: [] };
  return s;
}

function rtSettingsDraft() {
  const s = rtEnsureSettingsShape(ui.rt.settings);
  if (!s) return null;
  if (!ui.rt.settingsDraft) ui.rt.settingsDraft = JSON.parse(JSON.stringify(s));
  return rtEnsureSettingsShape(ui.rt.settingsDraft);
}

function rtSettingsBody(src) {
  const { codexAutoSelection: _auto, codexSelectionRevision: _rev, enabledModelsByRuntime: _m, defaultSessionByRuntime: _d, quotaLowPromptByRuntime: _q, presentationPolicyByRuntime: _pp, updatedAt: _u, ...rest } = src;
  return rest;
}

function rtSettingsDirty() {
  if (!ui.rt.settings || !ui.rt.settingsDraft) return false;
  return JSON.stringify(rtSettingsBody(ui.rt.settingsDraft)) !== JSON.stringify(rtSettingsBody(ui.rt.settings));
}

function rtTouchSettingsBar() {
  const dirty = rtSettingsDirty();
  document.querySelectorAll(".rt-savebar").forEach((el) => el.classList.toggle("dirty", dirty));
}

async function rtSaveSettingsDraft() {
  const d = rtSettingsDraft();
  if (!d || ui.rt.busy === "settings") return;
  ui.rt.busy = "settings";
  ui.rt.error = "";
  renderMain();
  try {
    ui.rt.settings = await api("/api/runtime-settings", { method: "PUT", body: JSON.stringify(rtSettingsBody(d)) });
    ui.rt.settingsDraft = null;
    if (typeof rtWriteCache === "function") rtWriteCache();
    announce(_t("设置已保存"));
  } catch (e) {
    ui.rt.error = _t("设置：{message}", { message: e.message });
  }
  ui.rt.busy = "";
  renderMain();
}

async function rtSaveGlobalPatch(patch, doneMsg) {
  const s = rtEnsureSettingsShape(ui.rt.settings);
  if (!s || ui.rt.busy) return;
  const next = { ...rtSettingsBody(s), ...patch };
  ui.rt.busy = "settings";
  ui.rt.error = "";
  renderMain();
  try {
    ui.rt.settings = await api("/api/runtime-settings", { method: "PUT", body: JSON.stringify(next) });
    if (ui.rt.settingsDraft) Object.assign(ui.rt.settingsDraft, patch);
    if (typeof rtWriteCache === "function") rtWriteCache();
    announce(doneMsg);
  } catch (e) {
    ui.rt.error = _t("设置：{message}", { message: e.message });
  }
  ui.rt.busy = "";
  renderMain();
}

function rtOpenSheet(sheet) {
  ui.rt.sheet = sheet;
  renderMain();
}

function rtCloseSheet() {
  if (!ui.rt.sheet) return;
  ui.rt.sheet = null;
  renderMain();
}

function rtIsAlertProfile(p, authCap) {
  if (!p) return false;
  if (p.lastAuthFailure) return true;
  if (p.state === "needs-login" || p.state === "not-installed" || p.state === "error" || p.state === "incompatible") return true;
  if (authCap?.managedInstall && !authCap.installed) return true;
  return false;
}

function rtRowQuotaInfo(kind, p, modelId) {
  const rl = p?.rateLimit;
  if (!rl || !rl.available || !Array.isArray(rl.windows) || !rl.windows.length) return null;
  const scoped = typeof rtQuotaForModel === "function" ? rtQuotaForModel(rl, kind, modelId) : rl;
  const w = scoped?.windows?.[0] || rl.windows[0];
  if (!w || w.usedPercent == null) return null;
  const used = typeof rtQuotaUsedPct === "function" ? rtQuotaUsedPct(w.usedPercent) : Math.max(0, Math.min(100, Math.floor(Number(w.usedPercent) + 1e-6)));
  if (used == null || !Number.isFinite(used)) return null;
  const remain = Math.max(0, 100 - used);
  const label = typeof rtQuotaShortLabel === "function" ? rtQuotaShortLabel(w.label) : (w.label || "");
  const tone = used >= 97 ? "bad" : used >= 80 ? "warn" : "";
  return { used, remain, label, tone };
}

function rtUsageQuickSummary() {
  const u = ui.rt.usageSummary;
  if (!u) return ui.rt.usageError ? _t("读取失败，点击查看") : _t("查看近 14 天各运行时与按日消耗明细");
  let total = 0;
  let topKind = "";
  let topVal = 0;
  const byKind = {};
  for (const d of (u.days || [])) {
    for (const k of RT_KINDS) {
      const item = d.byRuntime?.[k];
      if (!item) continue;
      const sum = (Number(item.input) || 0) + (Number(item.output) || 0);
      byKind[k] = (byKind[k] || 0) + sum;
      total += sum;
    }
  }
  for (const x of (u.unattributed || [])) {
    const sum = Number(x.total) || 0;
    byKind[x.runtimeKind] = (byKind[x.runtimeKind] || 0) + sum;
    total += sum;
  }
  for (const [k, v] of Object.entries(byKind)) {
    if (v > topVal) { topVal = v; topKind = k; }
  }
  if (!total) return _t("近 14 天暂无 token 消耗记录");
  const num = typeof rtNum === "function" ? rtNum(total) : String(total);
  return topKind ? _t("合计 {num} tokens · {v2} 占比最高", { num, v2: RT_SHORT[topKind] || RT_KIND[topKind] }) : _t("合计 {num} tokens", { num });
}

async function rtLoadHistoryNow() {
  ui.rt.history = { loading: true };
  renderMain();
  try {
    const d = await api("/api/session-directory?source=readonly&limit=200");
    ui.rt.history = { entries: d.entries || [], total: d.total || 0, notes: d.history || {} };
  } catch (e) {
    ui.rt.history = { error: e.message };
  }
  renderMain();
}

/**
 * 运行时配置面板（方向 A：清单收口 · 零 Tab）。
 * options.embedded 用在系统设置的「运行时配置」一行：不重复页头与「← 返回会话」。
 */
function renderRuntimes(options = {}) {
  const embedded = options.embedded === true;
  const a = ui.rt.access;
  if (a?.canEditSettings && !ui.rt.authCaps && !ui.rt.authCapsLoading) void rtLoadAuthCaps();
  if (ui.rt.pendingAuthKind && a?.canEditSettings) {
    const targetKind = ui.rt.pendingAuthKind;
    ui.rt.pendingAuthKind = null;
    queueMicrotask(() => rtOpenAuthModal(targetKind));
  }
  const profiles = ui.rt.profiles;
  const probingAll = ui.rt.busy === "probe-all";
  const probeAll = async () => {
    ui.rt.busy = "probe-all";
    ui.rt.error = "";
    renderMain();
    const results = await Promise.allSettled(RT_KINDS.map((k) => api(`/api/runtime-profiles/${k}/probe`, { method: "POST", body: "{}" })));
    const failed = results.map((r, i) => r.status === "rejected" ? `${RT_KIND[RT_KINDS[i]]}：${r.reason.message}` : null).filter(Boolean);
    if (failed.length) ui.rt.error = failed.join("；");
    await rtLoadProfiles().catch(() => {});
    announce(failed.length ? _t("部分运行时检查失败") : _t("全部运行时检查完成"));
    ui.rt.busy = "";
    renderMain();
  };

  const authCaps = ui.rt.authCaps;
  const byKind = new Map((profiles || []).map((p) => [p.runtimeKind, p]));
  const orderedKinds = [...RT_KINDS].sort((ka, kb) => {
    const aa = rtIsAlertProfile(byKind.get(ka), authCaps?.available ? authCaps.runtimes?.[ka] : null) ? 0 : 1;
    const ab = rtIsAlertProfile(byKind.get(kb), authCaps?.available ? authCaps.runtimes?.[kb] : null) ? 0 : 1;
    return aa - ab;
  });

  const readyCount = (profiles || []).filter((p) => p?.state === "executable" && !p?.lastAuthFailure).length;
  const alertKinds = orderedKinds.filter((k) => rtIsAlertProfile(byKind.get(k), authCaps?.available ? authCaps.runtimes?.[k] : null));
  const latestChecked = (profiles || []).map((p) => Date.parse(p?.checkedAt || "")).filter(Number.isFinite).sort((x, y) => y - x)[0];
  const checkedText = latestChecked ? _t("{v1}检查", { v1: rtAgo(new Date(latestChecked).toISOString()) }) : "";
  const alertSummary = alertKinds.length === 1
    ? `${RT_SHORT[alertKinds[0]] || RT_KIND[alertKinds[0]]} ${byKind.get(alertKinds[0])?.state === "not-installed" ? _t("未安装") : _t("待处理")}`
    : alertKinds.length > 1
      ? _t("{length} 个待处理", { length: alertKinds.length })
      : "";

  const probeAllBtn = a && a.control
    ? h("button", { type: "button", class: "btn small", disabled: !!ui.rt.busy, onclick: probeAll }, probingAll ? _t("检查中…") : _t("全部检查"))
    : null;

  const summaryBar = h("div", { class: "rt-summary-head" },
    h("div", { class: "rt-summary-main" },
      embedded ? null : h("h1", {}, _t("运行时", { _ctx: "plural" })),
      h("div", { class: "rt-summary-line" },
        h("strong", { class: "rt-summary-count" }, profiles ? _t("{readyCount} / {length} 就绪", { readyCount, length: RT_KINDS.length }) : _t("等待检查")),
        alertSummary ? [h("span", { class: "muted small" }, " · "), h("span", { class: "rt-summary-alert small" }, alertSummary)] : null,
        checkedText ? h("span", { class: "muted small" }, ` · ${checkedText}`) : null)),
    probeAllBtn);

  return h("div", { class: `rt-config${embedded ? " rt-config-embedded" : ""}` },
    embedded ? null : h("p", { class: "rt-config-back" }, h("a", { href: "#/rt" }, _t("← 返回会话"))),
    summaryBar,
    rtAccessNote(),
    ui.rt.error ? h("p", { class: "field-error", role: "alert" }, ui.rt.error) : null,
    h("section", { class: "rt-group", "aria-label": _t("运行时清单") },
      h("div", { class: "settings-group-label" }, _t("运行时（点进去调整模型、权限与目录）")),
      h("div", { class: "card settings-rows rt-profiles", id: "rt-sec-profiles" },
        orderedKinds.map((k) => rtProfileListRow(k, byKind.get(k) || null, a)))),
    h("div", { class: "card settings-rows" },
      h("a", { class: "settings-row settings-row-link", href: "#/settings/runtimes/background-models" },
        h("div", { class: "settings-row-text" },
          h("span", { class: "settings-row-title" }, _t("后台模型调用")),
          h("p", {}, _t("配置方案与场景分配"))),
        h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›"))),
    rtGlobalSettingsSection(a),
    rtToolsSection(a),
    rtConfigSheet(a),
    rtAuthModal());
}

function rtProfileDefaultPermission(kind, p) {
  const options = p?.permissionOptions?.length ? p.permissionOptions : (p?.permissions ? [p.permissions] : []);
  const saved = ui.rt.settings?.defaultSessionByRuntime?.[kind]?.permissionMode;
  const builtin = typeof rtDefaultPermission === "function" ? rtDefaultPermission(kind) : (p?.permissions?.id || options[0]?.id || "");
  const activeId = (saved && options.some((x) => x.id === saved)) ? saved : (options.some((x) => x.id === builtin) ? builtin : (options[0]?.id || builtin));
  const active = options.find((x) => x.id === activeId) || p?.permissions || { id: activeId, label: activeId || _t("默认"), detail: "" };
  return { options, activeId, active, saved: saved || "" };
}

function rtCodexSelectionSetting(canEdit) {
  const label = _t("自动选择模型与推理强度");
  const save = async enabled => {
    ui.rt.busy = "codex-auto-selection";
    ui.rt.error = "";
    renderMain();
    try {
      ui.rt.settings = await api("/api/runtime-profiles/codex/auto-selection", {
        method: "PUT", body: JSON.stringify({ enabled })
      });
      if (typeof rtWriteCache === "function") rtWriteCache();
      announce(enabled ? _t("已开启自动选模") : _t("已切换为仅推荐"));
    } catch (error) {
      ui.rt.error = error.message;
    } finally {
      ui.rt.busy = "";
      renderMain();
    }
  };
  return h("div", { class: "settings-row" },
    h("div", { class: "settings-row-text" }, h("span", { class: "settings-row-title" }, label),
      h("p", {}, _t("发送首条消息和确认开工时，仅向 Google Decision 2 发送预设的任务特征。开启后自动应用，关闭后仅推荐。开工后固定模型和推理强度。"))),
    h("input", { type: "checkbox", role: "switch", class: "settings-switch", "aria-label": label,
      "data-key": "rt-codex-auto-selection", checked: ui.rt.settings?.codexAutoSelection === true,
      disabled: !canEdit || !!ui.rt.busy, onchange: ev => save(ev.target.checked) }));
}

// 下拉框和模型列表共用同一份有效默认值，避免平台设置与运行时推荐混淆。
function rtProfileModelDefaults(kind, p) {
  if (!p) return null;
  const cur = ui.rt.settings?.defaultSessionByRuntime?.[kind];
  const sel = typeof rtSelectableModels === "function" ? rtSelectableModels(kind, p) : { models: p.models || [], defaultAllowed: true };
  let model = cur?.model ?? "";
  if (model && !sel.models.some((m) => m.id === model)) model = "";
  if (!model && !sel.defaultAllowed && sel.models.length) model = sel.models[0].id;
  const mo = typeof rtModelOption === "function" ? rtModelOption(p, model) : p.models?.find((m) => m.id === model);
  let effort = cur?.effort ?? "";
  if (effort && !(mo?.efforts || []).includes(effort)) effort = "";
  return { sel, model, mo, effort };
}

function rtProfileAuthMeta(kind, p, a) {
  const authCaps = ui.rt.authCaps;
  const authCap = authCaps?.available ? authCaps.runtimes?.[kind] : null;
  const canVisualAuth = !!(a && a.canEditSettings && authCap);
  const needsInstall = !!(authCap?.managedInstall && !authCap.installed);
  const needsLogin = !p || p.state === "needs-login" || p.state === "not-installed" || !!p.lastAuthFailure;
  const visualAuthLabel = needsInstall
    ? _t("启用并连接")
    : kind === "pi"
      ? (p?.state === "executable" ? _t("更换 Key") : _t("配置 API Key"))
      : authCap?.loginMode === "terminal"
        ? _t("登录指引")
        : (p?.state === "executable" && !p?.lastAuthFailure ? _t("重新登录") : _t("去登录"));
  const visualAuthPrimary = needsInstall || needsLogin;
  const friendlyReason = (() => {
    if (!p) return canVisualAuth ? _t("尚未检查 · 可在网页完成连接与授权") : _t("尚未检查");
    if (canVisualAuth && needsInstall && p.state === "not-installed") {
      return _t("尚未启用此运行时，点击「启用并连接」可在界面完成安装与登录。");
    }
    if (canVisualAuth && (p.state === "needs-login" || p.lastAuthFailure)) {
      if (authCap?.loginMode === "terminal") return _t("尚未登录或登录已过期，请在本机终端运行 qodercn login。");
      return kind === "pi" ? _t("尚未配置可用的模型 API Key。") : _t("登录已过期 · 点右侧在浏览器完成授权");
    }
    return p.stateReason ? _t(p.stateReason) : ""; // 服务端诊断说明：固定说明有英文词条，拼了原始报错的查不到、原样显示
  })();
  return { authCap, canVisualAuth, needsInstall, needsLogin, visualAuthLabel, visualAuthPrimary, friendlyReason };
}

function rtProfileListRow(kind, p, a) {
  const meta = rtProfileAuthMeta(kind, p, a);
  const isAlert = rtIsAlertProfile(p, meta.authCap);
  const isDisabled = typeof rtIsRuntimeDisabled === "function" && rtIsRuntimeDisabled(kind);
  const [st, sk] = p ? RT_PROFILE_STATE[p.state] || [p.state, ""] : [_t("未检查"), "warn"];
  const dotTone = !p ? "idle" : (sk === "ok" && !p.lastAuthFailure) ? "ok" : sk === "bad" ? "bad" : "warn";
  const defs = rtProfileModelDefaults(kind, p);
  const defaultModelName = defs?.mo?.label || (defs?.model ? defs.model : (p?.models?.find((m) => m.isDefault)?.label || ""));
  const quota = p && sk === "ok" && !p.lastAuthFailure ? rtRowQuotaInfo(kind, p, defs?.model || "") : null;
  const s = ui.rt.settings;
  const ownWs = s?.workspaceRootsByRuntime && s.workspaceRootsByRuntime[kind] != null;
  const wsNote = ownWs ? (s.workspaceRootsByRuntime[kind].length ? _t("自定义目录") : _t("禁止新建")) : "";

  const subText = isAlert
    ? meta.friendlyReason
    : !p
      ? _t("尚未检查 · 点击查看详情")
      : [defaultModelName, rtIdentitySummary(p.identity), wsNote].filter(Boolean).join(" · ") || (p.stateReason ? _t(p.stateReason) : "") || _t("已连接就绪");

  const openDetail = () => rtOpenSheet({ type: "runtime", kind });
  const probing = ui.rt.busy === `probe-${kind}` || ui.rt.busy === "probe-all";
  const quickProbe = async (ev) => {
    ev.stopPropagation();
    ui.rt.busy = `probe-${kind}`;
    ui.rt.error = "";
    renderMain();
    try {
      await api(`/api/runtime-profiles/${kind}/probe`, { method: "POST", body: JSON.stringify({ reloggedIn: true }) });
      await rtLoadProfiles();
      announce(_t("{v1} 检查完成", { v1: RT_KIND[kind] }));
    } catch (e) {
      ui.rt.error = `${RT_KIND[kind]}：${e.message}`;
    }
    ui.rt.busy = "";
    renderMain();
  };

  let rightCtrl = null;
  if (isAlert && meta.canVisualAuth) {
    rightCtrl = h("button", {
      type: "button",
      class: "btn small primary",
      "data-key": `rt-visual-auth-${kind}`,
      disabled: !!ui.rt.busy,
      onclick: (ev) => { ev.stopPropagation(); rtOpenAuthModal(kind); },
    }, meta.visualAuthLabel);
  } else if (isAlert && a?.control && p?.lastAuthFailure && !meta.canVisualAuth) {
    rightCtrl = h("button", {
      type: "button",
      class: "btn small primary",
      disabled: probing || !!ui.rt.busy,
      onclick: quickProbe,
    }, probing ? _t("检查中…") : _t("重新检查"));
  } else if (quota) {
    rightCtrl = h("div", { class: "rt-row-quota" },
      h("span", { class: `rt-row-quota-txt${quota.tone ? ` is-${quota.tone}` : ""}` }, _t("{label} 余 {remain}%", { label: quota.label, remain: quota.remain })),
      h("span", { class: `rt-row-meter${quota.tone ? ` is-${quota.tone}` : ""}`, role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(quota.used), "aria-label": _t("{label} 已用 {used}%", { label: quota.label, used: quota.used }) },
        typeof rtFill === "function" ? rtFill(quota.used) : h("span", { class: "rt-fill" })));
  }

  return h("div", {
    class: `settings-row rt-profile rt-profile-row${isAlert ? " is-alert" : ""}${isDisabled ? " is-disabled" : ""}`,
    role: "button",
    tabindex: "0",
    "aria-label": RT_KIND[kind],
    "data-rt-kind": kind,
    onclick: openDetail,
    onkeydown: (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openDetail(); } },
  },
    h("span", { class: `rt-glyph ${kind} rt-row-glyph`, "aria-hidden": "true" },
      RT_GLYPH[kind],
      h("i", { class: `rt-status-dot ${dotTone}`, "aria-hidden": "true" })),
    h("div", { class: "rt-row-main" },
      h("div", { class: "rt-row-top" },
        h("span", { class: "rt-row-name" }, RT_KIND[kind]),
        badge(st, sk),
        isDisabled ? badge(_t("已停用"), "") : null),
      h("div", { class: `rt-row-sub${isAlert ? " warn-text" : ""}` }, subText)),
    h("div", { class: "rt-row-right" },
      rightCtrl,
      h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›")));
}

function rtGlobalSettingsSection(a) {
  const s = rtEnsureSettingsShape(ui.rt.settings);
  if (!s) return null;
  const editable = !!(a && a.canEditSettings);
  const wsList = Array.isArray(s.workspaceRoots) ? s.workspaceRoots : [];
  const wsSummary = wsList.length === 0
    ? _t("未配置工作目录")
    : wsList.length === 1
      ? wsList[0]
      : _t("{v1} 等 {length} 个目录", { v1: wsList[0], length: wsList.length });
  const overrides = RT_KINDS
    .filter((k) => s.workspaceRootsByRuntime && s.workspaceRootsByRuntime[k] != null)
    .map((k) => s.workspaceRootsByRuntime[k].length ? _t("{v1} 自定义目录", { v1: RT_SHORT[k] }) : _t("{v1} 禁止新建", { v1: RT_SHORT[k] }));
  const wsDesc = overrides.length ? `${wsSummary} · ${overrides.join(_t("、"))}` : wsSummary;

  const wsRow = editable
    ? h("button", {
        type: "button",
        class: "settings-row settings-row-link",
        "data-key": "rt-open-global-ws",
        onclick: () => rtOpenSheet({ type: "global-ws" }),
      },
        h("div", { class: "settings-row-text" },
          h("span", { class: "settings-row-title" }, _t("允许新建会话的工作目录")),
          h("p", { class: "mono" }, wsDesc)),
        h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›"))
    : h("div", { class: "settings-row" },
        h("div", { class: "settings-row-text" },
          h("span", { class: "settings-row-title" }, _t("允许新建会话的工作目录")),
          h("p", { class: "mono" }, wsDesc)));

  const publicRow = editable
    ? h("div", { class: "settings-row" },
        h("div", { class: "settings-row-text" },
          h("span", { class: "settings-row-title" }, _t("对外入口允许操作")),
          h("p", {}, s.publicHistory ? _t("外网可查看外部会话；开启后可创建、续聊、停止与审批") : _t("开启后外网入口可创建、续聊、停止与审批"))),
        h("input", {
          type: "checkbox",
          role: "switch",
          class: "settings-switch",
          "aria-label": _t("对外入口允许操作"),
          "data-key": "rt-switch-public-control",
          checked: !!s.publicControl,
          disabled: !!ui.rt.busy,
          onchange: (ev) => {
            const next = ev.target.checked;
            ev.target.checked = !!s.publicControl;
            void rtSaveGlobalPatch({ publicControl: next }, next ? _t("已开启对外控制") : _t("已关闭对外控制"));
          },
        }))
    : h("div", { class: "settings-row" },
        h("div", { class: "settings-row-text" },
          h("span", { class: "settings-row-title" }, _t("对外入口权限")),
          h("p", {}, _t("查看{v1} · 控制{v2}", { v1: s.publicHistory ? _t("已开启") : _t("关闭"), v2: s.publicControl ? _t("已开启") : _t("关闭") }))));

  const maxRunControl = a && a.control
    ? rtMaxRunningPicker(s)
    : editable
      ? h("select", {
          class: "rt-inline-select",
          "aria-label": _t("共享账号同时调用上限"),
          disabled: !!ui.rt.busy,
          onchange: (ev) => void rtSaveGlobalPatch({ maxRunningPerProfile: Number(ev.target.value) }, _t("并发会话上限已改为 {value}", { value: ev.target.value })),
        }, [1, 2, 3, 4, 5, 6, 7, 8].map((n) => h("option", { value: String(n), selected: s.maxRunningPerProfile === n }, _t("{n} 个", { n }))))
      : h("span", { class: "muted small" }, _t("同时 {maxRunningPerProfile} 个", { maxRunningPerProfile: s.maxRunningPerProfile }));

  const maxRunRow = h("div", { class: "settings-row" },
    h("div", { class: "settings-row-text" },
      h("span", { class: "settings-row-title" }, _t("单账号并发会话上限")),
      h("p", {}, _t("避免同时跑太多会话撞上额度窗口"))),
    maxRunControl);

  return h("section", { class: "rt-group rt-settings", id: "rt-sec-settings", "aria-label": _t("全局设置") },
    h("div", { class: "settings-group-head" },
      h("div", { class: "settings-group-label" }, _t("全局设置")),
      !editable ? h("span", { class: "muted small" }, a && a.control ? _t("其余只读 · 本机可改") : _t("只读 · 本机可改")) : null),
    h("div", { class: "card settings-rows" }, wsRow, publicRow, maxRunRow));
}

function rtToolsSection(a) {
  const histDisabled = !!(a && !a.history);
  return h("section", { class: "rt-group", "aria-label": _t("记录与工具") },
    h("div", { class: "settings-group-label" }, _t("记录与工具")),
    h("div", { class: "card settings-rows" },
      h("button", {
        type: "button",
        class: "settings-row settings-row-link",
        "data-key": "rt-open-usage",
        onclick: () => rtOpenSheet({ type: "usage" }),
      },
        h("div", { class: "settings-row-text" },
          h("span", { class: "settings-row-title" }, _t("近 14 天用量汇总")),
          h("p", {}, rtUsageQuickSummary())),
        h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›")),
      h("button", {
        type: "button",
        class: "settings-row settings-row-link",
        "data-key": "rt-open-history",
        onclick: () => {
          rtOpenSheet({ type: "history" });
          if (!histDisabled && !ui.rt.history) void rtLoadHistoryNow();
        },
      },
        h("div", { class: "settings-row-text" },
          h("span", { class: "settings-row-title" }, _t("本机历史会话（只读）")),
          h("p", {}, histDisabled ? _t("当前入口没有开启历史查看") : _t("查看已授权目录里各运行时原有的本机记录"))),
        h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›"))));
}

/* ------------------------------ 统一详情与工具抽屉 ------------------------------ */

function rtConfigSheet(a) {
  const sheet = ui.rt.sheet;
  if (!sheet) return null;
  let title = "";
  let headExtra = null;
  let body = null;

  if (sheet.type === "runtime") {
    const kind = sheet.kind;
    const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === kind) || null;
    const isDisabled = typeof rtIsRuntimeDisabled === "function" && rtIsRuntimeDisabled(kind);
    title = RT_KIND[kind] || kind;
    const [st, sk] = p ? RT_PROFILE_STATE[p.state] || [p.state, ""] : [_t("未检查"), "warn"];
    headExtra = [
      h("span", { class: `rt-glyph ${kind}`, "aria-hidden": "true" }, RT_GLYPH[kind]),
      [badge(st, sk), isDisabled ? badge(_t("已停用"), "") : null],
    ];
    body = rtRuntimeDetailBody(kind, p, a);
  } else if (sheet.type === "global-ws") {
    title = _t("全局工作目录与对外权限");
    body = rtGlobalWsBody(a);
  } else if (sheet.type === "usage") {
    title = _t("近 14 天用量汇总");
    body = rtUsageSheetBody();
  } else if (sheet.type === "history") {
    title = _t("本机历史会话（只读）");
    const hist = ui.rt.history;
    if (!(a && !a.history)) {
      headExtra = h("button", {
        type: "button",
        class: "btn small",
        disabled: !!(hist && hist.loading),
        onclick: () => void rtLoadHistoryNow(),
      }, hist && hist.loading ? _t("读取中…") : _t("刷新"));
    }
    body = rtHistorySheetBody(a);
  } else {
    return null;
  }

  return h("div", {
    class: "rt-sheet-overlay",
    role: "presentation",
    onclick: (ev) => { if (ev.target === ev.currentTarget) rtCloseSheet(); },
    onkeydown: (ev) => { if (ev.key === "Escape") rtCloseSheet(); },
  },
    h("div", {
      class: "rt-sheet",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": title,
      "data-rt-sheet": sheet.type === "runtime" ? `runtime-${sheet.kind}` : sheet.type,
    },
      h("header", { class: "rt-sheet-head" },
        sheet.type === "runtime" ? headExtra[0] : null,
        h("h2", {}, title),
        sheet.type === "runtime" ? headExtra[1] : headExtra,
        h("button", { type: "button", class: "btn small rt-sheet-close", "aria-label": _t("关闭"), onclick: rtCloseSheet }, "✕")),
      h("div", { class: "rt-sheet-body" }, body)));
}

function rtRuntimeDetailBody(kind, p, a) {
  const probing = ui.rt.busy === `probe-${kind}` || ui.rt.busy === "probe-all";
  const permBusy = ui.rt.busy === `perm-${kind}`;
  const meta = rtProfileAuthMeta(kind, p, a);
  const [, sk] = p ? RT_PROFILE_STATE[p.state] || [p.state, ""] : [_t("未检查"), "warn"];
  const perm = p ? rtProfileDefaultPermission(kind, p) : null;
  const defs = rtProfileModelDefaults(kind, p);
  const canEditDefaults = !!(a && a.control && defs);
  const effortLabel = (e) => `${(typeof RT_EFFORT !== "undefined" && RT_EFFORT[e]) || e}（${e}）`;
  const channel = p
    ? (p.transport === "app-server-stdio" ? _t("Codex app-server（stdio，平台自管进程）")
      : p.transport === "pi-rpc" ? _t("Pi RPC（本地进程）")
      : p.transport === "acp-stdio" ? _t("Antigravity ACP（stdio，本地进程）")
      : _t("Claude Agent SDK（本地进程）"))
    : "";

  const probe = async (relogged) => {
    ui.rt.busy = `probe-${kind}`;
    ui.rt.error = "";
    renderMain();
    try {
      await api(`/api/runtime-profiles/${kind}/probe`, { method: "POST", body: JSON.stringify(relogged === true ? { reloggedIn: true } : {}) });
      await rtLoadProfiles();
      announce(_t("{v1} 检查完成", { v1: RT_KIND[kind] }));
    } catch (e) {
      ui.rt.error = `${RT_KIND[kind]}：${e.message}`;
    }
    ui.rt.busy = "";
    renderMain();
  };

  const refreshRl = async () => {
    ui.rt.busy = `rl-${kind}`;
    renderMain();
    try {
      await api(`/api/runtime-profiles/${kind}/rate-limits`, { method: "POST", body: "{}" });
      await rtLoadProfiles();
    } catch (e) {
      ui.rt.error = _t("{v1} 额度：{message}", { v1: RT_KIND[kind], message: e.message });
    }
    ui.rt.busy = "";
    renderMain();
  };

  const saveDefaults = async (patch, label) => {
    if (!p || !perm || !defs) return;
    const next = { model: defs.model, effort: defs.effort, permissionMode: perm.activeId, ...patch };
    if (patch.model !== undefined && patch.effort === undefined) {
      const mo = typeof rtModelOption === "function" ? rtModelOption(p, next.model) : p.models?.find((m) => m.id === next.model);
      if (!(mo?.efforts || []).includes(next.effort)) next.effort = "";
    }
    ui.rt.busy = `perm-${kind}`;
    ui.rt.error = "";
    renderMain();
    try {
      ui.rt.settings = await api(`/api/runtime-profiles/${kind}/session-defaults`, {
        method: "PUT",
        body: JSON.stringify({ defaults: next }),
      });
      if (ui.rt.settingsDraft) ui.rt.settingsDraft.defaultSessionByRuntime = ui.rt.settings.defaultSessionByRuntime;
      if (typeof rtWriteCache === "function") rtWriteCache();
      announce(`${RT_KIND[kind]} ${label}`);
    } catch (e) {
      ui.rt.error = _t("{v1} 默认配置：{message}", { v1: RT_KIND[kind], message: e.message });
    }
    ui.rt.busy = "";
    renderMain();
  };

  const savePerm = (nextMode) => saveDefaults({ permissionMode: nextMode }, _t("默认权限已改为 {v1}", { v1: perm.options.find((x) => x.id === nextMode)?.label ? _t(perm.options.find((x) => x.id === nextMode).label) : nextMode }));

  // 1. 账号与连接卡
  const accountCard = h("section", { class: "rt-detail-box" },
    h("div", { class: "rt-detail-box-head" },
      h("strong", {}, p?.identity ? rtIdentitySummary(p.identity) : _t("账号未知")),
      p?.checkedAt ? h("span", { class: "muted small", title: rtTime(p.checkedAt) }, _t("{v1}检查", { v1: rtAgo(p.checkedAt) })) : null),
    (!p || sk !== "ok" || p.lastAuthFailure) ? h("p", { class: `small ${sk === "ok" ? "muted" : "warn-text"} rt-detail-note` }, meta.friendlyReason) : null,
    p ? rtQuotaWarning(p) : null,
    h("div", { class: "rt-detail-actions" },
      meta.canVisualAuth ? h("button", {
        type: "button",
        class: `btn small${meta.visualAuthPrimary ? " primary" : ""}`,
        "data-key": `rt-visual-auth-${kind}`,
        disabled: !!ui.rt.busy,
        onclick: () => rtOpenAuthModal(kind),
      }, meta.visualAuthLabel) : null,
      a && a.control ? h("button", {
        type: "button",
        class: "btn small",
        disabled: probing || !!ui.rt.busy,
        onclick: () => probe(false),
      }, probing ? _t("检查中…") : _t("检查连接")) : null,
      a && a.control && p?.lastAuthFailure && !meta.canVisualAuth ? h("button", {
        type: "button",
        class: "btn small primary",
        disabled: probing || !!ui.rt.busy,
        onclick: () => probe(true),
      }, _t("已重新登录，重新检查")) : null));

  // 2. 账户额度卡
  const quotaCard = p ? h("section", { class: "rt-detail-box rt-rl" },
    h("div", { class: "rt-sec-head" },
      h("h3", {}, _t("账户额度")),
      a && a.control && p.identity ? h("button", {
        type: "button",
        class: "btn-link small",
        disabled: ui.rt.busy === `rl-${kind}`,
        onclick: refreshRl,
      }, ui.rt.busy === `rl-${kind}` ? _t("读取中…") : _t("刷新")) : null),
    rtQuotaContent(kind, p.rateLimit),
    kind !== "pi" ? rtQuotaLowSetting(kind, a) : null) : null;

  // 2b. 升级自检（Codex 跟随桌面版悄悄升级，升级后平台自动冒烟；这里留痕并可手动重跑）
  const upgradeCard = p && kind === "codex" ? rtUpgradeCheckCard(kind, a) : null;

  // 3. 新建会话默认配置
  const defaultsSection = p ? h("section", { class: "rt-detail-sec" },
    h("div", { class: "settings-group-label rt-sheet-group-label" }, _t("默认会话配置")),
    h("div", { class: "card settings-rows" },
      kind === "codex" ? rtCodexSelectionSetting(canEditDefaults) : null,
      p.models.length ? h("div", { class: "settings-row" },
        h("div", { class: "settings-row-text" }, h("span", { class: "settings-row-title" }, _t("默认模型"))),
        canEditDefaults
          ? h("select", {
              class: "rt-default-perm-select",
              "aria-label": _t("{v1} 默认模型", { v1: RT_KIND[kind] }),
              "data-key": `rt-default-model-${kind}`,
              disabled: permBusy || !!ui.rt.busy,
              onchange: (ev) => saveDefaults({ model: ev.target.value }, _t("默认模型已保存")),
            },
              defs.sel.defaultAllowed ? h("option", { value: "", selected: !defs.model }, _t("运行时默认模型")) : null,
              defs.sel.models.map((m) => h("option", { value: m.id, selected: m.id === defs.model }, m.label)))
          : h("span", { class: "muted small" }, defs?.model ? (defs.mo?.label || defs.model) : _t("运行时默认模型"))) : null,
      p.models.length ? h("div", { class: "settings-row" },
        h("div", { class: "settings-row-text" }, h("span", { class: "settings-row-title" }, _t("默认推理强度"))),
        canEditDefaults && (defs.mo?.efforts || []).length
          ? h("select", {
              class: "rt-default-perm-select",
              "aria-label": _t("{v1} 默认推理强度", { v1: RT_KIND[kind] }),
              "data-key": `rt-default-effort-${kind}`,
              disabled: permBusy || !!ui.rt.busy,
              onchange: (ev) => saveDefaults({ effort: ev.target.value }, _t("默认推理强度已保存")),
            },
              h("option", { value: "", selected: !defs.effort }, typeof rtDefaultEffortLabel === "function" ? rtDefaultEffortLabel(defs.mo) : _t("runtime 默认")),
              defs.mo.efforts.map((e) => h("option", { value: e, selected: e === defs.effort }, effortLabel(e))))
          : h("span", { class: "muted small" }, defs?.effort ? effortLabel(defs.effort) : (defs?.mo?.efforts || []).length ? rtDefaultEffortLabel(defs.mo) : _t("未报告可选强度"))) : null,
      h("div", { class: "settings-row" },
        h("div", { class: "settings-row-text" },
          h("span", { class: "settings-row-title" }, _t("默认权限")),
          perm.active.detail ? h("p", { class: perm.activeId === "full-access" || perm.activeId === "bypassPermissions" ? "warn-text" : "" }, _t(perm.active.detail)) : null),
        a && a.control && perm.options.length > 1
          ? h("select", {
              class: "rt-default-perm-select",
              "aria-label": _t("{v1} 默认权限", { v1: RT_KIND[kind] }),
              "data-key": `rt-default-perm-${kind}`,
              disabled: permBusy || !!ui.rt.busy,
              onchange: (ev) => savePerm(ev.target.value),
            }, perm.options.map((opt) => h("option", { value: opt.id, selected: opt.id === perm.activeId }, _t(opt.label))))
          : h("span", { class: "muted small", title: _t(perm.active.detail || "") }, _t(perm.active.label))),
      rtPresentationPolicyRow(kind, a),
      h("div", { class: "settings-row rt-model-row" },
        p.models.length ? rtModelAllowlist(kind, p, a) : h("div", { class: "settings-row-text" }, h("span", { class: "settings-row-title" }, _t("可选模型")), h("p", {}, _t("未读取到"))))),
    h("p", { class: "settings-note" }, _t("新建会话优先沿用你上次的选择；没有记录时才用这里的默认。"))) : null;

  // 4. 目录与本机历史授权（原「设置与授权」里该运行时的独立配置，收口到这里，默认折叠）
  const authFold = rtPerRuntimeAuthFold(kind, a);

  // 5. 诊断信息（默认折叠）
  const diagFold = p ? h("details", { class: "rt-fold" },
    h("summary", {},
      h("span", {}, _t("诊断信息")),
      h("span", { class: "rt-fold-meta" }, _t("{v1} · 位置与能力", { v1: p.binaryVersion || _t("未知版本") }))),
    h("div", { class: "rt-fold-body" },
      h("dl", { class: "kv rt-facts" },
        h("dt", {}, _t("版本")), h("dd", { class: "small" }, `${p.binaryVersion || _t("未知")}${p.sdkVersion ? ` · SDK ${p.sdkVersion}` : ""}`),
        h("dt", {}, _t("位置")), h("dd", { class: "mono small" }, p.binaryPath || "—"),
        h("dt", {}, _t("通道")), h("dd", { class: "small" }, channel),
        h("dt", {}, _t("身份")), h("dd", { class: "small" }, p.identity ? _t("{authMode} · {v2} · 来源 {source}", { authMode: p.identity.authMode, v2: p.identity.derivation === "stable-account-id" ? _t("稳定账号 ID") : _t("持久身份分区（无稳定账号 ID）"), source: p.identity.source }) : _t("未知")),
        h("dt", {}, _t("检查于")), h("dd", { class: "small" }, rtTime(p.checkedAt))),
      h("table", { class: "rt-table rt-cap-table" },
        h("tbody", {}, Object.entries(p.capabilities || {}).map(([k, c2]) => h("tr", {},
          h("td", { class: "rt-cap-name" }, RT_CAP[k] || k),
          h("td", { class: "rt-cap-status" }, badge({ supported: _t("支持"), unsupported: _t("不支持"), unknown: _t("未知") }[c2.status] || c2.status, c2.status === "supported" ? "ok" : c2.status === "unsupported" ? "bad" : "warn")),
          h("td", { class: "rt-cap-reason small muted" }, c2.reason))))),
      p.configSummary?.length ? h("ul", { class: "small rt-diag-list" }, p.configSummary.map((l) => h("li", {}, l))) : null)) : null;

  return [accountCard, quotaCard, upgradeCard, defaultsSection, authFold, diagFold];
}

const RT_UPGRADE_STEP = { pass: [_t("通过"), "ok"], fail: [_t("未通过"), "bad"], inconclusive: [_t("没能完成"), "warn"], skipped: [_t("未执行"), ""] };
let rtUpgradePolling = false;

/** 轮询自检进度：服务端有 profiles 事件，这里再兜一层，最多等 4 分钟（含一次 5 分钟后的自动重试之前的部分） */
async function rtPollUpgradeCheck(kind) {
  if (rtUpgradePolling) return;
  rtUpgradePolling = true;
  try {
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      await rtLoadProfiles();
      renderMain();
      if (ui.rt.upgradeChecks?.[kind]?.state !== "checking") break;
    }
  } finally { rtUpgradePolling = false; }
}

function rtUpgradeCheckCard(kind, a) {
  const rec = ui.rt.upgradeChecks?.[kind] || null;
  const running = rec?.state === "checking";
  const busy = ui.rt.busy === `upgrade-check-${kind}`;
  const start = async () => {
    ui.rt.busy = `upgrade-check-${kind}`;
    ui.rt.error = "";
    renderMain();
    try {
      const r = await api(`/api/runtime-profiles/${kind}/upgrade-check`, { method: "POST", body: "{}" });
      ui.rt.upgradeChecks = { ...(ui.rt.upgradeChecks || {}), ...(r.check ? { [kind]: r.check } : {}) };
      void rtPollUpgradeCheck(kind);
    } catch (e) {
      ui.rt.error = _t("{v1} 升级自检：{message}", { v1: RT_KIND[kind], message: e.message });
    }
    ui.rt.busy = "";
    renderMain();
  };
  const [vText, vKind] = !rec ? [_t("尚未自检"), ""]
    : rec.state === "checking" ? [rec.attempt > 1 ? _t("重试自检中") : _t("自检中"), ""]
    : rec.state === "waiting-retry" ? [_t("稍后自动重试"), "warn"]
    : rec.verdict === "passed" ? [_t("自检通过"), "ok"]
    : rec.verdict === "incompatible" ? [_t("自检未通过"), "bad"]
    : [_t("没能完成自检"), "warn"];
  const versionText = rec?.from && rec?.to && rec.from !== rec.to ? `${rec.from} → ${rec.to}` : (rec?.to || "");
  return h("section", { class: "rt-detail-box", "data-key": `rt-upgrade-check-${kind}` },
    h("div", { class: "rt-sec-head" },
      h("h3", {}, _t("升级自检")),
      badge(vText, vKind)),
    !rec ? h("p", { class: "small muted rt-detail-note" }, _t("Codex 跟随桌面版升级；版本变化后平台会自动跑一遍最小链路（流式、工具与审批、中断、续接）。也可以现在手动跑一次。")) : [
      h("p", { class: "small muted rt-detail-note" },
        `${versionText ? `${versionText} · ` : ""}${rec.finishedAt ? _t("{v1}完成", { v1: rtAgo(rec.finishedAt) }) : _t("{v1}开始", { v1: rtAgo(rec.startedAt) })}${rec.manual ? _t(" · 手动") : ""}`),
      rec.reason && rec.state !== "checking" ? h("p", { class: `small rt-detail-note${rec.verdict === "incompatible" ? " warn-text" : " muted"}` }, _t(rec.reason)) : null,
      rec.state === "waiting-retry" && rec.nextRetryAt ? h("p", { class: "small muted rt-detail-note" }, _t("将在 {v1} 自动再试一次", { v1: rtTime(rec.nextRetryAt) })) : null,
      (rec.steps || []).length ? h("table", { class: "rt-table rt-cap-table" },
        h("tbody", {}, rec.steps.map((st) => {
          const [text, kindName] = RT_UPGRADE_STEP[st.status] || [st.status, ""];
          return h("tr", {},
            h("td", { class: "rt-cap-name" }, _t(st.label)),
            h("td", { class: "rt-cap-status" }, badge(text, kindName)),
            h("td", { class: "rt-cap-reason small muted" }, _t(st.detail || "")));
        }))) : null],
    a && a.control ? h("div", { class: "rt-detail-actions" },
      h("button", {
        type: "button", class: "btn small", "data-key": `rt-upgrade-check-run-${kind}`,
        disabled: busy || running || !!ui.rt.busy,
        onclick: start,
      }, busy || running ? _t("自检中…") : _t("立即自检"))) : null);
}

function rtPerRuntimeAuthFold(kind, a) {
  const s = rtEnsureSettingsShape(ui.rt.settings);
  if (!s) return null;
  const editable = !!(a && a.canEditSettings);
  const src = editable ? rtSettingsDraft() : s;
  const own = !!(src.workspaceRootsByRuntime && src.workspaceRootsByRuntime[kind] != null);
  const histOn = !!src.history[kind]?.enabled;
  const wsSummary = own ? (src.workspaceRootsByRuntime[kind].length ? _t("自定义目录") : _t("禁止新建")) : _t("继承全局");
  const metaText = `${wsSummary} · ${histOn ? _t("历史已开启") : _t("历史未开启")}`;
  const lines = (arr) => (arr || []).join("\n");
  const parse = (v) => v.split("\n").map((x) => x.trim()).filter(Boolean);
  const paths = (arr) => arr && arr.length ? h("span", { class: "mono small" }, arr.join(_t("、"))) : h("span", { class: "muted small" }, _t("无"));

  if (!editable) {
    return h("details", { class: "rt-fold" },
      h("summary", {}, h("span", {}, _t("目录与本机历史授权")), h("span", { class: "rt-fold-meta" }, metaText)),
      h("div", { class: "rt-fold-body" },
        h("dl", { class: "kv rt-facts" },
          h("dt", {}, _t("工作目录")), h("dd", {}, own ? (src.workspaceRootsByRuntime[kind].length ? paths(src.workspaceRootsByRuntime[kind]) : h("span", { class: "warn-text small" }, _t("禁止新建"))) : h("span", { class: "muted small" }, _t("继承全局"))),
          h("dt", {}, _t("历史授权")), h("dd", {}, histOn ? paths(src.history[kind].roots) : h("span", { class: "muted small" }, _t("关闭"))),
          kind === "codex" && histOn && (src.history[kind].originators || []).length ? [h("dt", {}, _t("创建方")), h("dd", { class: "small" }, src.history[kind].originators.join(_t("、")))] : null)));
  }

  const area = (key, value, oninput, extra = {}) => h("textarea", {
    rows: String(Math.min(4, Math.max(2, (value || []).length + 1))),
    "data-key": key,
    value: lines(value),
    oninput: (ev) => { oninput(parse(ev.target.value)); rtTouchSettingsBar(); },
    ...extra,
  });

  const foldOpen = !!(ui.rt.authFoldOpen && ui.rt.authFoldOpen[kind]);
  return h("details", {
    class: "rt-fold",
    open: foldOpen || own || histOn,
    ontoggle: (ev) => { (ui.rt.authFoldOpen ||= {})[kind] = ev.currentTarget.open; },
  },
    h("summary", {}, h("span", {}, _t("目录与本机历史授权")), h("span", { class: "rt-fold-meta" }, metaText)),
    h("div", { class: "rt-fold-body rt-settings" },
      h("label", { class: "rt-check" },
        h("input", {
          type: "checkbox",
          checked: own,
          onchange: (ev) => {
            if (!src.workspaceRootsByRuntime) src.workspaceRootsByRuntime = {};
            src.workspaceRootsByRuntime[kind] = ev.target.checked ? [] : null;
            (ui.rt.authFoldOpen ||= {})[kind] = true;
            renderMain();
          },
        }),
        _t(" 单独配置工作目录（空 = 禁止新建）")),
      own
        ? area(`rt-set-ws-${kind}`, src.workspaceRootsByRuntime[kind], (v) => { src.workspaceRootsByRuntime[kind] = v; }, { placeholder: _t("每行一个绝对路径；留空 = 禁止新建"), "aria-label": _t("{v1} 工作目录", { v1: RT_KIND[kind] }) })
        : h("p", { class: "muted small rt-inherit" }, _t("默认继承全局工作目录根")),
      h("label", { class: "rt-check", title: RT_HIST_NOTE[kind] },
        h("input", {
          type: "checkbox",
          checked: histOn,
          onchange: (ev) => {
            src.history[kind].enabled = ev.target.checked;
            (ui.rt.authFoldOpen ||= {})[kind] = true;
            renderMain();
          },
        }),
        _t(" 允许只读这些目录里的历史会话")),
      histOn ? [
        area(`rt-set-h-${kind}`, src.history[kind].roots, (v) => { src.history[kind].roots = v; }, { placeholder: _t("/Users/…/项目目录"), "aria-label": _t("{v1} 历史授权目录", { v1: RT_KIND[kind] }) }),
        kind === "codex" ? area("rt-set-orig-codex", src.history[kind].originators || [], (v) => { src.history[kind].originators = v; }, { placeholder: _t("只读这些创建方，如 Codex Desktop（留空 = 不限）"), "aria-label": _t("Codex 历史创建方") }) : null,
        h("p", { class: "muted small" }, RT_HIST_NOTE[kind]),
      ] : null,
      rtSettingsSaveBar()));
}

function rtGlobalWsBody(a) {
  const editable = !!(a && a.canEditSettings);
  const d = editable ? rtSettingsDraft() : rtEnsureSettingsShape(ui.rt.settings);
  if (!d) return h("p", { class: "muted small" }, _t("设置尚未加载。"));
  const lines = (arr) => (arr || []).join("\n");
  const parse = (v) => v.split("\n").map((x) => x.trim()).filter(Boolean);
  return h("div", { class: "rt-settings rt-sheet-form" },
    h("label", { class: "rt-field" },
      _t("允许新建会话的工作目录根（每行一个绝对路径）"),
      h("textarea", {
        rows: String(Math.min(6, Math.max(3, (d.workspaceRoots || []).length + 1))),
        "data-key": "rt-set-ws",
        value: lines(d.workspaceRoots),
        disabled: !editable,
        oninput: (ev) => { d.workspaceRoots = parse(ev.target.value); rtTouchSettingsBar(); },
      })),
    h("div", { class: "rt-detail-box" },
      h("label", { class: "rt-check" },
        h("input", {
          type: "checkbox",
          checked: !!d.publicHistory,
          disabled: !editable,
          onchange: (ev) => { d.publicHistory = ev.target.checked; rtTouchSettingsBar(); },
        }),
        _t(" 对外入口可查看外部会话")),
      h("label", { class: "rt-check" },
        h("input", {
          type: "checkbox",
          checked: !!d.publicControl,
          disabled: !editable,
          onchange: (ev) => { d.publicControl = ev.target.checked; rtTouchSettingsBar(); },
        }),
        _t(" 对外入口可创建、续聊、停止与审批")),
      h("p", { class: "muted small rt-detail-note" }, _t("对外开启前确认：对外登录使用服务端会话（可过期、可单独吊销），且所有可达入口都经过登录或 Cloudflare Access。"))),
    editable ? rtSettingsSaveBar() : null);
}

function rtSettingsSaveBar() {
  return h("div", { class: `rt-savebar rt-sheet-savebar${rtSettingsDirty() ? " dirty" : ""}` },
    h("span", { class: "small" }, _t("设置有未保存的修改")),
    h("button", { type: "button", class: "btn primary small", disabled: ui.rt.busy === "settings", onclick: rtSaveSettingsDraft }, ui.rt.busy === "settings" ? _t("保存中…") : _t("保存设置")),
    h("button", { type: "button", class: "btn small", onclick: () => { ui.rt.settingsDraft = null; renderMain(); } }, _t("放弃修改")));
}

/**
 * 回复里主动画图（平台表达规范）：开着时，这个运行时的新会话会被告知「流程、架构、时序这类内容可以直接画 Mermaid 图」。
 * 关掉只影响给模型的指引：已启用的会话下一轮起不再带，消息里已有的图照常显示。会话首轮决定，打开后老会话不追补。
 */
function rtPresentationPolicyRow(kind, a) {
  const on = !ui.rt.settings?.presentationPolicyByRuntime?.[kind]?.off;
  const busy = ui.rt.busy === `presentation-${kind}`;
  const save = async (enabled) => {
    ui.rt.busy = `presentation-${kind}`; ui.rt.error = ""; renderMain();
    try {
      ui.rt.settings = await api(`/api/runtime-profiles/${kind}/presentation-policy`, { method: "PUT", body: JSON.stringify({ off: !enabled }) });
      if (ui.rt.settingsDraft) ui.rt.settingsDraft.presentationPolicyByRuntime = ui.rt.settings.presentationPolicyByRuntime;
      if (typeof rtWriteCache === "function") rtWriteCache();
      announce(`${RT_KIND[kind]} ${enabled ? _t("主动画图已开启，新会话生效") : _t("主动画图已关闭")}`);
    } catch (e) { ui.rt.error = _t("{v1} 主动画图：{message}", { v1: RT_KIND[kind], message: e.message }); }
    ui.rt.busy = ""; renderMain();
  };
  return h("div", { class: "settings-row", "data-key": `rt-presentation-${kind}` },
    h("div", { class: "settings-row-text" },
      h("span", { class: "settings-row-title" }, _t("回复里主动画图")),
      h("p", {}, _t("流程、架构、时序、状态这类内容，让模型直接画成图。新会话生效。"))),
    h("input", {
      type: "checkbox", role: "switch", class: "settings-switch", "aria-label": _t("{v1} 回复里主动画图", { v1: RT_KIND[kind] }),
      "data-key": `rt-presentation-on-${kind}`, checked: on, disabled: busy || !(a && a.control),
      onchange: (ev) => save(ev.target.checked),
    }));
}

/** 额度余量 <3% 时发送前的提醒开关：关了就不再弹；「本周期内不再提醒」生效中时给出恢复入口。 */
function rtQuotaLowSetting(kind, a) {
  const pref = ui.rt.settings?.quotaLowPromptByRuntime?.[kind];
  const snoozed = Date.parse(pref?.snoozeUntil || "") > Date.now() && !pref?.off;
  const busy = ui.rt.busy === `quota-low-${kind}`;
  const save = async (body, done) => {
    ui.rt.busy = `quota-low-${kind}`; ui.rt.error = ""; renderMain();
    try {
      ui.rt.settings = await api(`/api/runtime-profiles/${kind}/quota-low-prompt`, { method: "PUT", body: JSON.stringify(body) });
      if (ui.rt.settingsDraft) ui.rt.settingsDraft.quotaLowPromptByRuntime = ui.rt.settings.quotaLowPromptByRuntime;
      if (typeof rtWriteCache === "function") rtWriteCache();
      announce(`${RT_KIND[kind]} ${done}`);
    } catch (e) { ui.rt.error = _t("{v1} 额度提醒：{message}", { v1: RT_KIND[kind], message: e.message }); }
    ui.rt.busy = ""; renderMain();
  };
  return h("div", { class: "rt-quota-low-setting small", "data-key": `rt-quota-low-${kind}` },
    h("label", { class: "rt-check" },
      h("input", { type: "checkbox", "data-key": `rt-quota-low-on-${kind}`, checked: !pref?.off, disabled: busy || !(a && a.control), onchange: (ev) => save(ev.target.checked ? { off: false } : { off: true }, ev.target.checked ? _t("额度不足提醒已开启") : _t("额度不足提醒已关闭")) }),
      _t(" 余量低于 3% 时，发送前提醒并可预约到下个周期")),
    snoozed ? h("p", { class: "muted small" }, _t("本周期内已暂不提醒，{v1} 额度重置后恢复。", { v1: rtScheduleLabel(pref.snoozeUntil) }),
      a && a.control ? h("button", { type: "button", class: "btn-link small", disabled: busy, onclick: () => save({ snoozeUntil: null }, _t("已恢复额度不足提醒")) }, _t(" 立即恢复")) : null) : null);
}

/**
 * 新建会话可选的模型：平时只显示摘要（可选几个、默认是哪个），点"编辑"才展开勾选列表。
 * 跟着控制权限走：对外入口开了控制也能改（只在 runtime 报告的模型里收窄或放开）。
 */
function rtModelAllowlist(kind, p, a) {
  const saved = ui.rt.settings?.enabledModelsByRuntime?.[kind];
  const drafts = ui.rt.modelDrafts || (ui.rt.modelDrafts = {});
  const editing = ui.rt.modelEditing || (ui.rt.modelEditing = {});
  const allIds = p.models.map((m) => m.id);
  const savedIds = saved ? saved.filter((id) => allIds.includes(id)) : allIds;
  const current = drafts[kind] || savedIds;
  const editable = !!(a && a.control);
  const busy = ui.rt.busy === `models-${kind}`;
  const def = rtProfileModelDefaults(kind, p)?.mo;
  const isDefault = (m) => m.id === def?.id;
  const modelTags = (m) => [
    isDefault(m) ? h("span", { class: "rt-chip-tag" }, _t("默认")) : null,
    kind === "codex" && m.isDefault ? h("span", { class: "rt-chip-tag" }, _t("运行时推荐")) : null,
  ];
  const close = () => { delete drafts[kind]; editing[kind] = false; renderMain(); };
  const save = async (value) => {
    ui.rt.busy = `models-${kind}`; ui.rt.error = ""; renderMain();
    try {
      ui.rt.settings = await api(`/api/runtime-profiles/${kind}/models`, { method: "PUT", body: JSON.stringify({ models: value }) });
      if (ui.rt.settingsDraft) ui.rt.settingsDraft.enabledModelsByRuntime = ui.rt.settings.enabledModelsByRuntime;
      delete drafts[kind]; editing[kind] = false; announce(_t("{v1} 可选模型已保存", { v1: RT_KIND[kind] }));
    } catch (e) { ui.rt.error = _t("{v1} 可选模型：{message}", { v1: RT_KIND[kind], message: e.message }); }
    ui.rt.busy = ""; renderMain();
  };
  const head = h("div", { class: "rt-sec-head" },
    h("h3", {}, _t("可选模型")),
    h("span", { class: "muted small" }, saved ? _t("可选 {length} / {v2}", { length: savedIds.length, v2: allIds.length }) : _t("全部 {length} 个可选", { length: allIds.length })),
    editable && !editing[kind] ? h("button", { type: "button", class: "btn-link small", "data-key": `rt-models-edit-${kind}`, onclick: () => { editing[kind] = true; renderMain(); } }, _t("编辑")) : null);
  if (!editing[kind]) {
    const shownIds = saved ? savedIds : (def ? [def.id] : []);
    const chips = p.models.filter((m) => shownIds.includes(m.id));
    const LIMIT = 6;
    return h("div", { class: "rt-model-allow" }, head,
      h("div", { class: "rt-chips" },
        chips.slice(0, LIMIT).map((m) => h("span", { class: `rt-chip${isDefault(m) ? " default" : ""}`, title: m.id }, m.label, modelTags(m))),
        chips.length > LIMIT ? h("span", { class: "rt-chip more", title: chips.slice(LIMIT).map((m) => m.label).join(_t("、")) }, `+${chips.length - LIMIT}`) : null,
        !saved ? h("span", { class: "muted small" }, def ? _t("等全部模型") : _t("未限定")) : null));
  }
  const toggle = (id, on) => { drafts[kind] = allIds.filter((x) => on ? x === id || current.includes(x) : x !== id && current.includes(x)); renderMain(); };
  const filters = ui.rt.modelFilter || (ui.rt.modelFilter = {});
  const q = (filters[kind] || "").trim().toLowerCase();
  const many = p.models.length > 12;
  const ordered = saved ? [...p.models.filter((m) => saved.includes(m.id)), ...p.models.filter((m) => !saved.includes(m.id))] : p.models;
  const shown = q ? ordered.filter((m) => `${m.id} ${m.label}`.toLowerCase().includes(q)) : ordered;
  const setMany = (on) => { const ids = new Set(shown.map((m) => m.id)); drafts[kind] = allIds.filter((x) => on ? ids.has(x) || current.includes(x) : current.includes(x) && !ids.has(x)); renderMain(); };
  const dirty = !!drafts[kind] && JSON.stringify(drafts[kind]) !== JSON.stringify(savedIds);
  return h("div", { class: "rt-model-allow editing" }, head,
    h("p", { class: "muted small" }, _t("新建会话只能选择勾选的模型；项目里的角色会话不受影响。")),
    h("div", { class: "rt-model-tools" },
      many ? h("input", { type: "search", "aria-label": _t("筛选 {v1} 模型", { v1: RT_KIND[kind] }), "data-key": `rt-model-q-${kind}`, placeholder: _t("筛选 {length} 个模型…", { length: allIds.length }), value: filters[kind] || "", oninput: (ev) => { filters[kind] = ev.target.value; renderMain(); } }) : null,
      h("button", { type: "button", class: "btn-link small", disabled: busy || !shown.length, onclick: () => setMany(true) }, q ? _t("勾选筛选结果") : _t("全选")),
      h("button", { type: "button", class: "btn-link small", disabled: busy || !shown.length, onclick: () => setMany(false) }, q ? _t("取消筛选结果") : _t("全不选")),
      h("span", { class: "muted small rt-model-count" }, _t("已选 {length}", { length: current.length }))),
    h("div", { class: "rt-model-list", "data-keep-scroll": `rt-models-${kind}` },
      shown.length ? shown.map((m) => h("label", { class: "rt-check", title: m.id },
        h("input", { type: "checkbox", "data-key": `rt-model-${kind}-${m.id}`, disabled: busy, checked: current.includes(m.id), onchange: (ev) => toggle(m.id, ev.target.checked) }),
        h("span", { class: "rt-check-label" }, m.label), modelTags(m))) : h("p", { class: "muted small" }, _t("没有匹配的模型"))),
    h("div", { class: "rt-actions" },
      h("button", { type: "button", class: "btn small primary", disabled: busy || !current.length || !dirty, onclick: () => save(current.length === allIds.length && !saved ? null : current) }, busy ? _t("保存中…") : _t("保存")),
      h("button", { type: "button", class: "btn small", disabled: busy, onclick: close }, _t("取消")),
      saved ? h("button", { type: "button", class: "btn-link small", disabled: busy, onclick: () => save(null) }, _t("恢复全部可选")) : null,
      !current.length ? h("span", { class: "field-error small" }, _t("至少勾选一个模型")) : null));
}

function rtUsageSheetBody() {
  const u = ui.rt.usageSummary;
  if (!u) return h("p", { class: "muted small" }, ui.rt.usageError || _t("加载中…"));
  const totals = {};
  for (const d of (u.days || [])) {
    for (const k of RT_KINDS) {
      const x = d.byRuntime?.[k];
      if (!x) continue;
      totals[k] ||= { input: 0, output: 0, requests: 0 };
      totals[k].input += Number(x.input) || 0;
      totals[k].output += Number(x.output) || 0;
      totals[k].requests += Number(x.requests) || 0;
    }
  }
  const activeKinds = RT_KINDS.filter((k) => totals[k]);
  const fmt = (x) => x ? _t("{v1} / {v2}（{requests} 次）", { v1: rtNum(x.input), v2: rtNum(x.output), requests: x.requests }) : "—";
  return [
    activeKinds.length ? h("section", { class: "rt-detail-box" },
      h("div", { class: "rt-detail-box-head" }, h("strong", {}, _t("按运行时累计")), h("span", { class: "muted small" }, _t("近 14 天 · {v1}", { v1: u.timeZone || "" }))),
      h("dl", { class: "kv rt-facts" }, activeKinds.flatMap((k) => [
        h("dt", {}, RT_SHORT[k] || RT_KIND[k]),
        h("dd", { class: "small" }, fmt(totals[k])),
      ]))) : null,
    u.days.length ? h("details", { class: "rt-fold", open: true },
      h("summary", {}, h("span", {}, _t("按日期明细")), h("span", { class: "rt-fold-meta" }, _t("{length} 天", { length: u.days.length }))),
      h("div", { class: "rt-fold-body" },
        h("div", { class: "rt-usage-days" }, u.days.map((d) => {
          const items = RT_KINDS.map((k) => d.byRuntime?.[k] ? `${RT_SHORT[k] || RT_KIND[k]} ${rtNum(d.byRuntime[k].input)}/${rtNum(d.byRuntime[k].output)}` : null).filter(Boolean);
          return h("div", { class: "rt-usage-day-row" },
            h("span", { class: "rt-usage-day-date mono" }, d.day),
            h("span", { class: `small${items.length ? "" : " muted"}` }, items.length ? items.join(" · ") : _t("无记录")));
        })))) : h("p", { class: "muted small" }, _t("这段时间没有可按日期归属的用量")),
    u.unattributed?.length ? h("p", { class: "small" }, _t("不分日期（只有会话累计值）："), u.unattributed.map((x) => _t("{v1} {sessions} 个会话，合计 {v3} tokens", { v1: RT_KIND[x.runtimeKind], sessions: x.sessions, v3: rtNum(x.total) })).join("；")) : null,
    u.notes?.length ? h("ul", { class: "muted small rt-diag-list" }, u.notes.map((n) => h("li", {}, n))) : null,
  ];
}

function rtHistorySheetBody(a) {
  const hist = ui.rt.history;
  const notes = hist && hist.notes ? Object.entries(hist.notes).filter(([, x]) => x.error || (x.notes && x.notes.length)).map(([k, x]) => `${RT_KIND[k]}：${x.error || x.notes.join("；")}`) : [];
  if (a && !a.history) return h("p", { class: "muted small" }, _t("当前入口没有开启历史查看。"));
  return [
    h("p", { class: "muted small rt-detail-note" }, _t("授权目录里各运行时原有的本机会话，只能查看，不能续聊。可在各运行时详情的「目录与本机历史授权」中调整范围。")),
    !hist ? h("button", { type: "button", class: "btn small", onclick: () => void rtLoadHistoryNow() }, _t("查看历史会话"))
      : hist.loading ? h("p", { class: "muted small" }, _t("加载中…"))
      : hist.error ? h("p", { class: "field-error" }, hist.error)
      : [
          notes.length ? h("p", { class: "muted small" }, notes.join("；")) : null,
          !hist.entries.length ? h("p", { class: "muted small" }, _t("没有可查看的历史。可先在对应运行时详情里开启只读历史授权。")) : rtGroupByWorkspace(hist.entries).map((g) => h("details", { class: "rt-hist-group", open: !!(ui.rt.historyOpen || {})[g.key], ontoggle: (ev) => { (ui.rt.historyOpen ||= {})[g.key] = ev.currentTarget.open; } },
            h("summary", { title: g.path }, h("span", { class: "rt-group-name" }, g.label), h("span", { class: "rt-group-count" }, String(g.entries.length))),
            h("ul", { class: "rt-ul" }, g.entries.map((e) => h("li", {}, h("a", { class: "rt-item", href: e.href, onclick: rtCloseSheet },
              rtAvatar(e.runtimeKind, e.model),
              h("span", { class: "rt-item-main" },
                h("span", { class: "rt-item-top" }, h("span", { class: "rt-item-title" }, e.title), h("time", { class: "rt-item-time" }, rtAgo(e.lastActivityAt))),
                h("span", { class: "rt-item-sub" }, h("span", { class: "rt-item-model" }, rtModelShort(e.model) || RT_KIND[e.runtimeKind]))))))))),
          hist.total > hist.entries.length ? h("p", { class: "muted small" }, _t("共 {total} 项，显示最近 {length} 项", { total: hist.total, length: hist.entries.length })) : null,
        ],
  ];
}

const RT_HIST_NOTE = {
  codex: _t("经 Codex app-server 的 thread/list、thread/read 读取；历史用量从授权根内的 rollout 文件末尾回退读取。不读取认证文件或 Desktop 私有数据库。"),
  "claude-code": _t("经 Claude Agent SDK 的 listSessions、getSessionMessages 读取。撤销授权清理平台缓存，不删除原文件。"),
  pi: _t("只读解析授权项目的 Pi 原生会话记录；撤销授权清理平台索引，不删除原文件。"),
  antigravity: _t("经 agy acp 的 session/list、session/load 读取；回放只含消息与工具调用，不含 token 用量。撤销授权清理平台缓存，不删除原文件。"),
  qodercn: _t("只读解析 ~/.qoder-cn/projects 原生 JSONL 记录（兜底经 qodercn --acp 的 session/load 回放）。撤销授权清理平台缓存，不删除原文件。")
};

/**
 * 并发会话上限（共享账号同时调用上限）：有控制权限就能在对外入口直接改，不用回本机入口。
 * 调高要确认一次（同一账号同时跑更多会话，更容易撞上额度窗口）；调低直接生效，已在跑的不受影响。
 */
function rtMaxRunningPicker(s) {
  const cur = s.maxRunningPerProfile;
  return h("span", { class: "rt-maxrun" },
    h("select", { class: "rt-inline-select", "aria-label": _t("并发会话上限"), disabled: ui.rt.busy === "max-running", onchange: async (ev) => {
      const next = Number(ev.target.value);
      if (next > cur && !confirm(_t("把并发会话上限从 {cur} 提高到 {next}？\n同一账号同时跑更多会话，更容易用满 5 小时 / 周额度。", { cur, next }))) { ev.target.value = String(cur); return; }
      ui.rt.busy = "max-running"; ui.rt.error = "";
      try { ui.rt.settings = await api("/api/runtime-settings/max-running", { method: "PUT", body: JSON.stringify({ maxRunningPerProfile: next }) }); if (typeof rtWriteCache === "function") rtWriteCache(); announce(_t("并发会话上限已改为 {next}", { next })); }
      catch (e) { ui.rt.error = _t("并发会话上限：{message}", { message: e.message }); }
      ui.rt.busy = ""; renderMain();
    } }, [1, 2, 3, 4, 5, 6, 7, 8].map((n) => h("option", { value: String(n), selected: n === cur }, _t("{n} 个", { n })))),
    ui.rt.busy === "max-running" ? h("span", { class: "muted small" }, _t(" 保存中…")) : null);
}

// Definitions only; the active route owns reads and rendering.
globalThis.piRouteModules?.register("runtimes", { render: () => renderRuntimes() });
// 系统设置（#/settings/runtimes）把同一份内容嵌在设置页里。
globalThis.rtRuntimesPanel = () => renderRuntimes({ embedded: true });
