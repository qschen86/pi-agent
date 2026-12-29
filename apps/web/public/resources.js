// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
(() => {
/* ------------------------------ v2.5 F11：外部资源 ------------------------------ */
// 全局只读状态页：模型、搜索、抓取各服务的凭据状态、最近调用、本机用量与余额；
// v3.12 起增加 DeepSeek token 消耗渠道（按应用/功能聚合、费用估算）；
// 2026-10-20 起并入「模型」里 deepseek 的详情（右侧浮层），支持今日/昨日/近 7 天/近 30 日/累计。
// 凭据只显示是否配置、来源类别与指纹；余额只在你点「刷新余额」时由服务端向服务商的只读接口读取。

const RES_STATE = {
  "not-configured": [_t("未配置"), "bad"],
  "configured-unverified": [_t("未验证"), "warn"],
  "last-ok": [_t("最近调用成功"), "ok"],
  "last-failed": [_t("最近调用失败"), "bad"],
  stale: [_t("状态过期／未知"), "warn"],
  "quota-ok": [_t("额度可读"), "ok"],
  "quota-stale": [_t("额度快照过期"), "warn"],
  "quota-unavailable": [_t("额度不可用"), "bad"]
};
const RES_KIND = [["model", _t("模型")], ["search", _t("搜索")], ["fetch", _t("抓取")], ["voice", _t("配音")], ["infra", _t("基础设施")]];
const RES_FILTERS = [["all", _t("全部")], ["model", _t("大模型")], ["search", _t("搜索")], ["fetch", _t("抓取")], ["voice", _t("语音")], ["infra", _t("基础设施")], ["runtime", _t("运行时", { _ctx: "plural" })], ["cli", _t("本机 CLI")]];
/** 基础设施行（自购 VPS）的状态说法：它是「读取」而不是「调用」，措辞不能和模型服务混用。 */
const RES_STATE_INFRA = {
  "not-configured": [_t("未配置"), "bad"],
  "configured-unverified": [_t("尚未读取"), "warn"],
  "last-ok": [_t("最近读取成功"), "ok"],
  "last-failed": [_t("最近读取失败"), "bad"],
  stale: [_t("状态过期／未知"), "warn"]
};
const RES_CAPABILITY = { chat: _t("对话"), search: _t("检索"), read: _t("阅读"), speech: _t("配音合成") };
const CRED_SOURCE = { env: _t("环境变量"), "local-file": _t("受权限保护的本机文件"), "pi-config": _t("Pi 配置"), runtime: _t("运行时订阅登录") };
const ROLE_LABEL = { executor: _t("执行 Agent"), planner: _t("填充 Agent"), acceptanceJudge: _t("验收 Agent"), contractCritic: _t("合约评审"), voiceover: _t("视频配音"), companion: _t("小马伙伴"), probe: _t("手动测试") };
// 「测一下」：联网搜索 / 抓取服务发一次最小请求，结果写进调用日志（模型服务的调用来自真实会话，不在这里测）。
const PROBE_SERVICES = new Set(["brave", "firecrawl", "deepseek-search", "deepseek-fetch"]);
const canProbeResource = (s) => PROBE_SERVICES.has(s.service) && !!s.credential?.configured;

// 设置页里的「外部资源」：它不再是一级导航页，渲染与重绘都由设置页的 content 触发。
const resourcesEmbedded = () => ui.view === "settings" && ui.settings?.section === "resources";
const resourcesVisible = () => ui.view === "resources" || resourcesEmbedded();
/** 拆分后的三个设置页也会承载资源面板；阅读结果后要在当前设置页重绘。 */
const resourcesHostVisible = () => resourcesVisible() || (ui.view === "settings" && ["runtimes", "enhancement", "remote"].includes(ui.settings?.section));

async function loadResources({force = true} = {}) {
  const context = pageContext();
  ui.resourcesLoading = true; ui.resourcesError = "";
  if (resourcesVisible()) renderMain();
  // 「支持模型」一行要用运行时列表、设置与权限：并行读取，到了再补画
  void Promise.all([rtLoadProfiles(), rtLoadSettings(), rtLoadAccess()]).then(() => { if (resourcesVisible() && contextCurrent(context)) renderMain(); }).catch(() => {});
  try { const value = await readResource("/api/resources", {force}); if (contextCurrent(context)) ui.resources = value; }
  catch (e) { if (contextCurrent(context)) ui.resourcesError = e.message; }
  finally { if (contextCurrent(context)) { ui.resourcesLoading = false; if (resourcesHostVisible()) { renderMain(); refreshResourceDrawer(); } } }
}

function when(iso) { return iso ? iso.replace("T", " ").slice(0, 19) : "—"; }
/** 手机卡片只保留日期与分钟，省掉年份和秒。 */
function whenShort(iso) { return iso ? iso.replace("T", " ").slice(5, 16) : "—"; }
function compactNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  // 英文用 K / M / B（万、亿是中文计数单位，不能逐字翻译）
  if (_tlang() !== "zh-CN") return Math.abs(n) < 1e4 ? n.toLocaleString(_tlang()) : new Intl.NumberFormat(_tlang(), { notation: "compact", maximumFractionDigits: 1 }).format(n);
  if (Math.abs(n) >= 1e8) return _t("{v1}亿", { v1: (n / 1e8).toFixed(1).replace(/\.0$/, "") });
  if (Math.abs(n) >= 1e4) return _t("{v1}万", { v1: (n / 1e4).toFixed(1).replace(/\.0$/, "") });
  return n.toLocaleString();
}

/** 手机卡片的主指标：一行说清余额 / 订阅额度；完整明细仍在「详情」里。 */
function quotaShortLabel(label) {
  return _t(label.replace("小时窗口", "h").replace(" 窗口", "").replace("窗口", ""));
}
/**
 * 额度百分比一律向下取整（与 runtime.js 的 rtQuotaUsedPct 同口径，不四舍五入）：
 * 本文件在 runtime.js 未加载时也要能单独用，所以这里留一份同规则的小实现。
 * 只有真到 100% 才显示 100%，避免「写着 100% 却还算有额度」。
 */
function quotaUsedPctText(pct) {
  const n = Number(pct);
  if (pct == null || !Number.isFinite(n)) return _t("未知");
  return `${Math.max(0, Math.min(100, Math.floor(n + 1e-6)))}%`;
}
function quotaShortValue(w) {
  return `${quotaShortLabel(w.label)} ${quotaUsedPctText(w.usedPercent)}`;
}
/** QoderCN 的资源包按「先用快过期的」排序：Qwen 专属（按到期升序）→ 加量 → 企业 → 套餐；Bot 专属没有对应模型，直接过滤。 */
function resourceQuotaWindows(q) {
  const windows = (q?.windows || []).filter((w) => !/^bot\b/i.test(w.label || ""));
  if (q?.runtimeKind !== "qodercn" || windows.length < 2) return windows;
  const rank = (w) => /^qwen/i.test(w.label || "") ? 0 : w.label === "加量" ? 1 : w.label === "企业" ? 2 : w.label === "套餐" ? 3 : 2;
  return [...windows].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    const ta = Date.parse(a.resetsAt || ""), tb = Date.parse(b.resetsAt || "");
    return Number.isFinite(ta) && Number.isFinite(tb) ? ta - tb : 0;
  });
}

// 只共享同一份资源快照里的余额，联网服务保留各自的调用状态和操作入口。
function resourceForDisplay(s) {
  if (s.service !== "deepseek-search" && s.service !== "deepseek-fetch") return s;
  const model = ui.resources?.services?.find(item => item.service === DS_SERVICE);
  const credential = s.credential;
  if (!credential?.configured || !credential.fingerprint || !model?.credential?.configured ||
      model.credential.fingerprint !== credential.fingerprint || !model.balance) {
    // 旧接口的共用说明不适用于不同凭据。
    return { ...s, balance: { status: "unavailable", consoleUrl: s.balance?.consoleUrl, reason: _t("无法获取") } };
  }
  return { ...s, balance: model.balance, sharedBalance: true };
}

// 模型和联网入口统一选取第一笔非零金额，全为零时仍保留币种。
function primaryBalanceText(b) {
  if (b.status !== "ok" || !Array.isArray(b.amounts) || !b.amounts.length) return "";
  const main = b.amounts.find(a => a.value !== 0) ?? b.amounts[0];
  return `${main.value.toLocaleString()} ${main.unit}`;
}

function mobileAmount(s) {
  const q = s.quota, b = s.balance, infra = s.infra;
  if (infra) {
    // 基础设施的主指标是到期日：它比流量更需要被一眼看到
    if (!infra.nextDue) return { text: _t("到期日待登记"), tone: "warn", due: true };
    return { text: _t("到期 {nextDue}", { nextDue: infra.nextDue }), tone: infra.nextDueUnverified ? "warn" : "", due: true };
  }
  if (q) {
    if (!q.available) return { text: _t("额度不可用"), tone: "warn" };
    const windows = resourceQuotaWindows(q);
    if (!windows.length) return { text: _t("额度尚未读取"), tone: "muted" };
    return { text: quotaShortValue(windows[0]), tone: "" };
  }
  if (b.status === "ok") {
    const amount = primaryBalanceText(b);
    if (!amount) return { text: _t("余额不可用"), tone: "muted" };
    return { text: amount + (b.stale ? _t(" · 非实时") : ""), tone: b.stale ? "warn" : "" };
  }
  return { text: b.status === "not-refreshed" ? _t("余额尚未读取") : _t("余额无法获取"), tone: "muted" };
}

/** 手机卡片的第二行：本机用量 + 最近调用（订阅行换成其余额度窗口、计划与采样时间）。 */
/** 机房的短写法：详情里保留完整机型，卡片上只留城市与 DC，不让一长串套餐名把卡片据满。 */
function infraScope(scope) {
  if (!scope) return "";
  const head = String(scope).split(" · ")[0].trim();
  const loc = head.split(" (")[0].trim();
  const dc = (head.match(/\(([^,)]+)/) || [])[1];
  return [loc, dc && dc.trim()].filter(Boolean).join(" · ");
}

function mobileMeta(s) {
  if (s.infra) {
    const b = s.balance;
    const traffic = b.status === "ok" && b.amounts?.length ? b.amounts.map((a) => `${a.value.toLocaleString()} ${a.unit}`).join(" / ") : _t("流量尚未读取");
    return [traffic, infraScope(b.scope), b.fetchedAt ? _t("读取 {v1}", { v1: whenShort(b.fetchedAt) }) : _t("尚未读取")].filter(Boolean).join(" · ");
  }
  if (s.quota) {
    const q = s.quota;
    const rest = resourceQuotaWindows(q).slice(1).map(quotaShortValue).join(" · ");
    return [rest, q.available ? _t("订阅额度") : _t("订阅额度不可用"), q.plan ? _t("计划 {plan}", { plan: q.plan }) : "", q.sampledAt ? _t("采样 {v1}", { v1: whenShort(q.sampledAt) }) : _t("尚未采样")].filter(Boolean).join(" · ");
  }
  const parts = [_t("{v1} 次", { v1: s.usage.calls.toLocaleString() })];
  if (s.sharedBalance) parts.unshift(_t("账户共享"));
  if (s.usage.tokens != null) parts.push(_t("{v1} token", { v1: compactNumber(s.usage.tokens) }));
  if (s.usage.failures) parts.push(_t("失败 {failures}", { failures: s.usage.failures }));
  parts.push(s.last ? _t("最近 {v1}", { v1: whenShort(s.last.at) }) : _t("暂无调用"));
  return parts.join(" · ");
}

function activeResourceFilter() {
  return RES_FILTERS.some(([id]) => id === ui.resourceFilter) ? ui.resourceFilter : "all";
}

function resourceCounts(r) {
  const services = (r?.services ?? []).filter((s) => !(s.kind === "model" && s.service === "model:zhipu"));
  const count = (kind) => services.filter((s) => s.kind === kind).length;
  const model = count("model"), search = count("search"), fetch = count("fetch"), voice = count("voice"), infra = count("infra");
  const runtime = r?.runtimeConfigs?.runtimes?.length ?? 0;
  const cli = r?.localClis?.length ?? 0;
  return { all: model + search + fetch + voice + infra + runtime + cli, model, search, fetch, voice, infra, runtime, cli };
}

function renderLocalClis(entries) {
  if (!entries?.length) return null;
  return h("section", { class: "resource-section resource-local-clis", "aria-label": _t("本机 CLI") },
    h("h2", {}, _t("本机 CLI")),
    h("p", { class: "muted small" }, _t("本机命令行工具；已安装不代表已登录或已授权。")),
    h("div", { class: "resource-cli-list" }, entries.map(cli =>
      h("article", { class: "resource-cli-card", "data-cli": cli.id },
        h("div", { class: "resource-cli-head" }, h("strong", {}, cli.label),
          h("span", { class: `badge ${cli.installed ? "ok" : "warn"}` }, cli.installed ? _t("已安装") : _t("未找到"))),
        h("p", { class: "resource-cli-version small" }, h("code", {}, cli.command), " · ",
          cli.version ? _t("版本 {version}", { version: cli.version }) : cli.installed ? (cli.versionError || _t("版本未知")) : _t("当前运行环境 PATH 中未找到")),
        h("p", { class: "resource-cli-purpose small" }, cli.purpose)))));
}

function renderResourceFilters(counts, filter) {
  return h("div", { class: "resource-filters", role: "group", "aria-label": _t("资源分类筛选") },
    RES_FILTERS.map(([id, label]) => h("button", {
      type: "button", class: `filter-chip resource-filter${filter === id ? " active" : ""}`,
      "aria-pressed": String(filter === id), "data-resource-filter": id,
      onclick: () => { closeResourceDrawer(false); ui.resourceFilter = id; renderMain(); }
    }, `${label} ${counts[id] ?? 0}`)));
}

