// Only these fixed messages may cross the mail/provider boundary or be persisted.
const errors = {
  INVALID_RULES: [400, '请检查邮箱、北京时间和规则，每组最多 50 条，每条最多 200 字'],
  INVALID_REQUEST: [400, '邮件日报请求无效，请刷新后重试'],
  BUSY: [409, '邮件日报正在处理，请稍后再试'],
  RETRY_NOT_AVAILABLE: [409, '只有当天失败的自动日报可以重试'],
  PREVIEW_REQUIRED: [409, '请重新生成并确认当前规则的预览'],
  GMAIL_CONNECTION: [409, '请重新连接 Gmail 并开启邮件搜索和正文读取权限'],
  GMAIL_READ: [502, 'Gmail 读取失败，请检查读取权限或稍后重试'],
  MODEL_CALL: [502, '汇总模型调用失败，请稍后重试'],
  MODEL_TIMEOUT: [504, '汇总模型响应超时，请稍后重试'],
  MODEL_JSON: [502, '自动纠错一次后，汇总结果仍不是有效的 JSON 数组'],
  MODEL_COUNT: [502, '自动纠错一次后，汇总条数仍与邮件数量不符'],
  MODEL_SOURCE: [502, '自动纠错一次后，汇总仍有重复或无效的邮件来源'],
  MODEL_FIELDS: [502, '自动纠错一次后，汇总字段仍不符合要求'],
  MODEL_LIMIT: [502, '自动纠错一次后，汇总仍超过 10 条重点'],
  NOTIFY_FAILED: [500, '邮件日报已保存，通知发送失败'],
  SAVE_FAILED: [500, '邮件日报保存失败，请检查存储空间和写入权限'],
  LOAD_FAILED: [500, '邮件日报数据读取失败，请检查存储和读取权限'],
  INTERNAL: [500, '邮件日报处理失败，请稍后重试'],
} as const;

export type DigestErrorCode = keyof typeof errors;

export class DigestError extends Error {
  constructor(readonly code: DigestErrorCode) { super(errors[code][1]); }
  get status() { return errors[this.code][0]; }
}

export function digestError(error: unknown, fallback: DigestErrorCode = 'INTERNAL') {
  return error instanceof DigestError ? error : new DigestError(fallback);
}
