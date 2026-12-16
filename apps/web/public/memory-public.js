// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
/* 平台记忆：现在挂在「系统设置 → 内容 · 平台记忆」（#/settings/memory），#/memory 仍保留给旧链接和会话里的记忆出处。
 * 只有一个列表：公共记忆（个人偏好 + 各项目），数据来自流水线（从平台会话里你亲口说的话提炼）。
 * 提炼与注入的开关和注入预览和列表在同一页（原来是独立的 #/memory/settings，现已合并进设置页）。
 * 架构页（#/memory/architecture，memory-architecture.js）：当前版本的架构图，对比模式标出相对旧版本的改动；入口在「设置」左边，有新版本时亮红点。
 * 旧机制（扫描 runtime 私有记忆 → 候选 → 逐条审查）的页面、接口与数据读取都已下线。 */
const PM_API = "/api/memory/public";
function pmIcon(name) {
  const paths = {refresh:'M20 7v5h-5 M4 17v-5h5 M6.1 7a7 7 0 0 1 11.6-2L20 8 M4 16l2.3 3A7 7 0 0 0 18 17', edit:'M12 20h9 M16.6 3.4a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z', trash:'M4 7h16 M9.5 7V4.5h5V7 M6.5 7l1 13h9l1-13 M10.5 11v6 M13.5 11v6', more:'M6 12h.01M12 12h.01M18 12h.01', funnel:'M4 6h16 M7 12h10 M10 18h4', close:'M6.5 6.5l11 11 M17.5 6.5l-11 11', down:'M6 9.5l6 6 6-6', chevron:'M9.5 6l6 6-6 6'};
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [k, v] of Object.entries({viewBox:"0 0 24 24", fill:"none", stroke:"currentColor", "stroke-width":name === "more" ? "2.6" : "1.8", "stroke-linecap":"round", "stroke-linejoin":"round", "aria-hidden":"true"})) svg.setAttribute(k, v);
  const path = document.createElementNS(svg.namespaceURI, "path"); path.setAttribute("d", paths[name] || paths.refresh); svg.append(path); return svg;
}
let pmPage = null;
function pmCreate() {
  const root = h("section", {class:"pm-page pi-memory-dialog pm-dialog", "aria-label":_t("平台记忆")});
  const cards = h("div", {class:"pm-embed-settings"});
  const wrap = h("section", {class:"pm-embed", "aria-label":_t("平台记忆")}, root);
  const d = {root, wrap, cards, embedded:false, embeddedView:"list", data:null, loading:false, loadedAt:0, busy:false, error:"", versionConflict:false, preview:null};
  if (typeof document !== "undefined") {
    document.addEventListener("click", e => {
      const st = d.topics;
      if (!st?.menu) return;
      if (e.target instanceof Element && e.target.closest(".pm-more")) return;
      st.menu = false;
      if (d.embedded && typeof renderMain === "function") renderMain(); else renderPublicMemory();
    });
  }
  return d;
}
/** 路由模块入口：页面状态留在内存里，离开再回来立刻显示上次的内容，同时在后台静默刷新。 */
function renderPublicMemoryPage() {
  if (!pmPage) pmPage = pmCreate();
  const d = pmPage;
  d.embedded = false;
  // 从会话里引用记忆的 chip 点回来：#/memory/t/<编号> → 打开那条记忆的详情（地址随即换回 #/memory，关掉详情后刷新不会再弹）
  const link = /^#\/memory\/t\/([\w-]+)$/.exec(location.hash);
  if (link) { const st = pmTopicState(d); st.deepLink = link[1]; st.view = "catalog"; st.entry = null; if (st.state === "ready") st.state = "idle"; history.replaceState(null, "", "#/memory"); }
  renderPublicMemory();
  // 回到页面就静默重读：列表先照旧显示，读完局部更新（比如刚在会话里「加入记忆」）
  if (!pmSettingsVisible() && !pmOnArch()) { const st = pmTopicState(d); if (st.state === "ready" && Date.now() - (st.loadedAt || 0) > 5000) { st.state = "idle"; void pmLoadTopics(); } }
  return d.root;
}
/** 设置页里的「平台记忆」入口（#/settings/memory 列表页 / #/settings/memory/pipeline 提炼与注入二级页）。 */
function renderPublicMemoryEmbedded(opts) {
  if (!pmPage) pmPage = pmCreate();
  const d = pmPage;
  d.embedded = true;
  d.embeddedView = opts?.view === "pipeline" ? "pipeline" : "list";
  renderPublicMemory();
  return d.wrap;
}
window.renderPublicMemoryEmbedded = renderPublicMemoryEmbedded;
window.piMemoryHeaderMenu = () => {
  if (!pmPage) pmPage = pmCreate();
  return pmHeadMenu(pmPage, pmTopicState(pmPage));
};
const PM_ERRORS = {RT_FORBIDDEN:_t("需要控制权限"), busy:_t("另一个操作正在进行，请稍后重试"), "storage-error":_t("公共记忆的记录文件需要检查"), "not-found":_t("这条记录已不存在，请刷新"), conflict:_t("操作与当前状态冲突，请刷新后重试"), "invalid-input":_t("输入不合规")};
function pmMessage(e) { const m = e && e.message; return m && /[\u4e00-\u9fff]/.test(m) ? m : (PM_ERRORS[e && e.code] || _t("操作失败，请重试")); }
/** 设置页要用的少量数据（开关、项目列表、乐观并发版本）；列表页不读它。 */
async function pmLoadSettings() {
  const d = pmPage; if (!d || d.loading) return;
  d.loading = true; renderPublicMemory();
  try { const core = await api(`${PM_API}?slim=1&candidates=0`); if (pmPage !== d) return; d.data = core; d.error = ""; d.loadedAt = Date.now(); }
  catch (e) { if (pmPage === d) d.error = pmMessage(e); }
  finally { if (pmPage === d) { d.loading = false; renderPublicMemory(); } }
}
/* 提炼流水线的运行状态（上次运行、每日定时、下次运行）只在设置页显示：它是运维信息，不属于某一条记忆。 */
const pmPipe = d => (d.pipe ||= {status:null, state:"idle", error:"", poll:0});
async function pmLoadPipeStatus() {
  const d = pmPage; if (!d) return; const p = pmPipe(d);
  if (p.state === "loading") return;
  p.state = "loading";
  try { const r = await api(`${PM_API}/pipeline/status`); if (pmPage !== d) return; p.status = r.status || null; p.error = ""; p.state = "ready"; p.loadedAt = Date.now(); }
  catch (e) { if (pmPage === d) { p.error = pmMessage(e); p.state = "error"; } }
  if (pmPage === d) renderPublicMemory();
  pmPipePoll(d);
}
/** 运行中每 4 秒问一次状态，跑完再刷一次；离开设置页就停。 */
function pmPipePoll(d) {
  const p = pmPipe(d); clearTimeout(p.poll);
  if (p.status?.running && pmSettingsVisible()) p.poll = setTimeout(() => { if (pmPage === d && pmSettingsVisible()) void pmLoadPipeStatus(); }, 4000);
}
async function pmRunPipeline() {
  const d = pmPage; if (!d) return; const p = pmPipe(d);
  try { await api(`${PM_API}/pipeline/run`, {method:"POST", body:"{}"}); p.error = ""; p.status = {...(p.status || {}), running:true}; }
  catch (e) { p.error = pmMessage(e); }
  renderPublicMemory(); pmPipePoll(d);
}
;
async function pmSetSetting(key, value) {
  const d = pmPage; if (!d || d.busy) return;
  d.busy = true; d.error = ""; renderPublicMemory();
  try { await api(`${PM_API}/settings`, {method:"POST", body:JSON.stringify({expectedVersion:d.data?.mutationVersion, [key]:value})}); d.versionConflict = false; }
  catch (e) { d.error = pmMessage(e); d.versionConflict = e?.code === "conflict"; }
  d.busy = false;
  await pmLoadSettings();
  if (d.preview) { d.preview.result = null; void pmPreview(); }
}
const pmOnSettings = () => location.hash === "#/memory/settings";
// 「提炼与注入」现在是设置 → 记忆下的独立二级页（#/settings/memory/pipeline）：轮询只在打开该页或旧地址时运行。
const pmOnEmbeddedPipeline = () => typeof ui !== "undefined" && ui.view === "settings" && ui.settings?.section === "memory" && ui.settings?.extra === "pipeline";
const pmSettingsVisible = () => pmOnSettings() || pmOnEmbeddedPipeline();
const pmOnArch = () => location.hash === "#/memory/architecture";
/** 架构页（memory-architecture.js）是按需共享模块：没加载时（比如只载入本脚本的测试页）退化为没有这个入口的红点。 */
const pmHasArch = () => typeof renderPmArch === "function";
/* ===== 公共记忆列表：只分「个人偏好」和「项目记忆」两类 =====
 * 数据来自流水线（/api/memory/public/pipeline）：从平台会话里你亲口说的话提炼，同一条规则说过几遍只留一条。
 * 筛选一行「归属」（个人偏好 / 各项目）；单个项目下多一行「模块」（模块名 = 一级导航的应用名，没归类的收在「待归类」），
 * 个人偏好下多一行「性质」；再一行「消费方式」（常驻 / 按需）。项目范围、模块选「全部」时列表按模块分组显示；
 * 常驻/按需同时也是每条右边的小标记。待处理不占一行，只在有事时出现一条提示。
 * 顶上「分类 / 动态」两个视图：分类 = 当前所有记忆；动态 = 记忆的变更日志，按时间倒序（新增、更新、取代、冲突、裁决、升降级、移除）。
 * 除了「冲突待确认」可以在这里裁决（采用新的 / 保留旧的），其余仍然只读。 */
const PM_TSUB = {personal:[_t("目标"),_t("沟通"),_t("验收"),_t("审美"),_t("流程"),_t("红线"),_t("背景")]};
/** 模块清单由接口给（来自后端 modules.ts，前端不另存一份）：个人偏好没有模块，没归类的收「待归类」。 */
const pmModules = st => st.status?.modules || [];
const pmModuleName = (st, id) => (pmModules(st).find(m => m.id === id) || {}).name || (id === "cross" ? _t("待归类") : id);
const pmTModule = t => (t.domain === "personal" ? "" : (t.module && t.module !== "cross" ? t.module : "cross"));
const pmTModuleLabel = (st, t) => { const k = pmTModule(t); return k === "cross" ? _t("待归类") : pmModuleName(st, k); };
/** 分类标签：个人偏好看性质，项目记忆看模块（项目没有性质这一维）。 */
const pmTKindLabel = (st, t) => (t.domain === "personal" ? (t.sub || _t("流程")) : pmTModuleLabel(st, t));
/** 目标是方向：个人偏好的「目标」性质，或项目里 goal 模块。 */
const pmIsGoal = t => (t.domain === "personal" ? t.sub === "目标" : t.module === "goal");
const PM_TIER = {A:_t("常驻"), B:_t("按需"), material:_t("素材")};
/** 约束类型（与常驻 / 按需同级）：强约束 = 必须关联检测规则，会话按规则的节点自动检查；待补规则 = 适合强约束但还没有能检查它的规则（按软约束处理）；软约束 = 模型自己决定是否遵循；待定 = 判定模型拿不准，等人决定（之前按软约束处理）。 */
const PM_CONSTRAINT = {hard:_t("强约束"), "needs-rule":_t("待补规则"), soft:_t("软约束"), uncertain:_t("约束待定")};
const pmConstraintLevel = t => t.constraint?.level || "soft";
const PM_CONSTRAINT_TITLE = {hard:_t("已绑定校验规则：平台按规则的节点自动检查，没做到会被要求重做"), "needs-rule":_t("适合强约束，但校验规则还没写出来；写成之前按软约束处理，不会被检查"), soft:_t("由模型自己决定是否遵循"), uncertain:_t("判定模型拿不准是强约束还是软约束，等你决定；在此之前按软约束处理")};
/** 约束类型标签。列表头部与详情里三种都给（all=true）；不传 all 时只给强约束 / 待定（软约束是默认）。 */
const pmConstraintTag = (t, all) => { const lv = pmConstraintLevel(t); return !t.pending && (all || lv !== "soft") ? h("span", {class:`pm-topic-tier tier-${lv}`, title:PM_CONSTRAINT_TITLE[lv]}, PM_CONSTRAINT[lv]) : null; };
const pmRule = (st, id) => (st.status?.constraintRules || []).find(r => r.id === id);
const pmRuleTitle = (st, id) => pmRule(st, id)?.title || id;
/** 校验节点：目前只有回合结束。 */
const PM_NODE = {"turn-end":_t("回合结束")};
const pmWithNode = r => r ? {...r, nodeLabel:r.nodeLabel || PM_NODE[r.node] || r.node} : null;
/** 一条强约束绑定的规则（四要素）：DeepSeek 写的（挂在记忆上）优先，其次代码规则清单里的；by = model（回合结束由判定模型按四要素核对）| code（代码确定性判定）。 */
const pmRuleOf = (st, t) => {
  const c = t.constraint, code = c?.ruleId ? pmRule(st, c.ruleId) : null;
  const spec = c?.rule || code;
  return spec ? {...pmWithNode(spec), by:code ? "code" : "model"} : null;
};
/** 规则说明按行写：`标签：` 的标签加粗、`· ` 开头是并列要点、`1. ` 开头是步骤，其余是短句。 */
function pmRuleLines(text) {
  const out = []; let list = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { list = null; continue; }
    const bullet = /^[·•]\s*(.+)$/.exec(line), step = /^\d{1,2}[.、)]\s*(.+)$/.exec(line);
    if (bullet || step) {
      const tag = step ? "ol" : "ul";
      if (!list || list.tagName !== tag.toUpperCase()) { list = h(tag, {class:`pm-rule-points pm-rule-${tag}`}); out.push(list); }
      list.append(h("li", {}, (step || bullet)[1]));
      continue;
    }
    list = null;
    const i = line.indexOf("："), head = i > 0 && i <= 12 ? line.slice(0, i + 1) : "";
    out.push(h("p", {}, head ? h("b", {}, head) : null, head ? line.slice(i + 1) : line));
  }
  return out;
}
/** 检测规则的四要素：校验节点 / 校验对象范围 / 校验规则 / 结果反馈（每条规则必须写清楚）。 */
/** 取证项：平台在回合前后实际读到的功能事实（和 runtime-sessions/memory-probes.ts 的目录一致），模型判定的规则按它核对，而不是只看回复措辞。 */
const PM_PROBES = {"changed-files":_t("本回合改动的文件"), "android-release":_t("原生 App 发布状态"), "live-deploy":_t("线上部署状态")};
const pmRuleSpec = rule => rule ? h("dl", {class:"pm-rule-spec", "aria-label":_t("校验规则说明")},
  ...[[_t("校验节点"), rule.nodeLabel], [_t("校验对象范围"), rule.scope], [_t("校验规则"), rule.criteria], [_t("结果反馈"), rule.feedback]].map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, pmRuleLines(v)))),
  // 代码规则自己取证；模型判定的规则要列出核对的功能事实，没有取证项的要明说（只看回复和工具记录）
  rule.id || rule.ruleId ? null : h("div", {class:"pm-rule-probes"}, h("dt", {}, _t("取证项")), h("dd", {}, rule.probes?.length ? rule.probes.map(id => PM_PROBES[id] || id).join(_t("、")) : _t("无（只看最终回复和工具记录，不核对功能事实）")))) : null;
