"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
// Single-session UI. Shared authority and sync state stay in runtime.js.

/** 会话状态变了：只重绘头部、信息栏与输入区，不动对话（保留滚动与选中） */
function rtDetailRenderSoft() {
  if (ui.view !== "rt" || composing) { if (composing) renderDeferred = true; return; }
  if (rtServiceOpen()) return renderMain();
  const v = ui.rt.view;
  if (!v) return renderMain();
  rtDesktop.readingUpdated();
  // 只读状态变了（外部写入冲突出现/解除）：横幅也要跟着变，整块重绘
  const center = document.querySelector(".rt-center");
  if (!center || center.dataset.ro !== String(!!v.readOnly)) return renderMain();
  // 软重绘保留输入区节点，避免打断输入法与光标；但状态里的草稿可能已变化（发送成功清空、草稿恢复），必须同步 value
  // 只有「状态已核对」变了、输入区其余输入都没变：输入区原地改禁用状态，不重建节点（加号不闪）
  let composerStatusOnly = false;
  const swap = (sel, el) => {
    const old = document.querySelector(sel);
    if (!old) return;
    if (sel === '.rt-composer') {
      if (composerStatusOnly && rtPatchComposerStatus(old, el)) return;
      old.dataset.startupSendReady = el.dataset.startupSendReady;
      // 加号 / 剪贴板快捷按钮沿用旧节点：下面不管走哪条分支，新输入区里放的都是这组旧节点
      const toolsFocus = rtAdoptAttachmentTools(old, el);
      if (toolsFocus) queueMicrotask(() => { if (toolsFocus.isConnected && document.activeElement !== toolsFocus) toolsFocus.focus({ preventScroll: true }); });
      // 输入框正在用时原地更新：节点（连同 @ 面板、光标、输入法组字）一直留在文档里。
      // 不能像下面那样先搬进新输入区再替换整块——那会把输入框从文档里摘出去再放回来，
      // 浏览器随即 blur → focus，输入法 / 语音输入的文字客户端被断开（微信语音输入这时退回剪贴板）。
      if (rtPatchComposerInPlace(old, el)) return;
      const input = old.querySelector('textarea'), next = el.querySelector('textarea');
      if (input && next && input.dataset.key === next.dataset.key) {
        input.disabled = next.disabled;
        input.readOnly = next.readOnly;
        input.placeholder = next.placeholder;
        const host = input.closest('.rt-mention-input'), newHost = next.closest('.rt-mention-input');
        if (host?.updateMentionAttrs && newHost) {
          host.updateMentionAttrs(newHost.mentionAttrs);
          input.dataset.phonePlaceholder = next.dataset.phonePlaceholder;
          input.dataset.desktopPlaceholder = next.dataset.desktopPlaceholder;
          newHost.replaceWith(host);
        } else next.replaceWith(input);
        if (!input.isComposing && input.value !== next.value) {
          input.value = next.value;
          rtRefreshComposer(input);
        }
      }
      // 打开着的选项面板（审批模式 + 推理强度的合并入口）必须在软重绘里整棵保留，
      // 否则浏览器会在指针按下与松开之间丢掉这次点击
      const openControl = old.querySelector('[data-compose-menu]:has(:popover-open)');
      const nextControl = openControl && el.querySelector(`[data-compose-menu="${openControl.dataset.composeMenu}"]`);
      if (openControl && nextControl && openControl.dataset.state === nextControl.dataset.state) {
        if (openControl.rtPermissionState) openControl.rtPermissionState.view = nextControl.rtPermissionState.view;
        // Keep the open top-layer subtree connected throughout the patch: even moving it
        // into the replacement composer would dismiss the popover between pointer down/up.
        let keep = openControl, placeholder = nextControl;
        while (keep !== old) {
          const parent = keep.parentNode, nextParent = placeholder.parentNode;
          for (const child of [...parent.childNodes]) if (child !== keep) child.remove();
          let before = true;
          for (const child of [...nextParent.childNodes]) {
            if (child === placeholder) { before = false; continue; }
            parent.insertBefore(child, before ? keep : null);
          }
          keep = parent; placeholder = nextParent;
        }
        return;
      }
      const bar = old.querySelector(".rt-quick-replies"), nextBar = el.querySelector(".rt-quick-replies");
      // 后台更新可能落在按下与松开之间。未变化的推荐节点必须一直留在文档里，
      // 否则浏览器会丢弃这次 click；仍更新 handler，避免发送闭包持有旧会话状态。
      if (bar && nextBar && bar.outerHTML === nextBar.outerHTML) {
        const buttons = bar.querySelectorAll("button"), nextButtons = nextBar.querySelectorAll("button");
        // 详情数据（说明、点击后）不在 HTML 里，跟着 handler 一起换成最新的
        buttons.forEach((button, i) => { button.onclick = nextButtons[i].onclick; button.rtQr = nextButtons[i].rtQr; });
        for (const child of [...old.childNodes]) if (child !== bar) child.remove();
        let before = true;
        for (const child of [...el.childNodes]) {
          if (child === nextBar) { before = false; continue; }
          old.insertBefore(child, before ? bar : null);
        }
        return;
      }
    }
    old.replaceWith(el);
  };
  const active = document.activeElement;
  const infoLabel = ui.rt.infoOpen && active?.closest(".rt-side") ? active.getAttribute("aria-label") : null;
  const noticeFocused = !!active?.closest("#rt-notice-sheet");
  const noteFocused = !!active?.closest(".rt-note-sheet");
  const recommendationFocused = !!active?.closest("#rt-rec-sheet");
  const key = active && active.dataset ? active.dataset.key : undefined;
  const sel = key && "selectionStart" in active ? [active.selectionStart, active.selectionEnd] : null;
  rtPatchRecoveryState();
  rtPatchTurnSummaryState();
  const composerSignature = rtComposerSignature(v);
  const signature = composerSignature + "|" + ui.rt.statusConfirmed;
  swap("#rt-sync", sessionSyncNote(ui.rt, () => refresh({ main: true, force: true, global: false }), "rt-sync"));
  if (center.rtSoftSignature === signature) return;
  center.rtSoftSignature = signature;
  composerStatusOnly = center.rtComposerSignature === composerSignature;
  center.rtComposerSignature = composerSignature;
  // 审批卡片、输入区与头部的高度都会改变消息区的可视高度。
  // 在布局改变前保留阅读位置，否则原本贴底的视图会被滚动回调误判为在读历史，
  // 后续增量回复便只计入 newCount 而不进入当前窗口。
  const transcript = document.querySelector('.rt-transcript');
  const reading = sessionReadingCapture(transcript, ui.rt.atBottom);
  const modeFocus = active?.closest(".rt-more-sheet [role=menuitemradio]");
  swap(".rt-head", rtHead(v));
  if (modeFocus && ui.rt.moreOpen) {
    const attr = modeFocus.hasAttribute("data-reply-view") ? "data-reply-view" : "data-message-mode";
    document.querySelector(`.rt-more-sheet [${attr}].active`)?.focus({ preventScroll: true });
  }
  if(ui.rt.noticeOpen&&ui.rt.runtimeGrants?.id===rtId()){const body=document.querySelector(".rt-runtime-grants-sheet .rt-notice-body");if(body)body.scrollTop=ui.rt.runtimeGrants.scroll||0;}
  swap("#rt-sync", sessionSyncNote(ui.rt, () => refresh({ main: true, force: true, global: false }), "rt-sync"));
  swap(".rt-info", rtInfo(v));
  swap(".rt-approvals", rtApprovals(v));
  const fieldsLeft = center.querySelector(".rt-compose-fields")?.scrollLeft;
  swap(".rt-composer", rtComposer(v));
  if (fieldsLeft) {
    const fields = center.querySelector(".rt-compose-fields");
    if (fields) fields.scrollLeft = fieldsLeft;
  }
  rtInspectionSync();
  rtPatchOutgoing();
  if (transcript?.isConnected) sessionReadingRestore(transcript, reading);
  if (key) { const again = document.querySelector(`[data-key="${key}"]`); if (again) { again.focus(); if (sel) again.setSelectionRange(sel[0], sel[1]); } }
  else if (noticeFocused && ui.rt.noticeOpen) document.querySelector(".rt-notice-sheet button")?.focus();
  else if (recommendationFocused && ui.rt.recommendationOpen) document.querySelector("#rt-rec-sheet button")?.focus();
  else if (noteFocused && ui.rt.noteOpen) document.querySelector(".rt-note-sheet button")?.focus();
  else if (infoLabel) document.querySelector(`.rt-side [aria-label="${CSS.escape(infoLabel)}"]`)?.focus();
}

/** 后台计划可能晚于结束消息到达；只在恢复状态变化时重投影时间线。 */
function rtPatchRecoveryState() {
  const box = document.querySelector(".rt-transcript");
  if (!box) return;
  const state = rtRecoveryState();
  const summaryMode = typeof rtTurnSummaryModeEnabled === "function" ? rtTurnSummaryModeEnabled() : false;
  const signature = JSON.stringify([summaryMode, state?.end.key, state?.raw, state?.plan, state ? rtRecoveryCanSend(ui.rt.view.session) : null, ui.rt.access?.control, ui.rt.busy, ui.rt.statusConfirmed]);
  if (box.rtRecoverySignature === signature) return;
  const hadRecovery = box.rtHadRecovery;
  box.rtRecoverySignature = signature;
  box.rtHadRecovery = !!state;
  if (state || hadRecovery) rtRerenderTranscript(box);
}

/** 回合收束卡片依赖开关状态及异步到达的摘要 / 快捷回复与按钮忙态；变化时按需重绘时间线（保留阅读位置与展开状态）。 */
function rtPatchTurnSummaryState() {
  const box = document.querySelector(".rt-transcript");
  if (!box) return;
  const s = ui.rt.view?.session;
  const id = s?.platformSessionId || "";
  const summaryMode = typeof rtTurnSummaryModeEnabled === "function" ? rtTurnSummaryModeEnabled() : false;
  const lastKey = rtLastAssistantKey();
  const cur = id ? ui.rt.quickReplies?.[id] : null;
  const curSig = cur && cur.key === lastKey ? [cur.state, cur.headline || "", cur.decision || "", cur.replies, cur.deployment || "", cur.deploymentSha || ""] : null;
  const srvSig = s?.quickReplies && s.quickReplies.eventKey === lastKey ? [s.quickReplies.headline || "", s.quickReplies.decision || "", s.quickReplies.replies, s.quickReplies.deployment || ""] : null;
  const summaryKeys = s?.turnSummaries ? Object.keys(s.turnSummaries).sort().map(k => [k, s.turnSummaries[k]?.headline || "", s.turnSummaries[k]?.decision || ""]) : null;
  const deploySig = typeof rtDigestDeploySig === "function" ? rtDigestDeploySig(id) : null;
  const busy = ui.rt.quickBusy && ui.rt.quickBusy.id === id ? [ui.rt.quickBusy.key, ui.rt.quickBusy.text] : null;
  const imagePending = typeof rtImageDraft === "function" ? !!rtImageDraft(id).pending : !!(typeof rtImageDrafts !== "undefined" && rtImageDrafts?.[id]?.pending);
  const minimal = typeof rtMinimalActive === "function" && rtMinimalActive(id);
  const digest = typeof rtDigestActive === "function" && rtDigestActive(id);
  const digestKeys = digest && s?.turnDigests ? Object.keys(s.turnDigests).sort().map(k => [k, s.turnDigests[k]?.state || "", s.turnDigests[k]?.inputHash || ""]) : null;
  const turnsSig = digest ? (s?.turns || []).map(t => [t.turnNo, t.status, !!t.completionPending]) : null;
  const phaseSig = s?.phasePlan ? [s.phasePlan.version || 0, s.phasePlan.updatedAt || ""] : null;
  const signature = JSON.stringify([summaryMode, minimal, digest, digestKeys, turnsSig, phaseSig, id, lastKey, curSig, srvSig, summaryKeys, deploySig, busy, !!ui.rt.busy, !!ui.rt.access?.control, !!rtRecoveryState(), imagePending, s?.status, s?.bindingRevision, !!s?.archived]);
  if (box.rtTurnSummarySignature === signature) return;
  box.closest?.(".rt-tx-wrap")?.querySelector?.(".rt-round-nav")?.rtSyncPhase?.();
  const hadCard = !!box.querySelector?.(".rt-turn-card:not(.is-recovery)");
  box.rtTurnSummarySignature = signature;
  const wantsCard = summaryMode && (!!(id && lastKey && typeof rtTurnCardOwnsQuickReplies === "function" && rtTurnCardOwnsQuickReplies(id, lastKey, ui.rt.events))
    || !!(summaryKeys && summaryKeys.length));
  // 极简模式的工作行跟着会话状态变（工作中 → 工作 N 分）：签名一变就按块复用重投影
  if (hadCard || wantsCard || box.querySelector?.(".rt-deploy-result-group") || minimal || box.rtMinimalOn || digest || box.rtDigestOn) rtRerenderTranscript(box);
  box.rtMinimalOn = minimal;
  box.rtDigestOn = digest;
}

/**
 * 输入区的重绘签名：除「状态已核对」之外，所有会改变输入区画面的状态。
 * 状态已核对只影响按钮能不能点，由 rtPatchComposerStatus 原地更新，不进这个签名。
 */
function rtComposerSignature(v) {
  // 图片草稿（上传中/完成/失败/移除）只改本地状态，必须计入签名，否则输入区不重绘、按钮像没反应
  const images = v.session?.platformSessionId ? rtImageDrafts[v.session.platformSessionId] : undefined;
  const outboxEdit = ui.rt.outboxEdit ? [ui.rt.outboxEdit, rtImageDrafts[rtOutboxKey(ui.rt.outboxEdit.messageId)]] : null;
  // 排队列表收起 / 展开只改本机记录，也要计入签名
  // 入口权限（ui.rt.access）也在里面：发送 / 排队的处理函数捕获了它，原地更新不换处理函数，权限变了必须重建
  return JSON.stringify([v, ui.rt.settings?.codexSelectionRevision, typeof rtMessageMode === "function" ? rtMessageMode() : "", ui.rt.coldPrompt, ui.rt.bigCtxNew, ui.rt.bigCtxSeq, ui.rt.access, ui.rt.sessionUsageLoading, ui.rt.sessionUsageError, ui.rt.runtimeGrants, ui.rt.busy, ui.rt.quickBusy, ui.rt.error, ui.rt.flash, ui.rt.deploy, ui.rt.deployWait, ui.rt.deploymentQueue, images, outboxEdit, ui.rt.outboxBusy, v.session?.platformSessionId && rtOutboxCollapsed(v.session.platformSessionId), ui.rt.linkedRecommendationNotes, ui.rt.linkedNote, ui.rt.linkedNoteFor, ui.rt.linkedNoteBusy, ui.rt.linkedNoteError, rtLastAssistantKey(), ui.rt.quickReplies[v.session?.platformSessionId]]);
}

/**
 * 输入区除了「状态已核对」之外的输入都没变：新旧输入区只可能在禁用状态上不同（发送、权限、强度按钮）。
 * 结构确认一致才原地改 disabled，旧节点（加号、输入框、已打开的面板）全部保留；不一致返回 false，交给整块替换。
 * 比对时忽略 disabled、data-state、行内 style（自动撑宽写的）、权限面板说明文字和每次递增的 @ 面板编号；按钮的点击处理读到的会话状态与新建的一致（输入相同），状态已核对在点击时才读取。
 */
function rtPatchComposerStatus(old, el) {
  const shape = n => n.outerHTML.replace(/ disabled=""/g, "").replace(/ data-state="[^"]*"/g, "").replace(/ data-startup-send-ready="[^"]*"/g, "").replace(/rt-session-mentions-\d+/g, "rt-session-mentions").replace(/ style="[^"]*"/g, "").replace(/权限模式 · (此会话权限由原流程固定|修改后用于下一轮)/g, "权限模式 · ");
  if (shape(old) !== shape(el)) return false;
  const oldNodes = old.querySelectorAll("*"), newNodes = el.querySelectorAll("*");
  if (oldNodes.length !== newNodes.length) return false;
  // 输入框的事件都经 attrs 转发：换成新一轮的处理函数（发送、排队闭包），和整块替换时一致
  const oldHost = old.querySelector(".rt-mention-input"), newHost = el.querySelector(".rt-mention-input");
  if (oldHost?.updateMentionAttrs && newHost) oldHost.updateMentionAttrs(newHost.mentionAttrs);
  newNodes.forEach((n, i) => {
    const o = oldNodes[i];
    if ("disabled" in n && o.disabled !== n.disabled) o.disabled = n.disabled;
    if (n.dataset.state !== undefined && o.dataset.state !== n.dataset.state) o.dataset.state = n.dataset.state;
    if (n.rtPermissionState && o.rtPermissionState) o.rtPermissionState.view = n.rtPermissionState.view;
    // 面板里的说明文字随「是否已核对」在「权限固定」和「修改后用于下一轮」之间切换
    if (n.tagName === "P" && n.closest(".rt-turn-options") && o.textContent !== n.textContent) o.textContent = n.textContent;
  });
  old.dataset.startupSendReady = el.dataset.startupSendReady;
  return true;
}

/**
 * 输入框正在使用时，把新输入区的其余节点搬进旧输入区，输入框所在的父链保持连接。
 * 返回 true 表示已经原地更新完，调用方不要再替换整个输入区。
 */
function rtPatchComposerInPlace(old, el) {
  const input = old.querySelector('textarea'), next = el.querySelector('textarea');
  if (!input || !next || input.dataset.key !== next.dataset.key) return false;
  const host = input.closest('.rt-mention-input'), newHost = next.closest('.rt-mention-input');
  // 没有焦点在输入区里时整体替换更简单；只有正在输入（或点着 @ 面板 / 引用 chip）才需要保住节点
  if (!host || !newHost || !host.contains(document.activeElement)) return false;
  // 绑定更新到新状态，草稿被清空（发送成功）或退回（发送失败）时仍要同步 value
  if (host.updateMentionAttrs) host.updateMentionAttrs(newHost.mentionAttrs);
  input.disabled = next.disabled;
  input.readOnly = next.readOnly;
  input.placeholder = next.placeholder;
  input.dataset.phonePlaceholder = next.dataset.phonePlaceholder || '';
  input.dataset.desktopPlaceholder = next.dataset.desktopPlaceholder || '';
  if (!input.isComposing && input.value !== next.value) {
    input.value = next.value;
    if (typeof rtRefreshComposer === "function") rtRefreshComposer(input);
  }
  // 沿父链把新输入区的其余子节点搬进来，keep 节点始终连着文档（不会触发 blur）
  // 先确认旧/新输入区的父链同构，避免结构变了还按旧位置搬节点
  let a = host, b = newHost;
  while (a !== old && b !== el) {
    if (!a || !b || a.parentNode?.tagName !== b.parentNode?.tagName) return false;
    a = a.parentNode; b = b.parentNode;
  }
  if (a !== old || b !== el) return false;
  let keep = host, placeholder = newHost;
  while (keep !== old && keep.parentNode) {
    const parent = keep.parentNode, nextParent = placeholder.parentNode;
    for (const child of [...parent.childNodes]) if (child !== keep) child.remove();
    let before = true;
    for (const child of [...nextParent.childNodes]) {
      if (child === placeholder) { before = false; continue; }
      parent.insertBefore(child, before ? keep : null);
    }
    keep = parent; placeholder = nextParent;
  }
  return keep === old;
}

const rtSha = (x) => (x || "").slice(0, 7);

/** 部署请求的完整说明：排队时说明在等什么，部署中说明从什么时候开始 */
function rtDeployWaitText(q) {
  const what = `${rtSha(q.sha)}（${q.subject || ""}）`;
  if (q.startedAt) return `${rtDeployLabel(q)} ${what}：${q.progress?.detail || _t("正在确认发布阶段")}`;
  return `${q.staging ? rtDeployLabel(q) : _t("排队部署")} ${what}${q.wait ? `：${q.wait.detail}` : _t("：等所有会话停下来后部署")}`;
}

/**
 * 冲突自动解决的完整说明：进行中说明在等会话；需要人时说明原因（部署按钮照常可点，人点了就重新开始）。
 * 全站只在这一处生成这段话：悬停提示、时间线末尾的状态行都取它，别在别处再写一遍。
 */
function rtAutoResolveText(d) {
  const ar = d && d.autoResolve;
  if (!ar || ar.phase === "queued") return "";
  const files = (ar.conflicts || []).join(_t("、"));
  const gate = ar.stage === "gate";
  // 点部署时后台预跑已确认有失败：还没排队、没进门禁，说法要和「门禁没过」区分开
  const pre = gate && ar.source === "preflight";
  if (pre && ar.phase === "resolving") {
    const at = ar.waitingQuota ? rtQuotaClock(ar.waitingQuota) : "";
    return ar.waitingQuota
      ? _t("后台预跑发现检查没过（{v1}），会话修复时额度用尽：{v2}额度恢复后自动继续修复，修好后自动提交部署，不需要你操作", { v1: files || _t("测试失败"), v2: at ? _t("北京时间 {at} ", { at }) : "" })
      : _t("后台预跑发现检查没过（{v1}）：还没排队，会话正在先修，这一轮结束后自动提交部署", { v1: files || _t("测试失败") });
  }
  if (ar.phase !== "resolving") return _t("自动部署需要你处理：{v1}{v2}", { v1: ar.reason || files || (gate ? _t("会话没能自动修好门禁失败") : _t("会话没能自动解决冲突")), v2: rtGateRetryTail(d) });
  if (ar.waitingQuota) {
    const at = rtQuotaClock(ar.waitingQuota);
    return gate
      ? _t("部署门禁没过（{v1}），会话修复时额度用尽：{v2}额度恢复后自动继续修复，修好后自动重新提交部署，不需要你操作{v3}", { v1: files || _t("测试失败"), v2: at ? _t("北京时间 {at} ", { at }) : "", v3: rtGateRetryTail(d) })
      : _t("和 {v1} 冲突（{v2}），会话合并时额度用尽：{v3}额度恢复后自动继续合并，合并完成后自动重新提交部署，不需要你操作", { v1: d.branch || "main", v2: files || _t("代码冲突"), v3: at ? _t("北京时间 {at} ", { at }) : "" });
  }
  return gate
    ? _t("部署门禁没过（{v1}）：会话正在自动修复（第 {attempts}/{v3} 次），这一轮结束后自动重新提交部署{v4}", { v1: files || _t("测试失败"), attempts: ar.attempts, v3: ar.max || 3, v4: rtGateRetryTail(d) })
    : _t("和 {v1} 冲突（{v2}）：会话正在自动合并解决（第 {attempts}/{v4} 次），这一轮结束后自动重新提交部署", { v1: d.branch || "main", v2: files || _t("代码冲突"), attempts: ar.attempts, v4: ar.max || 3 });
}

/** 额度续聊时刻（北京时间 HH:MM；不在今天时带上日期） */
function rtQuotaClock(iso) {
  const ms = Date.parse(iso || "");
  if (!Number.isFinite(ms)) return "";
  const opt = { timeZone: _tzone(), hour12: false };
  const day = (t) => new Date(t).toLocaleDateString(_tlang(), opt);
  const clock = new Date(ms).toLocaleTimeString(_tlang(), { ...opt, hour: "2-digit", minute: "2-digit" });
  return day(ms) === day(Date.now()) ? clock : `${new Date(ms).toLocaleDateString(_tlang(), { ...opt, month: "numeric", day: "numeric" })} ${clock}`;
}

/** 自动重试的次数与分段耗时（服务端生成的一句话；没有重试记录时为空） */
function rtGateRetryTail(d) {
  const text = d && d.gateRetry && d.gateRetry.summary;
  return text ? `。${text}` : "";
}

/** 额度用尽后的自动续聊说明：写明哪个窗口、几点自动继续，到点前可取消 */
function rtQuotaResumeNote(s, canControl) {
  const q = s.quotaResume;
  if (!q) return null;
  const when = new Date(q.scheduledFor).toLocaleString(_tlang(), { timeZone: _tzone(), hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const text = q.mismatch ? rtQuotaMismatchNote(q) : q.known
    ? _t("{window}额度已用尽，预计北京时间 {when} 重置后自动继续，不需要你操作", { window: q.window, when })
    : _t("额度暂时用尽，北京时间 {when} 左右自动再试一次，不需要你操作", { when });
  return h("p", { class: "muted small rt-auto-resolve rt-quota-resume", role: "status" }, text,
    canControl ? h("button", { type: "button", class: "btn small", disabled: !!ui.rt.busy, onclick: () => void rtQuotaResumeCancel(s.platformSessionId) }, _t("取消自动继续")) : null);
}

/* 缓存变冷：长上下文会话空闲超过缓存保留时间后再发消息，续聊要先把整段上下文重写一遍。
   服务端先拒绝并带上数字（RT_CACHE_COLD），这里在输入框上方问用户：继续旧会话，或新开会话接续并归档旧会话。 */
function rtColdCacheText(d) {
  const hours = (d.idleMs || 0) / 3600000;
  const idle = hours >= 1 ? _t("{v1} 小时", { v1: hours.toFixed(hours >= 10 ? 0 : 1) }) : _t("{v1} 分钟", { v1: Math.max(1, Math.round(hours * 60)) });
  return _t("这个会话已空闲约 {idle}，缓存已过期；上下文约 {v2}k token，继续发送会先把整段重写一次，比较费额度。", { idle, v2: Math.round((d.contextTokens || 0) / 1000) });
}

function rtColdCachePanel(id, send) {
  const c = ui.rt.coldPrompt;
  if (!c || c.id !== id) return null;
  const pick = (mode) => { ui.rt.coldPrompt = null; ui.rt.cacheChoice = { id, mode }; void send(c.quick); };
  return h("div", { class: "rt-cold-cache", role: "alert" },
    h("p", { class: "small rt-cold-cache-text" }, rtColdCacheText(c.details), _t(" 新开会话会沿用工作目录和待办，并带上这个会话的记录位置，旧会话自动归档。")),
    h("div", { class: "rt-cold-cache-actions" },
      h("button", { type: "button", class: "btn small primary", disabled: !!ui.rt.busy, onclick: () => pick("new") }, _t("新开会话并归档旧会话")),
      h("button", { type: "button", class: "btn small", disabled: !!ui.rt.busy, onclick: () => pick("continue") }, _t("继续旧会话")),
      h("button", { type: "button", class: "btn small", onclick: () => { ui.rt.coldPrompt = null; rtRenderSoft(); } }, _t("先不发"))));
}

/* 上下文过大：缓存再热，每一步也要把整段上下文重新读一遍，越往后越费额度。
   服务端算好 v.largeContext（默认 ≥30 万 token），这里在输入框上方建议新开会话接着做，不拦发送：
   选「下一条新开会话发送」后，下一条消息走接续（旧会话归档、工作目录和待办转过去）；
   选「继续在这里」本机记住当时的上下文，再涨 10 万才再提醒。 */
const RT_BIG_CTX_KEY = "pi.rt.largeContextDismissed";
const RT_BIG_CTX_REMIND_STEP = 100000;
function rtBigCtxDismissedMap() {
  try { const m = JSON.parse(localStorage.getItem(RT_BIG_CTX_KEY) || "{}"); return m && typeof m === "object" ? m : {}; } catch { return {}; }
}
function rtBigCtxDismissed(id, tokens) {
  const at = rtBigCtxDismissedMap()[id];
  return typeof at === "number" && tokens < at + RT_BIG_CTX_REMIND_STEP;
}
function rtBigCtxDismiss(id, tokens) {
  const m = rtBigCtxDismissedMap();
  delete m[id]; m[id] = tokens;
  const keys = Object.keys(m);
  for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete m[k];
  try { localStorage.setItem(RT_BIG_CTX_KEY, JSON.stringify(m)); } catch { /* 存不下就只在这次页面里不提醒 */ }
  ui.rt.bigCtxSeq = (ui.rt.bigCtxSeq || 0) + 1;
}

function rtLargeContextPanel(v, id, canSend) {
  const lc = v.largeContext;
  if (!lc || !canSend || ui.rt.coldPrompt?.id === id) return null;
  if (ui.rt.bigCtxNew === id) {
    return h("div", { class: "rt-large-context", role: "status" },
      h("p", { class: "small rt-large-context-text" }, _t("下一条消息会新开会话发送：沿用工作目录和待办，这个会话自动归档。")),
      h("div", { class: "rt-large-context-actions" },
        h("button", { type: "button", class: "btn small", onclick: () => { ui.rt.bigCtxNew = null; rtRenderSoft(); } }, _t("撤销"))));
  }
  if (rtBigCtxDismissed(id, lc.contextTokens)) return null;
  return h("div", { class: "rt-large-context", role: "status" },
    h("p", { class: "small rt-large-context-text" }, _t("这个会话的上下文已约 {v1}k token，每一步都要把整段重新读一遍，越往后越费额度。建议新开会话接着做：沿用工作目录和待办，这个会话自动归档。", { v1: Math.round(lc.contextTokens / 1000) })),
    h("div", { class: "rt-large-context-actions" },
      h("button", { type: "button", class: "btn small primary", disabled: !!ui.rt.busy, onclick: () => { ui.rt.bigCtxNew = id; rtRenderSoft(); document.querySelector(".rt-input")?.focus(); } }, _t("下一条新开会话发送")),
      h("button", { type: "button", class: "btn small", onclick: () => { rtBigCtxDismiss(id, lc.contextTokens); rtRenderSoft(); } }, _t("继续在这里"))));
}

/*
 * 接续关系：新会话标明从哪个会话接续，被归档的旧会话标明已转到哪个新会话。
 * 就是标题标签行里的一个图标 + 数字（跟关联待办同一个样式），点开是同一个弹层。
 */
function rtHandoffTag(s) {
  const from = s.handoff?.from, to = s.handoff?.to, ref = from || to;
  if (!ref) return null;
  // 问答转动手（v4.37）：界面上是同一个会话，新会话不标「接续自」；问答记录直接接在对话前面
  if (from && s.handoff?.reason === "upgrade") return null;
  const toNew = !from;
  const lead = toNew ? _t("已转到") : _t("接续自"), label = toNew ? _t("新会话") : _t("旧会话");
  const title = ref.title || ref.platformSessionId;
  const reason = s.handoff?.reason;
  const why = reason === "upgrade" ? _t("开始改之后在这里继续，这段问答也显示在那边") : reason === "relay" ? (toNew ? _t("已手动接力，这个会话已归档") : _t("手动接力自旧会话，旧会话已归档"))
    : reason === "large-context" ? (toNew ? _t("上下文过大，已新开会话接着做，这个会话已归档") : _t("旧会话上下文过大，新开会话接着做，旧会话已归档"))
    : toNew ? _t("缓存已过期，这个会话已归档") : _t("缓存已过期，旧会话已归档");
  const href = `#/rt/${encodeURIComponent(ref.platformSessionId)}`;
  const open = !!ui.rt.handoffOpen;
  const jump = () => { rtToggleHandoff(false); location.hash = href; };
  return h("span", { class: `rt-handoff${open ? " open" : ""}` },
    h("button", { type: "button", class: "rt-note-tag rt-handoff-tag", "data-rt-handoff-tag": "",
      "aria-expanded": String(open), "aria-controls": "rt-handoff-sheet",
      title: `${lead} ${label}「${title}」：${why}`, "aria-label": `${lead} ${label}「${title}」`,
      onclick: () => rtToggleHandoff(!ui.rt.handoffOpen) },
      rtMiniIcon(RT_MINI_PATHS.link, { size: 14 }),
      h("span", { class: "rt-notice-count" }, "1")),
    h("button", { type: "button", class: "rt-note-backdrop", tabindex: "-1", "aria-label": _t("关闭接续关系"), onclick: () => rtToggleHandoff(false) }),
    h("div", { class: "rt-note-sheet", id: "rt-handoff-sheet", role: "dialog", "aria-modal": "true", tabindex: "-1", "aria-label": _t("接续关系"), onkeydown: rtNoticeKeydown(() => rtToggleHandoff(false)) },
      h("div", { class: "rt-notice-heading" },
        h("p", { class: "rt-notice-title" }, _t("接续关系")),
        h("button", { type: "button", class: "btn small", "aria-label": _t("关闭接续关系弹窗"), onclick: () => rtToggleHandoff(false) }, _t("关闭"))),
      h("div", { class: "rt-notice-item", role: "status" },
        h("strong", {}, `${lead} ${label}「${title}」`),
        h("p", { class: "muted small" }, why),
        h("div", { class: "rt-notice-actions" },
          h("button", { type: "button", class: "btn small", onclick: jump }, _t("打开{label}", { label }))))));
}

/** 接续入口的弹层：和授权 / 推荐任务 / 关联待办一样，同时只开一个。 */
function rtToggleHandoff(open) {
  if (open) {
    if (ui.rt.noticeOpen) rtToggleNotice(false);
    if (ui.rt.noteOpen) rtToggleNote(false);
    if (ui.rt.recommendationOpen) rtToggleRecommendation(false);
  }
  ui.rt.handoffOpen = !!open;
  const wrap = document.querySelector(".rt-head .rt-handoff");
  if (!wrap) return;
  wrap.classList.toggle("open", !!open);
  wrap.querySelector(".rt-handoff-tag")?.setAttribute("aria-expanded", String(!!open));
  if (open) wrap.querySelector("#rt-handoff-sheet button")?.focus();
  else wrap.querySelector(".rt-handoff-tag")?.focus();
}

async function rtQuotaResumeCancel(id) {
  if (ui.rt.busy) return;
  ui.rt.error = "";
  try {
    const r = await api(`/api/runtime-sessions/${encodeURIComponent(id)}/quota-resume-cancel`, { method: "POST", body: "{}" });
    rtOutboxApply(id, r.session);
    announce(_t("已取消自动继续"));
  } catch (e) { if (rtId() === id) { ui.rt.error = e.message; announce(e.message); } }
  if (rtId() === id) rtRenderSoft();
}

/**
 * 输入框上方的说明行（可以换行，不占头部）；只对正在看的会话。
 * 时间线末尾的状态行已经写了同样的说明，这时不再重复一遍：只有状态行看不见时才在这里兜底。
 */
function rtComposerFlash() {
  const text = ui.rt.flash;
  if (!text) return null;
  // 仅去除消息中完整出现的提示，不按相似含义隐藏操作反馈。
  const normalize = value => String(value || "").replace(/\s+/g, " ").trim();
  const required = /未确认|丢弃|没有自动重新部署|没有新提交|没有新改动|还在运行/.test(text);
  const repeated = !required && (ui.rt.events || []).some(event => event.kind === "message" && normalize(event.text).includes(normalize(text)));
  return repeated ? null : h("p", { class: "muted small" }, text);
}

function rtAutoResolveNote(id) {
  const st = ui.rt.deploy && ui.rt.deploy.id === id ? ui.rt.deploy : null;
  const d = st && st.info, ar = d && d.autoResolve;
  if (!ar || ar.phase === "queued" || rtDeployMine(d, id) || rtDeployStatusVisible()) return null;
  return ar.phase === "resolving"
    ? h("p", { class: "muted small rt-auto-resolve", role: "status" }, rtAutoResolveText(d))
    : h("p", { class: "small rt-auto-resolve rt-deploy-human", role: "alert" }, rtAutoResolveText(d));
}

function rtDeployControl(s, opts) {
  if (window.piApps?.edition?.() === "homebrew" && ["localhost", "127.0.0.1"].includes(location.hostname) &&
      /\/self-mod\/upgrade-work\/[a-f0-9-]{36}$/.test(s.workspace || "")) {
    return h("button", {
      type: "button", class: opts?.menuRow ? "rt-more-item" : "btn small", role: opts?.menuRow ? "menuitem" : null,
      onclick: () => { rtToggleMore(false); location.hash = "#/settings/selfmod"; }
    }, _t("交付队列"));
  }
  const st = ui.rt.deploy && ui.rt.deploy.id === s.platformSessionId ? ui.rt.deploy : null;
  const d = st && st.info;
  if (!d) return null;
  const mine = rtDeployMine(d, s.platformSessionId);
  // 会话正在解决冲突：结束后平台自动重新提交，这时不给按钮（状态见标签与输入框上方的说明）
  if (!mine && d.autoResolve && d.autoResolve.phase === "resolving") return null;
  return rtDeployButton(s, st, d, mine, opts);
}

function rtDeployButton(s, st, d, mine, opts) {
  // menuRow：出现在手机「更多」菜单里，和「归档」一样是一行菜单项（样式见 .rt-more-acts）
  const itemClass = opts && opts.menuRow ? "rt-more-item" : "btn small";
  const attrs = opts && opts.menuRow ? { role: "menuitem" } : {};
  if (rtPreparing.has(s.platformSessionId) || d.preparation) return h("button", { type: "button", ...attrs, class: itemClass, disabled: true }, _t("正在准备部署"));
  if (mine) return h("button", { type: "button", ...attrs, class: itemClass, onclick: ev => { rtToggleMore(false); rtOpenDeployProgress(mine, document.querySelector(".rt-more-btn") || ev.currentTarget); } }, _t("查看部署进度"));
  if (!d.eligible) return d.blockedCode ? h("span", { class: "muted small rt-deploy", role: "status" }, _t("暂不能部署：{reason}", { reason: d.reason })) : null;
  const wt = d.mode === "worktree";
  return h("button", { type: "button", ...attrs, class: itemClass, disabled: !!st.busy,
    title: wt ? _t("提交这个会话 worktree 里的改动、并进 {branch}，等所有会话都停下来后部署，结果发回这个会话", { branch: d.branch }) : _t("等所有会话都停下来后部署 {branch} 的最新提交，结果发回这个会话", { branch: d.branch }),
    onclick: () => { rtToggleMore(false); void rtDeployAsk(s); } }, st.busy ? (wt ? _t("提交中…") : _t("登记中…")) : wt ? _t("提交并在空闲时部署") : _t("空闲时部署"));
}

/** 当前打开的桌面「更多」浮层：窗口变化、页面滚动、菜单内容尺寸变化时都重新贴回按钮旁边。 */
let rtDeployMenuAnchor = null;
let rtDeployMenuWatch = false;
let rtDeployMenuObserver = null;
function rtWatchDeployMenu() {
  if (rtDeployMenuWatch) return;
  rtDeployMenuWatch = true;
  const follow = () => {
    const a = rtDeployMenuAnchor;
    if (!a) return;
    if (!a.menu.isConnected || !a.menu.matches(":popover-open")) { rtDeployMenuAnchor = null; return; }
    rtPlaceDeployMenu(a.button, a.menu);
  };
  window.addEventListener("resize", follow);
  window.addEventListener("scroll", follow, true);
  if (typeof ResizeObserver === "function") rtDeployMenuObserver = new ResizeObserver(follow);
}
function rtTrackDeployMenu(button, menu) {
  rtDeployMenuAnchor = { button, menu };
  rtWatchDeployMenu();
  rtDeployMenuObserver?.disconnect();
  rtDeployMenuObserver?.observe(menu);
}

/** 消息展示模式：极简 / 压缩 / 全文（本机偏好，与设置页同一状态）。 */
const RT_MESSAGE_MODES = [["minimal", _t("极简")], ["compact", _t("压缩")], ["full", _t("全文")]];
function rtSetMessageMode(mode) {
  const next = RT_MESSAGE_MODES.some(([id]) => id === mode) ? mode : "minimal";
  if (window.piMessageMode?.setMode) window.piMessageMode.setMode(next);
  else {
    try { localStorage.setItem("pi-agent:message-mode:v1", next); localStorage.removeItem("pi-agent:turn-summary-mode:v1"); } catch { /* 忽略 */ }
    window.dispatchEvent(new CustomEvent("pi-message-mode-change", { detail: { mode: next } }));
    window.dispatchEvent(new CustomEvent("pi-turn-summary-mode-change", { detail: { enabled: next === "compact" } }));
  }
  announce(_t("消息展示：{v1}模式", { v1: RT_MESSAGE_MODES.find(([id]) => id === next)[1] }));
}
/** 旧入口：开 = 压缩，关 = 全文 */
function rtSetTurnSummaryMode(next) { rtSetMessageMode(next ? "compact" : "full"); }
if (!window.__rtTurnSummaryModeBound) {
  window.__rtTurnSummaryModeBound = true;
  window.addEventListener("pi-turn-summary-mode-change", () => {
    if (typeof ui !== "undefined" && ui.view === "rt" && ui.rt?.view) rtRenderSoft();
  });
}

/** 回复视图：摘要 / 原始（本机偏好，与设置页同一状态）。 */
const RT_REPLY_VIEWS = [["digest", _t("摘要")], ["original", _t("原始")]];
function rtSetReplyView(mode) {
  const next = mode === "digest" ? "digest" : "original";
  if (window.piReplyView?.setMode) window.piReplyView.setMode(next);
  else {
    try { if (next === "digest") localStorage.setItem("pi-agent:reply-view:v1", next); else localStorage.removeItem("pi-agent:reply-view:v1"); } catch { /* 忽略 */ }
    window.dispatchEvent(new CustomEvent("pi-reply-view-change", { detail: { mode: next } }));
  }
  announce(next === "digest" ? _t("消息展示：摘要回复") : _t("消息展示：原始回复"));
}
if (!window.__rtReplyViewBound) {
  window.__rtReplyViewBound = true;
  window.addEventListener("pi-reply-view-change", () => {
    if (typeof ui !== "undefined" && ui.view === "rt" && ui.rt?.view) rtRenderSoft();
  });
}

/**
 * 更多菜单里的「消息展示」：第一行 摘要 / 原始；第二行是原始回复的样式 极简 / 压缩 / 全文
 * （摘要模式下点「查看原始回复」也按它展开）。当前项高亮。
 */
function rtMessageModeMenuItem({ menuRow = false, onToggle } = {}) {
  const cur = typeof rtMessageMode === "function" ? rtMessageMode() : "minimal";
  const view = typeof rtReplyView === "function" ? rtReplyView() : "original";
  const row = (label, aria, seg) => h("div", { class: `rt-more-mode${menuRow ? " rt-more-item" : ""}`, role: "group", "aria-label": aria },
    h("span", { class: "rt-more-label" }, label), h("span", { class: "rt-more-mode-seg" }, seg));
  // 手机在原位切换，允许连续调整。桌面沿用选择后收起的行为。
  const segment = (choices, current, attr, apply) => choices.map(([id, label]) => h("button", {
    type: "button", role: "menuitemradio", "aria-checked": String(current === id), class: current === id ? "active" : "", [attr]: id,
    onclick: (ev) => {
      const button = ev.currentTarget;
      if (onToggle) onToggle();
      if (button.classList.contains("active")) return;
      for (const item of button.parentElement.children) {
        item.classList.toggle("active", item === button);
        item.setAttribute("aria-checked", String(item === button));
      }
      if (menuRow && attr === "data-reply-view") styleRow.hidden = id === "digest";
      apply(id);
    }
  }, label));
  const styleRow = row(!menuRow && view === "digest" ? _t("原始回复展开为") : _t("原始回复"), _t("原始回复样式"),
    segment(RT_MESSAGE_MODES, cur, "data-message-mode", rtSetMessageMode));
  styleRow.hidden = menuRow && view === "digest";
  return [
    row(_t("消息展示"), _t("消息展示"), segment(RT_REPLY_VIEWS, view, "data-reply-view", rtSetReplyView)),
    styleRow
  ];
}

/** 桌面「更多」菜单：部署、受管单聊的消息展示；归档 / 恢复放在最下面，分隔线隔开（和手机「⋮」一样收在菜单里）。 */
function rtDesktopDeployMore(s, archive = null) {
  const control = rtDeployControl(s);
  const singleChat = !s.roomRef && !s.comparisonRef && !s.projectRef;
  if (!control && !singleChat && !archive) return null;
  const hide = () => { try { menu.hidePopover?.(); } catch { /* ignore */ } };
  const archiveItem = archive ? h("button", {
    type: "button", class: "rt-more-menu-act", title: archive.title, disabled: archive.disabled,
    onclick: (ev) => { hide(); archive.onclick(ev.currentTarget); }
  }, rtMiniIcon(RT_ARCHIVE_ICON, { size: 16 }), archive.label) : null;
  const menu = h("div", { id: "rt-deploy-more", popover: "auto", role: "dialog", class: "rt-deploy-more-menu", "aria-label": _t("会话更多操作") },
    control,
    singleChat ? rtMessageModeMenuItem({ onToggle: hide }) : null,
    archiveItem && (control || singleChat) ? h("span", { class: "rt-more-menu-sep", role: "separator" }) : null,
    archiveItem);
  const button = h("button", { type: "button", class: "rt-icon-link rt-more-btn", "aria-label": _t("更多"), title: _t("更多"), "aria-expanded": "false", "aria-haspopup": "dialog", popovertarget: "rt-deploy-more" }, rtMoreDotsIcon());
  menu.addEventListener("toggle", ev => {
    button.setAttribute("aria-expanded", String(ev.newState === "open"));
    if (ev.newState !== "open") { if (rtDeployMenuAnchor?.menu === menu) rtDeployMenuAnchor = null; return; }
    rtTrackDeployMenu(button, menu);
    rtPlaceDeployMenu(button, menu);
    menu.querySelector("button")?.focus({ preventScroll: true });
  });
  return h("span", { class: "rt-desktop-more" }, button, menu);
}

/**
 * direct：从快捷回复里的「部署」点进来，等同点「空闲时部署 / 提交并在空闲时部署」并在确认框里点确定
 * （提交说明用确认框的默认值，即会话标题）；info 是刚读到的部署状态，不再重读。
 */
// 同一会话只跟踪一次。刷新后凭回执继续读取，不重发有副作用的 POST。
const rtPreparing = new Map();
function rtAwaitPreparation(id, job) {
  const active = rtPreparing.get(id);
  if (active) return active.promise;
  const key = "rt-deploy-preparation:" + id;
  try { sessionStorage.setItem(key, JSON.stringify(job)); } catch { /* 禁用存储时由部署概览恢复 */ }
  const poll = async () => {
    let failures = 0;
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, failures ? 3000 : 1000));
      try {
        const result = await api(`/api/runtime-sessions/${id}/deploy?preparation=${encodeURIComponent(job.id)}`);
        if (!result.preparation) return result;
        if (job.phase !== result.preparation.phase) {
          job.phase = result.preparation.phase;
          if (rtId() === id) rtPatchDeployStatus();
          rtSyncPreparingMarker(id);
        }
        failures = 0;
      } catch (e) {
        if ((!e.status || [408, 502, 503, 504].includes(e.status)) && ++failures < 5) continue;
        throw e;
      }
    }
  };
  const promise = poll().finally(() => {
    rtPreparing.delete(id);
    const st = ui.rt.deploy;
    if (st?.id === id && st.info?.preparation?.id === job.id) delete st.info.preparation;
    try { sessionStorage.removeItem(key); } catch { /* 存储不可用 */ }
  });
  rtPreparing.set(id, { job, promise });
  rtMarkDeploySubmitting(id, null);
  if (rtId() === id) rtRenderSoft();
  return promise;
}

function rtResumePreparation(id, d) {
  if (rtPreparing.has(id)) return;
  let job = d.preparation;
  if (!job && !rtDeployMine(d, id)) {
    try { job = JSON.parse(sessionStorage.getItem("rt-deploy-preparation:" + id)); } catch { /* 无本地回执 */ }
  }
  if (!job?.id) return;
  void rtAwaitPreparation(id, job).then(result => {
    if (rtId() === id && result.autoResolve?.phase === "needs-human") ui.rt.error = result.autoResolve.reason;
  }).catch(e => {
    if (rtId() === id) ui.rt.error = e.message;
  }).finally(() => { if (rtId() === id) void rtLoadDeploy(id); });
}

async function rtDeployAsk(s, { direct = false, info = null, state = null } = {}) {
  const id = s.platformSessionId;
  const gen = ui.rt.gen, current = () => rtReadCurrent(id, gen);
  const st = state || ui.rt.deploy;
  // direct 是用户已经点了提交：一旦开始就要做完，中途切到别的会话也不能中断（只是结果不能写进别的会话的页面）。
  const proceed = () => direct || current();
  if (!st || st.id !== id || !proceed() || rtPreparing.has(id)) return false;
  // 还在这个会话页就写在页面上；已经切走就用列表顶部的提示条说明结果，别写进现在看的会话。
  const note = (kind, msg) => {
    if (current()) { ui.rt[kind] = msg; return; }
    globalThis.piNotice?.show({ key: `deploy-result:${id}`, scene: "deploy", tone: kind === "error" ? "error" : "info", text: `「${s.title || _t("会话")}」${msg}`, ttl: 8000 });
  };
  st.busy = true;
  if (current()) { ui.rt.error = ""; ui.rt.flash = ""; rtRenderSoft(); }
  try {
    const d = info || await api(`/api/runtime-sessions/${id}/deploy`);
    if (!proceed()) return false;
    st.info = d;
    if (d.preparation) { rtResumePreparation(id, d); return false; }
    const queued = rtDeployMine(d, id);
    if (queued) { const msg = _t("已登记过：空闲时部署 {v1}（{subject}），结果会发回这个会话。", { v1: rtSha(queued.sha), subject: queued.subject }); announce(msg); return false; }
    if (!d.eligible) { const msg = d.reason || _t("这个会话不能请求部署"); note("error", msg); return false; }
    const wt = d.mode === "worktree" ? d.worktree : null;
    // 共享目录里的会话：改动不会自动进 main；main 上没有新提交时说明原因，而不是只说「已经在线上」
    if (!wt && d.live && d.live.sha === d.main.sha) { const msg = _t("{branch} 的 {v2} 已经在线上，没有新提交可部署。{v3}", { branch: d.branch, v2: rtSha(d.main.sha), v3: d.note || "" }); note("flash", msg); return false; }
    if (wt && !wt.changes.length && !wt.ahead) { const msg = _t("这个会话的 worktree 里没有新改动（和 {branch} 一样），不用部署。", { branch: d.branch }); note("flash", msg); return false; }
    if (wt && ["creating", "running", "waiting-input", "stopping"].includes((current() ? ui.rt.view?.session || s : s).status)) { const msg = _t("会话还在运行，等这一轮结束再提交。"); note("flash", msg); return false; }
    const act = d.activity || {};
    const waits = [
      ...(act.active || []).map((x) => _t("· 会话「{title}」{v2}{v3}", { title: x.title, v2: RT_STATUS[x.status] ? RT_STATUS[x.status][0] : x.status, v3: x.platformSessionId === id ? _t("（就是这个会话，这一轮结束后）") : "" })),
      act.pendingApprovals ? _t("· 待审批 {pendingApprovals} 项", { pendingApprovals: act.pendingApprovals }) : "", act.queued ? _t("· 排队 {queued} 项", { queued: act.queued }) : "", act.unknownOps ? _t("· 结果未知 {unknownOps} 项", { unknownOps: act.unknownOps }) : ""
    ].filter(Boolean);
    const tail = [
      d.live ? _t("线上现在是 {v1}（{subject}）。", { v1: rtSha(d.live.sha), subject: d.live.subject }) : "",
      waits.length ? _t("要等这些结束后才开始部署：\n{v1}", { v1: waits.join("\n") }) : _t("现在没有在跑的会话，稍后就会开始部署。"),
      _t("部署前会自动合并最新 main、线上版本与要部署的提交；无冲突会继续部署，有代码冲突才停下来。"),
      _t("部署会先跑类型检查和 web 测试（几分钟），通过后重启服务；重启时不能有会话在跑，所以会一直等到全部空闲（最多 6 小时）。结果会作为一条消息发回这个会话。")
    ].filter(Boolean);
    let message;
    if (wt) {
      const files = wt.changes.slice(0, 12).map((c) => `· ${c.path}`);
      const head = [
        wt.changes.length ? _t("提交这个会话 worktree 里的 {length} 个改动：\n{v2}{v3}", { length: wt.changes.length, v2: files.join("\n"), v3: wt.changes.length > files.length ? _t("\n· …另有 {v1} 个", { v1: wt.changes.length - files.length }) : "" }) : "",
        wt.ahead ? _t("已有 {ahead} 个提交还没进 {branch}。", { ahead: wt.ahead, branch: d.branch }) : "",
        wt.behind ? _t("{branch} 之后又有 {behind} 个新提交：会先把这个会话的改动移到最新的 {v3} 上，冲突就停下、不部署。", { branch: d.branch, behind: wt.behind, v3: d.branch }) : "",
        _t("然后空闲时部署这个提交（它先留在会话分支 {branch} 上）：类型检查、测试都通过并上线成功后，才把 {v2} 前移到它；没通过 {v3} 不变。", { branch: wt.branch, v2: d.branch, v3: d.branch })
      ].filter(Boolean);
      message = direct ? s.title || "" : prompt([...head, ...tail, wt.changes.length ? _t("提交说明：") : _t("确定吗？（说明不会用到）")].join("\n\n"), s.title || "");
      if (message === null) return false;
    } else if (!direct && !confirm([_t("空闲时部署 {branch} 的 {v2}（{subject}）？", { branch: d.branch, v2: rtSha(d.main.sha), subject: d.main.subject }), ...tail, d.note ? _t("注意：{note}", { note: d.note }) : ""].filter(Boolean).join("\n\n"))) return false;
    st.preparingAt = new Date().toISOString();
    // 列表不等服务端回执：这一刻就显示「提交中」并开始计时
    rtMarkDeploySubmitting(id, st.preparingAt);
    if (current()) rtRenderSoft();
    const accepted = await api(`/api/runtime-sessions/${id}/deploy`, { method: "POST", headers: { Prefer: "respond-async" }, body: JSON.stringify({ expectedSha: d.main.sha, ...(wt ? { message } : {}) }) });
    const r = accepted.preparation ? await rtAwaitPreparation(id, accepted.preparation) : accepted;
    st.info = r;
    if (r.preflight && !r.request) {
      // 后台预跑已确认这份改动有检查没过：没有排队，平台已让会话先修，修好后自动提交部署
      const ar = r.autoResolve || {};
      const what = [r.preflight.typecheck ? _t("类型检查") : "", (r.preflight.files || []).join(_t("、"))].filter(Boolean).join(_t("、"));
      if (ar.phase === "resolving") announce(_t("{prefix}{v2}后台预跑已发现检查没过（{v3}）：没有排队，已交给会话先修，修好后自动提交部署。", { prefix: "", v2: r.preflight.committed ? _t("已提交 {v1}，", { v1: rtSha(r.preflight.committed) }) : "", v3: what || _t("测试失败") }));
      else { const msg = _t("自动部署需要你处理：{v1}", { v1: ar.reason || r.preflight.message }); note("error", msg); }
      if (current()) { void rtLoadView(id, gen).then(() => { if (current()) rtRenderSoft(); }); void rtLoadDeploy(id); }
      else rtRefreshDeployCache(id);
      return false;
    }
    if (r.conflict && !r.request) {
      // 和 main 冲突：平台已让会话自己合并解决，结束后自动重新提交部署；自动处理不了才需要人
      const ar = r.autoResolve || {};
      const files = (r.conflict.conflicts || []).join(_t("、"));
      if (ar.phase === "resolving") {
        // 只写这一下点的结果；后续进展（这一轮结束后自动重新提交部署）由时间线末尾的状态行说明，不在这重复
        const msg = _t("{prefix}{v2}和 {branch} 冲突（{v4}）：已交给会话自动合并解决。", { prefix: "", v2: r.conflict.committed ? _t("已提交 {v1}，", { v1: rtSha(r.conflict.committed) }) : "", branch: d.branch, v4: files || _t("代码冲突") });
        announce(msg);
      } else { const msg = _t("自动部署需要你处理：{v1}", { v1: ar.reason || r.conflict.message }); note("error", msg); }
      if (current()) { void rtLoadView(id, gen).then(() => { if (current()) rtRenderSoft(); }); void rtLoadDeploy(id); }
      else rtRefreshDeployCache(id);
      return false;
    }
    const msg = _t("{v1}已登记：空闲时部署 {v2}。结果会发回这个会话。{v3}", { v1: r.committed ? _t("已提交 {v1}{v2}，", { v1: rtSha(r.committed), v2: r.rebased ? _t("（已移到最新的 {branch} 上{v2}）", { branch: d.branch, v2: r.autoResolvedAssets ? _t("，自动解决了 index.html 的 {autoResolvedAssets} 处版本号冲突", { autoResolvedAssets: r.autoResolvedAssets }) : "" }) : "" }) : "", v2: rtSha(r.request.sha), v3: direct && !wt && d.note ? _t("注意：{note}", { note: d.note }) : "" });
    announce(msg);
    // 登记结果由部署消息和状态行呈现；共享目录注意事项仍需单独提醒。
    if (direct && !wt && d.note) note("flash", _t("注意：{note}", { note: d.note }));
    else if (!current()) note("flash", msg);
    if (current()) void rtLoadDeploy(id); else rtRefreshDeployCache(id);
    return r;
  } catch (e) {
    const duplicate = e.code === "RT_DEPLOY_DUPLICATE" && e.details && e.details.duplicate;
    if (duplicate) {
      // 同一份代码已经排队或部署中：刷新部署状态，界面立即给出「查看部署进度」入口，不再只报重复。
      if (current()) await rtLoadDeploy(id); else rtRefreshDeployCache(id);
      const msg = _t("{v1}；已更新部署状态，可点「查看部署进度」。", { v1: e.message });
      note("error", msg);
      return false;
    }
    note("error", e.message);
    // 断线或切槽后按当前队列核对，不能重放提交。
    if (current() && st.preparingAt) void rtLoadDeploy(id);
    return false;
  }
  finally { if (st.preparingAt) rtMarkDeploySubmitting(id, null); delete st.preparingAt; st.busy = false; if (current()) rtRenderSoft(); else if (rtId() === id) void rtLoadDeploy(id); }
}

async function rtDeployCancel(s, q) {
  const id = s.platformSessionId, gen = ui.rt.gen, current = () => rtReadCurrent(id, gen);
  if (!current()) return;
  if (!confirm(_t("取消空闲时部署 {v1}（{subject}）？", { v1: rtSha(q.sha), subject: q.subject }))) return;
  const st = ui.rt.deploy;
  st.busy = true; rtRenderSoft();
  try {
    const info = await api(`/api/runtime-sessions/${id}/deploy/${encodeURIComponent(q.id)}`, { method: "DELETE" });
    if (!current()) return;
    st.info = info;
    announce(_t("已取消部署 {v1}", { v1: rtSha(q.sha) }));
  } catch (e) { if (current()) ui.rt.error = e.message; }
  finally { st.busy = false; if (current()) rtRenderSoft(); }
}

/** 独立 worktree 的会话显示原来选的目录（仓库根 + 子目录）；实际改动位置另行列出 */
/**
 * 开始改之后（v4.37）：问答阶段的消息接在对话最前面（翻到这个会话的开头才出现），用户看来是同一段对话。
 * 保留人的消息、助手的文字回复及首条消息前的选模通知。读不到就不显示，不影响后面的对话。
 */
function rtUpgradeSource(s) {
  return s?.handoff?.reason === "upgrade" ? s.handoff.from?.platformSessionId : "";
}
// 默认只读最近一页。点到更早的问答时，沿来源会话自己的游标补到目标，不能混用两边的 seq。
async function rtLoadUpgradePrelude(from, targetSeq, current) {
  const cache = (ui.rt.upgradePrelude ||= {});
  const hit = cache[from] ||= {};
  while (current() && (!hit.events || (hit.before && targetSeq < hit.before))) {
    const before = hit.before;
    hit.loading ||= api(`/api/runtime-sessions/${encodeURIComponent(from)}/messages?kind=conversation&limit=200${before ? "&before=" + before : ""}`).then(m => {
      const rows = m.events || [];
      const events = rows.filter(e => rtIsCodexSelectionNotice(e) || (e.kind === "message" && !e.partial && !e.subagent &&
        (e.role === "user" ? rtUserAuthored(e) : e.role === "assistant" && String(e.text || "").trim())));
      hit.events = events.concat(hit.events || []);
      hit.before = m.hasMoreBefore && (!before || rows[0]?.seq < before) ? rows[0]?.seq : null;
    }).finally(() => { hit.loading = null; });
    await hit.loading;
  }
}
function rtUpgradePrelude(s) {
  const from = rtUpgradeSource(s);
  if (!from || ui.rt.hasMoreBefore) return null;
  const hit = ui.rt.upgradePrelude?.[from];
  if (!hit?.events) {
    if (!hit?.loading) {
      const current = () => rtId() === s.platformSessionId;
      void rtLoadUpgradePrelude(from, Infinity, current).then(() => {
        if (current() && ui.rt.upgradePrelude[from]?.events.length) renderMain();
      }).catch(() => {});
    }
    return null;
  }
  // 序号只给导航用。data-ev-seq 保留给当前会话的实时更新和分页。
  return hit.events.map(e => {
    if (rtIsCodexSelectionNotice(e)) {
      const row = rtEventRow({ ...e, key: `prelude:${e.key}` }, from);
      row.removeAttribute("data-ev-seq");
      row.dataset.rtUpgradeFrom = from;
      row.dataset.preludeSeq = e.seq;
      return row;
    }
    const attrs = { class: "rt-row " + e.role, "data-ev-key": `prelude:${e.key}`, "data-rt-upgrade-from": from, "data-prelude-seq": e.seq };
    return e.role === "user"
      ? h("div", attrs, h("div", { class: "rt-bubble user" }, rtText(rtMessageParts(e)?.userText || e.text || _t("图片 / 附件消息"), from)))
      : h("div", attrs, rtMarkdown(e.text, { sessionId: from }));
  });
}
function rtShownWorkspace(s) {
  const w = s.worktree;
  return w ? (w.subdir ? `${w.repoRoot}/${w.subdir}` : w.repoRoot) : s.workspace;
}

/** 会话副标题：模型 / 运行时 / 工作目录 / 状态；手机上默认收起，点「模型/运行时」展开。 */
function rtSubText(s, model, v) {
  return [rtModelName(s.runtimeKind, model) || _t("模型未知"), RT_KIND[s.runtimeKind], s.mode === "chat" ? "" : rtShownWorkspace(s), s.worktree ? _t("独立 worktree {branch}", { branch: s.worktree.branch }) : "", rtStatusReasonText(s, v)].filter(Boolean).join(" · ");
}
/** 状态说明去重用的文字（不带计时）：和 rtBaseStateBadge 同一套，空闲时优先显示最后一轮的结果。 */
function rtStatusLabel(s, v) {
  if (s.status === "idle" && v && v.session && (v.session.turns || []).length) {
    const last = v.session.turns[v.session.turns.length - 1];
    if (last.status === "completed") return _t("本轮完成");
    if (last.status === "failed") return _t("本轮失败");
    if (last.status === "cancelled") return _t("已停止");
  }
  return (RT_STATUS[s.status] || [String(s.status)])[0];
}
/** 副标题里的状态说明去重：「本机运行中」「本轮完成」这类只重复标签的文字不再显示，保留额外说明。 */
function rtStatusReasonText(s, v) {
  const reason = (s.statusReason || "").trim();
  if (!reason) return "";
  const label = rtStatusLabel(s, v);
  if (!label || !reason.includes(label)) return reason;
  return reason.split(label).join("")
    .replace(/^(本轮|本机|当前|这一轮|会话)/, "")
    .replace(/^[：:，,。；;、\s（(【\[]+|[：:，,。；;、\s）)】\]]+$/g, "")
    .trim();
}
function rtSubLinks(s) {
  return [
    s.roomRef ? h("p", { class: "small" }, h("a", { href: `#/rt/room/${s.roomRef.roomId}` }, _t("← 群聊"))) : null,
    s.comparisonRef ? h("p", { class: "small" }, h("a", { href: `#/rt/compare/${s.comparisonRef.groupId}` }, _t("← 对比组 · 通道 {laneNo}", { laneNo: s.comparisonRef.laneNo }))) : null
  ].filter(Boolean);
}
/**
 * 详情头部的状态标签用的数据：会话自身的状态以详情为准（最新），叠加状态（验证 / 预约 / 额度续聊）
 * 取会话列表里同一条目录条目。推荐操作只在输入区展示。
 * 部署（含部署门禁验证）不进详情头部：消息流里已有部署状态行。
 * 详情的 turns 折成列表同款的 latestTurn；服务通知这类虚拟会话没有 turns，退回目录里的 latestTurn。
 */
function rtDetailStateEntry(v, s) {
  const id = s.platformSessionId, dir = rtDirEntry(id) || {};
  const last = Array.isArray(s.turns) && s.turns.length ? s.turns[s.turns.length - 1] : null;
  const keepQueued = dir.latestTurn && dir.latestTurn.status === "queued" && dir.latestTurn.queuedAt ? { queuedAt: dir.latestTurn.queuedAt } : {};
  const latestTurn = last
    ? { turnNo: last.turnNo, status: last.status, ...(last.status === "queued" ? keepQueued : {}), ...(last.startedAt ? { startedAt: last.startedAt } : {}), ...(last.endedAt ? { endedAt: last.endedAt } : {}) }
    : dir.latestTurn;
  const q = s.status === "interrupted" ? s.quotaResume : null;
  const quotaResumeNext = q && Number.isFinite(Date.parse(q.scheduledFor))
    ? { scheduledFor: q.scheduledFor, window: q.window, known: q.known, ...(q.mismatch ? { mismatch: q.mismatch } : {}) } : undefined;
  // 部署进度 / 部署门禁验证已在消息流里有状态行，详情头部不再重复显示部署标签（列表行照常显示）
  const vp = dir.verify?.profile;
  const verify = dir.verify && vp !== "deploy-gate" && vp !== "deploy-fast" ? dir.verify : undefined;
  // 单测会把本函数单独抽出执行（见 rt-status-badge-no-turns.test.ts），这里不依赖 runtime-directory.js 的辅助函数
  const stage = dir.stage || (s.stage === "chat" || s.stage === "build" ? s.stage : s.mode === "chat" ? "chat" : "build");
  return { ...dir, id, stage, status: s.status, statusReason: s.statusReason, observation: s.sourceMode === "platform-managed" ? s.observation : undefined, latestTurn, quotaResumeNext, deploy: undefined, quickAction: undefined, verify };
}
/** 详情头部的状态标签（一到两个，带 data-rt-head-state 方便就地替换）：排队时把队列位置放进悬停说明。 */
function rtDetailStateBadges(v, s) {
  const nodes = rtSessionStatusBadges(rtDetailStateEntry(v, s));
  for (const node of nodes) {
    node.setAttribute("data-rt-head-state", "");
    if (v.queuePosition && node.getAttribute("data-rt-state") === "queued") node.title = _t("{v1}排队第 {queuePosition} 位", { v1: node.title ? `${node.title}；` : "", queuePosition: v.queuePosition });
  }
  return nodes;
}
/** 目录或部署状态刷新后：就地换掉头部的状态标签，不重绘整个头部（和列表行同源） */
function rtSyncDetailStateTags() {
  if (ui.view !== "rt") return;
  const v = ui.rt.view;
  if (!v?.session || v.session.platformSessionId !== rtId()) return;
  for (const box of document.querySelectorAll(".rt-title-tags")) {
    const old = [...box.querySelectorAll(":scope > [data-rt-head-state]")];
    if (!old.length) continue;
    const next = rtDetailStateBadges(v, v.session);
    old[0].before(...next);
    for (const node of old) node.remove();
  }
}
function rtTitleTags(v, s, a, managed, busy, entry, withActions = true) {
  return h("div", { class: "rt-title-tags" },
    managed ? null : badge(_t("只读历史"), ""),
    s.archived ? badge(_t("已归档"), "") : null,
    ...rtDetailStateBadges(v, s),
    rtLinkedNoteTag(v),
    rtNoticeTag(v),
    rtRecommendationTag(v),
    rtHandoffTag(s),
    withActions ? rtHeadActions(s, a, managed, busy, entry) : null);
}

/**
 * 桌面头部右侧只有一枚玻璃胶囊（和会话列表右上角的工具胶囊同款）：左「更多」、右会话信息开关。
 * 归档 / 恢复收进「更多」菜单；只读会话没有「更多」，胶囊里只剩开关。手机头部另走「⋮」。
 */
function rtHeadActions(s, a, managed, busy, entry) {
  const control = managed && a && a.control;
  const archive = control && !busy ? {
    label: s.archived ? _t("恢复") : _t("归档"),
    title: s.archived ? _t("恢复到列表，不会恢复已删除的 worktree") : s.worktree ? _t("归档并删除 worktree，未提交、未合并改动将丢弃") : _t("归档"),
    disabled: rtArchivePending.has(s.platformSessionId),
    onclick: (btn) => void rtRequestArchive(entry, !entry.archived, btn)
  } : null;
  const more = control ? rtDesktopDeployMore(s, archive) : null;
  return rtNavGlass(h("div", { class: "rt-head-acts" },
    rtHeadPill(_t("会话操作"), [rtInviteLink(s), more, rtSideToggle()])));
}

/**
 * 会话里的提示不长期占据正文顶部，也不混在同一个弹层里：
 * - 授权入口（盾牌图标 + 数字）：权限模式 / 合约门禁说明、本会话已全部授权的撤销；
 * - 推荐任务入口（叠层待办图标 + 数字）：从推荐任务发起的会话，展示启动时需求与来源待办；
 *   推荐任务本质上是待办聚合，沿用待办入口的位置，图形叠层区分，颜色与授权入口一致。
 * 两者都在标题标签行末尾，点开才展开；单条关联待办另有自己的待办图标。
 */
function rtNoticeItems(v) {
  const s = v && v.session;
  if (!s) return [];
  const items = [];
  if (v.executionNotice) items.push({ key: "gate", text: v.executionNotice });
  if (s.runtimeKind === "pi" && s.sourceMode === "platform-managed" && s.nativeSessionId) items.push({ key: "runtime-grants" });
  for (const grant of v.localDataGrants || []) items.push({ key: "local-grant", grant });
  if (s.approvalGrant) items.push({ key: "grant", grant: s.approvalGrant });
  // 界面改动授权：确认高保真稿时绑定的设计合同（每个应用一条）
  for (const g of Array.isArray(v.designGrants) ? v.designGrants : []) if (g && g.id) items.push({ key: "design-grant", designGrant: g });
  if (s.recommendationRef) items.push({ key: "recommendation", ref: s.recommendationRef, loading: ui.rt.linkedNoteFor !== s.platformSessionId, notes: ui.rt.linkedRecommendationNotes });
  return items;
}
/** 授权入口只收权限相关提示：推荐任务有自己的入口，不混进授权弹层。 */
function rtGrantNoticeItems(v) {
  return rtNoticeItems(v).filter((item) => item.key === "gate" || item.key === "local-grant" || item.key === "grant" || item.key === "runtime-grants" || item.key === "design-grant");
}
/** 推荐任务入口单独计数，不占用授权入口的数字。 */
function rtRecommendationNoticeItems(v) {
  return rtNoticeItems(v).filter((item) => item.key === "recommendation");
}
function rtLinkedNoteItem(v) {
  const s = v && v.session;
  const noteId = s?.noteRef?.noteId;
  if (!noteId) return null;
  const forThis = ui.rt.linkedNoteFor === s.platformSessionId;
  return { key: "note", noteId, loading: !forThis, note: forThis ? ui.rt.linkedNote : null };
}
/**
 * 会话详情标题行的关联待办：单独一个图标，点开看记录并就地标记完成 / 跳去查看。
 * 一个会话最多关联一条待办：数字取实际读到的记录数（1），记录被删后为 0；仍在读取或读取失败时
 * 不显示数字（不知道实际数量，不能用 0 冒充）。没有 noteRef 时整个图标（连同数字）都不渲染。
 * 数字样式与授权 / 推荐任务入口共用 .rt-notice-count，按钮的点击与弹层行为不变。
 */
function rtLinkedNoteTag(v) {
  const item = rtLinkedNoteItem(v);
  if (!item) return null;
  const open = !!ui.rt.noteOpen;
  // 笔记没有完成状态：关联的是笔记时文案说「笔记」，也不带「已完成」。
  const isNote = item.note?.kind === "note";
  const done = !isNote && item.note?.done;
  const count = item.loading || (!item.note && ui.rt.linkedNoteError) ? null : item.note ? 1 : 0;
  const name = isNote ? _t("关联笔记") : _t("关联待办");
  const detail = item.loading ? _t("正在读取待办记录…") : !item.note ? _t("关联的待办记录已被删除") : item.note.text || name;
  const label = isNote ? _t("关联笔记{v1}", { v1: count == null ? "" : _t(" {count} 条", { count }) })
    : _t("关联待办{v1}{v2}", { v1: count == null ? "" : _t(" {count} 条", { count }), v2: done ? _t("，已完成") : "" });
  return h("span", { class: `rt-note-pop${open ? " open" : ""}` },
    h("button", { type: "button", class: "rt-note-tag", "data-rt-note-tag": "", "data-note-id": item.noteId,
      "aria-expanded": String(open), "aria-controls": "rt-note-sheet",
      title: [count == null ? name : isNote ? _t("关联笔记 {count} 条", { count }) : _t("关联待办 {count} 条{v2}", { count, v2: done ? _t("（已完成）") : "" }), detail].filter(Boolean).join("："), "aria-label": label,
      onclick: () => rtToggleNote(!ui.rt.noteOpen) },
      rtMiniIcon(RT_MINI_PATHS.note, { size: 14 }),
      count == null ? null : h("span", { class: "rt-notice-count" }, String(count))),
    h("button", { type: "button", class: "rt-note-backdrop", tabindex: "-1", "aria-label": isNote ? _t("关闭关联笔记") : _t("关闭关联待办"), onclick: () => rtToggleNote(false) }),
    h("div", { class: "rt-note-sheet", id: "rt-note-sheet", role: "dialog", "aria-modal": "true", tabindex: "-1", "aria-label": name, onkeydown: rtNoticeKeydown(() => rtToggleNote(false)) },
      h("div", { class: "rt-notice-heading" },
        h("p", { class: "rt-notice-title" }, name),
        h("button", { type: "button", class: "btn small", "aria-label": isNote ? _t("关闭关联笔记弹窗") : _t("关闭关联待办弹窗"), onclick: () => rtToggleNote(false) }, _t("关闭"))),
      rtLinkedNoteNotice(item)));
}
/** 提示弹层的键盘行为：Esc 关闭，Tab 在弹层内循环。 */
function rtNoticeKeydown(close) {
  return (ev) => {
    if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); close(); }
    if (ev.key === "Tab") {
      const buttons = [...ev.currentTarget.querySelectorAll("button:not(:disabled)")];
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last?.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first?.focus(); }
    }
  };
}
/** 标题行的授权入口：盾牌图标 + 数字 = 授权相关提示条数（合约门禁说明 + 授权撤销）。 */
/**
 * 卡住看门狗的自动中止开关（默认开）：关掉后仍会在 2/5/10 分钟提醒，但不会打断本轮。
 * 放在「授权」入口里，不占新地方也不进正文。
 */
function rtStallGuardRow(v) {
  const s = v.session, on = s.stallGuardAutoAbort !== false;
  const canAct = !!ui.rt.access?.control && ui.rt.statusConfirmed !== false && !ui.rt.busy;
  return h("div", { class: "rt-notice-item rt-stall-guard", role: "group", "aria-label": _t("卡住自动中止") },
    h("p", { class: "rt-notice-item-text" }, on
      ? _t("卡住的工具会自动中止：单个工具连续运行 2 / 5 / 10 分钟各提醒一次，20 分钟没结束就停掉这一轮（浏览器工具从 5 分钟开始提醒）。")
      : _t("卡住的工具只提醒不中止：2 / 5 / 10 分钟各提醒一次（浏览器工具从 5 分钟开始），停下来由你决定。")),
    h("button", { type: "button", class: "btn small", disabled: !canAct, onclick: () => rtSetStallGuard(!on) }, on ? _t("关掉自动中止") : _t("开启自动中止")));
}

async function rtSetStallGuard(autoAbort) {
  const id = rtId();
  if (ui.rt.statusConfirmed === false) return;
  const gen = ui.rt.gen;
  ui.rt.busy = "stall"; ui.rt.error = ""; rtRenderSoft();
  try {
    const r = await api(`/api/runtime-sessions/${id}/stall-guard`, { method: "POST", body: JSON.stringify({ autoAbort }) });
    if (rtReadCurrent(id, gen)) { ui.rt.view = { ...ui.rt.view, session: r.session }; announce(autoAbort ? _t("已开启卡住自动中止") : _t("已关闭卡住自动中止：仍会提醒，不会打断")); }
  } catch (e) { if (rtReadCurrent(id, gen)) { ui.rt.error = _t("设置失败：{message}", { message: e.message }); announce(_t("设置失败：{message}", { message: e.message })); } }
  if (rtReadCurrent(id, gen)) { ui.rt.busy = ""; await rtLoadView(id, gen); rtRenderSoft(); }
}

function rtNoticeTag(v) {
  const items = rtGrantNoticeItems(v);
  if (!items.length) return null;
  const open = !!ui.rt.noticeOpen;
  const hasRuntime = items.some(i => i.key === "runtime-grants");
  const grantState = ui.rt.runtimeGrants?.id === v.session.platformSessionId ? ui.rt.runtimeGrants : null;
  const kinds = [hasRuntime ? _t("runtime 授权管理") : null, items.some((i) => i.key === "gate") ? _t("合约门禁说明") : null, items.some((i) => i.key === "grant" || i.key === "local-grant") ? _t("授权撤销") : null, items.some((i) => i.key === "design-grant") ? _t("界面改动授权") : null].filter(Boolean).join(_t("、"));
  return h("span", { class: `rt-notice rt-grant${open ? " open" : ""}` },
    h("button", { type: "button", class: `badge accent rt-notice-tag${open ? " open" : ""}`, "data-rt-grant-tag": "", "aria-expanded": String(open), "aria-controls": "rt-notice-sheet",
      title: _t("授权 {length} 条：{kinds}", { length: items.length, kinds }), "aria-label": _t("授权提示 {length} 条", { length: items.length }),
      onclick: () => rtToggleNotice(!ui.rt.noticeOpen) },
      rtMiniIcon(RT_MINI_PATHS.shieldCheck, { size: 13 }),
      h("span", { class: "rt-notice-count" }, String(items.length))),
    h("button", { type: "button", class: "rt-notice-backdrop", tabindex: "-1", "aria-label": _t("关闭授权提示"), onclick: () => rtToggleNotice(false) }),
    h("div", { class: `rt-notice-sheet${hasRuntime ? " rt-runtime-grants-sheet" : ""}`, id: "rt-notice-sheet", role: "dialog", "aria-modal": "true", tabindex: "-1", "aria-label": _t("授权提示"), onkeydown: rtNoticeKeydown(() => rtToggleNotice(false)) },
      h("div", { class: "rt-notice-heading" },
        h("p", { class: "rt-notice-title" }, _t("授权（{length}）", { length: items.length })),
        h("button", { type: "button", class: "btn small", "aria-label": _t("关闭授权提示弹窗"), onclick: () => rtToggleNotice(false) }, _t("关闭"))),
      h("div", {class:"rt-notice-body",onscroll:ev=>{const state=ui.rt.runtimeGrants;if(hasRuntime&&state?.id===v.session.platformSessionId)state.scroll=ev.currentTarget.scrollTop;}}, ...(hasRuntime?[rtStallGuardRow(v)]:[]), ...items.map(rtNoticeItem)),
      hasRuntime ? h("div",{class:"rt-runtime-grants-footer"},
        h("button",{type:"button",class:"btn small",disabled:!!grantState?.loading||!!grantState?.busy,onclick:()=>rtLoadRuntimeGrants()},_t("刷新授权")),
        ui.rt.access?.control && ui.rt.statusConfirmed !== false ? h("button",{type:"button",class:"btn small",disabled:!grantState?.data?.grants?.length||!!grantState?.loading||!!grantState?.busy,onclick:()=>rtRevokeRuntimeGrant()},_t("撤销全部 runtime 授权")) : null) : null));
}
/** 推荐任务入口：与授权入口分开，弹层里只放推荐任务内容。推荐是待办聚合，叠层待办图形与单条待办区分，颜色与授权入口一致。 */
function rtRecommendationTag(v) {
  const items = rtRecommendationNoticeItems(v);
  if (!items.length) return null;
  const ref = items[0].ref;
  const open = !!ui.rt.recommendationOpen;
  return h("span", { class: `rt-notice rt-recommendation${open ? " open" : ""}` },
    h("button", { type: "button", class: `rt-rec-tag${open ? " open" : ""}`, "data-rt-rec-tag": "", "aria-expanded": String(open), "aria-controls": "rt-rec-sheet",
      title: _t("推荐任务 {length} 条：{title} · {v3} 条待办", { length: items.length, title: ref.title, v3: ref.sources.length }), "aria-label": _t("推荐任务 {length} 条", { length: items.length }),
      onclick: () => rtToggleRecommendation(!ui.rt.recommendationOpen) },
      rtMiniIcon(RT_MINI_PATHS.recommendation, { size: 13 }),
      h("span", { class: "rt-notice-count" }, String(items.length))),
    h("button", { type: "button", class: "rt-notice-backdrop", tabindex: "-1", "aria-label": _t("关闭推荐任务"), onclick: () => rtToggleRecommendation(false) }),
    h("div", { class: "rt-notice-sheet rt-rec-sheet", id: "rt-rec-sheet", role: "dialog", "aria-modal": "true", tabindex: "-1", "aria-label": _t("推荐任务"), onkeydown: rtNoticeKeydown(() => rtToggleRecommendation(false)) },
      h("div", { class: "rt-notice-heading" },
        h("p", { class: "rt-notice-title" }, _t("推荐任务（{length}）", { length: items.length })),
        h("button", { type: "button", class: "btn small", "aria-label": _t("关闭推荐任务弹窗"), onclick: () => rtToggleRecommendation(false) }, _t("关闭"))),
      ...items.map(rtNoticeItem)));
}
/** 界面改动授权一条：哪个应用、按哪版稿哪个方案、绑定合同第几版，失效时说清楚要重新确认。 */
function rtDesignGrantNotice(g) {
  const n = Number(String(g.contract?.revision || "").replace(/^r/, ""));
  const contract = g.contract?.state === "pending" ? _t("合同改动 {v1} 处待生效", { v1: Number(g.contract.changes) || 0 }) : n ? _t("合同第 {n} 版", { n }) : _t("合同未签发");
  return h("div", { class: "rt-notice-item rt-design-grant", role: "status", "data-design-grant-item": g.id },
    h("p", { class: "rt-notice-item-text" },
      h("span", { class: `rt-cmp-tag ${g.valid ? "ok" : "warn"}` }, g.valid ? _t("界面改动授权") : _t("授权已失效")),
      _t(" {v1} · 高保真稿方案「{directionName}」 · {contract}", { v1: g.appName || g.appId, directionName: g.directionName, contract })),
    h("p", { class: "rt-notice-item-text muted small" }, g.status),
    h("a", { class: "btn small", href: `#/settings/designharness/app-${encodeURIComponent(g.appId)}`, onclick: () => rtToggleNotice(false) }, _t("查看设计合同")));
}
function rtNoticeItem(item) {
  if (item.key === "runtime-grants") return rtRuntimeGrantNotice();
  if (item.key === "design-grant") return rtDesignGrantNotice(item.designGrant);
  if (item.key === "gate") return h("div", { class: "rt-notice-item", role: "note" }, item.text);
  if (item.key === "recommendation") return rtLinkedRecommendationNotice(item);
  const g = item.grant;
  const canAct = ui.rt.access && ui.rt.access.control && ui.rt.statusConfirmed !== false;
  if (item.key === "local-grant") return h("div", { class: "rt-notice-item" },
    h("p", { class: "rt-notice-item-text" }, g.label),
    canAct ? h("button", { type: "button", class: "btn small", disabled: !!ui.rt.busy,
      "aria-label": _t("撤销授权：{label}", { label: g.label }), onclick: () => rtRevokeGrant(g.id) }, _t("撤销此授权")) : null);
  return h("div", { class: "rt-notice-item", role: "status" },
    h("p", { class: "rt-notice-item-text" }, _t("本会话已全部授权：本会话后续权限请求自动放行，提问仍需你回答（{grantedBy} · {v2}）。", { grantedBy: g.grantedBy, v2: new Date(g.at).toLocaleString() })),
    canAct ? h("button", { type: "button", class: "btn small", disabled: !!ui.rt.busy, onclick: () => rtRevokeGrant() }, _t("撤销全部授权")) : null,
    ui.rt.error ? h("p", { class: "field-error", role: "alert" }, ui.rt.error) : null);
}

function rtMoreKeydown(event) {
  if (!ui.rt.moreOpen) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    rtToggleMore(false);
    return;
  }
  if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
  const items = [...event.currentTarget.querySelectorAll(".rt-more-sheet button:enabled")].filter(el => el.getClientRects().length);
  if (!items.length) return;
  event.preventDefault();
  const step = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
  items[(items.indexOf(event.target) + step + items.length) % items.length].focus();
}

function rtHead(v) {
  const s = v.session;
  const a = ui.rt.access;
  const managed = s.sourceMode === "platform-managed";
  const busy = ["creating", "running", "waiting-input", "stopping"].includes(s.status);
  const model = s.effectiveModel || s.requestedModel;
  const entry = { id: s.platformSessionId, title: s.title, archived: !!s.archived };
  // 手机与桌面同一种头部（2026-12-18 去掉标题左侧 logo）：上行标题、下行状态标签；模型 · 运行时 · 目录默认收起，点标题展开（同一个开关、同一份内容）
  const subOpen = !!ui.rt.subOpen;
  const toggleSub = () => { if (ui.view !== "rt") return; ui.rt.subOpen = !subOpen; renderMain(); };
  const titleLine = h("div", { class: "rt-title-line" },
    h("h1", { class: "rt-title" },
      h("span", { class: "rt-title-toggle", role: "button", tabindex: "0", "aria-expanded": String(subOpen), "aria-controls": "rt-sub-body", title: subOpen ? _t("收起模型与运行时信息") : _t("展开模型与运行时信息"), onclick: toggleSub, onkeydown: (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggleSub(); } } },
        h("span", { class: "rt-title-text" }, s.title))));
  const subBlock = subOpen ? h("div", { class: "rt-sub-block", id: "rt-sub-body" },
    h("p", { class: "rt-sub-full-title" }, s.title),
    h("p", { class: "rt-sub rt-session-model muted small" },
      rtAvatar(s.runtimeKind, model, "sm", true),
      h("span", {}, rtSubText(s, model, v))),
    rtSubLinks(s)) : null;
  if (subOpen) requestAnimationFrame(() => rtSyncSubTitle());
  if (rtPhone.matches) {
    // 手机详情页：第一行返回 / 标题 / ⋮，第二行状态与部署标签；部署/归档收进「⋮」
    const deployCtrl = managed && a && a.control ? rtDeployControl(s, { menuRow: true }) : null;
    const canArchive = managed && a && a.control && !busy;
    const singleChat = managed && a && a.control && !s.roomRef && !s.comparisonRef && !s.projectRef;
    // 「⋮」里放部署、归档与受管单聊的消息展示模式；只读会话不弹出空菜单
    const moreActions = [
      deployCtrl ? h("div", { class: "rt-more-deploy" }, deployCtrl) : null,
      canArchive ? h("button", { type: "button", role: "menuitem", class: "rt-more-item", onclick: (ev) => { rtToggleMore(false); void rtRequestArchive(entry, !entry.archived, ev.currentTarget); } }, rtMiniIcon(RT_ARCHIVE_ICON, { className: "rt-archive-icon" }), h("span", { class: "rt-more-label" }, entry.archived ? _t("恢复") : _t("归档"))) : null,
      singleChat ? rtMessageModeMenuItem({ menuRow: true }) : null,
      // 开始改之后（v4.37）：在哪个目录改，点开看完整路径和分支
      s.worktree && !s.worktree.removedAt && s.handoff?.reason === "upgrade" ? h("button", { type: "button", role: "menuitem", class: "rt-more-item rt-more-workdir", title: rtShownWorkspace(s), onclick: () => { rtToggleMore(false); ui.rt.subOpen = true; renderMain(); } },
        h("span", { class: "rt-more-label" }, _t("工作目录 · {name}", { name: rtFolderName(rtShownWorkspace(s)) }))) : null,
    ].filter(Boolean);
    if (!moreActions.length) ui.rt.moreOpen = false;
    const more = moreActions.length ? h("div", { onkeydown: rtMoreKeydown, "data-restored": ui.rt.moreOpen ? "true" : null, class: `rt-more${ui.rt.moreOpen ? " open" : ""}` },
      h("button", { type: "button", class: "rt-icon-link rt-more-btn", "aria-label": _t("更多"), title: _t("更多"), "aria-haspopup": "menu", "aria-expanded": String(!!ui.rt.moreOpen), "aria-controls": "rt-more-sheet", onclick: () => rtToggleMore(!ui.rt.moreOpen) }, rtMoreDotsIcon()),
      h("button", { type: "button", class: "rt-more-backdrop", tabindex: "-1", "aria-label": _t("关闭菜单"), onclick: () => rtToggleMore(false) }),
      h("div", { class: "rt-more-sheet rt-more-acts pi-menu is-glass", id: "rt-more-sheet", role: "menu", "aria-label": _t("会话菜单") }, moreActions)) : null;
    const header = h("header", { class: "rt-head rt-head-phone rt-detail-head" },
      rtNavGlass(h("div", { class: "rt-head-nav" },
        h("button", { type: "button", class: "btn small rt-list-toggle rt-back", "aria-label": _t("会话列表"), "aria-expanded": String(ui.rt.listOpen || rtListPage()), onclick: () => rtOpenList() }, rtBackChevron()),
        titleLine,
        // 右上角操作组：和 PC 同一枚胶囊（拉人建群 + ⋯），不再是两个分开的按钮
        rtHeadPill(_t("会话操作"), [rtInviteLink(s), more]),
        rtTitleTags(v, s, a, managed, busy, entry, false))),
      subBlock);
    return header;
  }
  // 桌面：同一套两行头部，更多 / 归档留在右侧（空间够，不收进菜单），与标题、标签垂直居中
  return h("header", { class: "rt-head rt-head-pc rt-detail-head" },
    h("button", { type: "button", class: "btn small rt-list-toggle", "aria-expanded": String(ui.rt.listOpen || rtListPage()), onclick: () => rtOpenList() }, _t("会话列表")),
    h("div", { class: "rt-head-nav" },
      titleLine,
      rtTitleTags(v, s, a, managed, busy, entry, false),
      rtHeadActions(s, a, managed, busy, entry)),
    subBlock);
}

/**
 * 占位的真实消息是不是已经不在当前窗口里了。
 * 长会话进入时只加载最后一段（服务端默认 100 条，内存再裁到 200 条），早就发出去的那条用户消息会被裁进历史：
 * 这时占位永远等不到「真实消息替换」，重绘又会把它挂到时间线末尾，先发的消息就画到后面的回复下面了。
 * 只在「窗口开头已经被裁掉、而且发送点就在被裁的那段」时才丢；发送中的、以及窗口还开头的那几条都照旧显示。
 */
function rtOutgoingBeyondWindow(out) {
  if (!out.accepted) return false;
  const first = Number(ui.rt.events?.[0]?.seq);
  // 窗口还空着（刚建会话 / 正在加载）或不是从头开始：真实消息可能马上到，继续显示占位
  if (!Number.isFinite(first)) return false;
  if (!ui.rt.hasMoreBefore && first <= 1) return false;
  return Number.isFinite(Number(out.seq)) && Number(out.seq) < first;
}
/** 提交中显示发送中；服务器确认后立即显示已发送，直到对应真实消息替换占位。 */
function rtOutgoing(id = rtId()) {
  const out = ui.rt.outgoing?.[id];
  if (!out) return null;
  if(ui.rt.events.some((e)=>e.kind==='message' && e.role==='user' && (out.eventKey?e.key===out.eventKey:e.seq>out.seq))){delete ui.rt.outgoing[id];return null;}
  if (rtOutgoingBeyondWindow(out)) { delete ui.rt.outgoing[id]; return null; }
  return out;
}
function rtOutgoingSpec() {
  if (ui.rt.trimmedTail) return null;
  const out = rtOutgoing();
  if (!out) return null;
  const id = rtId();
  const sig = JSON.stringify(["outgoing", id, out.text || "", !!out.accepted, out.images || null, !!out.selectingModel]);
  return {
    sig,
    build: () => {
      const node = out.selectingModel
        ? h("div", { class: "rt-row note", "data-outgoing": "1", role: "status" }, _t("正在选择模型和推理强度"))
        : h("div", { class: "rt-row user rt-outgoing", "data-outgoing": "1" },
          h("div", { class: "rt-bubble user" }, rtText(out.text, id), rtAttachmentHistory(out.images, id)),
          h("div", { class: "rt-row-meta" }, h("span", { class: "muted small rt-outgoing-state" }, out.accepted ? _t("已发送") : _t("发送中…"))));
      node.rtStatusSig = sig;
      return node;
    },
  };
}
function rtOutgoingNode() {
  const spec = rtOutgoingSpec();
  return spec ? spec.build() : null;
}
/**
 * 本轮运行中在时间线末尾显示「思考中」，免得两段回复之间看起来像已经结束。
 * 等待审批有审批卡片、停止中单独提示；停在历史窗口（未追到最新）时不显示。
 */
function rtThinkingSpec() {
  if (ui.rt.trimmedTail) return null;
  const id = rtId();
  const s = ui.rt.view?.session;
  if (!s || s.platformSessionId !== id) return null;
  const label = s.status === "creating" ? _t("正在创建会话") : s.status === "queued" ? _t("等待运行") : s.status === "running" ? (ui.rt.events.some(e => e.role === "assistant") ? _t("正在思考") : _t("等待回复")) : s.status === "stopping" ? _t("正在停止") : null;
  if (!label) return null;
  // 末尾同时有进行中的部署：合成一行「正在思考 · 部署预发检查中 1m48s ›」，部署那半句是灰色小字，点开就是下面那条部署状态的详情
  const dep = rtDeployStatusSpec(true);
  const inline = dep && !dep.deployBefore ? dep.inline || null : null;
  // 极简模式：末尾那行「工作中」就是进度提示，不再重复一行正在思考（带部署半句时照常显示）
  if (s.status === "running" && !inline && typeof rtMinimalActive === "function" && rtMinimalActive(id)) return null;
  const sig = JSON.stringify(["thinking", id, label, inline]);
  return {
    sig,
    build: () => {
      // 思考中和执行记录共用小机器人：进行中用 AI 光谱彩色流动并轻微跳动
      const node = h("div", { class: `rt-row assistant rt-thinking${inline ? " has-deploy" : ""}`, "data-thinking": "1", role: "status" },
        h("span", { class: "rt-robot is-live", "aria-hidden": "true" }),
        h("span", { class: "rt-thinking-label" }, label),
        inline ? rtThinkingDeploy(inline) : null);
      node.rtStatusSig = sig;
      return node;
    },
  };
}
/** 思考行里的部署半句：点一下展开 / 收起末尾那条部署状态（它的标题行被藏起来，只露出详情） */
function rtThinkingDeploy({ title, at, fold }) {
  const name = /部署|回滚|发布/.test(title) ? title : _t("部署{title}", { title });
  const iso = at ? String(at).replace(" ", "T") : "";
  const ms = Date.parse(iso);
  const open = !!(ui.rt.openFolds || {})[fold];
  return h("button", { type: "button", class: "rt-thinking-deploy", "aria-expanded": String(open), "aria-label": _t("{name}，展开或收起部署详情", { name }),
    onclick: (ev) => {
      const btn = ev.currentTarget;
      const details = btn.closest(".rt-transcript")?.querySelector("[data-deploy-status]:not([data-deploy-before]) > details");
      if (!details) return;
      details.open = !details.open;
      btn.setAttribute("aria-expanded", String(details.open));
    } },
    h("span", { class: "rt-thinking-sep", "aria-hidden": "true" }, "·"),
    h("span", {}, name),
    Number.isFinite(ms) ? h("span", { class: "rt-system-elapsed", "data-rt-deploy-row-start": iso, title: _t("本阶段已用时") }, rtDeployDuration(Date.now() - ms)) : null,
    h("span", { class: "rt-system-caret", "aria-hidden": "true" }, "›"));
}
function rtThinkingNode() {
  const spec = rtThinkingSpec();
  return spec ? spec.build() : null;
}
/**
 * 部署状态行：请求登记后在消息列表末尾显示真实发布阶段，点击可看进度，结束后改成成功 / 失败。
 * 部署结果通知是部署结束后才发回会话的一条消息；通知已经到达时不再重复显示这条状态。
 */
const RT_DEPLOY_DONE_LABEL = {
  ok: [_t("部署成功"), "ok"], failed: [_t("部署失败"), "bad"], "already-live": [_t("已在线上"), "ok"],
  cancelled: [_t("部署已取消"), "warn"], expired: [_t("部署超时"), "warn"], unknown: [_t("部署结果"), ""]
};
function rtDeployNoticeDone(sha, since, requestId, deployedSha) {
  const short = rtSha(String(sha || ""));
  if (!short) return false;
  const sinceMs = Date.parse(since || "");
  return (ui.rt.events || []).some((e) => {
    const notice = rtDeploymentNotice(e);
    if (!notice) return false;
    const matchesRequest = requestId && notice.requestId === requestId;
    const matchesCommit = [notice.requestSha, rtDeploymentCompact(notice).commit].some(commit => commit && [short, rtSha(deployedSha || "")].filter(Boolean).some(target => commit.toLowerCase().startsWith(target.toLowerCase())));
    const legacyRequest = notice.summary.toLowerCase().includes(`本请求的提交 ${short.toLowerCase()} 已包含在内`);
    if (!matchesRequest && !matchesCommit && !legacyRequest) return false;
    const at = Date.parse(e.occurredAt || "");
    return !Number.isFinite(sinceMs) || !Number.isFinite(at) || at >= sinceMs;
  });
}
/**
 * 部署各阶段统一显示一行「阶段 · 提交号」；进行中的阶段在标题后加本阶段已用时，说明、时间和操作点开查看。
 */
function rtDeployStatusRow({ title, tone, summary, detail, sha, at, key, state, request, timed, totalMs, extra }) {
  const description = detail || summary;
  const iso = at ? String(at).replace(" ", "T") : "";
  const ms = Date.parse(iso);
  const time = Number.isFinite(ms)
    ? h("time", { class: "rt-time", datetime: iso, title: _t("北京时间（UTC+8）") }, new Date(ms).toLocaleTimeString(_tlang(), { timeZone: _tzone(), hour12: false, hour: "2-digit", minute: "2-digit" }))
    : null;
  const section = (...children) => h("section", { class: "rt-row rt-system-message rt-deploy-status rt-system-compact", "data-deploy-status": key, "data-deploy-state": state, role: "status", "aria-label": _t("部署状态") }, ...children);
  // 进行中的部署阶段在标题后带上本阶段已用时（每秒刷新），排队时是「已登记多久」
  const elapsed = timed && Number.isFinite(ms)
    ? h("span", { class: "rt-system-elapsed", "data-rt-deploy-row-start": iso, title: _t("本阶段已用时") }, rtDeployDuration(Date.now() - ms))
    : null;
  // 部署成功：显示这次部署的总耗时（开始准备 → 上线，扣掉等待会话），不再显示阶段计时
  const total = !elapsed && Number.isFinite(totalMs)
    ? h("span", { class: "rt-system-elapsed", title: RT_DEPLOY_TOTAL_TITLE }, _t("总耗时{v1}", { v1: rtDeployDuration(totalMs) }))
    : null;
  const head = h("span", { class: "rt-system-head" },
    h("span", { class: `rt-system-result ${tone}`.trim() }, title),
    elapsed || total,
    sha ? h("span", { class: "rt-system-commit" }, `· ${sha}`) : null,
    h("span", { class: "rt-system-caret", "aria-hidden": "true" }, "›"));
  // 折叠键跟着请求走：进度轮询重绘时保持用户展开的位置
  return section(rtLazyFold({ class: "rt-system-details" },
    h("summary", { "aria-label": _t("{title}，展开或收起完整说明", { title }), title: summary }, head),
    () => h("div", {},
      h("div", { class: "rt-system-actions" }, time,
        request ? h("button", { type: "button", class: "btn small", "aria-label": _t("{v1}，查看部署进度", { v1: rtDeployLabel(request) }), onclick: (ev) => { ev.preventDefault(); rtOpenDeployProgress(request, ev.currentTarget); } }, _t("查看部署进度")) : null,
        rtCopyButton(description, _t("复制"), { announce: _t("已复制部署说明") })),
      h("p", { class: "rt-system-detail" }, description),
      extra ? extra() : null),
    null, `${rtId()}:deploy-status:${key}`));
}
/** 时间线末尾的部署状态行是否在显示（聊天页，且没在翻更早的记录）：部署说明只在它和悬停提示里出现 */
function rtDeployStatusVisible() { return !ui.rt.trimmedTail; }
function rtDeployStatusSpec(includeHistory = false) {
  if (!rtDeployStatusVisible()) return null;
  const id = rtId();
  if (!id || ui.rt.view?.session?.platformSessionId !== id) return null;
  const st = ui.rt.deploy && ui.rt.deploy.id === id ? ui.rt.deploy : null;
  const d = st && st.info;
  const job = rtPreparing.get(id)?.job || d?.preparation;
  if (job || st?.preparingAt || ui.rt.busy === "deploy") {
    const [title, summary] = rtPreparationSteps.get(job?.phase) || [_t("正在准备部署"), _t("正在核对改动和部署条件，检查通过后自动排队。")];
    return {
      sig: JSON.stringify(["preparing", id, job?.id, job?.phase, st?.preparingAt]),
      deployBefore: null,
      build: () => rtDeployStatusRow({ title, tone: "", key: "preparing", state: "preparing",
        summary, at: job?.startedAt || st?.preparingAt, timed: true })
    };
  }
  if (!d) return null;
  const mine = rtDeployMine(d, id);
  const gateTarget = rtDeployGateTarget(id, includeHistory);
  const canControl = !!ui.rt.access?.control;
  if (mine) {
    // 结果通知已到达、只是排队文件还没被下一次轮询清掉：不要同时显示「部署中」和结果消息
    if (rtDeployNoticeDone(mine.sha, mine.requestedAt, mine.id)) return null;
    const started = !!mine.startedAt;
    const ready = mine.progress?.phase === "ready";
    const what = `${rtSha(mine.sha)}${mine.subject ? `（${mine.subject}）` : ""}`;
    const gate = gateTarget?.kind === "mine" ? gateTarget.verify : null;
    const sig = JSON.stringify(["mine", id, mine, d.gateRetry || null, gate, canControl]);
    return {
      sig,
      deployBefore: null,
      build: () => {
        const node = rtDeployStatusRow({
          extra: gate ? () => rtVerifyGateSection(gate, id) : null,
          // 成功后重试次数只留在详情里；进行中的重试仍在标题上显示。
          title: rtDeployLabel(mine) + (!ready && d.gateRetry ? _t(" · 第{length}次重试", { length: d.gateRetry.attempts.length }) : ""),
          sha: rtSha(mine.sha),
          request: mine,
          tone: started && !["idle", "waiting"].includes(mine.progress?.phase) ? "accent" : "warn",
          // 一行就能看完的短语：排队说在等什么，部署中说到哪一步；完整说明在折叠里
          summary: (!ready && d.gateRetry ? _t("自动重试第 {length} 次 · ", { length: d.gateRetry.attempts.length }) : "") + (started ? (mine.progress?.detail || _t("正在确认发布阶段")) : (mine.wait?.short || _t("等所有会话停下来"))),
          detail: (started
            ? _t("{v1}。点击「查看部署进度」看每一步。", { v1: rtDeployWaitText(mine) })
            : _t("已登记部署 {what}{v2}。结果会更新到这条消息。", { what, v2: mine.wait?.detail ? `：${mine.wait.detail}` : _t("：等所有会话停下来后开始") })) + rtGateRetryTail(d),
          at: mine.progress?.since || mine.startedAt || mine.requestedAt,
          key: `deploy:${mine.id}:${started ? "started" : "pending"}`,
          state: started ? "started" : "pending",
          timed: !mine.ended && !ready,
          totalMs: ready ? rtDeployTotal(mine.progress, mine.timeline || mine.progress?.staging) : undefined,
        });
        node.rtStatusSig = sig;
        return node;
      },
      // 进行中：AI 也在跑时并进「正在思考」那一行（灰色小字，点开展开下面这条的详情）
      inline: ready ? null : { title: rtDeployLabel(mine) + (d.gateRetry ? _t(" · 第{length}次重试", { length: d.gateRetry.attempts.length }) : ""), at: mine.progress?.since || mine.startedAt || mine.requestedAt, fold: `${id}:deploy-status:deploy:${mine.id}:${started ? "started" : "pending"}` },
    };
  }
  const ar = d.autoResolve;
  if (ar && ar.phase !== "queued") {
    const gate = gateTarget?.kind === "autoResolve" ? gateTarget.verify : null;
    const sig = JSON.stringify(["autoResolve", id, ar, gate, canControl]);
    // 被额度打断、平台已排好自动续聊：部署暂停而不是要人处理，也不是正在跑
    const paused = ar.phase === "resolving" && !!ar.waitingQuota;
    const running = ar.phase === "resolving" && !paused;
    const runningTitle = ar.stage === "gate" ? (ar.source === "preflight" ? _t("部署前自动修复") : _t("自动修复重试 {attempts}/{v2}", { attempts: ar.attempts, v2: ar.max || 3 })) : _t("解决部署冲突中");
    return {
      sig,
      deployBefore: null,
      build: () => {
        const node = rtDeployStatusRow({
          extra: gate ? () => rtVerifyGateSection(gate, id) : null,
          title: paused ? _t("部署暂停 · 等额度恢复") : running ? runningTitle : _t("部署待处理"),
          tone: paused ? "warn" : running ? "accent" : "bad",
          summary: paused ? _t("额度恢复{v1}后自动继续，完成后自动重新提交部署", { v1: rtQuotaClock(ar.waitingQuota) ? `（${rtQuotaClock(ar.waitingQuota)}）` : "" }) : running ? _t("这一轮结束后自动重新提交部署") : _t("自动部署需要你处理：{v1}", { v1: ar.reason || (ar.conflicts || []).join(_t("、")) || _t("会话没能自动解决冲突") }),
          detail: running ? `${rtAutoResolveText(d)}。` : paused ? `${rtAutoResolveText(d)}。` : rtAutoResolveText(d),
          at: ar.at,
          key: `deploy:auto:${paused ? "paused" : ar.phase}:${ar.attempts}:${ar.at}`,
          state: paused ? "paused" : ar.phase,
          timed: running,
        });
        node.rtStatusSig = sig;
        return node;
      },
      // 需要人处理（bad）不并进思考行，单独一行显示，别被灰色小字埋掉；暂停时也没有在跑，不进思考行
      inline: running ? { title: runningTitle, at: ar.at, fold: `${id}:deploy-status:deploy:auto:${ar.phase}:${ar.attempts}:${ar.at}` } : null,
    };
  }
  const lastState = rtDeployLastState(d, includeHistory);
  if (!lastState) return null;
  const { last, resultMs, historical, next } = lastState;
  const [title, tone] = RT_DEPLOY_DONE_LABEL[last.state] || RT_DEPLOY_DONE_LABEL.unknown;
  // 提交号提到标题旁（与自动部署通知同口径），说明只在正文里说事
  const summary = {
    ok: _t("已上线{v1}", { v1: historical ? "。" : _t("，现在跑的就是这一版。") }),
    "already-live": _t("已经在线上。"),
    failed: _t("没有部署成功{v1}。", { v1: d.live ? _t("，线上仍是 {v1}", { v1: rtSha(d.live.sha) }) : "" }),
    cancelled: _t("部署请求已取消。"),
    expired: _t("等空闲超时，已放弃。"),
  }[last.state] || _t("部署结果未知。");
  const gate = gateTarget?.kind === "last" ? gateTarget.verify : null;
  const deployBefore = historical ? String(next.seq) : null;
  const sig = JSON.stringify(["last", id, last, resultMs, historical, deployBefore, d.live?.sha || null, gate, canControl]);
  return {
    sig,
    deployBefore,
    build: () => {
      const node = rtDeployStatusRow({ title, tone, sha: rtSha(last.deployedSha || last.sha), summary, at: resultMs ? new Date(resultMs).toISOString() : last.at, key: `deploy:${last.sha}:${last.state}:${last.at}`, state: last.state, totalMs: last.durationMs, extra: gate ? () => rtVerifyGateSection(gate, id) : null });
      if (deployBefore) node.dataset.deployBefore = deployBefore;
      node.rtStatusSig = sig;
      return node;
    },
  };
}
function rtDeployStatusNode(includeHistory = false) {
  const spec = rtDeployStatusSpec(includeHistory);
  return spec ? spec.build() : null;
}
/** 进行中的状态放在末尾，历史结果按时间插回记录之间；按签名幂等对齐，无变化时不删插节点。 */
function rtPatchDeployStatus(box = document.querySelector(".rt-transcript"), { deferScroll = false } = {}) {
  if (!box) return false;
  const existingAll = [...box.querySelectorAll("[data-deploy-status]")];
  const existing = existingAll[0] || null;
  let changed = false;
  for (let i = 1; i < existingAll.length; i++) { existingAll[i].remove(); changed = true; }
  const spec = rtDeployStatusSpec(true);
  if (!spec) {
    if (existing) { existing.remove(); changed = true; }
    return changed;
  }
  if (spec.deployBefore) {
    const next = [...box.children].find(row => row.hasAttribute("data-ev-seq") && Number(row.dataset.evSeq) >= Number(spec.deployBefore));
    if (!next) {
      if (existing) { existing.remove(); changed = true; }
      return changed;
    }
    if (existing && existing.rtStatusSig === spec.sig) {
      if (existing.nextElementSibling === next) return changed;
      next.before(existing);
      return true;
    }
    const node = spec.build();
    if (existing && existing.nextElementSibling === next) existing.replaceWith(node);
    else { existing?.remove(); next.before(node); }
    return true;
  }
  const tail = box.querySelector(".rt-tail");
  const inPlace = !!existing && (tail ? existing.nextElementSibling === tail : existing === box.lastElementChild);
  if (existing && existing.rtStatusSig === spec.sig) {
    if (!inPlace) {
      if (tail) tail.before(existing); else box.append(existing);
      changed = true;
    }
  } else {
    const node = spec.build();
    if (inPlace) existing.replaceWith(node);
    else { existing?.remove(); if (tail) tail.before(node); else box.append(node); }
    changed = true;
  }
  if (changed && !deferScroll && ui.rt.atBottom) {
    if (typeof rtScrollToBottom === "function") rtScrollToBottom(box);
    else if (typeof sessionScrollToBottom === "function") sessionScrollToBottom(box);
    else box.scrollTop = box.scrollHeight;
  }
  return changed;
}
const RT_VERIFY_STEP_ZH = { starting: _t("启动中"), running: _t("运行中"), succeeded: _t("通过"), failed: _t("失败"), timed_out: _t("超时"), cancelled: _t("已取消"), interrupted: _t("中断") };
function rtVerifyNoticeDone(jobId) {
  if (!jobId) return false;
  return (ui.rt.events || []).some((e) => typeof e.text === "string" && e.text.includes(`[pi-agent 自动验证通知] 任务 ${jobId}`));
}
function rtCurrentVerify(id) {
  const entry = typeof rtDirEntry === "function" ? rtDirEntry(id) : null;
  if (entry && entry.verify) return entry.verify;
  return ui.rt.verify && ui.rt.verify.id === id ? ui.rt.verify.data : null;
}
async function rtCancelVerify(id, jobId, btn) {
  if (!id || !jobId) return;
  if (btn) btn.disabled = true;
  try {
    const r = await api(`/api/runtime-sessions/${encodeURIComponent(id)}/verify/${encodeURIComponent(jobId)}/cancel`, { method: "POST", body: "{}" });
    if (r?.verify) ui.rt.verify = { id, data: r.verify };
    announce(r?.note || _t("已请求取消验证"));
    void rtLoadDir({ background: true });
    rtPatchVerifyStatus();
  } catch (e) {
    announce(_t("取消验证失败：{message}", { message: e.message }));
    if (btn) btn.disabled = false;
  }
}
function rtVerifySummary(v) {
  return v.report?.summary
    || (v.workerStale ? _t("心跳超过 30 秒未更新，验证服务可能已停止。") : "")
    || (v.active && v.cancelRequested ? _t("已发送取消请求，正在清理步骤进程…") : "")
    || v.stateReason
    || (v.currentStep ? _t("正在执行步骤：{currentStep}", { currentStep: v.currentStep }) : (v.state === "created" || v.state === "queued" ? _t("已加入验证队列，等待执行…") : _t("等待结果…")));
}
/** 验证详情正文：独立验证行和并入部署行的「部署门禁」小节共用；merged 时时间与复制交给外层部署行 */
function rtVerifyDetailBody(v, id, time, merged = false) {
  const summary = rtVerifySummary(v);
  const staleNote = v.report?.stale ? _t("注意：代码在验证期间又改过，此结果不能证明当前版本通过。") : "";
  const copyText = [`${rtVerifyMeta(v).label}（${v.profile} · ${v.jobId}）`, summary, staleNote].filter(Boolean).join("\n");
  const canControl = !!ui.rt.access?.control;
  return h("div", {},
    h("div", { class: "rt-system-actions" },
      merged ? null : time,
      h("span", { class: "muted small rt-verify-jobid" }, v.jobId),
      v.active && !v.cancelRequested && canControl
        ? h("button", { type: "button", class: "btn small", onclick: (ev) => { ev.preventDefault(); void rtCancelVerify(id, v.jobId, ev.currentTarget); } }, _t("取消验证"))
        : null,
      merged ? null : rtCopyButton(copyText, _t("复制"), { announce: _t("已复制验证摘要") })),
    h("p", { class: "rt-system-detail" }, summary),
    staleNote ? h("p", { class: "rt-system-detail muted small" }, staleNote) : null,
    v.steps?.length ? h("ul", { class: "rt-verify-steps" }, ...v.steps.map((s) =>
      h("li", { class: "rt-verify-step" },
        h("span", { class: "rt-verify-step-name" }, s.name),
        h("span", { class: `rt-verify-step-state ${s.state === "succeeded" ? "ok" : ["failed", "timed_out"].includes(s.state) ? "bad" : ""}`.trim() },
          `${RT_VERIFY_STEP_ZH[s.state] || s.state}${s.exitCode != null && s.exitCode !== 0 ? _t("（退出码 {exitCode}）", { exitCode: s.exitCode }) : ""}`)))) : null,
    v.report?.locations?.length ? h("ul", { class: "rt-verify-locs" }, ...v.report.locations.slice(0, 3).map((l) =>
      h("li", { class: "rt-verify-loc" }, `${l.file}:${l.line}${l.code ? ` ${l.code}` : ""}`))) : null);
}
/** 解析时间戳（兼容 "YYYY-MM-DD HH:MM:SS" 与 ISO 字符串），无效返回 NaN。 */
function rtParseMs(at) {
  if (typeof at === "number") return Number.isFinite(at) ? at : NaN;
  if (!at) return NaN;
  return Date.parse(String(at).replace(" ", "T"));
}
/** 验证任务是否不晚于对应部署结果（允许 60 秒落盘/时钟偏差），避免旧部署结果误吞更新的门禁。 */
function rtVerifyMatchesDeployAt(v, deployMs) {
  if (!Number.isFinite(deployMs) || deployMs <= 0) return true;
  const verifyMs = rtParseMs(v.endedAt || v.startedAt || v.createdAt);
  return !Number.isFinite(verifyMs) || verifyMs <= deployMs + 60_000;
}
/** 计算 d.last 部署结果状态行是否应在当前时间线渲染及其定位信息。 */
function rtDeployLastState(d, includeHistory = true) {
  const last = d?.last;
  if (!last?.sha || rtDeployNoticeDone(last.sha, last.atMs ? new Date(last.atMs).toISOString() : last.at, last.requestId, last.deployedSha)) return null;
  // 工具/推理事件可能没有 occurredAt；不能仅看数组末项。
  const resultMs = Number(last.atMs) || rtParseMs(last.at) || 0;
  const timed = (ui.rt.events || []).map(e => ({ e, ms: Date.parse(e.occurredAt || "") })).filter(x => Number.isFinite(x.ms));
  const eventMs = Math.max(0, ...timed.map(x => x.ms));
  const session = ui.rt.view?.session;
  const turn = session?.turns?.at(-1) || session?.latestTurn;
  const turnMs = Date.parse(turn?.startedAt || turn?.queuedAt || "") || 0;
  const historical = resultMs && resultMs < Math.max(eventMs, turnMs);
  const next = historical ? timed.find(x => x.ms > resultMs)?.e : null;
  // 仅在加载窗口覆盖结果时间时补历史状态；已有真实通知时由上面的去重逻辑保留原位。
  if (historical && (!includeHistory || !next || !timed.some(x => x.ms <= resultMs))) return null;
  return { last, resultMs, historical, next };
}
/**
 * 决定当前会话的 deploy-gate 验证应并入哪一条部署记录（进行中 / 自动修复 / 部署成功或失败状态行 / 真实自动部署通知），
 * 不再在部署进行中或结束后拆成「验证」和「部署」两条并列系统消息。
 */
function rtDeployGateTarget(id, includeHistory = true) {
  const v = rtCurrentVerify(id);
  if (!v || !rtIsDeployVerify(v.profile)) return null;
  const d = ui.rt.deploy && ui.rt.deploy.id === id ? ui.rt.deploy.info : null;
  const mine = d && rtDeployMine(d, id);
  if (mine && !rtDeployNoticeDone(mine.sha, mine.requestedAt, mine.id)) {
    if (!mine.ended || !v.active) return { kind: "mine", verify: v };
    return null;
  }
  const ar = d?.autoResolve;
  if (ar && ar.phase !== "queued") {
    return !v.active ? { kind: "autoResolve", verify: v } : null;
  }
  if (!v.active && d?.last?.sha) {
    const lastState = rtDeployLastState(d, includeHistory);
    if (lastState) {
      return rtVerifyMatchesDeployAt(v, lastState.resultMs) ? { kind: "last", verify: v } : null;
    }
    const lastDone = rtDeployNoticeDone(d.last.sha, d.last.atMs ? new Date(d.last.atMs).toISOString() : d.last.at, d.last.requestId, d.last.deployedSha);
    const lastMs = Number(d.last.atMs) || rtParseMs(d.last.at) || 0;
    if (!lastDone && rtVerifyMatchesDeployAt(v, lastMs)) return { kind: "suppressed", verify: v };
  }
  if (!v.active) {
    const events = ui.rt.events || [];
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (!rtDeploymentNotice(ev)) continue;
      return rtVerifyMatchesDeployAt(v, rtParseMs(ev.occurredAt)) ? { kind: "notice", eventKey: ev.key, verify: v } : null;
    }
  }
  return null;
}
function rtDeployGateVerify(id, mine) {
  if (!mine || mine.ended) return null;
  const v = rtCurrentVerify(id);
  return v && rtIsDeployVerify(v.profile) ? v : null;
}
function rtVerifyGateSection(v, id) {
  const m = rtVerifyMeta(v);
  return h("div", { class: "rt-deploy-gate", "data-deploy-gate-verify": v.state },
    h("p", { class: "rt-system-detail muted small" }, _t("部署门禁 · {label}", { label: m.label })),
    rtVerifyDetailBody(v, id, null, true));
}
/** 时间线里的「自动部署通知」折叠展开时附带对应的已结束 deploy-gate 详情。 */
function rtDeployNoticeGateSection(e, sid) {
  const target = rtDeployGateTarget(sid);
  if (!target || target.kind !== "notice" || target.eventKey !== e.key) return null;
  const node = rtVerifyGateSection(target.verify, sid);
  node.rtGateSig = JSON.stringify(["notice-gate", sid, target.eventKey, target.verify, !!ui.rt.access?.control]);
  return node;
}
/** 验证数据异步到达或更新时，同步刷新已展开的「自动部署通知」里的门禁小节（无变化时跳过）。 */
function rtPatchDeployNoticeGate(box, id, target) {
  const gateSig = target && target.kind === "notice" ? JSON.stringify(["notice-gate", id, target.eventKey, target.verify, !!ui.rt.access?.control]) : "";
  const row = gateSig ? [...box.querySelectorAll(".rt-deployment-notice")].find((n) => n.dataset.evKey === target.eventKey) : null;
  const details = row?.querySelector("details.rt-system-details");
  const body = details?.open ? [...details.children].find((el) => el.tagName !== "SUMMARY") : null;
  const allGates = [...box.querySelectorAll(".rt-deployment-notice .rt-deploy-gate")];
  if (!body) {
    if (!allGates.length) return false;
    for (const old of allGates) old.remove();
    return true;
  }
  const existing = body.querySelector(":scope > .rt-deploy-gate");
  let changed = false;
  for (const old of allGates) { if (old !== existing) { old.remove(); changed = true; } }
  if (existing && existing.rtGateSig === gateSig) return changed;
  const gateNode = rtVerifyGateSection(target.verify, id);
  gateNode.rtGateSig = gateSig;
  if (existing) existing.replaceWith(gateNode);
  else {
    const flags = body.querySelector(":scope > .rt-row-flags");
    if (flags) flags.before(gateNode); else body.append(gateNode);
  }
  return true;
}
/** 会话详情时间线末尾的验证状态行：完全复用部署状态行的单行折叠样式。 */
function rtVerifyStatusRow(v) {
  const m = rtVerifyMeta(v);
  if (!m) return null;
  const id = rtId();
  const iso = String(v.startedAt || v.createdAt || "").replace(" ", "T");
  const ms = Date.parse(iso);
  const time = Number.isFinite(ms)
    ? h("time", { class: "rt-time", datetime: iso, title: _t("北京时间（UTC+8）") }, new Date(ms).toLocaleTimeString(_tlang(), { timeZone: _tzone(), hour12: false, hour: "2-digit", minute: "2-digit" }))
    : null;
  const elapsed = m.active && Number.isFinite(ms)
    ? h("span", { class: "rt-system-elapsed", "data-rt-deploy-row-start": iso, title: _t("本次验证已用时") }, rtDeployDuration(Date.now() - ms))
    : null;
  const total = !elapsed && Number.isFinite(v.totalMs)
    ? h("span", { class: "rt-system-elapsed", title: _t("本次验证总耗时") }, _t("总耗时{v1}", { v1: rtDeployDuration(v.totalMs) }))
    : null;
  const head = h("span", { class: "rt-system-head" },
    h("span", { class: `rt-system-result ${m.tone}`.trim() }, m.label),
    elapsed || total,
    h("span", { class: "rt-system-commit" }, `· ${v.profile}`),
    h("span", { class: "rt-system-caret", "aria-hidden": "true" }, "›"));
  const key = `verify:${v.jobId}:${v.active ? "active" : v.state}`;
  return h("section", {
    class: "rt-row rt-system-message rt-deploy-status rt-verify-status rt-system-compact",
    "data-verify-status": key, "data-verify-state": v.state, role: "status", "aria-label": _t("验证状态")
  }, rtLazyFold({ class: "rt-system-details" },
    h("summary", { "aria-label": _t("{label}，展开或收起验证详情", { label: m.label }), title: rtVerifySummary(v) }, head),
    () => rtVerifyDetailBody(v, id, time),
    null, `${id}:verify-status:${v.jobId}`));
}
/** 门禁验证已归属到部署状态行或部署通知，不再单独成行。 */
function rtDeployGateMerged(id) {
  return !!rtDeployGateTarget(id);
}
function rtVerifyStatusSpec() {
  if (!rtDeployStatusVisible()) return null;
  const id = rtId();
  if (!id || ui.rt.view?.session?.platformSessionId !== id) return null;
  const v = rtCurrentVerify(id);
  if (!v) return null;
  if (!v.active && rtIsDeployVerify(v.profile)) return null;
  if (!v.active && rtVerifyNoticeDone(v.jobId)) return null;
  if (rtDeployGateMerged(id)) return null;
  if (!rtVerifyMeta(v)) return null;
  const sig = JSON.stringify(["verify", id, v, !!ui.rt.access?.control]);
  return {
    sig,
    build: () => {
      const node = rtVerifyStatusRow(v);
      if (node) node.rtStatusSig = sig;
      return node;
    },
  };
}
function rtVerifyStatusNode() {
  const spec = rtVerifyStatusSpec();
  return spec ? spec.build() : null;
}
function rtPatchVerifyStatus(box = document.querySelector(".rt-transcript"), { deferScroll = false, skipDeploy = false } = {}) {
  if (!box) return false;
  const id = rtId();
  const target = rtDeployGateTarget(id);
  let changed = false;
  // 门禁验证并在部署状态行里：验证数据变了要重绘部署行；若原本并入、现在切回独立验证，也同步清理残留门禁小节
  if (!skipDeploy && ((target && ["mine", "autoResolve", "last"].includes(target.kind)) || box.querySelector("[data-deploy-status] .rt-deploy-gate"))) {
    if (rtPatchDeployStatus(box, { deferScroll: true })) changed = true;
  }
  if (rtPatchDeployNoticeGate(box, id, target)) changed = true;
  const existingAll = [...box.querySelectorAll("[data-verify-status]")];
  const existing = existingAll[0] || null;
  for (let i = 1; i < existingAll.length; i++) { existingAll[i].remove(); changed = true; }
  const spec = rtVerifyStatusSpec();
  if (!spec) {
    if (existing) { existing.remove(); changed = true; }
  } else {
    const anchor = box.querySelector("[data-deploy-status]:not([data-deploy-before])") || box.querySelector(".rt-tail");
    const inPlace = !!existing && (anchor ? existing.nextElementSibling === anchor : existing === box.lastElementChild);
    if (existing && existing.rtStatusSig === spec.sig) {
      if (!inPlace) {
        if (anchor) anchor.before(existing); else box.append(existing);
        changed = true;
      }
    } else {
      const node = spec.build();
      if (node) {
        if (inPlace) existing.replaceWith(node);
        else { existing?.remove(); if (anchor) anchor.before(node); else box.append(node); }
        changed = true;
      } else if (existing) {
        existing.remove();
        changed = true;
      }
    }
  }
  if (changed && !deferScroll && ui.rt.atBottom) {
    if (typeof rtScrollToBottom === "function") rtScrollToBottom(box);
    else if (typeof sessionScrollToBottom === "function") sessionScrollToBottom(box);
    else box.scrollTop = box.scrollHeight;
  }
  return changed;
}
/** 把占位气泡、「思考中」与部署状态维持在时间线末尾（真实行之前）：按签名幂等对齐，无变化时不动 DOM。 */
function rtPatchOutgoing() {
  const box = document.querySelector(".rt-transcript");
  if (!box) return;
  let changed = rtPatchDeployStatus(box, { deferScroll: true });
  if (rtPatchVerifyStatus(box, { deferScroll: true, skipDeploy: true })) changed = true;
  // 状态行先占住末尾之前的位置；占位气泡与「思考中」紧贴状态行，不插到它后面
  let ref = box.querySelector("[data-verify-status], [data-deploy-status]:not([data-deploy-before])") || box.querySelector(".rt-tail");
  const slots = [
    { sel: "[data-thinking]", spec: rtThinkingSpec() },
    { sel: "[data-outgoing]", spec: rtOutgoingSpec() },
  ];
  for (const { sel, spec } of slots) {
    const all = [...box.querySelectorAll(sel)];
    const existing = all[0] || null;
    for (let i = 1; i < all.length; i++) { all[i].remove(); changed = true; }
    if (!spec) {
      if (existing) { existing.remove(); changed = true; }
      continue;
    }
    const inPlace = !!existing && (ref ? existing.nextElementSibling === ref : existing === box.lastElementChild);
    if (existing && existing.rtStatusSig === spec.sig) {
      if (!inPlace) {
        if (ref) ref.before(existing); else box.append(existing);
        changed = true;
      }
      ref = existing;
    } else {
      const node = spec.build();
      if (inPlace) existing.replaceWith(node);
      else { existing?.remove(); if (ref) ref.before(node); else box.append(node); }
      changed = true;
      ref = node;
    }
  }
  if (changed && ui.rt.atBottom) {
    if (typeof rtScrollToBottom === "function") rtScrollToBottom(box);
    else if (typeof sessionScrollToBottom === "function") sessionScrollToBottom(box);
    else box.scrollTop = box.scrollHeight;
  }
}

function rtTranscript(v) {
  const events = ui.rt.events;
  const edge = rtOriginEdge(rtOriginForDisplay(v?.session?.platformSessionId));
  const box = h("div", {
    class: "rt-transcript", role: "log", "aria-live": "off", "aria-label": _t("对话与工具记录"), "data-keep-scroll": `rt-tx-${rtId()}`, tabindex: "0",
    onscroll: (ev) => {
      const el = ev.target;
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      // 还有更新的没加载时，停在已加载内容的底部不算「贴底跟随」
      const at = gap < 40 && !ui.rt.trimmedTail;
      ui.rt.reading = sessionReadingCapture(el, at);
      if (at !== ui.rt.atBottom) { ui.rt.atBottom = at; if (at) { ui.rt.newCount = 0; rtRenderNavStatus(); } }
      rtPatchNewCount();
      if (el.rtNavigating) return;
      // 接近顶部就自动续读更早的记录（不需要先顶到最上面再人手下拉）；仅在离开底部向上翻阅时触发，
      // 避免大量工具调用折叠导致内容偏短时，贴底也反复触发预取并与 200 条上限互相振荡。
      const scrollable = el.scrollHeight > el.clientHeight + 160;
      if (!at && scrollable && el.scrollTop < rtEarlierPrefetchGap(el) && ui.rt.hasMoreBefore && !ui.rt.loadingEarlier && !ui.rt.earlierError) void rtLoadEarlier();
      // 上拉到已加载消息的底部时继续把更新的记录补进来。内容略高于视口（不足 160px 溢出）时
      // 旧条件会漏掉续读、让「跳到最新」入口一直挂着；只要确有溢出且未在翻页就补读，
      // loadingNewer/loadingEarlier 与 hasMoreAfter 共同兜住重复翻页。
      if (ui.rt.trimmedTail && gap < 160 && el.scrollHeight > el.clientHeight + 1 && !ui.rt.loadingNewer && !ui.rt.loadingEarlier) void rtLoadNewer();
    }
  },
  ui.rt.hasMoreBefore ? rtEarlierButton(_t("加载更早的记录（共 {total} 条）", { total: ui.rt.total })) : null,
  rtUpgradePrelude(v.session),
  ui.rt.notes.length ? h("p", { class: "muted small" }, ui.rt.notes.join("；")) : null,
  !events.length && !rtOutgoing() ? h("p", { class: "muted rt-empty" }, v.session.sourceMode === "platform-managed" && v.session.status === "creating" ? _t("提交中：等待 runtime 创建会话…") : _t("还没有记录")) : null,
  rtTranscriptBlocks(events).map((b) => rtBlockNode(b)),
  rtOutgoingNode(),
  rtThinkingNode(),
  h("div", { class: "rt-tail" }));
  rtPatchDeployStatus(box, { deferScroll: true });
  rtPatchVerifyStatus(box, { deferScroll: true, skipDeploy: true });
  // 手机下拉／PC 向上滚：在消息区顶端加载更早的记录，别让浏览器整页刷新
  sessionPullEarlier(box, { hasMore: () => !!ui.rt.hasMoreBefore, onLoad: () => rtLoadEarlier({ manual: true }) });
  // 首次渲染：跟随底部
  const reading = ui.rt.reading;
  requestAnimationFrame(() => {
    if (!box.isConnected) return;
    sessionReadingWatch(box, reading || sessionReadingCapture(box, ui.rt.atBottom));
    rtFillNewerIfShort();
    rtFillEarlierIfShort();
    // 贴底但窗口尾部还被裁着：入口已隐藏，这里主动续读，别让用户卡在「看着最新、其实还没加载」的窗口上。
    if (ui.rt.trimmedTail && !ui.rt.loadingNewer && !ui.rt.loadingEarlier && rtTranscriptAtBottom(box)) void rtLoadNewer();
  });
  return h("div", { class: `rt-tx-wrap${edge ? " has-origin-tab" : ""}` }, box, edge, rtRoundNav(box),
    h("button", { id: "rt-newcount", type: "button", class: "btn small rt-newcount", hidden: !rtShowJumpLatest(box), onclick: () => void rtJumpLatest() }, ui.rt.newCount > 0 ? _t("{newCount} 条新内容 ↓", { newCount: ui.rt.newCount }) : _t("跳到最新 ↓")));
}

function rtApprovals(v) {
  const pending = (v.approvals || []).filter((a) => a.state === "pending");
  const gate = rtApprovalGate(ui.rt.access, ui.rt.statusConfirmed, ui.rt.syncError || ui.rt.viewSyncError);
  // 会话级授权撤销已在标题标签行的提示数字里（rtNoticeTag）；这里只留需要处理的审批卡片。
  if (!pending.length) return h("div", { class: "rt-approvals" });
  // 卡片可能来自本机缓存或上次读取：先显示，同时立刻插队核对一次最新状态，核对完按钮才能点
  if (gate.confirming) rtApprovalConfirmSoon();
  return h("div", { class: "rt-approvals", role: "region", "aria-label": _t("权限请求") }, pending.map((a) => a.kind === "question"
    ? rtQuestionCard(a, { gate, busy: ui.rt.busy, onSubmit: (answers) => rtDecide(a, true, undefined, answers), onSkip: () => rtDecide(a, false) })
    : h("div", { class: "rt-approval" },
    h("div", { class: "rt-approval-head" }, h("strong", {}, _t("权限请求 · {title}", { title: a.title })), h("span", { class: "muted small", "data-countdown": a.expiresAt }, minutesLeft(a.expiresAt))),
    h("dl", { class: "kv rt-approval-body" },
      h("dt", {}, _t("动作")), h("dd", {}, h("pre", { class: "rt-code" }, h("code", {}, a.action))),
      h("dt", {}, _t("范围")), h("dd", {}, a.scope || "—"),
      h("dt", {}, _t("来源")), h("dd", {}, _t("{source} · 第 {v2} 轮 · 请求 {nativeRequestId}", { source: a.source, v2: rtDisplayTurnNo(a.turnNo), nativeRequestId: a.nativeRequestId }))),
    rtApprovalActionRow(gate, _t("当前入口没有控制权限，不能处理审批"), (waiting) =>
      rtApprovalButtons(a, !!ui.rt.busy || waiting, (approve, scope) => rtDecide(a, approve, scope),
        _t("批准这一项，并让本会话之后的审批都自动批准（可随时撤销）"))))));
}

function rtRuntimeGrantNotice() {
  const state=ui.rt.runtimeGrants?.id===rtId()?ui.rt.runtimeGrants:null;
  const canAct=ui.rt.access?.control&&ui.rt.statusConfirmed!==false;
  return h("section",{class:"rt-notice-item", "aria-label":_t("Pi runtime 授权")},
    h("p",{class:"rt-notice-item-text"},_t("Pi runtime 会话授权；撤销后，下次相同操作重新询问。已开始的执行不受影响。")),
    state?.error ? h("p",{class:"field-error",role:"alert"},state.error) : null,
    !state?.data ? h("p",{class:"muted small"},state?.loading?_t("正在读取授权…"):_t("尚未读取授权")) :
    !state.data.grants.length ? h("p",{class:"muted small"},_t("没有已保存的会话授权")) :
    h("div",{class:"rt-runtime-grants-list"},...state.data.grants.map(g=>h("div",{class:"rt-runtime-grant"},
      h("strong",{},g.tool === "unknown" ? _t("历史精确授权") : g.tool),
      h("details",{open:state.expanded?.includes(g.id),ontoggle:ev=>{if(!ev.currentTarget.isConnected)return;state.expanded=(state.expanded||[]).filter(id=>id!==g.id);if(ev.currentTarget.open)state.expanded.push(g.id);}},h("summary",{},_t("动作与范围")),h("pre",{class:"rt-code"},g.action),h("p",{},g.scope||_t("历史授权未保存显示范围")),g.grantedAt?h("p",{class:"muted small"},new Date(g.grantedAt).toLocaleString()):null),
      canAct?h("button",{type:"button",class:"btn small",disabled:!!state.busy||!!state.loading,onclick:()=>rtRevokeRuntimeGrant(g.id)},_t("撤销此授权")):null))));
}
async function rtLoadRuntimeGrants() {
  const id=rtId(),gen=ui.rt.gen;
  const previous=ui.rt.runtimeGrants?.id===id?ui.rt.runtimeGrants:null;
  if(previous?.busy||previous?.loading)return;
  const state=ui.rt.runtimeGrants={id,loading:true,data:previous?.data||null,error:"",scroll:previous?.scroll||0,expanded:previous?.expanded||[]};rtRenderSoft();
  try { const data=await api(`/api/runtime-sessions/${id}/permission-grants`);if(id===rtId()&&gen===ui.rt.gen&&ui.rt.runtimeGrants===state)state.data=data; }
  catch(e){if(id===rtId()&&gen===ui.rt.gen&&ui.rt.runtimeGrants===state)state.error=e.message;}
  finally{if(id===rtId()&&gen===ui.rt.gen&&ui.rt.runtimeGrants===state){state.loading=false;rtRenderSoft();}}
}
async function rtRevokeRuntimeGrant(grantId) {
  if(!ui.rt.access?.control||ui.rt.statusConfirmed===false)return;
  const id=rtId(),gen=ui.rt.gen,state=ui.rt.runtimeGrants;
  if(!state||state.id!==id||state.busy||state.loading)return;
  state.busy=grantId||"all";state.error="";rtRenderSoft();
  try{
    const data=await api(`/api/runtime-sessions/${id}/permission-grants/revoke`,{method:"POST",body:JSON.stringify(grantId?{id:grantId}:{})});
    if(id===rtId()&&gen===ui.rt.gen&&ui.rt.runtimeGrants===state){state.data=data;announce(grantId?_t("已撤销此授权，下次执行重新询问"):_t("已撤销全部 runtime 授权，下次执行重新询问"));}
  }catch(e){if(id===rtId()&&gen===ui.rt.gen&&ui.rt.runtimeGrants===state)state.error=e.message;}
  finally{if(id===rtId()&&gen===ui.rt.gen&&ui.rt.runtimeGrants===state){state.busy="";rtRenderSoft();}}
}

async function rtRevokeGrant(localId) {
  if (!ui.rt.access?.control || ui.rt.statusConfirmed === false || ui.rt.busy) return;
  const path = localId ? `local-data-grants/${encodeURIComponent(localId)}` : "approval-grant";
  ui.rt.busy = "approval"; ui.rt.error = ""; rtRenderSoft();
  try { await api(`/api/runtime-sessions/${rtId()}/${path}/revoke`, { method: "POST", body: "{}" }); announce(localId ? _t("已撤销此授权，下次执行重新询问") : _t("已撤销本会话全部授权")); }
  catch (e) { ui.rt.error = e.message; announce(_t("撤销失败：{message}", { message: e.message })); }
  ui.rt.busy = "";
  await rtLoadView(rtId(), ui.rt.gen); rtRenderSoft();
}

/** 用服务端确认的发送时间同步列表，迟到的响应不能覆盖更新的消息。 */
function rtApplyUserMessageAt(id, at) {
  if (!id || !Number.isFinite(Date.parse(at))) return;
  let changed = false;
  for (const entries of [ui.rt.dir?.entries, ui.rt.notifications]) {
    const entry = entries?.find(e => e.id === id);
    if (entry && !(Date.parse(entry.lastUserMessageAt) >= Date.parse(at))) {
      entry.lastUserMessageAt = at;
      changed = true;
    }
  }
  if (changed && rtDirectoryVisible()) rtRenderListOnly();
}

async function rtDecide(a, approve, scope, answers) {
  if (ui.rt.statusConfirmed === false) return;
  const asking = a.kind === "question";
  ui.rt.busy = "approval"; ui.rt.error = ""; rtRenderSoft();
  const id = rtId();
  try {
    const decision = await api(`/api/runtime-sessions/${id}/approvals/${a.approvalId}`, { method: "POST", body: JSON.stringify({ approve, paramsDigest: a.paramsDigest, turnNo: a.turnNo, ...(scope ? { scope } : {}), ...(answers ? { answers } : {}) }) });
    if (asking && approve) rtApplyUserMessageAt(id, decision?.decidedAt);
    if (asking) rtQuestionDrafts.delete(a.approvalId);
    announce(asking ? (approve ? _t("已回答") : _t("已跳过")) : scope === "session" ? _t("已批准，本会话之后的审批自动批准") : approve ? _t("已批准本次") : _t("已拒绝")); }
  catch (e) { ui.rt.error = e.message; announce(_t("{v1}失败：{message}", { v1: asking ? _t("回答") : _t("审批"), message: e.message })); }
  ui.rt.busy = "";
  await rtLoadView(rtId(), ui.rt.gen); rtRenderSoft();
}

/** 输入区只放一眼能懂的短名，完整说明在展开的选项里 */
const RT_COMPOSE_PERMISSION_SHORT = { "ask": _t("需审批"), "auto-review": _t("代审批"), "full-access": _t("完全访问"), "read-only": _t("只读"), "default": _t("默认审批"), "acceptEdits": _t("自动编辑"), "plan": _t("计划"), "bypassPermissions": _t("完全访问"), "pi-read-only": _t("只读"), "pi-ask": _t("工作区沙盒"), "pi-native": _t("原生权限") };
function rtComposePermissionBrief(v) {
  const s = v.session, options = v.permissionOptions || [];
  const selected = s.pendingPermissionMode || s.permissionMode;
  const current = options.find(p => p.id === selected);
  const label = current?.label || s.permissionLabel || selected || _t("权限");
  return { selected, options, label, brief: RT_COMPOSE_PERMISSION_SHORT[selected] || label };
}
/** 权限由原流程固定 / 当前入口没有控制权 / 正在忙时，两个入口都不该让人以为能改 */
function rtComposePermissionLocked(v) {
  const s = v.session, options = v.permissionOptions || [];
  return s.sourceMode !== "platform-managed" || !ui.rt.access?.control || v.readOnly || s.archived || s.conflict || ["unknown", "disconnected"].includes(s.status) || options.length < 2 || ui.rt.statusConfirmed === false || !!ui.rt.busy || !!rtImageDraft(s.platformSessionId).pending;
}
/** 面板贴着输入卡右上展开（和新建会话的配置浮层同一位置、同一宽度）；手机是底部抽屉，位置交给 CSS */
function rtPositionComposeMenu(menu, button) {
  if (rtPhone.matches) { menu.removeAttribute("style"); return; }
  const actions = button.closest(".rt-compose-fields") || button;
  const width = Math.min(380, window.innerWidth - 48);
  const rowRect = actions.getBoundingClientRect();
  menu.style.width = `${width}px`;
  menu.style.left = `${Math.max(12, Math.min(rowRect.right - width, window.innerWidth - width - 12))}px`;
  // 底边贴在配置行上方 10px：输入框还在，改选项时能看到自己写了什么
  menu.style.bottom = `${window.innerHeight - rowRect.top + 10}px`;
  menu.style.maxHeight = `${Math.max(160, Math.min(window.innerHeight * 0.68, rowRect.top - 24))}px`;
}
function rtWireComposeMenu(menu, button) {
  // 开着的面板碰上转屏 / 改窗口宽度：按新幅面重算（手机上顺手清掉桌面留下的内联位置）。
  // 只在面板开着时挂监听、关掉就摘：路由测试会数 window 上的 resize 监听器，输入区渲染本身不能留一个。
  let onResize = null;
  menu.addEventListener("beforetoggle", ev => {
    if (ev.newState !== "open") return;
    rtPositionComposeMenu(menu, button);
    if (onResize) return;
    onResize = () => { if (menu.matches(":popover-open")) rtPositionComposeMenu(menu, button); };
    window.addEventListener("resize", onResize);
  });
  menu.addEventListener("toggle", ev => {
    button.setAttribute("aria-expanded", String(ev.newState === "open"));
    if (ev.newState === "open") menu.focus({ preventScroll: true });
    if (ev.newState !== "closed" || !onResize) return;
    window.removeEventListener("resize", onResize);
    onResize = null;
  });
  menu.addEventListener("keydown", ev => {
    if (ev.key === "Escape") { ev.preventDefault(); menu.hidePopover(); button.focus(); }
  });
}
/** 选中权限模式：保存后重载视图（桌面按钮与手机合并入口共用）；view 用可更新的引用，避免软重绘后拿到旧版本号 */
async function rtSetComposePermission(state, option, focusKey) {
  const s = state.view.session, id = s.platformSessionId;
  if (option.id === (s.pendingPermissionMode || s.permissionMode)) return;
  const gen = ui.rt.gen;
  ui.rt.busy = "permission"; ui.rt.error = ""; rtRenderSoft();
  try {
    const result = await api(`/api/runtime-sessions/${id}/permission-mode`, { method: "POST", body: JSON.stringify({ permissionMode: option.id, expectedRevision: s.bindingRevision }) });
    if (rtReadCurrent(id, gen)) {
      ui.rt.view = { ...ui.rt.view, session: result.session };
      announce(result.session.pendingPermissionMode ? _t("权限已保存，下一轮生效") : _t("会话权限已保存"));
    }
  } catch (e) { if (rtReadCurrent(id, gen)) ui.rt.error = e.message; }
  if (rtReadCurrent(id, gen)) {
    ui.rt.busy = "";
    await rtLoadView(id, gen); rtRenderSoft();
    document.querySelector(`[data-key="${focusKey}"]`)?.focus();
  }
}
// 只保留尚未提交的速度选择。发送确认后以服务端会话为准，重试沿用原信封。
function rtNextSpeed(v) {
  const s = v.session, id = s.platformSessionId;
  if (s.runtimeKind !== "codex" || !v.supportsFast) return;
  // 排队中下一条默认沿用队尾。撤销、改序或插话后按当前队列重算，预约不改变即时消息。
  const queued = s.outboxPaused ? undefined : s.outbox?.findLast(m => !m.scheduledFor && !m.steering);
  return rtImageDraft(id).pending?.speed ?? ui.rt.turnSpeed[id] ?? queued?.speed ?? s.requestedSpeed ?? "standard";
}

/**
 * 本轮选项：模型、推理强度、速度和审批模式合成一枚入口（桌面与手机同一套），点开是同一块面板——
 * 桌面贴着输入卡右上，和新建会话的配置浮层同一形态（标题 + 完成 + 通栏行）；手机从底部滑出。
 * 强度是这条消息发送时生效，改完留在面板里可以直接接着改权限；权限保存后按服务端结果重载。
 */
function rtComposeOptions(v, { running, blocked, queueMode }) {
  const state = { view: v };
  const s = v.session, id = s.platformSessionId;
  const { selected, label, brief, options } = rtComposePermissionBrief(v);
  const kind = s.runtimeKind, service = RT_SHORT[kind] || RT_KIND[kind] || kind;
  const model = s.effectiveModel || s.requestedModel || _t("默认");
  const identity = [service, model].filter(Boolean).join(" · ");
  const fixed = rtCodexExecutionLocked(s);
  if (fixed) delete ui.rt.turnEffort[id];
  if (!v.supportsFast) delete ui.rt.turnSpeed[id];

  // 运行时读本轮记录，不能把尚未发送的草稿强度显示成本轮强度。
  const active = running ? s.turns?.findLast(t => ["running", "waiting-input", "queued"].includes(t.status)) : null;
  const effort = v.effortOptions;
  const editEffort = !fixed && !blocked && !running && !!effort?.efforts?.length;
  const chosen = editEffort ? ui.rt.turnEffort[id] ?? (s.requestedEffort || "")
    : active?.effort || s.effectiveEffort || s.requestedEffort || "";
  const showEffort = !!(chosen || fixed || effort?.efforts?.length || effort?.defaultEffort);
  const currentSpeed = active?.speed || s.requestedSpeed || "standard";
  const showSpeed = kind === "codex" && v.supportsFast;
  const editSpeed = showSpeed && !blocked && (!running || queueMode);
  let speed = editSpeed ? rtNextSpeed(v) : showSpeed ? currentSpeed : undefined;
  const nextSpeed = () => running && speed !== currentSpeed;
  const locked = rtComposePermissionLocked(v);
  const disabled = !!ui.rt.busy || !!rtImageDraft(id).pending || (!editEffort && !editSpeed && locked);
  const shortEffort = e => e === "ultra" ? _t("极高·自动分派") : (RT_EFFORT[e] || e).split("（")[0];
  const defaultEffort = effort?.defaultEffort === "ultra" ? _t("默认·极高·分派") : _t("默认{v1}", { v1: effort?.defaultEffort ? ` · ${shortEffort(effort.defaultEffort)}` : "" });
  const levelText = value => {
    const level = value || effort?.defaultEffort;
    return level === "ultra" ? _t("极高") : level ? shortEffort(level) : _t("默认");
  };
  const levelEl = showEffort ? h("span", { class: "rt-compose-options-level", "data-key": fixed ? "rt-fixed-effort" : null }) : null;
  const speedEl = speed ? h("span", { class: "rt-compose-options-seg rt-compose-speed", "aria-hidden": "true" }) : null;
  const summaryEl = h("span", { class: "rt-compose-options-summary sr-only" });
  const current = options.find(o => o.id === selected);
  const button = h("button", { type: "button", class: `btn small rt-compose-options-button${s.pendingPermissionMode ? " pending" : ""}`, "data-key": `rt-turn-options-${id}`, disabled,
    "aria-expanded": "false", "aria-haspopup": "dialog", popovertarget: "rt-turn-options-menu" },
    h("span", { class: "orb-kind rt-compose-identity" }, rtRuntimeBrandIcon(kind, { codexLogo: "openai" }),
      h("span", { class: "rt-compose-service" }, service), h("strong", {}, model)),
    levelEl ? h("span", { class: "rt-compose-options-seg rt-compose-options-effort", "aria-hidden": "true" },
      rtMiniIcon(RT_MINI_PATHS.brain), levelEl) : null,
    speedEl,
    options.length ? h("span", { class: `rt-compose-options-seg rt-compose-options-perm${s.pendingPermissionMode ? " pending-dot" : ""}` },
      rtPermissionGlyph(selected), h("span", { class: "rt-compose-options-perm-word" }, brief)) : null,
    summaryEl, s.pendingPermissionMode ? h("small", { class: "sr-only" }, _t("下一轮生效")) : null);
  function refreshSummary() {
    const value = editEffort ? ui.rt.turnEffort[id] ?? chosen : chosen;
    if (levelEl) levelEl.textContent = levelText(value);
    if (speedEl) {
      speedEl.classList.toggle("fast", speed === "fast");
      speedEl.replaceChildren(nextSpeed() ? h("span", { class: "rt-compose-next" }, _t("下条"))
        : rtMiniIcon(speed === "fast" ? RT_MINI_PATHS.bolt : RT_MINI_PATHS.gauge), rtSpeedLabel(speed));
    }
    summaryEl.textContent = [showEffort ? (value ? shortEffort(value) : defaultEffort) : null,
      speed ? rtSpeedLabel(speed) : null, options.length ? brief : null].filter(Boolean).join(" · ");
    const description = [_t("本轮选项"), [_t("模型"), identity].join(" "),
      showEffort ? _t("推理强度 {effortLabel}", { effortLabel: value ? RT_EFFORT[value] || value : defaultEffort }) : null,
      speed ? [nextSpeed() ? _t("计算速度") : _t("生成速度"), rtSpeedLabel(speed)].join(" · ") : null,
      options.length ? _t("权限模式 {label}{v2}", { label, v2: s.pendingPermissionMode ? _t("（下一轮生效）") : "" }) : null].filter(Boolean);
    button.setAttribute("aria-label", description.join("，"));
    button.title = description.join(" · ");
    control.dataset.state = JSON.stringify([id, identity, selected, label, locked, options, fixed, editEffort, effort, value, running, editSpeed, currentSpeed, speed]);
  }
  const permSelect = options.length > 1 ? h("select", { "aria-label": _t("审批模式"), "data-key": `rt-turn-permission-${id}`, disabled: locked,
    onchange: (ev) => {
      const option = options.find(o => o.id === ev.target.value);
      if (!option) return;
      menu.hidePopover();
      void rtSetComposePermission(state, option, `rt-turn-options-${id}`);
    } }, options.map(o => h("option", { value: o.id, selected: o.id === selected, title: o.detail || o.label }, o.label))) : null;
  const effortSelect = editEffort ? h("select", { "aria-label": _t("推理强度"), "data-key": `rt-turn-effort-${id}`, disabled,
    onchange: (ev) => {
      ui.rt.turnEffort[id] = ev.target.value;
      refreshSummary();
    } },
    h("option", { value: "", selected: !chosen, title: rtDefaultEffortLabel(effort) }, defaultEffort),
    effort.efforts.map(e => h("option", { value: e, selected: chosen === e, title: `${RT_EFFORT[e] || e}（${e}）` }, shortEffort(e)))) : null;
  const sections = [
    h("div", { class: "rt-turn-options-row" }, h("span", { class: "rt-turn-options-label" }, _t("模型")),
      h("strong", { class: "rt-turn-model" }, identity))
  ];
  if (showEffort) sections.push(
    h("div", { class: "rt-turn-options-row" },
      h("span", { class: "rt-turn-options-label" }, rtMiniIcon(RT_MINI_PATHS.brain, { className: "rt-turn-options-ico", size: 16 }), _t("推理强度")),
      effortSelect || h("strong", {}, levelText(chosen))),
    effortSelect ? h("p", { class: "rt-turn-options-note muted small" }, _t("推理强度 · 发送时生效，只影响这一条消息")) : null);
  const speedFieldLabel = running && editSpeed ? _t("计算速度") : _t("生成速度");
  if (speed) sections.push(
    h("div", { class: "rt-turn-options-row" },
      h("span", { class: "rt-turn-options-label" }, rtMiniIcon(RT_MINI_PATHS.gauge, { className: "rt-turn-options-ico", size: 16 }), speedFieldLabel),
      editSpeed ? h("select", { name: "speed", "aria-label": speedFieldLabel, "aria-describedby": "rt-speed-note", "data-key": `rt-turn-speed-${id}`, disabled,
        onchange: ev => {
          speed = ui.rt.turnSpeed[id] = ev.target.value;
          refreshSummary();
          if (speed === "fast") announce(rtSpeedNote());
        } }, ["standard", "fast"].map(value => h("option", { value, selected: speed === value }, rtSpeedLabel(value)))) : h("strong", {}, rtSpeedLabel(speed))),
    editSpeed ? h("p", { id: "rt-speed-note", class: "rt-turn-options-note muted small" },
      running && showEffort ? _t("本轮强度已固定。速度调整从下一条消息起生效。") : rtSpeedNote()) : null);
  // 单一权限只显示当前值，避免把「只读」画成可切换的下拉框。
  if (options.length === 1) sections.push(
    h("div", { class: "rt-turn-options-row" }, h("span", { class: "rt-turn-options-label" }, _t("审批模式")), h("strong", {}, label)));
  else if (permSelect) sections.push(
    h("div", { class: "rt-turn-options-row" },
      h("span", { class: "rt-turn-options-label" }, rtMiniIcon(RT_MINI_PATHS[RT_PERMISSION_ICON[selected]] || RT_MINI_PATHS.help, { className: "rt-turn-options-ico", size: 12, attrs: { "data-perm": selected } }), _t("审批模式")),
      permSelect),
    h("p", { class: "rt-turn-options-note muted small" }, locked ? _t("权限模式 · 此会话权限由原流程固定") : _t("权限模式 · 修改后用于下一轮")),
    current && current.detail ? h("p", { class: "rt-turn-options-detail muted small" }, current.detail) : null);
  const menu = h("div", { id: "rt-turn-options-menu", class: "rt-turn-options", popover: "auto", role: "dialog", "aria-label": _t("本轮选项"), tabindex: "-1" },
    h("div", { class: "rt-turn-options-head" }, h("strong", {}, _t("本轮选项")),
      h("button", { type: "button", class: "btn small rt-turn-options-done", onclick: () => { menu.hidePopover(); button.focus(); } }, _t("完成"))),
    sections);
  rtWireComposeMenu(menu, button);
  const control = h("span", { class: "rt-compose-options", "data-compose-menu": "options" }, button, menu);
  refreshSummary();
  control.rtPermissionState = state;
  return control;
}

async function rtInterruptSession(id) {
    if (ui.rt.statusConfirmed === false) return;
    ui.rt.busy = "stop"; ui.rt.error = ""; rtRenderSoft();
    try { const r = await api(`/api/runtime-sessions/${id}/interrupt`, { method: "POST", body: "{}" }); announce(r.message); ui.rt.flash = r.noop ? r.message : ""; }
    catch (e) { ui.rt.error = e.message; }
    ui.rt.busy = "";
    await rtLoadView(id, ui.rt.gen); rtRenderSoft();
}

/**
 * 问答会话已在服务端升级（v4.37）：「开始改」的同意是排队发出的（页面当时还以为在运行），
 * 发出时服务端换成了能改文件的会话、旧问答会话归档。页面还停在旧会话上时原地换过去——用户看来还是同一个会话。
 */
function rtFollowUpgrade(s) {
  const to = s?.archived && s.mode === "chat" && s.handoff?.reason === "upgrade" ? s.handoff.to?.platformSessionId : "";
  if (!to || rtId() !== s.platformSessionId || ui.rt.upgradeFollowed === s.platformSessionId) return;
  ui.rt.upgradeFollowed = s.platformSessionId;
  void rtRefreshUpgradeDirectory();
  const next = `#/rt/${encodeURIComponent(to)}`;
  queueMicrotask(() => { if (rtId() !== s.platformSessionId) return; announce(_t("开始改")); if (window.piRouter?.replace) window.piRouter.replace(next); else location.replace(next); });
}

function rtComposer(v, recoveryText, directOpts) {
  const s = v.session;
  const id = s.platformSessionId;
  if (typeof recoveryText !== "string") rtFollowUpgrade(s);
  const a = ui.rt.access;
  const running = ["creating", "running", "waiting-input", "stopping"].includes(s.status) || (s.turns || []).some((t) => t.status === "queued");
  let blocked = "";
  if (s.sourceMode !== "platform-managed") blocked = _t("只读历史：不能续聊");
  else if (!a || !a.control) blocked = _t("当前入口没有控制权限");
  // 归档优先于 worktree 已删除：归档页先说明怎么恢复，恢复后才会看到 worktree 的提示
  else if (s.archived) blocked = _t("会话已归档，请先恢复");
  else if (s.worktree && s.worktree.removedAt) blocked = _t("worktree 已在归档时删除，请新建会话继续工作");
  else if (s.conflict) blocked = _t("检测到外部写入：平台写入已暂停");
  else if (!s.nativeSessionId && s.status !== "creating" && !(s.status === "idle" && !s.turns?.length)) blocked = _t("原生会话没有创建成功，不能续聊");

  // 排队消息：普通单聊在本轮运行中（或队列还在自动发送）时，发送改为加入排队，正常结束后按顺序逐条发出
  const outbox = s.outbox || [];
  rtOutboxEditVanished(id, outbox);
  const canQueue = !blocked && !a?.draining && rtOutboxAllowed(s) && !!(a && a.control);
  const queueMode = (!blocked && !!a?.draining && rtOutboxAllowed(s)) || (canQueue && (running || (outbox.some(m => !m.scheduledFor || Date.parse(m.scheduledFor) <= Date.now()) && !s.outboxPaused)));
  const hint = blocked || (a?.draining ? _t("部署完成后自动发送") : "") || (queueMode ? "" : running ? _t("本轮运行中：草稿会保留，结束后再发送") : "");
  const phoneHint = hint || (queueMode ? _t("运行中：消息会排队，结束后依次发出") : _t("继续对话，换行后点击发送"));
  const desktopHint = hint || (queueMode ? _t("本轮运行中：发送的消息会排队，结束后依次发出（Enter 排队）") : _t("继续对话（Enter 发送，Shift + Enter 换行，/ 调用技能）"));
  // 上次发送没拿到结果时幂等信封留在本机（网络中断、平台重启、页面中途被关掉）：
  // 发送开始时草稿正文就已经从本地清掉了，所以重开页面后正文只剩信封里那一份。
  // 这里用信封里的正文兜底显示，免得输入框空着、整块又禁用，看起来像「消息丢了还写不进去」。
  const pendingSend = rtImageDraft(id).pending || null;
  // 部署排空时消息先落进部署票据：等待期间它不是「结果未知」，而是确定已排队，按常规排队列表展示
  const deployQueued = !!(pendingSend && ui.rt.deployWait?.id === id && ui.rt.deployWait.key === pendingSend.key);
  const deploymentMessages = ui.rt.deploymentQueue?.id === id ? ui.rt.deploymentQueue.messages.slice() : [];
  if (deployQueued && !deploymentMessages.some(m => m.key === pendingSend.key)) deploymentMessages.push({ ...pendingSend, attachmentCount: pendingSend.attachmentIds?.length || 0, messageId: `deployment:${pendingSend.key}`, deployment: true });
  const queueSession = { ...s, outbox: [...outbox, ...deploymentMessages] };
  const storedDraft = ui.rt.drafts[id] ?? rtImageDraft(id).text ?? "";
  const draft = storedDraft || String(pendingSend?.prompt || "");
  const enqueue = async () => {
    if (a?.draining) return send();
    if (await rtQuotaLowGate(id, s)) return rtOutboxEnqueue(id, s);
  };
  // quick：点击快捷回复时直接发送这段文字；不读取、不清空输入框里的草稿与图片
  const send = async (quick) => {
    if (ui.rt.statusConfirmed === false || ui.rt.codexPromptOpen) return;
    const sendGen = ui.rt.gen;
    const isQuick = typeof quick === "string";
    const pendingDraft = rtImageDraft(id).pending || null;
    // 重发未确认的信封：正文和图片都从信封取，输入框这时可能是空的
    const pending = isQuick ? null : pendingDraft;
    const raw = isQuick ? quick : (ui.rt.drafts[id] ?? rtImageDraft(id).text ?? "") || String(pending?.prompt || "");
    const text = raw.trim();
    if (isQuick) { if (!text || ui.rt.busy || pendingDraft) return; }
    else {
      const imageError = rtImageError(id, s.runtimeKind, s.requestedModel || "");
      if (imageError) { ui.rt.error = imageError; rtRenderSoft(); return; }
      // 信封里可能还带着上次没确认的图片：正文和本地图片都空时也要允许重发
      if ((!text && !rtImageIds(id).length && !pending?.attachmentIds?.length) || ui.rt.busy) return;
      if (!pending && !(await rtQuotaLowGate(id, s))) return;
    }
    // 问答阶段（v4.37）：这条是在同意「开始改」时，换成能改文件的会话发出（界面上还是这个会话）。
    // 必须在乐观上屏之前判定：上屏后 rtLastAssistantKey() 会收起旧推荐、返回空，就再也找不到「开始改」。
    const upgrade = !pending && !running && (!queueMode || (a?.draining && s.runtimeKind === "codex")) && rtUpgradeIntent(id, s, text);
    const speed = pending ? pending.speed : rtNextSpeed(v);
    let selection = {};
    if (upgrade && s.runtimeKind === "codex") {
      selection = await rtConfirmCodexExecution(s, text, speed, isQuick ? undefined : rtImageDraft(id).images.slice());
      if (!selection || !rtReadCurrent(id, sendGen) || ui.rt.busy || rtImageDraft(id).pending ||
          (!isQuick && raw !== (ui.rt.drafts[id] ?? rtImageDraft(id).text ?? ""))) return;
    }
    const key = isQuick ? rtKey() : pending?.key || ui.rt.sendKey || (ui.rt.sendKey = rtKey());
    // 自动开工先显示选模进度，其余消息立即显示发送中的气泡。
    if (!isQuick) { ui.rt.drafts[id] = ""; rtSaveImageDraft(id, ""); }
    const selectingModel = (pending || selection).codexChoice?.mode === "auto" && speed !== "fast" &&
      !(pending ? pending.attachmentIds?.some(id => id.startsWith("file-")) : !isQuick && rtImageDraft(id).images.some(rtIsFileAttachment));
    const outgoing=(ui.rt.outgoing ||= {})[id] = { text: text || (rtImageIds(id).length ? _t("［图片］") : ""), seq: ui.rt.lastSeq, selectingModel };
    ui.rt.busy = "send"; ui.rt.error = ""; if (rtReadCurrent(id, sendGen)) ui.rt.atBottom = true;
    rtRenderSoft(); rtPatchOutgoing();
    // 故障诊断：消息提交到服务端确认是关键操作之一；排队等部署算正常取消（之后由部署流程送达）
    const submitOp = window.piTelemetry?.op?.('message-submit');
    try {
      const effort = pending ? pending.effort : selection.codexChoice && selection.codexChoice.mode !== "recommend"
        ? undefined : ui.rt.turnEffort[id];
      // 缓存变冷时用户在输入框上方选过「新开会话」或「继续旧会话」：只用这一次
      const coldChoice = ui.rt.cacheChoice?.id === id ? ui.rt.cacheChoice.mode : "";
      ui.rt.cacheChoice = null;
      // 上下文过大提醒里选过「下一条新开会话发送」：这一条走接续，只用一次
      const bigNew = !upgrade && !coldChoice && !running && !queueMode && ui.rt.bigCtxNew === id;
      if (bigNew) ui.rt.bigCtxNew = null;
      const envelope = pending || {key, prompt: text, attachmentIds: isQuick ? [] : rtImageIds(id), expectedRevision: s.bindingRevision, ...(effort ? {effort} : {}), ...(speed ? {speed} : {}), ...(upgrade ? {upgrade: true, ...selection} : coldChoice ? {cacheHandoff: coldChoice} : bigNew ? {cacheHandoff: "new", handoffReason: "large-context"} : {})};
      if (!isQuick) { rtImageDraft(id).pending = envelope; rtSaveImageDraft(id); }
      const accepted=await api(`/api/runtime-sessions/${id}/turns`, { method: "POST", onDeploymentWait: () => { void rtLoadDeploymentQueue(id, sendGen).then(() => { if (rtReadCurrent(id, sendGen)) rtRenderSoft(); }); submitOp?.cancel('deploy-queued'); if (!isQuick) ui.rt.deployWait = { id, key }; if (rtReadCurrent(id, sendGen)) { ui.rt.flash = isQuick ? _t("消息已排队，部署完成后自动发送") : ""; rtRenderSoft(); } }, body: JSON.stringify({ idempotencyKey: key, prompt: envelope.prompt, attachmentIds: envelope.attachmentIds, expectedRevision: envelope.expectedRevision, ...(effort ? { effort } : {}), ...(speed ? { speed } : {}), ...(envelope.upgrade ? { upgrade: true, codexChoice: envelope.codexChoice } : {}), ...(envelope.cacheHandoff ? { cacheHandoff: envelope.cacheHandoff } : {}), ...(envelope.handoffReason ? { handoffReason: envelope.handoffReason } : {}) }) });
      submitOp?.success();
      rtApplyUserMessageAt(accepted.session?.platformSessionId || id, accepted.session?.lastUserMessageAt);
      if (ui.rt.turnSpeed[id] === speed) delete ui.rt.turnSpeed[id];
      await rtLoadDeploymentQueue(id, sendGen);
      if (ui.rt.deployWait?.id === id && ui.rt.deployWait.key === key) ui.rt.deployWait = null;
      if (!isQuick) { rtClearImageDraft(id); if(ui.rt.sendKey===key)ui.rt.sendKey = null; }
      if (accepted.queued && ui.rt.outgoing?.[id] === outgoing) delete ui.rt.outgoing[id];
      if(ui.rt.outgoing?.[id]===outgoing){
        outgoing.accepted=true;
        const turn=accepted.session?.turns?.find(t=>t.operationId===accepted.operation?.operationId);
        if(turn?.clientMessageId)outgoing.eventKey='user:'+turn.clientMessageId;
      }
      if(accepted.handedOffFrom && accepted.session?.platformSessionId && accepted.session.platformSessionId!==id){
        if (envelope.upgrade && ui.rt.upgradeFollowed !== id) void rtRefreshUpgradeDirectory();
        // 新开了接续会话（旧会话已归档）：直接切到新会话，消息已经作为它的第一轮发出
        if(ui.rt.outgoing?.[id]===outgoing)delete ui.rt.outgoing[id];
        const next=`#/rt/${encodeURIComponent(accepted.session.platformSessionId)}`;
        // 开始改（v4.37）：原地换成新会话，不留历史记录、不提示「新开会话」——用户看来还是这个会话
        if(rtReadCurrent(id,sendGen)){ui.rt.busy='';ui.rt.flash='';if(envelope.upgrade){announce(_t("开始改"));if(window.piRouter?.replace)window.piRouter.replace(next);else location.replace(next);}else{announce(_t("已新开会话接续，旧会话已归档"));location.hash=next;}}
        return;
      }
      if(rtReadCurrent(id,sendGen)){
        ui.rt.atBottom=true;
        if(accepted.session?.platformSessionId===id && ui.rt.view)ui.rt.view={...ui.rt.view,session:accepted.session};
        ui.rt.busy='';rtRenderSoft();rtPatchOutgoing();ui.rt.flash = ""; announce(accepted.queued ? _t("已加入消息队列") : _t("已发送，本轮运行中"));
      }
    } catch (e) {
      submitOp?.failure(e, e.status);
      if (ui.rt.deployWait?.id === id && ui.rt.deployWait.key === key) ui.rt.deployWait = null;
      if(ui.rt.outgoing?.[id]===outgoing)delete ui.rt.outgoing[id]; if(rtReadCurrent(id,sendGen))rtPatchOutgoing();
      if (!isQuick) { ui.rt.drafts[id] = raw; rtSaveImageDraft(id, raw); }
      if(rtReadCurrent(id,sendGen)){
        if (e.code === "RT_CACHE_COLD" && e.details) { ui.rt.error = ""; ui.rt.coldPrompt = { id, details: e.details, ...(isQuick ? { quick } : {}) }; announce(_t("缓存已过期，请选择继续旧会话还是新开会话")); }
        else { ui.rt.error = e.message; announce(_t("发送失败：{message}", { message: e.message })); }
      }
      // 冲突/拒绝：换新键再试；网络错误保留原键（重试不会重复执行）
      if (!isQuick && e.status && e.status < 500) { if(ui.rt.sendKey===key)ui.rt.sendKey = null; delete rtImageDraft(id).pending; rtSaveImageDraft(id); }
    }
    if(rtReadCurrent(id,sendGen)){
      ui.rt.busy='';rtRenderSoft();rtPatchOutgoing();
      void rtLoadView(id,sendGen).then(()=>{if(rtReadCurrent(id,sendGen)){rtRenderSoft();rtPatchOutgoing();}});
    }
  };
  // 状态卡与回合收束卡片复用同一发送逻辑（幂等、权限和失败恢复均与输入区一致）。
  if (typeof recoveryText === "string") {
    if (directOpts && directOpts.quickReply) return !blocked && !running && s.sourceMode === "platform-managed" && a && a.control ? send(recoveryText) : undefined;
    return !blocked && !running && rtRecoveryCanSend(s) ? send(recoveryText) : undefined;
  }
  const stop = () => rtInterruptSession(id);
  const resume = async () => {
    if (ui.rt.statusConfirmed === false) return;
    ui.rt.busy = "resume"; ui.rt.error = ""; rtRenderSoft();
    try { await api(`/api/runtime-sessions/${id}/resume-writes`, { method: "POST", body: JSON.stringify({ expectedRevision: s.bindingRevision }) }); announce(_t("已核对并恢复平台写入")); }
    catch (e) { ui.rt.error = e.message; }
    ui.rt.busy = "";
    await rtLoadView(id, ui.rt.gen); await rtLoadMessages(id, ui.rt.gen); renderMain();
  };
  const canRun = s.sourceMode === "platform-managed" && a && a.control;
  const showQuickReplies = !running && !blocked && canRun && !s.roomRef && !s.comparisonRef && !s.projectRef;
  const att = s.sourceMode === "platform-managed" && !s.roomRef && !s.comparisonRef && !s.projectRef
    ? rtAttachmentComposer(id, s.runtimeKind, s.requestedModel || "", !!blocked || !!ui.rt.busy || !!rtImageDraft(id).pending)
    : null;
  // 已归档（或 worktree 已随归档删除）的会话不再接受输入：要输入先恢复成未归档
  const inputLocked = s.archived || !!(s.worktree && s.worktree.removedAt) || (!!blocked && s.sourceMode !== "platform-managed");
  return h("div", { class: "rt-composer", "data-startup-send-ready": String(ui.rt.statusConfirmed === true && !blocked && !ui.rt.busy && !rtImageDraft(id).pending && (!running || queueMode)) },
    ui.rt.error ? h("p", { class: "field-error", role: "alert" }, ui.rt.error) : null,
    rtComposerFlash(),
    rtAutoResolveNote(id),
    rtRecoveryState() ? null : rtQuotaResumeNote(s, !!(a && a.control)),
    rtColdCachePanel(id, send),
    rtLargeContextPanel(v, id, canRun && !running && !queueMode && !blocked && !s.archived),
    pendingSend && !deployQueued && !deploymentMessages.some(m => m.key === pendingSend.key) ? rtPendingSendNote(id, pendingSend, send, blocked) : null,
    s.conflict && a && a.control ? h("p", { class: "small" }, _t("确认没有 CLI / Desktop 在继续这个会话后，可以"), h("button", { type: "button", class: "btn small", disabled: ui.rt.statusConfirmed === false || !!ui.rt.busy, onclick: resume }, _t("核对并恢复写入"))) : null,
    queueSession.outbox.length ? rtOutboxPanel(queueSession, { canEdit: canQueue && canRun, canRemove: !blocked && rtOutboxAllowed(s) && !!canRun, running }) : null,
    showQuickReplies ? rtQuickReplyBar(id, s.bindingRevision, send, !!ui.rt.busy || !!rtImageDraft(id).pending) : null,
    showQuickReplies ? rtQuickRedeployLimitNote(id) : null,
    h("div", { class: "rt-compose-row rt-compose-stack rt-detail-composer" },
      rtComposerFields(rtComposeOptions(v, { running, blocked, queueMode })),
      // 草稿图片和新建会话页一样放在输入框边框里面、文字输入上方
      att && !deployQueued ? att.node : null,
      rtSessionMentionInput({
        onpaste: ev => rtImagePaste(id, ev), ondragover: ev => ev.preventDefault(), ondrop: ev => rtImageDrop(id, ev), "data-key": `rt-draft-${id}`, rows: "2", class: "rt-input", "aria-label": _t("发送给该 runtime 的消息"),
        placeholder: rtPhone.matches ? phoneHint : desktopHint, "data-phone-placeholder": phoneHint, "data-desktop-placeholder": desktopHint,
        // 发送 / 停止 / 图片上传中只是暂时不让输入：用 readonly 而不是 disabled。
        // 聚焦中的 textarea 一变 disabled 就会失焦，之后再启用焦点也不会回来——输入法 / 微信语音输入失去文字客户端，结果退回剪贴板。
        disabled: inputLocked, readonly: !inputLocked && (!!ui.rt.busy || !!rtImageDraft(id).pending), value: draft,
        oninput: (ev) => { ui.rt.drafts[id] = ev.target.value; rtSaveImageDraft(id, ev.target.value); ui.rt.sendKey = null; ui.rt.queueKey = null; rtOutboxSyncButton(ev.currentTarget, id); rtSyncQuickReplyVisibility(ev.currentTarget, id); },
        onkeydown: (ev) => { if (!rtIsSendKey(ev)) return; ev.preventDefault(); if (queueMode) void enqueue(); else if ((!running || a?.draining) && !blocked) void send(); }
      }, id),
      h("div", { class: "rt-compose-actions" },
      att ? att.addButton : null,
      rtComposeAccount(v),
      h("span", { class: "rt-compose-spacer", "aria-hidden": "true" }),
      // 运行中只占一个按钮位：输入框有内容（文字或图片）时是「排队发送」，为空时是「停止本轮」；入队后输入框清空，自动回到「停止本轮」
      (running && canRun) || queueMode
        ? rtTurnActionButton(id, { canStop: running && canRun, queueMode, stopping: s.status === "stopping", stop, enqueue })
        : h("button", { type: "button", class: "btn primary", title: _t("点击发送，长按预约发送（Alt + ↓）"), disabled: ui.rt.statusConfirmed === false || !!blocked || !!ui.rt.busy || running, ...rtSchedulePress(send, () => rtScheduleOpen(time => rtOutboxEnqueue(id, s, time)), () => rtOutboxAllowed(s) && !blocked && rtOutboxHasDraft(id)) }, ui.rt.busy === "send" ? _t("发送中…") : _t("发送")))),
    blocked ? h("p", { class: "muted small" }, blocked) : null);
}

/**
 * 上次发送没拿到结果（网络中断 / 平台重启 / 页面在请求中途被关掉）：幂等信封留在本机，
 * 输入框、推荐胶囊、发送按钮都会禁用，而且重开页面也不会自己消失。
 * 这里把原因和正文摆出来，并给两个出口：
 * · 重发：沿用原幂等键——服务端已经收下这条时不会重复执行；
 * · 丢弃：把正文放回输入框重新编辑，下一次发送算一条新消息。
 */
function rtPendingSendNote(id, p, send, blocked) {
  const text = String(p.prompt || "").trim();
  const images = Array.isArray(p.attachmentIds) ? p.attachmentIds.length : 0;
  const busy = !!ui.rt.busy || ui.rt.statusConfirmed === false || !!blocked;
  return h("div", { class: "rt-pending-send", role: "status" },
    h("p", { class: "rt-pending-title" }, _t("上一次发送没有确认结果（网络中断或平台重启），消息可能已经送达")),
    text || images ? h("p", { class: "rt-pending-text muted small", title: text }, [text, images ? _t("［{images} 张图片］", { images }) : ""].filter(Boolean).join(" ")) : null,
    h("div", { class: "rt-pending-actions" },
      text || images ? h("button", { type: "button", class: "btn small primary", disabled: busy, title: _t("用原来的幂等键再发一次：服务端已经收下这条就不会重复执行"), onclick: () => void send() }, _t("重发")) : null,
      h("button", { type: "button", class: "btn small", disabled: !!ui.rt.busy, title: _t("把这条正文放回输入框，之后按新消息发送"), onclick: () => rtPendingSendDiscard(id) }, _t("丢弃，文字放回输入框"))),
    h("p", { class: "muted small" }, _t("重发沿用原来的幂等键，不会重复执行；丢弃后重新发送会当作一条新消息。")));
}

function rtPendingSendDiscard(id) {
  const d = rtImageDraft(id), text = String(d.pending?.prompt || "");
  if (ui.rt.deployWait?.id === id) ui.rt.deployWait = null;
  delete d.pending;
  if (!String(ui.rt.drafts[id] ?? d.text ?? "").trim()) ui.rt.drafts[id] = text;
  rtSaveImageDraft(id, ui.rt.drafts[id]);
  ui.rt.sendKey = null; ui.rt.error = ""; ui.rt.flash = _t("已丢弃上一次未确认的发送；正文放回输入框，可以直接改或重新发送");
  announce(_t("已丢弃上一次未确认的发送"));
  rtRenderSoft();
}

/* ------------------------------ 排队消息 ------------------------------ */

/** 只有普通单聊能排队（群聊、对比、项目、验收会话有各自的投递流程） */
function rtOutboxAllowed(s) { return s.sourceMode === "platform-managed" && !s.roomRef && !s.comparisonRef && !s.projectRef && !s.role && !s.evaluation; }
function rtOutboxKey(messageId) { return `outbox:${messageId}`; }
function rtOutboxHasDraft(id) { return !!String(ui.rt.drafts[id] ?? rtImageDraft(id).text ?? "").trim() || rtImageDraft(id).images.length > 0; }
/** 输入时不重绘输入区：直接切换「排队发送」按钮的可用状态 */
function rtOutboxSyncButton(input, id) {
  const btn = input?.closest?.(".rt-composer")?.querySelector(".rt-turn-action");
  if (btn) rtTurnActionPaint(btn, id);
}
/** 运行中的按钮位：同一个按钮在「停止本轮」和「排队发送」之间切换（不重绘输入区，输入法和光标不受影响） */
function rtTurnActionButton(id, cfg) {
  const btn = h("button", { type: "button", ...rtSchedulePress(() => { if (btn.dataset.mode === "queue") void cfg.enqueue(); else if (btn.dataset.mode === "stop") void cfg.stop(); }, () => rtScheduleOpen(time => rtOutboxEnqueue(id, ui.rt.view.session, time)), () => btn.dataset.mode === "queue" && rtOutboxHasDraft(id)) });
  btn.rtTurnAction = cfg;
  rtTurnActionPaint(btn, id);
  return btn;
}
function rtTurnActionPaint(btn, id) {
  const cfg = btn.rtTurnAction, queue = cfg.queueMode && rtOutboxHasDraft(id);
  const mode = queue ? "queue" : cfg.canStop ? "stop" : "";
  btn.dataset.mode = mode;
  btn.hidden = !mode;
  btn.className = `btn rt-turn-action ${queue ? "primary rt-outbox-send" : "danger rt-stop-turn"}`;
  btn.title = queue ? _t("点击排队发送，长按预约发送（Alt + ↓）") : "";
  btn.disabled = ui.rt.statusConfirmed === false || (queue ? !!rtImageDraft(id).pending : ui.rt.busy === "stop" || cfg.stopping);
  const label = queue ? (ui.rt.outboxBusy === "enqueue" ? _t("排队中…") : _t("排队发送")) : cfg.stopping ? _t("停止中…") : _t("■ 停止本轮");
  btn.setAttribute("aria-label", label);
  // Keep the full stop action and accessible name; only its decorative glyph may collapse on narrow rows.
  if (!queue && !cfg.stopping) btn.replaceChildren(h("span", { class: "rt-stop-mark", "aria-hidden": "true" }, "■ "), _t("停止本轮"));
  else btn.textContent = label;
}
/** 接口返回的最新会话直接上屏（之后的实时同步会给出同样的结果） */
function rtOutboxApply(id, session) {
  rtApplyUserMessageAt(id, session?.lastUserMessageAt);
  if (session && rtId() === id && ui.rt.view?.session?.platformSessionId === id) ui.rt.view = { ...ui.rt.view, session };
}
async function rtOutboxCall(id, path, body, method = "POST") {
  const r = await api(`/api/runtime-sessions/${encodeURIComponent(id)}/${path}`, { method, ...(method === "DELETE" ? {} : { body: JSON.stringify(body || {}) }) });
  rtOutboxApply(id, r.session);
  await rtLoadDeploymentQueue(id, ui.rt.gen);
  return r.session;
}
/** 已上传的图片元数据转成草稿图（已绑定到会话，不按草稿过期） */
function rtOutboxDraftImages(attachments) {
  return (attachments || []).map(a => { const { expiresAt: _e, ...rest } = a; return { ...rest, localId: rtKey(), state: "ready" }; });
}

/** 加入排队：先清空输入框（可以接着写下一条），失败时把内容放回去 */
/**
 * 余量 <3% 时发送 / 排队前的提醒：true = 照常发送；false = 已取消，或已预约到下个周期（并进入预约列表）。
 * 自己长按选了预约时间的发送不走这里。
 */
async function rtQuotaLowGate(id, s) {
  if (ui.rt.quotaLowOpen) return false;
  if (!rtOutboxAllowed(s) || !rtOutboxHasDraft(id)) return true;
  const low = rtQuotaLowInfo(s.runtimeKind, s.requestedModel || "", rtPickRateLimit(s, ui.rt.view?.rateLimit));
  if (!low) return true;
  ui.rt.quotaLowOpen = true;
  let choice;
  try { choice = await rtQuotaLowPrompt(low, "message"); } finally { ui.rt.quotaLowOpen = false; }
  if (choice.action === "send") return true;
  if (choice.action === "wait" && await rtOutboxEnqueue(id, s, low.at)) rtShowScheduledList();
  return false;
}
async function rtOutboxEnqueue(id, s, scheduledFor) {
  if (ui.rt.statusConfirmed === false || ui.rt.codexPromptOpen || ui.rt.outboxBusy === "enqueue" || rtImageDraft(id).pending) return;
  const imageError = rtImageError(id, s.runtimeKind, s.requestedModel || "");
  if (imageError) { ui.rt.error = imageError; rtRenderSoft(); return; }
  const raw = String(ui.rt.drafts[id] ?? rtImageDraft(id).text ?? ""), text = raw.trim(), images = rtImageDraft(id).images.slice();
  if (!text && !images.length) return;
  const speed = ui.rt.view?.session?.platformSessionId === id ? rtNextSpeed(ui.rt.view) : undefined;
  let selection = scheduledFor ? { scheduledFor } : rtCodexExecutionChoice(s);
  if (selection.codexChoice?.mode === "recommend" && rtUpgradeIntent(id, s, text)) {
    const gen = ui.rt.gen;
    const confirmed = await rtConfirmCodexExecution(s, text, speed, images);
    if (!confirmed || !rtReadCurrent(id, gen) || rtImageDraft(id).pending ||
        raw !== (ui.rt.drafts[id] ?? rtImageDraft(id).text ?? "")) return;
    // 排队只保存选模意图，出队时再按当时的会话核对开工条件。
    selection = { codexChoice: confirmed.codexChoice };
  }
  const messageId = ui.rt.queueKey || (ui.rt.queueKey = rtKey());
  const effort = ui.rt.turnEffort[id];
  const saved = rtImageDrafts[id];
  delete rtImageDrafts[id]; ui.rt.drafts[id] = ""; rtSaveImageDraft(id, "");
  ui.rt.outboxBusy = "enqueue"; ui.rt.error = ""; rtRenderSoft();
  let ok = false;
  try {
    await rtOutboxCall(id, "outbox", { messageId, ...selection, prompt: text, attachmentIds: images.map(i => i.attachmentId), ...(effort ? { effort } : {}), ...(speed ? { speed } : {}) });
    if (ui.rt.turnSpeed[id] === speed) delete ui.rt.turnSpeed[id];
    if (ui.rt.queueKey === messageId) ui.rt.queueKey = null;
    for (const i of images) rtImageFiles.delete(i.localId);
    announce(scheduledFor ? _t("已预约于 {v1}", { v1: rtScheduleLabel(scheduledFor) }) : _t("已加入排队，本轮结束后按顺序发出"));
    ok = true;
  } catch (e) {
    // 放回输入框：期间又写了新内容就接在后面，不覆盖
    const now = String(ui.rt.drafts[id] ?? "");
    if (!rtImageDraft(id).images.length && saved) rtImageDrafts[id] = saved;
    ui.rt.drafts[id] = now.trim() ? `${raw}\n${now}` : raw; rtSaveImageDraft(id, ui.rt.drafts[id]);
    if (e.status && e.status < 500) ui.rt.queueKey = null;
    if (rtId() === id) { ui.rt.error = _t("排队失败：{message}", { message: e.message }); announce(_t("排队失败：{message}", { message: e.message })); }
  }
  ui.rt.outboxBusy = "";
  if (rtId() === id) rtRenderSoft();
  return ok;
}

async function rtOutboxAction(id, busy, fn, done) {
  if (ui.rt.outboxBusy) return;
  ui.rt.outboxBusy = busy; ui.rt.error = ""; rtRenderSoft();
  try { await fn(); if (done) announce(done); }
  catch (e) { if (rtId() === id) { ui.rt.error = e.message; announce(e.message); } }
  ui.rt.outboxBusy = "";
  if (rtId() === id) rtRenderSoft();
}

function rtOutboxMove(s, index, delta) {
  const order = (s.outbox || []).map(m => m.messageId), to = index + delta;
  if (to < 0 || to >= order.length) return;
  [order[index], order[to]] = [order[to], order[index]];
  const id = s.platformSessionId;
  void rtOutboxAction(id, `move:${order[to]}`, () => rtOutboxCall(id, "outbox-order", { order }), delta < 0 ? _t("已上移") : _t("已下移"));
}

/** 开始修改：先暂停自动发送（免得正在改的这条被发出去），把内容放进独立的编辑草稿 */
function rtOutboxEditStart(s, m) {
  const id = s.platformSessionId;
  if (ui.rt.outboxEdit) rtOutboxEditCancel(id, { keepHold: true });
  const key = rtOutboxKey(m.messageId);
  rtClearImageDraft(key);
  const d = rtImageDraft(key); d.text = m.prompt; d.images = rtOutboxDraftImages(m.attachments); rtSaveImageDraft(key);
  ui.rt.outboxEdit = { sid: id, messageId: m.messageId, scheduledFor: m.scheduledFor, original: { prompt: m.prompt, images: (m.attachments || []).map(a => a.attachmentId) } };
  rtRenderSoft();
  queueMicrotask(() => document.querySelector(`[data-key="rt-outbox-edit-${m.messageId}"]`)?.focus());
  if (!s.outboxPaused) {
    const edit = ui.rt.outboxEdit;
    rtOutboxCall(id, "outbox-hold", {}).then(session => { if (ui.rt.outboxEdit === edit) edit.held = !!session?.outboxPaused?.editing; else if (session?.outboxPaused?.editing) void rtOutboxCall(id, "outbox-resume", { onlyEditHold: true }).catch(() => {}); if (rtId() === id) rtRenderSoft(); })
      .catch(e => { if (rtId() === id) { ui.rt.error = _t("暂停自动发送失败：{message}", { message: e.message }); rtRenderSoft(); } });
  }
}
function rtOutboxEditCancel(id, { keepHold = false } = {}) {
  const edit = ui.rt.outboxEdit;
  if (!edit) return;
  ui.rt.outboxEdit = null; rtClearImageDraft(rtOutboxKey(edit.messageId));
  // 只解除自己造成的「正在修改」暂停；期间因停止 / 失败等原因暂停的保留
  if (edit.held && !keepHold) void rtOutboxCall(id, "outbox-resume", { onlyEditHold: true }).catch(() => {}).then(() => { if (rtId() === id) rtRenderSoft(); });
  rtRenderSoft();
}
async function rtOutboxEditSave(s) {
  const id = s.platformSessionId, edit = ui.rt.outboxEdit;
  if (!edit) return;
  const key = rtOutboxKey(edit.messageId), d = rtImageDraft(key);
  const imageError = rtImageError(key, s.runtimeKind, s.requestedModel || "");
  if (imageError) { ui.rt.error = imageError; rtRenderSoft(); return; }
  const text = String(d.text || "").trim();
  if (!text && !rtImageIds(key).length) { ui.rt.error = _t("消息不能为空；不需要这条就点「撤销」"); rtRenderSoft(); return; }
  await rtOutboxAction(id, `save:${edit.messageId}`, async () => {
    try { await rtOutboxCall(id, `outbox/${encodeURIComponent(edit.messageId)}`, { prompt: text, attachmentIds: rtImageIds(key), ...(edit.scheduledFor ? { scheduledFor: edit.scheduledFor } : {}) }); }
    catch (e) {
      if (e.status === 404) { const kept = String(d.text || ""); rtOutboxEditCancel(id); rtOutboxRestoreToComposer(id, kept, d.images); throw new Error(_t("这条已经发出或被撤销，修改内容已放回输入框")); }
      throw e;
    }
    rtOutboxEditCancel(id);
  }, _t("已保存修改"));
}
/** 正在修改的那条已不在队列里（另一端撤销，或暂停失败时被发出）：有改动就放回输入框，不让修改悄悄丢掉 */
function rtOutboxEditVanished(id, outbox) {
  const edit = ui.rt.outboxEdit;
  if (!edit || edit.sid !== id || outbox.some(m => m.messageId === edit.messageId)) return;
  const d = rtImageDraft(rtOutboxKey(edit.messageId)), text = String(d.text || ""), images = d.images.slice();
  const changed = text !== edit.original.prompt || JSON.stringify(images.map(i => i.attachmentId)) !== JSON.stringify(edit.original.images);
  ui.rt.outboxEdit = null; rtClearImageDraft(rtOutboxKey(edit.messageId));
  if (edit.held) void rtOutboxCall(id, "outbox-resume", { onlyEditHold: true }).catch(() => {});
  if (!changed) return;
  rtOutboxRestoreToComposer(id, text, images);
  queueMicrotask(() => { announce(_t("正在修改的那条已不在队列里（已发出或被撤销），修改内容已放回输入框")); if (rtId() === id) rtRenderSoft(); });
}
/** 把内容放回输入框：输入框为空时整体放回；已有草稿时文字接在后面，图片在名额内合并 */
function rtOutboxRestoreToComposer(id, text, images) {
  const cur = String(ui.rt.drafts[id] ?? rtImageDraft(id).text ?? "");
  const d = rtImageDraft(id);
  d.images = [...d.images, ...(images || []).filter(i => i.state === "ready")].slice(0, 5);
  ui.rt.drafts[id] = cur.trim() ? `${cur}\n${text}` : text;
  rtSaveImageDraft(id, ui.rt.drafts[id]);
}
/** 撤销：从队列里拿掉；输入框为空时内容放回输入框，否则先确认 */
function rtOutboxRemove(s, m) {
  const id = s.platformSessionId, empty = !rtOutboxHasDraft(id);
  if (!empty && !confirm(_t("撤销这条排队消息？输入框里已有草稿，撤销的内容不会保留。"))) return;
  void rtOutboxAction(id, `remove:${m.messageId}`, async () => {
    await rtOutboxCall(id, `outbox/${encodeURIComponent(m.messageId)}`, null, "DELETE");
    if (ui.rt.outboxEdit?.messageId === m.messageId) rtOutboxEditCancel(id);
    if (empty) rtOutboxRestoreToComposer(id, m.prompt, rtOutboxDraftImages(m.attachments));
  }, empty ? _t("已撤销，内容放回输入框") : _t("已撤销"));
}

function rtOutboxEditor(s, m) {
  const id = s.platformSessionId, key = rtOutboxKey(m.messageId), d = rtImageDraft(key), busy = !!ui.rt.outboxBusy;
  const att = rtAttachmentComposer(key, s.runtimeKind, s.requestedModel || "", busy);
  return h("div", { class: "rt-outbox-editor" },
    att.node,
    m.scheduledFor ? h("label", { class: "rt-field" }, _t("预约时间"), h("input", { type: "datetime-local", "aria-label": _t("修改预约时间"), value: rtScheduleLocal(ui.rt.outboxEdit.scheduledFor), onchange: e => { const at = rtScheduleParse(e.target.value); ui.rt.outboxEdit.scheduledFor = Number.isFinite(at) ? new Date(at).toISOString() : "invalid"; } })) : null,
    rtSessionMentionInput({
      class: "rt-input rt-outbox-input", rows: "3", "data-key": `rt-outbox-edit-${m.messageId}`, "aria-label": _t("修改排队消息"), value: d.text || "",
      placeholder: _t("修改这条排队消息（Enter 保存，Esc 取消）"),
      onpaste: ev => rtImagePaste(key, ev), ondragover: ev => ev.preventDefault(), ondrop: ev => rtImageDrop(key, ev),
      oninput: ev => rtSaveImageDraft(key, ev.target.value),
      onkeydown: ev => { if (ev.key === "Escape") { ev.preventDefault(); rtOutboxEditCancel(id); } else if (rtIsSendKey(ev)) { ev.preventDefault(); void rtOutboxEditSave(s); } }
    }, id),
    h("div", { class: "rt-outbox-editor-actions" },
      att.addButton,
      h("span", { class: "rt-compose-spacer", "aria-hidden": "true" }),
      h("button", { type: "button", class: "btn small", disabled: busy, onclick: () => rtOutboxEditCancel(id) }, _t("取消")),
      h("button", { type: "button", class: "btn small primary", disabled: busy || !!d.images.some(i => i.state === "uploading"), onclick: () => void rtOutboxEditSave(s) }, ui.rt.outboxBusy === `save:${m.messageId}` ? _t("保存中…") : _t("保存"))));
}

/**
 * 插话中的说明：插话要等本轮正在执行的工具跑完才会送进模型（不会打断工具），
 * 所以写明在等哪个工具、已经等了多久，免得长工具（如整套测试）跑几分钟时看起来像没生效。
 */
const RT_TOOL_DONE = new Set(["completed", "failed", "declined", "cancelled"]);
function rtSteerWaitText(steering) {
  const tool = [...(ui.rt.events || [])].reverse().find(e => e.kind === "tool" && !e.partial && !RT_TOOL_DONE.has(e.tool?.status) && typeof e.tool?.exitCode !== "number" && (e.turnNo === undefined || !steering?.turnNo || e.turnNo === steering.turnNo));
  const since = Date.parse(steering?.at || "");
  const mins = Number.isFinite(since) ? Math.max(0, Math.floor((Date.now() - since) / 60000)) : 0;
  const waited = Number.isFinite(since) ? _t("（已等{v1}）", { v1: mins < 1 ? _t("不到 1 分钟") : _t(" {mins} 分钟", { mins }) }) : "";
  return _t("插话中：{v1}；没赶上就留在排队里", { v1: tool ? _t("正在等 {v1} 执行完{waited}，之后送进本轮", { v1: tool.tool?.name || _t("工具"), waited }) : _t("等本轮当前这一步完成{waited}后送进本轮", { waited }) });
}
let rtSteerTicker = 0;
/** 长工具跑几分钟期间没有新事件，页面不会重绘；每 15 秒只刷新这行文字里的时间和工具名 */
function rtSteerTick() {
  if (rtSteerTicker) return;
  rtSteerTicker = setInterval(() => {
    const nodes = document.querySelectorAll("[data-steer-since]");
    if (!nodes.length) { clearInterval(rtSteerTicker); rtSteerTicker = 0; return; }
    const steering = ui.rt.view?.session?.outbox?.find(m => m.steering)?.steering;
    for (const n of nodes) n.textContent = rtSteerWaitText({ ...steering, at: n.getAttribute("data-steer-since") });
  }, 15000);
}

/* 排队列表可收起：只留标题行（条数 + 状态），按会话记在本机，刷新后保持；正在修改某条时总是展开 */
const RT_OUTBOX_FOLD_KEY = "pi.rt.outboxCollapsed";
function rtOutboxFoldMap() {
  try { const m = JSON.parse(localStorage.getItem(RT_OUTBOX_FOLD_KEY) || "{}"); return m && typeof m === "object" ? m : {}; } catch { return {}; }
}
function rtOutboxCollapsed(id) { return rtOutboxFoldMap()[id] === true; }
function rtOutboxSetCollapsed(id, collapsed) {
  const m = rtOutboxFoldMap();
  delete m[id];
  if (collapsed) m[id] = true;
  const keys = Object.keys(m);
  for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete m[k];
  try { localStorage.setItem(RT_OUTBOX_FOLD_KEY, JSON.stringify(m)); } catch { /* 存不下就只在这次页面里生效 */ }
}

/** 输入框上方的排队列表：序号、内容预览（含图片缩略图）、上移 / 下移 / 修改 / 撤销；标题行可收起 */
function rtOutboxPanel(s, { canEdit, canRemove = canEdit, running }) {
  rtScheduleFocus(s.platformSessionId);
  const id = s.platformSessionId, list = s.outbox || [], paused = s.outboxPaused, busy = !!ui.rt.outboxBusy;
  const editing = ui.rt.outboxEdit?.sid === id ? ui.rt.outboxEdit.messageId : "";
  const normalSession = { ...s, outbox: list.filter(m => !m.deployment) };
  const ownHold = paused?.editing && editing && ui.rt.outboxEdit?.held;
  if (list.some(m => m.steering)) rtSteerTick();
  const status = !normalSession.outbox.length ? _t("等待部署完成后自动发送") : paused
    ? (ownHold ? _t("修改期间暂停自动发送") : _t("已暂停：{reason}", { reason: paused.reason }))
    : list.some(m => m.scheduledFor) ? _t("预约消息到点后发送；当前轮运行中则等待结束") : running ? _t("本轮结束后按顺序逐条发出") : _t("即将发出第 1 条");
  const collapsed = !editing && rtOutboxCollapsed(id), listId = `rt-outbox-list-${id}`;
  return h("section", { class: `rt-outbox${list.some(m => m.deployment) ? " deploy-wait" : ""}${paused ? " paused" : ""}${collapsed ? " collapsed" : ""}`, "aria-label": _t("排队消息") },
    h("div", { class: "rt-outbox-head" },
      h("strong", {}, _t("排队消息 {length}", { length: list.length })),
      h("span", { class: `rt-outbox-status small${paused && !ownHold ? " warn" : " muted"}`, role: "status" }, status),
      paused && !ownHold && canEdit
        ? h("button", { type: "button", class: "btn small", disabled: busy, title: running ? _t("解除暂停：本轮结束后自动发出") : _t("现在发出第 1 条，之后每轮结束自动发下一条"), onclick: () => void rtOutboxAction(id, "resume", () => rtOutboxCall(id, "outbox-resume", {}), running ? _t("已恢复，本轮结束后自动发出") : _t("已继续发送")) }, running ? _t("恢复自动发送") : _t("继续发送"))
        : null,
      editing ? null : h("button", { type: "button", class: "btn small rt-outbox-fold", "aria-expanded": String(!collapsed), "aria-controls": listId, title: collapsed ? _t("展开排队列表") : _t("收起排队列表，只留这一行"), onclick: () => { rtOutboxSetCollapsed(id, !collapsed); rtRenderSoft(); } }, collapsed ? _t("展开") : _t("收起"))),
    collapsed ? null : h("ol", { class: "rt-outbox-list", id: listId }, list.map((m, i) => {
      if (m.deployment) return h("li", { class: "rt-outbox-item", "data-outbox-id": m.messageId },
        h("span", { class: "rt-outbox-no", "aria-hidden": "true" }, String(i + 1)),
        h("div", { class: "rt-outbox-body" },
          h("span", { class: "small muted", role: "status" }, _t("消息已排队，部署完成后自动发送")),
          m.prompt?.trim() ? h("div", { class: "rt-outbox-text" }, rtText(m.prompt, id)) : null,
          m.attachmentCount ? h("span", { class: "small muted" }, _t("图片 {attachmentCount} 张", { attachmentCount: m.attachmentCount })) : null,
          m.scheduledFor ? h("span", { class: "small muted" }, _t("预约于 {v1}", { v1: rtScheduleLabel(m.scheduledFor) })) : null));
      const isEditing = editing === m.messageId;
      // 插话：本轮运行中把这条送进本轮（当前工具执行完、下一次调用模型前）；Pi、Codex 支持
      const canSteer = canEdit && running && ["pi", "codex"].includes(s.runtimeKind) && !paused && !m.scheduledFor;
      if (m.steering) return h("li", { class: "rt-outbox-item steering", "data-outbox-id": m.messageId },
        h("span", { class: "rt-outbox-no", "aria-hidden": "true" }, String(i + 1)),
        h("div", { class: "rt-outbox-body" },
          m.prompt.trim() ? h("div", { class: "rt-outbox-text" }, rtText(m.prompt, id)) : null,
          m.attachments?.length ? rtAttachmentHistory(m.attachments, id) : null,
          h("span", { class: "muted small", role: "status", "data-steer-since": m.steering.at || "" }, rtSteerWaitText(m.steering))));
      return h("li", { class: `rt-outbox-item${m.scheduledFor ? " scheduled" : ""}${isEditing ? " editing" : ""}`, "data-outbox-id": m.messageId },
        h("span", { class: "rt-outbox-no", "aria-hidden": "true" }, m.scheduledFor ? rtClockIcon() : String(i + 1)),
        isEditing ? rtOutboxEditor(s, m) : h("div", { class: "rt-outbox-body" },
          m.scheduledFor ? h("span", { class: "rt-schedule-time small" }, _t("预约于 {v1}{v2}", { v1: rtScheduleLabel(m.scheduledFor), v2: Date.parse(m.scheduledFor) <= Date.now() ? _t(" · 已到点，等待发送") : "" })) : null,
          m.prompt.trim() ? h("div", { class: "rt-outbox-text" }, rtText(m.prompt, id)) : null,
          m.attachments?.length ? rtAttachmentHistory(m.attachments, id) : null,
          m.effort ? h("span", { class: "muted small" }, _t("推理强度 {effort}", { effort: m.effort })) : null,
          m.speed === "fast" ? h("span", { class: "muted small" }, rtSpeedContent(m.speed)) : null),
        isEditing || (!canEdit && !canRemove) ? null : h("div", { class: "rt-outbox-actions" },
          canEdit ? [
          !m.scheduledFor ? h("button", { type: "button", class: "btn small icon", disabled: busy || i === 0, "aria-label": _t("上移第 {v1} 条", { v1: i + 1 }), title: _t("上移"), onclick: () => rtOutboxMove(normalSession, i, -1) }, "↑") : null,
          !m.scheduledFor ? h("button", { type: "button", class: "btn small icon", disabled: busy || i === normalSession.outbox.length - 1, "aria-label": _t("下移第 {v1} 条", { v1: i + 1 }), title: _t("下移"), onclick: () => rtOutboxMove(normalSession, i, 1) }, "↓") : null,
          h("button", { type: "button", class: "btn small", disabled: busy, "aria-label": _t("修改第 {v1} 条", { v1: i + 1 }), onclick: () => rtOutboxEditStart(s, m) }, _t("修改")),
          ] : null,
          canRemove ? h("button", { type: "button", class: "btn small", disabled: busy, "aria-label": _t("撤销第 {v1} 条", { v1: i + 1 }), onclick: () => rtOutboxRemove(s, m) }, _t("撤销")) : null,
          canSteer ? h("button", { type: "button", class: "btn small", disabled: busy, "aria-label": _t("插话第 {v1} 条", { v1: i + 1 }), title: _t("不等本轮结束：当前工具执行完、下一次调用模型前送进本轮（沿用本轮的模型和推理强度）"), onclick: () => void rtOutboxAction(id, `steer:${m.messageId}`, () => rtOutboxCall(id, `outbox/${encodeURIComponent(m.messageId)}/steer`, {}), _t("已插话，当前工具执行完后送达")) }, _t("插话")) : null));
    })));
}

/**
 * 推荐胶囊挂在最后一条可回复的消息上：通常是助手回复；最后一条是部署结果通知时也挂它，
 * 让「归档会话 / 重新部署」直接出现在输入框上方。
 * 中断 / 失败 / 用户按请求停止的一轮可能没有任何助手回复（例如额度错误直接打断、点「停止本轮」）：
 * 这时挂在这一轮的结束记录上，让服务端补的「重试本轮」也能显示（与服务端 quickReplies 同口径）。
 */
const RT_RETRY_TURN = new Set(["interrupted", "failed", "unknown", "cancelled"]);
function rtLastAssistantKey() {
  // 人类回复已在发送中或已受理时，旧推荐立即收起，不等真实消息同步回来。
  if (ui.rt.trimmedTail || rtOutgoing()) return "";
  const list = ui.rt.events;
  let turnEnd = null;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e.partial || e.subagent) continue;
    if (e.kind === "turn-status") { if (!turnEnd) turnEnd = e; continue; }
    if (e.kind !== "message") continue;
    if (e.role === "user") {
      if (typeof rtPlatformMessage === "function" && rtPlatformMessage(e)) return e.key;
      return turnEnd && RT_RETRY_TURN.has(turnEnd.status) ? turnEnd.key : "";
    }
    // 空正文的助手消息（中断时可能只有错误）继续往前找，最终按这一轮的结束记录挂推荐
    if (e.role === "assistant" && String(e.text || "").trim()) return e.key;
  }
  return "";
}

/** 最后一条助手回复的 key，不管后面有没有新的人类消息：摘要卡据此在发出新消息后仍显示上一轮的推荐选项（只读，不可点）。 */
function rtTailAssistantKey() {
  if (ui.rt.trimmedTail) return "";
  const list = ui.rt.events;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e.kind === "message" && e.role === "assistant" && !e.partial && !e.subagent && String(e.text || "").trim()) return e.key;
  }
  return "";
}

/**
 * 推荐操作只跟「最后一条消息」绑定，一轮结束后不会变：把上次拿到的结果存在本机（按会话 + 消息 key），
 * 重新打开会话（含刷新 / 重启 PWA）时先直接显示，再在后台向服务端核对一次，不用等模型和部署状态。
 */
const RT_QUICK_CACHE_KEY = "pi-agent:quick-replies.v1";
const RT_QUICK_CACHE_LIMIT = 60;
function rtQuickCacheAll() {
  try {
    const saved = JSON.parse(localStorage.getItem(RT_QUICK_CACHE_KEY) || "null");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch { return {}; }
}
function rtQuickCacheRead(id, key) {
  const hit = rtQuickCacheAll()[id];
  if (!hit || hit.key !== key || !Array.isArray(hit.replies)) return null;
  const replies = hit.replies.filter((x) => x && x.label && x.text);
  return replies.length ? { replies, ...(hit.headline ? { headline: hit.headline } : {}), ...(hit.decision ? { decision: hit.decision } : {}), ...(hit.deployment ? { deployment: hit.deployment } : {}), ...(hit.deploymentSha ? { deploymentSha: hit.deploymentSha } : {}) } : null;
}
function rtQuickCacheWrite(id, key, entry) {
  try {
    const all = rtQuickCacheAll();
    if (entry && entry.state === "ready" && entry.replies.length) all[id] = { key, at: Date.now(), replies: entry.replies, ...(entry.headline ? { headline: entry.headline } : {}), ...(entry.decision ? { decision: entry.decision } : {}), ...(entry.deployment ? { deployment: entry.deployment } : {}), ...(entry.deploymentSha ? { deploymentSha: entry.deploymentSha } : {}) };
    else delete all[id];
    // 只保留最近用到的会话，避免这个本地记录无限增长。
    const items = Object.entries(all).sort((a, b) => Number(b[1]?.at || 0) - Number(a[1]?.at || 0));
    for (const [old] of items.slice(RT_QUICK_CACHE_LIMIT)) delete all[old];
    localStorage.setItem(RT_QUICK_CACHE_KEY, JSON.stringify(all));
  } catch { /* 存不了就只在本页生效 */ }
}

/**
 * 服务端在一轮结束时算好、存在会话记录上的最终推荐结果（随会话详情 / 实时同步一起到）。
 * 只认挂在当前最后一条消息上的那份；有它就不用再请求，也不用等本机缓存。
 */
function rtServerQuickReplies(id, key) {
  const s = ui.rt.view?.session;
  const q = s && s.platformSessionId === id ? s.quickReplies : null;
  if (!q || q.eventKey !== key || !Array.isArray(q.replies)) return null;
  const replies = q.replies.filter((x) => x && x.label && x.text);
  return replies.length ? { replies, ...(q.headline ? { headline: q.headline } : {}), ...(q.decision ? { decision: q.decision } : {}), ...(q.deployment ? { deployment: q.deployment } : {}), ...(q.deploymentSha ? { deploymentSha: q.deploymentSha } : {}) } : null;
}
function rtAdoptServerQuickReplies(id, key, srv) {
  const cur = ui.rt.quickReplies[id];
  const same = cur && cur.key === key && cur.server && JSON.stringify(cur.replies) === JSON.stringify(srv.replies) && (cur.headline || "") === (srv.headline || "") && (cur.decision || "") === (srv.decision || "") && cur.deployment === srv.deployment && cur.deploymentSha === srv.deploymentSha;
  if (same) return cur;
  const entry = { key, state: "ready", server: true, ...srv };
  ui.rt.quickReplies[id] = entry;
  rtQuickCacheWrite(id, key, entry);
  return entry;
}

/**
 * 每条助手回复向服务端核对一次；服务端按消息缓存（一轮结束时已预先生成）。
 * 本机有同一条消息的上次结果时先显示它（stale），后台核对后再替换；核对失败就保留。
 */
function rtLoadQuickReplies(id, key) {
  if (rtServerQuickReplies(id, key)) return;
  const cur = ui.rt.quickReplies[id];
  if (cur && cur.key === key && !cur.stale) return;
  if (cur && cur.key === key && cur.fetching) return;
  const cached = cur && cur.key === key ? cur : null;
  ui.rt.quickReplies[id] = cached ? { ...cached, fetching: true } : { key, state: "loading", replies: [], fetching: true };
  const gen = ui.rt.gen;
  api(`/api/runtime-sessions/${id}/quick-replies`, { method: "POST", body: "{}" }).then((r) => {
    if (ui.rt.quickReplies[id]?.key !== key) return;
    // 服务端看到的最后一条助手消息和本地不同（本地记录还没追上）：等本地更新后再按新 key 请求
    const replies = r.eventKey === key && Array.isArray(r.replies) ? r.replies.filter((x) => x && x.label && x.text) : [];
    // deployment=failed 是部署失败通知的可靠标记：自动重新部署必须同时看到它、首项 action 和「重新部署」文案。
    const next = { key, state: r.state === "ready" && r.eventKey === key ? "ready" : "none", replies, ...(r.headline ? { headline: r.headline } : {}), ...(r.decision ? { decision: r.decision } : {}), ...(r.deployment ? { deployment: r.deployment } : {}), ...(r.deploymentSha ? { deploymentSha: r.deploymentSha } : {}) };
    ui.rt.quickReplies[id] = next;
    // 服务端暂时不可用（模型没配置 / 生成失败）不覆盖上次的好结果；明确没有推荐才清掉
    if (r.state !== "unavailable" && r.eventKey === key) rtQuickCacheWrite(id, key, next);
  }).catch(() => {
    const now = ui.rt.quickReplies[id];
    if (now?.key !== key) return;
    // 核对失败：有本机缓存就继续显示（点击时仍会重新核对），不再反复请求
    ui.rt.quickReplies[id] = now.stale && now.state === "ready" ? { key, state: "ready", replies: now.replies, ...(now.headline ? { headline: now.headline } : {}), ...(now.decision ? { decision: now.decision } : {}), ...(now.deployment ? { deployment: now.deployment } : {}), ...(now.deploymentSha ? { deploymentSha: now.deploymentSha } : {}) } : { key, state: "error", replies: [] };
  }).finally(() => { if (rtReadCurrent(id, gen)) rtRenderSoft(); });
}

/** 与服务端 AUTO_REDEPLOY_LIMIT 一致：只限制自动触发，手动点击不受影响。 */
const RT_AUTO_REDEPLOY_LIMIT = 3;

/** 自动重新部署已达到服务端上限：首项仍显示，提示用户可手动点击。 */
function rtQuickRedeployLimitNote(id) {
  const s = ui.rt.view?.session;
  if (!s || s.platformSessionId !== id || Number(s.autoRedeployCount ?? 0) < RT_AUTO_REDEPLOY_LIMIT) return null;
  const key = rtLastAssistantKey();
  const cur = ui.rt.quickReplies[id];
  const first = cur?.replies?.[0];
  if (!key || !cur || cur.key !== key || cur.state !== "ready" || cur.deployment !== "failed" || ![ "重新部署", _t("重新部署") ].includes(first?.label) || first?.action !== "deploy") return null;
  return h("p", { class: "muted small rt-quick-redeploy-limit", role: "status" }, _t("自动重新部署已达 {RT_AUTO_REDEPLOY_LIMIT} 次上限，可手动点击「重新部署」。", { RT_AUTO_REDEPLOY_LIMIT }));
}

/** 快捷回复：原模型在最后一条回复里推荐的选择，点一下直接作为人类回复发出 */
function rtSyncQuickReplyVisibility(input, id) {
  const bar = input.closest(".rt-composer")?.querySelector(".rt-quick-replies");
  if (bar) bar.hidden = rtOutboxHasDraft(id);
}

/** 点击后还要等结果的快捷回复：在按钮文字前加转圈，别让「整体变灰」看起来像没点上。 */
function rtQuickBusyStart(id, key, text) { ui.rt.quickBusy = { id, key, text }; }
function rtQuickBusyEnd(id, key, text) {
  const b = ui.rt.quickBusy;
  if (b && b.id === id && b.key === key && b.text === text) ui.rt.quickBusy = null;
}
function rtQuickBusyMatches(id, key, text) {
  const b = ui.rt.quickBusy;
  return !!b && b.id === id && b.key === key && b.text === text;
}
function rtQuickBusyMark(busy) {
  return busy ? h("span", { class: "rt-quick-busy", "aria-hidden": "true" }) : null;
}

// 使用可替换的 onclick 属性；软重绘保留按钮时同步最新发送闭包。
/** 选项文字单独包一层：卡内选项竖排成整行时，文字占满左侧、右侧留给箭头。 */
function rtQuickLabel(text) {
  return h("span", { class: "rt-qr-label" }, text);
}

function rtQuickReplyButton(attrs, ...children) {
  const { onclick, ...rest } = attrs;
  const button = h("button", rest, ...children);
  button.onclick = onclick;
  return button;
}

/* ---------- 推荐选项详情：说明 + 将发送的消息（部署 / 归档写「点击后」） ----------
 * 手机：卡内选项右侧 ⓘ 弹底部抽屉；输入框上方胶囊长按弹同一个抽屉（点按仍直接发送）。
 * PC：卡内选项标题下多一行说明摘要；悬停约 0.3 秒弹顶层浮层（下方放不下翻到上方），点 ⓘ 固定，Esc / 点外面关闭。 */
const RT_QR_HOVER_MS = 300;
const RT_QR_HOLD_MS = 500;
function rtQuickDetailPc() {
  return typeof matchMedia === "function" && matchMedia("(min-width: 761px) and (hover: hover) and (pointer: fine)").matches;
}
const RT_QR_INFO_PATH = [["circle", { cx: "12", cy: "12", r: "9" }], ["path", { d: "M12 11v5M12 8v.01" }]];
function rtQuickInfoIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  for (const [tag, attrs] of RT_QR_INFO_PATH) {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}
/** 详情两段：说明（有才显示）+ 将发送的消息；直接执行类（after 非空）第二段写「点击后」 */
function rtQuickDetailSections(r, after) {
  const sec = (k, body) => h("div", { class: "rt-qr-sec" }, h("p", { class: "rt-qr-k" }, k), body);
  return [
    r.detail ? sec(_t("说明"), h("p", { class: "rt-qr-p" }, r.detail)) : null,
    after ? sec(_t("点击后"), h("p", { class: "rt-qr-p" }, after)) : sec(_t("将发送的消息"), h("blockquote", { class: "rt-qr-quote" }, r.text))
  ];
}
/** 直接执行类按钮（部署 / 归档）的说明原本写在 title 里：挪进详情的「点击后」；禁用时保留 title 说明原因 */
function rtQuickTakeTitle(btn, action) {
  const after = action ? (btn.getAttribute("title") || "") : "";
  if (!btn.disabled) btn.removeAttribute("title");
  return after;
}

let rtQrPop = null;
function rtQuickPopHide() {
  const p = rtQrPop;
  if (!p) return;
  rtQrPop = null;
  clearTimeout(p.timer);
  p.anchor?.querySelector?.(".rt-qr-info")?.setAttribute("aria-expanded", "false");
  p.anchor?.classList?.remove("is-pop");
  document.removeEventListener("pointerdown", p.outside, true);
  document.removeEventListener("keydown", p.esc, true);
  window.removeEventListener("scroll", p.scroll, true);
  window.removeEventListener("resize", p.scroll);
  try { p.el.hidePopover?.(); } catch { /* 已关闭 */ }
  p.el.remove();
}
/** 浮层贴着选项：优先放下方，下方放不下翻到上方；水平按锚点对齐并夹在视口内 */
function rtQuickPopPlace(el, anchor, align) {
  const r = anchor.getBoundingClientRect();
  const gap = 6, vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const w = el.offsetWidth, ht = el.offsetHeight;
  const below = r.bottom + gap + ht <= vh - gap || r.top - gap - ht < gap;
  const top = below ? Math.min(r.bottom + gap, vh - gap - ht) : r.top - gap - ht;
  const left = Math.max(gap, Math.min(align === "end" ? r.right - w : r.left, vw - gap - w));
  el.style.top = `${Math.max(gap, top)}px`;
  el.style.left = `${left}px`;
}
function rtQuickPopShow(anchor, r, after, { pinned = false, align = "end", hint = "" } = {}) {
  if (rtQrPop && rtQrPop.anchor === anchor) {
    if (pinned) rtQrPop.pinned = true;
    clearTimeout(rtQrPop.timer);
    return;
  }
  rtQuickPopHide();
  const el = h("div", { class: "rt-qr-pop", role: "tooltip", popover: "manual" }, ...rtQuickDetailSections(r, after), hint ? h("p", { class: "rt-qr-pop-hint" }, hint) : null);
  const p = { el, anchor, pinned, timer: 0 };
  p.outside = (ev) => { if (!el.contains(ev.target) && !anchor.contains(ev.target)) rtQuickPopHide(); };
  p.esc = (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); rtQuickPopHide(); } };
  // 消息区滚动或重绘后锚点位置变了：关掉，不留一个指向空处的浮层
  p.scroll = () => rtQuickPopHide();
  el.addEventListener("mouseenter", () => clearTimeout(p.timer));
  el.addEventListener("mouseleave", () => rtQuickPopLeave(anchor));
  document.body.append(el);
  try { el.showPopover?.(); } catch { /* 不支持 popover 时按 fixed 定位显示 */ }
  rtQuickPopPlace(el, anchor, align);
  rtQrPop = p;
  anchor.classList.add("is-pop");
  anchor.querySelector(".rt-qr-info")?.setAttribute("aria-expanded", "true");
  document.addEventListener("pointerdown", p.outside, true);
  document.addEventListener("keydown", p.esc, true);
  window.addEventListener("scroll", p.scroll, true);
  window.addEventListener("resize", p.scroll);
}
function rtQuickPopLeave(anchor) {
  const p = rtQrPop;
  if (!p || p.anchor !== anchor || p.pinned) return;
  clearTimeout(p.timer);
  p.timer = setTimeout(() => { if (rtQrPop === p && !p.pinned) rtQuickPopHide(); }, 160);
}
/** PC 悬停：停留 0.3 秒才弹，划过不打扰；点选项发送时立刻收起 */
function rtQuickHoverDetail(anchor, get, opts) {
  let timer = 0;
  anchor.addEventListener("mouseenter", () => {
    if (!rtQuickDetailPc()) return;
    clearTimeout(timer);
    timer = setTimeout(() => { const d = get(); if (d && anchor.isConnected) rtQuickPopShow(anchor, d.r, d.after, opts); }, RT_QR_HOVER_MS);
  });
  anchor.addEventListener("mouseleave", () => { clearTimeout(timer); rtQuickPopLeave(anchor); });
  anchor.addEventListener("click", (ev) => { if (!ev.target.closest?.(".rt-qr-info")) { clearTimeout(timer); if (rtQrPop?.anchor === anchor) rtQuickPopHide(); } });
}

/** 手机：底部抽屉（公共 .pi-sheet）。act 为空时只读，不带执行按钮 */
function rtQuickDetailSheet(r, after, { act = null, actLabel = "", disabled = false, primary = false } = {}) {
  rtQuickPopHide();
  const dialog = h("dialog", { class: "pi-sheet rt-qr-sheet", "aria-label": _t("{label} 的详细说明", { label: r.label }), closedby: "any", onclose: () => dialog.remove() },
    h("div", { class: "pi-sheet-handle", "aria-hidden": "true" }),
    h("div", { class: "pi-sheet-head" },
      h("strong", {}, r.label, primary ? h("span", { class: "badge rt-tc-recommend accent" }, _t("推荐")) : null),
      h("button", { type: "button", class: "btn small", onclick: () => dialog.close() }, _t("关闭"))),
    h("div", { class: "pi-sheet-body" }, ...rtQuickDetailSections(r, after)),
    act ? h("div", { class: "pi-sheet-foot" },
      h("button", { type: "button", class: "btn primary", disabled, onclick: () => { dialog.close(); act(); } }, actLabel)) : null);
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

/** 打开某个选项的详情：PC 固定浮层，手机底部抽屉 */
function rtQuickOpenDetail(anchor, d, { pinnedHint, readOnly = false } = {}) {
  if (rtQuickDetailPc()) {
    if (rtQrPop?.anchor === anchor && rtQrPop.pinned) { rtQuickPopHide(); return; }
    rtQuickPopShow(anchor, d.r, d.after, { pinned: true, align: "end", hint: pinnedHint });
    return;
  }
  const btn = d.button;
  rtQuickDetailSheet(d.r, d.after, readOnly || !btn ? { primary: !!d.primary } : {
    act: () => btn.click(), actLabel: d.r.action === "archive" ? _t("归档会话") : d.r.action === "deploy" && d.after ? (btn.querySelector(".rt-qr-label")?.textContent || _t("部署")) : _t("发送这个选项"),
    disabled: btn.disabled, primary: !!d.primary
  });
}

const RT_QR_CARD_HINT = _t("点选项直接发送 · 点 ⓘ 固定浮层 · Esc 关闭");
/** 卡内选项：整行（发送）+ 右侧 ⓘ（详情）两段；PC 标题下多一行说明摘要 */
function rtQuickCardItem(node, r, { primary = false } = {}) {
  const after = rtQuickTakeTitle(node, r.action);
  const label = node.querySelector(".rt-qr-label");
  if (label) {
    const text = h("span", { class: "rt-qr-text" });
    label.before(text);
    text.append(label, ...(r.detail ? [h("span", { class: "rt-qr-desc" }, r.detail)] : []));
  }
  const item = h("div", { class: `rt-qr-item${primary ? " is-primary" : ""}` }, node);
  const d = { r, after, button: node, primary };
  item.rtQr = d;
  item.append(h("button", {
    type: "button", class: "rt-qr-info", "aria-label": _t("查看「{label}」的详细说明", { label: r.label }), "aria-haspopup": "dialog", "aria-expanded": "false",
    onclick: () => rtQuickOpenDetail(item, item.rtQr, { pinnedHint: RT_QR_CARD_HINT }),
    onfocus: (ev) => { if (rtQuickDetailPc() && ev.currentTarget.matches(":focus-visible")) rtQuickPopShow(item, item.rtQr.r, item.rtQr.after, { hint: RT_QR_CARD_HINT }); },
    onblur: () => rtQuickPopLeave(item)
  }, rtQuickInfoIcon()));
  rtQuickHoverDetail(item, () => item.rtQr, { hint: RT_QR_CARD_HINT });
  return item;
}

/** 输入框上方胶囊：PC 悬停出浮层；手机长按出抽屉，长按后松手那次点击不发送 */
function rtQuickChipDetail(node, r) {
  const after = rtQuickTakeTitle(node, r.action);
  node.rtQr = { r, after, button: node };
  rtQuickHoverDetail(node, () => node.rtQr, { align: "start", hint: _t("点胶囊直接发送 · 移开鼠标或 Esc 关闭") });
  let hold = 0, start = null;
  const cancel = () => { clearTimeout(hold); hold = 0; start = null; };
  node.addEventListener("pointerdown", (ev) => {
    // 有的浏览器长按后不补发 click：上一次长按的标记在下一次按下时清掉
    node.rtQrHeld = false;
    if (ev.pointerType === "mouse") return;
    start = { x: ev.clientX, y: ev.clientY };
    hold = setTimeout(() => {
      hold = 0;
      node.rtQrHeld = true;
      navigator.vibrate?.(10);
      rtQuickDetailSheet(node.rtQr.r, node.rtQr.after, { act: () => { node.rtQrHeld = false; node.click(); }, actLabel: r.action === "archive" ? _t("归档会话") : r.action === "deploy" && node.rtQr.after ? (node.querySelector(".rt-qr-label")?.textContent || _t("部署")) : _t("发送这个选项"), disabled: node.disabled });
    }, RT_QR_HOLD_MS);
  });
  node.addEventListener("pointermove", (ev) => { if (start && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 10) cancel(); });
  node.addEventListener("pointerup", cancel);
  node.addEventListener("pointercancel", cancel);
  node.addEventListener("contextmenu", (ev) => { if (node.rtQrHeld || hold) ev.preventDefault(); });
  // 同一元素上捕获阶段的监听先于 onclick 执行：吞掉长按后松手的那次点击
  node.addEventListener("click", (ev) => {
    if (!node.rtQrHeld) return;
    node.rtQrHeld = false;
    ev.preventDefault(); ev.stopImmediatePropagation();
  }, true);
  return node;
}

/** 已过去轮次的只读选项：只能看详情，不带发送 */
function rtQuickMutedOption(r, idx) {
  const opt = h("span", { class: "rt-tc-opt", role: "listitem" }, rtQuickLabel(r.label));
  const d = { r, after: "", primary: idx === 0 };
  opt.append(h("button", {
    type: "button", class: "rt-qr-info is-inline", "aria-label": _t("查看「{label}」的详细说明", { label: r.label }), "aria-haspopup": "dialog", "aria-expanded": "false",
    onclick: () => rtQuickOpenDetail(opt, d, { pinnedHint: _t("上一轮的选项，已不能直接点选"), readOnly: true })
  }, rtQuickInfoIcon()));
  return opt;
}

/**
 * 问答阶段的「开始改」（v4.37，2026-12-16 放宽）：前提是助手上一条在问要不要开始改——推荐里有「开始改」，或回复末尾自己问了。
 * 满足前提时：点了「开始改」类推荐、一句简短同意（好的 / 改吧…），或带着明确开工意思且没有推迟 / 否定、不是提问的话
 * （可以夹带方案选择和别的要求，整句原样带进能改文件的会话）都算同意。
 * 与 packages/runtime-sessions/src/quick-replies.ts 的 isUpgradeConsent 同口径，正则逐字相同。
 */
const RT_UPGRADE_YES = /^(?:好的?|行|可以|ok(?:ay)?|yes|嗯+|对|确认|同意|没问题)*(?:开始改?|开始做|开始吧|改吧?|动手吧?|开干|干吧|做吧|就这么办|按这个(?:来|改|做)|就这样)?(?:吧|呀|啊|哈)?$/i;
const RT_UPGRADE_GO = /开始(?:改|做|弄|写|修|实现|动手|干|吧)|改吧|动手|开干|干吧|做吧|就这么(?:办|改|做)|(?:直接|那就|可以|去|就)改|按(?:这个|这|你说的|你的|刚才|方案|上面|前面|之前|建议)[^，,。；;！!？?\n]{0,24}?(?:改|做|来|实现)|继续[^，,。；;！!？?\n]{0,24}?(?:改|做)|\bgo ahead\b|\bdo it\b|\bstart (?:it|now|coding|implementing)\b/i;
const RT_UPGRADE_HOLD = /先别|先不|别急|不急|等等|等一下|等会|稍等|再看看|再想想|再说|暂时不|暂不|稍后|回头再|晚点|(?:改|做|动手|开始)(?:之前|以前)|(?:不|别|不要|不用|没|甭)(?:开始|急着|着急)?(?:改|做|动手)|\b(?:don'?t|not yet|wait|hold on)\b/i;
const RT_UPGRADE_QUESTION = /[？?]|[吗么嘛呢](?:[\s。.!！~～]*$)/;
const RT_ASK_TO_START = /(?:开始|动手|开工|着手|直接)(?:改|做|实现|修|写|修改|动手)?[^？?\n。]{0,10}[吗么嘛][？?]?|要不要(?:我)?(?:现在)?(?:开始|动手|直接)?(?:改|做|实现|修)|要我(?:现在|直接)?(?:改|做|修|实现|动手)[^？?\n。]{0,10}[吗么嘛]|shall I (?:start|go ahead|proceed)|want me to (?:start|go ahead|proceed|implement)/i;
function rtUpgradeConsent(text, replies, assistantText) {
  const msg = String(text || "").trim();
  const ups = (replies || []).filter(r => r.action === "upgrade");
  const tail = Array.from(String(assistantText || "").trim()).slice(-160).join("");
  if (!msg || (!ups.length && !(tail && RT_ASK_TO_START.test(tail)))) return false;
  if (ups.some(up => msg === up.text || msg === up.label)) return true;
  const t = msg.replace(/[\s，,。.!！~～、]/g, "");
  if (t && Array.from(t).length <= 12 && RT_UPGRADE_YES.test(t)) return true;
  return RT_UPGRADE_GO.test(msg) && !RT_UPGRADE_HOLD.test(msg) && !RT_UPGRADE_QUESTION.test(msg);
}
function rtUpgradeIntent(id, s, text) {
  if (s?.mode !== "chat" || !text) return false;
  const key = rtLastAssistantKey();
  if (!key) return false;
  const cur = rtResolveQuickReplies(id, key, { fetch: false });
  const replies = cur && cur.key === key && cur.state === "ready" ? cur.replies : null;
  let assistantText = "";
  for (let i = ui.rt.events.length - 1; i >= 0; i--) {
    const e = ui.rt.events[i];
    if (e.kind !== "message" || e.partial || e.subagent) continue;
    if (e.role === "assistant" && String(e.text || "").trim()) { assistantText = e.text; break; }
    if (e.role === "user") break;
  }
  return rtUpgradeConsent(text, replies, assistantText);
}
function rtResolveQuickReplies(id, key, { fetch = true } = {}) {
  if (!id || !key) return null;
  let cur = ui.rt.quickReplies[id];
  // 服务端已经算好并随会话详情到达：直接用，不请求、不等本机缓存
  const srv = rtServerQuickReplies(id, key);
  if (srv) cur = rtAdoptServerQuickReplies(id, key, srv);
  else if (!cur || cur.key !== key) {
    // 本机有这条消息上次的结果：先显示，后台核对
    const cached = rtQuickCacheRead(id, key);
    cur = ui.rt.quickReplies[id] = cached ? { key, state: "ready", stale: true, ...cached } : undefined;
    if (fetch) queueMicrotask(() => rtLoadQuickReplies(id, key));
    if (!cur) return null;
  } else if (fetch && cur.stale && !cur.fetching) queueMicrotask(() => rtLoadQuickReplies(id, key));
  return cur;
}

/** 平台可能在最前面补操作。只从最终展示的选项取来源，不借用当前对话的模型。 */
function rtQuickSourceIcon(replies) {
  const model = replies.find(r => typeof r.sourceModel === "string" && r.sourceModel.trim())?.sourceModel.trim();
  if (!model) return null;
  const family = rtFamily(model);
  if (!family) return null;
  const short = rtModelShort(model);
  const [brand, ...rest] = short.split("-");
  const name = brand.toLowerCase() === family.id
    ? [family.label, ...rest.map(word => word.charAt(0).toUpperCase() + word.slice(1))].join(" ")
    : short;
  const title = _t("由 {model} 推荐", { model: name });
  return h("img", { class: `rt-quick-source is-${family.id}`, src: rtLogoSrc(family.id), alt: title, title, draggable: "false" });
}

/** 构造一组快捷回复按钮；供输入框上方条与回合收束卡片「要你决定」区共用，绝不重复渲染。 */
function rtRenderQuickReplyGroup(id, key, revision, cur, send, disabled, { inCard = false } = {}) {
  const qd = rtQuickDeployState(id);
  // 这里只补读排队状态。重新登记由服务端负责，渲染和刷新不能发起部署。
  if (qd?.d.unknown && cur.deployment === "failed" && cur.replies[0]?.action === "deploy" && ui.rt.access?.control) {
    queueMicrotask(() => { if (rtId() === id) void rtLoadDeploy(id); });
  }
  return h("div", {
    class: inCard ? "rt-quick-replies rt-tc-btns" : "rt-quick-replies",
    "data-session": id, "data-event": key, "data-revision": revision,
    hidden: !inCard && rtOutboxHasDraft(id),
    role: "group", "aria-label": _t("快捷回复（点击直接发送）")
  }, inCard ? null : rtQuickSourceIcon(cur.replies), ...cur.replies.map((r, idx) => {
    const busy = rtQuickBusyMatches(id, key, r.text);
    const node = r.action === "deploy" ? rtQuickDeployChip(id, key, revision, r, send, disabled, qd, busy)
      : r.action === "archive" ? rtQuickArchiveChip(id, key, revision, r, disabled, busy)
      : rtQuickReplyButton({
        type: "button", class: r.phaseId ? "chip rt-quick-reply rt-qr-phase" : "chip rt-quick-reply", disabled, "aria-label": _t("发送：{text}", { text: r.text }), "aria-busy": busy ? "true" : null,
        // 发送时立即收起；失败后恢复，可再点或改为手动输入
        onclick: () => void rtQuickReplyClick(id, key, revision, r.text, send)
      }, rtQuickBusyMark(busy), rtQuickLabel(r.label));
    if (!inCard) {
      if (RT_LIST_QUICK_ACTIONS.has(r.action)) {
        node.dataset.rtQuickAction = r.action;
        node.querySelector(".rt-quick-deploy-mark")?.remove();
        if (!node.querySelector(".rt-quick-busy")) node.prepend(rtRecommendationIcon());
      }
      return rtQuickChipDetail(node, r);
    }
    if (idx === 0) node.classList.add("is-primary");
    return rtQuickCardItem(node, r, { primary: idx === 0 });
  }));
}

/** 当前会话是否允许展示可点击的快捷回复（与 rtComposer 保持完全一致口径）。 */
function rtQuickReplyCanShow(v = ui.rt.view) {
  const s = v?.session;
  const a = ui.rt.access;
  if (!s || !a || !a.control || s.sourceMode !== "platform-managed") return false;
  if (s.roomRef || s.comparisonRef || s.projectRef || s.archived || s.conflict || (s.worktree && s.worktree.removedAt) || !s.nativeSessionId) return false;
  const running = ["creating", "running", "waiting-input", "stopping"].includes(s.status) || (s.turns || []).some((t) => t.status === "queued");
  if (running || rtRecoveryState()) return false;
  return true;
}

/** 回合收束卡片内嵌的快捷回复按钮组：只在最新一轮且有权限执行时显示。 */
function rtTurnCardQuickReplies(id, key) {
  if (typeof rtLatestDeployEvent === "function" && rtLatestDeployEvent()) return null;
  const v = ui.rt.view;
  if (!v || v.session?.platformSessionId !== id) return null;
  // 已经发出新消息 / 正在运行：选项不再可点，但留在卡里当参考（只读已有结果，不再请求）
  if (rtLastAssistantKey() !== key || !rtQuickReplyCanShow(v)) {
    if (rtTailAssistantKey() !== key) return null;
    const old = rtResolveQuickReplies(id, key, { fetch: false });
    if (!old || old.state !== "ready" || !old.replies.length) return null;
    const group = h("div", { class: "rt-tc-btns is-muted", role: "list", "aria-label": _t("上一轮推荐的选项（已不能直接点选）") },
      ...old.replies.map((r, i) => rtQuickMutedOption(r, i)));
    return { group, source: rtQuickSourceIcon(old.replies) };
  }
  const cur = rtResolveQuickReplies(id, key, { fetch: true });
  if (!cur || cur.state !== "ready" || !cur.replies.length) return null;
  const send = (text) => rtComposer(ui.rt.view, text, { quickReply: true });
  const group = rtRenderQuickReplyGroup(id, key, v.session.bindingRevision, cur, send, !!ui.rt.busy || !!rtImageDraft(id).pending, { inCard: true });
  return { group, source: rtQuickSourceIcon(cur.replies) };
}

/** 结果到达时旧的推荐缓存可能还在，首项只根据本次结果生成，不复用上轮的部署按钮。 */
function rtDeployNext(e, deployment, id) {
  if (rtLatestDeployEvent()?.key !== e.key || !rtQuickReplyCanShow() || ui.rt.view.session.platformSessionId !== id) return null;
  const key = rtLastAssistantKey();
  if (!key || !deployment.tone || deployment.title === _t("自动重试")) return null;
  const ok = deployment.tone === "ok";
  const srv = rtResolveQuickReplies(id, key, { fetch: !ok });
  const current = !srv?.stale && srv?.deployment === (ok ? "success" : "failed") ? srv : null;
  const plan = ui.rt.view.session.phasePlan;
  const nextPhase = ok ? rtPhaseNext(plan) : null;
  const waiting = ok && !nextPhase && rtPhaseRemaining(plan).find(p => p.status === "waiting_confirmation" || p.status === "waiting_external");
  const archiveOrRedeploy = ok ? { label: _t("归档会话"), text: "归档这个会话。" /* i18n-ok: 发出的消息与服务端快捷回复同一原文 */, action: "archive" }
    : { label: _t("重新部署"), text: "请重新部署这个会话的改动。" /* i18n-ok: 发出的消息与服务端快捷回复同一原文 */, action: "deploy" };
  const lead = nextPhase
    ? [{ label: _t("继续下一阶段：{title}", { title: nextPhase.title }), text: rtPhaseContinuePrompt(nextPhase), phaseId: nextPhase.id }, archiveOrRedeploy]
    : [archiveOrRedeploy];
  const more = current?.replies.filter(r => !r.action && !lead.some(l => l.label === r.label || (l.phaseId && l.phaseId === r.phaseId)) && r.label !== "继续处理") || [];
  const replies = waiting
    ? [current?.replies.find(r => r.phaseId === waiting.id) || { label: RT_PHASE_STATUS_LABEL[waiting.status], text: _t("请核对「{title}」的等待条件，先不要继续执行。", { title: waiting.title }) }, archiveOrRedeploy]
    : [...lead, { label: _t("继续处理"), text: ok ? _t("请核对本次部署后的待办，继续已确认的后续任务，汇报结果。") : _t("请检查这次部署失败的原因和下一步。") }, ...more].slice(0, 3);
  const send = text => rtComposer(ui.rt.view, text, { quickReply: true });
  return h("div", { class: "rt-tc-ask is-next" }, h("div", { class: "rt-tc-ask-k" }, rtQuickSourceIcon(replies), _t("下一步")),
    rtRenderQuickReplyGroup(id, key, ui.rt.view.session.bindingRevision, { ...current, state: "ready", replies }, send,
      !!ui.rt.busy || !!rtImageDraft(id).pending, { inCard: true }));
}

function rtQuickReplyBar(id, revision, send, disabled) {
  if (rtRecoveryState()) return null;
  const key = rtLastAssistantKey();
  if (!key) return null;
  const cur = rtResolveQuickReplies(id, key, { fetch: true });
  if (!cur || cur.state !== "ready" || !cur.replies.length) return null;
  // 最新一轮已经由「回合收束卡片」承接快捷回复时，输入区上方不再重复显示。
  if (typeof rtTurnCardOwnsQuickReplies === "function" && rtTurnCardOwnsQuickReplies(id, key, ui.rt.events)) return null;
  return rtRenderQuickReplyGroup(id, key, revision, cur, send, disabled);
}

/** 这个会话能从页面部署（有「空闲时部署」按钮或被主工作区阻塞）时返回部署状态；不能或还没读到时返回 null */
function rtQuickDeployState(id) {
  const st = ui.rt.deploy && ui.rt.deploy.id === id ? ui.rt.deploy : null;
  const d = st && st.info;
  if (d) return d.eligible || d.blockedCode ? { st, d, mine: rtDeployMine(d, id) } : null;
  // 还没读到过这个会话的部署状态（第一次打开）：先按能部署显示，免得样式过一会儿才变；点击时会重新读取，不能部署就照常发送文字
  return id in ui.rt.deployCache ? null : { st: { busy: false }, d: { eligible: true, unknown: true }, mine: null };
}

/**
 * 快捷回复里「同意部署」的那条关联会话的部署按钮：点击直接登记空闲时部署（不再确认），不把文字发给助手。
 * 会话不能从页面部署时退回普通快捷回复，把 text 发给助手。
 */
function rtQuickDeployChip(id, key, revision, r, send, disabled, qd, busy = false) {
  if (!qd) return rtQuickReplyButton({ type: "button", class: "chip rt-quick-reply", disabled, title: r.text, "aria-label": _t("发送：{text}", { text: r.text }), "aria-busy": busy ? "true" : null,
    onclick: () => void rtQuickReplyDeploy(id, key, revision, r.text, send) }, rtQuickBusyMark(busy), rtQuickLabel(r.label));
  const { st, d, mine } = qd;
  const wt = d.mode === "worktree";
  const what = d.unknown ? _t("部署") : wt ? _t("提交并在空闲时部署") : _t("空闲时部署");
  const title = d.unknown ? _t("点击直接部署（等同点会话头部的部署按钮并确认），结果会发回这个会话") : mine ? _t("已登记{v1}空闲时部署 {v2}（{subject}），结果会发回这个会话", { v1: mine.startedAt ? _t("并开始") : "", v2: rtSha(mine.sha), subject: mine.subject })
    : !d.eligible ? _t("暂不能部署：{reason}", { reason: d.reason })
    : _t("点击直接{what}（等同点会话头部的「{v2}」并确认），结果会发回这个会话", { what, v2: what });
  return rtQuickReplyButton({
    type: "button", class: "chip rt-quick-reply rt-quick-deploy", disabled: disabled || rtPreparing.has(id) || !!d.preparation || !!st.busy || !!mine || !d.eligible, title,
    "aria-label": `${what}：${r.label}`, "aria-busy": busy && !mine ? "true" : null,
    onclick: () => void rtQuickReplyDeploy(id, key, revision, r.text, send)
  }, rtQuickBusyMark(busy && !mine), h("span", { class: "rt-quick-deploy-mark", "aria-hidden": "true" }, "⇪"), rtQuickLabel(mine ? rtDeployWord(!!mine.startedAt) : r.label));
}

async function rtQuickReplyDeploy(id, key, revision, text, send) {
  if (ui.rt.busy) return;
  const gen = ui.rt.gen;
  // 点击当时的会话对象：读部署状态期间用户可能已切走，之后仍按它提交
  const s = ui.rt.view && ui.rt.view.session && ui.rt.view.session.platformSessionId === id ? ui.rt.view.session : null;
  let d = null;
  ui.rt.busy = "deploy"; rtQuickBusyStart(id, key, text); rtRenderSoft();
  try { d = await api(`/api/runtime-sessions/${id}/deploy`); } catch { /* 读不到部署状态：按普通快捷回复发送 */ }
  finally { if (ui.rt.busy === "deploy") ui.rt.busy = ""; }
  // 点了之后如果很快切到别的会话：提交照常继续（按点击时的会话登记），不能因为页面已不在这个会话就丢掉
  const here = rtReadCurrent(id, gen);
  if (d?.preparation) {
    rtQuickBusyEnd(id, key, text);
    rtResumePreparation(id, d);
    if (here) rtRenderSoft();
    return;
  }
  if (!s || !d || (!d.eligible && !d.blockedCode)) {
    rtQuickBusyEnd(id, key, text);
    if (!here) { announce(_t("没能提交部署：这个会话现在不能从页面部署，回到会话再试")); return; }
    rtRenderSoft(); return rtQuickReplyClick(id, key, revision, text, send);
  }
  // 交给 rtDeployAsk 提交登记；它自己会置部署忙状态，快捷回复继续转圈到登记完成。
  const state = here && ui.rt.deploy && ui.rt.deploy.id === id ? ui.rt.deploy : { id, info: d };
  if (here && (!ui.rt.deploy || ui.rt.deploy.id !== id)) ui.rt.deploy = state;
  try { return await rtDeployAsk(s, { direct: true, info: d, state }); }
  finally {
    rtQuickBusyEnd(id, key, text);
    if (rtReadCurrent(id, gen)) rtRenderSoft();
  }
}

/** 部署成功后的「归档会话」：与头部归档按钮同一套接口，点击直接归档，不再发送聊天消息。 */
function rtQuickArchiveChip(id, key, revision, r, disabled, busy = false) {
  const s = ui.rt.view && ui.rt.view.session;
  return rtQuickReplyButton({
    type: "button", class: "chip rt-quick-reply rt-quick-archive", disabled: disabled || !s,
    title: s && s.worktree ? _t("点击直接归档这个会话并删除 worktree，未提交、未合并改动将丢弃；可在列表里恢复会话") : _t("点击直接归档这个会话；可在列表里恢复"),
    "aria-label": _t("归档会话：{label}", { label: r.label }), "aria-busy": busy ? "true" : null,
    onclick: () => void rtQuickReplyArchive(id, key, revision, r.text)
  }, rtQuickBusyMark(busy), rtQuickLabel(r.label));
}

async function rtQuickReplyArchive(id, key, revision, text) {
  if (ui.rt.busy) return;
  const gen = ui.rt.gen;
  rtQuickBusyStart(id, key, text);
  rtRenderSoft();
  try {
    if (ui.rt.statusConfirmed === false) {
      ui.rt.busy = "archive"; rtRenderSoft();
      try { await rtLoadView(id, gen); }
      finally { if (rtReadCurrent(id, gen) && ui.rt.busy === "archive") ui.rt.busy = ""; }
      if (!rtReadCurrent(id, gen)) return;
    }
    const s = ui.rt.view && ui.rt.view.session;
    const idle = !!s && !["creating", "running", "waiting-input", "stopping"].includes(s.status) && !(s.turns || []).some((t) => t.status === "queued");
    // 与普通快捷回复同口径：只有明确核对失败（false）才拦；首次渲染还没核对过时照常执行。
    if (ui.rt.statusConfirmed === false || !idle || s.conflict || s.archived || s.bindingRevision !== revision || rtLastAssistantKey() !== key) {
      rtRenderSoft();
      announce(ui.rt.statusConfirmed === false ? _t("会话状态核对失败，快捷回复未归档") : _t("会话已有更新，快捷回复未归档"));
      return;
    }
    await rtRequestArchive({ id, title: s.title, archived: false, runtimeKind: s.runtimeKind }, true);
    // rtArchive 自己会显示失败原因；失败时留在会话里，推荐胶囊还在，可以重试。
    // 归档成功后 rtArchive 已经按端离开了这个会话（手机回列表 / PC 打开列表最新一条）
  } finally {
    rtQuickBusyEnd(id, key, text);
    if (rtReadCurrent(id, gen)) rtRenderSoft();
  }
}

/**
 * 重新进入会话时先显示缓存画面，状态核对完成前写操作都禁用；快捷回复不跟着变灰：
 * 点击时若尚未核对，就先核对，最后一条助手消息与会话版本都没变才发送（服务端仍按 expectedRevision 把关）。
 */
async function rtQuickReplyClick(id, key, revision, text, send) {
  if (ui.rt.statusConfirmed !== false) return send(text);
  if (ui.rt.busy) return;
  const gen = ui.rt.gen;
  // 重新进入会话后还没核对状态：等待核对期间也要看得出这条已经点上了。
  ui.rt.busy = "send"; rtQuickBusyStart(id, key, text); rtRenderSoft();
  try { await rtLoadView(id, gen); }
  finally { if (rtReadCurrent(id, gen) && ui.rt.busy === "send") ui.rt.busy = ""; }
  if (!rtReadCurrent(id, gen)) { rtQuickBusyEnd(id, key, text); return; }
  const s = ui.rt.view?.session;
  const idle = !!s && !["creating", "running", "waiting-input", "stopping"].includes(s.status) && !(s.turns || []).some((t) => t.status === "queued");
  if (ui.rt.statusConfirmed !== true || !idle || s.conflict || s.archived || s.bindingRevision !== revision || rtLastAssistantKey() !== key) {
    rtQuickBusyEnd(id, key, text);
    rtRenderSoft();
    announce(ui.rt.statusConfirmed === true ? _t("会话已有更新，快捷回复未发送") : _t("会话状态核对失败，快捷回复未发送"));
    return;
  }
  rtQuickBusyEnd(id, key, text);
  return send(text);
}

function rtSide() {
  const v = ui.rt.view;
  if (!v) return h("aside", { class: "rt-side", id: "rt-session-info", hidden: !rtInfoOverlay.matches && ui.rt.sideCollapsed });
  return h("aside", { class: "rt-side", id: "rt-session-info", hidden: !rtInfoOverlay.matches && ui.rt.sideCollapsed, "aria-label": _t("会话信息"), onkeydown: rtInfoKeydown },
    h("div", { class: "rt-info-head" }, h("strong", {}, _t("会话详情")), h("button", { type: "button", class: "btn small rt-info-close", "aria-label": _t("关闭会话详情"), onclick: () => rtSetInfoOpen(false) }, _t("关闭"))), rtInfo(v));
}

/** 会话 / 平台 ID 只展示头尾各 3 位：完整值靠 title 与复制按钮，避免撑破一行 */
function rtShortId(id) {
  const text = String(id ?? "");
  return text.length > 8 ? `${text.slice(0, 3)}…${text.slice(-3)}` : text;
}

/** 一行 ID：中间截断 + 紧凑复制按钮，最多占一行 */
function rtIdRow(id, label) {
  const text = String(id ?? "");
  return h("span", { class: "rt-id" },
    h("span", { class: "rt-id-text mono small", title: text }, rtShortId(text)),
    rtCopyButton(text, _t("复制"), { class: "rt-id-copy", title: _t("复制{label}", { label }), ariaLabel: _t("复制{label}", { label }), announce: _t("已复制{label}", { label }) }));
}

/** 一行路径：前段省略、末段目录尽量完整（中间省略），整段放 title，旁边紧凑复制按钮 */
function rtPathRow(path, label) {
  const text = String(path ?? "");
  const cut = text.replace(/\/+$/, "").lastIndexOf("/");
  const head = cut > 0 ? text.slice(0, cut + 1) : "";
  const tail = cut > 0 ? text.slice(cut + 1) : text;
  return h("span", { class: "rt-id rt-path" },
    h("span", { class: "rt-path-text mono small", title: text },
      head ? h("span", { class: "rt-path-head" }, head) : null,
      h("span", { class: "rt-path-tail" }, tail)),
    rtCopyButton(text, _t("复制"), { class: "rt-id-copy", title: _t("复制{label}", { label }), ariaLabel: _t("复制{label}", { label }), announce: _t("已复制{label}", { label }) }));
}

/** 时间 + 来源：时间整体不断行，来源作为次要说明可整体换到下一行 */
function rtTimeWithSource(iso, source) {
  return [h("span", { class: "rt-kv-nowrap" }, rtTime(iso)), source ? h("span", { class: "rt-kv-nowrap muted small" }, `（${source}）`) : null];
}

/** 会话提示里的关联记录：展示那次发起对话引用的记录并可跳转查看；待办可就地标记完成，笔记没有完成状态。 */
function rtLinkedNoteNotice(item) {
  const note = item.note;
  const busy = !!ui.rt.linkedNoteBusy;
  const isNote = note?.kind === "note";
  const done = !isNote && !!note?.done;
  const stamp = (iso) => typeof noteStamp === "function" ? noteStamp(iso) : iso;
  return h("div", { class: "rt-notice-item rt-linked-note", role: "status", "data-note-id": item.noteId },
    h("strong", {}, isNote ? _t("笔记") : _t("待办")),
    item.loading ? h("p", { class: "muted small", role: "status" }, _t("正在读取待办记录…"))
      : !note ? h("p", { class: "muted small", role: "status" }, _t("关联的待办记录已被删除。"))
        : h("div", { class: `rt-linked-note-body${done ? " done" : ""}` },
            h("div", { class: "rt-linked-note-main" },
              note.text ? h("p", { class: "rt-linked-note-text" }, note.text) : null,
              note.schedule && typeof noteScheduleLabel === "function" ? h("p", { class: "muted small" }, _t("日程：{v1}", { v1: noteScheduleLabel(note.schedule) })) : null,
              typeof noteImageStrip === "function" ? noteImageStrip(note.images || []) : null,
              typeof noteDocumentStrip === "function" ? noteDocumentStrip(note.documents || []) : null,
              h("p", { class: "muted small" }, _t("记于 {v1}", { v1: stamp(note.createdAt) }), done && note.doneAt ? _t(" · 已完成 {v1}", { v1: stamp(note.doneAt) }) : ""))),
    ui.rt.linkedNoteError ? h("p", { class: "field-error", role: "alert" }, ui.rt.linkedNoteError) : null,
    h("div", { class: "rt-notice-actions" },
      note && !isNote ? h("button", { type: "button", class: "btn small", disabled: busy, onclick: () => void rtToggleLinkedNote(note) }, done ? _t("取消完成") : _t("标记完成")) : null,
      h("button", { type: "button", class: "btn small", onclick: () => rtViewLinkedNote(item.noteId) }, _t("查看"))));
}

function rtLinkedRecommendationNotice(item) {
  const ref = item.ref;
  return h('div', { class: 'rt-notice-item' }, h('strong', {}, _t("推荐任务 · {title} · {length} 条待办", { title: ref.title, length: ref.sources.length })),
    h('p', { class: 'muted small' }, _t("启动时修订 {revision}", { revision: ref.revision })),
    h('details', { open: !!ui.rt.recommendationNoticeOpen, ontoggle: e => { ui.rt.recommendationNoticeOpen = e.target.open; } }, h('summary', {}, _t('启动时需求与来源')),
      h('p', { class: 'note-text' }, ref.requirement),
      item.loading ? h('p', { class: 'muted small' }, _t('正在核对来源状态…')) : null,
      ui.rt.linkedNoteError ? h('p', { class: 'error' }, _t("来源状态暂不可用：{linkedNoteError}", { linkedNoteError: ui.rt.linkedNoteError })) : null,
      ...ref.sources.map(source => {
        const note = item.notes?.find(n => n.id === source.noteId);
        const changed = note && (note.text !== source.text || JSON.stringify((note.images || []).map(i => i.id)) !== JSON.stringify(source.imageIds || []));
        const status = item.loading || !item.notes ? _t('状态待核对') : !note ? _t('已删除') : `${note.done ? _t('已完成') : _t('未完成')}${changed ? _t(' · 来源有更新') : ''}`;
        return h('div', { class: 'note-iteration-source' }, h('p', {}, source.text || _t('图片需求')), h('p', { class: 'muted small' }, _t("待办 · {status}", { status })), note ? h('button', { class: 'btn small', onclick: () => rtViewLinkedNote(source.noteId) }, _t('查看待办')) : null,
          changed && note ? h('button', { class: 'btn small', onclick: () => { const id = rtId(); const prompt = _t("来源待办有更新（{noteId}）：\n{text}\n请结合当前迭代判断影响。", { noteId: source.noteId, text: note.text }); const old = ui.rt.drafts[id] ?? rtImageDraft(id).text ?? ''; ui.rt.drafts[id] = `${old}${old ? '\n\n' : ''}${prompt}`; rtSaveImageDraft(id, ui.rt.drafts[id]); ui.rt.sendKey = null; rtToggleRecommendation(false); rtRenderSoft(); void noteCopyImages(note.images || [], id); } }, _t('将更新加入输入框')) : null);
      })),
    h('button', { class: 'btn small', onclick: () => { ui.notesTab = 'recommended'; ui.noteIterationFilter = 'all'; ui.notesFocusIteration = ref.taskId; rtToggleRecommendation(false); location.hash = '#/notes'; } }, _t('查看推荐任务')));
}

/** 会话详情里直接标记 / 撤销关联待办的完成状态 */
async function rtToggleLinkedNote(note) {
  if (ui.rt.linkedNoteBusy) return;
  const id = rtId();
  ui.rt.linkedNoteBusy = true; ui.rt.linkedNoteError = "";
  rtRenderSoft();
  try {
    const updated = await api(`/api/notes/${encodeURIComponent(note.id)}`, { method: "PATCH", body: JSON.stringify({ done: !note.done }) });
    invalidateReads((key) => key === "/api/notes" || key.startsWith("/api/notes?"));
    if (ui.view === "rt" && rtId() === id) ui.rt.linkedNote = updated;
  } catch (e) {
    if (ui.view === "rt" && rtId() === id) ui.rt.linkedNoteError = e.message;
  } finally {
    ui.rt.linkedNoteBusy = false;
    if (ui.view === "rt" && rtId() === id) rtRenderSoft();
  }
}

/** 统计卡片的 token 数值压缩：≥1 万取整用「万」/「亿」；1 千～1 万保留一位小数万；不足 1 千直接给原数（否则会显示成 0.0 万，看起来像 0）。 */
function rtTokenNum(n) {
  if (typeof n !== "number") return _t("未知");
  if (!Number.isFinite(n)) return String(n);
  const abs = Math.abs(n);
  // 英文用 K / M / B（万、亿是中文计数单位，不能逐字翻译）
  if (_tlang() !== "zh-CN") return abs < 1e3 ? n.toLocaleString(_tlang()) : new Intl.NumberFormat(_tlang(), { notation: "compact", maximumFractionDigits: 1 }).format(n);
  if (abs >= 1e8) return _t("{v1}亿", { v1: Math.round(n / 1e8) });
  if (abs >= 1e4) return _t("{v1}万", { v1: Math.round(n / 1e4) });
  if (abs < 1e3) return n.toLocaleString();
  return _t("{v1}万", { v1: (n / 1e4).toFixed(1) });
}

function rtPatchUsageViews() {
  const v = ui.rt.view;
  if (!v || !rtUsageVisible()) return;
  const old = document.querySelector('.rt-side .rt-usage-card');
  if (old && rtInfoPanelOpen()) {
    const next = rtInfo(v).querySelector('.rt-usage-card');
    if (old.querySelector('details')?.open && next.querySelector('details')) next.querySelector('details').open = true;
    old.replaceWith(next);
  }
}
/** 用量读取状态：跟在标题右边的一小段行内文字，不单独占一行（插入/移除整行会让下面的内容上下跳动）。
 *  已有本会话快照时是「更新中…」，首次是「读取中…」；失败给「读取失败 · 重试」，完整原因放悬停提示。 */
function rtUsageReadStatus() {
  if (ui.rt.sessionUsageError) return h('span',{class:'rt-usage-status error',role:'alert',title:ui.rt.sessionUsageError},_t('读取失败'),h('button',{type:'button',class:'rt-usage-retry',onclick:()=>void rtLoadVisibleUsage(true)},_t('重试')));
  if (!ui.rt.sessionUsageLoading) return null;
  const refreshing = ui.rt.usageFor === ui.rt.view?.session?.platformSessionId && !!ui.rt.view?.usage;
  return h('span',{class:'rt-usage-status',role:'status'},refreshing ? _t('更新中…') : _t('读取中…'));
}
let rtMemoryDialog = null;

let rtFactDialog=null;
const RT_FACT_LABELS={accepted:_t('接受'),replaced:_t('替换'),duplicate:_t('去重'),stale:_t('过时'),conflict:_t('冲突'),rejected:_t('拒绝'),needs_verification:_t('待核实'),unstructured:_t('未结构化')};
function rtCloseFactAuditDialog(restore=true){if(!rtFactDialog)return;const state=rtFactDialog;rtFactDialog=null;state.controller?.abort();state.dialog.close();state.dialog.remove();if(restore&&rtId()===state.id&&ui.rt.gen===state.gen)(state.opener?.isConnected?state.opener:document.querySelector('.rt-fact-open'))?.focus({preventScroll:true});}
function rtOpenFactAuditDialog(){
 if(rtFactDialog)rtCloseFactAuditDialog(false);
 const dialog=h('dialog',{class:'rt-memory-dialog rt-fact-dialog','aria-label':_t('本会话记忆校验记录')}),state={id:rtId(),gen:ui.rt.gen,dialog,opener:document.activeElement,items:[],nextCursor:null,loading:false,result:''};rtFactDialog=state;
 const note=h('p',{class:'muted small',role:'status'},_t('读取中…')),body=h('div',{class:'rt-memory-dialog-body'}),filter=h('select',{'aria-label':_t('筛选判定'),onchange:e=>{state.result=e.target.value;state.items=[];state.nextCursor=null;void rtLoadFactAudit(state);}},h('option',{value:''},_t('全部判定')),...Object.entries(RT_FACT_LABELS).map(([key,label])=>h('option',{value:key},label)));
 dialog.append(h('header',{},h('h2',{},_t('记忆校验记录')),h('button',{type:'button',class:'btn',autofocus:true,onclick:()=>rtCloseFactAuditDialog()},_t('关闭'))),filter,note,body);
 state.note=note;state.body=body;dialog.addEventListener('cancel',e=>{e.preventDefault();rtCloseFactAuditDialog();});document.body.append(dialog);dialog.showModal();void rtLoadFactAudit(state);
}
async function rtLoadFactAudit(state,more=false){
 if(rtFactDialog!==state)return;state.controller?.abort();const controller=new AbortController();state.controller=controller;state.loading=true;
 const current=()=>rtFactDialog===state&&state.controller===controller&&ui.view==='rt'&&rtId()===state.id&&ui.rt.gen===state.gen;
 try{const params=new URLSearchParams();if(more&&state.nextCursor)params.set('before',state.nextCursor);if(state.result)params.set('result',state.result);
 const page=await api(`/api/runtime-sessions/${encodeURIComponent(state.id)}/memory-fact-decisions?${params}`,{signal:controller.signal});if(!current())return;
 state.items=more?[...state.items,...page.items]:page.items;state.nextCursor=page.nextCursor;
 state.note.textContent=!page.supported?_t('此运行时尚未启用结构化事实校验'):page.health==='not-initialized'?_t('尚无事实账本'):page.health==='degraded'?_t('存在待恢复或待核实事实，请检查提交状态'):_t("{length} 条判定；每条记录说明是否实际提交。", { length: state.items.length });
 const show=value=>value===undefined?_t('未记录'):typeof value==='string'?value:JSON.stringify(value,null,2);
 const field=(name,value)=>h('div',{class:'rt-fact-field'},h('strong',{},name),h('pre',{},show(value)));
 const rows=state.items.map(d=>h('details',{'data-fact-decision':d.id},h('summary',{},`${RT_FACT_LABELS[d.decision.kind]||d.decision.kind} · ${d.candidate?.subject||_t('普通记忆')} · ${d.decision.reasonCode} · ${rtTime(d.at)}`),field(_t('事实'),d.candidate?.predicate),field(_t('旧值'),d.previous?.fact?.value),field(_t('新值'),d.candidate?.value),field(_t('证据引用'),d.candidate?.evidenceRef),field(_t('证据摘要'),d.evidence?{sourceId:d.evidence.sourceId,sequence:d.evidence.sequence,observedAt:d.evidence.observedAt,expiresAt:d.evidence.expiresAt,hash:d.evidence.sourceHash}:undefined),field(_t('规则'),d.decision.ruleVersion),field(_t('来源会话'),d.origin?.platformSessionId),field(_t('触发节点'),d.origin?.trigger),field(_t('提交状态'),d.state),field(_t('提交 ID'),d.commitId),h('button',{type:'button',class:'btn small',onclick:()=>navigator.clipboard?.writeText(show(d.candidate?.value)).catch(()=>{})},_t('复制新值'))));
 state.body.replaceChildren(...rows,...(state.nextCursor?[h('button',{type:'button',class:'btn',onclick:()=>void rtLoadFactAudit(state,true)},_t('加载更早判定'))]:[]));
 }catch(error){if(current()&&error.name!=='AbortError'){state.note.textContent=_t('校验记录读取失败');if([401,403,404,410].includes(error.status)){state.items=[];state.body.replaceChildren();}state.body.append(h('button',{type:'button',class:'btn',onclick:()=>void rtLoadFactAudit(state)},_t('重试')));}}
 finally{if(current())state.loading=false;}
}

function rtCloseMemoryDialog(restore = true) {
  if (!rtMemoryDialog) return;
  const {dialog,id,gen,selected} = rtMemoryDialog;rtMemoryDialog = null;
  dialog.close();dialog.remove();
  if (restore && rtId() === id && ui.rt.gen === gen) {
    const entry=selected && [...document.querySelectorAll('.rt-memory-card details')].find(el=>el.dataset.memoryEvent===selected)?.querySelector('summary');
    (entry?.getClientRects().length ? entry : document.querySelector('.rt-memory-toggle'))?.focus({preventScroll:true});
  }
}
/* ---------- 搜索 / 抓取记录（和记忆共用一张卡片的另一个 tab） ---------- */
const RT_WEB_KINDS = {search:_t('搜索'), fetch:_t('抓取')};
const RT_WEB_STATUS = {failed:_t('失败'), running:_t('进行中')};
const RT_WEB_ICONS = {
  search:'M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
  fetch:'M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zm6.93 6h-2.95a15.65 15.65 0 0 0-1.38-3.56A8.03 8.03 0 0 1 18.92 8zM12 4.04c.83 1.2 1.48 2.53 1.91 3.96h-3.82c.43-1.43 1.08-2.76 1.91-3.96zM4.26 14C4.1 13.36 4 12.69 4 12s.1-1.36.26-2h3.38c-.08.66-.14 1.32-.14 2 0 .68.06 1.34.14 2H4.26zm.82 2h2.95c.32 1.25.78 2.45 1.38 3.56A7.987 7.987 0 0 1 5.08 16zm2.95-8H5.08a7.987 7.987 0 0 1 4.33-3.56A15.65 15.65 0 0 0 8.03 8zM12 19.96c-.83-1.2-1.48-2.53-1.91-3.96h3.82c-.43 1.43-1.08 2.76-1.91 3.96zM14.34 14H9.66c-.09-.66-.16-1.32-.16-2 0-.68.07-1.35.16-2h4.68c.09.65.16 1.32.16 2 0 .68-.07 1.34-.16 2zm.25 5.56c.6-1.11 1.06-2.31 1.38-3.56h2.95a8.03 8.03 0 0 1-4.33 3.56zM16.36 14c.08-.66.14-1.32.14-2 0-.68-.06-1.34-.14-2h3.38c.16.64.26 1.31.26 2s-.1 1.36-.26 2h-3.38z'
};
/** 本会话已读到的搜索 / 抓取记录，新的在前。 */
function rtWebItems() {
  const state = ui.rt.web;
  return state && state.id === rtId() ? [...state.items || []].sort((a,b)=>b.seq-a.seq) : [];
}
function rtWebIcon(kind) {
  const icon=h('span',{class:'rt-memory-kind',role:'img','aria-label':RT_WEB_KINDS[kind],title:kind === 'search' ? _t('搜索：用关键字联网查资料') : _t('抓取：读取一个网页')});
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d',RT_WEB_ICONS[kind]);svg.append(path);icon.append(svg);return icon;
}
function rtWebLink(url) {
  return /^https?:\/\//i.test(url || '') ? h('a',{href:url,target:'_blank',rel:'noopener noreferrer'},url) : (url || null);
}
function rtWebEntry(item, preview = false) {
  const search=item.kind === 'search', label=RT_WEB_KINDS[item.kind] || item.kind, state=RT_WEB_STATUS[item.status];
  const title=search ? item.query || _t('关键字未记录') : item.title || item.url || item.note || _t('网址未记录');
  const action=state ? `${label} · ${state}` : label;
  const row=h('details',{class:`rt-memory-entry web ${item.kind} ${item.status}`,'data-memory-event':item.key},
    h('summary',{},h('span',{class:'rt-memory-meta'},rtWebIcon(item.kind),h('span',{class:'rt-memory-action',title:action},action),
      item.occurredAt ? h('time',{'data-rt-memory-at':item.occurredAt,datetime:item.occurredAt,title:rtTime(item.occurredAt)},rtAgo(item.occurredAt)) : null),
      h('span',{class:'rt-memory-title',title},title)));
  if (preview) {
    row.querySelector('summary').setAttribute('aria-haspopup','dialog');
    row.querySelector('summary').addEventListener('click',event=>{event.preventDefault();rtOpenMemoryDialog(item.key,'web');});
    return row;
  }
  const field=(name,value)=>value ? h('div',{class:'rt-memory-field'},h('dt',{},name),h('dd',{},value)) : null;
  row.append(h('dl',{class:'rt-memory-fields'},
    field(_t('类型'),search ? _t('联网搜索') : _t('网页抓取')),
    search ? field(_t('搜索关键字'),item.query || _t('未记录')) : field(_t('网址'),rtWebLink(item.url) || _t('未记录')),
    !search ? field(_t('网页标题'),item.title) : null,
    search && item.resultCount !== undefined ? field(_t('结果数量'),_t("{resultCount} 条", { resultCount: item.resultCount })) : null,
    item.results?.length ? field(_t("前 {length} 条结果", { length: item.results.length }),h('ol',{class:'rt-web-results'},...item.results.map(r=>h('li',{},h('span',{},r.title),h('br'),rtWebLink(r.url))))) : null,
    field(_t('状态'),item.status === 'failed' ? _t('失败') : item.status === 'running' ? _t('进行中') : _t('已完成')),
    field(item.status === 'failed' ? _t('失败原因') : !search ? _t('读取说明') : _t('备注'),item.note),
    item.occurredAt ? field(_t('时间'),rtTime(item.occurredAt)) : null,
    field(_t('调用工具'),item.tool),
    item.turnNo !== undefined ? field(_t('所在轮次'),_t("第 {v1} 轮", { v1: rtDisplayTurnNo(item.turnNo) })) : null));
  return row;
}
/** 本会话里平台公共记忆的两类记录：首轮注入（正文）+ 之后对按需索引的查阅。Pi / Codex / Claude 自己的私有记忆不在这里显示。 */
function rtInjectionState() {
  const state = ui.rt.injection;
  return state && state.id === rtId() ? state : null;
}
function rtInjectionItems() {
  const state = rtInjectionState();
  return state ? [...state.items || []].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)) : [];
}
function rtLookupItems() {
  const state = rtInjectionState();
  return state ? [...state.lookups || []].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)) : [];
}
function rtCheckItems() {
  const state = rtInjectionState();
  return state ? [...state.checks || []].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)) : [];
}
const RT_CHECK_PHASE = {passed:_t('通过'), failed:_t('未通过 · 已反馈'), exhausted:_t('仍未通过'), skipped:_t('未检查')};
/** 校验记录的图标：盾牌 + 对勾（通过）/ 感叹号（没做到）。 */
function rtCheckIcon(phase) {
  const icon=h('span',{class:'rt-memory-kind',role:'img','aria-label':_t('强约束校验'),'title':_t('强约束校验：每轮结束后平台检查强约束记忆有没有做到')});
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d',phase === 'passed' ? 'M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-2 16-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z' : 'M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm1 15h-2v-2h2v2zm0-4h-2V7h2v5z');
  svg.append(path);icon.append(svg);return icon;
}
/** 一次强约束校验：卡片里一句话（与时间线通知相同），点开看每条规则的检查项、问题和给模型的改法。 */
function rtCheckEntry(item, preview = false) {
  const action = _t("校验{v1} · {v2}", { v1: item.turnNo !== undefined ? _t(" · 第 {v1} 轮", { v1: rtDisplayTurnNo(item.turnNo) }) : '', v2: RT_CHECK_PHASE[item.phase] || item.phase });
  const title = item.notice || _t("强约束校验：{v1}", { v1: item.rules.map(r => `「${r.topic}」`).join('、') });
  const row=h('details',{class:`rt-memory-entry platform check ${item.phase}`,'data-memory-event':item.key},
    h('summary',{},h('span',{class:'rt-memory-meta'},rtCheckIcon(item.phase),h('span',{class:'rt-memory-scope platform',title:_t('平台公共记忆')},_t('平台记忆')),h('span',{class:'rt-memory-action',title:action},action),h('time',{'data-rt-memory-at':item.at,datetime:item.at,title:rtTime(item.at)},rtAgo(item.at))),
      h('span',{class:'rt-memory-title',title},title)));
  if (preview) {
    row.querySelector('summary').setAttribute('aria-haspopup','dialog');
    row.querySelector('summary').addEventListener('click',event=>{event.preventDefault();rtOpenMemoryDialog(item.key);});
    return row;
  }
  const field=(label,value)=>h('div',{class:'rt-memory-field'},h('dt',{},label),h('dd',{},value || _t('未记录')));
  row.append(h('dl',{class:'rt-memory-fields'},
    field(_t('结果'),item.phase === 'passed' ? _t('通过') : item.phase === 'skipped' ? _t('本轮没有触发这条规则，平台没有检查') : item.phase === 'failed' ? _t("未通过，已把怎么改的反馈发给模型（第 {v1} 次）", { v1: item.attempt + 1 }) : _t("仍未通过，已提醒 {attempt} 次，不再自动提醒", { attempt: item.attempt })),
    ...item.rules.map(r=>h('div',{class:'rt-memory-field rt-check-rule'},h('dt',{},r.title),h('dd',{},
      h('div',{class:'rt-check-topic'},_t("记忆「{topic}」：{statement}", { topic: r.topic, statement: r.statement })),
      r.note ? h('div',{class:'rt-check-note'},h('strong',{},_t('原因：')),r.note) : null,
      r.problem ? h('div',{class:'rt-check-problem'},h('strong',{},_t('问题：')),r.problem) : null,
      r.fix ? h('div',{class:'rt-check-fix'},h('strong',{},_t('给模型的改法：')),h('pre',{class:'rt-injection-text'},r.fix)) : null))),
    item.turnNo !== undefined ? field(_t('所在轮次'),_t("第 {v1} 轮", { v1: rtDisplayTurnNo(item.turnNo) })) : null,
    field(_t('校验时间'),rtTime(item.at)),
    field(_t('平台会话 ID'),h('a',{class:'rt-session-id',href:`#/rt/${encodeURIComponent(rtId())}`,title:_t("打开会话 {v1}", { v1: rtId() }),onclick:()=>rtCloseMemoryDialog(true)},rtId()))));
  return row;
}
function rtInjectionIcon() {
  const icon=h('span',{class:'rt-memory-kind',role:'img','aria-label':_t('平台载入'),'title':_t('平台载入：平台在派发时代补进提示词的正文')});
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d','M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z');svg.append(path);icon.append(svg);return icon;
}
/** 一条平台注入：卡片里只显示与中心区时间线相同的那句话，点开看当时实际注入的正文。 */
function rtInjectionEntry(item, preview = false) {
  const action = item.turnNo !== undefined ? _t("载入 · 第 {v1} 轮", { v1: rtDisplayTurnNo(item.turnNo) }) : _t('载入');
  const title = item.notice || _t("{label}：{count} 条", { label: item.label, count: item.count });
  const row=h('details',{class:'rt-memory-entry platform','data-memory-event':item.key},
    h('summary',{},h('span',{class:'rt-memory-meta'},rtInjectionIcon(),h('span',{class:'rt-memory-scope platform',title:item.label},_t('平台记忆')),h('span',{class:'rt-memory-action',title:action},action),h('time',{'data-rt-memory-at':item.at,datetime:item.at,title:rtTime(item.at)},rtAgo(item.at))),
      h('span',{class:'rt-memory-title',title},title)));
  if (preview) {
    row.querySelector('summary').setAttribute('aria-haspopup','dialog');
    row.querySelector('summary').addEventListener('click',event=>{event.preventDefault();rtOpenMemoryDialog(item.key);});
    return row;
  }
  const field=(label,value)=>h('div',{class:'rt-memory-field'},h('dt',{},label),h('dd',{},value || _t('未记录')));
  row.append(h('dl',{class:'rt-memory-fields'},
    field(_t('动作'),_t("{label} · 会话首轮载入", { label: item.label })),
    item.count ? field(_t('常驻注入'),_t("{count} 条", { count: item.count })) : null,
    item.onDemand !== undefined ? field(_t('按需索引'),_t("{onDemand} 条（只给指针，模型按需查阅）", { onDemand: item.onDemand })) : null,
    item.rules?.length ? field(_t('登记的强约束检查'),h('ul',{class:'rt-check-rules'},...item.rules.map(r=>h('li',{},`「${r.topic}」→ ${r.title}`)))) : null,
    field(_t('正文长度'),_t("{chars} 字", { chars: item.chars })),
    item.turnNo !== undefined ? field(_t('所在轮次'),_t("第 {v1} 轮", { v1: rtDisplayTurnNo(item.turnNo) })) : null,
    field(_t('注入时间'),rtTime(item.at)),
    field(_t('平台会话 ID'),h('a',{class:'rt-session-id',href:`#/rt/${encodeURIComponent(rtId())}`,title:_t("打开会话 {v1}", { v1: rtId() }),onclick:()=>rtCloseMemoryDialog(true)},rtId())),
    h('div',{class:'rt-memory-field'},h('dt',{},_t('注入内容')),h('dd',{},h('pre',{class:'rt-injection-text'},item.text)))));
  return row;
}
const RT_LOOKUP_KINDS = {map:_t('目录'), catalog:_t('条目列表'), details:_t('条目详情'), api:_t('接口')};
function rtLookupIcon() {
  const icon=h('span',{class:'rt-memory-kind',role:'img','aria-label':_t('按需查阅'),'title':_t('按需查阅：会话里读了公共记忆索引')});
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d','M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5C21.27 7.61 17 4.5 12 4.5zm0 12.5a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z');svg.append(path);icon.append(svg);return icon;
}
/** 一处查阅的说法：读取 · 目录 / 检索 · 条目列表 / 查看详情 / 检索 · 接口。 */
function rtLookupOpAction(op) {
  if (op.kind === 'details' && op.ids?.length) return _t('查看详情');
  return `${op.how === 'search' ? _t('检索') : _t('读取')} · ${RT_LOOKUP_KINDS[op.kind] || op.kind}`;
}
const rtLookupQueries = item => [...new Set(item.ops.map(op => op.query).filter(Boolean))];
/** 这次查阅查到的条目：优先用当时工具输出里还原的内容（模型实际看到的）；按编号看详情但输出被截断时，退回按编号取当前条目。 */
function rtLookupRecalled(item) {
  const current = rtInjectionState()?.entries || {};
  const shown = (item.recalled || []).map(r => ({id:r.id, tier:r.tier, scope:r.scope, text:r.text}));
  for (const id of new Set(item.ops.flatMap(op => op.ids || []))) {
    if (shown.some(r => r.id.startsWith(id) || id.startsWith(r.id))) continue;
    const hit = current[id];
    shown.push({id, scope:hit?.scope, text:hit?.text || '', missing:!hit, now:true});
  }
  return shown;
}
function rtLookupTitle(item) {
  const queries = rtLookupQueries(item), rec = rtLookupRecalled(item), total = Math.max(item.recalledTotal || 0, rec.filter(r => !r.now).length);
  const byId = item.ops.some(op => op.ids?.length);
  if (queries.length) return _t("{v1} · 命中 {total} 条", { v1: queries.map(q => `「${q}」`).join(''), total });
  if (byId && rec.some(r => r.text)) return rec.filter(r => r.text).map(r => r.text).join('；');
  if (byId) return _t("条目 {v1}", { v1: [...new Set(item.ops.flatMap(op => op.ids || []))].join('、') });
  if (total) return _t("整份读取 · {total} 条：{text}", { total, text: rec[0].text });
  const kind = item.ops[0].kind;
  return kind === 'map' ? _t('主题目录（各模块条数）') : kind === 'api' ? _t('索引接口') : _t('公共记忆索引');
}
/** 一条查阅记录：卡片里只显示一句话（检索词 / 查到的内容），点开看查了什么、模型实际收到哪些条目、命令原文。 */
function rtLookupEntry(item, preview = false) {
  const first = item.ops[0], more = item.ops.length > 1 ? _t(" 等 {length} 处", { length: item.ops.length }) : '';
  const action = `${rtLookupOpAction(first)}${more}`, title = rtLookupTitle(item);
  const row=h('details',{class:'rt-memory-entry platform lookup','data-memory-event':item.key},
    h('summary',{},h('span',{class:'rt-memory-meta'},rtLookupIcon(),h('span',{class:'rt-memory-scope platform',title:_t('平台公共记忆')},_t('平台记忆')),h('span',{class:'rt-memory-action',title:action},action),h('time',{'data-rt-memory-at':item.at,datetime:item.at,title:rtTime(item.at)},rtAgo(item.at))),
      h('span',{class:'rt-memory-title',title},title)));
  if (preview) {
    row.querySelector('summary').setAttribute('aria-haspopup','dialog');
    row.querySelector('summary').addEventListener('click',event=>{event.preventDefault();rtOpenMemoryDialog(item.key);});
    return row;
  }
  const field=(label,value)=>h('div',{class:'rt-memory-field'},h('dt',{},label),h('dd',{},value || _t('未记录')));
  const queries = rtLookupQueries(item), rec = rtLookupRecalled(item), more2 = Math.max(0, (item.recalledTotal || 0) - (item.recalled?.length || 0));
  const isResult = op => op.how === 'search' || (op.ids?.length || 0) > 0;
  const hasResultOp = item.ops.some(isResult);
  const recalled = rec.length
    ? h('div',{class:'rt-lookup-entries'},...rec.map(r=>h('div',{class:'rt-lookup-entry'},
        h('div',{class:'rt-lookup-entry-meta'},h('code',{},r.id),r.tier ? h('span',{class:`rt-lookup-tier ${r.tier === '常驻' ? 'resident' : 'ondemand'}`},r.tier) : null,r.scope ? h('span',{class:'muted small'},r.scope) : null),
        h('div',{class:'rt-lookup-entry-text'},r.missing ? _t('当前条目里已找不到这个编号') : r.text),
        r.now ? h('div',{class:'muted small'},_t('输出里没有这条的内容，这里是按编号取的当前内容')) : null)),
        more2 ? h('div',{class:'muted small'},_t("另有 {more2} 条未显示", { more2 })) : null)
    : h('span',{class:'muted'},item.ops.every(op => op.kind === 'map') ? _t('读的是主题目录，只有各模块的条数，没有具体条目') : hasResultOp ? _t('没有返回条目（没有命中，或输出无法识别）') : _t('输出里没有可识别的条目（可能被截断）'));
  const total = Math.max(item.recalledTotal || 0, rec.length);
  row.append(h('dl',{class:'rt-memory-fields'},
    field(_t('检索词'),queries.length ? queries.map(q=>`「${q}」`).join('') : _t('无（整份读取）')),
    field(_t('查阅方式'),h('div',{class:'rt-lookup-ops'},...item.ops.map(op=>h('div',{},rtLookupOpAction(op),op.query ? `（「${op.query}」）` : '')))),
    field(`${hasResultOp ? _t('查询结果') : _t('返回的条目')}${rec.length ? _t("（{total} 条）", { total }) : ''}`,h('div',{},recalled,item.alsoRead ? h('div',{class:'muted small rt-lookup-note'},_t('同一条命令里还整份读取了条目列表，那部分不在查询结果里，见下方命令')) : null)),
    field(_t('命令 / 路径'),h('pre',{class:'rt-lookup-command'},item.command)),
    field(_t('调用工具'),item.tool),
    item.turnNo !== undefined ? field(_t('所在轮次'),_t("第 {v1} 轮", { v1: rtDisplayTurnNo(item.turnNo) })) : null,
    field(_t('查阅时间'),rtTime(item.at))));
  return row;
}
/** 记忆卡片里的条目：平台首轮注入 + 对按需索引的查阅。弹窗按时间倒序（新的在前）；卡片里注入固定排在最上面——
 *   它是最早的一条，按时间排会被后面的查阅挤出可见区（卡片有高度上限），而它正是用户最常要看的那一条。 */
function rtMemoryRows(preview) {
  const injections=rtInjectionItems().map(item=>({at:Date.parse(item.at)||0,make:()=>rtInjectionEntry(item,preview)}));
  const lookups=rtLookupItems().map(item=>({at:Date.parse(item.at)||0,make:()=>rtLookupEntry(item,preview)}));
  const checks=rtCheckItems().map(item=>({at:Date.parse(item.at)||0,make:()=>rtCheckEntry(item,preview)}));
  const later=[...lookups,...checks];
  const rows=preview?[...injections,...later.sort((a,b)=>b.at-a.at)]:[...injections,...later].sort((a,b)=>b.at-a.at);
  return rows.map(row=>row.make());
}
function rtPatchMemoryDialog(selected) {
  if (!rtMemoryDialog) return;
  const which = rtMemoryDialog.which;
  const visible = which === 'web' ? rtWebVisible() : rtMemoryVisible();
  if (ui.view !== 'rt' || rtId() !== rtMemoryDialog.id || ui.rt.gen !== rtMemoryDialog.gen || !visible) {rtCloseMemoryDialog(false);return;}
  const {dialog} = rtMemoryDialog, body = dialog.querySelector('.rt-memory-dialog-body'), state = rtInjectionState();
  const opened = new Set([...body.querySelectorAll('details[open]')].map(el=>el.dataset.memoryEvent));
  const focused = document.activeElement?.closest('[data-memory-event]')?.dataset.memoryEvent, top=body.scrollTop;
  let list,note,extra;
  if (which === 'web') {
    const items=rtWebItems();
    list=h('div',{class:'rt-memory-timeline'},...items.map(item=>rtWebEntry(item)));
    note=_t("仅本会话：{length} 次联网调用。按时间倒序；展开查看关键字、网址与结果。", { length: items.length });
    extra=[ui.rt.web?.error ? h('p',{class:'error',role:'alert'},_t('读取失败'),h('button',{type:'button',class:'btn',onclick:()=>void rtLoadVisibleWeb(true)},_t('重试'))) : null];
  } else {
    const lookups=rtLookupItems(),injections=rtInjectionItems(),checks=rtCheckItems();
    list=h('div',{class:'rt-memory-timeline'},...rtMemoryRows(false));
    note=_t("仅本会话：{length} 次查阅{v2}{v3}。按时间倒序；展开查看查了什么、返回了哪些条目{v4}{v5}。", { length: lookups.length, v2: injections.length ? _t("、{length} 次平台载入", { length: injections.length }) : '', v3: checks.length ? _t("、{length} 次强约束校验", { length: checks.length }) : '', v4: injections.length ? _t('与当时注入的正文') : '', v5: checks.length ? _t('、校验结果与给模型的改法') : '' });
    extra=[state?.error ? h('p',{class:'error',role:'alert'},_t('读取失败'),h('button',{type:'button',class:'btn',onclick:()=>void rtLoadVisibleInjection(true)},_t('重试'))) : null];
  }
  dialog.querySelector('.rt-memory-dialog-note').textContent=note;
  for (const row of list.querySelectorAll('details')) row.open = opened.has(row.dataset.memoryEvent) || selected === row.dataset.memoryEvent;
  body.replaceChildren(...[list,...extra].filter(Boolean));
  body.scrollTop=top;
  if (focused) [...body.querySelectorAll('details')].find(el=>el.dataset.memoryEvent===focused)?.querySelector('summary')?.focus({preventScroll:true});
  if (selected) [...body.querySelectorAll('details')].find(el=>el.dataset.memoryEvent===selected)?.scrollIntoView({block:'nearest'});
}
function rtOpenMemoryDialog(selected, which = 'memory') {
  if (rtMemoryDialog && rtMemoryDialog.which === which) {rtPatchMemoryDialog(selected);return;}
  if (rtMemoryDialog) rtCloseMemoryDialog(false);
  const name=which === 'web' ? _t('本会话搜索与抓取') : _t('本会话公共记忆');
  const dialog=h('dialog',{class:'rt-memory-dialog','aria-label':name},
    h('header',{},h('h2',{},name),h('button',{type:'button',class:'btn',autofocus:true,onclick:()=>rtCloseMemoryDialog()},_t('关闭'))),
    h('p',{class:'muted small rt-memory-dialog-note'}),h('div',{class:'rt-memory-dialog-body'}));
  rtMemoryDialog={dialog,id:rtId(),gen:ui.rt.gen,selected,which};
  dialog.addEventListener('cancel',event=>{event.preventDefault();rtCloseMemoryDialog();});
  dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)rtCloseMemoryDialog();}});
  document.body.append(dialog);dialog.showModal();rtPatchMemoryDialog(selected);
}
/** 卡片当前显示哪个 tab：用户点过的优先（须仍有内容），否则有记忆先看记忆，没有就看搜索抓取。 */
function rtCardTab(hasMemory, hasWeb) {
  if (ui.rt.cardTab === 'web' && hasWeb) return 'web';
  if (ui.rt.cardTab === 'memory' && hasMemory) return 'memory';
  return hasMemory ? 'memory' : 'web';
}
function rtMemoryCard(v) {
  const state=rtInjectionState();
  const supported=['pi','codex','claude-code'].includes(v.session.runtimeKind);
  // 平台公共记忆放同一张卡片的「公共记忆」tab：首轮注入 + 之后对按需索引的查阅（私有记忆不在这里）
  const injections=supported?rtInjectionItems():[],lookups=supported?rtLookupItems():[],checks=supported?rtCheckItems():[];
  const hasMemory=supported&&(!!state?.error||injections.length>0||lookups.length>0||checks.length>0);
  const webItems=rtWebItems(),hasWeb=webItems.length>0;
  if(!hasMemory&&!hasWeb)return null;
  const tab=rtCardTab(hasMemory,hasWeb),isWeb=tab==='web';
  const list=h('div',{class:'rt-memory-list'},...(isWeb?webItems.map(item=>rtWebEntry(item,true)):rtMemoryRows(true)));
  const toggle=h('button',{type:'button',class:'btn small rt-memory-toggle','aria-haspopup':'dialog',onclick:()=>rtOpenMemoryDialog(undefined,tab)},_t('更多'));
  const memoryCount=lookups.length+injections.length+checks.length;
  const tabs=[hasMemory?['memory',_t('公共记忆'),memoryCount]:null,hasWeb?['web',_t('搜索抓取'),webItems.length]:null].filter(Boolean);
  const select=next=>{if(next===tab)return;ui.rt.cardTab=next;rtPatchMemoryCard();document.querySelector('.rt-memory-card [role=tab][aria-selected=true]')?.focus({preventScroll:true});};
  const tabbar=h('div',{class:'rt-memory-tabs',role:'tablist','aria-label':_t('本会话记录类型')},...tabs.map(([key,label,count],i)=>
    h('button',{type:'button',role:'tab','aria-selected':String(key===tab),tabindex:key===tab?'0':'-1','data-rt-card-tab':key,
      onclick:()=>select(key),
      onkeydown:e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)||tabs.length<2)return;e.preventDefault();const to=e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;select(tabs[to][0]);}},
      label,count?h('span',{class:'rt-memory-tab-count'},String(count)):null)));
  const headCount=isWeb?_t("{length} 次调用", { length: webItems.length }):_t("{length} 次查阅{v2}{v3}", { length: lookups.length, v2: injections.length ? _t(" · 载入 {length}", { length: injections.length }) : '', v3: checks.length ? _t(" · 校验 {length}", { length: checks.length }) : '' });
  const headTitle=isWeb?_t('仅统计当前会话的搜索与抓取'):_t('仅统计当前会话对平台公共记忆的首轮载入、按需查阅与强约束校验');
  const failed=isWeb?ui.rt.web?.error:state?.error;
  const retry=isWeb?()=>void rtLoadVisibleWeb(true):()=>void rtLoadVisibleInjection(true);
  const hasMore=false;
  const card=h('section',{class:'card rt-card rt-memory-card','aria-label':_t('本会话公共记忆与联网记录'),'data-rt-card-tab-active':tab},
    h('div',{class:'rt-card-head'},tabbar,h('span',{class:'muted small',title:headTitle},headCount)),list,
    failed ? h('p',{class:'error small',role:'alert'},_t('读取失败'),h('button',{type:'button',class:'btn small',onclick:retry},_t('重试'))) : null,toggle);
  const measure=()=>{
    if(!card.isConnected||!card.getClientRects().length)return;
    toggle.hidden=false;
    for(const row of list.children)row.hidden=false;
    const bottom=list.getBoundingClientRect().bottom;
    let overflow=false;
    for(const row of list.children){overflow=overflow||row.getBoundingClientRect().bottom>bottom+1;row.hidden=overflow;}
    // Preserve room for the control so resizing never oscillates at the height cap.
    toggle.style.visibility=overflow||hasMore?'visible':'hidden';
    toggle.disabled=!(overflow||hasMore);
  };
  card.rtMemoryMeasure=measure;requestAnimationFrame(measure);
  return card;
}
function rtPatchMemoryCard() {
  const side=document.querySelector('.rt-side .rt-info');
  if(side && ui.rt.view){
    const old=side.querySelector('.rt-memory-card'),next=rtMemoryCard(ui.rt.view);
    if(old){if(next)old.replaceWith(next);else old.remove();}
    else if(next)side.querySelector('.rt-usage-card')?.after(next);
  }
  rtPatchMemoryDialog();
}
function rtInfo(v) {
  const s = v.session;
  const u = v.usage || {totals:{},semantics:_t("打开会话详情后读取"),coverage:"unknown"};
  const rl = v.rateLimit;
  // 账户额度放最上面：决定还能不能继续用，比会话元数据更常看（桌面上这张卡由 CSS 隐藏，改在输入操作区的账户胶囊显示；手机浮层仍保留完整卡片）
  // Pi 没有订阅额度窗口：显示这次所用模型服务（DeepSeek / OpenRouter…）的账户余额
  const quota = v.balances && v.balances.length
    ? h("section", { class: "card rt-card rt-quota-card" }, h("h3", {}, _t("账户余额")), rtBalances(v.balances))
    : h("section", { class: "card rt-card rt-quota-card" }, h("h3", {}, _t("账户额度")), rtQuotaContent(s.runtimeKind, rl, s.identityScopeId || rl?.identityScopeId || "unknown"));
  // 统一「输入」口径：Codex 原始 input 含缓存读取，这里拆成未缓存输入，与 Claude / Pi 可比
  const codexRawInput = s.runtimeKind === "codex";
  const inputTokens = u.totals?.input === undefined ? undefined : Math.max(0, u.totals.input - (codexRawInput ? (u.totals.cachedInput ?? 0) : 0));
  const usageSemantics = codexRawInput
    ? _t("Codex：输入为未缓存输入（原始 input 含缓存读取），缓存读取单列；输出包含推理输出；会话累计快照取最新值，不相加")
    : u.semantics;
  // 三个 runtime 用同一套指标、同一顺序：主指标只有输入 / 输出，其余四项（请求数 / 缓存读取 / 缓存写入 / 推理输出）弱化；
  // runtime 不回报的项写「—」（悬停说明），不再按 runtime 增减行，避免三种会话的卡片长得不一样
  const t = u.totals;
  const kindName = RT_KIND[s.runtimeKind] || s.runtimeKind;
  const missing = _t("{kindName} 不单独回报这一项", { kindName });
  const metric = (label, value, unit, title, cls = "rt-metric") => h("div", { class: cls },
    h("dt", title ? { title } : {}, label),
    h("dd", value === undefined ? { class: "rt-metric-na", title: missing } : {}, value === undefined ? "—" : value, value !== undefined && unit ? h("span", { class: "rt-metric-unit" }, unit) : null));
  const coverage = ({ complete: _t("完整"), partial: _t("部分"), unknown: _t("未知") })[u.coverage] || u.coverage;
  const usage = h("section", { class: "card rt-card rt-usage-card" },
    h("div", { class: "rt-card-head" }, h("div", { class: "rt-card-title" }, h("h3", {}, _t("本会话用量")), rtUsageReadStatus()), h("span", { class: `rt-card-tag${u.coverage === "complete" ? "" : " warn"}` }, _t("覆盖{coverage}", { coverage }))),
    t && typeof (t.total ?? t.input) === "number"
      ? [
          // 重点只有输入 / 输出：两个大号数字并排，不加线框
          h("dl", { class: "rt-metrics" },
            metric(_t("输入"), rtTokenNum(inputTokens), "", _t("未缓存输入")),
            metric(_t("输出"), rtTokenNum(t.output))),
          // 其他字段弱化：小号灰字两列，不加线框
          h("dl", { class: "rt-metric-more" },
            metric(_t("请求数"), u.requestCount ? String(u.requestCount) : undefined, _t("次"), "", "rt-metric-sm"),
            metric(_t("缓存读取"), t.cachedInput === undefined ? undefined : rtTokenNum(t.cachedInput), "", "", "rt-metric-sm"),
            metric(_t("缓存写入"), t.cacheCreation === undefined ? undefined : rtTokenNum(t.cacheCreation), "", "", "rt-metric-sm"),
            metric(_t("推理输出"), t.reasoningOutput === undefined ? undefined : rtTokenNum(t.reasoningOutput), "", _t("推理输出（含于输出）"), "rt-metric-sm"))
        ]
      : h("p", { class: "muted" }, _t("未知（没有采集到，不是 0）")),
    u.subagentTotals ? h("p", { class: "rt-usage-sub small", title: _t("子 Agent 的用量单列，未计入上面的输入 / 输出") }, _t("子 Agent 另计：输入 {v1} · 输出 {v2}", { v1: rtTokenNum(u.subagentTotals.input), v2: rtTokenNum(u.subagentTotals.output) })) : null,
    // 口径说明三家各不相同且较长：收进「口径」，卡片底部只留采集时间
    h("div", { class: "rt-usage-foot" },
      h("span", {}, u.sampledAt ? _t("采集于 {v1}", { v1: rtTime(u.sampledAt) }) : _t("尚未采集")),
      h("details", { class: "rt-usage-semantics" }, h("summary", {}, _t("口径")),
        h("p", {}, usageSemantics),
        u.notes && u.notes.length ? h("p", {}, u.notes.join("；")) : null)),
    rtUsageDetails(v));
  const sessionCard = h("section", { class: "card rt-card" }, h("h3", {}, _t("会话信息")),
    s.runtimeKind==='pi'?h('button',{type:'button',class:'btn small rt-fact-open',onclick:rtOpenFactAuditDialog},_t('校验记录')):null,
    h("dl", { class: "kv" },
      h("dt", {}, _t("运行时")), h("dd", {}, `${RT_KIND[s.runtimeKind]}${v.profile ? ` ${v.profile.binaryVersion || ""}${v.profile.sdkVersion ? `（SDK ${v.profile.sdkVersion}）` : ""}` : ""}`),
      h("dt", {}, _t("宿主机")), h("dd", {}, v.profile ? v.profile.hostLabel : _t("本机")),
      s.codexSelection ? [h("dt", {}, _t("模型选择")), h("dd", {},
        ({ automatic: _t("自动"), manual: _t("已手选"), accepted: _t("已采用"), unchanged: _t("沿用当前"), fallback: _t("沿用原配置") })[s.codexSelection.source],
        s.codexSelection.source === "automatic" ? " · " + rtCodexReason(s.codexSelection.recommendation) : "",
        rtDecisionProviderLabel(s.codexSelection.decision) ? " · " + rtDecisionProviderLabel(s.codexSelection.decision) : "",
        s.codexSelection.previous ? h("span", { class: "muted small" }, _t("（规划阶段 {pair}）", { pair: rtCodexPairLabel(s.codexSelection.previous) })) : null)] : null,
      h("dt", {}, _t("请求模型")), h("dd", {}, s.requestedModel || _t("runtime 默认")),
      h("dt", {}, _t("实际模型")), h("dd", {}, s.effectiveModel ? `${s.effectiveModel}` : _t("未知"), s.effectiveModelSource ? h("span", { class: "muted small" }, `（${s.effectiveModelSource}）`) : null),
      h("dt", {}, _t("推理强度")), h("dd", {}, s.effectiveEffort || s.requestedEffort || _t("runtime 默认"),
        s.effectiveEffort ? h("span", { class: "muted small" }, `（${s.effectiveEffortSource || _t("runtime 回报")}）`) : s.requestedEffort ? h("span", { class: "muted small" }, _t("（请求值，runtime 未回报生效值）")) : null),
      s.requestedSpeed ? [h("dt", {}, _t("请求速度")), h("dd", {}, rtSpeedLabel(s.requestedSpeed))] : null,
      h("dt", {}, _t("权限模式")), h("dd", {}, s.permissionLabel),
      s.runtimeKind === "pi" ? h("dt", {}, _t("浏览器配置")) : null,
      s.runtimeKind === "pi" ? h("dd", {}, ((ui.rt.profiles || []).find(p => p.runtimeKind === "pi")?.browserProfiles || []).find(p => p.id === s.browserProfileId)?.label || s.browserProfileId || _t("临时隔离")) : null,
      // 问答阶段（v4.37）不谈目录：开始改之后才显示
      s.mode === "chat" ? null : h("dt", {}, _t("工作目录")), s.mode === "chat" ? null : h("dd", {}, rtShownWorkspace(s) ? rtPathRow(rtShownWorkspace(s), _t("工作目录")) : h("span", { class: "muted small" }, _t("未知"))),
      s.worktree ? h("dt", {}, _t("改动位置")) : null,
      s.worktree ? h("dd", {}, _t("独立 worktree {branch}（会话专属，可在会话页「提交并在空闲时部署」）", { branch: s.worktree.branch })) : null,
      h("dt", {}, _t("原生会话 ID")), h("dd", {}, s.nativeSessionId ? rtIdRow(s.nativeSessionId, _t("原生会话 ID")) : h("span", { class: "mono small" }, _t("尚未获得"))),
      h("dt", {}, _t("平台 ID")), h("dd", {}, rtIdRow(s.platformSessionId, _t("平台 ID"))),
      h("dt", {}, _t("观察")), h("dd", {}, RT_OBS[s.observation] || s.observation, _t(" · 覆盖 {v1}", { v1: ({ complete: _t("完整"), partial: _t("部分"), unknown: _t("未知") })[s.coverage] || s.coverage })),
      h("dt", {}, _t("最后活动")), h("dd", {}, rtTimeWithSource(s.lastActivityAt.at, s.lastActivityAt.source === "runtime" ? _t("runtime 记录") : s.lastActivityAt.source === "history-file" ? _t("历史文件") : _t("平台记录")))),
    v.notes && v.notes.length ? h("p", { class: "muted small" }, v.notes.join("；")) : null,
    rtSourceDetails(v));
  // 用量的查看频率高于会话元数据：排第二张卡
  return h("div", { class: "rt-info" }, quota, usage, rtMemoryCard(v), sessionCard);
}

/**
 * 「用量口径与各轮」：原来在桌面「用量」标签页里，标签取消后收进用量卡片，默认不展开。
 * 按模型 / 按轮次用短列表而不是表格：侧栏只有三百出头的宽度，表格会把三列挤成竖排或横向滑动。
 */
function rtUsageDetails(v) {
  const s = v.session;
  const usage = v.usage || { semantics: _t("正在读取用量…"), totals: {} };
  return h("details", { class: "rt-more-details rt-usage-details" },
    h("summary", {}, _t("用量口径与各轮")),
    h("p", { class: "small" }, usage.semantics),
    h("ul", { class: "small" },
      h("li", {}, _t("累计快照取最新值，不把多次快照相加；只有带请求 ID 的单次用量才求和。")),
      h("li", {}, _t("缺失记为未知，不是 0；子 Agent 单独列出，不重复计入。")),
      h("li", {}, _t("账户额度是账户级窗口，不从 token 数反推订阅用了几成；不提供财务账单。"))),
    usage.byModel && usage.byModel.length ? h("ul", { class: "rt-usage-models" }, usage.byModel.map((m) => h("li", {},
      h("span", { class: "mono small rt-usage-model" }, m.model),
      h("span", { class: "rt-usage-line small muted" }, _t("输入 {v1} · 缓存 {v2} · 输出 {v3}", { v1: rtNum(m.input), v2: rtNum(m.cachedInput), v3: rtNum(m.output) }))))) : null,
    h("p", { class: "muted small" }, _t("来源：{v1}", { v1: usage.sourceRef || "—" })),
    s.turns && s.turns.length ? [h("h4", {}, _t("各轮")), h("ul", { class: "rt-usage-turns" }, rtUsageRounds(s).map((t) => t.deploy ? h("li", {},
      h("span", { class: "rt-usage-turn-head" }, h("strong", {}, _t("第 {displayTurnNo} 轮", { displayTurnNo: t.displayTurnNo })), _t(" · 部署")),
      h("span", { class: "rt-usage-line small muted" }, _t("{v1} 用户触发部署 · {v2} · 不调用模型，不产生用量", { v1: rtTime(t.at), v2: rtSha(t.sha) }))) : h("li", {},
      h("span", { class: "rt-usage-turn-head" }, h("strong", {}, _t("第 {v1} 轮", { v1: t.displayTurnNo ?? t.turnNo })), ` · ${RT_TURN[t.status] || t.status}`),
      t.statusReason ? h("span", { class: "rt-usage-line small muted" }, t.statusReason) : null,
      h("span", { class: "rt-usage-line small muted" }, `${rtTime(t.startedAt)} → ${t.endedAt ? rtTime(t.endedAt) : _t("未结束")}`, t.nativeTurnId ? h("span", { class: "mono" }, ` · ${t.nativeTurnId}`) : null))))] : null);
}
/** 各轮列表：对话轮次与用户手动触发的部署轮按显示轮次号排在一起（部署轮也占一个号）。 */
function rtUsageRounds(s) {
  const rounds = (s.deployRounds || []).filter(d => Number.isFinite(d.displayTurnNo)).map(d => ({ ...d, deploy: true }));
  return [...(s.turns || []), ...rounds].sort((a, b) => (a.displayTurnNo ?? a.turnNo) - (b.displayTurnNo ?? b.turnNo));
}

/**
 * 「来源与身份」：原来在桌面「来源」标签页里，标签取消后收进会话信息卡片，默认不展开。
 * 运行环境、宿主机、工作目录等已经在上面的会话信息里，这里只留来源与身份独有的字段。
 */
function rtSourceDetails(v) {
  const s = v.session;
  return h("details", { class: "rt-more-details rt-source-details" },
    h("summary", {}, _t("来源与身份")),
    h("dl", { class: "kv" },
      h("dt", {}, _t("关系")), h("dd", {}, s.sourceMode === "platform-managed" ? _t("平台创建（runtime-native）：权限由原 runtime 与适配层处理，不冒充合约门禁") : _t("已发现的外部历史：只读，不进入任务状态机")),
      h("dt", {}, _t("身份空间")), h("dd", { class: "mono small" }, s.identityScopeId),
      h("dt", {}, _t("宿主机 ID")), h("dd", { class: "mono small" }, s.hostId),
      s.worktree ? [h("dt", {}, "worktree"), h("dd", { class: "small" }, h("span", { class: "mono" }, s.worktree.branch), s.worktree.baseRef && s.worktree.baseCommit ? _t(" · 从 {baseRef} {v2} 切出", { baseRef: s.worktree.baseRef, v2: s.worktree.baseCommit.slice(0, 7) }) : "", s.worktree.removedAt ? _t("（已在归档时删除）") : "")] : null,
      s.nativeParentSessionId ? [h("dt", {}, _t("父会话")), h("dd", { class: "mono small" }, s.nativeParentSessionId)] : null,
      h("dt", {}, _t("创建时间")), h("dd", {}, s.createdAt ? rtTimeWithSource(s.createdAt.at, s.createdAt.source === "platform" ? _t("平台记录") : s.createdAt.source) : _t("未知")),
      h("dt", {}, _t("绑定版本")), h("dd", {}, String(s.bindingRevision)),
      s.nativeFingerprint ? [h("dt", {}, _t("原生核对")), h("dd", { class: "small" }, `${s.nativeFingerprint.value} · ${rtTime(s.nativeFingerprint.checkedAt)}`)] : null),
    s.sourceMode === "platform-managed" && ui.rt.access && ui.rt.access.control ? h("div", { class: "rt-actions" },
      h("button", { type: "button", class: "btn small", onclick: async () => { try { const r = await api(`/api/runtime-sessions/${s.platformSessionId}/backfill`, { method: "POST", body: "{}" }); announce(_t("已从原生记录补读 {added} 条", { added: r.added })); await rtLoadMessages(s.platformSessionId, ui.rt.gen); renderMain(); } catch (e) { ui.rt.error = e.message; renderMain(); } } }, _t("从原生记录补读"))) : null,
    v.resumeCommand ? h("section", { class: "rt-resume" },
      h("h4", {}, _t("在本机终端继续")),
      h("pre", { class: "rt-code" }, h("code", {}, v.resumeCommand)),
      h("div", { class: "rt-actions" },
        rtCopyButton(v.resumeCommand, _t("复制命令"), { class: "btn small", announce: _t("已复制命令") }),
        s.nativeSessionId ? rtCopyButton(s.nativeSessionId, _t("复制原生 ID"), { class: "btn small", announce: _t("已复制原生会话 ID") }) : null),
      h("p", { class: "muted small" }, s.sourceMode === "platform-managed"
        ? _t("在终端里续聊之后，平台下次续聊前会发现原生记录变了，暂停平台写入、补读内容，需要你确认后再恢复。请不要同时在两边运行。")
        : _t("这是只读的外部历史；在终端里继续不会经过平台。"))) : null,
    h("p", { class: "muted small" }, s.worktree ? _t("归档会删除 worktree 和分支，未提交、未合并改动将丢弃；恢复到列表不会恢复代码。会话历史与 runtime 的原生 transcript 保留。") : _t("平台归档只隐藏列表，删除只删平台数据，都不会修改或删除 runtime 的原生 transcript。")));
}
/* ------------------------------ 界面体检：输入框上方窄条 + 底部面板 ------------------------------ */
/**
 * 体检卡固定在「锁定清单」那一刻的位置，会被后面的消息冲走。所以另有一条窄条钉在输入框上方：
 * 进行中显示进度；出结果后变成结果条，保留到用户发下一条消息或手动关闭；流内那张卡正在屏幕里时自动让位。
 * 点窄条打开底部面板（同一份数据，完整矩阵 + 点格子看截图 + 规范逐条结论）。
 */
let rtInspectionTimer = 0;
/** 换会话时清掉上一个会话的窄条状态；卡片渲染（建监听）和同步（读状态）都先经过这里，谁先到都不会丢监听。 */
function rtInspectionScope(sid) {
  const rt = ui.rt;
  if (rt.inspFor === sid) return;
  rt.inspSheet?.dialog?.close();
  rt.inspObserver?.disconnect();
  Object.assign(rt, { inspFor: sid, inspVisible: {}, inspDismissed: {}, inspRoute: {}, inspView: {}, inspSection: {}, inspObserver: null, inspSheet: null });
}
function rtInspectionWatch(section, key) {
  if (typeof IntersectionObserver !== "function") return;
  const rt = ui.rt;
  rtInspectionScope(rtId());
  rt.inspObserver ||= new IntersectionObserver(entries => {
    for (const en of entries) (rt.inspVisible ||= {})[en.target.dataset.inspKey] = en.isIntersecting;
    rtInspectionSync();
  }, { threshold: 0.15 });
  (rt.inspSection ||= {});
  if (rt.inspSection[key] && rt.inspSection[key] !== section) rt.inspObserver.unobserve(rt.inspSection[key]);
  rt.inspSection[key] = section;
  rt.inspObserver.observe(section);
}
function rtInspectionDock(e) {
  const c = e.inspection, open = () => rtInspectionOpen(e.key);
  const n = rtInspectionCounts(c), have = n.shot + n.passed + n.failed;
  if (c.phase !== "done" || !c.result) {
    const bar = h("i", {});
    bar.style.width = `${c.scenarios ? Math.min(100, Math.round(have / c.scenarios * 100)) : 0}%`;
    return h("button", { type: "button", class: "rt-insp-dock is-run", onclick: open, "aria-label": _t("界面体检进行中，已检查 {have} / {scenarios} 个场景，点开查看详情", { have, scenarios: c.scenarios }) },
      h("span", { class: "rt-tc-dot run", "aria-hidden": "true" }, "…"), h("b", {}, _t("体检进行中")),
      h("span", { class: "rt-insp-dock-bar", "aria-hidden": "true" }, bar), h("span", { class: "rt-insp-dock-n" }, `${have}/${c.scenarios}`),
      h("span", { class: "rt-insp-dock-go" }, _t("查看"), h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›")));
  }
  const r = c.result, [tone, glyph, title] = r.stopReason ? ["warn", "!", _t("体检未完成")] : RT_INSPECTION_VERDICT[r.verdict] || RT_INSPECTION_VERDICT.partial;
  const issues = r.findings.Critical + r.findings.Major + r.findings.Minor + r.findings.Suggestion;
  return h("div", { class: `rt-insp-dock is-done is-${tone}` },
    h("button", { type: "button", class: "rt-insp-dock-main", onclick: open, "aria-label": _t("{title}，{issues} 个问题，点开查看详情", { title, issues }) },
      h("span", { class: `rt-tc-dot ${tone}`, "aria-hidden": "true" }, rtGlyph(glyph)), h("b", {}, !r.stopReason && r.verdict === "partial" ? _t("体检完成") : title),
      h("span", { class: "rt-insp-dock-n" }, _t("{issues} 个问题 · {v2} 项未验证", { issues, v2: n.todo + n.shot })),
      h("span", { class: "rt-insp-dock-go" }, _t("查看"), h("span", { class: "rt-fold-caret", "aria-hidden": "true" }, "›"))),
    h("button", { type: "button", class: "rt-insp-dock-x", "aria-label": _t("关闭体检结果条"), onclick: () => { (ui.rt.inspDismissed ||= {})[e.key] = e.recordedAt; rtInspectionSync(); } }, "×"));
}
function rtInspectionSync() {
  const host = document.querySelector(".rt-insp-dock-host");
  if (!host || ui.view !== "rt") { clearInterval(rtInspectionTimer); rtInspectionTimer = 0; return; }
  if (!rtInspectionTimer) rtInspectionTimer = setInterval(rtInspectionSync, 1500);
  const rt = ui.rt, sid = rtId();
  rtInspectionScope(sid);
  const pick = rtInspectionPick(rt.events || [], { dismissed: rt.inspDismissed, visible: rt.inspVisible });
  const sig = pick ? JSON.stringify([pick.key, pick.recordedAt, pick.inspection.phase, pick.inspection.captured]) : "";
  if (host.dataset.sig !== sig) { host.dataset.sig = sig; host.replaceChildren(...(pick ? [rtInspectionDock(pick)] : [])); }
  if (rt.inspSheet) rtInspectionPaintSheet();
}
/** 底部面板：同一份数据的完整版 */
function rtInspectionOpen(key) {
  if (!ui.rt.events.some(x => x.key === key && x.inspection)) return;
  const modal = rtScheduleDialog(_t("界面体检"));
  rtScheduledSheet(modal);
  modal.dialog.classList.add("rt-insp-sheet");
  const state = ui.rt.inspSheet = { key, body: modal.body, dialog: modal.dialog, sig: "" };
  modal.dialog.addEventListener("close", () => { if (ui.rt.inspSheet === state) ui.rt.inspSheet = null; }, { once: true });
  rtInspectionPaintSheet(true);
}
function rtInspectionPaintSheet(force = false) {
  const st = ui.rt.inspSheet;
  if (!st || !st.dialog.isConnected) { ui.rt.inspSheet = null; return; }
  const e = ui.rt.events.find(x => x.key === st.key && x.inspection);
  if (!e) return;
  const sig = JSON.stringify([e.recordedAt, (ui.rt.inspRoute || {})[st.key], (ui.rt.inspView || {})[st.key]]);
  if (!force && sig === st.sig) return;
  st.sig = sig;
  const top = st.body.scrollTop;
  st.body.replaceChildren(...rtInspectionSheetBody(e, rtId(), () => rtInspectionPaintSheet(true)).flat().filter(Boolean)); // 原生 replaceChildren 会把 null 画成文字「null」
  st.body.scrollTop = top;
}
function rtInspectionSheetBody(e, sid, repaint) {
  const c = e.inspection, key = e.key, done = c.phase === "done" && c.result;
  const [tone, glyph, title] = done ? c.result.stopReason ? ["warn", "!", _t("体检未完成")] : RT_INSPECTION_VERDICT[c.result.verdict] || RT_INSPECTION_VERDICT.partial : ["run", "…", _t("体检进行中")];
  const n = rtInspectionCounts(c), have = n.shot + n.passed + n.failed;
  const route = (ui.rt.inspRoute || {})[key] && c.routes.includes(ui.rt.inspRoute[key]) ? ui.rt.inspRoute[key] : c.routes[0];
  const grid = rtInspectionGrid(c, route);
  const viewports = [...new Set(grid.combos.map(k => k.viewport))];
  const vp = (ui.rt.inspView || {})[key] && viewports.includes(ui.rt.inspView[key]) ? ui.rt.inspView[key] : viewports[0];
  const themes = [...new Set(grid.combos.filter(k => k.viewport === vp).map(k => k.theme))];
  const shotButton = (x, label) => {
    const [glyphC, text] = RT_INSPECTION_CELL[x.s];
    const inner = [h("i", { "aria-hidden": "true" }, rtGlyph(glyphC)), h("span", {}, x.shot ? _t("{text} · 看截图", { text }) : text)];
    return x.shot && typeof openFilePreview === "function"
      ? h("button", { type: "button", class: `rt-insp-big is-${x.s} is-link`, "aria-label": _t("{label}，点击查看截图", { label }), onclick: ev => void openFilePreview({ path: x.shot }, { sessionId: sid }, ev.currentTarget) }, ...inner)
      : h("span", { class: `rt-insp-big is-${x.s}`, "aria-label": label }, ...inner);
  };
  const matrix = h("div", { class: "rt-insp-bigmatrix", role: "table", "aria-label": vp ? _t("{route} {v2} 宽度检查矩阵", { route, v2: vp.split("x")[0] }) : _t("{route} 检查矩阵（无尺寸记录）", { route }) },
    h("div", { class: "rt-insp-bigrow is-head", "aria-hidden": "true" }, h("span", {}), ...themes.map(t => h("span", {}, t === "dark" ? _t("夜间") : _t("浅色")))),
    ...grid.states.map(st => h("div", { class: "rt-insp-bigrow", role: "row" },
      h("span", { class: "rt-insp-bigname", role: "rowheader" }, RT_INSPECTION_STATES[st] || st),
      ...themes.map(t => { const x = grid.cell(vp, t, st) || { s: "na", viewport: vp, theme: t, state: st, route }; return shotButton(x, rtInspectionCellLabel(x, route)); }))));
  const vpTabs = viewports.length > 1 ? h("div", { class: "rt-insp-tabs is-seg", role: "tablist", "aria-label": _t("屏幕宽度") }, ...viewports.map(v => h("button", {
    type: "button", role: "tab", class: `rt-insp-tab${v === vp ? " is-on" : ""}`, "aria-selected": String(v === vp), onclick: () => { (ui.rt.inspView ||= {})[key] = v; repaint(); }
  }, _t("{v1} 宽", { v1: v.split("x")[0] })))) : null;
  const ruleList = RT_INSPECTION_RULE_GROUPS.map(([name, test]) => ({ name, items: (c.ruleItems || []).filter(r => test(r.id)) })).filter(g => g.items.length)
    .map(g => h("section", { class: "rt-insp-rulelist" }, h("h4", {}, `${g.name}（${g.items.length}）`),
      h("ul", {}, ...g.items.map(r => h("li", { class: `is-${r.s}` }, h("i", { class: `rt-insp-block is-${r.s}`, "aria-hidden": "true" }), h("span", { class: "rt-insp-rulename2" }, `${r.id} ${r.title}`), h("em", {}, RT_INSPECTION_CELL[r.s]?.[1] || r.s))))));
  return [
    h("div", { class: "rt-tc-status" }, h("span", { class: `rt-tc-dot ${tone}`, "aria-hidden": "true" }, rtGlyph(glyph)), h("b", { class: `rt-tc-state ${tone}` }, title),
      h("span", { class: "rt-tc-meta" }, _t("· 按勾选范围 · 已检查 {have} / {scenarios} 个场景", { have, scenarios: c.scenarios })), h("span", { class: "rt-tc-badge" }, _t("平台核对"))),
    rtInspectionLegend(c),
    ...(done ? rtInspectionResult(c, sid, { all: true }) : []),
    h("h3", { class: "rt-insp-h" }, _t("检查矩阵")),
    rtInspectionTabs(c, key, route, repaint), vpTabs, matrix,
    h("h3", { class: "rt-insp-h" }, _t("规范逐条结论")), done ? null : h("p", { class: "rt-insp-hint" }, _t("规范结论在出报告后定格，现在都是待核对")),
    ...ruleList,
    c.excluded.length ? h("section", { class: "rt-insp-rulelist" }, h("h4", {}, _t("本次不检查的页面（{length}）", { length: c.excluded.length })),
      h("ul", { class: "rt-insp-exlist" }, ...c.excluded.map(x => h("li", {}, h("code", {}, x.route), h("span", {}, x.reason || _t("未写原因")))))) : null
  ];
}

function rtDetailCenter() {
  const id = rtId();
  const v = ui.rt.view;
  // 本机磁盘只存消息，没有轮次摘要。核对期间别先露出原文，离线或失败仍可读本机记录。
  if (ui.rt.syncing && !ui.rt.syncError && !ui.rt.viewError && !rtOutgoing(id) &&
      (v ? rtDigestActive(id) && ui.rt.messagesFor !== id && !ui.rt.events.length :
        id !== RT_SERVICE_ID && rtReplyView() === "digest")) return rtDetailLoading(true);
  if (!v && ui.rt.diskDisplay && typeof sessionDiskPanel === 'function') return sessionDiskPanel({kind:'rt',id},ui.rt.diskDisplay);
  if (!v) return rtDetailLoading();
  const panel = rtTranscript(v);
  const center = h("section", { class: "rt-center", "aria-label": _t("会话内容"), "data-ro": String(!!v.readOnly) },
    rtHead(v),
    sessionSyncNote(ui.rt, () => refresh({ main: true, force: true, global: false }), "rt-sync"),
    h("p", { id: "rt-conn", class: "rt-banner warn", hidden: !ui.rt.conn, role: "status" }, ui.rt.conn || ""),
    v.readOnlyReason ? h("div", { class: "rt-banner warn", role: "note" }, v.readOnlyReason,
      v.session.conflict ? [" ", h("span", { class: "small muted" }, _t("证据：{evidence}；发现于 {v2}", { evidence: v.session.conflict.evidence, v2: rtTime(v.session.conflict.detectedAt) }))] : null) : null,
    panel,
    rtApprovals(v),
    // 界面体检进行中 / 刚出结果时，输入框上方的窄条（内容由 rtInspectionSync 维护，不进输入区重绘）
    h("div", { class: "rt-insp-dock-host" }),
    rtComposer(v));
  sessionReadingBars(center);
  queueMicrotask(() => rtInspectionSync());
  // panel 随当前 center 生命周期释放，不跨会话保留 DOM。
  center.rtSoftSignature = JSON.stringify([v, ui.rt.statusConfirmed, ui.rt.busy, ui.rt.error, ui.rt.flash, ui.rt.deploy]);
  // 首次软重绘时输入区只有「状态已核对」变了的话，也能原地改状态
  center.rtComposerSignature = rtComposerSignature(v);
  return center;
}




/**
 * 轮次胶囊 + 轮次目录：消息区上沿正中的一颗小玻璃胶囊，是会话详情里按「轮」定位的唯一入口（替代原来右缘的点状导轨）。
 * 一轮 = 用户亲手发的一条消息及它引出的全部回复（平台自动消息不算新一轮）。状态属于这一个消息区，不会串到别的会话。
 * - 只有一轮：首条消息滚出首屏后才出现，显示「第 1 轮」；
 * - 有多轮：一直显示屏幕里读到的那一轮，‹ › 直接定位到相邻轮次的用户消息（历史没加载就先加载）；
 * - 点胶囊里的「第 N 轮」展开轮次目录：每轮一行（轮次号 + 用户消息），部署结果是缀在所属那一轮下面的状态行（不新增轮次、不占轮次号），点哪行去哪；
 * - 胶囊最右一直有一个只有图标的「回到本轮顶部」，定位到当前这一轮的用户消息；收起原始回复走这一轮摘要卡上的收起入口。
 */
const RT_PHASE_STATUS_LABEL = {
  pending: _t("待做"),
  in_progress: _t("进行中"),
  waiting_confirmation: _t("等待确认"),
  waiting_external: _t("等待外部条件"),
  ready_to_deploy: _t("待部署"),
  done: _t("已完成"),
  deferred: _t("已暂缓"),
  skipped: _t("已跳过"),
  handed_off: _t("已转新会话")
};
function rtPhaseLeaves(plan) {
  if (!plan || !Array.isArray(plan.phases)) return [];
  const out = [];
  for (const p of plan.phases) {
    if (Array.isArray(p.children) && p.children.length) out.push(...p.children);
    else out.push(p);
  }
  return out;
}
function rtPhaseOpen(p) {
  return ["pending", "in_progress", "ready_to_deploy", "waiting_external", "waiting_confirmation"].includes(p.status);
}
function rtPhaseRemaining(plan) {
  return rtPhaseLeaves(plan).filter(rtPhaseOpen);
}
function rtPhaseNext(plan) {
  const leaves = rtPhaseLeaves(plan);
  return leaves.find(p => p.status === "in_progress") || leaves.find(p => p.status === "pending") || null;
}
function rtPhaseStats(plan) {
  const leaves = rtPhaseLeaves(plan);
  let done = 0, remaining = 0;
  for (const p of leaves) {
    if (p.status === "done") done++;
    else if (rtPhaseOpen(p)) remaining++;
  }
  const activeScope = done + remaining;
  const denom = Math.max(activeScope, leaves.length, 1);
  return { total: leaves.length, done, remaining, activeScope, pct: Math.round((done / denom) * 100) };
}
function rtPhaseContinuePrompt(phase) {
  const note = phase.note ? `（${phase.note}）` : "";
  return phase.status === "in_progress"
    // i18n-ok: 发出的消息与服务端快捷回复（quick-replies.ts）同一原文
    ? `按原计划继续推进当前阶段「${phase.title}」${note}，已完成的部分不用重做。`
    // i18n-ok: 同上
    : `按原计划开始下一阶段「${phase.title}」${note}。`;
}
function rtPhaseStatusTone(status) {
  if (status === "done") return "ok";
  if (status === "in_progress" || status === "ready_to_deploy") return "accent";
  return "";
}
async function rtApplyPhaseEdit(sessionId, edit) {
  const res = await api(`/api/runtime-sessions/${encodeURIComponent(sessionId)}/phase-plan`, {
    method: "PATCH",
    body: JSON.stringify(edit)
  });
  if (res && res.session && ui.rt.view?.session?.platformSessionId === sessionId) {
    ui.rt.view.session = res.session;
    document.querySelector(".rt-round-nav")?.rtSyncPhase?.();
    if (document.querySelector(".rt-center") && typeof rtRenderSoft === "function") rtRenderSoft();
  }
  return res?.session || null;
}

/** 方案 B 底部实色抽屉：查看全部阶段与 2A/2B/2C 子阶段，一键继续或手动修正状态。 */
function rtOpenPhasePlanSheet(sessionId) {
  const s = ui.rt.view?.session;
  if (!s || s.platformSessionId !== sessionId || !s.phasePlan) return;
  const titleId = `rt-phase-sheet-title-${sessionId}`;
  const dialog = h("dialog", { class: "rt-phase-dialog", closedby: "any", "aria-labelledby": titleId });
  let busy = false;
  const canControl = !!ui.rt.access?.control && !s.archived && s.sourceMode === "platform-managed";

  const renderContent = () => {
    const cur = ui.rt.view?.session;
    const plan = cur?.platformSessionId === sessionId ? cur.phasePlan : null;
    if (!plan || !plan.phases?.length) { dialog.close(); return; }
    const stats = rtPhaseStats(plan);
    const next = rtPhaseNext(plan);
    const runEdit = async (edit, msg) => {
      if (busy) return;
      busy = true; renderContent();
      try {
        await rtApplyPhaseEdit(sessionId, edit);
        if (msg) announce(msg);
      } catch (err) {
        announce(err?.message || _t("阶段状态更新失败"));
      } finally {
        busy = false;
        if (dialog.isConnected) renderContent();
      }
    };
    const sendPhase = (phase) => {
      dialog.close();
      if (typeof rtComposer === "function" && ui.rt.view) {
        void rtComposer(ui.rt.view, rtPhaseContinuePrompt(phase), { quickReply: true });
      }
    };
    const renderLeafNote = (p) => {
      let note = p.note;
      if (note && p.status === "done") {
        // 只去掉独立的旧状态短句，保留验收事实和原始备注，恢复待做时仍可查看。
        note = note.trim()
          .replace(/(^|[。!！\n])\s*待(?:提交)?部署[ \t]*(?:[，,；;。.!！\n]|$)/g, "$1")
          .replace(/[，,；;]\s*待(?:提交)?部署[ \t]*(?=[，,；;。.!！\n]|$)/g, "")
          .trim();
      }
      return note ? h("div", { class: "rt-phase-note" }, note) : null;
    };
    const renderLeafActions = (p) => {
      if (!canControl) return null;
      const actionable = p.status === "pending" || p.status === "in_progress";
      const isNext = next && next.id === p.id;
      if (rtPhaseOpen(p)) {
        const actionLabel = p.status === "pending" && !isNext ? _t("提前开始") : _t("继续此阶段");
        return h("div", { class: "rt-phase-actions" },
          actionable && h("button", {
            type: "button", class: isNext ? "rt-phase-btn primary" : "rt-phase-btn",
            "aria-label": `${actionLabel} ${p.title}`, disabled: busy, onclick: () => sendPhase(p)
          }, actionLabel),
          h("button", { type: "button", class: "rt-phase-btn", disabled: busy, onclick: () => void runEdit({ action: "set-status", phaseId: p.id, status: "done" }, _t("已将「{title}」标为已完成", { title: p.title })) }, _t("标完成")),
          h("button", { type: "button", class: "rt-phase-btn", disabled: busy, onclick: () => void runEdit({ action: "set-status", phaseId: p.id, status: "deferred" }, _t("已将「{title}」标为暂不做", { title: p.title })) }, _t("暂不做")));
      }
      return h("div", { class: "rt-phase-actions" },
        h("button", { type: "button", class: "rt-phase-btn", disabled: busy, onclick: () => void runEdit({ action: "set-status", phaseId: p.id, status: "pending" }, _t("已恢复「{title}」为待做", { title: p.title })) }, _t("恢复待做")));
    };

    const items = plan.phases.map(p => {
      const hasKids = Array.isArray(p.children) && p.children.length > 0;
      const isNext = !hasKids && next && next.id === p.id;
      const muted = p.status === "deferred" || p.status === "skipped" || p.status === "handed_off";
      const tone = isNext ? "accent" : rtPhaseStatusTone(p.status);
      const badgeText = isNext && p.status === "pending" ? _t("下一阶段") : (RT_PHASE_STATUS_LABEL[p.status] || p.status);
      return h("li", { class: `rt-phase-item${isNext ? " is-active" : ""}${muted ? " is-muted" : ""}`, "data-phase-id": p.id },
        h("div", { class: "rt-phase-row" },
          h("span", { class: `rt-phase-dot${tone ? ` ${tone}` : ""}`, "aria-hidden": "true" }),
          h("span", { class: "rt-phase-name" }, p.title),
          h("span", { class: `rt-phase-badge${tone ? ` ${tone}` : ""}` }, badgeText)),
        !hasKids && renderLeafNote(p),
        hasKids ? h("ul", { class: "rt-phase-children" }, ...p.children.map(c => {
          const cNext = next && next.id === c.id;
          const cTone = cNext ? "accent" : rtPhaseStatusTone(c.status);
          const cLabel = cNext && c.status === "pending" ? _t("下一阶段") : (RT_PHASE_STATUS_LABEL[c.status] || c.status);
          return h("li", { class: "rt-phase-child", "data-phase-id": c.id },
            h("div", { class: "rt-phase-child-main" },
              h("span", { class: `rt-phase-dot${cTone ? ` ${cTone}` : ""}`, "aria-hidden": "true" }),
              h("span", { class: "rt-phase-child-name" }, c.title),
              h("span", { class: `rt-phase-badge${cTone ? ` ${cTone}` : ""}` }, cLabel)),
            renderLeafNote(c),
            renderLeafActions(c));
        })) : renderLeafActions(p));
    });

    dialog.replaceChildren(
      h("div", { class: "rt-phase-sheet" },
        h("div", { class: "rt-phase-sheet-head" },
          h("div", {},
            h("h2", { class: "rt-phase-sheet-title", id: titleId }, _t("阶段进度 · {done}/{v2}", { done: stats.done, v2: Math.max(stats.activeScope, stats.total) })),
            plan.goal ? h("div", { class: "rt-phase-sub" }, plan.goal) : null),
          h("button", { type: "button", class: "rt-phase-close", "aria-label": _t("关闭阶段清单"), onclick: () => dialog.close() }, "×")),
        h("ul", { class: "rt-phase-list" }, ...items)));
  };

  renderContent();
  rtOpenModalDialog(dialog);
}

/** 方案 B 归档前抽屉：有未完成阶段时，支持逐项勾选需要转入待办的剩余阶段再归档。 */
function rtOpenArchivePhaseSheet(session, entry, btn) {
  const remaining = rtPhaseRemaining(session.phasePlan);
  if (!remaining.length) return rtArchive(entry, true, btn);
  const titleId = `rt-archive-phase-title-${session.platformSessionId}`;
  const dialog = h("dialog", { class: "rt-phase-dialog", closedby: "any", "aria-labelledby": titleId });
  const selectedIds = new Set(remaining.map(p => p.id));
  let submitting = false;

  const renderContent = () => {
    const rows = remaining.map(p => {
      const checked = selectedIds.has(p.id);
      const tone = p.status === "in_progress" || p.status === "ready_to_deploy" ? "accent" : "";
      const cb = h("input", { type: "checkbox", checked, disabled: submitting, onchange: () => {
        if (cb.checked) selectedIds.add(p.id); else selectedIds.delete(p.id);
        renderContent();
      } });
      return h("label", { class: "rt-phase-check-row" },
        cb,
        h("span", { class: "rt-phase-name" }, p.title),
        h("span", { class: `rt-phase-badge${tone ? ` ${tone}` : ""}` }, RT_PHASE_STATUS_LABEL[p.status] || p.status));
    });
    const count = selectedIds.size;
    const transferAndArchive = async () => {
      if (submitting) return;
      submitting = true; renderContent();
      const chosen = remaining.filter(p => selectedIds.has(p.id));
      let created = 0;
      const prefix = session.phasePlan?.goal || session.title || _t("多阶段任务");
      try {
        for (const p of chosen) {
          const text = `${prefix}：${p.title}${p.note ? `（${p.note}）` : ""}`;
          await api("/api/notes", { method: "POST", body: JSON.stringify({ kind: "todo", text }) });
          created++;
        }
        if (created > 0) announce(_t("已将 {created} 个未完成阶段转入待办", { created }));
        dialog.close();
        await rtArchive(entry, true, btn);
      } catch (err) {
        submitting = false;
        announce(err?.message || _t("转入待办失败，未归档"));
        if (dialog.isConnected) renderContent();
      }
    };
    dialog.replaceChildren(
      h("div", { class: "rt-phase-sheet" },
        h("div", { class: "rt-phase-sheet-head" },
          h("h2", { class: "rt-phase-sheet-title", id: titleId }, _t("归档前确认剩余阶段")),
          h("button", { type: "button", class: "rt-phase-close", "aria-label": _t("取消归档"), disabled: submitting, onclick: () => dialog.close() }, "×")),
        h("p", { class: "rt-phase-sub rt-phase-desc" }, _t("勾选需要保留到待办的未完成阶段（默认全选）：")),
        h("div", { class: "rt-phase-list" }, ...rows),
        h("div", { class: "rt-phase-foot" },
          h("button", { type: "button", class: "rt-phase-foot-btn primary", disabled: submitting || count === 0, onclick: () => void transferAndArchive() },
            submitting ? _t("正在转入待办…") : _t("转入待办并归档（{count} 项）", { count })),
          h("div", { class: "rt-phase-foot-row" },
            h("button", { type: "button", class: "rt-phase-foot-btn", disabled: submitting, onclick: () => { dialog.close(); void rtArchive(entry, true, btn); } }, _t("仅归档不转")),
            h("button", { type: "button", class: "rt-phase-foot-btn", disabled: submitting, onclick: () => dialog.close() }, _t("先不归档"))))));
  };

  renderContent();
  rtOpenModalDialog(dialog);
}

/** 详情页归档入口：有未完成阶段时先弹出勾选抽屉防烂尾；其余情况直接归档。 */
function rtRequestArchive(entry, archived, btn) {
  const s = ui.rt.view?.session;
  if (archived && s && s.platformSessionId === entry.id && rtPhaseRemaining(s.phasePlan).length > 0) {
    rtOpenArchivePhaseSheet(s, entry, btn);
    return;
  }
  return rtArchive(entry, archived, btn);
}

const rtDetailCleanups = new Set();
function rtDisposeMessageNavigators() {
  for (const dispose of [...rtDetailCleanups]) dispose();
}
/** 浮层竖向胶囊不占据消息区顶部，定位用户消息时只留轻量上边距。 */
const RT_ROUND_NAV_GAP = 16;
// 离底部不到这个距离就算滚到底（与消息区贴底判定一致）
const RT_ROUND_NAV_END_GAP = 40;
const RT_ROUND_NAV_POS_KEY = "pi-agent:rt-round-nav-pos:v1";
const RT_ROUND_NAV_DRAG_PX = 6;
let rtRoundNavPosMem = null;
function rtReadRoundNavPos() {
  try {
    const raw = localStorage.getItem(RT_ROUND_NAV_POS_KEY);
    if (!raw) return { side: "right", yRatio: 0.5 };
    const parsed = JSON.parse(raw);
    return {
      side: parsed?.side === "left" ? "left" : "right",
      yRatio: Number.isFinite(parsed?.yRatio) ? Math.min(1, Math.max(0, parsed.yRatio)) : 0.5
    };
  } catch {
    return rtRoundNavPosMem ? { ...rtRoundNavPosMem } : { side: "right", yRatio: 0.5 };
  }
}
function rtWriteRoundNavPos(pos) {
  const next = {
    side: pos.side === "left" ? "left" : "right",
    yRatio: Math.round(Math.min(1, Math.max(0, pos.yRatio)) * 1000) / 1000
  };
  rtRoundNavPosMem = next;
  try { localStorage.setItem(RT_ROUND_NAV_POS_KEY, JSON.stringify(next)); } catch {}
}
/** 轮次目录里文件胶囊的类型小标签 */
const RT_ROUND_FILE_TYPES = { image: _t("图片"), html: _t("网页"), md: "MD", pdf: "PDF" };
/** 一轮的文件胶囊：一行，放不下左右滑；同一轮里重名的按出现先后补「（2）」区分 */
function rtRoundDirFiles(files, roundNo, onOpen) {
  const seen = new Map();
  return h("div", { class: "rt-round-dir-files", role: "list", "aria-label": _t("第 {v1} 轮的文件", { v1: roundNo }) },
    files.map(file => {
      const count = (seen.get(file.name) || 0) + 1;
      seen.set(file.name, count);
      const name = count > 1 ? `${file.name}（${count}）` : file.name;
      const type = RT_ROUND_FILE_TYPES[file.kind] || _t("文件");
      return h("div", { role: "listitem", class: "rt-round-dir-file-item" },
        h("button", { type: "button", class: "rt-round-dir-file", "data-file-kind": file.kind, title: file.path, "aria-label": _t("预览 {type}：{name}", { type, name }), onclick: () => onOpen(file) },
          h("span", { class: "rt-round-dir-file-type", "aria-hidden": "true" }, type),
          h("span", { class: "rt-round-dir-file-name" }, name)));
    }));
}
/**
 * 全量轮次索引按会话记在模块里：整页重绘（往上翻自动续读更早记录、状态刷新等）会重建胶囊，
 * 新胶囊直接沿用上次的索引，不再按「当前窗口里那几十条」从 1 重新数，胶囊不会从第 5 轮闪成第 2 轮再跳回来。
 */
const rtRoundIndexCache = new Map();
/** 重绘前开着的轮次目录（会话 id + 列表滚动位置）：新胶囊建好后接着打开 */
let rtRoundDirReopen = null;
const RT_ROUND_INDEX_CACHE_MAX = 20;
function rtRoundNav(box) {
  let disposed = false;
  const id = rtId(), gen = ui.rt.gen;
  const cached = rtRoundIndexCache.get(id);
  const from = rtUpgradeSource(ui.rt.view?.session);
  let prelude = cached?.prelude || [];
  let index = cached?.items || [], items = [], rounds = [], signature = "", selected = null, frame = 0, jump = 0;
  // 从目录 / 上下轮跳过去的那一轮：贴底时它滚不到顶也仍算当前轮（离开底部后清掉）
  let pinned = null;
  let firstSeq = cached?.firstSeq, lastSeq = cached?.lastSeq, loading = false, pending = null, flight = false;
  let railExpanded = false;
  let dockPos = rtReadRoundNavPos();
  let drag = null, snapTimer = 0, snapEndHandler = null, suppressClick = false, observedWrap = null;
  // 索引就绪（或读取失败、只能按已加载消息编号）之前，窗口前面还有没加载的历史时轮次号不可信：先不显示轮次格
  let indexSettled = !!cached;
  const status = h("span", { class: "sr-only", role: "status" });
  const navStatus = h("span", { class: "sr-only", role: "status", "aria-live": "polite" });
  const list = h("div", { class: "rt-round-dir-list", id: `rt-round-dir-${id}` });
  // 轮次目录：页面级浮层（原生 dialog，PC 从消息区左沿铺到右侧、手机全屏）；每轮下面挂这一轮产出的文件胶囊
  const dirTitleId = `rt-round-dir-title-${id}`;
  const dirSub = h("div", { class: "rt-round-dir-head-sub" });
  const panel = h("dialog", { class: "rt-round-dir", closedby: "any", "aria-labelledby": dirTitleId },
    h("div", { class: "rt-round-dir-head" },
      h("div", { class: "rt-round-dir-head-text" },
        h("h2", { class: "rt-round-dir-head-title", id: dirTitleId }, _t("轮次目录")), dirSub),
      h("button", { type: "button", class: "rt-phase-close", "aria-label": _t("关闭轮次目录"), onclick: () => open(false) }, "×")),
    list, status);
  rtAttachLightDismiss(panel);
  // 每轮的文件：目录展开时才向服务端要（带 files=1），按轮次 key 记着；会话切回来先用上次的
  let filesByKey = cached?.files || null, filesFlight = false;
  // 方案 B：阶段进度格（无 phasePlan 自动隐藏）
  const planNum = h("span", { class: "rt-vnav-plan-num" }, "0/0");
  const planFill = h("span", { class: "rt-vnav-plan-fill" });
  const planBtn = h("button", {
    type: "button", class: "rt-round-nav-plan", hidden: true, "aria-haspopup": "dialog",
    onclick: () => rtOpenPhasePlanSheet(id)
  }, planNum, h("span", { class: "rt-vnav-plan-bar", "aria-hidden": "true" }, planFill));
  const planSep = h("span", { class: "rt-vnav-sep", role: "separator", "aria-orientation": "horizontal", hidden: true });
  // 可收折上半组：上一轮 + 轮次开始
  const prev = h("button", { type: "button", class: "rt-round-nav-step", "aria-label": _t("上一轮"), title: _t("上一轮"), onclick: () => step(-1) },
    rtMiniIcon(["m6 15 6-6 6 6"], { size: 16 }));
  const top = h("button", { type: "button", class: "rt-round-nav-top", "aria-label": _t("轮次开始"), title: _t("回到本轮开始"), onclick: () => {
    const round = rounds.find(r => r.key === selected) || rounds[0];
    if (round) choose(round);
  } }, rtMiniIcon(["M6 4h12", "M12 20V9", "m7 13 5-5 5 5"], { size: 16 }));
  const topGroup = h("div", { class: "rt-vnav-group", hidden: true }, prev, top);
  // 中间 N 轮主格：收起态点按展开 6 项竖向导轨，展开态点按开关轮次目录
  const labelText = h("span", {});
  const label = h("button", {
    type: "button", class: "rt-round-nav-label", "aria-haspopup": "true", "aria-expanded": "false", "aria-controls": list.id,
    onclick: () => {
      if (!railExpanded) { setRailExpanded(true); return; }
      if (rounds.length > 1) open(!panel.open);
      else setRailExpanded(false);
    }
  }, labelText);
  // 可收折下半组：轮次末尾 + 下一轮
  const bottom = h("button", { type: "button", class: "rt-round-nav-bottom", "aria-label": _t("轮次末尾"), title: _t("跳到本轮末尾"), onclick: () => jumpRoundEnd() },
    rtMiniIcon(["M6 20h12", "M12 4v11", "m7 11 5 5 5-5"], { size: 16 }));
  const next = h("button", { type: "button", class: "rt-round-nav-step", "aria-label": _t("下一轮"), title: _t("下一轮"), onclick: () => step(1) },
    rtMiniIcon(["m6 9 6 6 6-6"], { size: 16 }));
  const botGroup = h("div", { class: "rt-vnav-group", hidden: true }, bottom, next);

  const bar = h("div", { class: "rt-round-nav-bar", role: "toolbar", "aria-orientation": "vertical", "aria-label": _t("阶段进度与轮次导航，可拖动或按 Alt 加方向键移动位置") },
    planBtn, planSep, topGroup, label, botGroup);
  const nav = h("div", { class: "rt-round-nav", hidden: true, "data-dock": dockPos.side }, bar, panel, navStatus);
  const current = () => !disposed && box.isConnected && rtId() === id && ui.rt.gen === gen;
  const rememberIndex = () => {
    rtRoundIndexCache.delete(id);
    rtRoundIndexCache.set(id, { items: index, prelude, firstSeq, lastSeq, files: filesByKey });
    if (rtRoundIndexCache.size > RT_ROUND_INDEX_CACHE_MAX) rtRoundIndexCache.delete(rtRoundIndexCache.keys().next().value);
  };
  const rowFor = key => box.querySelector(`.rt-row[data-ev-key="${CSS.escape(key)}"]`);
  const gap = () => RT_ROUND_NAV_GAP;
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
    const minX = insetL;
    const maxX = Math.max(minX, wr.width - insetR - bw);
    const minY = insetY;
    const maxY = Math.max(minY, wr.height - insetY - bh);
    return { wrap, wr, bw, bh, insetL, insetR, insetY, minX, maxX, minY, maxY };
  };
  const cancelSnap = () => {
    if (snapTimer) { clearTimeout(snapTimer); snapTimer = 0; }
    if (snapEndHandler) { nav.removeEventListener("transitionend", snapEndHandler); snapEndHandler = null; }
    nav.classList.remove("is-snapping");
  };
  /** PC 上浮层从消息区左沿铺到屏幕右侧（盖住右侧信息栏）；手机全屏由样式处理 */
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
    const top = m.minY + dockPos.yRatio * (m.maxY - m.minY);
    commitDocked(m, top);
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
    const nextVal = !!value && rounds.length > 0;
    if (nextVal === railExpanded) return;
    railExpanded = nextVal;
    topGroup.hidden = !railExpanded;
    botGroup.hidden = !railExpanded;
    nav.classList.toggle("is-expanded", railExpanded);
    label.classList.toggle("is-active", railExpanded);
    if (!railExpanded) open(false);
    applyPosition();
    syncOutsideListener();
  };
  const open = value => {
    if (!!value === panel.open) return;
    if (!value) { panel.close(); return; }
    // 留在胶囊里、用 showModal 进顶层：不被消息区和侧栏压住，也不用另挂到 body
    if (typeof panel.showModal === "function") panel.showModal(); else panel.setAttribute("open", "");
    label.setAttribute("aria-expanded", "true");
    nav.classList.add("is-open");
    // 只在目录开着时跟窗口尺寸走；关着时不占 window 监听
    window.addEventListener("resize", placeDir);
    placeDir();
    reveal();
    loadFiles();
    syncOutsideListener();
  };
  panel.addEventListener("close", () => {
    window.removeEventListener("resize", placeDir);
    label.setAttribute("aria-expanded", "false");
    nav.classList.remove("is-open");
    syncOutsideListener();
  });
  /** 带文件的索引：目录每次展开都重读一次（新产出的文件马上能看到），同一时刻只有一个请求 */
  const loadFiles = () => {
    if (filesFlight) return;
    filesFlight = true;
    void api(`/api/runtime-sessions/${encodeURIComponent(id)}/message-index?files=1`).then(result => {
      if (!current() || !Array.isArray(result.items)) return;
      filesByKey = Object.fromEntries(result.items.filter(item => item.files?.length).map(item => [item.key, item.files]));
      index = result.items.map(({ files, ...item }) => item);
      firstSeq = result.firstSeq; lastSeq = result.lastSeq; indexSettled = true;
      rememberIndex();
      schedule();
    }).catch(() => {}).finally(() => { filesFlight = false; });
  };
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
    rtWriteRoundNavPos(dockPos);
    nav.dataset.dock = nextSide;
    navStatus.textContent = nextSide !== prevSide
      ? (nextSide === "left" ? _t("导航胶囊已停靠左侧") : _t("导航胶囊已停靠右侧"))
      : _t("已调整导航胶囊位置");
    nav.classList.remove("is-dragging");
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reduced || Math.hypot(targetX - x, clampedY - y) < 1) {
      commitDocked(m, clampedY);
      return;
    }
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
      if (latest) commitDocked(latest, latest.minY + dockPos.yRatio * (latest.maxY - latest.minY));
      else cancelSnap();
    };
    snapEndHandler = ev => {
      if (ev.target !== nav || ev.propertyName !== "transform") return;
      finishSnap();
    };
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
    const originX = nr.left - m.wr.left;
    const originY = nr.top - m.wr.top;
    drag = { id: ev.pointerId, startX: ev.clientX, startY: ev.clientY, originX, originY, x: originX, y: originY, dragging: false };
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
  };
  const onPointerMove = ev => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dx = ev.clientX - drag.startX;
    const dy = ev.clientY - drag.startY;
    if (!drag.dragging) {
      if (Math.hypot(dx, dy) < RT_ROUND_NAV_DRAG_PX) return;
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
    if (cancelled) {
      nav.classList.remove("is-dragging");
      applyPosition();
      return;
    }
    snapToEdge(currentDrag.x, currentDrag.y);
  };
  const onPointerUp = ev => finishPointer(ev, false);
  const onPointerCancel = ev => finishPointer(ev, true);
  bar.addEventListener("pointerdown", onPointerDown);
  nav.addEventListener("click", ev => {
    if (suppressClick && ev.detail !== 0) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      suppressClick = false;
    }
  }, true);
  const dirItems = () => [...list.querySelectorAll(".rt-round-dir-item")];
  const reveal = () => {
    const entry = dirItems().find(n => n.dataset.key === selected);
    if (!entry) return;
    const offset = entry.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    list.scrollTop = Math.max(0, offset - (list.clientHeight - entry.offsetHeight) / 2);
  };
  const numberOf = new Map();
  const mark = key => {
    selected = key;
    for (const node of dirItems()) {
      const active = node.dataset.key === key;
      node.classList.toggle("active", active);
      if (active) node.setAttribute("aria-current", "location"); else node.removeAttribute("aria-current");
    }
    paint();
    if (panel.open) reveal();
  };
  // 合并快速连点：只保留最后一个目标，同一时刻最多一个历史读取在途
  const choose = item => {
    open(false);
    mark(item.key); pending = item; ++jump;
    if (flight) return;
    void (async () => {
      flight = true;
      while (pending && current()) { const target = pending; pending = null; await locate(target, jump); }
      flight = false;
    })();
  };
  const step = dir => {
    const i = rounds.findIndex(r => r.key === selected);
    const target = rounds[i + dir];
    if (target) choose(target);
  };
  const jumpRoundEnd = () => {
    open(false);
    const i = rounds.findIndex(r => r.key === selected);
    if (i < 0) return;
    const nextRound = rounds[i + 1];
    if (!nextRound) {
      box.scrollTop = box.scrollHeight;
      ui.rt.atBottom = true;
      ui.rt.reading = sessionReadingCapture(box, true);
      rtPatchNewCount();
      return;
    }
    const rows = [...box.querySelectorAll("[data-ev-seq], [data-prelude-seq]")].filter(r => r.dataset.preludeSeq
      ? !nextRound.prelude || Number(r.dataset.preludeSeq) < nextRound.seq
      : !nextRound.prelude && Number(r.dataset.evSeq) < nextRound.seq);
    const endRow = rows.at(-1);
    if (endRow) {
      ui.rt.atBottom = false;
      const boxRect = box.getBoundingClientRect();
      const rowRect = endRow.getBoundingClientRect();
      box.scrollTop += (rowRect.bottom - boxRect.bottom) + RT_ROUND_NAV_GAP;
      ui.rt.reading = sessionReadingCapture(box, false);
      rtPatchNewCount();
    } else {
      choose(nextRound);
    }
  };
  const locate = async (item, request) => {
    mark(item.key);
    box.rtNavigating = true;
    try {
      if (!rowFor(item.key)) {
        loading = true; status.textContent = _t("正在定位消息…");
        if (item.prelude) {
          await rtLoadUpgradePrelude(from, item.seq, () => current() && request === jump);
          if (!current() || request !== jump) return;
        }
        const after = item.prelude ? 0 : item.seq - 1;
        const page = await api(`/api/runtime-sessions/${encodeURIComponent(id)}/messages?after=${after}&limit=100`);
        if (!current() || request !== jump) return;
        if (!page.events?.length || (!item.prelude && !page.events.some(e => e.key === item.key))) throw new Error(_t("消息已不可用"));
        if (typeof sessionSyncResetWindow === "function") sessionSyncResetWindow({ kind: "rt", id });
        ui.rt.events = page.events; ui.rt.hasMoreBefore = !item.prelude && (firstSeq == null || page.events[0].seq > firstSeq);
        ui.rt.trimmedTail = page.hasMoreAfter; ui.rt.total = page.total; ui.rt.atBottom = false;
        ui.rt.panelRevision = (ui.rt.panelRevision || 0) + 1;
        rtRerenderTranscript(box);
        box.querySelector(".rt-earlier")?.remove();
        box.querySelectorAll("[data-rt-upgrade-from]").forEach(row => row.remove());
        if (ui.rt.hasMoreBefore) box.prepend(rtEarlierButton(_t("加载更早的记录")));
        else if (from) box.prepend(...(rtUpgradePrelude(ui.rt.view.session) || []));
      }
      if (!current() || request !== jump) return;
      const row = rowFor(item.key);
      if (!row) throw new Error(_t("消息已不可用"));
      ui.rt.atBottom = false;
      pinned = item.key;
      box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - gap();
      ui.rt.reading = sessionReadingCapture(box, false);
      rtPatchNewCount();
      status.textContent = item.summary;
    } catch (e) {
      if (current() && request === jump) { status.textContent = _t("定位失败，请重试"); announce(_t("消息定位失败，请重试")); }
    } finally {
      if (request === jump) { loading = false; box.rtNavigating = false; }
    }
  };
  /** 胶囊本身的显示与文字：同步阶段进度与轮次双格状态。 */
  const paint = () => {
    const plan = ui.rt.view?.session?.platformSessionId === id ? ui.rt.view.session.phasePlan : null;
    const stats = rtPhaseStats(plan);
    const hasPlan = stats.total > 0;
    planBtn.hidden = !hasPlan;
    if (hasPlan) {
      const denom = Math.max(stats.activeScope, stats.total);
      const ratio = `${stats.done}/${denom}`;
      planNum.textContent = ratio;
      planFill.style.width = `${stats.pct}%`;
      const nextP = rtPhaseNext(plan);
      const openPhase = rtPhaseRemaining(plan)[0];
      planBtn.title = nextP ? _t("阶段进度 {ratio} · 下一阶段：{title}", { ratio, title: nextP.title })
        : openPhase ? _t("阶段进度 {ratio} · {status}", { ratio, status: RT_PHASE_STATUS_LABEL[openPhase.status] })
        : _t("阶段进度 {ratio}（已全部完成）", { ratio });
      planBtn.setAttribute("aria-label", _t("阶段进度 {ratio}，点击展开阶段清单", { ratio }));
    }
    const i = rounds.findIndex(r => r.key === selected);
    const round = rounds[i] || rounds[0];
    const many = rounds.length > 1;
    // 只有一轮时没有上下轮可切，往上滚就是提问，不显示孤零零的「1轮」；有阶段计划时胶囊只剩阶段格
    const showRounds = many && (indexSettled || !ui.rt.hasMoreBefore);
    const show = hasPlan || showRounds;
    nav.hidden = !show;
    label.hidden = !showRounds;
    planSep.hidden = !(hasPlan && showRounds);
    if (!showRounds) { setRailExpanded(false); open(false); }
    if (showRounds && round) {
      const n = numberOf.get(round.key);
      labelText.textContent = _t("{n}轮", { n });
      label.setAttribute("aria-label", _t("第 {n} 轮，{v2}", { n, v2: railExpanded ? _t("点按展开轮次目录") : _t("点按展开轮次导轨") }));
      prev.hidden = next.hidden = !many;
      prev.disabled = i <= 0;
      next.disabled = i < 0 || i >= rounds.length - 1;
    }
    if (show) applyPosition();
  };
  nav.rtSyncPhase = paint;
  const refresh = () => {
    frame = 0;
    if (!current()) { dispose(); return; }
    const map = new Map(index.map(item => [item.key, item]));
    for (const e of ui.rt.events) {
      if (e.subagent) continue;
      const start = rtDeploymentStart(e);
      const displayTurnNo = map.get(e.key)?.displayTurnNo ?? e.displayTurnNo;
      if (start || e.origin?.producer === "harness.deploy-follow-up") {
        map.set(e.key, { key: e.key, seq: e.seq, displayTurnNo, summary: start ? _t("用户触发部署") + (start.sha ? " · " + start.sha : "") : _t("部署后续") });
        continue;
      }
      const deployment = rtDeploymentNotice(e);
      // 只有用户自己发的消息算一轮；平台自动消息（合并冲突交回、门禁修复等）不算，和服务端索引同口径
      if (!deployment && !rtUserAuthored(e)) continue;
      map.set(e.key, { key: e.key, seq: e.seq,
        ...(deployment ? { type: "deployment" } : { displayTurnNo }),
        summary: (deployment ? rtDeploymentIndexSummary(deployment) : rtMessageParts(e)?.userText || e.text || "").replace(/\s+/g, " ").trim().slice(0, 120) || (e.attachments?.length ? _t("图片 / 附件消息") : _t("用户消息")) });
    }
    // 一个显示轮次只取第一条消息作锚点。插话仍在正文里，文件也归到这一轮。
    numberOf.clear();
    const heads = new Map(), files = new Map();
    let totalRounds = 0;
    const ordered = [...map.values()].sort((a, b) => a.seq - b.seq);
    items = prelude.concat(ordered).filter(item => {
      if (item.type === "deployment") return true;
      const n = item.displayTurnNo ?? (totalRounds + 1);
      totalRounds = Math.max(totalRounds, n);
      const head = heads.get(n) ?? item.key;
      if (filesByKey?.[item.key]) files.set(head, [...(files.get(head) || []), ...filesByKey[item.key]]);
      if (heads.has(n)) return false;
      heads.set(n, head);
      numberOf.set(head, n);
      return true;
    }).filter((item, i, all) => !(item.type === "deployment" && i > 0 && all[i - 1].type === "deployment" && all[i - 1].summary === item.summary));
    rounds = items.filter(item => item.type !== "deployment");
    const filesOf = key => files.get(key) || [];
    const nextSig = JSON.stringify([filesByKey ? 1 : 0, items.map(({ key, seq, summary, type }) => [key, seq, summary, type, numberOf.get(key) ?? null, filesOf(key).map(f => [f.path, f.name])])]);
    if (signature !== nextSig) {
      signature = nextSig;
      const tones = Object.fromEntries([["部署成功", "ok"], ["已在线上", "ok"], ["部署失败", "bad"], ["部署超时", "warn"], ["未部署", "warn"]].flatMap(([k, v]) => [[k, v], [_t(k), v]]));
      const entry = item => {
        const deployment = item.type === "deployment";
        const tone = deployment ? tones[item.summary.split(" · ")[0]] || "" : "";
        return h("button", { type: "button", class: `rt-round-dir-item${deployment ? ` is-deployment ${tone}` : ""}`, "data-key": item.key, onclick: () => choose(item) },
          deployment ? h("span", { class: "rt-round-dir-mark", "aria-hidden": "true" }) : h("span", { class: "rt-round-dir-no" }, _t("第 {v1} 轮", { v1: numberOf.get(item.key) })),
          h("span", { class: "rt-round-dir-text" }, item.summary));
      };
      // 一轮一组：轮次行 → 这一轮的文件胶囊 → 挂在这一轮下面的部署状态行
      const groups = [];
      for (const item of items) {
        if (item.type !== "deployment" || !groups.length) groups.push([]);
        groups.at(-1).push(item);
      }
      let fileCount = 0;
      list.replaceChildren(...groups.map(group => {
        const head = group[0];
        const files = head.type === "deployment" ? [] : filesOf(head.key);
        fileCount += files.length;
        return h("div", { class: "rt-round-dir-group" }, entry(head),
          files.length ? rtRoundDirFiles(files, numberOf.get(head.key), file => {
            open(false);
            if (typeof openFilePreview === "function") openFilePreview({ path: file.path, ...(file.hints?.length ? { hints: file.hints } : {}) }, { sessionId: id }, label);
          }) : null,
          group.slice(1).map(entry));
      }));
      dirSub.textContent = filesByKey && fileCount
        ? _t("{rounds} 轮 · {files} 个文件", { rounds: totalRounds, files: fileCount })
        : _t("{rounds} 轮", { rounds: totalRounds });
    }
    if (loading) { paint(); return; }
    // 滚到最底（且最新的记录都已加载）时显示最后一轮：最后一轮已整段在屏上，不按屏幕顶沿露出的上一轮算
    const atEnd = !ui.rt.trimmedTail && box.scrollHeight - box.scrollTop - box.clientHeight < RT_ROUND_NAV_END_GAP;
    if (!atEnd) pinned = null;
    const boxRect = box.getBoundingClientRect();
    const pinnedRow = atEnd && pinned && rounds.some(r => r.key === pinned) ? rowFor(pinned) : null;
    const pinnedVisible = !!pinnedRow && pinnedRow.getBoundingClientRect().bottom > boxRect.top && pinnedRow.getBoundingClientRect().top < boxRect.bottom;
    let round;
    if (pinnedVisible) round = rounds.find(r => r.key === pinned);
    else if (atEnd) round = rounds.at(-1);
    else {
      const anchorTop = boxRect.top + RT_ROUND_NAV_GAP;
      const rows = [...box.querySelectorAll("[data-ev-seq], [data-prelude-seq]")];
      const anchor = rows.find(row => row.getBoundingClientRect().bottom > anchorTop) || rows.at(-1);
      const inChat = !!anchor?.dataset.preludeSeq;
      const seq = Number(anchor?.dataset.preludeSeq || anchor?.dataset.evSeq || ui.rt.events[0]?.seq || 0);
      round = rounds.filter(r => !!r.prelude === inChat && r.seq <= seq).at(-1) || rounds[0];
    }
    mark(round?.key ?? null);
  };
  const schedule = () => { if (!disposed && !frame) frame = requestAnimationFrame(refresh); };
  const mutations = new MutationObserver(schedule), resize = new ResizeObserver(schedule);
  const layoutResize = new ResizeObserver(applyPosition);
  const dispose = () => {
    disposed = true; mutations.disconnect(); resize.disconnect(); layoutResize.disconnect();
    clearDragListeners(); cancelSnap();
    document.removeEventListener("pointerdown", onOutside, true);
    window.visualViewport?.removeEventListener("resize", applyPosition);
    window.removeEventListener("resize", placeDir);
    // 整页重绘会重建胶囊：目录开着就记下来，新胶囊接着打开，看文件时不被重绘打断
    if (panel.open) { rtRoundDirReopen = { id, scrollTop: list.scrollTop, at: Date.now() }; panel.close(); }
    if (frame) cancelAnimationFrame(frame); frame = 0;
    rtDetailCleanups.delete(dispose);
  };
  rtDetailCleanups.add(dispose);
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
      rtWriteRoundNavPos(dockPos);
      applyPosition();
      return;
    }
  });
  // 目录里上下键在轮次之间移动（文件胶囊用 Tab / 左右滑）；Esc 由 dialog 自己关
  panel.addEventListener("keydown", ev => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(ev.key) || ev.target?.closest?.(".rt-round-dir-files")) return;
    const buttons = dirItems();
    if (!buttons.length) return;
    ev.preventDefault();
    const at = buttons.indexOf(document.activeElement);
    const to = ev.key === "Home" ? 0 : ev.key === "End" ? buttons.length - 1 : Math.max(0, Math.min(buttons.length - 1, (at < 0 ? buttons.findIndex(b => b.dataset.key === selected) : at) + (ev.key === "ArrowDown" ? 1 : -1)));
    buttons[to].focus();
  });
  requestAnimationFrame(() => {
    if (!current()) return;
    if (nav.parentElement && nav.parentElement !== observedWrap) {
      observedWrap = nav.parentElement;
      layoutResize.observe(observedWrap);
    }
    refresh();
    const reopen = rtRoundDirReopen;
    rtRoundDirReopen = null;
    if (reopen?.id === id && Date.now() - reopen.at < 2000 && !nav.hidden && rounds.length > 1) { open(true); list.scrollTop = reopen.scrollTop; }
    if (from && !prelude.length) {
      void api(`/api/runtime-sessions/${encodeURIComponent(from)}/message-index`).then(result => {
        if (!current() || !Array.isArray(result.items)) return;
        prelude = result.items.filter(item => item.type !== "deployment").map(item => ({ ...item, prelude: true, key: "prelude:" + item.key }));
        if (indexSettled) rememberIndex();
        schedule();
      }).catch(() => {});
    }
    void api(`/api/runtime-sessions/${encodeURIComponent(id)}/message-index`).then(result => {
      if (!current() || !Array.isArray(result.items)) return;
      index = result.items; firstSeq = result.firstSeq; lastSeq = result.lastSeq; indexSettled = true;
      rememberIndex();
      schedule();
    }).catch(() => {
      if (current()) { indexSettled = true; schedule(); }
    });
  });
  return nav;
}
globalThis.piRouteModules?.register("rt-detail", {render: renderRtWorkbench});

/** Service notices share the conversation shell and read positions, without an input composer. */
// 「置顶」（加入待办并置顶）过的通知：只在本页记住，重绘后菜单里仍是「已置顶」，不会重复建记录。
const rtServiceTodoState = { added: new Set(), busy: new Set() };

/**
 * 发送人图标：用发送应用自己的图标（app-icons.js，与底栏 / 设置目录同一份），不另画；
 * 外观就是产物主页的应用图标（artifact-icon-box + data-app-hue，色值在 styles.css 同一张表里），
 * 同一应用的不同发送名归到同一个应用。名单外的发送人按通知点开后去的页面认应用；仍认不出就写应用名首字、灰调底。
 */
const RT_SERVICE_APPS = [

  { hue: 'notes', icon: { tab: 'notes' }, names: [_t('待办'), _t('日程')], href: /^#\/notes(?:[/?]|$)/ },


  // 定时任务、错误统计、部署提醒都已并进设置里的「自愈」
  { hue: 'selfheal', icon: { settings: 'selfheal' }, names: [_t('自愈'), _t('定时任务'), _t('部署')], href: /^#\/settings\/(?:selfheal|scheduled|errorstats)(?:[/?]|$)/ },
  { hue: 'memoryharness', icon: { settings: 'memoryharness' }, names: [_t('平台记忆'), _t('记忆')], href: /^#\/(?:settings\/memoryharness|memory)(?:[/?]|$)/ },
  { hue: 'runtimes', icon: { settings: 'runtimes' }, names: ['Runtime'], href: /^#\/settings\/runtimes(?:[/?]|$)/ },
  { hue: 'upgrades', icon: { settings: 'upgrades' }, names: ['APP'], href: /^#\/settings\/(?:upgrades|appversion)(?:[/?]|$)/ }
];
function rtServiceApp(name, href) {
  return RT_SERVICE_APPS.find(app => app.names.includes(name)) || RT_SERVICE_APPS.find(app => app.href.test(String(href || ''))) || null;
}
function rtServiceAppIcon(app, href) {
  const name = String(app || '').trim() || _t('通知');
  const known = rtServiceApp(name, href);
  const art = known && window.piAppIcons?.svg(known.icon);
  const box = h('span', { class: 'rt-service-app-icon artifact-icon-box', 'data-app-hue': art ? known.hue : null, 'aria-hidden': 'true' });
  if (!art) { box.textContent = [...name][0]; return box; }
  art.setAttribute('focusable', 'false');
  box.append(art);
  return box;
}

/** 通知时间：今天只写时分，昨天写「昨天 时:分」，今年写月日，更早带年份。 */
function rtServiceTime(iso) {
  const at = new Date(iso);
  if (!iso || Number.isNaN(at.getTime())) return '';
  const pad = n => String(n).padStart(2, '0'), hm = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const day = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`, now = new Date();
  if (day(at) === day(now)) return hm;
  if (day(at) === day(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return _t("昨天 {hm}", { hm });
  const md = _t("{v1}月{v2}日 {hm}", { v1: at.getMonth() + 1, v2: at.getDate(), hm });
  return at.getFullYear() === now.getFullYear() ? md : _t("{v1}年{md}", { v1: at.getFullYear(), md });
}

/**
 * 通知 → 置顶待办：通知标题 + 正文首行做记录正文，建成一条待办并置顶。
 * 失败只提示、不抛：通知服务页不能因为建待办失败而整页报错。
 */
async function rtServiceAddTodo(notice) {
  if (!notice?.id || rtServiceTodoState.busy.has(notice.id) || rtServiceTodoState.added.has(notice.id)) return;
  rtServiceTodoState.busy.add(notice.id);
  try {
    const text = [notice.title, String(notice.body || '').split('\n')[0]].filter(Boolean).join('\n').slice(0, 2000);
    await api('/api/notes', { method: 'POST', body: JSON.stringify({ text, kind: 'todo', pinned: true }) });
    rtServiceTodoState.added.add(notice.id);
    window.piNotice?.show({ key: 'rt-service-todo', tone: 'success', text: _t('已加入待办并置顶') });
  } catch (error) {
    window.piNotice?.show({ key: 'rt-service-todo', tone: 'error', text: _t("加入待办失败：{v1}", { v1: error?.message || _t('请重试') }) });
  } finally { rtServiceTodoState.busy.delete(notice.id); }
}

/** 长按 / 右键卡片时菜单里排在「改造」前面的动作（element-remodel.js 读 piMenuActions）。 */
function rtServiceMenuActions(notice) {
  // 「置顶」= 加进待办并置顶：笔记（含待办）关着或没带时不给，免得点了才报失败
  if (window.piApps?.isOff?.('notes')) return [];
  const added = rtServiceTodoState.added.has(notice.id), busy = rtServiceTodoState.busy.has(notice.id);
  return [{ key: 'rt-service-pin', label: added ? _t('已置顶') : busy ? _t('加入中…') : _t('置顶'), disabled: added || busy, run: () => void rtServiceAddTodo(notice) }];
}

/** 一条通知：时间居中在卡片上方（和上一条相差不到 5 分钟就不重复写）；卡片里依次是发送人（图标 + 应用名）、标题、正文（最多 4 行）、查看更多。 */
function rtServiceNotice(n, index, list) {
  const prev = index > 0 ? Date.parse(list[index - 1]?.at) : NaN;
  const showTime = !(Date.parse(n.at) - prev < 5 * 60 * 1000);
  // 兼容已投递到旧「六层」地址的硬盘告警。
  const disk = n.href === '#/settings/selfheal/disk' || (n.href === '#/settings/selfheal/layers' && /^host-guard:disk-(exhausted|critical):/.test(n.id));
  const card = h('a', { class: 'rt-service-card', href: disk ? '#/settings/selfheal/disk' : n.href, 'data-pi-menu-host': 'service-notice', 'data-service-notice': n.id },
    h('span', { class: 'rt-service-from' }, rtServiceAppIcon(n.app, n.href), h('span', { class: 'rt-service-app' }, n.app)),
    h('strong', { class: 'rt-service-title' }, n.title),
    h('span', { class: 'rt-service-body' }, n.body),
    h('span', { class: 'rt-service-more' }, disk ? _t('查看清理建议 ›') : _t('查看更多 ›')));
  card.piMenuActions = () => rtServiceMenuActions(n);
  return h('article', { class: 'rt-service-message' },
    showTime ? h('time', { class: 'rt-service-time', datetime: n.at }, rtServiceTime(n.at)) : null, card);
}

function rtServiceCenter() {
  const messages = ui.rt.messagesFor === RT_SERVICE_ID ? ui.rt.serviceNotices || [] : [];
  const wasAtBottom = ui.rt.atBottom !== false;
  const oldPanel = document.querySelector(".rt-service-messages");
  const oldTop = oldPanel?.scrollTop || 0, oldHeight = oldPanel?.scrollHeight || 0, prepend = ui.rt.servicePrepend;
  ui.rt.servicePrepend = false;
  const panel = h('div', { class: 'rt-service-messages', 'data-keep-scroll': 'service-notifications', role: 'log', 'aria-label': _t('通知服务消息'),
    onscroll: ev => { const box = ev.currentTarget; ui.rt.atBottom = box.scrollHeight-box.scrollTop-box.clientHeight < 40; rtServiceMarkRead(); }
  }, ui.rt.serviceHasMore ? h('button', { type: 'button', class: 'btn small', disabled: ui.rt.serviceLoading, onclick: () => void rtLoadServiceNotices({earlier:true}) }, _t('更早的消息')) : null,
  ui.rt.serviceError ? h('p', {class:'field-error', role:'alert'}, ui.rt.serviceError,
    h('button', {type:'button',class:'btn small',onclick:()=>void rtLoadServiceNotices()}, _t('重试'))) : null,
  !messages.length && !ui.rt.serviceError ? h('p', {class:'muted'}, ui.rt.serviceLoading ? _t('正在读取…') : _t('暂无通知。定时任务、日程提醒与应用消息会显示在这里。')) : null,
  messages.map(rtServiceNotice));
  requestAnimationFrame(() => { if (!panel.isConnected) return; if (wasAtBottom) panel.scrollTop=panel.scrollHeight; else if (prepend) panel.scrollTop=oldTop+panel.scrollHeight-oldHeight; rtServiceMarkRead(); });
  return h('section', {class:'rt-center rt-service-center', 'aria-label':_t('通知服务'), 'data-ro':'true'},
    h('header',{class:`rt-head${rtPhone.matches ? ' rt-head-phone' : ''}`},
      h('div', {class:'rt-head-nav'},
        rtPhone.matches ? h('button',{type:'button',class:'btn small rt-list-toggle rt-back','aria-label':_t('返回会话列表'),onclick:()=>rtOpenList()},'‹') : null,
        rtPhone.matches ? h('span',{class:'rt-head-logo'},h('span',{class:'rt-avatar','aria-hidden':'true'},'🔔')) : null,
        h('div',{class:'rt-title-line'},h('h1',{class:'rt-title'},_t('通知服务'))))), panel);
}
