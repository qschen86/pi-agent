/**
 * 可逆隐私脱敏核心类型定义。
 * 识别器契约对齐 Microsoft Presidio（RecognizerResult），本期内置纯 Node L1 规则 + 词库，
 * 后续可直接挂载 Presidio / GLiNER Sidecar 作为 L2 识别器。
 */

export type PrivacyEntityType =
  // 开发与凭据类
  | "API_KEY"
  | "TOKEN"
  | "JWT"
  | "PRIVATE_KEY"
  | "CREDENTIAL"
  | "DB_URI"
  | "PRIVATE_IP"
  // 个人与家庭 PII 类
  | "CN_ID_CARD"
  | "PHONE_NUMBER"
  | "BANK_CARD"
  | "EMAIL_ADDRESS"
  | "POLICY_NUMBER"
  | "SOCIAL_CREDIT_CODE"
  // 词库与语义实体类（兼容 Presidio NER）
  | "CUSTOM_TERM"
  | "PERSON"
  | "LOCATION"
  | "ORGANIZATION"
  | "CUSTOM";

export type PrivacyProfile = "strict" | "balanced" | "code" | "off";

export type PrivacySourceChannel =
  | "user_prompt"
  | "memory_injection"
  | "system_prompt"
  | "tool_output"
  | "model_input";

export type RecognizerSource = "l1-rule" | "l1-lexicon" | "l2-presidio";

/** 与 Microsoft Presidio Analyzer 对齐的识别结果结构 */
export interface RecognizerResult {
  entityType: PrivacyEntityType;
  start: number;
  end: number;
  score: number;
  source: RecognizerSource;
  ruleId?: string;
  label?: string;
}

export interface TextRange {
  start: number;
  end: number;
}

export interface AnalyzeInput {
  /** 原文 */
  rawText: string;
  /** 1:1 全角归一化后的文本（与 rawText 等长，索引可直接回映） */
  normalizedText: string;
  profile: PrivacyProfile;
  /** Markdown 代码块区间，供 code 档位避免误伤普通文本 */
  codeRanges: readonly TextRange[];
  config: PrivacyConfig;
}

/** 可插拔识别器接口（L1 同步规则/词库 与 L2 异步 Presidio 统一实现） */
export interface PrivacyRecognizer {
  readonly id: string;
  readonly tier: "l1" | "l2";
  analyze(input: AnalyzeInput): RecognizerResult[] | Promise<RecognizerResult[]>;
}

export interface CustomLexiconEntry {
  id: string;
  /** 敏感词原文 */
  value: string;
  /** 可选别名/简称 */
  aliases?: string[];
  /** 归属实体类型，默认 CUSTOM_TERM */
  entityType?: PrivacyEntityType;
  /** 展示标签，如「家人姓名」「公司名」 */
  label?: string;
  /** 是否区分大小写，默认 false */
  caseSensitive?: boolean;
}

export interface PresidioSidecarConfig {
  enabled: boolean;
  /** 默认 http://127.0.0.1:8789 */
  endpoint?: string;
  timeoutMs?: number;
  language?: string;
  minScore?: number;
}

export interface PrivacyConfig {
  enabled: boolean;
  defaultProfile: PrivacyProfile;
  lexicon: CustomLexiconEntry[];
  /** 豁免白名单（精确词条，不区分大小写） */
  allowlist: string[];
  /** 是否脱敏内网 IP（默认 false，避免常规开发误伤） */
  enablePrivateIp?: boolean;
  /** 可插拔 L2 Presidio Sidecar 配置（默认关闭） */
  l2Presidio?: PresidioSidecarConfig;
}

export interface VaultEntry {
  placeholder: string;
  original: string;
  entityType: PrivacyEntityType;
  /** 安全脱敏预览（如 138****5678），绝不含完整明文 */
  preview: string;
  label?: string;
  createdAt: string;
  hitCount: number;
  channels: PrivacySourceChannel[];
}

export interface ProtectedItemSummary {
  placeholder: string;
  entityType: PrivacyEntityType;
  /** 安全预览（如 138****5678） */
  preview: string;
  label?: string;
  count: number;
  channels: PrivacySourceChannel[];
}

export interface TurnPrivacyCategoryCount {
  entityType: PrivacyEntityType;
  label: string;
  count: number;
}

/** 挂载在轮次结束 turn-status 事件与前端隐私 icon 面板上的汇总数据 */
export interface TurnPrivacyStats {
  protectedCount: number;
  uniqueEntities: number;
  restoredCount: number;
  unrestoredPlaceholders: number;
  scope: "full-proxy" | "app-io";
  engine: "node-l1" | "node-l1+presidio";
  profile: PrivacyProfile;
  /** full-proxy 模式下经过宿主机本地代理的实际 LLM 请求数 */
  proxyRequests?: number;
  /** full-proxy 模式下本轮完成了真实模型调用，但 0 次请求经过本机代理（代理旁路/未生效） */
  bypassed?: boolean;
  /** 代理未生效时的简短排查说明 */
  bypassReason?: string;
  byCategory: TurnPrivacyCategoryCount[];
  items: ProtectedItemSummary[];
}

export const ENTITY_SHORT_TAG: Readonly<Record<PrivacyEntityType, string>> = Object.freeze({
  API_KEY: "KEY",
  TOKEN: "TOKEN",
  JWT: "JWT",
  PRIVATE_KEY: "PRIVKEY",
  CREDENTIAL: "SECRET",
  DB_URI: "DB",
  PRIVATE_IP: "IP",
  CN_ID_CARD: "ID",
  PHONE_NUMBER: "PHONE",
  BANK_CARD: "BANK",
  EMAIL_ADDRESS: "EMAIL",
  POLICY_NUMBER: "POLICY",
  SOCIAL_CREDIT_CODE: "CREDIT",
  CUSTOM_TERM: "TERM",
  PERSON: "PERSON",
  LOCATION: "LOC",
  ORGANIZATION: "ORG",
  CUSTOM: "CUSTOM"
});

export const ENTITY_CN_LABEL: Readonly<Record<PrivacyEntityType, string>> = Object.freeze({
  API_KEY: "API 密钥",
  TOKEN: "访问令牌",
  JWT: "JWT 令牌",
  PRIVATE_KEY: "私钥",
  CREDENTIAL: "凭据/口令",
  DB_URI: "数据库连接串",
  PRIVATE_IP: "内网地址",
  CN_ID_CARD: "身份证号",
  PHONE_NUMBER: "手机号",
  BANK_CARD: "银行卡号",
  EMAIL_ADDRESS: "邮箱地址",
  POLICY_NUMBER: "保单/合同号",
  SOCIAL_CREDIT_CODE: "统一社会信用代码",
  CUSTOM_TERM: "自定义敏感词",
  PERSON: "姓名",
  LOCATION: "地址",
  ORGANIZATION: "机构/公司",
  CUSTOM: "敏感信息"
});

export const DEFAULT_PRIVACY_CONFIG: PrivacyConfig = Object.freeze({
  enabled: true,
  defaultProfile: "balanced",
  lexicon: [],
  allowlist: [],
  enablePrivateIp: false,
  l2Presidio: { enabled: false }
});
