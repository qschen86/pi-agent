// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
/* Room detail and creation definitions; effects belong to the active room route. */

/** 群详情抽屉：手机从底部弹出，电脑从右侧滑出；成员 / 群设置两个页签。共识板单独放在顶栏导航胶囊里。 */
const ROOM_DETAIL_TABS = [["members", _t("成员")], ["settings", _t("群设置")]];
function roomDetailsTab() {
  const r = ui.room;
  if (!ROOM_DETAIL_TABS.some(([k]) => k === r.detailTab)) r.detailTab = "members";
  return r.detailTab;
}
/** 顶栏导航胶囊：群详情（成员 / 设置）；共识入口在讨论区右侧的轮次导航胶囊里 */
function roomNavPill() {
  return h("span", { class: "room-nav-pill" },
    rtHeadPill(_t("群导航"), [h("button", { type: "button", class: "room-nav-seg", "aria-haspopup": "dialog", onclick: () => roomDetailsOpen() }, _t("群详情"))]));
}
function roomDetailsTabs() {
  const tab = roomDetailsTab();
  return h("div", { class: "rt-tabs room-details-tabs", role: "tablist", "aria-label": _t("群详情分类") }, ROOM_DETAIL_TABS.map(([k, label]) =>
    h("button", { type: "button", role: "tab", class: `rt-tab${tab === k ? " active" : ""}`, "aria-selected": String(tab === k), onclick: () => { ui.room.detailTab = k; renderMain(); roomDetailsSync(); } }, label)));
}
function roomDetailsDialog() { return document.querySelector(".room-details"); }
function roomDetailsOpen(tab) {
  const r = ui.room, v = r.view; if (!v) return;
  if (tab && ROOM_DETAIL_TABS.some(([k]) => k === tab)) r.detailTab = tab;
  roomBoardDialog()?.close();
  r.detailsOpen = true;
  roomDetailsDialog()?.remove();
  const dialog = h("dialog", { class: "pi-sheet room-details", "aria-label": _t("群详情"), closedby: "any", onclose: () => { ui.room.detailsOpen = false; dialog.remove(); } },
    h("div", { class: "pi-sheet-handle", "aria-hidden": "true" }),
    h("div", { class: "pi-sheet-head" }, h("strong", {}, _t("群详情")), h("button", { type: "button", class: "btn small", "aria-label": _t("关闭群详情"), onclick: () => dialog.close() }, _t("关闭"))),
    roomDetailsTabs(),
    h("div", { class: "pi-sheet-body room-details-body" }, roomSide(v)));
  document.body.append(dialog); dialog.showModal();
}
/** 弹层在 #main 外：页面重绘后同步一次内容；正在输入时不打断 */
function roomDetailsSync() {
  const v = ui.room.view, live = v && ui.view === "rt-room";
  for (const dialog of [roomDetailsDialog(), roomBoardDialog()]) {
    if (!dialog) continue;
    if (!live) { dialog.close(); continue; }
    const active = document.activeElement;
    if (dialog.contains(active) && active.matches("input, select, textarea")) continue;
    const isDetails = dialog.classList.contains("room-details");
    const tabs = isDetails ? dialog.querySelector(".room-details-tabs") : null;
    const body = dialog.querySelector(isDetails ? ".room-details-body" : ".room-board-body");
    if (isDetails && tabs) tabs.replaceWith(roomDetailsTabs());
    if (body) { const keep = body.scrollTop; body.replaceChildren(isDetails ? roomSide(v) : roomBoard(v, { sheet: true })); body.scrollTop = keep; }
  }
}
const ROOM_DELIVERY = { queued: _t("排队中"), dispatching: _t("投递中"), running: _t("回复中"), completed: _t("已回复"), failed: _t("投递失败"), unknown: _t("结果未知"), cancelled: _t("已取消") };
/** 长回复先折叠：按字数或行数（列表、表格行数多时渲染很高） */
const roomIsLong = (text) => text.length > 1200 || text.split("\n").length > 24;
// 局域网 http（非安全上下文）没有 crypto.randomUUID，退回 getRandomValues。
function roomKey() { return `room-${(globalThis.crypto?.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("")).replace(/-/g, "")}`; }
function roomDraftChanged() { ui.room.key = null; if (ui.room.id) try { sessionStorage.setItem(`pi-room-draft:${ui.room.id}`, JSON.stringify(ui.room.draft)); } catch { /* Keep the in-memory draft. */ } }
/** 群聊成员当前未结束的投递状态（优先用服务端字段，旧数据回退看消息投递列表和待投递计数）。 */
function roomMemberDelivery(v, m) {
  if (!m || m.removedAt || v?.room?.archived) return undefined;
  if (["running", "dispatching", "queued"].includes(m.roomDelivery)) return m.roomDelivery;
  let state;
  for (const msg of v?.messages || []) {
    for (const d of msg.deliveries || []) {
      if (d.memberId !== m.memberId) continue;
      if (d.status === "running") return "running";
      if (d.status === "dispatching") state = "dispatching";
      else if (d.status === "queued" && !state) state = "queued";
    }
  }
  return state || (m.pendingDeliveries > 0 ? "queued" : undefined);
}
function roomSyncEntryFromMember(e, v, m) {
  let changed = false;
  const set = (k, val) => {
    if (JSON.stringify(e[k]) === JSON.stringify(val)) return;
    e[k] = val; changed = true;
  };
  const del = (k) => {
    if (!(k in e)) return;
    delete e[k]; changed = true;
  };
  if (v.room.title) set("roomTitle", v.room.title);
  const s = m.session;
  const archived = !!(v.room.archived || s?.archived);
  if (archived) set("archived", true); else del("archived");
  if (m.removedAt) set("removedAt", m.removedAt); else del("removedAt");
  const delivery = roomMemberDelivery(v, m);
  if (delivery) set("roomDelivery", delivery); else del("roomDelivery");
  if (s) {
    const turns = Array.isArray(s.turns) ? s.turns : null;
    const last = turns?.at(-1);
    const pending = !!(last?.completionPending && !s.conflict && !archived);
    const status = pending ? "running" : s.status;
    if (status) set("status", status);
    const reason = pending ? (last.statusReason || _t("正在检查并补齐本轮交付")) : s.statusReason;
    if (reason) set("statusReason", reason); else del("statusReason");
    const model = s.effectiveModel || s.requestedModel || m.binding?.model;
    if (model) set("model", model);
    const at = typeof s.lastActivityAt === "string" ? s.lastActivityAt : s.lastActivityAt?.at;
    if (at) set("lastActivityAt", at);
    if (turns) {
      if (last) {
        const nextTurn = {
          turnNo: last.displayTurnNo ?? last.turnNo,
          status: pending ? "running" : last.status,
          ...(last.startedAt ? { startedAt: last.startedAt } : {}),
          ...(!pending && last.endedAt ? { endedAt: last.endedAt } : {})
        };
        if (e.latestTurn?.queuedAt && nextTurn.status === "queued" && e.latestTurn.turnNo === nextTurn.turnNo) nextTurn.queuedAt = e.latestTurn.queuedAt;
        set("latestTurn", nextTurn);
      } else del("latestTurn");
      const lastEnded = [...turns].reverse().find((t) => !t.completionPending && t.endedAt);
      if (lastEnded?.endedAt) set("lastTurnEndedAt", lastEnded.endedAt);
    }
  }
  if (Array.isArray(m.approvals)) {
    const pendingApprovals = m.approvals.filter((a) => !a.state || a.state === "pending");
    set("pendingApprovals", pendingApprovals.length);
    if (e.status === "waiting-input" && pendingApprovals.some((a) => a.kind === "question")) set("waitingChoice", "question");
    else if (e.waitingChoice === "question") del("waitingChoice");
  }
  return changed;
}
/** 群聊详情拿到服务端确认快照后，原地同步左侧列表与顶部运行角标，不等待目录轮询。 */
function roomSyncDirectoryFromView(v) {
  if (!v?.room?.roomId || !Array.isArray(v.members) || typeof ui === "undefined" || !ui.rt) return false;
  const bySession = new Map(v.members.filter((m) => m?.platformSessionId).map((m) => [m.platformSessionId, m]));
  if (!bySession.size) return false;
  const dirEntries = Array.isArray(ui.rt.dir?.entries) ? ui.rt.dir.entries : null;
  const notifEntries = Array.isArray(ui.rt.notifications) ? ui.rt.notifications : null;
  const lists = new Set([dirEntries, notifEntries].filter(Boolean));
  let dirChanged = false;
  for (const list of lists) {
    let listChanged = false;
    for (const e of list) {
      if (!e || e.roomRef?.roomId !== v.room.roomId) continue;
      const member = bySession.get(e.id);
      if (!member) continue;
      if (roomSyncEntryFromMember(e, v, member)) listChanged = true;
    }
    if (listChanged && list === dirEntries) dirChanged = true;
  }
  if (dirChanged && typeof rtRenderListOnly === "function") rtRenderListOnly();
  return dirChanged;
}
function roomConnect(id, gen, legacy = false) {
  const r = ui.room;
  if(!legacy&&r.view&&roomCurrent(id,gen)&&typeof sessionLiveConnect==='function'){
    roomStop();void sessionLiveConnect().then(ok=>{if(!ok&&roomCurrent(id,gen))roomConnect(id,gen,true);}).catch(()=>{if(roomCurrent(id,gen))roomConnect(id,gen,true);});return;
  }
  if (r.es || !roomCurrent(id, gen) || !r.view) return;
  const es = new EventSource(`/api/runtime/stream?room=${encodeURIComponent(id)}`); r.es = es;
  try {window.piTelemetry?.trackStream?.(es);} catch {}
  const soon = () => {
    if (!roomCurrent(id, gen) || r.es !== es) return;
    clearTimeout(r.timer); r.timer = setTimeout(() => {
      if (roomCurrent(id, gen) && r.es === es) void roomRefresh().catch(() => {});
    }, 120);
  };
  let dirTimer = null, dirWaitSince = null;
  const dirSoon = () => {
    if (!roomCurrent(id, gen) || r.es !== es || typeof rtLoadDir !== "function") return;
    if (ui.rt) { ui.rt.dirDirty = true; ui.rt.dirNotice = (ui.rt.dirNotice || 0) + 1; }
    if (typeof rtDirectoryVisible === "function" && !rtDirectoryVisible()) return;
    const now = Date.now();
    if (dirWaitSince == null) dirWaitSince = now;
    const wait = Math.max(0, Math.min(400, 1000 - (now - dirWaitSince)));
    clearTimeout(dirTimer);
    dirTimer = setTimeout(() => {
      dirTimer = null; dirWaitSince = null;
      if (roomCurrent(id, gen) && r.es === es) void rtLoadDir().then(() => { if (typeof rtRenderListOnly === "function") rtRenderListOnly(); });
    }, wait);
  };
  r.dirTimerCleanup = () => { clearTimeout(dirTimer); dirTimer = null; dirWaitSince = null; };
  for (const event of ['room-message', 'member-status', 'delivery', 'approvals', 'ready', 'gap']) es.addEventListener(event, soon);
  for (const event of ['directory', 'session', 'ready']) es.addEventListener(event, dirSoon);
  es.onerror = () => { if (roomCurrent(id, gen) && r.es === es) { r.statusConfirmed = false; r.syncError = _t('实时连接中断，正在重连'); roomRenderSoft(false); } };
}
async function roomRefresh() {
  const r = ui.room, id = r.id, gen = r.generation;
  const restoring=ui.view==='rt-room'&&id&&!r.diskAuthorized&&!r.memoryDisplay&&!r.trimmedTail&&(r.view?.messages?.length||0)<=50&&typeof sessionDisk!=='undefined'&&typeof sessionPersistenceCandidate==='function'&&typeof sessionAuthorityRestorePrepare==='function'?sessionAuthorityRestorePrepare({kind:'room',id},gen):null;
  if(restoring)void restoring.promise.catch(()=>{});
  const background=()=>{if(gen!==r.generation)return;if (!ui.rt.dir || Date.now() - (ui.rt.dirAt || 0) > 60_000) void rtLoadDir().then(() => { if (roomCurrent(id, gen)) rtRenderListOnly(); });};
  if(restoring)void restoring.dispatched.then(background);else background();
  if (ui.view === 'rt-room-new') {
    await Promise.all([rtLoadProfiles(), rtLoadSettings(), roomLoadSource(r.new)]);
    if (ui.view !== 'rt-room-new' || gen !== r.generation) return;
    // 读不到运行时状态：别一直显示「正在读取」，归到「暂不可用」并给出去检查的入口
    r.profilesFailed = !Array.isArray(ui.rt.profiles);
    const f = rtForm(), roots = rtWorkspaceRoots((r.new.members[0] || {}).runtimeKind || 'codex');
    if (!f.workspace.trim() && roots.length === 1) f.workspace = roots[0];
    return;
  }
  if (!id) return;
  if (!restoring && typeof sessionRestoreDisplay === 'function' && !r.diskAuthorized && !r.memoryDisplay) void sessionRestoreDisplay({kind:'room',id},gen);
  else if (!restoring && !r.memoryDisplay && !r.diskDisplay && typeof sessionRestorePreparedDisplay === 'function') void sessionRestorePreparedDisplay({kind:'room',id},gen);
  if (!roomCurrent(id,gen)) return;
  return sessionRefreshOnce(`room:${id}:${gen}`, async () => {
    try {
      const latestWindow = !r.trimmedTail && (r.view?.messages?.length || 0) <= 50;
      const delta = typeof sessionSyncRead === 'function' && latestWindow ? await sessionSyncRead({kind:'room',id},{limit:50},gen) : null;
      const v = delta ? {...delta.state,messages:delta.items.map(i=>i.value),...delta.window} : await api(`/api/rooms/${id}`);
      if (!roomCurrent(id, gen)) return;
      const latestSeq = v.messages.at(-1)?.seq || 0;
      const previous = r.view, box = document.querySelector('.room-timeline');
      const reading = sessionReadingCapture(box, r.atBottom);
      if (!delta && !(latestWindow&&r.deltaEnabled) && previous?.messages?.length && v.messages?.length) {
        const known = new Map(previous.messages.map(m => [m.seq, m]));
        for (const m of v.messages) known.set(m.seq, m);
        const gap = v.messages[0].seq > previous.messages.at(-1).seq + 1;
        let messages = [...known.values()].filter(m => m.seq <= (v.lastSeq ?? v.messages.at(-1).seq)).sort((a, b) => a.seq - b.seq);
        if (gap) messages = r.atBottom ? v.messages : previous.messages.map(m => v.messages.find(x => x.seq === m.seq) || m);
        const trimmed = messages.length > 200;
        if (trimmed) messages = r.atBottom ? messages.slice(-200) : messages.slice(0, 200);
        const firstSeq = v.messages[0]?.seq;
        v.messages = messages; v.hasMore = messages[0]?.seq < firstSeq ? previous.hasMore : v.hasMore || (trimmed && r.atBottom);
        r.trimmedTail = messages.at(-1)?.seq < latestSeq;
      }
      const oldSeq = new Set(previous?.messages?.map(m => m.seq) || []);
      if (!r.atBottom) r.newCount += v.messages.filter(m => !oldSeq.has(m.seq)).length;
      const changed = JSON.stringify(previous) !== JSON.stringify(v);
      r.deltaEnabled=!!delta;
      r.view = changed ? v : previous; r.syncing = false; r.syncError = ''; r.statusConfirmed = true;
      r.diskDisplay = null;
      r.appliedSyncCursor=delta?.cursor;r.appliedSyncEpoch=delta?.epoch;
      if ((!delta?.unchanged || !previous) && typeof sessionPersistCurrent === 'function') sessionPersistCurrent({kind:'room',id});
      roomSyncDirectoryFromView(r.view);
      roomConnect(id, gen); rtRenderNavStatus();
      if (changed && previous) roomRenderSoft(true, previous, reading); else if (previous) roomRenderSoft(false);
      for (const seq of Object.keys(r.roundView)) if (r.roundView[seq] === 'compare') void roomRoundLoad(Number(seq), true);
    } catch (e) {
      if (!roomCurrent(id, gen)) return;
      if (e?.name === 'AbortError') { r.syncing = false; return; }
      r.syncing = false; r.syncError = e.message; r.statusConfirmed = false;
      if ([401,403,404,410].includes(e.status)) {
        if (typeof sessionSyncInvalidate === 'function') sessionSyncInvalidate({kind:'room',id});
        if (typeof sessionPersistenceInvalidate === 'function') void sessionPersistenceInvalidate(e.status === 401 ? undefined : {kind:'room',id});
        r.diskDisplay = null; r.diskAuthorized = false; r.diskRestorePending = false;
        sessionSnapshotDrop(`room:${id}`); r.view = null; r.error = e.message; roomStop(); r.generation++;
        document.getElementById('main')?.replaceChildren(h('p',{class:'field-error',role:'alert'},e.message));
        if (e.status === 401) sessionCachesClear();
        renderMain();
      } else if (r.view) roomRenderSoft(false);
      else { r.error = e.message; renderMain(); }
    }
  });
}
function roomRenderSoft(changed, previous, reading) {
  if (typeof composing !== 'undefined' && composing) { renderDeferred = true; return; }
  const r = ui.room, v = r.view, center = document.querySelector('.room-center');
  if (!v || !center) return;
  const oldBox = center.querySelector('.room-timeline');
  const oldWrap = oldBox?.closest('.room-tx-wrap') || oldBox;
  reading ||= sessionReadingCapture(oldBox, r.atBottom);
  if (changed) {
    // Keep rows whose full payload and member display context are unchanged.
    const messagesSame = previous && JSON.stringify(previous.messages) === JSON.stringify(v.messages);
    const membersSame = previous && JSON.stringify(previous.members) === JSON.stringify(v.members);
    if (!messagesSame || !membersSame) {
      const next = roomTimeline(v);
      if (membersSame && !Object.values(r.roundView).includes('compare')) {
        const oldMessages = new Map(previous.messages.map(m => [m.seq, m]));
        for (const row of next.querySelectorAll('[data-room-seq]')) {
          const seq = Number(row.dataset.roomSeq), message = v.messages.find(m => m.seq === seq);
          if (JSON.stringify(oldMessages.get(seq)) === JSON.stringify(message)) {
            const old = oldBox?.querySelector(`[data-room-seq="${seq}"]`); if (old) row.replaceWith(old);
          }
        }
      }
      oldWrap?.replaceWith(next); sessionReadingWatch(next.querySelector('.room-timeline'), reading);
    } else {
      const typing = oldBox?.querySelector('.room-typing');
      if (typing) typing.replaceWith(roomTyping(v), r.newCount ? h('button', {class:'btn small', onclick: () => { r.atBottom = true; r.newCount = 0; box.scrollTop = box.scrollHeight; }}, _t("{newCount} 条新内容 ↓", { newCount: r.newCount })) : null);
    }
    center.querySelector('.room-head')?.replaceWith(roomHead(v));
  }
  roomDetailsSync();
  center.querySelector(".rt-round-nav")?.roomSync?.();
  const sync = center.querySelector('#room-sync'); if (sync) sync.replaceWith(sessionSyncNote(r, () => roomRefresh(), 'room-sync'));
  center.querySelector('.room-approvals')?.replaceWith(roomApprovals(v));
  // Editing permissions and archival changes patch the composer only when necessary.
  const composer = center.querySelector('.room-composer');
  if (!composer && !v.room.archived) { center.querySelector('.room-archived-note')?.remove(); center.append(roomComposer()); }
  if (v.room.archived && !center.querySelector('.room-archived-note')) center.append(h('p',{class:'muted room-archived-note'},_t('群聊已归档，恢复后可以继续发言。')));
  if (composer) {
    composer.hidden = !!v.room.archived;
    const enabled = roomEditable();
    composer.dataset.startupSendReady = String(enabled);
    composer.querySelectorAll('button, textarea').forEach(el => { if (el.matches('textarea')) { el.disabled = !!r.busy || !ui.rt.access?.control; return; } if (el.textContent.trim() === _t('发送')) el.disabled = !enabled || !r.draft.text.trim(); });
  }
}
async function roomAction(fn) { if (ui.room.busy) return; ui.room.busy = true; ui.room.error = ""; renderMain(); try { await fn(); } catch (e) { ui.room.error = e.message; } finally { ui.room.busy = false; renderMain(); } }
function roomActiveMembers() { return (ui.room.view?.members || []).filter((m) => !m.removedAt); }
function roomMember(id) { return (ui.room.view?.members || []).find((m) => m.memberId === id); }
function roomEditable() { return ui.room.statusConfirmed !== false && !!ui.rt.access?.control && !ui.room.view?.room.archived && !ui.room.busy; }
function roomModel(m) { return m?.session?.effectiveModel || m?.binding.model; }
function roomAvatar(m, size) { return m ? rtAvatar(m.binding.runtimeKind, roomModel(m), size) : h("span", { class: `rt-avatar${size ? ` ${size}` : ""}`, "aria-hidden": "true" }, h("span", { class: "rt-avatar-mono" }, "?")); }
const roomAvatarSpec = (m) => ({ kind: m.binding.runtimeKind, model: roomModel(m) });
function roomName(m) { return m.kind === "human" ? _t("你") : m.author.replace(/^@/, ""); }
function roomClock(iso) { return iso ? new Date(iso).toLocaleTimeString(_tlang(), { hour12: false, hour: "2-digit", minute: "2-digit" }) : ""; }
/** 预览用纯文本：去掉 markdown 标记 */
function roomSnippet(text, n = 60) { const t = String(text || "").replace(/```[\s\S]*?```/g, " [代码] ").replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "").replace(/[*_`|]+/g, "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n)}…` : t; }
const roomEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 正文里的 @别名 → 成员 ID（@全部 = 所有在场成员）；长别名优先，避免「计」吞掉「计划」 */
// 英文界面下 @ 全体写作 @all；两种写法都认，切换语言后旧草稿照样生效
const roomAllAlias = () => (window.i18n?.locale?.() === "en" ? "all" : "全部");
function roomMentionsIn(text, members = roomActiveMembers()) {
  const end = "(?=$|[\\s，。、,.!?！？:：;；)）\\]】])";
  if (new RegExp(`(^|[^\\w@])@(?:全部|all)${end}`, "i").test(text)) return members.map((m) => m.memberId);
  let rest = text; const out = [];
  for (const m of [...members].sort((a, b) => b.alias.length - a.alias.length)) {
    const re = new RegExp(`(^|[^\\w@])@${roomEscape(m.alias)}(?![\\w])`, "g");
    if (re.test(rest)) { out.push(m.memberId); rest = rest.replace(re, "$1"); }
  }
  return out;
}
/** 消息正文里的 @别名 高亮 */
function roomTextWithMentions(text) {
  const names = [...roomActiveMembers().map((m) => m.alias), "全部", "all"].sort((a, b) => b.length - a.length).map(roomEscape);
  if (!names.length) return [text];
  const parts = String(text).split(new RegExp(`(@(?:${names.join("|")}))`, "g"));
  return parts.map((p, i) => i % 2 ? h("span", { class: "room-at" }, p) : p);
}

/* ------------------------------ 新建 ------------------------------ */

function roomMemberEditor(member, index, onRemove) {
  const profiles = ui.rt.profiles || [], p = profiles.find((p) => p.runtimeKind === member.runtimeKind), model = p?.models.find((m) => m.id === member.model) || p?.models.find((m) => m.isDefault);
  const field = (label, node) => h("label", {}, h("span", {}, label), node);
  const select = (label, value, options, change) => h("select", { "aria-label": label, value, onchange: (e) => { change(e.target.value); renderMain(); } }, options.map(([value, text]) => h("option", { value }, text)));
  // h() 设置 select.value 早于添加 options，显式在添加后设置。
  const choice = (label, value, options, change) => { const el = select(label, value, options, change); el.value = value; return el; };
  return h("fieldset", { class: "room-member-editor" }, h("legend", {}, rtAvatar(member.runtimeKind, member.model || model?.id, "sm"), _t(" 成员 {v1}", { v1: index + 1 })),
    field(_t("别名（群里 @ 它用）"), h("input", { value: member.alias, "aria-label": _t("成员 {v1} 别名", { v1: index + 1 }), "data-key": `room-alias-${index}`, maxlength: 32, oninput: (e) => { member.alias = e.target.value; ui.room.createKey = null; } })),
    field(_t("运行时"), choice(_t("成员 {v1} 运行时", { v1: index + 1 }), member.runtimeKind, ((() => { const enabled = typeof rtEnabledRuntimePriorityList === "function" ? rtEnabledRuntimePriorityList() : RT_KINDS; return enabled.includes(member.runtimeKind) ? enabled : [member.runtimeKind, ...enabled]; })()).map((k) => [k, RT_KIND[k]]), (v) => { member.runtimeKind = v; member.model = ""; member.effort = ""; member.permissionMode = ""; ui.room.createKey = null; })),
    field(_t("模型"), choice(_t("成员 {v1} 模型", { v1: index + 1 }), member.model || "", [["", _t("运行时默认")], ...(p?.models || []).map((m) => [m.id, m.label])], (v) => { member.model = v; member.effort = ""; ui.room.createKey = null; })),
    field(_t("推理强度"), choice(_t("成员 {v1} 推理强度", { v1: index + 1 }), member.effort || "", [["", _t("默认")], ...(model?.efforts || []).map((v) => [v, v])], (v) => { member.effort = v; ui.room.createKey = null; })),
    ui.room.view?.room?.worktree && !ui.room.view.room.worktree.cleanedAt ? field(_t("权限"), roomPermSelect(member, _t("成员 {v1} 权限", { v1: index + 1 }), (v) => { member.permissionMode = v; renderMain(); })) : null,
    p?.state !== "executable" || p?.capabilities.roleInstructions?.status !== "supported" ? h("p", { class: "small field-error" }, _t("请检查连接：群聊需要运行时支持系统级角色注入")) : null,
    onRemove ? h("button", { type: "button", class: "btn small", onclick: onRemove }, _t("移除")) : null);
}
function roomMemberPayload(m) { const p = (ui.rt.profiles || []).find((p) => p.runtimeKind === m.runtimeKind); return { alias: m.alias, runtimeKind: m.runtimeKind, ...(m.model ? { model: m.model } : {}), ...(m.effort ? { effort: m.effort } : {}), ...(m.permissionMode ? { permissionMode: m.permissionMode } : {}), confirmedProfileVersion: p?.checkedAt }; }
/** 可写成员可选的权限（不越出工作区，和对比组 worktree 的规则一致）；空串 = 只读 */
const ROOM_WRITE_MODES = { codex: ["ask", "auto-review"], "claude-code": ["default", "acceptEdits"], pi: ["pi-ask"], antigravity: ["default", "acceptEdits", "auto"], qodercn: ["default", "acceptEdits", "auto"] };
function roomPermLabel(kind, mode) {
  if (!mode) return _t("只读");
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === kind), opt = p && p.permissionOptions ? p.permissionOptions.find((x) => x.id === mode) : null;
  return _t("可写 · {v1}", { v1: opt ? opt.label : mode });
}
/** 权限下拉：只读，或在独立 worktree 里可写 */
function roomPermSelect(m, label, onChange) {
  const el = h("select", { "aria-label": label, onchange: (ev) => onChange(ev.target.value) }, h("option", { value: "" }, _t("只读")), (ROOM_WRITE_MODES[m.runtimeKind] || []).map((id) => h("option", { value: id }, roomPermLabel(m.runtimeKind, id))));
  el.value = m.permissionMode || ""; return el;
}
function roomListToggle() { return h("button", { type: "button", class: "btn small rt-list-toggle", "aria-expanded": String(ui.rt.listOpen), onclick: () => { ui.rt.listOpen = !ui.rt.listOpen; renderMain(); } }, _t("会话列表")); }
const ROOM_KIND_ALIAS = { codex: "codex", "claude-code": "claude", pi: "pi", antigravity: "agy", qodercn: "qodercn" };
async function roomLoadSource(f) {
  if (!f.sourceId || f.source || f.loading) return;
  f.loading = true;
  try {
    f.source = await api("/api/rooms/source/" + encodeURIComponent(f.sourceId));
    f.members = [roomCandidate(f.source.runtimeKind)];
    f.sourceError = "";
  } catch (e) { f.sourceError = e.message; }
  finally { f.loading = false; }
}
function roomCandidate(runtimeKind) {
  const profile = ui.rt.profiles?.find(p => p.runtimeKind === runtimeKind);
  const sel = rtSelectableModels(runtimeKind, profile);
  return { runtimeKind, alias: ROOM_KIND_ALIAS[runtimeKind] || runtimeKind, aliasAuto: true,
    model: sel.defaultAllowed ? "" : sel.models[0]?.id || "", effort: "" };
}
function roomWorkspace() { return ui.room.new.source?.workspace ?? rtForm().workspace; }
/** 自动别名：用运行时名；重名时加序号。手动改过的别名不动 */
function roomAutoAliases() {
  const f = ui.room.new, used = new Set(f.members.filter((m) => !m.aliasAuto && m.alias.trim()).map((m) => m.alias.trim()));
  for (const m of f.members.filter((m) => m.aliasAuto || !m.alias.trim())) {
    const base = ROOM_KIND_ALIAS[m.runtimeKind] || _t("成员");
    let alias = base, n = 2; while (used.has(alias)) alias = `${base}${n++}`;
    m.alias = alias; m.aliasAuto = true; used.add(alias);
  }
}
function roomMemberProblem(m) {
  const lockedSource = ui.room.new.source?.runtimeKind && m === ui.room.new.members.find((x) => x.runtimeKind === ui.room.new.source.runtimeKind);
  if (!lockedSource && typeof rtIsRuntimeDisabled === "function" && rtIsRuntimeDisabled(m.runtimeKind)) return _t("该运行时已在设置中停用");
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === m.runtimeKind);
  if (!p) return ui.rt.profiles === null ? _t("正在读取连接状态…") : _t("尚未检查连接");
  if (p.state !== "executable") return _t("当前不可执行：{stateReason}", { stateReason: p.stateReason });
  if (p.capabilities?.roleInstructions?.status !== "supported") return _t("这个运行时版本不支持系统级角色注入，不能进群聊，需要到运行时配置重新检查连接");
  if (!rtWorkspaceRoots(m.runtimeKind).length) return _t("尚未配置允许的工作目录根");
  const sel = rtSelectableModels(m.runtimeKind, p);
  if (!m.model && !sel.defaultAllowed && !sel.models.length) return _t("运行时配置里没有勾选可用的模型");
  if (!m.alias.trim()) return _t("别名不能为空");
  if (/[\s@/\\]/.test(m.alias)) return _t("别名不能含空格、@ 或斜杠");
  if (ui.room.new.members.filter((x) => x.alias.trim() === m.alias.trim()).length > 1) return _t("别名重复");
  return "";
}
/** 新建前看工作目录：git 仓库才能有可写成员（各自一个 worktree，从当前 HEAD 切出） */
function roomNewGitKey() { const f = ui.room.new; return `${roomWorkspace().trim()}|${[...new Set(f.members.map((m) => m.runtimeKind))].sort().join(",")}`; }
async function roomNewLoadGit() {
  const r = ui.room, key = roomNewGitKey(), ws = roomWorkspace().trim();
  if (!ws.startsWith("/")) { r.newGit = null; return; }
  r.newGit = { key, loading: true };
  try { const data = await api(`/api/runtime-comparisons/workspace-info?cwd=${encodeURIComponent(ws)}&runtimes=${encodeURIComponent(key.split("|")[1])}`); if (r.newGit?.key === key) r.newGit = { key, data }; }
  catch (e) { if (r.newGit?.key === key) r.newGit = { key, error: e.message }; }
  if (ui.view === "rt-room-new") { renderMain(); document.querySelector(".room-member-sheet")?.roomPaint?.(); }
}
/** 当前工作目录能否放可写成员：返回 git 信息，不能时返回 null */
function roomNewWritable() {
  const st = ui.room.newGit;
  if (!st || st.key !== roomNewGitKey()) { if (roomWorkspace().trim().startsWith("/") && !(st && st.loading && st.key === roomNewGitKey())) void roomNewLoadGit(); return null; }
  const g = st.data && st.data.git;
  return g && g.worktreeAllowed ? g : null;
}
/* 成员卡：一位成员一行，第二行是「模型 · 推理强度」；点配置胶囊或「添加成员」打开同一个底部抽屉 */
const ROOM_PATHS = { check: ["m5 12.5 4.5 4.5L19 7.5"], plus: ["M12 5v14", "M5 12h14"], close: ["M18 6 6 18", "m6 6 12 12"], right: ["m10 7 5 5-5 5"] };
/** 运行时本身不能进群的原因（和成员配置无关）：short 放在列表里，full 是完整说明；读取中只禁用不归入「暂不可用」 */
function roomKindIssue(kind) {
  const profiles = ui.rt.profiles;
  if (!Array.isArray(profiles)) return ui.room.profilesFailed ? { short: _t("读不到连接状态"), full: ui.rt.error || _t("读不到连接状态") } : { loading: true, short: _t("正在读取连接状态…") };
  const p = profiles.find((x) => x.runtimeKind === kind);
  if (!p) return { short: _t("尚未检查连接"), full: _t("尚未检查连接") };
  if (p.state !== "executable") return { short: _t("当前不可执行"), full: p.stateReason || _t("当前不可执行") };
  if (p.capabilities?.roleInstructions?.status !== "supported") return { short: _t("版本不支持群聊"), full: _t("这个运行时版本不支持系统级角色注入，不能进群聊，需要到运行时配置重新检查连接") };
  if (!rtWorkspaceRoots(kind).length) return { short: _t("没有允许的工作目录"), full: _t("尚未配置允许的工作目录根") };
  const sel = rtSelectableModels(kind, p);
  if (!sel.defaultAllowed && !sel.models.length) return { short: _t("没有勾选可用的模型"), full: _t("运行时配置里没有勾选可用的模型") };
  return null;
}
/** 模型 / 强度失效（运行时配置改了勾选）时回到可选的默认值 */
function roomNormalizeMember(m) {
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === m.runtimeKind);
  if (!p) return;
  const sel = rtSelectableModels(m.runtimeKind, p);
  if (m.model && !sel.models.some((x) => x.id === m.model)) m.model = "";
  if (!m.model && !sel.defaultAllowed && sel.models.length) m.model = sel.models[0].id;
  const mo = rtModelOption(p, m.model);
  if (m.effort && !(mo?.efforts || []).includes(m.effort)) m.effort = "";
}
/** 「GPT-5.5 · 中」：模型没选就是运行时默认模型，强度没选显示模型默认档 */
function roomConfSummary(m) {
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === m.runtimeKind), mo = rtModelOption(p, m.model);
  const parts = [mo ? mo.label : m.model || _t("默认模型"), rtEffortShort(m.effort, mo) || _t("默认强度")];
  if (m.permissionMode && roomNewWritable()) parts.push(_t("可写"));
  return parts.join(" · ");
}
/** 新加一位成员进群后的名字：和 roomAutoAliases 同一规则（运行时名，重名加序号） */
function roomNextAlias(kind) {
  const used = new Set(ui.room.new.members.map((m) => m.alias.trim())), base = ROOM_KIND_ALIAS[kind] || _t("成员");
  let alias = base, n = 2; while (used.has(alias)) alias = `${base}${n++}`;
  return alias;
}
function roomDot() { return h("span", { class: "ri-dot", "aria-hidden": "true" }, rtMiniIcon(ROOM_PATHS.check, { size: 14 })); }
function roomNewChanged() { const r = ui.room; r.error = ""; r.createKey = null; roomAutoAliases(); renderMain(); }
/** 已选成员：别名 + 配置胶囊；当前会话那位不能取消 */
function roomNewMemberRow(m, locked) {
  const r = ui.room, members = r.new.members, name = RT_KIND[m.runtimeKind] || m.runtimeKind;
  roomNormalizeMember(m);
  const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === m.runtimeKind), problem = roomMemberProblem(m);
  return h("label", { class: `room-invite-row${locked ? " is-locked" : ""}` },
    rtAvatar(m.runtimeKind, m.model || rtModelOption(p, "")?.id),
    h("span", { class: "ri-text" },
      h("b", {}, name, h("i", { class: "ri-alias" }, `@${m.alias}`)),
      h("span", { class: "ri-sub" },
        h("button", { type: "button", class: "ri-conf", disabled: r.busy, "aria-label": _t("@{alias} 的模型和推理强度：{conf}", { alias: m.alias, conf: roomConfSummary(m) }),
          onclick: (ev) => { ev.preventDefault(); ev.stopPropagation(); roomMemberSheetOpen(m); } },
          h("span", {}, roomConfSummary(m)), rtMiniIcon(RT_MINI_PATHS.chevron, { size: 14 })),
        locked ? h("small", {}, _t("当前会话")) : null),
      problem ? h("small", { class: "ri-problem", role: "note" }, problem) : null),
    h("input", { type: "checkbox", class: "ri-check", "aria-label": `${name} @${m.alias}`, checked: true, disabled: r.busy || locked,
      onchange: () => { members.splice(members.indexOf(m), 1); roomNewChanged(); } }),
    roomDot());
}
/** 还没选的运行时：灰字显示默认配置，勾上就按这个配置进群 */
function roomCandidateRow(kind, issue) {
  const r = ui.room, m = roomCandidate(kind), name = RT_KIND[kind] || kind;
  roomNormalizeMember(m);
  return h("label", { class: "room-invite-row" },
    rtAvatar(kind, m.model),
    h("span", { class: "ri-text" }, h("b", {}, name), h("small", {}, issue ? issue.short : roomConfSummary(m))),
    h("input", { type: "checkbox", class: "ri-check", "aria-label": name, checked: false, disabled: r.busy || !!issue,
      onchange: () => { r.new.members.push(m); roomNewChanged(); } }),
    roomDot());
}
/** 不能进群的运行时：一句原因 + 去运行时配置检查 */
function roomOffRow(kind, issue) {
  return h("div", { class: "room-invite-row is-off" },
    rtAvatar(kind, ""),
    h("span", { class: "ri-text" }, h("b", {}, RT_KIND[kind] || kind), h("small", { title: issue.full || issue.short }, issue.short)),
    h("a", { class: "ri-fix", href: "#/runtimes" }, _t("去检查"), rtMiniIcon(ROOM_PATHS.right, { size: 16 })));
}
/** 成员配置抽屉：target 为空 = 添加成员（先选运行时，已在群里的也能再加一份） */
function roomMemberSheetOpen(target) {
  const r = ui.room, f = r.new, adding = !target;
  const baseKinds = typeof rtEnabledRuntimePriorityList === "function" ? rtEnabledRuntimePriorityList() : RT_KINDS;
  const kinds = baseKinds.filter((k) => !roomKindIssue(k));
  if (adding && !kinds.length) return;
  document.querySelector(".room-member-sheet")?.remove();
  const firstKind = kinds.find((k) => !f.members.some((m) => m.runtimeKind === k)) || kinds[0];
  const draft = adding ? roomCandidate(firstKind) : { ...target };
  const close = () => dialog.close();
  const choose = (group, label, items, value, pick) => h("div", { class: "inpage-tabs ri-seg", role: "group", "aria-label": label },
    items.map(([v, text, title]) => h("button", { type: "button", "aria-pressed": String(v === value), title: title || text, onclick: () => { pick(v); paint(); } }, text)));
  const option = (name, checked, title, note, pick) => h("label", { class: "ri-opt" },
    h("span", { class: "ri-text" }, h("b", {}, title), note ? h("small", {}, note) : null),
    h("input", { type: "radio", class: "ri-radio", name, checked, onchange: () => { pick(); paint(); } }),
    rtMiniIcon(ROOM_PATHS.check, { className: "ri-tick", size: 18 }));
  const body = () => {
    roomNormalizeMember(draft);
    const p = (ui.rt.profiles || []).find((x) => x.runtimeKind === draft.runtimeKind), sel = rtSelectableModels(draft.runtimeKind, p);
    const def = rtModelOption(p, ""), mo = rtModelOption(p, draft.model), current = draft.model || def?.id || "";
    const models = sel.models.length ? sel.models.map((x) => option("ri-model", x.id === current, x.label, x.id === def?.id ? _t("默认") : "", () => {
      draft.model = sel.defaultAllowed && x.id === def?.id ? "" : x.id; draft.effort = ""; }))
      : [option("ri-model", true, _t("运行时默认"), "", () => {})];
    const efforts = mo?.efforts || [];
    const short = (e) => (RT_EFFORT[e] || e).split("（")[0];
    const git = roomNewWritable(), st = r.newGit;
    const perms = git ? [option("ri-perm", !draft.permissionMode, _t("只读"), "", () => { draft.permissionMode = ""; }),
      ...(ROOM_WRITE_MODES[draft.runtimeKind] || []).map((id) => option("ri-perm", draft.permissionMode === id, roomPermLabel(draft.runtimeKind, id), "", () => { draft.permissionMode = id; }))]
      : [h("div", { class: "ri-set-row" }, h("span", {}, _t("只读")), h("span", { class: "ri-value" }, !st || st.loading ? _t("正在检查工作目录…") : _t("工作目录不是 git 仓库")))];
    return [
      adding ? h("div", {},
        h("p", { class: "ri-sheet-label" }, _t("运行时")),
        choose("kind", _t("运行时"), kinds.map((k) => [k, RT_SHORT[k] || RT_KIND[k], RT_KIND[k]]), draft.runtimeKind, (k) => {
          if (k === draft.runtimeKind) return; Object.assign(draft, roomCandidate(k), { permissionMode: "" }); }),
        h("p", { class: "ri-sheet-hint" }, _t("进群后叫 @{alias}", { alias: roomNextAlias(draft.runtimeKind) }))) : null,
      h("p", { class: "ri-sheet-label" }, _t("模型")),
      h("div", { class: "ri-card" }, models),
      efforts.length ? [h("p", { class: "ri-sheet-label" }, _t("推理强度")),
        choose("effort", _t("推理强度"), [["", _t("默认"), rtDefaultEffortLabel(mo)], ...efforts.map((e) => [e, short(e)])], draft.effort || "", (e) => { draft.effort = e; })] : null,
      h("p", { class: "ri-sheet-label" }, _t("权限")),
      h("div", { class: "ri-card" }, perms),
      git ? h("p", { class: "ri-sheet-hint" }, _t("可写成员在自己的 git worktree 里改文件，采用前不影响原目录")) : null];
  };
  const head = h("div", { class: "pi-sheet-head" },
    adding ? h("strong", {}, _t("添加成员")) : h("strong", {}, RT_KIND[target.runtimeKind] || target.runtimeKind, h("i", { class: "ri-alias" }, `@${target.alias}`)),
    h("button", { type: "button", class: "ri-sheet-close", "aria-label": _t("关闭"), title: _t("关闭"), onclick: close }, rtMiniIcon(ROOM_PATHS.close, { size: 20 })));
  const main = h("div", { class: "pi-sheet-body" });
  const paint = () => main.replaceChildren(...body().flat().filter(Boolean));
  const done = h("button", { type: "button", class: "btn primary", onclick: () => {
    if (adding) f.members.push({ ...draft, alias: "", aliasAuto: true });
    else Object.assign(target, { model: draft.model, effort: draft.effort, permissionMode: draft.permissionMode || "" });
    close(); roomNewChanged();
  } }, adding ? _t("添加") : _t("完成"));
  const dialog = h("dialog", { class: "pi-sheet room-member-sheet", "aria-label": adding ? _t("添加成员") : _t("成员配置"), closedby: "any", onclose: () => dialog.remove() },
    h("div", { class: "pi-sheet-handle", "aria-hidden": "true" }), head, main, h("div", { class: "pi-sheet-foot" }, done));
  dialog.roomPaint = paint;
  paint();
  document.body.append(dialog); dialog.showModal();
}
async function roomCreateSelected() {
  const r = ui.room, f = r.new, workspace = roomWorkspace().trim();
  if (f.members.length < 2 || (f.sourceId && !f.source)) return;
  if (r.busy) return;
  roomAutoAliases();
  const bad = f.members.map(roomMemberProblem).find(Boolean);
  if (bad) { r.error = bad; renderMain(); return; }
  if (!workspace.startsWith("/")) { r.error = _t("请先选择工作目录"); ui.rt.wsOpen = true; renderMain(); return; }

  r.busy = true; r.error = ""; renderMain();
  let room;
  try {
    const git = roomNewWritable();
    const members = f.members.map((m) => roomMemberPayload(git ? m : { ...m, permissionMode: "" }));
    const writers = members.some((m) => m.permissionMode);
    const result = await api("/api/rooms", { method: "POST", body: JSON.stringify({ idempotencyKey: r.createKey || (r.createKey = roomKey()), title: _t("{v1} 的讨论", { v1: members.map(m => m.alias).join("、") }),
      ...(f.source ? { sourceChat: { id: f.sourceId, hash: f.source.hash } } : {}), workspace, members, settings: f.settings, ...(writers ? { confirmedBaseCommit: git.head } : {}) }) });
    room = result.room; r.createKey = null;
  } catch (e) {
    if (e.code === "ROOM_SOURCE_CHANGED") {
      f.source = null;
      f.members = [];
      r.createKey = null;
      await roomLoadSource(f);
    }
    r.error = e.message; r.busy = false; renderMain(); return;
  }
  r.busy = false; ui.rt.dir = null;
  if (r.new === f && ui.view === "rt-room-new") rtEnterCreated(`#/rt/room/${room.roomId}`);
}
function renderRoomNew() {
  rtSyncChrome();
  const layout = h("div", { class: `rt-layout rt-layout-new${ui.rt.listOpen ? " list-open" : ""}` }, rtList(), h("section", { class: "rt-center rt-new-center", "aria-label": _t("新建群聊") }, roomNewPage()));
  return h("div", { class: "rt-page rt-page-new" }, rtAccessNote(), layout);
}
function roomNewGitNote() {
  const st = ui.room.newGit, g = roomNewWritable(), writers = ui.room.new.members.filter((m) => m.permissionMode).length;
  if (!st || st.loading) return null;
  if (!g) return h("p", { class: "muted small room-git-note" }, st.data && st.data.git && !st.data.git.worktreeAllowed ? _t("仓库根不在所有成员运行时的允许工作目录里：成员只能只读") : _t("工作目录不是有 commit 的 git 仓库：成员全部只读"));
  return h("p", { class: `small room-git-note${writers ? "" : " muted"}` },
    _t("git 仓库 {repoRoot}{v2}：可写成员各自在 .pi-compare/ 下的 worktree 里改文件，都从 {v3} 切出，采用前原目录不变。", { repoRoot: g.repoRoot, v2: g.branch ? _t("（{branch}）", { branch: g.branch }) : "", v3: g.head.slice(0, 10) }),
    g.dirty ? _t(" 原目录现有 {dirty} 个未提交改动，不会带进 worktree。", { dirty: g.dirty }) : "",
    writers ? _t(" 当前 {writers} 名可写成员。", { writers }) : _t(" 把成员权限改成「可写」就能让它改文件。"));
}
function roomHistory(text, count, truncated) {
  return h("details", { class: "room-history" },
    h("summary", {}, _t("来自单聊的 {count} 条消息", { count }) + (truncated ? _t("（仅最近部分）") : "")),
    h("div", {}, text));
}
function roomNewPage() {
  const r = ui.room, f = r.new, a = ui.rt.access;
  if (a && !a.control) return rtAccessNote() || h("p", {}, _t("当前入口没有控制权限"));
  const members = f.members, source = f.source;
  roomAutoAliases();
  const roots = rtWorkspaceRoots(members[0]?.runtimeKind || rtForm().runtimeKind);
  const ready = members.length >= 2 && members.every(m => !roomMemberProblem(m)) && !!roomWorkspace().trim();
  const lockedKind = source?.runtimeKind;
  const baseKinds = typeof rtEnabledRuntimePriorityList === "function" ? rtEnabledRuntimePriorityList() : RT_KINDS;
  const kinds = source ? [source.runtimeKind, ...baseKinds.filter(k => k !== source.runtimeKind)] : baseKinds;
  const issues = Object.fromEntries(kinds.map((k) => [k, roomKindIssue(k)]));
  const onKinds = kinds.filter((k) => k === lockedKind || !issues[k] || issues[k].loading || members.some((m) => m.runtimeKind === k));
  const offKinds = kinds.filter((k) => !onKinds.includes(k));
  const s = f.settings, share = { replies: _t("只共享回复"), summary: _t("回复 + 工具摘要"), full: _t("完整过程") };
  const pickers = !(f.sourceId && !source);
  return h("div", { class: "rt-new-page room-invite" },
    h("div", { class: "rt-new-nav" },
      f.sourceId ? h("a", { href: "#/rt/" + f.sourceId, class: "rt-new-back ri-cancel" }, _t("取消")) : rtNewBackLink(),
      h("strong", {}, f.sourceId ? _t("拉人建群") : _t("新建群聊")), rtHeadPill(_t("新建群聊操作"), [rtRuntimeConfigLink()])),
    h("div", { class: "room-invite-body", "data-keep-scroll": "room-new-scroll" },
      h("h1", {}, _t("选择成员")),
      h("p", { class: "ri-lead" }, source ? _t("再选至少一位，原单聊会保留。") : _t("至少选择两位成员，进群后再发消息。")),
      !pickers ? h("p", { role: "status" }, f.sourceError || _t("正在读取单聊…"),
        f.sourceError ? h("button", { class: "btn small", onclick: async () => { await roomLoadSource(f); renderMain(); } }, _t("重试")) : null) : [
        h("div", { class: "ri-card", role: "group", "aria-label": _t("选择成员") },
          onKinds.flatMap((kind) => {
            const mine = members.filter((m) => m.runtimeKind === kind);
            return mine.length ? mine.map((m, j) => roomNewMemberRow(m, kind === lockedKind && j === 0)) : [roomCandidateRow(kind, issues[kind])];
          }),
          h("button", { type: "button", class: "ri-add", disabled: r.busy || !baseKinds.some((k) => !roomKindIssue(k)), onclick: () => roomMemberSheetOpen(null) },
            h("span", { class: "ri-add-icon", "aria-hidden": "true" }, rtMiniIcon(ROOM_PATHS.plus, { size: 16 })), _t("添加成员"))),
        offKinds.length ? [h("p", { class: "ri-group-label" }, _t("暂不可用")),
          h("div", { class: "ri-card" }, offKinds.map((k) => roomOffRow(k, issues[k])))] : null,
        source ? h("div", { class: "ri-card" }, source.count ? h("details", { class: "room-history ri-fold" },
          h("summary", {},
            h("span", { class: "ri-text" }, h("b", {}, _t("带上单聊记录")),
              h("small", {}, _t("{count} 条文字消息，群成员都能看到", { count: source.count }) + (source.truncated ? _t("（仅最近部分）") : ""))),
            h("span", { class: "ri-aside" }, _t("预览")), rtMiniIcon(ROOM_PATHS.right, { className: "ri-chev", size: 18 })),
          h("div", { class: "ri-transcript" }, source.text))
          : h("div", { class: "room-invite-row is-static" }, h("span", { class: "ri-text" }, h("b", {}, _t("单聊记录")), h("small", {}, _t("没有可同步的文字消息"))))) : null,
        h("div", { class: "ri-card" }, h("details", { class: "ri-fold", open: !!f.advanced, ontoggle: ev => { f.advanced = ev.target.open; } },
          h("summary", {},
            h("span", { class: "ri-text" }, h("b", {}, _t("群设置")),
              h("small", {}, `${s.attribution === "anonymous" ? _t("隐藏来源") : _t("显示来源")} · ${share[s.shareScope] || s.shareScope}`)),
            rtMiniIcon(ROOM_PATHS.right, { className: "ri-chev", size: 18 })),
          roomSettings(s, settings => { f.settings = settings; r.error = ""; r.createKey = null; renderMain(); }),
          source ? h("p", { class: "ri-note" }, _t("工作目录 {path}", { path: source.workspace })) : null,
          members.length ? roomNewGitNote() : null))]),
    h("div", { class: "room-invite-footer" },
      r.error ? h("p", { class: "field-error", role: "alert" }, r.error) : null,
      f.sourceId ? null : rtNewOptions(roomWorkspace() ? rtFolderName(roomWorkspace()) : _t("选择工作目录"), rtWorkspacePicker(rtForm(), roots, a)),
      h("button", { type: "button", class: "btn primary room-new-create", disabled: r.busy || !ready,
        onclick: () => void roomCreateSelected() }, r.busy ? _t("创建中…") : _t("建群 · {n} 位成员", { n: members.length }))));
}
/** 群名称：进群后在群聊设置里改（新建页不再填） */
function roomTitleEditor(room, control) {
  const r = ui.room, disabled = !control || room.archived;
  // 后台刷新（SSE 触发的 roomRefresh）会整块重绘：没保存的群名称先记在 r.renameDraft 里，重绘后接着显示
  const input = h("input", { value: typeof r.renameDraft === "string" ? r.renameDraft : room.title, maxlength: 120, "aria-label": _t("群名称"), "data-key": "room-rename", disabled,
    oninput: (ev) => { r.renameDraft = ev.target.value; } });
  const save = () => { const t = input.value.trim(); if (!t || t === room.title) { r.renameDraft = ""; input.value = room.title; return; } r.renameDraft = ""; void roomAction(async () => { await api(`/api/rooms/${r.id}/title`, { method: "PATCH", body: JSON.stringify({ title: t }) }); await roomRefresh(); await rtLoadDir(); }); };
  input.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) { ev.preventDefault(); save(); } });
  return h("label", { class: "room-rename" }, _t("群名称"), input, h("button", { type: "button", class: "btn small", disabled, onclick: save }, _t("保存")));
}
function roomSettings(settings, change, disabled = false) {
  const options = (label, value, pairs, key) => { const el = h("select", { "aria-label": label, disabled, onchange: (e) => change({ ...settings, [key]: e.target.value }) }, pairs.map(([v, title]) => h("option", { value: v }, title))); el.value = value; return h("label", {}, label, el); };
  return h("div", { class: "room-settings" }, options(_t("来源显示"), settings.attribution, [["shown", _t("向成员显示 runtime 和模型")], ["anonymous", _t("向成员隐藏 runtime 和模型")]], "attribution"), options(_t("快照共享范围"), settings.shareScope, [["replies", _t("只共享回复")], ["summary", _t("回复 + 工具摘要")], ["full", _t("完整过程（包含工具输出）")]], "shareScope"));
}

