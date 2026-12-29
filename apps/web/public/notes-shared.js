"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = (typeof window !== "undefined" && window._t) || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (typeof window !== "undefined" && window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (typeof window !== "undefined" && window.i18n ? window.i18n.intl() : "zh-CN");
// Shared note references remain usable without loading the notes page.
// No data reads, timers or listeners run while this file is evaluated.

// 日历、日程文案与「记于」时间的显示时区：中文界面统一按北京时间（UTC+8，中国不实行夏令时）；
// 英文界面跟随设备时区（v4.36 · 日程时区：带时刻的日程各设备按本机时间显示，夏令时由 Intl 处理）。
const NOTE_PLATFORM_TIME_ZONE = "Asia/Shanghai";
const NOTE_BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
/** 当前显示时区：i18n.js 给的（中文 = 北京时间），英文没给就用设备时区。 */
function noteZone() {
  const z = typeof window !== "undefined" && window.i18n && typeof window.i18n.timeZone === "function" ? window.i18n.timeZone() : NOTE_PLATFORM_TIME_ZONE;
  if (z) return z;
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || NOTE_PLATFORM_TIME_ZONE; } catch { return NOTE_PLATFORM_TIME_ZONE; }
}
const NOTE_ZONE_FORMATTERS = new Map();
const NOTE_WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function noteZoneFormatter(zone) {
  let fmt = NOTE_ZONE_FORMATTERS.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
    NOTE_ZONE_FORMATTERS.set(zone, fmt);
  }
  return fmt;
}
/** 显示时区的墙上时间 → 绝对时刻（月、日可越界；夏令时跳过的一小时落到跳变之后，重复的一小时取第一次）。与服务端 zoneWallMs 同口径。 */
function noteZoneWallMs(year, month, day, hour = 0, minute = 0, second = 0) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const zone = noteZone();
  if (zone === NOTE_PLATFORM_TIME_ZONE) return wall - NOTE_BEIJING_OFFSET_MS;
  const back = (ms) => { const p = noteBeijingParts(ms); return p ? Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) : NaN; };
  const offset = (ms) => back(ms) - Math.floor(ms / 1000) * 1000;
  const first = wall - offset(wall);
  const again = wall - offset(first);
  if (again === first) return first;
  const hits = [first, again].filter((ms) => back(ms) === wall).sort((a, b) => a - b);
  return hits.length ? hits[0] : Math.max(first, again);
}


function noteValid(iso) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}