function renderQuickProviderSwitch(w) {
  const choices = [
    { id: "auto", label: _t("自动"), key: "0" },
    { id: "brave", label: "Brave", key: "1" },
    { id: "deepseek", label: "DeepSeek", key: "2" }
  ];
  return h("div", { class: "resource-quick-switch", role: "group", "aria-label": _t("平台默认联网供应商") },
    h("span", { class: "resource-quick-label muted small" }, _t("平台默认")),
    choices.map(({ id, label, key }) => {
      const option = w.options.find((o) => o.id === id);
      const disabled = !!ui.resourceSwitching || (id !== "auto" && !option?.ready);
      const title = id === "auto" ? _t("按可用凭据自动选择（快捷键 0）") : _t("固定使用 {v1}（快捷键 {key}）", { v1: option?.label ?? label, key });
      return h("button", {
        type: "button", class: `filter-chip resource-quick${w.preference === id ? " active" : ""}`,
        "aria-pressed": String(w.preference === id), "aria-keyshortcuts": key,
        disabled, title,
        onclick: () => switchWebProvider(id)
      }, label);
    }),
    h("span", { class: "resource-shortcut-hint muted small", title: _t("在资源页按 0 自动、1 Brave、2 DeepSeek") }, _t("快捷键 0/1/2")));
}

/** 快捷键挂在资源页根节点上：只在本页聚焦时生效，离开页面随 DOM 一起消失，不留全局监听。 */
function resourceShortcut(event) {
  if (event.defaultPrevented || ui.resourceSwitching || !ui.resources?.webResearch) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  if (target && target.closest && target.closest("input, textarea, select, [contenteditable='true']")) return;
  const filter = activeResourceFilter();
  if (filter !== "all" && filter !== "search" && filter !== "fetch") return;
  const provider = event.key === "0" ? "auto" : event.key === "1" ? "brave" : event.key === "2" ? "deepseek" : undefined;
  if (!provider) return;
  event.preventDefault();
  switchWebProvider(provider);
}

async function refreshResource(s) {
  const q = s.quota;
  {
    if (ui.resourceRefreshing) return;
    const context = pageContext();
    ui.resourceRefreshing = s.service; ui.resourceMsg = ""; renderMain(); refreshResourceDrawer();
    try {
      // 订阅额度走 runtime 的只读额度接口；现金余额走资源页登记的服务商接口。
      if (q) await api(`/api/runtime-profiles/${encodeURIComponent(q.runtimeKind)}/rate-limits`, { method: "POST", body: JSON.stringify({ automatic: false }) });
      else await api(`/api/resources/${encodeURIComponent(s.service)}/refresh`, { method: "POST", body: "{}" });
      await loadResources();
    }
    catch (e) { ui.resourceMsg = `${s.label}：${e.message}`; }
    ui.resourceRefreshing = null; if (contextCurrent(context)) { renderMain(); refreshResourceDrawer(); }
  }
}

async function probeResource(s) {
  if (ui.resourceRefreshing) return;
  const context = pageContext();
  ui.resourceRefreshing = `probe:${s.service}`; ui.resourceMsg = ""; renderMain(); refreshResourceDrawer();
  try {
    await api(`/api/resources/${encodeURIComponent(s.service)}/probe`, { method: "POST", body: "{}" });
    await loadResources();
  }
  catch (e) { ui.resourceMsg = `${s.label}：${e.message}`; }
  ui.resourceRefreshing = null; if (contextCurrent(context)) { renderMain(); refreshResourceDrawer(); }
}

function probeButton(s, className = "btn small") {
  if (!canProbeResource(s)) return null;
  const probing = ui.resourceRefreshing === `probe:${s.service}`;
  return h("button", { class: className, type: "button", disabled: !!ui.resourceRefreshing, "aria-label": _t("测试 {label}", { label: s.label }), onclick: () => probeResource(s) }, probing ? _t("正在测试…") : _t("测一下"));
}

/** 基础设施（自购 VPS）的详情：凭据、到期日登记、只读接口结果、控制台入口。 */
function infraResourceDetail(s) {
  const infra = s.infra, c = s.credential, b = s.balance;
  let pendingDue = infra.nextDue || "";
  const saving = !!ui.infraSaving;
  const dueBlock = h("div", {}, h("h3", {}, _t("到期日")),
    h("p", { class: "muted small" }, infra.nextDueUnverified
      ? _t("当前是手动登记的待核对值：服务商的 KiwiVM 接口不返回账单字段，请以控制台 My Services 的 Next Due Date 为准。")
      : _t("服务商的 KiwiVM 接口不返回账单字段，这里显示的是本机登记值，以控制台 My Services 的 Next Due Date 为准。")),
    h("div", { class: "resource-due-editor" },
      h("input", { type: "date", class: "input", value: infra.nextDue || "", "aria-label": _t("{label} 到期日", { label: s.label }), disabled: saving,
        oninput: (e) => { pendingDue = e.currentTarget.value; } }),
      h("button", { class: "btn small", type: "button", disabled: saving,
        onclick: () => saveInfraDue(pendingDue) }, saving ? _t("保存中…") : _t("保存到期日"))),
    h("dl", { class: "kv" },
      h("dt", {}, _t("当前登记")), h("dd", {}, infra.nextDue ? `${infra.nextDue}${infra.nextDueUnverified ? _t("（待核对）") : ""}` : _t("未登记")),
      infra.note ? [h("dt", {}, _t("账单周期")), h("dd", {}, infra.note)] : null));
  const idBlock = h("div", {}, h("h3", {}, _t("身份与凭据")), h("dl", { class: "kv" },
    h("dt", {}, "VEID"), h("dd", { class: "mono" }, infra.veid),
    h("dt", {}, _t("凭据来源")), h("dd", {}, c.configured ? _t("已配置 · {v1}{v2}", { v1: CRED_SOURCE[c.source] || c.source || _t("本机配置"), v2: c.sourceDetail ? ` · ${c.sourceDetail}` : "" }) : _t("未配置")),
    h("dt", {}, _t("指纹")), h("dd", { class: "mono" }, c.fingerprint || "—"),
    h("dt", {}, _t("最近读取")), h("dd", {}, b.fetchedAt ? when(b.fetchedAt) : _t("尚未读取"))));
  const readBlock = h("div", {}, h("h3", {}, _t("只读接口")),
    b.reason ? h("p", { class: b.stale ? "warn-text small" : "muted small" }, b.reason) : null,
    h("dl", { class: "kv" },
      h("dt", {}, _t("读取时间")), h("dd", {}, when(b.fetchedAt)),
      b.scope ? [h("dt", {}, _t("机房与套餐")), h("dd", {}, b.scope)] : null,
      b.amounts?.length ? [h("dt", {}, _t("流量")), h("dd", {}, b.amounts.map((a) => `${_t(a.label)} ${a.value.toLocaleString()} ${a.unit}`).join(" / "))] : null,
      b.period ? [h("dt", {}, _t("账期")), h("dd", {}, b.period)] : null,
      b.source ? [h("dt", {}, _t("接口")), h("dd", { class: "mono" }, b.source)] : null),
    h("div", { class: "resource-roles", tabindex: "0", "aria-label": _t("{label} 的使用位置", { label: s.label }) },
      h("div", { class: "resource-role small" }, s.roles.map((r) => r.role).join(" · "))),
    h("p", { class: "muted small" }, _t("手动刷新只调 KiwiVM 的 getServiceInfo（只读），不会开关机或重装；60 秒内不重复请求。")),
    b.consoleUrl ? h("a", { class: "small", href: b.consoleUrl, target: "_blank", rel: "noopener noreferrer" }, _t("服务商控制台 ↗")) : "");
  return h("div", { class: "resource-detail-grid" }, idBlock, dueBlock, readBlock);
}

/** 登记到期日：服务端只接受 YYYY-MM-DD，写完重新读一次资源页。 */
async function saveInfraDue(value) {
  if (ui.infraSaving) return;
  const context = pageContext();
  ui.infraSaving = true; ui.resourceMsg = "";
  if (resourcesHostVisible()) renderMain();
  try {
    await api("/api/resources/bandwagon/next-due", { method: "POST", body: JSON.stringify({ date: value || undefined }) });
    await loadResources();
  } catch (e) { ui.resourceMsg = _t("到期日：{message}", { message: e.message }); }
  finally {
    ui.infraSaving = false;
    if (contextCurrent(context)) { if (resourcesHostVisible()) renderMain(); refreshResourceDrawer(); }
  }
}

/** 详情内容：账号/凭据、用在哪里、余额或额度来源。放在右侧浮层里。 */
function resourceDetailGrid(service) {
  const s = resourceForDisplay(service);
  if (s.infra) return infraResourceDetail(s);
  const c = s.credential;
  const b = s.balance;
  const q = s.quota;
  const account = h("div", {}, h("h3", {}, q ? _t("订阅账号") : _t("凭据与调用")), h("dl", { class: "kv" },
    q
      ? [h("dt", {}, _t("账号")), h("dd", {}, c.configured ? (c.sourceDetail || _t("已登录订阅")) : _t("未登录")),
        h("dt", {}, _t("额度采样")), h("dd", {}, when(q.sampledAt)),
        h("dt", {}, _t("计划")), h("dd", {}, q.plan || _t("未知"))]
      : [h("dt", {}, _t("凭据来源")), h("dd", {}, c.configured
          ? _t("已配置 · {v1}{v2}", { v1: CRED_SOURCE[c.source] || c.source || _t("本机配置"), v2: c.sourceDetail && c.source === "env" ? ` · ${c.sourceDetail}` : "" }) : _t("未配置")),
        h("dt", {}, _t("指纹")), h("dd", { class: "mono" }, c.fingerprint || "—"),
        h("dt", {}, _t("最近调用")), h("dd", {}, s.last
          ? `${when(s.last.at)} · ${RES_CAPABILITY[s.last.capability] || _t("阅读")} · ${ROLE_LABEL[s.last.role] || s.last.role}${s.last.model ? ` · ${s.last.model}` : ""}` : _t("还没有调用记录")),
        s.last?.errorClass ? [h("dt", {}, _t("失败原因")), h("dd", { class: "bad-text" }, s.last.errorClass)] : null,
        h("dt", {}, _t("用量起点")), h("dd", {}, s.usage.since ? when(s.usage.since) : _t("本机还没有记录"))]));
  const source = h("div", {}, h("h3", {}, q ? _t("额度来源") : _t("余额来源")),
    q
      ? [q.reason ? h("p", { class: q.available ? "muted small" : "warn-text small" }, q.reason) : null,
        q.available && resourceQuotaWindows(q).length ? h("div", { class: "resource-quota-detail" },
          typeof rtRateLimit === "function" ? rtRateLimit(q, true, q.runtimeKind) : rtQuotaStripNode(q)) : null,
        h("dl", { class: "kv" },
          h("dt", {}, _t("采样时间")), h("dd", {}, when(q.sampledAt)),
          q.plan ? [h("dt", {}, _t("计划")), h("dd", {}, q.plan)] : null,
          h("dt", {}, _t("接口")), h("dd", { class: "mono" }, q.source)),
        q.canRefresh ? h("p", { class: "muted small" }, _t("手动刷新只读取 runtime 的账户额度，不执行模型任务。")) : null]
      : [s.sharedBalance ? h("p", { class: "muted small" }, _t("账户共享 · 在 DeepSeek 模型中刷新余额")) : null,
        b.reason ? h("p", { class: b.stale ? "warn-text small" : "muted small" }, b.reason) : null,
        h("dl", { class: "kv" },
          h("dt", {}, _t("读取时间")), h("dd", {}, when(b.fetchedAt)),
          b.scope ? [h("dt", {}, _t("账户范围")), h("dd", {}, b.scope)] : null,
          b.period ? [h("dt", {}, _t("账期")), h("dd", {}, b.period)] : null,
          b.source ? [h("dt", {}, _t("接口")), h("dd", { class: "mono" }, b.source)] : null),
        b.consoleUrl ? h("a", { class: "small", href: b.consoleUrl, target: "_blank", rel: "noopener noreferrer" }, _t("服务商控制台 ↗")) : null,
        service.balance.source && c.configured ? h("p", { class: "muted small" }, _t("手动刷新只读取余额，不产生费用；60 秒内不重复请求。")) : null]);
  return h("div", { class: "resource-detail-grid" },
    account,
    h("div", {}, h("h3", {}, _t("用在哪里 · {length} 项", { length: s.roles.length })),
      h("div", { class: "resource-roles", tabindex: "0", "aria-label": _t("{label} 的使用位置", { label: s.label }) }, s.roles.length
        ? s.roles.map((r) => h("div", { class: "resource-role small" }, `${r.role}${r.model ? ` · ${r.model}` : ""}${r.note ? `（${r.note}）` : ""}`))
        : h("span", { class: "muted" }, _t("暂无使用位置")))),
    source);
}