/* ------------------------------ 草稿：引用、回复、快捷指令 ------------------------------ */

/** 草稿被程序改写后（选成员、回复、快捷指令）：聚焦输入框，光标放到末尾 */
function roomFocusInput() {
  requestAnimationFrame(() => {
    const el = document.querySelector('[data-key="room-input"]');
    if (!el) return;
    el.closest('.rt-reading')?.showReadingBars();
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
}
async function roomQuote(message, selected = false) {
  const r = ui.room; if (!roomEditable()) return;
  let quote = { seq: message.seq };
  if (selected) {
    const sel = window.getSelection(), box = document.querySelector(`[data-room-text="${message.seq}"]`);
    if (!sel?.rangeCount || !box || sel.isCollapsed || !box.contains(sel.anchorNode) || !box.contains(sel.focusNode)) { r.error = _t("先在这条消息里选中要引用的文字"); renderMain(); return; }
    const range = sel.getRangeAt(0), before = document.createRange(), picked = range.toString(); before.selectNodeContents(box); before.setEnd(range.startContainer, range.startOffset);
    // 纯文本显示时按显示偏移；排版显示（markdown）时在原文里找这段文字，找不到就请人切到原文再选
    let start = before.toString().length;
    if (message.text.slice(start, start + picked.length) !== picked) start = message.text.indexOf(picked);
    if (start < 0 || !picked) { r.error = _t("选中的文字带了排版，和原文对不上：点这条消息的「原文」再选"); renderMain(); return; }
    const end = start + picked.length;
    quote = { seq: message.seq, span: { start, end } };
    if (crypto.subtle) {
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(message.text.slice(start, end)));
      quote.hash = `sha256:${Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  r.draft.quotes = r.draft.quotes.filter((q) => q.seq !== message.seq); r.draft.quotes.push(quote); roomDraftChanged(); renderMain(); roomFocusInput();
}
/** 回复成员：引用这条，并在开头 @ 它 */
function roomReply(message) {
  const r = ui.room, member = roomMember(message.memberId); if (!roomEditable()) return;
  r.draft.quotes = r.draft.quotes.filter((q) => q.seq !== message.seq); r.draft.quotes.push({ seq: message.seq });
  if (member && !roomMentionsIn(r.draft.text).includes(member.memberId)) r.draft.text = `@${member.alias} ${r.draft.text}`;
  roomDraftChanged(); renderMain(); roomFocusInput();
}
function roomShortcut(kind, targetId) {
  const r = ui.room, members = roomActiveMembers(), messages = r.view?.messages || [];
  if (!roomEditable()) return;
  if (kind === "review") {
    r.draft.quotes = members.flatMap((member) => { const msg = (r.view.latestReplies || messages).filter((m) => m.kind === "member" && m.memberId === member.memberId).at(-1); return msg ? [{ seq: msg.seq }] : []; });
    r.draft.text = _t("@全部 评审其他成员的方案，按 blocker / major / minor 列出问题，每条给出证据（文件:行）和建议；不要评自己的方案。");
  } else {
    const target = members.find((m) => m.memberId === targetId) || members[0]; if (!target) return;
    const others = messages.filter((m) => m.kind === "member" && m.memberId !== target.memberId);
    const targeted = others.filter((m) => m.text.includes(`@${target.alias}`) || m.quotes?.some((q) => q.source?.memberId === target.memberId) || messages.find((x) => x.seq === m.replyTo)?.mentions?.includes(target.memberId));
    r.draft.quotes = (targeted.length ? targeted : others).slice(-8).map((m) => ({ seq: m.seq }));
    r.draft.text = _t("@{alias} 逐条回应：接受 / 拒绝 / 部分接受，并给出理由，最后给出修订后的方案。", { alias: target.alias });
  }
  roomDraftChanged(); renderMain(); roomFocusInput();
}
/** 输入框当前的弹出菜单：@ 成员，或行首 / 快捷指令 */
function roomPopup() {
  const r = ui.room, text = r.draft.text, members = roomActiveMembers();
  const at = text.match(/(?:^|\s)@([^\s@]*)$/);
  if (at) return { kind: "at", items: [{ memberId: "all", alias: roomAllAlias() }, ...members].filter((m) => m.alias.startsWith(at[1])).map((m) => ({ label: `@${m.alias}`, hint: m.memberId === "all" ? _t("所有成员都回复") : m.roleName || _t("纯 runtime"), member: m.memberId === "all" ? null : m, run: () => { r.draft.text = text.replace(/@[^\s@]*$/, `@${m.alias} `); } })) };
  const slash = text.match(/(?:^|\s)\/(\S*)$/);
  if (slash) return { kind: "slash", items: [
    { label: _t("/互评"), hint: _t("引用每位成员最新的发言，@全部 互相评审"), run: () => roomShortcut("review") },
    ...members.map((m) => ({ label: _t("/答辩 @{alias}", { alias: m.alias }), hint: _t("引用别人对 @{alias} 的评审，请它逐条回应", { alias: m.alias }), member: m, run: () => roomShortcut("rebuttal", m.memberId) }))
  ].filter((x) => x.label.startsWith(`/${slash[1]}`)) };
  return null;
}
function roomPick(item) { item.run(); ui.room.pick = 0; roomDraftChanged(); renderMain(); roomFocusInput(); }
async function roomSend() {
  const r = ui.room, id = r.id, gen = r.generation, draft = r.draft;
  if (!roomEditable() || !draft.text.trim()) return;
  await roomAction(async () => {
    const mentions = roomMentionsIn(draft.text), key = r.key || (r.key = roomKey());
    await api(`/api/rooms/${id}/messages`, { method: 'POST', body: JSON.stringify({ idempotencyKey: key, text: draft.text, quotes: draft.quotes, mentions }) });
    sessionSnapshotDrop(`room:${id}`);
    try { sessionStorage.removeItem(`pi-room-draft:${id}`); } catch { /* Draft storage unavailable. */ }
    if (!roomCurrent(id, gen)) return;
    r.draft = { text: '', quotes: [] }; roomDraftChanged(); r.atBottom = true; r.reading = { atBottom: true }; announce(_t('已发送')); void roomRefresh();
  });
  if (roomCurrent(id, gen)) roomFocusInput();
}

/* ------------------------------ 群聊页 ------------------------------ */

function renderRoom() {
  // 与单聊一致：手机上详情页隐藏全局顶栏，由头部导航栏接管
  if (typeof rtSyncChrome === "function") rtSyncChrome();
  const r = ui.room, v = r.view;
  const center = !v && r.diskDisplay && typeof sessionDiskPanel === 'function' ? sessionDiskPanel({kind:'room',id:r.id},r.diskDisplay) : !v ? h("section", { class: "rt-center" }, rtPhone.matches && r.id ? rtHeadLoading("room") : roomListToggle(), r.error ? h("p", { class: "field-error", role: "alert" }, r.error) : h("p", { class: "muted" }, _t("正在读取群聊…")))
    : h("section", { class: "rt-center room-center", "aria-label": _t("群聊") }, roomHead(v), sessionSyncNote(r, () => roomRefresh(), 'room-sync'), r.error ? h("div", { class: "rt-banner warn", role: "alert" }, r.error, " ", h("button", { class: "btn small", onclick: () => roomRefresh() }, _t("刷新"))) : null, roomApprovals(v), roomTimeline(v), r.diffOpen ? roomDiffDrawer(r.diffOpen) : null, v.room.archived ? h("p", { class: "muted room-archived-note" }, _t("群聊已归档，恢复后可以继续发言。")) : roomComposer());
  if (v) sessionReadingBars(center);
  return h("div", { class: "rt-page" }, rtAccessNote(), h("div", { class: `rt-layout room-layout room-details-layout${ui.rt.listOpen ? " list-open" : ""}` }, rtList(), center));
}
/**
 * 顶栏：返回 / 群名与成员数 / 群详情，不再放状态标签行；
 * 成员、共识板与群设置收进顶部的「群详情」抽屉。
 */
function roomHeadSub(v, members) {
  const writers = members.filter((m) => m.worktree).length;
  return [_t("{length} 名成员", { length: members.length }), writers ? _t("{writers} 名可写", { writers }) : _t("全部只读")].join(" · ");
}
function roomHeadPhone(v, members) {
  return h("header", { class: "rt-head rt-head-phone room-head" },
    h("div", { class: "rt-head-nav" },
      h("button", { type: "button", class: "btn small rt-list-toggle rt-back", "aria-label": _t("会话列表"), "aria-expanded": String(ui.rt.listOpen), onclick: () => roomOpenList() }, "‹"),
      h("div", { class: "rt-title-line" },
        h("h1", { class: "rt-title" }, h("span", { class: "rt-title-text" }, v.room.title)),
        h("p", { class: "rt-head-sub muted small" }, roomHeadSub(v, members))),
      roomNavPill()));
}
function roomHead(v) {
  const members = roomActiveMembers();
  if (rtPhone.matches) return roomHeadPhone(v, members);
  return h("header", { class: "rt-head room-head" }, roomListToggle(),
    h("div", { class: "room-head-main" },
      h("h1", { class: "rt-title" }, v.room.title),
      h("p", { class: "rt-head-sub muted small" }, roomHeadSub(v, members))),
    roomNavPill());
}
/** 副标题：成员数、可写成员（全部只读时点明）、工作目录；抽屉摘要复用 */
function roomSubText(v, members) {
  const writers = members.filter((m) => m.worktree).length;
  return [_t("{length} 名成员", { length: members.length }), writers ? _t("{writers} 名可写", { writers }) : _t("全部只读"), v.room.workspace].filter(Boolean).join(" · ");
}
/* ------------------------------ 轮次导航胶囊（与单聊共用样式和位置记忆） ------------------------------ */
const ROOM_ROUND_NAV_POS_KEY = "pi-agent:rt-round-nav-pos:v1";
let roomRoundNavPosMem = null;
let roomRoundNavDispose = null;
function roomNavReadPos() {
  try {
    const raw = localStorage.getItem(ROOM_ROUND_NAV_POS_KEY);
    if (!raw) return { side: "right", yRatio: 0.5 };
    const parsed = JSON.parse(raw);
    return { side: parsed?.side === "left" ? "left" : "right", yRatio: Number.isFinite(parsed?.yRatio) ? Math.min(1, Math.max(0, parsed.yRatio)) : 0.5 };
  } catch {
    return roomRoundNavPosMem ? { ...roomRoundNavPosMem } : { side: "right", yRatio: 0.5 };
  }
}
function roomNavWritePos(pos) {
  const next = { side: pos.side === "left" ? "left" : "right", yRatio: Math.round(Math.min(1, Math.max(0, pos.yRatio)) * 1000) / 1000 };
  roomRoundNavPosMem = next;
  try { localStorage.setItem(ROOM_ROUND_NAV_POS_KEY, JSON.stringify(next)); } catch {}
}
function roomNavIcon(paths) {
  return typeof rtMiniIcon === "function" ? rtMiniIcon(paths, { size: 16 }) : h("span", { "aria-hidden": "true" }, "·");
}
/** 群聊轮次导航：和单聊同一套竖向胶囊 / 轮次目录 / 拖动停靠；轮次 = 已加载的人类消息 */
function roomRoundNav(box) {
  roomRoundNavDispose?.();
  let disposed = false;
  const id = ui.room.id, gen = ui.room.generation;
  const navId = `room-round-dir-${id || "new"}-${Date.now().toString(36)}`;
  let rounds = [], signature = "", selected = null, frame = 0;
  let pinned = null, railExpanded = false, drag = null, snapTimer = 0, snapEndHandler = null, suppressClick = false;
  let dockPos = roomNavReadPos();
  const navStatus = h("span", { class: "sr-only", role: "status", "aria-live": "polite" });
  const status = h("span", { class: "sr-only", role: "status" });
  const list = h("div", { class: "rt-round-dir-list", id: `${navId}-list` });
  const dirTitleId = `${navId}-title`;
  const dirSub = h("div", { class: "rt-round-dir-head-sub" });
  const panel = h("dialog", { class: "rt-round-dir", closedby: "any", "aria-labelledby": dirTitleId },
    h("div", { class: "rt-round-dir-head" },
      h("div", { class: "rt-round-dir-head-text" },
        h("h2", { class: "rt-round-dir-head-title", id: dirTitleId }, _t("轮次目录")), dirSub),
      h("button", { type: "button", class: "rt-phase-close", "aria-label": _t("关闭轮次目录"), onclick: () => open(false) }, "×")),
    list, status);
  const prev = h("button", { type: "button", class: "rt-round-nav-step", "aria-label": _t("上一轮"), title: _t("上一轮"), onclick: () => step(-1) }, roomNavIcon(["m6 15 6-6 6 6"]));
  const top = h("button", { type: "button", class: "rt-round-nav-top", "aria-label": _t("轮次开始"), title: _t("回到本轮开始"), onclick: () => {
    const round = rounds.find(r => r.seq === selected) || rounds[0];
    if (round) choose(round);
  } }, roomNavIcon(["M6 4h12", "M12 20V9", "m7 13 5-5 5 5"]));
  const topGroup = h("div", { class: "rt-vnav-group", hidden: true }, prev, top);
  const labelText = h("span", {});
  const label = h("button", { type: "button", class: "rt-round-nav-label", "aria-haspopup": "true", "aria-expanded": "false", "aria-controls": list.id,
    onclick: () => { if (!railExpanded) { setRailExpanded(true); return; } if (rounds.length > 1) open(!panel.open); else setRailExpanded(false); } }, labelText);
  const bottom = h("button", { type: "button", class: "rt-round-nav-bottom", "aria-label": _t("轮次末尾"), title: _t("跳到本轮末尾"), onclick: () => jumpRoundEnd() }, roomNavIcon(["M6 20h12", "M12 4v11", "m7 11 5 5 5-5"]));
  const next = h("button", { type: "button", class: "rt-round-nav-step", "aria-label": _t("下一轮"), title: _t("下一轮"), onclick: () => step(1) }, roomNavIcon(["m6 9 6 6 6-6"]));
  const botGroup = h("div", { class: "rt-vnav-group", hidden: true }, bottom, next);
  const consensusCount = h("span", { class: "room-nav-count", hidden: true, "aria-hidden": "true" });
  const consensus = h("button", { type: "button", class: "rt-round-nav-consensus", "aria-haspopup": "dialog", "aria-label": _t("共识"), title: _t("共识"), onclick: () => {
    setRailExpanded(false);
    open(false);
    roomBoardOpen();
  } }, h("span", { class: "rt-round-nav-consensus-label" }, _t("共识")), consensusCount);
  const sep = h("span", { class: "rt-vnav-sep", role: "separator", "aria-orientation": "horizontal", hidden: true });
  const bar = h("div", { class: "rt-round-nav-bar", role: "toolbar", "aria-orientation": "vertical", "aria-label": _t("群导航与轮次导航，可拖动或按 Alt 加方向键移动位置") }, consensus, sep, topGroup, label, botGroup);
  const nav = h("div", { class: "rt-round-nav", hidden: true, "data-dock": dockPos.side }, bar, panel, navStatus);
  const current = () => !disposed && box.isConnected && ui.room.id === id && ui.room.generation === gen && !!ui.room.view;
  const rowFor = seq => box.querySelector(`[data-room-seq="${seq}"]`);
  const gap = 16;
  const clamp = (v, min, max) => Math.min(Math.max(v, min), Math.max(min, max));
  const readInsetPx = (prop, fallbackProp) => {
    const v = parseFloat(getComputedStyle(nav).getPropertyValue(prop));
    if (Number.isFinite(v)) return v;
    const fb = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(fallbackProp));
    return Number.isFinite(fb) ? fb : 8;
  };
  const metrics = () => {
    const wrap = nav.parentElement;
    if (!wrap || nav.hidden) return null;
    const wr = wrap.getBoundingClientRect();
    const bw = bar.offsetWidth || nav.offsetWidth;
    const bh = bar.offsetHeight || nav.offsetHeight;
    if (!wr.width || !wr.height || !bw || !bh) return null;
    const insetL = readInsetPx("--rt-nav-inset-l", "--sp-2");
    const insetR = readInsetPx("--rt-nav-inset-r", "--sp-2");
    const insetY = readInsetPx("--rt-nav-inset-y", "--sp-2");
    const minX = insetL, maxX = Math.max(minX, wr.width - insetR - bw);
    const minY = insetY, maxY = Math.max(minY, wr.height - insetY - bh);
    return { wrap, wr, bw, bh, insetL, insetR, insetY, minX, maxX, minY, maxY };
  };
  const cancelSnap = () => {
    if (snapTimer) { clearTimeout(snapTimer); snapTimer = 0; }
    if (snapEndHandler) { nav.removeEventListener("transitionend", snapEndHandler); snapEndHandler = null; }
    nav.classList.remove("is-snapping");
  };
  const placeDir = () => {
    if (!panel.open) return;
    const center = nav.closest(".rt-center") || document.querySelector(".rt-center");
    const left = center && !rtPhone.matches ? Math.round(center.getBoundingClientRect().left) : 0;
    if (left > 0) panel.style.setProperty("--rt-dir-left", `${left}px`); else panel.style.removeProperty("--rt-dir-left");
  };
  const commitDocked = (m, top) => {
    cancelSnap();
    nav.dataset.dock = dockPos.side;
    nav.classList.remove("is-dragging");
    nav.classList.add("is-placed");
    nav.style.setProperty("--rt-nav-top", `${Math.round(top)}px`);
    nav.style.removeProperty("--rt-nav-x");
    nav.style.removeProperty("--rt-nav-y");
  };
  const applyPosition = () => {
    if (disposed || drag?.dragging) return;
    nav.dataset.dock = dockPos.side;
    const m = metrics();
    if (!m) return;
    commitDocked(m, m.minY + dockPos.yRatio * (m.maxY - m.minY));
  };
  const onOutside = ev => {
    if (nav.contains(ev.target) || panel.contains(ev.target)) return;
    open(false);
    setRailExpanded(false);
  };
  const syncOutsideListener = () => {
    if (panel.open || railExpanded) document.addEventListener("pointerdown", onOutside, true);
    else document.removeEventListener("pointerdown", onOutside, true);
  };
  const setRailExpanded = value => {
    const nextVal = !!value && rounds.length > 1;
    if (nextVal === railExpanded) return;
    railExpanded = nextVal;
    topGroup.hidden = !railExpanded;
    botGroup.hidden = !railExpanded;
    nav.classList.toggle("is-expanded", railExpanded);
    label.classList.toggle("is-active", railExpanded);
    if (!railExpanded) open(false);
    paint();
    syncOutsideListener();
  };
  const open = value => {
    if (!!value === panel.open) return;
    if (!value) { panel.close(); return; }
    if (typeof panel.showModal === "function") panel.showModal(); else panel.setAttribute("open", "");
    label.setAttribute("aria-expanded", "true");
    nav.classList.add("is-open");
    window.addEventListener("resize", placeDir);
    placeDir();
    reveal();
    syncOutsideListener();
  };
  panel.addEventListener("close", () => {
    window.removeEventListener("resize", placeDir);
    label.setAttribute("aria-expanded", "false");
    nav.classList.remove("is-open");
    syncOutsideListener();
  });
  const clearDragListeners = () => {
    window.removeEventListener("pointermove", onPointerMove, true);
    window.removeEventListener("pointerup", onPointerUp, true);
    window.removeEventListener("pointercancel", onPointerCancel, true);
  };
  const snapToEdge = (x, y) => {
    const m = metrics();
    if (!m) { nav.classList.remove("is-dragging"); return; }
    const clampedY = clamp(y, m.minY, m.maxY);
    const centerX = x + m.bw / 2;
    const nextSide = centerX < m.wr.width / 2 ? "left" : "right";
    const targetX = nextSide === "left" ? m.minX : m.maxX;
    const nextRatio = m.maxY > m.minY ? (clampedY - m.minY) / (m.maxY - m.minY) : 0.5;
    const prevSide = dockPos.side;
    dockPos = { side: nextSide, yRatio: nextRatio };
    roomNavWritePos(dockPos);
    nav.dataset.dock = nextSide;
    navStatus.textContent = nextSide !== prevSide ? (nextSide === "left" ? _t("导航胶囊已停靠左侧") : _t("导航胶囊已停靠右侧")) : _t("已调整导航胶囊位置");
    nav.classList.remove("is-dragging");
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reduced || Math.hypot(targetX - x, clampedY - y) < 1) { commitDocked(m, clampedY); return; }
    cancelSnap();
    nav.classList.add("is-snapping");
    nav.style.setProperty("--rt-nav-x", `${Math.round(x)}px`);
    nav.style.setProperty("--rt-nav-y", `${Math.round(y)}px`);
    void nav.offsetWidth;
    nav.style.setProperty("--rt-nav-x", `${Math.round(targetX)}px`);
    nav.style.setProperty("--rt-nav-y", `${Math.round(clampedY)}px`);
    const finishSnap = () => {
      if (disposed || drag?.dragging) return;
      const latest = metrics();
      if (latest) commitDocked(latest, latest.minY + dockPos.yRatio * (latest.maxY - latest.minY)); else cancelSnap();
    };
    snapEndHandler = ev => { if (ev.target !== nav || ev.propertyName !== "transform") return; finishSnap(); };
    nav.addEventListener("transitionend", snapEndHandler);
    snapTimer = setTimeout(finishSnap, 260);
  };
  const onPointerDown = ev => {
    if (ev.button !== 0 || !ev.isPrimary) return;
    if (window.piOtherTouchDown?.(ev)) return;
    const m = metrics();
    if (!m) return;
    cancelSnap();
    const nr = nav.getBoundingClientRect();
    const originX = nr.left - m.wr.left, originY = nr.top - m.wr.top;
    drag = { id: ev.pointerId, startX: ev.clientX, startY: ev.clientY, originX, originY, x: originX, y: originY, dragging: false };
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
  };
  const onPointerMove = ev => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dx = ev.clientX - drag.startX, dy = ev.clientY - drag.startY;
    if (!drag.dragging) {
      if (Math.hypot(dx, dy) < 6) return;
      drag.dragging = true;
      open(false);
      nav.classList.add("is-dragging");
      try { bar.setPointerCapture?.(ev.pointerId); } catch {}
    }
    const m = metrics();
    if (!m) return;
    drag.x = clamp(drag.originX + dx, m.minX, m.maxX);
    drag.y = clamp(drag.originY + dy, m.minY, m.maxY);
    nav.style.setProperty("--rt-nav-x", `${Math.round(drag.x)}px`);
    nav.style.setProperty("--rt-nav-y", `${Math.round(drag.y)}px`);
  };
  const finishPointer = (ev, cancelled) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const currentDrag = drag;
    drag = null;
    clearDragListeners();
    try { if (bar.hasPointerCapture?.(ev.pointerId)) bar.releasePointerCapture(ev.pointerId); } catch {}
    if (!currentDrag.dragging) return;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    if (cancelled) { nav.classList.remove("is-dragging"); applyPosition(); return; }
    snapToEdge(currentDrag.x, currentDrag.y);
  };
  const onPointerUp = ev => finishPointer(ev, false);
  const onPointerCancel = ev => finishPointer(ev, true);
  bar.addEventListener("pointerdown", onPointerDown);
  nav.addEventListener("click", ev => {
    if (suppressClick && ev.detail !== 0) { ev.preventDefault(); ev.stopImmediatePropagation(); suppressClick = false; }
  }, true);
  const dirItems = () => [...list.querySelectorAll(".rt-round-dir-item")];
  const reveal = () => {
    const entry = dirItems().find(n => Number(n.dataset.key) === selected);
    if (!entry) return;
    const offset = entry.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    list.scrollTop = Math.max(0, offset - (list.clientHeight - entry.offsetHeight) / 2);
  };
  const mark = seq => {
    selected = seq;
    for (const node of dirItems()) {
      const active = Number(node.dataset.key) === seq;
      node.classList.toggle("active", active);
      if (active) node.setAttribute("aria-current", "location"); else node.removeAttribute("aria-current");
    }
    paint();
    if (panel.open) reveal();
  };
  const choose = round => {
    open(false);
    const row = rowFor(round.seq);
    if (!row) return;
    mark(round.seq);
    ui.room.atBottom = false;
    pinned = round.seq;
    const boxRect = box.getBoundingClientRect();
    box.scrollTop += row.getBoundingClientRect().top - boxRect.top - gap;
    ui.room.reading = sessionReadingCapture(box, false);
    row.classList.add("room-flash");
    setTimeout(() => row.classList.remove("room-flash"), 1600);
    status.textContent = round.summary;
    schedule();
  };
  const step = dir => {
    const i = rounds.findIndex(r => r.seq === selected);
    const target = rounds[i + dir];
    if (target) choose(target);
  };
  const jumpRoundEnd = () => {
    open(false);
    const i = rounds.findIndex(r => r.seq === selected);
    if (i < 0) return;
    const nextRound = rounds[i + 1];
    if (!nextRound) {
      ui.room.atBottom = true;
      pinned = null;
      box.scrollTop = box.scrollHeight;
      ui.room.reading = sessionReadingCapture(box, true);
      ui.room.newCount = 0;
      schedule();
      return;
    }
    const rows = [...box.querySelectorAll("[data-room-seq]")].filter(row => Number(row.dataset.roomSeq || 0) < nextRound.seq);
    const endRow = rows.at(-1);
    if (endRow) {
      ui.room.atBottom = false;
      const boxRect = box.getBoundingClientRect(), rowRect = endRow.getBoundingClientRect();
      box.scrollTop += (rowRect.bottom - boxRect.bottom) + gap;
      ui.room.reading = sessionReadingCapture(box, false);
      schedule();
    } else choose(nextRound);
  };
  const paint = () => {
    const pending = roomBoardPending(ui.room.view).length;
    consensusCount.hidden = !pending;
    consensusCount.textContent = pending ? String(pending) : "";
    consensus.classList.toggle("has-pending", pending > 0);
    consensus.setAttribute("aria-label", pending ? _t("共识，{n} 条待确认", { n: pending }) : _t("共识"));
    nav.hidden = false;
    const i = rounds.findIndex(r => r.seq === selected);
    const round = rounds[i] || rounds[0];
    const many = rounds.length > 1;
    const showRounds = many;
    label.hidden = !showRounds;
    sep.hidden = !showRounds;
    if (!showRounds) {
      if (railExpanded) setRailExpanded(false);
      if (panel.open) open(false);
      applyPosition();
      return;
    }
    if (round) {
      const n = round.n;
      labelText.textContent = _t("{n}轮", { n });
      label.setAttribute("aria-label", _t("第 {n} 轮，{v2}", { n, v2: railExpanded ? _t("点按展开轮次目录") : _t("点按展开轮次导轨") }));
      prev.hidden = next.hidden = !many;
      prev.disabled = i <= 0;
      next.disabled = i < 0 || i >= rounds.length - 1;
    }
    applyPosition();
  };
  const refresh = () => {
    frame = 0;
    if (!current()) { dispose(); return; }
    const view = ui.room.view;
    const items = (view?.messages || []).filter(m => m.kind === "human").map((m, i) => ({ seq: m.seq, n: i + 1,
      summary: String(m.text || "").replace(/\s+/g, " ").trim().slice(0, 120) || _t("用户消息") }));
    items.sort((a, b) => a.seq - b.seq);
    items.forEach((r, i) => { r.n = i + 1; });
    rounds = items;
    const nextSig = JSON.stringify(rounds.map(r => [r.seq, r.summary]));
    if (signature !== nextSig) {
      signature = nextSig;
      list.replaceChildren(...rounds.map(round => h("button", { type: "button", class: "rt-round-dir-item", "data-key": String(round.seq), onclick: () => choose(round) },
        h("span", { class: "rt-round-dir-no" }, _t("第 {v1} 轮", { v1: round.n })),
        h("span", { class: "rt-round-dir-text" }, round.summary))));
      dirSub.textContent = _t("{rounds} 轮", { rounds: rounds.length });
    }
    if (rounds.length <= 1) { mark(rounds[0]?.seq ?? null); return; }
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    if (!atEnd) pinned = null;
    const boxRect = box.getBoundingClientRect();
    const pinnedRow = atEnd && pinned != null ? rowFor(pinned) : null;
    const pinnedVisible = !!pinnedRow && pinnedRow.getBoundingClientRect().bottom > boxRect.top && pinnedRow.getBoundingClientRect().top < boxRect.bottom;
    let round;
    if (atEnd && pinned != null && pinnedVisible) round = rounds.find(r => r.seq === pinned);
    else if (atEnd) round = rounds.at(-1);
    else {
      const anchorTop = boxRect.top + gap;
      const rows = [...box.querySelectorAll("[data-room-seq]")];
      const anchor = rows.find(row => row.getBoundingClientRect().bottom > anchorTop) || rows.at(-1);
      const seq = Number(anchor?.dataset.roomSeq || rounds[0]?.seq || 0);
      round = rounds.filter(r => r.seq <= seq).at(-1) || rounds[0];
    }
    mark(round?.seq ?? null);
  };
  const schedule = () => { if (!disposed && !frame) frame = requestAnimationFrame(refresh); };
  nav.roomSync = schedule;
  const mutations = new MutationObserver(schedule), resize = new ResizeObserver(schedule);
  const layoutResize = new ResizeObserver(applyPosition);
  const dispose = () => {
    disposed = true; mutations.disconnect(); resize.disconnect(); layoutResize.disconnect();
    clearDragListeners(); cancelSnap();
    document.removeEventListener("pointerdown", onOutside, true);
    window.visualViewport?.removeEventListener("resize", applyPosition);
    window.removeEventListener("resize", placeDir);
    if (panel.open) panel.close();
    if (frame) cancelAnimationFrame(frame); frame = 0;
    if (roomRoundNavDispose === dispose) roomRoundNavDispose = null;
  };
  roomRoundNavDispose = dispose;
  mutations.observe(box, { childList: true, subtree: true, characterData: true });
  resize.observe(box);
  layoutResize.observe(bar);
  window.visualViewport?.addEventListener("resize", applyPosition);
  box.addEventListener("scroll", schedule, { passive: true });
  box.addEventListener("load", schedule, true);
  box.addEventListener("toggle", schedule, true);
  nav.addEventListener("keydown", ev => {
    if (panel.contains(ev.target)) return;
    if (ev.key === "Escape" && railExpanded) { setRailExpanded(false); label.focus(); ev.preventDefault(); return; }
    if (ev.altKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(ev.key)) {
      ev.preventDefault();
      if (ev.key === "ArrowLeft") { dockPos = { ...dockPos, side: "left" }; navStatus.textContent = _t("导航胶囊已停靠左侧"); }
      else if (ev.key === "ArrowRight") { dockPos = { ...dockPos, side: "right" }; navStatus.textContent = _t("导航胶囊已停靠右侧"); }
      else if (ev.key === "ArrowUp") { dockPos = { ...dockPos, yRatio: Math.max(0, dockPos.yRatio - 0.1) }; navStatus.textContent = _t("导航胶囊已上移"); }
      else if (ev.key === "ArrowDown") { dockPos = { ...dockPos, yRatio: Math.min(1, dockPos.yRatio + 0.1) }; navStatus.textContent = _t("导航胶囊已下移"); }
      roomNavWritePos(dockPos);
      applyPosition();
    }
  });
  list.addEventListener("keydown", ev => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(ev.key)) return;
    const buttons = dirItems();
    if (!buttons.length) return;
    ev.preventDefault();
    const at = buttons.indexOf(document.activeElement);
    const to = ev.key === "Home" ? 0 : ev.key === "End" ? buttons.length - 1 : Math.max(0, Math.min(buttons.length - 1, (at < 0 ? buttons.findIndex(b => Number(b.dataset.key) === selected) : at) + (ev.key === "ArrowDown" ? 1 : -1)));
    buttons[to].focus();
  });
  requestAnimationFrame(() => { if (current()) { refresh(); applyPosition(); } });
  return nav;
}
function roomTimeline(v) {
  const r = ui.room, rows = [];
  let last = null;
  for (const m of v.messages) {
    const t = m.createdAt ? Date.parse(m.createdAt) : NaN;
    if (Number.isFinite(t) && (last === null || t - last > 10 * 60_000 || new Date(t).toDateString() !== new Date(last).toDateString())) rows.push(h("div", { class: "room-time-sep" }, new Date(t).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })));
    if (Number.isFinite(t)) last = t;
    // 切到对比视图的轮次：这一轮的成员回复在对比块里显示，不再单独成气泡
    if (m.replyTo && r.roundView[m.replyTo] === "compare") continue;
    rows.push(m.kind === "human" ? roomHumanRow(m, v) : m.kind === "member" ? roomMemberRow(m, v) : roomSystemRow(m));
    if (m.kind === "human" && r.roundView[m.seq] === "compare") rows.push(roomRoundView(m));
  }
  const box = h("div", { class: "rt-transcript room-timeline", role: "log", "aria-label": _t("讨论记录"), "data-keep-scroll": `room-${r.id}`, tabindex: "0",
    onscroll: (ev) => { const el = ev.target; r.atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60; r.reading = sessionReadingCapture(el, r.atBottom); if (r.atBottom) r.newCount = 0; } },
    r.trimmedTail ? h('button', {class:'btn small rt-earlier', onclick: async () => { r.view = null; r.trimmedTail = false; r.atBottom = true; r.reading = {atBottom:true}; await roomRefresh(); if (ui.view === 'rt-room') renderMain(); }}, _t('回到最新的消息')) : null,
    v.hasMore ? h("button", { class: "btn small rt-earlier", onclick: () => roomLoadEarlier(v) }, _t("加载更早的消息")) : null,
    v.messages.length ? rows : h("div", { class: "room-empty" }, roomGroupAvatar(roomActiveMembers().map(roomAvatarSpec), 64), h("p", {}, _t("{v1} 已入群", { v1: roomActiveMembers().map((m) => `@${m.alias}`).join("、") })), h("p", { class: "muted small" }, _t("@ 一个成员请它发言，或输入 @全部 让大家都回复。不 @ 的消息只记为备注。"))),
    roomTyping(v), r.newCount ? h('button', {class:'btn small', onclick: () => { r.atBottom = true; r.newCount = 0; box.scrollTop = box.scrollHeight; }}, _t("{newCount} 条新内容 ↓", { newCount: r.newCount })) : null);
  // 手机下拉／PC 向上滚：在讨论区顶端加载更早的消息，别让浏览器整页刷新
  sessionPullEarlier(box, { hasMore: () => !!v.hasMore, onLoad: () => roomLoadEarlier(v) });
  // 渲染时就决定是否贴底：重绘恢复旧滚动位置会先触发一次 scroll，不能等它再判断
  const stick = r.atBottom;
  requestAnimationFrame(() => { if (box.isConnected) sessionReadingWatch(box, r.reading || { atBottom: stick }); });
  const wrap = h("div", { class: "rt-tx-wrap room-tx-wrap" }, box, roomRoundNav(box));
  return wrap;
}
/** 群聊里往上翻一页更早的消息（按钮与手机下拉共用），保持当前阅读位置 */
function roomLoadEarlier(v) {
  const r = ui.room;
  if (!v || !v.messages.length) return Promise.resolve();
  const first = v.messages[0].seq;
  return roomAction(async () => {
    const id = r.id, gen = r.generation, reading = sessionReadingCapture(document.querySelector('.room-timeline'), false);
    const older = await api(`/api/rooms/${id}?before=${first}&limit=50`);
    if (!roomCurrent(id, gen)) return;
    const combined = [...older.messages, ...v.messages];
    v.messages = combined.slice(0, 200);
    r.trimmedTail ||= combined.length > 200;
    v.hasMore = older.hasMore;
    r.atBottom = false; r.reading = reading;
  });
}
function roomQuoteBlock(q, v) {
  const member = q.source ? roomMember(q.source.memberId) : null;
  const name = q.source ? q.source.alias : q.author?.startsWith("@") ? q.author.slice(1) : _t("你");
  return h("button", { type: "button", class: "room-quote", title: _t("跳到 #{seq}", { seq: q.seq }), onclick: () => roomJump(q.seq) },
    h("span", { class: "room-quote-name" }, member ? roomAvatar(member, "sm") : null, name, q.span ? _t(" · 片段") : ""), h("span", { class: "room-quote-text" }, roomSnippet(q.text, 120)));
}
function roomJump(seq) {
  const el = document.querySelector(`[data-room-seq="${seq}"]`); if (!el) return;
  el.scrollIntoView({ block: "center", behavior: "smooth" }); el.classList.add("room-flash"); setTimeout(() => el.classList.remove("room-flash"), 1600);
}
function roomActions(m) {
  const editable = roomEditable(), member = roomMember(m.memberId), r = ui.room, raw = r.expanded[`raw${m.seq}`];
  const multi = m.kind === "human" && Math.max((m.deliveries || []).length, (m.mentions || []).length) >= 2;
  const comparing = r.roundView[m.seq] === "compare";
  const toggleCompare = () => { if (comparing) delete r.roundView[m.seq]; else { r.roundView[m.seq] = "compare"; void roomRoundLoad(m.seq); } renderMain(); };
  const toggle = (ev) => {
    const wrap = ev.currentTarget.closest(".room-msg-more"), menu = wrap?.querySelector(".room-msg-menu"); if (!menu) return;
    const open = menu.hidden;
    document.querySelectorAll(".room-msg-menu").forEach((x) => { x.hidden = true; x.parentElement?.querySelector(".room-msg-more-btn")?.setAttribute("aria-expanded", "false"); });
    menu.hidden = !open; ev.currentTarget.setAttribute("aria-expanded", String(open));
  };
  return h("div", { class: "room-msg-more" },
    h("button", { type: "button", class: "rt-copy room-msg-more-btn", "aria-label": _t("消息操作"), "aria-haspopup": "true", "aria-expanded": "false", onmousedown: (e) => e.preventDefault(), onclick: toggle }, "⋯"),
    h("div", { class: "room-msg-menu", hidden: true },
      m.kind === "member" && member && !member.removedAt ? h("button", { type: "button", class: "rt-copy room-menu-item", disabled: !editable, onclick: () => roomReply(m) }, _t("回复")) : null,
      multi ? h("button", { type: "button", class: "rt-copy room-menu-item", onclick: toggleCompare }, comparing ? _t("返回聊天") : _t("对比回复")) : null,
      h("button", { type: "button", class: "rt-copy room-menu-item", disabled: !editable, "aria-label": _t("引用 #{seq}", { seq: m.seq }), onclick: () => roomQuote(m) }, _t("引用")),
      h("button", { type: "button", class: "rt-copy room-menu-item", disabled: !editable, "aria-label": _t("引用选区 #{seq}", { seq: m.seq }), onmousedown: (e) => e.preventDefault(), onclick: () => roomQuote(m, true) }, _t("引用选中")),
      rtCopyButton(m.text, _t("复制"), { announce: _t("已复制消息") }),
      m.source ? h("a", { class: "rt-copy room-menu-item", href: `#/rt/${m.source.platformSessionId}`, title: _t("{runtimeKind}/{v2} · 第 {turnNo} 轮 · seq {seqStart}–{seqEnd}", { runtimeKind: m.source.runtimeKind, v2: m.source.model || _t("默认"), turnNo: m.source.turnNo, seqStart: m.source.seqStart, seqEnd: m.source.seqEnd }) }, _t("查看过程")) : null,
      m.kind === "member" ? h("button", { type: "button", class: "rt-copy room-menu-item", onclick: () => { r.expanded[`raw${m.seq}`] = !raw; renderMain(); } }, raw ? _t("看排版") : _t("原文")) : null,
      h("span", { class: "room-seq" }, `#${m.seq}`)));
}
function roomHumanRow(m, v) {
  const deliveries = m.deliveries || [], allDone = deliveries.length > 0 && deliveries.every((d) => d.status === "completed");
  const receipt = allDone ? h("div", { class: "room-receipts" }, h("span", { class: "room-delivered" }, _t("已送达"))) : deliveries.length
    ? h("div", { class: "room-receipts" }, deliveries.filter((d) => d.status !== "completed").map((d) => {
      const member = roomMember(d.memberId);
      return h("span", { class: `room-receipt ${d.status}` }, member ? roomAvatar(member, "sm") : null, `${member ? member.alias : d.memberId} ${ROOM_DELIVERY[d.status] || d.status}`,
        d.error ? h("span", { class: "muted" }, `：${roomSnippet(d.error, 60)}`) : null,
        d.status === "failed" && (!d.operationId || d.retryable) ? h("button", { class: "rt-copy", disabled: !roomEditable(), onclick: () => roomAction(async () => { await api(`/api/rooms/${ui.room.id}/messages/${m.seq}/deliveries/${d.memberId}/retry`, { method: "POST" }); await roomRefresh(); }) }, _t("重试")) : null);
    }))
    : !m.mentions?.length ? h("div", { class: "room-receipts" }, h("span", { class: "muted small" }, _t("备注 · 没有 @ 成员"))) : null;
  return h("div", { class: "room-row human", "data-room-seq": String(m.seq) },
    h("div", { class: "room-meta-line" }, h("span", { class: "room-time" }, roomClock(m.createdAt)), h("strong", {}, _t("你")), roomActions(m)),
    h("div", { class: "room-bubble human" }, (m.quotes || []).map((q) => roomQuoteBlock(q, v)),
      typeof fileDecorate === "function" ? fileDecorate(h("div", { class: "room-text", "data-room-text": String(m.seq) }, roomTextWithMentions(m.text)), {roomId:ui.room.id}) : h("div", { class: "room-text", "data-room-text": String(m.seq) }, roomTextWithMentions(m.text))),
    receipt,
    (m.deliveries || []).length >= 2 ? roomRoundSep(m) : null);
}
function roomMemberRow(m, v) {
  const r = ui.room, member = roomMember(m.memberId), long = roomIsLong(m.text), open = !!r.expanded[m.seq], raw = r.expanded[`raw${m.seq}`];
  const replyTo = m.replyTo ? v.messages.find((x) => x.seq === m.replyTo) : null;
  const suggestions = roomActiveMembers().filter((x) => x.memberId !== m.memberId && m.text.includes(`@${x.alias}`));
  return h("div", { class: "room-row member", "data-room-seq": String(m.seq) },
    h("div", { class: "room-avatar-col" }, roomAvatar(member, "")),
    h("div", { class: "room-body" },
      h("div", { class: "room-meta-line" }, h("strong", {}, roomName(m)),
        h("span", { class: "muted small" }, rtModelShort(m.source?.model || roomModel(member))), h("span", { class: "room-time" }, roomClock(m.createdAt)), roomActions(m)),
      h("div", { class: `room-bubble member${long && !open ? " clipped" : ""}` },
        replyTo ? h("button", { type: "button", class: "room-reply-to", onclick: () => roomJump(replyTo.seq) }, _t("回复 {v1}：{v2}", { v1: roomName(replyTo), v2: roomSnippet(replyTo.text, 40) })) : null,
        raw ? h("div", {},h("div", { class: "room-text room-raw", "data-room-text": String(m.seq) }, m.text),typeof fileCodeReferences === "function" ? fileCodeReferences(m.text,{roomId:r.id,memberId:m.memberId}) : null) : h("div", { class: "room-md", "data-room-text": String(m.seq) }, rtMarkdown(m.text, {roomId:r.id,memberId:m.memberId})),
        long ? h("button", { type: "button", class: "room-more", onclick: () => { r.expanded[m.seq] = !open; renderMain(); } }, open ? _t("收起") : _t("展开全文（{length} 字）", { length: m.text.length })) : null),
      suggestions.length ? h("div", { class: "room-suggest" }, suggestions.map((x) => h("button", { class: "btn small", disabled: !roomEditable(), onclick: () => { r.draft.quotes = [{ seq: m.seq }]; r.draft.text = _t("@{alias} 请接着回应 {v2} 的发言。", { alias: x.alias, v2: roomName(m) }); roomDraftChanged(); renderMain(); roomFocusInput(); } }, _t("建议转给 @{alias}", { alias: x.alias })))) : null));
}
/* ------------------------------ 轮内对比视图：一轮 = 人类消息 + 被 @ 成员的回复 ------------------------------ */

/** 轮次分隔只作时间线标记；对比入口收进人类消息的 ⋯ 菜单，默认不占位置 */
function roomRoundSep(m) {
  const v = ui.room.view;
  let round = 0;
  for (const x of v?.messages || []) { if (x.kind === "human" && Math.max((x.deliveries || []).length, (x.mentions || []).length) >= 2) round++; if (x.seq === m.seq) break; }
  round ||= 1;
  const replies = Math.max((m.deliveries || []).length, (m.mentions || []).length);
  return h("div", { class: "room-round-sep" }, h("span", { class: "room-round-sep-text" }, _t("第 {round} 轮 · {n} 人回复", { round, n: replies })));
}
async function roomRoundLoad(seq, silent = false) {
  const r = ui.room, id = r.id, gen = r.generation, st = r.rounds[seq] || (r.rounds[seq] = { tab: "side", active: null, draft: null });
  if (!silent) { st.loading = true; st.error = ""; }
  try { const data = await api(`/api/rooms/${id}/rounds/${seq}`); if (!roomCurrent(id, gen)) return; const changed = JSON.stringify(st.data) !== JSON.stringify(data); st.data = data; st.changed = changed; st.error = ""; }
  catch (e) { if (roomCurrent(id, gen)) st.error = e.message; }
  st.loading = false;
  if (roomCurrent(id, gen) && (!silent || st.changed || st.error)) {
    const row = document.querySelector(`[data-room-seq="${seq}"]`), current = row?.nextElementSibling;
    const message = r.view?.messages.find(m => m.seq === seq);
    if (current?.classList.contains('room-round') && message) { const reading = sessionReadingCapture(document.querySelector('.room-timeline'), r.atBottom); current.replaceWith(roomRoundView(message)); sessionReadingRestore(document.querySelector('.room-timeline'), reading); }
    else if (!silent) renderMain();
  }
}
function roomRoundState(x) {
  if (x.removed && x.status === "queued") return badge(_t("已移出"), "");
  if (x.status === "completed") return badge(_t("已回复"), "ok");
  if (x.status === "queued") return badge(x.queuePosition ? _t("排队第 {queuePosition} 位", { queuePosition: x.queuePosition }) : _t("排队中"), "warn");
  if (x.status === "dispatching" || x.status === "running") return badge(x.approvals ? _t("等待审批 {approvals}", { approvals: x.approvals }) : _t("回复中"), "accent");
  return badge(ROOM_DELIVERY[x.status] || x.status, x.status === "cancelled" ? "" : "bad");
}
function roomRoundView(m) {
  const r = ui.room, st = r.rounds[m.seq] || {}, d = st.data;
  if (!d) return h("section", { class: "room-round", "aria-label": _t("第 #{seq} 轮对比", { seq: m.seq }) }, st.error ? h("p", { class: "field-error small", role: "alert" }, st.error) : h("p", { class: "muted small" }, _t("读取这一轮…")));
  const members = d.members, canAct = roomEditable();
  if (!members.some((x) => x.memberId === st.active)) st.active = members[0].memberId;
  const writers = members.filter((x) => roomMember(x.memberId)?.worktree);
  const tabs = [["side", _t("并排回复")], ["metrics", _t("指标")], ["diff", _t("文本差异")], ...(writers.length ? [["code", _t("代码改动")]] : [])];
  const best = d.verdict && d.verdict.memberId;
  return h("section", { class: "room-round", "aria-label": _t("第 #{seq} 轮对比", { seq: m.seq }) },
    h("div", { class: "room-round-head" },
      h("strong", {}, _t("对比 · {length} 位成员", { length: members.length })),
      d.settled ? badge(_t("全部结束"), "ok") : badge(_t("还有成员在回复"), "accent"),
      d.verdict ? badge(d.verdict.memberId === null ? _t("都不满意") : _t("最佳：@{v1}", { v1: (members.find((x) => x.memberId === d.verdict.memberId) || {}).alias || "?" }), d.verdict.memberId === null ? "" : "ok") : null,
      h("div", { class: "rt-tabs room-round-tabs", role: "tablist", "aria-label": _t("对比方式") }, tabs.map(([k, label]) => h("button", { type: "button", role: "tab", class: `rt-tab${(st.tab || "side") === k ? " active" : ""}`, "aria-selected": String((st.tab || "side") === k), onclick: () => { st.tab = k; if (k === "code") for (const x of writers) void roomLoadDiff(x.memberId); renderMain(); } }, label))),
    h("button", { type: "button", class: "btn small room-round-back", onclick: () => { delete r.roundView[m.seq]; renderMain(); } }, _t("返回聊天"))),
    st.tab === "code" && writers.length ? h("div", { class: "room-code-list" }, h("p", { class: "muted small" }, _t("可写成员相对群聊起点的全部改动（不只这一轮）。采用会把改动应用到原目录（不暂存、不提交）。")), writers.map((x) => roomDiffPanel(x.memberId)))
      : st.tab === "metrics" ? roomRoundMetrics(members)
      : st.tab === "diff" ? roomRoundDiff(st, members)
      : h("div", {},
        h("div", { class: "rtc-lane-tabs room-round-member-tabs", role: "tablist", "aria-label": _t("成员") }, members.map((x) => h("button", { type: "button", role: "tab", class: `rtc-lane-tab${st.active === x.memberId ? " active" : ""}`, "aria-selected": String(st.active === x.memberId), onclick: () => { st.active = x.memberId; renderMain(); } }, rtAvatar(x.runtimeKind, x.model, "sm"), `@${x.alias}`))),
        h("div", { class: `room-round-cards n${Math.min(members.length, 4)}` }, members.map((x) => {
          const isBest = best === x.memberId, open = !!(st.open && st.open[x.memberId]);
          return h("article", { class: `room-round-card${st.active === x.memberId ? " active" : ""}${isBest ? " best" : ""}`, "aria-label": _t("@{alias} 的回复", { alias: x.alias }) },
            h("header", { class: "room-round-card-head" }, rtAvatar(x.runtimeKind, x.model),
              h("div", { class: "room-round-card-title" }, h("strong", {}, `@${x.alias}`), h("span", { class: "muted small" }, [x.roleName, rtModelShort(x.model)].filter(Boolean).join(" · ") || RT_KIND[x.runtimeKind])),
              isBest ? badge(_t("最佳"), "ok") : null, roomRoundState(x)),
            h("div", { class: `room-round-card-body${x.reply && roomIsLong(x.reply.text) && !open ? " clipped" : ""}` },
              x.reply ? rtMarkdown(x.reply.text, {roomId:r.id,memberId:x.memberId}) : h("p", { class: "muted small" }, x.error ? x.error : x.status === "queued" ? _t("排队中：等同一运行时有空位") : x.status === "cancelled" ? _t("已取消，没有回复") : _t("还没有回复")),
              x.reply && roomIsLong(x.reply.text) ? h("button", { type: "button", class: "room-more", onclick: () => { st.open = { ...(st.open || {}), [x.memberId]: !open }; renderMain(); } }, open ? _t("收起") : _t("展开全文（{length} 字）", { length: x.reply.text.length })) : null),
            h("footer", { class: "room-round-card-foot" },
              x.reply && canAct ? h("button", { type: "button", class: `btn small${isBest ? " primary" : ""}`, disabled: isBest, onclick: () => roomRoundVerdict(m.seq, x.memberId) }, isBest ? _t("已选为最佳") : _t("选为最佳")) : null,
              x.reply && canAct && !x.removed ? h("button", { type: "button", class: "btn small", onclick: () => { const msg = r.view.messages.find((y) => y.seq === x.reply.seq); if (msg) roomReply(msg); } }, _t("回复它")) : null,
              x.platformSessionId ? h("a", { class: "btn small", href: `#/rt/${x.platformSessionId}` }, _t("查看过程")) : null));
        }))),
    roomRoundVerdictBar(m.seq, d, canAct));
}
function roomRoundMetrics(members) {
  const done = members.filter((x) => x.status === "completed");
  const pick = (val) => { const xs = done.map((x) => [x.memberId, val(x)]).filter(([, n]) => typeof n === "number"); return xs.length >= 2 ? xs.reduce((a, b) => b[1] < a[1] ? b : a)[0] : null; };
  const fastest = pick((x) => x.metrics.durationMs), cheapest = pick((x) => x.metrics.usage.total);
  const tok = (x, k) => x.metrics.usage[k] === undefined ? (x.metrics.usageCoverage === "unknown" ? _t("未知") : "—") : rtNum(x.metrics.usage[k]);
  const rows = [
    [_t("状态"), (x) => [roomRoundState(x), x.error ? h("div", { class: "small muted" }, roomSnippet(x.error, 80)) : null]],
    [_t("运行时"), (x) => RT_KIND[x.runtimeKind]],
    [_t("模型"), (x) => rtModelShort(x.model) || _t("runtime 默认")],
    [_t("推理强度"), (x) => x.effort || _t("默认")],
    [_t("本轮耗时"), (x) => [rtcDuration(x.metrics.durationMs), x.memberId === fastest ? badge(_t("最快"), "ok") : null]],
    [_t("输入 token"), (x) => tok(x, "input")],
    [_t("缓存读 / 写 token"), (x) => `${tok(x, "cachedInput")} / ${tok(x, "cacheCreation")}`],
    [_t("输出 token"), (x) => tok(x, "output")],
    [_t("合计 token"), (x) => [tok(x, "total"), x.memberId === cheapest ? badge(_t("最省"), "ok") : null]],
    [_t("工具调用"), (x) => `${x.metrics.toolCalls}${x.metrics.toolFailures ? _t("（失败 {toolFailures}）", { toolFailures: x.metrics.toolFailures }) : ""}`],
    [_t("错误"), (x) => String(x.metrics.errors)]
  ];
  return h("div", {}, h("div", { class: "rtc-table-wrap", "data-keep-scroll-x": "room-round-metrics" },
    h("table", { class: "rtc-table" },
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, _t("指标")), members.map((x) => h("th", { scope: "col" }, h("span", { class: "rtc-th" }, rtAvatar(x.runtimeKind, x.model, "sm"), `@${x.alias}`))))),
      h("tbody", {}, rows.map(([label, cell]) => h("tr", {}, h("th", { scope: "row" }, label), members.map((x) => h("td", {}, cell(x)))))))),
    h("p", { class: "muted small" }, _t("指标只算这一轮：耗时为这一轮的开始到结束，token 为这一轮内各 runtime 回报的用量（口径因 runtime 而异），未回报的显示「未知」。")));
}
function roomRoundDiff(st, members) {
  const withReply = members.filter((x) => x.reply);
  if (withReply.length < 2) return h("p", { class: "muted small" }, _t("至少两位成员回复后才能比较"));
  if (!st.diff || !withReply.some((x) => x.memberId === st.diff.a) || !withReply.some((x) => x.memberId === st.diff.b)) st.diff = { a: withReply[0].memberId, b: withReply[1].memberId };
  const d = st.diff, A = withReply.find((x) => x.memberId === d.a), B = withReply.find((x) => x.memberId === d.b);
  const sel = (k, label) => h("label", { class: "rtc-diff-pick" }, label, (() => { const el = h("select", { "aria-label": _t("差异 {label}", { label }), onchange: (ev) => { d[k] = ev.target.value; renderMain(); } }, withReply.map((x) => h("option", { value: x.memberId }, `@${x.alias}`))); el.value = d[k]; return el; })());
  const diff = d.a === d.b ? null : rtcLineDiff(A.reply.text, B.reply.text);
  return h("section", { class: "rtc-diff-panel", "aria-label": _t("文本差异") },
    h("div", { class: "rtc-diff-head" }, sel("a", "−"), h("button", { type: "button", class: "btn small", "aria-label": _t("交换两侧"), onclick: () => { st.diff = { a: d.b, b: d.a }; renderMain(); } }, "⇄"), sel("b", "+")),
    d.a === d.b ? h("p", { class: "muted small" }, _t("请选择两位不同的成员"))
      : !diff ? h("p", { class: "muted small" }, _t("回复太长，不做逐行差异；请用并排回复查看"))
      : diff.every(([op]) => op === "=") ? h("p", { class: "muted small" }, _t("两条回复完全相同"))
      : h("div", { class: "rtc-diff", role: "region", "aria-label": _t("逐行差异") }, rtcDiffRows(diff)));
}
async function roomRoundVerdict(seq, memberId, note) {
  const r = ui.room, st = r.rounds[seq];
  try {
    st.data = await api(`/api/rooms/${r.id}/rounds/${seq}/verdict`, { method: "POST", body: JSON.stringify({ memberId, note: note ?? st.draftNote ?? "" }) });
    st.error = ""; announce(memberId === null ? _t("已记录：都不满意") : _t("已选为最佳回复"));
  } catch (e) { st.error = e.message; }
  renderMain();
}
function roomRoundVerdictBar(seq, d, canAct) {
  const st = ui.room.rounds[seq], v = d.verdict;
  if (st.draftNote === undefined) st.draftNote = v ? v.note : "";
  return h("div", { class: "room-round-verdict" },
    v ? h("span", { class: "small" }, v.memberId === null ? _t("结论：都不满意") : _t("结论：最佳是 @{v1}", { v1: (d.members.find((x) => x.memberId === v.memberId) || {}).alias || "?" }), v.note ? `。${v.note}` : "", h("span", { class: "muted" }, ` · ${rtTime(v.at)}`)) : h("span", { class: "muted small" }, _t("还没有结论：在回复卡片上「选为最佳」，或者都不满意")),
    canAct ? h("input", { type: "text", class: "room-round-note", "aria-label": _t("第 #{seq} 轮结论备注", { seq }), maxlength: "2000", placeholder: _t("理由（可选，选最佳时一起记录）"), value: st.draftNote, oninput: (ev) => { st.draftNote = ev.target.value; } }) : null,
    canAct && v && v.memberId ? h("button", { type: "button", class: "btn small", onclick: () => roomRoundVerdict(seq, v.memberId, st.draftNote) }, _t("更新理由")) : null,
    canAct ? h("button", { type: "button", class: "btn small", onclick: () => roomRoundVerdict(seq, null, st.draftNote) }, _t("都不满意")) : null,
    st.error ? h("span", { class: "field-error small", role: "alert" }, st.error) : null);
}
/* ------------------------------ 审批：可写成员按所选权限请求批准 ------------------------------ */