/** 绝对时刻 → 显示时区墙上时间的字段（名字沿用旧称；中文界面就是北京时间）。 */
function noteBeijingParts(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return null;
  const zone = noteZone();
  if (zone === NOTE_PLATFORM_TIME_ZONE) {
    const b = new Date(d.getTime() + NOTE_BEIJING_OFFSET_MS);
    return { year: b.getUTCFullYear(), month: b.getUTCMonth() + 1, day: b.getUTCDate(), hour: b.getUTCHours(), minute: b.getUTCMinutes(), second: b.getUTCSeconds(), weekday: b.getUTCDay() };
  }
  const p = Object.fromEntries(noteZoneFormatter(zone).formatToParts(d).map((x) => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour % 24, minute: +p.minute, second: +p.second, weekday: NOTE_WEEKDAY_INDEX[p.weekday] ?? 0 };
}

/** 北京日期键 YYYY-MM-DD。 */
function noteBeijingDateKey(value) {
  const p = noteBeijingParts(value);
  const pad = (n) => String(n).padStart(2, "0");
  return p ? `${p.year}-${pad(p.month)}-${pad(p.day)}` : "";
}

/** 北京时间的「YYYY-MM-DD HH:mm」；非法时间返回空串。 */
function noteBeijingStamp(value) {
  const p = noteBeijingParts(value);
  const pad = (n) => String(n).padStart(2, "0");
  return p ? `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}` : "";
}


function noteStamp(iso) {
  const d = noteValid(iso);
  if (!d) return iso || "";
  return noteBeijingStamp(d);
}

// ───── 农历（v3.110）：与 apps/web/src/lunar.ts 同一套算法，结果由 test/lunar.test.ts 对照 ─────
// 用运行时自带的 Intl（chinese 历法）逐月定位初一；公历日一律按 YYYY-MM-DD 的 UTC 日序号运算，不受本机时区影响。
const NOTE_LUNAR_DAY_MS = 86400000;
const NOTE_LUNAR_SEED = Date.UTC(1900, 0, 1) / NOTE_LUNAR_DAY_MS;
const NOTE_LUNAR_MAX = 1200;
const NOTE_LUNAR_CYCLES = 700;
const NOTE_LUNAR_NEVER = "9999-12-31";
const NOTE_LUNAR_MONTHS = ["正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "冬", "腊"]; // i18n-ok: 农历只在中文界面显示
const NOTE_LUNAR_DAYS = ["初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十", "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十", "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十"]; // i18n-ok: 农历只在中文界面显示
let noteLunarFormatter = null;
const noteLunarMonths = [];
const noteLunarMonthIndex = new Map();
const noteLunarSequences = new Map();

const noteLunarDayNum = (day) => Date.parse(`${day}T00:00:00Z`) / NOTE_LUNAR_DAY_MS;
const noteLunarDayText = (num) => new Date(num * NOTE_LUNAR_DAY_MS).toISOString().slice(0, 10);

function noteLunarOfNum(num) {
  if (!noteLunarFormatter) noteLunarFormatter = new Intl.DateTimeFormat("en-u-ca-chinese-nu-latn", { timeZone: "UTC", year: "numeric", month: "numeric", day: "numeric" });
  const parts = {};
  for (const p of noteLunarFormatter.formatToParts(new Date(num * NOTE_LUNAR_DAY_MS))) parts[p.type] = p.value;
  const month = String(parts.month);
  return { year: Number(parts.relatedYear), month: parseInt(month, 10), leap: month.endsWith("bis"), day: Number(parts.day) };
}

/** 公历日（YYYY-MM-DD）→ { year, month, leap, day }；运行环境不支持农历历法或日期无效时返回 null。 */
function noteLunarOf(day) {
  const cached = noteLunarOf.cache.get(day);
  if (cached !== undefined) return cached;
  let value = null;
  try {
    const parsed = noteLunarOfNum(noteLunarDayNum(day));
    value = parsed.day >= 1 && Number.isFinite(parsed.month) ? parsed : null;
  } catch { value = null; }
  if (noteLunarOf.cache.size > 800) noteLunarOf.cache.clear();
  noteLunarOf.cache.set(day, value);
  return value;
}
noteLunarOf.cache = new Map();

const noteLunarMonthName = (month, leap) => `${leap ? "闰" : ""}${NOTE_LUNAR_MONTHS[month - 1] || month}月`; // i18n-ok: 农历只在中文界面显示
const noteLunarDayName = (day) => NOTE_LUNAR_DAYS[day - 1] || String(day);

/** 日历格里的小字：初一显示月名（冬月、闰四月），其余显示农历日。 */
// 英文界面不显示农历（中国本地化功能，v4.36 约定英文下隐藏）。
function noteLunarCellText(day) {
  if (noteEn()) return { text: "", month: false };
  const l = noteLunarOf(day);
  if (!l) return { text: "", month: false };
  return l.day === 1 ? { text: noteLunarMonthName(l.month, l.leap), month: true } : { text: noteLunarDayName(l.day), month: false };
}

/** 完整农历：十一月十六（带月名别称：正月 / 冬月 / 腊月）。 */
function noteLunarFullText(day) {
  if (noteEn()) return "";
  const l = noteLunarOf(day);
  return l ? `${noteLunarMonthName(l.month, l.leap)}${noteLunarDayName(l.day)}` : "";
}

function noteLunarPushMonth(start) {
  const d = noteLunarOfNum(start);
  noteLunarMonthIndex.set(`${d.year}-${d.month}${d.leap ? "L" : ""}`, noteLunarMonths.length);
  noteLunarMonths.push({ year: d.year, month: d.month, leap: d.leap, start, length: noteLunarOfNum(start + 29).day === 1 ? 29 : 30 });
}

function noteLunarExtend(num) {
  if (!noteLunarMonths.length) noteLunarPushMonth(NOTE_LUNAR_SEED - (noteLunarOfNum(NOTE_LUNAR_SEED).day - 1));
  for (let last = noteLunarMonths[noteLunarMonths.length - 1]; last.start + last.length <= num; last = noteLunarMonths[noteLunarMonths.length - 1]) noteLunarPushMonth(last.start + last.length);
}

function noteLunarMonthAtIndex(index) {
  while (index >= noteLunarMonths.length) {
    const last = noteLunarMonths[noteLunarMonths.length - 1];
    noteLunarExtend(last.start + last.length);
  }
  return noteLunarMonths[index];
}

function noteLunarMonthAt(num) {
  noteLunarExtend(num);
  let lo = 0, hi = noteLunarMonths.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (noteLunarMonths[mid].start <= num) lo = mid; else hi = mid - 1;
  }
  return lo;
}

function noteLunarFindMonth(year, month, leap) {
  noteLunarExtend(Date.UTC(year + 2, 0, 1) / NOTE_LUNAR_DAY_MS);
  const index = noteLunarMonthIndex.get(`${year}-${month}${leap ? "L" : ""}`);
  return index === undefined ? null : noteLunarMonths[index];
}

const noteLunarMonthDays = (m, days) => [...new Set(days.map((d) => m.start + Math.min(d, m.length) - 1))].sort((a, b) => a - b);

function* noteLunarDays(first, repeat) {
  const from = noteLunarDayNum(first), rule = repeat.lunar, interval = repeat.interval || 1;
  let yielded = 0;
  if (repeat.freq === "yearly") {
    const cycle = (year) => { const m = noteLunarFindMonth(year, rule.month, rule.leap === true); return m ? noteLunarMonthDays(m, rule.days) : []; };
    let year = noteLunarOfNum(from).year;
    for (let guard = 0; guard < NOTE_LUNAR_CYCLES && !cycle(year).some((d) => d >= from); guard++) year++;
    for (let k = 0; k < NOTE_LUNAR_CYCLES; k++, year += interval) {
      for (const d of cycle(year)) {
        if (d < from) continue;
        if (++yielded > NOTE_LUNAR_MAX) return;
        yield noteLunarDayText(d);
      }
    }
    return;
  }
  let index = noteLunarMonthAt(from);
  for (let guard = 0; guard < NOTE_LUNAR_CYCLES && !noteLunarMonthDays(noteLunarMonthAtIndex(index), rule.days).some((d) => d >= from); guard++) index++;
  for (let k = 0; k < NOTE_LUNAR_CYCLES; k++, index += interval) {
    for (const d of noteLunarMonthDays(noteLunarMonthAtIndex(index), rule.days)) {
      if (d < from) continue;
      if (++yielded > NOTE_LUNAR_MAX) return;
      yield noteLunarDayText(d);
    }
  }
}

/** 第 index 次（从 0 开始）发生的公历日；没有这一次或运行环境不支持农历历法时返回哨兵日期 9999-12-31。 */
function noteLunarRepeatDay(first, repeat, index) {
  if (!repeat || !repeat.lunar) return NOTE_LUNAR_NEVER;
  const key = `${first}|${repeat.freq}|${repeat.interval || 1}|${JSON.stringify(repeat.lunar)}`;
  let seq = noteLunarSequences.get(key);
  if (!seq) {
    if (noteLunarSequences.size >= 64) noteLunarSequences.delete(noteLunarSequences.keys().next().value);
    seq = { gen: noteLunarDays(first, repeat), days: [], done: false };
    noteLunarSequences.set(key, seq);
  }
  try {
    while (!seq.done && seq.days.length <= index) {
      const next = seq.gen.next();
      if (next.done) seq.done = true; else seq.days.push(next.value);
    }
  } catch { seq.done = true; }
  return seq.days[index] || NOTE_LUNAR_NEVER;
}

/** 农历周期规则的文案：每年冬月十五 / 每月初一、十五 / 每年闰六月初一。 */
function noteLunarRepeatText(repeat) {
  if (noteEn()) return repeat.freq === "monthly" ? _t("每月（农历）") : _t("每年（农历）");
  const rule = repeat.lunar, interval = repeat.interval || 1;
  const days = rule.days.map(noteLunarDayName).join("、");
  if (repeat.freq === "monthly") return interval === 1 ? `每月${days}` : `每 ${interval} 个月的${days}`; // i18n-ok: 农历只在中文界面显示
  const date = `${noteLunarMonthName(rule.month, rule.leap === true)}${days}`;
  return interval === 1 ? `每年${date}` : `每 ${interval} 年的${date}`; // i18n-ok: 农历只在中文界面显示
}

const NOTE_REPEAT_WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"]; // i18n-ok: 中文星期字，英文走 NOTE_WEEKDAY_EN

/* 多语言（v4.36 · P2 3a）：日期、星期按界面语言写；中文保持「10 月 1 日」「周一」，英文写 Oct 1、Mon。 */
const noteEn = () => !!(typeof window !== "undefined" && window.i18n && typeof window.i18n.locale === "function" && window.i18n.locale() === "en");
const NOTE_WEEKDAY_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const NOTE_MONTH_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 「10 月 1 日」/ Oct 1 */
function noteMonthDayText(month, day) { return noteEn() ? `${NOTE_MONTH_EN[month - 1]} ${day}` : `${month} 月 ${day} 日`; } // i18n-ok: 中文日期格式
/** 同一个月里后面的日子：「12 日」/ 12 */
function noteDayOnlyText(day) { return noteEn() ? String(day) : `${day} 日`; } // i18n-ok: 中文日期格式
/** 「周一」/ Mon（0 = 周日） */
function noteWeekdayText(weekday) { return noteEn() ? NOTE_WEEKDAY_EN[weekday] : `周${NOTE_REPEAT_WEEKDAYS[weekday]}`; } // i18n-ok: 中文星期格式

/** 周期规则的文案：每周五 / 每天 / 每月 11 日 / 每年 10 月 1 日，以及 until / count 后缀。 */
function noteRepeatInfo(schedule) {
  const repeat = schedule && schedule.repeat;
  if (!repeat) return null;
  const anchor = schedule.start || schedule.end;
  let parts = null;
  if (schedule.allDay) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anchor || "");
    if (m) parts = { year: +m[1], month: +m[2], day: +m[3], weekday: new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay() };
  } else if (anchor) parts = noteBeijingParts(anchor);
  if (!parts) return null;
  const interval = repeat.interval || 1;
  const weekday = noteWeekdayText(parts.weekday);
  const date = noteMonthDayText(parts.month, parts.day);
  let text;
  if (repeat.lunar) text = noteLunarRepeatText(repeat);
  else if (repeat.freq === "daily") text = interval === 1 ? _t("每天") : _t("每 {interval} 天", { interval });
  else if (repeat.freq === "weekly" && noteRepeatByDayOffsets(repeat).length) {
    const days = noteRepeatByDayText(repeat);
    text = interval === 1 ? days.every : _t("每 {interval} 周的{list}", { interval, list: days.list });
  }
  else if (repeat.freq === "weekly") text = interval === 1 ? _t("每{weekday}", { weekday }) : _t("每 {interval} 周（{weekday}）", { interval, weekday });
  else if (repeat.freq === "monthly") text = interval === 1 ? _t("每月 {day} 日", { day: parts.day }) : _t("每 {interval} 个月的 {day} 日", { interval, day: parts.day });
  else text = interval === 1 ? _t("每年 {date}", { date }) : _t("每 {interval} 年的 {date}", { interval, date });
  let suffix = "";
  if (repeat.until) {
    let u = null;
    if (schedule.allDay) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(repeat.until);
      if (m) u = { month: +m[2], day: +m[3] };
    } else u = noteBeijingParts(repeat.until);
    if (u) suffix = _t("，至 {date}", { date: noteMonthDayText(u.month, u.day) });
  }
  if (!suffix && repeat.count) suffix = _t("，共 {count} 次", { count: repeat.count });
  return { text, suffix };
}

