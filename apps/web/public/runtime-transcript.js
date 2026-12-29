"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
// Optional message renderer shared by single detail and retained comparisons.


/** 思考、工具调用与审批记录算「过程」：同一轮里连续的过程在对话页折叠成一块（工具页逐条显示） */
const RT_STEP_KINDS = new Set(["reasoning", "tool", "approval"]);
/** 旧记录里同一条回复的思考排在正文之后（Pi 早先的投影顺序）：显示时挪回正文前面 */
function rtThinkingFirst(events) {
  const out = events.slice();
  for (let i = 1; i < out.length; i++) {
    const e = out[i], prev = out[i - 1];
    if (e.kind === "reasoning" && prev.kind === "message" && prev.role === "assistant" && e.key === `${prev.key}:thinking`) { out[i - 1] = e; out[i] = prev; }
  }
  return out;
}
/** 结束行里平台写的是「本轮被中断：原文」；错误行已经显示过同一段原文时，结束行只留结论，避免同一段报错出现两遍。 */
const RT_TURN_END_REASON = /^本轮(?:被中断|失败|结果未知)：([\s\S]+)$/;
const RT_TURN_END_LABEL = { failed: _t("本轮失败"), interrupted: _t("本轮被中断"), unknown: _t("本轮结果未知"), cancelled: _t("本轮已停止"), completed: _t("本轮完成") };
function rtErrorText(text) { return String(text || "").replace(/（runtime 将自动重试）\s*$/, "").trim(); }
function rtTurnEndRows(events) {
  const out = events.slice();
  for (let i = 0; i < out.length; i++) {
    const end = out[i];
    if (end?.kind !== "turn-status" || !end.text) continue;
    const reason = RT_TURN_END_REASON.exec(end.text)?.[1]?.trim();
    const shown = reason || rtErrorText(end.text);
    if (!shown) continue;
    for (let j = i - 1; j >= 0; j--) {
      const prev = out[j];
      if (prev.kind === "turn-status") break;
      if (prev.turnNo !== undefined && end.turnNo !== undefined && prev.turnNo !== end.turnNo) break;
      if (prev.kind !== "error") continue;
      const error = rtErrorText(prev.text);
      if (!error) continue;
      // 完全相同，或平台截断了其中一份。太短的文本不按包含关系匹配，免得误吞别的错误。
      const same = error === shown || (error.length >= 12 && shown.length >= 12 && (error.includes(shown) || shown.includes(error)));
      if (!same) continue;
      out[i] = { ...end, text: RT_TURN_END_LABEL[end.status] || (reason ? end.text.slice(0, end.text.length - reason.length - 1) : _t("本轮结束")) };
      break;
    }
  }
  return out;
}
const RT_QUOTA_ERROR = /you.ve hit your .*limit|usage limit|quota|rate.?limit|额度.*(?:用尽|不足|耗尽)|限流/i;
/**
 * QoderCN 没有用量的报错体只有 `{"pricingUrl":"…/pricing?client=qoder"}`：把这段 JSON 换成结论，
 * 并把升级 / 充值入口做成按钮——报错原样摆出来，人看不懂要去哪里充值。
 */
