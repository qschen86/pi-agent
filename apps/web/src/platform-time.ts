/**
 * 平台统一时间口径：日历、定时任务和「新建日程」的时间都以北京时间为准。
 *
 * 中国不实行夏令时，固定 UTC+8；不依赖宿主机或浏览器所在时区。
 * Google / iCloud 事件仍按各自的时区解析成绝对时刻，展示时再换算到北京时间。
 */
export const PLATFORM_TIME_ZONE = "Asia/Shanghai";
export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface BeijingParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = 周日 … 6 = 周六 */
  weekday: number;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** 绝对时刻 → 北京时间墙上时间的各字段（用 UTC 字段承载，避免再受本机时区影响）。 */
export function beijingParts(value: Date | number | string = new Date()): BeijingParts | null {
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + BEIJING_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    weekday: d.getUTCDay()
  };
}

/** 北京日期键 YYYY-MM-DD（例如把 UTC 2026-10-22T16:00Z 归到北京 2026-10-23）。 */
export function beijingDateKey(value: Date | number | string = new Date()): string {
  const parts = beijingParts(value);
  return parts ? `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}` : "";
}

/** 「记于 2026-10-19 09:35」这类北京时间戳，与待办页 noteStamp 同格式。 */
export function beijingStamp(value: Date | number | string): string {
  const parts = beijingParts(value);
  return parts ? `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(parts.minute)}` : "";
}

/** 某天的北京时间零点对应的绝对时刻；用于全天日程 / 截止时间比较。 */
export function beijingDayStartMs(day: string): number {
  return Date.parse(`${day}T00:00:00+08:00`);
}

/** 北京时间「今天」的 hour:minute 对应的绝对时刻。 */
export function beijingRunToday(now: Date, hour: number, minute = 0): Date {
  const shifted = new Date(now.getTime() + BEIJING_OFFSET_MS);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), hour, minute, 0, 0) - BEIJING_OFFSET_MS);
}

/** 下一次北京时间 hour:minute；已经过点就排到第二天（正好到点也算下一天，避免重复触发）。 */
export function nextBeijingRunAt(now: Date = new Date(), hour = 3, minute = 0): Date {
  const today = beijingRunToday(now, hour, minute);
  if (today.getTime() > now.getTime()) return today;
  return new Date(today.getTime() + 86_400_000);
}

/*
 * ───── 任意 IANA 时区（v4.36 多语言 · 日程时区）─────
 * 待办 / 日程的「实例日程时区」可以不是北京时间（公开版英文默认首次进入设备的时区）。
 * 这些函数按时区换算墙上时间，处理夏令时；时区是 Asia/Shanghai 时走固定 UTC+8 的快速路径，结果与上面的北京函数一致。
 */
export type ZoneParts = BeijingParts;

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();
function zoneFormatter(zone: string): Intl.DateTimeFormat {
  let fmt = zoneFormatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
    zoneFormatters.set(zone, fmt);
  }
  return fmt;
}
const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** 合法的 IANA 时区名；不合法返回 undefined。 */
export function validTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string" || !value || value.length > 64) return undefined;
  try { return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone; } catch { return undefined; }
}

/** 绝对时刻 → 某时区墙上时间的各字段。 */
export function zoneParts(value: Date | number | string, zone: string): ZoneParts | null {
  if (zone === PLATFORM_TIME_ZONE) return beijingParts(value);
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const p = Object.fromEntries(zoneFormatter(zone).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour) % 24, minute: Number(p.minute), second: Number(p.second), weekday: WEEKDAY_INDEX[p.weekday ?? ""] ?? 0 };
}

/** 某时区在这一刻相对 UTC 的偏移（毫秒，东八区为 +8h）。 */
export function zoneOffsetMs(ms: number, zone: string): number {
  if (zone === PLATFORM_TIME_ZONE) return BEIJING_OFFSET_MS;
  const p = zoneParts(ms, zone);
  if (!p) return 0;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * 某时区的墙上时间 → 绝对时刻。月、日可以越界（Date.UTC 会进位），方便按天 / 月推进。
 * 夏令时：跳过的那一小时（不存在的时刻）落到跳变之后；重复的那一小时取第一次。
 */
export function zoneWallMs(zone: string, year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  if (zone === PLATFORM_TIME_ZONE) return wall - BEIJING_OFFSET_MS;
  const first = wall - zoneOffsetMs(wall, zone);
  const second2 = wall - zoneOffsetMs(first, zone);
  if (second2 === first) return first;
  // 两次猜测不一致：说明跨了夏令时跳变，取较早且换算回来仍是这个墙上时间的那个；都不是（落在跳过的一小时里）就取较晚的。
  const back = (ms: number) => { const p = zoneParts(ms, zone); return p ? Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) : NaN; };
  const hits = [first, second2].filter((ms) => back(ms) === wall).sort((a, b) => a - b);
  return hits[0] ?? Math.max(first, second2);
}

/** 某时区的日期键 YYYY-MM-DD。 */
export function zoneDateKey(value: Date | number | string, zone: string): string {
  const p = zoneParts(value, zone);
  return p ? `${p.year}-${pad2(p.month)}-${pad2(p.day)}` : "";
}

/** 某时区的「YYYY-MM-DD HH:mm」。 */
export function zoneStamp(value: Date | number | string, zone: string): string {
  const p = zoneParts(value, zone);
  return p ? `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}` : "";
}

/** 某时区某天零点对应的绝对时刻（day = YYYY-MM-DD）。 */
export function zoneDayStartMs(day: string, zone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return NaN;
  return zoneWallMs(zone, Number(m[1]), Number(m[2]), Number(m[3]));
}
