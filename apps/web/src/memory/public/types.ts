/**
 * 平台公共记忆的设置与错误类型。条目本身（个人偏好 / 项目记忆）的数据模型在 pipeline/types.ts。
 * 旧机制（runtime 私有记忆扫描 → 候选 → 人审 → knowledge/disputes）已下线，这里不再有它的类型。
 */
/**
 * injectEnabled：新会话首轮是否自动注入公共记忆，默认关。
 * pipelineEnabled：每日定时从平台会话里提炼公共记忆，默认关；手动触发与「记住…」即时提炼不受它限制。
 * proactiveSupplement：按需条目主动补载（每轮人发消息确定性匹配未送过的按需条目，合并 ui/family/deploy 场景补载），默认关。
 * reinjectAfterCompact：上下文压缩后下一轮人发消息重新注入强约束与本会话已命中条目，默认关。
 * softSamplingEnabled：软约束遵守度抽样（每日从台账抽 ≤ 20 轮，只统计不打回），默认关。
 */
export interface PublicSettings {
  injectEnabled: boolean;
  pipelineEnabled: boolean;
  proactiveSupplement: boolean;
  reinjectAfterCompact: boolean;
  softSamplingEnabled: boolean;
}
export const defaultSettings = (): PublicSettings => ({
  injectEnabled: false,
  pipelineEnabled: false,
  proactiveSupplement: false,
  reinjectAfterCompact: false,
  softSamplingEnabled: false
});

export interface PublicData { settings: PublicSettings }

export type PublicErrorCode = 'invalid-input' | 'not-found' | 'conflict' | 'busy' | 'disabled' | 'storage-error';
export class PublicMemoryError extends Error {
  constructor(readonly code: PublicErrorCode, message?: string) { super(message ?? code); }
}
