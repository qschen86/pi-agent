"use strict";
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
const RT_TURN_END_LABEL = { failed: "本轮失败", interrupted: "本轮被中断", unknown: "本轮结果未知", cancelled: "本轮已停止", completed: "本轮完成" };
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
      out[i] = { ...end, text: RT_TURN_END_LABEL[end.status] || (reason ? end.text.slice(0, end.text.length - reason.length - 1) : "本轮结束") };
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
const RT_TOPUP_TEXT = "QoderCN 没有可用用量了（套餐和加量包都用尽），升级套餐或购买加量包后再试。";
function rtQuotaRejectNotice(text) { return rtTopupLink(text) ? RT_TOPUP_TEXT : null; }
function rtStandaloneQuotaError(e) {
  if (e.kind !== "message" || e.role !== "assistant") return false;
  const text = rtErrorText(e.text);
  // Claude / Codex 的「you've hit your … limit」，以及 Antigravity 的单行系统额度告警（⚠ Individual / Third-party quota reached…）
  return /^you.ve hit your [^\n]*limit[^\n]*$/i.test(text) || /^(?:⚠\s*)?(?:[a-z]+(?:-[a-z]+)*\s+)?quota\s+(?:reached|exceeded|exhausted|limit\s+reached)\b[^\n]*$/i.test(text);
}
/** 当前未完成的一轮：只认最后一轮，自动继续只认同轮后台计划。 */
function rtRecoveryState(s = ui.rt.view?.session, events = ui.rt.events) {
  if (!s || s.sourceMode !== "platform-managed" || !["failed", "interrupted", "unknown"].includes(s.status) || rtOutgoing()) return null;
  const end = events.findLast(e => e.kind === "turn-status" && !e.subagent && !e.partial);
  if (!end || !["failed", "interrupted", "unknown"].includes(end.status)) return null;
  if (s.turns?.length && s.turns.at(-1).turnNo !== end.turnNo) return null;
  const index = events.indexOf(end);
  if (events.slice(index + 1).some(e => e.kind === "message" && e.role === "user" && !rtPlatformMessage(e))) return null;
  const start = events.findLastIndex((e, i) => i < index && (e.kind === "turn-status" || (e.kind === "message" && e.role === "user")));
  const rows = events.slice(start + 1, index + 1).filter(e => !e.subagent && (end.turnNo === undefined || e.turnNo === end.turnNo));
  const raw = [...new Set([...rows.filter(e => e.kind === "error" || rtStandaloneQuotaError(e)).map(e => e.text), end.text, s.statusReason].filter(Boolean))].join("\n");
  const plan = s.quotaResume?.turnNo === end.turnNo && Number.isFinite(Date.parse(s.quotaResume.scheduledFor)) ? s.quotaResume : null;
  // QoderCN 的额度只能靠人升级 / 充值恢复：报错里带 pricingUrl，平台不排自动续聊
  const topup = rtTopupLink(raw);
  const quota = !!plan || !!topup || RT_QUOTA_ERROR.test(raw);
  const weekly = /weekly|周/.test(raw + (plan?.window || ""));
  const title = topup ? "本轮未完成 · 额度已用尽，需要升级或充值" : quota ? `本轮未完成 · ${weekly ? "周额度已用尽" : /session limit|5 小时/i.test(raw + (plan?.window || "")) ? "当前时段额度已用尽" : "额度暂时受限"}` : (RT_TURN_END_LABEL[end.status] || "本轮未完成");
  return { end, rows, raw, plan, quota, topup, title };
}
/** 距恢复的剩余时间：小时级只到分钟，最后一小时到秒。 */
function rtRecoveryLeftText(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h > 0) return m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
  if (m > 0) return `${m} 分 ${sec % 60} 秒`;
  return `${sec} 秒`;
}
/** 自动继续的倒计时：每秒只改这一个文本节点，行被重渲染或移除后自行停表。 */
function rtRecoveryCountdown(scheduledFor) {
  const target = Date.parse(scheduledFor);
  if (!Number.isFinite(target)) return null;
  const el = h("b", { class: "rt-recovery-cd" });
  let timer = null;
  const paint = (initial) => {
    if (!initial && !el.isConnected) { if (timer) { clearInterval(timer); timer = null; } return; }
    const left = target - Date.now();
    el.textContent = left > 0 ? rtRecoveryLeftText(left) : "即将恢复";
  };
  paint(true);
  timer = setInterval(() => paint(false), 1000);
  return el;
}
function rtRecoveryCanSend(s) {
  return ui.rt.access?.control && !ui.rt.access?.draining && ui.rt.statusConfirmed !== false && !ui.rt.busy && !rtImageDraft(s.platformSessionId).pending && !s.archived && !s.conflict && !s.worktree?.removedAt && !!s.nativeSessionId;
}
/** 本设备是否开启「回合汇总模式」（默认关闭；关闭时保持原有完整消息流与恢复区样式）。 */
function rtTurnSummaryModeEnabled() {
  if (typeof window !== "undefined" && typeof window.piTurnSummaryMode?.enabled === "function") return !!window.piTurnSummaryMode.enabled();
  try { return localStorage.getItem("pi-agent:turn-summary-mode:v1") === "1"; } catch { return false; }
}

/** 额度读数显示还有额度、服务端报错却要等很久：把两边的说法和平台接下来怎么做写清楚（q = session.quotaResume，带 mismatch） */
function rtQuotaMismatchNote(q) {
  const fmt = (iso) => new Date(iso).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const reported = fmt(q.mismatch.reportedResetAt), when = fmt(q.scheduledFor);
  return q.mismatch.rechecked
    ? `额度读数与报错不一致：读数显示还有额度，但服务端仍拒绝并要等到北京时间 ${reported} 才重置；已按报错时间，北京时间 ${when} 自动继续`
    : `额度读数与报错不一致：读数显示还有额度，但服务端报错要等到北京时间 ${reported} 才重置；北京时间 ${when} 左右先试发一次，不需要你操作`;
}
function rtRecoveryRow(e, sid, time, flags) {
  const state = sid === rtId() ? rtRecoveryState() : null;
  if (!state || state.end.key !== e.key) return null;
  const s = ui.rt.view.session, q = state.plan;
  const when = q ? new Date(q.scheduledFor).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
  const capped = /不再自动继续|上限/.test(s.statusReason || "");
  const note = q ? q.mismatch ? rtQuotaMismatchNote(q) : q.known ? `预计北京时间 ${when} 恢复后自动继续` : `北京时间 ${when} 左右自动再试一次` : state.topup ? "套餐和加量包都没有可用用量了：升级套餐或购买加量包后点「立即重试」，平台不会自动继续。" : capped ? "已达到自动重试上限，不会自动继续" : "不会自动继续，可手动继续或重试";
  const topupLink = state.topup ? h("a", { class: "chip rt-recovery-topup", href: state.topup, target: "_blank", rel: "noopener noreferrer", title: "在 Qoder 升级套餐或购买加量包" }, "去升级 / 充值") : null;
  const canSend = rtRecoveryCanSend(s);
  const summaryMode = rtTurnSummaryModeEnabled();
  // 等待额度恢复时「立即重试」几乎必定再失败，不算主操作；只有计划已结束（取消/达上限）时「继续」才是下一步。
  const forward = (label, text, emphasized = false) => rtQuickReplyButton({ type: "button", class: emphasized ? "chip is-forward" : "chip", disabled: !canSend, onclick: () => {
    const current = rtRecoveryState();
    if (current?.end.key === e.key && rtRecoveryCanSend(ui.rt.view.session)) void rtComposer(ui.rt.view, text);
  } }, label);
  const retryText = "请重试刚才没有完成的这一步，已经完成的部分不用重做。";
  const continueText = "请从刚才中断的地方继续，已经完成的部分不用重做。";
  const cancel = () => rtQuickReplyButton({ type: "button", class: "chip", disabled: !!ui.rt.busy || ui.rt.statusConfirmed === false, onclick: () => void rtQuotaResumeCancel(sid) }, "取消自动继续");
  if (!summaryMode) {
    // 系统消息级：淡告警底的信息条，一行结论 + 一行计划 + 一行轻动作，不再用卡片和实心按钮抢正文的注意力。
    const countdown = q?.known && !q.mismatch ? rtRecoveryCountdown(q.scheduledFor) : null;
    return h("div", { class: `rt-row rt-recovery ${e.status}`, "data-ev-key": e.key, "data-ev-seq": String(e.seq) },
      h("div", { class: "rt-recovery-head" },
        h("span", { class: "rt-recovery-dot", "aria-hidden": "true" }, "!"),
        h("b", { class: "rt-recovery-title" }, state.title), time),
      h("p", { class: "rt-recovery-note", role: "status" },
        countdown ? [countdown, `后自动继续 · 北京时间 ${when} 恢复`] : note),
      h("div", { class: "rt-recovery-actions" },
        topupLink,
        ui.rt.access?.control ? (q ? cancel() : forward("继续", continueText, true)) : null,
        ui.rt.access?.control ? (q ? forward("立即重试", retryText) : forward("重试本轮", retryText)) : null,
        rtLazyFold({ class: "rt-recovery-details" }, h("summary", {}, "查看详情"), () => h("pre", {}, state.raw), null, `${sid}:${e.key}:recovery`)),
      flags);
  }
  const editedFiles = rtTurnEditedFiles(state.rows);
  const metaParts = [state.quota ? "额度用尽" : null, e.turnNo ? `第 ${rtDisplayTurnNo(e.turnNo)} 轮` : null].filter(Boolean);
  return h("div", { class: `rt-row rt-recovery rt-turn-card is-recovery ${e.status}`, "data-ev-key": e.key, "data-ev-seq": String(e.seq) },
    h("div", { class: "rt-tc-status" },
      h("span", { class: "rt-tc-dot warn", "aria-hidden": "true" }, "!"),
      h("b", { class: "rt-tc-state warn" }, "本轮没做完"),
      metaParts.length ? h("span", { class: "rt-tc-meta" }, `· ${metaParts.join(" · ")}`) : null),
    h("strong", { class: "rt-tc-headline" }, state.title),
    editedFiles > 0 ? h("div", { class: "rt-tc-arts" },
      h("span", { class: "rt-tc-chip" }, h("i", {}, "改动"), h("b", {}, `${editedFiles} 个文件`))) : null,
    h("div", { class: "rt-tc-ask has-decision" },
      h("p", { class: "rt-tc-ask-q", role: "status" }, note),
      topupLink || ui.rt.access?.control ? h("div", { class: "rt-recovery-actions" },
        topupLink,
        ui.rt.access?.control ? (q ? cancel() : forward("继续", continueText, true)) : null,
        ui.rt.access?.control ? forward(q ? "立即重试" : "重试本轮", retryText, !!q) : null) : null),
    rtLazyFold({ class: "rt-recovery-details" }, h("summary", {}, "查看详情"), () => h("pre", {}, state.raw), null, `${sid}:${e.key}:recovery`), flags, time);
}

/* ------------------------------ 回合收束卡片（方案 A · 结论头条） ------------------------------ */

const RT_EDIT_TOOL_RE = /^(?:edit|write|multiedit|notebookedit|edit_file|write_file|apply_patch|replace_file_content|multi_replace_file_content)$/i;
const RT_CARD_FILE_EXT_RE = /\.(md|html?|pdf|svg)$/i;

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
  if (h > 0) return m > 0 ? `${h}小时${m}分` : `${h}小时`;
  if (m > 0) return s > 0 ? `${m}分${s}秒` : `${m}分`;
  return `${s}秒`;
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
    chips.push({ kind: "deploy", tag: ok ? "已部署" : "部署", label: sha || d.title.replace(/^自动部署[：:\s]*/, ""), ok });
    break;
  }
  // 2. 截图 / 图片
  let imageCount = 0;
  for (const x of turnEvents) {
    if (x.kind === "image" && x.image?.status === "completed") imageCount++;
    else if (x.kind === "notice" && x.image?.path) imageCount++;
    else if (x.kind === "tool" && x.tool?.name === "platform_browser.receipt") imageCount++;
  }
  if (imageCount > 0) chips.push({ kind: "image", tag: "截图", label: `${imageCount} 张` });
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
    chips.push({ kind: "file", tag: ext === "html" || ext === "htm" ? "网页" : ext === "svg" ? "图示" : "文档", label: base, path: p, hints });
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
  if (!rtTurnSummaryModeEnabled()) return null;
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

/** 输入区渲染快捷回复前检查：如果最新一轮已由回合收束卡片承接按钮，则不在输入区重复渲染。 */
function rtTurnCardOwnsQuickReplies(id, key, events = ui.rt.events) {
  if (!id || !key || !Array.isArray(events)) return false;
  const target = events.find(e => e.key === key && e.kind === "message" && e.role === "assistant");
  return !!target && !!rtTurnCardData(target, id, events);
}

/* ------------------------------ 界面体检状态卡 ------------------------------ */
/**
 * 一次体检一张卡，同一个事件 key 就地更新：已启动 / 进度 → 出报告后变成结果。数据由平台读运行记录生成，不是模型转述。
 * 卡里先给「检查内容结构」：页面 × 尺寸主题 × 状态的检查矩阵（每格 未查 / 已拍 / 通过 / 未通过 / 不适用）和 25 条规范的色块；
 * 完整版（点格子看截图、规范逐条名称与结论）在底部面板里（runtime-detail.js 的 rtInspectionOpen）。
 */