const pmBj = (iso, opts) => { const t = Date.parse(iso || ""); return Number.isFinite(t) ? new Intl.DateTimeFormat("zh-CN", {timeZone:"Asia/Shanghai", hour12:false, ...opts}).format(new Date(t)) : "—"; };
const pmDay = iso => pmBj(iso, {month:"2-digit", day:"2-digit"}).replace("/", "-");
const pmDayTime = iso => `${pmDay(iso)} ${pmBj(iso, {hour:"2-digit", minute:"2-digit"})}`;
const pmTScope = t => (t.domain === "personal" ? "personal" : `project:${t.project}`);
const pmTScopeLabel = key => (key === "personal" ? _t("个人偏好") : key.slice(8));
function pmTopicState(d) { return (d.topics ||= {state:"idle", items:[], scopes:[], scopeDraft:null, rescope:null, remove:null, status:null, error:"", material:false, scope:"all", sub:"all", module:"all", layer:"all", constraint:"all", entry:null, more:false, poll:0, view:"catalog", viewDecided:false, unread:null, entryUnread:null, resolving:"", sheet:false, feedSheet:false, pendingOpen:false, pendingIdx:0, feed:{state:"idle", items:[], total:0, error:""}}); }
async function pmLoadTopics(opts = {}) {
  const d = pmPage; if (!d) return; const st = pmTopicState(d);
  if (st.state === "loading") return;
  if (opts.material !== undefined) st.material = opts.material;
  st.state = "loading"; st.error = ""; renderPublicMemory();
  try {
    const res = await api(`${PM_API}/pipeline${st.material ? "?material=1" : ""}`);
    if (pmPage !== d) return;
    st.items = res.topics || []; st.scopes = res.scopes || []; st.status = res.status || null; st.state = "ready"; st.loadedAt = Date.now();
    st.unread = res.feedUnread?.count > 0 ? res.feedUnread : null;
    // 进入记忆页：有没读过的变动就默认落在「动态」，并筛成「仅看有变动」（可一键切回「全部」）。只在这次进入页面时决定一次；深链、已经手动切过视图的不动。
    if (!st.viewDecided) {
      st.viewDecided = true;
      if (st.unread && !st.deepLink && st.view === "catalog") {
        st.entryUnread = {count:st.unread.count, since:st.unread.since};
        st.view = "feed"; Object.assign(st.feed, {kind:"all", since:st.unread.since, state:"idle", items:[], daily:[], runs:[], total:0});
      }
    }
    if (!st.reviewLoaded) { st.reviewLoaded = true; void pmLoadReview(d); }
    if (st.deepLink) {
      // 深链要打开的那条：公共层里有就直接开；没有就带上素材层再读一次；还没有说明它已经不在了（被取代、过期或清理）
      if (st.items.some(t => t.id === st.deepLink)) { st.entry = st.deepLink; st.deepLink = ""; }
      else if (!st.material) { st.material = true; st.state = "idle"; }
      else { st.error = _t("这条记忆已经不在了（可能被取代、过期或已清理）"); st.deepLink = ""; }
    }
  } catch (e) { if (pmPage === d) { st.state = "error"; st.error = pmMessage(e); } }
  finally { if (pmPage === d) renderPublicMemory(); }
}
const pmTOrder = t => (pmIsGoal(t) ? 0 : 1);
function pmTopicsView(d) {
  const st = pmTopicState(d);
  const pub = st.items.filter(t => st.material || t.tier !== "material");
  const byScope = new Map(); for (const t of pub) { const k = pmTScope(t); byScope.set(k, (byScope.get(k) || 0) + 1); }
  const scopes = [...byScope.keys()].sort((a, b) => (a === "personal" ? -1 : b === "personal" ? 1 : byScope.get(b) - byScope.get(a) || a.localeCompare(b)));
  if (st.scope !== "all" && !byScope.has(st.scope)) st.scope = "all";
  const inScope = pub.filter(t => st.scope === "all" || pmTScope(t) === st.scope);
  const isProject = st.scope !== "all" && st.scope !== "personal";
  const subCounts = new Map(); for (const t of inScope) subCounts.set(t.sub, (subCounts.get(t.sub) || 0) + 1);
  const subOrder = PM_TSUB.personal;
  const showSubs = st.scope === "personal" && subCounts.size > 1;
  if (!showSubs) st.sub = "all";
  // 项目范围：按模块筛（模块数 >= 2 才有意义）+ 按模块分组
  const modCounts = new Map(); if (isProject) for (const t of inScope) { const k = pmTModule(t); modCounts.set(k, (modCounts.get(k) || 0) + 1); }
  const modOrder = [...pmModules(st).map(m => m.id).filter(id => id !== "cross" && modCounts.get(id)), ...(modCounts.get("cross") ? ["cross"] : [])].filter(k => modCounts.get(k));
  const showModules = isProject && modOrder.length > 1;
  if (!showModules || (st.module !== "all" && !modCounts.has(st.module))) st.module = "all";
  const inSub = inScope.filter(t => (isProject ? (st.module === "all" || pmTModule(t) === st.module) : (st.sub === "all" || t.sub === st.sub)));
  const tierCounts = new Map(); for (const t of inSub) if (!t.pending) tierCounts.set(t.tier, (tierCounts.get(t.tier) || 0) + 1);   // 待确认的不算常驻也不算按需（不会被会话读到）
  const constraintCounts = new Map(); for (const t of inSub) if (!t.pending) constraintCounts.set(pmConstraintLevel(t), (constraintCounts.get(pmConstraintLevel(t)) || 0) + 1);   // 同样不算待确认的
  const list = inSub.filter(t => st.layer === "all" || (t.tier === st.layer && !t.pending))
    .filter(t => st.constraint === "all" || (pmConstraintLevel(t) === st.constraint && !t.pending))
    .sort((a, b) => !!b.pending - !!a.pending || (a.tier === "material") - (b.tier === "material") || pmTOrder(a) - pmTOrder(b) || (a.tier === b.tier ? 0 : a.tier === "A" ? -1 : 1) || b.score - a.score || a.id.localeCompare(b.id));
  const matN = (st.status?.counts ? Object.values(st.status.counts.projects || {}).reduce((n, p) => n + (p.material || 0), 0) + (st.status.counts.personal?.material || 0) : 0);
  // 分组：个人范围按性质；项目范围、模块选「全部」时按模块（「待归类」收尾）；「全部」范围按归属拆开（个人偏好 / 项目 · 模块）
  const projectKey = scopes.find(k => k !== "personal") || "project:pi-agent";
  const groupOf = (key, label, items, review) => ({key, label, items, review});
  const modGroups = (items, projectLabel) => {
    const counts = new Map(); for (const t of items) counts.set(pmTModule(t), (counts.get(pmTModule(t)) || 0) + 1);
    const order = [...pmModules(st).map(m => m.id).filter(id => id !== "cross" && counts.get(id)), ...(counts.get("cross") ? ["cross"] : [])];
    return order.map(k => {
      const name = k === "cross" ? _t("待归类") : pmModuleName(st, k);
      return groupOf(k, projectLabel ? `${projectLabel} · ${name}` : name, items.filter(t => pmTModule(t) === k), {domain:"project", project:projectLabel || pmTScopeLabel(projectKey), module:k});
    });
  };
  const groups = st.scope === "personal" && st.sub === "all"
    ? subOrder.filter(k => subCounts.get(k)).map(k => groupOf(k, k, list.filter(t => t.sub === k), {domain:"personal", project:null, sub:k})).filter(g => g.items.length)
    : isProject && st.module === "all"
    ? modGroups(list).filter(g => g.items.length)
    : st.scope === "all"
    ? [...(list.some(t => t.domain === "personal") ? [groupOf("personal", _t("个人偏好"), list.filter(t => t.domain === "personal"), {domain:"personal", project:null, sub:null})] : []), ...modGroups(list.filter(t => t.domain !== "personal"), pmTScopeLabel(projectKey)).filter(g => g.items.length)]
    : null;
  return {st, pub, scopes, byScope, inScope, inSub, tierCounts, constraintCounts, subCounts, subOrder, showSubs, isProject, modCounts, modOrder, showModules, groups, list, matN};
}
/** 底部半屏面板：范围留在页面上，其余筛选维度都收进来，一次只展开同一种交互。 */
function pmSheet(d, {open, label, title, onClose, body, actions}) {
  return h("div", {class:"pm-sheet-wrap", hidden:!open, onclick:e => { if (e.target === e.currentTarget) onClose(); }},
    h("div", {class:"pm-sheet-scrim"}),
    h("section", {class:"pm-sheet", role:"dialog", "aria-label":label, "aria-modal":"true", tabindex:"-1", onkeydown:e => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }},
      h("header", {class:"pm-sheet-head"}, h("h2", {}, title), h("button", {type:"button", class:"pm-sheet-close", "aria-label":_t("关闭"), onclick:onClose}, _t("关闭"))),
      h("div", {class:"pm-sheet-body"}, ...body.flat(Infinity).filter(Boolean)),
      actions ? h("footer", {class:"pm-sheet-foot"}, ...actions) : null));
}
function pmTopicsRail(d) {
  const st = pmTopicState(d);
  if (st.state === "idle") { queueMicrotask(() => void pmLoadTopics()); }
  if (st.state !== "ready" && !st.items.length) return null;
  const v = pmTopicsView(d);
  const go = fn => () => { fn(); st.entry = null; renderPublicMemory(); };
  const openSheet = () => { st.sheet = true; renderPublicMemory(); queueMicrotask(() => d.root.querySelector(".pm-sheet")?.focus({preventScroll:true})); };
  const closeSheet = () => { st.sheet = false; renderPublicMemory(); };
  const activeFilters = [st.sub !== "all", st.module !== "all", st.layer !== "all", st.constraint !== "all", st.material].filter(Boolean).length;
  const chip = (label, n, on, fn, title) => h("button", {type:"button", class:`pm-chip ${on ? "active" : ""}`, "aria-pressed":String(on), title:title || label, onclick:go(fn)}, label, h("span", {class:"pm-chip-count"}, String(n)));
  return h("section", {class:"pm-topic-rail pm-topic-filters", "aria-label":_t("筛选")},
    h("div", {class:"pm-scopebar"},
      h("div", {class:"pm-scope-line", role:"group", "aria-label":_t("归属")},
        chip(_t("全部"), v.pub.length, st.scope === "all", () => { st.scope = "all"; st.sub = "all"; st.module = "all"; }),
        ...v.scopes.map(k => chip(pmTScopeLabel(k), v.byScope.get(k), st.scope === k, () => { st.scope = k; st.sub = "all"; st.module = "all"; }, k === "personal" ? _t("跟人走、所有项目通用的偏好") : _t("项目「{v1}」的记忆", { v1: pmTScopeLabel(k) })))),
      h("button", {type:"button", class:`pm-chip pm-chip-filter pm-filter-open${activeFilters ? " has-filter" : ""}`, "aria-expanded":String(!!st.sheet), "aria-haspopup":"dialog", onclick:() => (st.sheet ? closeSheet() : openSheet())},
        pmIcon("funnel"), _t("筛选"), activeFilters ? h("span", {class:"pm-filter-count"}, String(activeFilters)) : null)),
    pmSheet(d, {open:!!st.sheet, label:_t("筛选"), title:_t("筛选"), onClose:closeSheet, body:[
    v.showModules ? h("div", {class:"pm-filter-line pm-sheet-line", role:"group", "aria-label":_t("模块")},
      h("span", {class:"pm-filter-label"}, _t("模块")),
      chip(_t("全部"), v.inScope.length, st.module === "all", () => { st.module = "all"; }, _t("不按模块筛，列表按模块分组")),
      ...v.modOrder.map(k => chip(k === "cross" ? _t("待归类") : pmModuleName(st, k), v.modCounts.get(k), st.module === k, () => { st.module = k; }, k === "cross" ? _t("还没归到任何模块的项目约定（跨模块）") : _t("「{v1}」相关的记忆", { v1: pmModuleName(st, k) })))) : null,
    v.showSubs ? h("div", {class:"pm-filter-line pm-sheet-line", role:"group", "aria-label":_t("性质")},
      h("span", {class:"pm-filter-label"}, _t("性质")),
      chip(_t("全部"), v.inScope.length, st.sub === "all", () => { st.sub = "all"; }),
      ...v.subOrder.filter(sub => v.subCounts.get(sub)).map(sub => chip(sub, v.subCounts.get(sub), st.sub === sub, () => { st.sub = sub; }))) : null,
    h("div", {class:"pm-filter-line pm-sheet-line", role:"group", "aria-label":_t("消费方式")},
      h("span", {class:"pm-filter-label"}, _t("消费方式")),
      chip(_t("全部"), v.inSub.length, st.layer === "all", () => { st.layer = "all"; }),
      ...["A", "B"].map(k => chip(PM_TIER[k], v.tierCounts.get(k) || 0, st.layer === k, () => { st.layer = k; }, k === "A" ? _t("每个新会话开头都会带上") : _t("会话需要时自己去查")))),
    h("div", {class:"pm-filter-line pm-sheet-line", role:"group", "aria-label":_t("约束模式")},
      h("span", {class:"pm-filter-label"}, _t("约束模式")),
      chip(_t("全部"), v.inSub.length, st.constraint === "all", () => { st.constraint = "all"; }),
      ...Object.keys(PM_CONSTRAINT).map(k => chip(k === "uncertain" ? _t("待定") : PM_CONSTRAINT[k], v.constraintCounts.get(k) || 0, st.constraint === k, () => { st.constraint = k; }, PM_CONSTRAINT_TITLE[k]))),
    h("label", {class:"pm-sheet-switch"},
      h("input", {type:"checkbox", checked:st.material, onchange:e => { st.sheet = true; void pmLoadTopics({material:e.target.checked}); }}),
      h("span", {}, _t("同时显示素材层"), h("em", {}, _t("{matN} 条，还不够重要，不会被会话读到", { matN: v.matN }))))],
    actions:[h("button", {type:"button", class:"btn ghost", onclick:() => { st.sub = "all"; st.module = "all"; st.layer = "all"; st.constraint = "all"; renderPublicMemory(); }}, _t("重置")), h("button", {type:"button", class:"btn primary", onclick:closeSheet}, _t("完成"))]}));
}
/** 待处理收成一条：默认一行通知，点开逐条翻页（归属待判定 + 冲突待确认共用一套）。 */
function pmPendingItems(d) {
  const st = pmTopicState(d);
  return [...st.scopes.map(o => ({type:"scope", id:o.id, o})), ...st.items.filter(t => t.pending).map(t => ({type:"conflict", id:t.id, t}))];
}
function pmPendingBar(d) {
  const st = pmTopicState(d), items = pmPendingItems(d);
  if (!items.length) { st.pendingOpen = false; st.pendingIdx = 0; return null; }
  const nScope = st.scopes.length, nConf = items.length - nScope;
  const idx = Math.min(Math.max(0, st.pendingIdx || 0), items.length - 1);
  const open = !!st.pendingOpen;
  const text = nScope ? _t("{length} 条等你决定", { length: items.length }) : _t("有 {nConf} 条新说法和已有的相反，等你确认", { nConf });
  const sub = nScope ? [nScope ? _t("归属 {nScope} 条", { nScope }) : "", nConf ? _t("冲突 {nConf} 条", { nConf }) : ""].filter(Boolean).join(" · ") : "";
  const bar = h("button", {type:"button", class:`pm-pending-bar pm-conflict-banner${open ? " is-open" : ""}`, "aria-expanded":String(open), onclick:() => { st.pendingIdx = idx; st.pendingOpen = !open; renderPublicMemory(); }},
    h("span", {class:"pm-pending-dot", "aria-hidden":"true"}),
    h("span", {class:"pm-pending-text"}, h("strong", {}, text), sub ? h("em", {}, sub) : null),
    h("span", {class:"pm-pending-go"}, open ? _t("收起 ⌃") : _t("处理 ›")));
  if (!open) return h("div", {class:"pm-pending"}, bar);
  const it = items[idx];
  const step = n => { st.pendingIdx = (idx + n + items.length) % items.length; renderPublicMemory(); };
  return h("section", {class:"pm-pending", "aria-label": it.type === "scope" ? _t("归属待判定") : _t("待你确认的冲突")},
    bar,
    h("div", {class:"pm-pending-body"},
      h("div", {class:"pm-pending-nav"},
        h("span", {class:"pm-pending-count"}, `${it.type === "scope" ? _t("归属待判定") : _t("冲突待确认")} · ${idx + 1} / ${items.length}`),
        items.length > 1 ? h("span", {class:"pm-pending-steps"},
          h("button", {type:"button", class:"btn small ghost", "aria-label":_t("上一条"), onclick:() => step(-1)}, "‹"),
          h("button", {type:"button", class:"btn small ghost", "aria-label":_t("下一条"), onclick:() => step(1)}, "›")) : null),
      it.type === "scope" ? pmScopeCard(d, it.o) : pmConflictCard(d, it.t, null)));
}
/** 页头菜单：架构 / 设置 / 刷新收进「⋯」，页头只留标题和这一个入口。 */
const pmHeadSub = d => {
  const st = pmTopicState(d), items = st.items || [];
  const resident = items.filter(t => t.tier === "A").length;
  if (!items.length) return "";
  return _t("{length} 条记忆 · {resident} 条每个会话都会读到", { length: items.length, resident });
};
function pmHeadMenu(d, st) {
  const unseen = pmHasArch() && pmArchUnseen(d);
  const redraw = () => { if (d.embedded && typeof renderMain === "function") renderMain(); else renderPublicMemory(); };
  const close = () => { st.menu = false; redraw(); };
  const link = (label, href, extra) => h("a", {class:`pm-more-item${extra?.entry ? " pm-arch-entry" : ""}`, href, "aria-label":extra?.ariaLabel || undefined, onclick:() => { st.menu = false; }}, label, extra?.dot ? h("span", {class:"pm-red-dot"}) : null);
  const action = (label, run) => h("button", {type:"button", class:"pm-more-item", onclick:() => { close(); run(); }}, label);
  return h("div", {class:"pm-more", onkeydown:e => { if (e.key === "Escape") { e.stopPropagation(); close(); } }},
    h("button", {type:"button", class:"btn ghost small pi-memory-icon-button pm-more-btn", "aria-label":_t("更多"), "aria-haspopup":"menu", "aria-expanded":String(!!st.menu), onclick:e => { e.stopPropagation(); st.menu = !st.menu; redraw(); }},
      pmIcon("more"), unseen ? h("span", {class:"pm-red-dot", role:"status", "aria-label":_t("架构图有更新")}) : null),
    st.menu ? h("div", {class:"pm-more-pop", role:"menu"},
      link(_t("架构图"), "#/memory/architecture", {entry:true, dot:unseen, ariaLabel:unseen ? _t("架构图（有更新）") : _t("架构图")}),
      link(_t("提炼与注入"), "#/settings/memory/pipeline"),
      action(_t("刷新列表"), () => { st.state = "idle"; void pmLoadTopics(); })) : null);
}
/** 列表行右侧最多 1 个状态标记（对齐原型 A）：仅特殊状态显示小标签，普通条目不显常驻/软约束，只留轻箭头。 */
function pmRowTag(t) {
  if (t.pending) return h("span", {class:"pm-topic-tier tier-conflict", title:_t("和已有的相反，等你确认；确认前不会被会话读到")}, _t("待确认"));
  const lv = pmConstraintLevel(t);
  if (lv !== "soft") return h("span", {class:`pm-topic-tier tier-${lv}`, title:PM_CONSTRAINT_TITLE[lv]}, PM_CONSTRAINT[lv]);
  if (t.tier === "material") return h("span", {class:"pm-topic-tier tier-material", title:_t("素材层：还不够重要，不会被会话读到")}, PM_TIER.material);
  return null;
}
function pmTopicRow(d, t) {
  const st = pmTopicState(d), tag = pmRowTag(t);
  return h("article", {class:"pm-entry-row pm-topic-row", "data-id":t.id, "data-tier":t.pending ? "pending" : t.tier},
    h("button", {type:"button", class:"pm-entry-main", "aria-label":_t("查看详情：{statement}", { statement: t.statement }), onclick:() => { pmTopicState(d).entry = t.id; renderPublicMemory(); }},
      h("span", {class:"pm-topic-text"},
        h("span", {class:"pm-topic-title"}, t.statement),
        h("span", {class:"pm-topic-meta"}, h("span", {class:"pm-topic-kind"}, pmTKindLabel(st, t)), " · ", _t("{sessions} 个会话 · 最近 {v2}", { sessions: t.signals.sessions, v2: pmDay(t.signals.lastAt) }))),
      tag
        ? h("span", {class:"pm-topic-tags pm-topic-marks"}, tag)
        : h("span", {class:"pm-topic-side", "aria-hidden":"true"}, pmIcon("chevron"))));
}
function pmTopicsBody(d) {
  const st = pmTopicState(d);
  if (st.state === "error") return [h("p", {role:"alert", class:"warn-text"}, _t("读取失败：{error} ", { error: st.error }), h("button", {type:"button", class:"btn small", onclick:() => { st.state = "idle"; void pmLoadTopics(); }}, _t("重试")))];
  if (st.state !== "ready" && !st.items.length) return [h("p", {class:"muted"}, _t("正在读取…"))];
  const v = pmTopicsView(d), s = st.status, last = s?.lastRun;
  const out = [];
  if (last?.error) out.push(h("p", {role:"alert", class:"pi-memory-notice warn-text"}, _t("上次运行失败：{error}", { error: last.error })));
  out.push(pmReviewPanel(d));
  out.push(h("div", {class:"pm-topic-list", role:"list", "aria-label":_t("公共记忆条目")},
    ...(v.groups ? v.groups.flatMap(g => [
      h("h3", {class:"pm-topic-group-head", role:"presentation"}, h("span", {}, g.label), h("span", {class:"pm-topic-group-count"}, String(g.items.length)), pmReviewButton(d, g.review, g.label)),
      ...g.items.map(t => pmTopicRow(d, t))
    ]) : v.list.map(t => pmTopicRow(d, t))),
    !v.list.length ? h("p", {class:"pm-empty"}, _t("没有符合筛选的主题")) : null));
  out.push(h("button", {type:"button", class:"pm-matrow", onclick:() => { st.sheet = true; renderPublicMemory(); queueMicrotask(() => d.root.querySelector(".pm-sheet")?.focus({preventScroll:true})); }},
    h("span", {}, _t("素材层")), h("span", {class:"pm-matrow-note"}, _t("{matN} 条 · 还不够重要，不会被会话读到", { matN: v.matN })), h("span", {class:"pm-matrow-go"}, st.material ? _t("已显示") : _t("显示"))));
  if (!v.groups && st.scope !== "all") {
    const scope = v.isProject ? {domain:"project", project:pmTScopeLabel(st.scope), module:st.module !== "all" ? st.module : v.modOrder[0]} : {domain:"personal", project:null, sub:st.sub !== "all" ? st.sub : [...v.subCounts.keys()][0]};
    if (scope.module || scope.sub) out.splice(1, 0, h("div", {class:"pm-review-entry"}, h("span", {class:"muted small"}, _t("{v1} · 全部常驻与按需记忆", { v1: pmReviewLabel(st, scope) })), pmReviewButton(d, scope, _t("当前分类"))));
  }
  return out;
}
const pmReviewLabel = (st, scope) => scope.domain === "personal" ? _t("个人偏好 · {sub}", { sub: scope.sub }) : `${scope.project} · ${scope.module === "cross" ? _t("待归类") : pmModuleName(st, scope.module)}`;
function pmReviewButton(d, scope, label) {
  const st = pmTopicState(d);
  return h("button", {type:"button", class:"btn small ghost pm-review-button", disabled:st.reviewBusy || st.review?.phase === "running" || st.status?.running, "aria-label":_t("整理「{label}」：合并/简化与冲突检测", { label }), onclick:() => void pmStartReview(d, scope)}, _t("整理"), pmIcon("refresh"));
}
async function pmLoadReview(d) {
  const st = pmTopicState(d); clearTimeout(st.reviewPoll);
  try {
    const r = await api(`${PM_API}/pipeline/review`);
    if (pmPage !== d) return;
    if (!st.reviewBusy) { st.review = r.review; st.status = {...(st.status || {}), running:!!r.running}; }
    st.reviewError = "";
  } catch (e) { if (pmPage === d) st.reviewError = pmMessage(e); }
  if (pmPage !== d) return;
  renderPublicMemory();
  if (st.review?.phase === "running") st.reviewPoll = setTimeout(() => { if (pmPage === d) void pmLoadReview(d); }, 1500);
}
async function pmStartReview(d, scope) {
  const st = pmTopicState(d); if (st.reviewBusy || st.review?.phase === "running") return;
  st.reviewBusy = true; st.reviewError = ""; renderPublicMemory();
  try {
    const r = await api(`${PM_API}/pipeline/review`, {method:"POST", body:JSON.stringify(scope)});
    if (pmPage !== d) return;
    st.review = r.review;
  } catch (e) { if (pmPage === d) st.reviewError = pmMessage(e); }
  finally { if (pmPage === d) { st.reviewBusy = false; renderPublicMemory(); if (st.review) { const content = d.root.querySelector(".pi-memory-content"); if (content) content.scrollTop = 0; } if (st.review?.phase === "running") void pmLoadReview(d); } }
}
/** 预览里勾选的整理项：含人工固定条目的默认不选；同一次预览（id 不变）内保留用户的勾选。 */
function pmReviewSel(st) {
  const r = st.review;
  if (!st.reviewSel || st.reviewSel.id !== r?.id) st.reviewSel = {id:r?.id, set:new Set((r?.result?.units || []).filter(u => !u.pinned).map(u => u.id))};
  return st.reviewSel.set;
}
async function pmApplyReview(d) {
  const st = pmTopicState(d); if (st.reviewBusy || st.review?.phase !== "ready" || !pmReviewSel(st).size) return;
  st.reviewBusy = true; st.reviewError = ""; renderPublicMemory();
  try {
    const r = await api(`${PM_API}/pipeline/review/apply`, {method:"POST", body:JSON.stringify({id:st.review.id, unitIds:[...pmReviewSel(st)]})});
    if (pmPage !== d) return;
    st.review = r.review; st.feed.state = "idle"; st.entry = null;
    await pmLoadTopics();
  } catch (e) { if (pmPage === d) st.reviewError = pmMessage(e); }
  finally { if (pmPage === d) { st.reviewBusy = false; renderPublicMemory(); } }
}
/** 勾选只就地更新计数与按钮，不重绘面板：展开着的「原文」和滚动位置不被打断。 */
function pmReviewToggle(box, sel, u) {
  if (box.checked) sel.add(u.id); else sel.delete(u.id);
  box.closest(".pm-review-unit")?.classList.toggle("is-off", !box.checked);
  const panel = box.closest(".pm-review-panel"), total = panel?.querySelectorAll(".pm-review-unit").length ?? 0;
  const count = panel?.querySelector(".pm-review-count"), apply = panel?.querySelector(".pm-review-apply");
  if (count) count.textContent = _t("已选 {size} / {total} 项", { size: sel.size, total });
  if (apply) { apply.textContent = _t("确认应用（{size} 项）", { size: sel.size }); apply.disabled = !sel.size; }
}
const PM_UNIT_TAG = {merge:u => _t("合并 {length} 条", { length: u.topicIds.length }), simplify:() => _t("精简"), conflict:() => _t("冲突待裁决")};
function pmReviewUnit(d, u, sel) {
  const st = pmTopicState(d), on = sel.has(u.id), conflict = u.kind === "conflict";
  const title = conflict ? _t("冲突待裁决 · {topic}", { topic: u.topic }) : u.topic;
  return h("li", {class:`pm-review-unit${on ? "" : " is-off"}`},
    h("input", {type:"checkbox", checked:on, disabled:st.reviewBusy, "aria-label":_t("应用「{title}」", { title }), onchange:e => pmReviewToggle(e.target, sel, u)}),
    h("div", {},
      h("div", {class:"pm-review-unit-head"},
        h("span", {class:"pm-review-unit-title"}, title),
        conflict ? null : h("span", {class:"pm-review-tag"}, PM_UNIT_TAG[u.kind](u)),
        u.pinned ? h("span", {class:"pm-review-tag pin"}, _t("含固定条目 · 默认不应用")) : null),
      h("p", {class:"pm-review-after"}, conflict ? _t("待确认：") : "", u.after),
      conflict ? h("p", {class:"pm-feed-before"}, _t("相冲突的记忆："), u.conflictWith) : h("details", {},
        h("summary", {}, u.before.length > 1 ? _t("原文 {length} 条", { length: u.before.length }) : _t("原文")),
        ...u.before.map(text => h("p", {class:"pm-feed-before"}, text)))));
}
function pmReviewPanel(d) {
  const st = pmTopicState(d), r = st.review, result = r?.result;
  if (!r && !st.reviewError) return null;
  const ready = r?.phase === "ready" && result, sel = ready ? pmReviewSel(st) : null;
  return h("section", {class:"pm-review-panel", "aria-label":_t("分类记忆整理")},
    h("div", {class:"pm-review-heading"}, h("div", {}, h("h2", {}, _t("合并、简化与冲突检测")), h("p", {class:"muted small"}, r ? pmReviewLabel(st, r.scope) : _t("当前子分类"))),
      r?.phase !== "running" ? h("button", {type:"button", class:"btn small ghost", "aria-label":_t("收起整理结果"), disabled:st.reviewBusy, onclick:() => { st.review = null; st.reviewError = ""; renderPublicMemory(); }}, _t("收起")) : null),
    h("div", {class:"pm-review-status", role:"status", "aria-live":"polite"},
      r?.phase === "running" ? h("p", {}, _t("正在检查当前分类的记忆，完成后显示整理建议…")) : null,
      r?.phase === "error" ? h("p", {class:"warn-text"}, _t("检查失败：{error}", { error: r.error })) : null,
      result ? h("p", {}, _t("检查 {total} 条 · 归并为 {merged} 组 · 精简 {simplified} 条 · 冲突 {conflicts} 处", { total: result.total, merged: result.merged, simplified: result.simplified, conflicts: result.conflicts })) : null,
      h("p", {class:"muted small"}, r?.phase === "applied" ? _t("已应用 {v1} 项整理结果。冲突请在「动态」中逐条裁决。", { v1: r.applied ?? 0 }) : _t("同一原则的不同侧面合成一条，每条不超过 60 字、不写技术细节。原话与来源保留，确认后才生效。")),
      ready && result.pinned ? h("p", {class:"muted small"}, _t("含 {pinned} 项人工固定：默认不勾选，需要时手动勾上。", { pinned: result.pinned })) : null,
      result?.skipped ? h("p", {class:"muted small"}, _t("{skipped} 条为导入或已有冲突，保留不动。", { skipped: result.skipped })) : null,
      result?.limited || result?.failures ? h("p", {class:"warn-text small"}, _t("本次检查未全部完成{v1}，可重新检查。", { v1: result.failures ? _t("（模型返回不合规）") : _t("（已达单次上限）") })) : null),
    ready && result.units.length ? h("ul", {class:"pm-review-units"}, result.units.map(u => pmReviewUnit(d, u, sel))) : null,
    st.reviewError ? h("p", {role:"alert", class:"warn-text"}, st.reviewError) : null,
    r && r.phase !== "running" ? h("footer", {class:"pm-review-actions"},
      ready && result.units.length ? h("span", {class:"muted small pm-review-count"}, _t("已选 {size} / {length} 项", { size: sel.size, length: result.units.length })) : null,
      h("button", {type:"button", class:"btn small", disabled:st.reviewBusy, onclick:() => void pmStartReview(d, r.scope)}, _t("重新检查")),
      ready && result.units.length ? h("button", {type:"button", class:"btn primary small pm-review-apply", disabled:st.reviewBusy || !sel.size, onclick:() => void pmApplyReview(d)}, st.reviewBusy ? _t("正在应用…") : _t("确认应用（{size} 项）", { size: sel.size })) : null,
      ready && !result.units.length ? h("span", {class:"muted small"}, (result.failures || result.limited) ? _t("检查未完成，请重试") : _t("未发现需要调整的内容")) : null) : null);
}
const pmTopicsEntry = d => { const st = pmTopicState(d); return st.entry ? st.items.find(t => t.id === st.entry) || null : null; };
function pmTopicDrawer(d, t) {
  const st = pmTopicState(d);
  const dialog = h("dialog", {class:"resource-drawer pm-drawer", "aria-label":_t("记忆详情"), closedby:"any", onclose:() => { if (st.entry === t.id) { st.entry = null; renderPublicMemory(); } }});   // 只处理自己：上一个抽屉的 close 事件可能晚到，那时新的已经打开，不能把它一起关掉
  const sig = t.signals, parts = [];
  if (sig.explicit) parts.push([_t("你明确说过（常设性措辞）"), _t("+3（{explicit} 次）", { explicit: sig.explicit })]);
  if (sig.remembered) parts.push([_t("你明说了「记住」"), _t("至少按需（下限 4 分）")]);
  if (sig.redLine) parts.push([_t("做错代价大"), "+2"]);
  if (sig.crossFeature) parts.push([_t("换个功能也成立"), "+1"]);
  if (sig.sessions > 1) parts.push([_t("在 {sessions} 个会话里出现", { sessions: sig.sessions }), `+${Math.min(sig.sessions - 1, 3)}`]);
  dialog.append(h("div", {class:"pm-detail"},
    h("header", {class:"pm-detail-head"},
      h("span", {class:"pm-breadcrumb"}, _t("记忆详情")),
      h("span", {class:"pm-detail-head-note"}, t.pending ? _t("冲突待确认") : _t("{v1} · {score} 分", { v1: PM_TIER[t.tier] || t.tier, score: t.score })),
      h("button", {type:"button", class:"pm-back pm-detail-close", "aria-label":_t("关闭"), onclick:() => dialog.close()}, _t("关闭"), h("span", {"aria-hidden":"true"}, "✕"))),
    h("div", {class:"pm-detail-body"},
      h("div", {class:"pm-detail-main"},
        h("h2", {class:"pm-detail-title"}, t.statement),
        h("div", {class:"pm-detail-chips"},
          h("span", {class:"pi-memory-path pm-scope"}, pmTScopeLabel(pmTScope(t))),
          t.domain === "personal" ? h("span", {class:"pi-memory-path pm-kind"}, t.sub || _t("流程")) : h("span", {class:"pi-memory-path pm-module"}, pmTModuleLabel(st, t)),
          t.pending ? h("span", {class:"pm-topic-tier tier-conflict"}, _t("待确认")) : h("span", {class:`pm-topic-tier tier-${t.tier}`}, PM_TIER[t.tier] || t.tier),
          pmConstraintTag(t, true),
          pmScopeEditorIcon(d, t),
          pmRemoveIcon(d, t)),
        pmScopeEditor(d, t),
        pmRemoveCard(d, t),
        pmHarnessDecisionCard(d, t, dialog),
        pmConstraintCard(d, t, dialog),
        t.pending ? pmConflictCard(d, t, dialog) : null,
        t.pending ? null
          : h("section", {class:"pm-topic-why", "aria-label":_t("为什么在这里")},
              h("h3", {}, _t("为什么是「") + (PM_TIER[t.tier] || t.tier) + "」"),
              t.autoPromoted && t.tier === "A" ? h("div", {class:"pm-topic-why-row"}, h("span", {}, _t("自动升级来源")), h("span", {class:"pm-topic-why-v pm-wrap"}, _t("按需期间被重提，自动升为常驻"))) : null,
              ...parts.map(([k, v]) => h("div", {class:"pm-topic-why-row"}, h("span", {}, k), h("span", {class:"pm-topic-why-v"}, v))),
              h("p", {class:"muted small"}, t.override?.tier ? _t("消费方式由你指定为{v1}，不随评分自动调整。", { v1: PM_TIER[t.tier] }) : t.autoPromoted && t.tier === "A" ? _t("按需期间在会话中途被重提，已自动升为常驻；可在上方一键退回按需。") : _t("合计 {score} 分：≥ 6 常驻，≥ 4 按需，低于 4 只留在素材层。", { score: t.score })),
              pmIsGoal(t) && t.tier === "A" ? h("p", {class:"muted small"}, _t("目标：每个新会话都带上它，拿来判断新需求是否符合大方向；这里不记进展——进展以 git 为准，当前状态以代码为准。")) : null),
        h("section", {class:"pm-topic-evidence", "aria-label":_t("依据")},
          h("h3", {}, _t("依据（{length}{v2}）", { length: t.evidence.length, v2: t.memberIds?.length > t.evidence.length ? ` / ${t.memberIds.length}` : "" })),
          ...t.evidence.map(e => h("div", {class:"pm-topic-ev"},
            h("p", {class:"pm-topic-quote"}, e.quote),
            h("p", {class:"muted small"}, pmDay(e.at), " · ", h("a", {href:`#/rt/${e.sessionId}`, class:"pm-topic-sess", onclick:() => dialog.close()}, _t("会话 {v1}", { v1: e.sessionId.replace(/^rt-/, "").slice(0, 8) })), e.explicit ? _t(" · 明确指令") : "")))),
        t.history?.length ? h("section", {class:"pm-topic-history", "aria-label":_t("演变")},
          h("h3", {}, _t("表述的演变（旧→新）")),
          ...t.history.map(x => h("p", {class:"muted small"}, `${pmDay(x.at)}　${x.statement}`))) : null,
        h("p", {class:"muted small"}, _t("除了裁决冲突、改归类和删除，这里只读：想改内容，说一声让我改。")))),
    h("footer", {class:"pm-detail-foot"},
      h("button", {type:"button", class:"btn primary pm-ask", onclick:() => pmAsk(d, t, dialog)}, _t("问询这条记忆")),
      h("span", {class:"muted small"}, _t("带着它的背景新建会话，接着问")))));
  return dialog;
}
/* ===== 动态：记忆的变更日志（按时间倒序） ===== */
const PM_KIND = {added:_t("新增"), merged:_t("合并"), updated:_t("更新"), superseded:_t("取代"), conflict:_t("冲突待确认"), resolved:_t("已裁决"), promoted:_t("升级"), demoted:_t("降级"), removed:_t("移除")};
const PM_TRIGGER = {instant:_t("实时 · 你说了「记住」"), schedule:_t("每晚梳理"), manual:_t("手动运行"), human:_t("你的裁决")};
const PM_SOURCE = {schedule:_t("每晚梳理"), manual:_t("手动运行"), instant:_t("实时"), human:_t("你的裁决")};
const PM_PERIOD = {all:_t("全部时间"), today:_t("今天"), "7":_t("近 7 天"), "30":_t("近 30 天"), custom:_t("自选日期")};
const pmKindLabel = c => (c.kind === "promoted" || c.kind === "demoted" ? _t("{v1}为{v2}", { v1: PM_KIND[c.kind], v2: PM_TIER[c.tier] || c.tier }) : PM_KIND[c.kind] || c.kind);
const pmChangeScope = c => (c.domain === "personal" ? _t("个人偏好") : c.project || _t("项目"));
function pmFeedFilters(d) {
  const f = pmTopicState(d).feed;
  const st = pmTopicState(d);
  const change = (key, value) => {
    f[key] = value;
    f.request = (f.request || 0) + 1; f.items = []; f.daily = []; f.runs = []; f.total = 0; f.state = "idle";
    renderPublicMemory();
  };
  const chip = (label, key, value) => h("button", {type:"button", class:`pm-chip ${(f[key] || "all") === value ? "active" : ""}`, "aria-pressed":String((f[key] || "all") === value), onclick:() => change(key, value)}, label);
  const eu = st.entryUnread;
  const onlyNew = !!f.since;
  const sheet = !!st.feedSheet;
  const activeFeed = [(f.kind && f.kind !== "all"), (f.source && f.source !== "all"), (f.period && f.period !== "all")].filter(Boolean).length;
  const closeSheet = () => { st.feedSheet = false; renderPublicMemory(); };
  const reset = () => { Object.assign(f, {kind:"all", source:"all", period:"all", from:"", to:""}); f.request = (f.request || 0) + 1; f.items = []; f.daily = []; f.runs = []; f.total = 0; f.state = "idle"; renderPublicMemory(); };
  const scope = (label, active, patch) => h("button", {type:"button", class:`pm-chip ${active ? "active" : ""}`, "aria-pressed":String(active), onclick:() => { Object.assign(f, patch); f.period = "all"; f.from = ""; f.to = ""; f.source = "all"; f.kind = "all"; f.request = (f.request || 0) + 1; f.items = []; f.daily = []; f.runs = []; f.total = 0; f.state = "idle"; renderPublicMemory(); }}, label);
  return h("section", {class:"pm-feed-filters pm-topic-filters", "aria-label":_t("动态筛选")},
    h("div", {class:"pm-scope-row"},
      eu ? h("div", {class:"pm-filter-line pm-scope-line", role:"group", "aria-label":_t("范围")}, h("span", {class:"pm-filter-label"}, _t("范围")),
        scope(_t("全部"), !onlyNew, {since:""}), scope(_t("仅看有变动 {v1}", { v1: onlyNew && f.state === "ready" ? f.total : eu.count }), onlyNew, {since:eu.since})) : null,
      // 时间是最常改的一维：页面上显示当前值、点开同一个面板；面板里还有自选日期
      h("button", {type:"button", class:`pm-select pm-scope-pick${f.period && f.period !== "all" ? " has-filter" : ""}`, "aria-expanded":String(sheet), onclick:() => { st.feedSheet = true; renderPublicMemory(); }},
        h("span", {class:"pm-select-label"}, _t("时间")), h("span", {class:"pm-select-value"}, PM_PERIOD[f.period || "all"]), pmIcon("down")),
      h("button", {type:"button", class:`btn ghost small pm-filter-open${activeFeed ? " has-filter" : ""}`, "aria-expanded":String(sheet), "aria-haspopup":"dialog", onclick:() => { st.feedSheet = !sheet; renderPublicMemory(); queueMicrotask(() => d.root.querySelector(".pm-sheet")?.focus({preventScroll:true})); }},
        pmIcon("funnel"), _t("筛选"), activeFeed ? h("span", {class:"pm-filter-count"}, String(activeFeed)) : null)),
    pmSheet(d, {open:sheet, label:_t("筛选动态"), title:_t("筛选"), onClose:closeSheet, body:[
      h("div", {class:"pm-filter-line pm-sheet-line", role:"group", "aria-label":_t("时间范围")}, h("span", {class:"pm-filter-label"}, _t("时间")), chip(_t("全部"), "period", "all"), chip(_t("今天"), "period", "today"), chip(_t("近 7 天"), "period", "7"), chip(_t("近 30 天"), "period", "30"), chip(_t("自选日期"), "period", "custom")),
      f.period === "custom" ? h("div", {class:"pm-feed-dates pm-sheet-dates"},
        ...[["from",_t("开始日期")],["to",_t("结束日期")]].map(([key,label]) => h("label", {}, h("span", {class:"pm-feed-date-label"}, label), h("input", {type:"date", value:f[key] || "", "aria-label":label, title:_t("{label}（北京时间）", { label }), onchange:e => change(key, e.target.value)}))),
        h("span", {class:"muted small pm-feed-date-hint"}, _t("北京时间，含首尾两天"))) : null,
      h("div", {class:"pm-filter-line pm-sheet-line", role:"group", "aria-label":_t("操作类型")}, h("span", {class:"pm-filter-label"}, _t("操作")), chip(_t("全部"), "kind", "all"), ...Object.entries(PM_KIND).map(([value,label]) => chip(label, "kind", value))),
      h("div", {class:"pm-filter-line pm-sheet-line", role:"group", "aria-label":_t("来源")}, h("span", {class:"pm-filter-label"}, _t("来源")), chip(_t("全部"), "source", "all"), ...Object.entries(PM_SOURCE).map(([value,label]) => chip(label, "source", value))),
      ],
      actions:[h("button", {type:"button", class:"btn ghost", onclick:reset}, _t("重置")), h("button", {type:"button", class:"btn primary", onclick:closeSheet}, _t("完成"))]}));
}
function pmFeedQuery(f) {
  const q = new URLSearchParams();
  if (f.kind && f.kind !== "all") q.set("kind", f.kind);
  if (f.since) { q.set("since", f.since); q.set("excludeSource", "human"); }   // 未读不计你自己的裁决
  if (f.source && f.source !== "all") q.set("source", f.source);
  if (f.period === "custom") { if (f.from) q.set("from", f.from); if (f.to) q.set("to", f.to); }
  else if (f.period && f.period !== "all") {
    const now = Date.now() + 8 * 3600000, day = t => new Date(t).toISOString().slice(0, 10);
    q.set("from", day(now - ((f.period === "today" ? 1 : Number(f.period)) - 1) * 86400000)); q.set("to", day(now));
  }
  return q.size ? `&${q}` : "";
}
async function pmLoadFeed(more = false) {
  const d = pmPage; if (!d) return; const f = pmTopicState(d).feed;
  if (f.state === "loading") return;
  const request = f.request = (f.request || 0) + 1;
  f.state = "loading"; f.error = ""; renderPublicMemory();
  try {
    const before = more && f.items.length ? `&before=${encodeURIComponent(f.items[f.items.length - 1].id)}` : "";
    const res = await api(`${PM_API}/pipeline/changes?limit=30${before}${pmFeedQuery(f)}`);
    if (pmPage !== d || f.request !== request) return;
    f.items = more ? [...f.items, ...(res.changes || [])] : (res.changes || []); f.daily = res.daily || []; f.runs = res.runs || []; f.total = res.total || 0; f.state = "ready"; f.loadedAt = Date.now();
    void pmMarkFeedSeen(d);
  } catch (e) { if (pmPage === d && f.request === request) { f.state = "error"; f.error = pmMessage(e); } }
  finally { if (pmPage === d && f.request === request) renderPublicMemory(); }
}
/** 看过「动态」就标已读：徽标立刻消失，已读到最新那条新增（服务端记，多端共用）。失败不打扰，下次进来还会提示。 */
async function pmMarkFeedSeen(d) {
  const st = pmTopicState(d), u = st.unread;
  if (!u || st.view !== "feed") return;
  st.unread = null; renderPublicMemory();
  try { await api(`${PM_API}/pipeline/feed-seen`, {method:"POST", body:JSON.stringify({upTo:u.latestAt})}); }
  catch { if (pmPage === d && !st.unread) { st.unread = u; renderPublicMemory(); } }
}
/** 裁决一条冲突：采用新的（取代旧的）/ 保留旧的。成功后列表和动态都重新读。 */
async function pmResolve(d, id, choice, dialog) {
  const st = pmTopicState(d); if (st.resolving) return;
  st.resolving = id; st.error = ""; renderPublicMemory();
  try { await api(`${PM_API}/pipeline/topics/${encodeURIComponent(id)}/resolve`, {method:"POST", body:JSON.stringify({choice})}); st.entry = null; st.state = "idle"; st.feed.state = "idle"; dialog?.close?.(); }
  catch (e) { st.error = pmMessage(e); }
  st.resolving = ""; renderPublicMemory();
}
/** 人判定一条归属：选归属（个人偏好 / 项目）→ 选性质 / 模块 → 确定。成功后这条不再待判定，列表重读。 */
async function pmResolveScope(d, o) {
  const st = pmTopicState(d), draft = st.scopeDraft;
  if (!draft || draft.id !== o.id || !draft.domain) return;
  if (draft.domain === "personal" ? !draft.sub : (!draft.project || !draft.module)) return;
  st.resolving = o.id; st.error = ""; renderPublicMemory();
  try {
    await api(`${PM_API}/pipeline/scopes/${encodeURIComponent(o.id)}/resolve`, {method:"POST", body:JSON.stringify({domain:draft.domain, project:draft.domain === "project" ? draft.project : null, sub:draft.domain === "personal" ? draft.sub : null, module:draft.domain === "project" ? draft.module : null})});
    st.scopes = st.scopes.filter(x => x.id !== o.id);
    st.scopeDraft = null; st.state = "idle"; st.feed.state = "idle";
  } catch (e) { st.error = pmMessage(e); }
  st.resolving = ""; renderPublicMemory();
}
/**
 * 改归类：给一条已生效的记忆换归属 / 子类。人改过之后写 override.scope，流水线不再按成员多数票改回去；
 * 换到一个已有同名同子类的条目就并过去（服务端处理），列表与动态都重读。
 */