function renderResourceCard(service) {
  const s = resourceForDisplay(service);
  const [stateLabel, stateKind] = (s.infra ? RES_STATE_INFRA[s.state] : RES_STATE[s.state]) || [s.state, ""];
  const c = s.credential;
  const b = s.balance;
  const q = s.quota;
  const infra = s.infra;
  const refreshing = ui.resourceRefreshing === s.service;
  const toggle = h("button", { class: "btn small resource-detail-toggle", type: "button", "aria-haspopup": "dialog", "aria-label": _t("查看 {label} 详情", { label: s.label }), onclick: (e) => openResourceDrawer(s.service, e.currentTarget) }, _t("详情"));
  const recent = infra
    ? (b.fetchedAt ? [h("div", {}, when(b.fetchedAt)), h("div", { class: "muted small" }, _t("只读接口读取"))] : h("span", { class: "muted" }, _t("尚未读取")))
    : q
    ? (q.sampledAt ? [h("div", {}, when(q.sampledAt)), h("div", { class: "muted small" }, _t("额度快照{v1}", { v1: q.plan ? _t(" · 计划 {plan}", { plan: q.plan }) : "" }))] : h("span", { class: "muted" }, _t("尚未读取")))
    : (s.last ? [h("div", {}, when(s.last.at)), h("div", { class: "muted small resource-model", title: s.last.model || "" }, `${ROLE_LABEL[s.last.role] || s.last.role}${s.last.model ? ` · ${s.last.model}` : ""}`)] : h("span", { class: "muted" }, _t("暂无记录")));
  const amountCell = infra
    ? (() => {
        const due = infra.nextDue
          ? [h("div", { class: "resource-balance-value" }, h("span", { class: "muted small" }, _t("到期 ")), h("strong", {}, infra.nextDue)),
            infra.nextDueUnverified ? h("div", { class: "warn-text small", title: _t("服务商接口不返回账单日期，这个日期还没在面板核对") }, _t("待核对")) : null]
          : [h("span", { class: "warn-text", title: _t("服务商接口不提供账单日期，需要人工登记") }, _t("到期日待登记"))];
        const usage = b.status === "ok"
          ? h("div", { class: "resource-balance-secondary", title: b.amounts?.map((a) => `${_t(a.label)} ${a.value.toLocaleString()} ${a.unit}`).join(" · ") || "" }, b.amounts?.length
            ? b.amounts.map((a, index) => index === 0 ? `${_t(a.label)} ${a.value.toLocaleString()} ${a.unit}` : `${a.value.toLocaleString()} ${a.unit}`).join(" / ")
            : _t("接口没有返回流量"))
          : h("div", { class: "muted small", title: b.reason || "" }, b.status === "not-refreshed" ? _t("流量尚未读取") : _t("流量无法获取"));
        return [due, usage, b.stale ? h("span", { class: "warn-text small" }, b.reason ? _t("非实时 · 读取失败") : _t("非实时")) : null];
      })()
    : (q
    ? (q.available && resourceQuotaWindows(q).length
      ? [h("div", { class: "resource-quota-cell" }, rtQuotaStripNode(q, q?.runtimeKind)), q.stale ? h("span", { class: "warn-text small" }, q.reason ? _t("非实时 · 读取失败") : _t("非实时")) : null]
      : h("span", { class: q.available ? "muted" : "warn-text", title: q.reason || "" }, q.available ? _t("尚未读取") : _t("无法获取")))
    : (b.status === "ok"
      ? [b.amounts.map((a, index) => index === 0
          ? h("div", { title: a.label }, a.unit !== "CNY" && a.unit !== "USD" ? h("div", { class: "muted small" }, a.label) : null,
            h("span", { class: "resource-balance-value" }, h("strong", { class: "resource-number" }, a.value.toLocaleString()), h("span", { class: "small" }, ` ${a.unit}`)))
          : h("div", { class: "resource-balance-secondary", title: a.label },
            `${a.unit !== "CNY" && a.unit !== "USD" ? `${_t(a.label)} · ` : ""}${a.value.toLocaleString()} ${a.unit}`)),
        b.stale ? h("span", { class: "warn-text small" }, b.reason ? _t("非实时 · 读取失败") : _t("非实时")) : null]
      : h("span", { class: b.status === "not-refreshed" ? "muted" : "warn-text", title: b.reason || "" }, b.status === "not-refreshed" ? _t("尚未读取") : _t("无法获取"))));
  const row = h("tr", { class: "resource-row" },
    h("td", { "data-label": _t("服务"), class: "resource-service" },
      h("div", { class: "resource-mobile" },
        h("div", { class: "resource-mobile-head" },
          h("div", { class: "resource-mobile-title" }, h("span", { class: "resource-mobile-name" }, s.label), badge(stateLabel, stateKind),
            s.infra?.nextDueUnverified ? badge(_t("到期未核对"), "warn") : null),
          (() => { const amount = mobileAmount(s); return h("div", { class: `resource-mobile-amount ${amount.due ? "resource-due" : ""} ${amount.tone === "warn" ? "warn-text" : amount.tone === "muted" ? "muted" : ""}`.trim() }, amount.text); })()),
        h("div", { class: "resource-mobile-meta muted small" }, mobileMeta(s))),
      h("strong", {}, s.label),
      h("div", { class: "muted small resource-service-sub", title: infra ? [b.scope, infra.note].filter(Boolean).join(" · ") : undefined }, infra
        ? `VEID ${infra.veid}${b.status === "ok" && b.scope ? ` · ${infraScope(b.scope)}` : _t(" · 机房尚未读取")}`
        : q
          ? _t("{v1}{v2} · 账户额度", { v1: c.configured ? _t("订阅登录") : _t("未登录"), v2: q.plan ? ` · ${q.plan}` : "" })
          : _t("{v1} · {length} 个使用位置", { v1: c.configured ? _t("凭据已配置") : _t("凭据未配置"), length: s.roles.length }))),
    h("td", { "data-label": _t("状态") }, badge(stateLabel, stateKind)),
    h("td", { "data-label": _t("最近调用") }, recent),
    h("td", { "data-label": _t("本机用量") }, infra
      ? h("span", { class: "muted", title: _t("自购 VPS 不按平台调用次数统计；流量在上面的余额列") }, "—")
      : q
      ? h("span", { class: "muted", title: _t("订阅按账户额度窗口计，不按平台调用次数统计") }, "—")
      : h("div", {}, h("strong", { class: "resource-number" }, s.usage.calls.toLocaleString()), _t(" 次"),
        s.usage.tokens != null ? h("div", { class: "small" }, h("strong", {}, s.usage.tokens.toLocaleString()), window.i18n?.locale?.() === "en" ? " tokens" : " token") : null,
        s.usage.failures ? h("div", { class: "bad-text small" }, _t("失败 {failures} 次", { failures: s.usage.failures })) : null)),
    h("td", { "data-label": infra ? _t("到期 / 流量") : _t("余额 / 额度") }, amountCell,
      s.sharedBalance ? h("div", { class: "muted small" }, _t("账户共享")) : null),
    h("td", { "data-label": _t("操作"), class: "resource-actions-cell" }, h("div", { class: "resource-actions" }, toggle, probeButton(s),
      (q ? q.canRefresh : (service.balance.source && c.configured)) ? h("button", { class: "btn small", type: "button", disabled: !!ui.resourceRefreshing, onclick: () => refreshResource(service), "aria-label": _t("刷新 {label} {v2}", { label: s.label, v2: infra ? _t("状态") : q ? _t("额度") : _t("余额") }) }, refreshing ? _t("正在读取…") : (infra ? _t("刷新状态") : q ? _t("刷新额度") : _t("刷新余额"))) : null)));
  return row;
}

/* ------------------------------ 运行时订阅额度（Claude / OpenAI） ------------------------------ */
// 订阅额度也属于模型账号：作为 model 行并入「模型」表，与模型服务同一列结构；
// 复用「新建会话」的紧凑额度条（rtQuotaStrip），保证两处展示一致；runtime.js 未加载时退回纯文本。
function rtQuotaStripNode(rl, kind = "") {
  if (typeof rtQuotaStrip === "function") return rtQuotaStrip(rl, "short", "", "", kind || rl?.runtimeKind || "");
  return h("span", { class: "muted small" }, resourceQuotaWindows({ windows: rl.windows, runtimeKind: kind || rl?.runtimeKind }).map((w) => `${_t(w.label)} ${quotaUsedPctText(w.usedPercent) === _t("未知") ? _t("未知") : _t("已用 {v1}", { v1: quotaUsedPctText(w.usedPercent) })}`).join(" · "));
}

function resourceSection(title, list, extra, className = "") {
  return h("section", { class: `resource-section ${className}`.trim(), "aria-label": title },
    h("h2", {}, title, h("span", { class: "muted small" }, ` · ${list.length}`)),
    extra || null,
    h("div", { class: "resource-table-wrap" }, h("table", { class: "resource-table", "aria-label": _t("{title}服务", { title }) },
      h("thead", {}, h("tr", {}, [_t("服务"), _t("状态"), _t("最近调用"), _t("本机用量"), _t("余额 / 额度"), _t("操作")].map((label) => h("th", { scope: "col" }, label)))),
      h("tbody", {}, list.map(renderResourceCard)))));
}


/* ------------------------------ v3.14：运行时配置也是资源 ------------------------------ */
// Pi / Codex / Claude Code 的用户级配置目录：技能、MCP、扩展、提示词、工作流与其他自定义。
// 服务端只给名称、来源与路径；这里不读取任何配置内容，也不显示密钥。

// Mechanism reference, not a live session capability report.
// 行顺序：上下文管理 → 权限管理 → 文件与代码操作 → 搜索和抓取 → 浏览器自动化测试 → 浏览器操作 → 子 Agent / 任务委派 → 长期记忆。
const RUNTIME_CAPABILITY_LABELS = ["Pi", "Codex", "Claude Code"];
const RUNTIME_CAPABILITY_KINDS = ["pi", "codex"];
const RUNTIME_CAPABILITY_TONE = { pi: "platform", codex: "native", "claude-code": "mixed" };
// 三个运行时对上下文的管理权：Pi 由平台下发参数 → Claude 自动 + 手动并存 → Codex 全权交给原生运行时。
// 每个能力一行：basic = 三者共有的基础能力（跨三列合并，basicFor 标注只有部分运行时具备）；
// cells[i] = { stance?, special: 特色能力, details: [[标签, 指令 / 接口]] }，详情进悬停 / 点按浮层。
const RUNTIME_CAPABILITY_ROWS = [
  {
    name: _t("支持模型"),
    models: true,
    basic: [_t("新建会话时可选模型和推理强度"), _t("可手动设置新建会话的默认配置")],
    cells: [
      { stance: _t("平台可调"), special: [_t("跨服务商的模型表，可自由挑选"), _t("推理强度随模型提供")], details: [[_t("来源"), _t("Pi 模型表与各服务商配置")], [_t("默认"), _t("新建会话时用所选模型；运行时不另设默认")]] },
      { special: [_t("模型由 Codex 上报"), _t("可用范围随 ChatGPT 订阅变化")], details: [[_t("来源"), _t("Codex app-server 上报的模型列表")], [_t("强度"), _t("按所选模型提供的推理强度档位")]] },
      { special: [_t("Claude 系列模型"), _t("可用范围随订阅或账号变化")], details: [[_t("来源"), _t("Claude Agent SDK 上报的模型列表")], [_t("强度"), _t("按所选模型提供的推理强度档位")]] }
    ]
  },
  {
    name: _t("上下文管理（组装/压缩/查询）"),
    basic: [_t("沿原会话续聊"), _t("变长自动压缩"), _t("可手动压缩"), _t("压缩后可回查历史"), _t("角色设定附加到系统提示")],
    cells: [
      {
        stance: _t("平台可调"),
        special: [_t("压缩松紧可调（输出预留、近期保留量）"), _t("自动压缩可开关"), _t("沿活动分支续聊"), _t("直接读记录文件回查")],
        details: [
          [_t("角色设定"), "--append-system-prompt"],
          [_t("压缩"), _t("RPC compact（手动）、set_auto_compaction（自动开关）")],
          [_t("参数"), _t("compaction.reserveTokens（输出预留）、compaction.keepRecentTokens（近期保留量）")],
          [_t("回查"), _t("会话 JSONL、read / grep")]
        ]
      },
      {
        stance: _t("原生托管"),
        special: [_t("压缩全交给 Codex，平台不设阈值"), _t("平台只记录压缩事件"), _t("靠线程历史 + 搜索回查")],
        details: [
          [_t("角色设定"), "developerInstructions"],
          [_t("续聊"), "thread/resume"],
          [_t("压缩"), _t("thread/compact/start（手动）、thread/compacted（完成事件）")],
          [_t("回查"), _t("thread/read、命令执行 / rg")]
        ]
      },
      {
        stance: _t("自动 + 手动"),
        special: [_t("自动压缩 + 手动 /compact 并存"), _t("每轮重新接上原会话"), _t("压缩位置只记在事件里")],
        details: [
          [_t("角色设定"), "Options.systemPrompt（preset + append）"],
          [_t("续聊"), _t("resume（每轮调用）")],
          [_t("压缩"), _t("/compact（手动）、compact_boundary（边界事件）")],
          [_t("回查"), _t("getSessionMessages、Read / Grep、会话 JSONL")]
        ]
      }
    ]
  },
  {
    name: _t("权限管理"),
    basic: [_t("执行受权限边界约束"), _t("需要时请你审批")],
    cells: [
      { special: [_t("规则判断 + 进程沙箱 + 平台审批")], details: [[_t("机制"), _t("permission-system、macOS Seatbelt、平台审批")]] },
      { special: [_t("原生文件沙箱 + 审批策略")], details: [[_t("机制"), _t("sandbox、approval policy、工具权限")]] },
      { special: [_t("原生权限规则，与平台审批衔接"), _t("实际边界随会话模式变化")], details: [[_t("机制"), "permission mode、Agent SDK canUseTool"]] }
    ]
  },
  {
    name: _t("文件与代码操作"),
    basic: [_t("读取、搜索、修改文件"), _t("执行命令"), _t("受权限模式约束")],
    cells: [
      { special: [], details: [[_t("工具"), "read / grep / find / ls / write / edit / bash"]] },
      { special: [_t("以补丁方式改文件"), _t("工具名随接口变化")], details: [[_t("工具"), _t("命令执行、apply_patch、rg")]] },
      { special: [], details: [[_t("工具"), "Read / Glob / Grep / Write / Edit / Bash"]] }
    ]
  },
  {
    name: _t("搜索和抓取"),
    basic: [_t("联网查资料"), _t("读取网页")],
    cells: [
      { special: [_t("由平台检索服务或搜索扩展提供"), _t("未装配则不可用")], details: [[_t("工具"), _t("平台联网检索（Brave Search / Firecrawl）、搜索扩展")]] },
      { special: [_t("原生联网搜索"), _t("受网络策略和审批约束")], details: [[_t("工具"), _t("内置联网搜索、网页读取（名称随版本变化）")]] },
      { special: [_t("原生联网搜索"), _t("可按工具或域名收紧权限")], details: [[_t("工具"), "WebSearch / WebFetch"]] }
    ]
  },
  {
    name: _t("浏览器自动化测试"),
    basic: [_t("运行项目测试")],
    cells: [
      { special: [_t("有专用通道：列出并运行测试"), _t("也可用命令跑其他测试")], details: [[_t("测试通道"), "Playwright Test：test_list / test_run"], [_t("其他"), "bash"]] },
      { special: [_t("命令跑测试，再用浏览器工具检查交互"), _t("依赖项目测试环境")], details: [[_t("工具"), _t("命令执行工具、项目测试框架、浏览器工具")]] },
      { special: [_t("命令跑测试"), _t("浏览器测试依赖服务和项目环境")], details: [[_t("工具"), _t("Bash、项目测试框架")]] }
    ]
  },
  {
    name: _t("浏览器操作"),
    basic: [_t("观察和操作网页"), _t("依赖插件或服务已加载")],
    cells: [
      { special: [_t("可选隔离状态或专用持久状态")], details: [[_t("工具"), "Playwright MCP · browser_*"]] },
      { special: [_t("还能走电脑操作通道")], details: [[_t("工具"), "Browser / Chrome / Computer Use · cua_repl"]] },
      { special: [_t("需确认 Playwright 插件已启用")], details: [[_t("工具"), "Playwright MCP · browser_*"]] }
    ]
  },
  {
    name: _t("子 Agent / 任务委派"),
    basic: [_t("把子任务委派出去"), _t("接收状态和结果")],
    basicFor: "Codex、Claude Code",
    cells: [
      { special: [_t("暂无，当前装配未接入委派入口")], details: [[_t("工具"), _t("无专用委派入口")]] },
      { special: [_t("子 Agent 使用独立上下文"), _t("受会话配置和委派规则约束")], details: [[_t("工具"), _t("spawn_agent / send_message / wait_agent（名称随接口变化）")]] },
      { special: [_t("只读群聊等模式可能禁用")], details: [[_t("工具"), _t("Agent / Task、Agent SDK 任务事件")]] }
    ]
  },
  {
    name: _t("长期记忆"),
    basic: [_t("跨会话保留信息")],
    cells: [
      { special: [_t("结构化记忆，可增删改查"), _t("需装配记忆存储，仅适用于普通 pi-ask")], details: [[_t("工具"), "pi-hermes-memory：memory_add / memory_replace / memory_remove / memory_search"]] },
      { special: [_t("原生记忆机制 + 本地文件"), _t("加载和更新受配置、权限约束")], details: [[_t("工具"), _t("memories、MEMORY.md、文件读写工具")]] },
      { special: [_t("靠项目记忆文件"), _t("自动加载和写入需在目标会话确认")], details: [[_t("工具"), "memory/MEMORY.md、Read / Write / Edit"]] }
    ]
  }
];

