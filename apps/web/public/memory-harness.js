"use strict";
// Settings → Harness → 记忆（docs/requirements/memory-harness 第一步）。
// 首页三块：等你拍板、成效、规则与条目；点一条规则看逐轮记录，不通过的行可以标「判错了」。
// 数据来自 /api/memory/harness/*（服务端由轮次台账现算）。外壳、分区、指标格、行列表都复用研发 harness 的 .dvh-* 样式。
(() => {
  const ROOT = "#/settings/memoryharness";
  const PAGE = 30;
  const ATTENTION_FOLD = 5;
  const PLATFORM_BROWSER = "platform-browser";
  const RUNTIME = { pi: "Pi", codex: "Codex", "claude-code": "Claude", antigravity: "Antigravity", qodercn: "QoderCN" };
  const VIEWS = [["rules", "规则"], ["never-consumed", "从未被消费"], ["repeated", "被重提"], ["stale", "久未复核"]];
  const RESULTS = [["all", "全部"], ["fail", "不通过"], ["corrected", "打回后改正"], ["exhausted", "提醒用完"]];
  const VIEW_EMPTY = { rules: "还没有强约束规则的检查记录。", "never-consumed": "每条记忆都被送到过会话或被查到过。", repeated: "没有被重提的记忆。", stale: "没有久未复核的记忆。" };
  const RESULT_EMPTY = { all: "这条规则还没有检查记录。", fail: "没有不通过的记录。", corrected: "没有打回后改正的记录。", exhausted: "没有提醒用完的记录。" };
  // 等你拍板的排序：先是要人马上定的，再是数据提示，最后是存量待办
  const ATTENTION_ORDER = ["conflict", "scope", "false-positive", "repeat", "soft-sampling", "needs-rule", "uncertain"];
  const LEVEL = { hard: "强约束", "needs-rule": "待补规则", uncertain: "约束待定", soft: "软约束" };

  let shell = null, contentEl = null;
  const st = {
    loading: false, error: "", data: null, stale: false,
    view: "rules", attentionAll: false,
    detail: { key: "", topicId: "", ruleId: "", result: "all", rule: null, items: null, total: 0, loading: false, error: "", moreError: "", gen: 0, busy: new Set() }
  };

  const runtimeLabel = (k) => RUNTIME[k] || k;
  const TZ = "Asia/Shanghai";
  const when = (iso) => new Date(iso).toLocaleString("zh-CN", { timeZone: TZ, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  const day = (iso) => new Date(iso).toLocaleDateString("zh-CN", { timeZone: TZ, month: "numeric", day: "numeric" });
  // 比例：分母为 0 时服务端给 null，显示「—」；不到 10% 的留一位小数（0.3% 和 1.2% 要分得开）
  function pct(x) {
    if (x === undefined || x === null || !Number.isFinite(x)) return "—";
    const v = x * 100;
    if (v === 0 || v >= 10) return `${Math.round(v)}%`;
    return `${v.toFixed(1).replace(/\.0$/, "")}%`;
  }
  const sentence = (s) => { const t = String(s ?? "").trim(); return !t || /[。！？.!?）)]$/.test(t) ? t : `${t}。`; };
  const badge = (tone, label) => h("span", { class: `badge dvh-stage${tone ? ` ${tone}` : ""}` }, label);
  const topicHref = (topicId) => `#/memory/t/${encodeURIComponent(topicId)}`;
  // 规则的地址：r-<记忆编号>__<规则编号>（设置页的子路径只收字母数字、- 和 _）；模型判定的规则编号是 model:<记忆编号>，冒号写成 _
  const ruleHref = (topicId, ruleId) => `${ROOT}/r-${topicId}__${String(ruleId).replace(/^model:/, "model_")}`;

  function routeInfo() {
    const token = location.hash.startsWith(ROOT + "/") ? location.hash.slice(ROOT.length + 1) : "";
    const m = /^r-([A-Za-z0-9-]{1,80})__([A-Za-z0-9_-]{1,80})$/.exec(token);
    return m ? { kind: "rule", topicId: m[1], ruleId: m[2].replace(/^model_/, "model:"), key: token } : { kind: "root" };
  }

  function navigation() {
    const r = routeInfo();
    if (r.kind === "rule") {
      const rule = st.detail.key === r.key ? st.detail.rule : (st.data?.rules || []).find((x) => x.topicId === r.topicId && x.ruleId === r.ruleId);
      return { internal: true, title: rule?.topic || "规则详情", backHref: ROOT, backLabel: "返回记忆 harness" };
    }
    return { internal: false, title: "记忆 harness", backHref: "#/settings", backLabel: "返回设置" };
  }

  /* ------------------------------ 读数据 ------------------------------ */

  async function loadOverview() {
    if (st.loading) return;
    st.loading = true; st.error = "";
    if (!st.data) paint();
    try {
      st.data = await api("/api/memory/harness/overview");
      st.stale = false;
    } catch (e) {
      st.error = e?.message || "暂时读不到记忆 harness 的数据";
    } finally {
      st.loading = false; paint();
    }
  }

  function turnsQuery(d, offset, limit) {
    return `/api/memory/harness/rule-turns?${new URLSearchParams({ topicId: d.topicId, ruleId: d.ruleId, result: d.result, offset: String(offset), limit: String(limit) })}`;
  }

  async function loadDetail(r) {
    const gen = st.detail.gen + 1;
    st.detail = { key: r.key, topicId: r.topicId, ruleId: r.ruleId, result: "all", rule: null, items: null, total: 0, loading: true, error: "", moreError: "", gen, busy: new Set() };
    paint();
    // 先要首页那份数据：页头标题、默认筛选（有不通过就先看不通过）都从它来
    if (!st.data && !st.error) await loadOverview();
    if (gen !== st.detail.gen) return;
    const known = (st.data?.rules || []).find((x) => x.topicId === r.topicId && x.ruleId === r.ruleId);
    st.detail.result = known?.fail ? "fail" : "all";
    await loadTurns(false);
  }

  async function loadTurns(more) {
    const d = st.detail, gen = ++d.gen;
    d.loading = true; d.moreError = "";
    if (!more) { d.items = null; d.error = ""; }
    paint();
    try {
      const res = await api(turnsQuery(d, more ? d.items.length : 0, PAGE));
      if (gen !== st.detail.gen) return;
      d.rule = res.rule;
      d.total = res.total;
      d.items = more ? [...d.items, ...res.items] : res.items;
    } catch (e) {
      if (gen !== st.detail.gen) return;
      const message = e?.status === 404 ? "这条规则还没有检查记录：可能记忆已被清理，或地址不对。" : (e?.message || "暂时读不到逐轮记录");
      if (more) d.moreError = message; else d.error = message;
    } finally {
      if (gen === st.detail.gen) { d.loading = false; paint(); }
    }
  }

  // 标「判错了」/ 撤销：只记进台账，不改当轮结果。成功后就地更新这一行，再把上面四个数重读一遍。
  async function toggleMark(row) {
    const d = st.detail, id = `${row.sessionId}|${row.turn}`;
    if (d.busy.has(id)) return;
    d.busy.add(id); paint();
    const want = !row.falsePositive;
    try {
      await api("/api/memory/harness/marks", { method: "POST", body: JSON.stringify({ sessionId: row.sessionId, turnNo: row.turn, topicId: d.topicId, falsePositive: want }) });
      row.falsePositive = want;
      st.stale = true;
      try { const res = await api(turnsQuery(d, 0, 1)); if (d === st.detail) d.rule = res.rule; } catch { /* 四个数下次进来再更新 */ }
    } catch (e) {
      window.piNotice?.show({ key: "mh-mark", tone: "error", text: `${want ? "没标上" : "没撤销成"}：${e?.message || "请稍后再试"}` });
    } finally {
      d.busy.delete(id);
      if (d === st.detail) paint();
    }
  }

  /* ------------------------------ 公用小件 ------------------------------ */

  const errorState = (title, desc, retry) => h("section", { class: "error-state", role: "alert" },
    h("h3", { class: "error-state-title" }, title), h("p", { class: "error-state-desc" }, desc),
    h("div", { class: "error-state-actions" }, h("button", { type: "button", class: "btn small", onclick: retry }, "重新读取")));
  const skeleton = (n, label) => h("div", { class: "card settings-rows dvh-skeleton", role: "status", "aria-label": label },
    ...Array.from({ length: n }, () => h("div", { class: "settings-row" }, h("span", { class: "settings-row-text" }, h("i", { class: "settings-skeleton-line main" }), h("i", { class: "settings-skeleton-line sub" })))));
  const chev = () => h("span", { class: "settings-row-chev", "aria-hidden": "true" }, "›");
  function chips(label, id, options, current, pick) {
    return h("div", { class: "dvh-filters" }, h("div", { class: "dvh-filter" },
      h("span", { class: "dvh-filter-label", id }, label),
      h("div", { class: "rt-chips", role: "group", "aria-labelledby": id }, ...options.map(([v, text]) =>
        h("button", { type: "button", class: "filter-chip", "aria-pressed": String(current === v), onclick: () => { if (current !== v) pick(v); } }, text)))));
  }

  /* ------------------------------ 首页 ------------------------------ */

  const ATTENTION_BADGE = {
    conflict: () => ["bad", "有冲突"], scope: () => ["", "归属待定"], uncertain: () => ["", "约束待定"], "needs-rule": () => ["", "待补规则"],
    repeat: (a) => ["warn", `被重提 ${a.count} 次`], "false-positive": () => ["warn", "误报偏高"], "soft-sampling": () => ["", "建议"]
  };
  function attentionHref(a) {
    if (a.kind === "false-positive" && a.topicId && a.ruleId) return ruleHref(a.topicId, a.ruleId);
    if (a.topicId) return topicHref(a.topicId);
    return a.kind === "conflict" || a.kind === "scope" ? "#/memory" : "";
  }
  // 被重提的条目多说一句它现在有没有在检查：没在检查是规则缺位，在检查还被重提就可能漏检
  function attentionDetail(a) {
    const base = sentence(a.detail);
    if (a.kind !== "repeat") return base;
    const level = (st.data?.topics || []).find((t) => t.id === a.topicId)?.level;
    if (level === "hard") return `${base}强约束已在检查，可能漏检。`;
    if (level === "needs-rule") return `${base}这条现在是待补规则，没有在检查。`;
    return base;
  }
  function attentionSection() {
    const o = st.data;
    const all = o ? [...o.attention].sort((a, b) => ATTENTION_ORDER.indexOf(a.kind) - ATTENTION_ORDER.indexOf(b.kind) || (b.count || 0) - (a.count || 0)) : [];
    const shown = st.attentionAll ? all : all.slice(0, ATTENTION_FOLD);
    const missing = (o?.unavailable || []).filter((x) => x !== "记忆条目");
    return h("section", { class: "dvh-section", "aria-labelledby": "mh-attention" },
      h("div", { class: "dvh-section-head" }, h("h2", { id: "mh-attention" }, "等你拍板"), h("small", {}, all.length ? `${all.length} 项` : "")),
      !o ? skeleton(3, "正在读取等你拍板的事项…")
        : !all.length ? h("p", { class: "empty dvh-empty" }, "现在没有等你拍板的事。")
        : h("div", { class: "card settings-rows dvh-rows" }, ...shown.map((a) => {
          const [tone, label] = (ATTENTION_BADGE[a.kind] || (() => ["", "待处理"]))(a);
          const href = attentionHref(a);
          const body = h("span", { class: "settings-row-text" },
            h("span", { class: "dvh-row-title" }, h("b", {}, a.title), badge(tone, label)),
            h("p", { class: "dvh-reason" }, attentionDetail(a)));
          return href ? h("a", { class: "settings-row settings-row-link dvh-row", href }, body, chev()) : h("div", { class: "settings-row dvh-row" }, body);
        })),
      all.length > ATTENTION_FOLD ? h("div", { class: "dvh-more" },
        h("button", { type: "button", class: "btn", "aria-expanded": String(st.attentionAll), onclick: () => { st.attentionAll = !st.attentionAll; paint(); } }, st.attentionAll ? "收起" : `查看全部 ${all.length} 项`)) : null,
      missing.length ? h("p", { class: "dvh-muted mh-note" }, `暂时读不到「${missing.join("」「")}」，这里可能不全。`) : null);
  }

  function metricsSection() {
    const m = st.data?.metrics;
    const cell = (label, value, prev) => h("div", {}, h("dt", {}, label), h("dd", {}, value), h("small", {}, `前 ${m.days} 天 ${prev}`));
    return h("section", { class: "dvh-section", "aria-labelledby": "mh-metrics" },
      h("div", { class: "dvh-section-head" }, h("h2", { id: "mh-metrics" }, "成效"), h("small", {}, m ? `近 ${m.days} 天，对比前 ${m.days} 天` : "")),
      !m ? skeleton(2, "正在读取成效…") : h("dl", { class: "dvh-stats" },
        cell("注入会话", String(m.current.injectedSessions), String(m.previous.injectedSessions)),
        cell("按需送达率", pct(m.current.deliveryRate), pct(m.previous.deliveryRate)),
        cell("强约束不通过率", pct(m.current.failRate), pct(m.previous.failRate)),
        cell("打回改正率", pct(m.current.correctionRate), pct(m.previous.correctionRate))));
  }

  // 一条规则一行的说明：第一次检查多少次、不通过率、打回后的去向、判错数
  function ruleSummary(r) {
    const closed = r.corrected + r.exhausted + r.interrupted;
    const after = !closed ? (r.firstFails ? "刚打回，还在等下一轮" : "没有打回过")
      : !r.corrected && !r.exhausted ? `打回后再没检查到 ${r.interrupted} 次`
      : `打回 ${closed} 次改正 ${r.corrected} 次`;
    // 截图来源检查只在发现问题时才记一笔，没有「通过」的记录，不通过率没有意义；回填出来的打回查不到后续，单独说明、不算进改正
    if (r.topicId === PLATFORM_BROWSER) {
      const known = !r.unrecorded ? after : closed ? `有后续记录的 ${closed} 次里改正 ${r.corrected} 次` : null;
      const unknown = r.unrecorded ? `${r.unrecorded} 次是回填的，查不到后续` : null;
      return [`只在发现问题时才记检查：${r.firstFails} 次全部不通过`, known, unknown].filter(Boolean).join(" · ");
    }
    return [`第一次检查 ${r.firstChecks} 次`, `不通过 ${pct(r.failRate)}`, after, r.firstFails ? `判错 ${r.falsePositives}` : null].filter(Boolean).join(" · ");
  }
  function ruleRowsView(rules) {
    return h("div", { class: "card settings-rows dvh-rows" }, ...rules.map((r) =>
      h("a", { class: "settings-row settings-row-link dvh-row", href: ruleHref(r.topicId, r.ruleId) },
        h("span", { class: "settings-row-text" },
          h("span", { class: "dvh-row-title" }, h("b", {}, r.topic), r.active ? badge("ok", "生效中") : badge("", "已停检")),
          h("p", { class: "dvh-reason" }, ruleSummary(r))),
        chev())));
  }
  function topicBadge(t) {
    if (st.view === "repeated") return badge("warn", `被重提 ${t.repeats} 次`);
    return badge("", LEVEL[t.level] || (t.tier === "A" ? "常驻" : "按需"));
  }
  function topicRowsView(topics) {
    return h("div", { class: "card settings-rows dvh-rows" }, ...topics.map((t) =>
      h("a", { class: "settings-row settings-row-link dvh-row", href: topicHref(t.id) },
        h("span", { class: "settings-row-text" },
          h("span", { class: "dvh-row-title" }, h("b", {}, t.topic), topicBadge(t)),
          h("p", { class: "dvh-reason" }, t.statement),
          h("p", { class: "dvh-muted" }, [t.tier === "A" ? "常驻" : "按需", `送到过 ${t.injectedSessions} 个会话`, `被查到 ${t.lookups} 次`, `你最后一次提到 ${day(t.lastSaidAt)}`].join(" · "))),
        chev())));
  }
  function listSection() {
    const o = st.data;
    const isRules = st.view === "rules";
    const rows = !o ? [] : isRules ? o.rules : o.topics.filter((t) => t.flags.includes(st.view));
    return h("section", { class: "dvh-section", "aria-labelledby": "mh-all" },
      h("div", { class: "dvh-section-head" }, h("h2", { id: "mh-all" }, "规则与条目"), h("small", { "aria-live": "polite" }, o ? `${rows.length} 条${isRules ? "规则" : "记忆"}` : "")),
      chips("查看", "mh-f-view", VIEWS, st.view, (v) => { st.view = v; paint(); }),
      h("div", { class: "dvh-list" },
        !o ? skeleton(4, "正在读取规则与条目…")
          : !rows.length ? h("p", { class: "empty dvh-empty" }, VIEW_EMPTY[st.view])
          : isRules ? ruleRowsView(rows) : topicRowsView(rows)));
  }

  function homeFoot() {
    const o = st.data;
    if (!o) return null;
    const from = !o.since ? "还没有记录：有新会话跑过之后，这里才有数据。"
      : `数据从 ${day(o.since)} 开始${o.backfilledUntil ? `，${day(o.backfilledUntil)} 之前的是按会话记录回填的` : ""}。`;
    return h("p", { class: "dvh-foot" }, `${from}每周一 09:00 自动复看一次，有新的待拍板项才通知；下次 ${when(o.review.nextRunAt)}。`);
  }

  function homeView() {
    if (st.error && !st.data) return errorState("暂时读不到记忆 harness 的数据", st.error, () => void loadOverview());
    return h("div", { class: "dvh-home" }, attentionSection(), metricsSection(), listSection(), homeFoot());
  }

  /* ------------------------------ 规则详情 ------------------------------ */

  function turnBadge(row) {
    if (row.falsePositive) return badge("", "已标判错");
    if (row.o === "pass") return badge("ok", "通过");
    return badge("bad", row.action === "exhausted" ? "提醒用完" : "不通过");
  }
  function turnOutcome(row) {
    if (row.o === "pass") return row.attempt > 0 ? "打回后这一轮改正。" : "";
    if (row.action === "exhausted") return `提醒 ${row.attempt} 次后仍不通过，平台停止提醒。`;
    if (row.end === "corrected") return row.correctedTurn ? `已打回，第 ${row.correctedTurn} 轮改正。` : "已打回，后来改正。";
    if (row.end === "exhausted") return "已打回，后来提醒用完仍不通过。";
    if (row.end === "open") return "已打回，还在等下一轮。";
    if (row.end === "unrecorded") return "已打回；这是回填的记录，后来有没有改正查不到。";
    return "已打回，之后没有再检查到。";
  }
  function turnRow(row) {
    const d = st.detail, busy = d.busy.has(`${row.sessionId}|${row.turn}`);
    const text = [sentence(row.note), turnOutcome(row)].filter(Boolean).join("");
    return h("div", { class: "settings-row dvh-row" },
      h("span", { class: "settings-row-text" },
        h("span", { class: "dvh-row-title" }, h("b", { class: "mh-turn-title" }, h("span", {}, row.title || "已不在列表的会话"), h("span", {}, ` · 第 ${row.turn} 轮`)), turnBadge(row)),
        h("p", { class: "dvh-muted" }, [when(row.at), runtimeLabel(row.runtime), text].filter(Boolean).join(" · "))),
      row.o === "fail" ? h("button", { type: "button", class: "btn small mh-mark", "aria-pressed": String(row.falsePositive), disabled: busy, onclick: () => void toggleMark(row) }, row.falsePositive ? "撤销" : "判错了") : null);
  }

  function ruleStatus(rule) {
    if (rule.topicId === PLATFORM_BROWSER) return "平台自己加的检查，不对应某一条记忆。";
    if (rule.active) return rule.lastAt ? `最近一次检查 ${when(rule.lastAt)}。` : "";
    return rule.lastAt ? `${day(rule.lastAt)} 之后没有再检查。` : "现在没有在检查。";
  }
  function detailView() {
    const d = st.detail, rule = d.rule;
    if (d.error) return errorState("暂时读不到这条规则", d.error, () => void loadTurns(false));
    if (!rule) return skeleton(4, "正在读取这条规则…");
    const closed = rule.corrected + rule.exhausted + rule.interrupted;
    const hasTopic = rule.topicId !== PLATFORM_BROWSER && (!st.data || st.data.topics.some((t) => t.id === rule.topicId));
    const more = d.items && d.items.length < d.total;
    return h("div", { class: "dvh-detail" },
      h("section", { class: "card dvh-summary" },
        h("div", { class: "dvh-summary-head" }, rule.active ? badge("ok", "生效中") : badge("", "已停检"), h("span", { class: "badge" }, rule.by === "code" ? "代码规则" : "模型判定")),
        h("p", { class: "dvh-summary-reason" }, `${sentence(rule.title)}${ruleStatus(rule)}`),
        hasTopic ? h("a", { class: "btn dvh-open", href: topicHref(rule.topicId) }, "打开这条记忆") : null),
      h("dl", { class: "dvh-stats" },
        h("div", {}, h("dt", {}, "第一次检查"), h("dd", {}, `${rule.firstChecks} 次`), h("small", {}, `不通过 ${rule.firstFails} 次（${pct(rule.failRate)}）`)),
        h("div", {}, h("dt", {}, "打回后改正"), h("dd", {}, `${rule.corrected} 次`), h("small", {}, closed ? `改正率 ${pct(rule.correctionRate)}` : rule.unrecorded ? "回填的记录查不到后续" : "没有打回过")),
        h("div", {}, h("dt", {}, "提醒用完仍不通过"), h("dd", {}, `${rule.exhausted} 次`), h("small", {}, rule.unrecorded ? `被打断 ${rule.interrupted} 次 · 查不到后续 ${rule.unrecorded} 次` : `被打断 ${rule.interrupted} 次`)),
        h("div", {}, h("dt", {}, "被你标判错"), h("dd", {}, `${rule.falsePositives} 次`), h("small", {}, `最近 20 次不通过里 ${rule.recentFalsePositives} 次`))),
      h("section", { class: "dvh-section", "aria-labelledby": "mh-turns" },
        h("div", { class: "dvh-section-head" }, h("h2", { id: "mh-turns" }, "逐轮记录"), h("small", { "aria-live": "polite" }, d.items ? `${d.total} 轮，新的在前` : "")),
        chips("结果", "mh-f-result", RESULTS, d.result, (v) => { d.result = v; void loadTurns(false); }),
        !d.items ? skeleton(4, "正在读取逐轮记录…")
          : !d.items.length ? h("p", { class: "empty dvh-empty" }, RESULT_EMPTY[d.result])
          : h("div", { class: "card settings-rows dvh-rows" }, ...d.items.map(turnRow)),
        more || d.moreError ? h("div", { class: "dvh-more" },
          d.moreError ? h("small", { class: "dvh-more-error", role: "alert" }, d.moreError) : null,
          h("button", { type: "button", class: "btn", disabled: d.loading, onclick: () => void loadTurns(true) }, d.loading ? "正在读取…" : `再看 ${Math.min(PAGE, d.total - d.items.length)} 轮`)) : null),
      h("p", { class: "dvh-foot" }, "「判错了」只记进台账、计入这条规则的误报，不改变当轮结果。最近 20 次不通过里有 3 次判错，会进首页「等你拍板」。"));
  }

  /* ------------------------------ 外壳 ------------------------------ */

  function paint() {
    if (!shell || !contentEl) return;
    const r = routeInfo();
    shell.querySelector(".dvh-desktop-title").hidden = r.kind !== "root";
    const header = shell.closest(".settings-app")?.querySelector(".settings-app-head");
    if (header) {
      if (r.kind === "rule") header.setAttribute("data-memory-harness-inner", "true");
      else header.removeAttribute("data-memory-harness-inner");
      const nav = navigation();
      const h1 = header.querySelector(".settings-app-title h1");
      if (h1 && (window.matchMedia("(max-width: 760px)").matches || nav.internal)) h1.textContent = nav.title;
      const back = header.querySelector(".settings-back");
      if (back) { back.setAttribute("href", nav.backHref); back.setAttribute("aria-label", nav.backLabel); }
    }
    if (r.kind === "rule") {
      if (st.detail.key !== r.key) { void loadDetail(r); return; }
      contentEl.replaceChildren(detailView());
    } else {
      contentEl.replaceChildren(homeView());
    }
    window.piSegSync?.();
  }

  function render() {
    if (!shell) {
      contentEl = h("div", { class: "dvh-content" });
      shell = h("section", { class: "dvh-app mh-app", "aria-label": "记忆 harness" }, h("div", { class: "dvh-desktop-title" }, "记忆 harness"), contentEl);
    }
    ensureOverview();
    paint();
    return shell;
  }
  // 首页第一次打开要读；标过「判错了」之后回首页，数字也要重读
  function ensureOverview() {
    if (routeInfo().kind === "root" && !st.loading && ((!st.data && !st.error) || st.stale)) void loadOverview();
  }

  window.addEventListener("hashchange", () => {
    if (!location.hash.startsWith(ROOT) || !shell?.isConnected) return;
    ensureOverview();
    paint();
  });

  window.piMemoryHarness = { render, navigation };
  window.piRouteModules?.register("memory-harness", { render });
})();
