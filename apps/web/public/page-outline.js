"use strict";
/*
 * 页面梳理（设置 → 基础 → 页面梳理，#/settings/pages）。
 *
 * 只做两件事：把现在真实存在的页面按「应用 / 一级页面 / 二级页面 / 三级页面」列出来，
 * 以及让人逐个标记（合并到哪个页面、升降层级、能否独立成应用 / 页面、哪一个是主页面、备注、建议删除）。
 * 标记只存在本机 localStorage，不改路由、不改导航；标完导出 JSON / Markdown 交给平台按标记改代码。
 *
 * 层级口径（与需求一致）：
 * - 主应用只有会话一个；设置是主应用的一级页面，记忆 / 资源是设置下面的二级页面；
 * - 其余一级入口都是子应用；独立小游戏算特殊的子应用，内部各屏不单独列；
 * - 每个应用有且只有一个一级页面是主页面（进入应用且没有上次页面时默认进它）。
 */
(function () {
  const KEY = "pi-agent:page-outline:v1";

  /* 现状清单：route 写的是现在真实可用的地址；default 标的是现在的默认进入页（不是人的标记）。 */
  const APPS = [
    {
      id: "rt", name: "会话", kind: "main", route: "#/rt",
      summary: "唯一的主应用。其余应用都能一步回到这里。",
      pages: [
        { id: "rt-list", title: "会话列表", route: "#/rt", kind: "page", default: true, hint: "进入会话应用时的默认页" },
        { id: "rt-new", title: "新建会话", route: "#/rt/new", kind: "page", hint: "选 runtime、工作目录，创建会话" },
        {
          id: "rt-detail", title: "会话详情", route: "#/rt/<会话 id>", kind: "page",
          hint: "单会话：消息区 + 输入区 + 详情面板",
          children: [
            { id: "rt-detail-drawer", title: "会话抽屉", kind: "overlay", hint: "手机端从列表进入会话时的来源浮层" },
            { id: "rt-detail-usage", title: "会话信息与用量", kind: "overlay", hint: "账户余额 / 额度 / 本会话用量" },
            { id: "rt-detail-memory", title: "记忆校验记录", kind: "overlay", hint: "回合结束的强约束核对结果" },
            { id: "rt-detail-lightbox", title: "附件 / 大图预览", kind: "overlay" },
            { id: "rt-detail-nav", title: "消息导航", kind: "overlay", hint: "上一条 / 下一条消息定位" }
          ]
        },
        { id: "rt-room", title: "群聊会话", route: "#/rt/room/<群聊 id>", kind: "page" },
        { id: "rt-room-new", title: "新建群聊", route: "#/rt/room/new", kind: "page" },
        { id: "rt-compare", title: "会话对比", route: "#/rt/compare/<对比 id>", kind: "page" },
        { id: "rt-notify", title: "通知服务", route: "#/rt/service-notifications", kind: "page", hint: "从会话里打开的通知服务页" },
        {
          id: "settings", title: "设置", route: "#/settings", kind: "page",
          hint: "主应用的一级页面（现在收在「更多」里）",
          children: [
            { id: "settings-reply", title: "会话及回复", route: "#/settings/reply", kind: "page", hint: "导航模式、会话列表、回合汇总、会话缓存与用量栏" },
            {
              id: "settings-memory", title: "记忆", route: "#/settings/memory", kind: "page", hint: "公共记忆列表 + 提炼与注入（旧地址 #/memory）",
              children: [
                { id: "settings-memory-arch", title: "记忆架构图", route: "#/memory/architecture", kind: "page" },
                { id: "settings-memory-item", title: "单条记忆", route: "#/memory/t/<记忆 id>", kind: "page", hint: "会话里的记忆出处链接指向这里" }
              ]
            },
            {
              id: "settings-enhancement", title: "能力增强", route: "#/settings/enhancement", kind: "page", hint: "服务连接与技能",
              children: [
                { id: "settings-skills", title: "技能", route: "#/settings/enhancement/skills", kind: "page" },
                { id: "settings-audit", title: "调用记录", route: "#/settings/connectionaudit", kind: "page", hint: "二级页：只能从能力增强进入" }
              ]
            },
            { id: "settings-notifications", title: "通知", route: "#/settings/notifications", kind: "page", hint: "push、通知服务场景、轻提示" },
            { id: "settings-permissions", title: "授权", route: "#/settings/permissions", kind: "page", hint: "截图、相册与系统权限" },
            { id: "settings-collections", title: "分类管理", route: "#/settings/collections", kind: "page" },
            { id: "settings-apps", title: "可选应用", route: "#/settings/apps", kind: "page", hint: "可选应用的开关" },
            { id: "settings-runtimes", title: "运行时接入与设置", route: "#/settings/runtimes", kind: "page" },
            { id: "settings-resources", title: "账户资源", route: "#/settings/resources", kind: "page", hint: "旧地址 #/resources" },
            { id: "settings-login", title: "登录会话", route: "#/settings/login", kind: "page" },
            { id: "settings-remote", title: "网络及设备", route: "#/settings/remote", kind: "page" },
            { id: "settings-theme", title: "深色模式", route: "#/settings/theme", kind: "page" },
            { id: "settings-stats", title: "统计（入口）", route: "#/stats", kind: "page", hint: "设置里的一条入口，实际是统计应用" },
            {
              id: "settings-selfheal", title: "自愈", route: "#/settings/selfheal", kind: "page", hint: "含定时任务与自迭代",
              children: [
                { id: "settings-selfheal-pending", title: "等你决定（跨板块汇总）", route: "#/settings/selfheal/pending", kind: "page" },
                { id: "settings-selfheal-detail", title: "自愈板块详情", route: "#/settings/selfheal/<板块>", kind: "page" },
                { id: "settings-selfheal-scheduled", title: "定时任务 / 自迭代", route: "#/settings/selfheal/<板块>", kind: "section", review: "ok", hint: "已并入自愈，不再单列一条；你已确认按板块记录" }
              ]
            },
            {
              id: "settings-upgrades", title: "迭代升级", route: "#/settings/upgrades", kind: "page",
              children: [
                { id: "settings-upgrades-runtime", title: "运行时版本", route: "#/settings/upgrades/runtime", kind: "page" },
                { id: "settings-upgrades-app", title: "平台 APP 版本", route: "#/settings/upgrades/app", kind: "page" },
                { id: "settings-upgrades-frontend", title: "前端版本与部署历史", route: "#/settings/upgrades/frontend", kind: "page" },
                { id: "settings-installs", title: "安装历史", route: "#/settings/appversion/installs", kind: "page", hint: "只在 Android 客户端里可用" }
              ]
            },
            {
              id: "settings-application", title: "应用设置", route: "#/settings/application", kind: "page", hint: "先列应用，再进单个应用",
              children: [
                { id: "settings-application-app", title: "单个应用的设置", route: "#/settings/application/<应用 id>", kind: "page" }
              ]
            },
            { id: "settings-pages", title: "页面梳理", route: "#/settings/pages", kind: "page", hint: "就是这一页：给各页面标合并 / 层级 / 主页面" }
          ]
        }
      ]
    },
    {
      id: "artifacts", name: "产物库（全部产物）", kind: "app", route: "#/artifacts",
      summary: "所有产物、应用与小游戏都从这里进入。",
      pages: [
        { id: "artifacts-list", title: "产物库首页", route: "#/artifacts", kind: "page", default: true, hint: "分类 tab + 搜索 + 产物网格" },
        { id: "artifacts-category", title: "分类 / 二级分类筛选", route: "#/artifacts", kind: "section", hint: "页内标签，不是独立页面" },
        { id: "artifacts-detail", title: "产物详情", route: "#/artifacts/<分类>/<产物 id>", kind: "state", hint: "筛选到某个产物后的结果，不算新页面" },
        { id: "artifacts-play", title: "全屏玩", route: "/games/<产物 id>/", kind: "page", suggestRemove: true, hint: "独立小游戏自己的页面；已标建议删除，入口这次不动" },
        { id: "artifacts-eval", title: "评测用例", route: "#/artifacts/evals/<套件>/<用例>", kind: "state", hint: "按套件筛出来的结果" },
        { id: "artifacts-eval-compare", title: "评测对比", route: "#/artifacts/evals/<套件>/<用例>/compare/<版本+版本>", kind: "state", hint: "两个版本的筛选对比结果" },
        { id: "artifacts-menu", title: "卡片长按菜单", kind: "overlay", hint: "置顶到导航、改分类、删除" }
      ]
    },
    {
      id: "web-x", name: "AI浏览器", kind: "app", route: "#/web-x",
      pages: [
        { id: "web-x-dock", title: "站点坞", route: "#/web-x", kind: "page", default: true, hint: "站点列表 + 复制链接历史" },
        { id: "web-x-site", title: "站点页面", route: "#/web-x（站内）", kind: "page", hint: "内嵌站点 + 采集" },
        { id: "web-x-settings", title: "采集方式", route: "#/web-x（内层）", kind: "page", hint: "全局默认 + 单站点覆盖" },
        { id: "web-x-records", title: "采集记录", route: "#/web-x（内层）", kind: "page" }
      ]
    },
    {
      id: "notes", name: "待办", kind: "app", route: "#/notes",
      pages: [
        { id: "notes-list", title: "待办列表", route: "#/notes", kind: "page", default: true, hint: "页内切换待办 / 笔记 / 日程，含状态与分类筛选" },
        { id: "notes-composer", title: "新建 / 编辑记录", route: "#/notes（页内录入区）", kind: "section", hint: "文字、图片、关联、改类型" },
        { id: "notes-day", title: "某一天的日视图", route: "#/notes/widget/<日期>", kind: "page" },
        { id: "notes-relations", title: "记录关系图", route: "#/notes/relations/<记录>", kind: "page" },
        {
          id: "notes-categories", title: "分类管理", route: "#/notes/categories", kind: "page",
          children: [
            { id: "notes-categories-add", title: "新增分类", route: "#/notes/categories/add", kind: "state", hint: "分类管理页里的一个状态" },
            { id: "notes-categories-update", title: "改名分类", route: "#/notes/categories/update", kind: "state", hint: "分类管理页里的一个状态" },
            { id: "notes-categories-merge", title: "合并分类", route: "#/notes/categories/merge", kind: "state", hint: "分类管理页里的一个状态" }
          ]
        },
        { id: "notes-calendar-settings", title: "日历设置", route: "#/notes（弹层）", kind: "overlay", review: "ok", hint: "Google / iCloud 日历；你已确认按弹层记录" },
        { id: "notes-upcoming", title: "最近 48 小时", route: "#/notes（面板）", kind: "overlay" },
        { id: "notes-event", title: "日程详情", route: "#/notes（面板）", kind: "overlay" },
        { id: "notes-pending", title: "待定时间的日程", route: "#/notes（提示条）", kind: "section", hint: "周期安排缺起算日期，等人补" },
        { id: "notes-ai", title: "AI 整理结果", route: "#/notes（弹层）", kind: "overlay" },
        { id: "notes-recommend", title: "推荐任务", route: "#/notes（面板）", kind: "section" }
      ]
    },
    {
      id: "position-guard", name: "股票持仓", kind: "app", route: "#/position-guard",
      summary: "整页是一张决策面板，下面是页内板块。",
      pages: [
        { id: "pg-home", title: "持仓首页", route: "#/position-guard", kind: "page", default: true },
        { id: "pg-decision", title: "今日决策", route: "#/position-guard（板块）", kind: "section" },
        { id: "pg-track", title: "决策轨迹", route: "#/position-guard（板块）", kind: "section" },
        { id: "pg-ladder", title: "仓位阶梯", route: "#/position-guard（板块）", kind: "section" },
        { id: "pg-batches", title: "标的分批清单", route: "#/position-guard（板块）", kind: "section" },
        { id: "pg-charter", title: "策略章程", route: "#/position-guard（板块）", kind: "section" },
        { id: "pg-basis", title: "依据 · 今日灯色", route: "#/position-guard（板块）", kind: "section" },
        { id: "pg-gates", title: "L0 总闸门 / L1 市场子开关", route: "#/position-guard（板块）", kind: "section" },
        { id: "pg-risk", title: "风控校验", route: "#/position-guard（板块）", kind: "section" },
        { id: "pg-positions", title: "我的仓位", route: "#/position-guard（板块）", kind: "section" }
      ]
    },
    {
      id: "ledger", name: "股票（账户记账）", kind: "app", route: "#/ledger",
      pages: [
        { id: "ledger-home", title: "股票账户", route: "#/ledger", kind: "page", default: true },
        { id: "ledger-accounts", title: "账户卡片与新建 / 编辑账户", route: "#/ledger（页内）", kind: "section" },
        { id: "ledger-flows", title: "动账明细", route: "#/ledger（板块）", kind: "section", hint: "筛选 + 分页加载" },
        { id: "ledger-form", title: "记一笔动账 / 借款还款", route: "#/ledger（表单）", kind: "section" },
        { id: "ledger-assistant", title: "记账助手", route: "#/ledger（对话）", kind: "section" },
        { id: "ledger-privacy", title: "金额隐藏", route: "#/ledger（状态）", kind: "section", hint: "本机记住显示 / 隐藏" }
      ]
    },
    {
      id: "communications", name: "通讯录", kind: "app", route: "#/communications",
      pages: [
        { id: "com-overview", title: "总览", route: "#/communications", kind: "page", default: true, hint: "指标卡 + 联系趋势 + 常联系的人" },
        { id: "com-contacts", title: "联系人", route: "#/communications（内页签）", kind: "section", hint: "总览页里的一个内页签" },
        { id: "com-sync", title: "同步与权限", route: "#/communications（内页签）", kind: "page" },
        { id: "com-person", title: "联系人详情", route: "#/communications/contact/<号码>", kind: "page" },
        { id: "com-ai", title: "AI 分析", route: "#/communications（弹层）", kind: "overlay", review: "ok", hint: "你已确认按弹层记录" }
      ]
    },
    {
      id: "open-source-release", name: "开源发布", kind: "app", route: "#/open-source-release",
      pages: [
        { id: "osr-list", title: "发布单列表", route: "#/open-source-release", kind: "page", default: true },
        { id: "osr-detail", title: "发布单详情", route: "#/open-source-release（内层）", kind: "page" },
        { id: "osr-flow", title: "发布流程（4 步）", route: "#/open-source-release（内层）", kind: "page", hint: "选功能点 → 复核 → 构建 → 完成" }
      ]
    },
    {
      id: "stats", name: "统计", kind: "app", route: "#/stats",
      pages: [
        { id: "stats-cost", title: "消耗", route: "#/stats/cost", kind: "page", default: true, hint: "费用 / Token" },
        { id: "stats-sessions", title: "会话", route: "#/stats/sessions", kind: "page" },
        { id: "stats-deploys", title: "部署", route: "#/stats/deploys", kind: "page", hint: "部署数 / 耗时 / 成功率" },
        { id: "stats-trend", title: "趋势 / 热力图", route: "#/stats/<模块>?focus=trend|heat", kind: "section", hint: "同一页里的两种视图" }
      ]
    },
    {
      id: "games", name: "独立小游戏（特殊子应用）", kind: "game", route: "/games/*",
      summary: "各自独立成套，也能从产物库进入；内部各屏先不列，只列一级首页。",
      pages: [
        { id: "game-pet-math", title: "算术宠物进化岛", route: "/games/pet-math-game/", kind: "page", default: true },
        { id: "game-challenge", title: "挑战岛", route: "/games/challenge-island/", kind: "page" },
        { id: "game-wrong-book", title: "错题本", route: "/games/wrong-book/", kind: "page" },
        { id: "game-word-detective", title: "单词侦探", route: "/games/word-detective/", kind: "page" },
        { id: "game-ring-toss", title: "套圈", route: "/games/ring-toss/", kind: "page" }
      ]
    }
  ];

  const KIND_LABEL = { main: "主应用", app: "子应用", game: "小游戏" };
  const NODE_KIND = { page: "页面", overlay: "弹层", section: "页内板块", state: "筛选结果 / 状态" };
  /* 不算页面的三种：弹层、页内板块、一级页面里的一个状态（筛选结果）。
     它们照样列出来，但收进每个应用末尾的折叠区，默认收起，导出时单列一段。 */
  const NON_PAGE = new Set(["overlay", "section", "state"]);
  const isPageNode = (node) => !NON_PAGE.has(node.kind || "page");
  const LEVEL_NAME = ["", "一级", "二级", "三级", "四级"];

  function readMarks() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY));
      if (!raw || raw.version !== 1) return { version: 1, apps: {}, nodes: {} };
      return { version: 1, apps: raw.apps && typeof raw.apps === "object" ? raw.apps : {}, nodes: raw.nodes && typeof raw.nodes === "object" ? raw.nodes : {} };
    } catch { return { version: 1, apps: {}, nodes: {} }; }
  }
  function writeMarks() { try { localStorage.setItem(KEY, JSON.stringify(marks)); } catch { /* 本机存储不可用时只影响导出前的保存 */ } }

  let marks = readMarks();
  const nodeMark = (id) => (marks.nodes[id] ||= {});
  const markOf = (id) => marks.nodes[id] || null;
  const titleOf = new Map();
  const nodeOf = new Map();
  const appOfNode = new Map();
  const levelOfNode = new Map();
  const parentOf = new Map();
  function indexNode(app, node, depth, parentId = null) {
    titleOf.set(node.id, node.title);
    nodeOf.set(node.id, node);
    appOfNode.set(node.id, app.id);
    levelOfNode.set(node.id, depth);
    parentOf.set(node.id, parentId);
    for (const child of node.children || []) indexNode(app, child, depth + 1, node.id);
  }
  for (const app of APPS) for (const page of app.pages) indexNode(app, page, 1);

  const effLevel = (id) => {
    const mark = markOf(id);
    const want = mark && Number.isFinite(mark.level) ? mark.level : levelOfNode.get(id);
    return Math.min(4, Math.max(1, want));
  };
  const mergeTarget = (id) => markOf(id)?.mergeInto || "";
  const mainOf = (appId) => marks.apps[appId]?.main || "";

  let root = null;
  let rows = new Map();
  const appHeads = new Map();
  let picking = "";
  const collapsed = new Set();  // 收起的应用 id；默认全展开
  let onlyMarked = false;

  const flagged = (id) => {
    const m = markOf(id);
    if (nodeOf.get(id)?.suggestRemove && !(m && m.remove === false)) return true;
    return !!(m && (m.mergeInto || m.app || m.page || m.remove || m.note || Number.isFinite(m.level)));
  };
  /* 「建议删除」可以是数据里带上的默认结论（全屏玩），也可以人手动标；手动标过就以手动为准。 */
  const removeNow = (id) => {
    const m = markOf(id);
    if (m && typeof m.remove === "boolean") return m.remove;
    return !!nodeOf.get(id)?.suggestRemove;
  };
  const markedCount = () => Object.keys(marks.nodes).filter(flagged).length + Object.values(marks.apps).filter(a => a?.main).length;

  function chip(text, cls = "") { return h("span", { class: `po-chip ${cls}`.trim() }, text); }
  function btn(text, onclick, cls = "") { return h("button", { type: "button", class: `po-btn ${cls}`.trim(), onclick }, text); }

  /* 一行：标题 + 地址 + 标记态 + 操作 */
  function row(app, node, depth, parentTitle = "") {
    const id = node.id;
    const level = effLevel(id);
    const head = h("div", { class: "po-row-head" },
      h("span", { class: "po-lvl" }, LEVEL_NAME[level] || "一级"),
      h("button", { type: "button", class: "po-title", "data-pick": id, onclick: () => onPickTitle(id) }, node.title),
      node.default ? chip("现状默认", "po-current") : null,
      mainOf(app.id) === id ? chip("主页面", "po-main") : null,
      node.kind !== "page" ? chip(NODE_KIND[node.kind], "po-kind") : null,
      node.review === "ok" ? chip("你已确认", "po-yes") : null,
      parentTitle ? chip(`在「${parentTitle}」下`, "po-parent") : null,
      node.suggestRemove ? chip("已标建议删除", "po-no") : null,
      node.route ? h("code", { class: "po-route" }, node.route) : null);
    const flags = h("div", { class: "po-flags" });
    const hint = node.hint ? h("p", { class: "po-hint" }, node.hint) : null;
    const note = h("input", {
      class: "po-note", type: "text", maxlength: "160", value: markOf(id)?.note || "",
      placeholder: "备注：想怎么改（合并理由 / 目标位置 / 其他）", "aria-label": `${node.title} 备注`,
      oninput: (e) => { const m = nodeMark(id); const v = e.target.value; if (v) m.note = v; else delete m.note; writeMarks(); syncToolbar(); }
    });
    const actions = h("div", { class: "po-actions" },
      level === 1 ? btn(`★ ${mainOf(app.id) === id ? "已是主页面" : "设为主页面"}`, () => setMain(app.id, id), "po-main-btn") : null,
      btn(mergeTarget(id) ? "改合并目标…" : "合并到…", () => startPick(id)),
      btn("↑ 升级", () => shiftLevel(id, -1)),
      btn("↓ 降级", () => shiftLevel(id, +1)),
      btn("可独立应用", () => cycleFlag(id, "app"), "po-tri"),
      btn("可独立页面", () => cycleFlag(id, "page"), "po-tri"),
      btn(markOf(id)?.remove ? "已标删除" : "建议删除", () => toggleRemove(id)),
      btn("备注", () => { note.focus(); }, "po-note-btn"));
    const el = h("li", { class: "po-row", "data-id": id, "data-depth": String(depth) },
      head, hint, flags, actions, note);
    rows.set(id, { el, head, flags, note, node, app });
    paintRow(id);
    return el;
  }

  function paintRow(id) {
    const entry = rows.get(id);
    if (!entry) return;
    const { el, flags } = entry;
    const m = markOf(id) || {};
    flags.replaceChildren(...[
      m.mergeInto ? chip(`合并 → ${titleOf.get(m.mergeInto) || m.mergeInto}`, "po-merge") : null,
      Number.isFinite(m.level) && m.level !== levelOfNode.get(id) ? chip(`层级改为 ${LEVEL_NAME[m.level] || m.level}`, "po-level") : null,
      m.app ? chip(`独立应用：${m.app === "yes" ? "可行" : "不可行"}`, m.app === "yes" ? "po-yes" : "po-no") : null,
      m.page ? chip(`独立页面：${m.page === "yes" ? "可行" : "不可行"}`, m.page === "yes" ? "po-yes" : "po-no") : null,
      removeNow(id) && m.remove === true ? chip("建议删除", "po-no") : null
    ].filter(Boolean));
    el.classList.toggle("is-marked", flagged(id));
    el.classList.toggle("is-main", mainOf(entry.app.id) === id);
    el.classList.toggle("is-picking", picking === id);
    el.classList.toggle("can-pick", !!picking && picking !== id);
    el.hidden = onlyMarked && !flagged(id) && mainOf(entry.app.id) !== id;
    const fold = el.closest("details.po-others");
    if (fold && onlyMarked && flagged(id)) fold.open = true;
    for (const b of el.querySelectorAll(".po-btn")) {
      const text = b.textContent;
      if (text.startsWith("★")) b.textContent = mainOf(entry.app.id) === id ? "★ 已是主页面" : "★ 设为主页面";
      if (text === "改合并目标…" || text === "合并到…") b.textContent = markOf(id)?.mergeInto ? "改合并目标…" : "合并到…";
      if (text === "已标删除" || text === "建议删除") b.textContent = removeNow(id) ? "已标删除" : "建议删除";
    }
    const tri = [...el.querySelectorAll(".po-tri")];
    tri[0]?.classList.toggle("on-yes", m.app === "yes");
    tri[0]?.classList.toggle("on-no", m.app === "no");
    tri[1]?.classList.toggle("on-yes", m.page === "yes");
    tri[1]?.classList.toggle("on-no", m.page === "no");
  }

  function setMain(appId, id) {
    const current = mainOf(appId);
    if (current === id) delete marks.apps[appId];
    else marks.apps[appId] = { main: id };
    writeMarks();
    for (const [nodeId, entry] of rows) if (entry.app.id === appId) paintRow(nodeId);
    paintAppHead(appId);
    syncToolbar();
  }
  // 应用标题上的「主页面：…」跟着改，不能只改行里的按钮。
  function paintAppHead(appId) {
    const el = appHeads.get(appId);
    if (!el) return;
    const main = mainOf(appId);
    el.textContent = main ? `主页面：${titleOf.get(main) || main}` : "未标主页面";
    el.className = `po-chip ${main ? "po-main" : "po-missing"}`;
  }
  function shiftLevel(id, delta) {
    const m = nodeMark(id);
    const next = Math.min(4, Math.max(1, effLevel(id) + delta));
    if (next === levelOfNode.get(id)) delete m.level; else m.level = next;
    writeMarks();
    const entry = rows.get(id);
    if (entry) entry.el.querySelector(".po-lvl").textContent = LEVEL_NAME[effLevel(id)] || "一级";
    paintRow(id); syncToolbar();
  }
  function cycleFlag(id, key) {
    const m = nodeMark(id);
    const order = [undefined, "yes", "no"];
    const next = order[(order.indexOf(m[key]) + 1) % order.length];
    if (next) m[key] = next; else delete m[key];
    writeMarks();
    paintRow(id); syncToolbar();
  }
  function toggleRemove(id) {
    const m = nodeMark(id);
    m.remove = !removeNow(id);
    writeMarks();
    paintRow(id); syncToolbar();
  }

  /* 合并目标：点「合并到…」后进入选目标状态，再点另一行的标题即可。 */
  let pickBar = null;
  function startPick(id) {
    picking = id;
    for (const nodeId of rows.keys()) paintRow(nodeId);
    pickBar.hidden = false;
    pickBar.querySelector(".po-pick-text").textContent = `要把「${titleOf.get(id)}」合并到哪一行？点目标行的标题`;
  }
  function cancelPick() {
    picking = "";
    for (const nodeId of rows.keys()) paintRow(nodeId);
    pickBar.hidden = true;
  }
  function onPickTitle(id) {
    if (!picking) return;
    if (picking === id) { cancelPick(); return; }
    const from = picking;
    const m = nodeMark(from);
    m.mergeInto = id;
    writeMarks();
    cancelPick(); paintRow(from); syncToolbar();
  }

  function toolbar() {
    const status = h("p", { class: "po-status", role: "status" }, "");
    const actions = h("div", { class: "po-toolbar" },
      btn("只看已标记", () => { onlyMarked = !onlyMarked; syncToolbar(); for (const nodeId of rows.keys()) paintRow(nodeId); }, "po-toggle"),
      btn("收起全部应用", () => { for (const app of APPS) collapsed.add(app.id); rerenderTree(); }),
      btn("展开全部应用", () => { collapsed.clear(); rerenderTree(); }),
      btn("导出标记", exportMarks, "po-primary"),
      btn("清空标记", () => { if (confirm("清空本机保存的全部标记？")) { marks = { version: 1, apps: {}, nodes: {} }; writeMarks(); syncToolbar(); rerenderTree(); } }));
    const bar = h("section", { class: "po-top" },
      h("h2", {}, "页面梳理"),
      h("p", { class: "po-lead" }, "按「应用 / 一级页面 / 二级页面 / 三级页面」列出现有页面。弹层、页内板块、筛选结果不算页面，收在每个应用末尾的折叠区里。每个应用只能有一个一级页面是主页面；子应用随时可以一步回到主应用。标记只存在本机，标完导出给我。"),
      actions, status,
      h("div", { class: "po-pick", hidden: true },
        h("span", { class: "po-pick-text" }, ""),
        btn("取消", cancelPick)));
    pickBar = bar.querySelector(".po-pick");
    root.__status = status;
    return bar;
  }
  function syncToolbar() {
    if (!root) return;
    const status = root.__status;
    if (status) status.textContent = `已标记 ${markedCount()} 项 · ${onlyMarked ? "正在只看已标记" : "显示全部"}`;
    for (const b of root.querySelectorAll(".po-toggle")) b.classList.toggle("active", onlyMarked);
  }

  function rerenderTree(keepScroll = true) {
    const holder = root?.querySelector(".po-tree-holder");
    if (!holder) return;
    const y = window.scrollY;
    rows = new Map();
    holder.replaceChildren(...APPS.map(appSection));
    syncToolbar();
    if (keepScroll) window.scrollTo(0, y);
  }

  function appSection(app) {
    const open = !collapsed.has(app.id);
    const { main, others } = splitApp(app.pages);
    const list = h("ul", { class: "po-tree" }, ...main.map(node => row(app, node, effLevel(node.id))));
    list.hidden = !open;
    const othersList = others.length ? h("details", { class: "po-others" },
      h("summary", {}, `弹层 · 页内板块 · 筛选结果（不算页面）· ${others.length} 条`),
      h("ul", { class: "po-tree po-tree-others" }, ...others.map(({ node, parentTitle }) => row(app, node, 1, parentTitle)))) : null;
    const mainChip = chip(mainOf(app.id) ? `主页面：${titleOf.get(mainOf(app.id)) || mainOf(app.id)}` : "未标主页面", mainOf(app.id) ? "po-main" : "po-missing");
    appHeads.set(app.id, mainChip);
    const head = h("header", { class: "po-app-head" },
      chip(KIND_LABEL[app.kind] || "子应用", `po-app-kind po-${app.kind}`),
      h("h3", {}, app.name),
      app.route ? h("code", { class: "po-route" }, app.route) : null,
      chip(`页面 ${main.length}`, "po-count"),
      others.length ? chip(`不算页面 ${others.length}`, "po-count po-count-faint") : null,
      mainChip,
      btn(open ? "收起" : "展开", () => {
        if (open) collapsed.add(app.id); else collapsed.delete(app.id);
        rerenderTree();
      }, "po-app-toggle"));
    return h("section", { class: `po-app${open ? "" : " is-collapsed"}` },
      head,
      app.summary ? h("p", { class: "po-app-summary" }, app.summary) : null,
      list,
      othersList);
  }

  /* 一个应用的清单分两段：真的页面进主树，弹层 / 页内板块 / 筛选结果收进折叠区（默认收起）。 */
  function splitApp(pages) {
    const main = [], others = [];
    const walk = (list, parentTitle) => {
      for (const node of list) {
        if (isPageNode(node)) main.push(node); else others.push({ node, parentTitle });
        if (node.children?.length) walk(node.children, node.title);
      }
    };
    walk(pages, "");
    return { main, others };
  }

  /* 导出的两份：Markdown 给人看，JSON 给平台按标记改代码。 */
  function collect() {
    const apps = [], all = [];
    const walk = (app, pages, level) => pages.forEach(node => {
      const m = markOf(node.id) || {};
      const item = {
        id: node.id, app: app.id, title: node.title, route: node.route || "", now: node.kind,
        level, levelNow: levelOfNode.get(node.id), main: mainOf(app.id) === node.id,
        mergeInto: m.mergeInto || "", mergeIntoTitle: m.mergeInto ? titleOf.get(m.mergeInto) || "" : "",
        standaloneApp: m.app || "", standalonePage: m.page || "", remove: removeNow(node.id), note: m.note || ""
      };
      all.push(item);
      const kids = node.children || [];
      if (kids.length) walk(app, kids, level + 1);
    });
    for (const app of APPS) {
      const before = all.length;
      walk(app, app.pages, 1);
      const pages = all.slice(before);
      apps.push({
        id: app.id, name: app.name, kind: app.kind,
        mainPage: mainOf(app.id) || "", mainPageTitle: mainOf(app.id) ? titleOf.get(mainOf(app.id)) || "" : "",
        counts: { pages: pages.filter(p => p.now === "page").length, others: pages.filter(p => p.now !== "page").length },
        pages
      });
    }
    const marked = all.filter(x => x.mergeInto || x.standaloneApp || x.standalonePage || x.remove || x.note || x.level !== x.levelNow);
    return { version: 1, exportedAt: new Date().toISOString(), apps, marked };
  }

  function markdown(data) {
    const lines = ["# 页面梳理标记", "", `导出时间：${data.exportedAt}`, "", "清单分两段：页面（可标注）；弹层 / 页内板块 / 筛选结果单列一段，不算页面。", ""];
    for (const app of data.apps) {
      const any = app.mainPage || app.pages.some(p => data.marked.includes(p));
      lines.push(`## ${app.name}（${KIND_LABEL[app.kind] || "子应用"}）${app.mainPageTitle ? ` · 主页面：${app.mainPageTitle}` : ""}`);
      if (!any) { lines.push("（未标记）", ""); continue; }
      const lineOf = (p) => {
        const bits = [];
        if (p.now !== "page") bits.push(NODE_KIND[p.now] || p.now);
        if (p.main) bits.push("主页面");
        if (p.level !== p.levelNow) bits.push(`层级 ${LEVEL_NAME[p.levelNow]}→${LEVEL_NAME[p.level]}`);
        if (p.mergeInto) bits.push(`合并到《${p.mergeIntoTitle || p.mergeInto}》`);
        if (p.standaloneApp) bits.push(`可独立应用：${p.standaloneApp === "yes" ? "可以" : "不行"}`);
        if (p.standalonePage) bits.push(`可独立页面：${p.standalonePage === "yes" ? "可以" : "不行"}`);
        if (p.remove) bits.push("建议删除");
        if (p.note) bits.push(`备注：${p.note}`);
        return bits.length ? `- ${p.title}${p.route ? `（${p.route}）` : ""} — ${bits.join(" · ")}` : "";
      };
      for (const p of app.pages.filter(x => x.now === "page")) { const l = lineOf(p); if (l) lines.push(l); }
      const others = app.pages.filter(x => x.now !== "page").map(lineOf).filter(Boolean);
      if (others.length) {
        lines.push("", `### 不算页面（弹层 / 页内板块 / 筛选结果）${app.counts?.others ? ` · 共 ${app.counts.others} 条` : ""}`, ...others);
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  function exportMarks() {
    const data = collect();
    const text = markdown(data);
    const json = JSON.stringify(data, null, 2);
    const pre = h("pre", { class: "po-export-text" }, text, "\n\n--- JSON ---\n", json);
    const copy = h("button", {
      type: "button", class: "btn small", onclick: async () => {
        try { await navigator.clipboard.writeText(text); copy.textContent = "已复制 Markdown"; }
        catch { copy.textContent = "复制失败，请长按选择"; }
      }
    }, "复制 Markdown");
    const copyJson = h("button", {
      type: "button", class: "btn small", onclick: async () => {
        try { await navigator.clipboard.writeText(json); copyJson.textContent = "已复制 JSON"; }
        catch { copyJson.textContent = "复制失败，请长按选择"; }
      }
    }, "复制 JSON");
    const dialog = h("dialog", { class: "po-export" },
      h("div", { class: "po-export-head" }, h("h3", {}, "导出标记"), copy, copyJson,
        h("button", { type: "button", class: "btn small", onclick: () => dialog.close() }, "关闭")),
      pre);
    document.body.append(dialog);
    dialog.addEventListener("close", () => dialog.remove());
    dialog.showModal();
  }

  function render() {
    const holder = h("div", { class: "po-tree-holder" });
    root = h("div", { class: "page-outline" });
    root.append(toolbar(), holder);
    rows = new Map();
    holder.replaceChildren(...APPS.map(appSection));
    syncToolbar();
    return root;
  }

  window.piPageOutline = Object.freeze({ render, collect, markdown });
  // 共享模块也要注册（路由加载器按「加载后已有定义」判断成功），它不是页面，只提供 render。
  window.piRouteModules?.register("page-outline", {});
})();