// 浮层挂在 body 上：表格容器是横向滚动区，放在格子里会被裁掉。
// 2026-10-26 起 PC 端也改为点击触发（不再悬停弹出）：开 / 关只由点按触发区、「关闭」按钮、
// 点击浮层外或 Esc 决定，指针移进移出不再改变状态，避免鼠标划过表格时浮层闪现。
let capabilityPop = null;
let capabilityPopOwner = null;
let capabilityPopIgnoreFocus = false;
let capabilityPopSide = null;
let capabilityPopCell = null;

function capabilityLayer() {
  if (capabilityPop?.isConnected) return capabilityPop;
  capabilityPop = h("div", { class: "resource-capability-pop", id: "resource-capability-pop", role: "dialog", "aria-label": _t("运行时能力详情"), hidden: true });
  document.body.append(capabilityPop);
  return capabilityPop;
}

/** 收起浮层并清空内容；restoreFocus 用于「关闭」按钮和 Esc，把焦点还给触发按钮且不因此重新弹出 */
function closeCapabilityPop(restoreFocus = false) {
  const owner = capabilityPopOwner;
  if (capabilityPopOwner) capabilityPopOwner.setAttribute("aria-expanded", "false");
  capabilityPopOwner = null;
  capabilityPopCell = null;
  capabilityPopSide = null;
  if (capabilityPop) { capabilityPop.hidden = true; capabilityPop.replaceChildren(); }
  if (restoreFocus && owner) {
    capabilityPopIgnoreFocus = true;
    owner.focus({ preventScroll: true });
    capabilityPopIgnoreFocus = false;
  }
}

/** 浮层放在格子外（上 / 下），不遮住触发区域 */
function placeCapabilityPop(layer, cell, anchor) {
  const margin = 12;
  const cellRect = cell.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();
  layer.style.left = "0px"; layer.style.top = "0px"; layer.style.visibility = "hidden";
  const size = layer.getBoundingClientRect();
  const maxLeft = Math.max(margin, window.innerWidth - size.width - margin);
  layer.style.left = `${Math.round(Math.min(Math.max(anchorRect.left - 8, margin), maxLeft))}px`;
  const fitsAbove = cellRect.top - size.height - 8 >= margin;
  const fitsBelow = cellRect.bottom + 8 + size.height <= window.innerHeight - margin;
  // 已经选定的一侧只要还放得下就保持，避免滚动时来回翻面
  let side = capabilityPopSide;
  if (side === "above" && !fitsAbove) side = null;
  if (side === "below" && !fitsBelow) side = null;
  side ||= fitsBelow ? "below" : fitsAbove ? "above" : null;
  capabilityPopSide = side;
  const top = side === "above" ? cellRect.top - size.height - 8
    : side === "below" ? cellRect.bottom + 8
    : Math.min(Math.max(cellRect.bottom + 8, margin), Math.max(margin, window.innerHeight - size.height - margin));
  layer.style.top = `${Math.round(Math.max(margin, top))}px`;
  layer.style.visibility = "";
}

function openCapabilityPop(button, cellEl, row, cell, runtimeLabel, tone, index) {
  const layer = capabilityLayer();
  if (capabilityPopOwner !== button) {
    if (capabilityPopOwner) capabilityPopOwner.setAttribute("aria-expanded", "false");
    const nodes = [
      h("div", { class: "resource-capability-pop-head" },
        h("strong", {}, row.name),
        h("div", { class: "resource-capability-pop-head-actions" },
          h("span", { class: "muted small" }, runtimeLabel),
          h("button", {
            type: "button", class: "resource-capability-pop-close", "aria-label": _t("关闭能力详情"), title: _t("关闭"),
            onclick: (event) => { event.stopPropagation(); closeCapabilityPop(true); }
          }, "×"))),
      cell.stance ? h("div", { class: "resource-capability-stance", "data-tone": tone }, cell.stance) : null,
      h("dl", { class: "resource-capability-pop-facts" }, cell.details.map(([label, text]) => [h("dt", {}, label), h("dd", {}, text)])),
      // 具体模型清单也收进浮层，格子里只留数量与新建默认摘要
      row.models ? renderModelsDetail(RUNTIME_CAPABILITY_KINDS[index]) : null
    ];
    layer.replaceChildren(...nodes.filter(Boolean));
  }
  capabilityPopOwner = button;
  capabilityPopCell = cellEl;
  button.setAttribute("aria-expanded", "true");
  layer.hidden = false;
  placeCapabilityPop(layer, cellEl, button);
}

function renderCapabilityCell(row, cell, index) {
  const runtimeLabel = RUNTIME_CAPABILITY_LABELS[index];
  const tone = RUNTIME_CAPABILITY_TONE[RUNTIME_CAPABILITY_KINDS[index]];
  const button = h("button", {
    type: "button", class: "resource-capability-detail", "aria-expanded": "false",
    "aria-controls": "resource-capability-pop",
    "aria-label": _t("{name} · {runtimeLabel}：指令与接口{v3}", { name: row.name, runtimeLabel, v3: row.models ? _t("与模型清单") : "" })
  }, _t("详情"));
  const show = () => openCapabilityPop(button, td, row, cell, runtimeLabel, tone, index);
  // 再点一次同一个「详情」收起；点别的格子的「详情」直接换成那一格的内容
  let fromPointer = false;
  button.addEventListener("pointerdown", () => { fromPointer = true; });
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    fromPointer = false; // 已经由 click 处理，别再让下一次键盘 focus 被当成鼠标点按
    if (capabilityPopOwner === button) { closeCapabilityPop(); return; }
    show();
  });
  // 只有键盘焦点（Tab）才顺带弹出；鼠标点按走上面的 click，否则 focus 会先把浮层打开又立刻被 click 收起
  button.addEventListener("focus", () => {
    const viaPointer = fromPointer;
    fromPointer = false;
    if (viaPointer || capabilityPopIgnoreFocus) return;
    show();
  });
  const td = h("td", { class: "resource-capability-cell", "data-runtime": RUNTIME_CAPABILITY_KINDS[index] },
    h("div", { class: "resource-capability-section-label" }, _t("特色能力")),
    cell.stance ? h("div", { class: "resource-capability-stance", "data-tone": tone }, cell.stance) : null,
    cell.special.length
      ? h("ul", { class: "resource-capability-list" }, cell.special.map((text) => h("li", {}, text)))
      : h("p", { class: "resource-capability-none muted small" }, "—"),
    row.models ? renderModelsExtra(RUNTIME_CAPABILITY_KINDS[index]) : null,
    button);
  // 触屏上整个格子都可以点开 / 点收（手指点「详情」太窄）；PC 与键盘走「详情」按钮和焦点，不再悬停弹出
  if (window.matchMedia?.("(pointer: coarse)").matches) {
    td.addEventListener("click", (event) => {
      if (event.target.closest?.("button")) return;
      if (capabilityPopOwner === button) { closeCapabilityPop(); return; }
      show();
    });
  }
  return td;
}

/* ------------------------------ 支持模型一行 + 新建会话默认配置 ------------------------------ */
// 第一行列出各运行时上报的模型；每列有「设置默认」入口，把新建会话的模型 / 推理强度 / 审批模式存在服务端。
// 新建页优先用这台浏览器里你最近一次的选择，没有才用这里的服务端默认（见 runtime.js rtDraftValue）。

/** 服务端保存的新建默认摘要：模型 · 强度 · 审批（空项显示为运行时默认） */
function modelDefaultsSummary(p, d) {
  const mo = rtModelOption(p, d.model);
  const perm = (p?.permissionOptions || []).find((x) => x.id === d.permissionMode);
  return [d.model ? (mo?.label || d.model) : _t("默认模型"), d.effort ? (RT_EFFORT[d.effort] || d.effort).split("（")[0] : _t("默认强度"), perm ? rtPermissionShort(perm) : d.permissionMode || _t("默认审批")].join(" · ");
}
function openDefaultsEditor(kind, p) {
  const cur = ui.rt.settings?.defaultSessionByRuntime?.[kind];
  const sel = rtSelectableModels(kind, p);
  const options = p?.permissionOptions || [];
  const fallbackPerm = options.some((x) => x.id === rtDefaultPermission(kind)) ? rtDefaultPermission(kind) : (options[0]?.id ?? rtDefaultPermission(kind));
  const draft = { kind, model: cur?.model ?? "", effort: cur?.effort ?? "", permissionMode: cur?.permissionMode || fallbackPerm };
  if (draft.model && !sel.models.some((m) => m.id === draft.model)) { draft.model = ""; draft.effort = ""; }
  if (!draft.model && !sel.defaultAllowed && sel.models.length) draft.model = sel.models[0].id;
  ui.rt.defaultsDraft = draft; ui.rt.defaultsError = "";
  renderMain();
}
async function saveDefaults(draft, clear) {
  const kind = draft.kind;
  ui.rt.defaultsBusy = kind; ui.rt.defaultsError = ""; renderMain();
  try {
    ui.rt.settings = await api(`/api/runtime-profiles/${kind}/session-defaults`, { method: "PUT", body: JSON.stringify({ defaults: clear ? null : { model: draft.model, effort: draft.effort, permissionMode: draft.permissionMode } }) });
    if (typeof rtWriteCache === "function") rtWriteCache();
    ui.rt.defaultsDraft = null;
    announce(clear ? _t("{v1} 新建默认配置已清除", { v1: RT_KIND[kind] }) : _t("{v1} 新建默认配置已保存", { v1: RT_KIND[kind] }));
  } catch (e) { ui.rt.defaultsError = e.message; }
  ui.rt.defaultsBusy = ""; renderMain();
}