async function pmRescopeTopic(d, t) {
  const st = pmTopicState(d), r = st.rescope;
  if (!r || r.id !== t.id) return;
  if (r.domain === "personal" ? !r.sub : (!r.project || !r.module)) return;
  st.resolving = t.id; st.error = ""; renderPublicMemory();
  try {
    // 先改归类 / 消费方式（可能并入别的条目，所以约束要落在返回的编号上），再改约束类型；两者哪个没变就不调
    let topicId = t.id;
    if (pmScopeChanged(r, t)) {
      const res = await api(`${PM_API}/pipeline/topics/${encodeURIComponent(t.id)}/scope`, {method:"POST", body:JSON.stringify({tier:r.tier, domain:r.domain, project:r.domain === "project" ? r.project : null, sub:r.domain === "personal" ? r.sub : null, module:r.domain === "project" ? r.module : null})});
      topicId = res?.topicId || t.id;
    }
    if (pmConstraintChanged(r, t)) await pmPostConstraint(topicId, r.constraint, r.constraint === "hard" ? r.draft?.draft : null);
    st.rescope = null; st.state = "idle"; st.feed.state = "idle";
  } catch (e) { st.error = pmMessage(e); }
  st.resolving = ""; renderPublicMemory();
}
const pmScopeChanged = (r, t) => r.tier !== t.tier || r.domain !== t.domain
  || (r.domain === "personal" ? r.sub !== (t.sub || _t("流程")) : ((r.project || "") !== (t.project || "") || (r.module || "cross") !== (t.module || "cross")));
