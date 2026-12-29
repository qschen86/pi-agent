/*
 * 心愿挑战岛 —— 页面
 * ------------------------------------------------------------------
 * 四个大页：挑战 / 相册 / 心愿 / 更多（家长设置）。
 * 交互全部走事件代理（data-act），模板是普通字符串，没有构建步骤。
 * 打卡和兑换在本地先生效并立刻播放结算动画，同时把操作排进同步队列；
 * 联网后队列补交到 服务端，照片先传、记录后传。
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function () {
  "use strict";

  var Core = window.ChallengeCore;
  var Store = window.ChallengeStore;
  var Api = window.ChallengeApi;
  var Audio = window.ChallengeAudio;
  var FX = window.ChallengeFX;
  var Mascot = window.ChallengeMascot;
  var Photo = window.ChallengePhoto;
  var Card = window.ChallengeCard;
  var Poem = window.ChallengePoem;
  var Icon = window.ChallengeIcon;

  var topbar = document.getElementById("topbar");
  var banner = document.getElementById("syncBanner");
  var screenEl = document.getElementById("screen");
  var navEl = document.getElementById("bottomnav");
  var sheetRoot = document.getElementById("sheetRoot");
  var celebrateRoot = document.getElementById("celebrateRoot");
  var viewerRoot = document.getElementById("viewerRoot");
  var toastRoot = document.getElementById("toastRoot");
  var live = document.getElementById("live");

  var ui = {
    route: "home",
    file: null,
    blob: null,
    previewUrl: null,
    originalBlob: null,
    card: null,
    cardFont: null,
    busy: false,
    shares: null,
    sharesLoading: false,
    shareProblem: null,
    lastShare: null,
    editingChild: null,
    openSwipe: null,
    adopt: null,
    /** 这次打卡记到哪一天（默认今天）；不是今天就是补交。 */
    checkinDay: null,
    /** 打卡弹层里「补交前几天」的日期列表展开没展开。 */
    dayPickerOpen: false,
    /** 目标详情里的打卡日历：{ goalId, month, day }，关掉弹层就清掉。 */
    goalCalendar: null,
    /** 首页惩罚圆点打开的「那天的扣分」：{ penaltyId, day }，撤销后原地刷新。 */
    penaltyDay: null
  };

  var TINTS = ["#eef6ff", "#fff3e0", "#e9fbf2", "#f3edff", "#ffeef2", "#e6f9fb"];
  var GOAL_EMOJIS = ["📖", "✏️", "🏃", "🏊", "🧹", "🎹", "🧩", "🦷", "🍎", "🛏️", "🐶", "🌱"];
  var GIFT_EMOJIS = ["🍦", "📺", "🧸", "🎨", "🚲", "🎁", "🍿", "🎮", "🏕️", "🎟️", "🧁", "⚽"];
  var PENALTY_EMOJIS = ["🧸", "⏰", "😤", "✏️", "🎒", "🍚", "🛏️", "📱", "🚪", "🗣️", "🧦", "🧹"];
  var AVATARS = [
    { emoji: "🦄", color: "#a98bff" },
    { emoji: "🐯", color: "#ffb02e" },
    { emoji: "🐼", color: "#6ec6ff" },
    { emoji: "🐰", color: "#ff8fb1" },
    { emoji: "🦊", color: "#ff9f43" },
    { emoji: "🐨", color: "#4ecfa0" }
  ];

  function esc(value) {
    return String(value === undefined || value === null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function state() {
    return Store.state;
  }

  function me() {
    return Store.activeChild();
  }

  function now() {
    return new Date();
  }

  function toast(message, kind) {
    var el = document.createElement("div");
    el.className = "toast" + (kind ? " " + kind : "");
    el.textContent = message;
    toastRoot.appendChild(el);
    setTimeout(function () {
      el.style.transition = "opacity .25s ease, transform .25s ease";
      el.style.opacity = "0";
      el.style.transform = "translateY(8px)";
      setTimeout(function () { el.remove(); }, 260);
    }, 3200);
  }

  function announce(text) {
    if (live) live.textContent = text;
  }

  function humanAgo(ms) {
    if (!ms) return _t("还没同步过");
    var diff = Date.now() - ms;
    if (diff < 40_000) return _t("刚刚");
    if (diff < 3_600_000) return _t("{v1} 分钟前", { v1: Math.round(diff / 60_000) });
    if (diff < 86_400_000) return _t("{v1} 小时前", { v1: Math.round(diff / 3_600_000) });
    return _t("{v1} 天前", { v1: Math.round(diff / 86_400_000) });
  }

  function tint(index) {
    return TINTS[index % TINTS.length];
  }

  function star(value) {
    return "<b>" + value + "</b> <span>⭐</span>";
  }

  function pendingCount() {
    return Store.ops.length + Store.pendingPhotos.length;
  }

  /* ---------------- 顶栏 / 导航 ---------------- */

  function renderTopbar() {
    if (Store.needsOnboarding()) {
      topbar.innerHTML = "";
      topbar.hidden = true;
      navEl.hidden = true;
      banner.hidden = true;
      return;
    }
    var child = me();
    if (!child) {
      topbar.hidden = true;
      navEl.hidden = true;
      return;
    }
    topbar.hidden = false;
    navEl.hidden = false;
    var points = Core.balanceOf(state(), child.id);
    topbar.innerHTML =
      _th("<button class=\"child-chip\" data-act=\"children\" data-tint=\"{v1}\" aria-label=\"切换小朋友\">" +
        "<span class=\"child-avatar\">{v2}</span>" +
        "<span class=\"child-name\">{v3}</span>" +
        "<span class=\"caret\">▼</span>" +
        "</button>" +
        "<button class=\"points-pill\" id=\"pointsPill\" data-act=\"tab\" data-tab=\"wish\" aria-label=\"星星和心愿池\">" +
        "<span class=\"star\">⭐</span><span id=\"pointsValue\">{points}</span>" +
        "</button>", { v1: esc(child.color), v2: esc(child.emoji), v3: esc(child.name), points });
  }

  function renderBanner() {
    var pending = pendingCount();
    if (Store.needsOnboarding() || pending === 0) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    var text;
    if (Store.status === "offline") text = _t("离线中");
    else if (Store.status === "error") text = _t("同步遇到问题");
    else if (Store.status === "syncing") text = _t("正在上传");
    else text = _t("等待上传");
    banner.innerHTML = _th("<span class=\"dot\"></span><span>{text} · {pending} 条记录先存在本机，联网后自动传到服务端</span>", { text, pending });
  }

  function renderNav() {
    if (Store.needsOnboarding()) return;
    var items = [
      { id: "home", icon: "🏝️", label: _t("挑战") },
      { id: "album", icon: "📸", label: _t("相册") },
      { id: "wish", icon: "🎁", label: _t("心愿") },
      { id: "more", icon: "⚙️", label: _t("更多") }
    ];
    var pending = pendingCount();
    navEl.innerHTML = items.map(function (item) {
      return (
        '<button class="nav-item' + (ui.route === item.id ? " is-active" : "") + '" data-act="tab" data-tab="' + item.id + '">' +
        '<span class="nav-icon">' + item.icon + "</span>" +
        "<span>" + item.label + "</span>" +
        (item.id === "more" && pending ? '<span class="badge">' + pending + "</span>" : "") +
        "</button>"
      );
    }).join("");
  }

  /* ---------------- 首次进入 ---------------- */

  function screenOnboarding() {
    var chosen = ui.onboardAvatar || AVATARS[0];
    return (
      _th("<div class=\"onboard\">" +
        "<div class=\"onboard-mascot\">{v1}</div>" +
        "<h1>欢迎来到心愿挑战岛</h1>" +
        "<p>我是小恐龙豆豆！<br>完成每天的小挑战，攒下星星，<br>就能把心愿池里的礼物换回家。</p>" +
        "<form data-form=\"onboard\" class=\"onboard-form\">" +
        "<label class=\"field\"><span class=\"label\">你叫什么名字？</span>" +
        "<input type=\"text\" name=\"name\" maxlength=\"12\" placeholder=\"例如：朵朵\" autocomplete=\"nickname\" required></label>" +
        "<input type=\"hidden\" name=\"emoji\" value=\"{v2}\">" +
        "<input type=\"hidden\" name=\"color\" value=\"{v3}\">" +
        "<div class=\"avatar-grid\">" +
        "{v4}" +
        "</div>" +
        "<button class=\"btn primary\" type=\"submit\">出发！</button>" +
        "</form>" +
        "<p class=\"onboard-foot\">记录和照片会存到服务端，换手机也不会丢。</p>" +
        "</div>", { v1: Mascot.svg("happy"), v2: esc(chosen.emoji), v3: esc(chosen.color), v4: AVATARS.map(function (a) {
        var on = a.emoji === chosen.emoji ? " on" : "";
        return '<button type="button" class="' + on.trim() + '" data-act="avatar" data-emoji="' + a.emoji + '" data-color="' + a.color + '">' + a.emoji + "</button>";
      }).join("") })
    );
  }

  /**
   * 本机第一次进入（换手机 / 清缓存）：先问家里已有的小朋友，别直接新建一份。
   * 服务端查不到（离线 / 没网）才退回普通的新手引导；这一步只读，不删任何记录。
   */
  async function checkExistingChildren() {
    if (!Store.needsOnboarding()) { ui.adopt = null; return; }
    if (Store.skipAdopt()) { ui.adopt = { status: "none" }; render(); return; }
    ui.adopt = { status: "checking" };
    render();
    var children = await Store.fetchRemoteChildren();
    if (!Store.needsOnboarding()) { ui.adopt = null; render(); return; }
    ui.adopt = children && children.length ? { status: "choices", children: children } : { status: "none" };
    render();
  }

  function screenChecking() {
    return (
      _th("<div class=\"onboard\">" +
        "<div class=\"onboard-mascot\">{v1}</div>" +
        "<h1>先看看服务端有没有记录…</h1>" +
        "<p>换手机或清缓存后，先问一下 服务端，<br>免得又新建一位小朋友。</p>" +
        "</div>", { v1: Mascot.svg("idle") })
    );
  }

  function screenAdopt() {
    var children = (ui.adopt && ui.adopt.children) || [];
    return (
      _th("<div class=\"onboard\">" +
        "<div class=\"onboard-mascot\">{v1}</div>" +
        "<h1>这台手机上还没有记录</h1>" +
        "<p>服务端 上已经有{v2}，<br>继续用就不会重复，星星和照片都接得上。</p>" +
        "<div class=\"adopt-list\">" +
        "{v3}" +
        "</div>" +
        "<button type=\"button\" class=\"btn ghost adopt-new\" data-act=\"adopt-new\">不用，新建一位小朋友</button>" +
        "<p class=\"onboard-foot\">继续用只是把这台手机指向原来的小朋友，不会删掉任何记录。</p>" +
        "</div>", { v1: Mascot.svg("wow"), v2: children.length === 1 ? _t("一位小朋友") : _t(" {length} 位小朋友", { length: children.length }), v3: children.map(function (c) {
        return _th("<button type=\"button\" class=\"adopt-card\" data-act=\"adopt-child\" data-child=\"{v1}\">" +
          "<span class=\"adopt-avatar\" data-tint=\"{v2}\">{v3}</span>" +
          "<span class=\"adopt-name\">{v4}<small>⭐ {v5} 颗星星</small></span>" +
          "<span class=\"adopt-go\">继续用</span></button>", { v1: esc(c.id), v2: esc(c.color || "#eef6ff"), v3: esc(c.emoji || "🐯"), v4: esc(c.name), v5: c.points || 0 });
      }).join("") })
    );
  }

  /* ---------------- 挑战首页 ---------------- */

  var WEEKDAY_SHORT = [_t("一"), _t("二"), _t("三"), _t("四"), _t("五"), _t("六"), _t("日")];

  /** 这个目标每天打了什么卡（键是北京时间的日期）。 */
  function goalDays(goal) {
    var byDay = {};
    state().checkins.forEach(function (c) {
      if (c.goalId !== goal.id) return;
      var key = c.dayKey || Core.dayKey(c.at);
      (byDay[key] = byDay[key] || []).push(c);
    });
    return byDay;
  }

  /** 一天里最后一张带照片的打卡：圆点里放这张照片。 */
  function dayPhoto(records) {
    for (var i = records.length - 1; i >= 0; i -= 1) if (records[i].photoId) return records[i];
    return null;
  }

  /**
   * 卡片底部的本周 7 个圆点：打卡那天点亮，有照片就把照片放进圆点里并打上勾，
   * 一天做几次但没做满的显示次数；已经过去却没做的那天要看得见「没完成」，
   * 还没到的日子就空着。
   */
  function goalWeek(goal) {
    var week = Core.weekOf(now());
    var todayKey = Core.dayKey(now());
    var byDay = goalDays(goal);
    return '<div class="goal-week">' + week.days.map(function (day, index) {
      var records = byDay[day] || [];
      var count = records.filter(function (r) { return r.points > 0; }).length;
      var scored = !count && records.length;
      var done = count > 0 && count >= goal.target;
      var photo = dayPhoto(records);
      var future = day > todayKey;
      var today = day === todayKey;
      // 已经过去、一次都没做的日子：跟「还没到」不一样，圆点里要有个叉。
      // 每周目标这周还没结束，没记录的某天不算没完成，不画叉。
      var missed = goal.period === "daily" && !records.length && !future && !today;
      var classes = ["goal-day"];
      if (count) classes.push("has");
      if (done) classes.push("is-done");
      if (photo) classes.push("is-photo");
      if (future) classes.push("is-future");
      if (missed) classes.push("is-missed");
      if (today) classes.push("is-today");
      var status = scored ? scoreLabel(records[0].points) : photo ? _t("有打卡照片") : done ? _t("已完成") : count ? _t("打卡 {count} 次", { count }) : missed ? _t("没打卡") : future ? _t("还没到") : _t("今天还没打卡");
      var label = _t("周{v1} {v2} {status}", { v1: WEEKDAY_SHORT[index], v2: Core.shortDate(day), status });
      var mark = scored ? (records[0].points < 0 ? "−" : "0") : photo
        ? '<img data-photo="' + esc(photo.photoId) + '" alt="">'
        : done
          ? '<span class="goal-day-tick only">✓</span>'
          : count
            ? '<span class="goal-day-count">' + count + "</span>"
            : "";
      // 对勾画在圆点外面：圆点要裁照片，勾在圆点里会被圆边切掉。
      var tick = photo ? '<span class="goal-day-tick" aria-hidden="true">✓</span>' : "";
      var body = '<span class="goal-day-dot">' + mark + '</span>' + tick + '<span class="goal-day-name">' + WEEKDAY_SHORT[index] + "</span>";
      return photo
        ? '<button type="button" class="' + classes.join(" ") + '" data-act="view-photo" data-id="' + esc(photo.id) + '" aria-label="' + esc(_t("{label}，点开看照片", { label })) + '">' + body + "</button>"
        : '<span class="' + classes.join(" ") + '" role="img" aria-label="' + esc(label) + '">' + body + "</span>";
    }).join("") + "</div>";
  }

  function goalCard(goal, index) {
    var child = me();
    var progress = Core.progressOf(state(), goal, now());
    var done = progress.count >= goal.target;
    var recorded = goal.scoring && progress.records.length > 0;
    var remaining = Math.max(0, goal.target - progress.count);
    var dots = "";
    if (goal.period === "daily" && goal.target <= 6) {
      var cells = [];
      for (var i = 0; i < goal.target; i += 1) cells.push('<i class="' + (i < progress.count ? "on" : "") + '"></i>');
      dots = '<span class="dots">' + cells.join("") + "</span>";
    }
    var meta = [];
    meta.push('<span class="chip' + (goal.period === "weekly" ? " weekly" : "") + '">' + (goal.period === "daily" ? _t("每天") : _t("每周")) + "</span>");
    meta.push('<span class="chip reward">' + (recorded ? scoreLabel(progress.records[0].points) : scoreLabel(goal.points) + (goal.scoring ? " / −" + goal.scoring.deduction : "")) + "</span>");
    if (goal.target > 1) meta.push(dots || _th("<span class=\"chip\">{count}/{target} 次</span>", { count: progress.count, target: goal.target }));
    if (goal.bonus > 0) {
      meta.push('<span class="goal-bonus">' + (goal.target > 1 ? _t("满 {target} 次再", { target: goal.target }) : _t("完成再")) + " +" + goal.bonus + " ⭐</span>");
    }
    var weeklyBar = goal.period === "weekly" || goal.target > 6
      ? '<div class="progress' + (done ? " is-done" : "") + '"><i data-bar="' + Math.min(100, (progress.count / goal.target) * 100) + '"></i></div>'
      : "";
    return (
      _th("<article class=\"goal{v1}\">" +
        "<button class=\"goal-emoji\" data-act=\"goal\" data-goal=\"{id}\" data-tint=\"{v3}\" aria-label=\"查看记录\">{v4}</button>" +
        "<div class=\"goal-body\">" +
        "<div class=\"goal-title\" data-act=\"goal\" data-goal=\"{v5}\">{v6}{v7}</div>" +
        "<div class=\"goal-meta\">{v8}</div>" +
        "{weeklyBar}" +
        "</div>" +
        "{v10}" +
        "{v11}" +
        "</article>", { v1: done ? " is-done" : "", id: goal.id, v3: tint(index), v4: esc(goal.emoji), v5: goal.id, v6: esc(goal.title), v7: done ? _th('<span class="done-stamp">完成</span>') : "", v8: meta.join(""), weeklyBar, v10: recorded && !done
        ? _th('<button class="check-btn is-done" data-act="goal" data-goal="{id}">已记录</button>', { id: goal.id })
        : done
        ? (canBackfill(goal)
            ? _th("<button class=\"check-btn is-done\" data-act=\"check\" data-goal=\"{id}\"><span class=\"icon\">🗓️</span><span>补交</span></button>", { id: goal.id })
            : _th('<div class="check-btn is-done"><span class="icon">✅</span><span>已完成</span></div>'))
        : _th("<button class=\"check-btn\" data-act=\"check\" data-goal=\"{id}\"><span class=\"icon\">{v2}</span><span>打卡</span></button>", { id: goal.id, v2: goal.photoRequired ? "📷" : "✍️" }), v11: goalWeek(goal) })
    );
  }

  function screenHome() {
    var child = me();
    if (!child) return emptyScreen(_t("还没有小朋友"), _t("点右上角添加一位小朋友，就可以开始挑战了。"), _t("添加小朋友"), "add-child");
    var stats = Core.childStats(state(), child.id, now());
    var goals = Core.goalsOf(state(), child.id);
    var daily = goals.filter(function (g) { return g.period === "daily"; });
    var weekly = goals.filter(function (g) { return g.period === "weekly"; });
    var dailySection =
      _th("<div class=\"section-head\"><h2>今天的挑战</h2><span class=\"sub\">{v1}</span></div>" +
        "{v2}", { v1: daily.length ? _t("{dailyDone}/{length} 完成", { dailyDone: stats.dailyDone, length: daily.length }) : _t("还没有目标"), v2: daily.length
        ? '<div class="goal-list">' + daily.map(goalCard).join("") + "</div>"
        : _th('<div class="empty"><span class="big">🌱</span>还没有每日目标。<br>让爸爸妈妈在「更多 → 挑战目标」里加一个吧。</div>') });
    var weeklySection = weekly.length
      ? _th("<div class=\"section-head\"><h2>这周的目标</h2><span class=\"sub\">{label}</span></div>" +
        "<div class=\"goal-list\">{v2}</div>", { label: Core.weekOf(now()).label, v2: weekly.map(function (g, i) { return goalCard(g, i + daily.length); }).join("") })
      : "";
    return '<div class="screen-inner">' + dailySection + weeklySection + penaltySection(child) + "</div>";
  }

  /* ---------------- 惩罚任务（扣分） ---------------- */

  /** 这条惩罚任务每天扣了几次（键是北京时间的日期）。 */
  function penaltyDays(penalty) {
    var byDay = {};
    (state().penaltyLogs || []).forEach(function (log) {
      if (log.penaltyId !== penalty.id) return;
      var key = log.dayKey || Core.dayKey(log.at);
      (byDay[key] = byDay[key] || []).push(log);
    });
    return byDay;
  }

  /** 某条惩罚任务在某一天的扣分记录，按时间从早到晚。 */
  function penaltyLogsOn(penaltyId, day) {
    return (state().penaltyLogs || []).filter(function (log) {
      return log.penaltyId === penaltyId && (log.dayKey || Core.dayKey(log.at)) === day;
    }).sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
  }

  /**
   * 惩罚卡片底部的本周 7 个圆点：扣过分的那天画成珊瑚色并写次数，
   * 有照片就把照片放进去、右下角标出次数；没扣分的日子空着（没做错事是好事，
   * 所以不画「没完成」的叉）；还没到的日子虚化，今天带蓝圈。
   */
  function penaltyWeek(penalty) {
    var week = Core.weekOf(now());
    var todayKey = Core.dayKey(now());
    var byDay = penaltyDays(penalty);
    return '<div class="goal-week penalty-week">' + week.days.map(function (day, index) {
      var logs = byDay[day] || [];
      var count = logs.length;
      var photo = null;
      for (var i = logs.length - 1; i >= 0; i -= 1) if (logs[i].photoId) { photo = logs[i]; break; }
      var future = day > todayKey;
      var today = day === todayKey;
      var classes = ["goal-day", "penalty-day"];
      if (count) classes.push("has");
      if (photo) classes.push("is-photo");
      if (future) classes.push("is-future");
      if (today) classes.push("is-today");
      var status = count
        ? _t("扣了 {count} 次{v2}", { count, v2: photo ? _t("，有照片") : "" })
        : future ? _t("还没到") : _t("没有扣分");
      var label = _t("周{v1} {v2} {status}{v4}", { v1: WEEKDAY_SHORT[index], v2: Core.shortDate(day), status, v4: count ? _t("，点开看这天的记录") : "" });
      var mark = photo
        ? '<img data-photo="' + esc(photo.photoId) + '" alt="">'
        : count
          ? '<span class="penalty-day-count">' + count + "</span>"
          : "";
      var badge = photo ? '<span class="goal-day-tick penalty-day-badge" aria-hidden="true">' + count + "</span>" : "";
      var body = '<span class="goal-day-dot">' + mark + '</span>' + badge +
        '<span class="goal-day-name">' + WEEKDAY_SHORT[index] + "</span>";
      return count
        ? '<button type="button" class="' + classes.join(" ") + '" data-act="penalty-day" data-penalty="' + penalty.id + '" data-day="' + day + '" aria-label="' + esc(label) + '">' + body + "</button>"
        : '<span class="' + classes.join(" ") + '" role="img" aria-label="' + esc(label) + '">' + body + "</span>";
    }).join("") + "</div>";
  }

  /** 首页的「要小心的事」：列出现有的惩罚任务，点一下记一次扣分。 */
  function penaltySection(child) {
    var penalties = Core.penaltiesOf(state(), child.id);
    var summary = Core.penaltySummary(state(), child.id, now());
    var head =
      _th("<div class=\"section-head\"><h2>要小心的事</h2><span class=\"sub\">" +
        "{v1}" +
        "</span></div>", { v1: summary.count ? _t("这周扣了 {points} ⭐ · {count} 次", { points: summary.points, count: summary.count }) : _t("这周还没扣过") });
    var body = penalties.length
      ? '<div class="penalty-list">' + penalties.map(function (p) {
          var times = Core.penaltyLogsOf(state(), child.id, now()).filter(function (log) { return log.penaltyId === p.id; }).length;
          return '<article class="penalty-card">' +
            '<button class="penalty" data-act="penalty" data-penalty="' + p.id + '">' +
            '<span class="penalty-emoji">' + esc(p.emoji) + "</span>" +
            '<span class="penalty-body"><span class="penalty-name">' + esc(p.title) + "</span>" +
            '<span class="penalty-times">' + (times ? _t("这周 {times} 次", { times }) : _t("这周还没有")) + (p.photoRequired !== false ? _t(" · 📷 拍照") : "") + "</span></span>" +
            '<span class="penalty-cost">−' + p.points + " ⭐</span></button>" +
            penaltyWeek(p) +
            "</article>";
        }).join("") + "</div>"
      : _th('<div class="empty"><span class="big">🛡️</span>还没有惩罚任务。<br>让爸爸妈妈在「更多 → 惩罚任务」里加几条。</div>');
    return _th("{v1}" +
      "<p class=\"penalty-hint\">不小心做错了就点一下，先拍一张照片留个记录，星星会变少；点错了点下面那天的圆点，就能看记录、撤销。</p>", { v1: head + body });
  }

  function emptyScreen(titleText, desc, actionLabel, action) {
    return (
      '<div class="screen-inner"><div class="empty mt-30">' +
      '<span class="big">🦕</span>' + esc(titleText) + "<br>" + esc(desc) +
      (actionLabel ? '<div class="mt-14"><button class="btn blue" data-act="' + action + '">' + esc(actionLabel) + "</button></div>" : "") +
      "</div></div>"
    );
  }

  /* ---------------- 相册 ---------------- */

  function screenAlbum() {
    var child = me();
    if (!child) return emptyScreen(_t("还没有小朋友"), _t("先添加一位小朋友。"), _t("添加小朋友"), "add-child");
    var stats = Core.childStats(state(), child.id, now());
    var week = Core.weekOf(now());
    var todayKey = Core.dayKey(now());
    var counts = {};
    state().checkins.forEach(function (c) {
      if (c.childId !== child.id || c.points <= 0) return;
      counts[c.dayKey] = (counts[c.dayKey] || 0) + 1;
    });
    var strip = '<div class="week-strip">' + week.days.map(function (day, index) {
      var has = counts[day] || 0;
      return '<div class="week-day' + (has ? " has" : "") + (day === todayKey ? " today" : "") + '">' +
        "<span>" + Core.WEEKDAYS[(index + 1) % 7] + "</span>" +
        '<span class="ring">' + (has ? has : "·") + "</span>" +
        "</div>";
    }).join("") + "</div>";
    var statsRow =
      _th("<div class=\"stats-row\">" +
        "<div class=\"stat\"><b>{weekCount}</b><span>本周打卡</span></div>" +
        "<div class=\"stat\"><b>{weekPhotos}</b><span>本周照片</span></div>" +
        "<div class=\"stat\"><b>{v3}</b><span>完成目标</span></div>" +
        "</div>", { weekCount: stats.weekCount, weekPhotos: stats.weekPhotos, v3: stats.dailyDone + stats.weeklyDone });
    var withPhotos = state().checkins.filter(function (c) { return c.childId === child.id && c.photoId; });
    withPhotos.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
    var groups = [];
    var current = null;
    withPhotos.forEach(function (c) {
      var label = Core.friendlyDate(c.at);
      if (!current || current.label !== label) {
        current = { label: label, items: [], backfill: false };
        groups.push(current);
      }
      if (c.backfill) current.backfill = true;
      current.items.push(c);
    });
    var gallery = groups.length
      ? groups.map(function (group) {
          return '<div class="photo-group"><h3>' + esc(group.label) + (group.backfill ? _th('<span class="backfill-tag">补交</span>') : "") + "</h3>" +
            '<div class="photo-grid">' + group.items.map(function (c) {
              var goal = Core.findGoal(state(), c.goalId);
              var pending = Store.isPendingPhoto(c.photoId);
              // 卡面上的手写字缩成缩略图后看不清，任务名写在卡片下面（不叠在卡片上挡住画面）。
              var name = goal ? goal.emoji + " " + goal.title : _t("打卡");
              return '<button class="photo-cell' + (pending ? " pending" : "") + '" data-act="view-photo" data-id="' + c.id + '">' +
                '<span class="photo-thumb"><img data-photo="' + c.photoId + '" alt="' + esc(goal ? goal.title : _t("打卡照片")) + '"></span>' +
                '<span class="photo-cap">' + esc(name) + "</span>" +
                "</button>";
            }).join("") + "</div></div>";
        }).join("")
      : _th('<div class="empty mt-16"><span class="big">📷</span>还没有打卡照片。<br>完成挑战时拍一张，就会出现在这里。</div>');
    // 扣分记录的照片单独一组：与打卡奖励分开，不混进打卡时间流和统计。
    var penaltyPhotos = (state().penaltyLogs || []).filter(function (log) { return log.childId === child.id && log.photoId; });
    penaltyPhotos.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
    var penaltyGroups = [];
    var penaltyCurrent = null;
    penaltyPhotos.forEach(function (log) {
      var label = Core.friendlyDate(log.at);
      if (!penaltyCurrent || penaltyCurrent.label !== label) {
        penaltyCurrent = { label: label, items: [] };
        penaltyGroups.push(penaltyCurrent);
      }
      penaltyCurrent.items.push(log);
    });
    var penaltyGallery = penaltyPhotos.length
      ? _th("<div class=\"section-head\"><h2>扣分记录</h2><span class=\"sub\">共 {length} 张</span></div>" +
        "{v2}", { length: penaltyPhotos.length, v2: penaltyGroups.map(function (group) {
          return _th("<div class=\"photo-group\"><h3>{v1}<span class=\"penalty-tag\">扣分</span></h3>" +
            "<div class=\"photo-grid\">{v2}" +
            "</div></div>", { v1: esc(group.label), v2: group.items.map(function (log) {
              var pending = Store.isPendingPhoto(log.photoId);
              return '<button class="photo-cell' + (pending ? " pending" : "") + '" data-act="view-photo" data-id="' + log.id + '">' +
                '<span class="photo-thumb"><img data-photo="' + log.photoId + '" alt="' + esc(_t("{title} 扣分照片", { title: log.title })) + '"></span>' +
                '<span class="photo-cap">−' + log.points + " ⭐ · " + esc(log.emoji + " " + log.title) + "</span>" +
                "</button>";
            }).join("") });
        }).join("") })
      : "";
    return (
      _th("<div class=\"screen-inner\">" +
        "{statsRow}{strip}" +
        "<div class=\"section-head\"><h2>打卡照片</h2><span class=\"sub\">共 {length} 张</span></div>" +
        "{gallery}" +
        "{penaltyGallery}" +
        "</div>", { statsRow, strip, length: withPhotos.length, gallery, penaltyGallery })
    );
  }

  /* ---------------- 心愿池 ---------------- */

  function screenWish() {
    var child = me();
    if (!child) return emptyScreen(_t("还没有小朋友"), _t("先添加一位小朋友。"), _t("添加小朋友"), "add-child");
    var balance = Core.balanceOf(state(), child.id);
    var gifts = Core.activeGifts(state());
    var hint = Core.nextGiftHint(state(), child.id);
    var hintHtml = hint
      ? _th("<div class=\"wish-hint\">再攒 {v1} 颗星星，就能换 {v2} {v3}<div class=\"progress\"><i data-bar=\"{v4}\"></i></div></div>", { v1: hint.cost - balance, v2: esc(hint.emoji), v3: esc(hint.name), v4: Math.max(4, Math.min(100, (balance / hint.cost) * 100)) })
      : gifts.length
        ? _th('<div class="wish-hint">星星已经够换心愿池里最贵的礼物啦，去挑一个吧！</div>')
        : "";
    var debtHint = balance < 0
      ? _th("<div class=\"wish-hint debt\">星星变成负数了：先完成挑战把欠的 {v1} 颗星星补回来，就能继续换礼物。</div>", { v1: Math.abs(balance) })
      : "";
    var grid = gifts.length
      ? '<div class="gift-grid">' + gifts.map(function (gift) {
          var left = Core.stockLeft(state(), gift);
          var afford = balance >= gift.cost && (left === null || left > 0);
          var stateText = left !== null && left <= 0
            ? _t("已经换光啦")
            : afford
              ? _t("可以兑换")
              : _t("还差 {v1} 颗", { v1: gift.cost - balance });
          return '<button class="gift' + (afford ? " can" : " is-locked") + '" data-act="gift" data-gift="' + gift.id + '">' +
            (left !== null ? _th("<span class=\"gift-badge\">剩 {left}</span>", { left }) : "") +
            '<span class="gift-emoji">' + esc(gift.emoji) + "</span>" +
            '<span class="gift-name">' + esc(gift.name) + "</span>" +
            '<span class="gift-cost">' + gift.cost + " ⭐</span>" +
            '<span class="gift-state">' + esc(stateText) + "</span>" +
            "</button>";
        }).join("") + "</div>"
      : _th('<div class="empty"><span class="big">🎁</span>心愿池还是空的。<br>让爸爸妈妈在「更多 → 心愿礼物」里放几个礼物。</div>');
    var redeemed = state().redemptions.filter(function (r) { return r.childId === child.id; });
    redeemed.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
    var redeemedHtml = redeemed.length
      ? '<div class="redeemed-list">' + redeemed.map(function (r) {
          return '<div class="redeemed"><span class="emoji">' + esc(r.giftEmoji) + "</span>" +
            '<span class="name">' + esc(r.giftName) + "</span>" +
            '<span class="when">' + esc(Core.friendlyDate(r.at)) + '<span class="cost">−' + r.cost + " ⭐</span></span></div>";
        }).join("") + "</div>"
      : _th('<div class="empty"><span class="big">🌟</span>还没有兑换过礼物。<br>攒够星星就可以来换啦。</div>');
    return (
      _th("<div class=\"screen-inner\">" +
        "<div class=\"balance-card{v1}\"><span class=\"balance-emoji\">⭐</span><div>" +
        "<div class=\"balance-number\" id=\"balanceNumber\">{balance}</div>" +
        "<p class=\"balance-text\">{v3} 的星星</p>" +
        "</div></div>" +
        "{debtHint}" +
        "{hintHtml}" +
        "<div class=\"section-head\"><h2>心愿池</h2><span class=\"sub\">{length} 个礼物</span></div>" +
        "{grid}" +
        "<div class=\"section-head\"><h2>已经换到的</h2><span class=\"sub\">{v8} 件</span></div>" +
        "{redeemedHtml}" +
        "</div>", { v1: balance < 0 ? " is-negative" : "", balance, v3: esc(child.name), debtHint, hintHtml, length: gifts.length, grid, v8: redeemed.length, redeemedHtml })
    );
  }

  /* ---------------- 更多 ---------------- */

  function syncStatusLine() {
    var pending = pendingCount();
    var status = Store.status;
    var cls = "ok";
    var text = _t("已同步到服务端");
    if (status === "syncing") { cls = "syncing"; text = _t("正在同步…"); }
    else if (status === "offline") { cls = "offline"; text = _t("离线中，记录先存在本机"); }
    else if (status === "error") { cls = "error"; text = _t("同步遇到问题，稍后自动重试"); }
    else if (pending) { cls = "syncing"; text = _t("有 {pending} 条记录等待上传", { pending }); }
    return '<div class="sync-line ' + cls + '"><span class="dot"></span><span>' + text + "</span></div>";
  }

  function screenMore() {
    if (!Store.needsOnboarding() && ui.shares === null && !ui.sharesLoading && !Api.isShare) {
      setTimeout(loadShares, 0);
    }
    var child = me();
    var syncPanel =
      _th("<section class=\"panel\"><div class=\"panel-head\"><h2>数据同步</h2><span class=\"sub\">{v1}</span></div>" +
        "{v2}" +
        "<p class=\"sync-hint\">打卡、照片、星星和兑换记录都会传到服务端。换手机、清浏览器缓存都不会丢；没网时先记在本机，联网后自动补传。</p>" +
        "<button class=\"btn blue small\" data-act=\"sync\">{v3}</button>" +
        "{v4}" +
        "</section>", { v1: humanAgo(Store.lastSyncAt), v2: syncStatusLine(), v3: Store.status === "syncing" ? _t("正在同步…") : _t("立即同步"), v4: Store.lastError ? _th("<p class=\"sync-hint warn\">上次提示：{v1}</p>", { v1: esc(Store.lastError.message) }) : "" });

    var childPanel =
      _th("<section class=\"panel\"><div class=\"panel-head\"><h2>小朋友</h2><span class=\"sub\">{length} 位</span></div>" +
        "{v2}" +
        "<div class=\"sheet-actions\"><button class=\"btn ghost\" data-act=\"add-child\">➕ 添加小朋友</button></div></section>", { length: Core.activeChildren(state()).length, v2: Core.activeChildren(state()).map(function (c) {
        var points = Core.balanceOf(state(), c.id);
        return _th("<div class=\"row\"><span class=\"avatar\" data-tint=\"{v1}\">{v2}</span>" +
          "<span class=\"grow\"><span class=\"title\">{v3}{v4}</span><span class=\"desc\">⭐ {points} 颗星星</span></span>" +
          "<span class=\"mini\"><button class=\"btn ghost small\" data-act=\"edit-child\" data-child=\"{id}\">编辑</button></span></div>", { v1: esc(c.color), v2: esc(c.emoji), v3: esc(c.name), v4: c.id === (child && child.id) ? _t("（当前）") : "", points, id: c.id });
      }).join("") });

    var goals = child ? Core.goalsOf(state(), child.id) : [];
    var goalPanel =
      _th("<section class=\"panel\"><div class=\"panel-head\"><h2>挑战目标</h2><span class=\"sub\">{v1} · {length} 个</span></div>" +
        "{v3}" +
        "<div class=\"sheet-actions\"><button class=\"btn ghost\" data-act=\"add-goal\">➕ 添加目标</button></div></section>", { v1: esc(child ? child.name : ""), length: goals.length, v3: goals.length
        ? goals.map(function (g) {
            var p = Core.progressOf(state(), g, now());
            return swipeRow("goal", g.id,
              _th("<span class=\"avatar\">{v1}</span>" +
                "<span class=\"grow\"><span class=\"title\">{v2}</span><span class=\"desc\">" +
                "{v3} · {count}/{target} 次 · 默认 +{points} ⭐" +
                "{v7}{v8}" +
                "</span></span><span class=\"mini\"><button class=\"btn ghost small\" data-act=\"edit-goal\" data-goal=\"{id}\">编辑</button></span>", { v1: esc(g.emoji), v2: esc(g.title), v3: g.period === "daily" ? _t("每天") : _t("每周"), count: p.count, target: g.target, points: g.points + (g.scoring ? " / −" + g.scoring.deduction : ""), v7: g.bonus ? _t(" · 完成再 +{bonus} ⭐", { bonus: g.bonus }) : "", v8: g.photoRequired ? _t(" · 拍照") : "", id: g.id }));
          }).join("")
        : _th('<div class="empty"><span class="big">🌱</span>还没有目标，加一个吧。</div>') });

    var gifts = Core.activeGifts(state());
    var giftPanel =
      _th("<section class=\"panel\"><div class=\"panel-head\"><h2>心愿礼物</h2><span class=\"sub\">{length} 个</span></div>" +
        "{v2}" +
        "<div class=\"sheet-actions\"><button class=\"btn ghost\" data-act=\"add-gift\">➕ 添加礼物</button></div></section>", { length: gifts.length, v2: gifts.length
        ? gifts.map(function (g) {
            var left = Core.stockLeft(state(), g);
            return swipeRow("gift", g.id,
              _th("<span class=\"avatar\">{v1}</span>" +
                "<span class=\"grow\"><span class=\"title\">{v2}</span><span class=\"desc\">{cost} ⭐" +
                "{v4}</span></span><span class=\"mini\"><button class=\"btn ghost small\" data-act=\"edit-gift\" data-gift=\"{id}\">编辑</button></span>", { v1: esc(g.emoji), v2: esc(g.name), cost: g.cost, v4: left !== null ? _t(" · 剩 {left} 个", { left }) : "", id: g.id }));
          }).join("")
        : _th('<div class="empty"><span class="big">🎁</span>心愿池还是空的。</div>') });

    var penalties = child ? Core.penaltiesOf(state(), child.id) : [];
    var weekLogs = child ? Core.penaltyLogsOf(state(), child.id, now()) : [];
    var penaltyPanel =
      _th("<section class=\"panel\"><div class=\"panel-head\"><h2>惩罚任务</h2><span class=\"sub\">{v1} · 这周 −{points} ⭐</span></div>" +
        "{v3}" +
        "<div class=\"sheet-actions\"><button class=\"btn ghost\" data-act=\"add-penalty\">➕ 添加惩罚任务</button></div>" +
        "<p class=\"sync-hint\">这周的扣分记录在首页「要小心的事」那排圆点里：点扣过分的日子就能看记录、撤销。</p>" +
        "</section>", { v1: esc(child ? child.name : ""), points: Core.penaltySummary(state(), child ? child.id : "", now()).points, v3: penalties.length
        ? penalties.map(function (p) {
            var times = weekLogs.filter(function (log) { return log.penaltyId === p.id; }).length;
            return swipeRow("penalty", p.id,
              _th("<span class=\"avatar\">{v1}</span>" +
                "<span class=\"grow\"><span class=\"title\">{v2}</span><span class=\"desc\">每次 −{points} ⭐" +
                "{v4}" +
                "{v5}</span></span><span class=\"mini\"><button class=\"btn ghost small\" data-act=\"edit-penalty\" data-penalty=\"{id}\">编辑</button></span>", { v1: esc(p.emoji), v2: esc(p.title), points: p.points, v4: p.photoRequired !== false ? _t(" · 拍照打卡") : "", v5: times ? _t(" · 这周 {times} 次", { times }) : "", id: p.id }));
          }).join("")
        : _th('<div class="empty"><span class="big">🛡️</span>还没有惩罚任务，加几条吧（例如：乱丢玩具 −5 ⭐）。</div>') });

    /* 纪念卡古代字体：勾选想要的书法，打卡时随机抽一种。 */
    var fontPrefs = Store.cardFontPrefs();
    var fontPool = cardFontPool();
    var fontPanel =
      _th("<section class=\"panel\"><div class=\"panel-head\"><h2>纪念卡古代字体</h2><span class=\"sub\">已选 {length} 种</span></div>" +
        "<p class=\"sync-hint\">打卡生成纪念卡时，标题、留言、小诗和打卡时间会用这里的一种书法写。勾选想出现的几种，每次打卡随机挑一种；卡片里也能手动换。</p>" +
        "<div class=\"font-chips\">{v2}" +
        "</div>" +
        "<label class=\"switch\"><input type=\"checkbox\" data-act=\"toggle-card-font-random\"{v3}> 每次打卡随机挑一种</label>" +
        "{v4}" +
        "</section>", { length: fontPool.length, v2: Card.classicFonts().map(function (font) {
        var on = fontPool.indexOf(font.id) >= 0;
        return '<button type="button" class="font-chip" data-act="toggle-card-font" data-id="' + esc(font.id) + '" aria-pressed="' + on + '">' + esc(font.name) + "</button>";
      }).join(""), v3: fontPrefs.random ? " checked" : "", v4: fontPool.length === 1 ? _th('<p class="sync-hint">现在只勾了一种，随机也只会用这种。</p>') : "" });

    var sharePanel = Api.isShare
      ? _th('<section class="panel"><div class="panel-head"><h2>家庭分享</h2></div><p class="sync-hint">你现在打开的是家人分享的链接。打卡、兑换和照片都会直接回到服务端，不会只留在这台手机上。</p></section>')
      : _th("<section class=\"panel\"><div class=\"panel-head\"><h2>家庭分享</h2><span class=\"sub\">给另一台手机用</span></div>" +
        "<p class=\"sync-hint\">生成一条带密码的分享链接，最多 5 台设备可用。密码已经放在链接里，对方打开点一下「进入」就登录了，记录同样回到服务端。</p>" +
        "{v1}" +
        "{v2}" +
        "{v3}" +
        "<div class=\"sheet-actions\"><button class=\"btn blue\" data-act=\"share-create\">{v4}</button></div>" +
        "</section>", { v1: ui.shareProblem ? '<p class="sync-hint warn">' + esc(ui.shareProblem) + "</p>" : "", v2: ui.lastShare
          ? _th("<div class=\"share-link\"><input readonly value=\"{v1}\" aria-label=\"分享链接\"><button class=\"btn sun small\" data-act=\"copy\" data-value=\"{v2}\">复制链接</button></div>" +
            "<div class=\"share-link\"><input readonly value=\"密码 {v3} · 已带在链接里\" aria-label=\"分享密码\"><button class=\"btn ghost small\" data-act=\"copy\" data-value=\"{v4}\">复制密码</button></div>" +
            "<p class=\"sync-hint\">发上面那一条链接就够了；万一对方手动输入，就是这 4 位密码。</p>", { v1: esc(ui.lastShare.url), v2: esc(ui.lastShare.url), v3: esc(ui.lastShare.password), v4: esc(ui.lastShare.password) })
          : "", v3: shareList().length
          ? shareList().map(function (s) {
              var link = s.inviteUrl || s.url;
              return _th("<div class=\"share-link\"><input readonly value=\"{v1}\" aria-label=\"分享链接\"><button class=\"btn ghost small\" data-act=\"copy\" data-value=\"{v2}\">复制</button></div>" +
                "<p class=\"sync-hint\">已用 {length}/{maxDevices} 台设备 · {v5}{v6}</p>", { v1: esc(link), v2: esc(link), length: s.devices.length, maxDevices: s.maxDevices, v5: s.status === "active" ? _t("有效") : s.status === "expired" ? _t("已过期") : _t("已撤销"), v6: s.inviteUrl ? "" : _t(" · 这条链接没存密码，要带密码请重新生成") });
            }).join("")
          : "", v4: ui.shares && ui.shares.length ? _t("再生成一个分享链接") : _t("生成家庭分享链接") });

    var about =
      _th("<section class=\"panel\"><div class=\"panel-head\"><h2>关于</h2></div>" +
        "<p class=\"sync-hint\">心愿挑战岛 · 给小朋友的挑战目标小游戏。每天 / 每周目标、拍照打卡、星星积分、惩罚任务（扣分）、心愿兑换。声音开关在右上角。" +
        "{v1}</p>" +
        "<p class=\"sync-hint\">小恐龙豆豆会陪着你，每完成一次挑战都会放烟花。</p></section>", { v1: Api.isShare ? _t("（家庭分享模式）") : "" });

    return '<div class="screen-inner">' + syncPanel + childPanel + goalPanel + penaltyPanel + fontPanel + giftPanel + sharePanel + about + "</div>";
  }

  /* ---------------- 渲染 ---------------- */

  function screenForRoute() {
    if (ui.route === "album") return screenAlbum();
    if (ui.route === "wish") return screenWish();
    if (ui.route === "more") return screenMore();
    return screenHome();
  }

  function render() {
    if (Store.needsOnboarding()) {
      topbar.hidden = true;
      navEl.hidden = true;
      banner.hidden = true;
      if (ui.adopt && ui.adopt.status === "choices") screenEl.innerHTML = screenAdopt();
      else if (ui.adopt && ui.adopt.status === "checking") screenEl.innerHTML = screenChecking();
      else screenEl.innerHTML = screenOnboarding();
      applyDynamicStyles(document);
      hydratePhotos();
      syncLayers();
      return;
    }
    renderTopbar();
    renderBanner();
    var keep = screenEl.scrollTop;
    screenEl.innerHTML = screenForRoute();
    screenEl.scrollTop = keep;
    if (ui.openSwipe) {
      var still = swipeRowOf(ui.openSwipe.kind, ui.openSwipe.id);
      if (still) still.classList.add("open");
      else ui.openSwipe = null;
    }
    renderNav();
    applyDynamicStyles(document);
    hydratePhotos();
    // 弹层开着时同步会刷新数据：日历和记录跟着重画，别停在旧数据上。
    var detail = detailGoal();
    if (detail) { paintGoalCalendar(detail); paintGoalRecords(detail); }
    syncLayers();
  }

  /** CSP 只允许同源样式表，动态色值 / 进度宽度一律走 CSSOM，不写行内 style 属性。 */
  function applyDynamicStyles(container) {
    var root = container || document;
    root.querySelectorAll("[data-tint]").forEach(function (el) {
      el.style.setProperty("--tint", el.getAttribute("data-tint"));
    });
    root.querySelectorAll("[data-bar]").forEach(function (el) {
      var value = Number(el.getAttribute("data-bar"));
      el.style.width = Math.max(0, Math.min(100, value)) + "%";
    });
  }

  function hydratePhotos(container) {
    var root = container || document;
    root.querySelectorAll("[data-photo]").forEach(function (img) {
      var id = img.getAttribute("data-photo");
      if (!id || img.dataset.photoLoaded === id) return;
      img.dataset.photoLoaded = id;
      Store.photoUrl(id).then(function (url) {
        if (url) img.src = url;
      });
    });
  }

  function go(route) {
    closeSwipes(null);
    if (!route) return;
    ui.route = route;
    screenEl.scrollTop = 0;
    render();
    syncLayers();
  }

  /* ---------------- 打卡 ---------------- */

  function clearPhoto() {
    ui.previewUrl = null;
    ui.file = null;
    ui.blob = null;
    ui.originalBlob = null;
    ui.card = null;
    var preview = document.getElementById("photoPreview");
    if (preview) preview.hidden = true;
    var pick = document.querySelector(".photo-pick");
    if (pick) pick.hidden = false;
    var editor = document.getElementById("cardEditor");
    if (editor) editor.hidden = true;
  }

  /* ---------------- 补交打卡（最近 15 天） ---------------- */

  /** 最近 15 天每天这个目标打了几次：用来判断哪天还能补交。 */
  function checkinDayCounts(goal) {
    var counts = {};
    Core.backfillDays(now()).forEach(function (day) {
      var progress = Core.progressOf(state(), goal, Core.momentForDay(day.key, now()));
      counts[day.key] = goal.scoring ? progress.records.length : progress.count;
    });
    return counts;
  }

  /** 今天已经打满时，前面 15 天里还有没有能补交的一天。 */
  function canBackfill(goal) {
    var counts = checkinDayCounts(goal);
    var today = Core.dayKey(now());
    return Object.keys(counts).some(function (key) { return key !== today && counts[key] < goal.target; });
  }

  function checkinDay() {
    return ui.checkinDay || Core.dayKey(now());
  }

  /** 这次打卡记下的时间点：今天就是现在，补交就用那一天的同一时刻。 */
  function checkinMoment() {
    return Core.momentForDay(checkinDay(), now());
  }

  /** 「今天 / 11月3日 / 这周 / 11月3日 那一周还差 N 次」：换日期时跟着变。 */
  function scoreRule(goal) {
    var rule = goal.scoring;
    if (!rule.timing) return _t("奖励 +{points}，倒扣分数可手动填写", { points: goal.points });
    return _t("{until} 及之前 +{points}，{from} 起扣 {deduction} 分，每晚 {minutes} 分钟多扣 {extra} 分", Object.assign({ points: goal.points, deduction: rule.deduction }, rule.timing));
  }

  function scoreLabel(points) {
    return points === 0 ? _t("不加不扣") : (points > 0 ? "+" : "−") + Math.abs(points) + " ⭐";
  }

  function scoreControls(goal) {
    return _th('{clock}<div class="seg" data-name="outcome">' +
      '<button type="button" data-act="seg" data-value="reward">奖励 +{points}</button>' +
      '<button type="button" data-act="seg" data-value="neutral">不加不扣</button>' +
      '<button type="button" data-act="seg" data-value="deduct">倒扣</button></div>' +
      '<input type="hidden" name="outcome" value="reward">{amount}<p class="sheet-sub" aria-live="polite" data-balance></p>', {
        clock: goal.scoring.timing ? clockField("actual", _t("实际时间"), Core.clockOf(now())) : "",
        points: goal.points,
        amount: numberField(_t("本次扣分"), "amount", goal.scoring.deduction, 1, 144000, 1)
      });
  }

  function selectedScore(form, goal) {
    var fields = form.elements;
    return fields.outcome.value === "reward" ? goal.points : fields.outcome.value === "neutral" ? 0 : -Number(fields.amount.value);
  }

  function paintScore(form, goal, calculate) {
    var fields = form.elements;
    if (!goal || !goal.scoring || !fields.outcome) return;
    if (calculate && fields.actual && fields.actual.value) {
      var suggested = Core.scoreAt(goal, fields.actual.value);
      fields.outcome.value = suggested > 0 ? "reward" : suggested < 0 ? "deduct" : "neutral";
      fields.amount.value = suggested < 0 ? -suggested : goal.scoring.deduction;
    }
    var outcome = fields.outcome.value;
    form.querySelectorAll(".seg button").forEach(function (button) {
      var on = button.dataset.value === outcome;
      button.classList.toggle("on", on);
      button.setAttribute("aria-pressed", String(on));
    });
    fields.amount.disabled = outcome !== "deduct";
    fields.amount.closest(".field").hidden = fields.amount.disabled;
    form.querySelector("[data-photo-fields]").hidden = outcome !== "reward";
    var balance = Core.balanceOf(state(), goal.childId);
    var score = selectedScore(form, goal);
    form.querySelector("[data-balance]").textContent = fields.amount.validity.valid
      ? _t("当前 {balance} ⭐ → 记分后 {after} ⭐", { balance, after: balance + score }) : "";
    form.querySelector('button[type="submit"]').textContent = outcome === "deduct" ? _t("确认扣分") : outcome === "reward" ? _t("确认奖励") : _t("确认不加不扣");
  }

  function checkinDaySummary(goal, day) {
    if (goal.scoring) return scoreRule(goal);
    var today = Core.dayKey(now());
    var progress = Core.progressOf(state(), goal, Core.momentForDay(day, now()));
    var samePeriod = progress.periodKey === Core.progressOf(state(), goal, now()).periodKey;
    var remaining = Math.max(0, goal.target - progress.count);
    // 每日目标按天说，每周目标按周说；补到上一周时要讲清楚是哪一周。
    var whenLabel = goal.period === "daily"
      ? (day === today ? _t("今天") : Core.dateText(day))
      : (samePeriod ? _t("这周") : _t("{v1} 那一周", { v1: Core.dateText(day) }));
    return _t("{whenLabel}还差 {remaining} 次" +
      "{v3}", { whenLabel, remaining, v3: goal.bonus > 0 ? _t("，打满 {target} 次再奖励 {bonus} ⭐", { target: goal.target, bonus: goal.bonus }) : "" });
  }

  /** 弹层里填的「这次奖励」：空 / 超出范围时退回目标里的默认值。 */
  function checkinPointsValue(goal) {
    var input = document.querySelector('form[data-form="checkin"] input[name="points"]');
    var value = input ? Math.round(Number(input.value)) : NaN;
    if (!Number.isFinite(value) || value < 1) return goal.points;
    return Math.min(100, value);
  }

  /** 改「这次奖励」时只换主按钮上的数字，弹层不重画（照片和留言不能丢）。 */
  function paintCheckinReward(goal) {
    if (goal.scoring) return paintScore(sheetRoot.querySelector("form"), goal, false);
    var value = checkinPointsValue(goal);
    var submit = document.querySelector('form[data-form="checkin"] button[type="submit"]');
    var backfill = checkinDay() !== Core.dayKey(now());
    if (submit) submit.textContent = (backfill ? _t("补交打卡 +") : _t("完成打卡 +")) + value + " ⭐";
    var hint = document.getElementById("rewardHint");
    if (hint) {
      hint.textContent = value === goal.points
        ? _t("目标默认 {points} ⭐，这次做得多 / 做得好可以调高，没做到位也可以调低。", { points: goal.points })
        : _t("这次记 {value} ⭐（目标默认 {points} ⭐），只影响这一次。", { value, points: goal.points });
    }
  }

  /** 弹层里的「打卡日期」：今天 + 展开后的前 15 天，已经打满的那天点不动。 */
  function paintCheckinDays(goal) {
    var box = document.getElementById("dayChips");
    if (!box) return;
    var day = checkinDay();
    var counts = checkinDayCounts(goal);
    var parts = [];
    Core.backfillDays(now()).forEach(function (item) {
      if (item.offset > 0 && !ui.dayPickerOpen) return;
      var full = counts[item.key] >= goal.target;
      parts.push('<button type="button" class="day-chip' + (full ? " is-full" : "") + '" data-act="checkin-day" data-day="' + esc(item.key) + '" aria-pressed="' + (item.key === day) + '"' + (full ? " disabled" : "") + ">" +
        esc(item.offset === 0 ? _t("今天") : item.offset === 1 ? _t("昨天") : item.short) + (full ? '<span class="tick">✓</span>' : "") + "</button>");
    });
    var open = ui.dayPickerOpen;
    if (!goal.scoring || !counts[Core.dayKey(now())]) parts.push('<button type="button" class="day-chip backfill" data-act="checkin-backfill" aria-pressed="' + (open ? "true" : "false") + '">' + (open ? _t("收起") : _t("补交前几天")) + "</button>");
    box.innerHTML = parts.join("");
  }

  /** 当前选的日期会影响提示语和主按钮文案：今天 = 完成打卡，之前那天 = 补交打卡。 */
  function paintCheckinDayState(goal) {
    var day = checkinDay();
    var backfill = day !== Core.dayKey(now());
    var hint = document.getElementById("dayHint");
    var sub = document.getElementById("checkinSub");
    if (sub) sub.textContent = checkinDaySummary(goal, day);
    if (hint) {
      hint.hidden = !backfill;
      hint.textContent = backfill
        ? _t("补交到 {v1}{v2}" +
          "：星星、连续天数、照片都记到那天，相册里会标「补交」。", { v1: Core.dayLabel(day, now()), v2: Core.dayLabel(day, now()) === Core.dateText(day) ? "" : "（" + Core.dateText(day) + "）" })
        : "";
    }
    paintCheckinReward(goal);
    paintCheckinDays(goal);
  }

  /** 点「补交前几天」：展开最近 15 天；收起时回到今天，免得不小心补到别的日子。 */
  function toggleDayPicker(goal) {
    ui.dayPickerOpen = !ui.dayPickerOpen;
    if (!ui.dayPickerOpen) ui.checkinDay = Core.dayKey(now());
    paintCheckinDayState(goal);
    announce(ui.dayPickerOpen ? _t("可以选最近 {BACKFILL_DAYS} 天里的任一天补交", { BACKFILL_DAYS: Core.BACKFILL_DAYS }) : _t("改回今天打卡"));
  }

  function pickCheckinDay(goal, key) {
    if (!goal || !key) return;
    var counts = checkinDayCounts(goal);
    if (counts[key] >= goal.target) { toast(_t("这一天已经打满啦，换一天吧")); return; }
    ui.checkinDay = key;
    if (key === Core.dayKey(now())) ui.dayPickerOpen = false;
    paintCheckinDayState(goal);
    announce(key === Core.dayKey(now()) ? _t("打卡日期：今天") : _t("补交日期：{v1}", { v1: Core.dayLabel(key, now()) }));
  }

  function openCheckin(goalId, day) {
    var goal = Core.findGoal(state(), goalId);
    if (!goal) return;
    var counts = checkinDayCounts(goal);
    var today = Core.dayKey(now());
    var openDays = Core.backfillDays(now()).filter(function (item) { return counts[item.key] < goal.target; });
    if (!openDays.length) {
      toast(_t("这个目标今天和最近 {BACKFILL_DAYS} 天都打满啦", { BACKFILL_DAYS: Core.BACKFILL_DAYS }));
      return;
    }
    var wanted = day && counts[day] < goal.target ? day : "";
    if (!wanted) wanted = counts[today] < goal.target ? today : openDays.filter(function (item) { return item.offset > 0; })[0].key;
    ui.checkinDay = wanted;
    ui.dayPickerOpen = wanted !== today;
    clearPhoto();
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<h2>{v1} {v2}</h2>" +
        "<p class=\"sheet-sub\" id=\"checkinSub\">{v3}</p>" +
        "<div class=\"day-row\"><span class=\"card-row-title\">打卡日期</span><div class=\"day-chips\" id=\"dayChips\"></div></div>" +
        "<p class=\"sheet-sub warn day-hint\" id=\"dayHint\" hidden></p>" +
        "<form data-form=\"checkin\" data-goal=\"{id}\">" +
        "{scoreControls}" +
        "<div class=\"reward-row\">" +
        "<span class=\"card-row-title\">这次奖励</span>" +
        "<div class=\"stepper reward-stepper\">" +
        "<button type=\"button\" data-act=\"step\" data-field=\"points\" data-delta=\"-1\" aria-label=\"少一颗星星\">−</button>" +
        "<span class=\"reward-value\">" +
        "<input type=\"number\" name=\"points\" value=\"{points}\" min=\"1\" max=\"100\" step=\"1\" inputmode=\"numeric\" aria-label=\"这次奖励多少颗星星\">" +
        "<span class=\"reward-unit\" aria-hidden=\"true\">⭐</span>" +
        "</span>" +
        "<button type=\"button\" data-act=\"step\" data-field=\"points\" data-delta=\"1\" aria-label=\"多一颗星星\">＋</button>" +
        "</div>" +
        "</div>" +
        "<p class=\"sheet-sub reward-hint\" id=\"rewardHint\"></p>" +
        "<div data-photo-fields>" +
        "<input type=\"file\" accept=\"image/*\" capture=\"environment\" id=\"photoInput\" hidden>" +
        "<button type=\"button\" class=\"photo-pick\" data-act=\"pick-photo\"><span class=\"big\">📷</span><span>{v6}</span></button>" +
        "<div class=\"photo-preview\" id=\"photoPreview\" hidden><img alt=\"打卡照片预览\"></div>" +
        "<label class=\"field\"><span class=\"label\">在相框底部写一句话（可不写）</span><input type=\"text\" name=\"note\" maxlength=\"40\" placeholder=\"例如：读了《夏洛的网》第 3 章\"></label>" +
        "<div class=\"card-editor\" id=\"cardEditor\" hidden>" +
        "<canvas id=\"cardCanvas\" class=\"card-canvas\" width=\"720\" height=\"960\" role=\"img\" aria-label=\"魔法纪念卡预览\"></canvas>" +
        "<div class=\"card-row\"><span class=\"card-row-title\">相框</span><div class=\"card-options\" id=\"frameOptions\"></div></div>" +
        "<div class=\"card-row\"><span class=\"card-row-title\">风格</span><div class=\"card-options\" id=\"styleOptions\"></div></div>" +
        "<div class=\"card-row\"><span class=\"card-row-title\">字体</span><div class=\"card-options wrap\" id=\"fontOptions\"></div></div>" +
        "<div class=\"card-tools\">" +
        "<button type=\"button\" class=\"card-tool\" data-act=\"reroll-card\">🎲 换一批</button>" +
        "<button type=\"button\" class=\"card-tool\" data-act=\"next-poem\">✍️ 换一句</button>" +
        "<button type=\"button\" class=\"card-tool\" data-act=\"clear-photo\">📷 重新选</button>" +
        "</div>" +
        "</div>" +
        "<p class=\"sheet-photo-note\">{v7}照片和底部的手写文字（留言、小诗、打卡时间）会一起印在相框上，传到服务端。</p></div>" +
        "<div class=\"sheet-actions pin\"><button class=\"btn primary\" type=\"submit\">{v8}{v9} ⭐</button></div>" +
        "</form>", { v1: esc(goal.emoji), v2: esc(goal.title), scoreControls: goal.scoring ? scoreControls(goal) : "", v3: esc(checkinDaySummary(goal, wanted)), id: goal.id, points: goal.points, v6: goal.photoRequired ? _t("拍照 / 从相册选（必须）") : _t("拍照 / 从相册选"), v7: goal.photoRequired ? _t("这个目标完成时要拍照记录。") : _t("可以不拍，但拍张照片能留下成长记录。"), v8: wanted === today ? _t("完成打卡 +") : _t("补交打卡 +"), v9: goal.points })
    );
    if (goal.scoring) {
      var form = sheetRoot.querySelector("form");
      form.querySelector(".reward-row").remove();
      form.querySelector("#rewardHint").remove();
      paintScore(form, goal, true);
    }
    paintCheckinDayState(goal);
    // 字形在打开弹层时就抽好，趁拍照片的几秒钟先把第一级字体预取到手机上。
    ui.cardFont = pickCardFont();
    prefetchCardFonts();
  }

  /**
   * 预取这次要用的手写字体：第一级（卡片文案 + 界面用字）无论如何都拉，
   * 留言里出现第一级没有的字时再补第二级（常用字）。失败不影响打卡。
   */
  function prefetchCardFont(note) {
    if (!ui.cardFont) return;
    Card.warm(ui.cardFont, note).catch(function () { /* 预取失败就走正常降级 */ });
  }

  /** 弱网 / 省流量模式下不主动下第二级（还有 MB 级），只在真的用到时才下。 */
  function networkCanPrefetch() {
    var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (!conn) return true;
    if (conn.saveData) return false;
    return conn.effectiveType !== "slow-2g" && conn.effectiveType !== "2g";
  }

  /**
   * 第一级字体在打开弹层时就下（几十到三百多 KB），第二级（常用字）在网速看起来还行时也顺手拉：
   * 一次下载会被 Service Worker 缓存，之后同一款字不用再下，拍完照就不用手写字形再跳一次。
   */
  function prefetchCardFonts() {
    if (!ui.cardFont) return;
    prefetchCardFont();
    if (!networkCanPrefetch()) return;
    setTimeout(function () {
      if (!ui.cardFont) return;
      Card.warmCommon(ui.cardFont).catch(function () { /* 预取失败不影响打卡 */ });
    }, 300);
  }

  /* ---------------- 魔法纪念卡 ---------------- */

  function cardTitle() {
    var goal = ui.card ? Core.findGoal(state(), ui.card.goalId) : null;
    return goal ? goal.emoji + " " + goal.title : "";
  }

  /** 设置里勾选的古代字体；还没改过时默认全选。 */
  function cardFontPool() {
    var all = Card.classicFonts().map(function (font) { return font.id; });
    var saved = Store.cardFontPrefs().pool;
    if (!saved) return all;
    var valid = all.filter(function (id) { return saved.indexOf(id) >= 0; });
    return valid.length ? valid : all;
  }

  /** 打卡时抽一种古代书法；关掉随机就固定用勾选里的第一种。 */
  function pickCardFont() {
    var pool = cardFontPool();
    if (!Store.cardFontPrefs().random) return pool[0];
    return pool[Math.floor(Math.random() * pool.length) % pool.length];
  }

  function toggleCardFont(id) {
    var all = Card.classicFonts().map(function (font) { return font.id; });
    if (all.indexOf(id) < 0) return;
    var pool = cardFontPool();
    if (pool.indexOf(id) >= 0) {
      if (pool.length <= 1) {
        toast(_t("至少留一种字体"));
        return;
      }
      pool = pool.filter(function (item) { return item !== id; });
    } else {
      pool = all.filter(function (item) { return pool.indexOf(item) >= 0 || item === id; });
    }
    Store.setCardFontPool(pool);
    Audio.tap();
    announce(_t("纪念卡字体勾选：{v1}", { v1: pool.map(function (item) { return Card.fontOf(item).name; }).join(_t("、")) }));
  }

  function toggleCardFontRandom() {
    var on = !Store.cardFontPrefs().random;
    Store.setCardFontRandom(on);
    Audio.tap();
    toast(on ? _t("打卡时会随机挑一种古代字体") : _t("打卡时固定用勾选里的第一种字体"));
  }

  function localPoem(card, variant) {
    return Poem.pick(Card.frameOf(card.frameId).theme, (card.seed || 0) + variant);
  }

  /** 卡片上的文字与样式：预览和导出用同一份，保证手机上看到的、上传的就是同一张。 */
  function cardOptions(card) {
    return {
      image: card.image,
      frameId: card.frameId,
      styleId: card.styleId,
      fontId: card.fontId,
      lines: card.lines,
      title: cardTitle(),
      note: card.note,
      stamp: card.stamp
    };
  }

  /** 读屏软件读到的卡片内容：包含相框底部的手写文字和打卡时间。 */
  function cardAriaLabel(card) {
    var goal = Core.findGoal(state(), card.goalId);
    var parts = [goal ? goal.emoji + " " + goal.title : _t("打卡")];
    if (card.note) parts.push(_t("留言：{note}", { note: card.note }));
    if (card.lines && card.lines.length) parts.push(_t("小诗：{v1}", { v1: card.lines.join(" ") }));
    if (card.stamp) parts.push(_t("打卡时间：{stamp}", { stamp: card.stamp }));
    parts.push(_t("{name}相框", { name: Card.frameOf(card.frameId).name }));
    parts.push(Card.fontOf(card.fontId).name);
    return parts.join(_t("，"));
  }

  async function openMagicCard(goal, blob) {
    var picks = Card.pickRandom();
    // 先写留言、再拍照时，留言不能丢：直接取当前输入框里的内容印到卡上。
    var noteField = document.querySelector('form[data-form="checkin"] input[name="note"]');
    var card = {
      goalId: goal.id,
      picks: picks,
      frameId: picks.frames[0],
      styleId: picks.styles[0],
      fontId: ui.cardFont || pickCardFont(),
      note: noteField ? String(noteField.value || "").trim().slice(0, 40) : "",
      stamp: Core.stampOf(checkinMoment()),
      lines: [],
      variant: 0,
      seed: Poem.hash(goal.title + "|" + checkinDay()) % 7,
      sequence: 0,
      image: null
    };
    card.lines = localPoem(card, 0);
    ui.card = card;
    var editor = document.getElementById("cardEditor");
    var preview = document.getElementById("photoPreview");
    var pick = document.querySelector(".photo-pick");
    if (preview) preview.hidden = true;
    if (pick) pick.hidden = true;
    if (editor) editor.hidden = false;
    try {
      card.image = await Card.loadImage(blob);
    } catch (_) {
      card.image = null;
      toast(_t("这张照片没读出来，卡片上先空着，可以点「重新选」换一张"), "warn");
    }
    paintCardOptions();
    paintCardPoem();
    drawCard();
    requestPoem(card, true);
  }

  function paintCardOptions() {
    var card = ui.card;
    if (!card) return;
    var frameBox = document.getElementById("frameOptions");
    if (frameBox) {
      frameBox.innerHTML = card.picks.frames.map(function (id) {
        var frame = Card.frameOf(id);
        return '<button type="button" class="card-option" data-act="pick-frame" data-id="' + esc(id) + '" aria-pressed="' + (id === card.frameId) + '">' +
          '<span class="emoji">' + esc(frame.emoji) + "</span>" + esc(frame.name) + "</button>";
      }).join("");
    }
    var styleBox = document.getElementById("styleOptions");
    if (styleBox) {
      styleBox.innerHTML = card.picks.styles.map(function (id) {
        return '<button type="button" class="card-option" data-act="pick-style" data-id="' + esc(id) + '" aria-pressed="' + (id === card.styleId) + '">' + esc(Card.styleOf(id).name) + "</button>";
      }).join("");
    }
    var fontBox = document.getElementById("fontOptions");
    if (fontBox) {
      fontBox.innerHTML = Card.fonts.map(function (font) {
        return '<button type="button" class="card-option" data-act="pick-font" data-id="' + esc(font.id) + '" aria-pressed="' + (font.id === card.fontId) + '">' + esc(font.name) + "</button>";
      }).join("");
    }
  }

  /** 小诗直接画在卡上；这里只把文字念给读屏软件，避免同一首诗在弹层里出现两遍。 */
  function paintCardPoem() {
    if (!ui.card) return;
    announce(ui.card.lines.join(" "));
  }

  /**
   * 先出预览、字体到位再换字形（card.js 里处理）。
   * 读屏的内容当场就写上去：字体还没下载完也不会只念一个空标题。
   */
  function drawCard() {
    var card = ui.card;
    var canvas = document.getElementById("cardCanvas");
    if (!card || !canvas) return;
    canvas.setAttribute("aria-label", cardAriaLabel(card));
    // 照片没读出来也要把卡片画出来（画框底 + 提示），不能留一块空白让人以为没预览。
    if (!card.image) {
      Card.render(canvas, cardOptions(card));
      return;
    }
    Card.preview(canvas, cardOptions(card)).catch(function () { /* 画不出来也不能挡住打卡 */ });
  }

  async function renderCardBlob() {
    var card = ui.card;
    if (!card || !card.image) return null;
    try {
      var out = await Card.exportBlob(cardOptions(card));
      return out.blob;
    } catch (_) {
      return null;
    }
  }

  function selectCardFrame(id) {
    var card = ui.card;
    if (!card || card.picks.frames.indexOf(id) < 0) return;
    card.frameId = id;
    card.variant = 0;
    card.lines = localPoem(card, 0);
    Audio.tap();
    paintCardOptions();
    paintCardPoem();
    drawCard();
    requestPoem(card, true);
  }

  function selectCardStyle(id) {
    var card = ui.card;
    if (!card || card.picks.styles.indexOf(id) < 0) return;
    card.styleId = id;
    Audio.tap();
    paintCardOptions();
    drawCard();
  }

  function selectCardFont(id) {
    var card = ui.card;
    if (!card || !Card.fontOf(id) || Card.fontOf(id).id !== id) return;
    card.fontId = id;
    Audio.tap();
    paintCardOptions();
    drawCard();
    announce(_t("相框字体换成{name}", { name: Card.fontOf(id).name }));
  }

  function rerollCard() {
    var card = ui.card;
    if (!card) return;
    var picks = Card.pickRandom();
    card.picks = picks;
    card.frameId = picks.frames[0];
    card.styleId = picks.styles[0];
    if (Store.cardFontPrefs().random) card.fontId = pickCardFont();
    card.variant = 0;
    card.lines = localPoem(card, 0);
    Audio.tap();
    paintCardOptions();
    paintCardPoem();
    drawCard();
    requestPoem(card, true);
    announce(_t("换了一批相框和风格"));
  }

  function nextPoem() {
    var card = ui.card;
    if (!card) return;
    card.variant += 1;
    card.lines = localPoem(card, card.variant);
    Audio.tap();
    paintCardPoem();
    drawCard();
    requestPoem(card, false);
  }

  /** 小诗先本机出，再异步问智能助手（DeepSeek）；慢一步回来也不打断已经选好的风格。 */
  async function requestPoem(card, replace) {
    if (!Api.poem) return;
    var goal = Core.findGoal(state(), card.goalId);
    if (!goal) return;
    var token = (card.sequence = (card.sequence || 0) + 1);
    try {
      var result = await Api.poem({
        wish: goal.title,
        theme: Card.frameOf(card.frameId).theme,
        style: Card.styleOf(card.styleId).name,
        dateLabel: Core.shortDate(checkinDay())
      });
      if (ui.card !== card || card.sequence !== token) return;
      var lines = Poem.parse(((result && result.lines) || []).join("\n"));
      if (!lines) return;
      card.lines = lines;
      paintCardPoem();
      drawCard();
    } catch (_) {
      // 断网或没配小诗服务：保留本机小诗，打卡照常进行。
      if (replace) card.sequence = token;
    }
  }

  async function submitCheckin(form) {
    if (ui.busy) return;
    var goal = Core.findGoal(state(), form.getAttribute("data-goal"));
    if (!goal) return;
    var moment = checkinMoment();
    var day = checkinDay();
    var noteInput = form.querySelector('[name="note"]');
    var note = noteInput ? noteInput.value.trim() : "";
    if (!!goal.scoring !== !!form.elements.outcome) {
      closeSheet();
      toast(_t("请按当前任务规则重新记分"));
      return;
    }
    var points = goal.scoring ? selectedScore(form, goal) : checkinPointsValue(goal);
    var actual = form.elements.actual && form.elements.actual.value;
    if (points <= 0) note = "";
    if (points > 0 && goal.photoRequired && !ui.blob) {
      toast(_t("要先拍一张照片才能打卡"));
      Audio.oops();
      FX.shake(form.querySelector(".photo-pick"));
      return;
    }
    ui.busy = true;
    var submit = form.querySelector('button[type="submit"]');
    if (submit) { submit.disabled = true; submit.textContent = _t("正在保存…"); }
    try {
      var photoId = null;
      if (points > 0 && ui.blob) {
        // 上传的是印好相框、手写留言和时间的纪念卡；原图只在卡片里当成画面。
        if (ui.card) {
          // 留言和打卡时间以提交这一刻为准，卡片预览、上传、相册里是同一张。
          ui.card.note = note;
          ui.card.stamp = Core.stampOf(moment);
          drawCard();
          var cardBlob = await renderCardBlob();
          if (cardBlob) ui.blob = cardBlob;
        }
        photoId = await Store.queuePhoto(ui.blob, me().id);
      }
      var result = Store.addCheckin(goal, photoId, note, moment, points, actual);
      if (!result.ok) {
        toast(result.message || _t("这次没记上，再试一次"), "warn");
        Audio.oops();
        return;
      }
      var progress = Core.progressOf(state(), goal, moment);
      closeSheet();
      if (points > 0) celebrateCheckin(goal, progress, day, points);
      else { render(); toast(_t("已记录") + " · " + scoreLabel(points)); }
    } catch (error) {
      toast(error.message || _t("打卡失败，再试一次"), "error");
      Audio.oops();
    } finally {
      ui.busy = false;
      if (goal.scoring && form.isConnected && submit) {
        submit.disabled = false;
        paintScore(form, goal, false);
      }
      clearPhoto();
    }
  }

  function celebrateCheckin(goal, progress, day, earned) {
    var completed = progress.done;
    var backfill = !!day && day !== Core.dayKey(now());
    Audio.success();
    if (completed) setTimeout(function () { Audio.fanfare(); }, 320);
    if (navigator.vibrate) {
      try { navigator.vibrate(completed ? [18, 40, 18, 40, 70] : [18, 30, 24]); } catch (_) { /* ignore */ }
    }
    var bonus = completed ? goal.bonus : 0;
    // 这次实拿的星星：弹层里调过就用调过的数值，再加快完成奖励。
    var gain = (Number.isFinite(earned) && earned >= 1 ? earned : goal.points) + bonus;
    // 补交时说的话要按那一天讲，不能张口就说「今天」。
    var when = backfill ? _t("那天") : goal.period === "daily" ? _t("今天") : _t("这周");
    var note;
    if (completed) {
      note = backfill ? _t("那天的这个目标补回完成啦！") : goal.period === "daily" ? _t("今天的这个目标完成啦，明天继续！") : _t("这周的目标完成啦，真棒！");
    } else {
      var left = progress.target - progress.count;
      note = left === 1 ? _t("再打卡 1 次就完成{when}的目标啦！", { when }) : _t("已经 {count}/{target} 次，还差 {left} 次。", { count: progress.count, target: progress.target, left });
    }
    if (backfill) note = _t("补记到 {v1}，{note}", { v1: Core.dayLabel(day, now()), note });
    celebrateRoot.innerHTML =
      _th("<div class=\"celebrate\" data-kind=\"checkin\" data-act=\"celebrate-backdrop\">" +
        "<div class=\"celebrate-stage\">" +
        "<div class=\"rays\"></div>" +
        "<div class=\"celebrate-mascot\">{v1}</div>" +
        "<h2>{v2}</h2>" +
        "<p class=\"celebrate-goal\">{v3} {v4}</p>" +
        "<div class=\"celebrate-points\">+{gain} <span class=\"unit\">⭐</span></div>" +
        "{v6}" +
        "<p class=\"celebrate-note\">{v7}</p>" +
        "<button class=\"btn sun\" data-act=\"celebrate-close\">太棒了</button>" +
        "</div></div>", { v1: Mascot.svg(completed ? "wow" : "happy"), v2: backfill ? _t("补交成功！") : completed ? _t("目标达成！") : _t("打卡成功！"), v3: esc(goal.emoji), v4: esc(goal.title), gain, v6: bonus > 0 ? _th("<div class=\"celebrate-bonus\">完成奖励 +{bonus} ⭐ 也拿到了！</div>", { bonus }) : "", v7: esc(note) });
    render();
    FX.confetti({ count: completed ? 120 : 70, origin: { x: window.innerWidth / 2, y: window.innerHeight * 0.34 } });
    if (completed) FX.rain({ count: 36 });
    requestAnimationFrame(function () {
      var fromEl = celebrateRoot.querySelector(".celebrate-points");
      var toEl = document.getElementById("pointsPill");
      var fromRect = FX.rectOf(fromEl);
      var toRect = FX.rectOf(toEl);
      if (fromRect && toRect) {
        FX.flyText("+" + gain + " ⭐", fromRect, Object.assign(toRect, { element: toEl }), {});
      }
    });
    announce(_t("{v1}，获得 {gain} 颗星星", { v1: backfill ? _t("补交成功") : _t("打卡成功"), gain }));
    applyDynamicStyles(celebrateRoot);
    hydratePhotos(celebrateRoot);
  }

  /* ---------------- 兑换 ---------------- */

  /** 兑换弹层里填的「这次花掉」：空 / 超出范围时退回礼物标价。 */
  function redeemCostValue(gift) {
    var input = document.querySelector('form[data-form="redeem"] input[name="cost"]');
    var value = input ? Math.round(Number(input.value)) : NaN;
    if (!Number.isFinite(value) || value < 1) return gift.cost;
    return Math.min(10_000, value);
  }

  /** 改「这次花掉」时只换主按钮、统计和提示，不重画弹层。 */
  function paintRedeemCost(gift) {
    var balance = Core.balanceOf(state(), me().id);
    var left = Core.stockLeft(state(), gift);
    var cost = redeemCostValue(gift);
    var soldOut = left !== null && left <= 0;
    var submit = document.querySelector('form[data-form="redeem"] button[type="submit"]');
    if (submit) {
      submit.textContent = _t("用 {cost} ⭐ 兑换", { cost });
      submit.disabled = soldOut || balance < cost;
    }
    var spend = document.getElementById("redeemSpend");
    if (spend) spend.textContent = "−" + cost;
    var after = document.getElementById("redeemAfter");
    if (after) after.textContent = String(balance - cost);
    var hint = document.getElementById("redeemCostHint");
    if (hint) {
      hint.textContent = cost === gift.cost
        ? _t("这次按 {cost} ⭐ 结算（原价 {v2} ⭐），每次都能按实际商量好的星星算。", { cost, v2: gift.cost })
        : _t("这次按 {cost} ⭐ 结算（原价 {v2} ⭐），只影响这一次。", { cost, v2: gift.cost });
    }
    var warn = document.getElementById("redeemWarn");
    if (warn) {
      var reason = soldOut ? _t("这个礼物已经被换光啦") : balance < cost ? _t("还差 {v1} 颗星星", { v1: cost - balance }) : "";
      warn.textContent = reason;
      warn.hidden = !reason;
    }
  }

  function openRedeem(giftId) {
    var gift = Core.findGift(state(), giftId);
    if (!gift) return;
    var child = me();
    var balance = Core.balanceOf(state(), child.id);
    var left = Core.stockLeft(state(), gift);
    var can = balance >= gift.cost && (left === null || left > 0);
    var reason = left !== null && left <= 0 ? _t("这个礼物已经被换光啦") : balance < gift.cost ? _t("还差 {v1} 颗星星", { v1: gift.cost - balance }) : "";
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<div class=\"redeem-hero\"><div class=\"big-emoji\">{v1}</div>" +
        "<h2>{v2}</h2>" +
        "<p class=\"sheet-sub\">用星星把它换回家{v3}</p>" +
        "<div class=\"stats-row spaced\">" +
        "<div class=\"stat\"><b>{balance}</b><span>现在有</span></div>" +
        "<div class=\"stat\"><b id=\"redeemSpend\">−{cost}</b><span>要花掉</span></div>" +
        "<div class=\"stat\"><b id=\"redeemAfter\">{v6}</b><span>兑换后</span></div>" +
        "</div>" +
        "<form data-form=\"redeem\" data-gift=\"{id}\">" +
        "<div class=\"reward-row\">" +
        "<span class=\"card-row-title\">这次花掉</span>" +
        "<div class=\"stepper reward-stepper\">" +
        "<button type=\"button\" data-act=\"step\" data-field=\"cost\" data-delta=\"-1\" aria-label=\"少花一颗星星\">−</button>" +
        "<span class=\"reward-value\">" +
        "<input type=\"number\" name=\"cost\" value=\"{v8}\" min=\"1\" max=\"10000\" step=\"1\" inputmode=\"numeric\" aria-label=\"这次花掉多少颗星星\">" +
        "<span class=\"reward-unit\" aria-hidden=\"true\">⭐</span>" +
        "</span>" +
        "<button type=\"button\" data-act=\"step\" data-field=\"cost\" data-delta=\"1\" aria-label=\"多花一颗星星\">＋</button>" +
        "</div>" +
        "</div>" +
        "<p class=\"sheet-sub reward-hint\" id=\"redeemCostHint\"></p>" +
        "<p class=\"sheet-sub warn\" id=\"redeemWarn\"{v9}>{v10}</p>" +
        "<div class=\"sheet-actions pin\"><button class=\"btn sun\" type=\"submit\"{v11}>用 {v12} ⭐ 兑换</button></div>" +
        "</form></div>", { v1: esc(gift.emoji), v2: esc(gift.name), v3: left !== null ? _t("，还剩 {left} 个", { left }) : "", balance, cost: gift.cost, v6: Math.max(0, balance - gift.cost), id: gift.id, v8: gift.cost, v9: reason ? "" : " hidden", v10: esc(reason), v11: can ? "" : " disabled", v12: gift.cost })
    );
    paintRedeemCost(gift);
  }

  function submitRedeem(form) {
    if (ui.busy) return;
    var gift = Core.findGift(state(), form.getAttribute("data-gift"));
    if (!gift) return;
    var cost = redeemCostValue(gift);
    ui.busy = true;
    var result = Store.addRedemption(gift, null, cost);
    ui.busy = false;
    if (!result.ok) {
      toast(result.message || _t("兑换失败，再试一次"), "warn");
      Audio.oops();
      return;
    }
    closeSheet();
    render();
    celebrateRedemption(gift, cost);  }

  function celebrateRedemption(gift, cost) {
    var paid = Number.isFinite(cost) && cost >= 1 ? cost : gift.cost;
    Audio.open();
    if (navigator.vibrate) {
      try { navigator.vibrate([20, 40, 20, 40, 80]); } catch (_) { /* ignore */ }
    }
    celebrateRoot.innerHTML =
      _th("<div class=\"celebrate\" data-kind=\"redeem\" data-act=\"celebrate-backdrop\">" +
        "<div class=\"celebrate-stage\">" +
        "<div class=\"rays\"></div>" +
        "<div class=\"gift-box\"><div class=\"gift-bow\"></div><div class=\"gift-lid\"></div><div class=\"gift-base\"></div></div>" +
        "<div class=\"gift-reveal\">{v1}</div>" +
        "<h2>兑换成功！</h2>" +
        "<p class=\"celebrate-goal\">{v2} {v3}</p>" +
        "<div class=\"celebrate-points negative\">−{paid} <span class=\"unit\">⭐</span></div>" +
        "<p class=\"celebrate-note\">{v5} 已经放进心愿收藏，记得找爸爸妈妈兑现哦！</p>" +
        "<button class=\"btn sun\" data-act=\"celebrate-close\">收下啦</button>" +
        "</div></div>", { v1: esc(gift.emoji), v2: esc(gift.emoji), v3: esc(gift.name), paid, v5: esc(gift.emoji) });
    syncLayers();
    setTimeout(function () {
      Audio.coin();
      FX.confetti({ count: 100, origin: { x: window.innerWidth / 2, y: window.innerHeight * 0.4 } });
    }, 620);
    announce(_t("兑换成功，获得{name}，花掉 {paid} 颗星星", { name: gift.name, paid }));
  }

  /* ---------------- 惩罚任务（扣分） ---------------- */

  /** 首页惩罚圆点：这一天扣了几次、每次是什么，能看照片，也能撤销。 */
  function openPenaltyDay(penaltyId, day) {
    var penalty = Core.findPenalty(state(), penaltyId);
    if (!penalty) return;
    var logs = penaltyLogsOn(penaltyId, day);
    if (!logs.length) { toast(_t("这天没有扣分记录")); return; }
    var points = 0;
    logs.forEach(function (log) { points += log.points; });
    ui.penaltyDay = { penaltyId: penaltyId, day: day };
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<div class=\"redeem-hero\"><div class=\"big-emoji\">{v1}</div>" +
        "<h2>{v2}</h2>" +
        "<p class=\"sheet-sub\">{v3} · 这天 {length} 次，扣了 {points} ⭐</p>" +
        "<div class=\"penalty-day-logs\">{v6}" +
        "</div>" +
        "<p class=\"sheet-photo-note\">点照片可以看大图；扣错了点「撤销」，这次扣掉的星星会还回来。</p>" +
        "<div class=\"sheet-actions pin\"><button class=\"btn ghost\" data-act=\"sheet-close\">关闭</button></div>" +
        "</div>", { v1: esc(penalty.emoji), v2: esc(Core.dayLabel(day, now())), v3: esc(penalty.title), length: logs.length, points, v6: logs.map(function (log) {
        return _th("<div class=\"redeemed\">" +
          "{v1}" +
          "<span class=\"name\">{v2}<span class=\"record-note\">{v3}{v4}</span></span>" +
          "<span class=\"when\"><span class=\"cost\">−{points} ⭐</span></span>" +
          "<button class=\"btn ghost small\" data-act=\"undo-penalty-log\" data-id=\"{id}\">撤销</button></div>", { v1: log.photoId
            ? _th("<button class=\"redeemed-thumb\" data-act=\"view-photo\" data-id=\"{id}\" aria-label=\"看扣分照片\"><img data-photo=\"{photoId}\" alt=\"扣分照片\"></button>", { id: log.id, photoId: log.photoId })
            : '<span class="emoji">' + esc(log.emoji) + "</span>", v2: esc(log.title), v3: esc(Core.clockOf(log.at)), v4: log.note ? " · " + esc(log.note) : "", points: log.points, id: log.id });
      }).join("") })
    );
    hydratePhotos(sheetRoot);
  }

  function openPenalty(penaltyId) {
    var penalty = Core.findPenalty(state(), penaltyId);
    if (!penalty) return;
    var child = me();
    var balance = Core.balanceOf(state(), child.id);
    var after = balance - penalty.points;
    var needPhoto = penalty.photoRequired !== false;
    clearPhoto();
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<div class=\"redeem-hero\"><div class=\"big-emoji\">{v1}</div>" +
        "<h2>{v2}</h2>" +
        "<p class=\"sheet-sub\">记一次就扣 <b>{points} ⭐</b>{v4}</p>" +
        "<div class=\"stats-row spaced\">" +
        "<div class=\"stat\"><b>{balance}</b><span>现在有</span></div>" +
        "<div class=\"stat\"><b>−{v6}</b><span>要扣掉</span></div>" +
        "<div class=\"stat\"><b>{after}</b><span>扣完剩下</span></div>" +
        "</div>" +
        "<form data-form=\"penalty\" data-penalty=\"{id}\">" +
        "<input type=\"file\" accept=\"image/*\" capture=\"environment\" id=\"photoInput\" hidden>" +
        "<button type=\"button\" class=\"photo-pick\" data-act=\"pick-photo\"><span class=\"big\">📷</span><span>{v9}</span></button>" +
        "<div class=\"photo-preview\" id=\"photoPreview\" hidden><img alt=\"扣分照片预览\"></div>" +
        "<p class=\"sheet-photo-note\">照片会跟着这次扣分记录一起保存，相册里会单独列在「扣分记录」里；扣错了在首页点那天的圆点就能撤销。</p>" +
        "<label class=\"field\"><span class=\"label\">发生了什么（可不写）</span><input type=\"text\" name=\"note\" maxlength=\"40\" placeholder=\"例如：玩具撒了一地没收拾\"></label>" +
        "<div class=\"sheet-actions pin\">" +
        "<button class=\"btn ghost\" type=\"button\" data-act=\"sheet-close\">先不扣</button>" +
        "<button class=\"btn danger\" type=\"submit\">确认扣 {v10} ⭐</button></div>" +
        "</form></div>", { v1: esc(penalty.emoji), v2: esc(penalty.title), points: penalty.points, v4: after < 0 ? _t("，星星会变成 {after} 颗（先欠着，打卡再补回来）", { after }) : "", balance, v6: penalty.points, after, id: penalty.id, v9: needPhoto ? _t("拍一张照片（必须）") : _t("拍一张照片（可以不拍）"), v10: penalty.points })
    );
  }

  async function submitPenalty(form) {
    if (ui.busy) return;
    var penalty = Core.findPenalty(state(), form.getAttribute("data-penalty"));
    if (!penalty) return;
    var noteInput = form.querySelector('[name="note"]');
    var note = noteInput ? noteInput.value.trim() : "";
    if (penalty.photoRequired !== false && !ui.blob) {
      toast(_t("要先拍一张现场照片才能记这次扣分"));
      Audio.oops();
      FX.shake(form.querySelector(".photo-pick"));
      return;
    }
    ui.busy = true;
    try {
      var photoId = null;
      if (ui.blob) photoId = await Store.queuePhoto(ui.blob, me().id);
      var result = Store.addPenaltyLog(penalty, note, photoId);
      if (!result.ok) {
        toast(result.message || _t("这次没记上，再试一次"), "warn");
        Audio.oops();
        return;
      }
      closeSheet();
      render();
      celebratePenalty(penalty);
    } catch (error) {
      toast(error.message || _t("这次没记上，再试一次"), "error");
      Audio.oops();
    } finally {
      ui.busy = false;
      clearPhoto();
    }
  }

  function celebratePenalty(penalty) {
    // 扣分不是庆祝：先把刚才打卡没落地的彩带收掉，再单独显示这一笔。
    FX.clear();
    Audio.oops();
    if (navigator.vibrate) {
      try { navigator.vibrate([20, 40, 20]); } catch (_) { /* ignore */ }
    }
    var balance = Core.balanceOf(state(), me().id);
    var note = balance < 0
      ? _t("星星变成负数了，先把欠的 {v1} 颗星星补回来吧。", { v1: Math.abs(balance) })
      : _t("没关系，明天注意就好，星星还能再攒回来。");
    celebrateRoot.innerHTML =
      _th("<div class=\"celebrate\" data-kind=\"penalty\" data-act=\"celebrate-backdrop\">" +
        "<div class=\"celebrate-stage penalty-stage\">" +
        "<div class=\"penalty-rings\"></div>" +
        "<div class=\"celebrate-mascot\">{v1}</div>" +
        "<h2>扣掉 {points} 颗星星</h2>" +
        "<p class=\"celebrate-goal\">{v3} {v4}</p>" +
        "<div class=\"celebrate-points negative\">−{v5} <span class=\"unit\">⭐</span></div>" +
        "<p class=\"celebrate-note\">{v6}</p>" +
        "<button class=\"btn ghost\" data-act=\"celebrate-close\">知道了</button>" +
        "</div></div>", { v1: Mascot.svg("sleepy"), points: penalty.points, v3: esc(penalty.emoji), v4: esc(penalty.title), v5: penalty.points, v6: esc(note) });
    syncLayers();
    requestAnimationFrame(function () {
      var fromEl = celebrateRoot.querySelector(".celebrate-points");
      var toEl = document.getElementById("pointsPill");
      var fromRect = FX.rectOf(fromEl);
      var toRect = FX.rectOf(toEl);
      if (fromRect && toRect) {
        FX.flyText("−" + penalty.points + " ⭐", fromRect, Object.assign(toRect, { element: toEl }), { className: "negative" });
      }
    });
    announce(_t("扣掉 {points} 颗星星，现在还有 {balance} 颗", { points: penalty.points, balance }));
  }

  function undoPenaltyLog(id) {
    var log = null;
    (state().penaltyLogs || []).forEach(function (item) { if (item.id === id) log = item; });
    if (!log) return;
    var context = ui.penaltyDay;
    var result = Store.dispatch(Store.makeOp("penaltyLog.remove", { penaltyLogId: id }));
    if (!result.ok) { toast(result.message || _t("撤销失败"), "warn"); return; }
    Audio.tap();
    toast(_t("已撤销这次扣分，星星还回来了"));
    render();
    // 「那天的扣分」开着时原地刷新；这天已经撤空了就关掉，不留一个空弹层。
    if (context) {
      if (penaltyLogsOn(context.penaltyId, context.day).length) openPenaltyDay(context.penaltyId, context.day);
      else closeSheet();
    }
  }

  /* ---------------- 目标记录 ---------------- */

  function openGoalDetail(goalId) {
    var goal = Core.findGoal(state(), goalId);
    if (!goal) return;
    var progress = Core.progressOf(state(), goal, now());
    var full = progress.done || (goal.scoring && progress.records.length > 0);
    ui.goalCalendar = { goalId: goal.id, month: Core.monthKeyOf(now()), day: null };
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<h2>{v1} {v2}</h2>" +
        "<p class=\"sheet-sub\">{v3} · 本{v4} {count}/{target} 次 · 默认 +{points} ⭐/次（打卡时可改）{v8}</p>" +
        "<section class=\"goal-cal\" id=\"goalCalendar\" data-detail-goal=\"{id}\"></section>" +
        "<section class=\"goal-records\" id=\"goalRecords\"></section>" +
        "<div class=\"sheet-actions pin\"><button class=\"btn ghost\" data-act=\"edit-goal\" data-goal=\"{v10}\">编辑目标</button>" +
        "<button class=\"btn primary\" data-act=\"check\" data-goal=\"{v11}\"{v12}>{v13}</button></div>", { v1: esc(goal.emoji), v2: esc(goal.title), v3: goal.period === "daily" ? _t("每天") : _t("每周"), v4: goal.period === "daily" ? _t("日", { _ctx: "period" }) : _t("周", { _ctx: "period" }), count: progress.count, target: goal.target, points: goal.points, v8: goal.bonus ? _t(" · 完成奖励 {bonus} ⭐", { bonus: goal.bonus }) : "", id: goal.id, v10: goal.id, v11: goal.id, v12: full && !canBackfill(goal) ? " disabled" : "", v13: full ? (canBackfill(goal) ? _t("补交") : _t("已记录")) : _t("去打卡") })
    );
    if (goal.scoring) sheetRoot.querySelector(".sheet-sub").textContent = scoreRule(goal);
    paintGoalCalendar(goal);
    paintGoalRecords(goal);
  }

  /** 弹层里正在看的目标（日历 / 记录两个区块共享）。 */
  function detailGoal() {
    var host = sheetRoot.querySelector("[data-detail-goal]");
    var id = host ? host.getAttribute("data-detail-goal") : "";
    return id ? Core.findGoal(state(), id) : null;
  }

  /** 日历看的是哪个月、点了哪一天：每个目标一份，关掉弹层重置到本月。 */
  function goalCalendarState(goal) {
    if (!ui.goalCalendar || ui.goalCalendar.goalId !== goal.id) {
      ui.goalCalendar = { goalId: goal.id, month: Core.monthKeyOf(now()), day: null };
    }
    return ui.goalCalendar;
  }

  /** 目标详情里的打卡日历：一个月的完成情况，点一天看那天的记录。 */
  function paintGoalCalendar(goal) {
    var host = sheetRoot.querySelector("#goalCalendar");
    if (!host) return;
    var cal = goalCalendarState(goal);
    var data = Core.goalCalendar(state(), goal, cal.month, now());
    cal.month = data.key;
    var head =
      _th("<div class=\"cal-head\">" +
        "<button type=\"button\" class=\"cal-nav\" data-act=\"cal-month\" data-delta=\"-1\" aria-label=\"上个月\"{v1}>‹</button>" +
        "<b class=\"cal-title\">{v2}</b>" +
        "<button type=\"button\" class=\"cal-nav\" data-act=\"cal-month\" data-delta=\"1\" aria-label=\"下个月\"{v3}>›</button>" +
        "</div>" +
        "<div class=\"cal-sum\"><span>{v4}{v5}{done} {unit} · 已过 {of} {v9} · 打卡 {checkins} 次</span>" +
        "{v11}" +
        "</div>" +
        "<div class=\"cal-week\">{v12}</div>", { v1: data.canPrev ? "" : " disabled", v2: esc(data.label), v3: data.canNext ? "" : " disabled", v4: esc(data.short), v5: data.weekly ? _t("完成 ") : _t("打满 "), done: data.done, unit: data.unit, of: data.of, v9: data.unit, checkins: data.checkins, v11: data.isCurrent ? "" : _th('<button type="button" class="cal-today" data-act="cal-month" data-delta="0">回到本月</button>'), v12: [_t("一"), _t("二"), _t("三"), _t("四"), _t("五"), _t("六"), _t("日")].map(function (w) { return "<span>" + w + "</span>"; }).join("") });
    var grid = data.weeks.map(function (week) {
      var cells = week.days.map(function (item) {
        var mark = "";
        if (item.inMonth) {
          if (!item.count && item.score != null) mark = item.score < 0 ? "−" : "0";
          else if (data.weekly) mark = item.count ? _t("{count}次", { count: item.count }) : "";
          else mark = item.full ? "✓" : item.count ? item.count + "/" + data.target : "";
        }
        var cls = ["cal-day"];
        if (!item.inMonth) cls.push("is-out");
        if (item.future) cls.push("is-future");
        if (item.isToday) cls.push("is-today");
        if (item.full) cls.push("is-full");
        else if (item.count && item.inMonth) cls.push(data.weekly ? "is-mark" : "is-part");
        if (cal.day === item.key) cls.push("is-picked");
        var spoken = Core.dayLabel(item.key, now()) + "，" + (item.count ? _t("打卡 {count} 次", { count: item.count }) : item.score != null ? scoreLabel(item.score) : _t("没有打卡")) + (item.full ? _t("，已打满") : "");
        return '<button type="button" class="' + cls.join(" ") + '" data-act="cal-day" data-day="' + item.key + '" aria-pressed="' + (cal.day === item.key) + '" aria-label="' + esc(spoken) + '"' + (item.future || !item.inMonth ? " disabled" : "") + ">" +
          '<span class="d">' + item.day + '</span><span class="m">' + mark + "</span></button>";
      }).join("");
      return '<div class="cal-row' + (week.done ? " is-done" : "") + '">' + cells + "</div>";
    }).join("");
    var legend = goal.scoring ? _t("✓ 奖励 · 0 不加不扣 · − 倒扣") : data.weekly
      ? _t("整行浅绿 = 这周打满 · 数字是那天几次")
      : _t("✓ 打满{v1}{v2}", { v1: data.target > 1 ? _t("（每天 {target} 次）", { target: data.target }) : "", v2: data.target > 1 ? _t(" · 1/{target} = 打了一部分", { target: data.target }) : "" });
    host.innerHTML = _th("{head}<div class=\"cal-grid{v2}\">{grid}</div>" +
      "<p class=\"cal-legend\">{v4} · 点一天看那天的记录</p>", { head, v2: data.weekly ? " is-weekly" : "", grid, v4: esc(legend) });
  }

  /** 目标详情下半部分：默认是本周期的记录，点了某一天就是那天的记录。 */
  function paintGoalRecords(goal) {
    var host = sheetRoot.querySelector("#goalRecords");
    if (!host) return;
    var cal = goalCalendarState(goal);
    var day = cal.day;
    var rows;
    var title;
    var sub;
    var actions = "";
    if (day) {
      rows = state().checkins.filter(function (c) { return c.goalId === goal.id && c.dayKey === day; });
      rows.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
      var dayProgress = Core.progressOf(state(), goal, Core.momentForDay(day, now()));
      title = Core.dayLabel(day, now());
      sub = goal.period === "weekly"
        ? _t("那天打卡 {length} 次 · 这周一共 {count}/{target} 次", { length: rows.length, count: dayProgress.count, target: goal.target })
        : _t("那天打卡 {length} 次", { length: dayProgress.count });
      var full = goal.scoring ? rows.length > 0 : dayProgress.count >= goal.target;
      if (!full && Core.isBackfillDay(day, now())) {
        actions += _th("<button class=\"btn sun small\" data-act=\"check\" data-goal=\"{id}\" data-day=\"{day}\">补交这天</button>", { id: goal.id, day });
      }
      actions += _th("<button class=\"btn ghost small\" data-act=\"cal-clear\">回到本{v1}</button>", { v1: goal.period === "daily" ? _t("日", { _ctx: "period" }) : _t("周", { _ctx: "period" }) });
    } else {
      var progress = Core.progressOf(state(), goal, now());
      rows = progress.records.slice().sort(function (a, b) { return a.at < b.at ? 1 : -1; });
      title = _t("本{v1}记录", { v1: goal.period === "daily" ? _t("日", { _ctx: "period" }) : _t("周", { _ctx: "period" }) });
      sub = _t("{count}/{target} 次", { count: progress.count, target: goal.target });
    }
    var head = '<div class="cal-rec-head"><b>' + esc(title) + "</b>" +
      '<span class="cal-rec-sub">' + esc(sub) + "</span>" +
      '<span class="cal-rec-actions">' + actions + "</span></div>";
    var body = rows.length
      ? rows.map(function (r) { return recordRow(r, !!day); }).join("")
      : '<div class="empty">' + (day ? _t("这天没有打卡记录。") : _t("本{v1}还没有打卡记录。", { v1: goal.period === "daily" ? _t("日", { _ctx: "period" }) : _t("周", { _ctx: "period" }) })) + "</div>";
    host.innerHTML = head + body;
  }

  /** 一条打卡记录：点了一天就看时刻（那天可能打了好几回），默认看日期。 */
  function recordRow(r, showClock) {
    return _th("<div class=\"redeemed\"><span class=\"emoji\">{v1}</span>" +
      "<span class=\"name\">{v2}" +
      "{v3}" +
      "<span class=\"record-note\">{v4}</span></span>" +
      "{v5}" +
      "<button class=\"btn danger small\" data-act=\"delete-checkin\" data-id=\"{id}\">撤销</button></div>", { v1: r.points <= 0 ? "📝" : r.photoId ? "📷" : "✅", v2: esc(showClock ? Core.clockOf(r.at) : Core.friendlyDate(r.at)), v3: r.backfill ? _th('<span class="backfill-tag">补交</span>') : "", v4: r.scored ? [esc(r.actual || ""), scoreLabel(r.points), esc(r.note || "")].filter(Boolean).join(" · ") : r.note ? esc(r.note) : _t("打卡 +{points} ⭐{v2}", { points: r.points, v2: r.bonus ? _t("，完成奖励 +{bonus}", { bonus: r.bonus }) : "" }), v5: r.photoId ? _th("<button class=\"btn ghost small\" data-act=\"view-photo\" data-id=\"{id}\">看照片</button>", { id: r.id }) : "", id: r.id });
  }

  function shiftGoalMonth(delta) {
    var goal = detailGoal();
    if (!goal) return;
    var cal = goalCalendarState(goal);
    var data = Core.goalCalendar(state(), goal, cal.month, now());
    if (delta === 0) cal.month = Core.monthKeyOf(now());
    else if (delta < 0 && data.canPrev) cal.month = Core.monthShift(cal.month, -1);
    else if (delta > 0 && data.canNext) cal.month = Core.monthShift(cal.month, 1);
    else return;
    cal.day = null;
    paintGoalCalendar(goal);
    paintGoalRecords(goal);
    Audio.tap();
    announce(_t("看 {v1} 的打卡日历", { v1: Core.monthLabel(cal.month) }));
  }

  function pickGoalDay(key) {
    var goal = detailGoal();
    if (!goal || !key) return;
    var cal = goalCalendarState(goal);
    cal.day = cal.day === key ? null : key;
    paintGoalCalendar(goal);
    paintGoalRecords(goal);
    Audio.tap();
    if (!cal.day) return;
    var host = sheetRoot.querySelector("#goalRecords");
    if (!host || !host.scrollIntoView) return;
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    host.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    announce(_t("{v1} 的记录", { v1: Core.dayLabel(cal.day, now()) }));
  }

  function clearGoalDay() {
    var goal = detailGoal();
    if (!goal) return;
    goalCalendarState(goal).day = null;
    paintGoalCalendar(goal);
    paintGoalRecords(goal);
    Audio.tap();
  }

  function deleteCheckin(id) {
    if (!window.confirm(_t("撤销这次记录并恢复对应的星星？"))) return;
    var checkin = null;
    state().checkins.forEach(function (c) { if (c.id === id) checkin = c; });
    if (!checkin) return;
    var result = Store.dispatch(Store.makeOp("checkin.remove", { checkinId: id }));
    if (!result.ok) { toast(result.message || _t("撤销失败"), "warn"); return; }
    closeSheet();
    toast(_t("已撤销这次打卡"));
    render();
  }

  /* ---------------- 弹层 ---------------- */

  function openSheet(html) {
    sheetRoot.innerHTML = '<div class="sheet-backdrop" data-act="sheet-close"><div class="sheet" role="dialog" aria-modal="true">' + html + "</div></div>";
    var first = sheetRoot.querySelector("input:not([type=hidden]):not([type=file])");
    // 打卡弹层的第一个动作是拍照：自动聚焦留言会让键盘挡住相机按钮，所以不抢焦点。
    var photoFirst = !!sheetRoot.querySelector(".photo-pick");
    applyDynamicStyles(sheetRoot);
    // 键盘已经打开时再开弹层：立刻按当前可视区缩高，而不是等下一次 resize。
    syncVisualViewport();
    if (first && !photoFirst) setTimeout(function () { first.focus({ preventScroll: true }); }, 120);
    syncLayers();
  }

  function closeSheet() {
    sheetRoot.innerHTML = "";
    ui.goalCalendar = null;
    ui.penaltyDay = null;
    clearPhoto();
    syncLayers();
  }

  function adoptExistingChild(childId) {
    var pending = null;
    (ui.adopt && ui.adopt.children || []).forEach(function (c) { if (c.id === childId) pending = c; });
    var result = Store.adopt(childId);
    if (!result.ok) { toast(result.message || _t("接不上，再试一次"), "warn"); return; }
    ui.adopt = null;
    Audio.success();
    toast(pending ? _t("接上「{name}」的记录了", { name: pending.name }) : _t("接上原来的记录了"));
    render();
  }

  /* ---------------- 左滑删除 ---------------- */

  var SWIPE_WIDTH = 92;
  var swipe = { row: null, content: null, kind: null, id: null, startX: 0, startY: 0, base: 0, dx: 0, axis: null };
  var swipeJustEnded = { at: 0, row: null };

  /** 目标 / 礼物的一行：右滑归位，左滑露出「删除」，点删除再确认一次。 */
  function swipeRow(kind, id, inner) {
    return _th("<div class=\"swipe\" data-swipe=\"{kind}\" data-id=\"{v2}\">" +
      "<button class=\"swipe-delete\" type=\"button\" data-act=\"ask-delete-{v3}\" data-{v4}=\"{v5}\">删除</button>" +
      "<div class=\"row\">{inner}</div></div>", { kind, v2: esc(id), v3: kind, v4: kind, v5: esc(id), inner });
  }

  function swipeRowOf(kind, id) {
    return screenEl.querySelector('.swipe[data-swipe="' + kind + '"][data-id="' + id + '"]');
  }

  function closeSwipes(except) {
    if (!except) ui.openSwipe = null;
    var rows = screenEl.querySelectorAll(".swipe.open");
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i] === except) continue;
      rows[i].classList.remove("open");
      rows[i].style.removeProperty("--reveal");
    }
  }

  function swipeStart(event) {
    var row = event.target.closest ? event.target.closest(".swipe") : null;
    if (!row) { closeSwipes(null); return; }
    if (event.target.closest(".swipe-delete")) return;
    swipe.row = row;
    swipe.kind = row.getAttribute("data-swipe");
    swipe.id = row.getAttribute("data-id");
    swipe.startX = event.clientX;
    swipe.startY = event.clientY;
    swipe.base = row.classList.contains("open") ? SWIPE_WIDTH : 0;
    swipe.dx = 0;
    swipe.axis = null;
  }

  /** 行的内容不动，红色删除条按滑动距离从右边盖进来。 */
  function setReveal(row, px) {
    row.style.setProperty("--reveal", Math.round(px) + "px");
  }

  function swipeMove(event) {
    if (!swipe.row) return;
    // 数据同步会把列表重画一遍，旧节点已经脱离文档：按 kind/id 找回新节点继续拖。
    if (!swipe.row.isConnected) {
      var fresh = swipeRowOf(swipe.kind, swipe.id);
      if (!fresh) { swipe.row = null; return; }
      swipe.row = fresh;
    }
    var dx = event.clientX - swipe.startX;
    var dy = event.clientY - swipe.startY;
    if (!swipe.axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      // 竖着划是滚动页面，不是左滑：直接放弃这一行。
      swipe.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (swipe.axis === "y") { swipe.row = null; return; }
      swipe.row.classList.add("dragging");
      closeSwipes(swipe.row);
    }
    swipe.dx = dx;
    var reveal = Math.max(0, Math.min(SWIPE_WIDTH, swipe.base - dx));
    setReveal(swipe.row, reveal);
  }

  function swipeEnd() {
    if (!swipe.row) return;
    var row = swipe.row.isConnected ? swipe.row : swipeRowOf(swipe.kind, swipe.id);
    if (!row) {
      swipe.row = null;
      swipe.axis = null;
      return;
    }
    var reveal = Math.max(0, Math.min(SWIPE_WIDTH, swipe.base - swipe.dx));
    row.classList.remove("dragging");
    row.style.removeProperty("--reveal");
    var open = reveal > SWIPE_WIDTH / 2;
    row.classList.toggle("open", open);
    ui.openSwipe = open ? { kind: swipe.kind, id: swipe.id } : null;
    // 滑动结束浏览器还会补一个 click，落在刚露出来的删除条上会误删：短暂吞掉。
    if (Math.abs(swipe.dx) > 8) swipeJustEnded = { at: Date.now(), row: row };
    swipe.row = null;
    swipe.axis = null;
    swipe.dx = 0;
  }

  /** 删除前再确认一次：打过的卡、照片和记录都不删。 */
  function askDelete(kind, id) {
    var isGoal = kind === "goal";
    var isPenalty = kind === "penalty";
    var item = isGoal ? Core.findGoal(state(), id) : isPenalty ? Core.findPenalty(state(), id) : Core.findGift(state(), id);
    if (!item) return;
    closeSwipes(null);
    var what = isGoal ? _t("这个目标？") : isPenalty ? _t("这个惩罚任务？") : _t("这个礼物？");
    var desc = isGoal
      ? _t("：已经打过的卡、照片和星星都会保留，只是不再出现在挑战里。")
      : isPenalty
        ? _t("：已经扣掉的星星不会退回，只是不再出现在「要小心的事」里。")
        : _t("：兑换记录会保留，心愿池里不再显示它。");
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<h2>{v1} 删除{what}</h2>" +
        "<p class=\"sheet-sub\">{v3}{desc}</p>" +
        "<div class=\"sheet-actions pin\">" +
        "<button class=\"btn ghost\" type=\"button\" data-act=\"cancel-delete\">取消</button>" +
        "<button class=\"btn danger\" type=\"button\" data-act=\"confirm-delete\" data-kind=\"{kind}\" data-id=\"{v6}\">删除</button>" +
        "</div>", { v1: esc(item.emoji || ""), what, v3: esc(isGoal || isPenalty ? item.title : item.name), desc, kind, v6: esc(id) })
    );
  }

  function confirmDelete(kind, id) {
    var op = kind === "goal"
      ? Store.makeOp("goal.remove", { goalId: id })
      : kind === "penalty"
        ? Store.makeOp("penalty.remove", { penaltyId: id })
        : Store.makeOp("gift.remove", { giftId: id });
    var result = Store.dispatch(op);
    closeSheet();
    if (!result.ok) {
      toast(result.message || _t("删除失败，再试一次"), "warn");
      Audio.oops();
      return;
    }
    Audio.tap();
    toast(kind === "goal" ? _t("目标已删除，记录都留着") : kind === "penalty" ? _t("惩罚任务已收起，记录都留着") : _t("礼物已删除"));
    render();
  }

  /* ---------------- 键盘 / 可视区 ---------------- */

  var lastKbInset = 0;
  var predictTimer = 0;

  function measureKbInset() {
    var vv = window.visualViewport;
    if (!vv) return 0;
    return Math.max(0, window.innerHeight - vv.height - (vv.offsetTop || 0));
  }

  /**
   * 软键盘弹出时 visualViewport 变小，但布局视口不一定重排（Android WebView、iOS 都可能如此）。
   * 这里把「真实可见高度」和「被顶上去的距离」写进 CSS 变量：弹层按 --sheet-max 缩高并整体抬起，
   * 主按钮靠 sticky 贴在弹层底部，所以保存 / 打卡 / 兑换按钮任何时候都不会被键盘盖住。
   * inset 传进来时按预判值算（聚焦那一刻键盘还没量到，先照上次的高度收，避免先被盖一下再跳）。
   */
  function applyViewport(inset) {
    var root = document.documentElement;
    var vv = window.visualViewport;
    var real = measureKbInset();
    if (real > 120) lastKbInset = real;
    var effective = Math.max(real, inset || 0);
    var height = (vv ? Math.min(vv.height, window.innerHeight) : window.innerHeight) - effective;
    root.style.setProperty("--sheet-max", Math.max(240, Math.round(height)) + "px");
    root.style.setProperty("--vv-bottom", Math.round(effective) + "px");
  }

  function syncVisualViewport() {
    applyViewport(0);
  }

  /** 聚焦时先按上次量到的键盘高度收好；键盘没来（外接键盘 / 不弹键盘）就撤回。 */
  function predictKeyboard() {
    if (lastKbInset < 120 || measureKbInset() > 120) return;
    applyViewport(lastKbInset);
    clearTimeout(predictTimer);
    predictTimer = setTimeout(function () {
      if (measureKbInset() <= 120) syncVisualViewport();
    }, 900);
  }

  function keepFocusAboveKeyboard(el) {
    predictKeyboard();
    // 等键盘弹出动画 / 视口变化结束，再把输入框挪到主按钮上方。
    setTimeout(function () {
      if (!el || !sheetRoot.contains(el) || !el.scrollIntoView) return;
      try {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
      } catch (_) {
        el.scrollIntoView(false);
      }
    }, 260);
  }

  /** 点开大图：打卡照片和扣分照片都在这里看，扣分照片多一个红标。 */
  function openViewer(recordId) {
    var checkin = null;
    var penaltyLog = null;
    state().checkins.forEach(function (c) { if (c.id === recordId) checkin = c; });
    if (!checkin) (state().penaltyLogs || []).forEach(function (log) { if (log.id === recordId) penaltyLog = log; });
    var record = checkin || penaltyLog;
    if (!record || !record.photoId) return;
    var meta;
    if (checkin) {
      var goal = Core.findGoal(state(), checkin.goalId);
      meta = (goal ? esc(goal.emoji + " " + goal.title) : _t("打卡")) + "<br>" +
        esc(Core.friendlyDate(checkin.at)) + (checkin.note ? " · " + esc(checkin.note) : "");
    } else {
      meta = _th("{v1}<span class=\"viewer-tag\">扣分</span><br>" +
        "{v2} · −{points} ⭐{v4}", { v1: esc(penaltyLog.emoji + " " + penaltyLog.title), v2: esc(Core.friendlyDate(penaltyLog.at)), points: penaltyLog.points, v4: penaltyLog.note ? " · " + esc(penaltyLog.note) : "" });
    }
    viewerRoot.innerHTML =
      _th("<div class=\"viewer\" data-act=\"viewer-close\">" +
        "<button class=\"viewer-close\" data-act=\"viewer-close\" aria-label=\"关闭\">✕</button>" +
        "<img data-photo=\"{photoId}\" alt=\"{v2}\">" +
        "<div class=\"viewer-meta\">{meta}</div>" +
        "</div>", { photoId: record.photoId, v2: checkin ? _t("打卡照片") : _t("扣分照片"), meta });
    applyDynamicStyles(viewerRoot);
    hydratePhotos(viewerRoot);
    syncLayers();
  }

  function closeCelebration() {
    celebrateRoot.innerHTML = "";
    syncLayers();
  }

  /* ---------------- 编辑器 ---------------- */

  function emojiPicker(list, current, kind) {
    return _th("<div class=\"emoji-field\" data-kind=\"{v1}\">" +
      "<div class=\"emoji-head\"><span class=\"label\">图标</span>" +
      "<button type=\"button\" class=\"emoji-auto\" data-act=\"auto-emoji\" aria-label=\"根据名字自动配一个图标\">" +
      "<span class=\"spark\" aria-hidden=\"true\">✨</span>自动配一个</button></div>" +
      "<div class=\"emoji-picker\">{v2}" +
      "</div></div>", { v1: kind || "goal", v2: list.map(function (e) {
        return '<button type="button" class="' + (e === current ? "on" : "") + '" data-act="emoji" data-value="' + e + '">' + e + "</button>";
      }).join("") });
  }

  /** 把现配的图标插到图标行最前面并选中；已经在格子里就直接选中那一格。 */
  function selectEmoji(form, emoji, source) {
    var picker = form.querySelector(".emoji-picker");
    if (!picker) return;
    var chosen = null;
    picker.querySelectorAll("button").forEach(function (b) {
      b.classList.remove("on");
      if (b.getAttribute("data-value") === emoji) chosen = b;
    });
    if (!chosen) {
      chosen = document.createElement("button");
      chosen.type = "button";
      chosen.className = "is-auto";
      chosen.setAttribute("data-act", "emoji");
      chosen.setAttribute("data-value", emoji);
      chosen.setAttribute("aria-label", _t("现配的图标 {emoji}", { emoji }));
      chosen.textContent = emoji;
      picker.insertBefore(chosen, picker.firstChild);
    }
    chosen.classList.add("on");
    var input = form.querySelector('[name="emoji"]');
    if (input) input.value = emoji;
    Audio.success();
    toast(source === "local" ? _t("先用本机配的 {emoji}", { emoji }) : _t("配好了 {emoji}", { emoji }));
  }

  var emojiBusy = false;

  /** 「✨ 自动配一个」：按名字问后端要一个 emoji；后端不通或没配好时退回本机关键词表。 */
  async function autoEmoji(button) {
    var form = button.closest("form");
    if (!form || emojiBusy) return;
    var field = button.closest(".emoji-field");
    var kind = (field && field.getAttribute("data-kind")) || "goal";
    var nameInput = form.querySelector('[name="title"], [name="name"]');
    var title = nameInput ? nameInput.value.trim() : "";
    if (!title) {
      toast(_t("先写上名字，我照着配一个"));
      if (nameInput) nameInput.focus({ preventScroll: true });
      return;
    }
    var idle = button.innerHTML;
    emojiBusy = true;
    button.disabled = true;
    button.classList.add("is-busy");
    button.innerHTML = _th('<span class="spark" aria-hidden="true">✨</span>想想…');
    var emoji = null;
    var source = "model";
    try {
      var result = await Api.icon({ text: title, kind: kind });
      emoji = Icon.sanitize(result && result.emoji);
    } catch (_) {
      emoji = null;
    }
    if (!emoji) {
      emoji = Icon.guess(title);
      source = "local";
    }
    emojiBusy = false;
    button.disabled = false;
    button.classList.remove("is-busy");
    button.innerHTML = idle;
    if (!emoji) {
      toast(_t("没想出来，换个说法再试一次"), "warn");
      return;
    }
    selectEmoji(form, emoji, source);
  }

  function numberField(label, name, value, min, max, step) {
    return _th("<div class=\"field\"><span class=\"label\">{v1}</span>" +
      "<div class=\"stepper\">" +
      "<button type=\"button\" data-act=\"step\" data-field=\"{name}\" data-delta=\"-{step}\" aria-label=\"减少\">−</button>" +
      "<input type=\"number\" aria-label=\"{v1}\" required name=\"{v4}\" value=\"{value}\" min=\"{min}\" max=\"{max}\" inputmode=\"numeric\">" +
      "<button type=\"button\" data-act=\"step\" data-field=\"{v8}\" data-delta=\"{v9}\" aria-label=\"增加\">＋</button>" +
      "</div></div>", { v1: arrow(label), name, step, v4: name, value, min, max, v8: name, v9: step });
  }

  function arrow(text) {
    return text;
  }

  function clockField(name, label, time) {
    return '<label class="field"><span class="label">' + esc(label) + '</span><input type="time" required name="' + name + '" value="' + esc(time) + '"></label>';
  }

  function scoringFields(rule) {
    var timing = rule && rule.timing;
    return _th('<label class="switch"><input type="checkbox" name="dual"{enabled}> 奖励＋倒扣</label>' +
      '<div data-scoring><p class="sheet-sub">每天记一次，奖励固定，不另加完成奖。</p>' +
      '{deduction}<label class="switch"><input type="checkbox" name="automatic"{automatic}> 按时间自动计算</label>' +
      '<div data-timing><div class="field-row">{until}{from}</div><div class="field-row">{minutes}{extra}</div></div></div>', {
        enabled: rule ? " checked" : "", automatic: timing ? " checked" : "",
        deduction: numberField(_t("默认倒扣（⭐）"), "deduction", rule ? rule.deduction : 5, 1, 100, 1),
        until: clockField("until", _t("奖励截止（含）"), timing ? timing.until : "22:00"),
        from: clockField("from", _t("开始倒扣"), timing ? timing.from : "22:15"),
        minutes: numberField(_t("每晚几分钟"), "minutes", timing ? timing.minutes : 5, 1, 1440, 1),
        extra: numberField(_t("多扣（⭐）"), "extra", timing ? timing.extra : 1, 1, 100, 1)
      });
  }

  function paintScoringFields(form) {
    var fields = form.elements;
    var dual = fields.dual.checked;
    function show(box, visible) {
      box.hidden = !visible;
      box.querySelectorAll("input").forEach(function (input) { input.disabled = !visible; });
    }
    show(form.querySelector("[data-scoring]"), dual);
    show(form.querySelector("[data-timing]"), dual && fields.automatic.checked);
    show(form.querySelector("[data-period]"), !dual);
    show(fields.target.closest(".field"), !dual);
    show(fields.bonus.closest(".field"), !dual);
    var rewardLabel = dual ? _t("固定奖励（⭐）") : _t("默认奖励（⭐）");
    fields.points.closest(".field").querySelector(".label").textContent = rewardLabel;
    fields.points.setAttribute("aria-label", rewardLabel);
    fields.from.setCustomValidity(fields.from.value && fields.from.value <= fields.until.value ? _t("起扣时间要晚于奖励截止时间") : "");
  }

  function openGoalEditor(goalId) {
    var goal = goalId ? Core.findGoal(state(), goalId) : null;
    var emoji = goal ? goal.emoji : "📖";
    var period = goal ? goal.period : "daily";
    var title = goal ? goal.title : "";
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<h2>{v1}</h2>" +
        "<p class=\"sheet-sub\">选择普通打卡或奖励＋倒扣。</p>" +
        "<form data-form=\"goal\" data-id=\"{v2}\">" +
        "<label class=\"field\"><span class=\"label\">目标名称</span><input type=\"text\" name=\"title\" maxlength=\"20\" required placeholder=\"例如：阅读 20 分钟\" value=\"{v3}\"></label>" +
        "{v4}" +
        "<input type=\"hidden\" name=\"emoji\" value=\"{v5}\">" +
        "{scoring}<div class=\"field\" data-period><span class=\"label\">周期</span><div class=\"seg\" data-name=\"period\">" +
        "<button type=\"button\" data-act=\"seg\" data-value=\"daily\" class=\"{v6}\">每天</button>" +
        "<button type=\"button\" data-act=\"seg\" data-value=\"weekly\" class=\"{v7}\">每周</button>" +
        "</div></div><input type=\"hidden\" name=\"period\" value=\"{period}\">" +
        "<div class=\"field-row\">" +
        "{v9}" +
        "{v10}" +
        "</div>" +
        "{v11}" +
        "<label class=\"switch\"><input type=\"checkbox\" name=\"photoRequired\"{v12}> 必须拍照才能打卡</label>" +
        "<div class=\"sheet-actions pin\">" +
        "{v13}" +
        "<button class=\"btn primary\" type=\"submit\">保存</button></div>" +
        "</form>", { scoring: scoringFields(goal && goal.scoring), v1: goal ? _t("编辑目标") : _t("新的挑战目标"), v2: goal ? goal.id : "", v3: esc(title), v4: emojiPicker(GOAL_EMOJIS, emoji, "goal"), v5: esc(emoji), v6: period === "daily" ? "on" : "", v7: period === "weekly" ? "on" : "", period, v9: numberField(_t("默认奖励（⭐）"), "points", goal ? goal.points : 10, 1, 100, 1), v10: numberField(_t("一个周期做几次"), "target", goal ? goal.target : 1, 1, 14, 1), v11: numberField(_t("全部完成额外奖励（⭐）"), "bonus", goal ? goal.bonus : 10, 0, 200, 5), v12: !goal || goal.photoRequired ? " checked" : "", v13: goal ? _th("<button class=\"btn danger\" type=\"button\" data-act=\"delete-goal\" data-goal=\"{id}\">收起目标</button>", { id: goal.id }) : "" })
    );
    paintScoringFields(sheetRoot.querySelector('form[data-form="goal"]'));
  }

  function submitGoal(form) {
    var id = form.getAttribute("data-id");
    var title = form.querySelector('[name="title"]').value.trim();
    if (!title) { toast(_t("给目标起个名字吧")); return; }
    var payload = {
      title: title,
      emoji: form.querySelector('[name="emoji"]').value,
      period: form.querySelector('[name="period"]').value,
      points: Number(form.querySelector('[name="points"]').value),
      target: Number(form.querySelector('[name="target"]').value),
      bonus: Number(form.querySelector('[name="bonus"]').value),
      photoRequired: form.querySelector('[name="photoRequired"]').checked
    };
    var op;
    var fields = form.elements;
    payload.scoring = null;
    if (fields.dual.checked) {
      payload.scoring = { deduction: Number(fields.deduction.value) };
      if (fields.automatic.checked) payload.scoring.timing = {
        until: fields.until.value, from: fields.from.value,
        minutes: Number(fields.minutes.value), extra: Number(fields.extra.value)
      };
    }
    if (id) op = Store.makeOp("goal.update", Object.assign({ goalId: id }, payload));
    else op = Store.makeOp("goal.add", Object.assign({ childId: me().id }, payload));
    var result = Store.dispatch(op);
    if (!result.ok) { toast(result.message || _t("保存失败"), "warn"); return; }
    closeSheet();
    toast(id ? _t("目标已更新") : _t("新目标加好了"));
    Audio.success();
    render();
  }

  function openGiftEditor(giftId) {
    var gift = giftId ? Core.findGift(state(), giftId) : null;
    var emoji = gift ? gift.emoji : "🎁";
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<h2>{v1}</h2>" +
        "<p class=\"sheet-sub\">孩子攒够星星就能兑换；兑换后会从星星里扣掉对应数量。</p>" +
        "<form data-form=\"gift\" data-id=\"{v2}\">" +
        "<label class=\"field\"><span class=\"label\">礼物名称</span><input type=\"text\" name=\"name\" maxlength=\"20\" required placeholder=\"例如：冰淇淋\" value=\"{v3}\"></label>" +
        "{v4}" +
        "<input type=\"hidden\" name=\"emoji\" value=\"{v5}\">" +
        "<div class=\"field-row\">" +
        "{v6}" +
        "{v7}" +
        "</div>" +
        "<div class=\"sheet-actions pin\">" +
        "{v8}" +
        "<button class=\"btn primary\" type=\"submit\">保存</button></div>" +
        "</form>", { v1: gift ? _t("编辑礼物") : _t("新的心愿礼物"), v2: gift ? gift.id : "", v3: esc(gift ? gift.name : ""), v4: emojiPicker(GIFT_EMOJIS, emoji, "gift"), v5: esc(emoji), v6: numberField(_t("需要多少星星"), "cost", gift ? gift.cost : 50, 1, 10_000, 5), v7: numberField(_t("数量（0 = 不限）"), "stock", gift && gift.stock !== null ? gift.stock : 0, 0, 99, 1), v8: gift ? _th("<button class=\"btn danger\" type=\"button\" data-act=\"delete-gift\" data-gift=\"{id}\">下架</button>", { id: gift.id }) : "" })
    );
  }

  function submitGift(form) {
    var id = form.getAttribute("data-id");
    var name = form.querySelector('[name="name"]').value.trim();
    if (!name) { toast(_t("给礼物起个名字吧")); return; }
    var stockValue = Number(form.querySelector('[name="stock"]').value);
    var payload = {
      name: name,
      emoji: form.querySelector('[name="emoji"]').value,
      cost: Number(form.querySelector('[name="cost"]').value),
      stock: stockValue > 0 ? stockValue : null
    };
    var op = id ? Store.makeOp("gift.update", Object.assign({ giftId: id }, payload)) : Store.makeOp("gift.add", payload);
    var result = Store.dispatch(op);
    if (!result.ok) { toast(result.message || _t("保存失败"), "warn"); return; }
    closeSheet();
    toast(id ? _t("礼物已更新") : _t("礼物加进心愿池了"));
    Audio.success();
    render();
  }

  function openPenaltyEditor(penaltyId) {
    var penalty = penaltyId ? Core.findPenalty(state(), penaltyId) : null;
    var emoji = penalty ? penalty.emoji : "🧸";
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<h2>{v1}</h2>" +
        "<p class=\"sheet-sub\">不小心做了这件事就点一下，扣掉对应星星。建议只写具体的行为，不写“坏孩子”。</p>" +
        "<form data-form=\"penalty-def\" data-id=\"{v2}\">" +
        "<label class=\"field\"><span class=\"label\">惩罚任务名称</span><input type=\"text\" name=\"title\" maxlength=\"20\" required placeholder=\"例如：乱丢玩具不收\" value=\"{v3}\"></label>" +
        "{v4}" +
        "<input type=\"hidden\" name=\"emoji\" value=\"{v5}\">" +
        "{v6}" +
        "<label class=\"switch\"><input type=\"checkbox\" name=\"photoRequired\"{v7}> 必须拍照才能记扣分</label>" +
        "<div class=\"sheet-actions pin\">" +
        "{v8}" +
        "<button class=\"btn primary\" type=\"submit\">保存</button></div>" +
        "</form>", { v1: penalty ? _t("编辑惩罚任务") : _t("新的惩罚任务"), v2: penalty ? penalty.id : "", v3: esc(penalty ? penalty.title : ""), v4: emojiPicker(PENALTY_EMOJIS, emoji, "penalty"), v5: esc(emoji), v6: numberField(_t("每次扣多少星星"), "points", penalty ? penalty.points : 5, 1, 100, 1), v7: !penalty || penalty.photoRequired !== false ? " checked" : "", v8: penalty ? _th("<button class=\"btn danger\" type=\"button\" data-act=\"delete-penalty\" data-penalty=\"{id}\">收起这条</button>", { id: penalty.id }) : "" })
    );
  }

  function submitPenaltyDef(form) {
    var id = form.getAttribute("data-id");
    var title = form.querySelector('[name="title"]').value.trim();
    if (!title) { toast(_t("给惩罚任务起个名字吧")); return; }
    var payload = {
      title: title,
      emoji: form.querySelector('[name="emoji"]').value,
      points: Number(form.querySelector('[name="points"]').value),
      photoRequired: form.querySelector('[name="photoRequired"]').checked
    };
    var op = id
      ? Store.makeOp("penalty.update", Object.assign({ penaltyId: id }, payload))
      : Store.makeOp("penalty.add", Object.assign({ childId: me().id }, payload));
    var result = Store.dispatch(op);
    if (!result.ok) { toast(result.message || _t("保存失败"), "warn"); return; }
    closeSheet();
    toast(id ? _t("惩罚任务已更新") : _t("惩罚任务加好了"));
    Audio.success();
    render();
  }

  function openChildEditor(childId) {
    var child = childId ? Core.childById(state(), childId) : null;
    var emoji = child ? child.emoji : "🐯";
    var color = child ? child.color : "#ffb02e";
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<h2>{v1}</h2>" +
        "<p class=\"sheet-sub\">每个小朋友有自己的目标、星星和心愿收藏。</p>" +
        "<form data-form=\"child\" data-id=\"{v2}\">" +
        "<label class=\"field\"><span class=\"label\">名字</span><input type=\"text\" name=\"name\" maxlength=\"12\" required value=\"{v3}\" placeholder=\"例如：小满\"></label>" +
        "<div class=\"avatar-grid\">{v4}" +
        "</div>" +
        "<input type=\"hidden\" name=\"emoji\" value=\"{v5}\">" +
        "<input type=\"hidden\" name=\"color\" value=\"{v6}\">" +
        "<div class=\"sheet-actions pin\"><button class=\"btn primary\" type=\"submit\">保存</button></div>" +
        "{v7}" +
        "</form>", { v1: child ? _t("编辑小朋友") : _t("添加小朋友"), v2: child ? child.id : "", v3: esc(child ? child.name : ""), v4: AVATARS.map(function (a) {
        return '<button type="button" class="' + (a.emoji === emoji ? "on" : "") + '" data-act="avatar" data-emoji="' + a.emoji + '" data-color="' + a.color + '">' + a.emoji + "</button>";
      }).join(""), v5: esc(emoji), v6: esc(color), v7: child ? _th("<div class=\"sheet-actions\"><button class=\"btn danger\" type=\"button\" data-act=\"delete-child\" data-child=\"{id}\">删除这位小朋友</button></div>", { id: child.id }) : "" })
    );
  }

  function submitChild(form) {
    var id = form.getAttribute("data-id");
    var name = form.querySelector('[name="name"]').value.trim();
    if (!name) { toast(_t("名字不能为空")); return; }
    var emoji = form.querySelector('[name="emoji"]').value;
    var color = form.querySelector('[name="color"]').value;
    var result;
    if (id) {
      result = Store.dispatch(Store.makeOp("child.update", { childId: id, name: name, emoji: emoji, color: color }));
    } else {
      result = Store.addChild({ name: name, emoji: emoji, color: color });
    }
    if (!result.ok) { toast(result.message || _t("保存失败"), "warn"); return; }
    closeSheet();
    toast(id ? _t("已更新") : _t("小朋友加好了"));
    Audio.success();
    render();
  }

  function openChildSwitch() {
    var children = Core.activeChildren(state());
    openSheet(
      _th("<button class=\"sheet-close\" data-act=\"sheet-close\" aria-label=\"关闭\">✕</button><div class=\"sheet-grab\"></div>" +
        "<h2>切换小朋友</h2>" +
        "<p class=\"sheet-sub\">每位小朋友的星星和记录是分开的。</p>" +
        "{v1}" +
        "<div class=\"sheet-actions\"><button class=\"btn ghost\" data-act=\"add-child\">➕ 添加小朋友</button></div>", { v1: children.map(function (c) {
        var active = me() && me().id === c.id;
        return '<button class="row switch-row" data-act="switch-child" data-child="' + c.id + '">' +
          '<span class="avatar" data-tint="' + esc(c.color) + '">' + esc(c.emoji) + "</span>" +
          '<span class="grow"><span class="title">' + esc(c.name) + '</span><span class="desc">⭐ ' + Core.balanceOf(state(), c.id) + (active ? _t(" · 正在使用") : "") + "</span></span>" +
          "</button>";
      }).join("") })
    );
  }

  /* ---------------- 分享 ---------------- */

  async function loadShares() {
    ui.sharesLoading = true;
    try {
      var response = await fetch("/api/artifact-shares?artifact=challenge-island", { credentials: "same-origin", cache: "no-store" });
      var data = await response.json();
      if (!response.ok) throw new Error(data && data.error ? data.error : _t("读取分享失败"));
      ui.shares = Array.isArray(data.shares) ? data.shares : [];
      ui.shareProblem = null;
    } catch (error) {
      ui.shares = [];
      ui.shareProblem = _t("这个页面不是从控制台打开的，生成分享链接请到控制台「产物 → 小游戏 → 心愿挑战岛」。");
    } finally {
      ui.sharesLoading = false;
      if (ui.route === "more") render();
    }
  }

  async function createShare() {
    ui.shareProblem = null;
    var password = String(Math.floor(1000 + Math.random() * 9000));
    try {
      var response = await fetch("/api/artifact-shares", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ artifactId: "challenge-island", password: password, label: _t("心愿挑战岛"), maxDevices: 5, expiresInDays: 365 })
      });
      var data = await response.json();
      if (!response.ok) throw new Error(data && data.error ? data.error : _t("生成失败"));
      ui.lastShare = { id: data.share.id, url: data.share.inviteUrl || data.share.url + "?pw=" + encodeURIComponent(password), password: password };
      ui.shares = null;
      toast(_t("分享链接生成好了，复制发出去就行"));
      Audio.success();
      render();
      loadShares();
    } catch (error) {
      ui.shareProblem = _t("生成失败：{v1}。请从控制台打开这个页面再试。", { v1: error.message || _t("未知原因") });
      render();
    }
  }

  /** 刚生成的那条已经在上面单独显示了，列表里不重复。 */
  function shareList() {
    return (ui.shares || []).filter(function (s) { return !ui.lastShare || s.id !== ui.lastShare.id; });
  }

  function copyText(text) {
    if (!text) return;
    var done = function () { toast(_t("已复制")); };
    var fallback = function () {
      var area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "readonly");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try { document.execCommand("copy"); done(); } catch (_) { toast(_t("复制失败，请长按选择"), "warn"); }
      area.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
      fallback();
    }
  }

  /* ---------------- 事件 ---------------- */

  function mutateFormValue(target, field, value) {
    var form = target.closest("form");
    if (!form) return;
    var input = form.querySelector('[name="' + field + '"]');
    if (input) input.value = value;
  }

  document.addEventListener("click", function (event) {
    // 滑动刚结束时浏览器会补一个 click（落在被滑的那一行上），把它丢掉；
    // 但「删除」按钮和弹层里的确认要照常响应。
    var followUp = swipeJustEnded;
    if (followUp.row && Date.now() - followUp.at < 200 && followUp.row.contains(event.target)) {
      event.preventDefault();
      return;
    }
    // 有行处于左滑展开状态时，点行内容先归位，不误触里面的「编辑」。
    var openRow = screenEl.querySelector(".swipe.open");
    if (openRow && openRow.contains(event.target) && !event.target.closest(".swipe-delete")) {
      closeSwipes(null);
      return;
    }
    var target = event.target.closest("[data-act]");
    if (!target) return;
    var act = target.getAttribute("data-act");
    if (act === "adopt-child") { adoptExistingChild(target.getAttribute("data-child")); return; }
    if (act === "adopt-new") {
      Store.declineAdopt();
      ui.adopt = { status: "none" };
      Audio.tap();
      render();
      return;
    }
    if (act === "ask-delete-goal") { Audio.tap(); askDelete("goal", target.getAttribute("data-goal")); return; }
    if (act === "ask-delete-penalty") { Audio.tap(); askDelete("penalty", target.getAttribute("data-penalty")); return; }
    if (act === "ask-delete-gift") { Audio.tap(); askDelete("gift", target.getAttribute("data-gift")); return; }
    if (act === "cancel-delete") { closeSheet(); render(); return; }
    if (act === "confirm-delete") { confirmDelete(target.getAttribute("data-kind"), target.getAttribute("data-id")); return; }
    if (act === "sheet-close") {
      // 只有点遮罩本身或关闭按钮才关；点表单里不会误关
      if (target.classList.contains("sheet-backdrop") && event.target !== target) return;
      closeSheet();
      Audio.tap();
      return;
    }
    if (act === "celebrate-backdrop") {
      if (event.target === target) closeCelebration();
      return;
    }
    if (act === "viewer-close") {
      if (event.target === target || target.classList.contains("viewer-close")) { viewerRoot.innerHTML = ""; syncLayers(); }
      return;
    }
    if (act === "exit-game") { Audio.tap(); exitGame(); return; }
    if (act === "tab") {
      go(target.getAttribute("data-tab"));
      Audio.tap();
      return;
    }
    if (act === "sound") {
      Store.setSound(!Store.soundOn());
      Audio.setMuted(!Store.soundOn());
      if (Store.soundOn()) Audio.success();
      render();
      return;
    }
    if (act === "children") { Audio.tap(); openChildSwitch(); return; }
    if (act === "switch-child") {
      Store.setActiveChild(target.getAttribute("data-child"));
      closeSheet();
      Audio.tap();
      render();
      return;
    }
    if (act === "check") {
      event.preventDefault();
      Audio.tap();
      closeSheetIfFromSheet(target);
      openCheckin(target.getAttribute("data-goal"), target.getAttribute("data-day"));
      return;
    }
    if (act === "checkin-day") {
      var dayForm = document.querySelector('form[data-form="checkin"]');
      pickCheckinDay(dayForm ? Core.findGoal(state(), dayForm.getAttribute("data-goal")) : null, target.getAttribute("data-day"));
      return;
    }
    if (act === "checkin-backfill") {
      var backfillForm = document.querySelector('form[data-form="checkin"]');
      var backfillGoal = backfillForm ? Core.findGoal(state(), backfillForm.getAttribute("data-goal")) : null;
      if (!backfillGoal) return;
      Audio.tap();
      toggleDayPicker(backfillGoal);
      return;
    }
    if (act === "goal") { Audio.tap(); openGoalDetail(target.getAttribute("data-goal")); return; }
    if (act === "cal-month") { shiftGoalMonth(Number(target.getAttribute("data-delta"))); return; }
    if (act === "cal-day") { pickGoalDay(target.getAttribute("data-day")); return; }
    if (act === "cal-clear") { clearGoalDay(); return; }
    if (act === "gift") { Audio.tap(); openRedeem(target.getAttribute("data-gift")); return; }
    if (act === "penalty") { Audio.tap(); openPenalty(target.getAttribute("data-penalty")); return; }
    if (act === "penalty-day") { Audio.tap(); openPenaltyDay(target.getAttribute("data-penalty"), target.getAttribute("data-day")); return; }
    if (act === "undo-penalty-log") { undoPenaltyLog(target.getAttribute("data-id")); return; }
    if (act === "pick-photo") {
      var input = document.getElementById("photoInput");
      if (input) input.click();
      return;
    }
    if (act === "pick-frame") { selectCardFrame(target.getAttribute("data-id")); return; }
    if (act === "pick-style") { selectCardStyle(target.getAttribute("data-id")); return; }
    if (act === "pick-font") { selectCardFont(target.getAttribute("data-id")); return; }
    if (act === "toggle-card-font") { toggleCardFont(target.getAttribute("data-id")); return; }
    if (act === "toggle-card-font-random") { toggleCardFontRandom(); return; }
    if (act === "reroll-card") { rerollCard(); return; }
    if (act === "next-poem") { nextPoem(); return; }
    if (act === "clear-photo") { clearPhoto(); return; }
    if (act === "view-photo") { Audio.tap(); openViewer(target.getAttribute("data-id")); return; }
    if (act === "celebrate-close") { closeCelebration(); render(); return; }
    if (act === "delete-checkin") { deleteCheckin(target.getAttribute("data-id")); return; }
    if (act === "add-goal") { closeSheet(); openGoalEditor(null); return; }
    if (act === "edit-goal") { openGoalEditor(target.getAttribute("data-goal")); return; }
    if (act === "delete-goal") { askDelete("goal", target.getAttribute("data-goal")); return; }
    if (act === "add-penalty") { closeSheet(); openPenaltyEditor(null); return; }
    if (act === "edit-penalty") { openPenaltyEditor(target.getAttribute("data-penalty")); return; }
    if (act === "delete-penalty") { askDelete("penalty", target.getAttribute("data-penalty")); return; }
    if (act === "add-gift") { closeSheet(); openGiftEditor(null); return; }
    if (act === "edit-gift") { openGiftEditor(target.getAttribute("data-gift")); return; }
    if (act === "delete-gift") { askDelete("gift", target.getAttribute("data-gift")); return; }
    if (act === "add-child") { closeSheet(); openChildEditor(null); return; }
    if (act === "edit-child") { openChildEditor(target.getAttribute("data-child")); return; }
    if (act === "delete-child") {
      if (!window.confirm(_t("删除这位小朋友？TA 的目标会一起收起，已打卡的记录会保留。"))) return;
      var removed = Store.dispatch(Store.makeOp("child.remove", { childId: target.getAttribute("data-child") }));
      closeSheet();
      if (removed.ok) { toast(_t("已删除")); render(); }
      return;
    }
    if (act === "sync") {
      Audio.tap();
      toast(_t("正在同步…"));
      Store.sync("manual");
      return;
    }
    if (act === "share-create") { Audio.tap(); createShare(); return; }
    if (act === "copy") { copyText(target.getAttribute("data-value")); return; }
    if (act === "auto-emoji") { event.preventDefault(); autoEmoji(target); return; }
    if (act === "emoji") {
      var form = target.closest("form");
      if (!form) return;
      form.querySelectorAll(".emoji-picker button").forEach(function (b) { b.classList.remove("on"); });
      target.classList.add("on");
      mutateFormValue(target, "emoji", target.getAttribute("data-value"));
      Audio.tap();
      return;
    }
    if (act === "seg") {
      var seg = target.closest(".seg");
      if (!seg) return;
      seg.querySelectorAll("button").forEach(function (b) { b.classList.remove("on"); });
      target.classList.add("on");
      mutateFormValue(target, seg.getAttribute("data-name"), target.getAttribute("data-value"));
      if (seg.dataset.name === "outcome") paintScore(target.form, Core.findGoal(state(), target.form.dataset.goal), false);
      Audio.tap();
      return;
    }
    if (act === "step") {
      var field = target.getAttribute("data-field");
      var delta = Number(target.getAttribute("data-delta"));
      var holder = target.closest(".stepper");
      var fieldInput = holder ? holder.querySelector("input") : null;
      if (!fieldInput) return;
      var min = Number(fieldInput.getAttribute("min"));
      var max = Number(fieldInput.getAttribute("max"));
      var next = Math.max(min, Math.min(max, (Number(fieldInput.value) || 0) + delta));
      fieldInput.value = String(next);
      // 让挂在 input 上的监听（打卡弹层的「这次奖励」）也跟着更新。
      fieldInput.dispatchEvent(new Event("input", { bubbles: true }));
      Audio.tap();
      return;
    }
    if (act === "avatar") {
      var host = target.closest("form");
      if (!host) return;
      host.querySelectorAll(".avatar-grid button").forEach(function (b) { b.classList.remove("on"); });
      target.classList.add("on");
      mutateFormValue(target, "emoji", target.getAttribute("data-emoji"));
      mutateFormValue(target, "color", target.getAttribute("data-color"));
      Audio.tap();
      return;
    }
    if (act === "open-more") { go("more"); return; }
  });

  function closeSheetIfFromSheet(target) {
    if (target.closest(".sheet")) closeSheet();
  }

  document.addEventListener("submit", function (event) {
    var form = event.target.closest("form[data-form]");
    if (!form) return;
    event.preventDefault();
    var kind = form.getAttribute("data-form");
    if (kind === "onboard") {
      var nameInput = form.querySelector('[name="name"]');
      var name = nameInput ? nameInput.value.trim() : "";
      if (!name) { toast(_t("先写上名字吧")); return; }
      var emoji = form.querySelector('[name="emoji"]') ? form.querySelector('[name="emoji"]').value : (ui.onboardAvatar || AVATARS[0]).emoji;
      var color = form.querySelector('[name="color"]') ? form.querySelector('[name="color"]').value : (ui.onboardAvatar || AVATARS[0]).color;
      var result = Store.createFamily({ name: name, emoji: emoji, color: color });
      if (!result.ok) { toast(result.message || _t("创建失败")); return; }
      Audio.fanfare();
      FX.rain({ count: 40 });
      go("home");
      return;
    }
    if (kind === "checkin") { submitCheckin(form); return; }
    if (kind === "redeem") { submitRedeem(form); return; }
    if (kind === "penalty") { submitPenalty(form); return; }
    if (kind === "penalty-def") { submitPenaltyDef(form); return; }
    if (kind === "goal") { submitGoal(form); return; }
    if (kind === "gift") { submitGift(form); return; }
    if (kind === "child") { submitChild(form); return; }
  });

  document.addEventListener("change", async function (event) {
    var input = event.target;
    if (!input || input.id !== "photoInput") return;
    var file = input.files && input.files[0];
    if (!file) return;
    var form = input.closest ? input.closest("form") : null;
    try {
      var compressed = await Photo.compress(file);
      var goalId = form ? form.getAttribute("data-goal") : null;
      var goal = goalId ? Core.findGoal(state(), goalId) : null;
      clearPhoto();
      ui.originalBlob = compressed.blob;
      ui.blob = compressed.blob;
      if (goal) await openMagicCard(goal, compressed.blob);
      else {
        ui.previewUrl = await Photo.dataUrl(compressed.blob);
        var preview = document.getElementById("photoPreview");
        var pick = document.querySelector(".photo-pick");
        if (preview) {
          preview.hidden = false;
          var img = preview.querySelector("img");
          if (img) img.src = ui.previewUrl;
        }
        if (pick) pick.hidden = true;
        announce(_t("照片选好了"));
      }
      Audio.coin();
    } catch (error) {
      toast(error.message || _t("这张照片处理不了，换一张"), "error");
    }
  });

  var notePrefetchTimer = null;

  // 弹层底部的「写在相框底部的一句话」边打边印到卡片上。
  document.addEventListener("input", function (event) {
    var el = event.target;
    if (!el || !el.name) return;
    if (el.form && el.form.dataset.form === "goal" && ["dual", "automatic", "from", "until"].includes(el.name)) {
      paintScoringFields(el.form);
      return;
    }
    if (el.form && el.form.dataset.form === "checkin" && (el.name === "actual" || el.name === "amount")) {
      paintScore(el.form, Core.findGoal(state(), el.form.dataset.goal), el.name === "actual");
      return;
    }
    if (el.name === "points") {
      // 「这次奖励」改数字：只换主按钮和提示，不重画弹层（照片和留言不能丢）。
      var host = el.closest ? el.closest('form[data-form="checkin"]') : null;
      var goalForPoints = host ? Core.findGoal(state(), host.getAttribute("data-goal")) : null;
      if (goalForPoints) paintCheckinReward(goalForPoints);
      return;
    }
    if (el.name === "cost") {
      // 「这次花掉」改数字：只换按钮、统计和提示，不重画弹层。
      var redeemHost = el.closest ? el.closest('form[data-form="redeem"]') : null;
      var giftForCost = redeemHost ? Core.findGift(state(), redeemHost.getAttribute("data-gift")) : null;
      if (giftForCost) paintRedeemCost(giftForCost);
      return;
    }
    if (el.name !== "note") return;
    if (el.closest && el.closest('form[data-form="checkin"]')) {
      // 还没拍照时也知道这次要写哪些字：超出第一级就先开始下载第二级字体。
      var typed = String(el.value || "");
      clearTimeout(notePrefetchTimer);
      notePrefetchTimer = setTimeout(function () { prefetchCardFont(typed); }, 400);
    }
    if (!ui.card) return;
    if (!el.closest || !el.closest('form[data-form="checkin"]')) return;
    ui.card.note = String(el.value || "").slice(0, 40);
    drawCard();
  });

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    if (celebrateRoot.innerHTML) { closeCelebration(); return; }
    if (viewerRoot.innerHTML) { viewerRoot.innerHTML = ""; syncLayers(); return; }
    if (sheetRoot.innerHTML) closeSheet();
  });

  /* ---------------- 系统返回 / 退出小游戏 ----------------
   * 由 js/capsule.js（四个小游戏共用）统一管：右上角胶囊的 ✕ 直接退出；
   * 系统返回先关最上面一层（庆祝 → 大图 → 弹层 → 非首页页签回到「挑战」首页），
   * 回到首页后再按才退出小游戏。这里只告诉它「现在叠了哪几层」。 */

  var EMBEDDED = (function () {
    try { return window.parent !== window && window.parent.location.origin === window.location.origin; } catch (_) { return false; }
  })();

  /** 从底到顶：非首页页签 → 弹层 → 大图 → 庆祝。 */
  function layerList() {
    var list = [];
    if (ui.route !== "home") list.push(function () { ui.route = "home"; screenEl.scrollTop = 0; render(); });
    if (sheetRoot.innerHTML) list.push(closeSheet);
    if (viewerRoot.innerHTML) list.push(function () { viewerRoot.innerHTML = ""; syncLayers(); });
    if (celebrateRoot.innerHTML) list.push(function () { closeCelebration(); render(); });
    return list;
  }

  function syncLayers() {
    if (window.PiGameCapsule) window.PiGameCapsule.sync();
  }

  function capsuleItems() {
    var list = [
      {
        icon: Store.soundOn() ? "🔊" : "🔇",
        label: _t("音效"),
        desc: Store.soundOn() ? _t("打卡、兑换、点按的声音开着") : _t("现在没有声音"),
        on: Store.soundOn(),
        toggle: true,
        run: function () {
          Store.setSound(!Store.soundOn());
          Audio.setMuted(!Store.soundOn());
          renderTopbar();
        }
      }
    ];
    if (Store.activeChild() && !Store.needsOnboarding()) {
      list.push({ icon: "🔄", label: _t("立即同步"), desc: _t("把本机的打卡记录和照片传到服务端"), run: function () { toast(_t("正在同步…")); Store.sync("manual"); } });
    }
    return list;
  }

  /* ---------------- 启动 ---------------- */

  Store.subscribe(function () {
    render();
  });
  Audio.setMuted(!Store.soundOn());
  Store.init();
  FX.init(document.getElementById("fx"), document.getElementById("floats"));

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", syncVisualViewport);
    window.visualViewport.addEventListener("scroll", syncVisualViewport);
  }
  window.addEventListener("resize", syncVisualViewport);
  screenEl.addEventListener("pointerdown", swipeStart);
  screenEl.addEventListener("pointermove", swipeMove);
  screenEl.addEventListener("pointerup", swipeEnd);
  screenEl.addEventListener("pointercancel", swipeEnd);
  window.addEventListener("orientationchange", function () { setTimeout(syncVisualViewport, 200); });
  syncVisualViewport();
  document.addEventListener("focusin", function (event) {
    var el = event.target;
    if (!el || el === document.body || !sheetRoot.contains(el)) return;
    if (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA") return;
    keepFocusAboveKeyboard(el);
  });

  document.addEventListener(
    "pointerdown",
    function () {
      Audio.unlock();
    },
    { once: true }
  );

  if (EMBEDDED) document.body.classList.add("is-embedded");
  function showCapsuleHome() {
    return ui.route !== "home" && !sheetRoot.innerHTML && !viewerRoot.innerHTML && !celebrateRoot.innerHTML;
  }

  if (window.PiGameCapsule) window.PiGameCapsule.mount({ items: capsuleItems, layers: layerList, showHome: showCapsuleHome });

  if (Store.needsOnboarding()) ui.adopt = { status: "checking" };
  render();
  if (ui.adopt) checkExistingChildren();
  else {
    setTimeout(function () { Store.sync("boot"); }, 400);
  }
})();