/** 默认配置编辑器：整行铺开，放在「支持模型」一行下面 */
function renderDefaultsEditorRow() {
  const draft = ui.rt.defaultsDraft;
  const kind = draft.kind;
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === kind);
  const sel = rtSelectableModels(kind, p);
  const mo = rtModelOption(p, draft.model);
  const permissions = p?.permissionOptions?.length ? p.permissionOptions : [{ id: draft.permissionMode, label: draft.permissionMode }];
  const busy = ui.rt.defaultsBusy === kind;
  const saved = ui.rt.settings?.defaultSessionByRuntime?.[kind];
  return h("tr", { class: "resource-capability-defaults-row" },
    h("th", { scope: "row" }, _t("新建默认配置")),
    h("td", { colspan: String(RUNTIME_CAPABILITY_LABELS.length), class: "resource-capability-defaults-cell" },
      h("div", { class: "resource-defaults-editor", role: "group", "aria-label": _t("{v1} 新建会话默认配置", { v1: RT_KIND[kind] }) },
        h("div", { class: "resource-defaults-title" }, h("strong", {}, _t("{v1} 的新建会话默认配置", { v1: RT_KIND[kind] })),
          h("span", { class: "muted small" }, _t("只在这台浏览器没有你最近一次选择时使用；你在新建页改过的项以你的选择为准。"))),
        h("div", { class: "resource-defaults-fields" },
          h("label", {}, h("span", {}, _t("模型")),
            h("select", { "aria-label": _t("默认模型"), "data-key": "rt-defaults-model", disabled: busy, onchange: (ev) => { draft.model = ev.target.value; const m = rtModelOption(p, draft.model); if (!m || !(m.efforts || []).includes(draft.effort)) draft.effort = ""; renderMain(); } },
              sel.defaultAllowed ? h("option", { value: "", selected: !draft.model }, _t("运行时默认模型")) : null,
              sel.models.map((m) => h("option", { value: m.id, selected: draft.model === m.id }, m.label)))),
          h("label", {}, h("span", {}, _t("推理强度")),
            h("select", { "aria-label": _t("默认推理强度"), "data-key": "rt-defaults-effort", disabled: busy || !(mo?.efforts || []).length, onchange: (ev) => { draft.effort = ev.target.value; } },
              h("option", { value: "", selected: !draft.effort }, rtDefaultEffortLabel(mo)),
              (mo?.efforts || []).map((e) => h("option", { value: e, selected: draft.effort === e }, `${RT_EFFORT[e] || e}（${e}）`)))),
          h("label", {}, h("span", {}, _t("审批模式")),
            h("select", { "aria-label": _t("默认审批模式"), "data-key": "rt-defaults-permission", disabled: busy, onchange: (ev) => { draft.permissionMode = ev.target.value; } },
              permissions.map((x) => h("option", { value: x.id, selected: draft.permissionMode === x.id, title: x.detail || "" }, x.label))))),
        ui.rt.defaultsError ? h("p", { class: "field-error small", role: "alert" }, ui.rt.defaultsError) : null,
        h("div", { class: "resource-defaults-actions" },
          h("button", { type: "button", class: "btn small primary", "data-key": "rt-defaults-save", disabled: busy || (!draft.model && !sel.defaultAllowed), onclick: () => saveDefaults(draft, false) }, busy ? _t("保存中…") : _t("保存")),
          h("button", { type: "button", class: "btn small", disabled: busy, onclick: () => { ui.rt.defaultsDraft = null; ui.rt.defaultsError = ""; renderMain(); } }, _t("取消")),
          saved ? h("button", { type: "button", class: "btn-link small", disabled: busy, onclick: () => saveDefaults(draft, true) }, _t("清除默认")) : null))));
}

/** 具体模型清单：不占表格格子，放进「支持模型」一行的详情浮层里 */
function renderModelsDetail(kind) {
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === kind);
  if (!p) return h("p", { class: "muted small" }, ui.rt.profiles ? _t("还没检查连接，先到「运行时」页检查") : _t("读取中…"));
  const allowed = ui.rt.settings?.enabledModelsByRuntime?.[kind];
  const saved = ui.rt.settings?.defaultSessionByRuntime?.[kind];
  const off = (m) => allowed && !allowed.includes(m.id);
  return h("section", { class: "resource-capability-pop-models" },
    h("div", { class: "resource-capability-section-label" }, _t("当前上报 {length} 个模型", { length: p.models.length })),
    p.models.length
      ? h("div", { class: "resource-model-chips" }, p.models.map((m) => h("span", { class: `rt-chip${saved?.model === m.id ? " default" : ""}${off(m) ? " off" : ""}`, title: `${m.id}${off(m) ? _t("（运行时配置里未勾选，新建会话不可选）") : ""}` }, m.label, saved?.model === m.id ? h("span", { class: "rt-chip-tag" }, _t("默认")) : null)))
      : h("p", { class: "muted small" }, _t("未读取到")));
}

/** 「支持模型」一行里每个运行时的实时部分：上报模型数量 + 新建默认配置入口（接在特色能力下面） */
function renderModelsExtra(kind) {
  const control = !!ui.rt.access?.control;
  const editing = ui.rt.defaultsDraft?.kind;
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === kind);
  if (!p) return h("p", { class: "muted small" }, ui.rt.profiles ? _t("还没检查连接，先到「运行时」页检查") : _t("读取中…"));
  const saved = ui.rt.settings?.defaultSessionByRuntime?.[kind];
  return h("div", { class: "resource-model-live" },
    // 模型名字太多，主体只留数量（具体清单在「详情」里）
    h("div", { class: "resource-capability-section-label" }, p.models.length ? _t("当前上报 {length} 个模型", { length: p.models.length }) : _t("当前上报 0 个模型")),
    h("div", { class: "resource-model-default small" },
      h("span", { class: "muted" }, saved ? _t("新建默认：{v1}", { v1: modelDefaultsSummary(p, saved) }) : _t("新建默认：沿用上次选择")),
      control ? h("button", { type: "button", class: "btn-link small", "data-key": `rt-defaults-edit-${kind}`, "aria-expanded": String(editing === kind), "aria-label": _t("设置 {v1} 的新建会话默认配置", { v1: RT_KIND[kind] }), onclick: () => { if (editing === kind) { ui.rt.defaultsDraft = null; renderMain(); } else openDefaultsEditor(kind, p); } }, editing === kind ? _t("收起设置") : _t("设置默认")) : null));
}

function renderRuntimeCapabilities() {
  const rows = RUNTIME_CAPABILITY_ROWS;
  const block = h("div", { class: "resource-capability-block" },
    // 需要横向滚动时真正的表头会跟着滚走；这里放一份只用于显示的副本，吸在顶栏下面
    h("div", { class: "resource-capability-pinned", "aria-hidden": "true" }, h("div", { class: "resource-capability-pinned-scroll" })),
    h("div", { class: "resource-capability-scroll", role: "region", "aria-label": _t("运行时能力对比，可横向滚动"), "aria-describedby": "runtime-capability-scroll-hint", tabindex: "0" },
      h("table", { class: "resource-capability-table", "aria-label": _t("运行时能力对比") },
        h("thead", {}, h("tr", {}, [_t("能力"), ...RUNTIME_CAPABILITY_LABELS].map((label, i) => h("th", { scope: "col", ...(i ? { "data-runtime": RUNTIME_CAPABILITY_KINDS[i - 1] } : {}) }, label)))),
        rows.map((row) => h("tbody", { class: `resource-capability-group${row.models ? " resource-capability-models-group" : ""}` },
          h("tr", { class: "resource-capability-basic-row" },
            h("th", { scope: "row", rowspan: "2" }, row.name),
            h("td", { class: "resource-capability-basic", colspan: String(RUNTIME_CAPABILITY_LABELS.length) },
              h("div", { class: "resource-capability-basic-body" },
                h("div", { class: "resource-capability-section-label" }, _t("基础能力"), row.basicFor ? h("span", { class: "muted" }, `（${row.basicFor}）`) : null),
                h("ul", { class: "resource-capability-list" }, row.basic.map((text) => h("li", {}, text)))))),
          h("tr", { class: "resource-capability-special-row" },
            row.cells.map((cell, i) => renderCapabilityCell(row, cell, i))),
          row.models && ui.rt.defaultsDraft ? renderDefaultsEditorRow() : null)))));
  scheduleCapabilitySticky(block);
  const root = h("div", { class: "resource-runtime-capabilities" },
    h("h2", {}, _t("运行时能力对比")),
    h("p", { class: "muted small" }, _t("资源页未绑定具体会话，以下为机制与工具说明，不代表当前会话实际可用。")),
    h("p", { class: "muted small resource-capability-hint", id: "runtime-capability-scroll-hint" }, _t("左右滑动查看三个运行时，左侧能力名称固定。")),
    h("p", { class: "muted small resource-capability-detail-hint" }, _t("每行先列三者共有的基础能力，再分列各自的特色能力；点按「详情」查看指令、接口与模型清单，再点一次、点浮层外或点「关闭」收起。")),
    block,
    h("p", { class: "muted small" }, _t("普通会话首轮附平台技能目录，技能正文按需读取；项目、角色、评估与群聊只读会话的注入范围另受规则约束。历史记录可用于回查，不等于每轮全部送入模型。")),
    h("p", { class: "muted small" }, _t("记忆用于跨会话保留信息；上下文压缩用于当前会话变长后继续工作。表中的原生命令、接口与事件用于说明机制，不表示平台提供对应操作按钮。工具名称随 runtime 版本和接入方式变化。")));
  // 从新建页的「运行时能力对比 →」跳来：滚到这张表（只滚一次）
  if (ui.resourceScrollTo === "capabilities") {
    ui.resourceScrollTo = "";
    requestAnimationFrame(() => root.scrollIntoView?.({ block: "start" }));
  }
  return root;
}

/* 能力对比表头吸顶。
 * 表格放得下时：外层不建横向滚动区，表头用 sticky 吸在顶栏下面（相对文档滚动）。
 * 放不下时（手机）：横向滚动区本身会成为 sticky 的参照，表头吸不住；改用一份同步滚动的表头副本。 */
let capabilityStickyAbort = null;
function scheduleCapabilitySticky(block) {
  if (typeof requestAnimationFrame !== "function") return;
  requestAnimationFrame(() => { if (block.isConnected) setupCapabilitySticky(block); });
}
function setupCapabilitySticky(block) {
  const scroller = block.querySelector(".resource-capability-scroll");
  const table = scroller?.querySelector("table");
  const thead = table?.tHead;
  const pinned = block.querySelector(".resource-capability-pinned");
  const pinScroll = pinned?.querySelector(".resource-capability-pinned-scroll");
  if (!scroller || !thead || !pinned || !pinScroll) return;
  capabilityStickyAbort?.abort();
  const ac = new AbortController();
  capabilityStickyAbort = ac;
  // --topbar-h 可能是 calc(...)，用一个小探针让浏览器算成像素；没有顶栏时与 CSS 的 49px 回退一致
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;top:var(--topbar-h, 49px);left:0;width:0;height:0;visibility:hidden;pointer-events:none";
  block.append(probe);
  const topbar = () => parseFloat(getComputedStyle(probe).top) || 0;
  // 手机上资源页的筛选条也是 sticky 的；表头要吸在它下面，不能叠上去
  const filters = block.closest(".resources")?.querySelector(".resource-filters");
  const stickyTop = () => filters && getComputedStyle(filters).position === "sticky"
    ? parseFloat(getComputedStyle(filters).top) + filters.getBoundingClientRect().height
    : topbar();
  let cloneWidth = 0;
  const build = () => {
    const tableWidth = table.getBoundingClientRect().width;
    if (Math.abs(tableWidth - cloneWidth) < 1 && pinScroll.firstChild) return;
    cloneWidth = tableWidth;
    const head = document.createElement("thead");
    const row = document.createElement("tr");
    for (const th of thead.rows[0].cells) {
      const cell = th.cloneNode(true);
      cell.style.width = `${th.getBoundingClientRect().width}px`;
      row.append(cell);
    }
    head.append(row);
    const clone = document.createElement("table");
    clone.className = "resource-capability-table resource-capability-pinned-table";
    clone.setAttribute("aria-hidden", "true");
    clone.style.width = `${tableWidth}px`;
    clone.append(head);
    pinScroll.style.height = `${thead.getBoundingClientRect().height}px`;
    pinScroll.replaceChildren(clone);
  };
  const sync = () => {
    // 表头副本只在需要横向滚动时出现；屏够宽时表头副本不需要存在，原表头自己 sticky
    const scrollable = getComputedStyle(scroller).overflowX !== "visible";
    const wide = scrollable && scroller.scrollWidth > scroller.clientWidth + 1;
    if (!wide) { pinned.classList.remove("is-stuck"); return; }
    build();
    pinScroll.style.height = `${thead.getBoundingClientRect().height}px`;
    pinScroll.scrollLeft = scroller.scrollLeft;
    const head = thead.getBoundingClientRect();
    const bottom = scroller.getBoundingClientRect().bottom;
    const top = stickyTop();
    pinned.style.top = `${top}px`;
    pinned.classList.toggle("is-stuck", head.top < top && bottom > top + head.height);
  };
  window.addEventListener("scroll", sync, { passive: true, capture: true, signal: ac.signal });
  window.addEventListener("resize", sync, { signal: ac.signal });
  scroller.addEventListener("scroll", sync, { passive: true, signal: ac.signal });
  // 首次渲染时字体 / 表格宽度可能还没定下来，用 ResizeObserver 在尺寸稳定后再校一次
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(sync);
    ro.observe(scroller);
    ro.observe(table);
    if (filters) ro.observe(filters);
    ac.signal.addEventListener("abort", () => ro.disconnect());
  }
  // 只有需要横向滚动（窄屏）时才需要副本；宽屏不往 DOM 里放第二张表
  sync();
  requestAnimationFrame(sync);
}

// 浮层的关闭方式对所有格子共用一次
if (typeof document !== "undefined" && !globalThis.__capabilityPopBound) {
  globalThis.__capabilityPopBound = true;
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !capabilityPopOwner) return;
    // 关闭后把焦点还给触发按钮，但不能因此又弹出来
    closeCapabilityPop(true);
  });
  document.addEventListener("pointerdown", (event) => {
    if (!capabilityPopOwner) return;
    if (capabilityPopOwner.contains(event.target) || capabilityPop?.contains(event.target)) return;
    closeCapabilityPop();
  }, true);
  document.addEventListener("scroll", () => {
    if (!capabilityPopOwner || !capabilityPopCell) return;
    placeCapabilityPop(capabilityLayer(), capabilityPopCell, capabilityPopOwner);
  }, true);
  window.addEventListener("resize", () => {
    if (!capabilityPopOwner || !capabilityPopCell) return;
    placeCapabilityPop(capabilityLayer(), capabilityPopCell, capabilityPopOwner);
  });
}