/** 周期日程的摘要：用「每周五 20:30 前」代替一次性的日期，后面带结束条件。 */
function noteRepeatScheduleLabel(schedule) {
  const info = noteRepeatInfo(schedule);
  if (!info) return "";
  const p = (n) => String(n).padStart(2, "0");
  const clock = (parts) => `${p(parts.hour)}:${p(parts.minute)}`;
  if (schedule.allDay) {
    if (!schedule.start && schedule.end) return _t("{text} 截止{suffix}", { text: info.text, suffix: info.suffix });
    return _t("{text} 全天{suffix}", { text: info.text, suffix: info.suffix });
  }
  if (!schedule.start && schedule.end) {
    const ep = noteBeijingParts(schedule.end);
    return ep ? _t("{text} {v2} 前{suffix}", { text: info.text, v2: clock(ep), suffix: info.suffix }) : `${info.text}${info.suffix}`;
  }
  const sp = schedule.start ? noteBeijingParts(schedule.start) : null;
  const ep = schedule.end ? noteBeijingParts(schedule.end) : null;
  if (sp && ep) return `${info.text} ${clock(sp)}–${clock(ep)}${info.suffix}`;
  if (sp) return _t("{text} {v2} 起{suffix}", { text: info.text, v2: clock(sp), suffix: info.suffix });
  return `${info.text}${info.suffix}`;
}

