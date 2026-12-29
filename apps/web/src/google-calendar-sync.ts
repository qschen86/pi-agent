/**
 * Google 日历双向同步（v4.28）。
 *
 * 三条边界：
 *   1. 只写平台自己建的专用日历「heji日历」，不碰主日历和用户别的日历；
 *   2. 本地日程默认全部推送，没有「同步开关」的逐条勾选；两边都改过时挂起冲突，等用户选；
 *   3. 映射与基线单独存在 `google-sync.json`，笔记本身不加外部字段；丢映射可按
 *      `extendedProperties.private.hejiNoteId` 重建。
 *
 * 事件形态与本地渲染口径保持一致：只有一端时间按 1 小时补（`CALENDAR_DEFAULT_DURATION_MS`），
 * 全天用排他结束日期。重复日程推 RRULE（series 一条）；农历重复 Google 不支持，按实例逐条推。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { scheduleTimeZone } from "./schedule-time-zone.js";
import { dirname, join } from "node:path";
import type { CalendarEvent } from "./calendar.js";
import { noteCalendarEvents, noteEventTitle } from "./calendar.js";
import type { Note, NoteRepeat, NoteSchedule, NoteStore } from "./notes.js";
import type { GoogleCalendarService } from "./google-calendar.js";

const API = "https://www.googleapis.com/calendar/v3";
// 推到 Google 的定时事件按实例「日程时区」（默认北京时间），周期事件在 Google 里也按同一个钟点重复。
const syncTimeZone = () => scheduleTimeZone();
/** 平台上「单独一个日历」的名字；同名日历已存在时直接复用。 */
export const GOOGLE_SYNC_CALENDAR_NAME = "heji日历";
const DAY_MS = 86_400_000;
const MAX_PAGES = 5;
const MAX_PAGE_SIZE = 2500;
/** 农历重复只能逐实例推，限制一次推多少条，避免首次同步把配额打满。 */
const MAX_LUNAR_INSTANCES = 200;

/** 一条事件在两端共有的字段（比较用的是同一份口径）。 */
export interface SyncFields {
  title: string;
  /** 定时事件为 ISO；全天事件为 YYYY-MM-DD */
  start: string;
  /** 全天事件为排他结束日期（与 Google 一致） */
  end: string;
  allDay: boolean;
  description?: string;
  recurrence?: string[];
  /** 提醒提前分钟数（popup） */
  reminders?: number[];
}

export type SyncConflictReason = "both-changed" | "remote-deleted";

export interface SyncConflict {
  reason: SyncConflictReason;
  at: string;
  remote?: SyncFields;
}

/** 一条本地日程 → Google 事件的映射。`key` 为空表示系列主体。 */
export interface SyncItem {
  noteId: string;
  key: string;
  calendarId: string;
  eventId: string;
  etag?: string;
  remoteUpdated?: string;
  baseline: SyncFields;
  conflict?: SyncConflict;
}

interface SyncData {
  version: 1;
  calendarId?: string;
  syncToken?: string;
  items: Record<string, SyncItem>;
  disabledNotes: string[];
  lastSyncAt?: string;
  lastPushAt?: string;
  lastError?: string;
}

export interface GoogleSyncStatus {
  /** 已连接、有写权限且开关打开 */
  available: boolean;
  reason?: string;
  enabled: boolean;
  calendarId?: string;
  calendarName: string;
  /** 已推送的日程条数（农历重复按实例计） */
  items: number;
  conflicts: number;
  lastSyncAt?: string;
  lastPushAt?: string;
  lastError?: string;
}

export interface GoogleSyncConflict {
  noteId: string;
  key: string;
  title: string;
  reason: SyncConflictReason;
  at: string;
  local?: SyncFields;
  remote?: SyncFields;
}

export interface GoogleSyncResult {
  pulled: number;
  created: number;
  updated: number;
  deleted: number;
  conflicts: number;
  skipped: boolean;
  errors: string[];
}