// 原先的「本机用户级配置」清单已删除（c753c7f），这一节只剩能力对比：
// 由能力对比自己的标题当节标题，不再在它上面留一个没有内容的「运行时配置」空壳标题。
function renderRuntimeConfigs(rc) {
  if (!rc) return null;
  return h("section", { class: "resource-section resource-runtimes", "aria-label": _t("运行时能力对比") },
    renderRuntimeCapabilities());
}

/* ------------------------------ v3.12：DeepSeek token 消耗 ------------------------------ */
// DeepSeek 的消耗统计（按应用/功能占比、趋势、热力图）已经搬到统计应用（#/stats/cost）。
// 详情浮层里只保留入口：今日 / 昨日的 token 与金额，点一下就跳到统计应用；再加价格与口径说明（它属于这个资源本身）。
const DS_SERVICE = "model:deepseek";
const DS_STATS_HREF = "#/stats/cost?m=tokens&focus=trend";

function dsMoney(cost) {
  return cost ? `${dsUsd(cost.total)}${cost.partial ? _t(" 起") : ""}` : "—";
}

/** 单独一个金额：带币种标，避免被当成人民币或余额。 */
function dsUsd(value) {
  if (value == null || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const digits = Math.abs(n) >= 1 ? 2 : Math.abs(n) >= 0.01 ? 3 : 4;
  return `US$${n.toFixed(digits)}`;
}

/** 价格、来源与统计口径：留在资源详情里，不属于统计应用。 */
function renderDeepSeekUsage(u) {
  if (!u) return null;
  const details = h("details", { class: "resource-reading-notes muted small ds-reading-notes" },
    h("summary", {}, _t("价格、来源与统计口径")),
    h("p", {}, _t("价格版本 {v1}（{v2}，{v3}）：{v4}", { v1: u.price?.version || _t("未知"), v2: u.price?.currency || "USD", v3: u.price?.unit || _t("每百万 token"), v4: (u.price?.models || []).map((m) => _t("{label} 峰时 输入 US${input} / 输出 US${output} / 缓存读 US${cacheRead} / 缓存写 US${cacheWrite}{v6}", { label: m.label, input: m.input, output: m.output, cacheRead: m.cacheRead, cacheWrite: m.cacheWrite, v6: m.offPeak ? _t("，波谷 输入 US${input} / 输出 US${output} / 缓存读 US${cacheRead}", { input: m.offPeak.input, output: m.offPeak.output, cacheRead: m.offPeak.cacheRead }) : "" })).join("；") || _t("未登记") })),
    h("p", {}, u.price?.peakRule ? _t("计费时段：{peakRule}。", { peakRule: u.price.peakRule }) : _t("计费时段未登记：金额一律按峰时价估算。")),
    h("p", {}, _t("平台账本 {v1} 次调用{v2}；Pi 受管会话 {v3} 个有 DeepSeek 用量。更新时间 {v4}（{v5}）。", { v1: compactNumber(u.coverage?.ledgerCalls || 0), v2: u.coverage?.ledgerSince ? _t("，最早 {v1}", { v1: when(u.coverage.ledgerSince) }) : "", v3: compactNumber(u.coverage?.runtimeSessionsWithDeepSeek || 0), v4: when(u.generatedAt), v5: u.timeZone || _t("本机时区") })),
    h("ul", {}, (u.notes || []).map((n) => h("li", {}, n))));
  return h("section", { class: "resource-deepseek ds-usage", "aria-label": _t("DeepSeek 价格与口径") }, details);
}

/** DeepSeek 详情浮层顶部的统计入口：今日 / 昨日的 token 与金额；点一张卡跳到统计应用看占比、趋势和热力图。 */
function renderDeepSeekStats(u) {
  if (!u?.ranges) return null;
  const tile = (id) => {
    const r = u.ranges[id];
    if (!r) return null;
    const t = r.totals || {};
    return h("a", {
      class: "ds-stat ds-stat-tile", href: DS_STATS_HREF, "data-ds-tile": id,
      "aria-label": _t("{label} DeepSeek 消耗，在统计应用查看详情", { label: r.label }),
      // 浮层是模态的：先关掉它，再让链接跳转
      onclick: () => closeResourceDrawer(false)
    },
      h("span", { class: "ds-stat-label" }, `${r.label}${r.from ? ` · ${r.from.slice(5)}` : ""}`),
      h("strong", { class: "ds-stat-value" }, _t("{v1} token", { v1: compactNumber(t.totalTokens || 0) }), h("span", { class: "ds-stat-money" }, dsMoney(t.cost))),
      h("span", { class: "ds-stat-sub" }, _t("{v1} 次调用 · 点击查看统计", { v1: compactNumber(t.calls || 0) })));
  };
  return h("div", { class: "ds-stats-module", role: "group", "aria-label": _t("DeepSeek 消耗统计") },
    h("div", { class: "ds-stats-head" },
      h("strong", {}, _t("DeepSeek 消耗")),
      h("a", { class: "ds-stats-link", href: DS_STATS_HREF, onclick: () => closeResourceDrawer(false) }, _t("统计应用 ›"))),
    h("p", { class: "muted small ds-stats-note" }, _t("估算金额（USD）。按应用 / 功能的占比、日趋势和月度热力图都在统计应用里。")),
    h("div", { class: "ds-summary ds-stats-tiles" }, tile("today"), tile("yesterday")));
}

/* ------------------------------ 详情：右侧浮层 ------------------------------ */
// 点「详情」不再在列表里展开，而是拉起右侧浮层（手机铺满整屏，和文件预览同一套交互）：
// 头部是服务名 + 状态 + 刷新 / 关闭，正文是该服务的凭据、使用位置、余额来源；DeepSeek 还带今日/昨日统计和消耗明细。
let resourceDrawer = null;

function closeResourceDrawer(restoreFocus = true) {
  const d = resourceDrawer;
  if (!d) return;
  resourceDrawer = null;
  try { d.dialog.close(); } catch { /* 已关闭 */ }
  d.dialog.remove();
  if (restoreFocus && d.trigger?.isConnected) d.trigger.focus();
}

function openResourceDrawer(service, trigger) {
  closeResourceDrawer(false);
  const dialog = h("dialog", { class: "resource-drawer", "aria-label": _t("资源详情") });
  dialog.addEventListener("cancel", (e) => { e.preventDefault(); closeResourceDrawer(); });
  // 点浮层外的遮罩关闭（dialog 自己没有内边距，点到它就是点在遮罩上）
  dialog.addEventListener("click", (e) => { if (e.target === dialog) closeResourceDrawer(); });
  resourceDrawer = { service, dialog, trigger };
  document.body.append(dialog);
  dialog.showModal();
  refreshResourceDrawer();
}

/** 按当前数据重画浮层内容，保留滚动位置；服务已不存在（被刷新掉）就关掉。 */
function refreshResourceDrawer() {
  const d = resourceDrawer;
  if (!d) return;
  const s = (ui.resources?.services || []).find((x) => x.service === d.service);
  if (!s) { closeResourceDrawer(false); return; }
  const [stateLabel, stateKind] = (s.infra ? RES_STATE_INFRA[s.state] : RES_STATE[s.state]) || [s.state, ""];
  const q = s.quota;
  const infra = s.infra;
  const canRefresh = q ? q.canRefresh : (s.balance?.source && s.credential?.configured);
  const refreshing = ui.resourceRefreshing === s.service;
  const refreshLabel = infra ? _t("状态") : q ? _t("额度") : _t("余额");
  const scroll = d.dialog.querySelector(".resource-drawer-body")?.scrollTop ?? 0;
  const head = h("header", { class: "resource-drawer-head" },
    h("div", { class: "resource-drawer-title" }, h("strong", { title: s.label }, s.label), badge(stateLabel, stateKind)),
    h("div", { class: "resource-drawer-tools" },
      probeButton(s, "btn small ghost"),
      canRefresh ? h("button", { type: "button", class: "btn small ghost", disabled: !!ui.resourceRefreshing, "aria-label": _t("刷新 {label} {refreshLabel}", { label: s.label, refreshLabel }), onclick: () => refreshResource(s) }, refreshing ? _t("正在读取…") : _t("刷新{refreshLabel}", { refreshLabel })) : null,
      h("button", { type: "button", class: "btn small ghost", "aria-label": _t("关闭"), onclick: () => closeResourceDrawer() }, _t("关闭"))),
    h("p", { class: "resource-drawer-sub muted small" }, infra
      ? `${s.credential?.configured ? _t("凭据已配置") : _t("凭据未配置")} · VEID ${infra.veid} · ${infra.nextDue ? _t("到期 {nextDue}{v2}", { nextDue: infra.nextDue, v2: infra.nextDueUnverified ? _t("（待核对）") : "" }) : _t("到期日待登记")}`
      : q
        ? _t("{v1}{v2} · 账户额度", { v1: s.credential?.configured ? _t("订阅登录") : _t("未登录"), v2: q.plan ? ` · ${q.plan}` : "" })
        : _t("{v1} · {length} 个使用位置", { v1: s.credential?.configured ? _t("凭据已配置") : _t("凭据未配置"), length: s.roles.length })));
  const body = h("div", { class: "resource-drawer-body" },
    ui.resourceMsg ? h("p", { class: "warn-text small", role: "status" }, ui.resourceMsg) : null,
    s.service === DS_SERVICE ? [renderDeepSeekStats(ui.resources?.deepseekUsage), renderDeepSeekUsage(ui.resources?.deepseekUsage)] : null,
    resourceDetailGrid(s));
  const panel = h("div", { class: "resource-drawer-panel" }, head, body);
  d.dialog.replaceChildren(panel);
  body.scrollTop = scroll;
  // 手机：按住头部往下拖关闭（与文件预览一致）
  if (typeof filePreviewSwipe === "function") filePreviewSwipe(head, panel, () => closeResourceDrawer());
}

// 换页（地址变化）时浮层不该留在新页面上
window.addEventListener("hashchange", () => closeResourceDrawer(false));

async function switchWebProvider(provider) {
  if (ui.resourceSwitching) return;
  const context = pageContext();
  ui.resourceSwitching = provider;
  ui.resourceMsg = "";
  renderMain();
  try {
    const result = await api("/api/resources/web-research/provider", { method: "POST", body: JSON.stringify({ provider }) });
    await loadResources();
    const option = result?.options?.find((o) => o.id === result.selected);
    const label = option ? option.label : _t("没有可用配置");
    if (contextCurrent(context)) ui.resourceMsg = provider === "auto" ? _t("已恢复自动选择：{label}", { label }) : _t("已切换到 {label}", { label });
  } catch (e) {
    if (contextCurrent(context)) ui.resourceMsg = _t("切换联网供应商失败：{message}", { message: e.message });
  } finally {
    ui.resourceSwitching = null;
    if (contextCurrent(context)) renderMain();
  }
}

function renderWebResearch(w, r, filter = "all") {
  const selected = w.options.find((o) => o.id === w.selected);
  const preferenceLabel = w.preference === "auto"
    ? _t("自动选择{v1}", { v1: selected ? _t("（当前 {label}）", { label: selected.label }) : _t("（没有可用配置）") })
    : _t("手动选择：{v1}", { v1: selected?.label ?? w.options.find((o) => o.id === w.preference)?.label ?? w.preference });
  const intro = h("section", { class: "resource-section resource-web-research", "aria-label": _t("联网检索供应商") },
    h("div", { class: "resource-provider-title" }, h("h2", {}, _t("联网检索供应商")), h("span", { class: "muted small" }, preferenceLabel)),
    h("p", { class: "muted small" }, _t("两套配置实现同一套 web.search / web.open 契约；手动选择保存在本机数据目录，切换后对之后新启动的联网调用生效。")),
    renderQuickProviderSwitch(w),
    w.error ? h("p", { class: "warn-text small" }, _t("当前选择无法解析：{error}", { error: w.error })) : null);
  return [intro, ...w.options.map((o) => {
    const list = r.services.filter((s) => (s.service === o.services.search || s.service === o.services.fetch) && (filter === "all" || s.kind === filter));
    if (!list.length) return null;
    const active = w.selected === o.id;
    const fixed = w.preference === o.id;
    const busy = ui.resourceSwitching === o.id;
    const action = fixed && active
      ? h("button", { class: "btn small", type: "button", disabled: true }, _t("当前使用"))
      : h("button", {
          class: "btn small", type: "button", disabled: !o.ready || !!ui.resourceSwitching,
          "aria-label": _t("切换到 {label}", { label: o.label }), onclick: () => switchWebProvider(o.id)
        }, busy ? _t("切换中…") : active ? _t("固定使用这一套") : _t("切换到这一套"));
    const head = h("div", { class: "resource-provider-head" },
      h("p", { class: o.ready ? "muted small" : "warn-text small" }, o.ready ? o.description : `${o.description} ${o.reason || ""}`.trim()),
      h("div", { class: "resource-actions" }, action));
    return resourceSection(o.label, list, head, `resource-provider-section${active ? " resource-provider-active" : ""}`);
  })].filter(Boolean);
}


/* ------------------------------ 拆分后的三个设置页区块 ------------------------------ */
// 设置 → 运行时接入 → 模型资源；能力增强 → 模型搜索增强；网络及设备 → 网络资源。
// 原来的完整资源页仍然保留在 #/resources（兼容旧链接），这里只取各类服务各自的读数与操作。

const MODEL_NAME_BY_SERVICE = { "model:deepseek": "DeepSeek", "model:openrouter": "OpenRouter" };
const QUOTA_KIND_COPY = {
  codex: { name: "OpenAI", sub: _t("ChatGPT 订阅") },
  "claude-code": { name: "Claude", sub: _t("Claude 订阅") },
  antigravity: { name: "Google", sub: _t("AI Pro 订阅") },
  qodercn: { name: "QoderCN", sub: _t("订阅") },
};
const SEARCH_MARKS = { brave: "BS", firecrawl: "FC", "deepseek-search": "DS", "deepseek-fetch": "DS" };

function resourceTime(iso) {
  if (!iso) return "";
  const date = new Date(String(iso).replace(" ", "T"));
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(_tlang(), { hour12: false, hour: "2-digit", minute: "2-digit" });
}
/** 相对今天的短时间：今天 12:40 / 昨日 12:40 / 其它日期沿用 MM-DD HH:mm。 */
function resourceWhenDay(iso) {
  if (!iso) return "";
  const date = new Date(String(iso).replace(" ", "T"));
  if (Number.isNaN(date.getTime())) return String(iso);
  const today = new Date();
  const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(today) - dayStart(date)) / 86400000);
  if (days === 0) return _t("今天 {v1}", { v1: resourceTime(iso) });
  if (days === 1) return _t("昨日 {v1}", { v1: resourceTime(iso) });
  return whenShort(iso);
}
function modelResourceName(s) {
  if (MODEL_NAME_BY_SERVICE[s.service]) return MODEL_NAME_BY_SERVICE[s.service];
  const quotaName = s.quota && QUOTA_KIND_COPY[s.quota.runtimeKind]?.name;
  if (quotaName) return quotaName;
  return String(s.label || s.service).replace(/（.*?）/g, "").replace(/^model:/, "").trim();
}
/** 模型行状态徽标：把「余额过期 / 凭据未验证」说清楚；额度可读的订阅行不重复放徽标。 */
function modelResourceBadge(s) {
  if (s.quota) {
    if (s.state === "quota-ok") return null;
    if (s.state === "quota-stale") return [_t("额度快照过期"), "warn"];
    return [_t("额度不可用"), "bad"];
  }
  if (s.state === "not-configured") return [_t("未配置"), "bad"];
  if (s.state === "configured-unverified") return [_t("凭据未验证"), "warn"];
  if (s.state === "stale") return [_t("余额过期"), "warn"];
  if (s.state === "last-failed") return [_t("余额读取失败"), "bad"];
  return RES_STATE[s.state] || [s.state, ""];
}
function modelResourceMetric(s) {
  const q = s.quota, b = s.balance || {};
  if (q) {
    const windows = resourceQuotaWindows(q);
    if (!q.available || !windows.length) return { label: _t("已用"), empty: q.available ? _t("尚未读取") : _t("无法获取"), muted: true };
    return { label: _t("已用"), chips: windows.map((w) => ({
      label: quotaShortLabel(w.label), text: quotaUsedPctText(w.usedPercent),
      warn: Number(w.usedPercent) >= 80
    })) };
  }
  const amount = primaryBalanceText(b);
  if (amount) return { label: _t("余额"), amount };
  return { label: _t("余额"), amount: b.status === "not-refreshed" ? _t("尚未读取") : _t("无法获取"), muted: true };
}
function renderModelResourceRow(s) {
  const q = s.quota, b = s.balance || {}, c = s.credential || {}, usage = s.usage || {};
  const badgeInfo = modelResourceBadge(s);
  const metric = modelResourceMetric(s);
  const name = modelResourceName(s);
  let sub = "";
  if (q) {
    const parts = [];
    const kind = QUOTA_KIND_COPY[q.runtimeKind];
    let kindText = kind?.sub || _t("订阅");
    if (q.runtimeKind === "qodercn" && q.plan) kindText = _t("{plan} 订阅", { plan: q.plan });
    parts.push(kindText);
    if (q.plan && q.runtimeKind !== "qodercn" && !kindText.toLowerCase().includes(String(q.plan).toLowerCase())) parts.push(_t("计划 {plan}", { plan: q.plan }));
    const windows = resourceQuotaWindows(q);
    if (q.available && windows.length > 2) parts.push(_t("另有 {v1} 个额度窗口", { v1: windows.length - 2 }));
    if (!q.available) parts.push(q.reason || _t("额度不可用"));
    parts.push(q.sampledAt ? _t("采样 {v1}", { v1: resourceTime(q.sampledAt) }) : _t("尚未采样"));
    sub = parts.filter(Boolean).join(" · ");
  } else {
    const parts = [];
    if (b.fetchedAt) parts.push(_t("{v1} 读取", { v1: resourceWhenDay(b.fetchedAt) }));
    else if (b.status === "not-refreshed") parts.push(_t("余额尚未读取"));
    else if (!c.configured) parts.push(_t("凭据未配置"));
    else if (s.state === "configured-unverified") parts.push(_t("凭据未验证"));
    parts.push(s.last ? _t("最近调用 {v1}", { v1: whenShort(s.last.at) }) : _t("还没有调用记录"));
    sub = parts.filter(Boolean).join(" · ");
  }
  const chips = metric.chips
    ? h("span", { class: "model-chips" }, metric.chips.map((chip) => h("span", { class: `model-chip${chip.warn ? " is-warn" : ""}` }, `${chip.label} `, h("b", {}, chip.text))))
    : h("span", { class: `model-amount${metric.muted ? " muted" : ""}` }, metric.empty || metric.amount);
  const metaParts = [];
  if (q) metaParts.push(q.runtimeKind === "qodercn" ? _t("额度按账户资源包分别计算，数字为已用比例") : _t("额度按账户窗口计算，数字为已用比例"));
  else {
    metaParts.push(_t("{v1} 次调用", { v1: Number(usage.calls || 0).toLocaleString() }));
    if (usage.tokens != null) metaParts.push(_t("{v1} token", { v1: compactNumber(usage.tokens) }));
    if (usage.failures) metaParts.push(_t("失败 {failures}", { failures: usage.failures }));
  }
  const refreshing = ui.resourceRefreshing === s.service;
  const canRefresh = q ? q.canRefresh : (b.source && c.configured);
  const warnRefresh = badgeInfo && badgeInfo[1] !== "ok";
  const actions = [];
  if (canRefresh && !q) actions.push(h("button", {
    type: "button", class: `model-action${warnRefresh ? " is-warn" : ""}`, disabled: !!ui.resourceRefreshing,
    "aria-label": _t("刷新 {name} 余额", { name }), onclick: () => refreshResource(s)
  }, refreshing ? _t("正在读取…") : _t("刷新余额")));
  actions.push(h("button", {
    type: "button", class: "model-action", "aria-haspopup": "dialog",
    "aria-label": _t("查看 {label} 详情", { label: s.label }), onclick: (event) => openResourceDrawer(s.service, event.currentTarget)
  }, _t("详情")));
  return h("article", { class: "model-row", "data-resource-service": s.service },
    h("div", { class: "model-row-top" },
      h("div", { class: "model-id" },
        h("div", { class: "model-name-line" },
          h("span", { class: "model-name" }, name),
          badgeInfo ? badge(badgeInfo[0], badgeInfo[1]) : null),
        h("p", { class: "model-sub" }, sub)),
      h("div", { class: "model-metric" },
        h("span", { class: "model-amount-label" }, metric.label),
        chips)),
    h("div", { class: "model-row-foot" },
      h("span", { class: "model-meta" }, metaParts.join(" · ")),
      h("span", { class: "model-actions" }, ...actions)));
}