function roomApprovals(v) {
  const pending = v.members.flatMap((m) => (m.approvals || []).map((ap) => ({ m, ap })));
  const granted = v.members.filter((m) => !m.removedAt && m.session && m.session.approvalGrant);
  if (!pending.length && !granted.length) return h("section", { class: "room-approvals", "aria-label": _t("待你审批"), hidden: true });
  const gate = rtApprovalGate(ui.rt.access, ui.room.statusConfirmed, ui.room.syncError);
  const decide = (m, ap, approve, scope, answers) => roomAction(async () => {
    await api(`/api/runtime-sessions/${m.platformSessionId}/approvals/${ap.approvalId}`, { method: "POST", body: JSON.stringify({ approve, paramsDigest: ap.paramsDigest, turnNo: ap.turnNo, ...(scope ? { scope } : {}), ...(answers ? { answers } : {}) }) });
    rtQuestionDrafts.delete(ap.approvalId);
    announce(ap.kind === "question" ? (approve ? _t("已回答") : _t("已跳过")) : scope === "session" ? _t("已批准，@{alias} 本会话之后的审批自动批准", { alias: m.alias }) : approve ? _t("已批准本次") : _t("已拒绝")); await roomRefresh();
  });
  const revoke = (m) => roomAction(async () => {
    await api(`/api/runtime-sessions/${m.platformSessionId}/approval-grant/revoke`, { method: "POST", body: "{}" });
    announce(_t("已撤销 @{alias} 的全部授权", { alias: m.alias })); await roomRefresh();
  });
  return h("section", { class: "room-approvals", "aria-label": _t("待你审批") },
    granted.map((m) => h("div", { class: "rt-banner rt-grant", role: "status" },
      _t("@{alias}：本会话已全部授权，之后的审批自动批准（{grantedBy} · {at}）。", { alias: m.alias, grantedBy: m.session.approvalGrant.grantedBy, at: rtTime(m.session.approvalGrant.at) }),
      gate.canAct ? h("button", { type: "button", class: "btn small", disabled: !!ui.room.busy, onclick: () => revoke(m) }, _t("撤销全部授权")) : null)),
    pending.map(({ m, ap }) => ap.kind === "question"
      ? rtQuestionCard(ap, { label: `@${m.alias}`, gate, busy: ui.room.busy, onSubmit: (answers) => decide(m, ap, true, undefined, answers), onSkip: () => decide(m, ap, false) })
      : h("div", { class: "room-approval" },
        h("div", { class: "room-approval-head" }, roomAvatar(m, "sm"), h("strong", {}, `@${m.alias}`), h("span", {}, ap.title), h("span", { class: "muted small" }, ap.scope)),
        h("pre", { class: "room-approval-action" }, ap.action),
        rtApprovalActionRow(gate, _t("当前入口没有控制权限"), (waiting) =>
          rtApprovalButtons(ap, !!ui.room.busy || waiting, (approve, scope) => decide(m, ap, approve, scope),
            _t("批准这一项，并让 @{alias} 本会话之后的审批都自动批准（可随时撤销）", { alias: m.alias }), "btn small"), "room-approval-acts"))));
}

