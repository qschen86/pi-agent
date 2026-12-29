/*
 * 心愿挑战岛 —— 纯逻辑（日期、进度、星星、操作回放）
 * ------------------------------------------------------------------
 * 服务端和页面共用同一套口径：
 *  - 日期 / 周次按北京时间（固定 UTC+8），不受手机或 Mac 的时区影响；
 *  - 星星 = 打卡 points + 完成奖励 bonus − 兑换 cost；
 *  - 每个目标每个周期最多打卡 target 次，第 target 次记下完成奖励。
 * 页面先在本机把操作生效（断网也能继续玩），联网后按顺序补交，服务端再校验一次。
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  var BEIJING_OFFSET = 8 * 60 * 60 * 1000;
  var DAY = 24 * 60 * 60 * 1000;
  var WEEKDAYS = [_t("周日"), _t("周一"), _t("周二"), _t("周三"), _t("周四"), _t("周五"), _t("周六")];
  // 英文界面的月份缩写：中文模板用不到 {mon}
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var MAX_BACKFILL = 60 * DAY;
  /** 补交窗口：页面只让选最近 15 天（服务端仍留 60 天，照顾长时间断网的补传）。 */
  var BACKFILL_DAYS = 15;

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function partsOf(value) {
    var date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    var d = new Date(date.getTime() + BEIJING_OFFSET);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      weekday: d.getUTCDay()
    };
  }

  function dayKey(value) {
    var p = partsOf(value);
    return p ? p.year + "-" + pad(p.month) + "-" + pad(p.day) : "";
  }

  function dayStartMs(key) {
    return Date.parse(key + "T00:00:00+08:00");
  }

  function weekOf(value) {
    var key = dayKey(value);
    var p = partsOf(value);
    if (!key || !p) return { key: "", start: "", end: "", label: "", days: [] };
    var offset = (p.weekday + 6) % 7;
    var startMs = dayStartMs(key) - offset * DAY;
    var start = dayKey(startMs);
    var end = dayKey(startMs + 6 * DAY);
    var days = [];
    for (var i = 0; i < 7; i += 1) days.push(dayKey(startMs + i * DAY));
    return {
      key: start,
      start: start,
      end: end,
      label: start.slice(5) + " ~ " + end.slice(5),
      days: days
    };
  }

  function shortDate(key) {
    var bits = String(key || "").split("-");
    return bits.length === 3 ? _t("{v1}月{v2}日", { v1: bits[1], v2: bits[2], mon: MON[Number(bits[1]) - 1], d: Number(bits[2]) }) : key;
  }

  function friendlyDate(value) {
    var key = dayKey(value);
    var today = dayKey(new Date());
    if (key === today) return _t("今天");
    var yesterday = dayKey(new Date(Date.now() - DAY));
    if (key === yesterday) return _t("昨天");
    var p = partsOf(value);
    return p ? _t("{month}月{day}日 {v3}", { month: p.month, day: p.day, v3: WEEKDAYS[p.weekday], mon: MON[p.month - 1] }) : key;
  }

  /* ---------------- 补交打卡（最近 15 天） ---------------- */

  /** 距离今天几天：0 = 今天，1 = 昨天……（按北京时间的自然日算，不受夏令时影响）。 */
  function dayOffset(key, moment) {
    var today = dayStartMs(dayKey(moment || new Date()));
    var target = dayStartMs(key);
    if (!Number.isFinite(today) || !Number.isFinite(target)) return NaN;
    return Math.round((today - target) / DAY);
  }

  /** 「11月3日」：不补零，和 friendlyDate 一个写法。 */
  function dateText(key) {
    var p = partsOf(dayStartMs(key));
    return p ? _t("{month}月{day}日", { month: p.month, day: p.day, mon: MON[p.month - 1] }) : String(key || "");
  }

  /** 「今天 / 昨天 / 11月3日 周一」：弹层里说清楚补交的是哪一天。 */
  function dayLabel(key, moment) {
    var offset = dayOffset(key, moment);
    if (offset === 0) return _t("今天");
    if (offset === 1) return _t("昨天");
    var p = partsOf(dayStartMs(key));
    return p ? dateText(key) + " " + WEEKDAYS[p.weekday] : String(key || "");
  }

  /** 补交窗口：今天 + 往前 15 天，共 16 个可选日期。 */
  function backfillDays(moment) {
    var now = moment || new Date();
    var start = dayStartMs(dayKey(now));
    var list = [];
    for (var i = 0; i <= BACKFILL_DAYS; i += 1) {
      var key = dayKey(start - i * DAY);
      list.push({ key: key, offset: i, label: dayLabel(key, now), short: dateText(key) });
    }
    return list;
  }

  /** 这一天能不能补交：在最近 15 天里、且不是今天。 */
  function isBackfillDay(key, moment) {
    var offset = dayOffset(key, moment);
    return offset > 0 && offset <= BACKFILL_DAYS;
  }

  /**
   * 补交某一天时用的时间点：只把日期换成那天，时刻沿用现在。
   * 这样纪念卡上的「打卡时间」、相册分组、连续天数都记到那一天，服务端也不用特殊处理。
   */
  function momentForDay(key, moment) {
    var now = moment || new Date();
    var start = dayStartMs(key);
    if (!key || !Number.isFinite(start) || dayOffset(key, now) === 0) return new Date(now.getTime());
    var ms = start + (now.getTime() - dayStartMs(dayKey(now)));
    return new Date(ms > now.getTime() ? now.getTime() : ms);
  }

  /* ---------------- 某个目标的打卡日历（历史完成情况） ---------------- */

  /** 日历最多能往回翻 12 个月（含本月）；再早的月份不再开口，免得翻到没有数据的空白。 */
  var HISTORY_MONTHS = 12;

  /** 「2026-11-07」/ Date →「2026-11」。 */
  function monthKeyOf(value) {
    if (value instanceof Date) return dayKey(value).slice(0, 7);
    var text = String(value === undefined || value === null ? "" : value);
    if (/^\d{4}-\d{2}$/.test(text)) return text;
    return dayKey(text).slice(0, 7);
  }

  function monthStartMs(key) {
    return Date.parse(monthKeyOf(key) + "-01T00:00:00+08:00");
  }

  /** 往前 / 往后挪几个月（北京时间的月份，跨年也对）。 */
  function monthShift(key, delta) {
    var month = monthKeyOf(key);
    var start = monthStartMs(month);
    if (!Number.isFinite(start)) return month;
    var p = new Date(start + BEIJING_OFFSET);
    var moved = new Date(Date.UTC(p.getUTCFullYear(), p.getUTCMonth() + (Number(delta) || 0), 1));
    return moved.getUTCFullYear() + "-" + pad(moved.getUTCMonth() + 1);
  }

  /** 「2026年11月」：日历标题用。 */
  function monthLabel(key) {
    var bits = String(monthKeyOf(key)).split("-");
    return bits.length === 2 ? _t("{v1}年{v2}月", { v1: Number(bits[0]), v2: Number(bits[1]), mon: MON[Number(bits[1]) - 1] }) : String(key || "");
  }

  /** 月历网格：周一开头、整周一行，跨到上下月的日子标 inMonth = false。 */
  function monthGrid(key, moment) {
    var month = monthKeyOf(key);
    var start = monthStartMs(month);
    if (!Number.isFinite(start)) return { key: month, weeks: [] };
    var today = dayKey(moment || new Date());
    var lead = (partsOf(start).weekday + 6) % 7;
    var gridStart = start - lead * DAY;
    var weeks = [];
    for (var row = 0; row < 6; row += 1) {
      var days = [];
      for (var col = 0; col < 7; col += 1) {
        var ms = gridStart + (row * 7 + col) * DAY;
        var day = dayKey(ms);
        days.push({
          key: day,
          day: partsOf(ms).day,
          inMonth: day.slice(0, 7) === month,
          isToday: day === today,
          future: day > today
        });
      }
      weeks.push(days);
    }
    // 最后几行整天都在下个月就不画（一个月占 5 行或 6 行）
    weeks = weeks.filter(function (days) {
      return days.some(function (item) { return item.inMonth; });
    });
    return { key: month, weeks: weeks };
  }

  /** 记录行里的时刻「20:18」（北京时间）。 */
  function clockOf(value) {
    var p = partsOf(value);
    return p ? pad(p.hour) + ":" + pad(p.minute) : "";
  }

  /**
   * 某个目标在某个月的打卡日历 + 汇总（历史完成情况）。
   * - 每日目标：一天打满 target 次算完成，格子打 ✓；没打满但有记录显示「1/2」。
   * - 每周目标：格子显示那天打了几次，整周打满的那一行标 done（周口径与页面其它地方一致）。
   * - 汇总只算已经过去的日子 / 已经结束的周，未来的日子不拉低完成率。
   * - 不能翻到未来；最多往回翻 HISTORY_MONTHS 个月。
   */
  function goalCalendar(state, goal, key, moment) {
    var now = moment || new Date();
    var today = dayKey(now);
    var current = today.slice(0, 7);
    var month = monthKeyOf(key || current);
    if (month > current) month = current;
    var weekly = goal.period === "weekly";
    var target = Math.max(1, Number(goal.target) || 1);
    var counts = {};
    var scores = {};
    var backfilled = {};
    (state.checkins || []).forEach(function (c) {
      if (c.goalId !== goal.id) return;
      if (c.points <= 0) {
        scores[c.dayKey] = c.points;
        return;
      }
      counts[c.dayKey] = (counts[c.dayKey] || 0) + 1;
      if (c.backfill) backfilled[c.dayKey] = true;
    });
    var grid = monthGrid(month, now);
    var checkins = 0;
    var weeks = grid.weeks.map(function (days) {
      var items = days.map(function (item) {
        var count = counts[item.key] || 0;
        if (item.inMonth) checkins += count;
        return {
          key: item.key,
          day: item.day,
          inMonth: item.inMonth,
          isToday: item.isToday,
          future: item.future,
          count: count,
          score: scores[item.key],
          // 上下月补位的日子只用来占位，不带状态（否则整行会露出绿边）
          full: item.inMonth && !weekly && count >= target,
          backfill: !!backfilled[item.key]
        };
      });
      var weekCount = items.reduce(function (sum, item) { return sum + item.count; }, 0);
      return {
        key: items[0].key,
        days: items,
        count: weekCount,
        done: weekly && weekCount >= target,
        elapsed: items[6].key <= today
      };
    });
    var done = 0;
    var of = 0;
    if (weekly) {
      // 跨月的那一周按「第一天在这个月」归属，同一周只算一次
      weeks.forEach(function (week) {
        if (!week.days[0].inMonth || !week.elapsed) return;
        of += 1;
        if (week.count >= target) done += 1;
      });
    } else {
      weeks.forEach(function (week) {
        week.days.forEach(function (item) {
          if (!item.inMonth || item.future) return;
          of += 1;
          if (item.count >= target) done += 1;
        });
      });
    }
    var earliest = monthShift(current, -(HISTORY_MONTHS - 1));
    return {
      key: month,
      label: monthLabel(month),
      short: month.slice(0, 4) === today.slice(0, 4) ? _t("{v1}月", { v1: Number(month.slice(5, 7)), mon: MON[Number(month.slice(5, 7)) - 1] }) : monthLabel(month),
      isCurrent: month === current,
      weeks: weeks,
      checkins: checkins,
      done: done,
      of: of,
      unit: weekly ? _t("周", { _ctx: "unit" }) : _t("天", { _ctx: "unit" }),
      target: target,
      weekly: weekly,
      canPrev: month > earliest,
      canNext: month < current,
      todayKey: today
    };
  }

  function emptyState() {
    return { schema: 1, children: [], goals: [], gifts: [], checkins: [], redemptions: [], penalties: [], penaltyLogs: [], photos: {} };
  }

  function activeChildren(state) {
    return state.children.filter(function (c) { return c.active !== false; });
  }

  function childById(state, id) {
    for (var i = 0; i < state.children.length; i += 1) if (state.children[i].id === id) return state.children[i];
    return null;
  }

  function balanceOf(state, childId) {
    var total = 0;
    state.checkins.forEach(function (c) {
      if (c.childId === childId) total += c.points + (c.bonus || 0);
    });
    state.redemptions.forEach(function (r) {
      if (r.childId === childId) total -= r.cost;
    });
    (state.penaltyLogs || []).forEach(function (p) {
      if (p.childId === childId) total -= p.points;
    });
    return total;
  }

  function periodKeyOf(goal, value) {
    return goal.period === "weekly" ? weekOf(value).key : dayKey(value);
  }

  function recordsOf(state, goal, moment) {
    var key = periodKeyOf(goal, moment);
    return state.checkins.filter(function (c) {
      return c.goalId === goal.id && (goal.period === "weekly" ? c.weekKey === key : c.dayKey === key);
    });
  }

  function scoreAt(goal, time) {
    var rule = goal.scoring.timing;
    if (time <= rule.until) return goal.points;
    if (time < rule.from) return 0;
    function minutes(clock) {
      return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
    }
    var late = minutes(time) - minutes(rule.from);
    return -goal.scoring.deduction - Math.floor(late / rule.minutes) * rule.extra;
  }

  function progressOf(state, goal, moment) {
    var list = recordsOf(state, goal, moment);
    list.sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
    var count = list.filter(function (c) { return c.points > 0; }).length;
    var done = count >= goal.target;
    var bonusAwarded = list.some(function (c) { return (c.bonus || 0) > 0; });
    return {
      count: count,
      target: goal.target,
      done: done,
      bonusAwarded: bonusAwarded,
      records: list,
      periodKey: periodKeyOf(goal, moment)
    };
  }

  function goalsOf(state, childId) {
    return state.goals.filter(function (g) { return g.childId === childId && g.active !== false; });
  }

  function penaltiesOf(state, childId) {
    return (state.penalties || []).filter(function (p) { return p.childId === childId && p.active !== false; });
  }

  function penaltyLogsOf(state, childId, moment) {
    var week = moment ? weekOf(moment) : null;
    return (state.penaltyLogs || []).filter(function (p) {
      if (p.childId !== childId) return false;
      return !week || week.days.indexOf(p.dayKey) >= 0;
    });
  }

  function penaltySummary(state, childId, moment) {
    var logs = penaltyLogsOf(state, childId, moment || new Date());
    var points = 0;
    logs.forEach(function (p) { points += p.points; });
    return { count: logs.length, points: points };
  }

  /** 卡片底部的打卡时间：2026年11月6日 周四 20:18（北京时间，与本机时区无关）。 */
  function stampOf(value) {
    var p = partsOf(value || new Date());
    if (!p) return "";
    return _t("{year}年{month}月{day}日 {v4} {v5}:{v6}", { year: p.year, month: p.month, day: p.day, v4: WEEKDAYS[p.weekday], v5: pad(p.hour), v6: pad(p.minute), mon: MON[p.month - 1] });
  }

  function activeGifts(state) {
    return state.gifts.filter(function (g) { return g.active !== false; });
  }

  function redeemedCount(state, giftId) {
    return state.redemptions.filter(function (r) { return r.giftId === giftId; }).length;
  }

  function stockLeft(state, gift) {
    if (gift.stock === null || gift.stock === undefined) return null;
    return Math.max(0, gift.stock - redeemedCount(state, gift.id));
  }

  /** 连续打卡天数：今天打了就从今天往回数，今天还没打就从昨天往回数。 */
  function streakOf(state, childId, moment) {
    var days = {};
    state.checkins.forEach(function (c) {
      if (c.childId === childId && c.points > 0) days[c.dayKey] = true;
    });
    var cursor = dayStartMs(dayKey(moment || new Date()));
    if (!days[dayKey(cursor)]) cursor -= DAY;
    var count = 0;
    while (days[dayKey(cursor)] && count < 366) {
      count += 1;
      cursor -= DAY;
    }
    return count;
  }

  function childStats(state, childId, moment) {
    var now = moment || new Date();
    var today = dayKey(now);
    var week = weekOf(now);
    var goals = goalsOf(state, childId);
    var daily = goals.filter(function (g) { return g.period === "daily"; });
    var dailyDone = daily.filter(function (g) { return progressOf(state, g, now).done; }).length;
    var weekDone = goals.filter(function (g) { return g.period === "weekly" && progressOf(state, g, now).done; }).length;
    var photos = state.checkins.filter(function (c) {
      return c.childId === childId && c.photoId && week.days.indexOf(c.dayKey) >= 0;
    }).length;
    var penalty = penaltySummary(state, childId, now);
    return {
      points: balanceOf(state, childId),
      penaltyWeekPoints: penalty.points,
      penaltyWeekCount: penalty.count,
      streak: streakOf(state, childId, now),
      dailyTotal: daily.length,
      dailyDone: dailyDone,
      weeklyTotal: goals.filter(function (g) { return g.period === "weekly"; }).length,
      weeklyDone: weekDone,
      todayCount: state.checkins.filter(function (c) { return c.childId === childId && c.points > 0 && c.dayKey === today; }).length,
      weekCount: state.checkins.filter(function (c) {
        return c.childId === childId && c.points > 0 && week.days.indexOf(c.dayKey) >= 0;
      }).length,
      weekPhotos: photos
    };
  }

  /** 与服务端同一套奖励重算：第 target 次打卡拿完成奖励。 */
  function recomputeBonuses(state, goalId) {
    var goal = null;
    state.goals.forEach(function (g) { if (g.id === goalId) goal = g; });
    if (!goal) return;
    var groups = {};
    state.checkins.forEach(function (c) {
      if (c.goalId !== goalId || goal.scoring || c.scored) return;
      var key = goal.period === "weekly" ? c.weekKey : c.dayKey;
      (groups[key] = groups[key] || []).push(c);
    });
    Object.keys(groups).forEach(function (key) {
      var list = groups[key].sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
      list.forEach(function (c, index) {
        c.bonus = index === goal.target - 1 ? goal.bonus : 0;
      });
    });
  }

  function findChild(state, id) {
    for (var i = 0; i < state.children.length; i += 1) if (state.children[i].id === id) return state.children[i];
    return null;
  }

  function findGoal(state, id) {
    for (var i = 0; i < state.goals.length; i += 1) if (state.goals[i].id === id) return state.goals[i];
    return null;
  }

  function findGift(state, id) {
    for (var i = 0; i < state.gifts.length; i += 1) if (state.gifts[i].id === id) return state.gifts[i];
    return null;
  }

  function findPenalty(state, id) {
    var list = state.penalties || [];
    for (var i = 0; i < list.length; i += 1) if (list[i].id === id) return list[i];
    return null;
  }

  function fail(code, message) {
    return { ok: false, code: code, message: message };
  }

  function isValidId(id) {
    return typeof id === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(id);
  }

  function momentOf(op, now) {
    var ms = op && op.at ? Date.parse(op.at) : NaN;
    if (!Number.isFinite(ms) || ms > now.getTime() + 10 * 60 * 1000 || ms < now.getTime() - MAX_BACKFILL) return now;
    return new Date(ms);
  }

  /**
   * 在本机回放一个操作（乐观更新）。返回值只用来提示，服务端还会再校验一次。
   */
  function applyOp(state, op, now) {
    now = now || new Date();
    if (!op || !isValidId(op.id)) return fail("INPUT_INVALID", _t("操作格式不对"));
    var at = now.toISOString();
    if (op.type === "child.add") {
      if (findChild(state, op.id)) return { ok: true, duplicate: true };
      state.children.push({
        id: op.id,
        name: String(op.name || _t("小朋友", { _ctx: "name" })).slice(0, 12),
        emoji: op.emoji || "🦄",
        color: op.color || "#6ec6ff",
        active: true,
        createdAt: at,
        updatedAt: at
      });
      return { ok: true };
    }
    if (op.type === "child.update") {
      var child = findChild(state, op.childId);
      if (!child) return fail("CHILD_NOT_FOUND", _t("找不到这位小朋友"));
      if (op.name !== undefined) child.name = String(op.name).slice(0, 12);
      if (op.emoji !== undefined) child.emoji = op.emoji;
      if (op.color !== undefined) child.color = op.color;
      if (op.active !== undefined) child.active = !!op.active;
      child.updatedAt = at;
      return { ok: true };
    }
    if (op.type === "child.remove") {
      var removing = findChild(state, op.childId);
      if (!removing) return fail("CHILD_NOT_FOUND", _t("找不到这位小朋友"));
      removing.active = false;
      state.goals.forEach(function (g) { if (g.childId === removing.id) g.active = false; });
      (state.penalties || []).forEach(function (p) { if (p.childId === removing.id) p.active = false; });
      return { ok: true };
    }
    if (op.type === "goal.add") {
      if (findGoal(state, op.id)) return { ok: true, duplicate: true };
      if (!findChild(state, op.childId)) return fail("CHILD_NOT_FOUND", _t("找不到这位小朋友"));
      state.goals.push({
        id: op.id,
        childId: op.childId,
        title: String(op.title || _t("新目标")).slice(0, 20),
        emoji: op.emoji || "🌟",
        scoring: op.scoring || undefined,
        period: !op.scoring && op.period === "weekly" ? "weekly" : "daily",
        points: Number(op.points) || 10,
        bonus: op.scoring ? 0 : Number(op.bonus) || 0,
        target: op.scoring ? 1 : Number(op.target) || 1,
        photoRequired: op.photoRequired !== false,
        active: true,
        createdAt: at,
        updatedAt: at
      });
      return { ok: true };
    }
    if (op.type === "goal.update") {
      var goal = findGoal(state, op.goalId);
      if (!goal) return fail("GOAL_NOT_FOUND", _t("找不到这个目标"));
      ["title", "emoji", "period", "scoring", "points", "bonus", "target", "photoRequired", "active"].forEach(function (key) {
        if (op[key] !== undefined) goal[key] = op[key];
      });
      if (goal.scoring) Object.assign(goal, { period: "daily", target: 1, bonus: 0 });
      goal.updatedAt = at;
      recomputeBonuses(state, goal.id);
      return { ok: true };
    }
    if (op.type === "goal.remove") {
      var archived = findGoal(state, op.goalId);
      if (!archived) return fail("GOAL_NOT_FOUND", _t("找不到这个目标"));
      archived.active = false;
      archived.updatedAt = at;
      return { ok: true };
    }
    if (op.type === "gift.add") {
      if (findGift(state, op.id)) return { ok: true, duplicate: true };
      state.gifts.push({
        id: op.id,
        name: String(op.name || _t("神秘礼物")).slice(0, 20),
        emoji: op.emoji || "🎁",
        cost: Number(op.cost) || 10,
        stock: op.stock === null || op.stock === undefined || op.stock === "" ? null : Number(op.stock),
        active: true,
        createdAt: at,
        updatedAt: at
      });
      return { ok: true };
    }
    if (op.type === "gift.update") {
      var gift = findGift(state, op.giftId);
      if (!gift) return fail("GIFT_NOT_FOUND", _t("找不到这个礼物"));
      ["name", "emoji", "cost", "stock", "active"].forEach(function (key) {
        if (op[key] !== undefined) gift[key] = op[key];
      });
      gift.updatedAt = at;
      return { ok: true };
    }
    if (op.type === "gift.remove") {
      var gone = findGift(state, op.giftId);
      if (!gone) return fail("GIFT_NOT_FOUND", _t("找不到这个礼物"));
      gone.active = false;
      gone.updatedAt = at;
      return { ok: true };
    }
    if (op.type === "checkin.add") {
      if (state.checkins.some(function (c) { return c.id === op.id; })) return { ok: true, duplicate: true };
      var owner = findChild(state, op.childId);
      var targetGoal = findGoal(state, op.goalId);
      if (!owner || !targetGoal) return fail("NOT_FOUND", _t("找不到目标"));
      if (targetGoal.childId !== owner.id) return fail("INPUT_INVALID", _t("目标不属于这位小朋友"));
      if (targetGoal.active === false) return fail("GOAL_ARCHIVED", _t("这个目标已经收起来了"));
      if (targetGoal.scoring ? (!Number.isInteger(op.score) || op.score < -144000 || (op.score > 0 && op.score !== targetGoal.points)) : op.score !== undefined) {
        return fail("INPUT_INVALID", _t("请按当前任务规则重新记分"));
      }
      if (targetGoal.photoRequired && !op.photoId && (!targetGoal.scoring || op.score > 0)) return fail("PHOTO_REQUIRED", _t("这个目标要拍照才能打卡"));
      var moment = momentOf(op, now);
      var day = dayKey(moment);
      var week = weekOf(moment).key;
      var existing = state.checkins.filter(function (c) {
        return c.goalId === targetGoal.id && (targetGoal.scoring || c.points > 0) && (targetGoal.period === "weekly" ? c.weekKey === week : c.dayKey === day);
      }).length;
      if (existing >= targetGoal.target) {
        return fail("GOAL_FULL", targetGoal.period === "daily" ? _t("这一天已经打满啦") : _t("这一周已经打满啦"));
      }
      // 这次打卡的星星：默认用目标里设的 points，打卡时也能临时调（1～100）。
      var earned = Math.round(Number(op.points));
      if (!Number.isFinite(earned) || earned < 1) earned = targetGoal.points;
      earned = Math.min(100, earned);
      var record = {
        id: op.id,
        childId: owner.id,
        goalId: targetGoal.id,
        dayKey: day,
        weekKey: week,
        at: moment.toISOString(),
        points: targetGoal.scoring ? op.score : earned,
        ...(targetGoal.scoring ? { scored: true, actual: op.actual } : {}),
        bonus: 0,
        photoId: op.photoId || undefined,
        note: op.note || undefined
      };
      // 补交的记录留个记号，相册和记录里能看出是事后补的。
      if (op.backfill === true) record.backfill = true;
      state.checkins.push(record);
      recomputeBonuses(state, targetGoal.id);
      return { ok: true };
    }
    if (op.type === "checkin.remove") {
      var index = -1;
      state.checkins.forEach(function (c, i) { if (c.id === op.checkinId) index = i; });
      if (index < 0) return { ok: true };
      var removed = state.checkins.splice(index, 1)[0];
      recomputeBonuses(state, removed.goalId);
      return { ok: true };
    }
    if (op.type === "redemption.add") {
      if (state.redemptions.some(function (r) { return r.id === op.id; })) return { ok: true, duplicate: true };
      var buyer = findChild(state, op.childId);
      var prize = findGift(state, op.giftId);
      if (!buyer || !prize) return fail("NOT_FOUND", _t("找不到礼物"));
      if (prize.active === false) return fail("GIFT_ARCHIVED", _t("这个礼物已经下架了"));
      var left = stockLeft(state, prize);
      if (left !== null && left <= 0) return fail("GIFT_EMPTY", _t("这个礼物已经换光啦"));
      // 这次花掉的星星：默认用礼物标价，兑换时也能现场调（1～10000），跟打卡的「这次奖励」一致。
      var spent = Math.round(Number(op.cost));
      if (!Number.isFinite(spent) || spent < 1) spent = prize.cost;
      spent = Math.max(1, Math.min(10_000, spent));
      var balance = balanceOf(state, buyer.id);
      if (balance < spent) return fail("NOT_ENOUGH", _t("还差 {v1} 颗星星", { v1: spent - balance }));
      var when = momentOf(op, now);
      state.redemptions.push({
        id: op.id,
        childId: buyer.id,
        giftId: prize.id,
        giftName: prize.name,
        giftEmoji: prize.emoji,
        cost: spent,
        at: when.toISOString(),
        dayKey: dayKey(when),
        note: op.note || undefined
      });
      return { ok: true };
    }
    if (op.type === "penalty.add") {
      if (findPenalty(state, op.id)) return { ok: true, duplicate: true };
      if (!findChild(state, op.childId)) return fail("CHILD_NOT_FOUND", _t("找不到这位小朋友"));
      state.penalties = state.penalties || [];
      state.penalties.push({
        id: op.id,
        childId: op.childId,
        title: String(op.title || _t("要小心的事")).slice(0, 20),
        emoji: op.emoji || "🔔",
        points: Math.max(1, Math.round(Number(op.points) || 5)),
        photoRequired: op.photoRequired !== false,
        active: true,
        createdAt: at,
        updatedAt: at
      });
      return { ok: true };
    }
    if (op.type === "penalty.update") {
      var penalty = findPenalty(state, op.penaltyId);
      if (!penalty) return fail("PENALTY_NOT_FOUND", _t("找不到这个惩罚任务"));
      ["title", "emoji", "points", "photoRequired", "active"].forEach(function (key) {
        if (op[key] !== undefined) penalty[key] = op[key];
      });
      penalty.updatedAt = at;
      return { ok: true };
    }
    if (op.type === "penalty.remove") {
      var archivedPenalty = findPenalty(state, op.penaltyId);
      if (!archivedPenalty) return fail("PENALTY_NOT_FOUND", _t("找不到这个惩罚任务"));
      archivedPenalty.active = false;
      archivedPenalty.updatedAt = at;
      return { ok: true };
    }
    if (op.type === "penaltyLog.add") {
      state.penaltyLogs = state.penaltyLogs || [];
      if (state.penaltyLogs.some(function (p) { return p.id === op.id; })) return { ok: true, duplicate: true };
      var ownerChild = findChild(state, op.childId);
      var targetPenalty = findPenalty(state, op.penaltyId);
      if (!ownerChild || !targetPenalty) return fail("NOT_FOUND", _t("找不到这个惩罚任务"));
      if (targetPenalty.childId !== ownerChild.id) return fail("INPUT_INVALID", _t("惩罚任务不属于这位小朋友"));
      if (targetPenalty.active === false) return fail("PENALTY_ARCHIVED", _t("这个惩罚任务已经收起来了"));
      // 扣分记录可以带一张现场照片；这条任务要求拍照时不能省。
      if (targetPenalty.photoRequired !== false && !op.photoId) return fail("PHOTO_REQUIRED", _t("这条惩罚任务要拍照才能记扣分"));
      var when = momentOf(op, now);
      state.penaltyLogs.push({
        id: op.id,
        childId: ownerChild.id,
        penaltyId: targetPenalty.id,
        title: targetPenalty.title,
        emoji: targetPenalty.emoji,
        points: targetPenalty.points,
        at: when.toISOString(),
        dayKey: dayKey(when),
        photoId: op.photoId || undefined,
        note: op.note || undefined
      });
      return { ok: true };
    }
    if (op.type === "penaltyLog.remove") {
      state.penaltyLogs = (state.penaltyLogs || []).filter(function (p) { return p.id !== op.penaltyLogId; });
      return { ok: true };
    }
    if (op.type === "redemption.remove") {
      state.redemptions = state.redemptions.filter(function (r) { return r.id !== op.redemptionId; });
      return { ok: true };
    }
    return fail("INPUT_INVALID", _t("不认识的操作"));
  }

  function replay(base, ops, now) {
    ops.forEach(function (op) { applyOp(base, op, now); });
    return base;
  }

  function greeting(moment) {
    var p = partsOf(moment || new Date());
    if (!p) return _t("你好");
    if (p.hour < 6) return _t("夜深了");
    if (p.hour < 11) return _t("早上好");
    if (p.hour < 14) return _t("中午好");
    if (p.hour < 18) return _t("下午好");
    return _t("晚上好");
  }

  function nextGiftHint(state, childId) {
    var balance = balanceOf(state, childId);
    var candidates = activeGifts(state).filter(function (g) { return g.cost > balance; });
    candidates.sort(function (a, b) { return a.cost - b.cost; });
    return candidates[0] || null;
  }

  root.ChallengeCore = {
    BEIJING_OFFSET: BEIJING_OFFSET,
    DAY: DAY,
    WEEKDAYS: WEEKDAYS,
    BACKFILL_DAYS: BACKFILL_DAYS,
    HISTORY_MONTHS: HISTORY_MONTHS,
    dayKey: dayKey,
    dayOffset: dayOffset,
    dayLabel: dayLabel,
    dateText: dateText,
    backfillDays: backfillDays,
    isBackfillDay: isBackfillDay,
    momentForDay: momentForDay,
    stampOf: stampOf,
    clockOf: clockOf,
    monthKeyOf: monthKeyOf,
    monthShift: monthShift,
    monthLabel: monthLabel,
    monthGrid: monthGrid,
    goalCalendar: goalCalendar,
    weekOf: weekOf,
    shortDate: shortDate,
    friendlyDate: friendlyDate,
    greeting: greeting,
    emptyState: emptyState,
    activeChildren: activeChildren,
    childById: childById,
    balanceOf: balanceOf,
    scoreAt: scoreAt,
    progressOf: progressOf,
    goalsOf: goalsOf,
    activeGifts: activeGifts,
    penaltiesOf: penaltiesOf,
    penaltyLogsOf: penaltyLogsOf,
    penaltySummary: penaltySummary,
    stockLeft: stockLeft,
    streakOf: streakOf,
    childStats: childStats,
    recomputeBonuses: recomputeBonuses,
    applyOp: applyOp,
    replay: replay,
    findGoal: findGoal,
    findGift: findGift,
    findPenalty: findPenalty,
    nextGiftHint: nextGiftHint,
    isValidId: isValidId
  };
})(typeof window !== "undefined" ? window : globalThis);