/** 约束类型是否有改动：待定在编辑里按软约束显示，所以待定 → 软约束要走「约束待定」卡片（或在这里选强约束）。 */
const pmEditLevel = t => { const lv = pmConstraintLevel(t); return lv === "hard" || lv === "needs-rule" ? lv : "soft"; };
const pmConstraintChanged = (r, t) => r.constraint !== pmEditLevel(t) || (r.constraint === "hard" && r.draft?.state === "ready");
/** 设强约束要带上确认过的规则（rule = DeepSeek 写好、人看过的四要素），没有规则服务端会拒绝。 */
const pmPostConstraint = (topicId, level, rule) => api(`${PM_API}/pipeline/topics/${encodeURIComponent(topicId)}/constraint`, {method:"POST", body:JSON.stringify({level, rule:rule || null})});
/**
 * 先生成规则，再确认：切到强约束后点「生成校验规则」，DeepSeek 开推理写四要素（后台跑，1～2 分钟，这里轮询）；
 * 写好后展示给人看，点确认才把记忆标成强约束并绑定这条规则。草稿在 st.rescope.draft：{state: running | ready | error, draft, error, infeasible}。
 */
const PM_DRAFT_POLL_MS = [600, 2000];
const pmDraftUrl = t => `${PM_API}/pipeline/topics/${encodeURIComponent(t.id)}/constraint/draft`;
function pmSetDraft(d, t, draft) {
  const st = pmTopicState(d);
  if (st.rescope?.id !== t.id) return;
  st.rescope = {...st.rescope, draft}; renderPublicMemory();
}
async function pmStartDraft(d, t) {
  const st = pmTopicState(d), r = st.rescope;
  if (!r || r.id !== t.id) return;
  st.rescope = {...r, constraint:"hard", draftChecked:true, draft:{state:"running"}}; st.error = ""; renderPublicMemory();
  try { await api(pmDraftUrl(t), {method:"POST", body:"{}"}); } catch (e) { pmSetDraft(d, t, {state:"error", error:pmMessage(e)}); return; }
  void pmPollDraft(d, t);
}
/** 轮询草稿任务直到结束；st.draftTok 保证同一时刻只有一个轮询在跑（重新生成 / 接上之前的任务都会换新令牌）。 */
async function pmPollDraft(d, t) {
  const st = pmTopicState(d), tok = (st.draftTok = {});
  for (let i = 0; ; i++) {
    await new Promise(res => setTimeout(res, PM_DRAFT_POLL_MS[Math.min(i, PM_DRAFT_POLL_MS.length - 1)]));
    if (pmPage !== d || st.draftTok !== tok || st.rescope?.id !== t.id || st.rescope.draft?.state !== "running") return;   // 关了面板 / 换了页 / 又点了重新生成
    let job; try { job = (await api(pmDraftUrl(t))).job; } catch (e) { pmSetDraft(d, t, {state:"error", error:pmMessage(e)}); return; }
    if (!job) { pmSetDraft(d, t, {state:"error", error:_t("生成任务不见了，请重新生成")}); return; }
    if (job.state === "ready") { pmSetDraft(d, t, {state:"ready", draft:job.draft, at:job.finishedAt}); return; }
    if (job.state === "error") { pmSetDraft(d, t, {state:"error", error:job.error || _t("没有写成"), infeasible:!!job.infeasible, at:job.finishedAt}); return; }
  }
}
/**
 * 打开铅笔、切到强约束时先问服务端：这条记忆有没有进行中或已写好的规则草稿（草稿在服务端落盘，退出界面 / 服务重启都还在）。
 * 进行中 → 接着显示「生成中」继续等；已写好 → 直接展示并标「上次生成的」，仍可重新生成；没有 → 保持原样（autoStart 时直接开始生成）。
 */