const NOTE_REPEAT_BYDAY = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

/** byDay → 周一 = 0 的偏移，排序去重；没有 byDay 返回空数组。 */
function noteRepeatByDayOffsets(repeat) {
  const list = repeat && Array.isArray(repeat.byDay) ? repeat.byDay : [];
  return [...new Set(list.map((day) => NOTE_REPEAT_BYDAY.indexOf(day)).filter((o) => o >= 0))].sort((a, b) => a - b);
}

/** byDay 的文案：工作日 / 周末 / 一、三、五；every 是「每…」整句，list 用在「每 2 周的…」。 */
function noteRepeatByDayText(repeat) {
  const offsets = noteRepeatByDayOffsets(repeat);
  const key = offsets.join("");
  if (key === "0123456") return { every: _t("每天"), list: _t("每天") };
  if (key === "01234") return { every: _t("工作日"), list: _t("工作日") };
  if (key === "56") return { every: _t("每周末"), list: _t("周末") };
  const list = noteEn() ? offsets.map((o) => NOTE_WEEKDAY_EN[(o + 1) % 7]).join(", ") : `周${offsets.map((o) => NOTE_REPEAT_WEEKDAYS[(o + 1) % 7]).join("、")}`; // i18n-ok: 中文星期格式
  return { every: _t("每{weekday}", { weekday: list }), list };
}

/** 北京日期（年 / 月 / 日）是周几，周一 = 0。 */
function noteRepeatWeekdayOffset(year, month, day) {
  return (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
}

/** 每周 + byDay 的第 n 次相对第一次所在日期的天数差；与 calendar.ts 的 byDayDelta 同一套算法。 */
function noteRepeatByDayDelta(year, month, day, repeat, n) {
  const offsets = noteRepeatByDayOffsets(repeat);
  const a = noteRepeatWeekdayOffset(year, month, day);
  const firstWeek = offsets.filter((o) => o >= a);
  if (n < firstWeek.length) return firstWeek[n] - a;
  const m = n - firstWeek.length;
  return 7 * (repeat.interval || 1) * (1 + Math.floor(m / offsets.length)) + offsets[m % offsets.length] - a;
}

/** 显示时区某天的零点（YYYY-MM-DD）。 */
function noteRepeatDayStart(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || "");
  return m ? noteZoneWallMs(+m[1], +m[2], +m[3]) : NaN;
}

