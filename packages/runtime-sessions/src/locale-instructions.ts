/**
 * 会话语言（合己多语言 v4.36）。
 *
 * 会话的语言跟着「发消息那台设备的界面语言」走：服务端从 cookie heji_lang 认定，记在会话上
 * （只记非默认值 en，中文会话不写字段）。英文会话派发时给模型加一段语言说明，让回复跟随界面语言；
 * 其余平台提示逐块改成按语言出英文版，见 docs/requirements/v4.36-i18n/README.md。
 */
export type SessionLocale = "zh-CN" | "en";

export function sessionLocaleOf(value: unknown): SessionLocale {
  return value === "en" ? "en" : "zh-CN";
}

/**
 * 英文会话的语言说明。固定的平台提示块已有英文版（platform-prompts-en.ts），但公共记忆、技能、设计规范的正文
 * 和平台发来的通知仍可能是中文，靠它保证模型照样用英文回复。标题以「[heji · 」开头，前言展示层认得出。
 */
export const LOCALE_INSTRUCTIONS_EN = [
  "[heji · Language] The user is using heji in English.",
  "Reply to the user in English, including progress updates, summaries, questions and suggested options, unless the user writes to you in another language or asks for one.",
  "Some platform content (shared memory, skills, design guidelines, platform notices) may be written in Chinese: follow it as usual, but do not switch your replies to Chinese because of it.",
].join(" ");

/** 这一轮要不要加语言说明：只给开了平台提示的英文会话。 */
export function localeInstructions(locale: SessionLocale | undefined, platformPromptOn: boolean): string | undefined {
  return platformPromptOn && locale === "en" ? LOCALE_INSTRUCTIONS_EN : undefined;
}