/* ------------------------------ 代码改动：可写成员相对群聊起点的全部改动，查看后二次确认采用 ------------------------------ */

async function roomLoadDiff(memberId) {
  const r = ui.room, id = r.id, gen = r.generation, st = (r.diffs ||= {})[memberId] || (r.diffs[memberId] = {});
  st.loading = true; st.error = '';
  try { const d = await api(`/api/rooms/${id}/members/${memberId}/diff`); if (!roomCurrent(id, gen)) return; st.data = d; st.error = ''; }
  catch (e) { if (roomCurrent(id, gen)) st.error = e.message; }
  st.loading = false; if (roomCurrent(id, gen)) renderMain();
}
function roomDiffPanel(memberId) {
  const r = ui.room, m = roomMember(memberId), st = (r.diffs || {})[memberId] || {}, d = st.data, wt = r.view.room.worktree;
  const canAct = roomEditable();
  const adopt = () => roomAction(async () => {
    await api(`/api/rooms/${r.id}/members/${memberId}/adopt`, { method: "POST", body: JSON.stringify({ patchHash: d.patchHash }) });
    st.confirm = false; announce(_t("已把 @{alias} 的改动应用到原目录", { alias: m.alias })); await roomRefresh(); await roomLoadDiff(memberId);
  });
  return h("article", { class: "room-diff", "aria-label": _t("@{v1} 的代码改动", { v1: m ? m.alias : memberId }) },
    h("header", { class: "room-diff-head" }, m ? roomAvatar(m, "sm") : null, h("strong", {}, `@${m ? m.alias : memberId}`),
      d ? h("span", { class: "muted small" }, d.files.length ? _t("{length} 个文件 · +{added} −{deleted}", { length: d.files.length, added: d.added, deleted: d.deleted }) : _t("还没有改动")) : null,
      d && d.adopted ? badge(_t("已采用"), "ok") : null,
      h("button", { type: "button", class: "rt-copy", onclick: () => void roomLoadDiff(memberId) }, st.loading ? _t("读取中…") : _t("刷新"))),
    st.error ? h("p", { class: "field-error small", role: "alert" }, st.error) : null,
    !d ? (st.loading ? h("p", { class: "muted small" }, _t("读取改动…")) : null) : [
      d.files.length ? h("ul", { class: "room-diff-files" }, d.files.map((f) => h("li", {}, h("code", {}, f.path), h("span", { class: "muted small" }, f.binary ? _t(" 二进制") : ` +${f.added} −${f.deleted}`)))) : null,
      d.files.length ? h("details", { class: "room-diff-patch" }, h("summary", {}, d.truncated ? _t("完整补丁（已截断显示，原文 {originalChars} 字符）", { originalChars: d.truncated.originalChars }) : _t("完整补丁")), rtcPatchView(d.patch)) : null,
      d.files.length && canAct && !d.adopted ? (st.confirm
        ? h("div", { class: "rt-banner warn room-adopt-confirm", role: "alertdialog", "aria-label": _t("确认采用") },
          h("p", {}, _t("将把 @{alias} 的 {length} 个文件改动（+{added} −{deleted}）应用到 {v5} 的工作区：不暂存、不提交；原目录已有冲突的改动时整体不应用。", { alias: m.alias, length: d.files.length, added: d.added, deleted: d.deleted, v5: wt ? wt.repoRoot : _t("原目录") })),
          h("div", { class: "rt-actions" }, h("button", { type: "button", class: "btn small", onclick: () => { st.confirm = false; renderMain(); } }, _t("取消")), h("button", { type: "button", class: "btn small primary", onclick: adopt }, _t("确认采用"))))
        : h("button", { type: "button", class: "btn small primary", onclick: () => { st.confirm = true; renderMain(); } }, _t("采用到原目录"))) : null]);
}
function roomDiffDrawer(memberId) {
  const r = ui.room, m = roomMember(memberId);
  if (!m || !m.worktree) { r.diffOpen = null; return null; }
  return h("section", { class: "room-diff-drawer", "aria-label": _t("代码改动") },
    h("div", { class: "room-diff-drawer-head" }, h("strong", {}, _t("代码改动")), h("span", { class: "muted small" }, _t("相对群聊起点 {v1}", { v1: r.view.room.worktree ? r.view.room.worktree.baseCommit.slice(0, 10) : "" })), h("button", { type: "button", class: "btn small", onclick: () => { r.diffOpen = null; renderMain(); } }, _t("关闭"))),
    roomDiffPanel(memberId));
}
function roomSystemRow(m) { if (m.historyCount) return h("div", { "data-room-seq": String(m.seq) }, roomHistory(m.text, m.historyCount)); return h("div", { class: "room-row system", "data-room-seq": String(m.seq) }, h("span", { class: "room-system" }, `${m.author?.startsWith("@") ? `${m.author} · ` : ""}${m.text}`)); }
/** 正在回复 / 排队 / 等待审批的成员：像群聊里的「正在输入」 */
function roomTyping(v) {
  const items = roomActiveMembers().map((m) => {
    const s = m.session?.status, approvals = m.approvals?.length || 0, d = roomMemberDelivery(v, m);
    const state = approvals ? _t("等待你审批 {approvals} 项", { approvals }) : ["running", "creating", "dispatching"].includes(s) || ["running", "dispatching"].includes(d) ? _t("正在回复") : s === "stopping" ? _t("正在停止") : m.queuePosition || m.pendingDeliveries || d === "queued" ? _t("排队中") : null;
    if (!state) return null;
    return h("span", { class: "room-typing-item" }, `@${m.alias} ${state}`, state === _t("正在回复") ? h("span", { class: "room-dots", "aria-hidden": "true" }, h("i"), h("i"), h("i")) : null);
  }).filter(Boolean);
  return items.length ? h("div", { class: "room-typing room-typing-line", "aria-live": "polite" }, items) : null;
}
function roomComposer() {
  const r = ui.room, draft = r.draft, editable = roomEditable(), members = roomActiveMembers();
  const popup = editable ? roomPopup() : null, items = popup?.items || [];
  if (r.pick >= items.length) r.pick = 0;
  const targets = roomMentionsIn(draft.text).map(roomMember).filter(Boolean);
  const quoted = (seq) => r.view.messages.find((m) => m.seq === seq);
  return h("div", { class: "rt-composer room-composer", "data-startup-send-ready": String(editable) },
    items.length ? h("div", { class: "room-popup", role: "listbox", "aria-label": popup.kind === "at" ? _t("选择成员") : _t("快捷指令") }, items.map((it, i) => h("button", { type: "button", role: "option", class: `room-popup-item${i === r.pick ? " active" : ""}`, "aria-selected": String(i === r.pick), onmousedown: (e) => e.preventDefault(), onclick: () => roomPick(it) },
      it.member ? roomAvatar(it.member, "sm") : h("span", { class: "room-popup-icon", "aria-hidden": "true" }, popup.kind === "at" ? "@" : "/"), h("span", { class: "room-popup-label" }, it.label), h("span", { class: "muted small" }, it.hint)))) : null,
    h("div", { class: "rt-compose-row room-compose-card" },
      h("div", { class: "room-compose-field" },
        draft.quotes.length ? h("div", { class: "room-quote-bar" }, draft.quotes.map((q) => { const m = quoted(q.seq); return h("span", { class: "room-quote-chip" },
          h("span", { class: "room-quote-chip-text" }, `↩ ${m ? roomName(m) : `#${q.seq}`}：${m ? roomSnippet(q.span ? m.text.slice(q.span.start, q.span.end) : m.text, 50) : ""}`),
          h("button", { type: "button", class: "rt-copy", "aria-label": _t("移除引用 #{seq}", { seq: q.seq }), disabled: r.busy || !ui.rt.access?.control, onclick: () => { draft.quotes = draft.quotes.filter((x) => x !== q); roomDraftChanged(); renderMain(); } }, "×")); })) : null,
        h("textarea", { rows: 2, class: "rt-input", value: draft.text, maxlength: 12000, disabled: r.busy || !ui.rt.access?.control, "aria-label": _t("人类指令"), "data-key": "room-input",
          placeholder: members.length ? _t("发消息，@{alias} 或 @全部 请成员回复；输入 / 用快捷指令", { alias: members[0].alias }) : _t("发消息"),
          oninput: (e) => { draft.text = e.target.value; r.pick = 0; roomDraftChanged(); renderMain(); },
          onkeydown: (ev) => {
            if (items.length && ["ArrowDown", "ArrowUp"].includes(ev.key)) { ev.preventDefault(); r.pick = (r.pick + (ev.key === "ArrowDown" ? 1 : items.length - 1)) % items.length; renderMain(); return; }
            if (items.length && (ev.key === "Tab" || (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing))) { ev.preventDefault(); roomPick(items[r.pick]); return; }
            if (rtIsSendKey(ev)) { ev.preventDefault(); void roomSend(); }
          } })),
      h("div", { class: "room-compose-tools" },
        h("button", { type: "button", class: "rt-copy room-tool", disabled: !editable, onclick: () => { const t = draft.text; draft.text = (t && !/\s$/.test(t) ? `${t} ` : t) + "@"; roomDraftChanged(); renderMain(); roomFocusInput(); } }, "@ ", _t("成员")),
        h("button", { type: "button", class: "rt-copy room-tool", disabled: !editable, onclick: () => { const t = draft.text; draft.text = (t && !/\s$/.test(t) ? `${t} ` : t) + "/"; roomDraftChanged(); renderMain(); roomFocusInput(); } }, "/ ", _t("指令")),
        h("button", { type: "button", class: "btn primary room-send", disabled: !editable || !draft.text.trim(), onclick: () => void roomSend() }, r.busy ? _t("发送中…") : _t("发送")))),
    h("p", { class: "small muted room-hint sr-only", "aria-live": "polite" }, !editable && !ui.rt.access?.control ? _t("当前入口没有控制权限") : targets.length ? _t("发给 {v1}{v2}；正在回复的成员会排队", { v1: targets.map((m) => `@${m.alias}`).join("、"), v2: draft.quotes.length ? _t(" · 附带 {length} 条引用", { length: draft.quotes.length }) : "" }) : _t("没有 @ 成员：只记为备注。Enter 发送，Shift + Enter 换行")));
}
function roomSide(v) {
  const r = ui.room, room = v.room, control = r.statusConfirmed !== false && ui.rt.access?.control && !r.busy;
  const tab = roomDetailsTab();
  if (tab === "settings") return h("div", { class: "room-details-panel room-details-settings" },
    h("p", { class: "small muted room-workspace" }, room.workspace),
    roomTitleEditor(room, control),
    roomSettings(room.settings, (settings) => roomAction(async () => { await api(`/api/rooms/${r.id}/settings`, { method: "PATCH", body: JSON.stringify(settings) }); await roomRefresh(); }), !control || room.archived),
    control ? h("div", { class: "room-settings-acts" },
      h("button", { type: "button", class: "btn small", onclick: async () => { if (!room.archived && !(await roomConfirmArchive(r.id))) return; void roomAction(async () => { await api(`/api/rooms/${r.id}/archive`, { method: "POST", body: JSON.stringify({ archived: !room.archived }) }); rtArchiveInvalidate(); await roomRefresh(); }); } }, room.archived ? _t("恢复群聊") : _t("归档群聊")),
      h("button", { type: "button", class: "btn small danger", onclick: () => { r.deleteConfirm = !r.deleteConfirm; renderMain(); roomDetailsSync(); } }, _t("删除群聊"))) : null,
    r.deleteConfirm ? h("div", { class: "room-delete-confirm" }, h("p", { class: "small" }, _t("删除群聊、成员平台记录和快照；原生记录保留。")), h("button", { type: "button", class: "btn danger small", disabled: !control, onclick: () => roomAction(async () => { await api(`/api/rooms/${r.id}`, { method: "DELETE" }); r.deleteConfirm = false; ui.rt.dir = null; location.hash = "#/rt"; }) }, _t("确认删除"))) : null);
  const members = roomActiveMembers();
  const status = (m) => {
    if (m.removedAt) return _t("已移出");
    if (m.approvals?.length) return _t("等待审批 {length}", { length: m.approvals.length });
    const d = roomMemberDelivery(v, m);
    if (["running", "creating"].includes(m.session?.status) || ["running", "dispatching"].includes(d)) return _t("回复中");
    if (m.session?.status === "waiting-input") return _t("等待审批");
    if (m.session?.status === "stopping") return _t("停止中");
    if (d === "queued" || m.pendingDeliveries) return _t("排队中");
    return ({ idle: _t("空闲"), unknown: _t("结果未知"), failed: _t("失败"), interrupted: _t("被中断") })[m.session?.status] || _t("空闲");
  };
  const toggleMemberMenu = (ev) => {
    const wrap = ev.currentTarget.closest(".room-member-more"), menu = wrap?.querySelector(".room-member-menu"); if (!menu) return;
    const open = menu.hidden;
    document.querySelectorAll(".room-member-menu").forEach((x) => { x.hidden = true; x.parentElement?.querySelector(".room-member-more-btn")?.setAttribute("aria-expanded", "false"); });
    menu.hidden = !open; ev.currentTarget.setAttribute("aria-expanded", String(open));
  };
  return h("div", { class: "room-details-panel room-details-members" },
    h("div", { class: "room-details-summary" }, roomGroupAvatar(members.map(roomAvatarSpec), 40),
      h("div", { class: "room-details-title-wrap" },
        h("strong", { class: "room-details-title" }, room.title),
        h("p", { class: "muted small" }, roomSubText(v, members)))),
    h("ul", { class: "room-member-list" }, v.members.map((m) => {
      const acts = [];
      if (m.worktree && room.worktree && !room.worktree.cleanedAt) acts.push(h("button", { type: "button", class: "rt-copy room-menu-item", onclick: () => { r.diffOpen = m.memberId; roomDetailsDialog()?.close(); void roomLoadDiff(m.memberId); renderMain(); } }, _t("代码改动")));
      if (!m.removedAt && roomEditable()) acts.push(h("button", { type: "button", class: "rt-copy room-menu-item", onclick: () => { if (!roomMentionsIn(r.draft.text).includes(m.memberId)) r.draft.text = `@${m.alias} ${r.draft.text}`; roomDraftChanged(); roomDetailsDialog()?.close(); renderMain(); roomFocusInput(); } }, _t("@它")));
      if (control && ["running", "creating", "waiting-input", "stopping"].includes(m.session?.status)) acts.push(h("button", { type: "button", class: "rt-copy room-menu-item", onclick: () => roomAction(async () => { await api(`/api/runtime-sessions/${m.platformSessionId}/interrupt`, { method: "POST", body: JSON.stringify({ idempotencyKey: roomKey(), expectedRevision: m.session.bindingRevision }) }); await roomRefresh(); }) }, _t("停止")));
      if (control && !m.removedAt && !room.archived) acts.push(h("button", { type: "button", class: "rt-copy room-menu-item", onclick: () => roomAction(async () => { await api(`/api/rooms/${r.id}/members/${m.memberId}`, { method: "DELETE" }); await roomRefresh(); }) }, _t("移出")));
      const perm = m.worktree ? roomPermLabel(m.binding.runtimeKind, m.binding.permissionMode) : _t("只读");
      return h("li", { class: `room-member${m.removedAt ? " removed" : ""}` },
        h("a", { class: "room-member-link", href: `#/rt/${m.platformSessionId}`, "aria-label": _t("查看 @{alias} 会话", { alias: m.alias }) },
          roomAvatar(m), h("span", { class: "room-member-line" }, h("strong", {}, `@${m.alias}`),
            h("span", { class: "muted small" }, `${perm} · ${status(m)}${m.queuePosition ? _t(" · 排队 {queuePosition}", { queuePosition: m.queuePosition }) : ""}`))),
        acts.length ? h("div", { class: "room-member-more" },
          h("button", { type: "button", class: "rt-copy room-member-more-btn", "aria-label": _t("@{alias} 的操作", { alias: m.alias }), "aria-haspopup": "true", "aria-expanded": "false", onclick: toggleMemberMenu }, "⋯"),
          h("div", { class: "room-member-menu", hidden: true }, acts)) : null);
    })),
    control && !room.archived ? (r.join
      ? h("div", { class: "room-join" }, roomMemberEditor(r.join, roomActiveMembers().length), h("button", { class: "btn small primary", disabled: !control, onclick: () => roomAction(async () => { await api(`/api/rooms/${r.id}/members`, { method: "POST", body: JSON.stringify(roomMemberPayload(r.join)) }); r.join = null; await roomRefresh(); }) }, _t("确认邀请")), h("button", { class: "btn small", onclick: () => { r.join = null; renderMain(); roomDetailsSync(); } }, _t("取消")))
      : h("button", { class: "btn small room-invite", onclick: () => roomAction(async () => { await rtLoadProfiles(); r.join = { alias: _t("新成员", { _ctx: "alias" }), runtimeKind: "codex", model: "", effort: "" }; renderMain(); roomDetailsSync(); }) }, _t("＋ 邀请成员"))) : null);
}
/* ------------------------------ 共识板：成员提议、人确认；已定 / 待定 / 负责 ------------------------------ */

const ROOM_BOARD_KINDS = [["decided", _t("已定")], ["open", _t("待定")], ["owner", _t("负责")]];
const roomBoardLabel = (kind) => (ROOM_BOARD_KINDS.find(([k]) => k === kind) || [, kind])[1];
function roomBoardItems(v) { return (v?.room?.board || []).filter((x) => x.state !== "dismissed"); }
function roomBoardPending(v) { return roomBoardItems(v).filter((x) => x.state === "proposed"); }
async function roomBoardSave(path, method, body, done) {
  await roomAction(async () => { await api(`/api/rooms/${ui.room.id}/board${path}`, { method, body: JSON.stringify(body) }); done?.(); await roomRefresh(); });
  roomBoardSheetSync();
}
function roomBoardOwnerName(x) {
  if (x.kind !== "owner") return "";
  const m = x.ownerMemberId ? roomMember(x.ownerMemberId) : null;
  return m ? `@${m.alias}` : _t("你");
}
/** 来源：#消息号 可点跳到时间线；人加的条目只写「你」 */
function roomBoardSource(x) {
  const by = x.source.memberId ? x.source.by : _t("你");
  return [x.source.seq ? h("button", { type: "button", class: "rt-copy room-board-seq", title: _t("跳到 #{seq}", { seq: x.source.seq }), onclick: () => { document.querySelector(".room-board-sheet")?.close(); roomJump(x.source.seq); } }, `#${x.source.seq}`) : null, h("span", {}, by)];
}
function roomBoardOwnerSelect(value, onChange) {
  const el = h("select", { "aria-label": _t("负责人"), onchange: (e) => onChange(e.target.value || null) },
    h("option", { value: "" }, _t("你")), roomActiveMembers().map((m) => h("option", { value: m.memberId }, `@${m.alias}`)));
  el.value = value || ""; return el;
}
/** 添加 / 修改共用的小表单：类型、负责人（负责项）、内容 */
function roomBoardForm(draft, key, submitLabel, onSubmit, onCancel) {
  const kind = h("select", { "aria-label": _t("类型"), onchange: (e) => { draft.kind = e.target.value; renderMain(); roomBoardSheetSync(); } }, ROOM_BOARD_KINDS.map(([k, label]) => h("option", { value: k }, label)));
  kind.value = draft.kind;
  return h("form", { class: "room-board-form", onsubmit: (e) => { e.preventDefault(); if (draft.text.trim()) onSubmit(); } },
    h("div", { class: "room-board-form-row" }, kind, draft.kind === "owner" ? roomBoardOwnerSelect(draft.ownerMemberId, (id) => { draft.ownerMemberId = id; }) : null),
    h("input", { type: "text", "data-key": key, value: draft.text, maxlength: "300", "aria-label": _t("共识内容"), placeholder: draft.kind === "owner" ? _t("负责做什么") : draft.kind === "open" ? _t("还没定的问题") : _t("已经定下的结论"), oninput: (e) => { draft.text = e.target.value; } }),
    h("div", { class: "room-board-acts" }, h("button", { type: "button", class: "btn small", onclick: onCancel }, _t("取消")), h("button", { type: "submit", class: "btn small primary" }, submitLabel)));
}
function roomBoardItem(x, canAct) {
  const r = ui.room, edit = r.boardEdit && r.boardEdit.id === x.id ? r.boardEdit : null, pending = x.state === "proposed";
  if (edit) return h("li", { class: "room-board-item" }, roomBoardForm(edit, "room-board-edit", pending ? _t("保存并确认") : _t("保存"),
    () => roomBoardSave(`/${x.id}`, "PATCH", { kind: edit.kind, text: edit.text, ...(edit.kind === "owner" ? { ownerMemberId: edit.ownerMemberId ?? null } : {}), ...(pending ? { state: "confirmed" } : {}) }, () => { r.boardEdit = null; }),
    () => { r.boardEdit = null; renderMain(); roomBoardSheetSync(); }));
  const owner = roomBoardOwnerName(x);
  const startEdit = () => { r.boardEdit = { id: x.id, kind: x.kind, text: x.text, ownerMemberId: x.ownerMemberId ?? null }; r.boardAdd = null; renderMain(); roomBoardSheetSync(); };
  return h("li", { class: `room-board-item${pending ? " pending" : ""}${x.done ? " done" : ""}` },
    h("p", { class: "room-board-text" }, pending ? h("span", { class: "room-board-kind" }, `${roomBoardLabel(x.kind)}：`) : null, owner ? h("strong", {}, `${owner} `) : null, x.text),
    h("div", { class: "room-board-meta muted small" }, roomBoardSource(x), x.done ? h("span", {}, _t("已完成")) : null,
      canAct ? h("span", { class: "room-board-item-acts" },
        !pending && x.kind === "owner" ? h("button", { type: "button", class: "rt-copy", onclick: () => roomBoardSave(`/${x.id}`, "PATCH", { done: !x.done }) }, x.done ? _t("未完成") : _t("完成")) : null,
        h("button", { type: "button", class: "rt-copy", onclick: startEdit }, _t("修改")),
        !pending ? h("button", { type: "button", class: "rt-copy", onclick: () => roomBoardSave(`/${x.id}`, "PATCH", { state: "dismissed" }) }, _t("撤销")) : null) : null),
    pending && canAct ? h("div", { class: "room-board-acts" },
      h("button", { type: "button", class: "btn small", onclick: () => roomBoardSave(`/${x.id}`, "PATCH", { state: "dismissed" }) }, _t("忽略")),
      h("button", { type: "button", class: "btn small primary", onclick: () => roomBoardSave(`/${x.id}`, "PATCH", { state: "confirmed" }) }, _t("确认"))) : null);
}
/** 共识板本体：PC 在右侧栏成员上方，手机在底部抽屉里；两处同一份 */
function roomBoard(v, { sheet = false } = {}) {
  const r = ui.room, items = roomBoardItems(v), canAct = roomEditable();
  const tab = r.boardTab || "decided";
  const confirmed = items.filter((x) => x.state === "confirmed"), pending = items.filter((x) => x.state === "proposed");
  const shown = confirmed.filter((x) => x.kind === tab);
  const add = () => { r.boardAdd = { kind: tab, text: "", ownerMemberId: null }; r.boardEdit = null; renderMain(); roomBoardSheetSync(); requestAnimationFrame(() => document.querySelector(`.room-board-sheet [data-key="room-board-add"]`)?.focus()); };
  return h("section", { class: "room-board", "aria-label": _t("共识板") },
    sheet ? null : h("div", { class: "room-side-head" }, h("h3", {}, _t("共识板")), canAct && !r.boardAdd ? h("button", { type: "button", class: "rt-copy", onclick: add }, _t("＋ 添加")) : null),
    sheet && canAct && !r.boardAdd ? h("button", { type: "button", class: "btn small room-board-add", onclick: add }, _t("＋ 添加")) : null,
    r.boardAdd ? roomBoardForm(r.boardAdd, "room-board-add", _t("添加"), () => roomBoardSave("", "POST", { kind: r.boardAdd.kind, text: r.boardAdd.text, ...(r.boardAdd.kind === "owner" ? { ownerMemberId: r.boardAdd.ownerMemberId ?? null } : {}) }, () => { r.boardTab = r.boardAdd.kind; r.boardAdd = null; }), () => { r.boardAdd = null; renderMain(); roomBoardSheetSync(); }) : null,
    h("div", { class: "rt-tabs room-board-tabs", "data-tab-nav": "off", role: "tablist", "aria-label": _t("共识类型") }, ROOM_BOARD_KINDS.map(([k, label]) => {
      const n = confirmed.filter((x) => x.kind === k && !x.done).length;
      return h("button", { type: "button", role: "tab", class: `rt-tab${tab === k ? " active" : ""}`, "aria-selected": String(tab === k), onclick: () => { r.boardTab = k; renderMain(); roomBoardSheetSync(); } }, n ? `${label} ${n}` : label);
    })),
    shown.length ? h("ul", { class: "room-board-list" }, shown.map((x) => roomBoardItem(x, canAct)))
      : h("p", { class: "muted small room-board-empty" }, items.length ? _t("还没有{label}的条目", { label: roomBoardLabel(tab) }) : _t("成员在回复末尾写「【共识】」提议，你确认后进入共识板，之后 @ 成员时会一起带上。")),
    pending.length ? h("div", { class: "room-board-pending" }, h("h4", {}, _t("待确认 {n}", { n: pending.length })),
      h("ul", { class: "room-board-list" }, pending.map((x) => roomBoardItem(x, canAct)))) : null);
}
/** 共识板独立抽屉：从顶栏导航胶囊的「共识」打开，不再放进群详情 */
function roomBoardDialog() { return document.querySelector(".room-board-sheet"); }
function roomBoardOpen() {
  const r = ui.room, v = r.view; if (!v) return;
  roomDetailsDialog()?.close();
  r.boardOpen = true;
  roomBoardDialog()?.remove();
  const dialog = h("dialog", { class: "pi-sheet room-board-sheet", "aria-label": _t("共识板"), closedby: "any", onclose: () => { ui.room.boardOpen = false; dialog.remove(); } },
    h("div", { class: "pi-sheet-handle", "aria-hidden": "true" }),
    h("div", { class: "pi-sheet-head" }, h("strong", {}, _t("共识板")), h("button", { type: "button", class: "btn small", "aria-label": _t("关闭共识板"), onclick: () => dialog.close() }, _t("关闭"))),
    h("div", { class: "pi-sheet-body room-board-body" }, roomBoard(v, { sheet: true })));
  document.body.append(dialog); dialog.showModal();
}
function roomBoardSheetOpen() { roomBoardOpen(); }
/** 抽屉在 #main 外：页面重绘后同步一次内容；正在输入时不打断 */
function roomBoardSheetSync() { roomDetailsSync(); }
let roomEventsInstalled = false;
function roomPhoneChanged() {
  if (ui.view !== "rt-room" || !ui.room.view) return;
  if (typeof rtSyncChrome === "function") rtSyncChrome();
  document.querySelector(".room-head")?.replaceWith(roomHead(ui.room.view));
  roomDetailsSync();
}
function roomInstallEvents() {
  if (roomEventsInstalled) return;
  roomEventsInstalled = true;
  rtPhone.addEventListener("change", roomPhoneChanged);
}
function roomDeactivate() {
  if (!roomEventsInstalled) return;
  roomEventsInstalled = false;
  rtPhone.removeEventListener("change", roomPhoneChanged);
  roomDetailsDialog()?.close();
  roomBoardDialog()?.close();
  roomRoundNavDispose?.();
  roomRoundNavDispose = null;
}
globalThis.piRouteModules?.register("room", { render: () => {
  roomInstallEvents();
  if (ui.view === "rt-room") queueMicrotask(roomDetailsSync); else { roomDetailsDialog()?.close(); roomBoardDialog()?.close(); }
  if (ui.view !== "rt-room-new") document.querySelector(".room-member-sheet")?.close();
  return ui.view === "rt-room-new" ? renderRoomNew() : renderRoom();
} });