/** 第 index 次（从 0 开始）的全天日期：按第一次的北京日期推进。 */
function noteRepeatDay(anchorDay, repeat, index) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anchorDay || "");
  if (!m) return "";
  const year = +m[1], month = +m[2], day = +m[3];
  if (repeat.lunar) return noteLunarRepeatDay(anchorDay, repeat, index);
  if (noteRepeatByDayOffsets(repeat).length) return new Date(Date.UTC(year, month - 1, day + noteRepeatByDayDelta(year, month, day, repeat, index))).toISOString().slice(0, 10);
  const step = (repeat.interval || 1) * index;
  if (repeat.freq === "daily" || repeat.freq === "weekly") {
    const shifted = new Date(Date.UTC(year, month - 1, day + (repeat.freq === "daily" ? step : 7 * step)));
    return shifted.toISOString().slice(0, 10);
  }
  const total = year * 12 + (month - 1) + (repeat.freq === "monthly" ? step : 12 * step);
  const y = Math.floor(total / 12), mo = total - y * 12;
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return `${String(y).padStart(4, "0")}-${String(mo + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** 第 index 次的绝对时刻：按第一次在显示时区的墙上时间推进（跨夏令时仍是同一个钟点）。 */
function noteRepeatInstant(anchorMs, repeat, index) {
  const parts = noteBeijingParts(anchorMs);
  if (!parts) return NaN;
  const step = (repeat.interval || 1) * index;
  const at = (year, month, day) => noteZoneWallMs(year, month, day, parts.hour, parts.minute, 0);
  if (repeat.lunar) {
    const pad = (n) => String(n).padStart(2, "0");
    const day = noteLunarRepeatDay(`${String(parts.year).padStart(4, "0")}-${pad(parts.month)}-${pad(parts.day)}`, repeat, index);
    const [ly, lm, ld] = day.split("-").map(Number);
    return noteZoneWallMs(ly, lm, ld, parts.hour, parts.minute, 0);
  }
  if (noteRepeatByDayOffsets(repeat).length) return at(parts.year, parts.month, parts.day + noteRepeatByDayDelta(parts.year, parts.month, parts.day, repeat, index));
  if (repeat.freq === "daily") return at(parts.year, parts.month, parts.day + step);
  if (repeat.freq === "weekly") return at(parts.year, parts.month, parts.day + 7 * step);
  const total = parts.year * 12 + (parts.month - 1) + (repeat.freq === "monthly" ? step : 12 * step);
  const y = Math.floor(total / 12), m = total - y * 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return at(y, m + 1, Math.min(parts.day, last));
}

/** 周期日程最后一次结束时刻；一直重复时返回 null（永不过期）。 */
function noteRepeatLastEnd(schedule) {
  const repeat = schedule && schedule.repeat;
  if (!repeat || (!repeat.until && !repeat.count)) return null;
  const anchorValue = schedule.start || schedule.end;
  if (schedule.allDay) {
    const first = /^\d{4}-\d{2}-\d{2}$/.test(anchorValue || "") ? anchorValue : "";
    if (!first) return null;
    const startDay = /^\d{4}-\d{2}-\d{2}$/.test(schedule.start || "") ? schedule.start : "";
    const endDay = /^\d{4}-\d{2}-\d{2}$/.test(schedule.end || "") ? schedule.end : "";
    const span = startDay && endDay && endDay >= startDay ? Math.round((Date.parse(`${endDay}T00:00:00Z`) - Date.parse(`${startDay}T00:00:00Z`)) / 86400000) + 1 : 1;
    let last = repeat.count ? repeat.count - 1 : -1;
    if (!repeat.count) for (let i = 0; i < 20000; i++) {
      if (noteRepeatDay(first, repeat, i) > repeat.until) break;
      last = i;
    }
    return last < 0 ? null : noteRepeatDayStart(noteRepeatDay(first, repeat, last)) + Math.max(1, span) * 86400000;
  }
  const start = Date.parse(schedule.start || ""), end = Date.parse(schedule.end || "");
  const hasStart = Number.isFinite(start), hasEnd = Number.isFinite(end);
  if (!hasStart && !hasEnd) return null;
  const anchor = hasStart ? start : end;
  const duration = hasStart && hasEnd && end > start ? end - start : 3600000;
  const until = repeat.until ? (/^\d{4}-\d{2}-\d{2}$/.test(repeat.until) ? noteRepeatDayStart(repeat.until) + 86400000 - 1 : Date.parse(repeat.until)) : NaN;
  let last = repeat.count ? repeat.count - 1 : -1;
  if (!repeat.count) for (let i = 0; i < 20000; i++) {
    if (noteRepeatInstant(anchor, repeat, i) > until) break;
    last = i;
  }
  if (last < 0) return null;
  const at = noteRepeatInstant(anchor, repeat, last);
  return hasStart ? at + duration : at;
}

/** 待办日程摘要：有开始显示起止，只有结束显示截止，多天重复时把日子列在一起。会话详情与待办页共用。 */
function noteScheduleLabel(schedule) {
  if (!schedule) return "";
  if (schedule.repeat) {
    const label = noteRepeatScheduleLabel(schedule);
    if (label) return label;
  }
  const p = (n) => String(n).padStart(2, "0");
  const day = (parts) => noteMonthDayText(parts.month, parts.day);
  const clock = (parts) => `${p(parts.hour)}:${p(parts.minute)}`;
  // 同一个月时后面的日子只写「12 日」：11 月 11 日、12 日 19:00 起
  const dayList = (list) => {
    const first = list[0];
    const sameMonth = list.every((d) => d.year === first.year && d.month === first.month);
    return list.map((d, i) => (i && sameMonth ? noteDayOnlyText(d.day) : day(d))).join(_t("、"));
  };
  if (schedule.allDay) {
    // 全天日程存的是 YYYY-MM-DD：按本地日期容器读，不能当 UTC 零点（会差一天或带出 08:00）。
    const local = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
    const wallDay = (d) => noteMonthDayText(d.getMonth() + 1, d.getDate());
    const wallList = (list) => {
      const first = list[0];
      const sameMonth = list.every((d) => d.getFullYear() === first.getFullYear() && d.getMonth() === first.getMonth());
      return list.map((d, i) => (i && sameMonth ? noteDayOnlyText(d.getDate()) : wallDay(d))).join(_t("、"));
    };
    const s = local(schedule.start), e = local(schedule.end);
    const unique = (list) => [...new Map(list.map((d) => [d.getTime(), d])).values()].sort((a, b) => a - b);
    const rangeEnd = s && e && e.getTime() > s.getTime() ? e : null;
    const extras = unique((schedule.repeats || []).map(local).filter((d) => d
      && (!s || d.getTime() !== s.getTime())
      && (!rangeEnd || d.getTime() < s.getTime() || d.getTime() > rangeEnd.getTime())));
    if (rangeEnd) return [`${wallDay(s)}–${wallDay(rangeEnd)}`, ...extras.map(wallDay)].join(_t("、"));
    if (s) return extras.length ? _t("{v1} 全天", { v1: wallList(unique([s, ...extras])) }) : _t("{v1} 全天", { v1: wallDay(s) });
    if (e) return extras.length ? _t("截止 {date}", { date: `${wallDay(e)}${_t("、")}${wallList(extras)}` }) : _t("截止 {date}", { date: wallDay(e) });
    return "";
  }
  const start = noteValid(schedule.start), end = noteValid(schedule.end);
  const sp = start && noteBeijingParts(start), ep = end && noteBeijingParts(end);
  if (start && end && !(schedule.repeats || []).length) {
    if (noteBeijingDateKey(start) !== noteBeijingDateKey(end)) return `${day(sp)} ${clock(sp)}–${day(ep)} ${clock(ep)}`;
    return `${day(sp)} ${clock(sp)}–${clock(ep)}`;
  }
  if (start) {
    // 不相邻的几天：11 月 11 日、12 日 19:00 起（有结束时间就写出每次的时段）。
    const dates = [{ ms: start.getTime(), parts: sp }];
    for (const raw of schedule.repeats || []) {
      const d = noteValid(raw);
      if (d && d.getTime() > start.getTime()) dates.push({ ms: d.getTime(), parts: noteBeijingParts(d) });
    }
    dates.sort((a, b) => a.ms - b.ms);
    return `${dayList(dates.map((d) => d.parts))} ${clock(sp)}${end ? `–${clock(ep)}` : _t(" 起")}`;
  }
  if (end) return _t("截止 {v1} {v2}", { v1: day(ep), v2: clock(ep) });
  return "";
}


/* --------------------------------- 图片 --------------------------------- */

function noteImageUrl(image, thumbnail) {
  return `/api/notes/images/${encodeURIComponent(image.id)}${thumbnail ? "?thumbnail=1" : ""}`;
}


/** 统一入口：有缩放查看器就用它（可左右切换），否则退回老式对话框 */
function noteOpenImages(items, index) {
  const list = (items || []).filter((it) => it && it.src);
  if (!list.length) return;
  const i = Math.min(Math.max(0, index | 0), list.length - 1);
  if (typeof openImageZoom === "function") { openImageZoom(list, i); return; }
  const item = list[i];
  const dialog = h("dialog", {
    class: "rt-image-dialog", "aria-label": item.name,
    onclick: (ev) => { if (ev.target === dialog) dialog.close(); },
    onclose: () => dialog.remove()
  },
    h("button", { type: "button", class: "btn", onclick: () => dialog.close(), "aria-label": _t("关闭图片预览") }, _t("关闭")),
    h("p", {}, item.name),
    h("img", { src: item.src, alt: item.name }));
  document.body.append(dialog);
  dialog.showModal();
}


/** 记录里的图片：和对话附件同款卡片（缩略图 + 文件名，点开看大图） */
function noteImageStrip(images) {
  if (!images || !images.length) return null;
  const view = images.map((image) => ({ src: noteImageUrl(image), name: image.name }));
  return h("div", { class: "note-images rt-attachment-strip" }, view.map((entry, index) =>
    h("button", { type: "button", class: "rt-attachment-card", "aria-label": _t("查看图片 {name}", { name: entry.name }), onclick: () => noteOpenImages(view, index) },
      h("img", { src: noteImageUrl(images[index], true), alt: entry.name, loading: "lazy" }),
      h("span", { class: "rt-attachment-name" }, entry.name),
      h("span", { class: "small muted" }, noteFileSize(images[index].byteSize)))));
}


function noteFileSize(bytes) {
  const n = Number(bytes) || 0;
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.ceil(n / 1024))} KB`;
}