const RT_INSPECTION_STATES = { initial: "首屏", scrolled: "滚动", keyboard: "键盘弹起", "overlay-open": "浮层打开", "overlay-closed": "浮层关闭", "component-hidden": "组件隐藏", "navigation-return": "返回", loading: "加载中", empty: "空态", error: "错误态" };
/** 矩阵表头用的两字简称（完整名放在格子的 aria-label / title 里） */
const RT_INSPECTION_STATE_SHORT = { initial: "首屏", scrolled: "滚动", keyboard: "键盘", "overlay-open": "浮开", "overlay-closed": "浮关", "component-hidden": "隐藏", "navigation-return": "返回", loading: "加载", empty: "空态", error: "错误" };
// 报告有没有交付，和应用本身过没过，是两件事：报告一出来就是「已交付」，后半句才是应用的结论（失败的体检报告照样是一份有效报告）
const RT_INSPECTION_VERDICT = { passed: ["ok", "✓", "报告已交付 · 应用通过"], failed: ["bad", "✕", "报告已交付 · 应用未通过"], partial: ["warn", "!", "报告已交付 · 仍有未验证范围"] };
const RT_INSPECTION_CELL = { todo: ["○", "未查"], shot: ["●", "已拍"], passed: ["✓", "通过"], failed: ["✕", "未通过"], na: ["–", "不适用"] };
const RT_INSPECTION_RULE_GROUPS = [["原则", id => /^PR-/.test(id)], ["检查项", id => /^PB-/.test(id)], ["模式", id => /^PT-/.test(id)], ["token / 风格", id => id === "TOKENS" || id === "APP-STYLE"]];
const rtInspectionTheme = t => t === "dark" ? "夜" : "浅";
const rtInspectionRouteLabel = (route, routes) => {
  if (route === "/") return "首页";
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
const rtInspectionCellLabel = (x, route) => `${route} · ${x.viewport.split("x")[0]} ${x.theme === "dark" ? "夜间" : "浅色"} · ${RT_INSPECTION_STATES[x.state] || x.state}：${RT_INSPECTION_CELL[x.s]?.[1] || x.s}`;
/** 图例 + 计数：用户一眼看懂格子颜色，并知道还剩多少没查 */
function rtInspectionLegend(c) {
  const n = rtInspectionCounts(c);
  return h("div", { class: "rt-insp-legend", "aria-label": "格子含义" },
    ...["todo", "shot", "passed", "failed", "na"].filter(k => k !== "na" || n.na).map(k => h("span", { class: `rt-insp-lg is-${k}` }, h("i", { "aria-hidden": "true" }, RT_INSPECTION_CELL[k][0]), `${RT_INSPECTION_CELL[k][1]} ${n[k]}`)));
}
/** 流内的紧凑检查矩阵：行 = 尺寸 × 主题，列 = 状态；整块可点，打开完整面板 */
function rtInspectionStrip(c, route, open) {
  const { combos, states, cell } = rtInspectionGrid(c, route);
  const head = h("div", { class: "rt-insp-row is-head", "aria-hidden": "true" }, h("span", { class: "rt-insp-rowlabel" }), ...states.map(st => h("span", { class: "rt-insp-hd" }, RT_INSPECTION_STATE_SHORT[st] || st)));
  const rows = combos.map(k => h("div", { class: "rt-insp-row", role: "row" },
    h("span", { class: "rt-insp-rowlabel", role: "rowheader" }, `${k.viewport.split("x")[0]} ${rtInspectionTheme(k.theme)}`),
    ...states.map(st => {
      const x = cell(k.viewport, k.theme, st) || { s: "na", viewport: k.viewport, theme: k.theme, state: st };
      return h("span", { class: `rt-insp-cell is-${x.s}`, role: "cell", title: rtInspectionCellLabel(x, route), "aria-label": rtInspectionCellLabel(x, route) }, RT_INSPECTION_CELL[x.s][0]);
    })));
  return h("div", { class: "rt-insp-strip", role: "table", "aria-label": `${route} 检查矩阵`, onclick: open }, head, ...rows);
}
/** 25 条规范按层分组的色块；名称与逐条结论在面板里 */
function rtInspectionRuleBlocks(c) {
  const items = c.ruleItems || [];
  const groups = RT_INSPECTION_RULE_GROUPS.map(([name, test]) => ({ name, items: items.filter(r => test(r.id)) })).filter(g => g.items.length);
  return h("div", { class: "rt-insp-rules", role: "group", "aria-label": "规范逐条结论" },
    ...groups.map(g => h("div", { class: "rt-insp-rulegroup" }, h("span", { class: "rt-insp-rulename" }, `${g.name} ${g.items.length}`),
      h("span", { class: "rt-insp-blocks" }, ...g.items.map(r => h("i", { class: `rt-insp-block is-${r.s}`, title: `${r.id} ${r.title}：${RT_INSPECTION_CELL[r.s]?.[1] || r.s}`, "aria-label": `${r.id} ${r.title}：${RT_INSPECTION_CELL[r.s]?.[1] || r.s}` }))))));
}
/** 结果区：三个数、没查到的、问题清单（全部要点在面板，流内只列前 3 个） */
function rtInspectionResult(c, sid, { all = false } = {}) {
  const r = c.result;
  const issues = r.findings.Critical + r.findings.Major + r.findings.Minor + r.findings.Suggestion;
  const n = rtInspectionCounts(c);
  const stat = (num, label, cls = "") => h("div", { class: `rt-insp-stat ${cls}` }, h("b", {}, num), h("span", {}, label));
  const unverified = n.todo + n.shot;
  const rulesTodo = r.rulesTotal - r.rulesPassed - r.rulesFailed;
  const gaps = [];
  if (r.stopReason) gaps.push(r.stopReason);
  if (unverified > 0) gaps.push(`${unverified} 个场景未通过验证（含仅拍了截图未跑断言的）`);
  if (rulesTodo > 0) gaps.push(`${rulesTodo} 条规范未验证`);
  if (c.excluded.length) gaps.push(`${c.excluded.length} 个页面本次不检查`);
  const top = all ? r.top : r.top.slice(0, 3);
  return [
    h("div", { class: "rt-insp-stats" }, stat(`${r.scenesPassed}/${r.scenesTotal}`, "场景通过"), stat(`${r.rulesPassed}/${r.rulesTotal}`, "规范通过"), stat(String(issues), "未解决问题", issues ? "is-bad" : "")),
    gaps.length ? h("p", { class: "rt-insp-gap" }, h("b", {}, "没查到的："), gaps.join("；")) : null,
    top.length ? h("ol", { class: "rt-insp-top" }, ...top.map(f => h("li", {}, h("i", { class: `rt-insp-sev sev-${String(f.severity).toLowerCase()}` }, f.severity), h("span", {}, `${f.location ? `${f.location}：` : ""}${f.impact}`)))) : null,
    !all && issues > top.length ? h("p", { class: "rt-insp-line" }, `另有 ${issues - top.length} 个问题，点「查看详情」`) : null,
    r.reportPath && typeof openFilePreview === "function" ? h("div", { class: "rt-tc-arts" }, h("button", {
      type: "button", class: "rt-tc-chip is-link", title: `预览 ${r.reportPath}`,
      onclick: (ev) => void openFilePreview({ path: r.reportPath }, { sessionId: sid }, ev.currentTarget)
    }, h("i", {}, "报告"), h("b", {}, "打开完整体检报告"))) : null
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
  return h("div", { class: "rt-insp-tabs", role: "tablist", "aria-label": "检查的页面" }, ...c.routes.map(route => h("button", {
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
  } catch (error) { st.error = error?.message || "提交失败，请重试"; }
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
        onclick: () => { if (on) set.delete(id); else set.add(id); paint(); } }, on ? h("span", { "aria-hidden": "true" }, "✓") : null, label(id).text, must ? h("small", {}, "必选") : null);
    })));
  const paint = () => {
    const step = (e.inspection.scope || sc).step;
    let kids;
    if (step === "select") {
      const n = count();
      kids = [
        h("p", { class: "rt-insp-line" }, "勾选这次要检查的范围。勾选后会全部检完，范围越大耗时越长；25 条规范默认全部适用，不用勾选。"),
        group("页面", m.routes, st.routes, r => ({ text: r, title: r }), () => false),
        group("宽度", m.viewports.map(v => v.id), st.viewports, id => ({ text: m.viewports.find(v => v.id === id)?.label || id, title: id }), () => false),
        group("主题", m.themes, st.themes, t => ({ text: t === "dark" ? "夜间" : "浅色", title: t }), () => false),
        group("状态", m.states.map(s => s.id), st.states, id => ({ text: RT_INSPECTION_STATES[id] || id, title: id }), id => !!m.states.find(s => s.id === id)?.required),
        m.unavailable.length ? h("div", { class: "rt-insp-grp" }, h("span", { class: "rt-insp-grp-h" }, "无法检（不可勾选）"),
          h("ul", { class: "rt-insp-na-list" }, ...m.unavailable.map(u => h("li", {}, h("b", {}, RT_INSPECTION_STATES[u.id] || u.id), `：${u.reason}`)))) : null,
        st.error ? h("p", { class: "rt-insp-ask-err", role: "alert" }, st.error) : null,
        h("button", { type: "button", class: "btn primary rt-insp-go", disabled: st.busy || n === 0,
          onclick: () => rtInspectionScopeSubmit(e, sid, { action: "select", selection: { routes: [...st.routes], viewports: [...st.viewports], themes: [...st.themes], states: [...st.states] } }, st, paint) },
          st.busy ? "提交中…" : n ? `开始体检（${n} 个场景）` : "至少每组选一项")
      ];
    } else if (step === "selected") {
      const s = (e.inspection.scope || sc).selection;
      kids = [h("p", { class: "rt-insp-line" }, s ? `已提交：${s.routes.length} 个页面 · ${s.viewports.length} 种宽度 · ${s.themes.length} 种主题 · ${s.states.map(x => RT_INSPECTION_STATES[x] || x).join("、")}` : "已提交"),
        h("p", { class: "rt-insp-hint" }, "正在生成检查计划，稍后在这里确认规范适用性。")];
    } else if (step === "rules") {
      const rules = (e.inspection.scope || sc).rules || [], na = rules.filter(r => !r.applicable), yes = rules.length - na.length;
      kids = [
        h("p", { class: "rt-insp-line" }, h("b", {}, `规范适用性：${yes} 条适用 · ${na.length} 条不适用`), "。核对没问题就确认；确认后清单才会锁定，锁定后不能改。"),
        na.length ? h("ul", { class: "rt-insp-na-list" }, ...na.map(r => h("li", {}, h("b", {}, r.id), ` ${r.title}：${r.reason || "不适用"}${r.auto && !/自动/.test(r.reason || "") ? "（按勾选范围自动判定）" : ""}`))) : h("p", { class: "rt-insp-hint" }, "没有不适用的规范。"),
        st.error ? h("p", { class: "rt-insp-ask-err", role: "alert" }, st.error) : null,
        h("button", { type: "button", class: "btn primary rt-insp-go", disabled: st.busy,
          onclick: () => rtInspectionScopeSubmit(e, sid, { action: "confirm-rules", rulesDigest: (e.inspection.scope || sc).rulesDigest }, st, paint) }, st.busy ? "提交中…" : "确认规范适用性，开始锁定")
      ];
    } else kids = [h("p", { class: "rt-insp-line" }, "已确认，正在锁定清单并开始检查。")];
    body.replaceChildren(...kids.filter(Boolean));
  };
  paint();
  const step = sc.step;
  const title = step === "select" ? "请勾选体检范围" : step === "rules" ? "请确认规范适用性" : "体检范围已确认";
  const section = h("section", { class: "rt-turn-card rt-insp-card rt-insp-scope-card", "aria-label": "体检范围", "data-insp-phase": "scoping", "data-insp-key": e.key },
    h("div", { class: "rt-tc-status" },
      h("span", { class: "rt-tc-dot run", "aria-hidden": "true" }, step === "select" || step === "rules" ? "☑" : "…"),
      h("b", { class: "rt-tc-state run" }, title),
      h("span", { class: "rt-tc-meta" }, `· ${c.routes.length} 个页面`),
      h("span", { class: "rt-tc-badge", title: "你在卡片上的选择由平台记录，模型不能替你勾选" }, "平台记录")),
    body);
  return h("div", { "data-ev-key": e.key, "data-ev-seq": String(e.seq), class: "rt-row assistant has-turn-card" }, section, ctx.flags, h("div", { class: "rt-row-meta" }, ctx.time, ctx.meta));
}
function rtInspectionCard(e, sid, ctx) {
  const c = e.inspection;
  if (c.phase === "scoping" && c.scope) return rtInspectionScopeCard(e, sid, ctx);
  const done = c.phase === "done" && c.result;
  const [tone, glyph, title] = done ? c.result.stopReason ? ["warn", "!", "体检未完成"] : RT_INSPECTION_VERDICT[c.result.verdict] || RT_INSPECTION_VERDICT.partial : ["run", "…", "体检进行中"];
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
    h("summary", {}, `本次不检查的页面（${c.excluded.length}）`, h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
    () => h("ul", {}, ...c.excluded.map(x => h("li", {}, h("code", {}, x.route), h("span", {}, x.reason || "未写原因")))), null, `${sid}:${e.key}:excluded`) : null;
  const section = h("section", { class: "rt-turn-card rt-insp-card", "aria-label": "界面体检", "data-insp-phase": c.phase, "data-insp-key": e.key },
    h("div", { class: "rt-tc-status" },
      h("span", { class: `rt-tc-dot ${tone}`, "aria-hidden": "true" }, glyph),
      h("b", { class: `rt-tc-state ${tone}` }, title),
      h("span", { class: "rt-tc-meta" }, done ? `· ${c.routes.length} 个页面` : `· 按勾选范围 · ${c.routes.length} 个页面`), // 出结果后标题多了「报告已交付」，范围写在下面的「检查内容」里，这一行留给结论
      h("span", { class: "rt-tc-badge", title: "由平台读取检查记录生成，不是模型转述" }, "平台核对")),
    h("p", { class: "rt-insp-scope" }, h("b", {}, "检查内容："), `${c.routes.length} 个页面 · ${(c.scenes || []).length} 个场景格（${n.na ? `${n.na} 个不适用` : "全部适用"}）· ${(c.ruleItems || []).length} 条规范`),
    done ? null : h("div", { class: "rt-insp-progress", role: "progressbar", "aria-label": "已检查场景", "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(have) }, bar),
    done ? null : h("p", { class: "rt-insp-line" }, `已检查 ${have} / ${total} 个场景 · 通过 ${n.passed} · 未通过 ${n.failed}`),
    body,
    h("div", { class: "rt-insp-sec" }, h("span", { class: "rt-insp-sechead" }, "规范（逐条结论）"), done ? null : h("span", { class: "rt-insp-hint" }, "出报告后逐条定格")),
    rtInspectionRuleBlocks(c),
    ...(done ? rtInspectionResult(c, sid) : []),
    h("button", { type: "button", class: "rt-insp-more", onclick: open }, "查看详情：点格子看截图、规范逐条结论", h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
    excluded);
  // 记录这张卡是否在屏幕里：在屏幕里时输入框上方的窄条自动让位（runtime-detail.js 的 rtInspectionSync）
  if (typeof rtInspectionWatch === "function") rtInspectionWatch(section, e.key);
  return h("div", { "data-ev-key": e.key, "data-ev-seq": String(e.seq), class: "rt-row assistant has-turn-card" }, section, ctx.flags, h("div", { class: "rt-row-meta" }, ctx.time, ctx.meta));
}

function rtTurnCardRow(e, sid, card, time, meta, flags, copy) {
  const attrs = { "data-ev-key": e.key, "data-ev-seq": String(e.seq) };
  const statusParts = [
    card.turnNo ? `第 ${card.turnNo} 轮` : null,
    card.durationText || null,
    card.editedFiles > 0 ? `改了 ${card.editedFiles} 个文件` : null
  ].filter(Boolean);
  const arts = card.artifacts.length ? h("div", { class: "rt-tc-arts" }, ...card.artifacts.map((a) => {
    if (a.kind === "file" && typeof openFilePreview === "function") {
      return h("button", {
        type: "button", class: "rt-tc-chip is-link", title: `预览 ${a.path}`,
        onclick: (ev) => void openFilePreview({ path: a.path, hints: a.hints }, { sessionId: sid }, ev.currentTarget)
      }, h("i", {}, a.tag), h("b", {}, a.label));
    }
    return h("span", { class: `rt-tc-chip${a.ok ? " is-ok" : ""}` }, h("i", {}, a.tag), h("b", {}, a.label));
  })) : null;
  const actionGroup = card.isLatest && typeof rtTurnCardQuickReplies === "function" ? rtTurnCardQuickReplies(sid, e.key) : null;
  const askBox = actionGroup ? h("div", { class: `rt-tc-ask${card.decision ? " has-decision" : " is-next"}` },
    h("div", { class: "rt-tc-ask-k" }, card.decision ? "⚑ 要你决定" : "下一步"),
    card.decision ? h("p", { class: "rt-tc-ask-q" }, card.decision) : null,
    actionGroup) : null;
  const mdBody = rtMarkdown(e.text, { sessionId: sid, streaming: false });
  let moreSection = null;
  if (card.isLong) {
    const foldKey = `${sid}:${e.key}:turn-card`;
    const isOpen = !!ui.rt.folds?.[foldKey];
    const closedLabel = `展开完整说明 · 约 ${card.lineCount} 行`;
    const lbl = h("span", { class: "rt-tc-toggle-lbl" }, isOpen ? "收起完整说明" : closedLabel);
    const wrap = h("div", { class: `rt-tc-more${isOpen ? " is-open" : ""}`, "data-fold-key": foldKey },
      h("div", { class: "rt-tc-clip" }, mdBody),
      h("button", {
        type: "button", class: "rt-tc-toggle", "aria-expanded": isOpen ? "true" : "false",
        onclick: (ev) => {
          const next = wrap.classList.toggle("is-open");
          (ui.rt.folds ||= {})[foldKey] = next;
          ev.currentTarget.setAttribute("aria-expanded", next ? "true" : "false");
          lbl.textContent = next ? "收起完整说明" : closedLabel;
        }
      }, lbl, h("span", { class: "rt-tc-caret", "aria-hidden": "true" }, "›")));
    moreSection = wrap;
  } else {
    moreSection = h("div", { class: "rt-tc-more is-inline" }, h("div", { class: "rt-tc-inline-body" }, mdBody));
  }
  return h("div", { ...attrs, class: "rt-row assistant has-turn-card" },
    h("section", { class: "rt-turn-card", "aria-label": "本轮结果摘要" },
      h("div", { class: "rt-tc-status" },
        h("span", { class: "rt-tc-dot ok", "aria-hidden": "true" }, "✓"),
        h("b", { class: "rt-tc-state ok" }, "已完成"),
        statusParts.length ? h("span", { class: "rt-tc-meta" }, `· ${statusParts.join(" · ")}`) : null,
        h("span", { class: "rt-tc-badge", title: "由轻量模型根据本轮回复提炼，下方可一键查看完整原文" }, "摘要")),
      h("p", { class: "rt-tc-headline" }, card.headline),
      arts,
      askBox,
      moreSection),
    flags,
    h("div", { class: "rt-row-meta" }, copy(e.text), time, meta));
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
  return turn?.displayTurnNo ?? ui.rt.events?.find(e => e.turnNo === turnNo && e.displayTurnNo)?.displayTurnNo ?? turnNo;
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
      return n ? `补载界面记忆 ${n}` : "补载界面记忆";
    }
    if (inj) {
      const rules = inj.rules?.length || 0;
      if (inj.count > 0) return `记忆 ${inj.count}${rules ? `（${rules} 强约束）` : ""}`;
      return `记忆索引${inj.onDemand !== undefined ? ` ${inj.onDemand}` : ""}`;
    }
    const m = /记忆：(\d+)\s*条/.exec(text);
    const r = /其中\s*(\d+)\s*条强约束/.exec(text);
    if (m) return `记忆 ${m[1]}${r ? `（${r[1]} 强约束）` : ""}`;
    return "公共记忆";
  }
  if (key.startsWith("platform-design:")) return text.includes("已提醒") ? "设计规范提醒" : "设计规范";
  if (key.startsWith("platform-skill:")) {
    const names = text.replace(/^已载入平台技能：/, "").trim();
    return names ? `技能 ${names}` : "平台技能";
  }
  return text || "上下文";
}
function rtContextItemTitle(item) {
  const key = String(item.key || "");
  if (item.injection?.label) return item.injection.label;
  if (key.startsWith("platform-memory:")) return "平台公共记忆";
  if (key.startsWith("platform-design:")) return "平台设计规范";
  if (key.startsWith("platform-skill:")) return "平台技能";
  return "平台上下文";
}
function rtContextInjectionRow(e, sid, { time, flags }) {
  const items = e.contextGroups || [e];
  const parts = items.map(rtContextItemSummary);
  const label = `本轮上下文 · ${parts.join(" · ")}`;
  const totalChars = items.reduce((sum, item) => sum + (item.injection?.text ? Array.from(item.injection.text).length : 0), 0);
  return h("section", { "data-ev-key": e.key, "data-ev-seq": String(e.seq), class: "rt-row rt-system-message rt-context-notice", "aria-label": "本轮载入上下文" },
    rtLazyFold({ class: "rt-context-fold" },
      h("summary", { class: "rt-context-pill", "aria-label": `${label}，展开或收起明细` },
        h("span", { class: "rt-context-dot", "aria-hidden": "true" }),
        h("span", { class: "rt-context-text" }, label),
        h("span", { class: "rt-system-caret", "aria-hidden": "true" }, "›")),
      () => h("div", { class: "rt-context-panel" },
        h("div", { class: "rt-context-panel-head" },
          h("span", { class: "muted small" }, `共载入 ${items.length} 项平台上下文${totalChars ? ` · 约 ${totalChars.toLocaleString("zh-CN")} 字` : ""}`),
          time),
        ...items.map((item) => {
          const chars = item.injection?.text ? Array.from(item.injection.text).length : 0;
          const metaParts = [
            chars ? `${chars.toLocaleString("zh-CN")} 字` : "",
            item.injection?.onDemand ? `按需索引 ${item.injection.onDemand} 条` : ""
          ].filter(Boolean);
          return h("div", { class: "rt-context-item" },
            h("div", { class: "rt-context-item-head" },
              h("strong", {}, rtContextItemTitle(item)),
              metaParts.length ? h("span", { class: "muted small" }, metaParts.join(" · ")) : null),
            h("p", { class: "rt-context-item-desc" }, item.text || ""),
            item.injection?.text ? h("details", { class: "rt-context-raw" },
              h("summary", {}, "查看注入原文"),
              h("pre", { class: "rt-context-raw-body" }, item.injection.text)) : null);
        }),
        flags), null, `${sid}:${e.key}:context`));
}
function rtBlocks(events, group = true) {
  const out = [];
  const checks = new Map();
  const background = new Map();
  const contexts = new Map();
  const recovery = rtRecoveryState();
  // 同一次部署结果可能同时有时间线与平台系统事件两条：只画一行
  const hidden = rtDeploymentNoticeDuplicates(events);
  const remediationParents = new Set(events.filter(e => e.remediation).map(e => e.remediation.afterTurnNo));
  for (const e of rtTurnEndRows(rtThinkingFirst(events))) {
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
      const key = e.turnNo;
      const existing = checks.get(key);
      if (existing) { existing.enforcementGroups.push(e); continue; }
      const combined = { ...e, enforcementGroups: [e] };
      checks.set(key, combined);
      out.push({ event: combined });
      continue;
    }
    const last = out[out.length - 1];
    if (group && RT_STEP_KINDS.has(e.kind)) {
      if (last && last.steps && last.turnNo === e.turnNo) last.steps.push(e);
      else out.push({ steps: [e], turnNo: e.turnNo });
    } else out.push({ event: e });
  }
  // 补救指令属于上一轮检测；只有明确的相邻轮次且上一轮失败时才合并。
  for (let i = out.length - 1; i >= 0; i--) {
    const feedback = out[i].event;
    if (!rtEnforcementFeedback(feedback) || feedback.turnNo === undefined) continue;
    const check = checks.get(feedback.turnNo - 1);
    if (!check?.enforcementGroups.some(x => x.enforcement.phase === "failed")) continue;
    check.enforcementGroups.push(feedback);
    out.splice(i, 1);
  }
  // 校验通常晚于结束事件到达；先归组再关联，也兼容历史记录的相反顺序。
  const ends = new Map(out.filter(b => b.event?.kind === "turn-status" && b.event.turnNo !== undefined).map(b => [b.event.turnNo, b]));
  const merged = out.filter(b => {
    const e = b.event, end = e?.kind === "notice" && e.enforcementGroups && ends.get(e.turnNo);
    if (!end) return true;
    end.event = { ...end.event, enforcementGroups: e.enforcementGroups };
    return false;
  });
  // 已由「回合收束卡片」展示完成态的正常轮次，去掉紧跟其后的纯文字「本轮完成」分割线（含强约束校验的保留）。
  if (!rtTurnSummaryModeEnabled()) return merged;
  const sid = typeof rtId === "function" ? rtId() : "";
  const cardTurns = new Set();
  for (const b of merged) {
    if (b.event?.kind === "message" && b.event.role === "assistant" && rtTurnCardData(b.event, sid, events)) {
      if (b.event.turnNo !== undefined) cardTurns.add(b.event.turnNo);
    }
  }
  return merged.filter((b, idx) => {
    const e = b.event;
    if (!e || e.kind !== "turn-status" || e.status !== "completed" || e.enforcementGroups?.length || e.cacheStats || e.contextStats) return true;
    if (e.turnNo !== undefined && cardTurns.has(e.turnNo)) return false;
    const prev = idx > 0 ? merged[idx - 1]?.event : null;
    if (prev?.kind === "message" && prev.role === "assistant" && rtTurnCardData(prev, sid, events)) return false;
    return true;
  });
}
/** 用源事件定位合并块，确保增量更新可以替换已有结束行。 */
function rtBlockEvents(b) { return b.steps || b.event?.backgroundGroups || (b.event?.enforcementGroups ? [b.event, ...b.event.enforcementGroups] : [b.event]); }
/** 块级复用键与内容签名：窗口滑移重投影时复用未变化的 DOM 节点，避免整段清空导致滚动区高度归零与滚动条闪动。 */
function rtBlockKey(b) {
  if (b.steps && b.steps.length > 1) return `steps:${b.steps[0].key}`;
  const e = b.event || b.steps?.[0];
  return e ? `ev:${e.key}` : "";
}
function rtBlockSignature(b, sid = rtId(), box = null) {
  const key = rtBlockKey(b);
  if (b.steps && b.steps.length > 1) return JSON.stringify([key, sid, b.steps]);
  const e = b.event || b.steps?.[0];
  if (!e) return key;
  let extra = null;
  if (sid === (typeof rtId === "function" ? rtId() : "")) {
    if (e.kind === "turn-status") {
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
  return JSON.stringify([key, sid, e, extra]);
}
/** sid：消息所属的会话（文件预览按它读取）；默认是当前打开的会话 */
function rtBlockNode(b, sid = rtId(), box = null) {
  const node = b.event ? rtEventRow(b.event, sid) : b.steps.length === 1 ? rtEventRow(b.steps[0], sid) : rtStepsGroup(b.steps, sid);
  if (node) {
    node.rtBlockKey = rtBlockKey(b);
    node.rtBlockSig = rtBlockSignature(b, sid, box);
  }
  return node;
}
/** 一块过程：默认收起，摘要写明工具调用与思考的次数；展开状态按块记住 */
function rtStepsGroup(steps, sid = rtId()) {
  const key = steps[0].key;
  const tools = steps.filter((x) => x.kind === "tool");
  const thinking = steps.filter((x) => x.kind === "reasoning").length;
  const running = tools.some((x) => { const t = x.tool || {}; return !(t.status === "completed" || t.status === "failed" || t.status === "declined" || typeof t.exitCode === "number"); });
  const failed = tools.filter((x) => { const t = x.tool || {}; return t.status === "failed" || t.status === "declined" || (typeof t.exitCode === "number" && t.exitCode !== 0); }).length;
  const names = new Map();
  for (const x of tools) { const n = (x.tool && x.tool.name) || "工具"; names.set(n, (names.get(n) || 0) + 1); }
  // 折叠摘要里的工具种类清单全量列出（含各自次数），由 CSS 换行展示，不再截成前三种。
  const nameText = [...names].map(([n, c]) => c > 1 ? `${n} ×${c}` : n).join("、");
  const parts = [tools.length ? `${tools.length} 次工具调用` : null, thinking ? `${thinking} 段思考` : null].filter(Boolean);
  const open = !!(ui.rt.openSteps || {})[key];
  const last = steps[steps.length - 1];
  const time = last.occurredAt ? h("time", { class: "rt-time", datetime: last.occurredAt, title: rtTime(last.occurredAt) }, new Date(last.occurredAt).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" })) : null;
  const body = h("div", { class: "rt-steps-body" });
  let loaded = false;
  const load = () => { if (!loaded) { loaded = true; body.append(...steps.map(x => rtEventRow(x, sid))); } };
  if (open) load();
  const group = h("details", {
    class: "rt-row rt-steps", "data-ev-seq": String(steps[0].seq), "data-steps-key": key, open,
    ontoggle: (ev) => { (ui.rt.openSteps ||= {})[key] = ev.currentTarget.open; if (ev.currentTarget.open) load(); }
  },
  h("summary", {},
    running ? null : h("span", { class: `rt-tool-dot ${failed ? "bad" : "ok"}`, "aria-hidden": "true" }, failed ? "!" : "✓"),
    h("span", { class: "rt-fold-title" }, "执行记录"),
    h("span", { class: "rt-steps-count" }, parts.join(" · ")),
    nameText ? h("span", { class: "rt-steps-names" }, nameText) : null,
    failed ? h("span", { class: "rt-tool-state bad" }, `${failed} 次失败`) : null,
    h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"),
    time),
  body);
  group.rtStepKeys = new Set(steps.map(e => e.key));
  return group;
}

/** 文本里的 ``` 代码块按代码显示，其余按纯文本（不解释 HTML / Markdown）。
 *  从待办发起会话的首条消息：引用块收成和输入框一致的待办 chip，原文仍保留用于复制。 */
function rtText(text, sid = rtId()) {
  const source = String(text || "");
  const parsed = typeof rtNoteQuotes === "function" ? rtNoteQuotes(source) : { quotes: [], rest: source };
  // 会话绑定的待办（从待办发起时写入）：消息里的引用 chip 用它跳转到对应记录
  const noteId = parsed.quotes.length && sid === rtId() ? ui.rt?.view?.session?.noteRef?.noteId : null;
  const parts = (parsed.quotes.length ? parsed.rest : source).split(/```/);
  return [
    parsed.quotes.length ? h("div", { class: "rt-message-note-chips", "aria-label": "引用的待办与记忆" }, parsed.quotes.map((note) => rtMessageNoteChip(note, noteId))) : null,
    ...parts.map((p, i) => i % 2 ? h("div", {}, h("pre", { class: "rt-code" }, h("code", {}, p.replace(/^[a-zA-Z0-9_+-]*\n/, ""))), typeof fileCodeReferences === "function" ? fileCodeReferences(p,{sessionId:sid}) : null) : p ? h("div", { class: "rt-text" }, rtMessageSessionTextParts(p,{sessionId:sid})) : null)
  ];
}

/* ------------------------------ 加入记忆（用户消息的手动入口） ------------------------------ */

// 消息里有「记住 / 记得 / 记一下 / 牢记 / 别忘 / 以后」才给入口；非 ASCII 一律写成 \u 转义
const RT_REMEMBER_CUE = /\u8bb0\u4f4f|\u8bb0\u5f97|\u8bb0\u4e00\u4e0b|\u7262\u8bb0|\u522b\u5fd8|\u4ee5\u540e/;
const rtRememberKeys = new Map();   // 会话 id → {keys:Set, loaded:bool}：服务端记着哪些消息已手动加入
function rtRememberLabel(b, state) {
  b.textContent = { idle: "\u52a0\u5165\u8bb0\u5fc6", busy: "\u52a0\u5165\u4e2d\u2026", done: "\u2713 \u5df2\u52a0\u5165\u8bb0\u5fc6", queued: "\u2713 \u5df2\u63d0\u4ea4", fail: "\u52a0\u5165\u5931\u8d25" }[state];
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
  const b = h("button", { type: "button", class: "rt-copy-btn rt-copy rt-remember", title: "\u628a\u8fd9\u6761\u6d88\u606f\u52a0\u5165\u5e73\u53f0\u8bb0\u5fc6\uff08\u52a0\u5165\u540e\u672c\u8f6e\u7ed3\u675f\u4e0d\u518d\u81ea\u52a8\u63d0\u70bc\uff09", "data-remember-key": e.key, "data-remember-sid": sid,
    onclick: async () => {
      rtRememberLabel(b, "busy");
      try {
        const r = await api("/api/memory/public/pipeline/remember", { method: "POST", body: JSON.stringify({ sessionId: sid, key: e.key }) });
        if (!r.error) rec.keys.add(e.key);
        rtRememberLabel(b, r.error ? "fail" : r.queued ? "queued" : "done");
        if (typeof announce === "function") announce(r.error ? "\u52a0\u5165\u8bb0\u5fc6\u5931\u8d25" : "\u5df2\u52a0\u5165\u8bb0\u5fc6");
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
  return `${minutes ? `${minutes}分` : ""}${seconds % 60}秒`;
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
  const label = running ? `${running} 个后台任务进行中` : failed ? `${failed} 个后台任务失败` : stopped ? "后台任务已停止" : "后台任务已完成";
  const starts = tasks.map(t => t.startedAt).filter(at => Number.isFinite(Date.parse(at)));
  const start = starts.sort()[0];
  const end = Math.max(...tasks.map(t => Date.parse(t.endedAt)).filter(Number.isFinite), Date.parse(ended?.occurredAt || ended?.endedAt) || 0);
  const duration = start ? h("span", { class: "rt-background-duration", ...(running ? { "data-rt-background-start": start } : {}) }, `${running ? "已运行" : "耗时"} ${rtBackgroundDuration(start, running ? Date.now() : end || Date.parse(start))}`) : null;
  const fold = rtLazyFold({ class: "rt-background-fold" },
    h("summary", {}, h("span", { class: "rt-background-label" }, label), duration, h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
    () => h("div", { class: "rt-background-details" }, rows.map((row, i) => h("div", {},
      h("div", {}, tasks[i].description || row.text || tasks[i].id),
      h("span", { class: "muted" }, ({ running: ended ? "已结束" : "进行中", completed: "已完成", failed: "失败", stopped: "已停止" }[tasks[i].status] || tasks[i].status)),
      tasks[i].startedAt ? h("span", { class: "muted", ...(tasks[i].status === "running" && !ended ? { "data-rt-background-start": tasks[i].startedAt } : {}) }, `${tasks[i].status === "running" && !ended ? "已运行" : "耗时"} ${rtBackgroundDuration(tasks[i].startedAt, Date.parse(tasks[i].endedAt || ended?.occurredAt || ended?.endedAt) || Date.now())}`) : null,
      tasks[i].description && row.text ? h("div", {}, row.text) : null))), null, `${sid}:${e.key}:background`);
  const canStop = running && session?.sourceMode === "platform-managed" && ui.rt.access?.control && ui.rt.statusConfirmed !== false && !ui.rt.view?.readOnly && ["running", "waiting-input", "stopping"].includes(session.status);
  return h("section", { class: "rt-row rt-system-message rt-background", "data-ev-key": e.key, "data-ev-seq": String(e.seq), "aria-label": "后台任务" }, fold,
    canStop ? h("button", { type: "button", class: "rt-background-stop", title: "停止本轮及后台任务", disabled: !!ui.rt.busy || session.status === "stopping", onclick: () => rtInterruptSession(sid) }, ui.rt.busy === "stop" || session.status === "stopping" ? "停止中…" : "终止") : null);
}

/** Deployment results expose only their outcome and version; details stay folded. */
function rtSystemNotice(e, notice, { sid, time, flags, deployment, inline }) {
  const compact = deployment ? rtDeploymentCompact(notice) : { summary: notice.summary };
  const summary = () => h("span", { class: "rt-system-summary", title: compact.summary }, compact.summary);
  // inline：混合消息里的平台段，放在用户行内、气泡上方，不单独占一行事件（定位键留给外层用户行）
  const where = inline ? { class: "rt-system-message rt-system-compact rt-system-inline" } : { "data-ev-key": e.key, "data-ev-seq": String(e.seq), class: `rt-row rt-system-message rt-system-compact${deployment ? " rt-deployment-notice" : ""}` };
  return h("section", { ...where, "aria-label": deployment ? "自动部署通知" : notice.harness ? `平台自动消息：${notice.title}` : "强约束检查反馈" },
    rtLazyFold({ class: "rt-system-details" }, h("summary", { "aria-label": `${notice.title}，展开或收起详情` },
      h("span", { class: "rt-system-head" },
        h("span", { class: `rt-system-result ${notice.tone}` }, notice.title),
        // 部署成功的结果行也带总耗时（流程存档里读一次），和状态行、结果弹窗同一口径
        deployment && notice.tone === "ok" && compact.commit ? rtDeployNoticeTotal(compact.commit) : null,
        compact.commit ? h("span", { class: "rt-system-commit" }, `· ${compact.commit}`) : null,
        h("span", { class: "rt-system-caret", "aria-hidden": "true" }, "›")),
      deployment ? null : summary()),
      () => h("div", {},
        h("div", { class: "rt-system-actions" }, time,
          rtCopyButton(e.enforcement ? notice.detail : e.text || "", "复制", { announce: "已复制消息" }),
          deployment ? rtDeployResultClickable(h("span", {}, "查看部署过程"), notice, { sid, time: e.occurredAt }) : null),
        deployment ? rtText(notice.summary, sid) : null,
        notice.detail ? rtText(notice.detail, sid) : null,
        notice.log ? h("div", { class: "rt-system-log" }, h("span", {}, "部署日志"), rtText(notice.log, sid)) : null,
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

function rtTurnIconShield(mark) {
  const inner = mark === "ok"
    ? rtSvg("path", { d: "M6.8 10.6 9.1 13l4.2-4.6", "stroke-linecap": "round" })
    : mark === "bad"
      ? rtSvg("path", { d: "M10 6.8v4.6M10 14.3h.01", "stroke-linecap": "round" })
      : rtSvg("path", { d: "M7 10.8h6", "stroke-linecap": "round" });
  return rtSvg("svg", { viewBox: "0 0 20 22", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linejoin": "round", "aria-hidden": "true" },
    rtSvg("path", { d: "M10 1.8 18 5.2v5.8c0 5-3.4 7.7-8 9.2-4.6-1.5-8-4.2-8-9.2V5.2z" }), inner);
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
  ["本轮首调", "你发出消息后，模型第一次调用的缓存命中比例（命中 ÷ 总输入）。最能反映上一轮留下的缓存还在不在，不会被后面多步工具调用的平均值掩盖。"],
  ["本轮整轮", "本轮所有模型调用累计的命中与总输入，用来看整体成本。每一步工具调用都会重读上下文，所以总量通常是首调的数倍。"],
  ["续聊间隔", "距上一轮结束过了多久。热窗内缓存应该还活着：Claude 50 分钟，其余 runtime 5 分钟；超出热窗是自然冷缓存，不判故障。"],
  ["基线", "首调命中率的达标线：Claude / Codex / Pi ≥85%，Antigravity ≥80%。低于 30% 且多算 ≥3 万 tokens 为严重掉底，单次即告警；轻度偏低需连续 2 次。"],
  ["前缀指纹", "系统提示 + MCP 参数的哈希，缓存要命中前缀必须逐字一致。未变化＝前缀稳定；同版本内漂移＝有字段在飘；跨版本变化＝发版有意改动，重建一次属正常。"],
  ["计入条件", "第 ≥2 轮、上轮上下文 ≥3 万 tokens、同模型未压缩、距上轮结束在热窗内。不满足时只标注原因，不判好坏。"]
];

function rtCacheTipsToggle(panelId) {
  const btn = h("button", {
    type: "button", class: "rt-cert-tips-btn", "aria-expanded": "false", "aria-controls": panelId, "aria-label": "缓存统计口径说明", title: "口径说明",
    onclick: (ev) => {
      const b = ev.currentTarget;
      const panel = b.closest(".rt-cert-sec")?.querySelector(".rt-cert-tips");
      if (!panel) return;
      const open = panel.hidden;
      panel.hidden = !open;
      b.setAttribute("aria-expanded", String(open));
      b.classList.toggle("is-on", open);
    }
  }, rtTurnIconInfo(), h("span", {}, "口径"));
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
  user_prompt: "用户输入",
  memory_injection: "记忆注入",
  system_prompt: "系统提示",
  tool_output: "工具输出",
  model_input: "模型输入"
};

const RT_PRIVACY_PROFILE = {
  strict: "严格",
  balanced: "平衡",
  code: "开发",
  off: "关闭"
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
  if (v >= 1_000_000) return `${(v / 10_000).toFixed(0)} 万`;
  return `${(v / 10_000).toFixed(1).replace(/\.0$/, "")} 万`;
}

function rtTurnCacheStatusTag(cs) {
  if (!cs) return "";
  if (cs.tone === "ok") return "达标";
  if (cs.tone === "warn") return "偏低";
  if (cs.tone === "bad") return "异常";
  return ({ "first-turn": "首轮", "idle-beyond-warm-window": "已冷", "context-compacted": "压缩", "expected-version-prefix-change": "重建", "short-context": "短上下文" })[cs.skipReason] || "参考";
}

function rtTurnCacheRateText(cs) {
  if (!cs) return "";
  if (typeof cs.primaryRate === "number" && Number.isFinite(cs.primaryRate)) {
    return `${(Math.max(0, cs.primaryRate) * 100).toFixed(1)}%`;
  }
  return cs.badgeLabel || "";
}

function rtTurnEndMeta(e, time) {
  const parts = [h("span", { class: "rt-cert-label" }, e.text || RT_TURN[e.status] || "本轮结束")];
  if (e.turnNo) parts.push(h("span", {}, `第 ${rtDisplayTurnNo(e.turnNo)} 轮`));
  if (time) parts.push(time);
  return h("div", { class: "rt-cert-meta" }, parts.flatMap((part, i) => i ? [h("span", { "aria-hidden": "true" }, "·"), part] : [part]));
}

function rtEnforcementEnd(e, sid, time, flags) {
  if (e.occurredAt) time = h("time", { class: "rt-time", datetime: e.occurredAt, title: "北京时间（UTC+8）" }, new Date(e.occurredAt).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false, hour: "2-digit", minute: "2-digit" }));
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
      title: `强约束检测：${notice.summary}`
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

  const cacheRateText = rtTurnCacheRateText(cs);
  const cacheTag = rtTurnCacheStatusTag(cs);
  const cacheBadge = cs
    ? h("span", {
      class: `rt-cert-ind rt-cert-cache ${cs.tone || "neutral"}`,
      "data-jump": "cache",
      title: `缓存检测：${cacheRateText}${cacheTag ? `（${cacheTag}）` : ""} · ${cs.summary}`
    },
    h("span", { class: "rt-cert-ind-ico", "aria-hidden": "true" }, rtTurnIconBolt()),
    h("span", { class: "rt-cert-cache-val" }, cacheRateText))
    : null;

  const ctxPct = ctx?.usageRatio !== undefined ? Math.round(ctx.usageRatio * 100) : null;
  const ctxSummaryText = ctx
    ? (ctx.windowTokens
      ? `${rtFmtTokensCn(ctx.totalTokens)} / ${rtFmtTokensCn(ctx.windowTokens)}（${ctxPct}%${ctx.tone === "bad" ? " · 临近满窗" : ctx.tone === "warn" ? " · 接近上限" : ""}）`
      : `${rtFmtTokensCn(ctx.totalTokens)} tokens`)
    : "";
  const ctxDeltaText = ctx && typeof ctx.deltaTokens === "number" && Number.isFinite(ctx.deltaTokens) && ctx.deltaTokens !== 0
    ? ` · 本轮 ${ctx.deltaTokens > 0 ? "+" : "-"}${rtFmtTokensCn(Math.abs(ctx.deltaTokens))}`
    : "";
  const ctxBadge = ctx
    ? h("span", {
      class: `rt-cert-ind rt-cert-ctx ${ctx.tone || "neutral"}`,
      "data-jump": "ctx",
      title: `上下文占比：${ctxSummaryText}${ctxDeltaText}`
    },
    h("span", { class: "rt-cert-ind-ico", "aria-hidden": "true" }, rtTurnIconRing(ctx.usageRatio ?? 0.14)),
    h("span", { class: "rt-cert-ctx-short" }, rtFmtTokensShort(ctx.totalTokens)))
    : null;

  const privTone = privBypassed ? "bad" : priv ? (priv.unrestoredPlaceholders > 0 ? "warn" : "ok") : "neutral";
  const privScopeText = (priv?.scope || privGuard?.scope) === "full-proxy" ? "全链路代理" : "输入与回复";
  const privProxyReq = typeof priv?.proxyRequests === "number" ? priv.proxyRequests : typeof privGuard?.proxyRequests === "number" ? privGuard.proxyRequests : null;
  const privScopeDetail = (priv?.scope || privGuard?.scope) === "full-proxy" && privProxyReq !== null
    ? `${privScopeText} · ${privProxyReq} 次请求`
    : privScopeText;
  const privBadge = priv
    ? h("span", {
      class: `rt-cert-ind rt-cert-privacy ${privTone}`,
      "data-jump": "privacy",
      "data-rt-privacy-badge": privBypassed ? "bypassed" : "protected",
      title: privBypassed
        ? `隐私脱敏告警：${priv.bypassReason || "本轮模型请求未经过本机隐私代理"}`
        : `隐私脱敏：本轮已脱敏保护 ${priv.protectedCount} 项（${privScopeDetail}${priv.restoredCount > 0 ? ` · 已无感还原 ${priv.restoredCount} 处` : ""}${priv.unrestoredPlaceholders > 0 ? ` · ${priv.unrestoredPlaceholders} 处未还原` : ""}）`
    },
    h("span", { class: "rt-cert-ind-ico", "aria-hidden": "true" }, rtTurnIconPrivacy()),
    privBypassed
      ? h("span", { class: "rt-cert-priv-alert" }, "代理未生效")
      : [
          h("span", { class: "rt-cert-priv-text" }, "已脱敏"),
          h("span", { class: "rt-cert-count" }, String(priv.protectedCount)),
          h("span", { class: "rt-cert-priv-text" }, "项")
        ])
    : null;

  const ariaParts = [
    hasEnforce ? `强约束检测，共 ${total} 项，${notice.summary}` : null,
    cs ? `缓存检测 ${cacheRateText}（${cacheTag}），${cs.summary}` : null,
    ctx ? `上下文占用 ${ctxSummaryText}` : null,
    priv ? (privBypassed ? "隐私脱敏代理未生效" : `隐私脱敏已保护 ${priv.protectedCount} 项（${privScopeDetail}）`) : null
  ].filter(Boolean);

  let pendingJump = null;
  const summary = h("summary", {
    class: `rt-cert-summary ${state}`,
    "aria-label": `${ariaParts.join("；")}，展开或收起明细`,
    title: ariaParts.join(" · "),
    onclick: (ev) => {
      const target = ev.target instanceof Element ? ev.target.closest("[data-jump]") : null;
      pendingJump = target ? target.getAttribute("data-jump") : null;
    }
  },
  h("span", { class: "rt-cert-trigger" },
    enforceBadge,
    cacheBadge,
    ctxBadge,
    privBadge,
    h("span", { class: "rt-cert-caret", "aria-hidden": "true" }, rtTurnIconCaret())));

  const fold = rtLazyFold({ class: "rt-cert-details" }, summary, () => {
    const sections = [];
    if (hasEnforce) {
      const ruleNodes = [];
      const feedbackNodes = [];
      for (const g of e.enforcementGroups) {
        if (rtEnforcementFeedback(g)) {
          feedbackNodes.push(h("div", { class: "rt-cert-feedback" },
            h("div", { class: "rt-cert-feedback-title" }, "自动补救指令："),
            rtText(g.text, sid)));
          continue;
        }
        const check = g.enforcement;
        if (!check?.rules?.length) continue;
        const mark = check.phase === "passed" ? "ok" : check.phase === "skipped" ? "skip" : "bad";
        const glyph = mark === "ok" ? "✓" : mark === "bad" ? "!" : "−";
        for (const r of check.rules) {
          const desc = [
            r.problem ? `问题：${r.problem}` : null,
            r.fix ? `怎么改：${r.fix}` : null,
            r.note ? `原因：${r.note}` : null,
            !r.problem && !r.fix && !r.note && r.statement ? `记忆「${r.topic || "规则"}」：${r.statement}` : null
          ].filter(Boolean).join(" · ");
          ruleNodes.push(h("div", { class: "rt-cert-rule" },
            h("span", { class: `rt-cert-rule-mark ${mark}`, "aria-hidden": "true" }, glyph),
            h("div", { class: "rt-cert-rule-body" },
              h("span", {}, r.title || r.topic || "强约束项"),
              desc ? h("span", { class: `rt-cert-rule-sub${mark === "bad" ? " bad" : ""}` }, desc) : null)));
        }
      }
      sections.push(h("div", { class: "rt-cert-sec", "data-sec": "enforce" },
        h("div", { class: "rt-cert-sec-head" },
          h("span", { class: `rt-cert-ind ${enforceTone}`, "aria-hidden": "true" }, rtTurnIconShield(enforceMark)),
          h("span", {}, "强约束检测"),
          h("span", { class: `rt-cert-sec-tag ${enforceTone}` }, notice.summary),
          rtCopyButton(notice.detail, "复制", { announce: "已复制检查明细" })),
        ruleNodes.length ? h("div", { class: "rt-cert-rules" }, ruleNodes) : rtText(notice.detail, sid),
        feedbackNodes));
    }
    if (cs) {
      const detailText = cs.detail || cs.summary || "";
      const tipsId = `rt-cache-tips-${String(e.key).replace(/[^\w-]/g, "_")}`;
      const rows = detailText.split("\n").filter(Boolean).map((line) => {
        const idx = line.indexOf("：");
        if (idx > 0 && idx <= 8) {
          // 旧消息持久化的明细仍是「跨回合首调」，展示时统一成「本轮首调」
          const k = line.slice(0, idx) === "跨回合首调" ? "本轮首调" : line.slice(0, idx);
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
          h("span", {}, "缓存检测"),
          h("span", { class: `rt-cert-sec-tag ${cs.tone || "neutral"}` }, cacheTag),
          rtCacheTipsToggle(tipsId),
          rtCopyButton(detailText, "复制", { announce: "已复制缓存明细" })),
        h("div", { class: "rt-cert-cache-list" }, rows),
        h("dl", { class: "rt-cert-tips", id: tipsId, hidden: true },
          RT_CACHE_TIPS.map(([k, v]) => h("div", { class: "rt-cert-tips-row" }, h("dt", {}, k), h("dd", {}, v))))));
    }
    if (ctx) {
      const parts = Array.isArray(ctx.parts) ? ctx.parts.filter((p) => p && p.percent > 0) : [];
      const toolParts = Array.isArray(ctx.toolBreakdown) ? ctx.toolBreakdown.filter((p) => p && p.tokens > 0) : [];
      sections.push(h("div", { class: "rt-cert-sec", "data-sec": "ctx" },
        h("div", { class: "rt-cert-sec-head" },
          h("span", { class: `rt-cert-ind ${ctx.tone || "neutral"}`, "aria-hidden": "true" }, rtTurnIconRing(ctx.usageRatio ?? 0.14)),
          h("span", {}, "上下文占比"),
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
          h("div", { class: "rt-cert-ctx-tools-title" }, "工具输出构成（占上下文）"),
          toolParts.map((p) => h("div", { class: "rt-cert-ctx-row" },
            h("span", { class: "rt-cert-ctx-name" }, `${p.label} · ${p.calls} 次`),
            h("span", { class: "rt-cert-ctx-val" }, `${p.percent > 0 ? `${p.percent}%` : "<1%"} · ${rtFmtTokensCn(p.tokens)}`)))) : null,
        h("p", { class: "rt-cert-ctx-note" }, "总量来自 runtime 实测，各段占比按本会话事件字符权重估算")));
    }
    if (priv) {
      const cats = Array.isArray(priv.byCategory) ? priv.byCategory : [];
      const items = Array.isArray(priv.items) ? priv.items : [];
      const restoreTag = privBypassed
        ? "代理未生效 · 未经本机脱敏代理"
        : priv.unrestoredPlaceholders > 0
          ? `已保护 ${priv.protectedCount} 项 · ${priv.unrestoredPlaceholders} 处未还原`
          : priv.restoredCount > 0
            ? `已保护 ${priv.protectedCount} 项 · 已无感还原 ${priv.restoredCount} 处`
            : `已保护 ${priv.protectedCount} 项 · 出站静默脱敏`;
      const engineLabel = priv.engine === "node-l1+presidio" ? "Node 规则词库 + Presidio" : "纯 Node 规则 + 词库";
      sections.push(h("div", { class: "rt-cert-sec", "data-sec": "privacy" },
        h("div", { class: "rt-cert-sec-head" },
          h("span", { class: `rt-cert-ind ${privTone}`, "aria-hidden": "true" }, rtTurnIconPrivacy()),
          h("span", {}, "隐私脱敏"),
          h("span", { class: `rt-cert-sec-tag ${privTone}` }, restoreTag),
          h("span", { class: "rt-cert-sec-right" }, privScopeDetail)),
        privBypassed
          ? h("p", { class: "rt-cert-priv-warn" }, priv.bypassReason || "本轮模型请求未经过本机隐私脱敏代理，请到「设置 → 基础 → 安全 harness」检查独立 runtime 状态。")
          : null,
        cats.length ? h("div", { class: "rt-cert-priv-cats" },
          cats.map((c) => h("span", { class: "rt-cert-priv-cat" }, `${c.label} · ${c.count}`))) : null,
        items.length ? h("div", { class: "rt-cert-priv-list" },
          items.map((item) => {
            const channels = Array.isArray(item.channels)
              ? item.channels.map((ch) => RT_PRIVACY_CHANNEL[ch] || ch).join("、")
              : "";
            return h("div", { class: "rt-cert-priv-row" },
              h("span", { class: "rt-cert-priv-preview" }, item.preview || "***"),
              h("span", { class: "rt-cert-priv-arrow", "aria-hidden": "true" }, "→"),
              h("code", { class: "rt-cert-priv-token" }, item.placeholder),
              h("span", { class: "rt-cert-priv-meta" }, [item.label || null, channels || null, item.count > 1 ? `×${item.count}` : null].filter(Boolean).join(" · ")));
          })) : null,
        !privBypassed
          ? h("p", { class: "rt-cert-ctx-note" }, `${engineLabel} · 档位 ${RT_PRIVACY_PROFILE[priv.profile] || priv.profile} · 明细仅显示安全掩码，完整原值留在本机加密 Vault`)
          : null));
    } else if (privGuard) {
      sections.push(h("div", { class: "rt-cert-sec", "data-sec": "privacy" },
        h("div", { class: "rt-cert-sec-head" },
          h("span", { class: "rt-cert-ind neutral", "aria-hidden": "true" }, rtTurnIconPrivacy()),
          h("span", {}, "隐私脱敏"),
          h("span", { class: "rt-cert-sec-tag" }, "已护航 · 本轮未检出敏感信息"),
          h("span", { class: "rt-cert-sec-right" }, privScopeDetail)),
        h("p", { class: "rt-cert-ctx-note" }, `档位 ${RT_PRIVACY_PROFILE[privGuard.profile] || privGuard.profile} · 出站请求已扫描，命中敏感信息时会在回合底部自动标出「已脱敏 N 项」`)));
    }
    return h("div", { class: "rt-cert-panel" }, sections);
  }, null, `${sid}:${e.key}:certification`);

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

  const regionLabel = hasEnforce ? "本轮结束与强约束校验" : cs ? "本轮结束与缓存命中" : ctx ? "本轮结束与上下文统计" : "本轮结束与隐私脱敏";
  return h("section", { class: `rt-row rt-certified-end ${e.status || ""}`, "data-ev-key": e.key, "data-ev-seq": String(e.seq), "aria-label": regionLabel },
    rtTurnEndMeta(e, time),
    fold, flags);
}

/* ------------------------------ 上下文压缩卡 ------------------------------ */

/** 触发方式：Pi 只给三种 reason，其它一律不猜 */
const RT_COMPACTION_REASON = { manual: "手动压缩", threshold: "达到水位自动压缩", overflow: "超出窗口被迫压缩" };
/** 压缩设置的来源：用户 Pi 设置 / 平台为 DeepSeek 叠加的默认值 / Pi 默认值 */
const RT_COMPACTION_SOURCE = { settings: "Pi 设置", "platform-default": "平台 DeepSeek 默认", "pi-default": "Pi 默认" };

/** 触发原因的一句话说明；阈值口径写清是「窗口 − 预留」，没拿到窗口就不写死绝对值 */
function rtCompactionReasonText(c) {
  const reserve = Number(c.policy?.reserveTokens) || 0;
  const water = reserve > 0 ? `（模型窗口 − 预留 ${rtFmtTokensCn(reserve)} tokens）` : "（模型窗口 − 预留 tokens）";
  if (c.reason === "threshold") return `上下文涨到自动压缩水位${water}`;
  if (c.reason === "overflow") return "单次请求超出模型窗口，Pi 强制压缩";
  if (c.reason === "manual") return "用户手动触发压缩";
  return "触发原因未记录";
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
  const title = aborted ? "上下文压缩已中止" : running ? "正在压缩上下文" : "上下文已压缩";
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
      h("span", { class: "rt-cmp-bar-val" }, tokens > 0 ? rtFmtTokensCn(tokens) : "未记录"));
  };
  const afterKnown = before > 0 && after > 0;
  const compare = h("div", { class: "rt-cmp-sec" },
    h("div", { class: "rt-cmp-sec-head" }, h("span", {}, "压缩前后")),
    before > 0 || after > 0
      ? h("div", { class: "rt-cmp-bars" },
        before > 0 ? bar("压缩前", before, 100, "before") : null,
        afterKnown ? bar("压缩后", after, (after / before) * 100, "after") : null)
      : null,
    afterKnown
      ? h("p", { class: "rt-cmp-note" }, `本次省下 ${rtFmtTokensCn(before - after)} tokens（−${dropPct}%），压缩后的上下文由摘要与最近保留的原文组成`)
      : h("p", { class: "rt-cmp-note" }, running ? "压缩还没结束：压缩后大小等 Pi 报告" : before > 0 ? "压缩后大小 Pi 未记录（历史回放只落摘要与压缩前 tokens）" : "压缩前后 tokens 都未记录"));

  const p = c.policy;
  const kv = (k, v, extra) => h("div", { class: "rt-cmp-kv-row" },
    h("span", { class: "rt-cmp-kv-k" }, k),
    h("span", { class: "rt-cmp-kv-v" }, v),
    extra ? h("span", { class: "rt-cmp-kv-tag" }, extra) : null);
  const usage = c.summaryUsage || {};
  const usageTotal = Number(usage.total) || (Number(usage.input) || 0) + (Number(usage.output) || 0);
  const policy = h("div", { class: "rt-cmp-sec" },
    h("div", { class: "rt-cmp-sec-head" }, h("span", {}, "压缩策略")),
    h("div", { class: "rt-cmp-kv" },
      kv("触发", rtCompactionReasonText(c)),
      p ? kv("预留", `${rtFmtTokensCn(p.reserveTokens)} tokens`, RT_COMPACTION_SOURCE[p.source] || "") : null,
      p ? kv("近期保留", `${rtFmtTokensCn(p.keepRecentTokens)} tokens 原文不摘要`, RT_COMPACTION_SOURCE[p.source] || "") : null,
      p ? kv("自动压缩", p.enabled ? "已开启" : "已关闭") : null,
      usageTotal > 0 ? kv("摘要用量", `${rtFmtTokensCn(usageTotal)} tokens`) : null,
      c.firstKeptEntryId ? kv("保留起点", c.firstKeptEntryId) : null),
    p ? h("p", { class: "rt-cmp-note" }, "触发水位 = 模型窗口 − 预留；窗口大小由模型决定，平台没拿到具体值时不写死") : null,
    c.error ? h("p", { class: "rt-cmp-note bad" }, `压缩失败：${c.error}`) : null,
    aborted && !c.error ? h("p", { class: "rt-cmp-note bad" }, "已中止：历史上下文没有被替换，模型仍看到压缩前的内容") : null);

  const chars = Array.from(summaryText).length;
  const summaryFold = summaryText
    ? h("details", { class: "rt-cmp-summary" },
      h("summary", {},
        h("span", { class: "rt-cmp-summary-title" }, "摘要全文（压缩后模型看到的内容）"),
        h("span", { class: "rt-cmp-summary-meta" }, `${chars.toLocaleString("zh-CN")} 字`),
        h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
      h("div", { class: "rt-cmp-summary-body" },
        h("div", { class: "rt-cmp-summary-actions" }, rtCopyButton(summaryText, "复制摘要", { announce: "已复制压缩摘要" })),
        h("pre", { class: "rt-cmp-summary-text" }, summaryText)))
    : h("p", { class: "rt-cmp-note" }, running ? "压缩中：摘要还没生成" : aborted ? "已中止，没有生成新摘要" : "摘要未记录");
  const what = h("div", { class: "rt-cmp-sec" },
    h("div", { class: "rt-cmp-sec-head" }, h("span", {}, "压缩了什么")),
    summaryFold);

  return rtLazyFold({ ...attrs, class: "rt-row fold compaction" },
    h("summary", {},
      h("span", { class: `rt-cmp-dot ${state}`, "aria-hidden": "true" }, aborted ? "!" : running ? "" : "✓"),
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
const RT_POLISH_REASONS = [["intentional", "有意为之"], ["minor", "影响太小"], ["rule-change", "规范该调整"], ["other", "其他"]];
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
      window.piNotice?.show({ key: `dp-ruling:${keyOf(p)}`, tone: "ok", text: "已记为先例", note: reason === "rule-change" ? "所有页面的同类问题以后直接放行" : "这一页的同类问题以后直接放行" });
    } catch (err) {
      window.piNotice?.show({ key: `dp-ruling:${keyOf(p)}`, tone: "error", text: "没记上", note: err?.message || "稍后再试" });
    } finally { busy = false; paint(); }
  };
  const revoke = async (p, ruling) => {
    busy = true; paint();
    try {
      await api(`/api/self-heal/ui-rulings/${encodeURIComponent(ruling.id)}`, { method: "DELETE" });
      rtPolishRulings = (rtPolishRulings || []).filter((x) => x.id !== ruling.id);
      window.piNotice?.show({ key: `dp-ruling:${keyOf(p)}`, tone: "ok", text: "已撤销先例", note: "同类问题之后照常要求修" });
    } catch (err) {
      window.piNotice?.show({ key: `dp-ruling:${keyOf(p)}`, tone: "error", text: "没撤销成", note: err?.message || "稍后再试" });
    } finally { busy = false; paint(); }
  };
  function paint() {
    list.replaceChildren(...problems.map((p) => {
      const k = keyOf(p), ruling = rtPolishRulingOf(p);
      const where = [p.appId && p.appId !== "heji-web" ? p.appId : "", `#${p.route}`, p.kindLabel || p.kind].filter(Boolean).join(" · ");
      const action = ruling
        ? h("span", { class: "rt-dp-ruled" }, h("span", { class: "rt-cmp-tag ok" }, ruling.scope === "global" ? "已放行（所有页面）" : "已放行（这一页）"),
          h("button", { type: "button", class: "sh2-textbtn muted", "data-dp-revoke": "", disabled: busy, onclick: () => revoke(p, ruling) }, "撤销"))
        : picking === k
          ? h("div", { class: "rt-dp-pick" },
            h("p", { class: "rt-cmp-note" }, "为什么可以不修？选一个就记下："),
            h("div", { class: "sh2-reasons", role: "group", "aria-label": "不用修的原因" }, ...RT_POLISH_REASONS.map(([value, label]) =>
              h("button", { type: "button", class: "sh2-reason", "data-dp-reason": value, disabled: busy, onclick: () => record(p, value) }, label))),
            h("button", { type: "button", class: "sh2-textbtn muted", "data-dp-cancel": "", onclick: () => { picking = ""; paint(); } }, "取消"))
          : h("button", { type: "button", class: "sh2-textbtn", "data-dp-skip": "", disabled: busy, onclick: () => { picking = k; paint(); } }, "不用修…");
      return h("li", { "data-dp-item": "" },
        h("span", { class: "rt-dq-where" }, where),
        h("span", {}, p.detail || p.element),
        p.element && p.element !== p.detail ? h("span", { class: "rt-dq-fix" }, `位置：${p.element}`) : null,
        Array.isArray(p.combos) && p.combos.length ? h("span", { class: "rt-dq-fix" }, `出现在：${p.combos.join("、")}`) : null,
        action);
    }), ...(Number(c.more) > 0 ? [h("li", { class: "rt-dq-more" }, `还有 ${Number(c.more)} 类，改完上面这些后会再检查一遍`)] : []));
  }
  const body = () => {
    paint();
    rtLoadPolishRulings().then(paint);
    return h("div", { class: "rt-fold-body rt-cmp-body" },
      h("div", { class: "rt-cmp-sec" }, h("div", { class: "rt-cmp-sec-head" }, h("span", {}, "发现的问题")), list),
      h("p", { class: "rt-cmp-note" }, "确实不用修的，点「不用修…」记成先例：这一页同类问题以后直接放行，不用再走紧急绕过；选「规范该调整」对所有页面放行。先例可在 设置 → 自愈 →「已裁定可接受」里撤销。"),
      meta ? h("div", { class: "rt-row-meta" }, meta) : null);
  };
  return rtLazyFold({ ...attrs, class: "rt-row fold design-polish" },
    h("summary", {},
      h("span", { class: "rt-cmp-dot bad", "aria-hidden": "true" }, "!"),
      h("span", { class: "rt-fold-title" }, "界面检查"),
      h("span", { class: "rt-cmp-tag bad" }, `${problems.length + (Number(c.more) || 0)} 类问题`),
      h("span", { class: "rt-dq-headline" }, e.text || ""),
      h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"),
      time),
    body, flags, `${sid}:${e.key}`);
}