async function pmResumeDraft(d, t, autoStart) {
  const st = pmTopicState(d), r = st.rescope;
  if (!r || r.id !== t.id || r.draftChecked) return;
  st.rescope = {...r, draftChecked:true, draft:{state:"checking"}}; renderPublicMemory();
  let job = null; try { job = (await api(pmDraftUrl(t))).job; } catch { /* 查不到就当没有 */ }
  const now = pmTopicState(d).rescope;
  if (pmPage !== d || now?.id !== t.id || now.draft?.state !== "checking") return;   // 期间关了面板，或用户已经点了生成
  if (!job || (autoStart && job.state === "error" && !job.infeasible)) { pmSetDraft(d, t, null); if (autoStart) void pmStartDraft(d, t); return; }
  if (job.state === "running") { pmSetDraft(d, t, {state:"running", at:job.startedAt, restored:true}); void pmPollDraft(d, t); return; }
  pmSetDraft(d, t, job.state === "ready" ? {state:"ready", draft:job.draft, at:job.finishedAt, restored:true} : {state:"error", error:job.error || _t("没有写成"), infeasible:!!job.infeasible, at:job.finishedAt, restored:true});
}
/** 待定卡片的「设为强约束」：打开铅笔面板、选强约束；有之前的草稿就接着用，没有才开始生成。 */
function pmOpenHardEditor(d, t) {
  const st = pmTopicState(d);
  st.rescope = {id:t.id, tier:t.tier, constraint:"hard", draft:null, domain:t.domain, project:t.project || "", sub:t.domain === "personal" ? t.sub : "", module:t.domain === "project" ? (t.module || "cross") : ""};
  st.error = ""; renderPublicMemory(); void pmResumeDraft(d, t, true);
}
/** 铅笔面板里「强约束」下面的规则区：没有规则先生成；生成中；写好了看四要素；写不成说原因。 */
function pmRuleDraftBlock(d, t, r, busy) {
  const st = pmTopicState(d), draft = r.draft, cur = t.constraint?.level === "hard" ? pmRuleOf(st, t) : null;
  const regen = label => h("button", {type:"button", class:"btn small ghost", disabled:busy, onclick:() => void pmStartDraft(d, t)}, label);
  const when = d0 => d0?.restored && d0.at ? h("p", {class:"muted small pm-rule-draft-when"}, _t("上次生成的 · {v1}", { v1: pmDayTime(d0.at) })) : null;
  if (draft?.state === "checking") return h("div", {class:"pm-rule-draft", role:"status", "aria-live":"polite"},
    h("p", {class:"muted small"}, _t("正在查看有没有之前生成的规则…")));
  if (draft?.state === "running") return h("div", {class:"pm-rule-draft", role:"status", "aria-live":"polite"},
    h("p", {class:"pm-rule-draft-status"}, h("span", {class:"pm-rule-draft-dot", "aria-hidden":"true"}), draft.restored ? _t("接着之前的生成（{v1} 开始），通常要 1～2 分钟", { v1: pmDayTime(draft.at) }) : _t("DeepSeek 正在开推理写校验规则，通常要 1～2 分钟")),
    h("p", {class:"muted small"}, _t("写好后会在这里展示四要素，你确认后才会标成强约束。")));
  if (draft?.state === "error") return h("div", {class:"pm-rule-draft"}, when(draft),
    h("p", {role:"alert", class:"warn-text"}, draft.infeasible ? _t("没写成规则：{error}", { error: draft.error }) : _t("生成失败：{error}", { error: draft.error })),
    draft.infeasible ? h("p", {class:"muted small"}, _t("这条要求没法在回合结束时事后检查，不能成为强约束；可以选「待补规则」或「软约束」。")) : null,
    h("div", {class:"pm-rule-draft-actions"}, regen(_t("重新生成"))));
  if (draft?.state === "ready") return h("div", {class:"pm-rule-draft"}, when(draft),
    h("p", {class:"pm-rule-draft-title"}, h("b", {}, draft.draft.title)),
    pmRuleSpec(pmWithNode(draft.draft)),
    h("p", {class:"muted small"}, draft.draft.ruleId ? _t("这条要求检查的正是平台已有的一条代码规则，会用代码判定。") : _t("这是 DeepSeek 写的规则草稿：确认后才绑定到这条记忆并标成强约束，每轮结束由判定模型按这四条核对。")),
    h("div", {class:"pm-rule-draft-actions"}, regen(_t("重新生成"))));
  if (cur) return h("div", {class:"pm-rule-draft"},
    h("p", {class:"pm-rule-draft-title"}, h("b", {}, cur.title)), pmRuleSpec(cur),
    h("div", {class:"pm-rule-draft-actions"}, regen(_t("重新生成规则"))));
  return h("div", {class:"pm-rule-draft"},
    h("p", {class:"muted small"}, _t("强约束必须先有校验规则：先让 DeepSeek 开推理写好四要素（校验节点、校验对象范围、校验规则、结果反馈），你确认后才会标成强约束。")),
    h("div", {class:"pm-rule-draft-actions"}, h("button", {type:"button", class:"btn small primary", disabled:busy, onclick:() => void pmStartDraft(d, t)}, _t("生成校验规则"))));
}
/** 约束待定卡片：判定模型拿不准时交给人，一键定强 / 软约束；强约束的检测规则可以之后在铅笔面板里挑。 */
async function pmDecideConstraint(d, t, level) {
  const st = pmTopicState(d);
  st.resolving = t.id; st.error = ""; renderPublicMemory();
  try { await pmPostConstraint(t.id, level, null); st.state = "idle"; st.feed.state = "idle"; }
  catch (e) { st.error = pmMessage(e); }
  st.resolving = ""; renderPublicMemory();
}
function pmConstraintCard(d, t, dialog) {
  if (t.pending) return null;
  const st = pmTopicState(d), c = t.constraint, lv = pmConstraintLevel(t), busy = st.resolving === t.id;
  const stat = st.enforce?.[t.id];
  if (lv === "hard" && st.enforce === undefined) { st.enforce = null; void pmLoadEnforcement(d); }
  if (lv === "uncertain") return h("section", {class:"pm-conflict-card pm-constraint-card", "aria-label":_t("判定约束类型"), "data-id":t.id},
    h("p", {class:"pm-conflict-lead"}, _t("这条要不要强约束？判定模型拿不准。你决定之前，它按软约束处理。设为强约束要先让 DeepSeek 开推理写好校验规则，你确认后才生效。")),
    c?.reason ? h("p", {class:"muted small"}, _t("拿不准的原因：{reason}", { reason: c.reason })) : null,
    st.error ? h("p", {role:"alert", class:"warn-text"}, st.error) : null,
    h("div", {class:"pm-conflict-actions"},
      h("button", {type:"button", class:"btn small primary", disabled:busy, onclick:() => pmOpenHardEditor(d, t)}, _t("设为强约束 · 先生成规则")),
      h("button", {type:"button", class:"btn small", disabled:busy, onclick:() => void pmDecideConstraint(d, t, "soft")}, busy ? _t("保存中…") : _t("软约束"))));
  if (lv === "needs-rule") return h("section", {class:"pm-topic-why pm-constraint-why", "aria-label":_t("待补规则说明")},
    h("h3", {}, _t("待补规则")),
    h("div", {class:"pm-topic-why-row"}, h("span", {}, _t("来源")), h("span", {class:"pm-topic-why-v pm-wrap"}, c?.by === "human" ? _t("你指定的") : c?.by === "cue" ? _t("原话里有「必须 / 一定」这类强制措辞") : _t("判定模型认为适合强约束"))),
    c?.reason ? h("div", {class:"pm-topic-why-row"}, h("span", {}, _t("缺什么")), h("span", {class:"pm-topic-why-v pm-wrap"}, c.reason)) : null,
    h("p", {class:"muted small"}, _t("要被标成强约束，必须绑定校验规则（校验节点、校验对象范围、校验规则、结果反馈都要写清楚）。现在还没有写成：它先按软约束注入，不会被检查。点铅笔选「强约束」，让 DeepSeek 开推理写好规则，确认后就升为强约束。")));
  if (lv !== "hard") return null;
  const by = c?.by === "human" ? _t("你指定的") : c?.by === "cue" ? _t("原话里有「必须 / 一定」这类强制措辞，默认强约束") : _t("判定模型认为需要强约束");
  const rule = pmRuleOf(st, t);
  const mode = c?.mode === "observe" ? "observe" : "enforce";
  const hRule = (st.harness?.rules || []).find(r => r.topicId === t.id && r.active);
  const activeRuleId = hRule?.ruleId || rule?.id || (rule ? `model:${t.id}` : "");
  const ruleHref = activeRuleId ? `#/settings/memoryharness/r-${encodeURIComponent(t.id)}__${encodeURIComponent(String(activeRuleId).replace(/^model:/, "model_"))}` : "";
  return h("section", {class:"pm-topic-why pm-constraint-why", "aria-label":_t("强约束说明")},
    h("h3", {}, _t("强约束")),
    h("div", {class:"pm-topic-why-row"}, h("span", {}, _t("运行模式")), h("span", {class:"pm-topic-why-v pm-wrap"}, mode === "observe" ? (hRule?.observeReady ? _t("观察期（只记不拦 · 已满可转正）") : _t("观察期（只记不拦）")) : _t("正式生效（会打回）"))),
    h("div", {class:"pm-topic-why-row"}, h("span", {}, _t("来源")), h("span", {class:"pm-topic-why-v"}, by)),
    h("div", {class:"pm-topic-why-row"}, h("span", {}, _t("校验规则")), h("span", {class:"pm-topic-why-v pm-wrap"}, rule?.title || "—")),
    h("div", {class:"pm-topic-why-row"}, h("span", {}, _t("判定方式")), h("span", {class:"pm-topic-why-v pm-wrap"}, rule?.by === "code" ? _t("代码判定（确定、不额外耗模型）") : _t("回合结束由判定模型按下面四条核对；拿不准一律放行"))),
    pmRuleSpec(rule),
    h("div", {class:"pm-topic-why-row"}, h("span", {}, _t("检查结果")), h("span", {class:"pm-topic-why-v"}, stat ? _t("通过 {pass} 次 · 未通过 {fail} 次", { pass: stat.pass, fail: stat.fail }) : _t("还没有会话被检查过"))),
    ruleHref ? h("a", {class:"pm-harness-link", href:ruleHref, onclick:() => dialog?.close?.()}, _t("查看逐轮记录 ›")) : null,
    h("p", {class:"muted small"}, mode === "observe" ? _t("当前处于观察期，只记录不打回；转正后未做到才会被要求补齐，最多提醒 2 次。") : _t("新会话开头会带上它，按上面的节点自动检查；没做到会被要求补齐，最多提醒 2 次。")));
}
async function pmLoadEnforcement(d) {
  const st = pmTopicState(d);
  try { st.enforce = (await api(`${PM_API}/enforcement`)).stats || {}; } catch { st.enforce = {}; }
  if (pmPage === d) renderPublicMemory();
}
async function pmLoadHarness(d) {
  const st = pmTopicState(d);
  try { st.harness = await api("/api/memory/harness/overview"); } catch { st.harness = { rules: [], topics: [], attention: [] }; }
  if (pmPage === d) renderPublicMemory();
}
async function pmHarnessAct(d, t, req, okText, closeDialog) {
  const st = pmTopicState(d);
  if (st.resolving) return;
  st.resolving = t.id; st.error = ""; renderPublicMemory();
  try {
    await api(req.url, { method: "POST", body: JSON.stringify(req.body || {}) });
    st.state = "idle"; st.feed.state = "idle"; st.harness = undefined;
    if (closeDialog) { st.entry = null; closeDialog.close?.(); }
    window.piNotice?.show({ key: "pm-harness-act", tone: "ok", text: okText });
  } catch (e) { st.error = pmMessage(e); }
  st.resolving = ""; renderPublicMemory();
}
/** 方案 B 记忆详情顶部集中决策卡：观察期转正、重提自动升常驻退回按需、90 天久未复核（保留 / 降为素材）、常驻软约束重提建议补规则。 */
function pmHarnessDecisionCard(d, t, dialog) {
  if (t.pending || t.tier === "material") return null;
  const st = pmTopicState(d);
  if (st.harness === undefined) { st.harness = null; void pmLoadHarness(d); }
  const hRule = (st.harness?.rules || []).find(r => r.topicId === t.id && r.active);
  const hTopic = (st.harness?.topics || []).find(x => x.id === t.id);
  const suggest = (st.harness?.attention || []).find(a => a.kind === "repeat-suggest-rule" && a.topicId === t.id);
  const isObserve = pmConstraintLevel(t) === "hard" && t.constraint?.mode === "observe";
  const canRevert = !!t.autoPromoted && t.tier === "A";
  const isStale = !!hTopic?.flags?.includes("stale");
  if (!isObserve && !canRevert && !isStale && !suggest) return null;
  const busy = st.resolving === t.id;
  const notes = [];
  const actions = [];
  let badgeText = _t("待你拍板"), badgeTone = "accent";
  if (isObserve) {
    const pctText = hRule && hRule.failRate !== null ? _t("未通过率 {v1}%，判错 {falsePositives} 次", { v1: Math.round(hRule.failRate * 100), falsePositives: hRule.falsePositives }) : _t("当前只记不拦");
    notes.push(hRule?.observeReady
      ? _t("规则已观察满 {observeChecks} 次（{observeDays} 天），{pctText}，可转正开始打回。", { observeChecks: hRule.observeChecks, observeDays: hRule.observeDays, pctText })
      : _t("规则正在观察期（{v1}）。", { v1: hRule ? _t("适用 {observeChecks}/20 次 · 已观察 {observeDays}/7 天", { observeChecks: hRule.observeChecks, observeDays: hRule.observeDays }) : _t("只记不拦") }));
    badgeText = hRule?.observeReady ? _t("观察期 · 可转正") : _t("观察期");
    actions.push(h("button", { type: "button", class: `btn small${hRule?.observeReady ? " primary" : ""}`, disabled: busy, onclick: () => void pmHarnessAct(d, t, { url: "/api/memory/harness/rules/mode", body: { topicId: t.id, mode: "enforce" } }, _t("已转正：后续不通过将要求补齐重做")) }, busy ? _t("处理中…") : (hRule?.observeReady ? _t("转正开始打回") : _t("提前转正"))));
  }
  if (canRevert) {
    notes.push(_t("本条目曾因会话中途被重提，自动从按需升为常驻。"));
    if (!isObserve) { badgeText = _t("自动升常驻"); badgeTone = "warn"; }
    actions.push(h("button", { type: "button", class: "btn small", disabled: busy, onclick: () => void pmHarnessAct(d, t, { url: `/api/memory/harness/topics/${encodeURIComponent(t.id)}/revert-tier`, body: {} }, _t("已退回按需层，后续不再自动升级")) }, busy ? _t("处理中…") : _t("退回按需")));
  }
  if (suggest) {
    notes.push(_t("常驻软约束已累计被重提 {v1} 次，建议补规则转强约束。", { v1: suggest.count || 2 }));
    if (!isObserve && !canRevert) { badgeText = _t("建议补规则"); badgeTone = "warn"; }
    actions.push(h("button", { type: "button", class: "btn small primary", disabled: busy, onclick: () => pmOpenHardEditor(d, t) }, _t("生成校验规则")));
  }
  if (isStale) {
    const days = Math.max(90, Math.floor((Date.now() - Date.parse(hTopic.lastTouchAt || hTopic.lastSaidAt || "")) / 86_400_000) || 90);
    notes.push(_t("已 {days} 天无重提、无查阅、无规则触发（{v2}层），请选择保留或降为素材。", { days, v2: t.tier === "A" ? _t("常驻") : _t("按需") }));
    if (!isObserve && !canRevert && !suggest) { badgeText = _t("久未复核"); badgeTone = ""; }
    actions.push(
      h("button", { type: "button", class: "btn small primary", disabled: busy, onclick: () => void pmHarnessAct(d, t, { url: `/api/memory/harness/topics/${encodeURIComponent(t.id)}/review`, body: { action: "keep" } }, _t("已保留，90 天复核期已重置")) }, busy ? _t("处理中…") : _t("保留（重置 90 天）")),
      h("button", { type: "button", class: "btn small", disabled: busy, onclick: () => void pmHarnessAct(d, t, { url: `/api/memory/harness/topics/${encodeURIComponent(t.id)}/review`, body: { action: "demote-material" } }, _t("已降为素材，不再注入会话"), dialog) }, busy ? _t("处理中…") : _t("降为素材")));
  }
  return h("section", { class: "pm-harness-decision", "aria-label": _t("这条记忆的可拍板项") },
    h("div", { class: "pm-harness-decision-head" }, h("b", {}, _t("这条记忆有可拍板项")), h("span", { class: `badge${badgeTone ? ` ${badgeTone}` : ""}` }, badgeText)),
    h("p", {}, notes.join(" ")),
    st.error ? h("p", { role: "alert", class: "warn-text" }, st.error) : null,
    h("div", { class: "pm-harness-decision-actions" }, ...actions));
}
/** 归类旁边的小铅笔：点它展开「改归类」（归属 / 子类）。待裁决冲突没有这个入口。 */
function pmScopeEditorIcon(d, t) {
  const st = pmTopicState(d);
  if (t.pending) return null;
  const open = st.rescope?.id === t.id;
  const label = t.override?.scope ? _t("改归类（归属是你定的，流水线不再改回去）") : _t("改归类");
  return h("button", {type:"button", class:"btn ghost small pi-memory-icon-button pm-rescope-icon", "aria-label":_t("改归类"), "aria-expanded":String(open), title:label, disabled:st.resolving === t.id,
    onclick:() => { st.rescope = open ? null : {id:t.id, tier:t.tier, constraint:pmEditLevel(t), draft:null, domain:t.domain, project:t.project || "", sub:t.domain === "personal" ? t.sub : "", module:t.domain === "project" ? (t.module || "cross") : ""}; st.error = ""; renderPublicMemory(); if (!open && pmEditLevel(t) === "hard") void pmResumeDraft(d, t, false); }}, pmIcon("edit"));
}
/** 归类旁边的小垃圾桶：点它出确认卡片，确认后才真删。 */
function pmRemoveIcon(d, t) {
  const st = pmTopicState(d);
  const open = st.remove?.id === t.id;
  return h("button", {type:"button", class:"btn ghost small pi-memory-icon-button pm-remove-icon", "aria-label":_t("删除这条记忆"), "aria-expanded":String(open), title:_t("删除这条记忆"), disabled:st.resolving === t.id,
    onclick:() => { st.remove = open ? null : {id:t.id}; st.rescope = null; st.error = ""; renderPublicMemory(); }}, pmIcon("trash"));
}
/** 真删：DELETE 这条记忆，成功后关详情、列表与动态重读。 */
async function pmRemoveTopic(d, t) {
  const st = pmTopicState(d);
  if (st.resolving) return;
  st.resolving = t.id; st.error = ""; renderPublicMemory();
  try {
    await api(`${PM_API}/pipeline/topics/${encodeURIComponent(t.id)}`, {method:"DELETE"});
    st.remove = null; st.rescope = null; st.entry = null; st.state = "idle"; st.feed.state = "idle";
  } catch (e) { st.error = pmMessage(e); }
  st.resolving = ""; renderPublicMemory();
}
/** 删除确认卡：说清删了会怎样，删与取消都在卡片底部（窄屏也先看得见）。 */
function pmRemoveCard(d, t) {
  const st = pmTopicState(d);
  if (st.remove?.id !== t.id) return null;
  const busy = st.resolving === t.id;
  return h("section", {class:"pm-conflict-card pm-remove-card", "aria-label":_t("确认删除这条记忆")},
    h("p", {class:"pm-conflict-lead"}, _t("删除后这条记忆不再注入、也不进按需索引；原话与会话记录保留，动态里能看到这次删除。")),
    h("p", {class:"pm-remove-statement"}, t.statement),
    st.error ? h("p", {role:"alert", class:"warn-text"}, st.error) : null,
    h("div", {class:"pm-conflict-actions"},
      h("button", {type:"button", class:"btn small danger", disabled:busy, onclick:() => void pmRemoveTopic(d, t)}, busy ? _t("删除中…") : _t("删除")),
      h("button", {type:"button", class:"btn small ghost", disabled:busy, onclick:() => { st.remove = null; st.error = ""; renderPublicMemory(); }}, _t("取消"))));
}
/** 模块选项（下拉用）：与筛选行同源（接口 status.modules），「目标」排最前、跨模块收在最后叫「待归类」。 */
const pmModuleOptions = st => [...pmModules(st).filter(m => m.id !== "cross"), ...pmModules(st).filter(m => m.id === "cross")].map(m => ({id:m.id, label:m.id === "cross" ? _t("待归类") : m.name}));
/** 模块下拉：模块有十几项，窄屏 chip 会堆好几行把确定按钮挤出首屏，所以与上面的「项目」同宽同高用下拉。 */
const pmModuleSelect = (st, value, busy, set, label = _t("模块")) => h("select", {"aria-label":label, disabled:busy, onchange: e => set({module:e.target.value})},
  ...(value ? [] : [h("option", {value:"", selected:true, disabled:true}, _t("选一个模块"))]),
  ...pmModuleOptions(st).map(m => h("option", {value:m.id, selected:value === m.id}, m.label)));