function noteDocumentUrl(doc, download) {
  return `/api/notes/documents/${encodeURIComponent(doc.id)}${download ? "?download=1" : ""}`;
}

/** 记录里的文档附件：粘贴的长文本按 Markdown 存在服务端，正文只留摘要，点卡片看带格式的全文 */
function noteDocumentStrip(documents) {
  if (!documents || !documents.length) return null;
  return h("div", { class: "note-documents rt-attachment-strip" }, documents.map((doc) =>
    h("button", { type: "button", class: "rt-attachment-card note-document-card", "aria-label": _t("查看文档附件 {name}", { name: doc.name }), onclick: (ev) => void notePreviewDocument(doc, {}, ev.currentTarget) },
      h("span", { class: "note-document-icon", "aria-hidden": "true" }, "📄"),
      h("span", { class: "rt-attachment-name" }, doc.name),
      h("span", { class: "small muted" }, _t("Markdown · {v1} 字", { v1: Number(doc.chars) || 0 })))));
}

/* ------------------------------ 文档附件：走平台统一 Markdown 预览器 ------------------------------ */

/** 文档附件预览：拉起平台统一的 Markdown 预览器（支持基本格式、图片、流程图、原文切换、复制全文与下载 .md） */
async function notePreviewDocument(doc, options = {}, trigger = null) {
  const name = doc?.name || options.name || _t("文档附件");
  const localText = typeof options.text === "string" ? options.text : "";
  const chars = Number(doc?.chars || options.chars) || 0;
  const metaText = chars ? _t("Markdown 文档 · {chars} 字", { chars }) : _t("Markdown 文档");
  if (typeof openMarkdownPreview !== "function") return;
  return openMarkdownPreview({
    name,
    subtitle: `${name.replace(/\.md$/i, "")}.md`,
    initialMeta: metaText,
    metaTitle: _t("待办文档附件"),
    sourceKind: "note-document",
    copyMode: "content",
    copyLabel: _t("复制全文"),
    download: doc?.id ? { href: noteDocumentUrl(doc, true), filename: `${name.replace(/\.md$/i, "")}.md`, label: _t("下载"), title: _t("下载 .md"), ariaLabel: _t("下载 .md") } : null,
    ...(localText || !doc?.id ? { initialText: localText } : {
      load: async () => {
        const res = await fetch(noteDocumentUrl(doc), { credentials: "same-origin" });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload?.error || _t("文档读取失败"));
        }
        const text = await res.text();
        const count = chars || [...text].length;
        return { mode: "text", name, text, size: doc?.byteSize, metaText: count ? _t("Markdown 文档 · {count} 字", { count }) : _t("Markdown 文档") };
      }
    })
  }, trigger);
}