/**
 * 原型质量验收卡（v4.30 P0-d）：默认一行（结论 + 第一条原因），展开看三道检查、要修的问题和截图。
 * 数据是平台写的 designCandidate（宿主检查结果的人话摘要），截图按 runId + 文件名经设计接口读取。
 */
const RT_DQ_LAYER = { L0: "规范检查", L1: "浏览器检查", L2: "视觉评审" };
const RT_DQ_STATE = { accepted: ["ok", "已验收"], "needs-review": ["warn", "未验收"], draft: ["run", "草稿"], "ready-for-review": ["run", "待评审"], rejected: ["bad", "未通过"], superseded: ["run", "已被新版替换"] };
function rtDesignCandidateRow(e, sid = rtId(), { time, meta, flags } = {}) {
  const c = e.designCandidate || {};
  const [tone, stateText] = RT_DQ_STATE[c.state] || ["warn", "未验收"];
  const shadow = c.mode !== "enforce";
  const reasons = Array.isArray(c.reasons) ? c.reasons.filter(Boolean) : [];
  const headline = c.state === "accepted" ? "三道检查都通过" : reasons[0] || "";
  const attrs = { "data-ev-key": e.key, "data-ev-seq": String(e.seq), "data-dq": c.state || "unknown" };
  const kv = (k, v, extra, cls) => h("div", { class: "rt-cmp-kv-row" },
    h("span", { class: "rt-cmp-kv-k" }, k),
    h("span", { class: `rt-cmp-kv-v${cls ? ` ${cls}` : ""}` }, v),
    extra ? h("span", { class: "rt-cmp-kv-tag" }, extra) : null);
  const l2 = c.l2 || null;
  const layerText = (l) => {
    if (l.status === "passed") return ["通过", ""];
    if (l.status === "failed") return [l.layer === "L2" ? `有 ${Number(l.findings) || 0} 处要修` : `发现 ${Number(l.findings) || 0} 处问题`, "bad"];
    return [`没跑成${l.reason ? `：${l.reason}` : ""}`, "warn"];
  };
  const layers = (Array.isArray(c.layers) ? c.layers : []).map((l) => {
    const [text, cls] = layerText(l);
    const extra = l.layer === "L2" && l2 ? [l2.reviewer, Number.isFinite(l2.weightedScore) ? `综合 ${Number(l2.weightedScore).toFixed(1)}/5` : ""].filter(Boolean).join(" · ") : "";
    return kv(RT_DQ_LAYER[l.layer] || l.layer, text, extra, cls);
  });
  const checks = h("div", { class: "rt-cmp-sec" },
    h("div", { class: "rt-cmp-sec-head" }, h("span", {}, "三道检查")),
    h("div", { class: "rt-cmp-kv" }, ...layers),
    h("p", { class: "rt-cmp-note" }, [
      c.appId ? `应用 ${c.appId}` : "",
      c.scope === "registered" ? `设计合同 ${c.contract || "未签发"}` : "临时范围（按平台原则）",
      c.targets ? `共 ${c.targets} 个画面（方案 × 屏 × 设备 × 主题）` : "",
    ].filter(Boolean).join(" · ")));

  const items = [];
  const more = (shown, total) => total > shown ? h("li", { class: "rt-dq-more" }, `还有 ${total - shown} 处，见原型检查记录`) : null;
  const l0 = Array.isArray(c.l0) ? c.l0 : [], l1 = Array.isArray(c.l1) ? c.l1 : [];
  const l2f = l2 && Array.isArray(l2.findings) ? l2.findings : [];
  if (l0.length) items.push(h("div", { class: "rt-dq-group" }, h("div", { class: "rt-dq-group-head" }, "规范"),
    h("ul", { class: "rt-dq-list" }, ...l0.map((t) => h("li", {}, t)), more(l0.length, Number(c.l0Total) || 0))));
  if (l1.length) items.push(h("div", { class: "rt-dq-group" }, h("div", { class: "rt-dq-group-head" }, "画面"),
    h("ul", { class: "rt-dq-list" }, ...l1.map((t) => h("li", {}, t)), more(l1.length, Number(c.l1Total) || 0))));
  if (l2f.length) items.push(h("div", { class: "rt-dq-group" }, h("div", { class: "rt-dq-group-head" }, "视觉评审"),
    h("ul", { class: "rt-dq-list" }, ...l2f.map((f) => h("li", {},
      h("span", { class: "rt-dq-where" }, [f.target, f.location].filter(Boolean).join(" · ")),
      h("span", {}, f.evidence || ""),
      f.fix ? h("span", { class: "rt-dq-fix" }, `改法：${f.fix}`) : null)),
    more(l2f.length, Number(c.l2Total) || 0)),
    Number(l2.others) > 0 ? h("p", { class: "rt-cmp-note" }, `另有 ${Number(l2.others)} 条可选建议不要求修`) : null));
  const problems = items.length ? h("div", { class: "rt-cmp-sec" }, h("div", { class: "rt-cmp-sec-head" }, h("span", {}, "要修的问题")), ...items) : null;

  const shots = (Array.isArray(c.shots) ? c.shots : []).filter((s) => s && typeof s.name === "string");
  const shotUrl = (s) => `/api/design-harness/candidates/${encodeURIComponent(c.runId || "")}/shots/${encodeURIComponent(s.name)}${c.version ? `?v=${encodeURIComponent(c.version)}` : ""}`;
  const gallery = shots.map((s) => ({ src: shotUrl(s), original: shotUrl(s), name: s.label || s.name }));
  const shotSec = shots.length ? h("div", { class: "rt-cmp-sec" },
    h("div", { class: "rt-cmp-sec-head" }, h("span", {}, "截图")),
    h("div", { class: "rt-dq-shots" }, ...shots.map((s, i) => {
      const img = h("img", { src: gallery[i].src, alt: s.label || s.name, loading: "lazy", decoding: "async" });
      const btn = h("button", { type: "button", class: "rt-dq-shot", title: `查看大图：${s.label || s.name}`, "aria-label": `查看截图 ${s.label || s.name}`,
        onclick: () => { if (typeof openImageZoom === "function") openImageZoom(gallery, i); } },
        img, h("span", { class: "rt-dq-shot-label" }, s.label || s.name));
      img.addEventListener("error", () => img.replaceWith(h("span", { class: "rt-dq-shot-missing" }, "截图已清理或无权查看")));
      return btn;
    }))) : null;

  const note = h("p", { class: "rt-cmp-note" }, shadow
    ? "观察期：只记录结论，不拦截交付；「已验收」要三道检查都通过。"
    : "「已验收」要三道检查都通过；未验收的原型不能说成已完成。");

  return rtLazyFold({ ...attrs, class: "rt-row fold design-quality" },
    h("summary", {},
      h("span", { class: `rt-cmp-dot ${tone}`, "aria-hidden": "true" }, tone === "ok" ? "✓" : "!"),
      h("span", { class: "rt-fold-title" }, "原型质量验收"),
      h("span", { class: `rt-cmp-tag ${tone}` }, stateText),
      headline ? h("span", { class: "rt-dq-headline" }, headline) : null,
      shadow ? h("span", { class: "rt-cmp-tag" }, "观察期") : null,
      h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"),
      time),
    () => h("div", { class: "rt-fold-body rt-cmp-body" }, checks, problems, shotSec, note, meta ? h("div", { class: "rt-row-meta" }, meta) : null),
    flags, `${sid}:${e.key}`);
}