/** 详情里的「改归类」卡片：归属（个人偏好 / 项目）+ 分类（个人偏好选性质、项目选模块），确定与取消在卡片底部。 */
function pmScopeEditor(d, t) {
  const st = pmTopicState(d);
  if (t.pending) return null;
  const busy = st.resolving === t.id, r = st.rescope?.id === t.id ? st.rescope : null;
  if (!r) return null;
  const projects = [...new Set([...(Object.keys(st.status?.counts?.projects || {})), ...(t.project ? [t.project] : [])])].sort();
  const set = patch => { st.rescope = {...r, ...patch}; st.error = ""; renderPublicMemory(); };
  const subs = PM_TSUB.personal;
  const changed = pmScopeChanged(r, t) || pmConstraintChanged(r, t);
  // 强约束要先有规则：刚生成好的草稿，或这条本来就是绑了规则的强约束
  const hardReady = r.draft?.state === "ready" || (pmEditLevel(t) === "hard" && !!pmRuleOf(st, t) && r.draft?.state !== "running" && r.draft?.state !== "checking" && r.draft?.state !== "error");
  const ready = r.domain === "personal" ? !!r.sub : (!!r.project && !!r.module);
  return h("section", {class:"pm-conflict-card pm-scope-card pm-rescope", "aria-label":_t("改归类")},
    h("p", {class:"pm-conflict-lead"}, _t("修改归类和消费方式，保存后按你的选择生效。")),
    h("div", {class:"pm-scope-row", role:"group", "aria-label":_t("归属")}, h("span", {class:"pm-feed-label"}, _t("归属")),
      h("button", {type:"button", class:`btn small ${r.domain === "personal" ? "is-on" : ""}`, "aria-pressed":String(r.domain === "personal"), disabled:busy, onclick:() => set({domain:"personal", project:"", module:"", sub:""})}, _t("个人偏好")),
      h("button", {type:"button", class:`btn small ${r.domain === "project" ? "is-on" : ""}`, "aria-pressed":String(r.domain === "project"), disabled:busy || !projects.length, title:projects.length ? _t("改成某个项目的记忆") : _t("还没有可选的项"), onclick:() => set({domain:"project", project:r.project || t.project || projects[0] || "", module:t.domain === "project" ? (t.module || "cross") : "", sub:""})}, _t("项目记忆"))),
    r.domain === "project" ? h("div", {class:"pm-scope-row", role:"group", "aria-label":_t("项目")}, h("span", {class:"pm-feed-label"}, _t("项目")),
      h("select", {"aria-label":_t("项目"), disabled:busy, onchange: e => set({project:e.target.value})}, ...projects.map(p => h("option", {value:p, selected:(r.project || projects[0]) === p}, p)))) : null,
    r.domain === "personal"
      ? h("div", {class:"pm-scope-row", role:"group", "aria-label":_t("性质")}, h("span", {class:"pm-feed-label"}, _t("性质")),
          ...subs.map(x => h("button", {type:"button", class:`btn small ${r.sub === x ? "is-on" : ""}`, "aria-pressed":String(r.sub === x), disabled:busy, onclick:() => set({sub:x})}, x)))
      : h("div", {class:"pm-scope-row", role:"group", "aria-label":_t("模块")}, h("span", {class:"pm-feed-label"}, _t("模块")),
          pmModuleSelect(st, r.module, busy, set)),
    h("div", {class:"pm-scope-row", role:"group", "aria-label":_t("消费方式")}, h("span", {class:"pm-feed-label"}, _t("消费方式")),
      ...["A", "B"].map(tier => h("button", {type:"button", class:`btn small ${r.tier === tier ? "is-on" : ""}`, "aria-pressed":String(r.tier === tier), disabled:busy, onclick:() => set({tier})}, PM_TIER[tier]))),
    h("p", {class:"muted small"}, _t("常驻：每次会话自动带入；按需：相关时从索引查阅。")),
    h("div", {class:"pm-scope-row", role:"group", "aria-label":_t("约束类型")}, h("span", {class:"pm-feed-label"}, _t("约束类型")),
      ...["hard", "needs-rule", "soft"].map(k => h("button", {type:"button", class:`btn small ${r.constraint === k ? "is-on" : ""}`, "aria-pressed":String(r.constraint === k), disabled:busy, onclick:() => { set({constraint:k}); if (k === "hard") void pmResumeDraft(d, t, false); }}, PM_CONSTRAINT[k]))),
    r.constraint === "hard" ? pmRuleDraftBlock(d, t, r, busy) : null,
    h("p", {class:"muted small"}, _t("强约束：绑定 DeepSeek 写好、你确认过的校验规则，平台按规则的节点自动检查，没做到会被要求重做；待补规则：想强约束但规则还没写成，先按软约束处理；软约束：由模型自己决定是否遵循。")),
    st.error ? h("p", {role:"alert", class:"warn-text"}, st.error) : null,
    h("div", {class:"pm-conflict-actions"},
      h("button", {type:"button", class:"btn small primary", disabled:busy || !ready || !changed || (r.constraint === "hard" && !hardReady), onclick:() => void pmRescopeTopic(d, t)}, busy ? _t("保存中…") : (r.constraint === "hard" && r.draft?.state === "ready" ? _t("确认规则并设为强约束") : _t("确定"))),
      h("button", {type:"button", class:"btn small ghost", disabled:busy, onclick:() => { st.rescope = null; st.error = ""; renderPublicMemory(); }}, _t("取消"))));
}
/** 归属待判定卡片：提炼时或开推理二判后仍分不清是个人偏好还是项目，交给人：选归属 → 选性质 / 模块 → 确定。 */
function pmScopeCard(d, o) {
  const st = pmTopicState(d), draft = st.scopeDraft?.id === o.id ? st.scopeDraft : null, busy = st.resolving === o.id;
  const projectName = o.sessionProject || o.suggestion?.project || "";
  const subDraft = draft && draft.domain === "personal" ? {id:o.id, domain:"personal", project:"", sub:draft.sub || "", module:""} : null;
  const modDraft = draft && draft.domain === "project" ? {id:o.id, domain:"project", project:draft.project || projectName, sub:"", module:draft.module || o.suggestion?.module || ""} : null;
  const cur = subDraft || modDraft;
  const setDomain = domain => { st.scopeDraft = domain === "personal" ? {id:o.id, domain, project:"", sub:"", module:""} : {id:o.id, domain, project:projectName, sub:"", module:o.suggestion?.module || ""}; renderPublicMemory(); };
  const set = patch => { if (!cur) return; st.scopeDraft = {...cur, ...patch}; renderPublicMemory(); };
  const scopeName = v => (v === "personal" ? _t("个人偏好") : _t("项目 {v1}", { v1: v.project || "" }).trim());
  const suggest = o.suggestion ? `${scopeName(o.suggestion)} · ${o.suggestion.domain === "personal" ? (o.suggestion.sub || "—") : pmModuleName(st, o.suggestion.module || "cross")}` : "";
  return h("section", {class:"pm-conflict-card pm-scope-card", "aria-label":_t("判定这条的归属"), "data-id":o.id},
    h("p", {class:"pm-conflict-lead"}, _t("这句话归哪一类？你判定之前，它不会被会话读到。")),
    h("div", {class:"pm-scope-quote"}, h("span", {class:"pm-feed-label"}, _t("你说的")), h("p", {}, `“${o.quote}”`)),
    h("p", {class:"pm-scope-rule"}, h("span", {class:"pm-feed-label"}, _t("提炼成")), "：", o.statement),
    o.reason ? h("p", {class:"muted small"}, `${o.reasonSource === "judge" ? _t("开推理再判，仍不确定") : _t("提炼时没把握")}：${o.reason}`) : null,
    o.suggestion ? h("p", {class:"muted small"}, _t("二判倾向：{suggest}", { suggest })) : null,
    h("div", {class:"pm-scope-row", role:"group", "aria-label":_t("归属")}, h("span", {class:"pm-feed-label"}, _t("归属")),
      h("button", {type:"button", class:`btn small ${draft?.domain === "personal" ? "is-on" : ""}`, "aria-pressed":String(draft?.domain === "personal"), disabled:busy, onclick:() => setDomain("personal")}, _t("个人偏好")),
      h("button", {type:"button", class:`btn small ${draft?.domain === "project" ? "is-on" : ""}`, "aria-pressed":String(draft?.domain === "project"), disabled:busy || !projectName, title:projectName ? _t("项目「{projectName}」的记忆", { projectName }) : _t("这条没记到项目"), onclick:() => setDomain("project")}, projectName ? _t("项目 {projectName}", { projectName }) : _t("项目（缺项目名）"))),
    cur?.domain === "personal" ? h("div", {class:"pm-scope-row", role:"group", "aria-label":_t("性质")}, h("span", {class:"pm-feed-label"}, _t("性质")),
      ...PM_TSUB.personal.map(s => h("button", {type:"button", class:`btn small ${cur.sub === s ? "is-on" : ""}`, "aria-pressed":String(cur.sub === s), disabled:busy, onclick:() => set({sub:s})}, s))) : null,
    cur?.domain === "project" ? h("div", {class:"pm-scope-row", role:"group", "aria-label":_t("模块")}, h("span", {class:"pm-feed-label"}, _t("模块")),
      pmModuleSelect(st, cur.module, busy, set)) : null,
    cur ? h("div", {class:"pm-conflict-actions"},
      h("button", {type:"button", class:"btn small primary", disabled:busy || (cur.domain === "personal" ? !cur.sub : (!cur.project || !cur.module)), onclick:() => void pmResolveScope(d, o)}, busy ? _t("保存中…") : _t("确定")),
      h("button", {type:"button", class:"btn small ghost", disabled:busy, onclick:() => { st.scopeDraft = null; renderPublicMemory(); }}, _t("取消"))) : null);
}
/** 冲突卡片：新的说法 vs 已有的，两个按钮。裁决之前已有的照常生效，新的不会被会话读到。 */
function pmConflictCard(d, t, dialog) {
  const st = pmTopicState(d), old = st.items.find(x => x.id === t.pending.withTopicId), busy = st.resolving === t.id;
  return h("section", {class:"pm-conflict-card", "aria-label":_t("冲突待确认"), "data-id":t.id},
    h("p", {class:"pm-conflict-lead"}, _t("新的说法和已有的相反。你裁决之前，已有的照常生效，新的不会被会话读到。")),
    h("div", {class:"pm-conflict-sides"},
      h("div", {class:"pm-conflict-side is-new"}, h("span", {class:"pm-feed-label"}, _t("新的说法")), h("p", {}, t.statement), t.evidence?.[0] ? h("p", {class:"pm-conflict-quote muted small"}, _t("你说过：“{quote}”", { quote: t.evidence[0].quote })) : null),
      h("div", {class:"pm-conflict-side is-old"}, h("span", {class:"pm-feed-label"}, _t("已有的")), h("p", {}, old ? old.statement : _t("（已有的这条已经不在了，冲突会自行消解）")))),
    t.pending.reason ? h("p", {class:"muted small"}, _t("判断依据：{reason}", { reason: t.pending.reason })) : null,
    h("div", {class:"pm-conflict-actions"},
      h("button", {type:"button", class:"btn small", disabled:!!st.resolving || !old, onclick:() => void pmResolve(d, t.id, "adopt", dialog)}, busy ? _t("处理中…") : _t("采用新的")),
      h("button", {type:"button", class:"btn small ghost", disabled:!!st.resolving, onclick:() => void pmResolve(d, t.id, "keep", dialog)}, _t("保留旧的"))));
}
function pmFeedItem(d, c) {
  const st = pmTopicState(d), open = st.items.some(t => t.id === c.topicId);
  const text = open ? h("button", {type:"button", class:"pm-feed-main", "aria-label":_t("查看详情：{statement}", { statement: c.statement }), onclick:() => { st.entry = c.topicId; renderPublicMemory(); }}, c.statement) : h("p", {class:"pm-feed-main"}, c.statement);
  return h("article", {class:`pm-feed-item kind-${c.kind}`, "data-kind":c.kind, "data-id":c.id},
    h("time", {class:"pm-feed-time", datetime:c.at}, pmBj(c.at, {hour:"2-digit", minute:"2-digit"})),
    h("div", {class:"pm-feed-entry"}, h("div", {class:"pm-feed-head"},
      h("span", {class:`pm-feed-kind kind-${c.kind}`}, pmKindLabel(c)),
      h("span", {class:"pm-feed-where"}, pmChangeScope(c)),
      h("span", {class:"pm-feed-source", title:[PM_TRIGGER[c.trigger] || c.trigger, c.note].filter(Boolean).join(" · ")}, PM_TRIGGER[c.trigger] || c.trigger, c.note ? ` · ${c.note}` : "")),
    text,
    c.before ? h("p", {class:"pm-feed-before"}, h("span", {class:"pm-feed-label"}, c.kind === "conflict" ? _t("和已有的相反：") : c.kind === "resolved" ? _t("被忽略的说法：") : _t("之前：")), c.before) : null,
    c.quote ? h("p", {class:"pm-feed-quote"}, `“${c.quote}”`, c.sessionId ? h("a", {href:`#/rt/${c.sessionId}`, class:"pm-topic-sess"}, _t("会话 {v1}", { v1: c.sessionId.replace(/^rt-/, "").slice(0, 8) })) : null) : null));
}
/** 一次定时 / 手动运行的汇总行：这次落下了几类变更；没变化、失败也留一行。 */
function pmFeedRun(r) {
  const parts = Object.entries(PM_KIND).filter(([kind]) => r.kinds?.[kind]).map(([kind, label]) => `${kind === "conflict" ? _t("冲突") : label} ${r.kinds[kind]}`);
  const state = r.error ? "failed" : r.total ? "changed" : "idle";
  const text = r.error ? _t("运行失败：{v1}", { v1: pmClip(r.error, 60) }) : r.total ? parts.join(_t("、")) : _t("本次无变化");
  const secs = Math.round((r.durationMs || 0) / 1000);
  return h("article", {class:`pm-feed-run is-${state}`, "data-run":r.trigger, "data-at":r.at, title:[r.error, secs ? _t("用时 {v1}", { v1: secs >= 60 ? _t("{v1} 分 {v2} 秒", { v1: Math.floor(secs / 60), v2: secs % 60 }) : _t("{secs} 秒", { secs }) }) : ""].filter(Boolean).join(" · ")},
    h("time", {class:"pm-feed-time", datetime:r.at}, pmBj(r.at, {hour:"2-digit", minute:"2-digit"})),
    h("p", {class:"pm-feed-runline"}, h("strong", {}, PM_SOURCE[r.trigger] || r.trigger), "：", h("span", {class:"pm-feed-runtext"}, text)));
}
function pmFeedStats(f, at) {
  const time = Date.parse(at);
  const day = Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString().slice(0, 10) : "unknown";
  const row = (f.daily || []).find(r => r.day === day);
  if (!row) return null;
  return h("div", {class:"pm-feed-stats", "aria-label":_t("{day} 操作统计（北京时间）", { day })},
    h("span", {class:"pm-feed-total"}, h("strong", {}, String(row.total)), _t(" 次操作")),
    h("div", {class:"pm-feed-counts"}, ...Object.entries(PM_KIND).filter(([kind]) => row.kinds[kind]).map(([kind, label]) =>
      h("span", {class:"pm-feed-count", "data-kind":kind}, label, h("b", {}, String(row.kinds[kind]))))));
}
function pmFeedBody(d) {
  const st = pmTopicState(d), f = st.feed, out = [];
  // 待处理在两个视图里是同一条通知 + 同一份逐条翻页，不再各排一列大卡片
  if (f.state === "error" && !f.items.length) { out.push(h("p", {role:"alert", class:"warn-text"}, _t("读取失败：{error} ", { error: f.error }), h("button", {type:"button", class:"btn small", onclick:() => void pmLoadFeed()}, _t("重试")))); return out; }
  if (f.state !== "ready" && !f.items.length) { out.push(h("p", {class:"muted"}, _t("正在读取…"))); return out; }
  // 汇总行只放到已加载的明细范围内：还有没加载的旧明细时，比最早一条更早的运行等翻页再出现
  const oldest = f.items.length && f.items.length < f.total ? f.items[f.items.length - 1].at : "";
  const rows = [...f.items.map(c => ({at:c.at, c})), ...(f.runs || []).filter(r => r.at >= oldest).map(r => ({at:r.at, r}))].sort((a, b) => b.at.localeCompare(a.at) || (a.r ? 0 : 1) - (b.r ? 0 : 1));
  if (!rows.length) { out.push(h("p", {class:"pm-empty"}, (f.period && f.period !== "all" || f.kind && f.kind !== "all" || f.source && f.source !== "all") ? _t("没有符合筛选条件的动态，可调整时间、操作类型或来源。") : _t("还没有变更记录。从现在起，每次入库、更新、取代、冲突、升降级都会记在这里。"))); return out; }
  const dayKey = iso => pmBj(iso, {year:"numeric", month:"2-digit", day:"2-digit"});
  const today = dayKey(new Date().toISOString()), yesterday = dayKey(new Date(Date.now() - 86400000).toISOString());
  const groups = []; for (const row of rows) { const k = dayKey(row.at); const g = groups[groups.length - 1]; if (g && g.k === k) g.items.push(row); else groups.push({k, at:row.at, items:[row]}); }
  out.push(h("div", {class:"pm-feed", role:"feed", "aria-label":_t("记忆变更动态")}, ...groups.map(g =>
    h("section", {class:"pm-feed-group", "aria-label":pmDay(g.at)},
      h("header", {class:"pm-feed-heading"},
        h("h2", {class:"pm-feed-day"}, pmBj(g.at, {year:"numeric", month:"2-digit", day:"2-digit"}), g.k === today ? _t(" · 今天") : g.k === yesterday ? _t(" · 昨天") : ""),
        pmFeedStats(f, g.at)),
      ...g.items.map(row => row.r ? pmFeedRun(row.r) : pmFeedItem(d, row.c))))));
  if (f.items.length < f.total) out.push(h("div", {class:"pm-feed-more"}, h("button", {type:"button", class:"btn small ghost", disabled:f.state === "loading", onclick:() => void pmLoadFeed(true)}, f.state === "loading" ? _t("正在读取…") : _t("加载更多（还有 {v1} 条）", { v1: f.total - f.items.length }))));
  return out;
}
/** 顶上的「分类 / 动态」：同一个页面里的两个视图。动态上的红色数字 = 有冲突等你确认；主色数字 = 有没读过的变动（新增、更新、取代、升降级、移除等，不含你自己的裁决），看过就消失。 */
function pmViewTabs(d) {
  const st = pmTopicState(d), n = st.items.filter(t => t.pending).length + (st.scopes?.length || 0), nNew = st.unread?.count || 0;
  const set = v => { st.viewDecided = true; if (st.view === v) return; st.view = v; st.entry = null; if (v === "feed") st.feed.state = "idle";
    // 动态里看过变更再切回分类：分类的数据是进页面时读的，不重读就看不到新增 / 更新。静默重读（旧列表先显示，读完局部更新），不整页刷新
    else if (st.state === "ready" && ((st.feed.loadedAt || 0) > (st.loadedAt || 0) || Date.now() - (st.loadedAt || 0) > 5000)) st.state = "idle"; renderPublicMemory(); queueMicrotask(() => d.root.querySelector('.pm-viewtabs [aria-selected="true"]')?.focus()); };
  const onKey = ev => { const step = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0; if (!step) return; ev.preventDefault(); set(st.view === "catalog" ? "feed" : "catalog"); };
  const tab = (v, label, badge, fresh) => h("button", {type:"button", role:"tab", "aria-selected":String(st.view === v), tabindex:st.view === v ? "0" : "-1", onclick:() => set(v)}, label, badge ? h("span", {class:"pm-tab-badge", "aria-label":_t("{badge} 条待确认", { badge })}, String(badge)) : null, fresh ? h("span", {class:"pm-tab-badge is-new", "aria-label":_t("{fresh} 条记忆有变动", { fresh })}, String(fresh)) : null);
  return h("div", {class:"pm-viewbar"}, h("div", {class:"pm-tabs pm-viewtabs", role:"tablist", "aria-label":_t("查看方式"), onkeydown:onKey}, tab("catalog", _t("分类")), tab("feed", _t("动态"), n, nNew)));
}
/* ===== 问询：带着这条记忆的背景，新建会话 ===== */
const pmOne = v => String(v ?? "").replace(/\s+/g, " ").trim();
const pmClip = (v, n) => { const t = Array.from(pmOne(v)); return t.length > n ? `${t.slice(0, n).join("")}…` : t.join(""); };
/**
 * 「问询」的首条消息：和待办的「引用到新会话」同一种做法——一个 markdown 引用块，输入框里收成 chip（runtime-chat.js 的 rtNoteQuoteOne 认这个格式），
 * 发送时原样带给会话。第一行是这条记忆的一句话规则，后面「背景：」是它的来龙去脉：归属与消费方式、你说过的原话（依据）、表述的演变、冲突、来源。
 * 注意：背景里的话不是你这次说的，每晚梳理时整块会被剥掉（capture.ts 的 stripMemoryQuotes），不会反过来强化这条记忆。
 */