/** 「每 90 天」这种周期说法；没给周期只说明还差日期。 */
function notePendingRepeatText(pending) {
  const repeat = pending && pending.repeat;
  if (!repeat) return "";
  if (repeat.lunar) return repeat.freq === "yearly" ? _t("每年（农历）") : _t("每月（农历）");
  const interval = repeat.interval || 1;
  // 整句做词条：英文的单复数和语序跟中文对不上，不能拼「每」+ 单位
  const freq = ["daily", "weekly", "monthly", "yearly"].includes(repeat.freq) ? repeat.freq : "daily";
  if (interval === 1) return { daily: _t("每天"), weekly: _t("每周"), monthly: _t("每月"), yearly: _t("每年") }[freq];
  return { daily: _t("每 {interval} 天", { interval }), weekly: _t("每 {interval} 周", { interval }), monthly: _t("每 {interval} 个月", { interval }), yearly: _t("每 {interval} 年", { interval }) }[freq];
}

/** 这条待定日程在等什么（一句话）。 */
function notePendingText(pending) {
  if (pending && pending.hint) return pending.hint;
  const every = notePendingRepeatText(pending);
  return every ? _t("{every}一次，还差第一次的日期", { every }) : _t("日程还差一个起算日期");
}

/** 「引用到新会话」的首条消息：标注记下的时间，正文用 markdown 引用块。 */
function noteConversationPrompt(note) {
  const raw = String(note.text || "");
  const quote = raw ? raw.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n") : _t("> （无正文）");
  const parts = [_t("引用待办记录（记于 {v1}）：", { v1: noteStamp(note.createdAt) }), "", quote];
  if (note.schedule) parts.push("", _t("日程：{v1}", { v1: noteScheduleLabel(note.schedule) }));
  // 待定日程也要跟着走：引到会话里时对方知道这是「还差一个起算日期」的日程。
  if (note.schedulePending) parts.push("", _t("日程（待定时间）：{v1}", { v1: notePendingText(note.schedulePending) }));
  if ((note.images || []).length) parts.push("", _t("（这条记录附带的图片见附件）"));
  if ((note.documents || []).length) parts.push("", _t("（这条记录附带的 Markdown 文档：{v1}）", { v1: note.documents.map((d) => _t("{name}（{chars} 字）", { name: d.name, chars: d.chars })).join("、") }));
  return parts.join("\n");
}

/** 「发起对话」：把这条记录引用进新建会话的首条消息；带图就一并复制成新会话附件。
 *  同时把记录 id 交给会话，创建后能在会话详情里显示这条待办并直接标记完成。 */
function noteStartConversation(note) {
  if (typeof rtStartNewSession !== "function") { announce(_t("请到「对话」页新建会话")); return; }
  if (rtStartNewSession(noteConversationPrompt(note), { noteId: note.id }) === false) return;
  if (note.images?.length || note.documents?.length) void noteCopySessionAttachments(note);
}