function renderModelResourcesPanel() {
  const r = ui.resources;
  const models = (r?.services || []).filter((s) => s.kind === "model" && s.service !== "model:zhipu");
  const head = h("div", { class: "settings-group-head" },
    h("h2", { class: "settings-group-label" }, _t("模型资源")),
    h("span", { class: "connection-group-meta" }, _t("{length} 项 · 余额与订阅额度", { length: models.length })));
  const note = h("p", { class: "model-tab-note" }, _t("原「账户资源」里的模型账户移到这个页签；余额只在点「刷新余额」时读取，订阅额度按账户窗口显示已用比例。"));
  const error = ui.resourcesError ? h("div", { class: "error", role: "alert" }, ui.resourcesError) : null;
  const message = ui.resourceMsg ? h("p", { class: "warn-text small", role: "status" }, ui.resourceMsg) : null;
  if (!r) {
    return h("section", { class: "resource-model-panel", "aria-label": _t("模型资源") }, head, note, error, message,
      h("section", { class: "card settings-rows model-list", "aria-label": _t("模型账户") },
        h("div", { class: "settings-row" },
          h("p", { class: "muted small", role: "status", "aria-busy": ui.resourcesLoading ? "true" : null }, ui.resourcesLoading ? _t("正在读取模型资源…") : _t("还没有模型账户数据。")))));
  }
  const loadingNote = ui.resourcesLoading
    ? h("p", { class: "muted small", role: "status", "aria-busy": "true" }, _t("正在读取本机状态…"))
    : null;
  const foot = h("div", { class: "model-foot" },
    h("span", { class: "model-foot-meta" }, _t("更新于 {v1} · 余额与额度为最近一次读取结果", { v1: resourceTime(r.generatedAt) || when(r.generatedAt) })),
    h("button", { type: "button", class: "btn small", disabled: !!ui.resourcesLoading, onclick: () => loadResources() }, _t("重新读取本机状态")));
  return h("section", { class: "resource-model-panel", "aria-label": _t("模型资源") },
    head, note, error, message,
    h("section", { class: "card settings-rows model-list", "aria-label": _t("模型账户") },
      models.length ? models.map(renderModelResourceRow) : h("div", { class: "settings-row" }, h("p", { class: "muted small" }, _t("还没有模型账户。")))),
    foot, loadingNote);
}