function pmAskPrompt(d, t) {
  const st = pmTopicState(d), scope = pmTScopeLabel(pmTScope(t));
  const mode = t.pending ? _t("待确认（不会被会话读到）") : t.tier === "material" ? _t("素材层（不会被会话读到）") : PM_TIER[t.tier] || t.tier;
  const lines = [pmOne(t.statement), "", _t("背景：")];
  lines.push(_t("- 归属与消费：{scope} · {v2} · {mode}{v4}", { scope, v2: pmTKindLabel(st, t), mode, v4: t.imported ? "" : _t("，{score} 分", { score: t.score }) }));
  if (t.condition) lines.push(_t("- 适用条件：{v1}", { v1: pmClip(t.condition, 120) }));
  if (t.signals?.remembered) lines.push(_t("- 你明说过「记住」"));
  const shown = (t.evidence || []).slice(0, 3);
  for (const e of shown) lines.push(_t("- 依据：{v1} 你说过「{v2}」（会话 {v3}{v4}）", { v1: pmDay(e.at), v2: pmClip(e.quote, 120), v3: String(e.sessionId || "").replace(/^rt-/, "").slice(0, 8), v4: e.explicit ? _t("，明确指令") : "" }));
  const total = t.memberIds?.length || 0;
  if (total > shown.length) lines.push(_t("- 另有 {v1} 条依据未列出", { v1: total - shown.length }));
  if (t.history?.length) lines.push(_t("- 表述的演变（旧→新）：{v1} → 现在", { v1: t.history.map(x => `${pmDay(x.at)} ${pmClip(x.statement, 80)}`).join(" → ") }));
  if (t.pending) {
    const old = st.items.find(x => x.id === t.pending.withTopicId);
    lines.push(_t("- 冲突：和已有的「{v1}」相反；{v2}；等你裁决", { v1: old ? pmClip(old.statement, 100) : _t("（已有的这条已经不在了）"), v2: pmClip(t.pending.reason, 80) }));
  }
  lines.push(t.imported ? _t("- 来源：从旧机制导入{v1}", { v1: t.imported.evidence ? _t("，当时的确认依据：{v1}", { v1: pmClip(t.imported.evidence, 120) }) : "" }) : _t("- 来源：由你在平台会话里说过的话提炼"));
  // 引用块的首行是协议格式（capture.ts / session-title-prompt.ts / runtime-chat.js 按原文识别），保持中文
  return [`引用平台记忆（编号 ${t.id} · ${scope} · ${pmTKindLabel(st, t)}）：`, "", ...lines.map(l => (l ? `> ${l}` : ">"))].join("\n"); // i18n-ok: 协议格式，服务端按原文识别;
}
/** 点「问询」：关掉详情，到新建会话页——输入框上方是这条记忆的 chip，自己接着写要问什么。已经引用过同一条就不重复加。 */
function pmAsk(d, t, dialog) {
  if (typeof rtStartNewSession !== "function") { if (typeof announce === "function") announce(_t("请到「对话」页新建会话")); return; }
  const prompt = pmAskPrompt(d, t), head = prompt.split("\n")[0];
  const draft = typeof rtImageDraft === "function" ? rtImageDraft("new") : null;
  dialog?.close?.();
  rtStartNewSession(draft && String(draft.text || "").includes(head) ? "" : prompt, null);
}
async function pmPreview() {
  const d = pmPage; if (!d?.preview) return;
  const target = d.preview;
  try { const result = await api("/api/memory/public/injection-preview", {method:"POST", body:JSON.stringify({project:target.project})}); if (pmPage === d && d.preview === target) { target.result = result; renderPublicMemory(); } }
  catch (e) { if (pmPage === d) { d.error = pmMessage(e); renderPublicMemory(); } }
}
/** 提炼 / 注入配置的三张卡：设置页里的「平台记忆」和它原来的独立设置页共用同一份。 */
function pmSettingsCards(d) {
  const data = d.data;
  const projects = [...new Set(data?.projects || [])].sort();
  const row = (key, label, on, off) => h("div", {class:"pm-settings-row"},
    h("label", {class:"pm-switch"}, h("input", {type:"checkbox", class:key === "pipelineEnabled" ? "pm-pipeline-enabled" : "pm-inject-enabled", checked:!!data.settings?.[key], disabled:d.busy, onchange: e => void pmSetSetting(key, e.target.checked)}), ` ${label}`),
    h("p", {class:"muted small"}, data.settings?.[key] ? on : off));
  const switches = data ? h("section", {class:"pm-add pm-settings-card", "aria-label":_t("新会话注入")},
    row("injectEnabled", _t("新会话首轮自动注入公共记忆"), _t("已开启：只对之后新建的会话生效；自动化 / 评估会话不注入"), _t("已关闭：不会改变任何 runtime 的提示词"))) : h("p", {class:"muted small", role:"status"}, d.error ? "" : _t("正在读取…"));
  // 提炼流水线：开关管定时，下面一行是它的运行状态（上次运行 / 下次运行），「立即运行」手动跑一次增量；三者同一张卡，不挂在某一条记忆下面
  const pipeState = pmPipe(d), ps = pipeState.status, lastRun = ps?.lastRun;
  const pipeText = !ps ? (pipeState.error ? _t("读取运行状态失败：{error}", { error: pipeState.error }) : _t("正在读取运行状态…"))
    : ps.running ? _t("正在从会话里提炼，跑完自动刷新")
    : lastRun ? _t("上次运行 {v1} · {sessions} 个会话{v3}", { v1: pmDayTime(lastRun.at), sessions: lastRun.sessions, v3: lastRun.error ? _t(" · 失败：{error}", { error: lastRun.error }) : "" })
    : _t("还没有运行过");
  const pipeNext = !ps ? "" : !ps.enabled ? _t("定时已关") : ps.nextRunAt ? _t("下次 {v1}", { v1: pmDayTime(ps.nextRunAt) }) : "";
  const pipe = data ? h("section", {class:"pm-add pm-settings-card pm-pipe-card", "aria-label":_t("提炼流水线")},
    row("pipelineEnabled", _t("每天自动从会话里提炼公共记忆"), _t("已开启：每天北京时间 03:30 从平台会话里你亲口说的话提炼新的公共记忆；你说「记住…」时会当场提炼，不等这个定时"), _t("已关闭：只在你点「立即运行」时提炼")),
    h("div", {class:"pm-pipe-status-row"},
      h("p", {class:"muted small pm-pipe-status", role:"status"}, pipeText, pipeNext ? ` · ${pipeNext}` : ""),
      h("button", {type:"button", class:"btn small ghost pm-pipe-run", disabled:!!ps?.running || pipeState.state === "loading", onclick: () => void pmRunPipeline()}, ps?.running ? _t("运行中…") : _t("立即运行")))) : null;
  const preview = data ? h("section", {class:"pm-add pm-settings-card", "aria-label":_t("注入预览")},
    h("div", {class:"pm-row"}, h("strong", {}, _t("预览注入内容")),
      h("button", {type:"button", class:"btn small ghost", onclick: () => { d.preview = d.preview ? null : {project:projects[0] || null, result:null}; renderPublicMemory(); if (d.preview) void pmPreview(); }}, d.preview ? _t("收起预览") : _t("预览"))),
    d.preview ? [
      h("div", {class:"pm-row"}, h("span", {class:"muted small"}, _t("如果现在新建一个会话，所在项目是：")),
        h("select", {"aria-label":_t("预览项目"), onchange: e => { d.preview.project = e.target.value === "__global" ? null : e.target.value; d.preview.result = null; renderPublicMemory(); void pmPreview(); }}, [["__global", _t("（无项目，只含全局）")], ...projects.map(p => [p, p])].map(([v, l]) => h("option", {value:v, selected:(d.preview.project ?? "__global") === v}, l)))),
      d.preview.result ? (d.preview.result.block ? [h("p", {class:"muted small"}, _t("常驻 {count} 条（项目 {project} · 全局 {global}），约 {chars} 字 ≈ {estTokens} token{v6}", { count: d.preview.result.block.count, project: d.preview.result.block.project, global: d.preview.result.block.global, chars: d.preview.result.block.chars, estTokens: d.preview.result.block.estTokens, v6: d.preview.result.block.onDemand ? _t("；另有 {onDemand} 条按需查阅（索引：{v2}）", { onDemand: d.preview.result.block.onDemand, v2: d.preview.result.block.indexPath || "—" }) : "" })), h("pre", {class:"pi-memory-body pm-preview"}, d.preview.result.block.text)] : h("p", {class:"muted small"}, _t("没有可注入的条目（只注入生效中且没有未决争议的条目）"))) : h("p", {class:"muted small"}, _t("正在生成预览…"))] : null) : null;
  return [switches, pipe, preview].filter(Boolean);
}
/** 设置页里的配置卡：外面套一层设置卡片，标题和分组跟其它设置页一致。 */
function pmSettingsSection(d) {
  return h("section", {class:"card settings-card", "data-pm-settings":""},
    h("a", {class:"pm-pipe-back", href:"#/settings/memory"}, _t("‹ 返回记忆")),
    h("div", {class:"settings-card-head"}, h("div", {},
      h("h2", {}, _t("提炼与注入")),
      h("p", {class:"muted small"}, _t("公共记忆由平台会话自动提炼；这里只管提炼的定时与新会话的注入，改完立即生效。")))),
    d.error ? h("p", {role:"alert", class:"pi-memory-notice warn-text"}, d.error) : null,
    d.versionConflict ? h("button", {type:"button", class:"btn small", onclick: () => void pmLoadSettings()}, _t("读取最新版本")) : null,
    h("div", {class:"pm-settings-body pm-settings-body-embedded"}, ...pmSettingsCards(d)),
    d.busy || d.loading ? h("footer", {class:"pi-memory-status"}, h("span", {role:"status"}, d.busy ? _t("处理中…") : _t("正在读取…"))) : null);
}
function renderPmSettings(d) {
  pmTopicState(d).menu = false;                                                            // 离开列表页：⋯ 菜单不跟着带过去（回来时也不会莫名其妙是打开状态）
  d.root.replaceChildren(h("div", {class:"pi-memory-panel pm-settings-page"},
    h("header", {class:"pi-memory-head"},
      h("a", {class:"settings-back pm-settings-back", href:"#/memory", "aria-label":_t("返回平台记忆")}, _t("‹ 返回")),
      h("div", {class:"pi-memory-heading"}, h("h1", {}, _t("平台记忆设置")))),
    d.error ? h("p", {role:"alert", class:"pi-memory-notice warn-text"}, d.error) : null,
    d.versionConflict ? h("button", {type:"button", class:"btn small", onclick: () => void pmLoadSettings()}, _t("读取最新版本")) : null,
    h("div", {class:"pm-settings-body"}, ...pmSettingsCards(d)),
    d.busy || d.loading ? h("footer", {class:"pi-memory-status"}, h("span", {role:"status"}, d.busy ? _t("处理中…") : _t("正在读取…"))) : null));
}
/** 列表面板：独立页和设置页里的嵌入都走这里，只差页头（嵌入时标题由设置页头给）。 */
function pmListPanel(d) {
  const st = pmTopicState(d);
  const scroll = d.root.querySelector(".pi-memory-content")?.scrollTop || 0;
  if (st.state === "idle") queueMicrotask(() => void pmLoadTopics());
  if (st.view === "feed" && st.feed.state === "idle") queueMicrotask(() => void pmLoadFeed());
  const rail = st.view === "feed" ? pmFeedFilters(d) : pmTopicsRail(d);
  const content = h("div", {class:`pi-memory-content${st.view === "feed" ? " pm-feed-content" : ""}`}, ...(st.view === "feed" ? pmFeedBody(d) : pmTopicsBody(d)));
  const te = pmTopicsEntry(d);
  const drawer = te ? pmTopicDrawer(d, te) : null;
  const panel = h("div", {class:"pi-memory-panel"},
    h("header", {class:"pi-memory-head"},
      h("div", {class:"pi-memory-heading"},
        h("h1", {}, d.embedded ? _t("公共记忆") : _t("平台记忆")),
        st.state === "ready" ? h("p", {class:"pm-sub"}, pmHeadSub(d)) : null),
      h("div", {class:"pi-memory-head-actions"}, pmHeadMenu(d, st))),
    st.error && st.state !== "error" ? h("p", {role:"alert", class:"pi-memory-notice warn-text"}, st.error) : null,
    h("div", {class:"pi-memory-layout history pm-layout"}, pmViewTabs(d), pmPendingBar(d), rail, content),
    st.state === "loading" && st.items.length ? h("footer", {class:"pi-memory-status"}, h("span", {role:"status"}, _t("正在读取…"))) : null,
    ...(drawer ? [drawer] : []));
  return {panel, drawer, content, scroll};
}
/** 设置页里的嵌入渲染：#/settings/memory 首屏直接展示原型 A 列表；#/settings/memory/pipeline 展示「提炼与注入」独立二级页。 */
function renderPmEmbedded(d) {
  d.root.classList.add("is-embedded");
  if (d.embeddedView === "pipeline") {
    pmTopicState(d).menu = false;
    if (!d.data && !d.loading) void pmLoadSettings();
    const p = pmPipe(d);
    if (p.state !== "loading" && Date.now() - (p.loadedAt || 0) > 15000) queueMicrotask(() => void pmLoadPipeStatus());
    d.cards.replaceChildren(pmSettingsSection(d));
    d.wrap.replaceChildren(d.cards);
    return;
  }
  if (pmHasArch() && !d.arch?.meta && !d.arch?.tried) queueMicrotask(() => void pmArchLoadMeta(d));
  const {panel, drawer, content, scroll} = pmListPanel(d);
  d.root.replaceChildren(panel);
  d.wrap.replaceChildren(d.root);
  if (drawer) { try { drawer.showModal(); } catch {} }
  content.scrollTop = scroll;
}
function renderPublicMemory() {
  const d = pmPage; if (!d) return;
  if (d.embedded) { renderPmEmbedded(d); return; }
  if (pmOnSettings()) {
    renderPmSettings(d);
    if (!d.data && !d.loading) void pmLoadSettings();
    const p = pmPipe(d);
    if (p.state !== "loading" && Date.now() - (p.loadedAt || 0) > 15000) queueMicrotask(() => void pmLoadPipeStatus());   // 15 秒内的重复渲染不再请求
    return;
  }
  d.root.classList.remove("is-embedded");
  if (pmOnArch() && pmHasArch()) { pmTopicState(d).menu = false; renderPmArch(d); return; }
  if (pmHasArch() && !d.arch?.meta && !d.arch?.tried) queueMicrotask(() => void pmArchLoadMeta(d));   // 只为入口的红点：知道最新架构版本才能判断有没有更新
  const {panel, drawer, content, scroll} = pmListPanel(d);
  d.root.replaceChildren(panel);
  if (drawer) { try { drawer.showModal(); } catch {} }
  content.scrollTop = scroll;
}
/** 目录说明：设置页的「平台记忆」一行显示现在有多少条公共记忆。 */
window.piMemoryHint = () => {
  const st = pmPage?.topics;
  if (!st || !st.items?.length) return _t("公共记忆、提炼与注入");
  const counts = st.status?.counts;
  const total = counts?.personal ? Object.values(counts.projects || {}).reduce((n, p) => n + (p.total || 0), 0) + (counts.personal.total || 0) : st.items.length;
  return _t("{total} 条公共记忆 · 提炼与注入", { total });
};

window.piRouteModules?.register("memory", { render: renderPublicMemoryPage });
