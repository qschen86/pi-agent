"use strict";
// Settings → 基础 → 研发 harness（docs/requirements/development-harness §P1b）：只读。
// 首页和其他 harness 同一套骨架（app.js piHarness）：待你处理（入口卡）→ 概况 → 改动（最近 3 项）→ 了解更多。
// 二级页：待你处理（卡着的改动）、每周趋势、返工来源、上线后质量、全部改动（点进去看一项改动的时间线）。
// 数据来自 /api/development-harness/*（服务端从会话、部署历史、自愈 / 诊断记录现算，缓存 60 秒）。
(() => {
  const ROOT = "#/settings/devharness";
  const PAGE = 30;
  const RUNTIME = { pi: "Pi", codex: "Codex", "claude-code": "Claude", antigravity: "Antigravity", qodercn: "QoderCN" };
  const SOURCE = { human: "人工", note: "待办", recommendation: "推荐任务", "self-heal": "自愈", diagnostics: "诊断" };
  const PHASES = [["", "全部"], ["active", "进行中"], ["stuck", "卡住"], ["live", "已上线"], ["archived", "已归档"]];
  const TURN = [["human", "人"], ["deploy", "部署回传"], ["conflict", "冲突解决"], ["enforcement", "强约束续发"], ["quota", "额度恢复"], ["auto", "其他自动"]];
  const VERDICT = { proven: "已证明：旧代码上失败、新代码上通过", weak: "偏弱：旧代码上只因缺接口失败", not_detected: "没测出：旧代码上也通过", head_failed: "新代码上没通过", no_tests: "没有可跑的测试" };
  // 卡住的用红，还在路上的用橙，已上线用绿；状态同时有文字，不只靠颜色
  const TONE = { gate_failed: "bad", design_gate: "bad", conflict: "bad", rejected: "bad", recurred: "bad", committed: "warn", queued: "warn", developing: "", cancelled: "", expired: "", delivered: "ok", observing: "ok", verified: "ok" };

  const SUBPAGES = { stuck: "待你处理", trend: "每周趋势", rework: "返工来源", quality: "上线后质量", all: "全部改动" };
  let shell = null, contentEl = null;
  const st = {
    loading: false, error: "", generatedAt: "", lastSub: "",
    attention: null, all: null, week: null, month: null, recent: null,
    filter: { phase: "", source: "", runtime: "" },
    list: null, listTotal: 0, listLoading: false, listError: "", listGen: 0,
    detail: { id: null, data: null, error: "", loading: false, gen: 0 }
  };

  const esc = (s) => String(s ?? "");
  const runtimeLabel = (k) => RUNTIME[k] || k;
  function duration(ms) {
    if (ms === undefined || ms === null || !Number.isFinite(ms)) return "—";
    const m = ms / 60000;
    if (m < 1) return `${Math.round(ms / 1000)} 秒`;
    if (m < 90) return `${Math.round(m)} 分钟`;
    const hr = m / 60;
    return hr < 48 ? `${hr.toFixed(1)} 小时` : `${(hr / 24).toFixed(1)} 天`;
  }
  const pct = (x) => (x === undefined || x === null ? "—" : `${Math.round(x * 100)}%`);
  const num = (x) => (x === undefined || x === null ? "—" : Number.isInteger(x) ? String(x) : x.toFixed(1));
  const tokens = (x) => (x === undefined ? "—" : x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${Math.round(x / 1e3)}K` : String(Math.round(x)));
  const when = (ms) => new Date(ms).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  const day = (iso) => new Date(iso).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  const isoDay = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
  const badge = (stage, label) => h("span", { class: `badge dvh-stage${TONE[stage] ? ` ${TONE[stage]}` : ""}` }, label);

  function routeInfo() {
    const token = location.hash.startsWith(ROOT + "/") ? location.hash.slice(ROOT.length + 1) : "";
    if (Object.hasOwn(SUBPAGES, token)) return { kind: "sub", sub: token };
    const m = /^c-([A-Za-z0-9_-]{1,80})$/.exec(token);
    return m ? { kind: "change", id: m[1] } : { kind: "root" };
  }

  function navigation() {
    const r = routeInfo();
    if (r.kind === "change") {
      const c = st.detail.id === r.id ? st.detail.data?.change : null;
      const from = st.lastSub && SUBPAGES[st.lastSub] ? st.lastSub : "";
      return { internal: true, title: c?.title || "改动详情", backHref: from ? `${ROOT}/${from}` : ROOT, backLabel: from ? `返回${SUBPAGES[from]}` : "返回研发 harness" };
    }
    if (r.kind === "sub") return { internal: true, title: SUBPAGES[r.sub], backHref: ROOT, backLabel: "返回研发 harness" };
    return { internal: false, title: "研发 harness", backHref: "#/settings", backLabel: "返回设置" };
  }

  /* ------------------------------ 读数据 ------------------------------ */

  async function loadOverview() {
    if (st.loading) return;
    st.loading = true; st.error = ""; paint();
    const now = Date.now();
    try {
      const [attention, all, week, month, recent] = await Promise.all([
        api("/api/development-harness/changes?attention=1&limit=50"),
        api("/api/development-harness/baseline"),
        api(`/api/development-harness/baseline?since=${isoDay(now - 7 * 864e5)}`),
        api(`/api/development-harness/baseline?since=${isoDay(now - 30 * 864e5)}`),
        api("/api/development-harness/changes?limit=3").catch(() => null)
      ]);
      Object.assign(st, { attention, all, week, month, recent, generatedAt: attention.generatedAt });
    } catch (e) {
      st.error = e?.message || "暂时读不到研发记录";
    } finally {
      st.loading = false; paint();
    }
  }

  async function loadList(more) {
    const gen = ++st.listGen;
    st.listLoading = true; st.listError = "";
    if (!more) st.list = null;
    paintList();
    const q = new URLSearchParams({ limit: String(PAGE), offset: String(more ? st.list?.length || 0 : 0) });
    for (const [k, v] of Object.entries(st.filter)) if (v) q.set(k, v);
    try {
      const r = await api(`/api/development-harness/changes?${q}`);
      if (gen !== st.listGen) return;
      st.list = more ? [...(st.list || []), ...r.changes] : r.changes;
      st.listTotal = r.total;
    } catch (e) {
      if (gen !== st.listGen) return;
      st.listError = e?.message || "暂时读不到改动列表";
    } finally {
      if (gen === st.listGen) { st.listLoading = false; paintList(); }
    }
  }

  async function loadDetail(id) {
    const gen = ++st.detail.gen;
    st.detail = { id, data: null, error: "", loading: true, gen };
    paint();
    try {
      const data = await api(`/api/development-harness/changes/${encodeURIComponent(id)}`);
      if (gen !== st.detail.gen) return;
      st.detail.data = data;
    } catch (e) {
      if (gen !== st.detail.gen) return;
      st.detail.error = e?.status === 404 ? "没有这项改动的记录：可能会话没有提交，或已被归档清理。" : (e?.message || "暂时读不到这项改动");
    } finally {
      if (gen === st.detail.gen) { st.detail.loading = false; paint(); }
    }
  }

  /* ------------------------------ 首页 ------------------------------ */

  const sectionHead = (title, note) => h("div", { class: "dvh-section-head" }, h("h2", {}, title), note ? h("small", {}, note) : null);
  const errorState = (title, desc, retry) => h("section", { class: "error-state", role: "alert" },
    h("h3", { class: "error-state-title" }, title), h("p", { class: "error-state-desc" }, desc),
    h("div", { class: "error-state-actions" }, h("button", { type: "button", class: "btn small", onclick: retry }, "重新读取")));
  const skeleton = (n, label) => h("div", { class: "card settings-rows dvh-skeleton", role: "status", "aria-label": label },
    ...Array.from({ length: n }, () => h("div", { class: "settings-row" }, h("span", { class: "settings-row-text" }, h("i", { class: "settings-skeleton-line main" }), h("i", { class: "settings-skeleton-line sub" })))));

  // 平台内部会话（自愈 / 诊断的修复会话）不进会话列表：标出来，免得看不到就以为已经归档了
  const internalLabel = (c) => !c.internal ? "" : `${c.source === "self-heal" ? "自愈修复会话" : c.source === "diagnostics" ? "诊断修复会话" : "平台内部会话"}，不在会话列表`;
  const subPage = (intro, ...body) => h("div", { class: "dvh-home dvh-sub" }, intro ? h("p", { class: "dvh-sub-intro" }, intro) : null, ...body);
  const changeRow = (c) => h("a", { class: "settings-row settings-row-link dvh-row", href: `${ROOT}/c-${encodeURIComponent(c.id)}` },
    h("span", { class: "settings-row-text" },
      h("span", { class: "dvh-row-title" }, h("b", {}, c.title || c.id), badge(c.stage, c.stageLabel), c.abandoned ? h("span", { class: "badge" }, "已归档") : null),
      h("p", {}, [runtimeLabel(c.runtime), internalLabel(c) || SOURCE[c.source] || c.source, day(c.createdAt), c.leadTimeMs !== undefined ? `交付 ${duration(c.leadTimeMs)}` : null].filter(Boolean).join(" · "))),
    h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›"));

  /* ---------- 首页：待你处理 → 概况 → 改动 → 了解更多 ---------- */

  function todoSection() {
    if (!st.attention) return piHarness.section("dvh-todo", "待你处理", "", skeleton(1, "正在读取卡着的改动…"));
    const list = st.attention.changes || [];
    const kinds = new Map();
    for (const c of list) {
      const k = kinds.get(c.stageLabel) || [c.stageLabel, 0, TONE[c.stage] || ""];
      k[1] += 1; kinds.set(c.stageLabel, k);
    }
    return piHarness.todo({
      count: list.length, href: `${ROOT}/stuck`, detail: "卡着的改动，点进去逐个进会话处理",
      kinds: [...kinds.values()],
      okText: "门禁、冲突、界面检查都过了，也没有提交了没部署的。"
    });
  }

  function overviewSection() {
    const w = st.week?.totals, a = st.all?.totals;
    return piHarness.section("dvh-metrics", "概况", "近 7 天创建的改动，对比全部记录",
      ...(!w || !a ? [skeleton(1, "正在读取概况…")] : piHarness.stats([
        ["交付周期中位", duration(w.leadTimeMs.median), `全部 ${duration(a.leadTimeMs.median)}`],
        ["上线前返工", pct(w.reworkShare), `全部 ${pct(a.reworkShare)}`],
        ["平台自动轮次", pct(w.autoTurnShare), `全部 ${pct(a.autoTurnShare)}`]
      ], `人工介入平均 ${num(w.humanFollowUps.mean)} 轮（全部 ${num(a.humanFollowUps.mean)} 轮）`)));
  }

  function recentSection() {
    const r = st.recent;
    const list = r?.changes || [];
    return piHarness.section("dvh-recent", "改动", r ? `${r.total} 项` : "",
      !r ? skeleton(3, "正在读取最近的改动…")
        : !list.length ? h("p", { class: "empty dvh-empty" }, "还没有改动记录。")
        : h("div", { class: "card settings-rows dvh-rows" }, ...list.slice(0, 3).map(changeRow)),
      h("div", { class: "dvh-more" }, h("a", { class: "btn", href: `${ROOT}/all` }, "全部改动（可按阶段、来源、Runtime 筛选）")));
  }

  function moreSection() {
    const r = st.month?.rework, p = st.week?.postRelease;
    return piHarness.section("dvh-more", "了解更多", "", piHarness.rows([
      { title: "每周趋势", desc: "按周看改动数、交付周期、返工、自动轮次", href: `${ROOT}/trend` },
      { title: "返工来源", desc: "近 30 天：门禁没过、集成冲突、界面检查没过", right: r ? `${r.gateFailures + r.conflicts + r.designGate} 次` : null, href: `${ROOT}/rework` },
      { title: "上线后质量", desc: "48 小时返修、反向验证、返修最多的文件", right: p?.releases ? `返修 ${pct(p.reworkRate)}` : null, href: `${ROOT}/quality` }
    ]));
  }

  function homeView() {
    if (st.error && !st.all) return errorState("暂时读不到研发记录", st.error, () => void loadOverview());
    return h("div", { class: "dvh-home" },
      todoSection(), overviewSection(), recentSection(), moreSection(),
      st.generatedAt ? h("p", { class: "dvh-foot" }, `数据更新于 ${when(Date.parse(st.generatedAt))}，每分钟最多重算一次。一项改动 = 一个有提交或部署记录的独立工作区会话。`) : null);
  }

  /* ---------- 二级页 ---------- */

  function stuckPage() {
    const list = st.attention?.changes || [];
    return subPage(list.length ? `${list.length} 项，点一下进会话处理` : "",
      !st.attention ? skeleton(2, "正在读取卡着的改动…")
        : !list.length ? h("p", { class: "empty dvh-empty" }, "没有卡着的改动：门禁、冲突、界面检查都过了，也没有提交了没部署的。")
        : h("div", { class: "card settings-rows dvh-rows" }, ...list.map((c) =>
          h("a", { class: "settings-row settings-row-link dvh-row", href: `#/rt/${encodeURIComponent(c.id)}` },
            h("span", { class: "settings-row-text" },
              h("span", { class: "dvh-row-title" }, h("b", {}, c.title || c.id), badge(c.stage, c.stageLabel)),
              h("p", {}, [runtimeLabel(c.runtime), internalLabel(c), `卡了 ${duration(Date.now() - c.stageAtMs)}`].filter(Boolean).join(" · ")),
              h("p", { class: "dvh-reason" }, c.stageReason)),
            h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›")))));
  }

  function metric(label, value, base) {
    return h("div", {}, h("dt", {}, label), h("dd", {}, value), h("small", {}, `全部 ${base}`));
  }
  function trendPage() {
    const w = st.week?.totals, a = st.all?.totals;
    const weeks = (st.all?.byWeek || []).slice(-8).reverse();
    return subPage("近 7 天创建的改动，对比全部记录",
      !w || !a ? skeleton(2, "正在读取指标…") : h("dl", { class: "dvh-stats" },
        metric("交付周期中位", duration(w.leadTimeMs.median), duration(a.leadTimeMs.median)),
        metric("上线前返工", pct(w.reworkShare), pct(a.reworkShare)),
        metric("人工介入平均", `${num(w.humanFollowUps.mean)} 轮`, `${num(a.humanFollowUps.mean)} 轮`),
        metric("平台自动轮次", pct(w.autoTurnShare), pct(a.autoTurnShare))),
      weeks.length ? h("div", { class: "card dvh-table-wrap" },
        h("table", { class: "dvh-table" },
          h("caption", {}, "按周（创建时间，周一起）"),
          h("thead", {}, h("tr", {}, ...["周", "改动", "交付周期", "返工", "自动轮次"].map((t) => h("th", { scope: "col" }, t)))),
          h("tbody", {}, ...weeks.map((g) => h("tr", {},
            h("th", { scope: "row" }, g.key.slice(5).replace("-", "/")), h("td", {}, g.changes), h("td", {}, duration(g.leadTimeMs.median)),
            h("td", {}, pct(g.reworkShare)), h("td", {}, pct(g.autoTurnShare))))))) : null);
  }

  function reworkPage() {
    const m = st.month;
    const r = m?.rework;
    const hot = (m?.conflictHotspots || []).slice(0, 5);
    return subPage("近 30 天，第一次上线之前",
      !r ? skeleton(2, "正在读取返工来源…") : [
        h("dl", { class: "dvh-stats dvh-stats-3" },
          h("div", {}, h("dt", {}, "门禁没过"), h("dd", {}, `${r.gateFailures} 次`), h("small", {}, `涉及 ${r.changesWithGate} 项`)),
          h("div", {}, h("dt", {}, "集成冲突"), h("dd", {}, `${r.conflicts} 次`), h("small", {}, `涉及 ${r.changesWithConflict} 项`)),
          h("div", {}, h("dt", {}, "界面检查没过"), h("dd", {}, `${r.designGate} 次`), h("small", {}, `涉及 ${r.changesWithDesign} 项`))),
        hot.length ? h("div", { class: "card settings-rows dvh-rows" },
          h("div", { class: "settings-row dvh-subhead" }, h("span", { class: "settings-row-text" }, h("b", {}, "冲突最多的文件"))),
          ...hot.map((f) => {
            const i = f.file.lastIndexOf("/");
            return h("div", { class: "settings-row" },
              h("span", { class: "settings-row-text" }, h("b", { class: "dvh-file" }, f.file.slice(i + 1)), i > 0 ? h("p", { class: "dvh-file" }, f.file.slice(0, i)) : null),
              h("span", { class: "dvh-count" }, `${f.count} 次`));
          })) : null
      ]);
  }

  /** 上线后质量：和上面的「返工来源」成对，一个讲上线前、一个讲上线后。数据来自基线接口的 postRelease / reverseCheck。 */
  function qualityPage() {
    const w = st.week;
    const p = w?.postRelease, rc = w?.reverseCheck;
    const proven = rc?.byVerdict?.proven || 0;
    const recent = (p?.recent || []).slice(0, 5), hot = (p?.hotFiles || []).slice(0, 5);
    const recentRow = (r) => {
      const text = h("span", { class: "settings-row-text" },
        h("span", { class: "dvh-row-title" }, h("b", {}, r.title || `上线 ${String(r.sha || "").slice(0, 7)}`)),
        h("p", { class: "dvh-reason" }, `上线 ${num(r.by?.hours)} 小时后被修：${r.by?.subject || "修复类提交"}`));
      return r.changeId
        ? h("a", { class: "settings-row settings-row-link dvh-row", href: `${ROOT}/c-${encodeURIComponent(r.changeId)}` }, text, h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›"))
        : h("div", { class: "settings-row dvh-row" }, text);
    };
    return h("div", { class: "dvh-home dvh-sub", "data-dvh-post": "" },
      h("p", { class: "dvh-sub-intro" }, "近 7 天上线的改动"),
      !w ? skeleton(2, "正在读取上线后质量…")
        : !p ? h("p", { class: "empty dvh-empty" }, "暂时读不到上线后的返修记录。")
        : [
          h("dl", { class: "dvh-stats dvh-stats-3" },
            h("div", {}, h("dt", {}, `${p.windowHours} 小时返修`), h("dd", {}, p.releases ? pct(p.reworkRate) : "—"), h("small", {}, p.releases ? `${p.releases} 次里 ${p.reworked} 次` : "还没有可算的上线")),
            h("div", {}, h("dt", {}, "还在观察"), h("dd", {}, `${p.pending} 次`), h("small", {}, `不满 ${p.windowHours} 小时`)),
            h("div", {}, h("dt", {}, "反向验证"), h("dd", {}, rc ? `${rc.changes} 项` : "—"), h("small", {}, !rc || !rc.changes ? "还没有记录" : proven === rc.changes ? "都证明有效" : `${proven} 项证明有效`))),
          recent.length ? h("div", { class: "card settings-rows dvh-rows", "data-dvh-post-recent": "" },
            h("div", { class: "settings-row dvh-subhead" }, h("span", { class: "settings-row-text" }, h("b", {}, "最近被返修的上线"))),
            ...recent.map(recentRow)) : null,
          hot.length ? h("div", { class: "card settings-rows dvh-rows", "data-dvh-post-hot": "" },
            h("div", { class: "settings-row dvh-subhead" }, h("span", { class: "settings-row-text" }, h("b", {}, "返修最多的文件"))),
            ...hot.map((f) => {
              const i = f.file.lastIndexOf("/");
              return h("div", { class: "settings-row" },
                h("span", { class: "settings-row-text" }, h("b", { class: "dvh-file" }, f.file.slice(i + 1)), i > 0 ? h("p", { class: "dvh-file" }, f.file.slice(0, i)) : null),
                h("span", { class: "dvh-count" }, `${f.count} 次`));
            })) : null
        ]);
  }

  function chips(label, key, options) {
    return h("div", { class: "dvh-filter" }, h("span", { class: "dvh-filter-label", id: `dvh-f-${key}` }, label),
      h("div", { class: "rt-chips", role: "group", "aria-labelledby": `dvh-f-${key}` }, ...options.map(([v, text]) =>
        h("button", { type: "button", class: "filter-chip", "aria-pressed": String(st.filter[key] === v), onclick: () => { if (st.filter[key] === v) return; st.filter[key] = v; void loadList(false); paintFilters(); } }, text))));
  }
  let listHost = null, filterHost = null, countEl = null;
  function paintFilters() {
    if (!filterHost) return;
    const sources = (st.all?.bySource || []).map((g) => [g.key, SOURCE[g.key] || g.key]);
    const runtimes = (st.all?.byRuntime || []).map((g) => [g.key, runtimeLabel(g.key)]);
    filterHost.replaceChildren(chips("阶段", "phase", PHASES), chips("来源", "source", [["", "全部"], ...sources]), chips("Runtime", "runtime", [["", "全部"], ...runtimes]));
    window.piSegSync?.();
  }
  function paintList() {
    if (!listHost) return;
    if (countEl) countEl.textContent = st.list ? `${st.listTotal} 项` : "";
    if (st.listError && !st.list) { listHost.replaceChildren(errorState("暂时读不到改动列表", st.listError, () => void loadList(false))); return; }
    if (!st.list) { listHost.replaceChildren(skeleton(4, "正在读取改动…")); return; }
    if (!st.list.length) { listHost.replaceChildren(h("p", { class: "empty dvh-empty" }, "这个筛选下没有改动。")); return; }
    const more = st.list.length < st.listTotal;
    listHost.replaceChildren(...[
      h("div", { class: "card settings-rows dvh-rows" }, ...st.list.map(changeRow)),
      more || st.listError ? h("div", { class: "dvh-more" },
        st.listError ? h("small", { class: "dvh-more-error", role: "alert" }, st.listError) : null,
        h("button", { type: "button", class: "btn ghost", disabled: st.listLoading, onclick: () => void loadList(true) }, st.listLoading ? "正在读取…" : `再看 ${Math.min(PAGE, st.listTotal - st.list.length)} 项`)) : null].filter(Boolean));
  }
  function allPage() {
    filterHost = h("div", { class: "dvh-filters" });
    listHost = h("div", { class: "dvh-list" });
    countEl = h("small", { class: "dvh-sub-intro", "aria-live": "polite" }, "");
    const page = h("div", { class: "dvh-home dvh-sub", "data-dvh-all": "" }, countEl, filterHost, listHost);
    paintFilters(); paintList();
    if (!st.list && !st.listLoading && st.all) void loadList(false);
    return page;
  }

  const SUB_VIEWS = { stuck: stuckPage, trend: trendPage, rework: reworkPage, quality: qualityPage, all: allPage };
  function subView(sub) {
    if (st.error && !st.all) return errorState("暂时读不到研发记录", st.error, () => void loadOverview());
    return SUB_VIEWS[sub]();
  }

  /* ------------------------------ 详情 ------------------------------ */

  function detailView(id) {
    const d = st.detail;
    if (d.id !== id || (d.loading && !d.data)) return skeleton(4, "正在读取这项改动…");
    if (d.error) return errorState("暂时读不到这项改动", d.error, () => void loadDetail(id));
    const c = d.data.change, rc = d.data.reverseCheck;
    const turns = TURN.filter(([k]) => c.turns[k]).map(([k, label]) => `${label} ${c.turns[k]}`).join(" · ") || "—";
    const rework = [["门禁", c.rework.gate], ["冲突", c.rework.conflict], ["界面检查", c.rework.design]].filter(([, n]) => n).map(([l, n]) => `${l} ${n} 次`).join(" · ") || "没有";
    const facts = [
      ["Runtime", runtimeLabel(c.runtime)],
      ["来源", SOURCE[c.source] || c.source],
      ["创建", when(Date.parse(c.createdAt))],
      c.deliveredAtMs ? ["上线", `${when(c.deliveredAtMs)}（${String(c.deliveredSha || "").slice(0, 7)}）`] : null,
      c.leadTimeMs !== undefined ? ["交付周期", duration(c.leadTimeMs)] : null,
      ["Agent 执行", duration(c.agentBusyMs)],
      ["上线前返工", rework],
      ["轮次", turns],
      ["Token", tokens(c.tokens)],
      c.conflictFiles?.length ? ["冲突文件", c.conflictFiles.join("、")] : null
    ].filter(Boolean);
    const events = [
      { at: Date.parse(c.createdAt), title: "创建会话", tone: "" },
      ...c.deploys.map((x) => ({ at: x.atMs, title: `部署：${x.stageLabel}`, note: x.stage === "delivered" ? "" : x.note, tone: TONE[x.stage] || "" })),
      ...(["observing", "verified", "recurred"].includes(c.stage) ? [{ at: c.stageAtMs, title: c.stageLabel, note: c.stageReason, tone: TONE[c.stage] }] : [])
    ];
    return h("div", { class: "dvh-detail" },
      h("section", { class: "card dvh-summary" },
        h("div", { class: "dvh-summary-head" }, badge(c.stage, c.stageLabel), c.abandoned ? h("span", { class: "badge" }, "已归档") : null),
        h("p", { class: "dvh-summary-reason" }, c.stageReason),
        h("a", { class: "btn primary dvh-open", href: `#/rt/${encodeURIComponent(c.id)}` }, "打开会话")),
      rc ? h("section", { class: "card dvh-evidence" }, h("h2", {}, "反向验证"), h("p", {}, VERDICT[rc.verdict] || rc.verdict), h("p", { class: "dvh-muted" }, rc.summary)) : null,
      h("section", { class: "card settings-rows dvh-facts" }, ...facts.map(([k, v]) =>
        h("div", { class: "settings-row" }, h("span", { class: "dvh-fact-key" }, k), h("span", { class: "dvh-fact-value" }, v)))),
      h("section", { class: "dvh-section" }, sectionHead("经过"),
        h("ol", { class: "dvh-timeline" }, ...events.map((e) =>
          h("li", { class: e.tone ? `dvh-ev-${e.tone}` : "" },
            h("span", { class: "dvh-ev-time" }, when(e.at)),
            h("b", {}, e.title),
            e.note ? h("p", {}, e.note) : null)))));
  }

  /* ------------------------------ 外壳 ------------------------------ */

  function paint() {
    if (!shell || !contentEl) return;
    const r = routeInfo();
    shell.querySelector(".dvh-desktop-title").hidden = r.kind !== "root";
    if (r.kind === "sub") st.lastSub = r.sub;
    else if (r.kind === "root") st.lastSub = "";
    const header = shell.closest(".settings-app")?.querySelector(".settings-app-head");
    if (header) {
      if (r.kind !== "root") header.setAttribute("data-dev-harness-inner", "true");
      else header.removeAttribute("data-dev-harness-inner");
      const nav = navigation();
      const h1 = header.querySelector(".settings-app-title h1");
      if (h1 && (window.matchMedia("(max-width: 760px)").matches || nav.internal)) h1.textContent = nav.title;
      const back = header.querySelector(".settings-back");
      if (back) { back.setAttribute("href", nav.backHref); back.setAttribute("aria-label", nav.backLabel); }
    }
    if (r.kind === "change") {
      if (st.detail.id !== r.id) { void loadDetail(r.id); return; }
      contentEl.replaceChildren(detailView(r.id));
    } else if (r.kind === "sub") {
      contentEl.replaceChildren(subView(r.sub));
    } else {
      contentEl.replaceChildren(homeView());
    }
  }

  function render() {
    if (!shell) {
      contentEl = h("div", { class: "dvh-content" });
      shell = h("section", { class: "dvh-app", "aria-label": "研发 harness" }, h("div", { class: "dvh-desktop-title" }, "研发 harness"), contentEl);
    }
    if (!st.all && !st.loading && !st.error) void loadOverview();
    paint();
    return shell;
  }

  window.addEventListener("hashchange", () => {
    if (location.hash.startsWith(ROOT) && shell?.isConnected) paint();
  });

  window.piDevHarness = { render, navigation };
  window.piRouteModules?.register("dev-harness", { render });
})();
