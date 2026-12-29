/**
 * 实例级「日程时区」（v4.36 多语言 · P2 3a）。
 *
 * 待办 / 日程在服务端按这个时区算：周期日程的墙上时间、全天日程、提醒时刻、「今天」边界、AI 解析相对时间。
 * - 完整实例默认北京时间（现状不变）；
 * - 公开版第一次有英文界面的设备进来时，默认取这台设备的时区（source = device）；
 * - 用户在「设置 → 语言」里改过（source = user）之后，设备上报不再覆盖。
 * 平台自己的定时任务（每晚统计、排序等）仍按北京时间，不读这里。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PLATFORM_TIME_ZONE, validTimeZone } from "./platform-time.js";

export type ScheduleTimeZoneSource = "default" | "device" | "user";
export interface ScheduleTimeZoneState { timeZone: string; source: ScheduleTimeZoneSource; updatedAt?: string }

let current: ScheduleTimeZoneState = { timeZone: PLATFORM_TIME_ZONE, source: "default" };
let file: string | undefined;

/** 当前实例的日程时区；没装载过（测试、工具脚本）就是北京时间。 */
export function scheduleTimeZone(): string {
  return current.timeZone;
}

export function scheduleTimeZoneState(): ScheduleTimeZoneState {
  return { ...current };
}

/** 启动时从数据目录读一次；文件坏了或时区名不合法都退回默认。 */
export function loadScheduleTimeZone(path: string): ScheduleTimeZoneState {
  file = path;
  current = { timeZone: PLATFORM_TIME_ZONE, source: "default" };
  try {
    if (existsSync(path)) {
      const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<ScheduleTimeZoneState>;
      const zone = validTimeZone(raw.timeZone);
      if (zone && (raw.source === "device" || raw.source === "user")) current = { timeZone: zone, source: raw.source, ...(raw.updatedAt ? { updatedAt: raw.updatedAt } : {}) };
    }
  } catch { /* 坏文件按默认处理，下次保存覆盖 */ }
  return scheduleTimeZoneState();
}

function save(): void {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(current, null, 2)}\n`);
  renameSync(tmp, file);
}

/** 用户在设置页手动选的时区。 */
export function setScheduleTimeZone(value: unknown, now: Date = new Date()): ScheduleTimeZoneState {
  const zone = validTimeZone(value);
  if (!zone) throw Object.assign(new Error("invalid time zone"), { status: 400 });
  current = { timeZone: zone, source: "user", updatedAt: now.toISOString() };
  save();
  return scheduleTimeZoneState();
}

/**
 * 设备上报自己的时区：只有公开版、英文界面、还没定过时区（source = default）时才采用。
 * 返回是否采用了。
 */
export function adoptDeviceTimeZone(value: unknown, opts: { edition: "full" | "homebrew"; locale: unknown }, now: Date = new Date()): boolean {
  if (opts.edition !== "homebrew" || opts.locale !== "en" || current.source !== "default") return false;
  const zone = validTimeZone(value);
  if (!zone) return false;
  current = { timeZone: zone, source: "device", updatedAt: now.toISOString() };
  save();
  return true;
}

/** 仅测试用：直接设定当前时区（不落盘）。 */
export function setScheduleTimeZoneForTest(zone: string | undefined): void {
  current = { timeZone: zone ?? PLATFORM_TIME_ZONE, source: zone ? "user" : "default" };
  file = undefined;
}
