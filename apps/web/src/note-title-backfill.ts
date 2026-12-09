/**
 * 存量日程标题：note-kind v8 之前，会话里记的日程直接把原话当标题
 * （「记录一下，明天三点提醒我开会」「晚上 9 点半提醒我把小明的椅子调调」）。
 *
 * 升级后启动时，把还带着交代框架（记录一下 / 记一下 / 提醒我 / 麻烦你……）的日程排一次标题改写，
 * 走和新建时同一条模型链路（DeepSeek noteKind），改写失败就保留原话。
 *
 * 幂等：改写成功后正文变成事项本身，不再命中「交代框架」，下次启动不会重复排；
 * 判断与改写规则都在 note-kind.ts，这里只负责找存量、排一次队。
 */
import { looksLikeRawInstruction } from "./note-kind.js";
import { noteDisplayKind } from "./notes.js";
import type { Note } from "./notes.js";

export type TitleBackfillStore = {
  list(): readonly Note[];
  update(id: string, patch: { writing?: { state: "pending" } | null; touch?: boolean }): Note | undefined;
};

/** 找出还照抄原话的日程（不看已经在排队的），排进 AI 改写；返回排了几条。 */
export function queueLegacyScheduleTitles(notes: TitleBackfillStore): string[] {
  const queued: string[] = [];
  for (const note of notes.list()) {
    if (note.titleFromAi || note.writing) continue;
    if (noteDisplayKind(note) !== "event") continue;
    if (!note.text || !looksLikeRawInstruction(note.text)) continue;
    notes.update(note.id, { writing: { state: "pending" }, touch: false });
    queued.push(note.id);
  }
  return queued;
}
