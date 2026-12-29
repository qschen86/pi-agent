"use strict";
/**
 * Heji A2UI P1 lazy-loaded native DOM renderer (C1 + 3A collapsed old cards).
 *
 * Loaded on demand only when a session transcript renders an `a2ui` block.
 * Supports:
 * - `urn:heji:a2ui:basic-safe:1` (11 native accessible components, no HTML/script/URL execution)
 * - `urn:heji:a2ui:basic-safe:2` (read-only integer expressions on Text.text)
 * - `urn:heji:a2ui:basic-safe:3` (linked charts and tables)
 * - `urn:heji:a2ui:compound:1` (P0 compound interest calculator with local instant recalculation)
 * - 3A timeline collapsing: older appearances collapse into a single jump-to-latest row
 * - deleteSurface terminal state: collapses to closed card & clears local draft
 * - Draft persistence with dirtyPaths conflict merge + 409 SURFACE_STALE in-place refresh
 */
(() => {
  const _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
  const BASIC_SAFE_CATALOG = "urn:heji:a2ui:basic-safe:1";
  const CALC_CATALOG = "urn:heji:a2ui:basic-safe:2";
  const DATA_CATALOG = "urn:heji:a2ui:basic-safe:3";
  const COMPOUND_CATALOG = "urn:heji:a2ui:compound:1";
  const SUPPORTED_CATALOGS = new Set([BASIC_SAFE_CATALOG, COMPOUND_CATALOG, CALC_CATALOG, DATA_CATALOG]);
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

  // Registry of mounted hosts per `${sessionId}\0${surfaceId}` for 3A collapsing & live sync.
  const surfaceHosts = new Map();
  const surfaceCache = new Map();
  let uidSeq = 0;
  const nextUid = (prefix) => `${prefix}-${++uidSeq}`;

  function regKey(sid, surfaceId) {
    return `${sid}\0${surfaceId}`;
  }

  function draftStorageKey(sid, surfaceId) {
    return `heji:a2ui:draft:v2:${sid}:${surfaceId}`;
  }

  function legacyCompoundKey(sid, surfaceId, source) {
    return `heji:a2ui:v1:${sid}:${surfaceId}:${source}`;
  }

  function parsePointer(pointer) {
    if (typeof pointer !== "string" || !pointer.startsWith("/")) return null;
    if (pointer === "/") return [];
    const parts = pointer.slice(1).split("/").map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
    if (parts.some((p) => !p || FORBIDDEN_KEYS.has(p))) return null;
    return parts;
  }

  function getPointer(obj, pointer) {
    const parts = parsePointer(pointer);
    if (!parts) return undefined;
    let cur = obj;
    for (const seg of parts) {
      if (Array.isArray(cur)) {
        const idx = /^\d+$/.test(seg) ? Number(seg) : -1;
        if (idx < 0 || idx >= cur.length) return undefined;
        cur = cur[idx];
      } else if (cur && typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, seg)) {
        cur = cur[seg];
      } else {
        return undefined;
      }
    }
    return cur;
  }

  function setPointer(obj, pointer, value) {
    const parts = parsePointer(pointer);
    if (!parts || parts.length === 0) return;
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      if (!cur[seg] || typeof cur[seg] !== "object") cur[seg] = {};
      cur = cur[seg];
    }
    cur[parts[parts.length - 1]] = value;
  }

  function bindingPath(spec) {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) return null;
    if (typeof spec["@path"] === "string") return spec["@path"];
    if (typeof spec.path === "string") return spec.path;
    return null;
  }

  function resolveBoundText(spec, dataModel) {
    if (typeof spec === "string") return spec;
    const p = bindingPath(spec);
    if (!p) return "";
    const val = getPointer(dataModel, p);
    if (val === undefined || val === null) return "";
    return Array.isArray(val) ? val.join(", ") : String(val);
  }

  function cloneJson(v) {
    try { return structuredClone(v ?? {}); } catch { return {}; }
  }

  function loadDraft(sid, surfaceId) {
    try {
      const raw = localStorage.getItem(draftStorageKey(sid, surfaceId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || !parsed.values || typeof parsed.values !== "object") return null;
      const dirtyPaths = Array.isArray(parsed.dirtyPaths) ? parsed.dirtyPaths.filter((p) => typeof p === "string") : [];
      return { baseRevision: Number(parsed.baseRevision) || 0, values: parsed.values, dirtyPaths };
    } catch { return null; }
  }

  function saveDraft(sid, surfaceId, baseRevision, values, dirtySet) {
    try {
      localStorage.setItem(draftStorageKey(sid, surfaceId), JSON.stringify({
        baseRevision,
        values,
        dirtyPaths: [...dirtySet],
      }));
    } catch { /* storage unavailable */ }
  }

  function clearDraft(sid, surfaceId, source) {
    try { localStorage.removeItem(draftStorageKey(sid, surfaceId)); } catch {}
    if (source) {
      try { localStorage.removeItem(legacyCompoundKey(sid, surfaceId, source)); } catch {}
    }
  }

  function pathTouchedByServer(path, changedPaths) {
    if (!Array.isArray(changedPaths) || changedPaths.length === 0) return false;
    for (const cp of changedPaths) {
      if (cp === "/" || cp === path || path.startsWith(cp + "/") || cp.startsWith(path + "/")) return true;
    }
    return false;
  }

  /**
   * Merge local dirty draft paths with the latest authoritative server snapshot.
   * Server-modified paths override local draft (recording a lightweight notice);
   * untouched paths keep user edits.
   */
  function mergeDraftWithServer(sid, surface) {
    const working = cloneJson(surface.dataModel || {});
    const draft = loadDraft(sid, surface.surfaceId);
    const dirtySet = new Set();
    let overriddenByServer = false;
    if (!draft) return { working, dirtySet, overriddenByServer };

    const isNewerServer = surface.revision > draft.baseRevision;
    for (const path of draft.dirtyPaths) {
      const draftVal = getPointer(draft.values, path);
      if (draftVal === undefined) continue;
      const serverVal = getPointer(working, path);
      const table = surface.components?.find(c => c.component === "Table" && bindingPath(c.value) === path);
      if ((table && !table.rows.some(row => row.key === draftVal)) ||
          (isNewerServer && pathTouchedByServer(path, surface.lastChangedPaths))) {
        if (JSON.stringify(draftVal) !== JSON.stringify(serverVal)) overriddenByServer = true;
      } else {
        setPointer(working, path, draftVal);
        dirtySet.add(path);
      }
    }
    if (dirtySet.size > 0) saveDraft(sid, surface.surfaceId, surface.revision, working, dirtySet);
    else clearDraft(sid, surface.surfaceId);
    return { working, dirtySet, overriddenByServer };
  }

  function getConnectedHosts(sid, surfaceId) {
    const key = regKey(sid, surfaceId);
    const set = surfaceHosts.get(key);
    if (!set) return [];
    const alive = [];
    for (const host of set) {
      if (host.isConnected) alive.push(host);
      else set.delete(host);
    }
    alive.sort((a, b) => {
      if (a === b) return 0;
      const pos = a.compareDocumentPosition(b);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    return alive;
  }

  function surfaceTitleOf(surface) {
    if (surface?.title) return surface.title;
    if (surface?.catalogId === COMPOUND_CATALOG) return _t("复利计算");
    return surface?.surfaceId || _t("交互卡片");
  }

  function renderCollapsedOld(host, surface, latestHost) {
    host.dataset.a2uiState = "collapsed";
    host.className = "card a2ui-card a2ui-card-collapsed";
    const title = surfaceTitleOf(surface);
    const revText = surface?.status === "deleted"
      ? _t("此交互卡片已关闭")
      : _t("已更新至 v{v}", { v: surface?.revision ?? 1 });
    const jumpBtn = h("button", {
      type: "button",
      class: "btn small ghost a2ui-jump-btn",
      onclick: () => {
        if (!latestHost || !latestHost.isConnected) return;
        latestHost.scrollIntoView({ behavior: "smooth", block: "center" });
        latestHost.classList.add("a2ui-highlight");
        const focusTarget = latestHost.querySelector("[data-a2ui-focus-target]") || latestHost;
        if (typeof focusTarget.focus === "function") focusTarget.focus({ preventScroll: true });
        setTimeout(() => latestHost.classList.remove("a2ui-highlight"), 1400);
      },
    }, _t("查看最新"));
    host.replaceChildren(
      h("div", { class: "a2ui-compact-row" },
        h("div", { class: "a2ui-compact-main" },
          h("span", { class: "a2ui-title-single" }, title),
          h("span", { class: "a2ui-compact-meta" }, revText)
        ),
        jumpBtn
      )
    );
  }

  function renderDeletedCard(host, sid, surface, source) {
    clearDraft(sid, surface.surfaceId, source);
    host.dataset.a2uiState = "deleted";
    host.className = "card a2ui-card a2ui-card-closed";
    host.setAttribute("tabindex", "-1");
    host.dataset.a2uiFocusTarget = "1";
    const title = surfaceTitleOf(surface);
    const reason = surface.deletedReason || _t("此交互卡片已关闭");
    host.replaceChildren(
      h("div", { class: "a2ui-compact-row" },
        h("div", { class: "a2ui-compact-main" },
          h("span", { class: "a2ui-title-single" }, title),
          h("span", { class: "a2ui-compact-meta" }, reason)
        ),
        h("span", { class: "badge" }, _t("已结束"))
      )
    );
  }

  function renderUnsupportedCard(host, surface) {
    host.dataset.a2uiState = "unsupported";
    host.className = "card a2ui-card a2ui-card-closed";
    host.replaceChildren(
      h("div", { class: "a2ui-compact-row" },
        h("div", { class: "a2ui-compact-main" },
          h("span", { class: "a2ui-title-single" }, surfaceTitleOf(surface)),
          h("span", { class: "a2ui-compact-meta", role: "status" }, _t("当前页面版本不支持此卡片，刷新后查看"))
        )
      )
    );
  }

  function currentExpectedRevision() {
    return window.ui?.rt?.view?.session?.bindingRevision;
  }

  /* ------------------------------------------------------------------------ */
  /* Compound Catalog (`urn:heji:a2ui:compound:1`) Renderer                   */
  /* ------------------------------------------------------------------------ */

  function renderCompoundSurface(host, sid, surface, source, extraNotice) {
    host.dataset.a2uiState = "active";
    host.dataset.a2uiRevision = String(surface.revision || 1);
    host.className = "card a2ui-card";
    host.setAttribute("aria-label", _t("复利计算"));

    const merged = mergeDraftWithServer(sid, {
      ...surface,
      dataModel: surface.dataModel || surface.values || { principal: 1000, rate: 5, years: 10 },
    });
    let values = merged.working;
    // Migrate legacy P0 localStorage value if no v2 draft existed yet
    if (merged.dirtySet.size === 0 && source) {
      try {
        const legacy = JSON.parse(localStorage.getItem(legacyCompoundKey(sid, surface.surfaceId, source)));
        if (legacy && Object.keys(legacy).sort().join(",") === "principal,rate,years" && Object.values(legacy).every((v) => typeof v === "number" && Number.isFinite(v))) {
          values = legacy;
        }
      } catch {}
    }

    const headingId = nextUid("a2ui-title");
    const output = h("output", { class: "a2ui-compound-output" });
    const status = h("div", { class: "a2ui-status", role: "status", "aria-live": "polite" });
    if (extraNotice) status.textContent = extraNotice;
    else if (merged.overriddenByServer) status.textContent = _t("内容已按助手最新建议更新");

    const fields = {};
    const valid = () => Object.values(fields).every((input) => input.checkValidity());
    const recalc = (editedKey) => {
      if (!valid()) { output.textContent = "—"; return; }
      const v = Object.fromEntries(Object.entries(fields).map(([k, input]) => [k, Number(input.value)]));
      output.textContent = _t("到期金额：{amount}", { amount: (v.principal * Math.pow(1 + v.rate / 100, v.years)).toFixed(2) });
      if (editedKey) {
        merged.dirtySet.add(`/${editedKey}`);
        saveDraft(sid, surface.surfaceId, surface.revision || 1, v, merged.dirtySet);
      }
      if (source) {
        try { localStorage.setItem(legacyCompoundKey(sid, surface.surfaceId, source), JSON.stringify(v)); } catch {}
      }
    };

    const header = h("div", { class: "a2ui-head" },
      h("strong", { id: headingId, class: "a2ui-title-single", tabindex: "-1", "data-a2ui-focus-target": "1" }, surfaceTitleOf(surface)),
      h("div", { class: "a2ui-head-badges" },
        surface.revision ? h("span", { class: "badge" }, `v${surface.revision}`) : null,
        surface.archived ? h("span", { class: "badge" }, _t("已归档")) : null
      )
    );

    const form = h("form", { class: "a2ui-form", "aria-labelledby": headingId }, header);
    for (const [name, label, max, step] of [
      ["principal", _t("本金"), 1e12, "any"],
      ["rate", _t("年收益率（%）"), 100, "any"],
      ["years", _t("年数"), 100, "1"],
    ]) {
      const inputId = nextUid(`a2ui-${name}`);
      const input = h("input", {
        id: inputId,
        name,
        type: "number",
        required: true,
        min: "0",
        max: String(max),
        step,
        inputmode: "decimal",
        value: String(values[name] ?? ""),
        disabled: !!surface.archived,
        oninput: () => recalc(name),
      });
      fields[name] = input;
      form.append(h("label", { class: "field a2ui-field", for: inputId },
        h("span", { class: "field-label a2ui-label-single" }, label),
        input
      ));
    }

    const button = h("button", { type: "submit", class: "btn primary", disabled: !!surface.archived }, surface.archived ? _t("已归档") : _t("提交给 Agent"));
    let requestKey = null;
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (!form.reportValidity()) return;
      const submitValues = Object.fromEntries(Object.entries(fields).map(([k, input]) => [k, Number(input.value)]));
      button.disabled = true;
      try {
        requestKey ||= typeof window.rtKey === "function" ? window.rtKey() : `a2ui-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const payload = {
          idempotencyKey: requestKey,
          expectedRevision: currentExpectedRevision(),
          a2ui: {
            surfaceId: surface.surfaceId,
            ...(surface.revision ? { surfaceVersion: surface.revision } : {}),
            action: "submitCompound",
            values: submitValues,
          },
        };
        const accepted = await window.api(`/api/runtime-sessions/${encodeURIComponent(sid)}/turns`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        clearDraft(sid, surface.surfaceId, source);
        status.textContent = accepted.queued || accepted.deploymentQueued ? _t("已排队") : _t("已提交");
        requestKey = null;
      } catch (err) {
        if (err && (err.status === 409 || err.code === "SURFACE_STALE")) {
          const latest = err.details?.surface || await fetchSurface(sid, surface.surfaceId).catch(() => null);
          if (latest) {
            surfaceCache.set(regKey(sid, surface.surfaceId), latest);
            reconcileSurface(sid, surface.surfaceId, latest, _t("内容已更新，请核对后再提交"));
            return;
          }
        }
        if (err && (err.status === 410 || err.code === "SURFACE_DELETED")) {
          const latest = err.details?.surface || { ...surface, status: "deleted" };
          surfaceCache.set(regKey(sid, surface.surfaceId), latest);
          reconcileSurface(sid, surface.surfaceId, latest);
          return;
        }
        status.textContent = err?.message || _t("提交失败");
        button.disabled = false;
      }
    });

    form.append(output, h("p", { class: "a2ui-note" }, _t("调整参数仅在本机重算；提交后 Agent 才会收到这三个参数。")), button, status);
    host.replaceChildren(form);
    recalc();
  }

  /* ------------------------------------------------------------------------ */
  /* Basic Safe Catalog (`urn:heji:a2ui:basic-safe:1`) Native 11 Components   */
  /* ------------------------------------------------------------------------ */

  // Only evaluate the host-validated tree. Never coerce strings, blanks or an
  // invalid intermediate result into a number, even when the final result fits.
  const integerFormat = new Intl.NumberFormat("zh-CN");
  function validInteger(node, value) {
    if (node.component === "Table") return node.rows.some(row => row.key === value);
    if (!Number.isSafeInteger(value) || value < node.min || value > node.max) return false;
    return (BigInt(value) - BigInt(node.min ?? 0)) % BigInt(node.step ?? 1) === 0n;
  }

  function calculate(spec, fields, working) {
    if (Number.isSafeInteger(spec)) return spec;
    const path = bindingPath(spec);
    if (path) {
      const field = fields.get(path);
      const n = getPointer(working, path);
      return field && validInteger(field, n) ? n : null;
    }
    const { op, args } = spec["@calc"];
    let result = calculate(args[0], fields, working);
    for (let i = 1; i < args.length; i++) {
      if (result === null) return null;
      const n = calculate(args[i], fields, working);
      if (n === null) return null;
      if (op === "add") result += n;
      else if (op === "sub") result -= n;
      else if (op === "mul") result *= n;
      else return null;
      if (!Number.isSafeInteger(result)) return null;
    }
    return result;
  }

  const formatData = value => value === null ? "—" : typeof value === "string" ? value : integerFormat.format(value);

  // Geometry is entirely local. Model strings only enter text nodes and accessible labels.
  function svgNode(tag, attrs) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
    return el;
  }

  function renderChart(node, read, refreshers) {
    const pie = node.variant === "pie", line = node.variant === "line";
    const points = node.points;
    const title = h("figcaption", { class: "a2ui-label-single" }, node.label);
    const summary = h("strong", { class: "a2ui-reading", role: "status" });
    const svg = svgNode("svg", { viewBox: pie ? "0 0 120 120" : "0 0 300 120", "aria-hidden": true });
    const baseline = svgNode("line", { x1: 0, x2: 300, stroke: "var(--border)" });
    const curve = svgNode("polyline", { fill: "none", stroke: "var(--accent)", "stroke-width": 2 });
    if (!pie) svg.append(baseline);
    if (line) svg.append(curve);
    const colors = ["--accent", "--cal-agent", "--ai-orange", "--ai-pink", "--cal-google", "--warn"];
    let selected = 0, readings = [], notice = "";
    const marks = [], keys = [];
    function inspect(i) {
      selected = i;
      for (const [j, key] of keys.entries()) {
        key.setAttribute("aria-pressed", String(j === i));
        marks[j].setAttribute("opacity", j === i ? "1" : ".62");
      }
      summary.textContent = notice || readings[i];
    }
    points.forEach((point, i) => {
      const color = pie ? colors[i] : "--accent";
      const mark = svgNode(pie ? "path" : line ? "circle" : "rect", { fill: "var(" + color + ")" });
      const key = h("button", { type: "button", class: "a2ui-key", onclick: () => inspect(i) }, point.label);
      if (pie) key.style.setProperty("--slice", "var(" + color + ")");
      marks.push(mark);
      keys.push(key);
      svg.append(mark);
      // Full-height hit columns also make tiny and zero values selectable.
      const hit = pie ? mark : svgNode("rect", { x: 300 * i / points.length, width: 300 / points.length, height: 120, fill: "transparent" });
      if (!pie) svg.append(hit);
      hit.addEventListener("click", () => inspect(i));
      hit.addEventListener("pointerenter", e => { if (e.pointerType === "mouse") inspect(i); });
    });
    refreshers.push(() => {
      const values = points.map(p => read(p.value));
      const sum = values.reduce((a, b) => a + b, 0);
      const invalid = values.includes(null);
      notice = invalid ? _t("请检查输入值") : pie && values.some(v => v < 0) ? _t("饼图不支持负数") :
        pie && !sum ? _t("合计为零，无占比") : "";
      svg.style.display = notice ? "none" : "";
      const high = Math.max(0, ...values), low = Math.min(0, ...values);
      const y = v => 110 - (v - low) * 100 / (high - low || 1);
      const step = 300 / points.length;
      const x = i => (i + .5) * step;
      baseline.setAttribute("y1", y(0));
      baseline.setAttribute("y2", y(0));
      if (line) curve.setAttribute("points", values.map((v, i) => x(i) + "," + y(v)).join(" "));
      let angle = -Math.PI / 2;
      const edge = a => (60 + 56 * Math.cos(a)) + " " + (60 + 56 * Math.sin(a));
      readings = values.map((v, i) => {
        const mark = marks[i];
        let label = points[i].label + " · " + formatData(v);
        if (pie && !notice) {
          const share = v / sum, end = angle + 2 * Math.PI * share;
          label += " (" + (100 * share).toFixed(1) + "%)";
          const arc = share === 1 ? "M60 4 A56 56 0 1 1 60 116 A56 56 0 1 1 60 4Z" :
            "M60 60 L" + edge(angle) + " A56 56 0 " + (share > .5 ? 1 : 0) + " 1 " + edge(end) + "Z";
          mark.setAttribute("d", v ? arc : "");
          angle = end;
        } else if (line) {
          mark.setAttribute("cx", x(i));
          mark.setAttribute("cy", y(v));
          mark.setAttribute("r", 4);
        } else if (!pie) {
          const width = Math.min(48, step * .58);
          mark.setAttribute("x", x(i) - width / 2);
          mark.setAttribute("width", width);
          mark.setAttribute("y", Math.min(y(v), y(0)));
          mark.setAttribute("height", Math.abs(y(v) - y(0)));
        }
        keys[i].setAttribute("aria-label", label);
        return label;
      });
      inspect(selected);
    });
    return h("figure", { class: "a2ui-chart", "data-kind": node.variant }, title, summary, svg,
      h("div", { class: "a2ui-keys" }, keys));
  }

  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  function renderTable(node, read, refreshers, working, updateField, disabled) {
    const path = bindingPath(node.value), group = nextUid("a2ui-row");
    const captionId = nextUid("a2ui-table");
    const caption = h("caption", { id: captionId, class: "sr-only" }, node.label);
    const body = h("tbody");
    const empty = h("span", { class: "a2ui-helper", role: "status" });
    const filter = h("input", { type: "search", "aria-label": _t("筛选表格"), placeholder: _t("筛选表格"), oninput: applyFilter });
    let sort = -1, direction = 1;
    const headers = node.columns.map((label, i) => {
      const button = h("button", { type: "button", "aria-description": _t("可排序"), onclick: () => {
        direction = sort === i ? -direction : 1;
        sort = i;
        headers.forEach(th => th.removeAttribute("aria-sort"));
        headers[i].setAttribute("aria-sort", direction === 1 ? "ascending" : "descending");
        order();
      } }, label, h("span", { "aria-hidden": "true" }));
      return h("th", { scope: "col" }, button);
    });
    const rows = node.rows.map(row => {
      const cells = row.cells.map(() => document.createTextNode(""));
      const tr = h("tr", {}, cells.map((cell, i) =>
        i ? h("td", {}, cell) : h("th", { scope: "row" }, cell)));
      if (path) {
        const radio = h("input", { type: "radio", name: group, disabled,
          checked: getPointer(working, path) === row.key, value: String(row.key),
          onchange: () => { if (radio.checked) updateField(path, row.key); } });
        tr.cells[0].append(h("label", { class: "a2ui-check-label" }, radio, cells[0]));
        tr.addEventListener("click", e => { if (!e.target.closest("label,input")) radio.click(); });
      }
      body.append(tr);
      return { row, tr, cells, values: [] };
    });
    function order() {
      if (sort < 0) return;
      rows.sort((a, b) => {
        const x = a.values[sort], y = b.values[sort];
        if (x === null || y === null) return Number(x === null) - Number(y === null);
        return direction * (typeof x === "number" ? x - y : collator.compare(x, y));
      });
      rows.forEach(({ tr }, i) => {
        const before = body.children[i];
        if (before === tr) return;
        if (body.moveBefore) body.moveBefore(tr, before);
        else body.insertBefore(tr, before);
      });
    }
    function applyFilter() {
      const term = filter.value.trim().toLowerCase();
      let shown = 0;
      for (const { tr, cells, values } of rows) {
        tr.hidden = !!term && !cells.some((cell, i) =>
          cell.data.toLowerCase().includes(term) || (typeof values[i] === "number" && String(values[i]).includes(term)));
        if (!tr.hidden) shown++;
      }
      empty.textContent = shown ? "" : _t("没有匹配内容");
    }
    refreshers.push(() => {
      for (const item of rows) {
        item.values = item.row.cells.map((spec, i) => {
          const value = typeof spec === "string" ? spec : read(spec);
          const text = formatData(value);
          if (item.cells[i].data !== text) item.cells[i].data = text;
          return value;
        });
      }
      order();
      applyFilter();
    });
    const table = h("table", { class: "a2ui-table" }, caption, h("thead", {}, h("tr", {}, headers)), body);
    return h("div", { class: "a2ui-field" }, h("span", { class: "a2ui-label-single" }, node.label), filter,
      h("div", { class: "a2ui-scroll", role: "region", tabindex: "0", "aria-labelledby": captionId }, table), empty);
  }

  function renderBasicSafeSurface(host, sid, surface, extraNotice) {
    host.dataset.a2uiState = "active";
    host.dataset.a2uiRevision = String(surface.revision || 1);
    host.className = "card a2ui-card";
    host.setAttribute("aria-label", surfaceTitleOf(surface));

    const merged = mergeDraftWithServer(sid, surface);
    const working = merged.working;
    const dirtySet = merged.dirtySet;
    const disabled = !!surface.archived;

    const byId = new Map();
    for (const comp of surface.components || []) byId.set(comp.id, comp);

    const localCalc = surface.catalogId === CALC_CATALOG || surface.catalogId === DATA_CATALOG;
    const fields = new Map();
    const invalidResults = new Set();
    const boundTextUpdaters = [];
    const refreshBoundTexts = () => {
      for (const fn of boundTextUpdaters) fn();
    };
    let editVersion = 0;
    const updateField = (path, val) => {
      if (localCalc && status.firstChild) status.textContent = "";
      if (localCalc) editVersion++;
      setPointer(working, path, val);
      dirtySet.add(path);
      refreshBoundTexts();
      saveDraft(sid, surface.surfaceId, surface.revision, working, dirtySet);
    };

    const headingId = nextUid("a2ui-title");
    const status = h("div", { class: "a2ui-status", role: "status", "aria-live": "polite" });
    if (extraNotice) status.textContent = extraNotice;
    else if (merged.overriddenByServer) status.textContent = _t("内容已按助手最新建议更新");

    const submitButtons = [];
    let pendingAction = null;
    let inFlight = false;
    const requestsByAction = new Map();

    const form = h("form", { class: "a2ui-form", "aria-labelledby": headingId });

    const rootComp = byId.get("root");
    const cardTitle = surfaceTitleOf(surface);
    const cardSubtitle = rootComp?.component === "Card" && rootComp.subtitle !== undefined
      ? resolveBoundText(rootComp.subtitle, working)
      : "";

    const header = h("div", { class: "a2ui-head" },
      h("div", { class: "a2ui-head-titles" },
        h("strong", { id: headingId, class: "a2ui-title-single", tabindex: "-1", "data-a2ui-focus-target": "1" }, cardTitle),
        cardSubtitle ? h("span", { class: "a2ui-subtitle-single" }, cardSubtitle) : null
      ),
      h("div", { class: "a2ui-head-badges" },
        h("span", { class: "badge" }, `v${surface.revision}`),
        surface.archived ? h("span", { class: "badge" }, _t("已归档")) : null
      )
    );
    form.append(header);

    const executeAction = async (actionDef) => {
      if (disabled || inFlight) return;
      if (!form.reportValidity()) {
        const firstInvalid = form.querySelector(":invalid");
        if (firstInvalid && typeof firstInvalid.focus === "function") firstInvalid.focus();
        return;
      }
      if (localCalc) {
        for (const [path, node] of fields) {
          if (validInteger(node, getPointer(working, path))) continue;
          const control = form.elements.namedItem(node.id);
          status.textContent = _t("请填写有效的整数：{label}", { label: resolveBoundText(node.label, working) });
          control?.focus();
          return;
        }
        if (invalidResults.size) {
          status.textContent = _t("计算结果超出范围，请调小输入值");
          return;
        }
      }
      // Custom required check for checkbox-group ChoicePicker(multiple)
      const requiredGroups = form.querySelectorAll("[data-a2ui-required-group]");
      for (const grp of requiredGroups) {
        const checked = grp.querySelectorAll('input[type="checkbox"]:checked').length;
        if (checked === 0) {
          status.textContent = _t("请至少选择一项：{label}", { label: grp.dataset.a2uiRequiredGroup || "" });
          const first = grp.querySelector("input");
          if (first) first.focus();
          return;
        }
      }

      const values = {};
      for (const [k, spec] of Object.entries(actionDef.context || {})) {
        const p = bindingPath(spec);
        values[k] = p ? getPointer(working, p) : spec;
      }

      // A v2 calculator remains editable while its previous budget is being sent.
      const submittedVersion = editVersion;
      inFlight = true;
      for (const btn of submitButtons) btn.disabled = true;
      status.textContent = "";
      try {
        // Reuse the key only for a retry of the same declared parameters.
        const signature = localCalc ? JSON.stringify(values) : null;
        let request = requestsByAction.get(actionDef.name);
        if (!request || request.signature !== signature) {
          const key = typeof window.rtKey === "function" ? window.rtKey() : `a2ui-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
          request = { key, signature };
          requestsByAction.set(actionDef.name, request);
        }
        const accepted = await window.api(`/api/runtime-sessions/${encodeURIComponent(sid)}/turns`, {
          method: "POST",
          body: JSON.stringify({
            idempotencyKey: request.key,
            expectedRevision: currentExpectedRevision(),
            a2ui: {
              surfaceId: surface.surfaceId,
              surfaceVersion: surface.revision,
              action: actionDef.name,
              values,
            },
          }),
        });
        requestsByAction.delete(actionDef.name);
        if (localCalc && (!form.isConnected || editVersion !== submittedVersion)) return;
        clearDraft(sid, surface.surfaceId);
        if (localCalc) dirtySet.clear();
        status.textContent = accepted.queued || accepted.deploymentQueued ? _t("已排队") : _t("已提交");
      } catch (err) {
        if (localCalc && !form.isConnected) return;
        if (err && (err.status === 409 || err.code === "SURFACE_STALE")) {
          const latest = err.details?.surface || await fetchSurface(sid, surface.surfaceId).catch(() => null);
          if (localCalc && !form.isConnected) return;
          if (latest) {
            surfaceCache.set(regKey(sid, surface.surfaceId), latest);
            reconcileSurface(sid, surface.surfaceId, latest, _t("内容已更新，请核对后再提交"));
            return;
          }
        }
        if (err && (err.status === 410 || err.code === "SURFACE_DELETED")) {
          const latest = err.details?.surface || { ...surface, status: "deleted" };
          surfaceCache.set(regKey(sid, surface.surfaceId), latest);
          reconcileSurface(sid, surface.surfaceId, latest);
          return;
        }
        status.textContent = err?.message || _t("提交失败");
      } finally {
        inFlight = false;
        if (!disabled) for (const btn of submitButtons) btn.disabled = false;
      }
    };

    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      // A calculator only sends data on explicit button activation.
      if (localCalc) return;
      if (pendingAction) {
        const act = pendingAction;
        pendingAction = null;
        void executeAction(act);
      } else if (firstButtonAction) {
        void executeAction(firstButtonAction);
      }
    });

    let firstButtonAction = null;
    const seenRender = new Set();

    function bindTextNode(el, spec) {
      if (localCalc && spec?.["@calc"]) {
        const output = document.createTextNode("");
        el.append(output);
        const recalculate = () => {
          const value = calculate(spec, fields, working);
          if (value === null) invalidResults.add(el);
          else invalidResults.delete(el);
          const text = value === null ? "—" : integerFormat.format(value);
          if (output.data !== text) output.data = text;
        };
        boundTextUpdaters.push(recalculate);
        return el;
      }
      const render = () => { el.textContent = resolveBoundText(spec, working); };
      render();
      if (bindingPath(spec)) boundTextUpdaters.push(render);
      return el;
    }

    function renderNode(id, isRoot = false) {
      if (seenRender.has(id)) return null;
      const node = byId.get(id);
      if (!node) return null;
      seenRender.add(id);

      const gapClass = node.gap === "sm" ? "a2ui-gap-sm" : node.gap === "lg" ? "a2ui-gap-lg" : "a2ui-gap-md";
      const alignClass = node.align ? `a2ui-align-${node.align}` : "";

      switch (node.component) {
        case "Column": {
          const kids = (node.children || []).map((cid) => renderNode(cid, false)).filter(Boolean);
          return h("div", { class: `a2ui-col ${gapClass} ${alignClass}`.trim() }, ...kids);
        }
        case "Row": {
          const kids = (node.children || []).map((cid) => renderNode(cid, false)).filter(Boolean);
          const wrapClass = node.wrap === false ? "a2ui-row-nowrap" : "a2ui-row-wrap";
          return h("div", { class: `a2ui-row ${gapClass} ${alignClass} ${wrapClass}`.trim() }, ...kids);
        }
        case "Card": {
          const childIds = node.child ? [node.child] : (node.children || []);
          const kids = childIds.map((cid) => renderNode(cid, false)).filter(Boolean);
          if (isRoot) return h("div", { class: "a2ui-col a2ui-gap-md" }, ...kids);
          const head = node.title !== undefined
            ? h("div", { class: "a2ui-inner-head" },
                bindTextNode(h("strong", { class: "a2ui-title-single" }), node.title),
                node.subtitle !== undefined ? bindTextNode(h("span", { class: "a2ui-subtitle-single" }), node.subtitle) : null
              )
            : null;
          return h("section", { class: "a2ui-inner-card" }, head, h("div", { class: "a2ui-col a2ui-gap-sm" }, ...kids));
        }
        case "Divider": {
          return h("div", { class: "a2ui-divider", role: "separator" },
            node.label !== undefined ? bindTextNode(h("span", { class: "a2ui-divider-label" }), node.label) : null
          );
        }
        case "Chart":
        case "Table": {
          const read = spec => {
            const value = calculate(spec, fields, working);
            if (value === null) invalidResults.add(spec);
            else invalidResults.delete(spec);
            return value;
          };
          if (node.component === "Chart") return renderChart(node, read, boundTextUpdaters);
          if (node.value) fields.set(bindingPath(node.value), node);
          return renderTable(node, read, boundTextUpdaters, working, updateField, disabled);
        }
        case "Text": {
          const variant = node.variant || "body";
          if (variant === "metric") {
            return h("div", { class: "a2ui-metric" },
              node.label !== undefined ? bindTextNode(h("span", { class: "a2ui-metric-label a2ui-label-single" }), node.label) : null,
              bindTextNode(h("span", { class: "a2ui-metric-value" }), node.text)
            );
          }
          const tag = variant === "h1" || variant === "h2" ? "h3" : variant === "h3" ? "h4" : "p";
          return bindTextNode(h(tag, { class: `a2ui-text a2ui-text-${variant}` }), node.text);
        }
        case "TextField": {
          const path = bindingPath(node.value);
          const curVal = path ? getPointer(working, path) : "";
          const inputId = nextUid(`a2ui-tf-${node.id}`);
          const helpId = node.helperText ? nextUid(`a2ui-help-${node.id}`) : undefined;
          const variant = node.variant || "shortText";
          let control;
          if (variant === "longText") {
            control = h("textarea", {
              id: inputId,
              name: node.id,
              class: "a2ui-textarea",
              rows: 3,
              placeholder: node.placeholder || "",
              required: !!node.required,
              ...(node.minLength !== undefined ? { minlength: String(node.minLength) } : {}),
              ...(node.maxLength !== undefined ? { maxlength: String(node.maxLength) } : {}),
              ...(helpId ? { "aria-describedby": helpId } : {}),
              disabled,
              oninput: (ev) => {
                ev.target.setCustomValidity("");
                if (path) updateField(path, ev.target.value);
              },
            });
            control.value = curVal == null ? "" : String(curVal);
          } else {
            const isNum = variant === "number";
            if (localCalc && isNum) fields.set(path, node);
            control = h("input", {
              id: inputId,
              name: node.id,
              type: isNum ? "number" : "text",
              inputmode: isNum ? "decimal" : "text",
              placeholder: node.placeholder || "",
              required: !!node.required,
              ...(isNum && node.min !== undefined ? { min: String(node.min) } : {}),
              ...(isNum && node.max !== undefined ? { max: String(node.max) } : {}),
              ...(isNum ? { step: node.step !== undefined ? String(node.step) : (localCalc ? "1" : "any") } : {}),
              ...(!isNum && node.minLength !== undefined ? { minlength: String(node.minLength) } : {}),
              ...(!isNum && node.maxLength !== undefined ? { maxlength: String(node.maxLength) } : {}),
              ...(helpId ? { "aria-describedby": helpId } : {}),
              disabled,
              value: curVal == null || (localCalc && isNum && typeof curVal !== "number") ? "" : String(curVal),
              onkeydown: (ev) => {
                if (ev.key === "Enter" && ev.isComposing) ev.preventDefault();
              },
              oninput: (ev) => {
                ev.target.setCustomValidity("");
                if (!path) return;
                if (isNum) {
                  const raw = ev.target.value;
                  if (localCalc) updateField(path, Number.isFinite(ev.target.valueAsNumber) ? ev.target.valueAsNumber : null);
                  else if (raw !== "" && Number.isFinite(Number(raw))) updateField(path, Number(raw));
                } else {
                  updateField(path, ev.target.value);
                }
              },
            });
          }
          const labelSpan = bindTextNode(h("span", { class: "field-label a2ui-label-single" }), node.label);
          return h("div", { class: "field a2ui-field" },
            h("label", { class: "a2ui-field-label-wrap", for: inputId }, labelSpan, node.required ? h("span", { class: "a2ui-req", "aria-hidden": "true" }, "*") : null),
            control,
            helpId ? h("span", { id: helpId, class: "a2ui-helper" }, node.helperText) : null
          );
        }
        case "CheckBox": {
          const path = bindingPath(node.value);
          const checked = Boolean(path ? getPointer(working, path) : false);
          const inputId = nextUid(`a2ui-cb-${node.id}`);
          const helpId = node.helperText ? nextUid(`a2ui-help-${node.id}`) : undefined;
          const input = h("input", {
            id: inputId,
            name: node.id,
            type: "checkbox",
            class: "a2ui-checkbox-input",
            checked,
            disabled,
            ...(helpId ? { "aria-describedby": helpId } : {}),
            onchange: (ev) => {
              if (path) updateField(path, !!ev.target.checked);
            },
          });
          return h("div", { class: "a2ui-check-wrap" },
            h("label", { class: "a2ui-check-label", for: inputId },
              input,
              bindTextNode(h("span", { class: "a2ui-check-text" }), node.label)
            ),
            helpId ? h("span", { id: helpId, class: "a2ui-helper" }, node.helperText) : null
          );
        }
        case "ChoicePicker": {
          const path = bindingPath(node.value);
          const options = Array.isArray(node.options) ? node.options : [];
          const isMultiple = node.variant === "multiple";
          const curVal = path ? getPointer(working, path) : (isMultiple ? [] : "");
          const helpId = node.helperText ? nextUid(`a2ui-help-${node.id}`) : undefined;

          if (!isMultiple && options.length >= 6) {
            const selId = nextUid(`a2ui-sel-${node.id}`);
            const sel = h("select", {
              id: selId,
              name: node.id,
              required: !!node.required,
              disabled,
              ...(helpId ? { "aria-describedby": helpId } : {}),
              onchange: (ev) => {
                if (path) updateField(path, ev.target.value);
              },
            }, ...options.map((opt) => h("option", { value: opt.value, selected: String(curVal ?? "") === opt.value }, opt.label)));
            return h("div", { class: "field a2ui-field" },
              h("label", { class: "a2ui-field-label-wrap", for: selId }, bindTextNode(h("span", { class: "field-label a2ui-label-single" }), node.label)),
              sel,
              helpId ? h("span", { id: helpId, class: "a2ui-helper" }, node.helperText) : null
            );
          }

          const groupName = nextUid(`a2ui-choice-${node.id}`);
          const selectedSet = isMultiple
            ? new Set(Array.isArray(curVal) ? curVal.map(String) : [])
            : new Set(curVal != null ? [String(curVal)] : []);

          const legend = bindTextNode(h("legend", { class: "field-label a2ui-label-single" }), node.label);
          const list = h("div", { class: "a2ui-choice-list" }, ...options.map((opt, idx) => {
            const optId = `${groupName}-${idx}`;
            const input = h("input", {
              id: optId,
              type: isMultiple ? "checkbox" : "radio",
              name: groupName,
              value: opt.value,
              checked: selectedSet.has(opt.value),
              required: !isMultiple && !!node.required && idx === 0,
              disabled,
              onchange: (ev) => {
                if (!path) return;
                if (isMultiple) {
                  if (ev.target.checked) selectedSet.add(opt.value);
                  else selectedSet.delete(opt.value);
                  updateField(path, [...selectedSet]);
                } else if (ev.target.checked) {
                  updateField(path, opt.value);
                }
              },
            });
            return h("label", { class: "a2ui-choice-chip", for: optId },
              input,
              h("span", { class: "a2ui-choice-text" }, opt.label)
            );
          }));

          return h("fieldset", {
            class: "a2ui-fieldset",
            ...(isMultiple && node.required ? { "data-a2ui-required-group": resolveBoundText(node.label, working) } : {}),
            ...(helpId ? { "aria-describedby": helpId } : {}),
          },
            legend,
            list,
            helpId ? h("span", { id: helpId, class: "a2ui-helper" }, node.helperText) : null
          );
        }
        case "Slider": {
          const path = bindingPath(node.value);
          if (localCalc) fields.set(path, node);
          const min = Number(node.min), max = Number(node.max), step = Number(node.step ?? 1);
          const initial = path && typeof getPointer(working, path) === "number" ? getPointer(working, path) : min;
          const clamped = Math.min(max, Math.max(min, initial));
          const inputId = nextUid(`a2ui-sl-${node.id}`);
          const helpId = node.helperText ? nextUid(`a2ui-help-${node.id}`) : undefined;
          const unit = node.unit ? String(node.unit) : "";
          const display = localCalc && !validInteger(node, getPointer(working, path)) ? "—" : `${clamped}${unit}`;
          const readout = h("output", { class: "a2ui-slider-value", for: inputId }, display);
          const input = h("input", {
            id: inputId,
            name: node.id,
            type: "range",
            class: "a2ui-slider-input",
            min: String(min),
            max: String(max),
            step: String(step),
            value: String(clamped),
            disabled,
            ...(helpId ? { "aria-describedby": helpId } : {}),
            oninput: (ev) => {
              const n = Number(ev.target.value);
              readout.textContent = `${n}${unit}`;
              if (path) updateField(path, n);
            },
          });
          return h("div", { class: "field a2ui-field" },
            h("div", { class: "a2ui-slider-head" },
              h("label", { class: "field-label a2ui-label-single", for: inputId }, bindTextNode(h("span", {}), node.label)),
              readout
            ),
            input,
            helpId ? h("span", { id: helpId, class: "a2ui-helper" }, node.helperText) : null
          );
        }
        case "DateTimeInput": {
          const path = bindingPath(node.value);
          const curVal = path ? getPointer(working, path) : "";
          const inputId = nextUid(`a2ui-dt-${node.id}`);
          const helpId = node.helperText ? nextUid(`a2ui-help-${node.id}`) : undefined;
          const enableDate = node.enableDate !== false;
          const enableTime = node.enableTime === true;
          const type = enableDate && enableTime ? "datetime-local" : enableTime ? "time" : "date";
          const input = h("input", {
            id: inputId,
            name: node.id,
            type,
            required: !!node.required,
            ...(node.min ? { min: String(node.min) } : {}),
            ...(node.max ? { max: String(node.max) } : {}),
            ...(helpId ? { "aria-describedby": helpId } : {}),
            value: curVal == null ? "" : String(curVal),
            disabled,
            oninput: (ev) => {
              if (path) updateField(path, ev.target.value);
            },
          });
          return h("div", { class: "field a2ui-field" },
            h("label", { class: "a2ui-field-label-wrap", for: inputId }, bindTextNode(h("span", { class: "field-label a2ui-label-single" }), node.label)),
            input,
            helpId ? h("span", { id: helpId, class: "a2ui-helper" }, node.helperText) : null
          );
        }
        case "Button": {
          const variant = node.variant || "primary";
          const cls = variant === "primary" ? "btn primary" : variant === "danger" ? "btn danger" : variant === "ghost" ? "btn ghost" : "btn";
          const isPrimarySubmit = !localCalc && !firstButtonAction && variant === "primary";
          if (!firstButtonAction) firstButtonAction = node.action;
          let labelEl;
          if (node.label !== undefined) labelEl = bindTextNode(h("span", {}), node.label);
          else if (node.child && byId.get(node.child)?.component === "Text") labelEl = bindTextNode(h("span", {}), byId.get(node.child).text);
          else labelEl = h("span", {}, node.action?.name || _t("提交"));
          const btn = h("button", {
            type: isPrimarySubmit ? "submit" : "button",
            class: `${cls} a2ui-btn`,
            disabled,
            onclick: () => {
              if (isPrimarySubmit) {
                pendingAction = node.action;
              } else {
                void executeAction(node.action);
              }
            },
          }, disabled && surface.archived ? _t("已归档") : labelEl);
          submitButtons.push(btn);
          return btn;
        }
        default:
          return null;
      }
    }

    const bodyEl = renderNode("root", true);
    // Inputs may follow the result. Only mounted controls participate in validation.
    if (localCalc) refreshBoundTexts();
    if (bodyEl) form.append(bodyEl);
    form.append(
      h("p", { class: "a2ui-note" }, _t("调整仅在本机生效；点击按钮后才会提交给 Agent。")),
      status
    );
    host.replaceChildren(form);
  }

  /* ------------------------------------------------------------------------ */
  /* Reconcile all instances of a surface (3A collapsed old cards)            */
  /* ------------------------------------------------------------------------ */

  function reconcileSurface(sid, surfaceId, surface, extraNotice) {
    const hosts = getConnectedHosts(sid, surfaceId);
    if (hosts.length === 0) return;
    const latestHost = hosts[hosts.length - 1];

    // The placeholder may have been scrolled into view just before an async
    // mount. Keep the same reading intent across both collapse and expansion,
    // before the queued scroll event can mistake the added height for a user scroll.
    const box = latestHost.closest(".rt-transcript");
    const follow = box && typeof rtTranscriptAtBottom === "function" && rtTranscriptAtBottom(box)
      && ui.rt.atBottom && !ui.rt.trimmedTail;
    renderSurfaceHosts(hosts, latestHost, sid, surfaceId, surface, extraNotice);
    if (follow) rtScrollToBottom(box);
  }

  function renderSurfaceHosts(hosts, latestHost, sid, surfaceId, surface, extraNotice) {
    // Collapse every older instance in the timeline (3A)
    for (let i = 0; i < hosts.length - 1; i++) {
      renderCollapsedOld(hosts[i], surface, latestHost);
    }

    // Render the latest instance
    const source = latestHost.dataset.a2uiSource || "";
    if (!surface || surface.status === "deleted") {
      renderDeletedCard(latestHost, sid, surface || { surfaceId, status: "deleted" }, source);
      return;
    }
    if (!SUPPORTED_CATALOGS.has(surface.catalogId)) {
      renderUnsupportedCard(latestHost, surface);
      return;
    }
    if (surface.catalogId === COMPOUND_CATALOG) {
      renderCompoundSurface(latestHost, sid, surface, source, extraNotice);
      return;
    }
    renderBasicSafeSurface(latestHost, sid, surface, extraNotice);
  }

  async function fetchSurface(sid, surfaceId) {
    return window.api(`/api/runtime-sessions/${encodeURIComponent(sid)}/a2ui/${encodeURIComponent(surfaceId)}`);
  }

  async function mountSurface(host, sid, surfaceId, source) {
    const key = regKey(sid, surfaceId);
    let set = surfaceHosts.get(key);
    if (!set) { set = new Set(); surfaceHosts.set(key, set); }
    host.dataset.a2uiSource = source || "";
    set.add(host);

    try {
      const surface = await fetchSurface(sid, surfaceId);
      if (!host.isConnected) return;
      // Concurrent mounts may finish out of order. Never roll back a newer
      // authoritative projection, including a terminal deletion.
      const cached = surfaceCache.get(key);
      const latest = cached && (cached.status === "deleted" || cached.revision > surface.revision) ? cached : surface;
      surfaceCache.set(key, latest);
      reconcileSurface(sid, surfaceId, latest);
    } catch (err) {
      if (!host.isConnected) return;
      const cached = surfaceCache.get(key);
      if (cached) {
        reconcileSurface(sid, surfaceId, cached);
        return;
      }
      host.dataset.a2uiState = "error";
      host.replaceChildren(h("span", { class: "a2ui-status", role: "status" }, _t("交互卡片暂不可用：{message}", { message: err?.message || _t("加载失败") })));
    }
  }

  const apiObj = Object.freeze({
    supportedCatalogIds: [...SUPPORTED_CATALOGS],
    mountSurface,
    reconcileSurface,
  });
  window.hejiA2ui = apiObj;
  window.piRouteModules?.register?.("a2ui-renderer", apiObj);
})();