export interface GoogleCalendarSyncOptions {
  /** 与 google-calendar.json 同一个数据目录 */
  dir: string;
  service: GoogleCalendarService;
  notes: Pick<NoteStore, "list" | "get" | "update">;
  now?: () => number;
  /** 远端改动写回本地后通知上层（刷新页面 / 发事件） */
  onChange?: (noteId: string) => void;
}

interface GoogleEvent {
  id?: unknown;
  status?: unknown;
  summary?: unknown;
  etag?: unknown;
  updated?: unknown;
  description?: unknown;
  recurrence?: unknown;
  extendedProperties?: { private?: { hejiNoteId?: unknown } };
  start?: { date?: unknown; dateTime?: unknown };
  end?: { date?: unknown; dateTime?: unknown };
  reminders?: { useDefault?: unknown; overrides?: Array<{ method?: unknown; minutes?: unknown }> };
}

function str(value: unknown, max = 500): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** 平台回跳标记：推上去的 description 末尾带它，比较时先去掉。 */
function backlink(noteId: string): string { return `heji://note/${noteId}`; }

function stripBacklink(description: string): string {
  return description.replace(/\n*heji:\/\/note\/[A-Za-z0-9_-]+\s*$/, "").trim();
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function itemKey(noteId: string, key: string): string { return `${noteId}|${key}`; }

/** 只有日程意义上的记录才进同步：笔记、待定日程（缺起算日）都不推。 */
export function googleSyncEligible(note: Pick<Note, "kind" | "schedule" | "schedulePending">): boolean {
  return note.kind !== "note" && !!note.schedule && !note.schedulePending;
}

function googleMessage(body: unknown, status: number): string {
  const b = body as { error?: { message?: unknown } | string; message?: unknown } | null;
  const message = typeof b?.error === "object" ? str(b.error.message, 300) : typeof b?.error === "string" ? str(b.error, 300) : str(b?.message, 300);
  return message || `Google 日历返回 HTTP ${status}`;
}

/** 两端字段口径统一：定时比时刻，全天比日期；描述去掉回跳标记再比。 */
export function sameSyncFields(a: SyncFields, b: SyncFields): boolean {
  if (a.title !== b.title || a.allDay !== b.allDay) return false;
  if (a.allDay) {
    if (a.start.slice(0, 10) !== b.start.slice(0, 10) || a.end.slice(0, 10) !== b.end.slice(0, 10)) return false;
  } else if (Date.parse(a.start) !== Date.parse(b.start) || Date.parse(a.end) !== Date.parse(b.end)) return false;
  if (stripBacklink(a.description ?? "") !== stripBacklink(b.description ?? "")) return false;
  if ((a.recurrence ?? []).join("|") !== (b.recurrence ?? []).join("|")) return false;
  const ra = [...(a.reminders ?? [])].sort((x, y) => x - y).join(",");
  const rb = [...(b.reminders ?? [])].sort((x, y) => x - y).join(",");
  return ra === rb;
}

/** 平台重复规则 → RRULE。`lunar` 不在这里处理（Google 没有农历规则）。 */
export function googleRrule(repeat: NoteRepeat, allDay: boolean): string | undefined {
  // 农历重复 Google 没有对应规则，调用方按实例逐条推；这里绝不降级成公历规则。
  if (repeat.lunar) return undefined;
  const freq = ({ daily: "DAILY", weekly: "WEEKLY", monthly: "MONTHLY", yearly: "YEARLY" } as const)[repeat.freq];
  if (!freq) return undefined;
  const parts = [`FREQ=${freq}`];
  const interval = repeat.interval ?? 1;
  if (interval > 1) parts.push(`INTERVAL=${interval}`);
  if (repeat.freq === "weekly" && repeat.byDay?.length) parts.push(`BYDAY=${repeat.byDay.join(",")}`);
  if (typeof repeat.count === "number" && repeat.count > 0) parts.push(`COUNT=${repeat.count}`);
  else if (repeat.until) {
    const until = googleUntil(repeat.until, allDay);
    if (until) parts.push(`UNTIL=${until}`);
  }
  return `RRULE:${parts.join(";")}`;
}

function googleUntil(raw: string, allDay: boolean): string | undefined {
  const value = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return allDay ? value.replace(/-/g, "") : `${value.replace(/-/g, "")}T235959Z`;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  if (allDay) return new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** Google 事件 → 两端共有字段。读不懂（缺开始 / 结束）时返回 undefined。 */
export function googleFieldsOf(raw: GoogleEvent, noteId: string): SyncFields | undefined {
  const allDay = !str(raw.start?.dateTime, 100) && !!str(raw.start?.date, 20);
  const start = allDay ? str(raw.start?.date, 20) : str(raw.start?.dateTime, 100);
  const end = allDay ? str(raw.end?.date, 20) : str(raw.end?.dateTime, 100);
  if (!start || !end) return undefined;
  const recurrence = Array.isArray(raw.recurrence) ? raw.recurrence.filter((r): r is string => typeof r === "string") : [];
  const overrides = Array.isArray(raw.reminders?.overrides) ? raw.reminders!.overrides : [];
  const reminders = raw.reminders?.useDefault === false
    ? overrides.flatMap((o) => str(o?.method, 20) === "popup" && typeof o?.minutes === "number" && Number.isFinite(o.minutes) ? [o.minutes] : [])
    : [];
  const description = stripBacklink(str(raw.description, 4000));
  return {
    title: str(raw.summary, 300) || "（无标题）",
    start, end, allDay,
    ...(description ? { description } : {}),
    ...(recurrence.length ? { recurrence } : {}),
    ...(reminders.length ? { reminders: [...new Set(reminders)].sort((a, b) => a - b) } : {})
  };
}

/** 字段 → Google 事件请求体（insert / patch 共用）。 */
export function googleEventBody(fields: SyncFields, noteId: string): Record<string, unknown> {
  const extra = backlink(noteId);
  const description = fields.description ? `${fields.description}\n\n${extra}` : extra;
  return {
    summary: fields.title,
    description,
    start: fields.allDay ? { date: fields.start.slice(0, 10) } : { dateTime: fields.start, timeZone: syncTimeZone() },
    end: fields.allDay ? { date: fields.end.slice(0, 10) } : { dateTime: fields.end, timeZone: syncTimeZone() },
    ...(fields.recurrence?.length ? { recurrence: fields.recurrence } : {}),
    reminders: fields.reminders?.length
      ? { useDefault: false, overrides: [...fields.reminders].sort((a, b) => a - b).map((minutes) => ({ method: "popup", minutes: Math.max(0, Math.round(minutes)) })) }
      : { useDefault: true },
    extendedProperties: { private: { hejiNoteId: noteId } }
  };
}

export class GoogleCalendarSync {
  private readonly file: string;
  private readonly service: GoogleCalendarService;
  private readonly notes: Pick<NoteStore, "list" | "get" | "update">;
  private readonly now: () => number;
  private readonly onChange?: (noteId: string) => void;
  private data: SyncData;
  private flight?: Promise<GoogleSyncResult>;

  constructor(options: GoogleCalendarSyncOptions) {
    this.file = join(options.dir, "google-sync.json");
    this.service = options.service;
    this.notes = options.notes;
    this.now = options.now ?? Date.now;
    this.onChange = options.onChange;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    this.data = this.load();
  }

  private load(): SyncData {
    const empty: SyncData = { version: 1, items: {}, disabledNotes: [] };
    if (!existsSync(this.file)) return empty;
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<SyncData> | null;
      const items: Record<string, SyncItem> = {};
      for (const [key, value] of Object.entries(raw?.items ?? {})) {
        const item = value as Partial<SyncItem> | null;
        if (!item || typeof item !== "object") continue;
        if (!str(item.noteId) || typeof item.eventId !== "string" || !item.eventId) continue;
        if (!item.baseline || typeof item.baseline !== "object") continue;
        items[key] = {
          noteId: str(item.noteId),
          key: typeof item.key === "string" ? item.key : "",
          calendarId: str(item.calendarId, 500),
          eventId: item.eventId,
          ...(str(item.etag, 500) ? { etag: str(item.etag, 500) } : {}),
          ...(str(item.remoteUpdated, 100) ? { remoteUpdated: str(item.remoteUpdated, 100) } : {}),
          baseline: item.baseline as SyncFields,
          ...(item.conflict ? { conflict: item.conflict } : {})
        };
      }
      return {
        version: 1,
        items,
        disabledNotes: Array.isArray(raw?.disabledNotes) ? raw.disabledNotes.filter((id): id is string => typeof id === "string") : [],
        ...(typeof raw?.calendarId === "string" && raw.calendarId.trim() ? { calendarId: raw.calendarId.trim() } : {}),
        ...(typeof raw?.syncToken === "string" && raw.syncToken ? { syncToken: raw.syncToken } : {}),
        ...(typeof raw?.lastSyncAt === "string" ? { lastSyncAt: raw.lastSyncAt } : {}),
        ...(typeof raw?.lastPushAt === "string" ? { lastPushAt: raw.lastPushAt } : {}),
        ...(typeof raw?.lastError === "string" && raw.lastError ? { lastError: raw.lastError.slice(0, 500) } : {})
      };
    } catch {
      // 映射损坏就重来：本地日程与 Google 事件都不动，重建时按 hejiNoteId 重新认领。
      return empty;
    }
  }

  private save(): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  enabled(): boolean {
    return this.service.status().syncEnabled;
  }

  status(): GoogleSyncStatus {
    const status = this.service.status();
    const conflicts = Object.values(this.data.items).filter((item) => !!item.conflict).length;
    const base = {
      enabled: status.syncEnabled,
      calendarName: GOOGLE_SYNC_CALENDAR_NAME,
      items: Object.keys(this.data.items).length,
      conflicts,
      ...(this.data.calendarId ?? status.syncCalendarId ? { calendarId: this.data.calendarId ?? status.syncCalendarId } : {}),
      ...(this.data.lastSyncAt ? { lastSyncAt: this.data.lastSyncAt } : {}),
      ...(this.data.lastPushAt ? { lastPushAt: this.data.lastPushAt } : {}),
      ...(this.data.lastError ? { lastError: this.data.lastError } : {})
    };
    if (!status.connected) return { ...base, available: false, reason: "还没有连接 Google 日历" };
    if (!status.writeAccess) return { ...base, available: false, reason: "授权里还没有日历写权限，请断开后重新连接并同意日历读写" };
    if (!status.syncEnabled) return { ...base, available: false, reason: "双向同步已关闭" };
    return { ...base, available: true };
  }

  conflicts(): GoogleSyncConflict[] {
    return Object.entries(this.data.items)
      .filter(([, item]) => !!item.conflict)
      .map(([key, item]) => {
        const note = this.notes.get(item.noteId);
        const local = note && googleSyncEligible(note) ? this.desiredItems(note).find((d) => d.key === item.key)?.fields : undefined;
        return {
          noteId: item.noteId,
          key,
          title: local?.title ?? noteEventTitle(note?.text ?? ""),
          reason: item.conflict!.reason,
          at: item.conflict!.at,
          ...(local ? { local } : {}),
          ...(item.conflict!.remote ? { remote: item.conflict!.remote } : {})
        };
      })
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  /** 拉 + 推一轮。并发调用合并成同一个飞行中的 Promise。 */
  async sync(): Promise<GoogleSyncResult> {
    if (this.flight) return this.flight;
    this.flight = this.run().finally(() => { this.flight = undefined; });
    return this.flight;
  }

  private async run(): Promise<GoogleSyncResult> {
    const result: GoogleSyncResult = { pulled: 0, created: 0, updated: 0, deleted: 0, conflicts: 0, skipped: false, errors: [] };
    const status = this.status();
    if (!status.available) {
      result.skipped = true;
      if (status.reason) result.errors.push(status.reason);
      return result;
    }
    let calendarId: string;
    try {
      calendarId = await this.ensureCalendar();
    } catch (e) {
      result.skipped = true;
      result.errors.push((e as Error).message);
      this.recordError(result.errors[0]);
      return result;
    }
    try { await this.pull(calendarId, result); } catch (e) { result.errors.push(`拉取失败：${(e as Error).message}`); }
    try { await this.push(calendarId, result); } catch (e) { result.errors.push(`推送失败：${(e as Error).message}`); }
    if (result.pulled || result.created || result.updated || result.deleted) {
      this.data.lastSyncAt = new Date(this.now()).toISOString();
      if (result.created || result.updated || result.deleted) this.data.lastPushAt = this.data.lastSyncAt;
    }
    this.recordError(result.errors[0]);
    result.conflicts = this.conflicts().length;
    return result;
  }

  private recordError(message: string | undefined): void {
    if (message) this.data.lastError = message.slice(0, 500);
    else delete this.data.lastError;
    this.save();
  }

  /** 找到或创建「heji日历」；id 记在 google-calendar.json 里，重启不用再找。 */
  private async ensureCalendar(): Promise<string> {
    const known = this.service.syncCalendarId() ?? this.data.calendarId;
    if (known) {
      this.data.calendarId = known;
      if (!this.service.syncCalendarId()) this.service.setSyncCalendarId(known);
      return known;
    }
    const list = await this.service.request("GET", `${API}/users/me/calendarList?maxResults=250`);
    if (list.status === 401 || list.status === 403) throw new Error("Google 授权不可用，请重新连接");
    if (list.status >= 300) throw new Error(googleMessage(list.body, list.status));
    const items = Array.isArray(list.body?.items) ? list.body.items as Array<{ id?: unknown; summary?: unknown }> : [];
    const existing = items.find((item) => str(item.summary, 200) === GOOGLE_SYNC_CALENDAR_NAME && str(item.id, 500));
    let id = existing ? str(existing.id, 500) : "";
    if (!id) {
      const created = await this.service.request("POST", `${API}/calendars`, { summary: GOOGLE_SYNC_CALENDAR_NAME, timeZone: syncTimeZone() });
      if (created.status >= 300 || !str(created.body?.id, 500)) throw new Error(`创建「${GOOGLE_SYNC_CALENDAR_NAME}」失败：${googleMessage(created.body, created.status)}`);
      id = str(created.body.id, 500);
    }
    this.data.calendarId = id;
    this.service.setSyncCalendarId(id);
    this.save();
    return id;
  }

  /** 增量拉取专用日历；`syncToken` 失效（410）时清掉重来一次全量。 */
  private async pull(calendarId: string, result: GoogleSyncResult, retried = false): Promise<void> {
    const events: GoogleEvent[] = [];
    let pageToken = "";
    const incremental = !!this.data.syncToken;
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = new URL(`${API}/calendars/${encodeURIComponent(calendarId)}/events`);
      url.searchParams.set("maxResults", String(MAX_PAGE_SIZE));
      url.searchParams.set("showDeleted", "true");
      if (incremental) url.searchParams.set("syncToken", this.data.syncToken!);
      else {
        url.searchParams.set("singleEvents", "false");
        url.searchParams.set("timeMin", new Date(this.now() - 365 * DAY_MS).toISOString());
      }
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const res = await this.service.request("GET", url.toString());
      if (res.status === 410 && !retried) {
        delete this.data.syncToken;
        this.save();
        return this.pull(calendarId, result, true);
      }
      if (res.status >= 300) throw new Error(googleMessage(res.body, res.status));
      if (Array.isArray(res.body?.items)) events.push(...res.body.items as GoogleEvent[]);
      if (str(res.body?.nextSyncToken, 2000)) this.data.syncToken = str(res.body.nextSyncToken, 2000);
      pageToken = str(res.body?.nextPageToken, 2000);
      if (!pageToken) break;
    }
    const byEventId = new Map<string, [string, SyncItem]>();
    for (const [key, item] of Object.entries(this.data.items)) byEventId.set(item.eventId, [key, item]);
    for (const raw of events) {
      const entry = str(raw.id, 500) ? byEventId.get(str(raw.id, 500)) : undefined;
      if (!entry) continue; // 不是平台推上去的事件（用户自己加的）：不碰
      const [, item] = entry;
      if (str(raw.status, 20) === "cancelled") {
        if (!item.conflict) {
          item.conflict = { reason: "remote-deleted", at: new Date(this.now()).toISOString() };
          result.pulled++;
        }
        continue;
      }
      const remote = googleFieldsOf(raw, item.noteId);
      if (!remote) continue;
      if (sameSyncFields(remote, item.baseline)) {
        if (str(raw.etag, 500)) item.etag = str(raw.etag, 500);
        if (str(raw.updated, 100)) item.remoteUpdated = str(raw.updated, 100);
        continue;
      }
      const note = this.notes.get(item.noteId);
      const desired = note && googleSyncEligible(note) ? this.desiredItems(note).find((d) => d.key === item.key)?.fields : undefined;
      // 本地没动过（或本地已无可推日程）：Google 的改动直接落到本地。
      if (desired && sameSyncFields(desired, item.baseline)) {
        this.applyRemote(note!, remote);
        item.baseline = remote;
        if (str(raw.etag, 500)) item.etag = str(raw.etag, 500);
        if (str(raw.updated, 100)) item.remoteUpdated = str(raw.updated, 100);
        result.pulled++;
        continue;
      }
      // 两边都改过：挂起，两边都不写，等用户在页面上选。
      if (!item.conflict) {
        item.conflict = { reason: "both-changed", at: new Date(this.now()).toISOString(), remote };
        result.pulled++;
      }
    }
    this.save();
  }

  /** 推：先删本地已不存在的，再新建 / 更新。 */
  private async push(calendarId: string, result: GoogleSyncResult): Promise<void> {
    const desired = new Map<string, { noteId: string; key: string; fields: SyncFields }>();
    for (const note of this.notes.list()) {
      if (!googleSyncEligible(note) || this.data.disabledNotes.includes(note.id)) continue;
      for (const item of this.desiredItems(note)) desired.set(itemKey(note.id, item.key), { noteId: note.id, key: item.key, fields: item.fields });
    }
    const removed: string[] = [];
    for (const [key, item] of Object.entries({ ...this.data.items })) {
      if (desired.has(key)) continue;
      if (item.conflict?.reason === "both-changed") continue; // 等用户选，别把还有争议的事件删掉
      const res = await this.service.request("DELETE", `${API}/calendars/${encodeURIComponent(item.calendarId || calendarId)}/events/${encodeURIComponent(item.eventId)}`);
      if (res.status >= 300 && res.status !== 404 && res.status !== 410) throw new Error(googleMessage(res.body, res.status));
      removed.push(key);
      result.deleted++;
    }
    for (const key of removed) delete this.data.items[key];

    for (const [key, want] of desired) {
      const item = this.data.items[key];
      if (item?.conflict) continue;
      const body = googleEventBody(want.fields, want.noteId);
      if (!item) {
        const res = await this.service.request("POST", `${API}/calendars/${encodeURIComponent(calendarId)}/events`, body);
        if (res.status >= 300 || !str(res.body?.id, 500)) throw new Error(googleMessage(res.body, res.status));
        this.data.items[key] = {
          noteId: want.noteId, key: want.key, calendarId, eventId: str(res.body.id, 500),
          ...(str(res.body.etag, 500) ? { etag: str(res.body.etag, 500) } : {}),
          ...(str(res.body.updated, 100) ? { remoteUpdated: str(res.body.updated, 100) } : {}),
          baseline: want.fields
        };
        result.created++;
        continue;
      }
      if (sameSyncFields(want.fields, item.baseline)) continue;
      const res = await this.service.request(
        "PATCH",
        `${API}/calendars/${encodeURIComponent(item.calendarId || calendarId)}/events/${encodeURIComponent(item.eventId)}`,
        body,
        item.etag ? { "if-match": item.etag } : {}
      );
      if (res.status === 412) {
        // 拉取之后 Google 又被改过：不覆盖，挂成冲突让用户选。
        const latest = await this.service.request("GET", `${API}/calendars/${encodeURIComponent(item.calendarId || calendarId)}/events/${encodeURIComponent(item.eventId)}`);
        const remote = latest.status < 300 ? googleFieldsOf(latest.body as GoogleEvent, item.noteId) : undefined;
        item.conflict = { reason: "both-changed", at: new Date(this.now()).toISOString(), ...(remote ? { remote } : {}) };
        continue;
      }
      if (res.status === 404 || res.status === 410) {
        // 事件在 Google 侧已不存在（换了账号 / 手动清空）：重新建一条，不报错。
        const recreated = await this.service.request("POST", `${API}/calendars/${encodeURIComponent(calendarId)}/events`, body);
        if (recreated.status >= 300 || !str(recreated.body?.id, 500)) throw new Error(googleMessage(recreated.body, recreated.status));
        item.eventId = str(recreated.body.id, 500);
        item.etag = str(recreated.body.etag, 500);
        item.remoteUpdated = str(recreated.body.updated, 100);
        item.baseline = want.fields;
        result.created++;
        continue;
      }
      if (res.status >= 300) throw new Error(googleMessage(res.body, res.status));
      item.baseline = want.fields;
      if (str(res.body?.etag, 500)) item.etag = str(res.body.etag, 500);
      if (str(res.body?.updated, 100)) item.remoteUpdated = str(res.body.updated, 100);
      result.updated++;
    }
    this.save();
  }

  /** 本地一条日程（或其农历实例）要推成的样子。 */
  private desiredItems(note: Note): Array<{ key: string; fields: SyncFields }> {
    const schedule = note.schedule;
    if (!googleSyncEligible(note) || !schedule) return [];
    const title = noteEventTitle(note.text);
    const description = (note.text ?? "").slice(0, 3500) || undefined;
    const reminders = (schedule.remind?.offsets ?? []).filter((minutes) => Number.isFinite(minutes));
    const { repeat, ...baseSchedule } = schedule;
    const baseNote: Note = { ...note, schedule: baseSchedule as NoteSchedule };
    const base = noteCalendarEvents(baseNote).map((event) => this.fieldsOf(event, title, description, reminders));
    if (!base.length) return [];
    if (repeat && !repeat.lunar) {
      const rrule = googleRrule(repeat, base[0]!.allDay);
      return [{ key: "", fields: rrule ? { ...base[0]!, recurrence: [rrule] } : base[0]! }];
    }
    if (repeat?.lunar) {
      const from = new Date(this.now() - 365 * DAY_MS).toISOString();
      const to = new Date(this.now() + 730 * DAY_MS).toISOString();
      return noteCalendarEvents(note, { from, to })
        .slice(0, MAX_LUNAR_INSTANCES)
        .map((event) => ({ key: `at:${event.start}`, fields: this.fieldsOf(event, title, description, reminders) }));
    }
    return base.map((fields, index) => ({ key: index === 0 ? "" : `at:${fields.start}`, fields }));
  }

  private fieldsOf(event: CalendarEvent, title: string, description: string | undefined, reminders: number[]): SyncFields {
    return {
      title,
      start: event.start,
      end: event.end,
      allDay: event.allDay === true,
      ...(description ? { description } : {}),
      ...(reminders.length ? { reminders: [...new Set(reminders)].sort((a, b) => a - b) } : {})
    };
  }

  /** Google 的改动落到本地：改标题（正文首行）、时间、全天标记；重复规则与提醒不动，以本地为准。 */
  private applyRemote(note: Note, remote: SyncFields): void {
    const patch: { text?: string; schedule?: NoteSchedule } = {};
    const lines = (note.text ?? "").split(/\r?\n/);
    const index = lines.findIndex((line) => line.trim().length > 0);
    if (index >= 0) {
      if (lines[index]!.trim() !== remote.title) {
        lines[index] = remote.title;
        patch.text = lines.join("\n");
      }
    } else if (remote.title) {
      patch.text = remote.title;
    }
    const schedule: NoteSchedule = { ...(note.schedule ?? {}) };
    if (remote.allDay) {
      schedule.allDay = true;
      schedule.start = remote.start.slice(0, 10);
      // Google 的结束日期是排他的，本地 schedule.end 是含的最后一天。
      schedule.end = addDays(remote.end, -1);
    } else {
      schedule.allDay = false;
      schedule.start = new Date(Date.parse(remote.start)).toISOString();
      schedule.end = new Date(Date.parse(remote.end)).toISOString();
    }
    patch.schedule = schedule;
    this.notes.update(note.id, patch);
    this.onChange?.(note.id);
  }

  /** 冲突二选一：`local` 用本地覆盖 Google，`remote` 用 Google 覆盖本地。 */
  async resolve(noteId: string, choice: "local" | "remote"): Promise<void> {
    if (choice !== "local" && choice !== "remote") throw new Error("请选择保留本地还是 Google");
    const entries = Object.entries(this.data.items).filter(([, item]) => item.noteId === noteId && !!item.conflict);
    if (!entries.length) throw new Error("这条日程没有待处理的冲突");
    const note = this.notes.get(noteId);
    for (const [key, item] of entries) {
      const conflict = item.conflict!;
      const desired = note && googleSyncEligible(note) ? this.desiredItems(note).find((d) => d.key === item.key)?.fields : undefined;
      if (choice === "local") {
        if (!desired) { delete this.data.items[key]; continue; }
        const calendarId = item.calendarId || this.data.calendarId;
        if (!calendarId) throw new Error("还没有同步专用日历");
        if (conflict.reason === "remote-deleted" || !item.eventId) {
          const res = await this.service.request("POST", `${API}/calendars/${encodeURIComponent(calendarId)}/events`, googleEventBody(desired, noteId));
          if (res.status >= 300 || !str(res.body?.id, 500)) throw new Error(googleMessage(res.body, res.status));
          item.eventId = str(res.body.id, 500);
        } else {
          const res = await this.service.request("PATCH", `${API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(item.eventId)}`, googleEventBody(desired, noteId));
          if (res.status >= 300) throw new Error(googleMessage(res.body, res.status));
          if (str(res.body?.etag, 500)) item.etag = str(res.body.etag, 500);
        }
        item.baseline = desired;
        delete item.conflict;
        continue;
      }
      if (conflict.reason === "remote-deleted") {
        // 远端删了、选 Google：本地这条日程跟着删（笔记正文保留）。
        if (note?.schedule) { this.notes.update(noteId, { schedule: null }); this.onChange?.(noteId); }
        delete this.data.items[key];
        continue;
      }
      if (!conflict.remote) throw new Error("Google 侧内容缺失，请重新同步后再选");
      if (note) this.applyRemote(note, conflict.remote);
      item.baseline = conflict.remote;
      delete item.conflict;
    }
    this.save();
  }

  /** 手动关掉某条记录的同步（默认全部推，这里只是逃生口）。 */
  setNoteDisabled(noteId: string, disabled: boolean): void {
    const id = str(noteId, 200);
    if (!id) throw new Error("记录 id 不能为空");
    const rest = this.data.disabledNotes.filter((item) => item !== id);
    this.data.disabledNotes = disabled ? [...rest, id] : rest;
    this.save();
  }
}
