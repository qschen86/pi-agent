// 公开版空桩：该应用不在公开版里（见 apps/web/src/app-manifest.mjs）。
export class PolicyBookError { constructor(..._args: unknown[]){}  }
export function addDays():undefined{}
export function dayDiff():undefined{}
export function dueDayOf():undefined{}
export function isValidPayDay():undefined{}
export function policyNextDueDate():undefined{}
export function matchesMonthlyPeriod():undefined{}
export function dueSoon():undefined{}
export function leadDaysOf():undefined{}
export function policyWithPaymentSchedule():undefined{}
export function policyCovers():undefined{}
export function summarize():undefined{}
export function cleanAttachmentName():undefined{}
export function defaultAttachmentNameFromUpload():undefined{}
export function applyPatch():undefined{}
export function researchDefaults():undefined{}
export function seedPolicies():undefined{}
export class PolicyBookStore { constructor(..._args: unknown[]){}  }
export function policyTodoText():undefined{}
export function planReminders():undefined{}
export class PolicyBookService { constructor(_store:unknown,_options:{calendar?:{upsert(existingNoteId:string|undefined,input:{text:string;start:string;allDay:true;repeat?:import("./notes.js").NoteRepeat}):{id:string};remove(noteId:string):void;};notifications?:{send(input:{id:string;title:string;body:string;href:string}):void};enabled?:()=>boolean;log?(message:string):void;}){}start(){}stop(){}snapshot():undefined{return undefined;} }
export function policyBookFile(_dir: string):undefined{}
export const POLICY_CATEGORIES=undefined,POLICY_PEOPLE=undefined,POLICY_RENEWAL_MODES=undefined,POLICY_RENEWAL_MODE_LABELS=undefined,POLICY_LEAD_MIN=undefined,POLICY_LEAD_MAX=undefined,POLICY_AUTO_LEAD_DAYS=undefined,POLICY_DAILY_REMIND_DAYS=undefined,POLICY_REMIND_OFFSETS=undefined,POLICY_DUE_GRACE_DAYS=undefined,POLICY_RESEARCH_DATE=undefined,PHOTO_NAME_RE=undefined;
