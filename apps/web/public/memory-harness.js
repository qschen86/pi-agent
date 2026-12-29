"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
// Settings → Harness → 记忆（首页 + 二级页：待你处理 / 规则与问题条目 / 记忆库 / 配置 + 统一记忆详情 + 2C 重提处置/90天复核/观察期决策）。
// 首页和其他 harness 同一套骨架（app.js piHarness）：待你处理（入口卡）→ 概况 → 记忆 → 了解更多，不再用页内 tab。
// 合并原「设置 → 记忆」「提炼与注入」与「记忆 harness」：入口合一、详情合一、卡片语言统一。
(() => {
  const ROOT = "#/settings/memoryharness";
  const PM_API = "/api/memory/public";
  const ARCH_API = "/api/memory/architecture";
  const ARCH_SEEN_KEY = "pm-arch-seen";
  const PAGE = 30;
  const OBSERVE_MIN_CHECKS = 20;
  const OBSERVE_MIN_DAYS = 7;
  const PLATFORM_BROWSER = "platform-browser";

  const RUNTIME = { pi: "Pi", codex: "Codex", "claude-code": "Claude", antigravity: "Antigravity", qodercn: "QoderCN" };
  // 首页与二级页（kind 仍叫 tab：详情页返回时回到进来的那一页）
  const TABS = [["overview", _t("记忆 harness"), ROOT], ["todos", _t("待你处理"), `${ROOT}/todos`], ["rules", _t("规则与问题条目"), `${ROOT}/rules`], ["library", _t("记忆库"), `${ROOT}/library`], ["config", _t("配置"), `${ROOT}/config`], ["more", _t("更多"), `${ROOT}/more`]];
  // 公开版（Homebrew）：首页只留待拍板和记忆库，概况、规则、配置、架构收进「更多」二级页（需求 v4.35）。
  const isPublic = () => window.piApps?.edition?.() === "homebrew";
  const homeTitle = () => (isPublic() ? _t("记忆") : _t("记忆 harness"));
  const IN_MORE = ["rules", "config"];
  const VIEWS = [["rules", _t("规则")], ["never-consumed", _t("从未被消费")], ["repeated", _t("被重提")], ["stale", _t("久未复核")]];
  const RESULTS = [["all", _t("全部")], ["fail", _t("不通过")], ["corrected", _t("打回后改正")], ["exhausted", _t("提醒用完")]];
  const VIEW_EMPTY = { rules: _t("还没有强约束规则的检查记录。"), "never-consumed": _t("每条记忆都被送到过会话或被查到过。"), repeated: _t("没有被重提的记忆。"), stale: _t("没有久未复核的记忆。") };
  const RESULT_EMPTY = { all: _t("这条规则还没有检查记录。"), fail: _t("没有不通过的记录。"), corrected: _t("没有打回后改正的记录。"), exhausted: _t("没有提醒用完的记录。") };
  // 等你拍板（2C 分两段）：第一段「规则与重提」，第二段「例行复核与待定」；软约束抽样独立成成效下方配置卡
  // 3C：移交提议（矛盾优先）紧跟冲突与归属；已批准待落地放进例行段
  // 记忆对齐（docs/requirements/memory-alignment）：runtime 说法不一 / 改口 / 修正没改成跟在冲突后面；首次扫描、平台漏了、重复放例行段
  const ATTENTION_PRIMARY = ["conflict", "align-runtime", "align-newer", "align-failed", "scope", "handoff-conflict", "handoff", "repeat-leak", "false-positive", "observe-ready", "repeat-suggest-rule", "repeat"];
  const ATTENTION_ROUTINE = ["align-plan", "align-missing", "align-duplicate", "handoff-approved", "stale", "needs-rule", "uncertain"];
  const ATTENTION_ORDER = [...ATTENTION_PRIMARY, ...ATTENTION_ROUTINE];
  const LEVEL = { hard: _t("强约束"), "needs-rule": _t("待补规则"), uncertain: _t("约束待定"), soft: _t("软约束") };
  const TIER = { A: _t("常驻"), B: _t("按需"), material: _t("素材") };
  // i18n-ok: 个人记忆的子类是数据取值（服务端按中文存），显示处再 _t()
  const PERSONAL_SUBS = ["目标", "沟通", "验收", "审美", "流程", "红线", "背景"];
  const PROBES = {
    "changed-files": _t("本回合改动的文件"),
    "android-release": _t("原生 App 发布状态"),
    "live-deploy": _t("线上部署状态"),
    "platform-screenshot": _t("平台浏览器截图回执"),
    "deploy-request": _t("部署登记与结果状态"),
    "user-confirmation": _t("用户最近确认原话")
  };
  const NODE_LABEL = { "turn-end": _t("回合结束"), "deploy-request": _t("部署登记") };
  // 第三步 3C：领域归属与移交
  const OWNERSHIP = { personal: _t("个性化"), design: _t("设计"), dev: _t("研发"), security: _t("安全") };
  const HARNESS = { design: _t("设计 harness"), dev: _t("研发 harness"), security: _t("安全 harness") };
  const FEED_KIND = { added: _t("新增"), merged: _t("合并"), updated: _t("更新"), superseded: _t("取代"), conflict: _t("冲突待确认"), resolved: _t("已裁决"), promoted: _t("升级"), demoted: _t("降级"), removed: _t("移除") };
  const FEED_TRIGGER = { instant: _t("实时 · 你说了「记住」"), schedule: _t("每晚梳理"), manual: _t("手动运行"), human: _t("你的裁决") };
  const FEED_SOURCE = { schedule: _t("每晚梳理"), manual: _t("手动运行"), instant: _t("实时"), human: _t("你的裁决") };
  const FEED_PERIOD = { all: _t("全部时间"), today: _t("今天"), "7": _t("近 7 天"), "30": _t("近 30 天"), custom: _t("自选日期") };
  const DRAFT_POLL_MS = [600, 2000];
  const PM_ERRORS = { RT_FORBIDDEN: _t("需要控制权限"), busy: _t("另一个操作正在进行，请稍后重试"), "storage-error": _t("公共记忆的记录文件需要检查"), "not-found": _t("这条记录已不存在，请刷新"), conflict: _t("操作与当前状态冲突，请刷新后重试"), "invalid-input": _t("输入不合规") };

  let shell = null, contentEl = null;
  const st = {
    lastTab: "overview",
    loading: false, error: "", data: null, stale: false,
    view: "rules", samplingBusy: false,
    scopeInline: { openId: "", draft: null, busyId: "", error: "" },
    align: { data: null, state: "idle", openId: "", busyId: "", error: "", draft: "" },
    lib: {
      state: "idle", items: [], scopes: [], status: null, error: "", material: false, loadedAt: 0,
      view: "catalog", unread: null, entryUnread: null,
      scope: "all", sub: "all", module: "all", layer: "all", constraint: "all",
      filterOpen: false, feedFilterOpen: false,
      feed: { state: "idle", items: [], daily: [], runs: [], total: 0, error: "", kind: "all", source: "all", period: "all", from: "", to: "", since: "", request: 0 },
      review: null, reviewLoaded: false, reviewBusy: false, reviewError: "", reviewPoll: 0, reviewSel: null
    },
    cfg: {
      data: null, loading: false, busy: false, error: "", versionConflict: false,
      pipe: { status: null, state: "idle", error: "", poll: 0, loadedAt: 0 },
      preview: null,
      arch: { meta: null, loading: false, tried: false },
      audit: { est: null, state: "idle", error: "" }
    },
    detail: {
      key: "", kind: "", topicId: "", ruleId: "", result: "all", rule: null, items: null, total: 0,
      loading: false, error: "", moreError: "", gen: 0, busy: new Set(),
      specOpen: false, editOpen: false, edit: null, delOpen: false, actionBusy: false, actionError: "", draftTok: null, modeBusy: false
    }
  };

  /* ------------------------------ 工具与格式 ------------------------------ */

  const runtimeLabel = (k) => RUNTIME[k] || k;
  const errMsg = (e, fallback = _t("操作失败，请重试")) => {
    const m = e && e.message;
    return m && /[\u4e00-\u9fff]/.test(m) ? m : (PM_ERRORS[e && e.code] || fallback);
  };
  const bjFmt = (iso, opts) => {
    const t = Date.parse(iso || "");
    return Number.isFinite(t) ? new Intl.DateTimeFormat(_tlang(), { timeZone: _tzone(), hour12: false, ...opts }).format(new Date(t)) : "—";
  };
  const when = (iso) => bjFmt(iso, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const day = (iso) => bjFmt(iso, { month: "numeric", day: "numeric" });
  const shortDay = (iso) => bjFmt(iso, { month: "2-digit", day: "2-digit" }).replace("/", "-");
  const shortDayTime = (iso) => `${shortDay(iso)} ${bjFmt(iso, { hour: "2-digit", minute: "2-digit" })}`;
  function pct(x) {
    if (x === undefined || x === null || !Number.isFinite(x)) return "—";
    const v = x * 100;
    if (v === 0 || v >= 10) return `${Math.round(v)}%`;
    return `${v.toFixed(1).replace(/\.0$/, "")}%`;
  }
  const sentence = (s) => {
    const t = String(s ?? "").trim();
    return !t || /[\u3002\uff01\uff1f.!?\uff09)]$/.test(t) ? t : `${t}。`;
  };
  const oneLine = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
  const clip = (v, n) => { const a = Array.from(oneLine(v)); return a.length > n ? `${a.slice(0, n).join("")}…` : a.join(""); };
  const badge = (tone, label) => h("span", { class: `badge dvh-stage${tone ? ` ${tone}` : ""}` }, label);
  const chev = () => h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›");
  const topicHref = (topicId) => `${ROOT}/t-${encodeURIComponent(topicId)}`;
  const ruleHref = (topicId, ruleId) => `${ROOT}/r-${topicId}__${String(ruleId).replace(/^model:/, "model_")}`;
  const tabHref = (tab) => (TABS.find((x) => x[0] === tab) || TABS[0])[2];
  const tabLabel = (tab) => (TABS.find((x) => x[0] === tab) || TABS[0])[1];
  const backLabelOf = (tab) => _t("返回{v1}", { v1: tabLabel(tab) });

  function goHash(href, replace = false) {
    if (location.hash === href) { ensureDataForRoute(routeInfo()); paint(); return; }
    if (replace && window.piRouter?.replace) window.piRouter.replace(href);
    else if (!replace && window.piRouter?.navigate) window.piRouter.navigate(href);
    else location.hash = href;
    ensureDataForRoute(routeInfo());
    paint();
  }

  function icon(name) {
    const paths = {
      refresh: "M20 7v5h-5 M4 17v-5h5 M6.1 7a7 7 0 0 1 11.6-2L20 8 M4 16l2.3 3A7 7 0 0 0 18 17",
      edit: "M12 20h9 M16.6 3.4a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
      trash: "M4 7h16 M9.5 7V4.5h5V7 M6.5 7l1 13h9l1-13 M10.5 11v6 M13.5 11v6",
      funnel: "M4 6h16 M7 12h10 M10 18h4",
      down: "M6 9.5l6 6 6-6"
    };
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) {
      svg.setAttribute(k, v);
    }
    const p = document.createElementNS(svg.namespaceURI, "path");
    p.setAttribute("d", paths[name] || paths.refresh);
    svg.append(p);
    return svg;
  }

  /* ------------------------------ 路由与导航 ------------------------------ */

  function routeInfo() {
    const hash = location.hash || "";
    if (!hash.startsWith(ROOT)) return { kind: "tab", tab: "overview" };
    const token = hash.startsWith(ROOT + "/") ? hash.slice(ROOT.length + 1) : "";
    if (!token) return { kind: "tab", tab: "overview" };
    if (TABS.some((x) => x[0] === token)) return { kind: "tab", tab: token };
    const tm = /^t-([A-Za-z0-9_-]{1,80})$/.exec(token);
    if (tm) return { kind: "topic", topicId: decodeURIComponent(tm[1]), key: token };
    const rm = /^r-([A-Za-z0-9-]{1,80})__([A-Za-z0-9_-]{1,80})$/.exec(token);
    if (rm) return { kind: "rule", topicId: rm[1], ruleId: rm[2].replace(/^model_/, "model:"), key: token };
    return { kind: "tab", tab: "overview" };
  }

  function findTopic(id) {
    return st.lib.items.find((t) => t.id === id) || null;
  }
  function findOverviewTopic(id) {
    return (st.data?.topics || []).find((t) => t.id === id) || null;
  }
  function activeRuleMeta(topicId) {
    const rules = st.data?.rules || [];
    return rules.find((x) => x.topicId === topicId && x.active) || rules.find((x) => x.topicId === topicId) || null;
  }

  function navigation() {
    const r = routeInfo();
    if (r.kind === "topic") {
      const t = findTopic(r.topicId);
      const ov = findOverviewTopic(r.topicId);
      const title = t?.topic || ov?.topic || (t?.statement ? clip(t.statement, 14) : _t("记忆详情"));
      return { internal: true, title, backHref: tabHref(st.lastTab), backLabel: backLabelOf(st.lastTab) };
    }
    if (r.kind === "rule") {
      const rule = st.detail.key === r.key ? st.detail.rule : (st.data?.rules || []).find((x) => x.topicId === r.topicId && x.ruleId === r.ruleId);
      return { internal: true, title: rule?.topic || _t("规则详情"), backHref: tabHref(st.lastTab), backLabel: backLabelOf(st.lastTab) };
    }
    if (r.kind === "tab" && r.tab !== "overview") {
      if (isPublic() && IN_MORE.includes(r.tab)) return { internal: true, title: tabLabel(r.tab), backHref: `${ROOT}/more`, backLabel: _t("返回更多") };
      return { internal: true, title: tabLabel(r.tab), backHref: ROOT, backLabel: _t("返回{v1}", { v1: homeTitle() }) };
    }
    return { internal: false, title: homeTitle(), backHref: "#/settings", backLabel: _t("返回设置") };
  }

  /* ------------------------------ 记忆字段辅助 ------------------------------ */

  const libModules = () => st.lib.status?.modules || [];
  const moduleName = (id) => (libModules().find((m) => m.id === id) || {}).name || (id === "cross" ? _t("待归类") : id);
  const topicModule = (t) => (t.domain === "personal" ? "" : (t.module && t.module !== "cross" ? t.module : "cross"));
  const topicModuleLabel = (t) => { const k = topicModule(t); return k === "cross" ? _t("待归类") : moduleName(k); };
  const topicScopeKey = (t) => (t.domain === "personal" ? "personal" : `project:${t.project}`);
  const scopeLabel = (key) => (key === "personal" ? _t("个人偏好") : key.slice(8));
  const topicKindLabel = (t) => (t.domain === "personal" ? _t(t.sub || "流程") : topicModuleLabel(t)); /* i18n-ok: 子类是数据取值，显示时再翻译 */
  const isGoal = (t) => (t.domain === "personal" ? t.sub === "目标" : t.module === "goal");
  const constraintLevel = (t) => t.constraint?.level || "soft";
  const editLevel = (t) => { const lv = constraintLevel(t); return lv === "hard" || lv === "needs-rule" ? lv : "soft"; };
  const codeRuleSpec = (id) => (st.lib.status?.constraintRules || []).find((r) => r.id === id) || null;
  const withNode = (r) => (r ? { ...r, nodeLabel: r.nodeLabel || NODE_LABEL[r.node] || r.node || _t("回合结束") } : null);
  const topicRuleSpec = (t) => {
    const c = t?.constraint, code = c?.ruleId ? codeRuleSpec(c.ruleId) : null;
    const spec = c?.rule || code;
    return spec ? { ...withNode(spec), by: code ? "code" : "model" } : null;
  };
  const topicActiveRuleId = (t) => {
    if (!t || t.pending || constraintLevel(t) !== "hard") return "";
    if (t.constraint?.ruleId) return t.constraint.ruleId;
    if (t.constraint?.rule) return `model:${t.id}`;
    return "";
  };
  const moduleOptions = () => [
    ...libModules().filter((m) => m.id !== "cross"),
    ...libModules().filter((m) => m.id === "cross")
  ].map((m) => ({ id: m.id, label: m.id === "cross" ? _t("待归类") : m.name }));

  function staleDaysOf(t) {
    const ts = Date.parse(t?.lastTouchAt || t?.lastSaidAt || "");
    return Number.isFinite(ts) ? Math.max(90, Math.floor((Date.now() - ts) / 86400000)) : 90;
  }

  function ruleLines(text) {
    const out = []; let list = null;
    for (const raw of String(text || "").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) { list = null; continue; }
      const bullet = /^[\u00b7\u2022]\s*(.+)$/.exec(line);
      const step = /^\d{1,2}[.\u3001)]\s*(.+)$/.exec(line);
      if (bullet || step) {
        const tag = step ? "ol" : "ul";
        if (!list || list.tagName !== tag.toUpperCase()) { list = h(tag, {}); out.push(list); }
        list.append(h("li", {}, (step || bullet)[1]));
        continue;
      }
      list = null;
      const i = line.indexOf("\uff1a"), head = i > 0 && i <= 12 ? line.slice(0, i + 1) : "";
      out.push(h("p", {}, head ? h("b", {}, head) : null, head ? line.slice(i + 1) : line));
    }
    return out;
  }

  function ruleSpecDl(rule) {
    if (!rule) return null;
    const rows = [
      [_t("校验节点"), rule.nodeLabel || _t("回合结束")],
      [_t("校验对象范围"), rule.scope],
      [_t("校验规则"), rule.criteria],
      [_t("结果反馈"), rule.feedback]
    ].filter(([, v]) => v);
    return h("dl", { class: "mh-spec-dl", "aria-label": _t("校验规则说明") },
      ...rows.map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, ...ruleLines(v)))),
      rule.id || rule.ruleId ? null : h("div", {},
        h("dt", {}, _t("取证项")),
        h("dd", {}, rule.probes?.length ? rule.probes.map((id) => PROBES[id] || id).join("、") : _t("无（只看最终回复和工具记录，不核对功能事实）"))));
  }

  /* ------------------------------ 数据读取 ------------------------------ */

  async function loadOverview(fresh = false) {
    if (st.loading) return;
    st.loading = true; st.error = "";
    if (!st.data) paint();
    try {
      st.data = await api(`/api/memory/harness/overview${fresh ? "?fresh=1" : ""}`);
      st.stale = false;
      if ((st.data.attention || []).some((a) => String(a.kind).startsWith("align-"))) void loadAlignment();
    } catch (e) {
      st.error = errMsg(e, _t("暂时读不到记忆 harness 的数据"));
    } finally {
      st.loading = false;
      paint();
    }
  }

  async function loadAlignment() {
    const al = st.align;
    if (al.state === "loading") return;
    al.state = "loading";
    try { al.data = await api("/api/memory/harness/alignment"); al.state = "ready"; }
    catch { al.state = "error"; }
    finally { paint(); }
  }

  async function decideAlign(a, choice) {
    const al = st.align;
    al.busyId = a.key; al.error = "";
    paint();
    try {
      if (a.kind === "align-plan") {
        const token = al.data?.plan?.token;
        if (!token) throw new Error(_t("预估已过期，刷新后重新确认"));
        await api("/api/memory/harness/alignment/run", { method: "POST", body: JSON.stringify({ confirm: token }) });
      } else {
        const statement = al.draft.trim();
        await api(`/api/memory/harness/alignment/findings/${encodeURIComponent(a.findingId)}/decide`, { method: "POST", body: JSON.stringify({ choice, ...(statement ? { statement } : {}) }) });
      }
      al.openId = ""; al.draft = "";
      st.stale = true;
      void loadOverview(true);
      void loadAlignment();
    } catch (e) {
      al.error = errMsg(e);
    } finally {
      al.busyId = "";
      paint();
    }
  }

  async function loadLibrary(opts = {}) {
    const lib = st.lib;
    if (lib.state === "loading") return;
    if (opts.material !== undefined) lib.material = opts.material;
    lib.state = "loading"; lib.error = "";
    paint();
    try {
      const res = await api(`${PM_API}/pipeline${lib.material ? "?material=1" : ""}`);
      lib.items = res.topics || [];
      lib.scopes = res.scopes || [];
      lib.status = res.status || null;
      lib.unread = res.feedUnread?.count > 0 ? res.feedUnread : null;
      lib.state = "ready";
      lib.loadedAt = Date.now();
      if (!lib.reviewLoaded) { lib.reviewLoaded = true; void loadReview(); }
      const r = routeInfo();
      if (r.kind === "topic" && !findTopic(r.topicId) && !lib.material) {
        lib.material = true;
        lib.state = "idle";
        void loadLibrary();
        return;
      }
      if (r.kind === "topic" && st.detail.key === r.key) {
        const t = findTopic(r.topicId);
        const rid = topicActiveRuleId(t) || activeRuleMeta(r.topicId)?.ruleId || "";
        if (rid && st.detail.ruleId !== rid) {
          st.detail.ruleId = rid;
          const known = (st.data?.rules || []).find((x) => x.topicId === r.topicId && x.ruleId === rid);
          st.detail.result = known?.fail ? "fail" : "all";
          void loadTurns(false, true);
        }
      }
    } catch (e) {
      lib.state = "error";
      lib.error = errMsg(e, _t("暂时读不到记忆库数据"));
    } finally {
      paint();
    }
  }

  function feedQuery(f) {
    const q = new URLSearchParams();
    if (f.kind && f.kind !== "all") q.set("kind", f.kind);
    if (f.since) { q.set("since", f.since); q.set("excludeSource", "human"); }
    if (f.source && f.source !== "all") q.set("source", f.source);
    if (f.period === "custom") { if (f.from) q.set("from", f.from); if (f.to) q.set("to", f.to); }
    else if (f.period && f.period !== "all") {
      const now = Date.now() + 8 * 3600000, d = (t) => new Date(t).toISOString().slice(0, 10);
      q.set("from", d(now - ((f.period === "today" ? 1 : Number(f.period)) - 1) * 86400000));
      q.set("to", d(now));
    }
    return q.size ? `&${q}` : "";
  }

  async function loadFeed(more = false) {
    const f = st.lib.feed;
    if (f.state === "loading") return;
    const req = (f.request = (f.request || 0) + 1);
    f.state = "loading"; f.error = "";
    paint();
    try {
      const before = more && f.items.length ? `&before=${encodeURIComponent(f.items[f.items.length - 1].id)}` : "";
      const res = await api(`${PM_API}/pipeline/changes?limit=30${before}${feedQuery(f)}`);
      if (f.request !== req) return;
      f.items = more ? [...f.items, ...(res.changes || [])] : (res.changes || []);
      f.daily = res.daily || [];
      f.runs = res.runs || [];
      f.total = res.total || 0;
      f.state = "ready";
      void markFeedSeen();
    } catch (e) {
      if (f.request === req) { f.state = "error"; f.error = errMsg(e, _t("暂时读不到动态记录")); }
    } finally {
      if (f.request === req) paint();
    }
  }

  async function markFeedSeen() {
    const u = st.lib.unread;
    if (!u || st.lib.view !== "feed") return;
    st.lib.unread = null;
    paint();
    try { await api(`${PM_API}/pipeline/feed-seen`, { method: "POST", body: JSON.stringify({ upTo: u.latestAt }) }); }
    catch { if (!st.lib.unread) { st.lib.unread = u; paint(); } }
  }

  async function loadReview() {
    const lib = st.lib;
    clearTimeout(lib.reviewPoll);
    try {
      const r = await api(`${PM_API}/pipeline/review`);
      if (!lib.reviewBusy) {
        lib.review = r.review;
        lib.status = { ...(lib.status || {}), running: !!r.running };
      }
      lib.reviewError = "";
    } catch (e) {
      lib.reviewError = errMsg(e);
    }
    paint();
    if (lib.review?.phase === "running" && shell?.isConnected) {
      lib.reviewPoll = setTimeout(() => { if (shell?.isConnected) void loadReview(); }, 1500);
    }
  }

  async function startReview(scope) {
    const lib = st.lib;
    if (lib.reviewBusy || lib.review?.phase === "running") return;
    lib.reviewBusy = true; lib.reviewError = "";
    paint();
    try {
      const r = await api(`${PM_API}/pipeline/review`, { method: "POST", body: JSON.stringify(scope) });
      lib.review = r.review;
    } catch (e) {
      lib.reviewError = errMsg(e);
    } finally {
      lib.reviewBusy = false;
      paint();
      if (lib.review?.phase === "running") void loadReview();
    }
  }

  function reviewSelection() {
    const r = st.lib.review;
    if (!st.lib.reviewSel || st.lib.reviewSel.id !== r?.id) {
      st.lib.reviewSel = { id: r?.id, set: new Set((r?.result?.units || []).filter((u) => !u.pinned).map((u) => u.id)) };
    }
    return st.lib.reviewSel.set;
  }

  async function applyReview() {
    const lib = st.lib, sel = reviewSelection();
    if (lib.reviewBusy || lib.review?.phase !== "ready" || !sel.size) return;
    lib.reviewBusy = true; lib.reviewError = "";
    paint();
    try {
      const r = await api(`${PM_API}/pipeline/review/apply`, { method: "POST", body: JSON.stringify({ id: lib.review.id, unitIds: [...sel] }) });
      lib.review = r.review;
      lib.feed.state = "idle";
      st.stale = true;
      await loadLibrary();
    } catch (e) {
      lib.reviewError = errMsg(e);
    } finally {
      lib.reviewBusy = false;
      paint();
    }
  }

  /* ------------------------------ 配置数据与操作 ------------------------------ */

  async function loadConfigSettings() {
    const c = st.cfg;
    if (c.loading) return;
    c.loading = true;
    paint();
    try {
      c.data = await api(`${PM_API}?slim=1&candidates=0`);
      c.error = "";
    } catch (e) {
      c.error = errMsg(e, _t("暂时读不到记忆配置"));
    } finally {
      c.loading = false;
      paint();
    }
  }

  async function loadPipeStatus() {
    const p = st.cfg.pipe;
    if (p.state === "loading") return;
    p.state = "loading";
    try {
      const r = await api(`${PM_API}/pipeline/status`);
      p.status = r.status || null;
      p.error = "";
      p.state = "ready";
      p.loadedAt = Date.now();
    } catch (e) {
      p.error = errMsg(e);
      p.state = "error";
    }
    paint();
    schedulePipePoll();
  }

  function onConfigTab() {
    const r = routeInfo();
    return !!shell?.isConnected && r.kind === "tab" && r.tab === "config";
  }

  function schedulePipePoll() {
    const p = st.cfg.pipe;
    clearTimeout(p.poll);
    if (p.status?.running && onConfigTab()) {
      p.poll = setTimeout(() => { if (onConfigTab()) void loadPipeStatus(); }, 4000);
    }
  }

  async function runPipeline() {
    const p = st.cfg.pipe;
    try {
      await api(`${PM_API}/pipeline/run`, { method: "POST", body: "{}" });
      p.error = "";
      p.status = { ...(p.status || {}), running: true };
    } catch (e) {
      p.error = errMsg(e);
    }
    paint();
    schedulePipePoll();
  }

  async function setConfigSetting(key, value) {
    const c = st.cfg;
    if (c.busy) return;
    c.busy = true; c.error = "";
    paint();
    try {
      await api(`${PM_API}/settings`, { method: "POST", body: JSON.stringify({ expectedVersion: c.data?.mutationVersion, [key]: value }) });
      c.versionConflict = false;
    } catch (e) {
      c.error = errMsg(e);
      c.versionConflict = e?.code === "conflict";
    }
    c.busy = false;
    await loadConfigSettings();
    if (c.preview) { c.preview.result = null; void loadInjectionPreview(); }
  }

  async function loadInjectionPreview() {
    const c = st.cfg, target = c.preview;
    if (!target) return;
    try {
      const res = await api(`${PM_API}/injection-preview`, { method: "POST", body: JSON.stringify({ project: target.project }) });
      if (c.preview === target) { target.result = res; paint(); }
    } catch (e) {
      c.error = errMsg(e);
      paint();
    }
  }

  /** 第三步 3C 存量归属审计：先读预估（条数 / 调用 / token），人点了才跑。 */
  async function loadAuditEstimate() {
    const a = st.cfg.audit;
    a.state = "loading"; a.error = "";
    try { a.est = await api("/api/memory/harness/ownership/audit"); a.state = "ready"; }
    catch (e) { a.state = "error"; a.error = errMsg(e, _t("读不到审计预估")); }
    finally { if (onConfigTab()) paint(); }
  }

  async function runAudit() {
    const a = st.cfg.audit;
    if (a.state === "running") return;
    a.state = "running"; a.error = "";
    paint();
    try {
      const r = await api("/api/memory/harness/ownership/audit", { method: "POST", body: "{}" });
      window.piNotice?.show({ key: "mh-audit", tone: r.failures ? "warn" : "ok", text: _t("已审计 {audited} 条，新增 {proposed} 条移交提议{v3}", { audited: r.audited, proposed: r.proposed, v3: r.failures ? _t("；{failures} 批没审成，可再跑一次", { failures: r.failures }) : "" }) });
      st.stale = true;
      await Promise.all([loadOverview(true), loadLibrary()]);
    } catch (e) {
      a.error = errMsg(e, _t("审计失败"));
    } finally {
      await loadAuditEstimate();
    }
  }

  async function toggleSampling(nextEnabled) {
    if (st.samplingBusy) return;
    st.samplingBusy = true;
    paint();
    try {
      await api("/api/memory/harness/sampling", { method: "POST", body: JSON.stringify({ enabled: nextEnabled }) });
      window.piNotice?.show({ key: "mh-sampling", tone: "ok", text: nextEnabled ? _t("已开启软约束遵守度抽样（每日最多 20 轮，只统计不打回）") : _t("已关闭软约束遵守度抽样") });
      await loadOverview(true);
    } catch (e) {
      window.piNotice?.show({ key: "mh-sampling", tone: "error", text: _t("保存失败：{v1}", { v1: errMsg(e, _t("请稍后再试")) }) });
    } finally {
      st.samplingBusy = false;
      paint();
    }
  }

  function archSeen() { try { return localStorage.getItem(ARCH_SEEN_KEY) || ""; } catch { return ""; } }
  function archUnseen() { const m = st.cfg.arch.meta; return !!(m?.latest && archSeen() !== m.latest); }
  async function loadArchMeta() {
    const a = st.cfg.arch;
    if (a.loading || a.meta || a.tried) return;
    a.loading = true; a.tried = true;
    try { a.meta = await api(ARCH_API); } catch { /* 读不到就不亮红点 */ }
    finally { a.loading = false; paint(); }
  }

  /* ------------------------------ 详情与规则逐轮数据 ------------------------------ */

  function turnsQuery(d, offset, limit) {
    return `/api/memory/harness/rule-turns?${new URLSearchParams({ topicId: d.topicId, ruleId: d.ruleId, result: d.result, offset: String(offset), limit: String(limit) })}`;
  }

  function resetDetail(r) {
    const gen = st.detail.gen + 1;
    st.detail = {
      key: r.key, kind: r.kind, topicId: r.topicId, ruleId: r.ruleId || "", result: "all",
      rule: null, items: null, total: 0, loading: false, error: "", moreError: "", gen, busy: new Set(),
      specOpen: false, editOpen: false, edit: null, delOpen: false, actionBusy: false, actionError: "", draftTok: null, modeBusy: false
    };
    return gen;
  }

  async function loadDetail(r) {
    const gen = resetDetail(r);
    paint();
    if (!st.data && !st.error) await loadOverview();
    if (gen !== st.detail.gen) return;
    if (r.kind === "topic") {
      if (st.lib.state === "idle") void loadLibrary();
      const t = findTopic(r.topicId);
      const rid = topicActiveRuleId(t) || activeRuleMeta(r.topicId)?.ruleId || "";
      if (rid) {
        st.detail.ruleId = rid;
        const known = (st.data?.rules || []).find((x) => x.topicId === r.topicId && x.ruleId === rid);
        st.detail.result = known?.fail ? "fail" : "all";
        await loadTurns(false, true);
      } else {
        paint();
      }
      return;
    }
    const known = (st.data?.rules || []).find((x) => x.topicId === r.topicId && x.ruleId === r.ruleId);
    st.detail.result = known?.fail ? "fail" : "all";
    await loadTurns(false, false);
  }

  async function loadTurns(more, allowEmpty404 = false) {
    const d = st.detail;
    if (!d.ruleId) return;
    const gen = ++d.gen;
    d.loading = true; d.moreError = "";
    if (!more) { d.items = null; d.error = ""; }
    paint();
    try {
      const res = await api(turnsQuery(d, more ? (d.items?.length || 0) : 0, PAGE));
      if (gen !== st.detail.gen) return;
      d.rule = res.rule;
      d.total = res.total;
      d.items = more ? [...(d.items || []), ...res.items] : res.items;
    } catch (e) {
      if (gen !== st.detail.gen) return;
      if (allowEmpty404 && e?.status === 404) {
        d.rule = null;
        d.items = [];
        d.total = 0;
        d.error = "";
      } else {
        const message = e?.status === 404 ? _t("这条规则还没有检查记录：可能记忆已被清理，或地址不对。") : errMsg(e, _t("暂时读不到逐轮记录"));
        if (more) d.moreError = message; else d.error = message;
      }
    } finally {
      if (gen === st.detail.gen) { d.loading = false; paint(); }
    }
  }

  async function toggleMark(row) {
    const d = st.detail, id = `${row.sessionId}|${row.turn}`;
    if (d.busy.has(id)) return;
    d.busy.add(id); paint();
    const want = !row.falsePositive;
    try {
      await api("/api/memory/harness/marks", { method: "POST", body: JSON.stringify({ sessionId: row.sessionId, turnNo: row.turn, topicId: d.topicId, falsePositive: want }) });
      row.falsePositive = want;
      st.stale = true;
      try { const res = await api(turnsQuery(d, 0, 1)); if (d === st.detail) d.rule = res.rule; } catch { /* 下次重读 */ }
    } catch (e) {
      window.piNotice?.show({ key: "mh-mark", tone: "error", text: `${want ? _t("没标上") : _t("没撤销成")}${_t("：")}${errMsg(e, _t("请稍后再试"))}` });
    } finally {
      d.busy.delete(id);
      if (d === st.detail) paint();
    }
  }

  async function switchRuleMode(topicId, mode) {
    const d = st.detail;
    if (d.modeBusy || !topicId || topicId === PLATFORM_BROWSER) return;
    d.modeBusy = true; d.actionError = "";
    paint();
    try {
      await api("/api/memory/harness/rules/mode", { method: "POST", body: JSON.stringify({ topicId, mode }) });
      st.stale = true;
      window.piNotice?.show({ key: "mh-mode", tone: "ok", text: mode === "enforce" ? _t("已转正：后续回合不通过将要求补齐重做") : _t("已退回观察期：后续只记账不打回") });
      await Promise.all([loadOverview(true), loadLibrary()]);
      if (d === st.detail && d.ruleId) await loadTurns(false, d.kind === "topic");
    } catch (e) {
      d.actionError = errMsg(e, _t("切换规则模式失败"));
      window.piNotice?.show({ key: "mh-mode", tone: "error", text: _t("切换失败：{actionError}", { actionError: d.actionError }) });
    } finally {
      if (d === st.detail) { d.modeBusy = false; paint(); }
    }
  }

  async function runTopicDecision(url, body, okText, backAfter = false) {
    const d = st.detail;
    if (d.actionBusy) return;
    d.actionBusy = true; d.actionError = "";
    paint();
    try {
      await api(url, { method: "POST", body: JSON.stringify(body || {}) });
      st.stale = true; st.lib.feed.state = "idle";
      if (okText) window.piNotice?.show({ key: "mh-topic-act", tone: "ok", text: okText });
      await Promise.all([loadOverview(true), loadLibrary()]);
      if (backAfter) goHash(tabHref(st.lastTab), true);
    } catch (e) {
      d.actionError = errMsg(e);
    } finally {
      if (d === st.detail) { d.actionBusy = false; paint(); }
    }
  }

  /* ------------------------------ 记忆动作（归属 / 冲突 / 改归类 / 规则草稿 / 删除 / 问询） ------------------------------ */

  async function resolveScopeInline(o) {
    const si = st.scopeInline, draft = si.draft;
    if (!draft || draft.id !== o.id || !draft.domain) return;
    if (draft.domain === "personal" ? !draft.sub : (!draft.project || !draft.module)) return;
    si.busyId = o.id; si.error = "";
    paint();
    try {
      await api(`${PM_API}/pipeline/scopes/${encodeURIComponent(o.id)}/resolve`, {
        method: "POST",
        body: JSON.stringify({
          domain: draft.domain,
          project: draft.domain === "project" ? draft.project : null,
          sub: draft.domain === "personal" ? draft.sub : null,
          module: draft.domain === "project" ? draft.module : null
        })
      });
      st.lib.scopes = st.lib.scopes.filter((x) => x.id !== o.id);
      si.openId = ""; si.draft = null;
      st.stale = true;
      st.lib.feed.state = "idle";
      void loadOverview(true);
      void loadLibrary();
    } catch (e) {
      si.error = errMsg(e);
    } finally {
      si.busyId = "";
      paint();
    }
  }

  async function resolveConflict(t, choice) {
    const d = st.detail;
    if (d.actionBusy) return;
    d.actionBusy = true; d.actionError = "";
    paint();
    try {
      await api(`${PM_API}/pipeline/topics/${encodeURIComponent(t.id)}/resolve`, { method: "POST", body: JSON.stringify({ choice }) });
      st.stale = true;
      st.lib.feed.state = "idle";
      await Promise.all([loadOverview(true), loadLibrary()]);
      goHash(tabHref(st.lastTab), true);
    } catch (e) {
      d.actionError = errMsg(e);
      paint();
    } finally {
      if (d === st.detail) { d.actionBusy = false; paint(); }
    }
  }

  const draftUrl = (topicId) => `${PM_API}/pipeline/topics/${encodeURIComponent(topicId)}/constraint/draft`;

  function setEditDraft(topicId, draft) {
    const d = st.detail;
    if (!d.edit || d.edit.id !== topicId) return;
    d.edit = { ...d.edit, draft };
    paint();
  }

  async function startRuleDraft(t) {
    const d = st.detail;
    if (!d.edit || d.edit.id !== t.id) return;
    d.edit = { ...d.edit, constraint: "hard", draftChecked: true, draft: { state: "running" } };
    d.actionError = "";
    paint();
    try {
      await api(draftUrl(t.id), { method: "POST", body: "{}" });
    } catch (e) {
      setEditDraft(t.id, { state: "error", error: errMsg(e) });
      return;
    }
    void pollRuleDraft(t);
  }

  async function pollRuleDraft(t) {
    const d = st.detail, tok = (d.draftTok = {});
    for (let i = 0; ; i++) {
      await new Promise((res) => setTimeout(res, DRAFT_POLL_MS[Math.min(i, DRAFT_POLL_MS.length - 1)]));
      if (d !== st.detail || d.draftTok !== tok || d.edit?.id !== t.id || d.edit.draft?.state !== "running") return;
      let job;
      try { job = (await api(draftUrl(t.id))).job; }
      catch (e) { setEditDraft(t.id, { state: "error", error: errMsg(e) }); return; }
      if (!job) { setEditDraft(t.id, { state: "error", error: _t("生成任务不见了，请重新生成") }); return; }
      if (job.state === "ready") { setEditDraft(t.id, { state: "ready", draft: job.draft, at: job.finishedAt }); return; }
      if (job.state === "error") { setEditDraft(t.id, { state: "error", error: job.error || _t("没有写成"), infeasible: !!job.infeasible, at: job.finishedAt }); return; }
    }
  }

  async function resumeRuleDraft(t, autoStart) {
    const d = st.detail;
    if (!d.edit || d.edit.id !== t.id || d.edit.draftChecked) return;
    d.edit = { ...d.edit, draftChecked: true, draft: { state: "checking" } };
    paint();
    let job = null;
    try { job = (await api(draftUrl(t.id))).job; } catch { /* 查不到当没有 */ }
    if (d !== st.detail || d.edit?.id !== t.id || d.edit.draft?.state !== "checking") return;
    if (!job || (autoStart && job.state === "error" && !job.infeasible)) {
      setEditDraft(t.id, null);
      if (autoStart) void startRuleDraft(t);
      return;
    }
    if (job.state === "running") { setEditDraft(t.id, { state: "running", at: job.startedAt, restored: true }); void pollRuleDraft(t); return; }
    setEditDraft(t.id, job.state === "ready"
      ? { state: "ready", draft: job.draft, at: job.finishedAt, restored: true }
      : { state: "error", error: job.error || _t("没有写成"), infeasible: !!job.infeasible, at: job.finishedAt, restored: true });
  }

  function openEditPanel(t, forceHard = false, autoStart = false) {
    const d = st.detail;
    d.delOpen = false;
    d.editOpen = true;
    d.actionError = "";
    d.edit = {
      id: t.id, tier: t.tier, constraint: forceHard ? "hard" : editLevel(t), draft: null, draftChecked: false,
      domain: t.domain, project: t.project || "",
      sub: t.domain === "personal" ? (t.sub || "流程") : "", /* i18n-ok: 子类是数据取值（服务端按中文存），不能存译文 */
      module: t.domain === "project" ? (t.module || "cross") : ""
    };
    paint();
    if (d.edit.constraint === "hard") void resumeRuleDraft(t, autoStart);
  }

  const scopeChanged = (r, t) => r.tier !== t.tier || r.domain !== t.domain
    || (r.domain === "personal" ? r.sub !== (t.sub || "流程") /* i18n-ok: 数据取值比对 */ : ((r.project || "") !== (t.project || "") || (r.module || "cross") !== (t.module || "cross")));
  const constraintChanged = (r, t) => r.constraint !== editLevel(t) || (r.constraint === "hard" && r.draft?.state === "ready");

  async function saveTopicEdit(t) {
    const d = st.detail, r = d.edit;
    if (!r || r.id !== t.id || d.actionBusy) return;
    if (r.domain === "personal" ? !r.sub : (!r.project || !r.module)) return;
    d.actionBusy = true; d.actionError = "";
    paint();
    try {
      let topicId = t.id;
      if (scopeChanged(r, t)) {
        const res = await api(`${PM_API}/pipeline/topics/${encodeURIComponent(t.id)}/scope`, {
          method: "POST",
          body: JSON.stringify({
            tier: r.tier, domain: r.domain,
            project: r.domain === "project" ? r.project : null,
            sub: r.domain === "personal" ? r.sub : null,
            module: r.domain === "project" ? r.module : null
          })
        });
        topicId = res?.topicId || t.id;
      }
      if (constraintChanged(r, t)) {
        await api(`${PM_API}/pipeline/topics/${encodeURIComponent(topicId)}/constraint`, {
          method: "POST",
          body: JSON.stringify({ level: r.constraint, rule: r.constraint === "hard" ? (r.draft?.draft || null) : null })
        });
      }
      d.editOpen = false; d.edit = null;
      st.stale = true; st.lib.feed.state = "idle";
      await Promise.all([loadOverview(true), loadLibrary()]);
      if (topicId !== t.id) { goHash(topicHref(topicId), true); return; }
      const updated = findTopic(topicId);
      const rid = topicActiveRuleId(updated);
      if (rid) { d.ruleId = rid; await loadTurns(false, true); }
    } catch (e) {
      d.actionError = errMsg(e);
    } finally {
      if (d === st.detail) { d.actionBusy = false; paint(); }
    }
  }

  async function decideConstraintSoft(t) {
    const d = st.detail;
    if (d.actionBusy) return;
    d.actionBusy = true; d.actionError = "";
    paint();
    try {
      await api(`${PM_API}/pipeline/topics/${encodeURIComponent(t.id)}/constraint`, { method: "POST", body: JSON.stringify({ level: "soft", rule: null }) });
      st.stale = true; st.lib.feed.state = "idle";
      await Promise.all([loadOverview(true), loadLibrary()]);
    } catch (e) {
      d.actionError = errMsg(e);
    } finally {
      if (d === st.detail) { d.actionBusy = false; paint(); }
    }
  }

  async function deleteTopic(t) {
    const d = st.detail;
    if (d.actionBusy) return;
    d.actionBusy = true; d.actionError = "";
    paint();
    try {
      await api(`${PM_API}/pipeline/topics/${encodeURIComponent(t.id)}`, { method: "DELETE" });
      d.delOpen = false; d.editOpen = false; d.edit = null;
      st.stale = true; st.lib.feed.state = "idle";
      await Promise.all([loadOverview(true), loadLibrary()]);
      goHash(tabHref(st.lastTab), true);
    } catch (e) {
      d.actionError = errMsg(e);
    } finally {
      if (d === st.detail) { d.actionBusy = false; paint(); }
    }
  }

  function askPrompt(t) {
    const scope = scopeLabel(topicScopeKey(t));
    const mode = t.pending ? _t("待确认（不会被会话读到）") : t.tier === "material" ? _t("素材层（不会被会话读到）") : TIER[t.tier] || t.tier;
    const lines = [oneLine(t.statement), "", _t("背景：")];
    lines.push(_t("- 归属与消费：{scope} · {v2} · {mode}{v4}", { scope, v2: topicKindLabel(t), mode, v4: t.imported ? "" : _t("，{score} 分", { score: t.score }) }));
    if (t.condition) lines.push(_t("- 适用条件：{v1}", { v1: clip(t.condition, 120) }));
    if (t.signals?.remembered) lines.push(_t("- 你明说过「记住」"));
    const shown = (t.evidence || []).slice(0, 3);
    for (const e of shown) lines.push(_t("- 依据：{v1} 你说过「{v2}」（会话 {v3}{v4}）", { v1: shortDay(e.at), v2: clip(e.quote, 120), v3: String(e.sessionId || "").replace(/^rt-/, "").slice(0, 8), v4: e.explicit ? _t("，明确指令") : "" }));
    const total = t.memberIds?.length || 0;
    if (total > shown.length) lines.push(_t("- 另有 {v1} 条依据未列出", { v1: total - shown.length }));
    if (t.history?.length) lines.push(_t("- 表述的演变（旧→新）：{v1} → 现在", { v1: t.history.map((x) => `${shortDay(x.at)} ${clip(x.statement, 80)}`).join(" → ") }));
    if (t.pending) {
      const old = findTopic(t.pending.withTopicId);
      lines.push(_t("- 冲突：和已有的「{v1}」相反；{v2}；等你裁决", { v1: old ? clip(old.statement, 100) : _t("（已有的这条已经不在了）"), v2: clip(t.pending.reason, 80) }));
    }
    lines.push(t.imported ? _t("- 来源：从旧机制导入{v1}", { v1: t.imported.evidence ? _t("，当时的确认依据：{v1}", { v1: clip(t.imported.evidence, 120) }) : "" }) : _t("- 来源：由你在平台会话里说过的话提炼"));
    return [_t("引用平台记忆（编号 {id} · {scope} · {v3}）：", { id: t.id, scope, v3: topicKindLabel(t) }), "", ...lines.map((l) => (l ? `> ${l}` : ">"))].join("\n");
  }

  function askTopic(t) {
    if (typeof rtStartNewSession !== "function") {
      if (typeof announce === "function") announce(_t("请到「会话」页新建会话"));
      return;
    }
    const prompt = askPrompt(t), head = prompt.split("\n")[0];
    const draft = typeof rtImageDraft === "function" ? rtImageDraft("new") : null;
    rtStartNewSession(draft && String(draft.text || "").includes(head) ? "" : prompt, null);
  }

  /* ------------------------------ 公用 UI 小件 ------------------------------ */

  const errorState = (title, desc, retry) => h("section", { class: "error-state", role: "alert" },
    h("h3", { class: "error-state-title" }, title), h("p", { class: "error-state-desc" }, desc),
    h("div", { class: "error-state-actions" }, h("button", { type: "button", class: "btn small", onclick: retry }, _t("重新读取"))));
  const skeleton = (n, label) => h("div", { class: "card settings-rows dvh-skeleton", role: "status", "aria-label": label },
    ...Array.from({ length: n }, () => h("div", { class: "settings-row" },
      h("span", { class: "settings-row-text" }, h("i", { class: "settings-skeleton-line main" }), h("i", { class: "settings-skeleton-line sub" })))));

  function chips(label, id, options, current, pick) {
    return h("div", { class: "dvh-filters" }, h("div", { class: "dvh-filter" },
      h("span", { class: "dvh-filter-label", id }, label),
      h("div", { class: "rt-chips", role: "group", "aria-labelledby": id }, ...options.map(([v, text]) =>
        h("button", { type: "button", class: "filter-chip", "aria-pressed": String(current === v), onclick: () => { if (current !== v) pick(v); } }, text)))));
  }

  /* ------------------------------ 待你处理（二级页）与首页入口 ------------------------------ */

  const ATTENTION_BADGE = {
    conflict: () => ["bad", _t("有冲突")],
    scope: () => ["", _t("归属待定")],
    "repeat-leak": () => ["bad", _t("规则可能漏检")],
    "false-positive": () => ["warn", _t("误报偏高")],
    "observe-ready": () => ["accent", _t("可转正")],
    "repeat-suggest-rule": () => ["warn", _t("建议补规则")],
    repeat: (a) => ["warn", _t("被重提 {count} 次", { count: a.count })],
    stale: () => ["", _t("久未复核")],
    handoff: () => ["accent", _t("移交提议")],
    "handoff-conflict": () => ["bad", _t("与规范矛盾")],
    "handoff-approved": () => ["", _t("移交落地中")],
    "needs-rule": () => ["", _t("待补规则")],
    uncertain: () => ["", _t("约束待定")],
    "align-plan": () => ["accent", _t("首次扫描待确认")],
    "align-newer": () => ["warn", _t("可能是你改口了")],
    "align-missing": () => ["", _t("平台漏了")],
    "align-runtime": () => ["bad", _t("runtime 说法不一")],
    "align-duplicate": () => ["", _t("平台条目重复")],
    "align-failed": () => ["bad", _t("修正没改成")]
  };

  function attentionHref(a) {
    if (a.topicId === PLATFORM_BROWSER && a.ruleId) return ruleHref(a.topicId, a.ruleId);
    if (a.topicId) return topicHref(a.topicId);
    if (a.kind === "conflict" || a.kind === "scope") return `${ROOT}/library`;
    return "";
  }

  function attentionDetail(a) {
    const base = sentence(a.detail);
    if (a.kind === "repeat-leak" && a.saidAt) return _t("{base}最近重提 {v2}，点进核查逐轮记录。", { base, v2: when(a.saidAt) });
    if (a.kind === "observe-ready") return _t("{base}点进决定是否转正。", { base });
    if (a.kind === "repeat-suggest-rule") return _t("{base}点进统一详情确认是否生成规则草稿。", { base });
    if (a.kind === "stale") return base;
    if (a.kind === "handoff" || a.kind === "handoff-conflict") return _t("{base}点进决定。", { base });
    if (a.kind !== "repeat") return base;
    const level = findOverviewTopic(a.topicId)?.level;
    if (level === "hard") return _t("{base}强约束已在检查，可能漏检。", { base });
    if (level === "needs-rule") return _t("{base}这条现在是待补规则，没有在检查。", { base });
    return base;
  }

  function scopeInlineRow(o) {
    const si = st.scopeInline;
    const open = si.openId === o.id;
    const busy = si.busyId === o.id;
    const projectName = o.sessionProject || o.suggestion?.project || "";
    const draft = si.draft?.id === o.id ? si.draft : null;
    const openPanel = () => {
      if (open) { si.openId = ""; si.draft = null; si.error = ""; paint(); return; }
      const defDomain = o.suggestion?.domain || (projectName ? "project" : "personal");
      si.openId = o.id;
      si.error = "";
      si.draft = defDomain === "personal"
        ? { id: o.id, domain: "personal", project: "", sub: o.suggestion?.sub || "", module: "" }
        : { id: o.id, domain: "project", project: projectName, sub: "", module: o.suggestion?.module || "cross" };
      paint();
    };
    const setDomain = (domain) => {
      si.draft = domain === "personal"
        ? { id: o.id, domain: "personal", project: "", sub: "", module: "" }
        : { id: o.id, domain: "project", project: projectName, sub: "", module: o.suggestion?.module || "cross" };
      si.error = "";
      paint();
    };
    const setDraft = (patch) => { if (!draft) return; si.draft = { ...draft, ...patch }; si.error = ""; paint(); };
    const ready = !!draft && (draft.domain === "personal" ? !!draft.sub : (!!draft.project && !!draft.module));
    const desc = projectName
      ? _t("这句话归「个人偏好」还是「项目 {projectName}」？点这里直接判定，不用跳去别的页面。", { projectName })
      : _t("这句话归哪一类？点这里直接判定，不用跳去别的页面。");
    return h("div", { class: "mh-scope-wrap", "data-scope-id": o.id },
      h("button", { type: "button", class: "settings-row settings-row-link dvh-row mh-row-btn", "aria-expanded": String(open), onclick: openPanel },
        h("span", { class: "settings-row-text" },
          h("span", { class: "dvh-row-title" }, h("b", {}, o.topic || clip(o.statement || o.quote, 18)), badge("", _t("归属待定"))),
          h("p", { class: "dvh-reason" }, desc)),
        chev()),
      open && draft ? h("div", { class: "mh-inline-panel" },
        o.quote ? h("div", { class: "mh-inline-quote" }, _t("你说过：“{quote}”", { quote: o.quote })) : null,
        o.statement ? h("p", { class: "dvh-muted" }, _t("提炼成：{statement}", { statement: o.statement })) : null,
        o.reason ? h("p", { class: "dvh-muted" }, `${o.reasonSource === "judge" ? _t("开推理再判仍不确定") : _t("提炼时没把握")}${_t("：")}${o.reason}`) : null,
        h("div", { class: "mh-field-row" },
          h("span", { class: "mh-field-label" }, _t("归属")),
          h("div", { class: "rt-chips", role: "group", "aria-label": _t("归属选择") },
            h("button", { type: "button", class: "filter-chip", "aria-pressed": String(draft.domain === "personal"), disabled: busy, onclick: () => setDomain("personal") }, _t("个人偏好")),
            h("button", { type: "button", class: "filter-chip", "aria-pressed": String(draft.domain === "project"), disabled: busy || !projectName, onclick: () => setDomain("project") }, projectName ? _t("项目 {projectName}", { projectName }) : _t("项目（缺项目名）")))),
        draft.domain === "personal"
          ? h("div", { class: "mh-field-row" },
              h("span", { class: "mh-field-label" }, _t("性质")),
              h("div", { class: "rt-chips", role: "group", "aria-label": _t("性质选择") },
                ...PERSONAL_SUBS.map((s) => h("button", { type: "button", class: "filter-chip", "aria-pressed": String(draft.sub === s), disabled: busy, onclick: () => setDraft({ sub: s }) }, _t(s)))))
          : h("div", { class: "mh-field-row" },
              h("span", { class: "mh-field-label" }, _t("模块")),
              h("select", { "aria-label": _t("模块选择"), disabled: busy, onchange: (e) => setDraft({ module: e.target.value }) },
                ...moduleOptions().map((m) => h("option", { value: m.id, selected: draft.module === m.id }, m.label)))),
        si.error ? h("p", { class: "mh-alert", role: "alert" }, si.error) : null,
        h("div", { class: "mh-actions" },
          h("button", { type: "button", class: "btn small primary", disabled: busy || !ready, onclick: () => void resolveScopeInline(o) }, busy ? _t("保存中…") : _t("确定归属")),
          h("button", { type: "button", class: "btn small ghost", disabled: busy, onclick: () => { si.openId = ""; si.draft = null; si.error = ""; paint(); } }, _t("取消")))) : null);
  }

  /** 记忆对齐的一项：点开原地看两边说法并选以哪边为准，不跳页 */
  function alignInlineRow(a) {
    const al = st.align;
    const open = al.openId === a.key;
    const busy = al.busyId === a.key;
    const f = (al.data?.findings || []).find((x) => x.id === a.findingId) || null;
    const [tone, label] = (ATTENTION_BADGE[a.kind] || (() => ["", _t("待处理")]))(a);
    const toggle = () => {
      if (open) { al.openId = ""; al.draft = ""; al.error = ""; paint(); return; }
      al.openId = a.key; al.error = "";
      al.draft = a.kind === "align-newer" || a.kind === "align-missing" ? (f?.items?.[0]?.text || "") : "";
      if (!al.data && al.state !== "loading") void loadAlignment();
      paint();
    };
    const quote = (who, text) => h("div", { class: "mh-inline-quote" }, _t("{who}：“{text}”", { who, text }));
    const btn = (text, choice, primary) => h("button", { type: "button", class: `btn small${primary ? " primary" : " ghost"}`, disabled: busy, onclick: () => void decideAlign(a, choice) }, busy ? _t("保存中…") : text);
    const input = (labelText) => h("label", { class: "mh-align-field" },
      h("span", { class: "mh-field-label" }, labelText),
      h("textarea", { class: "mh-align-input", rows: 2, maxlength: 400, disabled: busy, value: al.draft, oninput: (e) => { al.draft = e.target.value; } }));
    const who = (it) => _t("{rt} 记的", { rt: runtimeLabel(it.runtime) });
    let body = [];
    let actions = [];
    if (a.kind === "align-plan") {
      body = [h("p", { class: "dvh-muted" }, _t("确认后在后台跑一轮，之后每晚只判新变化；花费和会话计入自愈每日预算。"))];
      actions = [btn(_t("确认开始"), "confirm", true)];
    } else if (!f) {
      body = [h("p", { class: "dvh-muted" }, al.state === "error" ? _t("暂时读不到这条的详情") : _t("正在读取…"))];
    } else {
      const items = f.items || [];
      const plat = f.platform || [];
      body = [
        ...plat.map((p) => quote(_t("平台记忆「{topic}」", { topic: p.topic }), p.statement)),
        ...items.map((it, i) => quote(a.kind === "align-runtime" ? `${i === 0 ? "A" : "B"} · ${who(it)}` : who(it), it.text)),
        // 原因已在行副标题里，展开后不再重复
        f.reason && f.reason !== a.detail ? h("p", { class: "dvh-muted" }, sentence(f.reason)) : null
      ];
      if (a.kind === "align-newer") {
        body.push(input(_t("新说法")));
        actions = [btn(_t("按新说法更新平台"), "runtime", true), btn(_t("保留平台说法"), "platform")];
      } else if (a.kind === "align-missing") {
        body.push(input(_t("补进平台")));
        actions = [btn(_t("是我的要求，补进平台"), "adopt", true), btn(_t("忽略"), "dismiss")];
      } else if (a.kind === "align-runtime") {
        if (f.suggest) body.push(h("p", { class: "dvh-muted" }, _t("建议以较新的 {side} 为准。", { side: f.suggest.toUpperCase() })));
        body.push(input(_t("或写一句")));
        actions = [btn(_t("以 A 为准"), "a", f.suggest === "a"), btn(_t("以 B 为准"), "b", f.suggest === "b"), btn(_t("按我写的"), "custom"), btn(_t("忽略"), "dismiss")];
      } else if (a.kind === "align-duplicate") {
        actions = [btn(_t("合并成一条"), "merge", true), btn(_t("保留两条"), "keep")];
      } else if (a.kind === "align-failed") {
        actions = [btn(_t("再试一次"), "retry", true), btn(_t("忽略"), "dismiss")];
      }
    }
    return h("div", { class: "mh-scope-wrap", "data-align-id": a.findingId || "plan" },
      h("button", { type: "button", class: "settings-row settings-row-link dvh-row mh-row-btn", "aria-expanded": String(open), onclick: toggle },
        h("span", { class: "settings-row-text" },
          h("span", { class: "dvh-row-title" }, h("b", {}, a.title), badge(tone, label)),
          h("p", { class: "dvh-reason" }, sentence(a.detail))),
        chev()),
      open ? h("div", { class: "mh-inline-panel" },
        ...body.filter(Boolean),
        al.error ? h("p", { class: "mh-alert", role: "alert" }, al.error) : null,
        actions.length ? h("div", { class: "mh-actions" }, ...actions,
          h("button", { type: "button", class: "btn small ghost", disabled: busy, onclick: toggle }, _t("取消"))) : null) : null);
  }

  function renderAttentionEntry(item) {
    if (item.type === "scope-inline") return scopeInlineRow(item.sc);
    if (item.type === "align-inline") return alignInlineRow(item.a);
    const a = item.a;
    const [tone, label] = (ATTENTION_BADGE[a.kind] || (() => ["", _t("待处理")]))(a);
    const href = attentionHref(a);
    const body = h("span", { class: "settings-row-text" },
      h("span", { class: "dvh-row-title" }, h("b", {}, a.title), badge(tone, label)),
      h("p", { class: "dvh-reason" }, attentionDetail(a)));
    return href ? h("a", { class: "settings-row settings-row-link dvh-row", href }, body, chev()) : h("div", { class: "settings-row dvh-row" }, body);
  }

  function attentionEntries() {
    const o = st.data;
    const orderOf = (k) => { const i = ATTENTION_ORDER.indexOf(k); return i === -1 ? 99 : i; };
    const raw = o
      ? o.attention.filter((a) => a.kind !== "soft-sampling").toSorted((a, b) => orderOf(a.kind) - orderOf(b.kind) || (b.count || 0) - (a.count || 0))
      : [];
    const entries = [];
    for (const a of raw) {
      if (a.kind === "scope" && st.lib.scopes.length) {
        for (const sc of st.lib.scopes) entries.push({ type: "scope-inline", kind: "scope", sc });
        continue;
      }
      if (a.kind === "conflict") {
        const pendingConflicts = st.lib.items.filter((t) => t.pending);
        if (pendingConflicts.length) {
          for (const ct of pendingConflicts) {
            entries.push({
              type: "attention", kind: "conflict",
              a: { kind: "conflict", title: ct.topic || clip(ct.statement, 18), detail: ct.pending?.reason || _t("新的说法和已有的相反，选一边之前不会被会话读到"), topicId: ct.id }
            });
          }
          continue;
        }
      }
      if (String(a.kind).startsWith("align-")) { entries.push({ type: "align-inline", kind: a.kind, a }); continue; }
      entries.push({ type: "attention", kind: a.kind, a });
    }
    return entries;
  }

  function todosPage() {
    const o = st.data;
    const entries = o ? attentionEntries() : [];
    const shown = entries;
    const primary = shown.filter((e) => ATTENTION_PRIMARY.includes(e.kind));
    const routine = shown.filter((e) => !ATTENTION_PRIMARY.includes(e.kind));
    const split = primary.length > 0 && routine.length > 0;
    const rows = split
      ? [
          h("div", { class: "settings-row dvh-subhead" }, h("b", {}, _t("规则与重提")), h("span", { class: "dvh-count" }, _t("{length} 项", { length: primary.length }))),
          ...primary.map(renderAttentionEntry),
          h("div", { class: "settings-row dvh-subhead" }, h("b", {}, _t("例行复核与待定")), h("span", { class: "dvh-count" }, _t("{length} 项", { length: routine.length }))),
          ...routine.map(renderAttentionEntry)
        ]
      : shown.map(renderAttentionEntry);
    const missing = (o?.unavailable || []).filter((x) => x !== "记忆条目");
    return h("div", { class: "dvh-home dvh-sub", "data-mh-todos": "" },
      o && entries.length ? h("p", { class: "dvh-sub-intro" }, _t("{length} 项，点进去逐条决定", { length: entries.length })) : null,
      !o ? skeleton(3, _t("正在读取待你处理的事项…"))
        : !entries.length ? h("p", { class: "empty dvh-empty" }, _t("现在没有要你处理的事。"))
        : h("div", { class: "card settings-rows dvh-rows" }, ...rows),
      missing.length ? h("p", { class: "dvh-muted mh-note" }, _t("暂时读不到「{v1}」，这里可能不全。", { v1: missing.map((x) => _t(x)).join(_t("」「")) })) : null);
  }

  function todoSection() {
    const o = st.data;
    if (!o) return piHarness.section("mh-todo", _t("待你处理"), "", skeleton(1, _t("正在读取待你处理的事项…")));
    const entries = attentionEntries();
    const primary = entries.filter((e) => ATTENTION_PRIMARY.includes(e.kind)).length;
    const labels = [...new Set(entries.map((e) => e.kind === "scope" ? _t("归属待定") : (ATTENTION_BADGE[e.kind] || (() => ["", _t("待处理")]))(e.a || {})[1]))];
    return piHarness.todo({
      id: "mh-todo", count: entries.length, href: `${ROOT}/todos`,
      detail: labels.slice(0, 3).join(_t("、")) + (labels.length > 3 ? _t("等") : ""),
      kinds: [primary ? [_t("规则与重提"), primary, "warn"] : null, entries.length - primary ? [_t("例行复核与待定"), entries.length - primary, ""] : null].filter(Boolean),
      okText: _t("没有要你拍板的规则和记忆")
    });
  }

  function samplingCard() {
    const o = st.data;
    if (!o) return null;
    const s = o.sampling || { enabled: false, sampledTurns: 0, todaySampled: 0, dailyLimit: 20, complianceRate: null };
    const soft = o.review?.soft || { soft: 0, total: 0, hit: false };
    if (!s.enabled && !soft.hit) return null;
    const desc = s.enabled
      ? _t("每日最多抽 {dailyLimit} 轮，只统计不打回。{v2}", { dailyLimit: s.dailyLimit, v2: s.sampledTurns ? _t("累计已抽 {sampledTurns} 轮（遵守率 {v2}），今日 {todaySampled} 轮。", { sampledTurns: s.sampledTurns, v2: pct(s.complianceRate), todaySampled: s.todaySampled }) : _t("已开启，等待今日抽样。") })
      : _t("近 28 天 {total} 次重提里有 {soft} 次是软约束；开启后每日最多抽 {dailyLimit} 轮，只统计不打回。", { total: soft.total, soft: soft.soft, dailyLimit: s.dailyLimit });
    return h("div", { class: "card settings-rows mh-sampling-card" },
      h("div", { class: "settings-row dvh-row" },
        h("div", { class: "mh-switch-row" },
          h("span", { class: "settings-row-text" },
            h("span", { class: "dvh-row-title" }, h("b", {}, _t("软约束遵守度抽样")), s.enabled ? badge("ok", _t("运行中")) : badge("warn", _t("建议开启"))),
            h("p", { class: "dvh-reason" }, desc)),
          h("button", {
            type: "button", class: `btn small${s.enabled ? " primary" : ""}`, "aria-pressed": String(s.enabled),
            disabled: st.samplingBusy, onclick: () => void toggleSampling(!s.enabled)
          }, st.samplingBusy ? _t("保存中…") : (s.enabled ? _t("已开启") : _t("已关闭"))))));
  }

  function overviewSection() {
    const m = st.data?.metrics;
    const prev = (v) => _t("前 {days} 天 {v}", { days: m.days, v });
    return piHarness.section("mh-metrics", _t("概况"), m ? _t("近 {days} 天，对比前 {v2} 天", { days: m.days, v2: m.days }) : "",
      ...(!m ? [skeleton(1, _t("正在读取概况…"))] : piHarness.stats([
        [_t("注入会话"), String(m.current.injectedSessions), prev(String(m.previous.injectedSessions))],
        [_t("按需送达率"), pct(m.current.deliveryRate), prev(pct(m.previous.deliveryRate))],
        [_t("强约束不通过率"), pct(m.current.failRate), prev(pct(m.previous.failRate))]
      ], _t("打回后改正 {v1}（前 {days} 天 {v3}）", { v1: pct(m.current.correctionRate), days: m.days, v3: pct(m.previous.correctionRate) }))));
  }

  function ownSection(more = false) {
    const pubCount = st.lib.state === "ready"
      ? st.lib.items.filter((t) => t.tier !== "material").length
      : (st.data?.topics?.length || 0);
    const rules = st.data?.rules || [];
    const library = { title: _t("记忆库"), desc: _t("公共记忆，按个人 / 项目分组；动态里看最近变动"), right: _t("{pubCount} 条", { pubCount }), href: `${ROOT}/library`, attrs: { "data-mh-entry": "library" } };
    const rulesRow = { title: _t("规则与问题条目"), desc: _t("强约束的观察期、生效、停检，以及从未被消费、被重提、久未复核的记忆"), right: st.data ? _t("{length} 条规则", { length: rules.length }) : null, href: `${ROOT}/rules`, attrs: { "data-mh-entry": "rules" } };
    if (more) return piHarness.section("mh-own", _t("规则"), "", piHarness.rows([rulesRow]));
    if (isPublic()) return piHarness.section("mh-own", _t("记忆"), "", piHarness.rows([
      library,
      { title: _t("更多"), desc: _t("概况、规则、配置与记忆架构"), href: `${ROOT}/more`, attrs: { "data-mh-entry": "more" } }
    ]));
    return piHarness.section("mh-own", _t("记忆"), "", piHarness.rows([library, rulesRow]));
  }

  function moreSection() {
    const archMeta = st.cfg.arch.meta, unseen = archUnseen();
    const arch = h("a", { class: "settings-row settings-row-link dvh-row pm-arch-entry", href: "#/memory/architecture" },
      h("span", { class: "settings-row-text" },
        h("span", { class: "dvh-row-title" },
          h("b", {}, _t("记忆架构")),
          unseen ? h("span", { class: "mh-dot-new", "aria-label": _t("有更新") }) : null,
          archMeta?.latest ? badge("", unseen ? _t("{latest} · 有更新", { latest: archMeta.latest }) : archMeta.latest) : null),
        h("p", { class: "dvh-reason" }, _t("记忆从哪来、怎么送到会话；能和历史版本对比改动"))),
      chev());
    return piHarness.section("mh-more", _t("了解更多"), "", piHarness.rows([
      { title: _t("配置"), desc: _t("提炼与注入、软约束抽样、分流与移交"), href: `${ROOT}/config`, attrs: { "data-mh-entry": "config" } },
      arch
    ]));
  }

  function ruleStatusBadge(r) {
    if (!r.active) return badge("", _t("已停检"));
    if (r.mode === "observe") return r.observeReady ? badge("accent", _t("可转正")) : badge("", _t("观察期"));
    return badge("ok", _t("生效中"));
  }

  function ruleSummary(r) {
    if (r.active && r.mode === "observe") {
      const head = r.observeReady
        ? _t("观察期已满（{observeChecks}/{OBSERVE_MIN_CHECKS} 次 · {observeDays}/{OBSERVE_MIN_DAYS} 天）", { observeChecks: r.observeChecks, OBSERVE_MIN_CHECKS, observeDays: r.observeDays, OBSERVE_MIN_DAYS })
        : _t("观察期进度：适用 {observeChecks}/{OBSERVE_MIN_CHECKS} 次 · 已观察 {observeDays}/{OBSERVE_MIN_DAYS} 天", { observeChecks: r.observeChecks, OBSERVE_MIN_CHECKS, observeDays: r.observeDays, OBSERVE_MIN_DAYS });
      return [head, r.firstChecks ? _t("未通过 {v1}", { v1: pct(r.failRate) }) : _t("未通过 0 次"), _t("判错 {falsePositives}", { falsePositives: r.falsePositives }), _t("只记不拦")].join(" · ");
    }
    const closed = r.corrected + r.exhausted + r.interrupted;
    const after = !closed ? (r.firstFails ? _t("刚打回，还在等下一轮") : _t("没有打回过"))
      : !r.corrected && !r.exhausted ? _t("打回后再没检查到 {interrupted} 次", { interrupted: r.interrupted })
      : _t("打回 {closed} 次改正 {corrected} 次", { closed, corrected: r.corrected });
    if (r.topicId === PLATFORM_BROWSER) {
      const known = !r.unrecorded ? after : closed ? _t("有后续记录的 {closed} 次里改正 {corrected} 次", { closed, corrected: r.corrected }) : null;
      const unknown = r.unrecorded ? _t("{unrecorded} 次是回填的，查不到后续", { unrecorded: r.unrecorded }) : null;
      return [_t("只在发现问题时才记检查：{firstFails} 次全部不通过", { firstFails: r.firstFails }), known, unknown].filter(Boolean).join(" · ");
    }
    return [r.node === "deploy-request" ? _t("部署登记") : null, _t("第一次检查 {firstChecks} 次", { firstChecks: r.firstChecks }), _t("不通过 {v1}", { v1: pct(r.failRate) }), after, r.firstFails ? _t("判错 {falsePositives}", { falsePositives: r.falsePositives }) : null].filter(Boolean).join(" · ");
  }

  function ruleRowsView(rules) {
    return h("div", { class: "card settings-rows dvh-rows" }, ...rules.map((r) => {
      const href = r.topicId === PLATFORM_BROWSER || !r.active ? ruleHref(r.topicId, r.ruleId) : topicHref(r.topicId);
      return h("a", { class: "settings-row settings-row-link dvh-row", href },
        h("span", { class: "settings-row-text" },
          h("span", { class: "dvh-row-title" }, h("b", {}, r.topic), ruleStatusBadge(r)),
          h("p", { class: "dvh-reason" }, ruleSummary(r))),
        chev());
    }));
  }

  function topicBadge(t) {
    if (st.view === "repeated") return t.level === "hard" ? badge("bad", _t("规则可能漏检")) : badge("warn", _t("被重提 {repeats} 次", { repeats: t.repeats }));
    if (st.view === "stale") return badge("", _t("{v1} 天未触发", { v1: staleDaysOf(t) }));
    return badge("", LEVEL[t.level] || (t.tier === "A" ? _t("常驻") : _t("按需")));
  }

  function topicRowsView(topics) {
    return h("div", { class: "card settings-rows dvh-rows" }, ...topics.map((t) =>
      h("a", { class: "settings-row settings-row-link dvh-row", href: topicHref(t.id) },
        h("span", { class: "settings-row-text" },
          h("span", { class: "dvh-row-title" }, h("b", {}, t.topic), topicBadge(t)),
          h("p", { class: "dvh-reason" }, t.statement),
          h("p", { class: "dvh-muted" }, [t.tier === "A" ? (t.autoPromoted ? _t("常驻（自动升常驻）") : _t("常驻")) : _t("按需"), _t("送到过 {injectedSessions} 个会话", { injectedSessions: t.injectedSessions }), _t("被查到 {lookups} 次", { lookups: t.lookups }), _t("你最后一次提到 {v1}", { v1: day(t.lastSaidAt) })].join(" · "))),
        chev())));
  }

  function rulesPage() {
    const o = st.data;
    const isRules = st.view === "rules";
    const rows = !o ? [] : isRules ? o.rules : o.topics.filter((t) => t.flags.includes(st.view));
    return h("div", { class: "dvh-home dvh-sub", "data-mh-rules": "" },
      h("p", { class: "dvh-sub-intro", "aria-live": "polite" }, o ? _t("{length} 条{v2}", { length: rows.length, v2: isRules ? _t("规则") : _t("记忆") }) : ""),
      chips(_t("查看"), "mh-f-view", VIEWS, st.view, (v) => { st.view = v; paint(); }),
      h("div", { class: "dvh-list" },
        !o ? skeleton(4, _t("正在读取规则与条目…"))
          : !rows.length ? h("p", { class: "empty dvh-empty" }, VIEW_EMPTY[st.view])
          : isRules ? ruleRowsView(rows) : topicRowsView(rows)));
  }

  function overviewFoot() {
    const o = st.data;
    if (!o) return null;
    const from = !o.since ? _t("还没有记录：有新会话跑过之后，这里才有数据。")
      : _t("数据从 {v1} 开始{v2}。", { v1: day(o.since), v2: o.backfilledUntil ? _t("，{v1} 之前的是按会话记录回填的", { v1: day(o.backfilledUntil) }) : "" });
    return h("p", { class: "dvh-foot" }, _t("{from}每周一 09:00 自动复看一次，有新的待拍板项才通知；下次 {v2}。", { from, v2: when(o.review.nextRunAt) }));
  }

  function overviewPanel() {
    if (st.error && !st.data) return errorState(_t("暂时读不到记忆 harness 的数据"), st.error, () => void loadOverview(true));
    if (isPublic()) return h("div", { class: "dvh-home" }, todoSection(), ownSection());
    return h("div", { class: "dvh-home" },
      todoSection(), overviewSection(), ownSection(), moreSection(), overviewFoot());
  }

  /** 公开版「更多」二级页：首页收起来的概况、规则、配置与架构。 */
  function morePage() {
    if (st.error && !st.data) return errorState(_t("暂时读不到记忆的数据"), st.error, () => void loadOverview(true));
    return h("div", { class: "dvh-home", "data-mh-page": "more" }, overviewSection(), ownSection(true), moreSection(), overviewFoot());
  }

  /* ------------------------------ Tab 2：记忆库 ------------------------------ */

  function computeCatalogView() {
    const lib = st.lib;
    const pub = lib.items.filter((t) => lib.material || t.tier !== "material");
    const byScope = new Map();
    for (const t of pub) { const k = topicScopeKey(t); byScope.set(k, (byScope.get(k) || 0) + 1); }
    const scopes = [...byScope.keys()].toSorted((a, b) => (a === "personal" ? -1 : b === "personal" ? 1 : byScope.get(b) - byScope.get(a) || a.localeCompare(b)));
    if (lib.scope !== "all" && !byScope.has(lib.scope)) lib.scope = "all";
    const inScope = pub.filter((t) => lib.scope === "all" || topicScopeKey(t) === lib.scope);
    const isProject = lib.scope !== "all" && lib.scope !== "personal";

    const subCounts = new Map();
    for (const t of inScope) subCounts.set(t.sub, (subCounts.get(t.sub) || 0) + 1);
    const showSubs = lib.scope === "personal" && subCounts.size > 1;
    if (!showSubs) lib.sub = "all";

    const modCounts = new Map();
    if (isProject) for (const t of inScope) { const k = topicModule(t); modCounts.set(k, (modCounts.get(k) || 0) + 1); }
    const modOrder = [...libModules().map((m) => m.id).filter((id) => id !== "cross" && modCounts.get(id)), ...(modCounts.get("cross") ? ["cross"] : [])].filter((k) => modCounts.get(k));
    const showModules = isProject && modOrder.length > 1;
    if (!showModules || (lib.module !== "all" && !modCounts.has(lib.module))) lib.module = "all";

    const inSub = inScope.filter((t) => (isProject ? (lib.module === "all" || topicModule(t) === lib.module) : (lib.sub === "all" || t.sub === lib.sub)));
    const tierCounts = new Map();
    for (const t of inSub) if (!t.pending) tierCounts.set(t.tier, (tierCounts.get(t.tier) || 0) + 1);
    const constraintCounts = new Map();
    for (const t of inSub) if (!t.pending) constraintCounts.set(constraintLevel(t), (constraintCounts.get(constraintLevel(t)) || 0) + 1);

    const list = inSub
      .filter((t) => lib.layer === "all" || (t.tier === lib.layer && !t.pending))
      .filter((t) => lib.constraint === "all" || (constraintLevel(t) === lib.constraint && !t.pending))
      .toSorted((a, b) => Number(!!b.pending) - Number(!!a.pending)
        || Number(a.tier === "material") - Number(b.tier === "material")
        || Number(!isGoal(a)) - Number(!isGoal(b))
        || (a.tier === b.tier ? 0 : a.tier === "A" ? -1 : 1)
        || (b.score || 0) - (a.score || 0)
        || a.id.localeCompare(b.id));

    const matN = lib.status?.counts
      ? Object.values(lib.status.counts.projects || {}).reduce((n, p) => n + (p.material || 0), 0) + (lib.status.counts.personal?.material || 0)
      : 0;

    const projectKey = scopes.find((k) => k !== "personal") || "project:pi-agent";
    const groupOf = (key, label, items, review) => ({ key, label, items, review });
    const modGroups = (items, projectLabel) => {
      const counts = new Map();
      for (const t of items) counts.set(topicModule(t), (counts.get(topicModule(t)) || 0) + 1);
      const order = [...libModules().map((m) => m.id).filter((id) => id !== "cross" && counts.get(id)), ...(counts.get("cross") ? ["cross"] : [])];
      return order.map((k) => {
        const name = k === "cross" ? _t("待归类") : moduleName(k);
        return groupOf(k, projectLabel ? `${projectLabel} · ${name}` : name, items.filter((t) => topicModule(t) === k), { domain: "project", project: projectLabel || scopeLabel(projectKey), module: k });
      });
    };

    const groups = lib.scope === "personal" && lib.sub === "all"
      ? PERSONAL_SUBS.filter((k) => subCounts.get(k)).map((k) => groupOf(k, _t(k), list.filter((t) => t.sub === k), { domain: "personal", project: null, sub: k })).filter((g) => g.items.length)
      : isProject && lib.module === "all"
      ? modGroups(list).filter((g) => g.items.length)
      : lib.scope === "all"
      ? [
          ...(list.some((t) => t.domain === "personal") ? [groupOf("personal", _t("个人偏好"), list.filter((t) => t.domain === "personal"), { domain: "personal", project: null, sub: null })] : []),
          ...modGroups(list.filter((t) => t.domain !== "personal"), scopeLabel(projectKey)).filter((g) => g.items.length)
        ]
      : null;

    return { pub, scopes, byScope, inScope, inSub, tierCounts, constraintCounts, subCounts, showSubs, isProject, modCounts, modOrder, showModules, groups, list, matN };
  }

  function libRowBadge(t) {
    if (t.pending) return badge("bad", _t("待确认"));
    if (t.handoff?.status === "completed") return badge("", _t("已移交"));
    const lv = constraintLevel(t);
    if (lv === "hard") return t.constraint?.mode === "observe" ? badge("", _t("观察期")) : badge("ok", _t("强约束"));
    if (lv === "needs-rule") return badge("warn", _t("待补规则"));
    if (lv === "uncertain") return badge("", _t("约束待定"));
    if (t.tier === "material") return badge("", _t("素材"));
    return null;
  }

  function libTopicRow(t) {
    const meta = [
      t.domain === "personal" ? _t(t.sub || "流程") : null, /* i18n-ok: 子类是数据取值，显示时再翻译 */
      t.pending ? _t("冲突待确认") : (t.tier === "A" && t.autoPromoted ? _t("常驻（自动升）") : (TIER[t.tier] || t.tier)),
      _t("{v1} 个会话", { v1: t.signals?.sessions || 0 }),
      _t("最近 {v1}", { v1: shortDay(t.signals?.lastAt) }),
      t.injectMode === "rule-only" && constraintLevel(t) === "hard" && t.handoff?.status !== "completed" ? _t("只检查") : null
    ].filter(Boolean).join(" · ");
    return h("a", { class: "settings-row settings-row-link dvh-row", href: topicHref(t.id), "data-id": t.id },
      h("span", { class: "settings-row-text" },
        h("span", { class: "dvh-row-title" }, h("b", {}, t.statement), libRowBadge(t)),
        h("p", { class: "dvh-muted" }, meta)),
      chev());
  }

  function reviewLabel(scope) {
    if (!scope) return _t("当前分类");
    if (scope.domain === "personal") return scope.sub ? _t("个人偏好 · {sub}", { sub: scope.sub }) : _t("个人偏好");
    return `${scope.project} · ${scope.module === "cross" ? _t("待归类") : moduleName(scope.module)}`;
  }

  function reviewPanelView() {
    const lib = st.lib, r = lib.review, result = r?.result;
    if (!r && !lib.reviewError) return null;
    const ready = r?.phase === "ready" && result;
    const sel = ready ? reviewSelection() : null;
    const unitTag = (u) => u.kind === "merge" ? _t("合并 {length} 条", { length: u.topicIds.length }) : u.kind === "simplify" ? _t("精简") : _t("冲突待裁决");
    return h("section", { class: "card mh-review-card", "aria-label": _t("分类记忆整理") },
      h("div", { class: "mh-review-head" },
        h("div", {}, h("h3", {}, _t("合并、简化与冲突检测")), h("p", { class: "dvh-muted" }, reviewLabel(r?.scope))),
        r?.phase !== "running" ? h("button", { type: "button", class: "btn small ghost", disabled: lib.reviewBusy, onclick: () => { lib.review = null; lib.reviewError = ""; paint(); } }, _t("收起")) : null),
      h("div", { role: "status", "aria-live": "polite" },
        r?.phase === "running" ? h("p", { class: "dvh-muted" }, _t("正在检查当前分类的记忆，完成后显示整理建议…")) : null,
        r?.phase === "error" ? h("p", { class: "mh-alert" }, _t("检查失败：{error}", { error: r.error })) : null,
        result ? h("p", { class: "dvh-muted" }, _t("检查 {total} 条 · 归并为 {merged} 组 · 精简 {simplified} 条 · 冲突 {conflicts} 处", { total: result.total, merged: result.merged, simplified: result.simplified, conflicts: result.conflicts })) : null,
        r?.phase === "applied" ? h("p", { class: "dvh-muted" }, _t("已应用 {v1} 项整理结果。", { v1: r.applied ?? 0 })) : null),
      ready && result.units.length ? h("ul", { class: "mh-review-units" }, ...result.units.map((u) => {
        const on = sel.has(u.id), conflict = u.kind === "conflict";
        return h("li", { class: `mh-review-unit${on ? "" : " is-off"}` },
          h("input", {
            type: "checkbox", checked: on, disabled: lib.reviewBusy,
            "aria-label": _t("应用「{topic}」", { topic: u.topic }),
            onchange: (e) => { if (e.target.checked) sel.add(u.id); else sel.delete(u.id); paint(); }
          }),
          h("div", { class: "mh-review-unit-body" },
            h("div", { class: "mh-review-unit-title" },
              h("span", {}, conflict ? _t("冲突待裁决 · {topic}", { topic: u.topic }) : u.topic),
              badge(conflict ? "bad" : "", unitTag(u)),
              u.pinned ? badge("warn", _t("含固定条目")) : null),
            h("p", { class: "dvh-reason" }, conflict ? _t("待确认：{after}", { after: u.after }) : u.after),
            conflict
              ? h("p", { class: "dvh-muted" }, _t("相冲突的记忆：{conflictWith}", { conflictWith: u.conflictWith }))
              : h("details", {}, h("summary", {}, u.before.length > 1 ? _t("原文 {length} 条", { length: u.before.length }) : _t("原文")), ...u.before.map((tx) => h("p", {}, tx)))));
      })) : null,
      lib.reviewError ? h("p", { class: "mh-alert", role: "alert" }, lib.reviewError) : null,
      r && r.phase !== "running" ? h("div", { class: "mh-actions" },
        ready && result.units.length ? h("button", { type: "button", class: "btn small primary", disabled: lib.reviewBusy || !sel.size, onclick: () => void applyReview() }, lib.reviewBusy ? _t("正在应用…") : _t("确认应用（{size} 项）", { size: sel.size })) : null,
        h("button", { type: "button", class: "btn small ghost", disabled: lib.reviewBusy, onclick: () => void startReview(r.scope) }, _t("重新检查")),
        ready && !result.units.length ? h("span", { class: "dvh-muted" }, _t("未发现需要调整的内容")) : null) : null);
  }

  function catalogView() {
    const lib = st.lib;
    if (lib.state === "error" && !lib.items.length) return errorState(_t("暂时读不到记忆库"), lib.error, () => void loadLibrary());
    if (lib.state !== "ready" && !lib.items.length) return skeleton(4, _t("正在读取记忆库…"));
    const v = computeCatalogView();
    const chipBtn = (label, on, onclick) => h("button", { type: "button", class: "filter-chip", "aria-pressed": String(on), onclick }, label);
    const reviewBtn = (scope, label) => h("button", {
      type: "button", class: "btn small ghost mh-review-btn",
      disabled: lib.reviewBusy || lib.review?.phase === "running" || lib.status?.running,
      "aria-label": _t("整理「{label}」：合并/简化与冲突检测", { label }),
      onclick: () => void startReview(scope)
    }, _t("整理"), icon("refresh"));

    const filterDrawer = lib.filterOpen ? h("div", { class: "mh-inline-panel card", "aria-label": _t("筛选条件") },
      v.showModules ? h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("模块")),
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("模块") },
          chipBtn(_t("全部 {length}", { length: v.inScope.length }), lib.module === "all", () => { lib.module = "all"; paint(); }),
          ...v.modOrder.map((k) => chipBtn(`${k === "cross" ? _t("待归类") : moduleName(k)} ${v.modCounts.get(k)}`, lib.module === k, () => { lib.module = k; paint(); })))) : null,
      v.showSubs ? h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("性质")),
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("性质") },
          chipBtn(_t("全部 {length}", { length: v.inScope.length }), lib.sub === "all", () => { lib.sub = "all"; paint(); }),
          ...PERSONAL_SUBS.filter((s) => v.subCounts.get(s)).map((s) => chipBtn(`${_t(s)} ${v.subCounts.get(s)}`, lib.sub === s, () => { lib.sub = s; paint(); })))) : null,
      h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("消费方式")),
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("消费方式") },
          chipBtn(_t("全部 {length}", { length: v.inSub.length }), lib.layer === "all", () => { lib.layer = "all"; paint(); }),
          ...["A", "B"].map((k) => chipBtn(`${TIER[k]} ${v.tierCounts.get(k) || 0}`, lib.layer === k, () => { lib.layer = k; paint(); })))),
      h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("约束模式")),
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("约束模式") },
          chipBtn(_t("全部 {length}", { length: v.inSub.length }), lib.constraint === "all", () => { lib.constraint = "all"; paint(); }),
          ...Object.keys(LEVEL).map((k) => chipBtn(`${k === "uncertain" ? _t("待定") : LEVEL[k]} ${v.constraintCounts.get(k) || 0}`, lib.constraint === k, () => { lib.constraint = k; paint(); })))),
      h("div", { class: "mh-actions" },
        h("button", { type: "button", class: "btn small primary", onclick: () => { lib.filterOpen = false; paint(); } }, _t("完成")),
        h("button", { type: "button", class: "btn small ghost", onclick: () => { lib.sub = "all"; lib.module = "all"; lib.layer = "all"; lib.constraint = "all"; paint(); } }, _t("重置")))) : null;

    const listBlocks = !v.list.length
      ? [h("p", { class: "empty dvh-empty" }, _t("没有符合筛选条件的记忆。"))]
      : v.groups
      ? v.groups.flatMap((g) => [
          h("div", { class: "mh-group-head" },
            h("div", { class: "mh-group-title" }, h("h3", {}, g.label), h("small", {}, _t("{length} 条", { length: g.items.length }))),
            reviewBtn(g.review, g.label)),
          h("div", { class: "card settings-rows dvh-rows" }, ...g.items.map(libTopicRow))
        ])
      : [h("div", { class: "card settings-rows dvh-rows" }, ...v.list.map(libTopicRow))];

    return h("div", {},
      h("div", { class: "mh-lib-filters" },
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("归属筛选") },
          chipBtn(_t("全部 {length}", { length: v.pub.length }), lib.scope === "all", () => { lib.scope = "all"; lib.sub = "all"; lib.module = "all"; paint(); }),
          ...v.scopes.map((k) => chipBtn(`${scopeLabel(k)} ${v.byScope.get(k)}`, lib.scope === k, () => { lib.scope = k; lib.sub = "all"; lib.module = "all"; paint(); })))),
      filterDrawer,
      lib.status?.lastRun?.error ? h("p", { class: "mh-alert", role: "alert" }, _t("上次提炼失败：{error}", { error: lib.status.lastRun.error })) : null,
      reviewPanelView(),
      ...listBlocks,
      h("div", { class: "card settings-rows dvh-rows mh-mat-row" },
        h("div", { class: "settings-row dvh-row" },
          h("span", { class: "settings-row-text" },
            h("span", { class: "dvh-row-title" }, h("b", {}, _t("素材层"))),
            h("p", { class: "dvh-muted" }, _t("{matN} 条 · 还不够重要，不会被会话读到", { matN: v.matN }))),
          h("button", { type: "button", class: "btn small ghost", onclick: () => void loadLibrary({ material: !lib.material }) }, lib.material ? _t("隐藏") : _t("显示")))));
  }

  function feedView() {
    const lib = st.lib, f = lib.feed;
    const changeFilter = (key, value) => {
      f[key] = value;
      f.items = []; f.daily = []; f.runs = []; f.total = 0; f.state = "idle";
      void loadFeed(false);
    };
    const chipBtn = (label, key, value) => h("button", {
      type: "button", class: "filter-chip", "aria-pressed": String((f[key] || "all") === value),
      onclick: () => changeFilter(key, value)
    }, label);

    const filterDrawer = lib.feedFilterOpen ? h("div", { class: "mh-inline-panel card", "aria-label": _t("动态筛选") },
      h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("时间")),
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("时间范围") },
          ...Object.entries(FEED_PERIOD).map(([v, label]) => chipBtn(label, "period", v)))),
      f.period === "custom" ? h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("日期")),
        h("input", { type: "date", value: f.from || "", "aria-label": _t("开始日期"), onchange: (e) => changeFilter("from", e.target.value) }),
        h("input", { type: "date", value: f.to || "", "aria-label": _t("结束日期"), onchange: (e) => changeFilter("to", e.target.value) })) : null,
      h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("操作")),
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("操作类型") },
          chipBtn(_t("全部"), "kind", "all"),
          ...Object.entries(FEED_KIND).map(([v, label]) => chipBtn(label, "kind", v)))),
      h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("来源")),
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("来源") },
          chipBtn(_t("全部"), "source", "all"),
          ...Object.entries(FEED_SOURCE).map(([v, label]) => chipBtn(label, "source", v)))),
      h("div", { class: "mh-actions" },
        h("button", { type: "button", class: "btn small primary", onclick: () => { lib.feedFilterOpen = false; paint(); } }, _t("完成")),
        h("button", { type: "button", class: "btn small ghost", onclick: () => { Object.assign(f, { kind: "all", source: "all", period: "all", from: "", to: "", since: "" }); f.items = []; f.state = "idle"; void loadFeed(false); } }, _t("重置")))) : null;

    if (f.state === "error" && !f.items.length) return h("div", {}, filterDrawer, errorState(_t("暂时读不到记忆动态"), f.error, () => void loadFeed(false)));
    if (f.state !== "ready" && !f.items.length) return h("div", {}, filterDrawer, skeleton(4, _t("正在读取动态…")));

    const oldest = f.items.length && f.items.length < f.total ? f.items[f.items.length - 1].at : "";
    const rows = [
      ...f.items.map((c) => ({ at: c.at, c })),
      ...(f.runs || []).filter((r) => r.at >= oldest).map((r) => ({ at: r.at, r }))
    ].toSorted((a, b) => b.at.localeCompare(a.at) || (a.r ? 0 : 1) - (b.r ? 0 : 1));

    if (!rows.length) return h("div", {}, filterDrawer, h("p", { class: "empty dvh-empty" }, _t("没有符合条件的动态记录。")));

    const dayKey = (iso) => bjFmt(iso, { year: "numeric", month: "2-digit", day: "2-digit" });
    const today = dayKey(new Date().toISOString());
    const yesterday = dayKey(new Date(Date.now() - 86400000).toISOString());
    const groups = [];
    for (const row of rows) {
      const k = dayKey(row.at), g = groups[groups.length - 1];
      if (g && g.k === k) g.items.push(row);
      else groups.push({ k, at: row.at, items: [row] });
    }

    const kindTone = (k) => (k === "conflict" ? "bad" : k === "added" || k === "updated" || k === "resolved" ? "ok" : k === "removed" || k === "demoted" ? "warn" : "");
    const kindLabel = (c) => (c.kind === "promoted" || c.kind === "demoted" ? _t("{v1}为{v2}", { v1: FEED_KIND[c.kind], v2: TIER[c.tier] || c.tier }) : FEED_KIND[c.kind] || c.kind);

    return h("div", {},
      filterDrawer,
      ...groups.flatMap((g) => [
        h("p", { class: "mh-feed-day" }, `${g.k}${g.k === today ? _t(" · 今天") : g.k === yesterday ? _t(" · 昨天") : ""}`),
        h("div", { class: "card settings-rows dvh-rows" }, ...g.items.map((row) => {
          if (row.r) {
            const r = row.r;
            const parts = Object.entries(FEED_KIND).filter(([k]) => r.kinds?.[k]).map(([k, l]) => `${k === "conflict" ? _t("冲突") : l} ${r.kinds[k]}`);
            const text = r.error ? _t("运行失败：{v1}", { v1: clip(r.error, 60) }) : r.total ? parts.join("、") : _t("本次无变化");
            return h("div", { class: "settings-row dvh-row" },
              h("span", { class: "settings-row-text" },
                h("span", { class: "dvh-row-title" }, h("b", {}, `${FEED_SOURCE[r.trigger] || r.trigger}${r.error ? _t("失败") : _t("完成")}`), r.error ? badge("bad", _t("失败")) : null),
                h("p", { class: "dvh-muted" }, `${bjFmt(r.at, { hour: "2-digit", minute: "2-digit" })} · ${text}`)));
          }
          const c = row.c;
          const canOpen = !!c.topicId && st.lib.items.some((t) => t.id === c.topicId);
          const where = c.domain === "personal" ? _t("个人偏好") : (c.project || _t("项目"));
          const meta = [bjFmt(c.at, { hour: "2-digit", minute: "2-digit" }), FEED_TRIGGER[c.trigger] || c.trigger, where, c.note].filter(Boolean).join(" · ");
          const body = h("span", { class: "settings-row-text" },
            h("span", { class: "dvh-row-title" }, h("b", {}, c.statement), badge(kindTone(c.kind), kindLabel(c))),
            h("p", { class: "dvh-muted" }, meta),
            c.quote ? h("p", { class: "dvh-reason" }, `“${clip(c.quote, 90)}”`) : null);
          return canOpen ? h("a", { class: "settings-row settings-row-link dvh-row", href: topicHref(c.topicId) }, body, chev()) : h("div", { class: "settings-row dvh-row" }, body);
        }))
      ]),
      f.items.length < f.total ? h("div", { class: "dvh-more" },
        h("button", { type: "button", class: "btn", disabled: f.state === "loading", onclick: () => void loadFeed(true) },
          f.state === "loading" ? _t("正在读取…") : _t("加载更多（还有 {v1} 条）", { v1: f.total - f.items.length }))) : null);
  }

  function libraryPanel() {
    const lib = st.lib;
    const isFeed = lib.view === "feed";
    const activeCount = isFeed
      ? [(lib.feed.kind && lib.feed.kind !== "all"), (lib.feed.source && lib.feed.source !== "all"), (lib.feed.period && lib.feed.period !== "all")].filter(Boolean).length
      : [lib.sub !== "all", lib.module !== "all", lib.layer !== "all", lib.constraint !== "all", lib.material].filter(Boolean).length;
    const filterOpen = isFeed ? lib.feedFilterOpen : lib.filterOpen;
    const switchView = (v) => {
      if (lib.view === v) return;
      lib.view = v;
      if (v === "feed" && lib.feed.state === "idle") void loadFeed(false);
      paint();
    };
    const subKey = (ev) => {
      if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
      ev.preventDefault();
      switchView(isFeed ? "catalog" : "feed");
      queueMicrotask(() => shell?.querySelector('.mh-lib-subtabs [aria-selected="true"]')?.focus());
    };
    return h("div", { class: "mh-tab-panel" },
      h("div", { class: "mh-lib-toolbar" },
        h("div", { class: "inpage-tabs mh-lib-subtabs", role: "tablist", "aria-label": _t("记忆库视图"), onkeydown: subKey },
          h("button", { type: "button", role: "tab", "aria-selected": String(!isFeed), tabindex: !isFeed ? "0" : "-1", onclick: () => switchView("catalog") }, _t("分类")),
          h("button", { type: "button", role: "tab", "aria-selected": String(isFeed), tabindex: isFeed ? "0" : "-1", onclick: () => switchView("feed") },
            _t("动态"),
            lib.unread?.count ? h("span", { class: "mh-tab-dot", "aria-label": _t("{count} 条未读变动", { count: lib.unread.count }) }) : null)),
        h("div", { class: "mh-actions" },
          h("button", {
            type: "button", class: `btn small ghost mh-filter-btn${activeCount ? " has-filter" : ""}`,
            "aria-expanded": String(filterOpen),
            onclick: () => { if (isFeed) lib.feedFilterOpen = !lib.feedFilterOpen; else lib.filterOpen = !lib.filterOpen; paint(); }
          }, icon("funnel"), h("span", {}, _t("筛选")), activeCount ? h("span", { class: "mh-filter-count" }, String(activeCount)) : null),
          h("button", {
            type: "button", class: "btn small ghost mh-icon-btn", "aria-label": _t("刷新列表"), title: _t("刷新列表"),
            onclick: () => { if (isFeed) { lib.feed.state = "idle"; void loadFeed(false); } else { lib.state = "idle"; void loadLibrary(); } }
          }, icon("refresh")))),
      isFeed ? feedView() : catalogView());
  }

  /* ------------------------------ Tab 3：配置 ------------------------------ */

  function samplingSection() {
    const card = samplingCard();
    return card ? h("section", { class: "dvh-section", "aria-labelledby": "mh-cfg-sampling" },
      h("div", { class: "dvh-section-head" }, h("h2", { id: "mh-cfg-sampling" }, _t("软约束抽样"))), card) : null;
  }

  function auditSection() {
    const a = st.cfg.audit, est = a.est, last = est?.last;
    const running = a.state === "running" || !!est?.running;
    const desc = !est ? (a.state === "error" ? a.error : _t("正在读取预估…"))
      : _t("公共层 {items} 条，约 {calls} 次模型调用、{estTokens} token。对照设计规范与 AGENTS.md 判归属，专业领域的出移交提议；人指定的归属不改。", { items: est.items, calls: est.calls, estTokens: est.estTokens });
    return h("section", { class: "dvh-section", "aria-labelledby": "mh-cfg-handoff" },
      h("div", { class: "dvh-section-head" }, h("h2", { id: "mh-cfg-handoff" }, _t("分流与移交"))),
      h("div", { class: "card" },
        h("div", { class: "mh-cfg-row" },
          h("div", { class: "mh-cfg-copy" },
            h("strong", {}, _t("存量归属审计")),
            h("p", { role: "status" }, desc, last ? _t(" 上次 {v1}：审计 {audited} 条，新增提议 {proposed} 条。", { v1: shortDayTime(last.at), audited: last.audited, proposed: last.proposed }) : "")),
          h("button", { type: "button", class: "btn small ghost", disabled: running || !est, onclick: () => void runAudit() }, running ? _t("审计中…") : _t("开始审计"))),
        a.error && est ? h("p", { class: "mh-alert", role: "alert" }, a.error) : null));
  }

  function configPanel() {
    const c = st.cfg, data = c.data, pipe = c.pipe, ps = pipe.status, lastRun = ps?.lastRun;
    const projects = [...new Set(data?.projects || [])].toSorted();
    const pipeText = !ps
      ? (pipe.error ? _t("读取运行状态失败：{error}", { error: pipe.error }) : _t("正在读取运行状态…"))
      : ps.running ? _t("正在从会话里提炼，跑完自动刷新")
      : lastRun ? _t("上次运行 {v1} · {sessions} 个会话{v3}", { v1: shortDayTime(lastRun.at), sessions: lastRun.sessions, v3: lastRun.error ? _t(" · 失败：{error}", { error: lastRun.error }) : "" })
      : _t("还没有运行过");
    const pipeNext = !ps ? "" : !ps.enabled ? _t("定时已关") : ps.nextRunAt ? _t("下次 {v1}", { v1: shortDayTime(ps.nextRunAt) }) : "";

    const toggleRow = (key, cls, title, onDesc, offDesc) => {
      const checked = !!data?.settings?.[key];
      return h("div", { class: "mh-cfg-row" },
        h("div", { class: "mh-cfg-copy" },
          h("strong", {}, title),
          h("p", {}, checked ? onDesc : offDesc)),
        h("label", { class: "mh-switch" },
          h("input", {
            type: "checkbox", switch: "", class: cls, checked, disabled: c.busy || !data,
            "aria-label": title,
            onchange: (e) => void setConfigSetting(key, e.target.checked)
          })));
    };

    const previewBox = c.preview ? h("div", { class: "mh-preview-box" },
      h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("所在项目")),
        h("select", {
          "aria-label": _t("预览项目"),
          onchange: (e) => {
            c.preview.project = e.target.value === "__global" ? null : e.target.value;
            c.preview.result = null;
            paint();
            void loadInjectionPreview();
          }
        }, ...[["__global", _t("（无项目，只含全局）")], ...projects.map((p) => [p, p])].map(([v, l]) =>
          h("option", { value: v, selected: (c.preview.project ?? "__global") === v }, l)))),
      !c.preview.result ? h("p", { class: "dvh-muted" }, _t("正在生成预览…"))
        : !c.preview.result.block ? h("p", { class: "dvh-muted" }, _t("没有可注入的条目（只注入生效中且没有未决争议的条目）。"))
        : [
            h("p", { class: "dvh-muted" }, _t("常驻 {count} 条（项目 {project} · 全局 {global}），约 {chars} 字 ≈ {estTokens} token{v6}", { count: c.preview.result.block.count, project: c.preview.result.block.project, global: c.preview.result.block.global, chars: c.preview.result.block.chars, estTokens: c.preview.result.block.estTokens, v6: c.preview.result.block.onDemand ? _t("；另有 {onDemand} 条按需查阅", { onDemand: c.preview.result.block.onDemand }) : "" })),
            h("pre", { class: "mh-preview-pre" }, c.preview.result.block.text)
          ]) : null;

    return h("div", { class: "dvh-home mh-tab-panel", "data-pm-settings": "" },
      c.error ? h("p", { class: "mh-alert", role: "alert" }, c.error) : null,
      c.versionConflict ? h("div", { class: "mh-actions" }, h("button", { type: "button", class: "btn small", onclick: () => void loadConfigSettings() }, _t("读取最新版本"))) : null,
      h("section", { class: "dvh-section", "aria-labelledby": "mh-cfg-main" },
        h("div", { class: "dvh-section-head" }, h("h2", { id: "mh-cfg-main" }, _t("提炼与注入")), h("small", {}, _t("修改后立即生效"))),
        !data && c.loading ? skeleton(3, _t("正在读取配置…"))
          : h("div", { class: "card" },
              toggleRow("injectEnabled", "pm-inject-enabled", _t("新会话首轮自动注入公共记忆"),
                _t("已开启：只对之后新建的会话生效；自动化 / 评估会话不注入"),
                _t("已关闭：不会改变任何 runtime 的提示词")),
              toggleRow("pipelineEnabled", "pm-pipeline-enabled", _t("每天自动从会话里提炼公共记忆"),
                _t("已开启：每天北京时间 03:30 自动提炼；你说「记住…」时会当场提炼"),
                _t("已关闭：只在你点「立即运行」时提炼")),
              h("div", { class: "mh-cfg-row" },
                h("div", { class: "mh-cfg-copy" },
                  h("strong", {}, _t("提炼流水线状态")),
                  h("p", { role: "status" }, pipeText, pipeNext ? ` · ${pipeNext}` : "")),
                h("button", {
                  type: "button", class: "btn small ghost pm-pipe-run",
                  disabled: !!ps?.running || pipe.state === "loading",
                  onclick: () => void runPipeline()
                }, ps?.running ? _t("运行中…") : _t("立即运行"))),
              h("div", { class: "mh-cfg-row" },
                h("div", { class: "mh-cfg-copy" },
                  h("strong", {}, _t("预览注入内容")),
                  h("p", {}, _t("查看现在新建会话时会带入哪些常驻记忆与按需索引"))),
                h("button", {
                  type: "button", class: "btn small ghost", "aria-expanded": String(!!c.preview),
                  disabled: !data,
                  onclick: () => {
                    c.preview = c.preview ? null : { project: projects[0] || null, result: null };
                    paint();
                    if (c.preview) void loadInjectionPreview();
                  }
                }, c.preview ? _t("收起预览") : _t("预览"))),
              previewBox)),
      samplingSection(),
      auditSection());
  }

  /* ------------------------------ 逐轮记录（统一详情与内置规则详情共用） ------------------------------ */

  const isObservedTurn = (row) => row.action === "observe" || row.mode === "observe" || row.end === "observed";
  function turnBadge(row) {
    if (row.falsePositive) return badge("", _t("已标判错"));
    if (row.o === "pass") return badge("ok", _t("通过"));
    if (isObservedTurn(row)) return badge("warn", _t("观察期未通过"));
    if (row.action === "block") return badge("bad", _t("已拦登记"));
    return badge("bad", row.action === "exhausted" ? _t("提醒用完") : _t("不通过"));
  }

  function turnOutcome(row) {
    if (row.o === "pass") return row.attempt > 0 ? _t("打回后这一轮改正。") : "";
    if (isObservedTurn(row)) return _t("观察期只记不拦。");
    if (row.action === "block" || row.end === "blocked") return _t("部署登记被拒，未进入部署队列。");
    if (row.action === "exhausted") return _t("提醒 {attempt} 次后仍不通过，平台停止提醒。", { attempt: row.attempt });
    if (row.end === "corrected") return row.correctedTurn ? _t("已打回，第 {correctedTurn} 轮改正。", { correctedTurn: row.correctedTurn }) : _t("已打回，后来改正。");
    if (row.end === "exhausted") return _t("已打回，后来提醒用完仍不通过。");
    if (row.end === "open") return _t("已打回，还在等下一轮。");
    if (row.end === "unrecorded") return _t("已打回；这是回填的记录，后来有没有改正查不到。");
    return _t("已打回，之后没有再检查到。");
  }

  function turnRow(row) {
    const d = st.detail, busy = d.busy.has(`${row.sessionId}|${row.turn}`);
    const text = [sentence(row.note), turnOutcome(row)].filter(Boolean).join("");
    return h("div", { class: "settings-row dvh-row" },
      h("span", { class: "settings-row-text" },
        h("span", { class: "dvh-row-title" },
          h("b", { class: "mh-turn-title" }, h("span", {}, row.title || _t("已不在列表的会话")), h("span", {}, _t(" · 第 {turn} 轮", { turn: row.turn }))),
          turnBadge(row)),
        h("p", { class: "dvh-muted" }, [when(row.at), runtimeLabel(row.runtime), text].filter(Boolean).join(" · "))),
      row.o === "fail" ? h("button", {
        type: "button", class: "btn small mh-mark", "aria-pressed": String(row.falsePositive),
        disabled: busy, onclick: () => void toggleMark(row)
      }, row.falsePositive ? _t("撤销") : _t("判错了")) : null);
  }

  function ruleStatsGrid(rule) {
    const r = rule || { firstChecks: 0, firstFails: 0, failRate: null, corrected: 0, exhausted: 0, interrupted: 0, unrecorded: 0, correctionRate: null, falsePositives: 0, recentFalsePositives: 0 };
    const closed = r.corrected + r.exhausted + r.interrupted;
    const isObserve = r.active && r.mode === "observe";
    const observeOnlyStats = isObserve && !closed && !r.unrecorded;
    return h("dl", { class: "dvh-stats" },
      h("div", {}, h("dt", {}, _t("第一次检查")), h("dd", {}, _t("{firstChecks} 次", { firstChecks: r.firstChecks })), h("small", {}, _t("{v1} {firstFails} 次（{v3}）", { v1: isObserve ? _t("观察期未通过") : _t("不通过"), firstFails: r.firstFails, v3: pct(r.failRate) }))),
      h("div", {}, h("dt", {}, _t("打回后改正")), h("dd", {}, observeOnlyStats ? "—" : _t("{corrected} 次", { corrected: r.corrected })), h("small", {}, observeOnlyStats ? _t("观察期只记不拦") : closed ? _t("改正率 {v1}", { v1: pct(r.correctionRate) }) : r.unrecorded ? _t("回填的记录查不到后续") : _t("没有打回过"))),
      h("div", {}, h("dt", {}, _t("提醒用完仍不通过")), h("dd", {}, _t("{exhausted} 次", { exhausted: r.exhausted })), h("small", {}, observeOnlyStats ? _t("观察期不打回") : r.unrecorded ? _t("被打断 {interrupted} 次 · 查不到后续 {unrecorded} 次", { interrupted: r.interrupted, unrecorded: r.unrecorded }) : _t("被打断 {interrupted} 次", { interrupted: r.interrupted }))),
      h("div", {}, h("dt", {}, _t("被你标判错")), h("dd", {}, _t("{falsePositives} 次", { falsePositives: r.falsePositives })), h("small", {}, _t("最近 20 次不通过里 {recentFalsePositives} 次", { recentFalsePositives: r.recentFalsePositives }))));
  }

  function turnsSection(allowEmpty404) {
    const d = st.detail;
    const more = d.items && d.items.length < d.total;
    return h("section", { class: "dvh-section", "aria-labelledby": "mh-turns" },
      h("div", { class: "dvh-section-head" }, h("h2", { id: "mh-turns" }, _t("逐轮记录")), h("small", { "aria-live": "polite" }, d.items ? _t("{total} 轮，新的在前", { total: d.total }) : "")),
      chips(_t("结果"), "mh-f-result", RESULTS, d.result, (v) => { d.result = v; void loadTurns(false, allowEmpty404); }),
      d.error ? errorState(_t("暂时读不到逐轮记录"), d.error, () => void loadTurns(false, allowEmpty404))
        : !d.items ? skeleton(4, _t("正在读取逐轮记录…"))
        : !d.items.length ? h("p", { class: "empty dvh-empty" }, RESULT_EMPTY[d.result])
        : h("div", { class: "card settings-rows dvh-rows" }, ...d.items.map(turnRow)),
      more || d.moreError ? h("div", { class: "dvh-more" },
        d.moreError ? h("small", { class: "dvh-more-error", role: "alert" }, d.moreError) : null,
        h("button", { type: "button", class: "btn", disabled: d.loading, onclick: () => void loadTurns(true, allowEmpty404) },
          d.loading ? _t("正在读取…") : _t("再看 {v1} 轮", { v1: Math.min(PAGE, d.total - d.items.length) }))) : null);
  }

  /* ------------------------------ 统一记忆详情（方案 A + 2C 集中决策卡） ------------------------------ */

  function ruleDraftEditorBlock(t, r, busy) {
    const draft = r.draft, cur = constraintLevel(t) === "hard" ? topicRuleSpec(t) : null;
    const regen = (label) => h("button", { type: "button", class: "btn small ghost", disabled: busy, onclick: () => void startRuleDraft(t) }, label);
    const whenTag = (d0) => d0?.restored && d0.at ? h("p", { class: "dvh-muted" }, _t("上次生成的 · {v1}", { v1: shortDayTime(d0.at) })) : null;
    if (draft?.state === "checking") return h("div", { class: "mh-rule-draft", role: "status", "aria-live": "polite" }, h("p", { class: "dvh-muted" }, _t("正在查看有没有之前生成的规则…")));
    if (draft?.state === "running") return h("div", { class: "mh-rule-draft", role: "status", "aria-live": "polite" },
      h("p", { class: "dvh-reason" }, draft.restored ? _t("接着之前的生成（{v1} 开始），通常要 1～2 分钟", { v1: shortDayTime(draft.at) }) : _t("DeepSeek 正在开推理写校验规则，通常要 1～2 分钟")),
      h("p", { class: "dvh-muted" }, _t("写好后会在这里展示四要素，你确认后才会标成强约束。")));
    if (draft?.state === "error") return h("div", { class: "mh-rule-draft" }, whenTag(draft),
      h("p", { class: "mh-alert", role: "alert" }, draft.infeasible ? _t("没写成规则：{error}", { error: draft.error }) : _t("生成失败：{error}", { error: draft.error })),
      draft.infeasible ? h("p", { class: "dvh-muted" }, _t("这条要求没法在回合结束时事后检查，不能成为强约束；可以选「待补规则」或「软约束」。")) : null,
      h("div", { class: "mh-actions" }, regen(_t("重新生成"))));
    if (draft?.state === "ready") return h("div", { class: "mh-rule-draft" }, whenTag(draft),
      h("strong", {}, draft.draft.title),
      ruleSpecDl(withNode(draft.draft)),
      h("p", { class: "dvh-muted" }, draft.draft.ruleId ? _t("这条要求检查的正是平台已有的一条代码规则，会用代码判定。") : _t("这是 DeepSeek 写的规则草稿：确认后才绑定并标成强约束。")),
      h("div", { class: "mh-actions" }, regen(_t("重新生成"))));
    if (cur) return h("div", { class: "mh-rule-draft" },
      h("strong", {}, cur.title),
      ruleSpecDl(cur),
      h("div", { class: "mh-actions" }, regen(_t("重新生成规则"))));
    return h("div", { class: "mh-rule-draft" },
      h("p", { class: "dvh-muted" }, _t("强约束必须先有校验规则：先让 DeepSeek 开推理写好四要素，你确认后才会标成强约束。")),
      h("div", { class: "mh-actions" }, h("button", { type: "button", class: "btn small primary", disabled: busy, onclick: () => void startRuleDraft(t) }, _t("生成校验规则"))));
  }

  function topicEditPanel(t) {
    const d = st.detail, r = d.edit;
    if (!d.editOpen || !r || r.id !== t.id || t.pending) return null;
    const busy = d.actionBusy;
    const projects = [...new Set([...(Object.keys(st.lib.status?.counts?.projects || {})), ...(t.project ? [t.project] : [])])].toSorted();
    const set = (patch) => { d.edit = { ...r, ...patch }; d.actionError = ""; paint(); };
    const changed = scopeChanged(r, t) || constraintChanged(r, t);
    const hardReady = r.draft?.state === "ready" || (editLevel(t) === "hard" && !!topicRuleSpec(t) && !["running", "checking", "error"].includes(r.draft?.state));
    const ready = r.domain === "personal" ? !!r.sub : (!!r.project && !!r.module);
    return h("div", { class: "mh-inline-panel", "aria-label": _t("编辑归类与约束") },
      h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("归属")),
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("归属") },
          h("button", { type: "button", class: "filter-chip", "aria-pressed": String(r.domain === "personal"), disabled: busy, onclick: () => set({ domain: "personal", project: "", module: "", sub: "流程" /* i18n-ok: 数据取值，不能存译文 */ }) }, _t("个人偏好")),
          h("button", { type: "button", class: "filter-chip", "aria-pressed": String(r.domain === "project"), disabled: busy || !projects.length, onclick: () => set({ domain: "project", project: r.project || t.project || projects[0] || "", module: t.domain === "project" ? (t.module || "cross") : "cross", sub: "" }) }, _t("项目记忆")))),
      r.domain === "project" ? h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("项目")),
        h("select", { "aria-label": _t("项目"), disabled: busy, onchange: (e) => set({ project: e.target.value }) },
          ...projects.map((p) => h("option", { value: p, selected: (r.project || projects[0]) === p }, p)))) : null,
      r.domain === "personal"
        ? h("div", { class: "mh-field-row" },
            h("span", { class: "mh-field-label" }, _t("性质")),
            h("div", { class: "rt-chips", role: "group", "aria-label": _t("性质") },
              ...PERSONAL_SUBS.map((x) => h("button", { type: "button", class: "filter-chip", "aria-pressed": String(r.sub === x), disabled: busy, onclick: () => set({ sub: x }) }, _t(x)))))
        : h("div", { class: "mh-field-row" },
            h("span", { class: "mh-field-label" }, _t("模块")),
            h("select", { "aria-label": _t("模块"), disabled: busy, onchange: (e) => set({ module: e.target.value }) },
              ...moduleOptions().map((m) => h("option", { value: m.id, selected: r.module === m.id }, m.label)))),
      h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("消费方式")),
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("消费方式") },
          ...["A", "B"].map((tier) => h("button", { type: "button", class: "filter-chip", "aria-pressed": String(r.tier === tier), disabled: busy, onclick: () => set({ tier }) }, TIER[tier])))),
      h("div", { class: "mh-field-row" },
        h("span", { class: "mh-field-label" }, _t("约束类型")),
        h("div", { class: "rt-chips", role: "group", "aria-label": _t("约束类型") },
          ...["hard", "needs-rule", "soft"].map((k) => h("button", {
            type: "button", class: "filter-chip", "aria-pressed": String(r.constraint === k), disabled: busy,
            onclick: () => { set({ constraint: k }); if (k === "hard") void resumeRuleDraft(t, false); }
          }, LEVEL[k])))),
      r.constraint === "hard" ? ruleDraftEditorBlock(t, r, busy) : null,
      d.actionError ? h("p", { class: "mh-alert", role: "alert" }, d.actionError) : null,
      h("div", { class: "mh-actions" },
        h("button", {
          type: "button", class: "btn small primary",
          disabled: busy || !ready || !changed || (r.constraint === "hard" && !hardReady),
          onclick: () => void saveTopicEdit(t)
        }, busy ? _t("保存中…") : (r.constraint === "hard" && r.draft?.state === "ready" ? _t("确认规则并设为强约束") : _t("保存修改"))),
        h("button", { type: "button", class: "btn small ghost", disabled: busy, onclick: () => { d.editOpen = false; d.edit = null; d.actionError = ""; paint(); } }, _t("取消"))));
  }

  /** 2C 集中决策卡：把观察期转正、自动升常驻退回、重提建议补规则、90 天久未复核收在统一详情顶部。 */
  function topicDecisionCard(t, ruleSummaryRow) {
    if (t.pending) return null;
    const d = st.detail, busy = d.actionBusy || d.modeBusy;
    const lv = constraintLevel(t);
    const hTopic = findOverviewTopic(t.id);
    const isObserve = lv === "hard" && (t.constraint?.mode === "observe" || ruleSummaryRow?.mode === "observe");
    const canRevert = !!(t.autoPromoted && t.tier === "A");
    const attList = st.data?.attention || [];
    const suggest = attList.find((a) => a.kind === "repeat-suggest-rule" && a.topicId === t.id);
    const repeatLeak = attList.find((a) => a.kind === "repeat-leak" && a.topicId === t.id);
    const repeatAlert = suggest || repeatLeak || attList.find((a) => a.kind === "repeat" && a.topicId === t.id);
    const isStale = !!(hTopic?.flags || []).includes("stale");
    if (!isObserve && !canRevert && !repeatAlert && !isStale) return null;

    const notes = [], actions = [];
    let badgeText = "", badgeTone = "";
    if (isObserve) {
      const ready = !!ruleSummaryRow?.observeReady;
      const pctText = ruleSummaryRow?.failRate === null || ruleSummaryRow?.failRate === undefined ? _t("暂无未通过") : _t("未通过率 {v1}", { v1: pct(ruleSummaryRow.failRate) });
      notes.push(ready
        ? _t("规则已观察满 {observeChecks}/{OBSERVE_MIN_CHECKS} 次（{observeDays}/{OBSERVE_MIN_DAYS} 天），{pctText}，可转正开始打回。", { observeChecks: ruleSummaryRow.observeChecks, OBSERVE_MIN_CHECKS, observeDays: ruleSummaryRow.observeDays, OBSERVE_MIN_DAYS, pctText })
        : _t("规则正在观察期（{v1}）。", { v1: ruleSummaryRow ? _t("适用 {observeChecks}/{OBSERVE_MIN_CHECKS} 次 · 已观察 {observeDays}/{OBSERVE_MIN_DAYS} 天", { observeChecks: ruleSummaryRow.observeChecks, OBSERVE_MIN_CHECKS, observeDays: ruleSummaryRow.observeDays, OBSERVE_MIN_DAYS }) : _t("只记不拦") }));
      badgeText = ready ? _t("观察期 · 可转正") : _t("观察期");
      badgeTone = ready ? "accent" : "";
      actions.push(h("button", {
        type: "button", class: `btn small${ready ? " primary" : ""}`, disabled: busy,
        onclick: () => void switchRuleMode(t.id, "enforce")
      }, d.modeBusy ? _t("切换中…") : (ready ? _t("转正开始打回") : _t("提前转正"))));
    }
    if (canRevert) {
      notes.push(_t("本条目曾因会话中途被重提，自动从按需升为常驻。"));
      if (!badgeText) { badgeText = _t("自动升常驻"); badgeTone = "warn"; }
      actions.push(h("button", {
        type: "button", class: "btn small", disabled: busy,
        onclick: () => void runTopicDecision(`/api/memory/harness/topics/${encodeURIComponent(t.id)}/revert-tier`, {}, _t("已退回按需层，后续不再自动升级"))
      }, d.actionBusy ? _t("处理中…") : _t("退回按需")));
    }
    if (repeatLeak) {
      notes.push(_t("近 28 天规则生效后被重提 {v1} 次，请核查逐轮记录确认是否漏检。", { v1: repeatLeak.count || 1 }));
      if (!badgeText) { badgeText = _t("规则可能漏检"); badgeTone = "bad"; }
    } else if (suggest) {
      notes.push(_t("常驻软约束近 28 天被重提 {v1} 次，建议补规则转强约束。", { v1: suggest.count || 2 }));
      if (!badgeText) { badgeText = _t("建议补规则"); badgeTone = "warn"; }
      actions.push(h("button", {
        type: "button", class: "btn small primary", disabled: busy,
        onclick: () => openEditPanel(t, true, true)
      }, _t("生成校验规则")));
    } else if (repeatAlert) {
      notes.push(_t("近 28 天在会话中途被重提 {v1} 次。", { v1: repeatAlert.count || 1 }));
      if (!badgeText) { badgeText = _t("被重提 {v1} 次", { v1: repeatAlert.count || 1 }); badgeTone = "warn"; }
    }
    if (repeatAlert) {
      actions.push(h("button", {
        type: "button", class: "btn small", disabled: busy,
        onclick: () => void runTopicDecision(`/api/memory/harness/topics/${encodeURIComponent(t.id)}/ack-repeats`, {}, _t("已核查历史重提，已清出首页提醒"))
      }, d.actionBusy ? _t("处理中…") : _t("已核查")));
    }
    if (isStale) {
      notes.push(_t("已 {v1} 天无重提、无查阅、无规则触发（{v2}层），请选择保留或降为素材。", { v1: staleDaysOf(hTopic), v2: TIER[t.tier] || t.tier }));
      if (!badgeText) { badgeText = _t("久未复核"); badgeTone = ""; }
      actions.push(
        h("button", {
          type: "button", class: "btn small primary", disabled: busy,
          onclick: () => void runTopicDecision(`/api/memory/harness/topics/${encodeURIComponent(t.id)}/review`, { action: "keep" }, _t("已保留，90 天复核期已重置"))
        }, d.actionBusy ? _t("处理中…") : _t("保留（重置 90 天）")),
        h("button", {
          type: "button", class: "btn small", disabled: busy,
          onclick: () => void runTopicDecision(`/api/memory/harness/topics/${encodeURIComponent(t.id)}/review`, { action: "demote-material" }, _t("已降为素材，不再注入会话"), true)
        }, d.actionBusy ? _t("处理中…") : _t("降为素材")));
    }

    const highlight = (isObserve && !!ruleSummaryRow?.observeReady) || !!repeatAlert || isStale;
    return h("section", { class: `mh-decision-card${highlight ? "" : " is-neutral"}`, "aria-label": _t("这条记忆的可拍板项") },
      h("div", { class: "mh-decision-head" }, h("b", {}, _t("这条记忆有可拍板项")), badge(badgeTone, badgeText)),
      h("p", { class: "dvh-muted" }, notes.join(" ")),
      d.actionError ? h("p", { class: "mh-alert", role: "alert" }, d.actionError) : null,
      h("div", { class: "mh-rule-actions" }, ...actions));
  }

  /* 第三步 3C：领域归属与移交（归属切换 / 移交审批 / 指针态恢复 / 只保留检查） */

  function handoffPrompt(t) {
    const hf = t.handoff || {};
    return [
      _t("【记忆移交】把公共记忆「{topic}」（编号 {id}）落地到{v3}。", { topic: t.topic, id: t.id, v3: HARNESS[hf.targetHarness] || _t("专业 harness") }),
      "",
      _t("> 记忆原文：{statement}", { statement: t.statement }),
      _t("> 建议载体：{v1}", { v1: hf.carrier || _t("由你确认方案时定") }),
      hf.reason ? _t("> 理由：{reason}", { reason: hf.reason }) : null,
      t.evidence?.[0] ? _t("> 用户原话：“{v1}”", { v1: clip(t.evidence[0].quote, 120) }) : null,
      "",
      _t("按正常研发流程：先确认方案（落到哪一页 / 哪条检查或测试），再改、补测试、部署；不放宽任何基线。"),
      _t("上线后回到「记忆 harness」这条记忆的详情，点「已上线，切为指针」；落地前这条记忆照常注入。")
    ].filter((x) => x !== null).join("\n");
  }

  function openHandoffSession(t) {
    if (typeof rtStartNewSession !== "function") {
      if (typeof announce === "function") announce(_t("请到「会话」页新建会话"));
      return;
    }
    rtStartNewSession(handoffPrompt(t), null);
  }

  async function approveHandoff(t) {
    const d = st.detail;
    await runTopicDecision(`/api/memory/harness/topics/${encodeURIComponent(t.id)}/handoff`, { action: "approve" }, _t("已批准移交，打开研发会话去落地"));
    if (d === st.detail && !d.actionError) openHandoffSession(t);
  }

  function handoffCard(t, showError) {
    if (t.pending || t.tier === "material") return null;
    const d = st.detail, busy = d.actionBusy || d.modeBusy;
    const own = t.ownership || null, area = own?.area || "", hf = t.handoff || null, status = hf?.status || "";
    const url = (p) => `/api/memory/harness/topics/${encodeURIComponent(t.id)}/${p}`;
    const step = (action, okText) => () => void runTopicDecision(url("handoff"), { action }, okText);
    const btn = (label, onclick, primary) => h("button", { type: "button", class: `btn small${primary ? " primary" : ""}`, disabled: busy, onclick }, d.actionBusy ? _t("处理中…") : label);
    const target = hf ? `${HARNESS[hf.targetHarness] || hf.targetHarness} · ${hf.carrier}` : "";
    const notes = [], actions = [];
    let tag = null;
    if (own?.coverage === "narrower-keep") notes.push(_t("审计结论：记忆比{v1}更细，留在记忆里。", { v1: own.carrier ? `「${own.carrier}」` : _t("现有规范") }));
    if (status === "proposed" && hf.coverage === "conflict") {
      tag = badge("bad", _t("与规范矛盾"));
      notes.push(_t("和{target}的说法相反。以规范为准就切为指针（记忆不再注入）；以记忆为准就保留，并另开会话修正规范。", { target }));
      actions.push(btn(_t("以规范为准，切为指针"), step("complete", _t("已切为指针，正文不再注入")), true), btn(_t("以记忆为准"), step("reject", _t("已保留在记忆里，30 天内不再提议"))));
    } else if (status === "proposed" && hf.coverage === "covered") {
      tag = badge("accent", _t("移交提议"));
      notes.push(_t("{target}已覆盖这条。{v2}", { target, v2: sentence(hf.reason) }));
      actions.push(btn(_t("确认已覆盖，切为指针"), step("complete", _t("已切为指针，正文不再注入")), true), btn(_t("驳回"), step("reject", _t("已驳回，30 天内不再提议"))));
    } else if (status === "proposed") {
      tag = badge("accent", _t("移交提议"));
      notes.push(_t("建议移交{target}。{v2}批准后开研发会话落地，上线前照常注入。", { target, v2: sentence(hf.reason) }));
      actions.push(btn(_t("批准移交并开研发会话"), () => void approveHandoff(t), true), btn(_t("驳回"), step("reject", _t("已驳回，30 天内不再提议"))));
    } else if (status === "approved") {
      tag = badge("", _t("移交落地中"));
      notes.push(_t("已批准移交{target}。研发会话落地并上线前，这条记忆照常注入。", { target }));
      actions.push(btn(_t("已上线，切为指针"), step("complete", _t("已切为指针，正文不再注入")), true),
        h("button", { type: "button", class: "btn small", disabled: busy, onclick: () => openHandoffSession(t) }, _t("重开研发会话")),
        btn(_t("撤回"), step("reject", _t("已撤回移交，30 天内不再提议"))));
    } else if (status === "completed") {
      tag = badge("ok", _t("已移交"));
      notes.push(_t("已移交：{v1}。正文不再注入，也不进按需索引{v2}。", { v1: hf.pointer || target, v2: constraintLevel(t) === "hard" ? _t("；强约束检查照常") : "" }));
      actions.push(btn(_t("恢复注入"), step("restore", _t("已恢复注入正文"))));
    } else if (area && area !== "personal") {
      if (status === "rejected" && hf.rejectedUntil) notes.push(_t("你驳回过移交，{v1} 前不再自动提议。", { v1: day(hf.rejectedUntil) }));
      actions.push(btn(_t("发起移交"), step("propose", _t("已发起移交提议"))));
    }
    if (constraintLevel(t) === "hard" && status !== "completed") {
      const on = t.injectMode === "rule-only";
      if (on) notes.push(_t("正文已在 AGENTS.md 等处：不再注入正文，强约束检查照常。"));
      actions.push(h("button", {
        type: "button", class: "btn small ghost", disabled: busy,
        onclick: () => void runTopicDecision(url("inject-mode"), { mode: on ? "full" : "rule-only" }, on ? _t("已恢复注入正文") : _t("已改为只保留检查，不再注入正文"))
      }, on ? _t("恢复注入正文") : _t("只保留检查")));
    }
    const ownText = !area ? _t("还没判定领域归属，下次提炼或存量审计时会判。")
      : `${OWNERSHIP[area] || area}${own.by === "human" ? _t("（你指定的）") : _t("（模型判定）")}${own.reason ? `：${own.reason}` : ""}`;
    return h("section", { class: `mh-handoff-card${tag && status !== "completed" ? "" : " is-neutral"}`, "aria-label": _t("领域归属与移交") },
      h("div", { class: "mh-decision-head" }, h("b", {}, _t("领域归属与移交")), tag),
      h("p", { class: "dvh-muted" }, sentence(ownText)),
      h("div", { class: "rt-chips", role: "group", "aria-label": _t("改领域归属") }, ...Object.entries(OWNERSHIP).map(([v, label]) =>
        h("button", {
          type: "button", class: "filter-chip", "aria-pressed": String(area === v), disabled: busy,
          onclick: () => { if (area !== v || own?.by !== "human") void runTopicDecision(url("ownership"), { area: v }, _t("归属已改为{label}", { label })); }
        }, label))),
      notes.length ? h("p", { class: "dvh-muted" }, notes.join(" ")) : null,
      showError && d.actionError ? h("p", { class: "mh-alert", role: "alert" }, d.actionError) : null,
      actions.length ? h("div", { class: "mh-rule-actions" }, ...actions) : null);
  }

  function topicDetailView(r) {
    const d = st.detail;
    const t = findTopic(r.topicId);
    if (!t) {
      if (st.lib.state === "loading" || st.lib.state === "idle") return skeleton(4, _t("正在读取记忆详情…"));
      if (st.lib.state === "error") return errorState(_t("暂时读不到这条记忆"), st.lib.error, () => void loadLibrary());
      return errorState(_t("这条记忆已经不在了"), _t("可能已被合并、取代、过期或删除。"), () => { goHash(tabHref(st.lastTab), true); });
    }

    const lv = constraintLevel(t);
    const spec = lv === "hard" ? topicRuleSpec(t) : null;
    const ruleSummaryRow = d.rule || activeRuleMeta(t.id);
    const isObserve = lv === "hard" && (t.constraint?.mode === "observe" || ruleSummaryRow?.mode === "observe");
    const heroStatusBadge = t.pending ? badge("bad", _t("冲突待确认"))
      : lv === "hard" ? (isObserve ? badge(ruleSummaryRow?.observeReady ? "accent" : "", ruleSummaryRow?.observeReady ? _t("观察期 · 可转正") : _t("强约束 · 观察期")) : badge("ok", _t("强约束 · 生效中")))
      : lv === "needs-rule" ? badge("warn", _t("待补规则"))
      : lv === "uncertain" ? badge("", _t("约束待定"))
      : badge("", _t("软约束"));

    const byReason = t.constraint?.by === "human" ? _t("你指定的")
      : t.constraint?.by === "cue" ? _t("原话含强制措辞，默认强约束")
      : t.constraint?.by ? _t("判定模型建议") : "";
    const subMeta = [
      ruleSummaryRow?.lastAt ? _t("最近一次检查 {v1}", { v1: when(ruleSummaryRow.lastAt) }) : null,
      lv === "hard" && byReason ? byReason : null,
      t.override?.scope ? _t("归属由你指定，流水线不再改回去") : null
    ].filter(Boolean).join(" · ");

    const heroCard = h("section", { class: "card mh-hero-card", "aria-label": _t("记忆概述") },
      h("div", { class: "mh-hero-top" },
        h("h2", { class: "mh-hero-statement" }, t.statement),
        h("div", { class: "mh-hero-tools" },
          !t.pending ? h("button", {
            type: "button", class: "btn small ghost mh-icon-btn", "aria-label": _t("改归类与约束"), title: _t("改归类与约束"),
            "aria-expanded": String(d.editOpen),
            onclick: () => { if (d.editOpen) { d.editOpen = false; d.edit = null; paint(); } else openEditPanel(t, false, false); }
          }, icon("edit")) : null,
          h("button", {
            type: "button", class: "btn small ghost mh-icon-btn", "aria-label": _t("删除这条记忆"), title: _t("删除这条记忆"),
            "aria-expanded": String(d.delOpen),
            onclick: () => { d.delOpen = !d.delOpen; if (d.delOpen) { d.editOpen = false; d.edit = null; } d.actionError = ""; paint(); }
          }, icon("trash")))),
      h("div", { class: "mh-hero-tags" },
        heroStatusBadge,
        spec ? h("span", { class: "badge" }, spec.by === "code" ? _t("代码规则") : _t("模型判定")) : null,
        h("span", { class: "badge" }, `${scopeLabel(topicScopeKey(t))} · ${topicKindLabel(t)}`),
        t.handoff?.status === "completed" ? badge("", _t("已移交 · 指针")) : null,
        h("span", { class: "badge" }, t.pending ? _t("待确认") : _t("{v1} · {score} 分", { v1: TIER[t.tier] || t.tier, score: t.score }))),
      subMeta ? h("p", { class: "dvh-muted" }, sentence(subMeta)) : null,
      topicEditPanel(t),
      d.delOpen ? h("div", { class: "mh-inline-panel", "aria-label": _t("确认删除") },
        h("p", { class: "dvh-muted" }, _t("删除后这条记忆不再注入、也不进按需索引；原话与会话记录保留，动态里能看到这次删除。")),
        d.actionError ? h("p", { class: "mh-alert", role: "alert" }, d.actionError) : null,
        h("div", { class: "mh-actions" },
          h("button", { type: "button", class: "btn small danger", disabled: d.actionBusy, onclick: () => void deleteTopic(t) }, d.actionBusy ? _t("删除中…") : _t("确认删除")),
          h("button", { type: "button", class: "btn small ghost", disabled: d.actionBusy, onclick: () => { d.delOpen = false; d.actionError = ""; paint(); } }, _t("取消")))) : null);

    // 2C 集中决策卡（观察期转正 / 退回按需 / 重提建议补规则 / 90 天复核）
    const decisionCard = topicDecisionCard(t, ruleSummaryRow);
    const handoffSection = handoffCard(t, !decisionCard);

    // 待处理卡片：冲突 / 约束待定 / 待补规则
    let pendingCard = null;
    if (t.pending) {
      const old = findTopic(t.pending.withTopicId);
      pendingCard = h("section", { class: "card mh-pending-card", "aria-label": _t("冲突待确认") },
        h("p", { class: "dvh-reason" }, _t("新的说法和已有的相反。你裁决之前，已有的照常生效，新的不会被会话读到。")),
        h("div", { class: "mh-conflict-sides" },
          h("div", { class: "mh-conflict-side" }, h("span", { class: "mh-conflict-label" }, _t("新的说法")), h("p", {}, t.statement), t.evidence?.[0] ? h("p", { class: "dvh-muted" }, _t("你说过：“{quote}”", { quote: t.evidence[0].quote })) : null),
          h("div", { class: "mh-conflict-side" }, h("span", { class: "mh-conflict-label" }, _t("已有的")), h("p", {}, old ? old.statement : _t("（已有的这条已经不在了，冲突会自行消解）")))),
        t.pending.reason ? h("p", { class: "dvh-muted" }, _t("判断依据：{reason}", { reason: t.pending.reason })) : null,
        d.actionError ? h("p", { class: "mh-alert", role: "alert" }, d.actionError) : null,
        h("div", { class: "mh-actions" },
          h("button", { type: "button", class: "btn small primary", disabled: d.actionBusy || !old, onclick: () => void resolveConflict(t, "adopt") }, d.actionBusy ? _t("处理中…") : _t("采用新的")),
          h("button", { type: "button", class: "btn small ghost", disabled: d.actionBusy, onclick: () => void resolveConflict(t, "keep") }, _t("保留旧的"))));
    } else if (t.handoff?.status === "completed" && (lv === "uncertain" || lv === "needs-rule")) {
      pendingCard = null;   // 已移交：由专业 harness 持有，记忆侧不再催约束类型 / 补规则
    } else if (lv === "uncertain") {
      pendingCard = h("section", { class: "card mh-pending-card", "aria-label": _t("判定约束类型") },
        h("p", { class: "dvh-reason" }, _t("这条要不要强约束？判定模型拿不准。你决定之前，它按软约束处理。")),
        t.constraint?.reason ? h("p", { class: "dvh-muted" }, _t("拿不准的原因：{reason}", { reason: t.constraint.reason })) : null,
        d.actionError ? h("p", { class: "mh-alert", role: "alert" }, d.actionError) : null,
        h("div", { class: "mh-actions" },
          h("button", { type: "button", class: "btn small primary", disabled: d.actionBusy, onclick: () => openEditPanel(t, true, true) }, _t("设为强约束 · 先生成规则")),
          h("button", { type: "button", class: "btn small ghost", disabled: d.actionBusy, onclick: () => void decideConstraintSoft(t) }, d.actionBusy ? _t("保存中…") : _t("按软约束处理"))));
    } else if (lv === "needs-rule") {
      pendingCard = h("section", { class: "card mh-pending-card", "aria-label": _t("待补规则说明") },
        h("p", { class: "dvh-reason" }, _t("这条适合做强约束，但校验规则还没写成，目前按软约束注入、不会被自动检查。")),
        t.constraint?.reason ? h("p", { class: "dvh-muted" }, _t("缺什么：{reason}", { reason: t.constraint.reason })) : null,
        h("div", { class: "mh-actions" },
          h("button", { type: "button", class: "btn small primary", onclick: () => openEditPanel(t, true, true) }, _t("生成校验规则"))));
    }

    // 强约束成效与逐轮记录
    const hasRuleSection = !t.pending && (lv === "hard" || !!d.ruleId);
    const canDemoteToObserve = lv === "hard" && !isObserve && t.id !== PLATFORM_BROWSER;
    const ruleSection = hasRuleSection ? [
      h("section", { class: "dvh-section", "aria-labelledby": "mh-rule-head" },
        h("div", { class: "dvh-section-head" },
          h("h2", { id: "mh-rule-head" }, _t("强约束检查与成效")),
          h("small", {}, spec?.by === "code" ? _t("代码判定 · 不额外耗模型") : _t("模型判定 · 拿不准放行"))),
        ruleStatsGrid(ruleSummaryRow),
        spec ? h("div", { class: "card mh-spec-card" },
          h("button", {
            type: "button", class: "mh-spec-toggle", "aria-expanded": String(d.specOpen),
            onclick: () => { d.specOpen = !d.specOpen; paint(); }
          },
            h("span", {}, h("strong", {}, _t("校验规则四要素")), h("br", {}), h("small", {}, _t("{v1} · {v2}检查", { v1: spec.title || _t("校验规则"), v2: spec.nodeLabel || _t("回合结束") }))),
            icon("down")),
          d.specOpen ? h("div", { class: "mh-spec-body" },
            ruleSpecDl(spec),
            canDemoteToObserve ? h("div", { class: "mh-actions" },
              h("button", { type: "button", class: "btn small ghost", disabled: d.modeBusy, onclick: () => void switchRuleMode(t.id, "observe") }, d.modeBusy ? _t("切换中…") : _t("退回观察期"))) : null) : null) : null),
      d.ruleId ? turnsSection(true) : null
    ] : [];

    // 为什么在这里 + 依据原话 + 表述演变
    const sig = t.signals || {}, whyParts = [];
    if (t.autoPromoted && t.tier === "A") whyParts.push([_t("自动升级来源"), _t("按需期间被重提，自动升为常驻")]);
    if (sig.explicit) whyParts.push([_t("你明确说过（常设性措辞）"), _t("+3（{explicit} 次）", { explicit: sig.explicit })]);
    if (sig.remembered) whyParts.push([_t("你明说了「记住」"), _t("至少按需（下限 4 分）")]);
    if (sig.redLine) whyParts.push([_t("做错代价大"), "+2"]);
    if (sig.crossFeature) whyParts.push([_t("换个功能也成立"), "+1"]);
    if (sig.sessions > 1) whyParts.push([_t("在 {sessions} 个会话里出现", { sessions: sig.sessions }), `+${Math.min(sig.sessions - 1, 3)}`]);

    const tierWhyNote = t.override?.tier
      ? _t("消费方式由你指定为{v1}，不随评分自动调整。", { v1: TIER[t.tier] || t.tier })
      : t.autoPromoted && t.tier === "A"
      ? _t("按需期间在会话中途被重提，已自动升为常驻；可在上方一键退回按需。")
      : _t("合计 {score} 分：≥ 6 常驻，≥ 4 按需，低于 4 留在素材层。", { score: t.score });

    const provenanceSection = h("section", { class: "dvh-section", "aria-labelledby": "mh-origin-head" },
      h("div", { class: "dvh-section-head" },
        h("h2", { id: "mh-origin-head" }, _t("为什么在这里 · 依据原话")),
        h("small", {}, _t("{length}{v2} 条原话", { length: (t.evidence || []).length, v2: t.memberIds?.length > (t.evidence || []).length ? ` / ${t.memberIds.length}` : "" }))),
      h("div", { class: "card mh-ev-card" },
        !t.pending ? h("div", { class: "mh-why-rows" },
          ...whyParts.map(([k, v]) => h("div", { class: "mh-why-row" }, h("span", {}, k), h("strong", {}, v))),
          h("p", { class: "dvh-muted" }, tierWhyNote)) : null,
        ...(t.evidence || []).map((e) => h("div", { class: "mh-ev-item" },
          h("p", { class: "mh-ev-quote" }, `“${e.quote}”`),
          h("div", { class: "mh-ev-meta" },
            h("span", {}, shortDay(e.at)),
            e.sessionId ? h("a", { href: `#/rt/${e.sessionId}` }, _t("会话 {v1}", { v1: e.sessionId.replace(/^rt-/, "").slice(0, 8) })) : null,
            e.explicit ? h("span", {}, _t("明确指令")) : null))),
        t.history?.length ? h("div", { class: "mh-ev-item" },
          h("span", { class: "mh-conflict-label" }, _t("表述的演变（旧 → 新）")),
          ...t.history.map((x) => h("p", { class: "dvh-muted" }, `${shortDay(x.at)}　${x.statement}`))) : null));

    const askBar = h("div", { class: "card mh-ask-bar" },
      h("span", { class: "dvh-muted" }, _t("带着这条记忆的背景新建会话，继续追问或修订")),
      h("button", { type: "button", class: "btn small primary", onclick: () => askTopic(t) }, _t("问询这条记忆")));

    // 在途的移交（提议 / 落地中）是待拍板项，紧跟决策卡；其余（归属、指针态、只保留检查）放在规则成效之后
    const handoffPending = t.handoff?.status === "proposed" || t.handoff?.status === "approved";
    return h("div", { class: "dvh-detail" }, heroCard, decisionCard, handoffPending ? handoffSection : null, pendingCard, ...ruleSection, handoffPending ? null : handoffSection, provenanceSection, askBar);
  }

  /* ------------------------------ 内置 / 历史规则精简详情 ------------------------------ */

  function ruleStatus(rule) {
    if (rule.topicId === PLATFORM_BROWSER) return _t("平台自己加的检查，不对应某一条记忆。");
    if (rule.active) return rule.lastAt ? _t("最近一次检查 {v1}。", { v1: when(rule.lastAt) }) : "";
    return rule.lastAt ? _t("{v1} 之后没有再检查。", { v1: day(rule.lastAt) }) : _t("现在没有在检查。");
  }

  function ruleDecisionCard(rule, busy) {
    if (!rule.active || rule.topicId === PLATFORM_BROWSER || rule.mode !== "observe") return null;
    const ready = !!rule.observeReady;
    const desc = ready
      ? _t("已适用 {observeChecks}/{OBSERVE_MIN_CHECKS} 次 · 已观察 {observeDays}/{OBSERVE_MIN_DAYS} 天 · 观察期未通过率 {v5} · 判错 {falsePositives} 次。转正后不通过会要求会话补齐重做。", { observeChecks: rule.observeChecks, OBSERVE_MIN_CHECKS, observeDays: rule.observeDays, OBSERVE_MIN_DAYS, v5: pct(rule.failRate), falsePositives: rule.falsePositives })
      : _t("已适用 {observeChecks}/{OBSERVE_MIN_CHECKS} 次 · 已观察 {observeDays}/{OBSERVE_MIN_DAYS} 天，当前只记账不打回；满 {v5} 次或 {v6} 天后可转正（也可以提前转正）。", { observeChecks: rule.observeChecks, OBSERVE_MIN_CHECKS, observeDays: rule.observeDays, OBSERVE_MIN_DAYS, v5: OBSERVE_MIN_CHECKS, v6: OBSERVE_MIN_DAYS });
    return h("section", { class: `mh-decision-card${ready ? "" : " is-neutral"}`, "aria-label": _t("观察期转正决策") },
      h("div", { class: "mh-decision-head" },
        h("b", {}, ready ? _t("观察期已满，可以转正") : _t("规则正在观察期")),
        ready ? badge("accent", _t("观察期 · 可转正")) : badge("", _t("观察期"))),
      h("p", { class: "dvh-muted" }, desc),
      h("div", { class: "mh-rule-actions" },
        h("button", { type: "button", class: `btn${ready ? " primary" : ""}`, disabled: busy, onclick: () => void switchRuleMode(rule.topicId, "enforce") }, busy ? _t("切换中…") : (ready ? _t("转正开始打回") : _t("提前转正")))));
  }

  function ruleDetailView() {
    const d = st.detail, rule = d.rule;
    if (d.error) return errorState(_t("暂时读不到这条规则"), d.error, () => void loadTurns(false, false));
    if (!rule) return skeleton(4, _t("正在读取这条规则…"));
    const isObserve = rule.active && rule.mode === "observe";
    const canSwitchMode = rule.active && rule.topicId !== PLATFORM_BROWSER;
    const hasTopic = rule.topicId !== PLATFORM_BROWSER && (!st.data || st.data.topics.some((t) => t.id === rule.topicId));
    return h("div", { class: "dvh-detail" },
      ruleDecisionCard(rule, d.modeBusy),
      h("section", { class: "card dvh-summary" },
        h("div", { class: "dvh-summary-head" }, isObserve ? badge("", _t("只记不拦")) : ruleStatusBadge(rule), h("span", { class: "badge" }, rule.by === "code" ? _t("代码规则") : _t("模型判定"))),
        h("p", { class: "dvh-summary-reason" }, `${sentence(rule.title)}${ruleStatus(rule)}`),
        hasTopic || (canSwitchMode && !isObserve) ? h("div", { class: "mh-rule-actions" },
          hasTopic ? h("a", { class: "btn dvh-open", href: topicHref(rule.topicId) }, _t("打开统一记忆详情")) : null,
          canSwitchMode && !isObserve ? h("button", { type: "button", class: "btn", disabled: d.modeBusy, onclick: () => void switchRuleMode(rule.topicId, "observe") }, d.modeBusy ? _t("切换中…") : _t("退回观察期")) : null) : null),
      ruleStatsGrid(rule),
      turnsSection(false),
      h("p", { class: "dvh-foot" }, _t("「判错了」只记进台账、计入这条规则的误报，不改变当轮结果。已转正的规则在最近 20 次不通过里有 3 次判错，会自动退回观察期并通知你。")));
  }

  /* ------------------------------ 外壳与生命周期 ------------------------------ */

  function ensureDataForRoute(r) {
    if (r.kind === "tab") {
      st.lastTab = r.tab;
      if (!st.loading && ((!st.data && !st.error) || st.stale)) void loadOverview(st.stale);
      if ((r.tab === "overview" || r.tab === "todos") && st.lib.state === "idle") void loadLibrary();
      if (r.tab === "library") {
        if (st.lib.state === "idle" || (st.lib.state === "ready" && Date.now() - (st.lib.loadedAt || 0) > 10000)) void loadLibrary();
        if (st.lib.view === "feed" && st.lib.feed.state === "idle") void loadFeed(false);
      }
      if (r.tab === "config") {
        if (!st.cfg.data && !st.cfg.loading) void loadConfigSettings();
        if (st.cfg.pipe.state !== "loading" && Date.now() - (st.cfg.pipe.loadedAt || 0) > 15000) void loadPipeStatus();
        if (st.cfg.audit.state === "idle") void loadAuditEstimate();
        void loadArchMeta();
      } else {
        clearTimeout(st.cfg.pipe.poll);
      }
      if (r.tab === "overview" || r.tab === "more" || !st.cfg.arch.tried) void loadArchMeta();
    } else {
      clearTimeout(st.cfg.pipe.poll);
    }
  }

  function paint() {
    if (!shell || !contentEl) return;
    const r = routeInfo();
    const isDetail = r.kind === "topic" || r.kind === "rule";
    const isHome = r.kind === "tab" && r.tab === "overview";
    shell.querySelector(".dvh-desktop-title").hidden = !isHome;
    const header = shell.closest(".settings-app")?.querySelector(".settings-app-head");
    if (header) {
      if (!isHome) header.setAttribute("data-memory-harness-inner", "true");
      else header.removeAttribute("data-memory-harness-inner");
      const nav = navigation();
      const h1 = header.querySelector(".settings-app-title h1");
      if (h1 && (window.matchMedia("(max-width: 760px)").matches || nav.internal)) h1.textContent = nav.title;
      const back = header.querySelector(".settings-back");
      if (back) { back.setAttribute("href", nav.backHref); back.setAttribute("aria-label", nav.backLabel); }
    }
    if (isDetail) {
      if (st.detail.key !== r.key) { void loadDetail(r); return; }
      contentEl.replaceChildren(r.kind === "topic" ? topicDetailView(r) : ruleDetailView());
    } else {
      const panel = r.tab === "library" ? libraryPanel() : r.tab === "config" ? configPanel() : r.tab === "todos" ? todosPage() : r.tab === "rules" ? rulesPage() : r.tab === "more" ? morePage() : overviewPanel();
      contentEl.replaceChildren(panel);
    }
    window.piSegSync?.();
    window.piTabSwipeSync?.();
  }

  function render() {
    if (!shell) {
      contentEl = h("div", { class: "dvh-content" });
      shell = h("section", { class: "dvh-app mh-app", "aria-label": homeTitle() }, h("div", { class: "dvh-desktop-title" }, homeTitle()), contentEl);
    }
    ensureDataForRoute(routeInfo());
    paint();
    return shell;
  }

  window.addEventListener("hashchange", () => {
    if (!location.hash.startsWith(ROOT) || !shell?.isConnected) return;
    ensureDataForRoute(routeInfo());
    paint();
  });

  window.piMemoryHarness = { render, navigation };
  window.piRouteModules?.register("memory-harness", { render });
})();