function rtEventRow(e, sid = rtId()) {
  if (rtBackgroundTask(e)) return rtBackgroundRow(e, sid);
  const time = e.occurredAt ? h("time", { class: "rt-time", datetime: e.occurredAt, title: rtTime(e.occurredAt) }, new Date(e.occurredAt).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" })) : null;
  const meta = [
    e.turnNo ? h("span", {}, `第 ${rtDisplayTurnNo(e.turnNo)} 轮`) : null,
    e.subagent ? h("span", {}, "子 Agent") : null
  ];
  // 生成中 / 截断 / 脱敏 / 未采集：始终可见（meta 只在悬停时显示）
  const flagList = [
    e.partial ? "生成中" : null,
    e.truncated ? `已截断，原文 ${e.truncated.originalChars} 字符` : null,
    e.redactions ? `${e.redactions} 处敏感值已脱敏` : null,
    e.availability && e.availability !== "recorded" ? ({ not_collected: "未采集", redacted: "未公开", not_applicable: "不适用" }[e.availability] || e.availability) : null
  ].filter(Boolean);
  const flags = flagList.length ? h("div", { class: "rt-row-flags" }, flagList.map((f) => h("span", {}, f))) : null;
  const attrs = { "data-ev-key": e.key, "data-ev-seq": String(e.seq) };
  const copy = (text) => rtCopyButton(text || "", "复制", { announce: "已复制消息" });
  const hasTurnCert = (ev) => !!(ev.enforcementGroups?.length || ev.cacheStats || ev.contextStats || (ev.privacyStats && (ev.privacyStats.protectedCount > 0 || ev.privacyStats.bypassed)));
  const recovery = e.kind === "turn-status" ? rtRecoveryRow(e, sid, time, flags) : null;
  if (recovery) return hasTurnCert(e) ? h("div", { ...attrs, class: "rt-recovery-group" }, recovery, rtEnforcementEnd({ ...e, text: e.enforcementGroups?.length ? "强约束校验" : "本轮完成" }, sid, null, null)) : recovery;
  if (e.kind === "turn-status" && hasTurnCert(e)) return rtEnforcementEnd(e, sid, time, flags);
  if (e.kind === "notice" && e.inspection) return rtInspectionCard(e, sid, { time, meta, flags });
  if (e.contextGroups || rtIsContextInjection(e)) return rtContextInjectionRow(e, sid, { time, flags });
  const deployment = rtDeploymentNotice(e);
  if (deployment) return rtSystemNotice(e, deployment, { sid, time, flags, deployment: true });
  const enforcement = deployment ? null : rtEnforcementNotice(e);
  if (enforcement) return rtSystemNotice(e, enforcement, { sid, time, flags });
  const harness = rtHarnessNotice(e);
  if (harness) return rtSystemNotice(e, harness, { sid, time, flags });
  if (e.kind === "image") {
    const image = e.image || {};
    const url = `/api/runtime-sessions/${encodeURIComponent(sid)}/images/${encodeURIComponent(e.seq)}`;
    const canLoad = image.status === "completed" && image.path;
    const fallback = h("p", { class: "muted small", hidden: true, role: "status" }, "图片文件不可用或没有查看权限");
    const preview = canLoad ? h("img", { src: `${url}?size=thumb`, alt: "生成的图片", loading: "lazy", decoding: "async", onerror: (ev) => { ev.currentTarget.hidden = true; fallback.hidden = false; }, onload: () => { const box = document.querySelector(".rt-transcript"); if (box && ui.rt.atBottom) { if (typeof sessionScrollToBottom === "function") sessionScrollToBottom(box); else box.scrollTop = box.scrollHeight; } } }) : null;
    return h("div", { ...attrs, class: "rt-row assistant rt-image" },
      preview ? h("a", { href: url, target: "_blank", rel: "noopener", "aria-label": "打开生成的图片", onclick: (ev) => {
        // 和看上传图片一样进放大查看器；新标签 / 修饰键点击仍按链接打开原图
        if (typeof openImageZoom !== "function" || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button) return;
        ev.preventDefault();
        const item = { src: `${url}?size=view`, original: url, name: "生成的图片", kind: "generated", seq: e.seq, key: e.key };
        if (!rtOpenSessionImages(sid, item, ev.currentTarget)) openImageZoom([item], 0);
      } }, preview) : h("p", {}, e.text || "图片生成中"),
      fallback, image.prompt ? h("details", {}, h("summary", {}, "图片描述"), h("div", { class: "rt-text" }, image.prompt)) : null,
      flags, h("div", { class: "rt-row-meta" }, time, meta));
  }
  if (e.kind === "message" && e.role === "user") {
    // 混合消息：气泡里只放用户原话，平台段（接续说明等）收进上方同款平台卡片
    const parts = rtMessageParts(e);
    const said = parts ? parts.userText : e.text;
    return h("div", { ...attrs, class: "rt-row user" },
      parts ? rtSystemNotice(e, parts.platform, { sid, time, flags: null, inline: true }) : null,
      h("div", { class: "rt-bubble user" }, rtText(said, sid), rtAttachmentHistory(e.attachments, sid)), flags,
      e.partial || typeof fileChip === "function" ? null : rtFileStrip(sid, rtFileRefs(said)),
      h("div", { class: "rt-row-meta" }, time, meta, rtRememberButton(sid, parts ? { ...e, text: said } : e), copy(said)));
  }
  if (e.kind === "message") {
    // QoderCN 没用量时 CLI 会把自己的报错当正文吐出来（403 + pricingUrl）：只留结论，入口放恢复区按钮
    const reject = rtQuotaRejectNotice(e.text);
    if (reject) return h("div", { ...attrs, class: "rt-row note bad" }, h("span", {}, reject), flags, h("div", { class: "rt-row-meta" }, time, meta));
    const card = rtTurnCardData(e, sid, ui.rt.events);
    if (card) return rtTurnCardRow(e, sid, card, time, meta, flags, copy);
    return h("div", { ...attrs, class: `rt-row assistant${e.subagent ? " sub" : ""}` },
      rtMarkdown(e.text, {sessionId:sid, streaming:!!e.partial}), flags,
      // 回复里提到的图片 / HTML：预览卡片（流式生成中先不检查）
      e.partial || typeof fileChip === "function" ? null : rtFileStrip(sid, rtFileRefs(e.text)),
      h("div", { class: "rt-row-meta" }, copy(e.text), time, meta));
  }
  if (e.kind === "reasoning") return rtLazyFold({ ...attrs, class: "rt-row fold reasoning" },
    h("summary", {}, h("span", { class: "rt-fold-icon", "aria-hidden": "true" }, "✻"), h("span", { class: "rt-fold-title" }, "思考过程"), h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"), time),
    () => h("div", { class: "rt-fold-body rt-reasoning-text" }, e.text || ""), flags, `${sid}:${e.key}`);
  if (e.kind === "tool") {
    const t = e.tool || {};
    const st = t.status === "completed" || t.exitCode === 0 ? ["✓", "ok"] : t.status === "failed" || t.status === "declined" || (typeof t.exitCode === "number" && t.exitCode !== 0) ? ["✕", "bad"] : ["", "run"];
    const label = t.status ? { completed: "", inProgress: "进行中", failed: "失败", declined: "已拒绝" }[t.status] ?? t.status : "";
    // 运行中的工具显示已经跑了多久（每秒由 rtTickVisibleTimes 刷新）：卡住不再只能靠用户等
    const startedAt = st[1] === "run" ? (e.recordedAt || e.occurredAt) : undefined;
    const state = startedAt
      ? h("span", { class: "rt-tool-state run", "data-rt-tool-start": startedAt }, typeof rtElapsedLabel === "function" ? rtElapsedLabel("运行中", startedAt) : "进行中")
      : (label || typeof t.exitCode === "number" ? h("span", { class: `rt-tool-state ${st[1]}` }, `${label}${typeof t.exitCode === "number" && t.exitCode !== 0 ? `${label ? " · " : ""}退出码 ${t.exitCode}` : ""}`) : null);
    return rtLazyFold({ ...attrs, class: "rt-row fold tool" },
      h("summary", {},
        h("span", { class: `rt-tool-dot ${st[1]}`, "aria-hidden": "true" }, st[0]),
        h("span", { class: "rt-fold-title" }, t.name || "工具"),
        h("span", { class: "rt-tool-input" }, (t.input || "").replace(/\s+/g, " ").slice(0, 160)),
        state,
        h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")),
      () => h("div", { class: "rt-fold-body" },
        t.input ? h("div", { class: "rt-io" }, h("div", { class: "rt-io-label" }, "输入"), h("pre", { class: "rt-code" }, h("code", {}, t.input))) : null,
        t.output ? h("div", { class: "rt-io" }, h("div", { class: "rt-io-label" }, "输出"), h("pre", { class: "rt-code rt-output" }, h("code", {}, t.output))) : h("p", { class: "muted small" }, "没有输出记录"),
        // 工具读写的图片 / HTML：默认收起，展开看预览
        typeof fileCodeReferences === "function" ? fileCodeReferences(`${t.input || ""}\n${t.output || ""}`,{sessionId:sid}) : null,
        e.partial || typeof fileChip === "function" ? null : rtFileStrip(sid, rtFileRefs(`${t.input || ""}\n${t.output || ""}`, 6), { collapsed: true }),
        h("div", { class: "rt-row-meta" }, time, meta)), flags, `${sid}:${e.key}`);
  }
  // 运行时记录的「查看图片」：小号预览图，点击看大图
  if (e.kind === "notice" && e.image?.path) return h("div", { ...attrs, class: "rt-row note rt-image-ref-row" }, rtViewedImage(sid, e.image.path, e), time, meta);
  if (e.kind === "compaction" && e.compaction) return rtCompactionRow(e, sid, { time, meta, flags });
  if (e.kind === "notice" && e.designCandidate) return rtDesignCandidateRow(e, sid, { time, meta, flags });
  if (e.kind === "notice" && e.designPolish && Array.isArray(e.designPolish.problems) && e.designPolish.problems.length) return rtDesignPolishRow(e, sid, { time, meta, flags });
  if (e.kind === "approval") return h("div", { ...attrs, class: "rt-row note" }, h("span", {}, `⚑ ${e.text || ""}`), time);
  if (e.kind === "turn-status") return h("div", { ...attrs, class: `rt-row turn ${e.status || ""}` }, rtTurnEndMeta(e, time));
  if (e.kind === "error") return h("div", { ...attrs, class: "rt-row note bad" }, h("span", {}, rtQuotaRejectNotice(e.text) || e.text || "错误"), time);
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
  const name = String(path || "").split("/").pop() || "图片";
  const label = h("span", { class: "rt-image-ref-name", title: path }, name);
  if (!sid || !path) return label;
  const url = `/api/runtime-sessions/${encodeURIComponent(sid)}/file-content?path=${encodeURIComponent(path)}`;
  const img = h("img", { src: `${url}&size=thumb`, alt: name, loading: "lazy", decoding: "async" });
  const button = h("button", {
    type: "button", class: "rt-image-thumb rt-image-ref-thumb", title: `查看大图：${path}`, "aria-label": `查看图片 ${name}`,
    onclick: (ev) => {
      if (typeof openImageZoom === "function") {
        const item = { src: `${url}&size=view`, original: url, name, kind: "file", path, ...(event?.key ? { key: event.key } : {}), ...(Number.isInteger(event?.seq) ? { seq: event.seq } : {}) };
        if (!rtOpenSessionImages(sid, item, ev.currentTarget)) openImageZoom([item], 0);
      }
      else if (typeof openFilePreview === "function") openFilePreview({ path }, { sessionId: sid }, ev.currentTarget);
    }
  }, img);
  img.addEventListener("error", () => button.replaceWith(h("span", { class: "rt-image-ref-missing" }, `查看图片：${path}（图片不可读）`)));
  return h("span", { class: "rt-image-ref" }, button, label);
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
      h("button", { type: "button", class: "rt-file-toggle", "aria-expanded": String(open), title: open ? "收起预览" : "展开预览", onclick: () => { opened[key] = !open; card.replaceWith(rtFileCard(sid, f, opts)); } },
        h("span", { class: `rt-caret${open ? " open" : ""}`, "aria-hidden": "true" }, "›"),
        h("span", { class: "rt-file-kind" }, f.kind === "image" ? "图片" : "HTML"),
        h("span", { class: "rt-file-name" }, name)),
      h("span", { class: "rt-file-path", title: f.absPath }, f.rel),
      h("span", { class: "rt-file-actions" },
        h("button", { type: "button", class: "rt-file-act", onclick: ev => rtLightbox(sid, f, ev.currentTarget) }, "放大"),
        f.kind === "html" ? h("button", { type: "button", class: "rt-file-act", onclick: ev => rtCollectFile(sid, f, ev.currentTarget) }, "加入产物") : null,
        h("a", { class: "rt-file-act", href: url, target: "_blank", rel: "noopener noreferrer" }, "新标签打开"),
        local ? h("button", { type: "button", class: "rt-file-act", onclick: (ev) => rtRevealFile(sid, f, ev.currentTarget) }, "在访达中显示") : null,
        rtCopyButton(f.absPath, "复制路径", { class: "rt-file-act", announce: "已复制文件路径" }))),
    open ? (f.kind === "image"
      ? h("button", { type: "button", class: "rt-file-thumb", title: "放大查看", onclick: ev => rtLightbox(sid, f, ev.currentTarget) }, h("img", { src: `${url}&size=thumb`, alt: name, loading: "lazy", decoding: "async" }))
      : h("iframe", { class: "rt-file-frame", src: url, sandbox: RT_HTML_SANDBOX, title: `预览：${name}`, loading: "lazy" })) : null);
  return card;
}

async function rtRevealFile(sid, f, btn) {
  const label = btn.textContent;
  try {
    await api(`/api/runtime-sessions/${sid}/files/reveal`, { method: "POST", body: JSON.stringify({ path: f.path }) });
    btn.textContent = "✓ 已在访达中显示";
  } catch (e) { btn.textContent = "打开失败"; if (typeof announce === "function") announce(`打开失败：${e.message}`); }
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
    ? h("img", { src: url, alt: f.rel, title: "点击切换原始尺寸", onclick: (ev) => ev.currentTarget.classList.toggle("actual") })
    : h("iframe", { src: url, sandbox: RT_HTML_SANDBOX, title: `预览：${f.rel}` });
  const body = h("div", { class: "rt-lightbox-body", onclick: (ev) => { if (ev.target === ev.currentTarget) rtCloseLightbox(); } }, media);
  const el = h("div", { class: "rt-lightbox", role: "dialog", "aria-modal": "true", "aria-label": `查看 ${f.rel}` },
    h("div", { class: "rt-lightbox-bar" },
      h("span", { class: "rt-lightbox-name", title: f.absPath }, f.rel),
      h("a", { class: "rt-file-act", href: url, target: "_blank", rel: "noopener noreferrer" }, "新标签打开"),
      local ? h("button", { type: "button", class: "rt-file-act", onclick: (ev) => rtRevealFile(sid, f, ev.currentTarget) }, "在访达中显示") : null,
      rtCopyButton(f.absPath, "复制路径", { class: "rt-file-act", announce: "已复制文件路径" }),
      h("button", { type: "button", class: "rt-lightbox-close", "aria-label": "关闭", title: "关闭（Esc）", onclick: rtCloseLightbox }, "×")),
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
  const entry = { ...initial, key: row.dataset.evKey, seq: Number(row.dataset.evSeq) };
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
        if (!page.events?.length || !restoreReading && !page.events.some(e => e.key === target.key)) throw new Error('消息已不可用');
        if (typeof sessionSyncInvalidate === 'function') sessionSyncInvalidate({ kind: 'rt', id: sid });
        ui.rt.events = page.events; ui.rt.hasMoreBefore = !!page.hasMoreBefore || (page.firstSeq ?? page.events[0]?.seq) > 1;
        ui.rt.trimmedTail = page.hasMoreAfter; ui.rt.total = page.total;
        ui.rt.panelRevision = (ui.rt.panelRevision || 0) + 1;
        rtRerenderTranscript(box);
        box.querySelector('.rt-earlier')?.remove();
        if (ui.rt.hasMoreBefore) box.prepend(rtEarlierButton('加载更早的记录'));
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
        if (!destination) throw new Error('消息已不可用');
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
  openImageZoom([entry], 0, {
    closeOnNavigate: true,
    loadItems: async () => {
      const result = await api(`/api/runtime-sessions/${encodeURIComponent(sid)}/image-index`);
      if (!current()) throw new Error('会话已切换');
      const items = (result.items || []).map(item => rtGalleryImage(item, sid));
      const resource = rtGalleryResource(entry);
      let index = items.findIndex(item => item.key === entry.key && rtGalleryResource(item) === resource);
      if (index < 0) {
        // A just-finished stream record may precede its persisted index. Keep the clicked image and its exact source.
        items.push(entry); items.sort((a, b) => a.seq - b.seq); index = items.indexOf(entry);
      }
      return { items, index };
    },
    onLocate: target => reveal(target, false),
    tagControl: (item, helpers) => rtCollectControl(sid, item, helpers),
    onClose: reason => {
      if (reason === 'navigation') { box.rtNavigating = false; return; }
      if (reason !== 'locate') void reveal(entry, true).catch(() => { if (current()) announce('返回进入位置失败，请重试'); });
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
        if (typeof sessionSyncInvalidate === 'function') sessionSyncInvalidate({ kind: 'rt', id });
        ui.rt.events = page.events;
        ui.rt.hasMoreBefore = !!page.hasMoreBefore || (page.firstSeq ?? page.events[0]?.seq) > 1;
        ui.rt.trimmedTail = page.hasMoreAfter;
        ui.rt.total = page.total;
        ui.rt.panelRevision = (ui.rt.panelRevision || 0) + 1;
        rtRerenderTranscript(box);
        box.querySelector('.rt-earlier')?.remove();
        if (ui.rt.hasMoreBefore) box.prepend(rtEarlierButton('加载更早的记录'));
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