const RT_TOPUP_URL = /(https?:\/\/[^\s"'<>），)]*pricing[^\s"'<>），)]*)/i;
function rtTopupLink(text) {
  const m = RT_TOPUP_URL.exec(String(text || ""));
  if (!m) return null;
  try { return new URL(m[1]).href; } catch { return null; }
}
const RT_TOPUP_TEXT = _t("QoderCN 没有可用用量了（套餐和加量包都用尽），升级套餐或购买加量包后再试。");
function rtQuotaRejectNotice(text) { return rtTopupLink(text) ? RT_TOPUP_TEXT : null; }
function rtStandaloneQuotaError(e) {
  if (e.kind !== "message" || e.role !== "assistant") return false;
  const text = rtErrorText(e.text);
  // Claude / Codex 的「you've hit your … limit」，以及 Antigravity 的单行系统额度告警（⚠ Individual / Third-party quota reached…）
  return /^you.ve hit your [^\n]*limit[^\n]*$/i.test(text) || /^(?:⚠\s*)?(?:[a-z]+(?:-[a-z]+)*\s+)?quota\s+(?:reached|exceeded|exhausted|limit\s+reached)\b[^\n]*$/i.test(text);
}
/** 当前未完成的一轮：只认最后一轮，自动继续只认同轮后台计划。 */
function rtRecoveryState(s = ui.rt.view?.session, events = ui.rt.events) {
  if (!s || s.sourceMode !== "platform-managed" || rtOutgoing()) return null;
  const end = events.findLast(e => e.kind === "turn-status" && !e.subagent && !e.partial);
  if (!end || !["failed", "interrupted", "unknown"].includes(end.status)) return null;
  const auth = !!(end.authFailure || s.turns?.at(-1)?.authFailure);
  if (!["failed", "interrupted", "unknown"].includes(s.status) && !(auth && s.status === "idle")) return null;
  if (s.turns?.length && s.turns.at(-1).turnNo !== end.turnNo) return null;
  const index = events.indexOf(end);
  if (events.slice(index + 1).some(e => e.kind === "message" && e.role === "user" && !rtPlatformMessage(e))) return null;
  const start = events.findLastIndex((e, i) => i < index && (e.kind === "turn-status" || (e.kind === "message" && e.role === "user")));
  const rows = events.slice(start + 1, index + 1).filter(e => !e.subagent && (end.turnNo === undefined || e.turnNo === end.turnNo));
  const raw = [...new Set([...rows.filter(e => e.kind === "error" || rtStandaloneQuotaError(e)).map(e => e.text), end.text, s.statusReason].filter(Boolean))].join("\n");
  const plan = s.quotaResume?.turnNo === end.turnNo && Number.isFinite(Date.parse(s.quotaResume.scheduledFor)) ? s.quotaResume : null;
  // QoderCN 的额度只能靠人升级 / 充值恢复：报错里带 pricingUrl，平台不排自动续聊
  const topup = rtTopupLink(raw);
  const quota = !auth && (!!plan || !!topup || RT_QUOTA_ERROR.test(raw));
  const weekly = /weekly|周/.test(raw + (plan?.window || ""));
  const reason = weekly ? _t("周额度已用尽") : /session limit|5 小时/i.test(raw + (plan?.window || "")) ? _t("当前时段额度已用尽") : _t("额度暂时受限");
  const title = topup ? _t("本轮未完成 · 额度已用尽，需要升级或充值") : quota ? _t("本轮未完成 · {reason}", { reason }) : (RT_TURN_END_LABEL[end.status] || _t("本轮未完成"));
  return { end, rows, raw, plan, quota, topup, title, reason, auth };
}
/** 距恢复的剩余时间：小时级只到分钟，最后一小时到秒。 */
function rtRecoveryLeftText(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h > 0) return m > 0 ? _t("{h} 小时 {m} 分", { h, m }) : _t("{h} 小时", { h });
  if (m > 0) return _t("{m} 分 {v2} 秒", { m, v2: sec % 60 });
  return _t("{sec} 秒", { sec });
}
/** 自动继续的倒计时：每秒只改这一个文本节点，行被重渲染或移除后自行停表。 */
function rtRecoveryCountdown(scheduledFor) {
  const target = Date.parse(scheduledFor);
  if (!Number.isFinite(target)) return null;
  const value = h("b", { class: "rt-recovery-cd" });
  const el = h("span", {}, value, _t("后自动继续"));
  let timer = null;
  const paint = (initial) => {
    if (!initial && !el.isConnected) { if (timer) { clearInterval(timer); timer = null; } return; }
    const left = target - Date.now();
    if (left <= 0) {
      el.textContent = _t("即将自动继续");
      if (timer) clearInterval(timer);
      return;
    }
    const text = rtRecoveryLeftText(left);
    if (value.textContent !== text) value.textContent = text;
  };
  paint(true);
  if (target > Date.now()) timer = setInterval(() => paint(false), 1000);
  return el;
}
function rtRecoveryCanSend(s) {
  return ui.rt.access?.control && !ui.rt.access?.draining && ui.rt.statusConfirmed !== false && !ui.rt.busy && !rtImageDraft(s.platformSessionId).pending && !s.archived && !s.conflict && !s.worktree?.removedAt && !!s.nativeSessionId;
}
/** 本设备的消息展示模式：minimal 极简（默认）/ compact 压缩（回合汇总卡片）/ full 全文。runtime.js 没加载时直接读同一份键。 */
function rtMessageMode() {
  if (typeof window !== "undefined" && typeof window.piMessageMode?.mode === "function") return window.piMessageMode.mode();
  try {
    const v = localStorage.getItem("pi-agent:message-mode:v1");
    if (v === "minimal" || v === "compact" || v === "full") return v;
    return localStorage.getItem("pi-agent:turn-summary-mode:v1") === "1" ? "compact" : "minimal";
  } catch { return "minimal"; }
}
/** 本设备的回复视图：digest 摘要回复 / original 原始回复（默认）。原始回复下再按 rtMessageMode 分极简 / 压缩 / 全文。 */
function rtReplyView() {
  if (typeof window !== "undefined" && typeof window.piReplyView?.mode === "function") return window.piReplyView.mode();
  try { return localStorage.getItem("pi-agent:reply-view:v1") === "digest" ? "digest" : "original"; } catch { return "original"; }
}
/** 压缩模式 = 原「回合汇总模式」：长回复在轮末出结论卡片。极简、全文都不出卡片。 */
function rtTurnSummaryModeEnabled() {
  return rtMessageMode() === "compact";
}
/** v4.37 问答阶段（session.mode = chat）：回复原样显示，不出摘要卡片；轮末那一行（轮次 / 用时 / 费用）照常显示 */
function rtChatStage(sid = rtId()) {
  const s = ui.rt?.view?.session;
  return !!s && s.platformSessionId === sid && s.mode === "chat";
}

/** 额度读数显示还有额度、服务端报错却要等很久：把两边的说法和平台接下来怎么做写清楚（q = session.quotaResume，带 mismatch） */
function rtQuotaMismatchNote(q) {
  const fmt = (iso) => new Date(iso).toLocaleString(_tlang(), { timeZone: _tzone(), month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const reported = fmt(q.mismatch.reportedResetAt), when = fmt(q.scheduledFor);
  return q.mismatch.rechecked
    ? _t("额度读数与报错不一致：读数显示还有额度，但服务端仍拒绝并要等到北京时间 {reported} 才重置；已按报错时间，北京时间 {when} 自动继续", { reported, when })
    : _t("额度读数与报错不一致：读数显示还有额度，但服务端报错要等到北京时间 {reported} 才重置；北京时间 {when} 左右先试发一次，不需要你操作", { reported, when });
}
/** 计划确定的暂停轮次只有一个收尾入口，复用原有统计明细和费用说明。 */
function rtResumeDetails(e, sid, when, raw) {
  const label = e.turnNo == null ? _t("本轮详情") : _t("第 {v1} 轮详情", { v1: rtDisplayTurnNo(e.turnNo) });
  return rtLazyFold({ class: "rt-recovery-details rt-resume-details" }, h("summary", {}, label, rtTurnIconCaret()), () => {
    const end = Date.parse(e.occurredAt || e.recordedAt);
    const took = rtFmtTurnDuration(end - Date.parse(e.turnStartedAt));
    const ctx = e.contextStats;
    const cost = e.costNotice ? rtTurnCost(e, sid) : null;
    const row = (name, value) => [h("dt", {}, name), h("dd", {}, value)];
    return h("div", {},
      h("dl", {},
        row(_t("预计继续"), _t("{when}（北京时间）", { when })),
        Number.isFinite(end) ? row(_t("暂停时间"), rtBeijingClock(end)) : null,
        took ? row(_t("本轮用时"), took) : null,
        ctx?.totalTokens > 0 ? row(_t("上下文用量"), `${rtFmtTokensShort(ctx.totalTokens)} tokens`) : null,
        cost ? row(_t("本轮费用"), [cost.button, cost.note]) : null),
      rtTurnHasCert(e) ? rtEnforcementEnd(e, sid, null, null, { recoveryDetails: true }) : null,
      raw ? h("details", { class: "rt-resume-error" }, h("summary", {}, _t("原始报错"), rtTurnIconCaret()), h("pre", {}, raw)) : null);
  }, null, `${sid}:${e.key}:recovery`);
}
function rtRecoveryRow(e, sid, time, flags) {
  const state = sid === rtId() ? rtRecoveryState() : null;
  if (!state || state.end.key !== e.key) return null;
  const s = ui.rt.view.session, q = state.plan;
  const when = q ? new Date(q.scheduledFor).toLocaleString(_tlang(), { timeZone: _tzone(), month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
  const capped = /不再自动继续|上限/.test(s.statusReason || "");
  const note = state.auth ? _t("请检查运行时账号状态，恢复后重试") : q ? q.mismatch ? rtQuotaMismatchNote(q) : q.known ? _t("预计北京时间 {when} 恢复后自动继续", { when }) : _t("北京时间 {when} 左右自动再试一次", { when }) : state.topup ? _t("套餐和加量包都没有可用用量了：升级套餐或购买加量包后点「立即重试」，平台不会自动继续。") : capped ? _t("已达到自动重试上限，不会自动继续") : _t("不会自动继续，可手动继续或重试");
  const topupLink = state.topup ? h("a", { class: "chip rt-recovery-topup", href: state.topup, target: "_blank", rel: "noopener noreferrer", title: _t("在 Qoder 升级套餐或购买加量包") }, _t("去升级 / 充值")) : null;
  const canSend = rtRecoveryCanSend(s);
  const summaryMode = rtTurnSummaryModeEnabled();
  // 等待额度恢复时「立即重试」几乎必定再失败，不算主操作；只有计划已结束（取消/达上限）时「继续」才是下一步。
  const forward = (label, text, emphasized = false) => rtQuickReplyButton({ type: "button", class: emphasized ? "chip is-forward" : "chip", disabled: !canSend, onclick: () => {
    const current = rtRecoveryState();
    if (current?.end.key === e.key && rtRecoveryCanSend(ui.rt.view.session)) void rtComposer(ui.rt.view, text);
  } }, label);
  const resume = () => state.auth
    ? (ui.rt.access?.canEditSettings ? h("a", { class: "chip is-forward", href: "#/settings/runtimes", onclick: () => { ui.rt.pendingAuthKind = s.runtimeKind; } }, _t("重新登录")) : null)
    : forward(_t("继续"), continueText, true);
  const retryText = "请重试刚才没有完成的这一步，已经完成的部分不用重做。"; // i18n-ok: 作为消息发给模型，服务端按原文识别平台模板
  const continueText = "请从刚才中断的地方继续，已经完成的部分不用重做。"; // i18n-ok: 作为消息发给模型，服务端按原文识别平台模板
  const cancel = () => rtQuickReplyButton({ type: "button", class: "chip", disabled: !!ui.rt.busy || ui.rt.statusConfirmed === false, onclick: () => void rtQuotaResumeCancel(sid) }, _t("取消自动继续"));
  if (!summaryMode && q?.known && !q.mismatch && !state.topup) {
    return h("div", { class: `rt-row rt-recovery rt-resume-card ${e.status}`, "data-ev-key": e.key, "data-ev-seq": String(e.seq) },
      h("h2", {}, rtClockIcon(), rtRecoveryCountdown(q.scheduledFor)),
      h("p", { class: "rt-recovery-note" }, _t("{reason}，本轮暂停。", { reason: state.reason })),
      ui.rt.access?.control ? h("div", { class: "rt-recovery-actions" }, cancel(), forward(_t("立即重试"), retryText)) : null,
      rtResumeDetails(e, sid, when, state.raw), flags);
  }
  // 其他恢复提示仍保留独立统计，但不能把失败或中断标成已完成。
  const withStats = row => rtTurnHasCert(e)
    ? h("div", { class: "rt-recovery-group", "data-ev-key": e.key, "data-ev-seq": String(e.seq) },
        row, rtEnforcementEnd({ ...e, text: e.enforcementGroups?.length ? _t("强约束校验") : _t("本轮统计") }, sid, null, null))
    : row;
  if (!summaryMode) {
    return withStats(h("div", { class: `rt-row rt-recovery ${e.status}`, "data-ev-key": e.key, "data-ev-seq": String(e.seq) },
      h("div", { class: "rt-recovery-head" },
        h("span", { class: "rt-recovery-dot", "aria-hidden": "true" }, "!"),
        h("b", { class: "rt-recovery-title" }, state.title), time),
      h("p", { class: "rt-recovery-note", role: "status" }, note),
      h("div", { class: "rt-recovery-actions" },
        topupLink,
        ui.rt.access?.control ? (q ? cancel() : resume()) : null,
        ui.rt.access?.control ? (q ? forward(_t("立即重试"), retryText) : forward(_t("重试本轮"), retryText)) : null,
        rtLazyFold({ class: "rt-recovery-details" }, h("summary", {}, _t("查看详情")), () => h("pre", {}, state.raw), null, `${sid}:${e.key}:recovery`)),
      flags));
  }
  const editedFiles = rtTurnEditedFiles(state.rows);
  const metaParts = [state.quota ? _t("额度用尽") : null, e.turnNo ? _t("第 {v1} 轮", { v1: rtDisplayTurnNo(e.turnNo) }) : null].filter(Boolean);
  return withStats(h("div", { class: `rt-row rt-recovery rt-turn-card is-recovery ${e.status}`, "data-ev-key": e.key, "data-ev-seq": String(e.seq) },
    h("div", { class: "rt-tc-status" },
      h("span", { class: "rt-tc-dot warn", "aria-hidden": "true" }, "!"),
      h("b", { class: "rt-tc-state warn" }, _t("本轮没做完")),
      metaParts.length ? h("span", { class: "rt-tc-meta" }, `· ${metaParts.join(" · ")}`) : null),
    h("strong", { class: "rt-tc-headline" }, state.title),
    editedFiles > 0 ? h("div", { class: "rt-tc-arts" },
      h("span", { class: "rt-tc-chip" }, h("i", {}, _t("改动")), h("b", {}, _t("{editedFiles} 个文件", { editedFiles })))) : null,
    h("div", { class: "rt-tc-ask has-decision" },
      h("p", { class: "rt-tc-ask-q", role: "status" }, note),
      topupLink || ui.rt.access?.control ? h("div", { class: "rt-recovery-actions" },
        topupLink,
        ui.rt.access?.control ? (q ? cancel() : resume()) : null,
        ui.rt.access?.control ? forward(q ? _t("立即重试") : _t("重试本轮"), retryText, !!q) : null) : null),
    rtLazyFold({ class: "rt-recovery-details" }, h("summary", {}, _t("查看详情")), () => h("pre", {}, state.raw), null, `${sid}:${e.key}:recovery`), flags, time));
}

/* ------------------------------ 回合收束卡片（方案 A · 结论头条） ------------------------------ */

const RT_EDIT_TOOL_RE = /^(?:edit|write|multiedit|notebookedit|edit_file|write_file|apply_patch|replace_file_content|multi_replace_file_content)$/i;
const RT_CARD_FILE_EXT_RE = /\.(md|html?|pdf|svg|docx?|pptx?|xlsx?)$/i;

/** 从一轮的工具调用中确定性统计改过的文件数（去重路径，绝不靠模型猜）。 */
function rtTurnEditedFiles(turnEvents) {
  const files = new Set();
  for (const ev of turnEvents || []) {
    if (ev?.kind !== "tool" || !ev.tool) continue;
    const name = String(ev.tool.name || "").trim();
    if (!RT_EDIT_TOOL_RE.test(name)) continue;
    const raw = String(ev.tool.input || "");
    if (!raw) continue;
    let matched = false;
    try {
      const parsed = JSON.parse(raw);
      const p = parsed?.file_path || parsed?.path || parsed?.Path || parsed?.TargetFile || parsed?.file;
      if (typeof p === "string" && p.trim()) { files.add(p.trim()); matched = true; }
    } catch { /* 非 JSON 输入走文本匹配 */ }
    if (!matched) {
      for (const m of raw.matchAll(/(?:\*\*\* (?:Update|Add|Delete) File:\s*|"?(?:file_path|path|Path|TargetFile)"?\s*[:=]\s*["']?)([^\r\n"']+)/g)) {
        const p = m[1]?.trim();
        if (p) files.add(p);
      }
    }
  }
  return files.size;
}

function rtTurnDurationText(turnRecord, turnEvents) {
  let start = turnRecord?.startedAt ? Date.parse(turnRecord.startedAt) : NaN;
  let end = turnRecord?.endedAt ? Date.parse(turnRecord.endedAt) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    const times = (turnEvents || []).map(x => Date.parse(x.occurredAt || x.recordedAt || "")).filter(Number.isFinite);
    if (times.length >= 2) { start = Math.min(...times); end = Math.max(...times); }
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  const sec = Math.round((end - start) / 1000);
  if (sec < 5 || sec >= 86400) return "";
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h > 0) return m > 0 ? _t("{h}小时{m}分", { h, m }) : _t("{h}小时", { h });
  if (m > 0) return s > 0 ? _t("{m}分{s}秒", { m, s }) : _t("{m}分", { m });
  return _t("{s}秒", { s });
}

/** 提取本轮事件切片（从上一条人类消息之后到本轮结束为止）。 */
function rtEventsForTurn(events, target) {
  const idx = events.indexOf(target);
  if (idx < 0) return [target];
  if (target.turnNo !== undefined) {
    const turn = ui.rt.view?.session?.turns?.find(t => t.turnNo === target.turnNo || t.executionTurnNos?.includes(target.turnNo));
    const executions = turn?.executionTurnNos || [target.turnNo];
    return events.filter(x => !x.subagent && executions.includes(x.turnNo));
  }
  let start = idx;
  while (start > 0) {
    const prev = events[start - 1];
    if (prev.kind === "turn-status" || (prev.kind === "message" && prev.role === "user" && !rtPlatformMessage(prev))) break;
    start--;
  }
  let end = idx;
  while (end + 1 < events.length) {
    const next = events[end + 1];
    if (next.kind === "message" && next.role === "user" && !rtPlatformMessage(next)) break;
    end++;
    if (next.kind === "turn-status") break;
  }
  return events.slice(start, end + 1).filter(x => !x.subagent);
}

/** 确定性抽取本轮产出物 chip：部署结果、截图、文档/HTML 路径。 */
function rtTurnArtifacts(e, turnEvents, sid) {
  const chips = [];
  // 1. 部署结果
  for (let i = turnEvents.length - 1; i >= 0; i--) {
    const d = rtDeploymentNotice(turnEvents[i]);
    if (!d) continue;
    const ok = d.tone === "ok";
    const sha = /([0-9a-f]{7,12})\b/i.exec(d.title || d.summary || "")?.[1] || "";
    chips.push({ kind: "deploy", tag: ok ? _t("已部署") : _t("部署"), label: sha || d.title.replace(/^自动部署[：:\s]*/, ""), ok });
    break;
  }
  // 2. 截图 / 图片
  let imageCount = 0;
  for (const x of turnEvents) {
    if (x.kind === "image" && x.image?.status === "completed") imageCount++;
    else if (x.kind === "notice" && x.image?.path) imageCount++;
    else if (x.kind === "tool" && x.tool?.name === "platform_browser.receipt") imageCount++;
  }
  if (imageCount > 0) chips.push({ kind: "image", tag: _t("截图"), label: _t("{imageCount} 张", { imageCount }) });
  // 3. 回复正文里明确提到的文档 / HTML 交付物路径（最多 2 个，避免挤爆）
  const text = String(e.text || "");
  const hints = typeof fileDirectoryHints === "function" ? fileDirectoryHints(text) : [];
  const seenFiles = new Set();
  const tryAddFile = (raw) => {
    if (chips.length >= 4 || seenFiles.size >= 2) return;
    const ref = typeof fileReference === "function" ? fileReference(raw, false, false) : null;
    const p = ref?.path || (RT_CARD_FILE_EXT_RE.test(String(raw || "").trim()) && String(raw || "").includes("/") ? String(raw).trim() : "");
    if (!p || !RT_CARD_FILE_EXT_RE.test(p)) return;
    const base = p.split("/").pop() || p;
    if (seenFiles.has(base)) return;
    seenFiles.add(base);
    const ext = (base.split(".").pop() || "").toLowerCase();
    chips.push({ kind: "file", tag: ext === "html" || ext === "htm" ? _t("网页") : ext === "svg" ? _t("图示") : _t("文档"), label: base, path: p, hints });
  };
  for (const m of text.matchAll(/`([^`\n]+)`/g)) tryAddFile(m[1]);
  for (const m of text.matchAll(/\[[^\]\n]+\]\(([^)\n]+)\)/g)) tryAddFile(m[1]);
  return chips;
}

/**
 * 判断一条助手回复是否展示为「回合收束卡片（方案 A · 结论头条）」。
 * 规则：
 * - 仅单聊、非流式、非子 Agent，且为该轮最后一条助手回复；
 * - 必须有真实生成的 headline（模型不可用或尚未到达时直接展示原回复，不编造标题）；
 * - 短回复（< 240 字且 < 6 行）且无产出物、无明确待决定时不出卡，保持原样对话节奏。
 */
function rtTurnCardData(e, sid, events = ui.rt.events) {
  if (!rtTurnSummaryModeEnabled() || rtChatStage(sid)) return null;
  if (!e || e.kind !== "message" || e.role !== "assistant" || e.partial || e.subagent) return null;
  if (!sid || sid !== rtId()) return null;
  if (rtStandaloneQuotaError(e)) return null;
  const s = ui.rt.view?.session;
  if (!s || s.platformSessionId !== sid || s.roomRef || s.comparisonRef || s.projectRef) return null;
  const recovery = rtRecoveryState(s, events);
  if (recovery && e.turnNo !== undefined && recovery.end.turnNo === e.turnNo) return null;
  const turnEvents = rtEventsForTurn(events, e);
  const lastAsstInTurn = [...turnEvents].reverse().find(x => x.kind === "message" && x.role === "assistant" && !x.partial && !x.subagent && String(x.text || "").trim());
  if (!lastAsstInTurn || lastAsstInTurn.key !== e.key) return null;
  const isLatest = typeof rtLastAssistantKey === "function" && rtLastAssistantKey() === e.key;
  let headline = "", decision = "";
  if (isLatest) {
    const cur = typeof rtResolveQuickReplies === "function" ? rtResolveQuickReplies(sid, e.key, { fetch: false }) : ui.rt.quickReplies?.[sid];
    if (cur && cur.key === e.key && cur.state === "ready") {
      headline = cur.headline || "";
      decision = cur.decision || "";
    }
    if (!headline && s.quickReplies?.eventKey === e.key) {
      headline = s.quickReplies.headline || "";
      decision = decision || s.quickReplies.decision || "";
    }
  }
  if (!headline && s.turnSummaries?.[e.key]?.headline) {
    headline = s.turnSummaries[e.key].headline;
    decision = decision || s.turnSummaries[e.key].decision || "";
  }
  if (!headline) return null;
  const execution = (s.turns || []).find(t => t.turnNo === e.turnNo || t.executionTurnNos?.includes(e.turnNo));
  if (execution && (execution.status !== "completed" || execution.turnNo !== e.turnNo)) return null;
  const text = String(e.text || "").trim();
  const lineCount = text ? text.split(/\r?\n/).filter(l => l.trim()).length : 0;
  const isLong = text.length >= 240 || lineCount >= 6;
  const editedFiles = rtTurnEditedFiles(turnEvents);
  const artifacts = rtTurnArtifacts(e, turnEvents, sid);
  const hasArtifacts = artifacts.length > 0 || editedFiles > 0;
  const hasDecision = !!decision;
  if (!isLong && !hasArtifacts && !hasDecision) return null;
  const turnRecord = e.turnNo !== undefined ? (s.turns || []).find(t => t.turnNo === e.turnNo) : null;
  return {
    headline,
    decision,
    isLong,
    lineCount,
    turnNo: rtDisplayTurnNo(e.turnNo),
    durationText: rtTurnDurationText(turnRecord, turnEvents),
    editedFiles,
    artifacts,
    isLatest
  };
}

/** 只有最后一次部署占用下一步。用户续聊或助手已给出新答复后归还给对话。 */
function rtLatestDeployEvent(events = ui.rt.events) {
  for (let i = (events?.length || 0) - 1; i >= 0; i--) {
    const e = events[i];
    if (e.partial || e.subagent) continue;
    if (rtDeploymentStart(e)) return e;
    const result = rtDeploymentNotice(e);
    // 没有开始记录的旧版模型通知仍走原来的快捷回复、重试链路。
    if (result) return e.kind === "notice" || rtDeploymentHasStart(result, e.deployMerged, events) ? e : null;
    if (e.kind === "message" && (e.role === "assistant" || rtMinimalHumanMessage(e))) break;
  }
  return null;
}
/** 输入区渲染快捷回复前检查：如果最新一轮已由回合收束卡片承接按钮，则不在输入区重复渲染。 */
function rtTurnCardOwnsQuickReplies(id, key, events = ui.rt.events) {
  if (!id || !key || !Array.isArray(events)) return false;
  if (rtLatestDeployEvent(events)) return true;
  if (typeof rtDigestOwnsQuickReplies === "function" && rtDigestOwnsQuickReplies(id, key, events)) return true;
  const target = events.find(e => e.key === key && e.kind === "message" && e.role === "assistant");
  return !!target && !!rtTurnCardData(target, id, events);
}

/* ------------------------------ 界面体检状态卡 ------------------------------ */
/**
 * 一次体检一张卡，同一个事件 key 就地更新：已启动 / 进度 → 出报告后变成结果。数据由平台读运行记录生成，不是模型转述。
 * 卡里先给「检查内容结构」：页面 × 尺寸主题 × 状态的检查矩阵（每格 未查 / 已拍 / 通过 / 未通过 / 不适用）和 25 条规范的色块；
 * 完整版（点格子看截图、规范逐条名称与结论）在底部面板里（runtime-detail.js 的 rtInspectionOpen）。
 */
const RT_INSPECTION_STATES = { initial: _t("首屏"), scrolled: _t("滚动"), keyboard: _t("键盘弹起"), "overlay-open": _t("浮层打开"), "overlay-closed": _t("浮层关闭"), "component-hidden": _t("组件隐藏"), "navigation-return": _t("返回"), loading: _t("加载中"), empty: _t("空态"), error: _t("错误态") };
/** 矩阵表头用的两字简称（完整名放在格子的 aria-label / title 里） */
const RT_INSPECTION_STATE_SHORT = { initial: _t("首屏"), scrolled: _t("滚动"), keyboard: _t("键盘"), "overlay-open": _t("浮开"), "overlay-closed": _t("浮关"), "component-hidden": _t("隐藏"), "navigation-return": _t("返回"), loading: _t("加载"), empty: _t("空态"), error: _t("错误") };
// 报告有没有交付，和应用本身过没过，是两件事：报告一出来就是「已交付」，后半句才是应用的结论（失败的体检报告照样是一份有效报告）
// 对勾 / 叉号写成 "check" / "cross"，渲染时经 rtGlyph 换成平台统一线条图形（piMark），不用对勾 / 叉号字符
const rtGlyph = (g) => g === "check" || g === "cross" ? piMark(g) : g;
const RT_INSPECTION_VERDICT = { passed: ["ok", "check", _t("报告已交付 · 应用通过")], failed: ["bad", "cross", _t("报告已交付 · 应用未通过")], partial: ["warn", "!", _t("报告已交付 · 仍有未验证范围")] };
const RT_INSPECTION_CELL = { todo: ["○", _t("未查")], shot: ["●", _t("已拍")], passed: ["check", _t("通过")], failed: ["cross", _t("未通过")], na: ["–", _t("不适用")] };
const RT_INSPECTION_RULE_GROUPS = [[_t("原则"), id => /^PR-/.test(id)], [_t("检查项"), id => /^PB-/.test(id)], [_t("模式"), id => /^PT-/.test(id)], [_t("token / 风格"), id => id === "TOKENS" || id === "APP-STYLE"]];
const rtInspectionTheme = t => t === "dark" ? _t("夜") : _t("浅");
const rtInspectionRouteLabel = (route, routes) => {
  if (route === "/") return _t("首页");
  const last = route.split("/").filter(Boolean).pop() || route;
  return routes.filter(r => (r.split("/").filter(Boolean).pop() || r) === last).length > 1 ? route : last;
};
/** 一页的格子按「尺寸 × 主题」分行、按状态分列（顺序沿用计划里的出现顺序） */
function rtInspectionGrid(c, route) {
  const scenes = (c.scenes || []).filter(x => x.route === route);
  const combos = [], states = [];
  for (const x of scenes) {
    if (!combos.some(k => k.viewport === x.viewport && k.theme === x.theme)) combos.push({ viewport: x.viewport, theme: x.theme });
    if (!states.includes(x.state)) states.push(x.state);
  }
  const cell = (viewport, theme, state) => scenes.find(x => x.viewport === viewport && x.theme === theme && x.state === state);
  return { combos, states, cell };
}
const rtInspectionCounts = c => {
  const n = { todo: 0, shot: 0, passed: 0, failed: 0, na: 0 };
  for (const x of c.scenes || []) n[x.s] = (n[x.s] || 0) + 1;
  return n;
};
const rtInspectionCellLabel = (x, route) => `${route} · ${x.viewport.split("x")[0]} ${x.theme === "dark" ? _t("夜间") : _t("浅色")} · ${RT_INSPECTION_STATES[x.state] || x.state}：${RT_INSPECTION_CELL[x.s]?.[1] || x.s}`;
/** 图例 + 计数：用户一眼看懂格子颜色，并知道还剩多少没查 */
function rtInspectionLegend(c) {
  const n = rtInspectionCounts(c);
  return h("div", { class: "rt-insp-legend", "aria-label": _t("格子含义") },
    ...["todo", "shot", "passed", "failed", "na"].filter(k => k !== "na" || n.na).map(k => h("span", { class: `rt-insp-lg is-${k}` }, h("i", { "aria-hidden": "true" }, rtGlyph(RT_INSPECTION_CELL[k][0])), `${RT_INSPECTION_CELL[k][1]} ${n[k]}`)));
}
/** 流内的紧凑检查矩阵：行 = 尺寸 × 主题，列 = 状态；整块可点，打开完整面板 */
function rtInspectionStrip(c, route, open) {
  const { combos, states, cell } = rtInspectionGrid(c, route);
  const head = h("div", { class: "rt-insp-row is-head", "aria-hidden": "true" }, h("span", { class: "rt-insp-rowlabel" }), ...states.map(st => h("span", { class: "rt-insp-hd" }, RT_INSPECTION_STATE_SHORT[st] || st)));
  const rows = combos.map(k => h("div", { class: "rt-insp-row", role: "row" },
    h("span", { class: "rt-insp-rowlabel", role: "rowheader" }, `${k.viewport.split("x")[0]} ${rtInspectionTheme(k.theme)}`),
    ...states.map(st => {
      const x = cell(k.viewport, k.theme, st) || { s: "na", viewport: k.viewport, theme: k.theme, state: st };
      return h("span", { class: `rt-insp-cell is-${x.s}`, role: "cell", title: rtInspectionCellLabel(x, route), "aria-label": rtInspectionCellLabel(x, route) }, rtGlyph(RT_INSPECTION_CELL[x.s][0]));
    })));
  return h("div", { class: "rt-insp-strip", role: "table", "aria-label": _t("{route} 检查矩阵", { route }), onclick: open }, head, ...rows);
}
/** 25 条规范按层分组的色块；名称与逐条结论在面板里 */
function rtInspectionRuleBlocks(c) {
  const items = c.ruleItems || [];
  const groups = RT_INSPECTION_RULE_GROUPS.map(([name, test]) => ({ name, items: items.filter(r => test(r.id)) })).filter(g => g.items.length);
  return h("div", { class: "rt-insp-rules", role: "group", "aria-label": _t("规范逐条结论") },
    ...groups.map(g => h("div", { class: "rt-insp-rulegroup" }, h("span", { class: "rt-insp-rulename" }, `${g.name} ${g.items.length}`),
      h("span", { class: "rt-insp-blocks" }, ...g.items.map(r => h("i", { class: `rt-insp-block is-${r.s}`, title: `${r.id} ${r.title}：${RT_INSPECTION_CELL[r.s]?.[1] || r.s}`, "aria-label": `${r.id} ${r.title}：${RT_INSPECTION_CELL[r.s]?.[1] || r.s}` }))))));
}
/** 体检卡来自云端 / 本地缓存的事件，字段可能缺（旧版本卡、半截事件）：渲染前把数组 / 计数字段补齐，缺什么都不抛错 */
function rtInspectionSafe(c) {
  const o = c && typeof c === "object" ? c : {};
  const list = v => Array.isArray(v) ? v : [];
  const num = v => Number.isFinite(v) ? v : 0;
  const menu = o.scope?.menu;
  const r = o.result && typeof o.result === "object" ? o.result : null;
  return {
    ...o, routes: list(o.routes), excluded: list(o.excluded), scenes: list(o.scenes), ruleItems: list(o.ruleItems), scenarios: num(o.scenarios),
    scope: o.scope && typeof o.scope === "object" ? { ...o.scope, menu: menu && typeof menu === "object" ? { ...menu, routes: list(menu.routes), viewports: list(menu.viewports), themes: list(menu.themes), states: list(menu.states), unavailable: list(menu.unavailable) } : menu } : o.scope,
    result: r ? { ...r, findings: { Critical: num(r.findings?.Critical), Major: num(r.findings?.Major), Minor: num(r.findings?.Minor), Suggestion: num(r.findings?.Suggestion) }, top: list(r.top),
      scenesPassed: num(r.scenesPassed), scenesTotal: num(r.scenesTotal), rulesPassed: num(r.rulesPassed), rulesFailed: num(r.rulesFailed), rulesTotal: num(r.rulesTotal) } : o.result
  };
}
/** 结果区：三个数、没查到的、问题清单（全部要点在面板，流内只列前 3 个） */
function rtInspectionResult(c, sid, { all = false } = {}) {
  c = rtInspectionSafe(c);
  const r = c.result;
  const issues = r.findings.Critical + r.findings.Major + r.findings.Minor + r.findings.Suggestion;
  const n = rtInspectionCounts(c);
  const stat = (num, label, cls = "") => h("div", { class: `rt-insp-stat ${cls}` }, h("b", {}, num), h("span", {}, label));
  const unverified = n.todo + n.shot;
  const rulesTodo = r.rulesTotal - r.rulesPassed - r.rulesFailed;
  const gaps = [];
  if (r.stopReason) gaps.push(r.stopReason);
  if (unverified > 0) gaps.push(_t("{unverified} 个场景未通过验证（含仅拍了截图未跑断言的）", { unverified }));
  if (rulesTodo > 0) gaps.push(_t("{rulesTodo} 条规范未验证", { rulesTodo }));
  if (c.excluded.length) gaps.push(_t("{length} 个页面本次不检查", { length: c.excluded.length }));
  const top = all ? r.top : r.top.slice(0, 3);
  return [
    h("div", { class: "rt-insp-stats" }, stat(`${r.scenesPassed}/${r.scenesTotal}`, _t("场景通过")), stat(`${r.rulesPassed}/${r.rulesTotal}`, _t("规范通过")), stat(String(issues), _t("未解决问题"), issues ? "is-bad" : "")),
    gaps.length ? h("p", { class: "rt-insp-gap" }, h("b", {}, _t("没查到的：")), gaps.join("；")) : null,
    top.length ? h("ol", { class: "rt-insp-top" }, ...top.map(f => h("li", {}, h("i", { class: `rt-insp-sev sev-${String(f.severity).toLowerCase()}` }, f.severity), h("span", {}, `${f.location ? `${f.location}：` : ""}${f.impact}`)))) : null,
    !all && issues > top.length ? h("p", { class: "rt-insp-line" }, _t("另有 {v1} 个问题，点「查看详情」", { v1: issues - top.length })) : null,
    r.reportPath && typeof openFilePreview === "function" ? h("div", { class: "rt-tc-arts" }, h("button", {
      type: "button", class: "rt-tc-chip is-link", title: _t("预览 {reportPath}", { reportPath: r.reportPath }),
      onclick: (ev) => void openFilePreview({ path: r.reportPath }, { sessionId: sid }, ev.currentTarget)
    }, h("i", {}, _t("报告")), h("b", {}, _t("打开完整体检报告")))) : null
  ];
}
/** 选出窄条要展示的体检卡：优先进行中的；否则最近一张已出结果、未被关闭、用户还没回复的；流内那张在屏幕里就不显示 */
function rtInspectionPick(events, state = {}) {
  const stamp = x => Date.parse(x.recordedAt || "") || x.seq || 0;
  const cards = events.filter(x => x.kind === "notice" && x.inspection);
  const latest = list => list.sort((a, b) => stamp(b) - stamp(a))[0];
  let pick = latest(cards.filter(x => x.inspection.phase === "running"));
  if (!pick) {
    const done = latest(cards.filter(x => x.inspection.phase === "done" && x.inspection.result));
    if (done && state.dismissed?.[done.key] !== done.recordedAt && !events.some(x => x.kind === "message" && x.role === "user" && stamp(x) > stamp(done))) pick = done;
  }
  return pick && !state.visible?.[pick.key] ? pick : null;
}
/** 页签：多页时切换当前页（状态存在 ui.rt.inspRoute，按卡 key 区分） */
function rtInspectionTabs(c, key, current, onPick) {
  if (c.routes.length < 2) return null;
  return h("div", { class: "rt-insp-tabs", role: "tablist", "aria-label": _t("检查的页面") }, ...c.routes.map(route => h("button", {
    type: "button", role: "tab", class: `rt-insp-tab${route === current ? " is-on" : ""}`, "aria-selected": String(route === current), title: route,
    onclick: () => { (ui.rt.inspRoute ||= {})[key] = route; onPick(); }
  }, rtInspectionRouteLabel(route, c.routes))));
}
/**
 * 体检范围卡片（锁定清单之前）：用户在卡上勾选页面 / 宽度 / 主题 / 状态，再确认规范适用性。
 * 提交走平台接口（平台记下用户的选择，脚本只认这份），再把一句话发给模型继续；同一张卡之后变成进度卡、结果卡。
 */
function rtInspectionScopeState(e) {
  const store = (ui.rt.inspScope ||= {});
  const m = e.inspection.scope.menu;
  return store[e.key] ||= { routes: new Set(m.routes), viewports: new Set(m.viewports.map(v => v.id)), themes: new Set(m.themes),
    states: new Set(m.states.filter(s => s.required).map(s => s.id)), busy: false, error: "" };
}
function rtInspectionScopeAdopt(e, card) {
  const i = (ui.rt.events || []).findIndex(x => x.key === e.key);
  if (i < 0) return;
  ui.rt.events[i] = { ...ui.rt.events[i], inspection: card };
  ui.rt.panelRevision = (ui.rt.panelRevision || 0) + 1;
  if (typeof rtPatchEventRow === "function") rtPatchEventRow(ui.rt.events[i], false);
}
async function rtInspectionScopeSubmit(e, sid, body, st, repaint) {
  if (st.busy) return;
  st.busy = true; st.error = ""; repaint();
  try {
    const out = await api(`/api/runtime-sessions/${sid}/inspection-scope`, { method: "POST", body: JSON.stringify({ key: e.key, ...body }) });
    rtInspectionScopeAdopt(e, out.card);
    if (typeof rtComposer === "function") rtComposer(ui.rt.view, out.message, { quickReply: true });
  } catch (error) { st.error = error?.message || _t("提交失败，请重试"); }
  st.busy = false; repaint();
}
function rtInspectionScopeCard(e, sid, ctx) {
  const c = e.inspection, sc = c.scope, m = sc.menu;
  const st = rtInspectionScopeState(e);
  const body = h("div", { class: "rt-insp-ask" });
  const count = () => st.routes.size * st.viewports.size * st.themes.size * st.states.size;
  const group = (name, items, set, label, locked) => h("div", { class: "rt-insp-grp", role: "group", "aria-label": name },
    h("span", { class: "rt-insp-grp-h" }, name),
    h("div", { class: "rt-insp-opts" }, ...items.map(id => {
      const on = set.has(id), must = locked(id);
      return h("button", { type: "button", class: "rt-insp-opt", "aria-pressed": String(on), disabled: must || st.busy, title: label(id).title,
        onclick: () => { if (on) set.delete(id); else set.add(id); paint(); } }, on ? piMark("check") : null, label(id).text, must ? h("small", {}, _t("必选")) : null);
    })));
  const paint = () => {
    const step = (e.inspection.scope || sc).step;
    let kids;
    if (step === "select") {
      const n = count();
      kids = [
        h("p", { class: "rt-insp-line" }, _t("勾选这次要检查的范围。勾选后会全部检完，范围越大耗时越长；25 条规范默认全部适用，不用勾选。")),
        group(_t("页面"), m.routes, st.routes, r => ({ text: r, title: r }), () => false),
        group(_t("宽度"), m.viewports.map(v => v.id), st.viewports, id => ({ text: m.viewports.find(v => v.id === id)?.label || id, title: id }), () => false),
        group(_t("主题"), m.themes, st.themes, t => ({ text: t === "dark" ? _t("夜间") : _t("浅色"), title: t }), () => false),
        group(_t("状态"), m.states.map(s => s.id), st.states, id => ({ text: RT_INSPECTION_STATES[id] || id, title: id }), id => !!m.states.find(s => s.id === id)?.required),
        m.unavailable.length ? h("div", { class: "rt-insp-grp" }, h("span", { class: "rt-insp-grp-h" }, _t("无法检（不可勾选）")),
          h("ul", { class: "rt-insp-na-list" }, ...m.unavailable.map(u => h("li", {}, h("b", {}, RT_INSPECTION_STATES[u.id] || u.id), `：${u.reason}`)))) : null,
        st.error ? h("p", { class: "rt-insp-ask-err", role: "alert" }, st.error) : null,
        h("button", { type: "button", class: "btn primary rt-insp-go", disabled: st.busy || n === 0,
          onclick: () => rtInspectionScopeSubmit(e, sid, { action: "select", selection: { routes: [...st.routes], viewports: [...st.viewports], themes: [...st.themes], states: [...st.states] } }, st, paint) },
          st.busy ? _t("提交中…") : n ? _t("开始体检（{n} 个场景）", { n }) : _t("至少每组选一项"))
      ];
    } else if (step === "selected") {
      const s = (e.inspection.scope || sc).selection;
      kids = [h("p", { class: "rt-insp-line" }, s ? _t("已提交：{length} 个页面 · {v2} 种宽度 · {v3} 种主题 · {v4}", { length: s.routes.length, v2: s.viewports.length, v3: s.themes.length, v4: s.states.map(x => RT_INSPECTION_STATES[x] || x).join(_t("、")) }) : _t("已提交")),
        h("p", { class: "rt-insp-hint" }, _t("正在生成检查计划，稍后在这里确认规范适用性。"))];
    } else if (step === "rules") {
      const rules = (e.inspection.scope || sc).rules || [], na = rules.filter(r => !r.applicable), yes = rules.length - na.length;
      kids = [
        h("p", { class: "rt-insp-line" }, h("b", {}, _t("规范适用性：{yes} 条适用 · {length} 条不适用", { yes, length: na.length })), _t("。核对没问题就确认；确认后清单才会锁定，锁定后不能改。")),
        na.length ? h("ul", { class: "rt-insp-na-list" }, ...na.map(r => h("li", {}, h("b", {}, r.id), ` ${r.title}：${r.reason || _t("不适用")}${r.auto && !/自动/.test(r.reason || "") ? _t("（按勾选范围自动判定）") : ""}`))) : h("p", { class: "rt-insp-hint" }, _t("没有不适用的规范。")),
        st.error ? h("p", { class: "rt-insp-ask-err", role: "alert" }, st.error) : null,
        h("button", { type: "button", class: "btn primary rt-insp-go", disabled: st.busy,
          onclick: () => rtInspectionScopeSubmit(e, sid, { action: "confirm-rules", rulesDigest: (e.inspection.scope || sc).rulesDigest }, st, paint) }, st.busy ? _t("提交中…") : _t("确认规范适用性，开始锁定"))
      ];
    } else kids = [h("p", { class: "rt-insp-line" }, _t("已确认，正在锁定清单并开始检查。"))];
    body.replaceChildren(...kids.filter(Boolean));
  };
  paint();
  const step = sc.step;
  const title = step === "select" ? _t("请勾选体检范围") : step === "rules" ? _t("请确认规范适用性") : _t("体检范围已确认");
  const section = h("section", { class: "rt-turn-card rt-insp-card rt-insp-scope-card", "aria-label": _t("体检范围"), "data-insp-phase": "scoping", "data-insp-key": e.key },
    h("div", { class: "rt-tc-status" },
      h("span", { class: "rt-tc-dot run", "aria-hidden": "true" }, step === "select" || step === "rules" ? piMark("check") : "…"),
      h("b", { class: "rt-tc-state run" }, title),
      h("span", { class: "rt-tc-meta" }, _t("· {length} 个页面", { length: c.routes.length })),
      h("span", { class: "rt-tc-badge", title: _t("你在卡片上的选择由平台记录，模型不能替你勾选") }, _t("平台记录"))),
    body);
  return h("div", { "data-ev-key": e.key, "data-ev-seq": String(e.seq), class: "rt-row assistant has-turn-card" }, section, ctx.flags, h("div", { class: "rt-row-meta" }, ctx.time, ctx.meta));
}
function rtInspectionCard(e, sid, ctx) {
  const c = rtInspectionSafe(e.inspection);
  if (c.phase === "scoping" && c.scope?.menu) return rtInspectionScopeCard({ ...e, inspection: c }, sid, ctx);
  const done = c.phase === "done" && c.result;
  const [tone, glyph, title] = done ? c.result.stopReason ? ["warn", "!", _t("体检未完成")] : RT_INSPECTION_VERDICT[c.result.verdict] || RT_INSPECTION_VERDICT.partial : ["run", "…", _t("体检进行中")];
  const n = rtInspectionCounts(c);
  const total = c.scenarios, have = n.shot + n.passed + n.failed;
  const open = () => typeof rtInspectionOpen === "function" && rtInspectionOpen(e.key);
  const body = h("div", { class: "rt-insp-body" });
  const paint = () => {
    const cur = (ui.rt.inspRoute || {})[e.key] && c.routes.includes(ui.rt.inspRoute[e.key]) ? ui.rt.inspRoute[e.key] : c.routes[0];
    body.replaceChildren(rtInspectionTabs(c, e.key, cur, paint), rtInspectionStrip(c, cur, open), rtInspectionLegend(c));
  };
  paint();
  const bar = h("i", {});
  bar.style.width = `${total ? Math.min(100, Math.round(have / total * 100)) : 0}%`; // 走 CSSOM：页面 CSP 不允许 style 属性
  const excluded = c.excluded.length ? rtLazyFold({ class: "rt-insp-excl" },
    h("summary", {}, _t("本次不检查的页面（{length}）", { length: c.excluded.length }), h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
    () => h("ul", {}, ...c.excluded.map(x => h("li", {}, h("code", {}, x.route), h("span", {}, x.reason || _t("未写原因"))))), null, `${sid}:${e.key}:excluded`) : null;
  const section = h("section", { class: "rt-turn-card rt-insp-card", "aria-label": _t("界面体检"), "data-insp-phase": c.phase, "data-insp-key": e.key },
    h("div", { class: "rt-tc-status" },
      h("span", { class: `rt-tc-dot ${tone}`, "aria-hidden": "true" }, rtGlyph(glyph)),
      h("b", { class: `rt-tc-state ${tone}` }, title),
      h("span", { class: "rt-tc-meta" }, done ? _t("· {length} 个页面", { length: c.routes.length }) : _t("· 按勾选范围 · {length} 个页面", { length: c.routes.length })), // 出结果后标题多了「报告已交付」，范围写在下面的「检查内容」里，这一行留给结论
      h("span", { class: "rt-tc-badge", title: _t("由平台读取检查记录生成，不是模型转述") }, _t("平台核对"))),
    h("p", { class: "rt-insp-scope" }, h("b", {}, _t("检查内容：")), _t("{length} 个页面 · {v2} 个场景格（{v3}）· {v4} 条规范", { length: c.routes.length, v2: (c.scenes || []).length, v3: n.na ? _t("{na} 个不适用", { na: n.na }) : _t("全部适用"), v4: (c.ruleItems || []).length })),
    done ? null : h("div", { class: "rt-insp-progress", role: "progressbar", "aria-label": _t("已检查场景"), "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(have) }, bar),
    done ? null : h("p", { class: "rt-insp-line" }, _t("已检查 {have} / {total} 个场景 · 通过 {passed} · 未通过 {failed}", { have, total, passed: n.passed, failed: n.failed })),
    body,
    h("div", { class: "rt-insp-sec" }, h("span", { class: "rt-insp-sechead" }, _t("规范（逐条结论）")), done ? null : h("span", { class: "rt-insp-hint" }, _t("出报告后逐条定格"))),
    rtInspectionRuleBlocks(c),
    ...(done ? rtInspectionResult(c, sid) : []),
    h("button", { type: "button", class: "rt-insp-more", onclick: open }, _t("查看详情：点格子看截图、规范逐条结论"), h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
    excluded);
  // 记录这张卡是否在屏幕里：在屏幕里时输入框上方的窄条自动让位（runtime-detail.js 的 rtInspectionSync）
  if (typeof rtInspectionWatch === "function") rtInspectionWatch(section, e.key);
  return h("div", { "data-ev-key": e.key, "data-ev-seq": String(e.seq), class: "rt-row assistant has-turn-card" }, section, ctx.flags, h("div", { class: "rt-row-meta" }, ctx.time, ctx.meta));
}

function rtTurnCardRow(e, sid, card, time, meta, flags, copy, trail = null) {
  const attrs = { "data-ev-key": e.key, "data-ev-seq": String(e.seq) };
  const statusParts = [
    card.turnNo ? _t("第 {turnNo} 轮", { turnNo: card.turnNo }) : null,
    card.durationText || null,
    card.editedFiles > 0 ? _t("改了 {editedFiles} 个文件", { editedFiles: card.editedFiles }) : null
  ].filter(Boolean);
  const arts = card.artifacts.length ? h("div", { class: "rt-tc-arts" }, ...card.artifacts.map((a) => {
    if (a.kind === "file" && typeof openFilePreview === "function") {
      return h("button", {
        type: "button", class: "rt-tc-chip is-link", title: _t("预览 {path}", { path: a.path }),
        onclick: (ev) => void openFilePreview({ path: a.path, hints: a.hints }, { sessionId: sid }, ev.currentTarget)
      }, h("i", {}, a.tag), h("b", {}, a.label));
    }
    return h("span", { class: `rt-tc-chip${a.ok ? " is-ok" : ""}` }, h("i", {}, a.tag), h("b", {}, a.label));
  })) : null;
  // 摘要回复下，推荐操作已经并进摘要卡：展开的原始回复里不再重复一组
  const digestOwns = typeof rtDigestOwnsQuickReplies === "function" && rtDigestOwnsQuickReplies(sid, e.key);
  const actionGroup = card.isLatest && !digestOwns && typeof rtTurnCardQuickReplies === "function" ? rtTurnCardQuickReplies(sid, e.key) : null;
  const askBox = actionGroup ? h("div", { class: `rt-tc-ask${card.decision ? " has-decision" : " is-next"}` },
    h("div", { class: "rt-tc-ask-k" }, actionGroup.source, card.decision ? _t("⚑ 要你决定") : _t("下一步")),
    card.decision ? h("p", { class: "rt-tc-ask-q" }, card.decision) : null,
    actionGroup.group) : null;
  const mdBody = rtMarkdown(e.text, { sessionId: sid, streaming: false, eventKey: e.key });
  let moreSection = null;
  if (card.isLong) {
    const foldKey = `${sid}:${e.key}:turn-card`;
    const isOpen = !!ui.rt.folds?.[foldKey];
    const closedLabel = _t("展开完整说明 · 约 {lineCount} 行", { lineCount: card.lineCount });
    const lbl = h("span", { class: "rt-tc-toggle-lbl" }, isOpen ? _t("收起完整说明") : closedLabel);
    const wrap = h("div", { class: `rt-tc-more${isOpen ? " is-open" : ""}`, "data-fold-key": foldKey },
      h("div", { class: "rt-tc-clip" }, mdBody),
      h("button", {
        type: "button", class: "rt-tc-toggle", "aria-expanded": isOpen ? "true" : "false",
        onclick: (ev) => {
          const next = wrap.classList.toggle("is-open");
          (ui.rt.folds ||= {})[foldKey] = next;
          ev.currentTarget.setAttribute("aria-expanded", next ? "true" : "false");
          lbl.textContent = next ? _t("收起完整说明") : closedLabel;
        }
      }, lbl, h("span", { class: "rt-tc-caret", "aria-hidden": "true" }, "›")));
    moreSection = wrap;
  } else {
    moreSection = h("div", { class: "rt-tc-more is-inline" }, h("div", { class: "rt-tc-inline-body" }, mdBody));
  }
  return h("div", { ...attrs, class: "rt-row assistant has-turn-card" },
    h("section", { class: "rt-turn-card", "aria-label": _t("本轮结果摘要") },
      h("div", { class: "rt-tc-status" },
        h("span", { class: "rt-tc-dot ok", "aria-hidden": "true" }, piMark("check")),
        h("b", { class: "rt-tc-state ok" }, _t("已完成")),
        statusParts.length ? h("span", { class: "rt-tc-meta" }, `· ${statusParts.join(" · ")}`) : null,
        h("span", { class: "rt-tc-badge", title: _t("由轻量模型根据本轮回复提炼，下方可一键查看完整原文") }, _t("摘要"))),
      h("p", { class: "rt-tc-headline" }, card.headline),
      arts,
      askBox,
      moreSection),
    flags,
    h("div", { class: `rt-row-meta${trail ? " has-digest-collapse" : ""}` }, copy(e.text), time, meta, trail));
}
/** 已有合并状态卡时，只有与详情重复的独立报错才收进详情。 */
function rtRecoveryDuplicate(e, state) {
  if (!state?.quota || !state.rows.some(row => row.key === e.key) || !e.text) return false;
  if (e.kind === "error") return RT_QUOTA_ERROR.test(e.text);
  const text = rtErrorText(e.text);
  return rtStandaloneQuotaError(e) && state.raw.includes(text);
}
/** group：把过程折叠成块（工具调用在对话里就地分组）；对比页的通道列表也按对话视图 */
function rtDisplayTurnNo(turnNo) {
  const turn = ui.rt.view?.session?.turns?.find(t => t.turnNo === turnNo || t.executionTurnNos?.includes(turnNo));
  // 部署开始记录挂在上一轮的执行号上、带的是部署轮自己的显示号：不能拿来推算对话轮次
  return turn?.displayTurnNo ?? ui.rt.events?.find(e => e.turnNo === turnNo && e.displayTurnNo && !(typeof rtDeploymentStart === "function" && rtDeploymentStart(e)))?.displayTurnNo ?? turnNo;
}
/** 部署轮的显示轮次号：以会话视图里的部署轮为准，其次是开始记录上落盘的号。 */
function rtDeployRoundNo(e, start) {
  return ui.rt.view?.session?.deployRounds?.find(d => d.requestId === start.requestId)?.displayTurnNo ?? e.displayTurnNo ?? null;
}
/**
 * 标出每一轮的第一块（b.roundStart = 显示轮次号）：对话轮次是这一轮第一条用户亲手发的消息（平台自动消息不算新一轮），
 * 用户手动触发的部署是「用户触发部署」那条通知。轮首不画分隔线（每轮结尾已有「第 N 轮结束」横线），
 * 只给极简模式当切段边界：部署轮的通知自成一行「工作」，不并进上一轮。
 */
function rtMarkRoundStarts(blocks) {
  // 顺带给执行记录记下「后面那条内容的时间」，作为这组步骤的结束时间（算运行时长）
  for (let i = 0; i < blocks.length; i++) {
    if (!blocks[i].steps) continue;
    const next = blocks.slice(i + 1).find(x => x.event || x.steps);
    blocks[i].stepsEnd = next ? (next.event || next.steps[0]).occurredAt || null : null;
  }
  const seen = new Set();
  for (const b of blocks) {
    const e = b.event;
    const start = e && typeof rtDeploymentStart === "function" ? rtDeploymentStart(e) : null;
    let no;
    if (start) no = rtDeployRoundNo(e, start);
    else if (e?.kind === "message" && e.role === "user" && e.turnNo !== undefined && !(typeof rtPlatformMessage === "function" && rtPlatformMessage(e))) {
      no = rtDisplayTurnNo(e.turnNo);
      if (seen.has(no)) no = undefined; else seen.add(no);
    }
    if (no !== undefined) b.roundStart = no;
  }
  return blocks;
}
function rtIsContextInjection(e) {
  if (!e || e.kind !== "notice" || e.source !== "platform") return false;
  const key = String(e.key || "");
  return key.startsWith("platform-memory:") || key.startsWith("platform-design:") || key.startsWith("platform-skill:");
}
function rtContextItemSummary(item) {
  const key = String(item.key || ""), text = String(item.text || "");
  if (key.startsWith("platform-memory:")) {
    const inj = item.injection;
    if (text.startsWith("已补载")) {
      const n = inj?.count ?? Number(/：(\d+)\s*条/.exec(text)?.[1] || 0);
      return n ? _t("补载界面记忆 {n}", { n }) : _t("补载界面记忆");
    }
    if (inj) {
      const rules = inj.rules?.length || 0;
      if (inj.count > 0) return _t("记忆 {count}{v2}", { count: inj.count, v2: rules ? _t("（{rules} 强约束）", { rules }) : "" });
      return _t("记忆索引{v1}", { v1: inj.onDemand !== undefined ? ` ${inj.onDemand}` : "" });
    }
    const m = /记忆：(\d+)\s*条/.exec(text);
    const r = /其中\s*(\d+)\s*条强约束/.exec(text);
    if (m) return _t("记忆 {v1}{v2}", { v1: m[1], v2: r ? _t("（{v1} 强约束）", { v1: r[1] }) : "" });
    return _t("公共记忆");
  }
  if (key.startsWith("platform-design:")) return text.includes("已提醒") ? _t("设计规范提醒") : _t("设计规范");
  if (key.startsWith("platform-skill:")) {
    const names = text.replace(/^已载入平台技能：/, "").trim();
    return names ? _t("技能 {names}", { names }) : _t("平台技能");
  }
  return text || _t("上下文");
}
function rtContextItemTitle(item) {
  const key = String(item.key || "");
  if (item.injection?.label) return item.injection.label;
  if (key.startsWith("platform-memory:")) return _t("平台公共记忆");
  if (key.startsWith("platform-design:")) return _t("平台设计规范");
  if (key.startsWith("platform-skill:")) return _t("平台技能");
  return _t("平台上下文");
}
function rtContextInjectionRow(e, sid, { time, flags }) {
  const items = e.contextGroups || [e];
  const parts = items.map(rtContextItemSummary);
  const label = _t("上下文注入 · {v1}", { v1: parts.join(" · ") });
  const totalChars = items.reduce((sum, item) => sum + (item.injection?.text ? Array.from(item.injection.text).length : 0), 0);
  return h("section", { "data-ev-key": e.key, "data-ev-seq": String(e.seq), class: "rt-row rt-system-message rt-context-notice", "aria-label": _t("上下文注入") },
    rtLazyFold({ class: "rt-context-fold" },
      h("summary", { class: "rt-context-pill", "aria-label": _t("{label}，展开或收起明细", { label }) },
        rtHarnessIcon("platform"),
        h("span", { class: "rt-context-text" }, label),
        h("span", { class: "rt-system-caret", "aria-hidden": "true" }, "›")),
      () => h("div", { class: "rt-context-panel" },
        h("div", { class: "rt-context-panel-head" },
          h("span", { class: "muted small" }, _t("共载入 {length} 项平台上下文{v2}", { length: items.length, v2: totalChars ? _t(" · 约 {v1} 字", { v1: totalChars.toLocaleString(_tlang()) }) : "" })),
          time),
        ...items.map((item) => {
          const chars = item.injection?.text ? Array.from(item.injection.text).length : 0;
          const metaParts = [
            chars ? _t("{v1} 字", { v1: chars.toLocaleString(_tlang()) }) : "",
            item.injection?.onDemand ? _t("按需索引 {onDemand} 条", { onDemand: item.injection.onDemand }) : ""
          ].filter(Boolean);
          return h("div", { class: "rt-context-item" },
            h("div", { class: "rt-context-item-head" },
              h("strong", {}, rtContextItemTitle(item)),
              metaParts.length ? h("span", { class: "muted small" }, metaParts.join(" · ")) : null),
            h("p", { class: "rt-context-item-desc" }, item.text || ""),
            item.injection?.text ? h("details", { class: "rt-context-raw" },
              h("summary", {}, _t("查看注入原文")),
              h("pre", { class: "rt-context-raw-body" }, item.injection.text)) : null);
        }),
        flags), null, `${sid}:${e.key}:context`));
}
function rtBlocks(events, group = true) {
  events = rtSupersededReplies(events);
  const out = [];
  const checks = new Map();
  const roots = rtCheckTurnRoots(events);
  const background = new Map();
  const contexts = new Map();
  const recovery = rtRecoveryState();
  // 同一次部署结果可能同时有时间线与平台系统事件两条：只画一行
  const hidden = rtDeploymentNoticeDuplicates(events);
  for (const key of rtStallSuperseded(events)) hidden.add(key);
  const remediationParents = new Set(events.filter(e => e.remediation).map(e => e.remediation.afterTurnNo));
  for (const raw of rtTurnEndRows(rtThinkingFirst(events))) {
    let e = rtDeploymentWithMerged(raw, hidden);
    if (e.kind === "turn-status" && !e.completionPending && roots.has(e.turnNo)) {
      // 后台检查可能在补齐前完成；最终结束行保留整条链的结果，同 id 以后一次为准。
      const gates = new Map();
      for (const row of events) if (row.kind === "turn-status" && (roots.get(row.turnNo) ?? row.turnNo) === roots.get(e.turnNo)) {
        for (const gate of row.gates || []) gates.set(gate.id, gate);
      }
      if (gates.size) e = { ...e, gates: [...gates.values()] };
    }
    if (e.kind === "turn-status" && e.completionPending) continue;
    if (e.kind === "notice" && e.key === `ui-report-enforce:${e.turnNo}` && remediationParents.has(e.turnNo)) continue;
    if (hidden.has(e.key)) continue;
    if (rtRecoveryDuplicate(e, recovery)) continue;
    if (rtBackgroundTask(e)) {
      const key = `${e.turnNo ?? "legacy"}:${e.subagent || ""}`;
      const existing = background.get(key);
      if (existing) { existing.backgroundGroups.push(e); continue; }
      const end = events.find(x => x.kind === "turn-status" && x.turnNo === e.turnNo && ["completed", "cancelled", "failed", "interrupted", "unknown"].includes(x.status));
      const combined = { ...e, backgroundGroups: [e], backgroundEnd: end };
      background.set(key, combined);
      out.push({ event: combined });
      continue;
    }
    // 同轮的平台载入提示（公共记忆 / 设计规范 / 平台技能）合并为单行可展开胶囊，原始记录保留。
    if (rtIsContextInjection(e)) {
      const key = e.turnNo ?? e.key;
      const existing = contexts.get(key);
      if (existing) { existing.contextGroups.push(e); continue; }
      const combined = { ...e, contextGroups: [e] };
      contexts.set(key, combined);
      out.push({ event: combined });
      continue;
    }
    // 同一轮的跳过、通过、未通过可能分成几条事件；只在展示时合成统计，原始记录保留。
    if (e.kind === "notice" && e.enforcement && e.turnNo !== undefined) {
      const key = roots.get(e.turnNo) ?? e.turnNo;
      const existing = checks.get(key);
      if (existing) { existing.enforcementGroups.push(e); continue; }
      const combined = { ...e, enforcementGroups: [e] };
      checks.set(key, combined);
      out.push({ event: combined });
      continue;
    }
    const last = out[out.length - 1];
    // 人触发的事件（问询回复、审批决定）不并进过程分组，单独成块
    if (group && RT_STEP_KINDS.has(e.kind) && !rtHumanTriggered(e) && !rtDeploymentNotice(e)) {
      if (last && last.steps && last.turnNo === e.turnNo) last.steps.push(e);
      else out.push({ steps: [e], turnNo: e.turnNo });
    } else out.push({ event: e });
  }
  // 补救指令属于上一轮检测；只有明确的相邻轮次且上一轮失败时才合并。
  for (let i = out.length - 1; i >= 0; i--) {
    const feedback = out[i].event;
    if (!rtEnforcementFeedback(feedback) || feedback.turnNo === undefined) continue;
    const check = checks.get(roots.get(feedback.remediation?.afterTurnNo ?? feedback.turnNo - 1) ?? feedback.turnNo - 1);
    if (!check?.enforcementGroups.some(x => x.enforcement.phase === "failed")) continue;
    check.enforcementGroups.push(feedback);
    out.splice(i, 1);
  }
  // 校验通常晚于结束事件到达；先归组再关联，也兼容历史记录的相反顺序。
  const ends = rtCheckEnds(out, roots);
  const merged = out.filter(b => {
    const e = b.event, end = e?.kind === "notice" && e.enforcementGroups && ends.get(roots.get(e.turnNo) ?? e.turnNo);
    if (!end) return true;
    end.event = { ...end.event, enforcementGroups: [...(end.event.enforcementGroups || []), ...e.enforcementGroups] };
    return false;
  });
  rtFoldGateNotices(merged, roots);
  rtFoldCostNotices(merged, recovery);
  // 已由「回合收束卡片」展示完成态的正常轮次，去掉紧跟其后的纯文字「本轮完成」分割线（含强约束校验的保留）。
  if (!rtTurnSummaryModeEnabled()) return rtMarkRoundStarts(rtMergeTurnEnds(rtMarkTurnLast(merged), recovery));
  const sid = typeof rtId === "function" ? rtId() : "";
  const cardTurns = new Set();
  for (const b of merged) {
    if (b.event?.kind === "message" && b.event.role === "assistant" && rtTurnCardData(b.event, sid, events)) {
      if (b.event.turnNo !== undefined) cardTurns.add(b.event.turnNo);
    }
  }
  return rtMarkRoundStarts(rtMarkTurnLast(merged.filter((b, idx) => {
    const e = b.event;
    if (!e || e.kind !== "turn-status" || e.status !== "completed" || e.enforcementGroups?.length || e.gates?.length || e.cacheStats || e.contextStats || e.costNotice) return true;
    if (e.turnNo !== undefined && cardTurns.has(e.turnNo)) return false;
    const prev = idx > 0 ? merged[idx - 1]?.event : null;
    if (prev?.kind === "message" && prev.role === "assistant" && rtTurnCardData(prev, sid, events)) return false;
    return true;
  })));
}
/**
 * 本轮结束行并进本轮最后一条 agent 消息的小字区（见 rtTurnFoot）。中间隔着执行记录或别的消息时不并（结束信息不能挪到过程前面）；
 * 等待恢复的失败轮次保留独立的恢复行。
 */
function rtMergeTurnEnds(blocks, recovery = null) {
  for (let i = 0; i < blocks.length; i++) {
    const e = blocks[i].event;
    if (e?.kind !== "turn-status" || e.turnNo === undefined || recovery?.end?.key === e.key) continue;
    let j = i - 1;
    while (j >= 0 && !blocks[j].steps && blocks[j].event?.kind !== "message" && blocks[j].event?.kind !== "turn-status") j--;
    const host = blocks[j];
    if (!host?.turnLast || host.event.turnNo !== e.turnNo || host.event.partial) continue;
    host.turnEnd = e;
    blocks.splice(i--, 1);
  }
  // 费用先于「本轮结束」到达（平台轮末检查还在跑）：先并进本轮最后一条回复的小字，只显示金额；结束后随轮末信息走
  for (let i = 0; i < blocks.length; i++) {
    const e = blocks[i].event;
    if (e?.kind !== "notice" || !RT_COST_NOTICE.test(e.key || "") || !rtCostAmount(e.text)) continue;
    const host = blocks.slice(0, i).reverse().find((b) => b.turnLast && b.event.turnNo === e.turnNo);
    if (!host || host.turnEnd) continue;
    host.pendingCost = e;
    blocks.splice(i--, 1);
  }
  return blocks;
}
/**
 * 每轮只有最后一条 agent 消息带「复制 · 时间」小字；轮次和费用统一写在本轮结束行。
 * 会话还在跑的最新一轮没有结束记录：眼下的「最后一条」随时会被后面的回复顶掉，先不带小字（turnOpen），等本轮结束再出。
 */
function rtMarkTurnLast(blocks) {
  const last = new Map();
  const ended = new Set();
  let latest = -Infinity;
  for (const b of blocks) {
    const e = b.event;
    if (e?.turnNo !== undefined && e.turnNo > latest) latest = e.turnNo;
    if (e?.kind === "turn-status" && e.turnNo !== undefined && !e.subagent) ended.add(e.turnNo);
    if (e?.kind === "message" && e.role === "assistant" && e.turnNo !== undefined) { b.turnLast = false; last.set(e.turnNo, b); }
  }
  const live = ["running", "waiting-input", "stopping"].includes(ui.rt.view?.session?.status);
  for (const [turnNo, b] of last) {
    b.turnLast = true;
    if (live && turnNo === latest && !ended.has(turnNo)) b.turnOpen = true;
  }
  return blocks;
}
/** runtime 自报的本轮费用（Claude 的 result 事件）：收进同轮结束行，只显示金额，点开看原话。 */
const RT_COST_NOTICE = /^claude:result:/;
function rtFoldCostNotices(blocks, recovery = null) {
  const ends = new Map();
  for (const b of blocks) if (b.event?.kind === "turn-status" && b.event.turnNo !== undefined && recovery?.end?.key !== b.event.key) ends.set(b.event.turnNo, b);
  for (let i = 0; i < blocks.length; i++) {
    const e = blocks[i].event;
    if (e?.kind !== "notice" || !RT_COST_NOTICE.test(e.key || "") || !rtCostAmount(e.text)) continue;
    const end = ends.get(e.turnNo);
    if (!end) continue;
    end.event = { ...end.event, costNotice: e };
    blocks.splice(i--, 1);
  }
  return blocks;
}
function rtCostAmount(text) {
  const m = /\$\s?(\d+(?:\.\d+)?)/.exec(String(text || ""));
  if (!m) return "";
  const n = Number(m[1]);
  return Number.isFinite(n) ? `$${n >= 0.01 || n === 0 ? n.toFixed(2) : n.toFixed(4)}` : "";
}
/** 补齐链只按平台登记的 remediation 关联；不同人发起的轮次不因显示轮号相同而合并。 */
function rtCheckTurnRoots(events) {
  const roots = new Map();
  for (const e of events) {
    if (!e.remediation || e.turnNo === undefined) continue;
    const { rootTurnNo, afterTurnNo } = e.remediation;
    if (!Number.isInteger(rootTurnNo) || !Number.isInteger(afterTurnNo) || rootTurnNo > afterTurnNo || afterTurnNo >= e.turnNo) continue;
    roots.set(e.turnNo, rootTurnNo);
    roots.set(afterTurnNo, rootTurnNo);
  }
  return roots;
}
/**
 * 平台补齐链里，模型按检查反馈把上一版回复整条重写时（两版文字高度相似），只显示最终版，原版挂在最终版上「查看原版」；
 * 只补了几句、和原文不像的补齐回复两条都保留。只按平台登记的 remediation 关联；原始事件不改。
 */
function rtSupersededReplies(events) {
  const roots = rtCheckTurnRoots(events);
  if (!roots.size) return events;
  const lastByRoot = new Map();
  const hidden = new Set();
  const replaced = new Map();
  for (const e of events) {
    if (e.kind !== "message" || e.role !== "assistant" || e.subagent || e.partial || e.turnNo === undefined) continue;
    const root = roots.get(e.turnNo);
    if (root === undefined) continue;
    const prev = lastByRoot.get(root);
    lastByRoot.set(root, e);
    if (!prev || prev.turnNo >= e.turnNo || !rtTextsAlike(prev.text, e.text)) continue;
    hidden.add(prev.key);
    replaced.set(e.key, [...(replaced.get(prev.key) || []), { key: prev.key, text: prev.text || "", occurredAt: prev.occurredAt }]);
    replaced.delete(prev.key);
  }
  if (!hidden.size) return events;
  return events.filter((e) => !hidden.has(e.key)).map((e) => replaced.has(e.key) ? { ...e, superseded: replaced.get(e.key) } : e);
}
/** 两段文字是否基本是同一条回复（字符二元组 Dice 系数，忽略空白与 Markdown 标点）。 */
function rtTextsAlike(a, b) {
  const norm = (s) => String(s || "").replace(/[\s*_`#>|\-]+/g, "").slice(0, 4000);
  const x = norm(a), y = norm(b);
  if (x.length < 12 || y.length < 12) return false;
  const grams = new Map();
  for (let i = 0; i < x.length - 1; i++) { const g = x.slice(i, i + 2); grams.set(g, (grams.get(g) || 0) + 1); }
  let common = 0;
  for (let i = 0; i < y.length - 1; i++) { const g = y.slice(i, i + 2), n = grams.get(g); if (n) { common++; grams.set(g, n - 1); } }
  return (2 * common) / (x.length - 1 + y.length - 1) >= 0.6;
}
/** 被补齐重写取代的原版回复：最终版下面一行「已按平台检查修正 · 查看原版」，默认收起。 */
function rtSupersededFold(e, sid) {
  if (!e.superseded?.length) return null;
  return rtLazyFold({ class: "rt-superseded" },
    h("summary", {}, h("span", {}, _t("已按平台检查修正 · 查看原版")), h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
    () => h("div", { class: "rt-fold-body" }, e.superseded.map((x) => h("div", { class: "rt-superseded-text", "data-superseded-key": x.key }, rtMarkdown(x.text, { sessionId: sid })))),
    null, `${sid}:${e.key}:superseded`);
}
function rtCheckEnds(blocks, roots) {
  const ends = new Map();
  for (const b of blocks) {
    const e = b.event;
    if (e?.kind === "turn-status" && !e.completionPending && !e.subagent && e.turnNo !== undefined) ends.set(roots.get(e.turnNo) ?? e.turnNo, b);
  }
  return ends;
}
/** 回合门禁的时间线消息（服务端 manager.ts 按「前缀:执行轮次」写 key）：收进同轮结束卡，不再单独占行。 */
// 截图来源校验、回合末授权核对也是轮末检查：和门禁消息一起收进同轮结束卡的「平台检查记录」
const RT_GATE_NOTICE = /^(?:design-drift|design-polish|design-polish-bg|design-review|design-mwg|design-candidate|ui-report-enforce|boundary-write|design-unregistered|design-baseline-unavailable|browser-provenance|design-grant-audit|deliverable-enforce):(\d+)(?::|$)/;
/**
 * 「本轮完成」以平台门禁跑完为准：带门禁结果（gates）的结束卡收下同一执行轮次的门禁消息，
 * 并挪到这一轮最后一条门禁消息的位置；中间隔着别的轮次（例如后台评审回来时下一轮已开始）就只收不挪。
 */
function rtFoldGateNotices(blocks, roots = new Map()) {
  const ends = rtCheckEnds(blocks, roots);
  if (!ends.size) return blocks;
  for (let i = 0; i < blocks.length; i++) {
    const e = blocks[i].event, m = e?.kind === "notice" ? RT_GATE_NOTICE.exec(e.key || "") : null;
    const feedback = rtEnforcementFeedback(e);
    const end = (m && Number(m[1]) === e.turnNo || feedback) ? ends.get(roots.get(e.turnNo) ?? e.turnNo) : null;
    if (!end) continue;
    // 旧设计记录没有门禁数据时仍留在正文；不要收进一个无法展示明细的空统计区。
    if (!feedback && !/^browser-provenance:/.test(e.key || "") && !end.event.gates?.length) continue;
    end.event = { ...end.event, gateNotices: [...(end.event.gateNotices || []), e] };
    blocks.splice(i, 1);
    const at = blocks.indexOf(end);
    if (at >= 0 && at < i && blocks.slice(at + 1, i).every((x) => (x.event || x.steps?.[0])?.turnNo === e.turnNo && !(x.event?.kind === "message"))) {
      blocks.splice(at, 1);
      blocks.splice(i - 1, 0, end);
    }
    i--;
  }
  return blocks;
}
/** 用源事件定位合并块，确保增量更新可以替换已有结束行。 */
function rtBlockEvents(b) {
  if (b.digest) return b.digest.open ? [] : b.digest.hidden.flatMap(rtDigestBlockEvents);
  if (b.minimal) return b.minimal.open ? [] : b.minimal.hidden.flatMap(rtBlockEvents);
  if (b.steps || b.event?.backgroundGroups) return b.steps || b.event.backgroundGroups;
  const own = (ev) => ev ? [ev, ...(ev.enforcementGroups || []), ...(ev.gateNotices || []), ...(ev.costNotice ? [ev.costNotice] : [])] : [];
  return [...own(b.event), ...own(b.turnEnd), ...(b.pendingCost ? [b.pendingCost] : [])];
}
/** 块级复用键与内容签名：窗口滑移重投影时复用未变化的 DOM 节点，避免整段清空导致滚动区高度归零与滚动条闪动。 */
function rtBlockKey(b) {
  if (b.digest) return `digest:${b.digest.turnNo}`;
  if (b.minimal) return `minimal:${b.minimal.key}`;
  if (b.steps) return `steps:${b.steps[0].key}`;
  return b.event ? `ev:${b.event.key}` : "";
}
function rtBlockSignature(b, sid = rtId(), box = null) {
  const key = rtBlockKey(b);
  if (b.minimal) { const m = b.minimal; return JSON.stringify([key, sid, m.open, m.running, m.ms, !!m.heji, m.seq]); }
  if (b.digest) { const d = b.digest; return JSON.stringify([key, sid, d.phase, d.deployed, d.open, d.seq, d.since || "", d.live || "", d.stored?.at || "", d.stored?.inputHash || "", d.isLatest, d.isTail, d.end || null, d.isLatest || d.isTail ? [rtDigestQuickSig(sid), rtLatestDeployEvent()?.key] : null, rtMessageMode()]); }
  if (b.steps) return JSON.stringify([key, sid, b.steps, b.stepsEnd || null]);
  const e = b.event;
  if (!e) return key;
  let extra = null;
  if (sid === (typeof rtId === "function" ? rtId() : "")) {
    if (rtDeploymentNotice(e)) {
      extra = [rtLatestDeployEvent()?.key, rtDigestQuickSig(sid), box?.rtTurnSummarySignature, rtDeployFollowState(e)];
    } else if (e.kind === "turn-status") {
      const state = typeof rtRecoveryState === "function" ? rtRecoveryState() : null;
      const isRec = !!state && state.end?.key === e.key;
      extra = isRec
        ? ["rec", rtTurnSummaryModeEnabled(), state.raw, state.plan || null, rtRecoveryCanSend(ui.rt.view?.session), !!ui.rt.access?.control, ui.rt.busy || "", ui.rt.statusConfirmed]
        : ["turn", box?.rtRecoverySignature || ""];
    } else if (e.kind === "message" && e.role === "assistant") {
      const summaryMode = rtTurnSummaryModeEnabled();
      const s = ui.rt.view?.session;
      const summary = s?.turnSummaries?.[e.key] || null;
      const lastKey = typeof rtLastAssistantKey === "function" ? rtLastAssistantKey() : "";
      if (summaryMode && (e.key === lastKey || summary)) {
        const qr = ui.rt.quickReplies?.[sid];
        extra = ["card", box?.rtTurnSummarySignature || "", summary, e.key === lastKey, qr?.key === e.key ? qr : null, s?.quickReplies?.eventKey === e.key ? s.quickReplies : null, s?.status || "", s?.bindingRevision ?? null, !!s?.archived, !!ui.rt.busy, !!ui.rt.access?.control];
      } else if (summaryMode) {
        extra = ["summary-on"];
      }
    }
  }
  const costOpen = (ev) => ev?.costNotice ? !!(ui.rt.folds || {})[`${sid}:${ev.key}:cost`] : null;
  return JSON.stringify([key, sid, e, extra, b.turnLast ?? null, !!b.turnOpen, costOpen(e), b.turnEnd || null, costOpen(b.turnEnd), b.pendingCost || null, b.pendingCost ? costOpen({ key: e.key, costNotice: b.pendingCost }) : null, b.digestCollapseTurnNo ?? null]);
}
/** sid：消息所属的会话（文件预览按它读取）；默认是当前打开的会话 */
function rtBlockNode(b, sid = rtId(), box = null) {
  // 工具与思考不论几步都收成一条「执行记录」，不再一步时直接露出工具原始参数。
  if (b.digest) {
    const card = rtDigestCard(b.digest, sid);
    card.rtBlockKey = rtBlockKey(b);
    if (b.digest.phase === "ready") {
      const d = b.digest;
      card.rtDigestBody = JSON.stringify([sid, d.data, d.open, rtMessageMode(), card.dataset.digestRound]);
      card.rtDigestEnd = JSON.stringify(d.end);
      card.rtDigestActions = JSON.stringify([d.deployed, d.isLatest, d.isTail, d.isLatest || d.isTail ? [rtDigestQuickSig(sid), rtLatestDeployEvent()?.key] : null]);
    }
    card.rtBlockSig = rtBlockSignature(b, sid, box);
    return card;
  }
  if (b.minimal) {
    const pill = rtMinimalPill(b.minimal, sid);
    pill.rtBlockKey = rtBlockKey(b);
    pill.rtBlockSig = rtBlockSignature(b, sid, box);
    return pill;
  }
  const node = b.event ? rtEventRow(b.event, sid, { turnLast: b.turnLast, turnOpen: b.turnOpen, turnEnd: b.turnEnd, pendingCost: b.pendingCost, digestCollapseTurnNo: b.digestCollapseTurnNo }) : rtStepsGroup(b.steps, sid, b.stepsEnd);
  if (node) {
    node.rtBlockKey = rtBlockKey(b);
    node.rtBlockSig = rtBlockSignature(b, sid, box);
  }
  return node;
}
/** 工具名按用户能懂的动作归类（不区分 runtime 的大小写与命名习惯）；对不上的保留原名。 */
const RT_TOOL_ACTIONS = [
  [/^(bash|shell|exec|exec_command|命令|command_execution|local_shell|run_shell_command|terminal)$/, _t("运行命令")],
  [/^(read|read_file|view|notebookread|read_many_files)$/, _t("读文件")],
  [/^(edit|multiedit|apply_patch|str_replace|str_replace_editor|replace|notebookedit|file_change)$/, _t("改文件")],
  [/^(write|write_file|create_file)$/, _t("写文件")],
  [/^(grep|glob|find|search|ls|list_directory|search_file_content|codebase_search)$/, _t("查找文件")],
  [/^(websearch|web_search|google_web_search)$/, _t("搜网页")],
  [/^(webfetch|web_fetch|fetch)$/, _t("读网页")],
  [/^(task|agent|spawn_agent)$/, _t("子任务")],
  [/^(todowrite|todo_write|update_plan)$/, _t("更新计划")],
  // 平台浏览器（各 runtime 的叫法不同）：开页面、点击、截图都算「操作浏览器」；截图存证单列
  [/^(platform_browser|platform_browser\.browser|mcp__platform_browser__browser|mcp_platform_browser(_[0-9a-f]+)?_browser)$/, _t("操作浏览器")],
  [/^(platform_browser\.receipt)$/, _t("截图存证")],
  [/^(view_image|viewimage)$/, _t("看图片")]
];
function rtToolAction(name) {
  const n = String(name || "").trim();
  const k = n.toLowerCase();
  for (const [re, label] of RT_TOOL_ACTIONS) if (re.test(k)) return label;
  return n || _t("工具");
}
/** 工具参数的要点：命令、文件路径或搜索词；不是 JSON 时原样返回。 */
function rtToolBrief(input) {
  const raw = String(input || "");
  let v = null;
  try { v = JSON.parse(raw); } catch { return raw; }
  if (!v || typeof v !== "object") return raw;
  const pick = v.command ?? v.cmd ?? v.file_path ?? v.path ?? v.pattern ?? v.query ?? v.url ?? v.description;
  return Array.isArray(pick) ? pick.join(" ") : typeof pick === "string" ? pick : raw;
}
function rtToolFailed(t) { return t.status === "failed" || t.status === "declined" || (typeof t.exitCode === "number" && t.exitCode !== 0); }
function rtToolDone(t) { return t.status === "completed" || t.status === "failed" || t.status === "declined" || typeof t.exitCode === "number"; }
/** 执行记录的收起摘要：「运行命令 6 次、读文件 2 次 · 思考 4 段」；成功不打勾，只有运行中和失败给状态。 */
function rtStepsSummary(steps) {
  const tools = steps.filter((x) => x.kind === "tool");
  const thinking = steps.filter((x) => x.kind === "reasoning").length;
  const actions = new Map();
  for (const x of tools) { const n = rtToolAction(x.tool?.name); actions.set(n, (actions.get(n) || 0) + 1); }
  const text = [[...actions].map(([n, c]) => _t("{n} {c} 次", { n, c })).join(_t("、")), thinking ? _t("思考 {thinking} 段", { thinking }) : ""].filter(Boolean).join(" · ");
  return { text, running: tools.some((x) => !rtToolDone(x.tool || {})), failed: tools.filter((x) => rtToolFailed(x.tool || {})).length };
}
/** 一块过程：默认收起，摘要写明各类动作与思考的次数；展开状态按块记住 */
/**
 * 执行记录的运行时长：第一步开始 → 紧跟其后那条内容出现（工具事件只记开始时间）；
 * 还在跑就从第一步开始按秒刷新「已运行」；后面还没有内容、也没在跑时取最后一步的时间。
 */
function rtStepsDuration(steps, running, endAt) {
  const last = steps[steps.length - 1];
  const first = steps.find(x => Number.isFinite(Date.parse(x.occurredAt || x.recordedAt || ""))) || steps[0];
  const start = first.occurredAt || first.recordedAt;
  if (!Number.isFinite(Date.parse(start || ""))) return null;
  const title = _t("开始于 {v1}", { v1: rtTime(start) });
  if (running && !endAt) return h("span", { class: "rt-time rt-steps-took", "data-rt-steps-start": start, title }, _t("已运行 {v1}", { v1: rtFmtTurnDuration(Date.now() - Date.parse(start)) || _t("0秒") }));
  const end = Date.parse(endAt || last.occurredAt || last.recordedAt || "");
  const took = Number.isFinite(end) ? rtFmtTurnDuration(end - Date.parse(start)) : "";
  return h("span", { class: "rt-time rt-steps-took", title }, _t("用时 {v1}", { v1: took || _t("0秒") }));
}
function rtStepsGroup(steps, sid = rtId(), endAt = null) {
  const key = steps[0].key;
  const { text, running, failed } = rtStepsSummary(steps);
  const open = !!(ui.rt.openSteps || {})[key];
  const time = rtStepsDuration(steps, running, endAt);
  const body = h("div", { class: "rt-steps-body" });
  let loaded = false;
  const load = () => { if (!loaded) { loaded = true; body.append(...steps.map(x => rtEventRow(x, sid))); } };
  if (open) load();
  const group = h("details", {
    class: "rt-row rt-steps", "data-ev-seq": String(steps[0].seq), "data-steps-key": key, open,
    ontoggle: (ev) => { (ui.rt.openSteps ||= {})[key] = ev.currentTarget.open; if (ev.currentTarget.open) load(); }
  },
  h("summary", {},
    rtRobotIcon(running),
    h("span", { class: "rt-fold-title" }, _t("执行记录")),
    text ? h("span", { class: "rt-steps-count" }, text) : null,
    failed ? h("span", { class: "rt-tool-state bad" }, _t("{failed} 次失败", { failed })) : null,
    time,
    h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
  body);
  group.rtStepKeys = new Set(steps.map(e => e.key));
  return group;
}

/* ------------------------------ 极简模式：回复之间的过程收成一行「工作」 ------------------------------ */

/** 只在当前打开的单聊会话里折叠；群聊、对比、项目会话与服务通知会话保持原样。 */
function rtMinimalActive(sid = rtId()) {
  if (rtMessageMode() !== "minimal" || !sid || sid === "service-notifications") return false;
  const s = ui.rt?.view?.session;
  return !!s && s.platformSessionId === sid && !s.roomRef && !s.comparisonRef && !s.projectRef;
}
/** 人发的消息（平台代发的部署通知、强约束反馈、接续说明等不算）。 */
function rtMinimalHumanMessage(e) {
  if (e?.kind !== "message" || e.role !== "user") return false;
  return !(typeof rtPlatformMessage === "function" && rtPlatformMessage(e));
}
/** 极简模式下仍然露出的块：人的消息、agent 写给人的回复与生成的图片、报错、需要人处理的恢复行与失败结束行。 */
function rtMinimalKeeps(b, recovery) {
  if (b.steps) return false;
  const e = b.event;
  if (!e) return true;
  if (rtDeploymentNotice(e) || rtIsCodexSelectionNotice(e)) return true;
  if (e.kind === "message") {
    if (e.role === "user") return rtMinimalHumanMessage(e);
    return !e.subagent && !(typeof rtPlatformMessage === "function" && rtPlatformMessage(e));
  }
  if (e.kind === "image") return !e.subagent;
  if (e.kind === "error") return true;
  if (rtHumanTriggered(e)) return true;
  if (e.kind === "turn-status") return recovery?.end?.key === e.key || e.status === "failed" || e.status === "interrupted";
  return false;
}
/** 事件的发生时间（毫秒）；没有可用时间返回 NaN。 */
function rtMinimalAt(e) {
  return Date.parse(e?.occurredAt || e?.recordedAt || "");
}
/** 一段过程的工作时长：从这段第一条有时间的事件，到紧跟其后露出的那条（通常是 agent 的回复）；后面没有就到这段最后一条。 */
function rtMinimalWorkMs(hidden, next) {
  const events = hidden.flatMap(rtBlockEvents);
  const start = events.map(rtMinimalAt).find(Number.isFinite);
  if (!Number.isFinite(start)) return null;
  const after = next?.event ? rtMinimalAt(next.event) : NaN;
  const end = Number.isFinite(after) ? after : [...events].reverse().map(rtMinimalAt).find(Number.isFinite);
  return Number.isFinite(end) ? Math.max(0, end - start) : null;
}
/** 进行中那段工作的计时起点（ISO 时间）：先找这段里第一条有时间的事件，没有就往前找最近一条露出的块；都没有返回 null。 */
function rtMinimalSince(gap, out) {
  const first = gap.flatMap(rtBlockEvents).find(e => Number.isFinite(rtMinimalAt(e)));
  if (first) return new Date(rtMinimalAt(first)).toISOString();
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].minimal) continue;
    const e = [...rtBlockEvents(out[i])].reverse().find(x => Number.isFinite(rtMinimalAt(x)));
    if (e) return new Date(rtMinimalAt(e)).toISOString();
  }
  return null;
}
/** 进行中工作行的计时文字：和结束后「工作 N 分」同一套时长格式。 */
function rtMinimalElapsed(since, now = Date.now()) {
  return rtFmtTurnDuration(Math.max(0, now - Date.parse(since))) || _t("0秒");
}
/** 合己（平台）自己的事件：平台代发的消息、部署通知、门禁 / 强约束反馈、上下文载入等；agent 自己的工具和思考不算。 */
function rtMinimalHejiEvent(e) {
  if (!e || e.kind === "turn-status") return false;
  if (e.source === "platform" || e.enforcement || e.origin?.kind === "harness") return true;
  return !!(typeof rtPlatformMessage === "function" && rtPlatformMessage(e));
}
/**
 * 极简模式：agent 写给人的回复、人的消息、报错等照常露出；它们之间连续的过程（执行记录、思考、后台任务、平台消息……
 * 不管几条）收成一行「小机器人（有合己自己的事件时再加合己 H）工作 N 分」。会话进行中，最后一段写「工作中」带动效（末尾还没有过程时也挂一行）。
 * 点开就地展开这一段的压缩模式内容（执行记录分组等），再点收起。展开状态按「会话:段键」记在 ui.rt.minimalOpen，
 * 段键取这段第一块的块键，过程继续追加时不变。不是极简模式或不是单聊时原样返回。
 */
function rtMinimalFold(blocks, sid = rtId(), recovery = typeof rtRecoveryState === "function" ? rtRecoveryState() : null) {
  if (!rtMinimalActive(sid)) return blocks;
  const s = ui.rt.view.session;
  const live = s.status === "running" && !ui.rt.trimmedTail;
  const out = [];
  let gap = [];
  const flush = (next, running) => {
    // 只有一条「已完成」结束记录（结束信息并不进回复时）不值得单独占一行工作
    const work = gap.filter(b => b.event?.kind !== "turn-status");
    if (!work.length && !running) { gap = []; return; }
    const first = gap[0];
    const key = first ? rtBlockKey(first) : `live:${out.length ? rtBlockKey(out[out.length - 1]) : ""}`;
    const open = !!first && !!(ui.rt.minimalOpen || {})[`${sid}:${key}`];
    const seq = Number(first ? (first.steps ? first.steps[0] : first.event)?.seq : 0) || 0;
    const ms = running ? null : rtMinimalWorkMs(work, next);
    // 进行中的计时起点：这一段第一条有时间的事件；这一段还没有过程时取紧挨着的上一条露出的消息（通常是人刚发的那条）
    const since = running ? rtMinimalSince(gap, out) : null;
    // 这一段里有合己自己的事件才在小机器人后面加合己 H，否则只放 agent 的小头像
    const heji = work.some(b => rtBlockEvents(b).some(rtMinimalHejiEvent));
    out.push({ minimal: { key, open, running, ms, since, heji, seq, hidden: gap } });
    if (open) out.push(...gap);
    gap = [];
  };
  for (const b of blocks) {
    if (rtMinimalKeeps(b, recovery)) { if (gap.length) flush(b, false); out.push(b); }
    else {
      // 新一轮从过程块开始（用户触发的部署）：先把上一轮的过程收成一行，部署轮另起自己的工作行
      if (b.roundStart !== undefined && gap.length) flush(b, false);
      gap.push(b);
    }
  }
  flush(null, live);
  return out;
}
/** 对话主视图的块：在 rtBlocks 的基础上按消息展示模式折叠（对比页的通道列表不走这里）。 */
function rtTranscriptBlocks(events) {
  return rtDigestFold(rtMinimalFold(rtBlocks(events)));
}
/** 极简模式的工作行：小机器人（这一段有合己自己的事件时再加合己 H）；进行中「工作中」带动效、后面跟着走秒计时，结束后写「工作 N 分」，点开 / 收起这一段过程。 */
function rtMinimalPill(m, sid = rtId()) {
  const took = m.running ? "" : Number.isFinite(m.ms) ? rtFmtTurnDuration(m.ms) || _t("0秒") : "";
  const title = m.running ? _t("工作中") : took ? _t("工作 {took}", { took }) : _t("工作过程");
  const live = m.running && Number.isFinite(Date.parse(m.since || ""));
  const btn = h("button", {
    type: "button", class: "rt-minimal-pill", "aria-expanded": String(!!m.open),
    "aria-label": `${title}，${m.open ? _t("点按收起过程") : _t("点按展开过程")}`,
    onclick: (ev) => rtMinimalToggle(sid, m.key, ev.currentTarget)
  },
  rtRobotIcon(m.running),
  m.heji ? rtHarnessIcon("platform") : null,
  h("span", { class: "rt-minimal-title" }, title),
  live ? h("span", { class: "rt-minimal-elapsed", "data-rt-minimal-start": m.since }, rtMinimalElapsed(m.since)) : null,
  h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"));
  return h("div", { class: `rt-row rt-minimal${m.running ? " is-live" : ""}${m.open ? " is-open" : ""}`, "data-ev-seq": String(m.seq), "data-minimal-key": m.key }, btn);
}
/** 展开 / 收起一段过程：工作行在屏幕上的位置不动（内容在它下面展开），焦点留在工作行上。 */
function rtMinimalToggle(sid, key, btn) {
  const id = `${sid}:${key}`;
  const open = ui.rt.minimalOpen ||= {};
  open[id] = !open[id];
  const box = btn?.closest?.(".rt-transcript") || document.querySelector(".rt-transcript");
  if (!box || typeof rtRerenderTranscript !== "function") return;
  const before = btn?.isConnected ? btn.getBoundingClientRect().top : null;
  ui.rt.atBottom = false;
  rtRerenderTranscript(box);
  const next = box.querySelector(`[data-minimal-key="${CSS.escape(key)}"] .rt-minimal-pill`);
  if (!next) return;
  if (before !== null) box.scrollTop += next.getBoundingClientRect().top - before;
  next.focus({ preventScroll: true });
}

/* ------------------------------ 摘要回复：每轮的原始回复收成一张摘要卡 ------------------------------ */

/** 只在当前打开的单聊会话里生效；群聊、对比、项目会话与服务通知会话保持原样。 */
function rtDigestActive(sid = rtId()) {
  if (rtReplyView() !== "digest" || !sid || sid === "service-notifications" || rtChatStage(sid)) return false;
  const s = ui.rt?.view?.session;
  return !!s && s.platformSessionId === sid && !s.roomRef && !s.comparisonRef && !s.projectRef;
}
/** 块里的源事件（极简工作行展开与否都取它收着的过程），用来判断块属于哪一轮。 */
function rtDigestBlockEvents(b) {
  if (b.minimal) return b.minimal.hidden.flatMap(rtDigestBlockEvents);
  if (b.digest) return b.digest.hidden.flatMap(rtDigestBlockEvents);
  return rtBlockEvents(b);
}
/** 执行轮次号 → 用户轮次号（自动接续的执行并在第一轮下面）。 */
function rtDigestRoot(turnNo, s = ui.rt.view?.session) {
  if (turnNo === undefined || turnNo === null) return undefined;
  const t = (s?.turns || []).find(x => x.turnNo === turnNo || x.executionTurnNos?.includes(turnNo));
  if (t) return t.turnNo;
  const d = Object.values(s?.turnDigests || {}).find(x => x?.executionTurnNos?.includes(turnNo));
  return d ? d.turnNo : turnNo;
}
/** 这一轮已经结束（含平台核验、自动接续都跑完），摘要才算这一轮的定稿。 */
function rtDigestTurnDone(root, s = ui.rt.view?.session) {
  const turns = s?.turns || [];
  const rec = turns.find(t => t.turnNo === root);
  if (!rec) return false;
  const nos = rec.executionTurnNos?.length ? rec.executionTurnNos : [root];
  const busy = turns.some(t => nos.includes(t.turnNo) && (t.completionPending || ["queued", "running", "waiting-input"].includes(t.status)));
  if (busy) return false;
  const last = turns[turns.length - 1];
  if (last && nos.includes(last.turnNo) && ["creating", "running", "waiting-input", "stopping"].includes(s.status)) return false;
  return true;
}
/** 还没有摘要的历史轮次：最近几轮按需补生成（一次一个，失败不反复请求）。 */
const RT_DIGEST_BACKFILL = 10;
function rtDigestRequest(sid, root) {
  const st = ui.rt.digestReq ||= {};
  const id = `${sid}:${root}`;
  if (st[id]) return;
  st[id] = "queued";
  (ui.rt.digestQueue ||= []).push({ sid, root });
  rtDigestPump();
}
function rtDigestPump() {
  if (ui.rt.digestPumping) return;
  const next = (ui.rt.digestQueue || []).shift();
  if (!next) return;
  ui.rt.digestPumping = true;
  const id = `${next.sid}:${next.root}`;
  ui.rt.digestReq[id] = "pending";
  api(`/api/runtime-sessions/${encodeURIComponent(next.sid)}/turn-digests/${next.root}`, { method: "POST", body: "{}" }).then((r) => {
    ui.rt.digestReq[id] = r?.state === "ready" ? "done" : r?.state === "failed" ? "failed" : "none";
    // 服务端认为这一轮还没定稿（例如平台还在核验）：过一会儿允许再要一次
    if (ui.rt.digestReq[id] === "none") setTimeout(() => { if (ui.rt.digestReq?.[id] === "none") delete ui.rt.digestReq[id]; }, 10_000);
    const s = ui.rt.view?.session;
    if (s?.platformSessionId === next.sid && (r?.digest || ui.rt.digestReq[id] === "none")) {
      if (r?.digest) s.turnDigests = { ...(s.turnDigests || {}), [String(next.root)]: r.digest };
      const box = document.querySelector(".rt-transcript");
      if (box && typeof rtRerenderTranscript === "function") rtRerenderTranscript(box);
    }
  }).catch(() => { ui.rt.digestReq[id] = "failed"; }).finally(() => {
    ui.rt.digestPumping = false;
    rtDigestPump();
  });
}
/** 这一轮里最新的一步动作，写进「工作中」的摘要卡：运行命令 · npm test / 思考中 / 正在写回复。 */
function rtDigestLiveText(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (!e || e.subagent) continue;
    if (e.kind === "tool") {
      const brief = rtToolBrief(e.tool?.input).replace(/\s+/g, " ").trim();
      return _t("正在{v1}{v2}", { v1: rtToolAction(e.tool?.name), v2: brief ? ` · ${brief.length > 48 ? `${brief.slice(0, 48)}…` : brief}` : "" });
    }
    if (e.kind === "reasoning") return _t("正在思考");
    if (e.kind === "message" && e.role === "assistant") return _t("正在写回复");
  }
  return _t("正在准备");
}
/**
 * 摘要回复：每个用户轮次里，人的消息照常露出；这一轮其余的一切（agent 的回复、极简工作行、执行记录、平台消息……）
 * 收成一张摘要卡，卡片自己有四个阶段：工作中（标题 + 当前动作 + 计时，不画占位）/ 已完成、摘要生成中 / 摘要就绪 / 摘要暂不可用。
 * 点卡片底部「查看原始回复」（工作中叫「查看进行中的工作」）就地按原始回复的样式（极简 / 压缩 / 全文）展开，再点收起。
 * 不收的只有：历史上没有摘要也没在补的老轮次、没有任何回复就结束的轮次、不是最新一轮却还没结束的轮次（照原样显示）。
 * 等待人处理的恢复行始终露出。
 */
function rtDigestFold(blocks, sid = rtId(), recovery = typeof rtRecoveryState === "function" ? rtRecoveryState() : null) {
  if (!rtDigestActive(sid)) return blocks;
  const s = ui.rt.view.session;
  const digests = s.turnDigests || {};
  const deployedTurns = new Set();
  const segs = [];
  let cur = null;
  for (const b of blocks) {
    // 部署记录沿用执行轮号，但有独立的显示轮次。保持时间线顺序，不参与助手摘要。
    if (b.event && (rtDeploymentStart(b.event) || rtDeploymentNotice(b.event))) {
      if (rtDeploymentStart(b.event)) deployedTurns.add(b.event.turnNo);
      segs.push({ blocks: [b] });
      cur = null;
      continue;
    }
    const ev = rtDigestBlockEvents(b).find(x => x && x.turnNo !== undefined && x.turnNo !== null);
    const root = ev ? rtDigestRoot(ev.turnNo, s) : undefined;
    if (!cur || (root !== undefined && cur.root !== undefined && root !== cur.root)) { cur = { root, blocks: [] }; segs.push(cur); }
    else if (cur.root === undefined && root !== undefined) cur.root = root;
    cur.blocks.push(b);
  }
  const roots = segs.filter(g => g.root !== undefined).map(g => g.root);
  const backfill = new Set(roots.slice(-RT_DIGEST_BACKFILL));
  // 旧版自动修复可能与部署前回复共用摘要根。只折叠含摘要末条回复的那一段。
  const splitRoots = new Set();
  const seenRoots = new Set();
  for (const {root, blocks: part} of segs) {
    if (!part.some(b => b.event?.kind === "message" && b.event.role === "assistant")) continue;
    if (seenRoots.has(root)) splitRoots.add(root);
    seenRoots.add(root);
  }
  const lastKey = typeof rtLastAssistantKey === "function" ? rtLastAssistantKey() : "";
  const lastTurn = (s.turns || [])[(s.turns || []).length - 1];
  const tailKey = typeof rtTailAssistantKey === "function" ? rtTailAssistantKey() : "";
  const out = [];
  for (const g of segs) {
    const evs = g.blocks.flatMap(rtDigestBlockEvents).filter(Boolean);
    const hasReply = evs.some(e => e.kind === "message" && e.role === "assistant" && !e.subagent && !e.partial && String(e.text || "").trim());
    const hasHuman = g.blocks.some(b => b.event && rtMinimalHumanMessage(b.event));
    const done = g.root !== undefined && rtDigestTurnDone(g.root, s);
    const stored = g.root !== undefined ? digests[String(g.root)] : null;
    if (splitRoots.has(g.root) && !evs.some(e => e.key === stored?.lastEventKey)) {
      out.push(...g.blocks);
      continue;
    }
    const rec = g.root !== undefined ? (s.turns || []).find(t => t.turnNo === g.root) : null;
    const isLastTurn = !!rec && !!lastTurn && (rec.executionTurnNos?.length ? rec.executionTurnNos : [rec.turnNo]).includes(lastTurn.turnNo);
    let phase = null;
    if (g.root === undefined) phase = null;
    else if (!done) phase = isLastTurn && (hasHuman || hasReply) ? "run" : null;
    else if (!hasReply) phase = null;
    else if (stored?.state === "ready" && stored.digest) phase = "ready";
    else {
      const req = (ui.rt.digestReq || {})[`${sid}:${g.root}`];
      if (!stored && backfill.has(g.root) && !req) queueMicrotask(() => rtDigestRequest(sid, g.root));
      if (req === "none" && ["failed", "interrupted", "unknown", "cancelled"].includes(rec?.status)) phase = null;
      else if (stored?.state === "failed" || req === "failed") phase = "failed";
      else if (backfill.has(g.root) || req) phase = "gen";
    }
    if (!phase) { out.push(...g.blocks); continue; }
    const keep = (b) => (b.event && (rtMinimalHumanMessage(b.event) || rtIsCodexSelectionNotice(b.event) || rtHumanTriggered(b.event))) || (b.event?.kind === "turn-status" && recovery?.end?.key === b.event.key);
    const hidden = g.blocks.filter(b => !keep(b));
    const first = hidden[0];
    const seq = Number(first ? rtDigestBlockEvents(first)[0]?.seq : 0) || 0;
    const open = !!(ui.rt.digestOpen || {})[`${sid}:${g.root}`];
    const isLatest = phase === "ready" && !!lastKey && stored.lastEventKey === lastKey;
    // 用户已经发出新消息（最新一条助手回复仍是这张卡的）：推荐选项留在卡里，只读
    const isTail = phase === "ready" && !isLatest && !!tailKey && stored.lastEventKey === tailKey;
    const since = phase === "run" ? (evs.map(e => rtMinimalAt(e)).find(Number.isFinite) ?? null) : null;
    // 轮末统计（缓存 / 上下文 / 门禁 / 强约束）：轮次结束后放进卡片底部，和原始回复里的那行同一份
    const end = phase === "run" ? null : [...evs].reverse().find(e => e.kind === "turn-status" && !e.subagent && rtTurnHasCert(e)) || null;
    const deployed = evs.some(e => e.kind === "message" && e.role === "assistant" && deployedTurns.has(e.turnNo));
    const card = { digest: { deployed, turnNo: g.root, phase, stored, data: stored?.digest || null, open, seq, hidden, isLatest, isTail, end, since: since === null ? "" : new Date(since).toISOString(), live: phase === "run" ? rtDigestLiveText(evs) : "" } };
    // 人的消息在卡片前；恢复行（要人处理）在卡片后
    for (const b of g.blocks) if (keep(b) && b.event?.kind !== "turn-status") out.push(b);
    out.push(card);
    if (open) {
      let collapseIdx = -1;
      if (phase !== "run") {
        for (let i = hidden.length - 1; i >= 0; i--) {
          const hb = hidden[i];
          if (hb.turnEnd || hb.event?.kind === "turn-status") { collapseIdx = i; break; }
        }
        if (collapseIdx < 0) {
          for (let i = hidden.length - 1; i >= 0; i--) {
            const hb = hidden[i];
            if (hb.event?.kind === "message" && hb.event.role === "assistant" && hb.turnLast !== false && !hb.turnOpen) { collapseIdx = i; break; }
          }
        }
      }
      for (let i = 0; i < hidden.length; i++) {
        out.push(i === collapseIdx ? { ...hidden[i], digestCollapseTurnNo: g.root } : hidden[i]);
      }
    }
    for (const b of g.blocks) if (keep(b) && b.event?.kind === "turn-status") out.push(b);
  }
  return out;
}
/** 最新一轮摘要卡里的推荐操作签名：快捷回复到达、按钮忙态变化时重画卡片。 */
function rtDigestQuickSig(sid) {
  const s = ui.rt.view?.session;
  const lastKey = (typeof rtLastAssistantKey === "function" ? rtLastAssistantKey() : "") || (typeof rtTailAssistantKey === "function" ? rtTailAssistantKey() : "");
  const qr = ui.rt.quickReplies?.[sid];
  const busy = ui.rt.quickBusy && ui.rt.quickBusy.id === sid ? [ui.rt.quickBusy.key, ui.rt.quickBusy.text] : null;
  const canShow = typeof rtQuickReplyCanShow === "function" ? rtQuickReplyCanShow() : false;
  return [lastKey, qr?.key === lastKey ? [qr.state, qr.replies] : null, s?.quickReplies?.eventKey === lastKey ? s.quickReplies.replies : null, busy, canShow, !!ui.rt.busy, s?.bindingRevision ?? null, rtDigestDeploySig(sid)];
}
/** 卡片里「提交并部署」按钮看的部署状态（与 rtQuickDeployChip 的置灰 / 文案同口径）：会话登记部署后按钮要跟着变成「部署排队中」。 */
function rtDigestDeploySig(sid) {
  const qd = typeof rtQuickDeployState === "function" ? rtQuickDeployState(sid) : null;
  if (!qd) return null;
  const { st, d, mine } = qd;
  const preparing = typeof rtPreparing !== "undefined" && !!rtPreparing?.has?.(sid);
  return [!!d.unknown, !!d.eligible, d.mode || "", d.reason || "", !!d.preparation, !!st.busy, preparing, mine ? [mine.sha || "", mine.subject || "", !!mine.startedAt] : null];
}
/** 最新一轮的摘要卡已经带上推荐操作时，输入框上方不再重复显示。 */
function rtDigestOwnsQuickReplies(id, key, events = ui.rt.events) {
  if (!id || !key || !rtDigestActive(id)) return false;
  const s = ui.rt.view?.session;
  const target = (events || []).find(e => e.key === key);
  if (!target || target.kind !== "message" || target.role !== "assistant") return false;
  const root = rtDigestRoot(target.turnNo, s);
  const stored = root !== undefined ? s?.turnDigests?.[String(root)] : null;
  return !!stored && stored.state === "ready" && stored.lastEventKey === key && rtDigestTurnDone(root, s);
}
/** 产出物的类型：链接 / Markdown / HTML 单独认，其余沿用文件胶囊的分类（图片、PDF、表格……）。 */
const RT_ARTIFACT_KIND_LABEL = { link: _t("链接"), image: _t("图片"), markdown: _t("Markdown 文档"), html: _t("HTML 页面"), pdf: "PDF", document: _t("文档"), sheet: _t("表格"), slides: _t("演示文稿"), audio: _t("音频"), video: _t("视频"), archive: _t("压缩包"), code: _t("代码"), text: _t("文本"), file: _t("文件") };
/** 摘要卡产出物白名单（与后端 turn-digest.ts 保持一致）：只展示文档（含表格/演示文稿）、HTML、图片与网页链接，过滤代码/配置/脚本等源文件（含历史摘要兜底）。 */
const RT_DIGEST_ARTIFACT_EXTS = new Set(["md", "markdown", "mdx", "pdf", "doc", "docx", "odt", "rtf", "txt", "xls", "xlsx", "csv", "tsv", "ppt", "pptx", "html", "htm", "png", "jpg", "jpeg", "gif", "webp", "svg", "avif"]);
function rtDigestArtifactAllowed(ref) {
  const r = String(ref || "").trim();
  if (!r) return false;
  if (/^https?:\/\//i.test(r)) return true;
  const base = r.split(/[?#]/)[0].replace(/:\d+(?::\d+)?$/, "").split(/[\\/]/).pop() || "";
  const dot = base.lastIndexOf(".");
  return dot > 0 && RT_DIGEST_ARTIFACT_EXTS.has(base.slice(dot + 1).toLowerCase());
}
function rtArtifactKind(ref) {
  const r = String(ref || "").trim();
  if (/^https?:\/\//i.test(r)) return "link";
  const clean = r.split(/[?#]/)[0].replace(/:\d+(?::\d+)?$/, "");
  const ext = (clean.split(".").pop() || "").toLowerCase();
  if (ext === "md" || ext === "markdown" || ext === "mdx") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  return typeof fileType === "function" ? fileType(clean) : "file";
}
/** 胶囊前的类型图标：图片是图片、MD 是 Markdown 标记、HTML 是网页框里的 </>，一眼看出是什么文件。 */
function rtArtifactIcon(kind) {
  return h("span", { class: "rt-tc-ico", "data-kind": kind, "aria-hidden": "true" }, typeof fileIcon === "function" ? fileIcon(kind) : null);
}
/** 产出物（方案 B · 整行文件清单）：一项一行——主色类型图标块 + 名字（整行宽）+ 类型小字 + 右侧「›」；网页链接在新窗口打开，文件路径用平台的文件预览打开。 */
function rtDigestArtifact(a, sid) {
  const kind = rtArtifactKind(a.ref);
  const kindLabel = RT_ARTIFACT_KIND_LABEL[kind] || _t("文件");
  const body = (link = true) => [rtArtifactIcon(kind), h("span", { class: "rt-art-txt" }, h("b", {}, a.label), h("small", {}, kindLabel)), link ? h("span", { class: "rt-art-go", "aria-hidden": "true" }, "›") : null];
  if (kind === "link") {
    return h("a", { class: "rt-art-line is-link", href: a.ref, target: "_blank", rel: "noopener noreferrer", title: a.ref, "aria-label": `${kindLabel}：${a.label}` }, body());
  }
  const ref = typeof fileReference === "function" ? fileReference(a.ref, false, false) : null;
  const path = ref?.path || a.ref;
  if (typeof openFilePreview !== "function") return h("span", { class: "rt-art-line", title: path, "aria-label": `${kindLabel}：${a.label}` }, body(false));
  return h("button", { type: "button", class: "rt-art-line is-link", title: _t("预览 {path}", { path }), "aria-label": _t("预览 {kindLabel}：{label}", { kindLabel, label: a.label }), onclick: (ev) => void openFilePreview({ path, hints: ref?.hints }, { sessionId: sid }, ev.currentTarget) },
    body());
}
const RT_DIGEST_MODE_LABEL = { minimal: _t("极简"), compact: _t("压缩"), full: _t("全文") };
const RT_DIGEST_PENDING = {
  run: { headline: _t("正在工作，完成后会整理成摘要给你"), toggle: _t("查看进行中的工作"), close: _t("收起进行中的工作") },
  gen: { headline: _t("本轮已完成，摘要生成中…"), state: _t("正在整理摘要") },
  failed: { headline: _t("摘要暂时没生成出来，原始回复在下方展开"), state: _t("摘要暂不可用") }
};
/** 摘要卡（方案 B · 结论头部 + 分段清单）：浅底头部放结论，细节是「小标签在上 + 内容通栏」的分段（左右分栏太占宽），产出物排第一段（交付了什么最要紧），待决定 / 下一步固定在卡片底部。 */
function rtDigestCard(d, sid = rtId()) {
  const data = d.data || {};
  const pending = d.phase !== "ready";
  const turnLabel = typeof rtDisplayTurnNo === "function" ? rtDisplayTurnNo(d.turnNo) : d.turnNo;
  const copy = RT_DIGEST_PENDING[d.phase] || {};
  const modeLabel = RT_DIGEST_MODE_LABEL[rtMessageMode()] || _t("极简");
  const row = (label, body, cls = "") => h("div", { class: `rt-dg-row${cls ? ` ${cls}` : ""}` }, h("dt", {}, label), h("dd", {}, body));
  const bar = (w) => h("i", { class: `rt-dg-sk ${w}` });
  let eyebrowRight = null;
  if (d.phase === "run") {
    eyebrowRight = h("span", { class: "rt-dg-state" }, _t("工作中"),
      Number.isFinite(Date.parse(d.since || "")) ? [" · ", h("span", { "data-rt-minimal-start": d.since }, rtMinimalElapsed(d.since))] : null);
  } else if (copy.state) eyebrowRight = h("span", { class: "rt-dg-state" }, copy.state);
  const head = h("header", { class: "rt-dg-band" },
    h("div", { class: "rt-dg-eyebrow" }, h("span", {}, _t("第 {turnLabel} 轮 · 摘要", { turnLabel })), eyebrowRight),
    h("p", { class: "rt-tc-headline rt-dg-concl" + (pending ? " is-pending" : "") }, pending ? copy.headline : data.conclusion || ""),
    d.phase === "run" ? h("div", { class: "rt-dg-live" }, h("span", { class: "rt-dg-live-dot", "aria-hidden": "true" }), h("span", {}, d.live || _t("正在准备"))) : null);
  let rows;
  // 工作中不画占位：内容还远，灰条只是空架子；轮次结束、摘要生成中再按最终尺寸占位
  if (d.phase === "failed" || d.phase === "run") rows = null;
  else if (pending) {
    // 按最终尺寸占位：摘要出来时原地替换，不抖
    rows = h("dl", { class: "rt-dg-rows is-skeleton", "aria-hidden": "true" },
      row(_t("产出物"), h("div", { class: "rt-dg-sk-arts" }, bar("a1"))),
      row(_t("做了什么"), h("div", { class: "rt-dg-sk-list" }, bar("w1"), bar("w2"), bar("w3"))));
  } else {
    const items = [];
    const artifacts = Array.isArray(data.artifacts) ? data.artifacts.filter(a => a && rtDigestArtifactAllowed(a.ref)) : [];
    if (artifacts.length) items.push(row(_t("产出物 · {length}", { length: artifacts.length }), h("div", { class: "rt-dg-arts", "aria-label": _t("产出物") }, artifacts.map(a => rtDigestArtifact(a, sid))), "is-arts"));
    if (data.points?.length) items.push(row(_t("做了什么"), h("ul", { class: "rt-digest-points" }, data.points.map(p => h("li", {}, p)))));
    if (data.risks?.length) items.push(row(_t("风险"), h("ul", { class: "rt-digest-risks" }, data.risks.map(r => h("li", {}, r))), "is-risk"));
    rows = items.length ? h("dl", { class: "rt-dg-rows" }, items) : null;
  }
  const actions = !pending && (d.isLatest || d.isTail) && typeof rtTurnCardQuickReplies === "function" ? rtTurnCardQuickReplies(sid, d.stored.lastEventKey) : null;
  // 只标摘要卡首选项，原始回复和部署结果卡也使用同一套快捷按钮。
  const preferred = actions?.group.querySelector(".rt-quick-reply.is-primary, .rt-tc-opt:first-child");
  if (preferred) {
    const name = preferred.getAttribute("aria-label");
    if (name) preferred.setAttribute("aria-label", _t("{name}，推荐", { name }));
    // 只读选项末尾有 ⓘ：推荐标记放在它前面
    preferred.insertBefore(h("span", { class: `badge rt-tc-recommend${d.isLatest ? " accent" : ""}` }, _t("推荐")), preferred.querySelector(":scope > .rt-qr-info"));
  }
  const ask = !pending && !d.deployed && (data.decision || actions) ? h("div", { class: `rt-tc-ask${data.decision ? " has-decision" : " is-next"}` },
    h("div", { class: "rt-tc-ask-k" }, actions?.source, data.decision ? h("span", { class: "rt-dg-dot", "aria-hidden": "true" }) : null, data.decision ? _t("需要你决定") : _t("下一步")),
    data.decision ? h("p", { class: "rt-tc-ask-q" }, data.decision) : null,
    actions?.group) : null;
  const toggleText = d.open ? (copy.close || _t("收起原始回复")) : `${copy.toggle || _t("查看原始回复")} · ${modeLabel}`;
  return h("div", { class: `rt-row assistant rt-digest is-${d.phase}${d.open ? " is-open" : ""}`, "data-ev-seq": String(d.seq), "data-digest-turn": String(d.turnNo), "data-digest-round": String(turnLabel), "data-digest-phase": d.phase },
    h("section", { class: "rt-turn-card rt-digest-card", "aria-label": _t("第 {turnLabel} 轮回复摘要{v2}", { turnLabel, v2: pending ? `（${copy.state || _t("工作中")}）` : "" }), "aria-busy": d.phase === "ready" ? "false" : d.phase === "failed" ? "false" : "true" },
      head, rows, ask,
      // 轮末统计（缓存 / 上下文 / 门禁）在操作区下面；「查看原始回复」固定是卡片最后一行
      d.end ? h("footer", { class: "rt-digest-foot" }, rtEnforcementEnd(d.end, sid, null, null, { inCard: true })) : null,
      h("button", {
        type: "button", class: "rt-tc-toggle rt-digest-toggle", "aria-expanded": String(!!d.open),
        onclick: (ev) => rtDigestToggle(sid, d.turnNo, ev.currentTarget)
      }, h("span", {}, toggleText), h("span", { class: "rt-tc-caret", "aria-hidden": "true" }, "›"))));
}
// 核对推荐操作、轮末统计时保留已经在读的摘要和展开按钮。操作版本变了要同步换监听器。
function rtPatchReadyDigest(old, next) {
  if (!old.rtDigestBody || old.rtDigestBody !== next.rtDigestBody) return false;
  const toggle = old.querySelector(".rt-digest-toggle");
  const patch = (selector, anchor) => {
    const before = old.querySelector(selector), after = next.querySelector(selector);
    if (!after) before?.remove();
    else if (before) before.replaceWith(after);
    else anchor.before(after);
  };
  if (old.rtDigestEnd !== next.rtDigestEnd) patch(".rt-digest-foot", toggle);
  if (old.rtDigestActions !== next.rtDigestActions) patch(".rt-tc-ask", old.querySelector(".rt-digest-foot") || toggle);
  old.dataset.evSeq = next.dataset.evSeq;
  old.rtDigestEnd = next.rtDigestEnd;
  old.rtDigestActions = next.rtDigestActions;
  old.rtBlockSig = next.rtBlockSig;
  return true;
}

/** 展开 / 收起一轮的原始回复：卡片在屏幕上的位置不动，焦点留在按钮上。 */
function rtDigestToggle(sid, turnNo, btn) {
  const id = `${sid}:${turnNo}`;
  const open = ui.rt.digestOpen ||= {};
  open[id] = !open[id];
  const box = btn?.closest?.(".rt-transcript") || document.querySelector(".rt-transcript");
  if (!box || typeof rtRerenderTranscript !== "function") return;
  const before = btn?.isConnected ? btn.getBoundingClientRect().top : null;
  ui.rt.atBottom = false;
  rtRerenderTranscript(box);
  const next = box.querySelector(`[data-digest-turn="${CSS.escape(String(turnNo))}"] .rt-digest-toggle`);
  if (!next) return;
  if (before !== null) box.scrollTop += next.getBoundingClientRect().top - before;
  next.focus({ preventScroll: true });
}
/** 摘要卡展开后，末尾结束时间行最右侧的「收起」按钮（方案 B：向上箭头 + 浅主色胶囊）：点按收起该轮原始回复。 */
function rtDigestCollapseButton(sid, turnNo) {
  if (turnNo === undefined || turnNo === null) return null;
  const turnLabel = typeof rtDisplayTurnNo === "function" ? rtDisplayTurnNo(turnNo) : turnNo;
  const icon = rtSvg("svg", { class: "rt-digest-collapse-ico", viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
    rtSvg("path", { d: "M4 10 8 6l4 4" }));
  return h("button", {
    type: "button",
    class: "rt-digest-collapse",
    "data-digest-collapse": String(turnNo),
    "aria-label": _t("收起第 {turnLabel} 轮原始回复", { turnLabel }),
    onclick: (ev) => rtDigestToggle(sid, turnNo, ev.currentTarget)
  }, icon, h("span", {}, _t("收起")));
}

/** 文本里的 ``` 代码块按代码显示，其余按纯文本（不解释 HTML / Markdown）。
 *  从待办发起会话的首条消息：引用块收成和输入框一致的待办 chip，原文仍保留用于复制。 */
function rtText(text, sid = rtId()) {
  const source = String(text || "");
  const pageParsed = typeof rtPageQuote === "function" ? rtPageQuote(source) : { page: null, rest: source };
  const parsed = typeof rtNoteQuotes === "function" ? rtNoteQuotes(pageParsed.rest) : { quotes: [], rest: pageParsed.rest };
  // 会话绑定的待办（从待办发起时写入）：消息里的引用 chip 用它跳转到对应记录
  const noteId = parsed.quotes.length && sid === rtId() ? ui.rt?.view?.session?.noteRef?.noteId : null;
  const chips = [
    ...parsed.quotes.map((note) => rtMessageNoteChip(note, noteId)),
    ...(pageParsed.page && typeof rtMessagePageChip === "function" ? [rtMessagePageChip(pageParsed.page)] : [])
  ];
  const parts = (chips.length ? parsed.rest : source).split(/```/);
  return [
    chips.length ? h("div", { class: "rt-message-note-chips", "aria-label": _t("引用的待办、记忆与页面") }, chips) : null,
    ...parts.map((p, i) => i % 2 ? h("div", {}, h("pre", { class: "rt-code" }, h("code", {}, p.replace(/^[a-zA-Z0-9_+-]*\n/, ""))), typeof fileCodeReferences === "function" ? fileCodeReferences(p,{sessionId:sid}) : null) : p ? h("div", { class: "rt-text" }, rtMessageSessionTextParts(p,{sessionId:sid})) : null)
  ];
}

/* ------------------------------ 加入记忆（用户消息的手动入口） ------------------------------ */

// 消息里有「记住 / 记得 / 记一下 / 牢记 / 别忘 / 以后」才给入口；非 ASCII 一律写成 \u 转义
const RT_REMEMBER_CUE = /\u8bb0\u4f4f|\u8bb0\u5f97|\u8bb0\u4e00\u4e0b|\u7262\u8bb0|\u522b\u5fd8|\u4ee5\u540e/;
const rtRememberKeys = new Map();   // 会话 id → {keys:Set, loaded:bool}：服务端记着哪些消息已手动加入
function rtRememberLabel(b, state) {
  const text = { idle: _t("\u52a0\u5165\u8bb0\u5fc6"), busy: _t("\u52a0\u5165\u4e2d\u2026"), done: _t("\u5df2\u52a0\u5165\u8bb0\u5fc6"), queued: _t("\u5df2\u63d0\u4ea4"), fail: _t("\u52a0\u5165\u5931\u8d25") }[state];
  b.replaceChildren(...(state === "done" || state === "queued" ? piMark("check", text) : [text]));
  b.disabled = state === "busy" || state === "done" || state === "queued";
  b.classList.toggle("copied", state === "done" || state === "queued"); b.classList.toggle("copy-failed", state === "fail");
}
/** 会话里已手动加入的消息只在第一次需要时读一次；读到后就地把对应按钮改成「已加入」。 */
function rtRememberLoad(sid) {
  let rec = rtRememberKeys.get(sid);
  if (rec) return rec;
  rec = { keys: new Set(), loaded: false }; rtRememberKeys.set(sid, rec);
  api(`/api/memory/public/pipeline/remember?sessionId=${encodeURIComponent(sid)}`).then((r) => {
    rec.loaded = true; for (const k of r.keys || []) rec.keys.add(k);
    for (const b of document.querySelectorAll(".rt-remember[data-remember-key]")) if (b.dataset.rememberSid === sid && rec.keys.has(b.dataset.rememberKey) && !b.disabled) rtRememberLabel(b, "done");
  }).catch(() => { rtRememberKeys.delete(sid); });
  return rec;
}
/** 用户消息下方的「加入记忆」：点了就把这条消息交给记忆流水线立刻提炼；这一轮结束后不再自动提炼。 */
function rtRememberButton(sid, e) {
  if (!e.key || e.partial || !RT_REMEMBER_CUE.test(String(e.text || ""))) return null;
  const rec = rtRememberLoad(sid);
  const b = h("button", { type: "button", class: "rt-copy-btn rt-copy rt-remember", title: _t("\u628a\u8fd9\u6761\u6d88\u606f\u52a0\u5165\u5e73\u53f0\u8bb0\u5fc6\uff08\u52a0\u5165\u540e\u672c\u8f6e\u7ed3\u675f\u4e0d\u518d\u81ea\u52a8\u63d0\u70bc\uff09"), "data-remember-key": e.key, "data-remember-sid": sid,
    onclick: async () => {
      rtRememberLabel(b, "busy");
      try {
        const r = await api("/api/memory/public/pipeline/remember", { method: "POST", body: JSON.stringify({ sessionId: sid, key: e.key }) });
        if (!r.error) rec.keys.add(e.key);
        rtRememberLabel(b, r.error ? "fail" : r.queued ? "queued" : "done");
        if (typeof announce === "function") announce(r.error ? _t("\u52a0\u5165\u8bb0\u5fc6\u5931\u8d25") : _t("\u5df2\u52a0\u5165\u8bb0\u5fc6"));
      } catch { rtRememberLabel(b, "fail"); setTimeout(() => { if (b.isConnected) rtRememberLabel(b, "idle"); }, 2500); }
    } });
  rtRememberLabel(b, rec.keys.has(e.key) ? "done" : "idle");
  return b;
}

// 旧版本只有固定键和文本，继续兼容已有会话记录。
function rtBackgroundTask(e) {
  if (e.kind !== "notice") return null;
  if (e.backgroundTask) return e.backgroundTask;
  if (!String(e.key).startsWith("claude:task:")) return null;
  const status = /^后台任务开始/.test(e.text || "") ? "running" : /^后台任务完成/.test(e.text || "") ? "completed" : /^后台任务失败/.test(e.text || "") ? "failed" : "stopped";
  return { id: e.key, status, ...(status === "running" ? { startedAt: e.occurredAt } : { endedAt: e.occurredAt }) };
}
function rtBackgroundDuration(start, end = Date.now()) {
  const seconds = Math.max(0, Math.floor((end - Date.parse(start)) / 1000));
  if (!Number.isFinite(seconds)) return "";
  const minutes = Math.floor(seconds / 60);
  return _t("{v1}{v2}秒", { v1: minutes ? _t("{minutes}分", { minutes }) : "", v2: seconds % 60 });
}
function rtBackgroundRow(e, sid) {
  const rows = e.backgroundGroups || [e];
  const tasks = rows.map(rtBackgroundTask);
  const session = sid === rtId() ? ui.rt.view?.session : null;
  const turn = session?.turns?.find(t => t.turnNo === e.turnNo);
  const ended = e.backgroundEnd || (turn && !["running", "queued", "waiting-input"].includes(turn.status) ? turn : null);
  const running = ended ? 0 : tasks.filter(t => t.status === "running").length;
  const failed = tasks.filter(t => t.status === "failed").length;
  const stopped = tasks.some(t => t.status === "stopped") || ended && ended.status !== "completed";
  const label = running ? _t("{running} 个后台任务进行中", { running }) : failed ? _t("{failed} 个后台任务失败", { failed }) : stopped ? _t("后台任务已停止") : _t("后台任务已完成");
  const starts = tasks.map(t => t.startedAt).filter(at => Number.isFinite(Date.parse(at)));
  const start = starts.sort()[0];
  const end = Math.max(...tasks.map(t => Date.parse(t.endedAt)).filter(Number.isFinite), Date.parse(ended?.occurredAt || ended?.endedAt) || 0);
  const duration = start ? h("span", { class: "rt-background-duration", ...(running ? { "data-rt-background-start": start } : {}) }, `${running ? _t("已运行") : _t("耗时")} ${rtBackgroundDuration(start, running ? Date.now() : end || Date.parse(start))}`) : null;
  const fold = rtLazyFold({ class: "rt-background-fold" },
    h("summary", {}, rtRobotIcon(running > 0), h("span", { class: "rt-background-label" }, label), duration, h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
    () => h("div", { class: "rt-background-details" }, rows.map((row, i) => h("div", {},
      h("div", {}, tasks[i].description || row.text || tasks[i].id),
      h("span", { class: "muted" }, ({ running: ended ? _t("已结束") : _t("进行中"), completed: _t("已完成"), failed: _t("失败"), stopped: _t("已停止") }[tasks[i].status] || tasks[i].status)),
      tasks[i].startedAt ? h("span", { class: "muted", ...(tasks[i].status === "running" && !ended ? { "data-rt-background-start": tasks[i].startedAt } : {}) }, `${tasks[i].status === "running" && !ended ? _t("已运行") : _t("耗时")} ${rtBackgroundDuration(tasks[i].startedAt, Date.parse(tasks[i].endedAt || ended?.occurredAt || ended?.endedAt) || Date.now())}`) : null,
      tasks[i].description && row.text ? h("div", {}, row.text) : null))), null, `${sid}:${e.key}:background`);
  const canStop = running && session?.sourceMode === "platform-managed" && ui.rt.access?.control && ui.rt.statusConfirmed !== false && !ui.rt.view?.readOnly && ["running", "waiting-input", "stopping"].includes(session.status);
  return h("section", { class: "rt-row rt-system-message rt-background", "data-ev-key": e.key, "data-ev-seq": String(e.seq), "aria-label": _t("后台任务") }, fold,
    canStop ? h("button", { type: "button", class: "rt-background-stop", title: _t("停止本轮及后台任务"), disabled: !!ui.rt.busy || session.status === "stopping", onclick: () => rtInterruptSession(sid) }, ui.rt.busy === "stop" || session.status === "stopping" ? _t("停止中…") : _t("终止")) : null);
}

/** 接续失败时平台会另外记录原因，在部署摘要里直接说明，避免埋在工作过程里。 */
function rtDeployFollowState(e) {
  const id = rtDeploymentNotice(e)?.requestId;
  if (!id) return "";
  if (rtLatestDeployEvent()?.key === e.key && ui.rt.events?.some(x => x.key === "platform:notice:deploy-paused-" + id)) return _t("未能自动接续，可点「继续处理」。");
  const turn = ui.rt.view?.session?.turns?.at(-1);
  if (turn?.origin?.producer === "harness.deploy-follow-up" && turn.origin.causedBy === "deploy:" + id &&
      ["queued", "running", "waiting-input"].includes(turn.status)) return _t("正在接续部署后任务");
  return "";
}
/** 部署段第一行：用户手动点了部署（新起的一段，和上一轮隔开）；相对时间每分钟随计时器刷新，悬停看具体时刻。 */
function rtDeployStartRow(e, start) {
  const ms = Date.parse(e.occurredAt || "");
  return h("section", { class: "rt-row rt-system-message rt-system-compact rt-deploy-start", "data-ev-key": e.key, "data-ev-seq": String(e.seq), "aria-label": _t("用户触发部署") },
    h("span", { class: "rt-system-head" },
      rtHarnessIcon("platform"),
      h("span", { class: "rt-system-result" }, _t("用户触发部署")),
      start.sha ? h("span", { class: "rt-system-commit" }, `· ${start.sha}`) : null,
      Number.isFinite(ms) ? h("time", { class: "rt-system-elapsed", datetime: e.occurredAt, "data-rt-ago": e.occurredAt, title: new Date(ms).toLocaleString(_tlang(), { timeZone: _tzone(), hour12: false }) }, rtAgo(e.occurredAt)) : null));
}
/**
 * 人提交的问询回复 / 审批决定单独成行：小机器人 + 「标题 · 结果」，时间在行尾；有回答内容时点开看（只有摘要，secret 题只写已提交）。
 * 文本形如「标题：已回答：题目：答案；…」，第一段是标题，第二段是结果，其余是回答内容。
 */
function rtHumanApprovalRow(e, attrs, time) {
  const parts = String(e.text || "").split("：");
  const title = parts[0] || _t("审批"), result = parts[1] || "", detail = parts.slice(2).join("：").trim();
  const open = !!detail && !!(ui.rt.humanOpen || {})[e.key];
  const head = [rtRobotIcon(false), h("span", { class: "rt-human-title" }, result ? `${title} · ${result}` : title), time];
  if (!detail) return h("div", { ...attrs, class: "rt-row note rt-human-triggered" }, h("div", { class: "rt-human-head" }, ...head));
  const row = h("div", { ...attrs, class: `rt-row note rt-human-triggered${open ? " is-open" : ""}` });
  const btn = h("button", { type: "button", class: "rt-human-head", "aria-expanded": String(open), onclick: () => {
    const next = !row.classList.contains("is-open");
    row.classList.toggle("is-open", next);
    btn.setAttribute("aria-expanded", String(next));
    (ui.rt.humanOpen ||= {})[e.key] = next;
  } }, ...head, h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"));
  row.append(btn, h("div", { class: "rt-human-detail" }, detail));
  return row;
}
/** 部署段第二行：预发检测（类型检查 + 测试）用时，取流程存档的检测开始 → 检测完成；读不到存档就不显示。 */
function rtDeployCheckRow(commit) {
  const time = h("span", { class: "rt-system-elapsed", title: _t("部署检测：预发环境里的类型检查与测试，不含排队等待") });
  const row = h("section", { class: "rt-row rt-system-message rt-system-compact rt-deploy-check", hidden: true, "aria-label": _t("部署检测") },
    h("span", { class: "rt-system-head" }, rtHarnessIcon("dev"), h("span", { class: "rt-system-result ok" }, _t("部署检测通过")), time));
  if (commit && typeof rtDeployRun === "function") rtDeployRun(commit).then((run) => {
    const ms = Date.parse(run?.staging?.stagedAt || "") - Date.parse(run?.staging?.startedAt || "");
    if (!Number.isFinite(ms) || ms < 0) return;
    time.textContent = _t("耗时{v1}", { v1: rtDeployDuration(ms) });
    row.hidden = false;
  });
  return row;
}
/** 轮中只露出 Heji 与功能说明；原始问题和指令仍保留在展开区。 */
function rtCheckActivation(e, notice) {
  const producer = notice.producer || e.origin?.producer || "";
  if (!e.enforcement && !rtEnforcementFeedback(e) && !/^harness\.enforcement\./.test(producer) && !RT_GATE_NOTICE.test(e.key || "")) return null;
  const source = `${producer} ${e.key || ""}`;
  const text = e.text || "";
  const fixing = !!e.remediation || rtEnforcementFeedback(e) || !!e.enforcementGroups?.some(rtEnforcementFeedback);
  if (/deliverable/.test(source) || /检查项：回复里给用户的文件路径和链接/.test(text)) return fixing ? _t("正在自动补齐交付文件") : _t("交付链接检查已启用");
  if (/browser-provenance/.test(source)) return /未通过/.test(text) ? _t("截图来源校验未通过") : _t("截图来源校验已完成");
  if (/design|ui-report/.test(source)) return fixing ? _t("正在自动补齐界面检查") : _t("界面检查已启用");
  return fixing ? _t("正在自动补齐检查项") : _t("记忆约束检查已启用");
}

/** Deployment results expose only their outcome and version; details stay folded. */
function rtSystemNotice(e, notice, { sid, time, flags, deployment, inline }) {
  const activation = !deployment && !e.checkArchived ? rtCheckActivation(e, notice) : null;
  const compact = deployment ? rtDeploymentCompact(notice) : { summary: notice.summary };
  const summary = () => h("span", { class: "rt-system-summary", title: compact.summary }, compact.summary);
  // inline：混合消息里的平台段，放在用户行内、气泡上方，不单独占一行事件（定位键留给外层用户行）
  const where = inline ? { class: "rt-system-message rt-system-compact rt-system-inline" } : { "data-ev-key": e.key, "data-ev-seq": String(e.seq), class: `rt-row rt-system-message rt-system-compact${deployment ? " rt-deployment-notice" : ""}` };
  return h("section", { ...where, "aria-label": deployment ? _t("自动部署通知") : notice.harness ? _t("平台自动消息：{title}", { title: notice.title }) : _t("强约束检查反馈") },
    rtLazyFold({ class: "rt-system-details" }, h("summary", { "aria-label": _t("{v1}，展开或收起详情", { v1: activation || notice.title }) },
      h("span", { class: "rt-system-head" },
        rtHarnessIcon(activation ? "platform" : deployment ? "dev" : notice.harness ? rtHarnessKind(notice.producer) : "security"),
        h("span", { class: `rt-system-result ${activation ? "" : notice.tone}` }, activation || notice.title),
        // 部署成功的结果行也带总耗时（流程存档里读一次），和状态行、结果弹窗同一口径
        deployment && notice.tone === "ok" && compact.commit ? rtDeployNoticeTotal(compact.commit) : null,
        compact.commit ? h("span", { class: "rt-system-commit" }, `· ${compact.commit}`) : null,
        deployment && e.deployMerged ? h("span", { class: "rt-system-commit", title: _t("这几个部署请求排队时被合成一次上线") }, _t("· 含 {count} 个请求", { count: e.deployMerged.count })) : null,
        h("span", { class: "rt-system-caret", "aria-hidden": "true" }, "›")),
      deployment || activation ? null : summary()),
      () => h("div", {},
        h("div", { class: "rt-system-actions" }, time,
          rtCopyButton(e.enforcement ? notice.detail : e.text || "", _t("复制"), { announce: _t("已复制消息") }),
          deployment ? rtDeployResultClickable(h("span", {}, _t("查看部署过程")), notice, { sid, time: e.occurredAt }) : null),
        deployment && e.deployMerged ? h("p", { class: "small rt-system-merged" }, _t("这次一起上线了 {count} 个部署请求{v2}，所以只显示一条结果。", { count: e.deployMerged.count, v2: e.deployMerged.shas.length ? _t("（提交 {v1}）", { v1: e.deployMerged.shas.join(_t("、")) }) : "" })) : null,
        deployment ? rtText(notice.summary, sid) : null,
        notice.detail ? rtText(notice.detail, sid) : null,
        notice.log ? h("div", { class: "rt-system-log" }, h("span", {}, _t("部署日志")), rtText(notice.log, sid)) : null,
        deployment && typeof rtDeployNoticeGateSection === "function" ? rtDeployNoticeGateSection(e, sid) : null,
        flags), null, `${sid}:${e.key}:${deployment ? "deployment" : inline ? "platform-part" : notice.harness ? "harness" : "enforcement"}`));
}

/** 创建安全内联 SVG 元素（避免 innerHTML，遵循全局 DOM 构建约定）。 */
function rtSvg(tag, attrs, ...children) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c) el.append(c);
  }
  return el;
}

/** 小机器人：agent 与工具的执行记录、思考中。live 时用 AI 光谱彩色流动并轻微跳动（只在进行中，尊重减少动态效果）。 */
function rtRobotIcon(live = false) {
  return h("span", live ? { class: "rt-robot is-live", role: "img", "aria-label": _t("进行中") } : { class: "rt-robot", "aria-hidden": "true" });
}
/** 平台消息按来源用三个 harness 图标（与设置页设计 / 安全 / 研发 harness 同一图形）。 */
const RT_HARNESS_GLYPHS = {
  design: () => [rtSvg("rect", { x: "4", y: "4", width: "6", height: "6", rx: "2" }), rtSvg("rect", { x: "14", y: "4", width: "6", height: "6", rx: "2" }), rtSvg("rect", { x: "4", y: "14", width: "6", height: "6", rx: "2" }), rtSvg("path", { d: "M14 17h6m-3-3v6" })],
  security: () => [rtSvg("path", { d: "M12 3.4 19 6.2v5.4c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6.2l7-2.8z" }), rtSvg("path", { d: "M9.2 12.1 11.1 14l3.8-4" })],
  dev: () => [rtSvg("circle", { cx: "6.5", cy: "5.8", r: "2.2" }), rtSvg("circle", { cx: "6.5", cy: "18.2", r: "2.2" }), rtSvg("circle", { cx: "17.5", cy: "8.6", r: "2.2" }), rtSvg("path", { d: "M6.5 8v8M17.5 10.8c0 3.6-4.4 4.6-8.8 5.6" })],
  // 记忆：线条大脑（左右两半 + 中间褶皱），和其他几枚同粗细
  memory: () => [rtSvg("path", { d: "M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" }), rtSvg("path", { d: "M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" }), rtSvg("path", { d: "M12 5v13M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" })],
  // 平台本身（上下文注入等）：合己 logo 的「H」——两根竖笔 + 斜向连笔，线条画法与上面几枚一致
  platform: () => [rtSvg("path", { d: "M7 4.5v15M17 4.5v15" }), rtSvg("path", { d: "M7 15c0-4 10-2 10-6" })]
};
const RT_HARNESS_LABEL = { design: _t("设计 harness"), security: _t("安全 harness"), dev: _t("研发 harness"), memory: _t("记忆 harness"), platform: _t("合己平台") };
// 平台图标的线条用合己 logo 同系的品牌渐变（颜色在样式表里按深浅色调淡），一眼能认出是平台、又不抢正文
let rtHarnessGradientSeq = 0;
function rtHarnessIcon(kind) {
  const k = RT_HARNESS_GLYPHS[kind] ? kind : "dev";
  const id = `rt-harness-grad-${++rtHarnessGradientSeq}`;
  return h("span", { class: "rt-harness-ico", "data-harness": k, title: RT_HARNESS_LABEL[k], "aria-hidden": "true" },
    rtSvg("svg", { viewBox: "0 0 24 24", fill: "none", stroke: `url(#${id})`, "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false" },
      rtSvg("defs", {}, rtSvg("linearGradient", { id, x1: "0", y1: "0", x2: "24", y2: "24", gradientUnits: "userSpaceOnUse" },
        rtSvg("stop", { offset: "0", class: "rt-harness-stop-a" }), rtSvg("stop", { offset: "1", class: "rt-harness-stop-b" }))),
      RT_HARNESS_GLYPHS[k]()));
}
/**
 * 平台写进时间线的检查 / 核对提示（门禁消息、界面改动授权的告知与核对）：统一成平台消息卡——harness 图标 + 标题，
 * 下一行摘要，展开看原文与时间。原文形如「标题（补充）：内容」，括号里的补充挪到摘要末尾。
 */
// 平台经 system-notices 接口写入的提示键带「platform:notice:」前缀（如部署授权核对），同样收成平台消息卡
const RT_PLATFORM_NOTE = /^(?:platform:notice:)?(?:design-grant-audit:|design-grant-deploy-|platform-design-grant:)/;
function rtIsCodexSelectionNotice(e) {
  return e?.kind === "notice" && e.source === "platform" && e.origin?.verified && e.origin.producer === "harness.codex-selection" && !!e.text;
}
function rtPlatformNoteCard(e) {
  if (rtIsCodexSelectionNotice(e)) {
    // 决策来源和组合各占一行，窄屏也能直接读到推理强度。原文留给展开和复制。
    const [title, summary] = e.text.split(/，|, /, 2);
    return { title, summary, detail: e.text, tone: "", harness: true, producer: e.origin.producer };
  }
  const stall = rtStallNoteCard(e);
  if (stall) return stall;
  if (e?.kind !== "notice" || !(RT_GATE_NOTICE.test(e.key || "") || RT_PLATFORM_NOTE.test(e.key || ""))) return null;
  const text = String(e.text || "").trim();
  const first = text.split("\n")[0];
  const cut = first.indexOf("：");
  // 没有「标题：内容」结构的旧提示：标题按来源取固定名称，整句进摘要
  if (!(cut > 0 && cut <= 40)) {
    const label = Object.entries(RT_PLATFORM_NOTE_LABEL).find(([k]) => String(e.key || "").replace(/^platform:notice:/, "").startsWith(k))?.[1] || _t("平台消息");
    return { title: label, tone: rtPlatformNoteTone(first), summary: first, detail: text, harness: true, producer: e.key };
  }
  let head = first.slice(0, cut);
  let rest = first.slice(cut + 1).trim();
  const paren = /（([^（）]{1,24})）$/.exec(head);
  if (paren) { head = head.slice(0, paren.index); rest = [rest, paren[1]].filter(Boolean).join(" · "); }
  return { title: head || _t("平台消息"), tone: rtPlatformNoteTone(first), summary: rest || head, detail: text, harness: true, producer: e.key };
}
/**
 * 工具运行太久的提醒（stall:<工具>:<档位>）与自动中止（stall:<工具>:abort）：收成一行简述——
 * 「运行较久 / 已自动中止」+「运行命令 · 已运行 2 分钟」，命令原文和处理建议进详情。
 */
function rtStallNoteCard(e) {
  if (e?.kind !== "notice" || !String(e.key || "").startsWith("stall:")) return null;
  const text = String(e.text || "").trim();
  const abort = /^已自动中止：(\S+) (连续(?:运行 [\d.]+ 分钟没有结束| [\d.]+ 分钟没有新输出))/.exec(text);
  if (abort) return { title: _t("已自动中止"), tone: "bad", summary: `${rtToolAction(abort[1])} · ${abort[2]}`, detail: text, harness: true, producer: e.key };
  const m = /^(\S+) (已运行 [\d.]+ 分钟|已 [\d.]+ 分钟没有新输出|已超出命令里写明的等待时间 [\d.]+ 分钟仍未结束)/.exec(text);
  return { title: _t("运行较久"), tone: "warn", summary: m ? `${rtToolAction(m[1])} · ${m[2]}` : text.split("\n")[0], detail: text, harness: true, producer: e.key };
}
/** 同一个工具到了几档时长各发一条提醒：只留最新的一条（自动中止单独保留）。 */
function rtStallSuperseded(events) {
  const latest = new Map();
  const tool = (key) => { const m = /^stall:(.+):(\d+)$/.exec(key || ""); return m ? m[1] : null; };
  for (const e of events || []) { const t = e?.kind === "notice" ? tool(e.key) : null; if (t) latest.set(t, e.key); }
  const hidden = new Set();
  for (const e of events || []) { const t = e?.kind === "notice" ? tool(e.key) : null; if (t && latest.get(t) !== e.key) hidden.add(e.key); }
  return hidden;
}
const RT_PLATFORM_NOTE_LABEL = {
  "design-drift": _t("设计规范检查"), "design-polish": _t("界面检查"), "design-review": _t("视觉评审"), "design-mwg": _t("网页写法检查"),
  "design-candidate": _t("原型质量验收"), "design-unregistered": _t("应用未登记"), "design-baseline-unavailable": _t("视觉基准"),
  "ui-report-enforce": _t("界面报告检查"), "boundary-write": _t("越界写入检查"), "browser-provenance": _t("截图来源校验"),
  "design-grant-audit": _t("界面改动授权核对"), "design-grant-deploy": _t("部署授权核对"), "platform-design-grant": _t("界面改动授权")
};
function rtPlatformNoteTone(text) {
  return /缺授权|绑错|失效|没通过|未通过|违规|失败|发现 \d+ 类问题/.test(text) ? "warn" : /通过|已告知/.test(text) ? "ok" : "";
}
/** 平台消息来源 → harness：界面 / 设计归设计，强约束 / 交付 / 越界写入归安全，部署、验证、接续等流程归研发。 */
function rtHarnessKind(source) {
  const s = String(source || "");
  if (s === "harness.codex-selection") return "platform";
  if (/design|ui-report|inspection/.test(s)) return "design";
  if (/enforcement|deliverable|boundary-write|privacy|provenance/.test(s)) return "security";
  return "dev";
}

function rtTurnIconShield(mark) {
  const inner = mark === "ok"
    ? rtSvg("path", { d: "M6.8 10.6 9.1 13l4.2-4.6", "stroke-linecap": "round" })
    : mark === "bad"
      ? rtSvg("path", { d: "M10 6.8v4.6M10 14.3h.01", "stroke-linecap": "round" })
      : rtSvg("path", { d: "M7 10.8h6", "stroke-linecap": "round" });
  return rtSvg("svg", { viewBox: "0 0 20 22", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linejoin": "round", "aria-hidden": "true" },
    rtSvg("path", { d: "M10 1.8 18 5.2v5.8c0 5-3.4 7.7-8 9.2-4.6-1.5-8-4.2-8-9.2V5.2z" }), inner);
}

/** 本轮用时：小秒表（代替「用时」两个字） */
function rtTurnIconTimer() {
  return rtSvg("svg", { viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", "stroke-width": "1.65", "stroke-linejoin": "round", "stroke-linecap": "round", "aria-hidden": "true" },
    rtSvg("circle", { cx: "10", cy: "11", r: "6.2" }), rtSvg("path", { d: "M10 11V7.8M8 2.8h4M15 5.6l1.1-1.1" }));
}
function rtTurnIconBolt() {
  return rtSvg("svg", { viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", "stroke-width": "1.65", "stroke-linejoin": "round", "stroke-linecap": "round", "aria-hidden": "true" },
    rtSvg("path", { d: "M11.2 2.5 4.8 11h4.6l-.6 6.5 6.4-8.5h-4.6z" }));
}

function rtTurnIconInfo() {
  return rtSvg("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
    rtSvg("circle", { cx: "8", cy: "8", r: "6.2" }),
    rtSvg("path", { d: "M8 7.3v3.6M8 5.1h.01" }));
}

/** 缓存检测口径说明（点 tips 入口展开）：术语 → 含义，与 cache-monitor.ts 的统计口径保持一致 */
const RT_CACHE_TIPS = [
  [_t("本轮首调"), _t("你发出消息后，模型第一次调用的缓存命中比例（命中 ÷ 总输入）。最能反映上一轮留下的缓存还在不在，不会被后面多步工具调用的平均值掩盖。")],
  [_t("本轮整轮"), _t("本轮所有模型调用累计的命中与总输入，用来看整体成本。每一步工具调用都会重读上下文，所以总量通常是首调的数倍。")],
  [_t("续聊间隔"), _t("距上一轮结束过了多久。热窗内缓存应该还活着：Claude 50 分钟，其余 runtime 5 分钟；超出热窗是自然冷缓存，不判故障。")],
  [_t("基线"), _t("首调命中率的达标线：Claude / Codex / Pi ≥85%，Antigravity ≥80%。低于 30% 且多算 ≥3 万 tokens 为严重掉底，单次即告警；轻度偏低需连续 2 次。")],
  [_t("前缀指纹"), _t("系统提示 + MCP 参数的哈希，缓存要命中前缀必须逐字一致。未变化＝前缀稳定；同版本内漂移＝有字段在飘；跨版本变化＝发版有意改动，重建一次属正常。")],
  [_t("计入条件"), _t("第 ≥2 轮、上轮上下文 ≥3 万 tokens、同模型未压缩、距上轮结束在热窗内。不满足时只标注原因，不判好坏。")]
];

function rtCacheTipsToggle(panelId) {
  const btn = h("button", {
    type: "button", class: "rt-cert-tips-btn", "aria-expanded": "false", "aria-controls": panelId, "aria-label": _t("缓存统计口径说明"), title: _t("口径说明"),
    onclick: (ev) => {
      const b = ev.currentTarget;
      const panel = b.closest(".rt-cert-sec")?.querySelector(".rt-cert-tips");
      if (!panel) return;
      const open = panel.hidden;
      panel.hidden = !open;
      b.setAttribute("aria-expanded", String(open));
      b.classList.toggle("is-on", open);
    }
  }, rtTurnIconInfo(), h("span", {}, _t("口径")));
  return btn;
}

function rtTurnIconRing(pct) {
  const r = 5.4, c = 2 * Math.PI * r, clamped = Math.min(1, Math.max(0.04, Number.isFinite(pct) ? pct : 0.14));
  const off = c * (1 - clamped);
  return rtSvg("svg", { viewBox: "0 0 16 16", "aria-hidden": "true" },
    rtSvg("circle", { class: "rt-cert-ring-bg", cx: "8", cy: "8", r: String(r) }),
    rtSvg("circle", { class: "rt-cert-ring-fg", cx: "8", cy: "8", r: String(r), "stroke-dasharray": c.toFixed(1), "stroke-dashoffset": off.toFixed(1) }));
}

function rtTurnIconCaret() {
  return rtSvg("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
    rtSvg("path", { d: "M6 3.5 10.5 8 6 12.5" }));
}

function rtTurnIconPrivacy() {
  return rtSvg("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
    rtSvg("rect", { x: "3.2", y: "7.2", width: "9.6", height: "6.6", rx: "1.8" }),
    rtSvg("path", { d: "M5.4 7.2V5.3a2.6 2.6 0 0 1 5.2 0v1.9" }),
    rtSvg("circle", { cx: "8", cy: "10.5", r: "0.9", fill: "currentColor", stroke: "none" }));
}

const RT_PRIVACY_CHANNEL = {
  user_prompt: _t("用户输入"),
  memory_injection: _t("记忆注入"),
  system_prompt: _t("系统提示"),
  tool_output: _t("工具输出"),
  model_input: _t("模型输入")
};

const RT_PRIVACY_PROFILE = {
  strict: _t("严格"),
  balanced: _t("平衡"),
  code: _t("开发"),
  off: _t("关闭")
};

function rtFmtTokensShort(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v < 1000) return String(v);
  if (v < 100_000) return `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(v / 1000)}k`;
}

function rtFmtTokensCn(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v < 1000) return String(v);
  if (v < 10_000) return `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  // 英文用 K / M（「万」是中文计数单位）
  if (_tlang() !== "zh-CN") return new Intl.NumberFormat(_tlang(), { notation: "compact", maximumFractionDigits: 1 }).format(v);
  if (v >= 1_000_000) return _t("{v1} 万", { v1: (v / 10_000).toFixed(0) });
  return _t("{v1} 万", { v1: (v / 10_000).toFixed(1).replace(/\.0$/, "") });
}

function rtTurnCacheStatusTag(cs) {
  if (!cs) return "";
  if (cs.tone === "ok") return _t("达标");
  if (cs.tone === "warn") return _t("偏低");
  if (cs.tone === "bad") return _t("异常");
  return ({ "first-turn": _t("首轮"), "idle-beyond-warm-window": _t("已冷"), "context-compacted": _t("压缩"), "expected-version-prefix-change": _t("重建"), "short-context": _t("短上下文") })[cs.skipReason] || _t("参考");
}

function rtTurnCacheRateText(cs) {
  if (!cs) return "";
  if (typeof cs.primaryRate === "number" && Number.isFinite(cs.primaryRate)) {
    return `${(Math.max(0, cs.primaryRate) * 100).toFixed(1)}%`;
  }
  return cs.badgeLabel || "";
}

/** 用时：38秒 / 4分12秒 / 1小时5分 */
function rtFmtTurnDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return _t("{sec}秒", { sec });
  const min = Math.floor(sec / 60);
  if (min < 60) return _t("{min}分{v2}", { min, v2: sec % 60 ? _t("{v1}秒", { v1: sec % 60 }) : "" });
  return _t("{v1}小时{v2}", { v1: Math.floor(min / 60), v2: min % 60 ? _t("{v1}分", { v1: min % 60 }) : "" });
}

// 后台门禁登记 running 后服务重启就不会再回写：超过这个时长仍是 running 的按「没有跑完」显示，不一直转圈
const RT_GATE_STALE_MS = 30 * 60 * 1000;
/** 回合门禁结果（服务端 turn-gates.ts）汇总成结束卡第二行的「开发 / 设计 / 记忆」计数。没有门禁数据返回 null。 */
function rtTurnGates(e) {
  const recorded = Array.isArray(e.gates) ? e.gates : [];
  const extra = [];
  const groupsOfRules = e.enforcementGroups || [];
  if (groupsOfRules.length && !recorded.some(g => g.id === "memory")) {
    const counts = rtEnforcementCounts(groupsOfRules);
    extra.push({ id: "memory", group: "memory", label: _t("记忆约束"), state: counts.failed ? "failed" : counts.passed ? "passed" : "skipped", ...counts });
  }
  if (!groupsOfRules.length && !recorded.some(g => ["memory", "deliverables"].includes(g.id)) && (e.gateNotices || []).some(rtEnforcementFeedback)) {
    extra.push({ id: "memory", group: "memory", label: _t("检查补齐"), state: "skipped", passed: 0, failed: 0, summary: _t("没有最终检查结果") });
  }
  const shots = (e.gateNotices || []).filter(n => /^browser-provenance:/.test(n.key || ""));
  if (shots.length) {
    const failed = shots.some(n => /未通过/.test(n.text || ""));
    extra.push({ id: "browser-provenance", group: "memory", label: _t("截图来源可信"), state: failed ? "failed" : "passed", passed: failed ? 0 : 1, failed: failed ? 1 : 0 });
  }
  if (!recorded.length && !extra.length) return null;
  const now = Date.now();
  const list = [...recorded, ...extra].map(g => {
    if (!["memory", "deliverables"].includes(g.id)) return g;
    return { ...g, group: "memory", ...(g.id === "memory" && groupsOfRules.length ? { skipped: rtEnforcementCounts(groupsOfRules).skipped } : {}) };
  }).map((g) => g.state === "running" && now - Date.parse(g.at || "") > RT_GATE_STALE_MS ? { ...g, state: "skipped", summary: _t("没有跑完") } : g);
  const groups = [["dev", _t("开发")], ["design", _t("设计")], ["memory", _t("记忆")]].map(([key, label]) => {
    const items = list.filter((g) => g.group === key);
    const sum = (f) => items.reduce((n, g) => n + f(g), 0);
    const passed = sum((g) => g.passed || 0), failed = sum((g) => g.failed || 0);
    const skipped = sum(g => g.skipped ?? (g.state === "skipped" ? 1 : 0));
    const advisory = items.filter((g) => g.state === "advisory").length, running = items.filter((g) => g.state === "running").length;
    const tone = failed ? "bad" : advisory ? "warn" : running ? "neutral" : passed ? "ok" : "neutral";
    return { key, label, items, passed, failed, skipped, advisory, running, tone };
  }).filter((g) => g.items.length);
  const running = groups.some((g) => g.running);
  const checking = e.status === "completed" && (running || (recorded.length > 0 && !e.gatesSettledAt));
  const latest = list.reduce((t, g) => (g.at && g.at > t ? g.at : t), "");
  return {
    list, groups, running, checking,
    failed: groups.reduce((n, g) => n + g.failed, 0),
    advisory: groups.reduce((n, g) => n + g.advisory, 0),
    settledAt: checking ? null : e.gatesSettledAt || latest || e.occurredAt || null
  };
}

/** 第一行：轮次基本信息（状态 · 第几轮 · 结束时间 · 用时）；门禁没跑完时显示「平台检查中」，不给结束时间。 */
function rtTurnEndMeta(e, time, gates = null, sid = rtId(), opts = {}) {
  const checking = !!gates?.checking;
  // 并进最后一条回复时：正常完成不再写「本轮完成」（回复在、时间在，就是完成了）；检查中、中断、失败照写
  const quietDone = opts.lead && !checking && e.status === "completed";
  const parts = quietDone ? [] : [h("span", { class: `rt-cert-label${checking ? " is-checking" : ""}` }, checking ? _t("平台检查中") : e.text || RT_TURN[e.status] || _t("本轮结束"))];
  // 第几轮写在这一轮开头的分隔线上，结束行不再重复
  if (!checking && time) parts.push(time);
  const endAt = gates?.settledAt || e.occurredAt;
  const took = !checking && e.turnStartedAt && endAt ? rtFmtTurnDuration(Date.parse(endAt) - Date.parse(e.turnStartedAt)) : "";
  if (took) parts.push(h("span", { class: "rt-cert-took", title: gates ? _t("本轮用时：从开始到平台门禁全部跑完") : _t("本轮用时"), "aria-label": _t("用时 {took}", { took }) }, h("span", { class: "rt-cert-took-ico", "aria-hidden": "true" }, rtTurnIconTimer()), took));
  const cost = e.costNotice ? rtTurnCost(e, sid) : null;
  if (cost) parts.push(cost.button);
  // 各项之间只留间距，不再用「·」分隔（圆点占地方又没有信息）
  return h("div", { class: "rt-cert-meta" }, opts.lead || null, parts, opts.trail || null, cost?.note);
}
/** 消息下的「复制 · 时间」小字；轮次还没结束但费用已到时，金额跟在后面（点开看口径）。 */
function rtMessageMeta(e, sid, copyBtn, time, meta, pendingCost, trail = null) {
  const cost = pendingCost ? rtTurnCost({ key: e.key, costNotice: pendingCost }, sid) : null;
  return h("div", { class: `rt-row-meta${cost ? " has-cost" : ""}${trail ? " has-digest-collapse" : ""}` }, copyBtn, time, cost ? [h("span", { "aria-hidden": "true" }, "·"), cost.button, cost.note] : null, meta, trail);
}
/** 轮末分隔线上的字：第N轮结束（按对话轮次显示号；旧记录没有轮次就写「本轮结束」）。 */
function rtTurnEndLabel(e) {
  return e.turnNo !== undefined ? _t("第 {v1} 轮结束", { v1: rtDisplayTurnNo(e.turnNo) }) : _t("本轮结束");
}
/** 本轮结束是否带统计（门禁 / 强约束 / 缓存 / 上下文 / 脱敏）：带的话第二行是可展开的统计区。 */
function rtTurnHasCert(ev) {
  return !!(ev.enforcementGroups?.length || ev.gateNotices?.length || ev.gates?.length || ev.cacheStats || ev.contextStats || (ev.privacyStats && (ev.privacyStats.protectedCount > 0 || ev.privacyStats.bypassed)));
}
/**
 * 本轮最后一条回复下面的「轮末信息」：第一行 复制 · 第几轮 · 结束时间 · 用时 · 费用；第二行是统计区（点开看明细）。
 * 原来单独一行的「本轮完成」与消息下的「复制 · 时间 · 第几轮」说的是同一件事，合成这一处。
 */
function rtTurnFoot(te, sid, lead, trail = null) {
  const time = te.occurredAt ? h("time", { class: "rt-time", datetime: te.occurredAt, title: rtTime(te.occurredAt) }, new Date(te.occurredAt).toLocaleTimeString(_tlang(), { hour12: false, hour: "2-digit", minute: "2-digit" })) : null;
  if (rtTurnHasCert(te)) return rtEnforcementEnd(te, sid, time, null, { lead, trail });
  const label = rtTurnEndLabel(te);
  return h("section", { class: `rt-turn-foot rt-certified-end ${te.status || ""}`, "aria-label": _t("本轮结束") }, rtTurnEndMeta(te, time, null, sid, { lead, trail }),
    h("div", { class: "rt-turn-end-line", role: "separator", "aria-label": label }, h("span", {}, label)));
}
/** 本轮费用：结束行只放金额，点开在下面一行看 runtime 原话（口径说明）。展开状态按会话 + 轮次记住。 */
function rtTurnCost(e, sid) {
  const amount = rtCostAmount(e.costNotice.text);
  if (!amount) return null;
  const foldKey = `${sid}:${e.key}:cost`;
  const open = !!(ui.rt.folds || {})[foldKey];
  const note = h("span", { class: "rt-cert-cost-note", hidden: !open }, e.costNotice.text);
  const button = h("button", {
    type: "button", class: "rt-cert-cost", "aria-expanded": open ? "true" : "false", title: _t("本轮费用（点开看口径）"),
    onclick: (ev) => {
      const next = note.hidden;
      note.hidden = !next;
      (ui.rt.folds ||= {})[foldKey] = next;
      ev.currentTarget.setAttribute("aria-expanded", next ? "true" : "false");
    }
  }, amount);
  return { button, note };
}

/** 第二行的一组门禁计数：研发 / 设计 / 记忆 harness 图标 + 检查项数（和缓存、上下文一样都是图标打头）；后台还在跑的显示转圈。 */
function rtTurnGateBadge(g) {
  const done = g.passed + g.failed + g.advisory + g.skipped;
  const title = _t("{label}门禁：{v2}", { label: g.label, v2: g.items.map((x) => `${x.label}${RT_GATE_STATE[x.state] ? ` ${RT_GATE_STATE[x.state]}` : ""}`).join(_t("、")) });
  return h("span", { class: `rt-cert-ind rt-cert-gate ${g.tone}`, "data-jump": "gates", "data-gate-group": g.key, title, "aria-label": title },
    // 不写勾叉：harness 图标按结果着色（全过绿、有提醒黄、没通过红、检查中 / 只有跳过灰），后面只写检查了几项
    h("span", { class: "rt-cert-gate-name", "aria-hidden": "true" }, rtHarnessIcon(RT_GATE_GROUP_HARNESS[g.key] || "dev")),
    done || !g.running ? h("span", { class: "rt-cert-gate-n" }, done ? String(done) : "—") : null,
    g.running ? h("span", { class: "rt-cert-gate-spin", role: "img", "aria-label": _t("检查中") }) : null);
}
// 门禁组 → 对应 harness 图标；记忆组（强约束 / 交付物 / 截图来源检查）用大脑图标，和研发、设计一眼区分
const RT_GATE_GROUP_HARNESS = { dev: "dev", design: "design", memory: "memory" };
const RT_GATE_STATE = { passed: _t("通过"), failed: _t("没通过"), advisory: _t("有提醒"), running: _t("检查中"), skipped: _t("没能运行") };
const RT_GATE_MARK = { passed: ["ok", "check"], failed: ["bad", "cross"], advisory: ["warn", "!"], running: ["skip", "…"], skipped: ["skip", "−"] };

// 组内排序：没通过 → 有提醒 → 检查中 → 没能运行 → 通过，要处理的排最前
const RT_GATE_ORDER = { failed: 0, advisory: 1, running: 2, skipped: 3, passed: 4 };
/** Harness 段标题只给一个结论：没通过 X 项 ＞ X 项提醒 ＞ 检查中 ＞ N 项全部通过（跳过的单独说）。 */
function rtTurnGateVerdict(gates) {
  const sum = (k) => gates.groups.reduce((n, g) => n + g[k], 0);
  const passed = sum("passed"), skipped = sum("skipped");
  if (gates.failed) return ["bad", _t("没通过 {failed} 项", { failed: gates.failed })];
  if (gates.advisory) return ["warn", _t("{advisory} 项提醒", { advisory: gates.advisory })];
  if (gates.checking) return ["neutral", _t("检查中")];
  if (skipped) return ["neutral", _t("通过 {passed} 项 · 跳过 {skipped} 项", { passed, skipped })];
  return ["ok", _t("{passed} 项全部通过", { passed })];
}
/**
 * 展开后的 Harness 段：标题一个结论；按开发 / 设计 / 记忆分组，组标题右侧「通过数/总数」（和横线上的数字同口径）；
 * 通过的项只占一行（多条子项的条数放右侧），没通过 / 提醒 / 跳过 / 检查中的项排在组内最前、下一行写原因。下面附本轮门禁的原始时间线消息。
 */
function rtTurnGateSection(e, gates, sid) {
  const [tone, verdict] = rtTurnGateVerdict(gates);
  const notices = [...(e.enforcementGroups || []), ...(e.gateNotices || [])];
  return h("div", { class: "rt-cert-sec", "data-sec": "gates" },
    h("div", { class: "rt-cert-sec-head" },
      h("span", { class: `rt-cert-ind ${tone}`, "aria-hidden": "true" }, rtTurnIconShield(tone === "bad" ? "bad" : tone === "ok" ? "ok" : "skip")),
      h("span", {}, "Harness"),
      h("span", { class: `rt-cert-sec-tag rt-cert-gate-verdict ${tone}` }, verdict)),
    gates.groups.map((g) => {
      const total = g.passed + g.failed + g.advisory + g.skipped;
      const items = [...g.items].sort((a, b) => (RT_GATE_ORDER[a.state] ?? 3) - (RT_GATE_ORDER[b.state] ?? 3));
      return h("div", { class: "rt-cert-gate-group", "data-gate-sec": g.key },
        h("div", { class: "rt-cert-gate-title" },
          h("span", {}, g.label),
          total ? h("span", { class: "rt-cert-gate-ratio", "aria-label": _t("通过 {passed} 项，共 {total} 项", { passed: g.passed, total }) },
            h("span", { class: g.failed ? "bad" : "" }, String(g.passed)), `/${total}`) : null),
        h("div", { class: "rt-cert-rules" }, items.map((x) => {
          const [mark, glyph] = RT_GATE_MARK[x.state] || RT_GATE_MARK.skipped;
          const n = (x.passed || 0) + (x.failed || 0);
          // 通过 / 没通过不再写字（对勾 / 叉号和颜色已经说了），没通过的原因打头；提醒 / 检查中 / 没能运行照写状态。只有原因、补救次数或摘要才给第二行
          const sub = x.state === "failed"
            ? [x.summary || "", n > 1 ? _t("没通过 {failed} 条", { failed: x.failed }) : "", x.attempts ? _t("自动打回 {attempts} 次", { attempts: x.attempts }) : ""].filter(Boolean).join(" · ") || RT_GATE_STATE.failed
            : [x.state === "passed" ? "" : RT_GATE_STATE[x.state], x.attempts ? _t("自动打回 {attempts} 次", { attempts: x.attempts }) : "", x.summary || ""].filter(Boolean).join(" · ");
          return h("div", { class: "rt-cert-rule", "data-gate": x.id, "data-state": x.state },
            h("span", { class: `rt-cert-rule-mark ${mark}`, "aria-hidden": "true" }, rtGlyph(glyph)),
            h("div", { class: "rt-cert-rule-body" },
              h("span", {}, x.label),
              sub ? h("span", { class: `rt-cert-rule-sub${x.state === "failed" ? " bad" : x.state === "advisory" ? " warn" : ""}` }, sub) : null),
            n > 1 ? h("span", { class: "rt-cert-rule-n" }, _t("{n} 条", { n })) : null);
        })));
    }),
    notices.length ? h("details", { class: "rt-cert-gate-log" },
      h("summary", {}, _t("平台检查记录 {length} 条", { length: notices.length }), h("span", { class: "rt-cert-gate-log-caret", "aria-hidden": "true" }, rtTurnIconCaret())),
      h("div", { class: "rt-cert-gate-log-body" }, notices.map((n) => {
        const row = rtEventRow({ ...n, checkArchived: true }, sid);
        // 已收进结束卡：去掉行定位属性，避免增量更新把它当成独立的一行
        if (row) { row.removeAttribute("data-ev-key"); row.removeAttribute("data-ev-seq"); }
        return rtEnforcementFeedback(n) ? h("div", {}, h("div", { class: "rt-cert-feedback-title" }, _t("自动补救指令：")), row) : row;
      }))) : null);
}

function rtEnforcementEnd(e, sid, time, flags, opts = {}) {
  const gates = rtTurnGates(e);
  const endAt = gates?.settledAt || e.occurredAt;
  if (endAt) time = h("time", { class: "rt-time", datetime: endAt, title: gates ? _t("平台门禁全部跑完的时间（北京时间 UTC+8）") : _t("北京时间（UTC+8）") }, new Date(endAt).toLocaleTimeString(_tlang(), { timeZone: _tzone(), hour12: false, hour: "2-digit", minute: "2-digit" }));
  const hasEnforce = !!e.enforcementGroups?.length;
  const cs = e.cacheStats || null;
  const ctx = e.contextStats && e.contextStats.totalTokens > 0 ? e.contextStats : null;
  const priv = e.privacyStats && (e.privacyStats.protectedCount > 0 || e.privacyStats.bypassed) ? e.privacyStats : null;
  const privBypassed = !!priv?.bypassed;
  const privGuard = !priv && e.privacyGuard && e.privacyGuard.active ? e.privacyGuard : null;
  let state = "neutral";
  let enforceMark = "skip";
  let enforceTone = "neutral";
  let enforceBadge = null;
  let notice = null;
  let total = 0;
  if (hasEnforce) {
    notice = rtEnforcementNotice({ ...e.enforcementGroups[0], enforcementGroups: e.enforcementGroups });
    const { passed, failed, skipped } = notice.counts;
    total = passed + failed + skipped;
    enforceTone = failed ? "bad" : skipped || !total ? "neutral" : "ok";
    enforceMark = failed ? "bad" : skipped || !total ? "skip" : "ok";
    state = enforceTone;
    enforceBadge = h("span", {
      class: `rt-cert-ind rt-cert-badge ${enforceTone}`,
      "data-jump": "enforce",
      title: _t("强约束检测：{summary}", { summary: notice.summary })
    },
    h("span", { class: "rt-cert-icon", "data-mark": enforceMark, "aria-hidden": "true" }, rtTurnIconShield(enforceMark)),
    h("span", { class: "rt-cert-count" }, total));
  } else if (cs) {
    state = cs.tone === "bad" ? "bad" : cs.tone === "warn" ? "warn" : cs.tone === "ok" ? "ok" : "neutral";
  } else if (ctx) {
    state = ctx.tone || "neutral";
  } else if (priv) {
    state = privBypassed ? "bad" : priv.unrestoredPlaceholders > 0 ? "warn" : "ok";
  }
  if (privBypassed) state = "bad";
  if (gates) state = gates.failed || privBypassed ? "bad" : gates.advisory ? "warn" : !hasEnforce && state === "bad" ? "bad" : gates.checking || gates.groups.some(g => g.skipped) ? "neutral" : "ok";
  // 强约束和交付物归记忆 Harness，第二行不再单放盾牌
  if (gates) enforceBadge = null;
  const gateBadges = gates ? gates.groups.map(rtTurnGateBadge) : [];

  const cacheRateText = rtTurnCacheRateText(cs);
  const cacheTag = rtTurnCacheStatusTag(cs);
  const cacheBadge = cs
    ? h("span", {
      class: `rt-cert-ind rt-cert-cache ${cs.tone || "neutral"}`,
      "data-jump": "cache",
      title: _t("缓存检测：{cacheRateText}{v2} · {summary}", { cacheRateText, v2: cacheTag ? `（${cacheTag}）` : "", summary: cs.summary })
    },
    h("span", { class: "rt-cert-ind-ico", "aria-hidden": "true" }, rtTurnIconBolt()),
    h("span", { class: "rt-cert-cache-val" }, cacheRateText))
    : null;

  const ctxPct = ctx?.usageRatio !== undefined ? Math.round(ctx.usageRatio * 100) : null;
  const ctxSummaryText = ctx
    ? (ctx.windowTokens
      ? `${rtFmtTokensCn(ctx.totalTokens)} / ${rtFmtTokensCn(ctx.windowTokens)}（${ctxPct}%${ctx.tone === "bad" ? _t(" · 临近满窗") : ctx.tone === "warn" ? _t(" · 接近上限") : ""}）`
      : `${rtFmtTokensCn(ctx.totalTokens)} tokens`)
    : "";
  const ctxDeltaText = ctx && typeof ctx.deltaTokens === "number" && Number.isFinite(ctx.deltaTokens) && ctx.deltaTokens !== 0
    ? _t(" · 本轮 {v1}{v2}", { v1: ctx.deltaTokens > 0 ? "+" : "-", v2: rtFmtTokensCn(Math.abs(ctx.deltaTokens)) })
    : "";
  const ctxBadge = ctx
    ? h("span", {
      class: `rt-cert-ind rt-cert-ctx ${ctx.tone || "neutral"}`,
      "data-jump": "ctx",
      title: _t("上下文占比：{ctxSummaryText}{ctxDeltaText}", { ctxSummaryText, ctxDeltaText })
    },
    h("span", { class: "rt-cert-ind-ico", "aria-hidden": "true" }, rtTurnIconRing(ctx.usageRatio ?? 0.14)),
    h("span", { class: "rt-cert-ctx-short" }, rtFmtTokensShort(ctx.totalTokens)))
    : null;

  const privTone = privBypassed ? "bad" : priv ? (priv.unrestoredPlaceholders > 0 ? "warn" : "ok") : "neutral";
  const privScopeText = (priv?.scope || privGuard?.scope) === "full-proxy" ? _t("全链路代理") : _t("输入与回复");
  const privProxyReq = typeof priv?.proxyRequests === "number" ? priv.proxyRequests : typeof privGuard?.proxyRequests === "number" ? privGuard.proxyRequests : null;
  const privScopeDetail = (priv?.scope || privGuard?.scope) === "full-proxy" && privProxyReq !== null
    ? _t("{privScopeText} · {privProxyReq} 次请求", { privScopeText, privProxyReq })
    : privScopeText;
  const privBadge = priv
    ? h("span", {
      class: `rt-cert-ind rt-cert-privacy ${privTone}`,
      "data-jump": "privacy",
      "data-rt-privacy-badge": privBypassed ? "bypassed" : "protected",
      title: privBypassed
        ? _t("隐私脱敏告警：{v1}", { v1: priv.bypassReason || _t("本轮模型请求未经过本机隐私代理") })
        : _t("隐私脱敏：本轮已脱敏保护 {protectedCount} 项（{privScopeDetail}{v3}{v4}）", { protectedCount: priv.protectedCount, privScopeDetail, v3: priv.restoredCount > 0 ? _t(" · 已无感还原 {restoredCount} 处", { restoredCount: priv.restoredCount }) : "", v4: priv.unrestoredPlaceholders > 0 ? _t(" · {unrestoredPlaceholders} 处未还原", { unrestoredPlaceholders: priv.unrestoredPlaceholders }) : "" })
    },
    h("span", { class: "rt-cert-ind-ico", "aria-hidden": "true" }, rtTurnIconPrivacy()),
    privBypassed
      ? h("span", { class: "rt-cert-priv-alert" }, _t("代理未生效"))
      : [
          h("span", { class: "rt-cert-priv-text" }, _t("已脱敏")),
          h("span", { class: "rt-cert-count" }, String(priv.protectedCount)),
          h("span", { class: "rt-cert-priv-text" }, _t("项"))
        ])
    : null;

  const ariaParts = [
    rtTurnEndLabel(e),
    gates ? _t("平台门禁{v1}：{v2}", { v1: gates.checking ? _t("检查中") : "", v2: gates.groups.map((g) => _t("{label}通过 {passed} 项{v3}{v4}{v5}{v6}", { label: g.label, passed: g.passed, v3: g.failed ? _t("、没通过 {failed} 项", { failed: g.failed }) : "", v4: g.skipped ? _t("、跳过 {skipped} 项", { skipped: g.skipped }) : "", v5: g.advisory ? _t("、提醒 {advisory} 项", { advisory: g.advisory }) : "", v6: g.running ? _t("、还在检查") : "" })).join("；") }) : null,
    !gates && hasEnforce ? _t("强约束检测，共 {total} 项，{summary}", { total, summary: notice.summary }) : null,
    cs ? _t("缓存检测 {cacheRateText}（{cacheTag}），{summary}", { cacheRateText, cacheTag, summary: cs.summary }) : null,
    ctx ? _t("上下文占用 {ctxSummaryText}", { ctxSummaryText }) : null,
    priv ? (privBypassed ? _t("隐私脱敏代理未生效") : _t("隐私脱敏已保护 {protectedCount} 项（{privScopeDetail}）", { protectedCount: priv.protectedCount, privScopeDetail })) : null
  ].filter(Boolean);

  let pendingJump = null;
  const summary = h("summary", {
    class: `rt-cert-summary ${state}`,
    "aria-label": _t("{v1}，展开或收起明细", { v1: ariaParts.join("；") }),
    title: ariaParts.join(" · "),
    onclick: (ev) => {
      const target = ev.target instanceof Element ? ev.target.closest("[data-jump]") : null;
      pendingJump = target ? target.getAttribute("data-jump") : null;
    }
  },
  // 轮末是一条横线分隔，中间两行：第一行「第N轮结束」，第二行「缓存命中 上下文圆环 ｜ harness 统计 ⌄」，
  // 两侧横线对齐在两行中间。上下文占用常显；脱敏平时收进展开区，只有出问题（代理没生效或有未还原）才跟在后面提醒
  h("span", { class: "rt-cert-trigger" },
    // 摘要卡里已经写着「第 N 轮 · 摘要」，不再重复「第 N 轮结束」
    opts.inCard ? null : h("span", { class: "rt-cert-round" }, rtTurnEndLabel(e)),
    h("span", { class: "rt-cert-stats" },
      ...(() => {
        const stats = [cacheBadge, ctxBadge, privTone === "bad" || privTone === "warn" ? privBadge : null].filter(Boolean);
        const harness = [enforceBadge, ...gateBadges].filter(Boolean);
        return [...stats, stats.length && harness.length ? h("span", { class: "rt-cert-sep", "aria-hidden": "true" }) : null, ...harness];
      })(),
      h("span", { class: "rt-cert-caret", "aria-hidden": "true" }, rtTurnIconCaret()))));

  const renderDetails = () => {
    const sections = [];
    if (gates) sections.push(rtTurnGateSection(e, gates, sid));
    if (cs) {
      const detailText = cs.detail || cs.summary || "";
      const tipsId = `rt-cache-tips-${String(e.key).replace(/[^\w-]/g, "_")}`;
      const rows = detailText.split("\n").filter(Boolean).map((line) => {
        const idx = line.indexOf("：");
        if (idx > 0 && idx <= 8) {
          // 旧消息持久化的明细仍是「跨回合首调」，展示时统一成「本轮首调」
          const k = line.slice(0, idx) === "跨回合首调" ? _t("本轮首调") : line.slice(0, idx);
          const v = line.slice(idx + 1);
          const vCls = (k === "本轮首调" && (cs.tone === "bad" || cs.tone === "warn"))
            ? cs.tone
            : (k === "前缀指纹" && /漂移|变更/.test(v) ? "bad" : "");
          return h("div", { class: "rt-cert-cache-row" },
            h("span", { class: "rt-cert-cache-k" }, k),
            h("span", { class: `rt-cert-cache-v${vCls ? ` ${vCls}` : ""}` }, v));
        }
        return h("p", { class: "rt-cert-cache-line" }, line);
      });
      sections.push(h("div", { class: "rt-cert-sec", "data-sec": "cache" },
        h("div", { class: "rt-cert-sec-head" },
          h("span", { class: `rt-cert-ind ${cs.tone || "neutral"}`, "aria-hidden": "true" }, rtTurnIconBolt()),
          h("span", {}, _t("缓存检测")),
          h("span", { class: `rt-cert-sec-tag ${cs.tone || "neutral"}` }, cacheTag),
          rtCacheTipsToggle(tipsId),
          rtCopyButton(detailText, _t("复制"), { announce: _t("已复制缓存明细") })),
        h("div", { class: "rt-cert-cache-list" }, rows),
        h("dl", { class: "rt-cert-tips", id: tipsId, hidden: true },
          RT_CACHE_TIPS.map(([k, v]) => h("div", { class: "rt-cert-tips-row" }, h("dt", {}, k), h("dd", {}, v))))));
    }
    if (ctx && (!opts.recoveryDetails || ctx.windowTokens || ctx.parts?.length || ctx.toolBreakdown?.length || ctx.deltaTokens)) {
      const parts = Array.isArray(ctx.parts) ? ctx.parts.filter((p) => p && p.percent > 0) : [];
      const toolParts = Array.isArray(ctx.toolBreakdown) ? ctx.toolBreakdown.filter((p) => p && p.tokens > 0) : [];
      sections.push(h("div", { class: "rt-cert-sec", "data-sec": "ctx" },
        h("div", { class: "rt-cert-sec-head" },
          h("span", { class: `rt-cert-ind ${ctx.tone || "neutral"}`, "aria-hidden": "true" }, rtTurnIconRing(ctx.usageRatio ?? 0.14)),
          h("span", {}, _t("上下文占比")),
          h("span", { class: "rt-cert-sec-right" }, `${ctxSummaryText}${ctxDeltaText}`)),
        parts.length ? h("div", { class: "rt-cert-ctx-bar", "aria-hidden": "true" },
          parts.map((p) => {
            const seg = h("span", { class: `rt-cert-ctx-seg is-${p.key}` });
            // style-src 'self' 会拦内联 style 属性，改用 CSSOM 设占比宽度
            seg.style.flexGrow = String(p.percent);
            seg.style.flexBasis = "0%";
            return seg;
          })) : null,
        parts.length ? h("div", { class: "rt-cert-ctx-grid" },
          parts.map((p) => h("div", { class: "rt-cert-ctx-row" },
            h("i", { class: `rt-cert-ctx-dot is-${p.key}`, "aria-hidden": "true" }),
            h("span", { class: "rt-cert-ctx-name" }, p.label),
            h("span", { class: "rt-cert-ctx-val" }, `${p.percent}% · ${rtFmtTokensCn(p.tokens)}`)))) : null,
        toolParts.length ? h("div", { class: "rt-cert-ctx-tools" },
          h("div", { class: "rt-cert-ctx-tools-title" }, _t("工具输出构成（占上下文）")),
          toolParts.map((p) => h("div", { class: "rt-cert-ctx-row" },
            h("span", { class: "rt-cert-ctx-name" }, _t("{label} · {calls} 次", { label: p.label, calls: p.calls })),
            h("span", { class: "rt-cert-ctx-val" }, `${p.percent > 0 ? `${p.percent}%` : "<1%"} · ${rtFmtTokensCn(p.tokens)}`)))) : null,
        h("p", { class: "rt-cert-ctx-note" }, _t("总量来自 runtime 实测，各段占比按本会话事件字符权重估算"))));
    }
    if (priv) {
      const cats = Array.isArray(priv.byCategory) ? priv.byCategory : [];
      const items = Array.isArray(priv.items) ? priv.items : [];
      const restoreTag = privBypassed
        ? _t("代理未生效 · 未经本机脱敏代理")
        : priv.unrestoredPlaceholders > 0
          ? _t("已保护 {protectedCount} 项 · {unrestoredPlaceholders} 处未还原", { protectedCount: priv.protectedCount, unrestoredPlaceholders: priv.unrestoredPlaceholders })
          : priv.restoredCount > 0
            ? _t("已保护 {protectedCount} 项 · 已无感还原 {restoredCount} 处", { protectedCount: priv.protectedCount, restoredCount: priv.restoredCount })
            : _t("已保护 {protectedCount} 项 · 出站静默脱敏", { protectedCount: priv.protectedCount });
      const engineLabel = priv.engine === "node-l1+presidio" ? _t("Node 规则词库 + Presidio") : _t("纯 Node 规则 + 词库");
      sections.push(h("div", { class: "rt-cert-sec", "data-sec": "privacy" },
        h("div", { class: "rt-cert-sec-head" },
          h("span", { class: `rt-cert-ind ${privTone}`, "aria-hidden": "true" }, rtTurnIconPrivacy()),
          h("span", {}, _t("隐私脱敏")),
          h("span", { class: `rt-cert-sec-tag ${privTone}` }, restoreTag),
          h("span", { class: "rt-cert-sec-right" }, privScopeDetail)),
        privBypassed
          ? h("p", { class: "rt-cert-priv-warn" }, priv.bypassReason || _t("本轮模型请求未经过本机隐私脱敏代理，请到「设置 → 基础 → 安全 harness」检查独立 runtime 状态。"))
          : null,
        cats.length ? h("div", { class: "rt-cert-priv-cats" },
          cats.map((c) => h("span", { class: "rt-cert-priv-cat" }, `${c.label} · ${c.count}`))) : null,
        items.length ? h("div", { class: "rt-cert-priv-list" },
          items.map((item) => {
            const channels = Array.isArray(item.channels)
              ? item.channels.map((ch) => RT_PRIVACY_CHANNEL[ch] || ch).join(_t("、"))
              : "";
            return h("div", { class: "rt-cert-priv-row" },
              h("span", { class: "rt-cert-priv-preview" }, item.preview || "***"),
              h("span", { class: "rt-cert-priv-arrow", "aria-hidden": "true" }, "→"),
              h("code", { class: "rt-cert-priv-token" }, item.placeholder),
              h("span", { class: "rt-cert-priv-meta" }, [item.label || null, channels || null, item.count > 1 ? `×${item.count}` : null].filter(Boolean).join(" · ")));
          })) : null,
        !privBypassed
          ? h("p", { class: "rt-cert-ctx-note" }, _t("{engineLabel} · 档位 {v2} · 明细仅显示安全掩码，完整原值留在本机加密 Vault", { engineLabel, v2: RT_PRIVACY_PROFILE[priv.profile] || priv.profile }))
          : null));
    } else if (privGuard) {
      sections.push(h("div", { class: "rt-cert-sec", "data-sec": "privacy" },
        h("div", { class: "rt-cert-sec-head" },
          h("span", { class: "rt-cert-ind neutral", "aria-hidden": "true" }, rtTurnIconPrivacy()),
          h("span", {}, _t("隐私脱敏")),
          h("span", { class: "rt-cert-sec-tag" }, _t("已护航 · 本轮未检出敏感信息")),
          h("span", { class: "rt-cert-sec-right" }, privScopeDetail)),
        h("p", { class: "rt-cert-ctx-note" }, _t("档位 {v1} · 出站请求已扫描，命中敏感信息时会在回合底部自动标出「已脱敏 N 项」", { v1: RT_PRIVACY_PROFILE[privGuard.profile] || privGuard.profile }))));
    }
    return opts.recoveryDetails && !sections.length ? null : h("div", { class: "rt-cert-panel" }, sections);
  };
  if (opts.recoveryDetails) return renderDetails();
  const fold = rtLazyFold({ class: "rt-cert-details" }, summary, renderDetails, null, `${sid}:${e.key}:certification`);

  fold.addEventListener("toggle", () => {
    if (!fold.open || !pendingJump) return;
    const sec = fold.querySelector(`[data-sec="${pendingJump}"]`);
    pendingJump = null;
    if (!sec) return;
    sec.classList.remove("is-flash");
    void sec.offsetWidth;
    sec.classList.add("is-flash");
    setTimeout(() => sec.classList.remove("is-flash"), 650);
  });

  const regionLabel = gates ? _t("本轮结束与平台门禁") : hasEnforce ? _t("本轮结束与强约束校验") : cs ? _t("本轮结束与缓存命中") : ctx ? _t("本轮结束与上下文统计") : _t("本轮结束与隐私脱敏");
  // 摘要卡底部：只放统计行（点开看明细），第一行的状态 / 时间 / 费用不进卡
  if (opts.inCard) return h("section", { class: `rt-dg-cert rt-certified-end ${e.status || ""}${gates?.checking ? " is-checking" : ""}`, "aria-label": regionLabel }, fold);
  // 并进最后一条回复（opts.lead 是复制按钮）时不再是独立的一行，定位键留给外层消息行
  const where = opts.lead ? { class: `rt-turn-foot rt-certified-end ${e.status || ""}${gates?.checking ? " is-checking" : ""}` } : { class: `rt-row rt-certified-end ${e.status || ""}${gates?.checking ? " is-checking" : ""}`, "data-ev-key": e.key, "data-ev-seq": String(e.seq) };
  return h("section", { ...where, "aria-label": regionLabel },
    rtTurnEndMeta(e, time, gates, sid, { lead: opts.lead, trail: opts.trail }),
    fold, flags);
}

/* ------------------------------ 上下文压缩卡 ------------------------------ */

/** 触发方式：Pi 只给三种 reason，其它一律不猜 */
const RT_COMPACTION_REASON = { manual: _t("手动压缩"), threshold: _t("达到水位自动压缩"), overflow: _t("超出窗口被迫压缩") };
/** 压缩设置的来源：用户 Pi 设置 / 平台为 DeepSeek 叠加的默认值 / Pi 默认值 */
const RT_COMPACTION_SOURCE = { settings: _t("Pi 设置"), "platform-default": _t("平台 DeepSeek 默认"), "pi-default": _t("Pi 默认") };

/** 触发原因的一句话说明；阈值口径写清是「窗口 − 预留」，没拿到窗口就不写死绝对值 */
function rtCompactionReasonText(c) {
  const reserve = Number(c.policy?.reserveTokens) || 0;
  const water = reserve > 0 ? _t("（模型窗口 − 预留 {v1} tokens）", { v1: rtFmtTokensCn(reserve) }) : _t("（模型窗口 − 预留 tokens）");
  if (c.reason === "threshold") return _t("上下文涨到自动压缩水位{water}", { water });
  if (c.reason === "overflow") return _t("单次请求超出模型窗口，Pi 强制压缩");
  if (c.reason === "manual") return _t("用户手动触发压缩");
  return _t("触发原因未记录");
}

/**
 * 上下文压缩卡：收起时一行给出触发方式与压缩前后 tokens，展开看策略、前后对比与摘要。
 * 摘要按用户要求再收一层，默认不铺满整屏。
 */
function rtCompactionRow(e, sid = rtId(), { time, meta, flags } = {}) {
  const c = e.compaction || {};
  const running = c.phase === "start";
  const aborted = !running && (!!c.aborted || !!c.error);
  const before = Math.max(0, Math.round(Number(c.tokensBefore) || 0));
  const after = Math.max(0, Math.round(Number(c.tokensAfter) || 0));
  const state = aborted ? "bad" : running ? "run" : "ok";
  const title = aborted ? _t("上下文压缩已中止") : running ? _t("正在压缩上下文") : _t("上下文已压缩");
  const dropPct = before > 0 && after > 0 ? Math.max(0, Math.round((1 - after / before) * 100)) : null;
  const reasonTag = RT_COMPACTION_REASON[c.reason] || "";
  const summaryText = String(c.summary || "");
  const attrs = { "data-ev-key": e.key, "data-ev-seq": String(e.seq), "data-cmp": c.reason || (running ? "running" : "done") };

  const bar = (label, tokens, pct, kind) => {
    const fill = h("span", { class: `rt-cmp-bar-fill ${kind}`, "aria-hidden": "true" });
    // style-src 'self' 会拦内联 style 属性，宽度用 CSSOM 写
    fill.style.width = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
    return h("div", { class: "rt-cmp-bar-row" },
      h("span", { class: "rt-cmp-bar-label" }, label),
      h("span", { class: "rt-cmp-bar-track" }, fill),
      h("span", { class: "rt-cmp-bar-val" }, tokens > 0 ? rtFmtTokensCn(tokens) : _t("未记录")));
  };
  const afterKnown = before > 0 && after > 0;
  const compare = h("div", { class: "rt-cmp-sec" },
    h("div", { class: "rt-cmp-sec-head" }, h("span", {}, _t("压缩前后"))),
    before > 0 || after > 0
      ? h("div", { class: "rt-cmp-bars" },
        before > 0 ? bar(_t("压缩前"), before, 100, "before") : null,
        afterKnown ? bar(_t("压缩后"), after, (after / before) * 100, "after") : null)
      : null,
    afterKnown
      ? h("p", { class: "rt-cmp-note" }, _t("本次省下 {v1} tokens（−{dropPct}%），压缩后的上下文由摘要与最近保留的原文组成", { v1: rtFmtTokensCn(before - after), dropPct }))
      : h("p", { class: "rt-cmp-note" }, running ? _t("压缩还没结束：压缩后大小等 Pi 报告") : before > 0 ? _t("压缩后大小 Pi 未记录（历史回放只落摘要与压缩前 tokens）") : _t("压缩前后 tokens 都未记录")));

  const p = c.policy;
  const kv = (k, v, extra) => h("div", { class: "rt-cmp-kv-row" },
    h("span", { class: "rt-cmp-kv-k" }, k),
    h("span", { class: "rt-cmp-kv-v" }, v),
    extra ? h("span", { class: "rt-cmp-kv-tag" }, extra) : null);
  const usage = c.summaryUsage || {};
  const usageTotal = Number(usage.total) || (Number(usage.input) || 0) + (Number(usage.output) || 0);
  const policy = h("div", { class: "rt-cmp-sec" },
    h("div", { class: "rt-cmp-sec-head" }, h("span", {}, _t("压缩策略"))),
    h("div", { class: "rt-cmp-kv" },
      kv(_t("触发"), rtCompactionReasonText(c)),
      p ? kv(_t("预留"), `${rtFmtTokensCn(p.reserveTokens)} tokens`, RT_COMPACTION_SOURCE[p.source] || "") : null,
      p ? kv(_t("近期保留"), _t("{v1} tokens 原文不摘要", { v1: rtFmtTokensCn(p.keepRecentTokens) }), RT_COMPACTION_SOURCE[p.source] || "") : null,
      p ? kv(_t("自动压缩"), p.enabled ? _t("已开启") : _t("已关闭")) : null,
      usageTotal > 0 ? kv(_t("摘要用量"), `${rtFmtTokensCn(usageTotal)} tokens`) : null,
      c.firstKeptEntryId ? kv(_t("保留起点"), c.firstKeptEntryId) : null),
    p ? h("p", { class: "rt-cmp-note" }, _t("触发水位 = 模型窗口 − 预留；窗口大小由模型决定，平台没拿到具体值时不写死")) : null,
    c.error ? h("p", { class: "rt-cmp-note bad" }, _t("压缩失败：{error}", { error: c.error })) : null,
    aborted && !c.error ? h("p", { class: "rt-cmp-note bad" }, _t("已中止：历史上下文没有被替换，模型仍看到压缩前的内容")) : null);

  const chars = Array.from(summaryText).length;
  const summaryFold = summaryText
    ? h("details", { class: "rt-cmp-summary" },
      h("summary", {},
        h("span", { class: "rt-cmp-summary-title" }, _t("摘要全文（压缩后模型看到的内容）")),
        h("span", { class: "rt-cmp-summary-meta" }, _t("{v1} 字", { v1: chars.toLocaleString(_tlang()) })),
        h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
      h("div", { class: "rt-cmp-summary-body" },
        h("div", { class: "rt-cmp-summary-actions" }, rtCopyButton(summaryText, _t("复制摘要"), { announce: _t("已复制压缩摘要") })),
        h("pre", { class: "rt-cmp-summary-text" }, summaryText)))
    : h("p", { class: "rt-cmp-note" }, running ? _t("压缩中：摘要还没生成") : aborted ? _t("已中止，没有生成新摘要") : _t("摘要未记录"));
  const what = h("div", { class: "rt-cmp-sec" },
    h("div", { class: "rt-cmp-sec-head" }, h("span", {}, _t("压缩了什么"))),
    summaryFold);

  return rtLazyFold({ ...attrs, class: "rt-row fold compaction" },
    h("summary", {},
      h("span", { class: `rt-cmp-dot ${state}`, "aria-hidden": "true" }, aborted ? "!" : running ? "" : piMark("check")),
      h("span", { class: "rt-fold-title" }, title),
      reasonTag ? h("span", { class: `rt-cmp-tag ${state}` }, reasonTag) : null,
      before > 0 ? h("span", { class: "rt-cmp-nums" }, `${rtFmtTokensCn(before)} → ${after > 0 ? rtFmtTokensCn(after) : "?"} tokens${dropPct !== null ? `（−${dropPct}%）` : ""}`) : null,
      h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"),
      time),
    () => h("div", { class: "rt-fold-body rt-cmp-body" }, compare, policy, what, meta ? h("div", { class: "rt-row-meta" }, meta) : null),
    running ? null : flags, `${sid}:${e.key}`);
}

/**
 * 部署前界面检查（L1）发现的阻断问题：默认一行（原提示），展开逐条列问题，每条可判「不用修」。
 * 判了就记成界面裁定先例（自愈 → 已裁定可接受，可撤销）：同一应用同一页同一类问题同一元素，以后的界面检查直接放行；
 * 原因选「规范该调整」对所有页面放行。数据是平台写的 designPolish（宿主检查结果的结构化摘要）。
 */
const RT_POLISH_REASONS = [["intentional", _t("有意为之")], ["minor", _t("影响太小")], ["rule-change", _t("规范该调整")], ["other", _t("其他")]];
const rtPolishNorm = (v) => String(v || "").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
/** 先例列表：每次打开页面读一次，判完 / 撤销后就地更新。 */
let rtPolishRulings = null, rtPolishRulingsLoading = null;
function rtLoadPolishRulings() {
  if (rtPolishRulings) return Promise.resolve(rtPolishRulings);
  return rtPolishRulingsLoading ||= api("/api/self-heal/polish-rulings")
    .then((r) => (rtPolishRulings = Array.isArray(r?.rulings) ? r.rulings : []))
    .catch(() => (rtPolishRulings = []))
    .finally(() => { rtPolishRulingsLoading = null; });
}
function rtPolishRulingOf(p) {
  const el = rtPolishNorm(p.element);
  return (rtPolishRulings || []).find((r) => r.principle === p.kind && rtPolishNorm(r.element) === el &&
    (r.scope === "global" ? el.length > 0 : r.route === p.route && (r.appId || "heji-web") === (p.appId || "heji-web")));
}
function rtDesignPolishRow(e, sid = rtId(), { time, meta, flags } = {}) {
  const c = e.designPolish || {};
  const problems = (Array.isArray(c.problems) ? c.problems : []).filter((p) => p && p.kind && p.element);
  const attrs = { "data-ev-key": e.key, "data-ev-seq": String(e.seq), "data-design-polish": "" };
  const list = h("ul", { class: "rt-dq-list rt-dp-list" });
  let picking = "", busy = false;
  const keyOf = (p) => `${p.appId}|${p.route}|${p.kind}|${p.element}`;
  const record = async (p, reason) => {
    busy = true; paint();
    try {
      const r = await api("/api/self-heal/polish-rulings", { method: "POST", body: JSON.stringify({ appId: p.appId || "heji-web", route: p.route, kind: p.kind, element: p.element, detail: p.detail, reason, platformSessionId: sid }) });
      if (r?.ruling) rtPolishRulings = [...(rtPolishRulings || []).filter((x) => x.id !== r.ruling.id), r.ruling];
      picking = "";
      window.piNotice?.show({ key: `dp-ruling:${keyOf(p)}`, tone: "ok", text: _t("已记为先例"), note: reason === "rule-change" ? _t("所有页面的同类问题以后直接放行") : _t("这一页的同类问题以后直接放行") });
    } catch (err) {
      window.piNotice?.show({ key: `dp-ruling:${keyOf(p)}`, tone: "error", text: _t("没记上"), note: err?.message || _t("稍后再试") });
    } finally { busy = false; paint(); }
  };
  const revoke = async (p, ruling) => {
    busy = true; paint();
    try {
      await api(`/api/self-heal/ui-rulings/${encodeURIComponent(ruling.id)}`, { method: "DELETE" });
      rtPolishRulings = (rtPolishRulings || []).filter((x) => x.id !== ruling.id);
      window.piNotice?.show({ key: `dp-ruling:${keyOf(p)}`, tone: "ok", text: _t("已撤销先例"), note: _t("同类问题之后照常要求修") });
    } catch (err) {
      window.piNotice?.show({ key: `dp-ruling:${keyOf(p)}`, tone: "error", text: _t("没撤销成"), note: err?.message || _t("稍后再试") });
    } finally { busy = false; paint(); }
  };
  function paint() {
    list.replaceChildren(...problems.map((p) => {
      const k = keyOf(p), ruling = rtPolishRulingOf(p);
      const where = [p.appId && p.appId !== "heji-web" ? p.appId : "", `#${p.route}`, p.kindLabel || p.kind].filter(Boolean).join(" · ");
      const action = ruling
        ? h("span", { class: "rt-dp-ruled" }, h("span", { class: "rt-cmp-tag ok" }, ruling.scope === "global" ? _t("已放行（所有页面）") : _t("已放行（这一页）")),
          h("button", { type: "button", class: "sh2-textbtn muted", "data-dp-revoke": "", disabled: busy, onclick: () => revoke(p, ruling) }, _t("撤销")))
        : picking === k
          ? h("div", { class: "rt-dp-pick" },
            h("p", { class: "rt-cmp-note" }, _t("为什么可以不修？选一个就记下：")),
            h("div", { class: "sh2-reasons", role: "group", "aria-label": _t("不用修的原因") }, ...RT_POLISH_REASONS.map(([value, label]) =>
              h("button", { type: "button", class: "sh2-reason", "data-dp-reason": value, disabled: busy, onclick: () => record(p, value) }, label))),
            h("button", { type: "button", class: "sh2-textbtn muted", "data-dp-cancel": "", onclick: () => { picking = ""; paint(); } }, _t("取消")))
          : h("button", { type: "button", class: "sh2-textbtn", "data-dp-skip": "", disabled: busy, onclick: () => { picking = k; paint(); } }, _t("不用修…"));
      return h("li", { "data-dp-item": "" },
        h("span", { class: "rt-dq-where" }, where),
        h("span", {}, p.detail || p.element),
        p.element && p.element !== p.detail ? h("span", { class: "rt-dq-fix" }, _t("位置：{element}", { element: p.element })) : null,
        Array.isArray(p.combos) && p.combos.length ? h("span", { class: "rt-dq-fix" }, _t("出现在：{v1}", { v1: p.combos.join(_t("、")) })) : null,
        action);
    }), ...(Number(c.more) > 0 ? [h("li", { class: "rt-dq-more" }, _t("还有 {v1} 类，改完上面这些后会再检查一遍", { v1: Number(c.more) }))] : []));
  }
  const body = () => {
    paint();
    rtLoadPolishRulings().then(paint);
    return h("div", { class: "rt-fold-body rt-cmp-body" },
      h("div", { class: "rt-cmp-sec" }, h("div", { class: "rt-cmp-sec-head" }, h("span", {}, _t("发现的问题"))), list),
      h("p", { class: "rt-cmp-note" }, _t("确实不用修的，点「不用修…」记成先例：这一页同类问题以后直接放行，不用再走紧急绕过；选「规范该调整」对所有页面放行。先例可在 设置 → 自愈 →「已裁定可接受」里撤销。")),
      meta ? h("div", { class: "rt-row-meta" }, meta) : null);
  };
  return rtLazyFold({ ...attrs, class: "rt-row fold design-polish" },
    h("summary", {},
      h("span", { class: "rt-cmp-dot bad", "aria-hidden": "true" }, "!"),
      h("span", { class: "rt-fold-title" }, _t("界面检查")),
      h("span", { class: "rt-cmp-tag bad" }, _t("{v1} 类问题", { v1: problems.length + (Number(c.more) || 0) })),
      h("span", { class: "rt-dq-headline" }, e.text || ""),
      h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"),
      time),
    body, flags, `${sid}:${e.key}`);
}

/**
 * 界面改动授权（确认高保真稿）：卡片里选方案 → 「确认这版，开始改代码」。确认后平台记下授权、绑定应用的设计合同；
 * 稿子带合同改动的，等改完代码、核对一致后自动生效。授权以会话详情的 designGrants 为准（页面不自己记）。
 */
function rtDesignGrantOf(runId) {
  const grants = Array.isArray(ui.rt.view?.designGrants) ? ui.rt.view.designGrants : [];
  return grants.find((g) => g && g.runId === runId) || null;
}
/**
 * 问答会话里确认高保真稿后接着「开始改」：带 upgrade 发一句确认，换成能改文件的会话并原地切过去（和点「开始改」同一条路）。
 * 换不成（会话正忙等）就留在问答里，授权已记下，提示用户稍后说「开始改」。返回是否已切走。
 */
async function rtDesignGrantUpgrade(sid, gen, c, direction) {
  const s = ui.rt.view?.session;
  const prompt = _t("确认高保真稿 {runId} 的方案「{name}」，按这版开始改代码。", { runId: c.runId, name: direction?.name || direction?.id || "" });
  try {
    const selection = await rtConfirmCodexExecution(s, prompt, s?.requestedSpeed);
    if (!selection || !rtReadCurrent(sid, gen)) return false;
    const accepted = await api(`/api/runtime-sessions/${encodeURIComponent(sid)}/turns`, { method: "POST", body: JSON.stringify({ idempotencyKey: rtKey(), prompt, attachmentIds: [], expectedRevision: s?.bindingRevision, upgrade: true, ...selection }) });
    const next = accepted?.session?.platformSessionId;
    if (!accepted?.handedOffFrom || !next || next === sid) return false;
    if (!rtReadCurrent(sid, gen)) return true;
    window.piNotice?.show({ key: `dg:${c.runId}`, tone: "ok", text: _t("已确认这版，开始改"), note: _t("授权已跟到改代码的会话") });
    const hash = `#/rt/${encodeURIComponent(next)}`;
    if (window.piRouter?.replace) window.piRouter.replace(hash); else location.replace(hash);
    return true;
  } catch (err) {
    window.piNotice?.show({ key: `dg:${c.runId}`, tone: "warn", text: _t("已确认这版，还没开始改"), note: err?.message || _t("稍后在输入框说「开始改」") });
    if (rtReadCurrent(sid, gen)) { await rtLoadView(sid, gen); rtRenderSoft(); }
    return true;
  }
}
// 只在本页记住选择，保留软刷新和折叠之前的选项。确认动作始终在卡片上完成。
const rtDesignPicks = new Map();
function rtPickDesignDirection(sid, runId, id) {
  if (!sid || !/^ui-\d{8}-\d{4}-[a-z0-9]{4}$/.test(runId) || !/^[\w-]{1,80}$/.test(id)) return;
  const key = JSON.stringify([sid, runId]);
  rtDesignPicks.set(key, id);
  if (rtDesignPicks.size > 100) rtDesignPicks.delete(rtDesignPicks.keys().next().value);
  for (const el of document.querySelectorAll(`[data-design-grant="${runId}"]`)) el.dispatchEvent(new CustomEvent("design-pick", { detail: { sid, id } }));
}
window.rtPickDesignDirection = rtPickDesignDirection;
function rtDesignGrantSection(c, sid) {
  if (c.fidelity !== "hifi") return null;
  const box = h("div", { class: "rt-cmp-sec rt-dg-sec", "data-design-grant": c.runId || "" });
  const directions = (Array.isArray(c.directions) ? c.directions : []).filter((d) => d && d.id);
  const key = JSON.stringify([sid, c.runId]);
  let pick = directions.find((d) => d.id === rtDesignPicks.get(key))?.id || directions.find((d) => d.recommended)?.id || directions[0]?.id || "", busy = false;
  box.addEventListener("design-pick", ({ detail }) => {
    if (detail.sid === sid && !busy && directions.some((d) => d.id === detail.id)) { pick = detail.id; paint(); }
  });
  const confirm = async () => {
    if (!pick || busy) return;
    busy = true; paint();
    const gen = ui.rt.gen;
    try {
      const r = await api(`/api/runtime-sessions/${encodeURIComponent(sid)}/design-grants`, { method: "POST", body: JSON.stringify({ runId: c.runId, direction: pick, version: c.version }) });
      // 问答阶段出的稿（v4.37）：确认这版 = 同意开始改。授权记下后原地换成能改文件的会话，授权由平台跟过去
      if (ui.rt.view?.session?.mode === "chat" && rtReadCurrent(sid, gen) && await rtDesignGrantUpgrade(sid, gen, c, directions.find((d) => d.id === pick))) return;
      window.piNotice?.show({ key: `dg:${c.runId}`, tone: "ok", text: _t("已确认这版"), note: r?.grant?.status || _t("可以开始改界面代码了") });
      if (rtReadCurrent(sid, gen)) { await rtLoadView(sid, gen); rtRenderSoft(); }
    } catch (err) {
      window.piNotice?.show({ key: `dg:${c.runId}`, tone: "error", text: _t("没确认成"), note: err?.message || _t("稍后再试") });
    } finally { busy = false; paint(); }
  };
  function paint() {
    const grant = rtDesignGrantOf(c.runId);
    const head = h("div", { class: "rt-cmp-sec-head" }, h("span", {}, _t("确认改代码")));
    if (grant) {
      box.replaceChildren(head,
        h("p", { class: "rt-dg-done" }, h("span", { class: `rt-cmp-tag ${grant.valid ? "ok" : "warn"}` }, grant.valid ? _t("已确认") : _t("已失效")), _t(" 方案「{directionName}」", { directionName: grant.directionName })),
        h("p", { class: "rt-cmp-note" }, grant.status));
      return;
    }
    if (c.scope !== "registered") {
      box.replaceChildren(head, h("p", { class: "rt-cmp-note" }, _t("这个应用还没登记设计治理，没有合同可绑定；先登记应用，再确认稿子。")));
      return;
    }
    // 高保真 = 最终稿：视觉评审判定不是最终稿的，不给确认按钮（确认接口同样拒绝）
    const chosen = directions.find((d) => d.id === pick);
    const chooser = directions.length > 1 ? h("div", { class: "sh2-reasons rt-dg-pick", role: "group", "aria-label": _t("选择要确认的方案") }, ...directions.map((d) =>
        h("button", { type: "button", class: "sh2-reason", "aria-pressed": String(d.id === pick), "data-dg-direction": d.id, disabled: busy, onclick: () => { rtDesignPicks.set(key, d.id); pick = d.id; paint(); } },
          _t("方案「{v1}」", { v1: d.name || d.id })))) : null;
    const verdict = chosen?.fidelity || c.l2?.fidelity;
    const notFinal = verdict?.verdict === "not-final" ? verdict : null;
    if (notFinal) {
      box.replaceChildren(head, ...(chooser ? [chooser] : []),
        h("p", { class: "rt-dg-done" }, h("span", { class: "rt-cmp-tag warn", "data-dg-not-final": "" }, _t("不是最终稿")), ` ${notFinal.gaps?.[0] || notFinal.evidence || _t("和线上真实页面对不上")}`),
        h("p", { class: "rt-cmp-note" }, _t("高保真稿就是最终稿，确认后代码要做到和它一致。请让会话按真实页面重出一版再确认。")));
      return;
    }
    const canAct = !!ui.rt.access?.control && ui.rt.statusConfirmed !== false;
    const changes = Number(chosen?.contractChanges) || 0;
    // 原生 replaceChildren 会把 null 写成文字「null」：只有一个方案时没有选择行，先滤掉空位
    box.replaceChildren(...[head,
      chooser,
      h("p", { class: "rt-cmp-note" }, [
        _t("确认后，授权按{v1}改 {appId} 的界面代码", { v1: _t("方案「{v1}」", { v1: [pick, chosen?.name].filter(Boolean).join(" · ") }), appId: c.appId }),
        changes ? _t("；这版会改设计合同 {changes} 处，改完代码、核对一致后自动生效", { changes }) : _t("；按合同 {v1}{v2} 改", { v1: c.contract || _t("未签发"), v2: c.contract === "未签发" ? _t("（确认时签发第 1 版）") : "" }),
        c.state && c.state !== "accepted" ? _t("。这版还没验收通过，确认后照样授权") : "",
      ].join("") + "。"),
      h("div", { class: "rt-dg-actions" },
        h("button", { type: "button", class: "btn small primary", "data-dg-confirm": "", disabled: busy || !pick || !canAct, onclick: () => void confirm() }, busy ? _t("正在确认…") : _t("确认这版，开始改代码")))].filter(Boolean));
  }
  paint();
  return box;
}

/**
 * 原型质量验收卡（v4.30 P0-d）：默认一行（结论 + 第一条原因），展开看三道检查、要修的问题和截图。
 * 数据是平台写的 designCandidate（宿主检查结果的人话摘要），截图按 runId + 文件名经设计接口读取。
 */
const RT_DQ_LAYER = { L0: _t("规范检查"), L1: _t("浏览器检查"), L2: _t("视觉评审") };
const RT_DQ_STATE = { accepted: ["ok", _t("已验收")], "needs-review": ["warn", _t("未验收")], draft: ["run", _t("草稿")], "ready-for-review": ["run", _t("待评审")], rejected: ["bad", _t("未通过")], superseded: ["run", _t("已被新版替换")] };
function rtDesignCandidateRow(e, sid = rtId(), { time, meta, flags } = {}) {
  const c = e.designCandidate || {};
  const [tone, stateText] = RT_DQ_STATE[c.state] || ["warn", _t("未验收")];
  const shadow = c.mode !== "enforce";
  const grant = c.fidelity === "hifi" ? rtDesignGrantOf(c.runId) : null;
  const reasons = Array.isArray(c.reasons) ? c.reasons.filter(Boolean) : [];
  const headline = c.state === "accepted" ? _t("三道检查都通过") : reasons[0] || "";
  const attrs = { "data-ev-key": e.key, "data-ev-seq": String(e.seq), "data-dq": c.state || "unknown" };
  const kv = (k, v, extra, cls) => h("div", { class: "rt-cmp-kv-row" },
    h("span", { class: "rt-cmp-kv-k" }, k),
    h("span", { class: `rt-cmp-kv-v${cls ? ` ${cls}` : ""}` }, v),
    extra ? h("span", { class: "rt-cmp-kv-tag" }, extra) : null);
  const l2 = c.l2 || null;
  const layerText = (l) => {
    if (l.status === "passed") return [_t("通过"), ""];
    if (l.status === "failed") return [l.layer === "L2" ? _t("有 {v1} 处要修", { v1: Number(l.findings) || 0 }) : _t("发现 {v1} 处问题", { v1: Number(l.findings) || 0 }), "bad"];
    return [_t("没跑成{v1}", { v1: l.reason ? `：${l.reason}` : "" }), "warn"];
  };
  const layers = (Array.isArray(c.layers) ? c.layers : []).map((l) => {
    const [text, cls] = layerText(l);
    const extra = l.layer === "L2" && l2 ? [l2.reviewer, Number.isFinite(l2.weightedScore) ? _t("综合 {v1}/5", { v1: Number(l2.weightedScore).toFixed(1) }) : ""].filter(Boolean).join(" · ") : "";
    return kv(RT_DQ_LAYER[l.layer] || l.layer, text, extra, cls);
  });
  const checks = h("div", { class: "rt-cmp-sec" },
    h("div", { class: "rt-cmp-sec-head" }, h("span", {}, _t("三道检查"))),
    h("div", { class: "rt-cmp-kv" }, ...layers),
    h("p", { class: "rt-cmp-note" }, [
      c.appId ? _t("应用 {appId}", { appId: c.appId }) : "",
      c.scope === "registered" ? _t("设计合同 {v1}", { v1: c.contract || _t("未签发") }) : _t("临时范围（按平台原则）"),
      c.targets ? _t("共 {targets} 个画面（方案 × 屏 × 设备 × 主题）", { targets: c.targets }) : "",
    ].filter(Boolean).join(" · ")));

  const items = [];
  const more = (shown, total) => total > shown ? h("li", { class: "rt-dq-more" }, _t("还有 {v1} 处，见原型检查记录", { v1: total - shown })) : null;
  const l0 = Array.isArray(c.l0) ? c.l0 : [], l1 = Array.isArray(c.l1) ? c.l1 : [];
  const l2f = l2 && Array.isArray(l2.findings) ? l2.findings : [];
  if (l0.length) items.push(h("div", { class: "rt-dq-group" }, h("div", { class: "rt-dq-group-head" }, _t("规范")),
    h("ul", { class: "rt-dq-list" }, ...l0.map((t) => h("li", {}, t)), more(l0.length, Number(c.l0Total) || 0))));
  if (l1.length) items.push(h("div", { class: "rt-dq-group" }, h("div", { class: "rt-dq-group-head" }, _t("画面")),
    h("ul", { class: "rt-dq-list" }, ...l1.map((t) => h("li", {}, t)), more(l1.length, Number(c.l1Total) || 0))));
  if (l2f.length) items.push(h("div", { class: "rt-dq-group" }, h("div", { class: "rt-dq-group-head" }, _t("视觉评审")),
    h("ul", { class: "rt-dq-list" }, ...l2f.map((f) => h("li", {},
      h("span", { class: "rt-dq-where" }, [f.target, f.location].filter(Boolean).join(" · ")),
      h("span", {}, f.evidence || ""),
      f.fix ? h("span", { class: "rt-dq-fix" }, _t("改法：{fix}", { fix: f.fix })) : null)),
    more(l2f.length, Number(c.l2Total) || 0)),
    Number(l2.others) > 0 ? h("p", { class: "rt-cmp-note" }, _t("另有 {v1} 条可选建议不要求修", { v1: Number(l2.others) })) : null));
  const problems = items.length ? h("div", { class: "rt-cmp-sec" }, h("div", { class: "rt-cmp-sec-head" }, h("span", {}, _t("要修的问题"))), ...items) : null;

  const shots = (Array.isArray(c.shots) ? c.shots : []).filter((s) => s && typeof s.name === "string");
  const shotUrl = (s) => `/api/design-harness/candidates/${encodeURIComponent(c.runId || "")}/shots/${encodeURIComponent(s.name)}${c.version ? `?v=${encodeURIComponent(c.version)}` : ""}`;
  const gallery = shots.map((s) => ({ src: shotUrl(s), original: shotUrl(s), name: s.label || s.name }));
  const shotSec = shots.length ? h("div", { class: "rt-cmp-sec" },
    h("div", { class: "rt-cmp-sec-head" }, h("span", {}, _t("截图"))),
    h("div", { class: "rt-dq-shots" }, ...shots.map((s, i) => {
      const img = h("img", { src: gallery[i].src, alt: s.label || s.name, loading: "lazy", decoding: "async" });
      const btn = h("button", { type: "button", class: "rt-dq-shot", title: _t("查看大图：{v1}", { v1: s.label || s.name }), "aria-label": _t("查看截图 {v1}", { v1: s.label || s.name }),
        onclick: () => { if (typeof openImageZoom === "function") openImageZoom(gallery, i); } },
        img, h("span", { class: "rt-dq-shot-label" }, s.label || s.name));
      img.addEventListener("error", () => img.replaceWith(h("span", { class: "rt-dq-shot-missing" }, _t("截图已清理或无权查看"))));
      return btn;
    }))) : null;

  const note = h("p", { class: "rt-cmp-note" }, shadow
    ? _t("观察期：只记录结论，不拦截交付；「已验收」要三道检查都通过。")
    : _t("「已验收」要三道检查都通过；未验收的原型不能说成已完成。"));

  return rtLazyFold({ ...attrs, class: "rt-row fold design-quality" },
    h("summary", {},
      h("span", { class: `rt-cmp-dot ${tone}`, "aria-hidden": "true" }, tone === "ok" ? piMark("check") : "!"),
      h("span", { class: "rt-fold-title" }, _t("原型质量验收")),
      h("span", { class: `rt-cmp-tag ${tone}` }, stateText),
      headline ? h("span", { class: "rt-dq-headline" }, headline) : null,
      shadow ? h("span", { class: "rt-cmp-tag" }, _t("观察期")) : null,
      c.fidelity === "hifi" ? (grant ? h("span", { class: `rt-cmp-tag ${grant.valid ? "ok" : "warn"}`, "data-dg-tag": "" }, grant.valid ? _t("已确认") : _t("授权失效")) : c.l2?.fidelity?.verdict === "not-final" && !c.directions?.some((d) => d.fidelity && d.fidelity.verdict !== "not-final") ? h("span", { class: "rt-cmp-tag warn", "data-dg-tag": "" }, _t("不是最终稿")) : c.scope === "registered" ? h("span", { class: "rt-cmp-tag", "data-dg-tag": "" }, _t("待你确认")) : null) : null,
      h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"),
      time),
    () => h("div", { class: "rt-fold-body rt-cmp-body" }, rtDesignGrantSection(c, sid), checks, problems, shotSec, note, meta ? h("div", { class: "rt-row-meta" }, meta) : null),
    flags, `${sid}:${e.key}`);
}

/** opts.turnLast：false 表示这条 agent 消息不是本轮最后一条，不带「复制 · 时间」小字；opts.turnOpen：本轮还在进行，也先不带。 */
function rtEventRow(e, sid = rtId(), opts = {}) {
  if (rtBackgroundTask(e)) return rtBackgroundRow(e, sid);
  const time = e.occurredAt ? h("time", { class: "rt-time", datetime: e.occurredAt, title: rtTime(e.occurredAt) }, new Date(e.occurredAt).toLocaleTimeString(_tlang(), { hour12: false, hour: "2-digit", minute: "2-digit" })) : null;
  // 第几轮只写在本轮结束行，消息下的小字不再逐条重复
  const meta = [e.subagent ? h("span", {}, _t("子 Agent")) : null];
  // 生成中 / 截断 / 脱敏 / 未采集：始终可见（meta 只在悬停时显示）
  const flagList = [
    e.partial ? _t("生成中") : null,
    e.truncated ? _t("已截断，原文 {originalChars} 字符", { originalChars: e.truncated.originalChars }) : null,
    e.redactions ? _t("{redactions} 处敏感值已脱敏", { redactions: e.redactions }) : null,
    e.availability && e.availability !== "recorded" ? ({ not_collected: _t("未采集"), redacted: _t("未公开"), not_applicable: _t("不适用") }[e.availability] || e.availability) : null
  ].filter(Boolean);
  const flags = flagList.length ? h("div", { class: "rt-row-flags" }, flagList.map((f) => h("span", {}, f))) : null;
  const attrs = { "data-ev-key": e.key, "data-ev-seq": String(e.seq) };
  const copy = (text) => rtCopyButton(text || "", _t("复制"), { announce: _t("已复制消息") });
  const digestCollapse = rtDigestCollapseButton(sid, opts.digestCollapseTurnNo);
  if (e.kind === "turn-status") {
    const recovery = rtRecoveryRow(e, sid, time, flags);
    if (recovery) return recovery;
    if (rtTurnHasCert(e)) return rtEnforcementEnd(e, sid, time, flags, { trail: digestCollapse });
  }
  if (e.kind === "notice" && e.inspection) return rtInspectionCard(e, sid, { time, meta, flags });
  if (e.contextGroups || rtIsContextInjection(e)) return rtContextInjectionRow(e, sid, { time, flags });
  const deployStart = rtDeploymentStart(e);
  if (deployStart) return rtDeployStartRow(e, deployStart);
  const deployment = rtDeploymentNotice(e);
  if (deployment) {
    const row = rtSystemNotice(e, deployment, { sid, time, flags, deployment: true });
    // 用户手动触发的部署：成功结果上面补一行「部署检测 · 耗时」，三行连起来就是这一段部署的经过
    const manual = rtDeploymentHasStart(deployment, e.deployMerged);
    const check = manual && deployment.summary.startsWith("已上线：");
    const next = typeof rtDeployNext === "function" ? rtDeployNext(e, deployment, sid) : null;
    if (!manual && !next) return row;
    const compact = rtDeploymentCompact(deployment);
    const start = manual && ui.rt.events.find(x => rtDeploymentStart(x)?.requestId === deployment.requestId);
    const round = start ? rtDeployRoundNo(start, deployment) : null;
    const follow = rtDeployFollowState(e);
    const summary = /^Merge (commit|branch|pull request) /i.test(compact.summary) && deployment.tone === "ok"
      ? _t("本次改动已合并到线上版本 {commit}。", { commit: compact.commit }) : compact.summary;
    return h("div", { class: "rt-deploy-result-group", "data-ev-key": e.key, "data-ev-seq": String(e.seq) },
      check ? rtDeployCheckRow(compact.commit) : null, row,
      h("section", { class: "rt-turn-card rt-digest-card", "aria-label": _t("部署结果摘要") },
        h("header", { class: "rt-dg-band" },
          h("div", { class: "rt-dg-eyebrow" }, manual && round ? _t("第 {round} 轮 · 部署", { round }) : _t("部署摘要")),
          h("p", { class: "rt-tc-headline rt-dg-concl" }, summary),
          follow ? h("p", { class: "small muted" }, follow) : null),
        next));
  }
  const enforcement = deployment ? null : rtEnforcementNotice(e);
  if (enforcement) return rtSystemNotice(e, enforcement, { sid, time, flags });
  const harness = rtHarnessNotice(e);
  if (harness) return rtSystemNotice(e, harness, { sid, time, flags });
  if (e.kind === "image") {
    const image = e.image || {};
    const url = `/api/runtime-sessions/${encodeURIComponent(sid)}/images/${encodeURIComponent(e.seq)}`;
    const canLoad = image.status === "completed" && image.path;
    const fallback = h("p", { class: "muted small", hidden: true, role: "status" }, _t("图片文件不可用或没有查看权限"));
    const preview = canLoad ? h("img", { src: `${url}?size=thumb`, alt: _t("生成的图片"), loading: "lazy", decoding: "async", onerror: (ev) => { ev.currentTarget.hidden = true; fallback.hidden = false; }, onload: () => { const box = document.querySelector(".rt-transcript"); if (box && ui.rt.atBottom) { if (typeof sessionScrollToBottom === "function") sessionScrollToBottom(box); else box.scrollTop = box.scrollHeight; } } }) : null;
    const zoomItem = { src: `${url}?size=view`, original: url, name: _t("生成的图片"), kind: "generated", seq: e.seq, key: e.key };
    return h("div", { ...attrs, class: "rt-row assistant rt-image" },
      preview ? rtGalleryMark(h("a", { href: url, target: "_blank", rel: "noopener", "aria-label": _t("打开生成的图片"), onclick: (ev) => {
        // 和看上传图片一样进放大查看器；新标签 / 修饰键点击仍按链接打开原图
        if (typeof openImageZoom !== "function" || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button) return;
        ev.preventDefault();
        const item = { ...zoomItem, thumb: rtGalleryThumb(ev.currentTarget) };
        if (!rtOpenSessionImages(sid, item, ev.currentTarget)) openImageZoom([item], 0);
      } }, preview), zoomItem) : h("p", {}, e.text || _t("图片生成中")),
      fallback, image.prompt ? h("details", {}, h("summary", {}, _t("图片描述")), h("div", { class: "rt-text" }, image.prompt)) : null,
      flags, h("div", { class: "rt-row-meta" }, time, meta));
  }
  if (e.kind === "message" && e.role === "user") {
    // 混合消息：气泡里只放用户原话，平台段（接续说明等）收进上方同款平台卡片
    const parts = rtMessageParts(e);
    const said = parts ? parts.userText : e.text;
    // 问答转动手的交接说明不显示：用户看来是同一个会话，这条就是他刚说的话
    return h("div", { ...attrs, class: "rt-row user" },
      parts && parts.platform.producer !== "harness.upgrade" ? rtSystemNotice(e, parts.platform, { sid, time, flags: null, inline: true }) : null,
      h("div", { class: "rt-bubble user" }, rtText(said, sid), rtAttachmentHistory(e.attachments, sid)), flags,
      e.partial || typeof fileChip === "function" ? null : rtFileStrip(sid, rtFileRefs(said)),
      h("div", { class: "rt-row-meta" }, time, meta, rtRememberButton(sid, parts ? { ...e, text: said } : e), copy(said)));
  }
  if (e.kind === "message") {
    // QoderCN 没用量时 CLI 会把自己的报错当正文吐出来（403 + pricingUrl）：只留结论，入口放恢复区按钮
    const reject = rtQuotaRejectNotice(e.text);
    if (reject) return h("div", { ...attrs, class: "rt-row note bad" }, h("span", {}, reject), flags, h("div", { class: "rt-row-meta" }, time, meta));
    const card = rtTurnCardData(e, sid, ui.rt.events);
    if (card) {
      const row = rtTurnCardRow(e, sid, card, time, meta, flags, copy, digestCollapse);
      const fold = rtSupersededFold(e, sid);
      if (fold) row.append(fold);
      return row;
    }
    return h("div", { ...attrs, class: `rt-row assistant${e.subagent ? " sub" : ""}` },
      rtMarkdown(e.text, {sessionId:sid, streaming:!!e.partial, eventKey: e.key}), flags, rtSupersededFold(e, sid),
      // 回复里提到的图片 / HTML：预览卡片（流式生成中先不检查）
      e.partial || typeof fileChip === "function" ? null : rtFileStrip(sid, rtFileRefs(e.text)),
      opts.turnEnd ? rtTurnFoot(opts.turnEnd, sid, copy(e.text), digestCollapse)
        : opts.turnLast === false || opts.turnOpen ? null : rtMessageMeta(e, sid, copy(e.text), time, meta, opts.pendingCost, digestCollapse));
  }
  if (e.kind === "reasoning") return rtLazyFold({ ...attrs, class: "rt-row fold reasoning" },
    h("summary", {}, h("span", { class: "rt-fold-icon", "aria-hidden": "true" }, "✻"), h("span", { class: "rt-fold-title" }, _t("思考过程")), h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"), time),
    () => h("div", { class: "rt-fold-body rt-reasoning-text" }, e.text || ""), flags, `${sid}:${e.key}`);
  if (e.kind === "tool") {
    const t = e.tool || {};
    // 成功不打勾：只有运行中（脉冲点）和失败（✕）给状态
    const st = rtToolFailed(t) ? ["✕", "bad"] : rtToolDone(t) || t.exitCode === 0 ? ["", "ok"] : ["", "run"];
    const label = t.status ? { completed: "", inProgress: _t("进行中"), failed: _t("失败"), declined: _t("已拒绝") }[t.status] ?? t.status : "";
    // 运行中的工具显示已经跑了多久（每秒由 rtTickVisibleTimes 刷新）：卡住不再只能靠用户等
    const startedAt = st[1] === "run" ? (e.recordedAt || e.occurredAt) : undefined;
    const state = startedAt
      ? h("span", { class: "rt-tool-state run", "data-rt-tool-start": startedAt }, typeof rtElapsedLabel === "function" ? rtElapsedLabel(_t("运行中"), startedAt) : _t("进行中"))
      : (label || typeof t.exitCode === "number" ? h("span", { class: `rt-tool-state ${st[1]}` }, `${label}${typeof t.exitCode === "number" && t.exitCode !== 0 ? _t("{v1}退出码 {exitCode}", { v1: label ? " · " : "", exitCode: t.exitCode }) : ""}`) : null);
    return rtLazyFold({ ...attrs, class: "rt-row fold tool" },
      h("summary", {},
        st[1] === "ok" ? null : h("span", { class: `rt-tool-dot ${st[1]}`, "aria-hidden": "true" }, st[0]),
        h("span", { class: "rt-fold-title", title: t.name || "" }, rtToolAction(t.name)),
        h("span", { class: "rt-tool-input" }, rtToolBrief(t.input).replace(/\s+/g, " ").slice(0, 160)),
        state,
        h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
      () => h("div", { class: "rt-fold-body" },
        t.input ? h("div", { class: "rt-io" }, h("div", { class: "rt-io-label" }, _t("输入")), h("pre", { class: "rt-code" }, h("code", {}, t.input))) : null,
        t.output ? h("div", { class: "rt-io" }, h("div", { class: "rt-io-label" }, _t("输出")), h("pre", { class: "rt-code rt-output" }, h("code", {}, t.output))) : h("p", { class: "muted small" }, _t("没有输出记录")),
        // 工具读写的图片 / HTML：默认收起，展开看预览
        typeof fileCodeReferences === "function" ? fileCodeReferences(`${t.input || ""}\n${t.output || ""}`,{sessionId:sid}) : null,
        e.partial || typeof fileChip === "function" ? null : rtFileStrip(sid, rtFileRefs(`${t.input || ""}\n${t.output || ""}`, 6), { collapsed: true }),
        h("div", { class: "rt-row-meta" }, time, meta)), flags, `${sid}:${e.key}`);
  }
  // 运行时记录的「查看图片」：直接显示图片（文件名多是无意义的编号，不显示；时间放在悬停提示里），点击看大图
  if (e.kind === "notice" && e.image?.path) return h("div", { ...attrs, class: "rt-row note rt-image-ref-row" }, rtViewedImage(sid, e.image.path, e), meta);
  if (e.kind === "compaction" && e.compaction) return rtCompactionRow(e, sid, { time, meta, flags });
  if (e.kind === "notice" && e.designCandidate) return rtDesignCandidateRow(e, sid, { time, meta, flags });
  if (e.kind === "notice" && e.designPolish && Array.isArray(e.designPolish.problems) && e.designPolish.problems.length) return rtDesignPolishRow(e, sid, { time, meta, flags });
  if (e.kind === "approval") {
    if (rtHumanTriggered(e)) return rtHumanApprovalRow(e, attrs, time);
    return h("div", { ...attrs, class: "rt-row note" }, h("span", {}, `⚑ ${e.text || ""}`), time);
  }
  if (e.kind === "turn-status") return h("div", { ...attrs, class: `rt-row turn ${e.status || ""}` }, rtTurnEndMeta(e, time, null, sid, { trail: digestCollapse }));
  if (e.kind === "error") return h("div", { ...attrs, class: "rt-row note bad" }, h("span", {}, rtQuotaRejectNotice(e.text) || e.text || _t("错误")), time);
  const platformNote = rtPlatformNoteCard(e);
  if (platformNote) return rtSystemNotice(e, platformNote, { sid, time, flags });
  return h("div", { ...attrs, class: "rt-row note" }, h("span", {}, rtQuotaRejectNotice(e.text) || e.text || e.kind), time, meta, flags);
}


/* ------------------------------ 消息里提到的图片 / HTML ------------------------------ */

/**
 * 从消息与工具调用里找出提到的图片 / HTML 路径（相对路径按会话工作目录解析，由服务端核对）。
 * 只有服务端确认「在本会话工作目录内、真实存在」的才显示预览卡片。
 */
const RT_FILE_RE = /(?:^|[\s"'`(（[<：:，,=])((?:\.{1,2}\/|\/)?[\w\-.@+一-龥/]*[\w\-@+一-龥]\.(?:png|jpe?g|gif|webp|svg|html?))(?=$|[\s"'`)）\]>，。,;；:：!?！？])/gi;
function rtFileRefs(text, max = 8) {
  const out = [];
  for (const m of String(text || "").matchAll(RT_FILE_RE)) {
    if (!out.includes(m[1])) out.push(m[1]);
    if (out.length >= max) break;
  }
  return out;
}

/** 检查结果缓存：确认存在的长期有效；不存在的 10 秒后重查（模型可能稍后才写出文件） */
const rtFileCache = new Map();
async function rtStatFiles(sid, paths) {
  const k = (p) => `${sid}|${p}`;
  const stale = (v) => !v || (!v.then && !v.ok && Date.now() - (v.at || 0) > 10_000);
  const missing = paths.filter((p) => stale(rtFileCache.get(k(p))));
  if (missing.length) {
    const req = api(`/api/runtime-sessions/${sid}/files/stat?${missing.map((p) => `path=${encodeURIComponent(p)}`).join("&")}`)
      .then((r) => { for (const f of r.files || []) rtFileCache.set(k(f.path), { ...f, at: Date.now() }); })
      .catch(() => { for (const p of missing) rtFileCache.set(k(p), { path: p, ok: false, at: Date.now() }); });
    for (const p of missing) rtFileCache.set(k(p), req);
    await req;
  }
  await Promise.all(paths.map((p) => rtFileCache.get(k(p))));
  return paths.map((p) => rtFileCache.get(k(p))).filter((f) => f && f.ok);
}

/**
 * 文件地址：图片走 raw；HTML 走路径形式的交互预览（相对引用的同目录资源能解析）。
 * HTML 在沙箱里可以执行脚本，但不给同源权限（读不到控制台 Cookie、调不了接口），也不能导航顶层页面。
 */
const RT_HTML_SANDBOX = "allow-scripts allow-popups allow-forms allow-modals";
function rtFileUrl(sid, f) {
  if (f.kind === "html") return `/api/runtime-sessions/${sid}/files/view/${f.rel.split("/").map(encodeURIComponent).join("/")}?v=${encodeURIComponent(f.mtime || "")}`;
  return `/api/runtime-sessions/${sid}/files/raw?path=${encodeURIComponent(f.path)}&v=${encodeURIComponent(f.mtime || "")}`;
}

/**
 * 只写了文件名（没带目录）时，用本会话其他地方出现过的同名完整路径补上候选：
 * 模型常先说「文件在 artifacts/x/」，再只列文件名。候选仍由服务端核对是否存在、是否在工作目录内。
 */
let rtRefIndex = { events: null, size: -1, byName: new Map() };
function rtExpandRefs(paths) {
  const events = ui.rt.events || [];
  if (rtRefIndex.events !== events || rtRefIndex.size !== events.length) {
    const byName = new Map();
    for (const e of events) {
      const text = e.kind === "tool" ? `${e.tool?.input || ""}\n${e.tool?.output || ""}` : e.kind === "message" ? e.text : "";
      for (const p of rtFileRefs(text, 40)) {
        if (!p.includes("/")) continue;
        const name = p.split("/").pop();
        if (!byName.has(name)) byName.set(name, []);
        if (!byName.get(name).includes(p)) byName.get(name).push(p);
      }
    }
    rtRefIndex = { events, size: events.length, byName };
  }
  const out = [];
  for (const p of paths) {
    out.push(p);
    if (!p.includes("/")) for (const full of (rtRefIndex.byName.get(p) || []).slice(0, 3)) if (!out.includes(full)) out.push(full);
  }
  return out.slice(0, 30);
}

/** 一组预览卡片：先占位不显示，服务端确认后填入；同一个文件（相对 / 绝对写法）只出现一次 */
function rtFileStrip(sid, rawPaths, opts = {}) {
  if (!sid || !rawPaths.length) return null;
  const paths = rtExpandRefs(rawPaths);
  const box = h("div", { class: "rt-files", hidden: true });
  void rtStatFiles(sid, paths).then((files) => {
    const seen = new Set();
    const cards = files.filter((f) => !seen.has(f.absPath) && seen.add(f.absPath)).map((f) => rtFileCard(sid, f, opts));
    box.replaceChildren(...cards);
    box.hidden = !cards.length;
  });
  return box;
}

/**
 * 运行时记录的「查看图片」：小号预览图，点一下看大图。
 * 事件里只有路径，图片按需经 file-content 读取（本会话引用过的临时文件也可读），读不到就退回文字，不静默丢消息。
 */
function rtViewedImage(sid, path, event) {
  const name = String(path || "").split("/").pop() || _t("图片");
  if (!sid || !path) return h("span", { class: "rt-image-ref-name", title: path }, name);
  const at = event?.occurredAt ? ` · ${rtTime(event.occurredAt)}` : "";
  const url = `/api/runtime-sessions/${encodeURIComponent(sid)}/file-content?path=${encodeURIComponent(path)}`;
  const img = h("img", { src: `${url}&size=thumb`, alt: name, loading: "lazy", decoding: "async" });
  const zoomItem = { src: `${url}&size=view`, original: url, name, kind: "file", path, ...(event?.key ? { key: event.key } : {}), ...(Number.isInteger(event?.seq) ? { seq: event.seq } : {}) };
  const button = h("button", {
    type: "button", class: "rt-image-thumb rt-image-ref-thumb", title: _t("查看大图{at}", { at }), "aria-label": _t("查看图片"),
    onclick: (ev) => {
      if (typeof openImageZoom === "function") {
        const item = { ...zoomItem, thumb: rtGalleryThumb(ev.currentTarget) };
        if (!rtOpenSessionImages(sid, item, ev.currentTarget)) openImageZoom([item], 0);
      }
      else if (typeof openFilePreview === "function") openFilePreview({ path }, { sessionId: sid }, ev.currentTarget);
    }
  }, img);
  img.addEventListener("error", () => button.replaceWith(h("span", { class: "rt-image-ref-missing" }, _t("查看图片：{path}（图片不可读）", { path }))));
  return h("span", { class: "rt-image-ref" }, rtGalleryMark(button, zoomItem));
}

/** 预览卡片：可折叠；图片缩略图 / HTML 沙箱预览；放大、新标签打开、在访达中显示（本机入口）、复制路径 */
function rtFileCard(sid, f, opts) {
  const key = `${sid}|${f.absPath}`;
  const opened = ui.rt.fileOpen || (ui.rt.fileOpen = {});
  const open = opened[key] ?? !opts.collapsed;
  const name = f.rel.split("/").pop();
  const url = rtFileUrl(sid, f);
  const local = ui.rt.access && !ui.rt.access.public;
  const card = h("div", { class: `rt-file-card ${f.kind}${open ? " open" : ""}` },
    h("div", { class: "rt-file-head" },
      h("button", { type: "button", class: "rt-file-toggle", "aria-expanded": String(open), title: open ? _t("收起预览") : _t("展开预览"), onclick: () => { opened[key] = !open; card.replaceWith(rtFileCard(sid, f, opts)); } },
        h("span", { class: `rt-caret${open ? " open" : ""}`, "aria-hidden": "true" }, "›"),
        h("span", { class: "rt-file-kind" }, f.kind === "image" ? _t("图片") : "HTML"),
        h("span", { class: "rt-file-name" }, name)),
      h("span", { class: "rt-file-path", title: f.absPath }, f.rel),
      h("span", { class: "rt-file-actions" },
        h("button", { type: "button", class: "rt-file-act", onclick: ev => rtLightbox(sid, f, ev.currentTarget) }, _t("放大")),
        f.kind === "html" ? h("button", { type: "button", class: "rt-file-act", onclick: ev => rtCollectFile(sid, f, ev.currentTarget) }, _t("加入产物")) : null,
        h("a", { class: "rt-file-act", href: url, target: "_blank", rel: "noopener noreferrer" }, _t("新标签打开")),
        local ? h("button", { type: "button", class: "rt-file-act", onclick: (ev) => rtRevealFile(sid, f, ev.currentTarget) }, _t("在访达中显示")) : null,
        rtCopyButton(f.absPath, _t("复制路径"), { class: "rt-file-act", announce: _t("已复制文件路径") }))),
    open ? (f.kind === "image"
      ? h("button", { type: "button", class: "rt-file-thumb", title: _t("放大查看"), onclick: ev => rtLightbox(sid, f, ev.currentTarget) }, h("img", { src: `${url}&size=thumb`, alt: name, loading: "lazy", decoding: "async" }))
      : h("iframe", { class: "rt-file-frame", src: url, sandbox: RT_HTML_SANDBOX, title: _t("预览：{name}", { name }), loading: "lazy" })) : null);
  return card;
}

async function rtRevealFile(sid, f, btn) {
  const label = btn.textContent;
  try {
    await api(`/api/runtime-sessions/${sid}/files/reveal`, { method: "POST", body: JSON.stringify({ path: f.path }) });
    btn.replaceChildren(...piMark("check", _t("已在访达中显示")));
  } catch (e) { btn.textContent = _t("打开失败"); if (typeof announce === "function") announce(_t("打开失败：{message}", { message: e.message })); }
  setTimeout(() => { btn.textContent = label; }, 1800);
}

/** 放大浮层：图片按窗口适配，点图片切换原始尺寸；HTML 用大尺寸沙箱预览。Esc / 点背景 / × 关闭 */
let rtLightboxKey = null;
function rtCloseLightbox() {
  document.querySelector(".rt-lightbox")?.remove();
  document.body.classList.remove("rt-lightbox-open");
  if (rtLightboxKey) { document.removeEventListener("keydown", rtLightboxKey); rtLightboxKey = null; }
}
function rtLightbox(sid, f, trigger) {
  rtCloseLightbox();
  const url = rtFileUrl(sid, f);
  // 图片统一用放大查看器（缩放 / 拖动 / 压缩图 + 原图），和看上传图片一致
  if (f.kind === "image" && typeof openImageZoom === "function") {
    const row = trigger?.closest?.('.rt-row[data-ev-key]');
    const item = { src: `${url}&size=view`, original: url, name: f.rel, kind: "file", path: f.path, ...(row?.dataset.evKey ? { key: row.dataset.evKey } : {}), ...(Number(row?.dataset.evSeq) ? { seq: Number(row.dataset.evSeq) } : {}) };
    if (!rtOpenSessionImages(sid, item, trigger)) openImageZoom([item], 0);
    return;
  }
  const local = ui.rt.access && !ui.rt.access.public;
  const media = f.kind === "image"
    ? h("img", { src: url, alt: f.rel, title: _t("点击切换原始尺寸"), onclick: (ev) => ev.currentTarget.classList.toggle("actual") })
    : h("iframe", { src: url, sandbox: RT_HTML_SANDBOX, title: _t("预览：{rel}", { rel: f.rel }) });
  const body = h("div", { class: "rt-lightbox-body", onclick: (ev) => { if (ev.target === ev.currentTarget) rtCloseLightbox(); } }, media);
  const el = h("div", { class: "rt-lightbox", role: "dialog", "aria-modal": "true", "aria-label": _t("查看 {rel}", { rel: f.rel }) },
    h("div", { class: "rt-lightbox-bar" },
      h("span", { class: "rt-lightbox-name", title: f.absPath }, f.rel),
      h("a", { class: "rt-file-act", href: url, target: "_blank", rel: "noopener noreferrer" }, _t("新标签打开")),
      local ? h("button", { type: "button", class: "rt-file-act", onclick: (ev) => rtRevealFile(sid, f, ev.currentTarget) }, _t("在访达中显示")) : null,
      rtCopyButton(f.absPath, _t("复制路径"), { class: "rt-file-act", announce: _t("已复制文件路径") }),
      h("button", { type: "button", class: "rt-lightbox-close", "aria-label": _t("关闭"), title: _t("关闭（Esc）"), onclick: rtCloseLightbox }, "×")),
    body);
  document.body.append(el);
  document.body.classList.add("rt-lightbox-open");
  rtLightboxKey = (ev) => { if (ev.key === "Escape") rtCloseLightbox(); };
  document.addEventListener("keydown", rtLightboxKey);
  el.querySelector(".rt-lightbox-close").focus();
}
globalThis.piRouteModules?.register("rt-transcript", {});


function rtLazyFold(attrs, summary, body, flags, key) {
  const open = !!(ui.rt.openFolds || {})[key];
  let loaded = false;
  const content = h("div", { class: "rt-lazy-body" });
  const load = () => { if (!loaded) { loaded = true; content.append(body()); } };
  const fold = h("details", { ...attrs, open, "data-rt-fold": key, ontoggle: ev => {
    (ui.rt.openFolds ||= {})[key] = ev.currentTarget.open;
    if (ev.currentTarget.open) load();
  } }, summary, flags, content);
  if (open) load();
  return fold;
}

/** A session gallery is metadata-only until its current/neighbor images are displayed. */
let rtImageGalleryGeneration = 0;
/** 消息里能点开放大的图：记下它在查看器里的条目，打开查看器时直接把页面上已经显示的图都带上 */
function rtGalleryMark(el, item) { el.dataset.rtGallery = ""; el.rtGalleryItem = item; return el; }
/** 入口里已经显示出来的缩略图地址：查看器先用它垫着，清晰图到了再换 */
function rtGalleryThumb(el) {
  const img = el?.matches?.("img") ? el : el?.querySelector?.("img");
  return img && img.complete && img.naturalWidth ? img.currentSrc || img.src : undefined;
}
function rtGalleryKey(item) { return `${item.key || ""}|${rtGalleryResource(item)}`; }
/**
 * 页面上已经显示的会话图片（按消息顺序）：生成图、查看过的图、上传的附件、消息里的图片缩略图与 Markdown 图。
 * 只在已渲染的消息行里找；折叠的过程组、没加载的更早消息由图片目录补齐。
 */
function rtShownImages(box, sid) {
  const out = [], seen = new Set();
  for (const el of box.querySelectorAll('.rt-row[data-ev-key] :is([data-rt-gallery], .file-chip-image[data-file-path], .md-inline-image[data-md-img-src])')) {
    if (el.closest('.file-preview-doc')) continue;
    const row = el.closest('.rt-row[data-ev-key]');
    let item = el.rtGalleryItem;
    if (!item && el.matches('.file-chip-image')) {
      const path = el.getAttribute('data-file-path');
      if (!/\.(png|jpe?g|gif|webp)$/i.test(path) || typeof fileImageUrl !== 'function') continue;
      let hints; try { hints = JSON.parse(el.getAttribute('data-file-hints') || 'null') || undefined; } catch { hints = undefined; }
      const context = { sessionId: sid };
      item = { src: fileImageUrl(path, context, 'view', hints), original: fileImageUrl(path, context, undefined, hints), name: path.split('/').pop(), kind: 'file', path, ...(hints?.length ? { hints } : {}) };
    } else if (!item) {
      const src = el.getAttribute('data-md-img-src');
      item = { src, original: src, name: el.getAttribute('data-md-img-name') || _t('图片') };
    }
    item = { ...item, key: row.dataset.evKey, seq: Number(row.dataset.evSeq), thumb: rtGalleryThumb(el) };
    const id = rtGalleryKey(item);
    if (seen.has(id)) continue;
    seen.add(id); out.push(item);
  }
  return out;
}
/** 会话图片目录：同一会话、消息没变时复用上一次的结果（再次点开不用重新扫整个会话）；失败不留缓存 */
let rtImageIndexMemo = null;
function rtImageIndex(sid) {
  const sig = `${sid}|${ui.rt.total ?? ''}|${ui.rt.events?.at(-1)?.seq ?? ''}`;
  if (rtImageIndexMemo?.sig !== sig) {
    const promise = api(`/api/runtime-sessions/${encodeURIComponent(sid)}/image-index`);
    rtImageIndexMemo = { sig, promise };
    promise.catch(() => { if (rtImageIndexMemo?.promise === promise) rtImageIndexMemo = null; });
  }
  return rtImageIndexMemo.promise;
}
function rtGalleryImage(entry, sid) {
  const base = `/api/runtime-sessions/${encodeURIComponent(sid)}`;
  let url;
  if (entry.kind === 'attachment') url = rtAttachmentUrl({ attachmentId: entry.attachmentId }, sid);
  else if (entry.kind === 'generated') url = `${base}/images/${entry.seq}`;
  else url = `${base}/file-content?path=${encodeURIComponent(entry.path)}${(entry.hints || []).map(hint => `&hint=${encodeURIComponent(hint)}`).join('')}`;
  return { ...entry, original: url, src: `${url}${url.includes('?') ? (/[?&]$/.test(url) ? '' : '&') : '?'}size=view` };
}
function rtGalleryResource(item) {
  try {
    const url = new URL(item.original || item.src, location.href);
    const path = url.searchParams.get('path');
    if (path) {
      let local = path.startsWith('file://') ? decodeURIComponent(new URL(path).pathname) : path;
      const parts = [];
      for (const segment of local.split('/')) {
        if (!segment || segment === '.') continue;
        if (segment === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
        else parts.push(segment);
      }
      return `file:${local.startsWith('/') ? '/' : ''}${parts.join('/')}`;
    }
    url.searchParams.delete('size'); url.searchParams.delete('thumbnail');
    return `${url.pathname}?${url.searchParams.toString().replace(/&$/, '')}`;
  } catch { return item.original || item.src; }
}
function rtArtifactSource(sid, item) {
  if (!sid || !item || !item.kind) return null;
  const title = ui.rt.view?.session?.title || '';
  const shared = { sessionId: sid, ...(item.name ? { name: item.name } : {}), ...(item.key ? { eventKey: item.key } : {}), ...(Number.isInteger(item.seq) && item.seq > 0 ? { eventSeq: item.seq } : {}), ...(title ? { sessionTitle: title } : {}) };
  if (item.kind === 'attachment' && item.attachmentId) return { type: 'attachment', ...shared, attachmentId: item.attachmentId };
  if (item.kind === 'generated' && Number.isInteger(item.seq)) return { type: 'generated', ...shared, seq: item.seq };
  if (item.kind === 'file' && item.path) return { type: 'file', ...shared, path: item.path, ...(item.hints?.length ? { hints: item.hints } : {}) };
  return null;
}
/** 图片放大器里的产物控件：切到哪张就绑哪张的来源，右下角一键打标。 */
function rtCollectControl(sid, item, helpers) {
  if (typeof window.piArtifactCollect?.control !== 'function') return null;
  const source = rtArtifactSource(sid, item);
  if (!source) return null;
  const kind = item.kind === 'document' ? 'document' : item.kind === 'video' ? 'video' : 'image';
  return window.piArtifactCollect.control({ kind, title: item.name || item.title || '', source, variant: 'dark', capture: helpers?.capture });
}
/** HTML 文件卡片上的「加入产物」：来源就是这张卡片所在的工具 / 消息行；同样交给 DeepSeek 打标。 */
function rtCollectFile(sid, f, trigger) {
  if (typeof window.piArtifactCollect?.quickAdd !== 'function') return;
  const row = trigger?.closest?.('.rt-row[data-ev-key]');
  const name = f.rel.split('/').pop();
  const source = { type: 'file', sessionId: sid, path: f.path, name, ...(row?.dataset.evKey ? { eventKey: row.dataset.evKey } : {}), ...(Number(row?.dataset.evSeq) ? { eventSeq: Number(row.dataset.evSeq) } : {}) };
  void window.piArtifactCollect.quickAdd({ kind: 'document', title: name, source });
}
function rtOpenSessionImages(sid, initial, trigger) {
  const row = trigger?.closest?.('.rt-row[data-ev-key]');
  const box = trigger?.closest?.('.rt-transcript');
  if (typeof openImageZoom !== 'function' || ui.view !== 'rt' || rtId() !== sid || !row || !box) return false;
  const generation = ++rtImageGalleryGeneration, gen = ui.rt.gen;
  const current = () => rtImageGalleryGeneration === generation && ui.view === 'rt' && rtId() === sid && ui.rt.gen === gen && box.isConnected;
  const entry = { ...initial, key: row.dataset.evKey, seq: Number(row.dataset.evSeq), thumb: initial.thumb || rtGalleryThumb(trigger) };
  // 先用页面上已经显示的图打开，马上就能左右滑；会话里其他图由目录在后台补齐
  const shown = rtShownImages(box, sid);
  let at = shown.findIndex(item => rtGalleryKey(item) === rtGalleryKey(entry));
  if (at < 0) { shown.push(entry); shown.sort((a, b) => a.seq - b.seq); at = shown.indexOf(entry); }
  else shown[at] = { ...shown[at], ...entry, thumb: entry.thumb || shown[at].thumb };
  const reading = sessionReadingCapture(box, false);
  ui.rt.atBottom = false;
  box.rtNavigating = true;
  async function reveal(target, restoreReading) {
    if (!current()) return;
    box.rtNavigating = true;
    const find = () => box.querySelector(`.rt-row[data-ev-key="${CSS.escape(target.key || '')}"]`);
    try {
      const anchorPresent = restoreReading && [...box.querySelectorAll('[data-ev-seq]')].some(n => Number(n.dataset.evSeq) === reading.seq);
      const grouped = [...box.querySelectorAll('.rt-steps')].some(n => n.rtStepKeys?.has(target.key));
      if (!find() && !grouped && !anchorPresent) {
        const seq = restoreReading ? reading.seq ?? target.seq : target.seq;
        const page = await api(`/api/runtime-sessions/${encodeURIComponent(sid)}/messages?after=${Math.max(0, seq - 1)}&limit=100`);
        if (!current()) return;
        if (!page.events?.length || !restoreReading && !page.events.some(e => e.key === target.key)) throw new Error(_t('消息已不可用'));
        if (typeof sessionSyncResetWindow === 'function') sessionSyncResetWindow({ kind: 'rt', id: sid });
        ui.rt.events = page.events; ui.rt.hasMoreBefore = !!page.hasMoreBefore || (page.firstSeq ?? page.events[0]?.seq) > 1;
        ui.rt.trimmedTail = page.hasMoreAfter; ui.rt.total = page.total;
        ui.rt.panelRevision = (ui.rt.panelRevision || 0) + 1;
        rtRerenderTranscript(box);
        box.querySelector('.rt-earlier')?.remove();
        if (ui.rt.hasMoreBefore) box.prepend(rtEarlierButton(_t('加载更早的记录')));
      }
      if (!current()) return;
      if (restoreReading) {
        sessionReadingRestore(box, reading);
        ui.rt.reading = sessionReadingCapture(box, false);
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
      } else {
        // Tool images can live in an unrendered, folded process group.
        const group = [...box.querySelectorAll('.rt-steps')].find(n => n.rtStepKeys?.has(target.key));
        if (group && !find()) {
          (ui.rt.openSteps ||= {})[group.dataset.stepsKey] = true;
          rtRerenderTranscript(box);
        }
        const destination = find();
        if (!destination) throw new Error(_t('消息已不可用'));
        for (let parent = destination.parentElement; parent && parent !== box; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
        for (const marked of box.querySelectorAll('.rt-image-location')) marked.classList.remove('rt-image-location');
        destination.classList.add('rt-image-location');
        box.scrollTop += destination.getBoundingClientRect().top - box.getBoundingClientRect().top - 16;
        destination.tabIndex = -1; destination.focus({ preventScroll: true });
        ui.rt.reading = sessionReadingCapture(box, false);
      }
      rtPatchNewCount();
    } finally { if (current()) box.rtNavigating = false; }
  }
  openImageZoom(shown, at, {
    closeOnNavigate: true,
    itemKey: rtGalleryKey,
    // 目录里没有的已显示图片（刚生成还没落盘的记录、外链图）由查看器按消息顺序保留
    loadItems: async () => {
      const result = await rtImageIndex(sid);
      if (!current()) throw new Error(_t('会话已切换'));
      return { items: (result.items || []).map(item => rtGalleryImage(item, sid)) };
    },
    onLocate: target => reveal(target, false),
    tagControl: (item, helpers) => rtCollectControl(sid, item, helpers),
    onClose: reason => {
      if (reason === 'navigation') { box.rtNavigating = false; return; }
      if (reason !== 'locate') void reveal(entry, true).catch(() => { if (current()) announce(_t('返回进入位置失败，请重试')); });
    }
  });
  return true;
}

/**
 * 产物里的「回到会话」：切到会话页，必要时补读目标消息所在的那一页，再滚到那条消息并高亮。
 * 会话已删除时由调用方先核对并提示；这里找不到消息就返回 false，不把页面留在空白状态。
 */
async function piRevealSessionEvent(sid, target = {}) {
  const id = String(sid || '');
  if (!id) return false;
  if (ui.view !== 'rt' || rtId() !== id) {
    const arrived = await new Promise((resolve) => {
      let timer = 0;
      const finish = (ok) => {
        if (timer) clearTimeout(timer);
        window.removeEventListener('hashchange', check);
        resolve(ok);
      };
      const check = () => { if (ui.view === 'rt' && rtId() === id) finish(true); };
      window.addEventListener('hashchange', check);
      location.hash = '#/rt/' + encodeURIComponent(id);
      check();
      timer = setTimeout(() => finish(false), 8000);
    });
    if (!arrived) return false;
  }
  let box = null;
  for (let i = 0; i < 50 && !box; i++) {
    box = document.querySelector('.rt-transcript');
    if (!box) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!box) return false;
  const key = target.key ? String(target.key) : '';
  const seq = Number(target.seq) || 0;
  const selector = key ? `.rt-row[data-ev-key="${CSS.escape(key)}"]` : seq ? `.rt-row[data-ev-seq="${seq}"]` : '';
  const find = () => selector ? box.querySelector(selector) : null;
  let destination = find();
  if (!destination && key) {
    // Tool images can live in an unrendered, folded process group.
    const group = [...box.querySelectorAll('.rt-steps')].find(n => n.rtStepKeys?.has(key));
    if (group) {
      (ui.rt.openSteps ||= {})[group.dataset.stepsKey] = true;
      rtRerenderTranscript(box);
      destination = find();
    }
  }
  if (!destination && seq > 0) {
    try {
      const page = await api(`/api/runtime-sessions/${encodeURIComponent(id)}/messages?after=${Math.max(0, seq - 1)}&limit=100`);
      if (page.events?.length) {
        if (typeof sessionSyncResetWindow === 'function') sessionSyncResetWindow({ kind: 'rt', id });
        ui.rt.events = page.events;
        ui.rt.hasMoreBefore = !!page.hasMoreBefore || (page.firstSeq ?? page.events[0]?.seq) > 1;
        ui.rt.trimmedTail = page.hasMoreAfter;
        ui.rt.total = page.total;
        ui.rt.panelRevision = (ui.rt.panelRevision || 0) + 1;
        rtRerenderTranscript(box);
        box.querySelector('.rt-earlier')?.remove();
        if (ui.rt.hasMoreBefore) box.prepend(rtEarlierButton(_t('加载更早的记录')));
      }
    } catch { /* 读取失败就按当前已渲染的消息找 */ }
    destination = find();
  }
  if (!destination) return false;
  for (let parent = destination.parentElement; parent && parent !== box; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
  for (const marked of box.querySelectorAll('.rt-image-location')) marked.classList.remove('rt-image-location');
  destination.classList.add('rt-image-location');
  box.scrollTop += destination.getBoundingClientRect().top - box.getBoundingClientRect().top - 16;
  destination.tabIndex = -1;
  destination.focus({ preventScroll: true });
  ui.rt.reading = sessionReadingCapture(box, false);
  if (typeof rtPatchNewCount === 'function') rtPatchNewCount();
  return true;
}
window.piRevealSessionEvent = piRevealSessionEvent;
