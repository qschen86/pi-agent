"use strict";
/*
 * PC 端会话快捷栏右侧工作台（日程周/月、待办/笔记置顶时间轴与右侧文件式预览）。
 * 仅在桌面端（>760px）的会话工作台内生效，不改变手机端的行为。
 * PC 上 Dock 的待办图标与 #/notes 链接经 show() 转到这里（app.js 路由）；手机端仍走独立 #/notes 页。
 */
(function () {
  if (window.piRtDesk) return;

  const PHONE_MQ = window.matchMedia("(max-width: 760px)");
  const HOUR_START = 8;
  const HOUR_END = 22;
  const HOUR_PX = 56;
  const TZ = "Asia/Shanghai";

  const state = {
    kind: "", // "" | "event" | "todo" | "note"
    calView: "week", // "week" | "month"
    weekOffset: 0,
    monthOffset: 0,
    todoTab: 0, // 0 未完成 | 1 待排期 | 2 已完成
    pickTodoId: "",
    filters: {
      todo: { q: "", cat: "", link: 0, open: false },
      note: { q: "", cat: "", link: 0, open: false },
    },
    notes: [],
    calEvents: [],
    loading: false,
    error: "",
    openMoreId: "",
    drawer: null, // { type: "todo"|"note"|"event", id, mode, isNew, draft }
    lastUndo: null,
    dragTodoId: "",
    dragEventId: "",
    loadSeq: 0,
    needsLoad: false, // show() 时工作台还没挂上：等 mount() 再读数据
    arriving: false, // show() 正在把地址换到会话页：这一次 hashchange 不当作离开
  };

  let deskEl = null;
  let drawerEl = null;

  const esc = (s) =>
    String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");

  const svg = (d, w = 18) =>
    `<svg aria-hidden="true" width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;

  const IC_CLOSE = svg('<path d="M6 6L18 18M18 6L6 18"/>');
  const IC_PREV = svg('<path d="M15 6L9 12L15 18"/>');
  const IC_NEXT = svg('<path d="M9 6L15 12L9 18"/>');
  const IC_PLUS = svg('<path d="M12 5v14M5 12h14"/>', 16);
  const IC_SEARCH = svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-4.2-4.2"/>', 16);
  const IC_FILTER = svg('<path d="M3 5h18l-7 8v5l-4 2v-7z"/>', 16);
  const IC_MORE = '<svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4" cy="10" r="1.6"/><circle cx="10" cy="10" r="1.6"/><circle cx="16" cy="10" r="1.6"/></svg>';
  const IC_CHAT = svg('<path d="M5 5.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6.5L8 21v-3.5H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z"/>', 13);
  const IC_CAL = svg('<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M8 2.5v4M16 2.5v4M3 10h18"/>', 16);
  const IC_TODO = svg('<rect x="4" y="3.5" width="16" height="17" rx="4"/><path d="M8.2 12.1l2.6 2.6 4.8-5.4"/>', 16);
  const IC_NOTE = svg('<rect x="4" y="3.5" width="16" height="17" rx="3.5"/><path d="M8.4 9h7.2M8.4 13h7.2M8.4 17h4.4"/>', 16);
  const IC_PIN = svg('<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>', 13);
  const IC_CHECK = svg('<path d="M5 13l4 4L19 7"/>', 14);
  const IC_TRASH = svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/>', 14);

  const btn = (html, act, cls = "", attr = "") =>
    `<button type="button" class="${cls}" data-act="${act}" ${attr}>${html}</button>`;

  /* ------------------------------ 北京时间日期工具 ------------------------------ */
  const pad2 = (n) => String(n).padStart(2, "0");

  function bjParts(date) {
    const d = date instanceof Date ? date : new Date(date);
    const ms = Number.isNaN(d.getTime()) ? Date.now() : d.getTime();
    const bj = new Date(ms + 8 * 3600_000);
    return {
      y: bj.getUTCFullYear(),
      m: bj.getUTCMonth() + 1,
      d: bj.getUTCDate(),
      hh: bj.getUTCHours(),
      mm: bj.getUTCMinutes(),
      wd: (bj.getUTCDay() + 6) % 7, // 0=周一 .. 6=周日
    };
  }

  const todayIso = () => {
    const p = bjParts(new Date());
    return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
  };

  function addDays(iso, delta) {
    const [y, m, d] = iso.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  function isoToBjMs(iso, minutes = 0) {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y, m - 1, d, 0, minutes) - 8 * 3600_000;
  }

  const isoToStartIso = (iso, minutes) => new Date(isoToBjMs(iso, minutes)).toISOString();

  const fmtMin = (m) => `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
  const parseTime = (s) => {
    const [h, m] = String(s || "10:00").split(":").map(Number);
    return (Number.isFinite(h) ? h : 10) * 60 + (Number.isFinite(m) ? m : 0);
  };

  function fmtDateCN(iso) {
    const [, m, d] = iso.split("-").map(Number);
    return `${m} 月 ${d} 日`;
  }

  function dayHeading(iso) {
    const today = todayIso();
    const yesterday = addDays(today, -1);
    const [y, m, d] = iso.split("-").map(Number);
    const wd = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
    const wdStr = `周${"一二三四五六日"[wd]}`;
    if (iso === today) return { primary: "今天", sub: `${m} 月 ${d} 日 · ${wdStr}` };
    if (iso === yesterday) return { primary: "昨天", sub: `${m} 月 ${d} 日 · ${wdStr}` };
    return { primary: `${m} 月 ${d} 日`, sub: wdStr };
  }

  function weekStartIso() {
    const today = todayIso();
    const p = bjParts(new Date());
    const mon = addDays(today, -p.wd);
    return addDays(mon, state.weekOffset * 7);
  }

  function monthGridMeta() {
    const p = bjParts(new Date());
    const dt = new Date(Date.UTC(p.y, p.m - 1 + state.monthOffset, 1));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const firstIso = `${y}-${pad2(m)}-01`;
    const wd = (dt.getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cellCount = wd + daysInMonth > 35 ? 42 : 35;
    const gridStart = addDays(firstIso, -wd);
    const cells = [];
    for (let i = 0; i < cellCount; i++) {
      const iso = addDays(gridStart, i);
      const [cy, cm, cd] = iso.split("-").map(Number);
      cells.push({ iso, y: cy, m: cm, d: cd, outside: cm !== m, weekend: i % 7 >= 5 });
    }
    return { y, m, fromIso: cells[0].iso, toIso: addDays(cells[cells.length - 1].iso, 1), cells };
  }

  /* ------------------------------ 记录字段归一化 ------------------------------ */
  function noteKindOf(n) {
    if (n?.schedule || n?.schedulePending || n?.kind === "event") return "event";
    if (n?.kind === "note") return "note";
    return "todo";
  }

  function noteTitleAndBody(text) {
    const raw = String(text || "").trim();
    if (!raw) return { title: "无标题记录", body: "" };
    const lines = raw.split(/\r?\n/);
    const first = lines[0].trim();
    if (lines.length === 1 && first.length <= 36) return { title: first, body: "" };
    const title = first.length > 42 ? first.slice(0, 42) + "…" : first;
    const rest = lines.slice(1).join("\n").trim() || (first.length > 42 ? raw : "");
    return { title, body: rest };
  }

  function noteCategoryLabels(note) {
    const c = note?.classification || {};
    const rows = Array.isArray(c.categories) && c.categories.length
      ? c.categories
      : c.categoryId
        ? [{ primary: c.primary, secondary: c.secondary }]
        : [];
    return rows.map((r) => [r.primary, r.secondary].filter(Boolean).join(" / ")).filter(Boolean);
  }

  function noteCreatedInfo(note) {
    const p = bjParts(note?.createdAt || Date.now());
    const dateIso = `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
    const hm = `${pad2(p.hh)}:${pad2(p.mm)}`;
    const head = dayHeading(dateIso);
    return { dateIso, hm, dayPrimary: head.primary, daySub: head.sub };
  }

  function normalizeCalendarEvent(ev) {
    const allDay = !!ev.allDay || /^\d{4}-\d{2}-\d{2}$/.test(String(ev.start || ""));
    if (allDay) {
      const startDate = String(ev.start || todayIso()).slice(0, 10);
      let endDate = String(ev.end || startDate).slice(0, 10);
      // Google / 本地全天事件 end 可能是排他日期（次日），做一次归并
      if (ev.source === "google" && endDate > startDate) endDate = addDays(endDate, -1);
      if (endDate < startDate) endDate = startDate;
      return {
        id: ev.id,
        noteId: ev.noteId || "",
        source: ev.source || "pi",
        editable: ev.source === "pi" && !!ev.noteId,
        title: String(ev.title || "未命名日程"),
        date: startDate,
        endDate,
        start: 9 * 60,
        end: 10 * 60,
        allDay: true,
        note: ev.description || "",
      };
    }
    const sp = bjParts(ev.start);
    const ep = bjParts(ev.end || new Date(Date.parse(ev.start) + 3600_000));
    const date = `${sp.y}-${pad2(sp.m)}-${pad2(sp.d)}`;
    const endDate = `${ep.y}-${pad2(ep.m)}-${pad2(ep.d)}`;
    const startMin = sp.hh * 60 + sp.mm;
    let endMin = ep.hh * 60 + ep.mm;
    if (endDate === date && endMin <= startMin) endMin = Math.min(23 * 60 + 55, startMin + 60);
    return {
      id: ev.id,
      noteId: ev.noteId || "",
      source: ev.source || "pi",
      editable: ev.source === "pi" && !!ev.noteId,
      title: String(ev.title || "未命名日程"),
      date,
      endDate: endDate >= date ? endDate : date,
      start: startMin,
      end: endDate > date ? Math.min(23 * 60 + 55, Math.max(startMin + 60, HOUR_END * 60)) : Math.min(23 * 60 + 55, endMin),
      allDay: false,
      note: ev.description || "",
    };
  }

  function eventTimeSummary(ev) {
    if (ev.allDay) return ev.endDate > ev.date ? `${fmtDateCN(ev.date)} – ${fmtDateCN(ev.endDate)} · 全天` : `${fmtDateCN(ev.date)} · 全天`;
    return `${fmtDateCN(ev.date)} ${fmtMin(ev.start)} – ${fmtMin(ev.end)}`;
  }

  /* ------------------------------ 数据读取与写入 ------------------------------ */
  function syncGlobalCaches() {
    try {
      if (typeof invalidateReads === "function") {
        invalidateReads((k) => k === "/api/notes" || k.startsWith("/api/notes?") || k.startsWith("/api/calendar"));
      }
    } catch { /* ignore */ }
    try { window.piNavMode?.invalidateBadges?.(); } catch { /* ignore */ }
  }

  async function callApi(url, options) {
    if (typeof window.api === "function") return window.api(url, options);
    const res = await fetch(url, {
      credentials: "same-origin",
      headers: { "content-type": "application/json", ...(options?.headers || {}) },
      ...options,
    });
    if (!res.ok) {
      let msg = `请求失败 (${res.status})`;
      try { const j = await res.json(); if (j?.error) msg = j.error; } catch { /* ignore */ }
      throw new Error(msg);
    }
    return res.status === 204 ? null : res.json();
  }

  async function loadData(silent = false) {
    if (!state.kind) return;
    const seq = ++state.loadSeq;
    if (!silent) {
      state.loading = true;
      state.error = "";
      render();
    }
    try {
      if (state.kind === "event") {
        let fromDate, toDate;
        if (state.calView === "week") {
          fromDate = weekStartIso();
          toDate = addDays(fromDate, 7);
        } else {
          const mm = monthGridMeta();
          fromDate = mm.fromIso;
          toDate = mm.toIso;
        }
        const fromIso = new Date(isoToBjMs(fromDate, 0)).toISOString();
        const toIso = new Date(isoToBjMs(toDate, 0)).toISOString();
        const q = new URLSearchParams({ from: fromIso, to: toIso }).toString();
        const [localRes, todoRes, googleRes] = await Promise.all([
          callApi(`/api/calendar/local?${q}`),
          callApi("/api/notes?kind=todo&status=todo&limit=120"),
          callApi(`/api/calendar/google?${q}`).catch(() => ({ google: [] })),
        ]);
        if (seq !== state.loadSeq) return;
        const rawEvs = [
          ...(Array.isArray(localRes?.local) ? localRes.local : []),
          ...(Array.isArray(googleRes?.google) ? googleRes.google : []),
        ];
        state.calEvents = rawEvs.map(normalizeCalendarEvent);
        const list = Array.isArray(todoRes) ? todoRes : Array.isArray(todoRes?.notes) ? todoRes.notes : [];
        state.notes = list;
      } else {
        const res = await callApi(`/api/notes?kind=${encodeURIComponent(state.kind)}&status=all&limit=200`);
        if (seq !== state.loadSeq) return;
        state.notes = Array.isArray(res) ? res : Array.isArray(res?.notes) ? res.notes : [];
      }
      state.loading = false;
      state.error = "";
      render();
      if (state.drawer && state.drawer.type !== "event") renderDrawer();
    } catch (err) {
      if (seq !== state.loadSeq) return;
      state.loading = false;
      state.error = err?.message || "加载数据失败，请重试";
      render();
    }
  }

  async function mutatePin(note) {
    const nextPinned = !note.pinned;
    note.pinned = nextPinned;
    state.openMoreId = "";
    render();
    if (state.drawer?.id === note.id) renderDrawer();
    try {
      const updated = await callApi(`/api/notes/${encodeURIComponent(note.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ pinned: nextPinned }),
      });
      if (updated) Object.assign(note, updated);
      syncGlobalCaches();
      render();
      if (state.drawer?.id === note.id) renderDrawer();
    } catch (err) {
      note.pinned = !nextPinned;
      state.error = err?.message || "更新置顶状态失败";
      render();
      if (state.drawer?.id === note.id) renderDrawer();
    }
  }

  async function mutateDone(note) {
    const nextDone = !note.done;
    note.done = nextDone;
    state.openMoreId = "";
    render();
    if (state.drawer?.id === note.id) renderDrawer();
    try {
      const updated = await callApi(`/api/notes/${encodeURIComponent(note.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ done: nextDone }),
      });
      if (updated) Object.assign(note, updated);
      syncGlobalCaches();
      render();
      if (state.drawer?.id === note.id) renderDrawer();
    } catch (err) {
      note.done = !nextDone;
      state.error = err?.message || "更新完成状态失败";
      render();
    }
  }

  async function mutateDeleteNote(noteId) {
    const idx = state.notes.findIndex((n) => n.id === noteId);
    const removed = idx >= 0 ? state.notes.splice(idx, 1)[0] : null;
    state.openMoreId = "";
    if (state.drawer?.id === noteId) closeDrawer();
    render();
    try {
      await callApi(`/api/notes/${encodeURIComponent(noteId)}`, { method: "DELETE" });
      syncGlobalCaches();
      await loadData(true);
    } catch (err) {
      if (removed) state.notes.splice(idx, 0, removed);
      state.error = err?.message || "删除失败";
      render();
    }
  }

  function buildSchedulePayload(date, endDate, startMin, endMin, allDay) {
    if (allDay || (endDate && endDate > date)) {
      return { allDay: true, start: date, ...(endDate && endDate > date ? { end: endDate } : {}) };
    }
    const safeEnd = Math.max(startMin + 30, endMin);
    return {
      start: isoToStartIso(date, startMin),
      end: isoToStartIso(date, safeEnd),
    };
  }

  async function scheduleTodo(todoId, iso, startMin = 10 * 60) {
    const note = state.notes.find((n) => n.id === todoId);
    if (!note) return;
    const schedule = buildSchedulePayload(iso, iso, startMin, Math.min(HOUR_END * 60, startMin + 60), false);
    const prevSchedule = note.schedule ?? null;
    try {
      await callApi(`/api/notes/${encodeURIComponent(note.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ schedule, timeZone: TZ }),
      });
      const { title } = noteTitleAndBody(note.text);
      state.lastUndo = {
        type: "patch-schedule",
        noteId: note.id,
        schedule: prevSchedule,
        label: `已排期：${title} · ${fmtDateCN(iso)} ${fmtMin(startMin)}`,
      };
      syncGlobalCaches();
      await loadData(true);
    } catch (err) {
      state.error = err?.message || "安排时间失败";
      render();
    }
  }

  async function updateEventTime(ev, nextDate, nextEndDate, nextStart, nextEnd, label) {
    if (!ev.editable || !ev.noteId) return;
    const prevSchedule = buildSchedulePayload(ev.date, ev.endDate, ev.start, ev.end, ev.allDay);
    const nextSchedule = buildSchedulePayload(nextDate, nextEndDate, nextStart, nextEnd, ev.allDay && nextEndDate > nextDate);
    ev.date = nextDate;
    ev.endDate = nextEndDate;
    ev.start = nextStart;
    ev.end = nextEnd;
    render();
    try {
      await callApi(`/api/notes/${encodeURIComponent(ev.noteId)}`, {
        method: "PATCH",
        body: JSON.stringify({ schedule: nextSchedule, timeZone: TZ }),
      });
      state.lastUndo = { type: "patch-schedule", noteId: ev.noteId, schedule: prevSchedule, label };
      syncGlobalCaches();
      await loadData(true);
    } catch (err) {
      state.error = err?.message || "调整时间失败";
      await loadData(true);
    }
  }

  async function updateEventText(ev, nextText) {
    if (!ev.editable || !ev.noteId) return;
    const prevText = ev.title;
    ev.title = nextText;
    render();
    try {
      await callApi(`/api/notes/${encodeURIComponent(ev.noteId)}`, {
        method: "PATCH",
        body: JSON.stringify({ text: nextText, timeZone: TZ }),
      });
      state.lastUndo = { type: "patch-text", noteId: ev.noteId, text: prevText, label: `已修改文案：${nextText}` };
      syncGlobalCaches();
      await loadData(true);
    } catch (err) {
      ev.title = prevText;
      state.error = err?.message || "修改文案失败";
      render();
    }
  }

  async function runUndo() {
    const u = state.lastUndo;
    if (!u) return;
    state.lastUndo = null;
    try {
      if (u.type === "delete-created") {
        await callApi(`/api/notes/${encodeURIComponent(u.noteId)}`, { method: "DELETE" });
      } else if (u.type === "patch-schedule") {
        await callApi(`/api/notes/${encodeURIComponent(u.noteId)}`, {
          method: "PATCH",
          body: JSON.stringify({ schedule: u.schedule, timeZone: TZ }),
        });
      } else if (u.type === "patch-text") {
        await callApi(`/api/notes/${encodeURIComponent(u.noteId)}`, {
          method: "PATCH",
          body: JSON.stringify({ text: u.text, timeZone: TZ }),
        });
      }
      syncGlobalCaches();
      await loadData(true);
    } catch (err) {
      state.error = err?.message || "撤回失败";
      render();
    }
  }

  /* ------------------------------ 渲染：顶栏与主体 ------------------------------ */
  function renderHeading() {
    const titles = { event: "日程", todo: "待办", note: "笔记" };
    const closePill = `<div class="desk-pill">${btn(IC_CLOSE, "close", "icon-only", 'title="关闭并返回会话 (Esc)" aria-label="关闭并返回会话"')}</div>`;
    const busyHtml = state.loading ? '<span class="desk-busy" role="status"><i class="desk-busy-dot" aria-hidden="true"></i>同步中</span>' : "";

    if (state.kind === "event") {
      let rangeHtml = "";
      if (state.calView === "week") {
        const s = weekStartIso();
        const e = addDays(s, 6);
        rangeHtml = `<h2>${fmtDateCN(s)} – ${s.slice(0, 7) === e.slice(0, 7) ? `${Number(e.slice(8))} 日` : fmtDateCN(e)}</h2>`;
      } else {
        const mm = monthGridMeta();
        rangeHtml = `<h2>${mm.y} 年 ${mm.m} 月</h2>`;
      }
      const navPill = `<div class="desk-pill">${btn(IC_PREV, "cal-prev", "icon-only", `aria-label="${state.calView === "week" ? "上一周" : "上一月"}"`)}${btn(state.calView === "week" ? "本周" : "本月", "cal-today")}${btn(IC_NEXT, "cal-next", "icon-only", `aria-label="${state.calView === "week" ? "下一周" : "下一月"}"`)}</div>`;
      const periodSeg = `<div class="desk-seg" role="group" aria-label="日历周期">${btn("周", "view:week", state.calView === "week" ? "sel" : "", `aria-pressed="${state.calView === "week"}"`)}${btn("月", "view:month", state.calView === "month" ? "sel" : "", `aria-pressed="${state.calView === "month"}"`)}</div>`;
      const createBtn = btn(`${IC_PLUS}新建日程`, "new-event", "desk-cta");
      return `<div class="desk-head"><div class="desk-bar"><h1>日程</h1>${rangeHtml}${navPill}${busyHtml}</div><div class="desk-bar">${periodSeg}${createBtn}${closePill}</div></div>`;
    }

    const f = state.filters[state.kind];
    const activeCnt = Number(!!f.cat) + Number(!!f.link);
    const searchBox = `<label class="desk-lookup">${IC_SEARCH}<input type="search" aria-label="搜索标题和正文" placeholder="搜索${state.kind === "todo" ? "待办" : "笔记"}" value="${esc(f.q)}"></label>`;
    const filterBtn = btn(`${IC_FILTER}筛选${activeCnt ? ` ${activeCnt}` : ""}`, "toggle-facets", `desk-sift ${activeCnt || f.open ? "sel" : ""}`, `aria-expanded="${f.open}"`);
    return `<div class="desk-head"><div class="desk-bar"><h1>${titles[state.kind]}</h1>${busyHtml}</div><div class="desk-bar">${searchBox}${filterBtn}${closePill}</div></div>`;
  }

  function renderCalSubbar() {
    const freeTodos = state.notes
      .filter((n) => !n.done && !n.schedule)
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    if (freeTodos.length && !freeTodos.some((t) => t.id === state.pickTodoId)) state.pickTodoId = freeTodos[0].id;
    const shown = freeTodos.slice(0, 6);
    const tray = `<div class="desk-tray"><span class="desk-tray-label">待排期</span>${
      shown.length
        ? shown
            .map((t) => {
              const { title } = noteTitleAndBody(t.text);
              return btn(
                `${t.pinned ? IC_PIN : ""}<span class="desk-tray-text">${esc(title)}</span>`,
                `pick-todo:${t.id}`,
                t.id === state.pickTodoId ? "sel" : "",
                `draggable="true" data-drag-todo="${esc(t.id)}" title="${esc(title)}"`
              );
            })
            .join("")
        : "<small>暂无待排期待办</small>"
    }</div>`;
    const hint = state.lastUndo
      ? `<div class="desk-cal-hint"><span>${esc(state.lastUndo.label)}</span>${btn("撤回", "cal-undo", "desk-undo-btn")}</div>`
      : `<div class="desk-cal-hint"><span>${state.calView === "week" ? "拖选空白时段新建 · 拖动调时间 · 拉底边改时长 · 点日程改文案" : "点击或横向拖选日期新建 · 拖动日程改期 · 点日程改文案"}</span></div>`;
    return `<div class="desk-cal-subbar">${tray}${hint}</div>`;
  }

  function renderWeekCalendar() {
    const startIso = weekStartIso();
    const today = todayIso();
    const nowP = bjParts(new Date());
    const nowMin = nowP.hh * 60 + nowP.mm;
    const days = Array.from({ length: 7 }, (_, i) => addDays(startIso, i));
    const wds = "一二三四五六日";

    let head = '<div class="desk-week-head"><div class="desk-week-head-cell tz">北京时间</div>';
    days.forEach((iso, i) => {
      const isToday = iso === today;
      head += `<div class="desk-week-head-cell${i >= 5 ? " weekend" : ""}${isToday ? " is-today" : ""}"><small>周${wds[i]}</small><span class="desk-date-num${isToday ? " today" : ""}">${Number(iso.slice(8))}</span></div>`;
    });
    head += "</div>";

    let allDayRow = "";
    const hasAllDay = days.some((iso) => state.calEvents.some((ev) => ev.allDay && ev.date <= iso && (ev.endDate || ev.date) >= iso));
    if (hasAllDay) {
      allDayRow = `<div class="desk-week-allday"><div class="desk-week-allday-label">全天</div>${days
        .map((iso, i) => {
          const isToday = iso === today;
          const evs = state.calEvents.filter((ev) => ev.allDay && ev.date <= iso && (ev.endDate || ev.date) >= iso);
          const chips = evs
            .map((ev) => {
              const srcCls = ev.source === "google" ? " source-google" : ev.source === "agent" ? " source-agent" : "";
              return `<button type="button" class="desk-month-chip${srcCls}" data-ev-id="${esc(ev.id)}" data-act="open-ev:${esc(ev.id)}" title="${esc(ev.title)}"><span class="desk-month-chip-time">全天</span><span class="desk-month-chip-text">${esc(ev.title)}</span></button>`;
            })
            .join("");
          return `<div class="desk-week-allday-cell${i >= 5 ? " weekend" : ""}${isToday ? " is-today" : ""}">${chips}</div>`;
        })
        .join("")}</div>`;
    }

    let timeCol = '<div class="desk-time-col">';
    for (let h = HOUR_START; h < HOUR_END; h++) timeCol += `<div class="desk-time-mark">${pad2(h)}:00</div>`;
    timeCol += "</div>";

    let cols = "";
    days.forEach((iso, i) => {
      const isToday = iso === today;
      const dayEvs = state.calEvents.filter((ev) => !ev.allDay && ev.date <= iso && (ev.endDate || ev.date) >= iso);
      let evHtml = "";
      dayEvs.forEach((ev) => {
        const clampedStart = Math.max(HOUR_START * 60, Math.min(HOUR_END * 60 - 30, ev.start));
        const clampedEnd = Math.max(clampedStart + 30, Math.min(HOUR_END * 60, ev.end));
        const top = ((clampedStart - HOUR_START * 60) / 60) * HOUR_PX;
        const height = Math.max(28, ((clampedEnd - clampedStart) / 60) * HOUR_PX);
        const srcCls = ev.source === "google" ? " source-google" : ev.source === "agent" ? " source-agent" : "";
        const timeStr = `${fmtMin(ev.start)} – ${fmtMin(ev.end)}`;
        evHtml += `<div class="desk-cal-event${srcCls}${ev.editable ? "" : " is-readonly"}" data-ev-id="${esc(ev.id)}" data-top="${top}" data-height="${height}"${ev.editable ? ' draggable="true"' : ""} title="${ev.editable ? "点击编辑，双击改文案，拖动调时间" : "只读外部日程，点击查看详情"}">
          <div class="desk-cal-event-time">${esc(timeStr)}</div>
          <div class="desk-cal-event-title">${esc(ev.title)}</div>
          ${ev.editable ? `<div class="desk-cal-event-resize" data-resize-ev="${esc(ev.id)}" title="拖动调整时长" aria-hidden="true"></div>` : ""}
        </div>`;
      });
      const showNow = isToday && nowMin >= HOUR_START * 60 && nowMin <= HOUR_END * 60;
      const nowTop = ((nowMin - HOUR_START * 60) / 60) * HOUR_PX;
      const nowLine = showNow ? `<div class="desk-now-line" data-top="${nowTop}"></div>` : "";
      cols += `<div class="desk-day-col${i >= 5 ? " weekend" : ""}${isToday ? " is-today" : ""}" data-col-date="${iso}">${nowLine}${evHtml}</div>`;
    });

    return `<div class="desk-paper desk-week-wrap">${head}${allDayRow}<div class="desk-week-body">${timeCol}${cols}</div></div>`;
  }

  function renderMonthCalendar() {
    const mm = monthGridMeta();
    const today = todayIso();
    const wds = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
    const head = `<div class="desk-month-weekdays">${wds.map((w, i) => `<div class="desk-month-wd${i >= 5 ? " weekend" : ""}">${w}</div>`).join("")}</div>`;
    const cells = mm.cells
      .map((c) => {
        const isToday = c.iso === today;
        const dayEvs = state.calEvents.filter((ev) => ev.date <= c.iso && (ev.endDate || ev.date) >= c.iso).sort((a, b) => a.start - b.start);
        const shown = dayEvs
          .slice(0, 3)
          .map((ev) => {
            const srcCls = ev.source === "google" ? " source-google" : ev.source === "agent" ? " source-agent" : "";
            const tag = ev.allDay ? "全天" : fmtMin(ev.start);
            return `<button type="button" class="desk-month-chip${srcCls}"${ev.editable ? ' draggable="true"' : ""} data-ev-id="${esc(ev.id)}" data-act="open-ev:${esc(ev.id)}" title="${esc(ev.title)}"><span class="desk-month-chip-time">${esc(tag)}</span><span class="desk-month-chip-text">${esc(ev.title)}</span></button>`;
          })
          .join("");
        const more = dayEvs.length > 3 ? `<span class="desk-month-more">+${dayEvs.length - 3} 项</span>` : "";
        return `<div class="desk-month-cell${c.weekend ? " weekend" : ""}${c.outside ? " outside" : ""}${isToday ? " is-today" : ""}" data-cell-date="${c.iso}">
          <div class="desk-month-cell-head"><span class="desk-month-day-meta"><span class="desk-month-day-num${isToday ? " today" : ""}">${c.d}</span></span>${btn(IC_PLUS, `quick-day:${c.iso}`, "desk-month-add", `aria-label="在 ${fmtDateCN(c.iso)} 新建日程" title="在此日新建日程"`)}</div>
          <div class="desk-month-events">${shown}${more}</div>
        </div>`;
      })
      .join("");
    return `<div class="desk-paper desk-month-wrap">${head}<div class="desk-month-grid">${cells}</div></div>`;
  }

  function todoMatchesTab(note, tabIdx) {
    if (tabIdx === 0) return !note.done;
    if (tabIdx === 1) return !note.done && !note.schedule;
    return !!note.done;
  }

  function renderRecordCard(note, isTodo, showDate) {
    const { title, body } = noteTitleAndBody(note.text);
    const created = noteCreatedInfo(note);
    const cats = noteCategoryLabels(note);
    const firstSession = Array.isArray(note.sessions) && note.sessions.length ? note.sessions[0] : null;
    const isActive = state.drawer && state.drawer.id === note.id;
    const moreOpen = state.openMoreId === note.id;
    const timeText = showDate ? `${created.dayPrimary} ${created.hm}` : created.hm;
    const pinBadge = note.pinned
      ? btn(IC_PIN, `toggle-pin:${esc(note.id)}`, "desk-pin-pill", `title="点击取消置顶" aria-label="取消置顶：${esc(title)}"`)
      : "";
    const menuHtml = moreOpen
      ? `<div class="desk-more-menu" role="menu">
          ${btn(`${IC_PIN}${note.pinned ? "取消置顶" : "置顶"}`, `toggle-pin:${esc(note.id)}`, "", 'role="menuitem"')}
          ${isTodo ? btn(`${IC_CHECK}${note.done ? "取消完成" : "标记完成"}`, `toggle-done:${esc(note.id)}`, "", 'role="menuitem"') : ""}
          ${btn(`${IC_TRASH}删除`, `delete-rec:${esc(note.id)}`, "danger", 'role="menuitem"')}
        </div>`
      : "";
    let planChip = "";
    if (isTodo && note.schedule?.start) {
      const sp = bjParts(note.schedule.start);
      planChip = `<span class="desk-chip-plan">${sp.m} 月 ${sp.d} 日${note.schedule.allDay ? "" : ` ${pad2(sp.hh)}:${pad2(sp.mm)}`}</span>`;
    }
    return `<article class="desk-card${note.done ? " is-done" : ""}${note.pinned ? " is-pinned" : ""}${isActive ? " is-active" : ""}${moreOpen ? " more-open" : ""}" data-note-id="${esc(note.id)}">
      <div class="desk-openrow" role="button" tabindex="0" data-act="peek:${esc(note.id)}">
        <div class="desk-openrow-top">
          <span class="desk-openrow-title-wrap">${pinBadge}<strong>${esc(title)}</strong></span>
          <time class="desk-openrow-time" title="创建于 ${created.dateIso} ${created.hm}">${esc(timeText)}</time>
        </div>
        ${body ? `<p>${esc(body)}</p>` : ""}
      </div>
      <div class="desk-foot">
        ${cats.length ? `<span class="desk-chip-tag">${esc(cats[0])}</span>` : ""}
        ${planChip}
        ${firstSession ? `<span class="desk-chip-link" title="${esc(firstSession.title || "关联会话")}">${IC_CHAT}${esc(firstSession.title || "关联会话")}</span>` : ""}
        <span class="desk-foot-acts">
          ${btn("发起对话", `talk:${esc(note.id)}`, "talk")}
          ${btn("编辑", `edit:${esc(note.id)}`)}
          <span class="desk-more">${btn(IC_MORE, `more:${esc(note.id)}`, "", `aria-haspopup="menu" aria-expanded="${moreOpen}" aria-label="更多操作：${esc(title)}"`)}${menuHtml}</span>
        </span>
      </div>
    </article>`;
  }

  function renderTimelineRows() {
    if (state.error) {
      return `<div class="desk-paper desk-empty" role="alert"><span>${esc(state.error)}</span>${btn("重试", "retry", "desk-talk")}</div>`;
    }
    if (state.loading && !state.notes.length) {
      return `<div class="desk-timeline"><div class="desk-day"><div class="desk-day-grid"><div class="desk-skel-card"></div><div class="desk-skel-card"></div></div></div></div>`;
    }
    const isTodo = state.kind === "todo";
    const f = state.filters[state.kind];
    const q = f.q.trim().toLowerCase();
    const filtered = state.notes
      .filter((n) => {
        if (isTodo && !todoMatchesTab(n, state.todoTab)) return false;
        if (f.cat && !noteCategoryLabels(n).includes(f.cat)) return false;
        const hasLink = Array.isArray(n.sessions) && n.sessions.length > 0;
        if (f.link === 1 && !hasLink) return false;
        if (f.link === 2 && hasLink) return false;
        if (q && !`${n.text || ""} ${noteCategoryLabels(n).join(" ")}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

    if (!filtered.length) {
      const hasFilter = Boolean(f.q.trim() || f.cat || f.link || (isTodo && state.todoTab !== 0));
      return `<div class="desk-paper desk-empty"><span>${hasFilter ? `没有符合条件的${isTodo ? "待办" : "笔记"}` : `还没有${isTodo ? "待办" : "笔记"}`}</span>${hasFilter ? btn("重置筛选条件", "reset-facets", "desk-talk") : ""}</div>`;
    }

    const pinnedList = filtered.filter((n) => !!n.pinned);
    const regularList = filtered.filter((n) => !n.pinned);
    const groups = [];
    regularList.forEach((note) => {
      const info = noteCreatedInfo(note);
      const last = groups[groups.length - 1];
      if (last && last.dateIso === info.dateIso) last.items.push(note);
      else groups.push({ dateIso: info.dateIso, primary: info.dayPrimary, sub: info.daySub, items: [note] });
    });

    const pinnedHtml = pinnedList.length
      ? `<li class="desk-day is-pinned-group" data-group="pinned">
          <span class="desk-pin-node" aria-hidden="true">${IC_PIN}</span>
          <div class="desk-day-head"><h2 class="desk-day-label"><strong>已置顶</strong><span>优先固定在顶部，取消置顶回到原创建时间</span></h2><span class="desk-day-count">${pinnedList.length} 条</span></div>
          <div class="desk-day-grid">${pinnedList.map((n) => renderRecordCard(n, isTodo, true)).join("")}</div>
        </li>`
      : "";

    const regularHtml = groups
      .map(
        (g) => `<li class="desk-day" data-group="${g.dateIso}">
          <div class="desk-day-head"><h2 class="desk-day-label"><strong>${esc(g.primary)}</strong><span>${esc(g.sub)}</span></h2><span class="desk-day-count">${g.items.length} 条</span></div>
          <div class="desk-day-grid">${g.items.map((n) => renderRecordCard(n, isTodo, false)).join("")}</div>
        </li>`
      )
      .join("");

    return `<ol class="desk-timeline">${pinnedHtml}${regularHtml}</ol>`;
  }

  function renderRecordsView() {
    const isTodo = state.kind === "todo";
    const f = state.filters[state.kind];
    const cats = [...new Set(state.notes.flatMap(noteCategoryLabels))];
    let top = "";
    if (isTodo) {
      top += `<div class="desk-bar"><div class="desk-seg" role="tablist" aria-label="待办状态">${["未完成", "待排期", "已完成"]
        .map((lbl, idx) =>
          btn(
            `${lbl} ${state.notes.filter((n) => todoMatchesTab(n, idx)).length}`,
            `todo-tab:${idx}`,
            idx === state.todoTab ? "sel" : "",
            `role="tab" aria-selected="${idx === state.todoTab}"`
          )
        )
        .join("")}</div></div>`;
    }
    if (f.open) {
      top += `<div class="desk-paper desk-facets">
        <div class="desk-bar"><small>分类</small>${["全部", ...cats]
          .map((c, i) => btn(esc(c), `cat:${esc(i ? c : "")}`, (i ? c : "") === f.cat ? "sel" : ""))
          .join("")}</div>
        <div class="desk-bar"><small>关联对话</small>${["全部", "已关联", "未关联"]
          .map((c, i) => btn(c, `link:${i}`, i === f.link ? "sel" : ""))
          .join("")}${btn("清除筛选", "clear-facets", "desk-clear")}</div>
      </div>`;
    }
    return `${top}<div class="desk-scroll" aria-live="polite">${renderTimelineRows()}</div>`;
  }

  /* ------------------------------ 右侧滑出浮层（文件式预览） ------------------------------ */
  function ensureDrawer() {
    if (drawerEl?.isConnected) return drawerEl;
    drawerEl = document.createElement("dialog");
    drawerEl.id = "rt-desk-drawer";
    drawerEl.className = "file-preview-dialog rt-desk-drawer";
    drawerEl.setAttribute("closedby", "any");
    drawerEl.setAttribute("aria-labelledby", "rt-desk-drawer-title");
    // MWG light-dismiss fallback for Safari
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      drawerEl.addEventListener("click", (e) => {
        if (e.target !== drawerEl) return;
        const r = drawerEl.getBoundingClientRect();
        if (r.top <= e.clientY && e.clientY <= r.top + r.height && r.left <= e.clientX && e.clientX <= r.left + r.width) return;
        drawerEl.close();
      });
    }
    drawerEl.addEventListener("close", () => {
      state.drawer = null;
      render();
    });
    drawerEl.addEventListener("click", onDrawerClick);
    drawerEl.addEventListener("submit", onDrawerSubmit);
    drawerEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.tagName === "INPUT") {
        e.preventDefault();
        if (e.isComposing || e.keyCode === 229) return;
        e.target.form?.requestSubmit();
      }
    });
    document.body.append(drawerEl);
    return drawerEl;
  }

  function closeDrawer() {
    if (drawerEl?.open) drawerEl.close();
    state.drawer = null;
  }

  function openRecordDrawer(id, mode = "peek") {
    const note = state.notes.find((n) => n.id === id);
    if (!note) return;
    state.drawer = { type: state.kind === "note" ? "note" : "todo", id: note.id, mode };
    render();
    renderDrawer();
  }

  function openEventDrawer(ev, isNew = false) {
    state.drawer = { type: "event", id: ev.id || "", isNew, draft: { ...ev } };
    renderDrawer();
  }

  function renderDrawer() {
    const d = ensureDrawer();
    if (!state.drawer) {
      if (d.open) d.close();
      return;
    }

    if (state.drawer.type === "event") {
      const ev = state.drawer.draft;
      const isNew = !!state.drawer.isNew;
      const editable = isNew || ev.editable;
      const sub = `${eventTimeSummary(ev)} · 北京时间`;
      if (!editable) {
        d.innerHTML = `<div class="file-preview-panel" tabindex="-1">
          <header class="file-preview-head">
            <div class="file-preview-title"><span class="file-preview-icon">${IC_CAL}</span><strong id="rt-desk-drawer-title">${esc(ev.title)}</strong></div>
            <div class="file-preview-tools">${btn("关闭", "drawer-close", "btn small ghost")}</div>
            <p class="file-preview-path">${esc(sub)}</p>
            <p class="file-preview-meta">${ev.source === "google" ? "外部日历（只读）" : "Agent 定时任务（只读）"}</p>
          </header>
          <div class="file-preview-body">
            ${ev.note ? `<div class="desk-drawer-prose">${esc(ev.note)}</div>` : '<p class="muted">暂无补充说明</p>'}
            <dl class="desk-drawer-meta"><dt>时间</dt><dd>${esc(sub)}</dd><dt>来源</dt><dd>${ev.source === "google" ? "Google 日历" : "Agent 日历"}</dd></dl>
          </div>
          <div class="file-preview-actions">${btn("关闭", "drawer-close", "btn")}</div>
        </div>`;
        if (!d.open) d.showModal();
        d.querySelector(".file-preview-panel")?.focus();
        return;
      }

      d.innerHTML = `<div class="file-preview-panel" tabindex="-1">
        <header class="file-preview-head">
          <div class="file-preview-title"><span class="file-preview-icon">${IC_CAL}</span><strong id="rt-desk-drawer-title">${isNew ? "新建日程" : "编辑日程"}</strong></div>
          <div class="file-preview-tools">${btn("关闭", "drawer-close", "btn small ghost")}</div>
          <p class="file-preview-path">${esc(sub)}</p>
          <p class="file-preview-meta">${isNew ? "框选 / 快捷创建" : "修改文案与时间"}</p>
        </header>
        <form id="rt-desk-ev-form" class="file-preview-body">
          <div class="desk-field"><label for="desk-ev-title">日程文案</label><input id="desk-ev-title" name="title" type="text" required placeholder="输入日程名称，按 Enter 保存…" value="${esc(ev.title)}"></div>
          <div class="desk-row2">
            <div class="desk-field"><label for="desk-ev-date">开始日期</label><input id="desk-ev-date" name="date" type="date" value="${esc(ev.date)}"></div>
            <div class="desk-field"><label for="desk-ev-enddate">结束日期</label><input id="desk-ev-enddate" name="endDate" type="date" value="${esc(ev.endDate || ev.date)}"></div>
          </div>
          <div class="desk-row3">
            <div class="desk-field"><label for="desk-ev-start">开始时间</label><input id="desk-ev-start" name="start" type="time" step="1800" value="${fmtMin(ev.start)}"></div>
            <div class="desk-field"><label for="desk-ev-end">结束时间</label><input id="desk-ev-end" name="end" type="time" step="1800" value="${fmtMin(ev.end)}"></div>
          </div>
        </form>
        <div class="file-preview-actions">
          <button type="submit" form="rt-desk-ev-form" class="btn primary">${isNew ? "创建日程" : "保存修改"}</button>
          ${btn("取消", "drawer-close", "btn")}
          ${isNew ? "" : btn("删除日程", "ev-delete", "btn ghost btn-danger")}
        </div>
      </div>`;
      if (!d.open) d.showModal();
      const inp = d.querySelector("#desk-ev-title");
      if (inp) { inp.focus(); inp.select(); }
      return;
    }

    const note = state.notes.find((n) => n.id === state.drawer.id);
    if (!note) { closeDrawer(); return; }
    const isTodo = state.drawer.type === "todo";
    const mode = state.drawer.mode;
    const { title } = noteTitleAndBody(note.text);
    const created = noteCreatedInfo(note);
    const cats = noteCategoryLabels(note);
    const sessions = Array.isArray(note.sessions) ? note.sessions : [];
    const headIcon = isTodo ? IC_TODO : IC_NOTE;
    const metaPath = `${isTodo ? "待办" : "笔记"}${cats.length ? ` · ${cats[0]}` : ""} · 创建于 ${created.dateIso} ${created.hm}`;
    const metaRight = `${note.pinned ? "已置顶 · " : ""}${note.done ? "已完成" : note.schedule ? "已排期" : sessions.length ? "已关联会话" : `${String(note.text || "").length} 字`}`;
    const pinTool = btn(
      `${IC_PIN}${note.pinned ? "已置顶" : "置顶"}`,
      "drawer-pin",
      `btn small ghost desk-drawer-pin${note.pinned ? " is-pinned" : ""}`,
      `aria-pressed="${Boolean(note.pinned)}" title="${note.pinned ? "点击取消置顶" : "置顶到列表顶部"}"`
    );
    const toolsHtml = `${pinTool}${mode !== "edit" ? btn("复制", "drawer-copy", "btn small ghost") + btn("编辑", "drawer-mode:edit", "btn small ghost") : btn("预览", "drawer-mode:peek", "btn small ghost")}${btn("关闭", "drawer-close", "btn small ghost")}`;

    let bodyHtml = "";
    if (mode === "edit") {
      bodyHtml = `<form id="rt-desk-rec-form" class="desk-field"><label for="desk-rec-text">正文内容</label><textarea id="desk-rec-text" name="text" required>${esc(note.text || "")}</textarea></form>`;
    } else {
      let planText = "尚未排期";
      if (note.schedule?.start) {
        const sp = bjParts(note.schedule.start);
        planText = `${sp.m} 月 ${sp.d} 日${note.schedule.allDay ? " 全天" : ` ${pad2(sp.hh)}:${pad2(sp.mm)}`}`;
      }
      bodyHtml = `<div class="desk-drawer-prose">${esc(note.text || "")}</div>
        <dl class="desk-drawer-meta">
          <dt>创建时间</dt><dd>${esc(`${created.dateIso} ${created.hm}（${created.dayPrimary}）`)}</dd>
          <dt>置顶状态</dt><dd>${note.pinned ? "已置顶（固定在列表顶部）" : "未置顶"}</dd>
          <dt>分类</dt><dd>${esc(cats.join("、") || "未分类")}</dd>
          ${isTodo ? `<dt>排期状态</dt><dd>${esc(planText)}</dd>` : ""}
          <dt>关联对话</dt><dd>${sessions.length ? sessions.map((s) => `<button type="button" class="desk-drawer-link" data-act="open-session:${esc(s.id)}">${esc(s.title || s.id)}</button>`).join(" · ") : "未关联"}</dd>
        </dl>`;
    }

    let footHtml = "";
    if (mode === "edit") {
      footHtml = `<button type="submit" form="rt-desk-rec-form" class="btn primary">保存修改</button>${btn("取消", "drawer-mode:peek", "btn")}`;
    } else if (isTodo) {
      footHtml = `${!note.done ? btn(note.schedule ? "查看日程" : "安排时间", "rec-plan", "btn primary") : ""}${btn("发起对话", "rec-talk", "btn")}${btn(note.done ? "取消完成" : "标记完成", "rec-done", "btn")}${note.schedule ? btn("撤回排期", "rec-unplan", "btn ghost") : ""}`;
    } else {
      footHtml = `${btn("发起对话", "rec-talk", "btn primary")}${btn("编辑笔记", "drawer-mode:edit", "btn")}${btn("复制全文", "drawer-copy", "btn ghost")}`;
    }

    d.innerHTML = `<div class="file-preview-panel" tabindex="-1">
      <header class="file-preview-head">
        <div class="file-preview-title"><span class="file-preview-icon">${headIcon}</span><strong id="rt-desk-drawer-title">${esc(title)}</strong></div>
        <div class="file-preview-tools">${toolsHtml}</div>
        <p class="file-preview-path">${esc(metaPath)}</p>
        <p class="file-preview-meta">${esc(metaRight)}</p>
      </header>
      <div class="file-preview-body">${bodyHtml}</div>
      <div class="file-preview-actions">${footHtml}</div>
    </div>`;

    if (!d.open) d.showModal();
    if (mode === "edit") d.querySelector("#desk-rec-text")?.focus();
    else d.querySelector(".file-preview-panel")?.focus();
  }

  async function onDrawerSubmit(e) {
    e.preventDefault();
    if (e.target.id === "rt-desk-ev-form" && state.drawer?.type === "event") {
      const fd = new FormData(e.target);
      const title = String(fd.get("title") || "").trim();
      if (!title) return;
      const date = String(fd.get("date") || todayIso());
      let endDate = String(fd.get("endDate") || date);
      if (endDate < date) endDate = date;
      const st = parseTime(fd.get("start"));
      const en = Math.max(st + 30, parseTime(fd.get("end")));
      const allDay = endDate > date;
      const schedule = buildSchedulePayload(date, endDate, st, en, allDay);
      try {
        if (state.drawer.isNew) {
          const created = await callApi("/api/notes", {
            method: "POST",
            body: JSON.stringify({ text: title, kind: "event", schedule, timeZone: TZ }),
          });
          if (created?.id) {
            state.lastUndo = { type: "delete-created", noteId: created.id, label: `已新建日程：${title}` };
          }
        } else if (state.drawer.draft.noteId) {
          await callApi(`/api/notes/${encodeURIComponent(state.drawer.draft.noteId)}`, {
            method: "PATCH",
            body: JSON.stringify({ text: title, schedule, timeZone: TZ }),
          });
          state.lastUndo = { type: "patch-text", noteId: state.drawer.draft.noteId, text: state.drawer.draft.title, label: `已修改日程：${title}` };
        }
        syncGlobalCaches();
        closeDrawer();
        await loadData(true);
      } catch (err) {
        state.error = err?.message || "保存日程失败";
        closeDrawer();
        render();
      }
      return;
    }
    if (e.target.id === "rt-desk-rec-form" && state.drawer) {
      const fd = new FormData(e.target);
      const text = String(fd.get("text") || "").trim();
      const note = state.notes.find((n) => n.id === state.drawer.id);
      if (!note || !text) return;
      try {
        const updated = await callApi(`/api/notes/${encodeURIComponent(note.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ text, timeZone: TZ }),
        });
        if (updated) Object.assign(note, updated);
        else note.text = text;
        syncGlobalCaches();
        state.drawer.mode = "peek";
        renderDrawer();
        render();
      } catch (err) {
        state.error = err?.message || "保存失败";
        render();
      }
    }
  }

  function startConversationFromNote(note) {
    closeDrawer();
    close(false);
    if (typeof window.noteStartConversation === "function") {
      window.noteStartConversation(note);
      return;
    }
    if (typeof window.rtStartNewSession === "function") {
      const kindLbl = noteKindOf(note) === "note" ? "笔记" : "待办";
      window.rtStartNewSession(`关于这条${kindLbl}：\n${note.text || ""}`, { noteId: note.id });
    }
  }

  async function onDrawerClick(e) {
    const el = e.target.closest("[data-act]");
    if (!el) return;
    const idx = el.dataset.act.indexOf(":");
    const a = idx < 0 ? el.dataset.act : el.dataset.act.slice(0, idx);
    const v = idx < 0 ? "" : el.dataset.act.slice(idx + 1);

    if (a === "drawer-close") return closeDrawer();
    if (a === "drawer-mode") {
      if (state.drawer) { state.drawer.mode = v; renderDrawer(); }
      return;
    }
    if (a === "open-session" && v) {
      closeDrawer();
      close(false);
      location.hash = `#/rt/${encodeURIComponent(v)}`;
      return;
    }
    if (a === "ev-delete" && state.drawer?.type === "event" && state.drawer.draft.noteId) {
      const id = state.drawer.draft.noteId;
      closeDrawer();
      await mutateDeleteNote(id);
      return;
    }
    const note = state.drawer ? state.notes.find((n) => n.id === state.drawer.id) : null;
    if (!note) return;
    if (a === "drawer-pin") return mutatePin(note);
    if (a === "rec-done") return mutateDone(note);
    if (a === "rec-talk") return startConversationFromNote(note);
    if (a === "drawer-copy") {
      navigator.clipboard?.writeText(note.text || "").then(() => { el.textContent = "已复制"; }).catch(() => { el.textContent = "请手动复制"; });
      return;
    }
    if (a === "rec-plan") {
      closeDrawer();
      state.pickTodoId = note.id;
      open("event");
      return;
    }
    if (a === "rec-unplan") {
      try {
        const updated = await callApi(`/api/notes/${encodeURIComponent(note.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ schedule: null, timeZone: TZ }),
        });
        if (updated) Object.assign(note, updated);
        else delete note.schedule;
        syncGlobalCaches();
        renderDrawer();
        render();
      } catch (err) {
        state.error = err?.message || "撤回排期失败";
        render();
      }
    }
  }

  /* ------------------------------ 日历指针交互绑定 ------------------------------ */
  function bindCalendarInteractions() {
    if (!deskEl || state.kind !== "event") return;
    if (state.calView === "week") {
      // 通过 CSSOM 应用位置与高度，遵循站点严格 CSP（style-src 'self'，禁止 HTML 内联 style 属性）
      deskEl.querySelectorAll(".desk-cal-event[data-top], .desk-now-line[data-top]").forEach((el) => {
        el.style.top = `${Number(el.dataset.top) || 0}px`;
        if (el.dataset.height) el.style.height = `${Number(el.dataset.height) || 28}px`;
      });
      deskEl.querySelectorAll(".desk-day-col").forEach((col) => {
        const iso = col.dataset.colDate;
        col.addEventListener("pointerdown", (e) => {
          if (e.button !== 0 || e.target.closest(".desk-cal-event")) return;
          const rect = col.getBoundingClientRect();
          const snapMin = (y) => {
            const raw = HOUR_START * 60 + ((y - rect.top) / HOUR_PX) * 60;
            return Math.max(HOUR_START * 60, Math.min(HOUR_END * 60 - 30, Math.round(raw / 30) * 30));
          };
          const startM = snapMin(e.clientY);
          let curEndM = Math.min(HOUR_END * 60, startM + 60);
          const ghost = document.createElement("div");
          ghost.className = "desk-sel-draft";
          const paint = (a, b) => {
            const lo = Math.min(a, b);
            const hi = Math.max(lo + 30, Math.max(a, b));
            ghost.style.top = `${((lo - HOUR_START * 60) / 60) * HOUR_PX}px`;
            ghost.style.height = `${((hi - lo) / 60) * HOUR_PX}px`;
            ghost.textContent = `${fmtMin(lo)} – ${fmtMin(hi)} 新建日程`;
          };
          paint(startM, curEndM);
          col.append(ghost);
          let moved = false;
          const onMove = (mv) => {
            if (Math.abs(mv.clientY - e.clientY) > 6) moved = true;
            const m2 = Math.max(HOUR_START * 60, Math.min(HOUR_END * 60, Math.round((HOUR_START * 60 + ((mv.clientY - rect.top) / HOUR_PX) * 60) / 30) * 30));
            curEndM = m2 === startM ? Math.min(HOUR_END * 60, startM + 60) : m2;
            paint(startM, curEndM);
          };
          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            ghost.remove();
            const lo = Math.min(startM, curEndM);
            const hi = moved ? Math.max(lo + 30, Math.max(startM, curEndM)) : Math.min(HOUR_END * 60, startM + 60);
            openEventDrawer({ id: "", noteId: "", source: "pi", editable: true, title: "", date: iso, endDate: iso, start: lo, end: hi, allDay: false }, true);
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        });

        col.addEventListener("dragover", (e) => {
          if (!state.dragEventId && !state.dragTodoId) return;
          e.preventDefault();
          col.classList.add("drop-over");
          const rect = col.getBoundingClientRect();
          const startM = Math.max(HOUR_START * 60, Math.min(HOUR_END * 60 - 30, Math.round((HOUR_START * 60 + ((e.clientY - rect.top) / HOUR_PX) * 60) / 30) * 30));
          let g = col.querySelector(".desk-drop-ghost");
          if (!g) { g = document.createElement("div"); g.className = "desk-drop-ghost"; col.append(g); }
          const ev = state.dragEventId ? state.calEvents.find((x) => x.id === state.dragEventId) : null;
          const dur = ev ? Math.max(30, ev.end - ev.start) : 60;
          const hi = Math.min(HOUR_END * 60, startM + dur);
          g.style.top = `${((startM - HOUR_START * 60) / 60) * HOUR_PX}px`;
          g.style.height = `${Math.max(28, ((hi - startM) / 60) * HOUR_PX)}px`;
          g.textContent = `${fmtMin(startM)} – ${fmtMin(hi)}`;
        });
        col.addEventListener("dragleave", (e) => {
          if (!col.contains(e.relatedTarget)) { col.classList.remove("drop-over"); col.querySelector(".desk-drop-ghost")?.remove(); }
        });
        col.addEventListener("drop", (e) => {
          e.preventDefault();
          col.classList.remove("drop-over");
          col.querySelector(".desk-drop-ghost")?.remove();
          const rect = col.getBoundingClientRect();
          const startM = Math.max(HOUR_START * 60, Math.min(HOUR_END * 60 - 30, Math.round((HOUR_START * 60 + ((e.clientY - rect.top) / HOUR_PX) * 60) / 30) * 30));
          if (state.dragEventId) {
            const ev = state.calEvents.find((x) => x.id === state.dragEventId);
            if (ev && ev.editable) {
              const dur = Math.max(30, ev.end - ev.start);
              const hi = Math.min(HOUR_END * 60, startM + dur);
              void updateEventTime(ev, iso, iso, startM, hi, `已调整时间：${ev.title} → ${fmtDateCN(iso)} ${fmtMin(startM)}–${fmtMin(hi)}`);
            }
          } else if (state.dragTodoId) {
            void scheduleTodo(state.dragTodoId, iso, startM);
          }
          state.dragEventId = "";
          state.dragTodoId = "";
        });
      });

      deskEl.querySelectorAll("[data-resize-ev]").forEach((handle) => {
        handle.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          e.preventDefault();
          const ev = state.calEvents.find((x) => x.id === handle.dataset.resizeEv);
          if (!ev || !ev.editable) return;
          const card = handle.closest(".desk-cal-event");
          const col = card.closest(".desk-day-col");
          const rect = col.getBoundingClientRect();
          const prevEnd = ev.end;
          let liveEnd = ev.end;
          const onMove = (mv) => {
            liveEnd = Math.max(ev.start + 30, Math.min(HOUR_END * 60, Math.round((HOUR_START * 60 + ((mv.clientY - rect.top) / HOUR_PX) * 60) / 30) * 30));
            card.style.height = `${((liveEnd - ev.start) / 60) * HOUR_PX}px`;
            const tm = card.querySelector(".desk-cal-event-time");
            if (tm) tm.textContent = `${fmtMin(ev.start)} – ${fmtMin(liveEnd)}`;
          };
          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            if (liveEnd !== prevEnd) {
              void updateEventTime(ev, ev.date, ev.endDate, ev.start, liveEnd, `已调整时长：${ev.title} → ${fmtMin(ev.start)}–${fmtMin(liveEnd)}`);
            }
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        });
      });

      deskEl.querySelectorAll(".desk-cal-event").forEach((card) => {
        const evId = card.dataset.evId;
        card.addEventListener("click", (e) => {
          if (e.target.closest(".desk-cal-event-inline") || e.target.closest(".desk-cal-event-resize")) return;
          const ev = state.calEvents.find((x) => x.id === evId);
          if (ev) openEventDrawer(ev, false);
        });
        card.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          const ev = state.calEvents.find((x) => x.id === evId);
          if (!ev || !ev.editable) return;
          const tEl = card.querySelector(".desk-cal-event-title");
          if (!tEl) return;
          const inp = document.createElement("input");
          inp.type = "text";
          inp.className = "desk-cal-event-inline";
          inp.value = ev.title;
          tEl.replaceWith(inp);
          inp.focus();
          inp.select();
          let done = false;
          const commit = () => {
            if (done) return;
            done = true;
            const v = inp.value.trim();
            if (v && v !== ev.title) void updateEventText(ev, v);
            else render();
          };
          inp.addEventListener("keydown", (ke) => {
            if (ke.key === "Enter") {
              ke.preventDefault();
              if (ke.isComposing || ke.keyCode === 229) return;
              commit();
            }
            if (ke.key === "Escape") { done = true; ke.stopPropagation(); render(); }
          });
          inp.addEventListener("blur", commit);
        });
      });
    } else {
      let selStart = "";
      let selEnd = "";
      const paintRange = () => {
        const lo = selStart && selEnd ? (selStart < selEnd ? selStart : selEnd) : "";
        const hi = selStart && selEnd ? (selStart > selEnd ? selStart : selEnd) : "";
        deskEl.querySelectorAll(".desk-month-cell").forEach((c) => {
          const iso = c.dataset.cellDate;
          c.classList.toggle("range-sel", Boolean(lo && iso >= lo && iso <= hi));
        });
      };
      deskEl.querySelectorAll(".desk-month-cell").forEach((cell) => {
        const iso = cell.dataset.cellDate;
        cell.addEventListener("pointerdown", (e) => {
          if (e.button !== 0 || e.target.closest(".desk-month-chip") || e.target.closest(".desk-month-add")) return;
          selStart = iso;
          selEnd = iso;
          paintRange();
          const onOver = (ev) => {
            const c = ev.target.closest?.(".desk-month-cell");
            if (c) { selEnd = c.dataset.cellDate; paintRange(); }
          };
          const onUp = () => {
            window.removeEventListener("pointerover", onOver);
            window.removeEventListener("pointerup", onUp);
            const lo = selStart < selEnd ? selStart : selEnd;
            const hi = selStart > selEnd ? selStart : selEnd;
            selStart = "";
            selEnd = "";
            paintRange();
            openEventDrawer({ id: "", noteId: "", source: "pi", editable: true, title: "", date: lo, endDate: hi, start: 10 * 60, end: 11 * 60, allDay: hi > lo }, true);
          };
          window.addEventListener("pointerover", onOver);
          window.addEventListener("pointerup", onUp);
        });
        cell.addEventListener("dragover", (e) => {
          if (!state.dragEventId && !state.dragTodoId) return;
          e.preventDefault();
          cell.classList.add("drop-over");
        });
        cell.addEventListener("dragleave", () => cell.classList.remove("drop-over"));
        cell.addEventListener("drop", (e) => {
          e.preventDefault();
          cell.classList.remove("drop-over");
          if (state.dragEventId) {
            const ev = state.calEvents.find((x) => x.id === state.dragEventId);
            if (ev && ev.editable) {
              const spanDays = Math.max(0, Math.round((Date.parse(ev.endDate || ev.date) - Date.parse(ev.date)) / 86_400_000));
              const nextEnd = addDays(iso, spanDays);
              void updateEventTime(ev, iso, nextEnd, ev.start, ev.end, `已改期：${ev.title} → ${fmtDateCN(iso)}`);
            }
          } else if (state.dragTodoId) {
            void scheduleTodo(state.dragTodoId, iso, 10 * 60);
          }
          state.dragEventId = "";
          state.dragTodoId = "";
        });
      });
    }
  }

  /* ------------------------------ DOM 挂载与事件委托 ------------------------------ */
  function syncQuickTabs() {
    document.querySelectorAll(".rt-quick-row .rt-quick-tab").forEach((b) => {
      b.setAttribute("aria-pressed", String(!!state.kind && b.dataset.quickKind === state.kind));
    });
  }

  function ensureDeskElement() {
    if (deskEl) return deskEl;
    deskEl = document.createElement("section");
    deskEl.id = "rt-desk";
    deskEl.setAttribute("aria-label", "桌面日程、待办与笔记工作台");

    deskEl.addEventListener("input", (e) => {
      if (e.target.type === "search" && (state.kind === "todo" || state.kind === "note")) {
        state.filters[state.kind].q = e.target.value;
        const box = deskEl.querySelector(".desk-scroll");
        if (box) box.innerHTML = renderTimelineRows();
      }
    });

    deskEl.addEventListener("dragstart", (e) => {
      const evEl = e.target.closest("[data-ev-id]");
      if (evEl) {
        state.dragEventId = evEl.dataset.evId;
        evEl.classList.add("dragging");
        e.dataTransfer?.setData("text/plain", state.dragEventId);
        return;
      }
      const tdEl = e.target.closest("[data-drag-todo]");
      if (tdEl) {
        state.dragTodoId = tdEl.dataset.dragTodo;
        e.dataTransfer?.setData("text/plain", state.dragTodoId);
      }
    });

    deskEl.addEventListener("dragend", (e) => {
      e.target.closest?.(".dragging")?.classList.remove("dragging");
      deskEl.querySelectorAll(".drop-over").forEach((x) => x.classList.remove("drop-over"));
      deskEl.querySelectorAll(".desk-drop-ghost").forEach((x) => x.remove());
      state.dragEventId = "";
      state.dragTodoId = "";
    });

    deskEl.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.classList?.contains("desk-openrow")) {
        e.preventDefault();
        openRecordDrawer(e.target.dataset.act.slice(5), "peek");
      }
    });

    deskEl.addEventListener("click", (e) => {
      const el = e.target.closest("[data-act]");
      if (!el) return;
      const idx = el.dataset.act.indexOf(":");
      const a = idx < 0 ? el.dataset.act : el.dataset.act.slice(0, idx);
      const v = idx < 0 ? "" : el.dataset.act.slice(idx + 1);

      if (a === "close") return close(true);
      if (a === "retry") return void loadData(false);
      if (a === "view") { state.calView = v === "month" ? "month" : "week"; state.lastUndo = null; render(); void loadData(true); return; }
      if (a === "cal-prev") { if (state.calView === "week") state.weekOffset--; else state.monthOffset--; render(); void loadData(true); return; }
      if (a === "cal-next") { if (state.calView === "week") state.weekOffset++; else state.monthOffset++; render(); void loadData(true); return; }
      if (a === "cal-today") { state.weekOffset = 0; state.monthOffset = 0; render(); void loadData(true); return; }
      if (a === "new-event") return openEventDrawer({ id: "", noteId: "", source: "pi", editable: true, title: "", date: todayIso(), endDate: todayIso(), start: 14 * 60, end: 15 * 60, allDay: false }, true);
      if (a === "quick-day") return openEventDrawer({ id: "", noteId: "", source: "pi", editable: true, title: "", date: v, endDate: v, start: 10 * 60, end: 11 * 60, allDay: false }, true);
      if (a === "open-ev") { const ev = state.calEvents.find((x) => x.id === v); if (ev) openEventDrawer(ev, false); return; }
      if (a === "pick-todo") { state.pickTodoId = v; render(); return; }
      if (a === "cal-undo") return void runUndo();
      if (a === "todo-tab") { state.todoTab = Number(v) || 0; render(); return; }
      if (a === "toggle-facets") { state.filters[state.kind].open = !state.filters[state.kind].open; render(); return; }
      if (a === "cat") { state.filters[state.kind].cat = v; render(); return; }
      if (a === "link") { state.filters[state.kind].link = Number(v) || 0; render(); return; }
      if (a === "clear-facets") { state.filters[state.kind].cat = ""; state.filters[state.kind].link = 0; render(); return; }
      if (a === "reset-facets") { state.filters[state.kind].cat = ""; state.filters[state.kind].link = 0; state.filters[state.kind].q = ""; state.todoTab = 0; render(); return; }
      if (a === "more") { e.stopPropagation(); state.openMoreId = state.openMoreId === v ? "" : v; render(); return; }
      if (a === "toggle-pin") { e.stopPropagation(); const n = state.notes.find((x) => x.id === v); if (n) void mutatePin(n); return; }
      if (a === "toggle-done") { e.stopPropagation(); const n = state.notes.find((x) => x.id === v); if (n) void mutateDone(n); return; }
      if (a === "delete-rec") { e.stopPropagation(); void mutateDeleteNote(v); return; }
      if (a === "talk") { e.stopPropagation(); const n = state.notes.find((x) => x.id === v); if (n) startConversationFromNote(n); return; }
      if (a === "peek" || a === "edit") { state.openMoreId = ""; openRecordDrawer(v, a); }
    });

    return deskEl;
  }

  function render() {
    const layout = document.querySelector(".rt-layout");
    syncQuickTabs();
    if (!layout) return;
    if (!state.kind || PHONE_MQ.matches) {
      layout.classList.remove("rt-desk-open");
      deskEl?.remove();
      return;
    }
    const el = ensureDeskElement();
    layout.classList.add("rt-desk-open");
    if (el.parentElement !== layout) layout.append(el);
    el.innerHTML =
      renderHeading() +
      (state.kind === "event"
        ? renderCalSubbar() + (state.calView === "week" ? renderWeekCalendar() : renderMonthCalendar())
        : renderRecordsView());
    bindCalendarInteractions();
  }

  function open(kind) {
    if (PHONE_MQ.matches) {
      window.piNavMode?.openQuick?.(kind);
      return false;
    }
    const layout = document.querySelector(".rt-layout");
    if (!layout) {
      // PC 上不在会话工作台（如新建会话页）：换到会话页再打开，大类不丢；留着历史，返回能回到原页。
      return show(kind, window.piNotesDeskHash?.() || "#/rt", (dest) => { location.hash = dest; });
    }
    state.kind = kind;
    state.openMoreId = "";
    state.error = "";
    closeDrawer();
    render();
    void loadData(false);
    return true;
  }

  function toggle(kind) {
    if (state.kind === kind && !PHONE_MQ.matches) {
      close(true);
      return false;
    }
    return open(kind);
  }

  function close(restoreFocus = false) {
    const prev = state.kind;
    state.kind = "";
    state.openMoreId = "";
    closeDrawer();
    render();
    if (restoreFocus && prev) {
      document.querySelector(`.rt-quick-row .rt-quick-tab[data-quick-kind="${prev}"]`)?.focus();
    }
  }

  /**
   * 从会话页以外的地方打开工作台（Dock 待办图标、#/notes 链接）：先记下大类，
   * 地址换到会话页（target）后由 renderRtWorkbench → mount() 挂上并读数据。已在会话页时直接打开。
   * navigate：怎么换地址（Dock 点击走路由栈的 tab 切换）；不给就 replace——#/notes 链接这一条不留在历史里。
   */
  function show(kind, target = "#/rt", navigate = null) {
    if (PHONE_MQ.matches) return false;
    if (location.hash === target && document.querySelector(".rt-layout")) return open(kind), true;
    state.kind = kind;
    state.openMoreId = "";
    state.error = "";
    state.needsLoad = true;
    state.arriving = true;
    closeDrawer();
    if (typeof navigate === "function") navigate(target);
    else location.replace(target);
    return true;
  }

  function mount(layout) {
    state.arriving = false;
    if (!state.kind || PHONE_MQ.matches || !layout) return null;
    layout.classList.add("rt-desk-open");
    const el = ensureDeskElement();
    layout.append(el);
    render();
    if (state.needsLoad) {
      state.needsLoad = false;
      void loadData(false);
    }
    return el;
  }

  // 全局 Esc / 菜单外部点击 / 切会话 / 缩成手机宽
  document.addEventListener("keydown", (e) => {
    if (!state.kind) return;
    if (drawerEl?.open) return;
    if (e.target.closest?.(".desk-cal-event-inline")) return;
    if (e.key === "Escape" && !e.isComposing) {
      if (state.openMoreId) { state.openMoreId = ""; render(); return; }
      close(true);
    }
  });

  document.addEventListener("click", (e) => {
    if (state.openMoreId && !e.target.closest?.(".desk-more")) {
      state.openMoreId = "";
      render();
    }
    if (state.kind && e.target.closest?.(".rt-list .rt-item, .rt-list .rt-new-btn")) {
      close(false);
    }
  });

  PHONE_MQ.addEventListener?.("change", () => {
    if (PHONE_MQ.matches && state.kind) close(false);
  });

  window.addEventListener("hashchange", () => {
    if (state.arriving && location.hash.startsWith("#/rt")) return;
    state.arriving = false;
    if (state.kind && !location.hash.startsWith("#/rt")) close(false);
  });

  window.piRtDesk = {
    open,
    show,
    toggle,
    close,
    mount,
    activeKind: () => (PHONE_MQ.matches ? "" : state.kind),
    refresh: () => void loadData(true),
  };
})();