// 关闭浮层不丢草稿。下载期间换了引用时，旧附件不能进入下一条记录。
async function noteCopySessionAttachments(note) {
  const draft = rtImageDraft("new");
  ui.rt.noteCopyDraft = draft;
  try {
    await noteCopyImages(note.images || []);
    for (const doc of note.documents || []) {
      if (draft !== rtImageDraft("new")) return;
      const res = await fetch(noteDocumentUrl(doc), { credentials: "same-origin" });
      if (!res.ok) throw new Error(_t("文档读取失败"));
      const blob = await res.blob();
      if (draft !== rtImageDraft("new")) return;
      const name = (doc.name || _t("文档")).replace(/\.md$/i, "") + ".md";
      await rtAddImages("new", [new File([blob], name, { type: "text/markdown" })]);
    }
  } catch (error) {
    if (draft === rtImageDraft("new")) announce(error.message || _t("附件上传失败"));
  } finally {
    if (ui.rt.noteCopyDraft === draft) {
      ui.rt.noteCopyDraft = null;
      rtSessionOrb()?.refreshOrb();
    }
  }
}

/** 复制记录里的图片到新会话附件；取不到或运行时不可用就跳过，不影响文字引用。 */
async function noteCopyImages(images, key = "new") {
  if (!images.length || typeof rtAddImages !== "function" || typeof rtImageDraft !== "function") return;
  const draft = rtImageDraft(key);
  const taken = new Set(draft.images.map((i) => `${i.originalName}\u0000${i.byteSize}`));
  const files = [];
  const fresh = images.filter((image) => !taken.has(`${image.name}\u0000${image.byteSize}`));
  // 图片本来就在服务端：先按 id 直接附上，只有没附上的才下载再上传
  const rest = typeof rtAddNoteImages === "function" ? await rtAddNoteImages(key, fresh) : fresh;
  for (const image of rest) {
    try {
      const res = await fetch(noteImageUrl(image), { credentials: "same-origin" });
      if (!res.ok) continue;
      const blob = await res.blob();
      if (!blob.size) continue;
      files.push(new File([blob], image.name || _t("图片"), { type: image.mimeType || blob.type || "image/webp" }));
    } catch { /* 单张失败就跳过 */ }
  }
  if (files.length && rtImageDraft(key).draftId === draft.draftId) await rtAddImages(key, files);
}

// 正文里的网址：与服务端 note-links.ts 的 noteUrlSpans 同一条规则（只认 ASCII 网址字符，
// 紧跟的中文标点 / 汉字不算进网址；收尾的英文标点和没配对的右括号去掉）。
const NOTE_URL_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;
function noteUrlSpans(text) {
  const spans = [];
  for (const match of String(text ?? "").matchAll(NOTE_URL_PATTERN)) {
    let url = match[0];
    for (;;) {
      if (/[.,;:!?'"]$/.test(url)) { url = url.slice(0, -1); continue; }
      const close = url.at(-1);
      if (close === ")" || close === "]") {
        const open = close === ")" ? "(" : "[";
        if (url.split(open).length < url.split(close).length) { url = url.slice(0, -1); continue; }
      }
      break;
    }
    if (url.length <= "https://".length) continue;
    spans.push({ url, start: match.index, end: match.index + url.length });
  }
  return spans;
}

/** 没抓到标题时的短链接：去掉协议和 www.，域名完整保留，路径只留开头（mp.weixin.qq.com/s/tQww0x…）。 */
function noteShortUrl(url) {
  const bare = String(url).replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
  const host = bare.split(/[/?#]/)[0];
  const max = Math.max(26, host.length + 8);
  // 只多出几个字时不截（截掉两个字换一个省略号不划算）
  return bare.length > max + 6 ? `${bare.slice(0, max)}…` : bare;
}

// h() 只建 HTML 元素：图标按图钉的做法用 innerHTML 写进真正的 SVG。
const NOTE_LINK_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" focusable="false"><path d="M6.6 9.4a2.6 2.6 0 0 0 3.7 0l2.3-2.3a2.6 2.6 0 0 0-3.7-3.7l-.9.9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M9.4 6.6a2.6 2.6 0 0 0-3.7 0L3.4 8.9a2.6 2.6 0 0 0 3.7 3.7l.9-.9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

/**
 * 正文按网址切段：{ text } 是普通文字，{ url, label, titled } 是网址（抓到标题 label 就是标题，否则是短链接）。
 * 手机笔记页（notes.js）和电脑端会话桌面（rt-desk.js）共用。
 */
function noteLinkSegments(text, linkTitles) {
  const source = String(text ?? "");
  const titles = linkTitles && typeof linkTitles === "object" ? linkTitles : {};
  const out = [];
  let at = 0;
  for (const span of noteUrlSpans(source)) {
    if (span.start > at) out.push({ text: source.slice(at, span.start) });
    const title = Object.prototype.hasOwnProperty.call(titles, span.url) && typeof titles[span.url] === "string" ? titles[span.url].trim() : "";
    out.push({ url: span.url, label: title || noteShortUrl(span.url), titled: !!title });
    at = span.end;
  }
  if (at < source.length || !out.length) out.push({ text: source.slice(at) });
  return out;
}