/* ---------- 能力增强 → 模型搜索增强 ---------- */
function searchResourceBadge(s) {
  const b = s.balance || {};
  if (s.state === "not-configured") return [_t("未配置"), "bad"];
  if (s.state === "configured-unverified") return [_t("未验证"), "warn"];
  if (s.state === "last-failed") return [_t("最近调用失败"), "bad"];
  if (s.state === "stale") return b.status === "ok" ? [_t("已配置"), "ok"] : [_t("需处理"), "warn"];
  if (s.state === "last-ok") return [_t("已配置"), "ok"];
  return RES_STATE[s.state] || [s.state, ""];
}
function searchResourceSub(s) {
  const b = s.balance || {}, c = s.credential || {};
  const parts = [s.sharedBalance ? _t("账户共享") : _t("API 接入")];
  if (b.status === "ok" && b.stale) parts.push(_t("余额非实时"));
  if (!c.configured) parts.push(_t("凭据未配置"));
  else if (s.state === "configured-unverified") parts.push(_t("凭据未验证"));
  if (s.last) parts.push(_t("最近调用 {v1}", { v1: whenShort(s.last.at) }));
  else if (c.configured && s.state !== "configured-unverified") parts.push(_t("暂无调用"));
  return parts.join(" · ");
}
function searchResourceBalance(s) {
  const b = s.balance || {}, c = s.credential || {};
  if (!c.configured) return { text: _t("无法获取"), warn: true };
  const amount = primaryBalanceText(b);
  if (amount) return { text: amount, warn: false };
  if (b.status === "not-refreshed") return { text: _t("尚未读取"), warn: false };
  return { text: _t("无法获取"), warn: true };
}
function searchResourceExpires(s) {
  const value = s.expiresAt || s.balance?.expiresAt || s.credential?.expiresAt || s.quota?.expiresAt;
  if (!value) return _t("未登记");
  const date = new Date(String(value).replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString(_tlang(), { year: "numeric", month: "2-digit", day: "2-digit" });
}
function renderSearchResourceRow(service) {
  const s = resourceForDisplay(service);
  const badgeInfo = searchResourceBadge(service);
  const credit = searchResourceBalance(s);
  const mark = SEARCH_MARKS[s.service] || String(s.label || s.service).replace(/\s+/g, "").slice(0, 2).toUpperCase();
  return h("button", {
    type: "button", class: "settings-row settings-row-link hifi-svc-row", "data-resource-service": s.service,
    onclick: (event) => openResourceDrawer(s.service, event.currentTarget)
  },
    h("span", { class: "hifi-mark-api", "aria-hidden": "true" }, mark),
    h("div", { class: "settings-row-text" },
      h("div", { class: "connection-title-line" }, h("b", {}, s.label), badge(badgeInfo[0], badgeInfo[1])),
      h("p", {}, searchResourceSub(s)),
      h("div", { class: "svc-credit-line" },
        h("span", { class: "svc-credit-item" },
          h("span", { class: "svc-credit-label" }, _t("余额")),
          h("span", { class: `svc-credit-value${credit.warn ? " is-warn" : ""}` }, credit.text)),
        h("span", { class: "svc-credit-item" },
          h("span", { class: "svc-credit-label" }, _t("过期时间")),
          h("span", { class: "svc-credit-value" }, searchResourceExpires(s))))),
    h("div", { class: "connection-row-tail" }, h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›")));
}
function decisionUsageDetails(month) {
  if (!month) return h("p", {}, _t("本月用量读取失败"));
  const { calls, metered, inputTokens, last, usdPerMillion } = month;
  const statuses = {
    selected: _t("已推荐"), abstained: _t("未推荐"), blocked: _t("已阻断"), invalid: _t("无效响应"),
    timeout: _t("超时"), transport: _t("调用失败"), "rate-limited": _t("已限流")
  };
  const time = last && new Date(last.at).toLocaleString(_tlang(), {
    timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false
  });
  return [
    h("p", {}, _t("{v1} 次调用", { v1: calls.toLocaleString(_tlang()) }), " · ", _t("输入 token"), " ",
      calls && !metered ? "—" : inputTokens.toLocaleString(_tlang())),
    h("p", {}, last ? _t("最近调用 {v1}", { v1: time }) + " · " + (statuses[last.status] || _t("未知")) : _t("暂无调用")),
    metered < calls ? h("p", {}, _t("{n} 次未返回用量，未计入预估", { n: calls - metered })) : null,
    h("p", {}, _t("合己本月用量 · 北京时间")),
    h("p", {}, _t("每百万输入 token ${price}，以账单为准", { price: usdPerMillion.toFixed(2) }))
  ];
}

function renderDecisionServiceGroup() {
  const service = ui.resources?.decisionService;
  if (!service) return null;
  const { configured, month } = service;
  const cost = month?.estimatedUsd;
  // Keep sub-cent calls visible, including a single input token.
  const amount = cost == null ? "—" : "$" + cost.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 7 });
  const partial = month && month.metered < month.calls && cost != null;
  return h("div", { class: "svc-group", "data-settings-decision-service": "" },
    h("div", { class: "settings-group-head" },
      h("h2", { class: "settings-group-label" }, _t("决策服务")),
      h("span", { class: "connection-group-meta" }, _t("API 接入 · {length} 项", { length: 1 }))),
    h("section", { class: "card settings-rows", "aria-label": _t("决策服务") },
      h("div", { class: "settings-row hifi-svc-row", "data-resource-service": "gemini-decision-2" },
        h("span", { class: "hifi-mark-api", "aria-hidden": "true" }, "G"),
        h("div", { class: "settings-row-text" },
          h("div", { class: "connection-title-line" }, h("b", {}, "Gemini Decision 2"),
            configured ? badge(_t("已配置"), "ok") : badge(_t("未配置"), "bad")),
          h("p", {}, _t("Google · 自动选模")),
          h("div", { class: "svc-credit-line" },
            h("span", { class: "svc-credit-item" },
              h("span", { class: "svc-credit-label" }, _t("本月预估")),
              h("span", { class: "svc-credit-value" }, amount, partial ? " · " + _t("部分") : null)),
            h("span", { class: "svc-credit-item" },
              h("span", { class: "svc-credit-label" }, _t("余额")),
              h("a", { class: "svc-credit-value", href: "https://aistudio.google.com/billing",
                target: "_blank", rel: "noopener noreferrer" }, _t("查看账单")))))),
      h("details", { class: "fold", open: document.querySelector("[data-settings-decision-service] details")?.open },
        h("summary", { class: "settings-row settings-row-link" },
          h("span", { class: "settings-row-text" }, _t("本月调用明细")),
          h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›")),
        h("div", { class: "settings-row-text" }, decisionUsageDetails(month)))));
}

function renderSearchEnhancementGroup() {
  const r = ui.resources;
  const w = r?.webResearch;
  const list = (r?.services || []).filter((s) => s.kind === "search" || s.kind === "fetch");
  const choices = [
    { id: "auto", label: _t("自动") },
    { id: "brave", label: "Brave" },
    { id: "deepseek", label: "DeepSeek" }
  ];
  const preference = w?.preference || "auto";
  const switchButtons = choices.map((choice) => {
    const option = w?.options?.find((o) => o.id === choice.id);
    const disabled = !w || !!ui.resourceSwitching || (choice.id !== "auto" && !option?.ready);
    const title = choice.id === "auto" ? _t("按可用凭据自动选择") : _t("固定使用 {v1}", { v1: option?.label || choice.label });
    return h("button", {
      type: "button", class: "filter-chip resource-quick" + (preference === choice.id ? " active" : ""),
      "aria-pressed": String(preference === choice.id), disabled, title,
      onclick: () => switchWebProvider(choice.id)
    }, choice.label);
  });
  const rows = list.length
    ? list.map(renderSearchResourceRow)
    : h("div", { class: "settings-row" },
        h("p", { class: "muted small", role: "status", "aria-busy": ui.resourcesLoading ? "true" : null }, ui.resourcesLoading ? _t("正在读取搜索与抓取服务…") : _t("还没有搜索或抓取服务。")));
  return h("div", { class: "svc-group", "data-settings-search-enhancement": "" },
    h("div", { class: "settings-group-head" },
      h("h2", { class: "settings-group-label" }, _t("模型搜索增强")),
      h("span", { class: "connection-group-meta" }, _t("API 接入 · {length} 项", { length: list.length }))),
    ui.resourcesError ? h("div", { class: "error", role: "alert" }, ui.resourcesError) : null,
    ui.resourceMsg ? h("p", { class: "warn-text small", role: "status" }, ui.resourceMsg) : null,
    h("section", { class: "card settings-rows", "aria-label": _t("模型搜索增强服务") },
      h("div", { class: "settings-row default-service-row" },
        h("div", { class: "settings-row-text default-service-copy" },
          h("b", {}, _t("默认服务")),
          h("p", {}, _t("新会话联网检索默认调用"))),
        h("div", { class: "default-service-switch resource-quick-switch", role: "group", "aria-label": _t("默认服务") }, ...switchButtons)),
      ...(Array.isArray(rows) ? rows : [rows])));
}

/* ---------- 网络及设备 → 网络资源 ---------- */
function networkDueMeta(dateStr) {
  if (!dateStr) return _t("到期日待登记");
  const due = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(due.getTime())) return "";
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((due.getTime() - today.getTime()) / 86400000);
  if (days < 0) return _t("已过期 {v1} 天", { v1: Math.abs(days) });
  if (days === 0) return _t("今天到期");
  return _t("{days} 天后", { days });
}
function renderNetworkResourceRow(s) {
  const infra = s.infra || {}, b = s.balance || {}, c = s.credential || {};
  const stateInfo = RES_STATE_INFRA[s.state] || [s.state, ""];
  const badgeInfo = infra.nextDueUnverified ? [_t("到期日待核对"), "warn"] : (s.state === "not-configured" ? [_t("未配置"), "bad"] : stateInfo);
  const traffic = b.status === "ok" && b.amounts?.length
    ? b.amounts.map((a) => `${a.value.toLocaleString()} ${a.unit}`).join(" / ")
    : _t("流量尚未读取");
  const sub = ["VPS", traffic, b.fetchedAt ? _t("{v1} 读取", { v1: whenShort(b.fetchedAt) }) : _t("尚未读取")].join(" · ");
  const due = infra.nextDue || "";
  const open = (event) => openResourceDrawer(s.service, event.currentTarget);
  return h("article", { class: "settings-row network-row", "data-resource-service": s.service },
    h("div", { class: "settings-row-text" },
      h("div", { class: "connection-title-line" }, h("b", {}, s.label), badge(badgeInfo[0], badgeInfo[1])),
      h("p", {}, sub),
      h("div", { class: "network-actions" },
        h("button", { type: "button", class: `model-action${infra.nextDueUnverified ? " is-warn" : ""}`, onclick: open }, _t("核对到期日")),
        h("button", { type: "button", class: "model-action", onclick: open }, _t("查看详情")))),
    h("div", { class: "model-metric" },
      h("span", { class: "model-amount-label" }, _t("到期")),
      h("span", { class: "model-amount" }, due || _t("未登记")),
      h("span", { class: "network-due" }, networkDueMeta(due))));
}
function renderNetworkResourcesPanel() {
  const r = ui.resources;
  const vpsList = (r?.services || []).filter((s) => s.kind === "infra");
  const slots = [
    ["IP", _t("留位 · 还没有登记公网 IP 或绑定关系")],
    [_t("域名"), _t("留位 · 还没有登记域名与到期日")],
    ["Relay", _t("留位 · 还没有登记中继入口与在线状态")]
  ];
  const head = h("div", { class: "settings-group-head" },
    h("h2", { class: "settings-group-label" }, _t("网络资源")),
    h("span", { class: "connection-group-meta" }, _t("VPS {length} 项 · 其他先留位", { length: vpsList.length })));
  const note = h("p", { class: "model-tab-note" }, _t("原「账户资源」里的基础设施移到这里；IP、域名、Relay 先留位，之后再接入数据来源。"));
  const rows = [];
  if (vpsList.length) rows.push(...vpsList.map(renderNetworkResourceRow));
  else rows.push(h("div", { class: "settings-row" },
    h("p", { class: "muted small", role: "status", "aria-busy": ui.resourcesLoading ? "true" : null }, r ? _t("还没有登记 VPS。") : ui.resourcesLoading ? _t("正在读取网络资源…") : _t("还没有网络资源数据。"))));
  rows.push(...slots.map(([name, desc]) => h("div", { class: "settings-row network-slot" },
    h("div", { class: "settings-row-text" }, h("b", {}, name), h("p", {}, desc)),
    h("span", { class: "badge" }, _t("待接入")))));
  return h("section", { class: "network-section", "aria-label": _t("网络资源") },
    head, note,
    ui.resourcesError ? h("div", { class: "error", role: "alert" }, ui.resourcesError) : null,
    ui.resourceMsg ? h("p", { class: "warn-text small", role: "status" }, ui.resourceMsg) : null,
    h("div", { class: "card settings-rows", "aria-label": _t("网络资源") }, ...rows));
}

function renderResources(embedded = false) {
  // 重绘时收起旧浮层：它挂在 body 上，格子被替换后不能再指向旧节点
  if (capabilityPopOwner) closeCapabilityPop();
  // 旧表头副本的监听跟着旧 DOM 一起作废（这次可能不再渲染能力表）
  capabilityStickyAbort?.abort();
  // Data is loaded by the route loader, never by a render side effect.
  const r = ui.resources;
  const filter = activeResourceFilter();
  const counts = resourceCounts(r);
  const show = (kind) => filter === "all" || filter === kind;
  const models = r ? r.services.filter((s) => s.kind === "model" && s.service !== "model:zhipu") : [];
  const refresh = h("button", { class: "btn small resource-page-refresh", type: "button", "aria-label": _t("重新读取本机状态"), title: _t("重新读取本机状态"), onclick: () => loadResources().then(renderMain) }, _t("重新读取本机状态"));
  // 嵌在设置页里时，标题和说明由设置页头自己给，这里只留刷新按钮。
  const head = embedded
    ? h("div", { class: "resource-embed-head" }, h("p", { class: "muted small" }, _t("本机只读：CLI 安装状态与版本，模型、搜索、抓取、配音的凭据状态、用量、余额。")), refresh)
    : h("div", { class: "resource-page-head" }, h("div", {}, h("h1", {}, _t("外部资源")),
      h("p", { class: "muted small" }, _t("运行时、本机 CLI、模型（含 Claude / OpenAI 订阅账号）、DeepSeek token 消耗渠道、联网检索、配音与各服务的状态、用量和账户余额。"))), refresh);
  return h("div", { class: `resources${embedded ? " resources-embedded" : ""}`, onkeydown: resourceShortcut },
    head,
    ui.resourcesLoading ? h("p", {role:"status", "aria-busy":"true"}, _t("正在读取本机状态…")) : null,
    ui.resourcesError ? h("div", { class: "error" }, ui.resourcesError) : null,
    ui.resourceMsg ? h("div", { class: "warn-text", role: "status" }, ui.resourceMsg) : null,
    r ? h("p", { class: "muted small resource-meta" }, h("span", { class: "resource-meta-scope" }, `${r.scope} · ${r.timezone} · `), _t("更新于 {v1}", { v1: when(r.generatedAt) })) : null,
    r ? renderResourceFilters(counts, filter) : null,
    r && show("cli") ? renderLocalClis(r.localClis) : null,
    r && show("runtime") ? renderRuntimeConfigs(r.runtimeConfigs) : null,
    r && show("model") && models.length ? resourceSection(_t("模型"), models) : null,
    r && r.webResearch && (show("search") || show("fetch")) ? renderWebResearch(r.webResearch, r, filter) : null,
    r && r.webResearch && show("voice") ? RES_KIND.filter(([kind]) => kind === "voice").map(([kind, title]) => {
      const list = r.services.filter((s) => s.kind === kind);
      return list.length ? resourceSection(title, list) : null;
    }) : null,
    r && show("infra") ? (() => {
      const list = r.services.filter((s) => s.kind === "infra");
      return list.length ? resourceSection(_t("基础设施"), list) : null;
    })() : null,
    r && !r.webResearch && filter !== "model" ? RES_KIND.filter(([kind]) => kind !== "model" && show(kind)).map(([kind, title]) => {
      const list = r.services.filter((s) => s.kind === kind && s.service !== "model:zhipu");
      return list.length ? resourceSection(title, list) : null;
    }) : null,
    r && filter !== "all" && counts[filter] === 0 ? h("p", { class: "muted resource-empty" }, _t("没有{v1}资源", { v1: RES_FILTERS.find(([id]) => id === filter)?.[1] ?? "" })) : null,
    h("details", { class: "resource-reading-notes muted small" }, h("summary", {}, _t("统计口径与状态说明")),
      h("p", {}, _t("凭据已配置只说明本机有配置；最近调用结果只代表该时间、能力和模型，不代表所有操作都可用。密钥从不显示。")),
      h("p", {}, _t("本机用量包含失败调用，不是服务商账单，也不能推算余额。")),
      h("p", {}, _t("DeepSeek token 消耗按应用-功能统计；金额是按 Pi 模型表单价反算的估算，未定价模型只计 token，不写 0 元。")),
      h("p", {}, _t("运行时订阅额度是 runtime 报告的账户级快照（与「新建会话」同源），和模型服务同在「模型」表；订阅按账户额度窗口计，不按本机调用次数统计，也不从 token 数反推。")),
      h("p", {}, _t("联网供应商只影响之后新启动的联网调用；已开始的运行不受影响。")),
      h("p", {}, _t("基础设施（自购 VPS）的到期日由本机登记：服务商的只读接口不返回账单字段，标「待核对」表示还没在面板核对过。")),
      h("p", {}, _t("本页不修改模型选择或授权；账户余额仅在手动刷新时读取，过期或读取失败会标为非实时。"))));
}

// Standalone embedders retain their existing entry points.
Object.assign(window, { renderResources, loadResources, piResourcePanels: { models: renderModelResourcesPanel, search: renderSearchEnhancementGroup, decision: renderDecisionServiceGroup, network: renderNetworkResourcesPanel } });
window.piRouteModules?.register("resources", { render: () => renderResources() });
})();
