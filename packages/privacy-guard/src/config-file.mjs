// 会话引擎和纯 Node 开源导出脚本共用文件校验。错误文本会进入诊断记录，禁止带原文或磁盘路径。
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";

export class PrivacyConfigError extends Error {
  constructor(code) {
    super({
      PRIVACY_CONFIG_INVALID: "安全 harness 隐私配置无法解析",
      PRIVACY_CONFIG_UNREADABLE: "安全 harness 隐私配置无法读取",
      PRIVACY_CONFIG_CHANGED: "隐私配置已变更，请刷新页面后重新编辑"
    }[code]);
    this.name = "PrivacyConfigError";
    this.code = code;
  }
}

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const optionalString = value => value === undefined || typeof value === "string";
const optionalBoolean = value => value === undefined || typeof value === "boolean";
// 发布脚本直接由 Node 加载，不依赖 TS 运行时。config.test.ts 核对 PrivacyEntityType。
const entityTypes = new Set([
  "API_KEY", "TOKEN", "JWT", "PRIVATE_KEY", "CREDENTIAL", "DB_URI", "PRIVATE_IP",
  "CN_ID_CARD", "PHONE_NUMBER", "BANK_CARD", "EMAIL_ADDRESS", "POLICY_NUMBER", "SOCIAL_CREDIT_CODE",
  "CUSTOM_TERM", "PERSON", "LOCATION", "ORGANIZATION", "CUSTOM"
]);
const term = value => typeof value === "string" && value.trim().length >= 2;
const entry = row => object(row) && term(row.value)
  && optionalString(row.id) && optionalString(row.label) && optionalBoolean(row.caseSensitive)
  && (row.entityType === undefined || entityTypes.has(row.entityType))
  && (row.aliases === undefined || (Array.isArray(row.aliases) && row.aliases.every(term)));
const presidio = cfg => object(cfg) && typeof cfg.enabled === "boolean"
  && optionalString(cfg.endpoint) && optionalString(cfg.language)
  && (cfg.timeoutMs === undefined || (Number.isFinite(cfg.timeoutMs) && cfg.timeoutMs > 0))
  && (cfg.minScore === undefined || (Number.isFinite(cfg.minScore) && cfg.minScore >= 0 && cfg.minScore <= 1));

/** 在宽松的 merge 之前检验，避免格式错误的开关被强转、词条或别名被过滤。 */
export function validatePrivacyConfig(config) {
  const valid = object(config) && optionalBoolean(config.enabled) && optionalBoolean(config.enablePrivateIp)
    && (config.defaultProfile === undefined || ["strict", "balanced", "code", "off"].includes(config.defaultProfile))
    && (config.lexicon === undefined || (Array.isArray(config.lexicon) && config.lexicon.every(entry)))
    && (config.allowlist === undefined || (Array.isArray(config.allowlist) && config.allowlist.every(v => typeof v === "string")))
    && (config.l2Presidio === undefined || presidio(config.l2Presidio));
  if (!valid) throw new PrivacyConfigError("PRIVACY_CONFIG_INVALID");
}

/** 磁盘文件和保存请求共用。JSON.parse 会静默保留最后一个同名字段，可能清空词库或关闭防护。 */
export function parsePrivacyConfigJson(bytes) {
  try {
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const config = JSON.parse(source);
    // 语法已由 JSON.parse 验证。跳过完整字符串值，只比较同一对象内解码后的键名。
    const objects = [];
    for (const [token, quoted, colon] of source.matchAll(/[{}]|("(?:[^"\\]|\\.)*")\s*(:)?/g)) {
      if (token === "{") objects.push(new Set());
      else if (token === "}") objects.pop();
      else if (colon) {
        const keys = objects.at(-1);
        const key = JSON.parse(quoted);
        if (keys.has(key)) throw new PrivacyConfigError("PRIVACY_CONFIG_INVALID");
        keys.add(key);
      }
    }
    return config;
  } catch {
    throw new PrivacyConfigError("PRIVACY_CONFIG_INVALID");
  }
}

/** 只有文件确实不存在才返回缺省。损坏的符号链接、目录及无权限访问均视为异常。 */
export function readHostPrivacyConfig(file) {
  let info, bytes;
  try {
    if (!lstatSync(file, { throwIfNoEntry: false })) return { revision: '"default"', config: undefined };
    info = statSync(file, { bigint: true });
    if (!info.isFile()) throw new PrivacyConfigError("PRIVACY_CONFIG_UNREADABLE");
    bytes = readFileSync(file);
  } catch {
    throw new PrivacyConfigError("PRIVACY_CONFIG_UNREADABLE");
  }
  const config = parsePrivacyConfigJson(bytes);
  validatePrivacyConfig(config);
  // 已落盘的配置始终明确保存词库（含 []），缺失不可视作用户主动清空。
  if (!Array.isArray(config.lexicon)) throw new PrivacyConfigError("PRIVACY_CONFIG_INVALID");
  // 只用文件元数据生成跨进程版本，不暴露词库内容摘要。
  const revision = createHash("sha256").update([info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join("/")).digest("hex");
  return { revision: `"${revision}"`, config };
}
